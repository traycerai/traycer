import {
  PresentationCommentContext,
  usePresentationCommentScope,
} from "../pptx-preview/pptx-comment-context";
import { FileArtifactViewer } from "./file-artifact-viewer";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import {
  CanvasArtifactSurface,
  IndexedCanvasArtifactSurface,
  type CanvasBoards,
} from "@/components/canvas-artifact/canvas-artifact-surface";
import { useCanvasLayoutDemand } from "@/components/canvas-artifact/use-canvas-layout";
import { HtmlArtifactDownloadMenuItem } from "@/components/html-artifact/html-artifact-download-button";
import { HtmlArtifactVersionPicker } from "@/components/html-artifact/html-artifact-version-picker";
import { FileArtifactVersionPicker } from "./file-artifact-version-picker";
import {
  projectedHtmlArtifactSelection,
  useEpicHtmlArtifactVersion,
  type HtmlArtifactVersionState,
} from "@/hooks/epic/use-epic-html-artifact-version";
import {
  useEpicFileArtifactVersion,
  type FileArtifactVersionState,
} from "@/hooks/epic/use-epic-file-artifact-version";
import {
  useIndexArtifactContent,
  useIndexPagePlacement,
  type IndexArtifactContent,
  type PagePlacement,
  type IndexContentReader,
  type IndexShownContent,
} from "@/hooks/epic/use-index-artifact-content";
import { HtmlArtifactFrame } from "@/components/html-artifact/html-artifact-frame";
import {
  HtmlArtifactCommentSurface,
  HtmlArtifactOlderVersionComments,
} from "@/components/html-artifact/html-artifact-comment-surface";
import { HtmlArtifactLinks } from "@/components/html-artifact/html-artifact-links";
import { isMobileApp } from "@/lib/mobile-app";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useMemo, useState, type ReactNode } from "react";
import type {
  EpicIndexLocalHead,
  EpicIndexLocalObjectRef,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import { htmlArtifactVersionIdentity } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ArtifactHead } from "@traycer/protocol/persistence/epic/artifacts";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  useArtifactById,
  useEpicArtifactBodyLease,
} from "@/lib/epic-selectors";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import {
  artifactFileName,
  artifactSourcePathsFor,
} from "@/lib/artifacts/artifact-object-paths";
import {
  indexArtifactOwnSegment,
  indexArtifactSourcePaths,
  indexArtifactTreePath,
} from "@/lib/artifacts/index-artifact-paths";
import {
  useStableOutsideReferenceResolver,
  type OutsideLookup,
} from "@/lib/artifacts/use-stable-outside-reference-resolver";
import type {
  ArtifactManifest,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { isArtifactPath } from "@/lib/sandbox/artifact-serving/artifact-address";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { IndexPinContentWithRefs } from "@/stores/epics/artifact-index/artifact-index-store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

type ArtifactSource = Extract<SandboxSource, { kind: "artifact" }>;

/** A head a content pin answers: `confirmed`, or `local`. */
type ShownHead = ArtifactHead | EpicIndexLocalHead;

const noop = (): void => undefined;

/** An indexed task's outside references resolve on the lane, never here. */
const NO_PROJECTED_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };

export function ObjectArtifactTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
}) {
  const indexed = useArtifactIndexSession() !== null;
  if (indexed && props.node.type === "html")
    return <IndexedHtmlTile node={props.node} epicId={props.epicId} />;
  if (indexed && props.node.type === "file")
    return <IndexedFileTile node={props.node} epicId={props.epicId} />;
  if (indexed && props.node.type === "canvas")
    return <IndexedCanvasTile node={props.node} epicId={props.epicId} />;
  return (
    <ProjectedObjectArtifactTile node={props.node} epicId={props.epicId} />
  );
}

/** Reads through the tile's own host, as captured versions are read. */
function useTabHostReadSpan(epicId: string): ArtifactReadSpan {
  const client = useTabHostClient();
  return useMemo(
    () =>
      createHostObjectReader({
        epicId,
        request: (method, params, signal) =>
          client === null
            ? Promise.resolve({ kind: "unavailable", reason: "missing" })
            : client.requestWithSignal(method, params, signal),
      }),
    [client, epicId],
  );
}

