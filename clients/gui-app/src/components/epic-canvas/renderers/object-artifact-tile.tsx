import { artifactIndexPinConfirmsAbsence } from "@/stores/epics/artifact-index/artifact-index-record-evidence";
import { DocumentSignInRequired } from "@/components/host/host-sign-in-again";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostNeedsSignIn } from "@/hooks/host/use-host-credential-status";
import {
  FileCommentContext,
  useFileCommentScope,
} from "../document-preview/file-comment-context";
import { FileArtifactViewer } from "./file-artifact-viewer";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { CanvasShareButtonContext } from "@/components/canvas-artifact/canvas-surface-context";
import {
  ArtifactShareAction,
  type ArtifactShareAppearance,
} from "@/components/epic-canvas/artifact-share/artifact-share-action";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import { CanvasBoardsSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import {
  useRecordedCanvasBoards,
  type CanvasFiles,
} from "@/components/canvas-artifact/use-recorded-canvas-boards";
import { HtmlArtifactDownloadMenuItem } from "@/components/html-artifact/html-artifact-download-button";
import {
  HtmlArtifactVersionMenuItem,
  HtmlArtifactVersionPicker,
} from "@/components/html-artifact/html-artifact-version-picker";
import { isPhoneOrTabletBrowser } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { FileArtifactVersionPicker } from "./file-artifact-version-picker";
import {
  projectedHtmlArtifactSelection,
  useEpicHtmlArtifactVersion,
  type HtmlArtifactVersionState,
  type LiveHtmlBundle,
} from "@/hooks/epic/use-epic-html-artifact-version";
import {
  useEpicFileArtifactVersion,
  type FileArtifactVersionState,
} from "@/hooks/epic/use-epic-file-artifact-version";
import {
  useDisplayedIndexArtifactContent,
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
import { SpriteSheetPreviewAction } from "@/components/html-artifact/sprite-sheet-preview-action";
import { HtmlArtifactLinks } from "@/components/html-artifact/html-artifact-links";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  EpicIndexLocalObjectRef,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import {
  useIndexHandOver,
  useReadsThroughIndex,
} from "@/hooks/epic/use-reads-through-index";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { artifactsAwaitIndex } from "@/lib/registries/artifact-index-seam";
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
  indexArtifactTreePath,
} from "@/lib/artifacts/index-artifact-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { isArtifactPath } from "@/lib/sandbox/artifact-serving/artifact-address";
import { createArtifactByteCache } from "@/lib/sandbox/artifact-serving/artifact-byte-cache";
import { artifactReadSpanFence } from "@/lib/sandbox/artifact-serving/artifact-server";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import {
  NO_PROJECTED_ARTIFACTS,
  indexTakesOver,
  mountedPage,
  outsideLookupFor,
  rowOf,
  shownHeadOf,
  showsAnswer,
  useLatestThroughGap,
  useServedHead,
  useServedManifest,
  useStableMount,
  type ServedHead,
} from "@/hooks/epic/use-index-served-head";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPinOn } from "@/stores/epics/artifact-index/use-artifact-pin";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

type ArtifactSource = Extract<SandboxSource, { kind: "artifact" }>;

const noop = (): void => undefined;

export function ObjectArtifactTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
}) {
  const { node, epicId } = props;
  const indexed = useReadsThroughIndex();
  const phone = useIsMobileViewport();
  const userId = useAuthStore(accountUserId);
  const artifact = useArtifactById(node.id);
  const kind = indexed || artifact === null ? node.type : artifact.kind;
  if (kind !== "file" && kind !== "html" && kind !== "canvas")
    return artifact === null ? (
      <ArtifactUnavailable />
    ) : (
      <ArtifactMetadata artifact={artifact} />
    );
  const Tile = TILES[kind];
  // Outside the viewer, which starts over with each version of a file.
  return (
    <ArtifactShareAction
      epicId={epicId}
      artifactId={node.id}
      appearance={shareAppearance(kind, phone)}
    >
      {(shareButton) => (
        <Tile
          // What a tile keeps on show is never another person's.
          key={JSON.stringify([userId, node.id])}
          node={node}
          epicId={epicId}
          shareButton={shareButton}
        />
      )}
    </ArtifactShareAction>
  );
}

