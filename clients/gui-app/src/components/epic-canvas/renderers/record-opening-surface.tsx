import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { activateOpeningArtifact } from "@traycer-clients/shared/replica-runtime/worker/artifact-opening";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { OpenViewContent } from "@traycer/protocol/host/open-view";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useHostRecordsHubQuery } from "@/hooks/host/use-host-records-hub";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";
import { withEnvironmentArmGraphEvents } from "@/lib/comm-graph/compose-comm-graph-events";
import { CommGraphCloudSubscriptionManager } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  epicHasUnsyncedEdits,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useHeldEpicArtifactBody } from "@/lib/epic-selectors";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { reconcileCommGraphCloudAuthorityCursor } from "@/stores/epics/comm-graph-timeline-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useCanvasLayoutDocument } from "@/components/canvas-artifact/use-canvas-layout";
import { RecordsCanvasLayoutStore } from "@/components/canvas-artifact/records-canvas-layout-store";
import { canvasPageItems } from "@/components/canvas-artifact/canvas-model";
import { useTabHostId } from "../hooks/use-tab-host-id";
import type { SelectedPaneProps } from "../opening/selected-pane";
import { PaneOpener } from "../canvas/pane-opener";
import { useCommGraphAgents } from "../comm-graph/use-comm-graph-agents";
import { CommGraphContent, type CommGraphTileProps } from "./comm-graph-tile";
import { DeletedArtifactsTile } from "./deleted-artifacts-tile";
import { ObjectArtifactTile } from "./object-artifact-tile";
import { SpecTile } from "./spec-tile";
import { ReviewTile } from "./review-tile";
import { StoryTile } from "./story-tile";
import { TicketTile } from "./ticket-tile";
import { openRecordBody, openRecordsCanvas } from "./record-opening-prepare";
import {
  RecordOpeningContext,
  rememberPreviewScroll,
} from "./record-opening-position";
import {
  positionKey,
  recordPosition,
  rememberPosition,
} from "./record-opening-resource";
import { InstalledRecord, stageRecordRead } from "./record-opening-read";
import { FileTextPreview, TEXT_PREVIEW_BYTES } from "./file-text-preview";