/** Whether this app draws canvases, and whether only to view them. */
function useCanvasPlatform(): {
  readonly draws: boolean;
  readonly viewOnly: boolean;
} {
  const runnerHost = useRunnerHostOrNull();
  const mobile = isMobileApp();
  const desktop =
    runnerHost !== null && resolveDesktopPlatform(runnerHost) !== null;
  return { draws: mobile || desktop, viewOnly: mobile };
}

function ProjectedObjectArtifactTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
}) {
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const canvas = useCanvasPlatform();
  const artifact = useArtifactById(props.node.id);
  const version = useEpicHtmlArtifactVersion({
    epicId: props.epicId,
    node: props.node,
    html: artifact?.kind === "html",
    live: projectedHtmlArtifactSelection(artifact),
  });
  const fileVersion = useEpicFileArtifactVersion({
    epicId: props.epicId,
    node: props.node,
    file: artifact?.kind === "file",
    live: projectedFileObject(artifact),
  });
  const commentScope = usePresentationCommentScope(
    props.epicId,
    props.node,
    viewTabId,
    fileVersion,
  );
  // An open html tile holds the same body lease a markdown tile holds, even
  // though it reads no body document: on the host that lease is the demand
  // that runs the epic's file work, so the folder on disk is captured and a
  // collaborator's head is materialised while the artifact is being looked
  // at. Without it a chat-only task never captures a hand-written folder. A
  // canvas tile leases through its surface; a presentation needs only its comment room.
  useEpicArtifactBodyLease(artifact?.kind === "html" ? artifact.id : null);
  const artifacts = useEpicStore((state) => state.artifacts);
  const readSpan = useTabHostReadSpan(props.epicId);
  const latest = version.selectedVersion === null;
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    artifacts,
    props.epicId,
    latest ? "live" : "none",
  );
  const source = useMemo<SandboxSource | null>(() => {
    if (artifact?.kind !== "html" || version.manifest === null) return null;
    const paths = artifactSourcePathsFor(artifact, artifacts);
    if (paths === null) return null;
    return {
      kind: "artifact",
      artifactId: artifact.id,
      manifest: version.manifest,
      readSpan,
      resolveOutsideReference,
      ...paths,
      entryPath: version.entryPath ?? paths.entryPath,
    };
  }, [
    artifact,
    artifacts,
    readSpan,
    resolveOutsideReference,
    version.manifest,
    version.entryPath,
  ]);
  if (artifact === null) return <ArtifactUnavailable />;
  if (artifact.kind === "file" && fileVersion.object !== null) {
    return (
      <PresentationCommentContext value={commentScope}>
        <FileArtifactViewer
          key={`${artifact.id}:${fileVersion.object.sha256}`}
          epicId={props.epicId}
          hostId={hostId}
          name={artifactFileName(artifact)}
          object={fileVersion.object}
          readSpan={readSpan}
          guard={null}
          toolbarControls={<FileArtifactVersionPicker version={fileVersion} />}
        />
      </PresentationCommentContext>
    );
  }
  if (artifact.kind === "canvas") {
    if (!canvas.draws) return <CanvasNeedsApp />;
    return (
      <CanvasTileSurface
        tileId={props.node.instanceId}
        epicId={props.epicId}
        artifactId={artifact.id}
        title={artifact.title}
        viewOnly={canvas.viewOnly}
      >
        <CanvasArtifactSurface
          epicId={props.epicId}
          artifactId={artifact.id}
          artifact={artifact}
          viewOnly={canvas.viewOnly}
        />
      </CanvasTileSurface>
    );
  }
  if (source?.kind === "artifact")
    return (
      <HtmlTileBody
        node={props.node}
        epicId={props.epicId}
        source={source}
        title={artifact.title}
        version={version}
        pagePlacement={null}
      />
    );
  return <ArtifactMetadata artifact={artifact} />;
}