/** A canvas's controls are icons, and an HTML artifact's sit in the phone's own bar. */
function shareAppearance(
  kind: keyof typeof TILES,
  phone: boolean,
): ArtifactShareAppearance {
  if (kind === "canvas") return "tool";
  return kind === "html" && phone ? "icon" : "text";
}

const TILES = { file: FileTile, html: HtmlTile, canvas: CanvasTile };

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

function useCanvasPlatform(): {
  readonly draws: boolean;
  readonly viewOnly: boolean;
} {
  const runnerHost = useRunnerHostOrNull();
  const mobile = isMobileApp();
  const desktop =
    runnerHost !== null && resolveDesktopPlatform(runnerHost) !== null;
  // The website draws where it has a pages site to serve the boards from, and
  // on a phone or tablet it does what the phone app does.
  const website = isWebApp() && (runnerHost?.sandboxArtifacts ?? null) !== null;
  return {
    draws: mobile || desktop || website,
    viewOnly: mobile || (website && isPhoneOrTabletBrowser()),
  };
}

/** A file's viewer starts over with its reader, so each way has its own. */
function FileTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly shareButton: ReactNode;
}) {
  return useReadsThroughIndex() ? (
    <IndexedFileTile {...props} />
  ) : (
    <RecordedFileTile {...props} />
  );
}

function RecordedFileTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly shareButton: ReactNode;
}) {
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const artifact = useRecordedArtifact(props.node.id, true)?.artifact ?? null;
  const readSpan = useTabHostReadSpan(props.epicId);
  const version = useEpicFileArtifactVersion({
    epicId: props.epicId,
    node: props.node,
    file: artifact?.kind === "file",
    live: projectedFileObject(artifact),
  });
  const commentScope = useFileCommentScope(
    props.epicId,
    props.node,
    viewTabId,
    version,
  );
  if (artifact === null) return <ArtifactUnavailable />;
  if (version.object === null) return <ArtifactMetadata artifact={artifact} />;
  return (
    <FileCommentContext value={commentScope}>
      <FileArtifactViewer
        key={`${artifact.id}:${version.object.sha256}`}
        epicId={props.epicId}
        scrollInstanceId={props.node.instanceId}
        hostId={hostId}
        name={artifactFileName(artifact)}
        object={version.object}
        readSpan={readSpan}
        guard={null}
        toolbarControls={
          <>
            <FileArtifactVersionPicker version={version} />
            {props.shareButton}
          </>
        }
      />
    </FileCommentContext>
  );
}

/** An artifact as the task's records have it, with the records around it. */
interface RecordedArtifact {
  readonly artifact: ArtifactProjection;
  readonly artifacts: ArtifactsSlice;
}

/**
 * The task's record of `artifactId`. A task read through its index records no
 * artifacts, nor does one not known yet to be, so there the last record stands
 * while a tile is still `drawn` from it. Key the caller by artifact: what is kept is not checked against it.
 */
function useRecordedArtifact(
  artifactId: string,
  drawn: boolean,
): RecordedArtifact | null {
  const noRecords = useMaybeEpicStore(artifactsAwaitIndex, false);
  const artifacts = useEpicStore((state) => state.artifacts);
  const artifact = useArtifactById(artifactId);
  const [last, setLast] = useState<RecordedArtifact | null>(null);
  let recorded = noRecords && drawn ? last : null;
  if (artifact !== null)
    recorded =
      last?.artifact === artifact && last.artifacts === artifacts
        ? last
        : { artifact, artifacts };
  if (recorded !== last) setLast(recorded);
  return recorded;
}

function projectedFileObject(
  artifact: ArtifactProjection | null,
): EpicIndexLocalObjectRef | null {
  return artifact?.kind === "file" ? (artifact.object ?? null) : null;
}

function OpeningPageNotice(props: { readonly hostId: string | null }) {
  const signIn = useHostNeedsSignIn(props.hostId);
  if (!signIn) return null;
  return (
    <div className="absolute inset-0 z-20 bg-background">
      <DocumentSignInRequired />
    </div>
  );
}

/** A new frame runs the new page's scripts, but its unchanged assets can
 * outlive the frame while the live reader still authorizes their hashes. */