type Rows = Extract<OpenViewContent, { kind: "artifact" }>["rows"];
function BoardOutline({ rows }: { rows: Rows }) {
  const items = rows.filter((row) => !row.id.startsWith("page:"));
  const left = Math.min(...items.map((row) => row.x ?? 0));
  const top = Math.min(...items.map((row) => row.y ?? 0));
  const width =
    Math.max(...items.map((row) => (row.x ?? 0) + (row.w ?? 1280))) - left;
  const height =
    Math.max(...items.map((row) => (row.y ?? 0) + (row.h ?? 800))) - top;
  if (!items.length) return null;
  return (
    <div className="flex h-full flex-col gap-3 p-6">
      {rows[0]?.id.startsWith("page:") ? <h2>{rows[0].text}</h2> : null}
      <svg
        className="min-h-0 w-full flex-1"
        viewBox={[
          left - 20,
          top - 20,
          Math.max(80, width) + 40,
          Math.max(60, height) + 40,
        ].join(" ")}
        role="img"
        aria-label="Board layout"
      >
        {items.map((row) => (
          <g
            key={row.id}
            transform={"translate(" + (row.x ?? 0) + " " + (row.y ?? 0) + ")"}
          >
            <rect
              rx={8}
              width={row.w ?? 1280}
              height={row.h ?? 800}
              className="fill-muted stroke-border"
            />
            <text x={12} y={32} fontSize={22} className="fill-foreground">
              {row.text.slice(0, 120)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function ConfirmedCanvas({
  handle,
  id,
  address,
  paint,
}: {
  handle: OpenEpicStoreHandle;
  id: string;
  address: string;
  paint: () => void;
}) {
  const doc = handle.store.getState().getArtifactFragment(id)?.doc ?? null;
  const store = useCanvasLayoutDocument(doc, id);
  const layout = store?.getSnapshot().layout;
  useLayoutEffect(() => {
    if (layout) paint();
  }, [layout, paint]);
  if (!layout) return null;
  return <CanvasPage layout={layout} address={address} />;
}

function selectedBoard(anchor: string | undefined) {
  return anchor?.startsWith("board:") ? anchor.slice(6) : null;
}
function removedBoard(
  address: string,
  page: string | undefined,
  selected: string | null,
  index: number,
) {
  const saved = recordPosition(address);
  return saved && (saved.page !== (page ?? "") || (selected && index < 0));
}

function CanvasPage({
  layout,
  address,
}: {
  layout: CanvasLayoutSnapshot;
  address: string;
}) {
  const saved = recordPosition(address);
  const page =
    layout.pages.find((p) => p.id === saved?.page) ?? layout.pages.at(0);
  const { boards, notes } = canvasPageItems(layout, page?.id ?? "", null);
  const selected = selectedBoard(saved?.anchor);
  const index = boards.findIndex(([id]) => id === selected);
  const start = Math.max(0, index);
  const rows: Rows = boards.slice(start, start + 24).map(([path, board]) => ({
    ...board,
    id: "board:" + path,
    text: board.title || path,
  }));
  for (const [key, note] of notes.slice(0, 24 - rows.length))
    rows.push({ ...note, id: "note:" + key, text: note.text ?? "" });
  return (
    <>
      {removedBoard(address, page?.id, selected, index) && (
        <p role="status">The saved board is no longer here.</p>
      )}
      {rows.length ? (
        <BoardOutline rows={rows} />
      ) : (
        <p className="p-6">{page?.name || layout.title || "Empty canvas"}</p>
      )}
    </>
  );
}

function LiveGraph({
  manager,
  snapshot,
  ...props
}: CommGraphTileProps & {
  manager: CommGraphCloudSubscriptionManager;
  snapshot: import("@/lib/comm-graph/comm-graph-events").CommGraphSnapshot;
}) {
  const { nodes, hostIds } = useCommGraphAgents();
  const { epicId } = props.node;
  const arm = useEnvironmentArmGraphEvents(epicId);
  const composed = useMemo(
    () => withEnvironmentArmGraphEvents(snapshot, arm.events),
    [snapshot, arm.events],
  );
  useEffect(() => {
    manager.setOriginHostIds(hostIds);
  }, [manager, hostIds]);
  useEffect(() => {
    if (snapshot.initialHistoryCaughtUp)
      reconcileCommGraphCloudAuthorityCursor(epicId, snapshot.events);
  }, [epicId, snapshot]);
  // Timeline, camera and source navigation remain available to viewers.
  return (
    <div data-pane-navigation="" className="h-full min-h-0">
      <CommGraphContent {...props} snapshot={composed} agents={nodes} />
    </div>
  );
}

function Graph({
  manager,
  live,
  paint,
  ...tile
}: CommGraphTileProps & {
  manager: CommGraphCloudSubscriptionManager;
  live: boolean;
  paint: () => void;
}) {
  const subscribe = useCallback(
    (listener: () => void) => manager.subscribe(listener),
    [manager],
  );
  const snapshot = useSyncExternalStore(subscribe, () => manager.getSnapshot());
  const readable =
    snapshot.events.length > 0 || snapshot.initialHistoryCaughtUp;
  useLayoutEffect(() => {
    if (!live && readable) paint();
  }, [live, paint, readable]);
  if (live)
    return <LiveGraph {...tile} manager={manager} snapshot={snapshot} />;
  if (!readable) return null;
  return (
    <section
      className="h-full overflow-auto p-6"
      data-open-inert=""
      data-pane-read=""
    >
      <h2>Communication</h2>
      {snapshot.events.length === 0 && <p>No messages yet.</p>}
      {snapshot.events.slice(0, 24).map((event) => (
        <p key={event.eventId}>
          {event.senderAgentId} → {event.receiverAgentId} · {event.kind}
        </p>
      ))}
    </section>
  );
}

function ConfirmedRead({
  pane,
  record,
  taskReady,
}: {
  pane: SelectedPaneProps;
  record: InstalledRecord;
  taskReady: boolean;
}) {
  const { material } = record;
  const { node, onPaint, epicId, viewTabId, tileId, isActive } = pane;
  const live = pane.phase === "live" && taskReady;
  const address = positionKey(node.instanceId);
  if (node.type === "blank" && material.kind === "blank") {
    if (!taskReady) return null;
    return live ? (
      <PaneOpener
        epicId={epicId}
        tabId={viewTabId}
        groupId={tileId}
        active={isActive}
      />
    ) : (
      <ReadPaint paint={onPaint}>
        <p className="p-6">Empty pane</p>
      </ReadPaint>
    );
  }
  if (node.type === "deleted-artifacts" && material.kind === "deleted") {
    if (live)
      return <DeletedArtifactsTile node={node} openingId={pane.attemptId} />;
    return <DeletedReadSummary material={material} paint={onPaint} />;
  }
  if (
    !taskReady ||
    (node.type !== "file" && node.type !== "html") ||
    material.kind !== "artifact"
  )
    return null;
  if (live)
    return (
      <LiveObjectRead
        node={node}
        epicId={epicId}
        address={address}
        material={material}
      />
    );
  return (
    <ObjectPreview
      key={material.sha256}
      material={material}
      name={node.name}
      paint={onPaint}
      onUnavailable={pane.onUnavailable ?? onPaint}
      address={address}
      file={node.type === "file"}
    />
  );
}

function DeletedReadSummary({
  material,
  paint,
}: {
  material: Extract<InstalledRecord["material"], { kind: "deleted" }>;
  paint: () => void;
}) {
  return (
    <ReadPaint paint={paint}>
      <section
        data-open-inert=""
        data-pane-read=""
        className="h-full overflow-auto p-6"
      >
        <h2>Deleted artifacts</h2>
        <p className="whitespace-pre-wrap">
          {material.text || "No deleted artifacts"}
        </p>
        {material.truncated ? <p>Showing the first 24 items</p> : null}
      </section>
    </ReadPaint>
  );
}

type ObjectMaterial = Extract<
  InstalledRecord["material"],
  { kind: "artifact" }
>;

function LiveObjectRead({
  node,
  epicId,
  address,
  material,
}: Pick<Parameters<typeof ObjectArtifactTile>[0], "node" | "epicId"> & {
  address: string;
  material: ObjectMaterial;
}) {
  const openingFile = useMemo(
    () =>
      node.type === "file" ? openingFileSeed(address, material) : undefined,
    [node.type, address, material],
  );
  return (
    <ObjectArtifactTile node={node} epicId={epicId} openingFile={openingFile} />
  );
}

function openingFileSeed(address: string, material: ObjectMaterial) {
  if (material.text === null) return undefined;
  const saved = recordPosition(address);
  return {
    sha256: material.sha256,
    byteLength: material.byteLength,
    mediaType: material.mediaType,
    text: material.text,
    scrollTop: saved?.anchor === material.sha256 ? saved.offset : 0,
    onScrollTop: (top: number) =>
      rememberPosition(address, { anchor: material.sha256, offset: top }),
  };
}

function ReadPaint({
  paint,
  children,
}: {
  paint: () => void;
  children: React.ReactNode;
}) {
  useLayoutEffect(paint, [paint]);
  return children;
}

function ObjectPreview({
  material,
  name,
  paint,
  onUnavailable,
  address,
  file,
}: {
  material: ObjectMaterial;
  name: string;
  paint: SelectedPaneProps["onPaint"];
  onUnavailable: () => void;
  address: string;
  file: boolean;
}) {
  const [decodeFailed, setDecodeFailed] = useState(false);
  const image = material.mediaType.startsWith("image/");
  const text = useMemo(() => {
    if (material.text === null || image || !file) return null;
    const bytes = new TextEncoder().encode(material.text);
    return new TextDecoder().decode(bytes.subarray(0, TEXT_PREVIEW_BYTES));
  }, [file, image, material.text]);
  if (decodeFailed || !file || material.text === null)
    return (
      <ReadPaint paint={decodeFailed ? onUnavailable : paint}>
        <p className="p-6">Opening {name}…</p>
      </ReadPaint>
    );
  if (image)
    return (
      <img
        data-open-inert=""
        data-artifact-inert-image=""
        className="size-full object-contain"
        src={"data:" + material.mediaType + ";base64," + material.text}
        alt={name}
        onLoad={() => paint()}
        onError={() => setDecodeFailed(true)}
      />
    );
  const saved = recordPosition(address);
  return (
    <ReadPaint paint={paint}>
      <div data-open-inert="" className="flex h-full min-h-0 flex-col">
        <FileTextPreview
          text={text}
          truncated={material.byteLength > TEXT_PREVIEW_BYTES}
          scrollTop={
            saved?.anchor === material.sha256 ? saved.offset : undefined
          }
          onScrollTop={(top) =>
            rememberPosition(address, { anchor: material.sha256, offset: top })
          }
        />
      </div>
    </ReadPaint>
  );
}

function Preview({
  pane,
  rows,
  address,
  anchor,
}: {
  pane: SelectedPaneProps;
  rows: Rows;
  address: string;
  anchor: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { onPaint } = pane;
  useLayoutEffect(() => {
    const saved = recordPosition(address);
    if (root.current && saved?.anchor === anchor)
      root.current.scrollTop = Math.max(0, saved.offset);
    onPaint();
  }, [address, anchor, onPaint]);
  if (pane.node.type === "canvas") return <BoardOutline rows={rows} />;
  return (
    <div
      ref={root}
      className="h-full overflow-auto px-6"
      data-pane-read=""
      onScroll={(event) =>
        rememberPreviewScroll(address, anchor, event.currentTarget)
      }
    >
      {rows.map((row) => (
        <p
          key={row.id}
          className="mx-auto min-h-6 max-w-prose whitespace-pre-wrap break-words py-2"
        >
          {row.text}
        </p>
      ))}
    </div>
  );
}

function previewRows(
  preview: SelectedPaneProps["preview"],
  target: string | null,
  canvas: boolean,
  blocked: boolean,
) {
  if (blocked || preview?.content.kind !== "artifact" || preview.cut.empty)
    return null;
  const { rows } = preview.content;
  const first = rows.at(0);
  const { anchor } = preview.cut;
  if (
    !first ||
    anchor.slice(65) !== first.id ||
    !/^[a-f0-9]{64}\//u.test(anchor)
  )
    return null;
  if (target !== null && (canvas ? first.id : anchor) !== target) return null;
  if (
    canvas
      ? !rows.some(
          (row) => row.id.startsWith("board:") || row.id.startsWith("note:"),
        )
      : !first.id.startsWith("block:")
  )
    return null;
  return { rows, anchor };
}

function InstalledBody({
  pane,
  handle,
  id,
  address,
}: {
  pane: SelectedPaneProps;
  handle: OpenEpicStoreHandle;
  id: string;
  address: string;
}) {
  const { node, viewTabId, tileId, isActive, onPaint } = pane;
  const live = pane.phase === "live";
  const args = { viewTabId, tileId, isActive: live && isActive };
  switch (node.type) {
    case "canvas":
      return live ? (
        <ObjectArtifactTile node={node} epicId={pane.epicId} />
      ) : (
        <ConfirmedCanvas
          handle={handle}
          id={id}
          address={address}
          paint={onPaint}
        />
      );
    case "spec":
      return <SpecTile {...args} node={node} />;
    case "story":
      return <StoryTile {...args} node={node} />;
    case "ticket":
      return <TicketTile {...args} node={node} />;
    case "review":
      return <ReviewTile {...args} node={node} />;
    default:
      return null;
  }
}

function Body({
  pane,
  handle,
  id,
}: {
  pane: SelectedPaneProps;
  handle: OpenEpicStoreHandle;
  id: string;
}) {
  const {
    node,
    phase,
    cut,
    authoritative,
    preview,
    discard,
    request,
    onPaint,
  } = pane;
  const held = useHeldEpicArtifactBody(id);
  const dirty = useEpicStore((s) => s.isDirty || s.unsyncedQueueSize > 0);
  const address = positionKey(node.instanceId);
  const live = phase === "live";
  const target =
    request.resource.kind === "artifact" ? request.resource.target : null;
  const anchor = cut?.anchor ?? "document";
  const context = useMemo(
    () => ({ key: address, anchor, live, paint: onPaint }),
    [address, anchor, live, onPaint],
  );
  useLayoutEffect(() => {
    openRecordBody(pane, handle);
    if (live)
      activateOpeningArtifact(pane.client, pane.epicId, id, pane.signal);
  }, [pane, handle, id, live]);
  const previewData = previewRows(
    preview,
    target,
    node.type === "canvas",
    dirty || held !== null,
  );
  useLayoutEffect(() => {
    if (phase === "preview" && !previewData) discard();
  }, [phase, discard, previewData]);
  if (phase === "preview" && previewData)
    return <Preview pane={pane} address={address} {...previewData} />;
  if (!cut || authoritative !== handle) return null;
  return (
    <RecordOpeningContext value={context}>
      {node.type !== "canvas" && target && target !== anchor ? (
        <p role="status">
          The document changed. The saved block could not be verified.
        </p>
      ) : null}
      <div inert={!live} className="h-full min-h-0 flex-1">
        <InstalledBody pane={pane} handle={handle} id={id} address={address} />
      </div>
    </RecordOpeningContext>
  );
}

function CanvasOpening({
  pane,
  handle,
}: {
  pane: SelectedPaneProps;
  handle: OpenEpicStoreHandle | null;
}) {
  const status = useHostRecordsHubQuery(useTabHostId());
  const recordsHub = status.data?.recordsHub ?? null;
  const { fail, discard, phase, node, authoritative, cut, onPaint } = pane;
  // A canvas created on records can have no Yjs room at all.
  useLayoutEffect(() => {
    if (recordsHub === null && status.isError) fail();
    if (!recordsHub) return;
    if (phase === "preview") discard();
    if (handle) openRecordsCanvas(pane, handle);
  }, [recordsHub, status.isError, fail, handle, phase, discard, pane]);
  if (recordsHub === null) return null;
  if (!handle)
    return !recordsHub && phase === "preview" ? (
      <BeforeTaskSnapshot pane={pane} />
    ) : null;
  if (!recordsHub) return <Body pane={pane} handle={handle} id={node.id} />;
  if (
    node.type !== "canvas" ||
    !cut ||
    !(authoritative instanceof RecordsCanvasLayoutStore) ||
    !authoritative.isActive()
  )
    return null;
  const address = positionKey(node.instanceId);
  const live = phase === "live";
  return (
    <RecordOpeningContext
      value={{ key: address, anchor: cut.anchor, live, paint: onPaint }}
    >
      <div inert={!live} className="h-full min-h-0 flex-1">
        {live ? (
          <ObjectArtifactTile
            node={node}
            epicId={pane.epicId}
            openingLayout={authoritative}
          />
        ) : (
          <ReadPaint paint={onPaint}>
            <CanvasPage
              layout={authoritative.getSnapshot().layout}
              address={address}
            />
          </ReadPaint>
        )}
      </div>
    </RecordOpeningContext>
  );
}

function BeforeTaskSnapshot({ pane }: { pane: SelectedPaneProps }) {
  const { resource } = pane.request;
  const { epicId, preview, node, discard } = pane;
  const id = resource.kind === "artifact" ? resource.artifactId : null;
  const target = resource.kind === "artifact" ? resource.target : null;
  const pristine =
    id !== null &&
    !epicHasUnsyncedEdits(epicId) &&
    !getOpenEpicRegistry().heldArtifactBody(epicId, id);
  const data = previewRows(preview, target, node.type === "canvas", !pristine);
  useLayoutEffect(() => {
    if (preview && !data) discard();
  }, [preview, data, discard]);
  if (!data) return null;
  return (
    <Preview pane={pane} address={positionKey(node.instanceId)} {...data} />
  );
}

function useStageRecordRead(
  pane: SelectedPaneProps,
  handle: OpenEpicStoreHandle | null,
  wrongTask: boolean,
) {
  const { pendingRead, signal, stage, fail, opening } = pane;
  useEffect(() => {
    if (
      !pendingRead ||
      signal.aborted ||
      wrongTask ||
      (!handle && pendingRead.material.kind !== "deleted")
    )
      return;
    let active = true;
    void stageRecordRead(pane, handle)
      .then((value) => {
        if (!active || signal.aborted || !opening.permits()) return;
        if (value) stage(pendingRead.read, value);
        else fail();
      })
      .catch(() => {
        if (active && !signal.aborted) fail();
      });
    return () => {
      active = false;
    };
  }, [pane, handle, wrongTask, pendingRead, signal, stage, fail, opening]);
}

export function RecordOpeningSurface(pane: SelectedPaneProps) {
  const handle = useMaybeOpenEpicHandle();
  const user = useAuthStore(signedInUserId);
  const { epicId, request, fail, signal } = pane;
  const wrongTask =
    handle !== null &&
    (handle.userId !== user ||
      handle.epicId !== epicId ||
      (request.resource.kind !== "graph" &&
        handle.hostId !== (request.hostId ?? POOL_HOST_ID)));
  useLayoutEffect(() => {
    if (wrongTask) fail();
  }, [wrongTask, fail]);
  useStageRecordRead(pane, wrongTask ? null : handle, wrongTask);
  if (signal.aborted || wrongTask) return null;
  return <RecordContent pane={pane} handle={handle} />;
}

function RecordContent({
  pane,
  handle,
}: {
  pane: SelectedPaneProps;
  handle: OpenEpicStoreHandle | null;
}) {
  const { node, phase, authoritative, request } = pane;
  if (node.type === "canvas")
    return <CanvasOpening pane={pane} handle={handle} />;
  if (
    node.type === "comm-graph" &&
    authoritative instanceof CommGraphCloudSubscriptionManager
  )
    return (
      <Graph
        manager={authoritative}
        node={node}
        viewTabId={pane.viewTabId}
        live={phase === "live" && handle !== null}
        paint={pane.onPaint}
      />
    );
  if (authoritative instanceof InstalledRecord)
    return (
      <ConfirmedRead
        pane={pane}
        record={authoritative}
        taskReady={handle !== null}
      />
    );
  if (!handle && phase === "preview") return <BeforeTaskSnapshot pane={pane} />;
  if (!handle) return null;
  if (request.resource.kind === "artifact" && !request.resource.read)
    return (
      <Body pane={pane} handle={handle} id={request.resource.artifactId} />
    );
  return null;
}