function projectedFileObject(
  artifact: ArtifactProjection | null,
): EpicIndexLocalObjectRef | null {
  return artifact?.kind === "file" ? (artifact.object ?? null) : null;
}

/** A served html artifact, with its versions, links and comments. */
function HtmlTileBody(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly source: ArtifactSource;
  readonly title: string;
  readonly version: HtmlArtifactVersionState;
  /** Where the page is held to be; see `HtmlArtifactLinks`. */
  readonly pagePlacement: PagePlacement | null;
}) {
  const { node, epicId, source, title, version, pagePlacement } = props;
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const toolbarControls = <HtmlArtifactVersionPicker version={version} />;
  const menuItems = (
    <HtmlArtifactDownloadMenuItem
      source={source}
      title={title}
      hostId={hostId}
    />
  );
  // Comments anchor to the live page: an older version is read-only here.
  // Its links still open what they name in the tree as it is now.
  if (viewTabId === null || version.selectedVersion !== null)
    return (
      <HtmlArtifactLinks
        epicId={epicId}
        viewTabId={viewTabId}
        pagePlacement={pagePlacement}
      >
        <HtmlArtifactFrame
          key={node.id}
          source={source}
          title={title}
          toolbarControls={
            <>
              {toolbarControls}
              <HtmlArtifactOlderVersionComments viewTabId={viewTabId} />
            </>
          }
          menuItems={menuItems}
        />
      </HtmlArtifactLinks>
    );
  return (
    <HtmlArtifactLinks
      epicId={epicId}
      viewTabId={viewTabId}
      pagePlacement={pagePlacement}
    >
      <HtmlArtifactCommentSurface
        draftOwner={node.instanceId}
        key={node.id}
        epicId={epicId}
        artifactId={node.id}
        artifactTitle={title}
        hostId={hostId}
        viewTabId={viewTabId}
        source={source}
        caption={null}
        height={null}
        className="h-full w-full"
        onSize={noop}
        onStatus={noop}
        toolbarControls={toolbarControls}
        menuItems={menuItems}
        raiseToComment={false}
        commentable
      />
    </HtmlArtifactLinks>
  );
}

/**
 * The manifest of `head` as a page serves it, kept across answers that name
 * the same files: an answer that only restates them (`confirmed` after
 * `local`, a later capture time) reloads nothing.
 */
function useServedManifest(head: ShownHead | null): ArtifactManifest | null {
  const fresh = useMemo(
    () =>
      head === null
        ? null
        : {
            files: Object.fromEntries(
              Object.entries(head.files).map(
                ([path, { sha256, byteLength, mediaType }]) => [
                  path,
                  { sha256, byteLength, mediaType },
                ],
              ),
            ),
          },
    [head],
  );
  const [kept, setKept] = useState(fresh);
  const same =
    kept === fresh ||
    (kept !== null && fresh !== null && sameServedFiles(kept, fresh));
  if (!same) setKept(fresh);
  return same ? kept : fresh;
}

function sameServedFiles(a: ArtifactManifest, b: ArtifactManifest): boolean {
  const paths = Object.keys(a.files);
  if (paths.length !== Object.keys(b.files).length) return false;
  return paths.every((path) => {
    if (!Object.hasOwn(b.files, path)) return false;
    const before = a.files[path];
    const after = b.files[path];
    return (
      before.sha256 === after.sha256 &&
      before.byteLength === after.byteLength &&
      before.mediaType === after.mediaType
    );
  });
}

/** The current row of `content`, where the pin has answered with one. */
function rowOf(
  content: IndexArtifactContent | null,
): EpicIndexPinnedRow | null {
  return content?.state === "shown" || content?.state === "unavailable"
    ? content.row
    : null;
}

/** The head a shown answer carries. */
function shownHeadOf(content: IndexArtifactContent | null): ShownHead | null {
  return content?.state === "shown" &&
    content.shown.content.refs.refs === "head"
    ? content.shown.content.refs.head
    : null;
}