function useHtmlFrameSource(source: ArtifactSource): ArtifactSource {
  const { readSpan, manifest } = source;
  const cache = useMemo(
    () =>
      artifactReadSpanFence(readSpan) === null
        ? null
        : createArtifactByteCache(readSpan),
    [readSpan],
  );
  // The frame owns cancellation. Outstanding readers still need the host's
  // unavailable result if their authority ended before the response.
  useEffect(() => () => cache?.retain(new Set()), [cache]);
  useEffect(() => {
    cache?.retain(
      new Set(Object.values(manifest.files).map((file) => file.sha256)),
    );
  }, [cache, manifest]);
  return useMemo(
    () => (cache === null ? source : { ...source, readSpan: cache.readSpan }),
    [cache, source],
  );
}

function HtmlTileBody(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly source: ArtifactSource;
  readonly readerHostId: string | null;
  readonly title: string;
  readonly version: HtmlArtifactVersionState;
  /** Where the page is held to be; see `HtmlArtifactLinks`. */
  readonly pagePlacement: PagePlacement | null;
  readonly shareButton: ReactNode;
}) {
  const { node, epicId, source, title, version, pagePlacement } = props;
  const frameSource = useHtmlFrameSource(source);
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const phone = useIsMobileViewport();
  // The phone's row has no room for a version control that says only Latest,
  // but an older version is always named in it.
  const toolbarControls = (
    <>
      {version.selectedVersion === null ? (
        <SpriteSheetPreviewAction taskId={epicId} source={source} />
      ) : null}
      {phone && version.selectedVersion === null ? null : (
        <HtmlArtifactVersionPicker version={version} />
      )}
      {props.shareButton}
    </>
  );
  const versionItem = <HtmlArtifactVersionMenuItem version={version} />;
  // By artifact, not by tile: opening it from the task's list again is a new
  // tile, and to the reader the same artifact.
  const keepPlaceFor = phone ? node.id : undefined;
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
          source={frameSource}
          title={title}
          toolbarControls={
            <>
              {toolbarControls}
              <HtmlArtifactOlderVersionComments viewTabId={viewTabId} />
            </>
          }
          menuItems={menuItems}
          versionItem={versionItem}
          openingNotice={<OpeningPageNotice hostId={props.readerHostId} />}
          keepPlaceFor={keepPlaceFor}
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
        source={frameSource}
        caption={null}
        onStatus={noop}
        toolbarControls={toolbarControls}
        menuItems={menuItems}
        versionItem={versionItem}
        openingNotice={<OpeningPageNotice hostId={props.readerHostId} />}
        keepPlaceFor={keepPlaceFor}
        raiseToComment={false}
        commentable
      />
    </HtmlArtifactLinks>
  );
}

/**
 * A chosen captured version, mounted by `row` ({@link mountedPage}) and read
 * through the tile's host; `null` with none chosen, or where it cannot mount.
 */
function useCapturedVersion(
  selected: HtmlArtifactVersionSelection | null,
  row: EpicIndexPinnedRow | null,
  readSpan: ArtifactReadSpan,
): (ServedHead & { readonly placedAt: string | null }) | null {
  const mount = useStableMount(
    selected === null || row === null
      ? null
      : mountedPage(row, selected.manifest.files, selected.entryPath),
  );
  return useMemo(
    () =>
      selected === null || mount === null
        ? null
        : { manifest: selected.manifest, ...mount, readSpan },
    [selected, mount, readSpan],
  );
}

/** An html artifact as the task's index has it. */
interface IndexedPage {
  readonly content: IndexArtifactContent | null;
  readonly served: ServedHead | null;
  /** Whether the pin's live answer is what `served` shows. */
  readonly answered: boolean;
  readonly live: LiveHtmlBundle | null;
  /** Told whether the tile draws Latest; see `useLatestThroughGap`. */
  readonly settle: (latest: boolean) => void;
}

/**
 * An html artifact on a task read through the index lane: its head, mount
 * folder and entry page from one content pin answer, read through the task
 * session's requester.
 */