/** What a served page needs from one shown answer, kept while it holds. */
interface ServedHead {
  readonly manifest: ArtifactManifest;
  readonly treePath: string;
  readonly entryPath: string;
  readonly readSpan: ArtifactReadSpan;
}

/**
 * The shown answer's head, mounted where its own row places it and read
 * through its reader.
 */
function useServedHead(
  content: IndexArtifactContent | null,
  head: ShownHead | null,
): ServedHead | null {
  const manifest = useServedManifest(head);
  const shown = content?.state === "shown" ? content.shown : null;
  const paths = shown === null ? null : indexArtifactSourcePaths(shown.row);
  const treePath = paths?.treePath ?? null;
  const entryPath = paths?.entryPath ?? null;
  const readSpan = shown?.reader.readSpan ?? null;
  return useMemo(
    () =>
      manifest === null ||
      treePath === null ||
      entryPath === null ||
      readSpan === null ||
      !sandboxCanMount(treePath, entryPath)
        ? null
        : { manifest, treePath, entryPath, readSpan },
    [manifest, treePath, entryPath, readSpan],
  );
}

/**
 * Whether the sandbox can mount a page at `treePath` and open `entryPath`
 * there: the index names longer paths than the sandbox serves.
 */
function sandboxCanMount(treePath: string, entryPath: string): boolean {
  return (
    (treePath === "" || isArtifactPath(treePath)) &&
    isArtifactPath(treePath === "" ? entryPath : `${treePath}/${entryPath}`)
  );
}

/** Whether `content` shows the pin's answer rather than content kept from an earlier one. */
function showsAnswer(content: IndexArtifactContent | null): boolean {
  return content?.state === "shown" && content.shown.answered;
}

/** Content a tile showed as Latest on the pin's live answer, and what it was shown under. */
interface LatestShown {
  readonly scope: string;
  readonly content: IndexPinContentWithRefs;
  /** The version the tab had chosen, `null` for none. */
  readonly selection: string | null;
}

/**
 * Whether a tile keeps showing Latest while its pin waits for its next
 * answer: only the content it showed as Latest on the pin's live answer,
 * under the same reader and the same chosen version, so nothing is mounted
 * or read again. A previous answer alone never makes Latest: a new mount, a
 * new choice, a new reader, or a tile that showed a capture takes it as kept
 * content. `settle` is told, once the version is chosen, whether this render
 * shows Latest.
 */
function useLatestThroughGap(
  content: IndexArtifactContent | null,
  selection: string | null,
): {
  readonly continuing: boolean;
  readonly settle: (latest: boolean) => void;
} {
  const [kept, setKept] = useState<LatestShown | null>(null);
  const shown = content?.state === "shown" ? content.shown : null;
  const same =
    shown !== null &&
    kept !== null &&
    kept.scope === shown.reader.scope &&
    kept.content === shown.content &&
    kept.selection === selection;
  const continuing = same && shown.awaiting;
  return {
    continuing,
    settle: (latest) => {
      let next: LatestShown | null = continuing ? kept : null;
      if (shown?.answered === true)
        next = same
          ? kept
          : { scope: shown.reader.scope, content: shown.content, selection };
      if (!latest) next = null;
      if (next !== kept) setKept(next);
    },
  };
}

/**
 * How a page looks outside its artifact: a captured version not at all, the
 * pin's answer against the tree as it is now, and content not answered now
 * not until the pin answers, since its location may be stale.
 */
function outsideLookupFor(latest: boolean, answered: boolean): OutsideLookup {
  if (!latest) return "none";
  return answered ? "live" : "paused";
}

/**
 * An html artifact on a task read through the index lane: its head, mount
 * folder and entry page from one content pin answer, read through the task
 * session's requester. A captured version keeps its own manifest and entry
 * page, read through the tile's host with no outside lookup.
 */
function IndexedHtmlTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
}) {
  const { node, epicId } = props;
  useEpicArtifactBodyLease(node.id);
  const content = useIndexArtifactContent(node.id);
  const head = shownHeadOf(content);
  const served = useServedHead(content, head);
  const capturedAt = head?.capturedAt ?? null;
  const answered = showsAnswer(content);
  const pinned = node.htmlVersion ?? null;
  const gap = useLatestThroughGap(
    content,
    pinned === null ? null : htmlArtifactVersionIdentity(pinned),
  );
  // Only an answered head is what the artifact serves now, or one this tile
  // showed answered while the pin waits for its next answer: a kept one is
  // drawn, but a tab's chosen capture is never taken for it.
  const latest = answered || gap.continuing;
  const live = useMemo(
    () =>
      !latest || served === null || capturedAt === null
        ? null
        : {
            manifest: { files: served.manifest.files, capturedAt },
            entryPath: served.entryPath,
          },
    [latest, served, capturedAt],
  );
  const version = useEpicHtmlArtifactVersion({
    epicId,
    node,
    html: true,
    live,
  });
  const selected = version.selectedVersion;
  gap.settle(selected === null);
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    NO_PROJECTED_ARTIFACTS,
    epicId,
    outsideLookupFor(selected === null, answered),
  );
  const tabReadSpan = useTabHostReadSpan(epicId);
  const row = rowOf(content);
  const capturedTreePath =
    row === null ? null : (indexArtifactSourcePaths(row)?.treePath ?? null);
  const captured = useMemo(
    (): ServedHead | null =>
      selected === null ||
      capturedTreePath === null ||
      !sandboxCanMount(capturedTreePath, selected.entryPath)
        ? null
        : {
            manifest: selected.manifest,
            treePath: capturedTreePath,
            entryPath: selected.entryPath,
            readSpan: tabReadSpan,
          },
    [selected, capturedTreePath, tabReadSpan],
  );
  const chosen = selected === null ? served : captured;
  const source = useMemo(
    (): ArtifactSource | null =>
      chosen === null
        ? null
        : {
            kind: "artifact",
            artifactId: node.id,
            ...chosen,
            resolveOutsideReference,
          },
    [chosen, node.id, resolveOutsideReference],
  );
  const pagePlacement = useIndexPagePlacement(node.id, source);
  if (content?.state === "closed") return <ArtifactUnavailable />;
  if (source === null || row === null)
    return <IndexedContentAbsent row={row} />;
  return (
    <HtmlTileBody
      node={node}
      epicId={epicId}
      source={source}
      title={row.artifact.title}
      version={version}
      pagePlacement={pagePlacement}
    />
  );
}

/**
 * A file artifact on a task read through the index lane: its object from one
 * content pin answer, read through the task session's requester. A captured
 * version is read through the tile's host.
 */
function IndexedFileTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
}) {
  const { node, epicId } = props;
  const tabHostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const content = useIndexArtifactContent(node.id);
  const shown = content?.state === "shown" ? content.shown : null;
  const pinned = node.fileVersion ?? null;
  const gap = useLatestThroughGap(
    content,
    pinned === null ? null : `${pinned.versionNumber}:${pinned.object.sha256}`,
  );
  const live =
    showsAnswer(content) || gap.continuing ? shownObjectOf(shown) : null;
  const listed = useEpicFileArtifactVersion({
    epicId,
    node,
    file: true,
    live,
  });
  // Through a gap the Latest the tile showed on the live answer stands,
  // whatever the history says meanwhile: only a live answer, a new choice or
  // a new reader decides again.
  const fileVersion: FileArtifactVersionState = gap.continuing
    ? {
        ...listed,
        selectedVersion: null,
        selectedVersionNumber: null,
        object: live,
      }
    : listed;
  gap.settle(fileVersion.selectedVersion === null);
  const commentScope = usePresentationCommentScope(
    epicId,
    node,
    viewTabId,
    fileVersion,
  );
  const tabReadSpan = useTabHostReadSpan(epicId);
  const row = rowOf(content);
  const viewed = viewedFile(fileVersion, shown, {
    hostId: tabHostId,
    readSpan: tabReadSpan,
  });
  if (content?.state === "closed") return <ArtifactUnavailable />;
  if (viewed === null || row === null)
    return <IndexedContentAbsent row={row} />;
  return (
    <PresentationCommentContext value={commentScope}>
      <FileArtifactViewer
        key={`${node.id}:${viewed.guard?.scope ?? ""}:${viewed.object.sha256}`}
        epicId={epicId}
        hostId={viewed.hostId}
        // A shown object is named by the row it was answered with: its
        // bytes are never given a later name.
        name={indexArtifactOwnSegment((viewed.row ?? row).artifact)}
        object={viewed.object}
        readSpan={viewed.readSpan}
        guard={viewed.guard}
        toolbarControls={<FileArtifactVersionPicker version={fileVersion} />}
      />
    </PresentationCommentContext>
  );
}