function useIndexedPage(node: EpicArtifactRef): IndexedPage {
  const content = useDisplayedIndexArtifactContent(node.id);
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
      !latest || served === null
        ? null
        : {
            manifest: { files: served.manifest.files, capturedAt },
            entryPath: served.entryPath,
          },
    [latest, served, capturedAt],
  );
  return { content, served, answered, live, settle: gap.settle };
}

/** An html artifact's current version, by the way of reading that is drawn. */
interface HtmlHead {
  readonly recorded: RecordedArtifact | null;
  readonly index: IndexedPage;
  readonly byIndex: boolean;
  /** Whether it is known to be an html artifact, whose history is listed. */
  readonly html: boolean;
  readonly live: LiveHtmlBundle | null;
  readonly readSpan: ArtifactReadSpan;
}

function useHtmlHead(
  node: EpicArtifactRef,
  tabReadSpan: ArtifactReadSpan,
): HtmlHead {
  const handOver = useIndexHandOver();
  const recorded = useRecordedArtifact(node.id, handOver.keepsRecords);
  const recordedLive = projectedHtmlArtifactSelection(
    recorded?.artifact ?? null,
  );
  const index = useIndexedPage(node);
  const byIndex = handOver.settle({
    indexAnswered: indexTakesOver(index.content, "html"),
    recordsShow: recordedLive !== null,
  });
  return {
    recorded,
    index,
    byIndex,
    html: byIndex || recorded !== null,
    live: byIndex ? index.live : recordedLive,
    readSpan: (byIndex ? index.served?.readSpan : null) ?? tabReadSpan,
  };
}

/**
 * The files of the version on show, and the folder its links check. A version
 * keyed under an outer folder mounts there, but its links check the artifact's
 * own folder, and one whose folders no longer meet it opens none.
 */
function useHtmlPage(
  { recorded, index, byIndex }: HtmlHead,
  { manifest, entryPath, selectedVersion }: HtmlArtifactVersionState,
  tabReadSpan: ArtifactReadSpan,
): {
  readonly page: ServedHead | null;
  readonly mountedAt: { readonly treePath: string | null } | null;
} {
  const recordedPage = useMemo(
    () => recordedServedPage(recorded, { manifest, entryPath }, tabReadSpan),
    [recorded, manifest, entryPath, tabReadSpan],
  );
  const captured = useCapturedVersion(
    selectedVersion,
    rowOf(index.content),
    tabReadSpan,
  );
  if (byIndex && selectedVersion !== null)
    return {
      page: captured,
      mountedAt: captured && { treePath: captured.placedAt },
    };
  const page = byIndex ? index.served : recordedPage;
  return { page, mountedAt: page && { treePath: page.treePath } };
}

/** What an html tile draws, or what it says where there is no page to draw. */
type DrawnPage =
  | { readonly instead: ReactNode }
  | { readonly source: ArtifactSource; readonly title: string };

/**
 * An html artifact's tile, whichever way the task's artifacts are read: one
 * frame, so the page stays when the index takes over from the records. A
 * captured version keeps its own manifest and entry page, read through the
 * tile's host with no outside lookup.
 */
function HtmlTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly shareButton: ReactNode;
}) {
  const { node, epicId } = props;
  const sessionHostId = useEpicSessionHostId();
  const tabHostId = useTabHostId();
  const tabReadSpan = useTabHostReadSpan(epicId);
  const head = useHtmlHead(node, tabReadSpan);
  const { recorded, index, byIndex } = head;
  useEpicArtifactBodyLease(head.html ? node.id : null);
  const version = useEpicHtmlArtifactVersion({
    epicId,
    node,
    html: head.html,
    live: head.live,
    readers: { captured: tabReadSpan, live: head.readSpan },
  });
  const latest = version.selectedVersion === null;
  index.settle(byIndex && latest);
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    byIndex || recorded === null ? NO_PROJECTED_ARTIFACTS : recorded.artifacts,
    epicId,
    outsideLookupFor(latest, !byIndex || index.answered),
  );
  const { page, mountedAt } = useHtmlPage(head, version, tabReadSpan);
  const source = useMemo(
    (): ArtifactSource | null =>
      page === null
        ? null
        : {
            kind: "artifact",
            artifactId: node.id,
            manifest: page.manifest,
            treePath: page.treePath,
            entryPath: page.entryPath,
            readSpan: page.readSpan,
            resolveOutsideReference,
          },
    [page, node.id, resolveOutsideReference],
  );
  const pagePlacement = useIndexPagePlacement(node.id, mountedAt);
  const drawn = byIndex
    ? indexedDrawing(index.content, source)
    : recordedDrawing(recorded, source);
  if ("instead" in drawn) return drawn.instead;
  return (
    <HtmlTileBody
      readerHostId={byIndex && latest ? sessionHostId : tabHostId}
      node={node}
      epicId={epicId}
      source={drawn.source}
      title={drawn.title}
      version={version}
      pagePlacement={pagePlacement}
      shareButton={props.shareButton}
    />
  );
}