function shownObjectOf(
  shown: IndexShownContent | null,
): EpicIndexLocalObjectRef | null {
  return shown?.content.refs.refs === "object"
    ? shown.content.refs.object
    : null;
}

/**
 * The object a file tile shows and how it is read: a captured version
 * through the tile's host, named by the current row (`row` null); else the
 * shown object through its pin's reader, named by the row it was answered
 * with.
 */
function viewedFile(
  fileVersion: FileArtifactVersionState,
  shown: IndexShownContent | null,
  tabHost: { readonly hostId: string; readonly readSpan: ArtifactReadSpan },
): {
  readonly object: EpicIndexLocalObjectRef;
  readonly row: EpicIndexPinnedRow | null;
  readonly hostId: string;
  readonly readSpan: ArtifactReadSpan;
  readonly guard: IndexContentReader | null;
} | null {
  if (fileVersion.selectedVersion !== null)
    return fileVersion.object === null
      ? null
      : { object: fileVersion.object, row: null, ...tabHost, guard: null };
  const object = shownObjectOf(shown);
  if (shown === null || object === null) return null;
  const { reader } = shown;
  return {
    object,
    row: shown.row,
    hostId: reader.hostId,
    readSpan: reader.readSpan,
    guard: reader,
  };
}

/**
 * A canvas on a task read through the index lane: its boards from the head
 * of one content pin answer, mounted at the tree path that answer's own row
 * places it and read through the task session's requester; its layout from
 * the tab's host, as on any task. A canvas has no captured versions. Where
 * this app draws no canvas, only the artifact's row is pinned.
 */
function IndexedCanvasTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
}) {
  const canvas = useCanvasPlatform();
  if (!canvas.draws)
    return <IndexedCanvasNeedsApp artifactId={props.node.id} />;
  return (
    <IndexedCanvasContent
      node={props.node}
      epicId={props.epicId}
      viewOnly={canvas.viewOnly}
    />
  );
}

/** Whether `row` is still a canvas: an artifact replaced under the same id by another kind is not drawn as one. */
function isCanvasRow(row: EpicIndexPinnedRow): boolean {
  return row.artifact.kind === "canvas";
}

/** A canvas tile in an app that draws no canvas: its row says whether it is still one. */
function IndexedCanvasNeedsApp(props: { readonly artifactId: string }) {
  const view = useArtifactPin(props.artifactId, "row");
  if (
    view?.state === "deleted" ||
    view?.state === "unknownId" ||
    (view?.state === "live" && !isCanvasRow(view.row))
  )
    return <ArtifactUnavailable />;
  return <CanvasNeedsApp />;
}

function IndexedCanvasContent(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly viewOnly: boolean;
}) {
  const { node, epicId, viewOnly } = props;
  const content = useIndexArtifactContent(node.id);
  const boards = useIndexCanvasBoards(epicId, content);
  const row = rowOf(content);
  const canvas = row !== null && isCanvasRow(row);
  useCanvasLayoutDemand(canvas ? node.id : null);
  if (content?.state === "closed" || (row !== null && !canvas))
    return <ArtifactUnavailable />;
  if (boards === null || row === null)
    return <IndexedContentAbsent row={row} />;
  return (
    <CanvasTileSurface
      tileId={node.instanceId}
      epicId={epicId}
      artifactId={node.id}
      title={row.artifact.title}
      viewOnly={viewOnly}
    >
      <IndexedCanvasArtifactSurface
        epicId={epicId}
        artifactId={node.id}
        viewOnly={viewOnly}
        boards={boards}
      />
    </CanvasTileSurface>
  );
}

/**
 * A canvas's boards from the head its shown answer carries, kept with the
 * row that answer places it at and read through that answer's reader. Its
 * boards look outside it only while the pin answers live. `null` with
 * nothing to show, a head another kind of artifact was answered with, or a
 * head the sandbox cannot mount where it is placed.
 */
function useIndexCanvasBoards(
  epicId: string,
  content: IndexArtifactContent | null,
): CanvasBoards | null {
  const head = shownHeadOf(content);
  const shown = content?.state === "shown" ? content.shown : null;
  const canvas = shown !== null && isCanvasRow(shown.row);
  const manifest = useServedManifest(canvas ? head : null);
  const treePath = canvas ? indexArtifactTreePath(shown.row) : null;
  const readSpan = shown?.reader.readSpan ?? null;
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    NO_PROJECTED_ARTIFACTS,
    epicId,
    outsideLookupFor(true, showsAnswer(content)),
  );
  return useMemo(
    () =>
      manifest === null ||
      treePath === null ||
      readSpan === null ||
      !isArtifactPath(treePath)
        ? null
        : { manifest, treePath, readSpan, resolveOutsideReference },
    [manifest, treePath, readSpan, resolveOutsideReference],
  );
}

function CanvasNeedsApp() {
  return (
    <div className="p-4 text-muted-foreground">
      Open this canvas in the desktop or mobile app.
    </div>
  );
}

function ArtifactUnavailable() {
  return <div className="p-4 text-muted-foreground">Artifact unavailable.</div>;
}

/**
 * An indexed artifact with nothing to show yet: waiting for its pin's
 * answer, or, once answered, naming it and saying its content cannot be
 * shown here yet.
 */
function IndexedContentAbsent(props: {
  readonly row: EpicIndexPinnedRow | null;
}) {
  if (props.row === null)
    return (
      <div role="status" className="p-4 text-muted-foreground">
        Loading…
      </div>
    );
  const { artifact } = props.row;
  return (
    <div role="status" className="flex min-w-0 flex-col gap-2 p-4">
      <div className="truncate">
        {artifact.title || EPIC_NODE_LABELS[artifact.kind]}
      </div>
      <div className="text-sm text-muted-foreground">
        Its content can't be shown here yet.
      </div>
    </div>
  );
}

function ArtifactMetadata({
  artifact,
}: {
  readonly artifact: ArtifactProjection;
}) {
  const byteLength =
    artifact.object?.byteLength ??
    (artifact.head === undefined
      ? null
      : Object.values(artifact.head.files).reduce(
          (total, file) => total + file.byteLength,
          0,
        ));
  return (
    <div className="flex min-w-0 flex-col gap-2 p-4">
      <div className="truncate">
        {artifact.title || EPIC_NODE_LABELS[artifact.kind]}
      </div>
      <div className="text-sm text-muted-foreground">
        {EPIC_NODE_LABELS[artifact.kind]}
        {byteLength === null ? "" : ` · ${byteLength.toLocaleString()} bytes`}
      </div>
    </div>
  );
}

/** A canvas surface, with the selection a view tab comments and chats from. */
function CanvasTileSurface({
  tileId,
  epicId,
  artifactId,
  title,
  viewOnly,
  children,
}: {
  readonly epicId: string;
  readonly tileId: string;
  readonly artifactId: string;
  readonly title: string;
  readonly viewOnly: boolean;
  readonly children: ReactNode;
}) {
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  if (viewTabId === null) return children;
  return (
    <CanvasSelectionProvider
      draftOwner={tileId}
      epicId={epicId}
      artifactId={artifactId}
      artifactTitle={title}
      artifactType="canvas"
      hostId={hostId}
      viewTabId={viewTabId}
      viewOnly={viewOnly}
    >
      {children}
    </CanvasSelectionProvider>
  );
}