/** The version on show of a recorded html artifact, mounted by its record. */
function recordedServedPage(
  recorded: RecordedArtifact | null,
  version: Pick<HtmlArtifactVersionState, "manifest" | "entryPath">,
  readSpan: ArtifactReadSpan,
): ServedHead | null {
  if (recorded?.artifact.kind !== "html" || version.manifest === null)
    return null;
  const paths = artifactSourcePathsFor(recorded.artifact, recorded.artifacts);
  return paths === null
    ? null
    : {
        manifest: version.manifest,
        readSpan,
        ...paths,
        entryPath: version.entryPath ?? paths.entryPath,
      };
}

function recordedDrawing(
  recorded: RecordedArtifact | null,
  source: ArtifactSource | null,
): DrawnPage {
  if (recorded === null) return { instead: <ArtifactUnavailable /> };
  const { artifact } = recorded;
  return source === null
    ? { instead: <ArtifactMetadata artifact={artifact} /> }
    : { source, title: artifact.title };
}

function indexedDrawing(
  content: IndexArtifactContent | null,
  source: ArtifactSource | null,
): DrawnPage {
  if (content?.state === "closed") return { instead: <ArtifactUnavailable /> };
  const row = rowOf(content);
  return source === null || row === null
    ? { instead: <IndexedContentAbsent row={row} /> }
    : { source, title: row.artifact.title };
}

/**
 * A file artifact on a task read through the index lane: its object from one
 * content pin answer, read through the task session's requester. A captured
 * version is read through the tile's host.
 */
function IndexedFileTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly shareButton: ReactNode;
}) {
  const { node, epicId } = props;
  const tabHostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const content = useDisplayedIndexArtifactContent(node.id);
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
  const commentScope = useFileCommentScope(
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
    <FileCommentContext value={commentScope}>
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
        toolbarControls={
          <>
            <FileArtifactVersionPicker version={fileVersion} />
            {props.shareButton}
          </>
        }
      />
    </FileCommentContext>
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
 * A canvas's tile, whichever way the task's artifacts are read; its layout is
 * read from the tab's host either way. A canvas has no captured versions.
 * Where this app draws no canvas, only the artifact's row is pinned.
 */
function CanvasTile(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly shareButton: ReactNode;
}) {
  const canvas = useCanvasPlatform();
  const indexed = useReadsThroughIndex();
  const artifact = useArtifactById(props.node.id);
  if (canvas.draws)
    return <CanvasContent {...props} viewOnly={canvas.viewOnly} />;
  if (indexed) return <IndexedCanvasNeedsApp artifactId={props.node.id} />;
  return artifact === null ? <ArtifactUnavailable /> : <CanvasNeedsApp />;
}

/** Whether `row` is still a canvas: an artifact replaced under the same id by another kind is not drawn as one. */
function isCanvasRow(row: EpicIndexPinnedRow): boolean {
  return row.artifact.kind === "canvas";
}

/** A canvas tile in an app that draws no canvas: its row says whether it is still one. */
function IndexedCanvasNeedsApp(props: { readonly artifactId: string }) {
  const active = useArtifactIndexSession();
  const display = useArtifactIndexDisplaySession();
  const view = useArtifactPinOn(display, props.artifactId, "row");
  if (
    (active !== null && artifactIndexPinConfirmsAbsence(active, view?.state)) ||
    (view?.state === "live" && !isCanvasRow(view.row))
  )
    return <ArtifactUnavailable />;
  return <CanvasNeedsApp />;
}

/**
 * One canvas surface for both ways, so its boards, and what is selected and
 * open in it, stay when the index takes over from the records.
 */
function CanvasContent(props: {
  readonly node: EpicArtifactRef;
  readonly epicId: string;
  readonly viewOnly: boolean;
  readonly shareButton: ReactNode;
}) {
  const { node, epicId, viewOnly } = props;
  const handOver = useIndexHandOver();
  const recorded = useRecordedArtifact(node.id, handOver.keepsRecords);
  const recordedBoards = useRecordedCanvasBoards(epicId, node.id, recorded);
  const content = useDisplayedIndexArtifactContent(node.id);
  const indexedBoards = useIndexCanvasBoards(content);
  const byIndex = handOver.settle({
    indexAnswered: indexTakesOver(content, "canvas"),
    recordsShow: recorded?.artifact.head !== undefined,
  });
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    byIndex || recorded === null ? NO_PROJECTED_ARTIFACTS : recorded.artifacts,
    epicId,
    outsideLookupFor(true, !byIndex || showsAnswer(content)),
  );
  const row = rowOf(content);
  if (byIndex && (content?.state === "closed" || !mayBeCanvas(row)))
    return <ArtifactUnavailable />;
  const boards = byIndex ? indexedBoards : recordedBoards;
  const artifact = byIndex ? row?.artifact : recorded?.artifact;
  if (boards === null || artifact === undefined)
    return byIndex ? (
      <IndexedContentAbsent row={row} />
    ) : (
      <ArtifactUnavailable />
    );
  return (
    <CanvasTileSurface
      tileId={node.instanceId}
      epicId={epicId}
      artifactId={node.id}
      title={artifact.title}
      viewOnly={viewOnly}
      shareButton={props.shareButton}
    >
      <CanvasBoardsSurface
        epicId={epicId}
        artifactId={node.id}
        viewOnly={viewOnly}
        boards={{ ...boards, resolveOutsideReference }}
      />
    </CanvasTileSurface>
  );
}

function mayBeCanvas(row: EpicIndexPinnedRow | null): boolean {
  return row === null || isCanvasRow(row);
}

/**
 * A canvas's boards from the head its shown answer carries, kept with the
 * row that answer places it at and read through that answer's reader. `null`
 * with nothing to show, a head another kind of artifact was answered with, or
 * a head the sandbox cannot mount where it is placed.
 */
function useIndexCanvasBoards(
  content: IndexArtifactContent | null,
): CanvasFiles | null {
  const head = shownHeadOf(content);
  const shown = content?.state === "shown" ? content.shown : null;
  const canvas = shown !== null && isCanvasRow(shown.row);
  const manifest = useServedManifest(canvas ? head : null);
  const treePath = canvas ? indexArtifactTreePath(shown.row) : null;
  const readSpan = shown?.reader.readSpan ?? null;
  return manifest === null ||
    treePath === null ||
    readSpan === null ||
    !isArtifactPath(treePath)
    ? null
    : { manifest, treePath, readSpan };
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
  const signIn = useHostNeedsSignIn(useEpicSessionHostId());
  if (props.row === null)
    return signIn ? (
      <DocumentSignInRequired />
    ) : (
      <div role="status" className="p-4 text-muted-foreground">
        Loading…
      </div>
    );
  const { artifact } = props.row;
  return (
    <div className="flex min-w-0 flex-col gap-2 p-4">
      <div className="truncate">
        {artifact.title || EPIC_NODE_LABELS[artifact.kind]}
      </div>
      {signIn ? (
        <DocumentSignInRequired />
      ) : (
        <div role="status" className="text-sm text-muted-foreground">
          Its content can't be shown here yet.
        </div>
      )}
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
  shareButton,
  children,
}: {
  readonly epicId: string;
  readonly tileId: string;
  readonly artifactId: string;
  readonly title: string;
  readonly viewOnly: boolean;
  readonly shareButton: ReactNode;
  readonly children: ReactNode;
}) {
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const surface = (
    <CanvasShareButtonContext value={shareButton}>
      {children}
    </CanvasShareButtonContext>
  );
  if (viewTabId === null) return surface;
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
      {surface}
    </CanvasSelectionProvider>
  );
}
