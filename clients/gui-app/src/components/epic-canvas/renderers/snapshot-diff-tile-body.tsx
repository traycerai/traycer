import {
  documentAssetKindOf,
  type DocumentAssetKind,
} from "@/lib/assets/image-extension-allowlist";
import { documentFileDiffCopy } from "@/lib/chat/file-edit-reason-copy";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  noteChatSessionChatHost,
  useChatSessionHandle,
} from "@/lib/registries/chat-session-registry";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { ChatTileSetAside } from "./chat-tile-runtime-gate";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { SelectedPaneProps } from "../opening/selected-pane";
import { useSnapshotProof, type SnapshotProof } from "./snapshot-opening-proof";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { buildSnapshotUnifiedPatchBundle } from "@/lib/diff/snapshot-diff-patch";
import { getBasename, getDirname } from "@/lib/path/cross-platform-path";
import type {
  SnapshotDiffTileRef,
  SnapshotDiffTilePayload,
} from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useDiffViewerPreferences } from "@/hooks/ui/use-diff-viewer-preferences";
import type { DiffViewerPreferences } from "@/lib/diff/diff-viewer-preferences";
import {
  resolveHashBackedEndpoints,
  settledSnapshotSegmentCapture,
  type ResolvedSnapshotDiff,
  type SnapshotDiffSource,
} from "@/lib/chat/resolve-snapshot-diff-content";
import { useSnapshotDiffQuery } from "@/hooks/snapshots/use-snapshot-diff-query";
import { useSnapshotResolveCumulativeDiffs } from "@/hooks/snapshots/use-snapshot-resolve-cumulative-diffs";
import {
  accumulatedSummarySetComplete,
  hostAccumulatedChangeRows,
  type AccumulatedChangeRow,
} from "@/lib/chat/accumulated-change-rows";
import {
  isWindowedTranscript,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { useDiffFindNavigation } from "@/components/diff/diff-find-navigation";
import { useRegisterDiffTileFindAdapter } from "@/components/diff/use-register-diff-tile-find-adapter";
import type { DiffFindMetadataUnitInput } from "@/lib/diff/diff-find";
import { useNativeDivScrollRestoration } from "@/hooks/scroll/use-native-div-scroll-restoration";
import {
  createLoadedDiffTileFindSource,
  createLoadingDiffTileFindSource,
  createMetadataOnlyDiffTileFindSource,
  createMissingDiffTileFindSource,
  type DiffTileFindSource,
} from "@/stores/tile-find";
import { DiffBundleLoadingSkeleton } from "@/components/epic-canvas/git-diff/diff-bundle-loading-skeleton";
import {
  SnapshotBundleDiffTileContent,
  type SnapshotCumulativeBundleDiffTileRef,
} from "./snapshot-bundle-diff-tile-content";
import { snapshotBundleSectionEntries } from "@/lib/chat/snapshot-bundle-section-entries";
import { DiffContentLoadingSkeleton } from "@/components/epic-canvas/git-diff/diff-content-loading-skeleton";
import { DiffTabShell } from "@/components/epic-canvas/git-diff/diff-tab-shell";
import {
  DiffTabToolbar,
  type DiffTabToolbarView,
  type DiffTabToolbarViewPatch,
} from "@/components/epic-canvas/git-diff/diff-tab-toolbar";
import {
  SnapshotDiffOnComputerBanner,
  SnapshotDiffSourceUnavailableBanner,
} from "./dead-tile-banner";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useOutOfReachComputerLabel } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { BoundedTileLoad } from "./tile-host-load-state";

const SNAPSHOT_DIFF_LOADING_FIND_MESSAGE =
  "Snapshot diff content is still loading.";
const SNAPSHOT_DIFF_MISSING_FIND_MESSAGE =
  "Snapshot source content is unavailable.";
const SNAPSHOT_DIFF_DOCUMENT_FIND_MESSAGE =
  "Document content is not searchable; only file metadata was searched.";

interface SnapshotDiffTileBodyProps {
  readonly node: SnapshotDiffTileRef;
  readonly viewTabId: string;
}

/**
 * Renders a chat file-edit snapshot as a full diff tile. Re-reads the agent's
 * before/after live from the chat session by `chatId` (reference-not-copy),
 * synthesizes a unified patch, and renders it through the shared
 * `DiffContentPrimitive` with the same toolbar/view-state as a Git tile -
 * minus refresh (a snapshot is immutable).
 */
export function SnapshotDiffTileBody(
  props: SnapshotDiffTileBodyProps,
): ReactNode {
  const { node, viewTabId } = props;
  const hostId = useTabHostId();
  // A chat set aside reads nothing: not its session, not its edits. Whether
  // it is set aside is its own host's to say, which a diff of a published
  // copy reads from elsewhere.
  const chatHostId = node.chatHostId ?? hostId;
  const setAside = useSetAsideChat(node.diff.chatId, chatHostId);
  const handle = useChatSessionHandle(node.diff.chatId, hostId, !setAside);
  useEffect(() => {
    if (handle !== null && chatHostId !== hostId) {
      noteChatSessionChatHost(handle, chatHostId);
    }
  }, [chatHostId, handle, hostId]);

  if (setAside) {
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <ChatTileSetAside
          chatId={node.diff.chatId}
          testId={`snapshot-diff-tile-set-aside-${node.id}`}
        />
      </SnapshotDiffTileShell>
    );
  }
  if (handle === null) {
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotDiffFindRegistration
          tileInstanceId={node.instanceId}
          source={createLoadingDiffTileFindSource({
            coverageMessage: SNAPSHOT_DIFF_LOADING_FIND_MESSAGE,
          })}
        />
        {/*
          Invariant 6. The sibling `segmentPending` gate below already refuses
          to spin on a DISABLED query (see its comment - `isLoading`, not
          `isPending`, because a content-less edit disables the query and
          leaves `isPending` true forever). That fix was right and stayed
          local; this is the same shape one level up, where the chat session
          handle never resolves because the tab's host never answered.
        */}
        <BoundedTileLoad
          hostId={hostId}
          subject="diff"
          onRetry={null}
          testId={`snapshot-diff-tile-load-${node.id}`}
          fallback={<SnapshotDiffLoading node={node} />}
        />
      </SnapshotDiffTileShell>
    );
  }

  return (
    <SnapshotDiffTileResolved
      node={node}
      handle={handle}
      viewTabId={viewTabId}
    />
  );
}

interface SnapshotDiffTileShellProps {
  readonly node: SnapshotDiffTileRef;
  readonly viewTabId: string;
  readonly children: ReactNode;
}

export function ConfirmedSnapshotDiff(
  props: SnapshotDiffTileBodyProps & {
    readonly data: ResolvedSnapshotDiff;
    readonly onPaint: () => void;
  },
): ReactNode {
  const { node, viewTabId, data, onPaint } = props;
  const diffViewerPreferences = useDiffViewerPreferences();
  const resolved = useMemo(() => [data], [data]);
  const patch = useMemo(
    () =>
      buildSnapshotUnifiedPatchBundle({
        entries: resolved,
        ignoreWhitespace: diffViewerPreferences.ignoreWhitespace,
      }),
    [resolved, diffViewerPreferences.ignoreWhitespace],
  );
  return (
    <div className="size-full" data-pane-read="">
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotFileDiffContent
          node={node}
          patch={patch}
          resolved={resolved}
          diffViewerPreferences={diffViewerPreferences}
          onPaint={onPaint}
        />
      </SnapshotDiffTileShell>
    </div>
  );
}

interface SnapshotReadPresentation {
  readonly proof: SnapshotProof;
  readonly attemptId: string;
  readonly onPaint: () => void;
  readonly onPaintWhen?: SelectedPaneProps["onPaintWhen"];
  readonly onUnavailable?: SelectedPaneProps["onUnavailable"];
  readonly checkAccess: () => void;
}

function snapshotQueryAttempt(opening: SnapshotReadPresentation | undefined) {
  return { attemptId: opening?.attemptId, preflight: opening?.checkAccess };
}

function useSnapshotHandoff(args: {
  readonly opening: SnapshotReadPresentation | undefined;
  readonly rows: readonly AccumulatedChangeRow[];
  readonly resolved: readonly ResolvedSnapshotDiff[];
  readonly snapshotLoaded: boolean;
  readonly segmentPending: boolean;
  readonly cumulativeLoading: boolean;
  readonly cumulativeStale: boolean;
  readonly onComputer: boolean;
  readonly isDocument: boolean;
}) {
  const { opening, rows, resolved } = args;
  // A stale reply is waiting for its replacement summary. Acknowledging an
  // unavailable view here would let the replacement skip the initial proof.
  const waitingForSummary =
    opening?.proof.phase === "confirmed" && args.cumulativeStale;
  const pending = useSnapshotProof(
    opening?.proof,
    rows,
    resolved,
    !args.snapshotLoaded ||
      args.segmentPending ||
      args.cumulativeLoading ||
      waitingForSummary,
  );
  const unavailable =
    args.onComputer || (!pending && (args.isDocument || resolved.length === 0));
  const onUnavailable = opening?.onUnavailable;
  useLayoutEffect(() => {
    if (unavailable) onUnavailable?.();
  }, [unavailable, onUnavailable]);
  return pending;
}

export function ConfirmedLiveSnapshotDiff(
  props: SnapshotDiffTileBodyProps &
    SnapshotReadPresentation & {
      readonly handle: ChatSessionStoreHandle;
    },
): ReactNode {
  return (
    <div className="size-full" data-pane-read="">
      <SnapshotDiffTileResolved
        node={props.node}
        handle={props.handle}
        viewTabId={props.viewTabId}
        opening={props}
      />
    </div>
  );
}

const SnapshotDiffTileShell = memo(function SnapshotDiffTileShell(
  props: SnapshotDiffTileShellProps,
) {
  const { node, viewTabId, children } = props;
  const diffViewerPreferences = useDiffViewerPreferences();
  const patchDiffViewerPreferences = useSettingsStore(
    (s) => s.patchDiffViewerPreferences,
  );
  const updateView = useEpicCanvasStore(
    (s) => s.updateSnapshotDiffTileViewInTab,
  );

  const toolbarView = useMemo(
    () => diffToolbarView(diffViewerPreferences, node.view.collapsedFilePaths),
    [diffViewerPreferences, node.view.collapsedFilePaths],
  );

  const handleViewPatch = useCallback(
    (patch: DiffTabToolbarViewPatch) => {
      if ("collapsedFilePaths" in patch) {
        updateView(viewTabId, node.id, {
          ...node.view,
          collapsedFilePaths: patch.collapsedFilePaths,
        });
        return;
      }
      patchDiffViewerPreferences(patch);
    },
    [patchDiffViewerPreferences, node.id, node.view, updateView, viewTabId],
  );

  const primaryTitle = snapshotDiffPrimaryTitle(node.diff);
  const secondaryLine = snapshotDiffSecondaryLine(node.diff);
  const collapseAll = useMemo(
    () => snapshotDiffCollapseAll(node.diff, node.view.collapsedFilePaths),
    [node.diff, node.view.collapsedFilePaths],
  );
  const toolbar = useMemo(
    () => (
      <DiffTabToolbar
        view={toolbarView}
        onViewPatch={handleViewPatch}
        collapseAll={collapseAll}
        refreshing={false}
        onRefresh={null}
        openFile={null}
      />
    ),
    [collapseAll, handleViewPatch, toolbarView],
  );

  return (
    <DiffTabShell
      primaryTitle={primaryTitle}
      secondaryLine={secondaryLine}
      contextLabel={null}
      toolbar={toolbar}
    >
      {children}
    </DiffTabShell>
  );
});

function SnapshotDiffTileResolved(props: {
  readonly node: SnapshotDiffTileRef;
  readonly handle: ChatSessionStoreHandle;
  readonly viewTabId: string;
  readonly opening?: SnapshotReadPresentation;
}): ReactNode {
  const { node, handle, viewTabId, opening } = props;
  const tabHostClient = useTabHostClient();
  const tabHostId = useTabHostId();
  const tabHostUnreachable =
    useHostReachability(tabHostId).status === "unreachable";
  const computerLabel = useOutOfReachComputerLabel(tabHostId);
  const diffViewerPreferences = useDiffViewerPreferences();
  const source = useStore(
    handle.store,
    useShallow(
      (
        s,
      ): SnapshotDiffSource & {
        readonly snapshotLoaded: boolean;
        readonly accumulatedFileChangeSummaries: ChatSessionState["accumulatedFileChangeSummaries"];
        readonly accumulatedSummaryGenerationSeated: ChatSessionState["accumulatedSummaryGenerationSeated"];
        readonly accumulatedSummaryAssemblyStarted: ChatSessionState["accumulatedSummaryAssemblyStarted"];
        readonly accumulatedFileChangeCount: number;
        readonly windowed: boolean;
      } => ({
        snapshotLoaded: s.snapshotLoaded,
        // The AUTHORITATIVE total, against which the delivered summaries are a
        // prefix while the stream is still arriving.
        accumulatedFileChangeCount: s.accumulatedFileChangeCount,
        messages: s.messages,
        liveAssistantBlocks: s.liveAssistantMessage?.blocks ?? null,
        accumulatedFileChanges: s.accumulatedFileChanges,
        // Selected RAW and mapped below. Deriving the rows in here would mint a
        // fresh array on every call, which `useShallow` compares by reference
        // one level deep - so the selection would never settle and the tile
        // would re-render until React gave up.
        accumulatedFileChangeSummaries: s.accumulatedFileChangeSummaries,
        accumulatedSummaryGenerationSeated:
          s.accumulatedSummaryGenerationSeated,
        accumulatedSummaryAssemblyStarted: s.accumulatedSummaryAssemblyStarted,
        windowed: isWindowedTranscript(s),
      }),
    ),
  );
  const {
    accumulatedFileChanges,
    accumulatedFileChangeCount,
    accumulatedFileChangeSummaries,
    accumulatedSummaryGenerationSeated,
    accumulatedSummaryAssemblyStarted,
    liveAssistantBlocks,
    messages,
    snapshotLoaded,
    windowed,
  } = source;
  // Whether `hostRows` is the WHOLE accumulated set or a delivered prefix of
  // one. A bundle names its paths as of when it was opened, and a path missing
  // from a complete set is a file that has since been reverted - but a path
  // missing from a PREFIX is simply one whose chunk has not landed. The two
  // read identically here and mean opposite things.
  const hostRowsComplete = accumulatedSummarySetComplete({
    windowed,
    hostChangeCount: accumulatedFileChangeCount,
    deliveredSummaryCount: accumulatedFileChangeSummaries.length,
    generationSeated: accumulatedSummaryGenerationSeated,
    assemblyStarted: accumulatedSummaryAssemblyStarted,
  });
  // How the cumulative kinds address their contents: on the windowed line a
  // row's `digest` is what fetches the file bodies the snapshot no longer
  // carries.
  const hostRows = useMemo(
    () =>
      hostAccumulatedChangeRows({
        windowed,
        changes: accumulatedFileChanges,
        summaries: accumulatedFileChangeSummaries,
      }),
    [accumulatedFileChangeSummaries, accumulatedFileChanges, windowed],
  );

  // A hash-backed tile (segment or artifact-hash) resolves only its content-
  // addressed endpoints, then lazy-fetches the before/after content by hash (the
  // chat doc no longer inlines it). A segment reads its hashes from the
  // file_change blocks; an artifact-hash tile carries them on its payload.
  // Cumulative/bundle tiles address theirs by accumulated-change digest.
  const segmentHashes = useMemo(
    () =>
      resolveHashBackedEndpoints(node.diff, {
        messages,
        liveAssistantBlocks,
        accumulatedFileChanges,
      }),
    [accumulatedFileChanges, liveAssistantBlocks, messages, node.diff],
  );
  // Keep the tile's DURABLE capture in step with the blocks while they are
  // still readable. `segmentHashes` above prefers the blocks, so a stale
  // capture is invisible right up until the row is evicted - and then the tile
  // silently falls back to whatever the edit looked like at click time. If the
  // tile was opened mid-stream that is a half-written diff, kept forever.
  //
  // `settledSnapshotSegmentCapture` returns non-null only when the source
  // blocks say the edit is finished AND the capture disagrees with them, so
  // this settles after one write rather than looping: the write makes the
  // payload match, the next render recomputes `null`, and the effect stops.
  const settledCapture = useMemo(
    () =>
      node.diff.kind === "snapshot-segment"
        ? settledSnapshotSegmentCapture(node.diff, {
            messages,
            liveAssistantBlocks,
            accumulatedFileChanges,
          })
        : null,
    [accumulatedFileChanges, liveAssistantBlocks, messages, node.diff],
  );
  const updatePayload = useEpicCanvasStore(
    (s) => s.updateSnapshotDiffTilePayloadInTab,
  );
  useEffect(() => {
    if (settledCapture === null) return;
    if (node.diff.kind !== "snapshot-segment") return;
    updatePayload(viewTabId, node.id, {
      ...node.diff,
      filePath: settledCapture.filePath,
      beforeHash: settledCapture.beforeHash,
      afterHash: settledCapture.afterHash,
    });
  }, [node.diff, node.id, settledCapture, updatePayload, viewTabId]);

  const tileDocument = snapshotTileDocument({
    diff: node.diff,
    segmentHashes,
    hostRows,
    hostRowsComplete,
  });
  const reads = snapshotDiffReads({
    tileDocument,
    segmentHashes,
    computerOutOfReach: tabHostId === POOL_HOST_ID || tabHostUnreachable,
  });
  const queryAttempt = snapshotQueryAttempt(opening);

  const segmentQuery = useSnapshotDiffQuery({
    // The snapshot blobs were written by the host this TILE is bound to - the
    // same host its `useChatSessionHandle` above is keyed by (D15).
    client: tabHostClient,
    beforeHash: segmentHashes?.beforeHash ?? null,
    afterHash: segmentHashes?.afterHash ?? null,
    enabled: reads.segment,
    ...queryAttempt,
  });

  const cumulative = useSnapshotResolveCumulativeDiffs({
    payload: node.diff,
    // Same host as the hash query above, and for the same reason: the chat and
    // its snapshot blobs live on the host this tile is bound to (D15).
    client: tabHostClient,
    epicId: handle.epicId,
    chatId: handle.chatId,
    hostRows,
    hostRowsComplete,
    inlineChanges: accumulatedFileChanges,
    enabled: reads.cumulative,
    ...queryAttempt,
  });

  const resolved = useMemo<ReadonlyArray<ResolvedSnapshotDiff>>(() => {
    if (segmentHashes !== null) {
      const data = segmentQuery.data;
      if (data === undefined || data.reason !== "snapshot") return [];
      return [
        {
          filePath: segmentHashes.filePath,
          beforeContent: data.beforeContent,
          afterContent: data.afterContent,
        },
      ];
    }
    // A bundle that could not be fully resolved resolves to NOTHING, so the
    // tile falls through to its source-unavailable state rather than
    // presenting a subset as the complete review. `stale` and `failed` differ
    // in prognosis - the first is repaired by the summary chunk that re-keys
    // the fetch, the second is not - but both mean `resolved` is missing a
    // file the bundle was opened to show, and rendering the rest silently is
    // the reading that has to be prevented in either case.
    if (cumulative.stale || cumulative.failed) return [];
    return cumulative.resolved;
  }, [
    cumulative.failed,
    cumulative.resolved,
    cumulative.stale,
    segmentHashes,
    segmentQuery.data,
  ]);

  // A hash-backed tile whose content is actively in-flight shows the skeleton.
  // Use isLoading (isPending && isFetching), NOT isPending: a content-less edit
  // (both hashes null) disables the query, which leaves isPending permanently
  // true but isFetching false - that case must fall through to the
  // source-unavailable banner, not spin forever.
  const segmentPending = segmentHashes !== null && segmentQuery.isLoading;

  const patch = useMemo(() => {
    if (node.diff.kind === "snapshot-cumulative-bundle") return null;
    if (resolved.length === 0) return null;
    return buildSnapshotUnifiedPatchBundle({
      entries: resolved,
      ignoreWhitespace: diffViewerPreferences.ignoreWhitespace,
    });
  }, [diffViewerPreferences.ignoreWhitespace, node.diff.kind, resolved]);
  const bundleEntries = useMemo(
    () => snapshotBundleSectionEntries(resolved, hostRows),
    [hostRows, resolved],
  );
  const pending = useSnapshotHandoff({
    opening,
    rows: hostRows,
    resolved,
    snapshotLoaded,
    segmentPending,
    cumulativeLoading: cumulative.isLoading,
    cumulativeStale: cumulative.stale,
    onComputer: reads.onComputer,
    isDocument: tileDocument !== null,
  });

  if (reads.onComputer) {
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotDiffFindRegistration
          tileInstanceId={node.instanceId}
          source={createMissingDiffTileFindSource({
            coverageMessage: SNAPSHOT_DIFF_MISSING_FIND_MESSAGE,
          })}
        />
        <SnapshotDiffOnComputerBanner
          hostLabel={computerLabel}
          testId={`snapshot-diff-on-computer-${node.id}`}
        />
      </SnapshotDiffTileShell>
    );
  }

  if (pending) {
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotDiffFindRegistration
          tileInstanceId={node.instanceId}
          source={createLoadingDiffTileFindSource({
            coverageMessage: SNAPSHOT_DIFF_LOADING_FIND_MESSAGE,
          })}
        />
        <SnapshotDiffLoading node={node} />
      </SnapshotDiffTileShell>
    );
  }

  if (tileDocument !== null) {
    // Terminal, like every other branch: global Find still gets the file's
    // metadata (name, directory, kind) and an honest coverage note, rather
    // than a tile that simply does not exist to it.
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotDiffFindRegistration
          tileInstanceId={node.instanceId}
          source={createMetadataOnlyDiffTileFindSource({
            metadataUnits: snapshotDiffMetadataUnits({
              node,
              filePaths: [tileDocument.filePath],
            }),
            coverageMessage: SNAPSHOT_DIFF_DOCUMENT_FIND_MESSAGE,
          })}
        />
        <div className="p-4 text-ui-sm text-muted-foreground">
          {documentFileDiffCopy(tileDocument.kind)}
        </div>
      </SnapshotDiffTileShell>
    );
  }

  if (resolved.length === 0) {
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotDiffFindRegistration
          tileInstanceId={node.instanceId}
          source={createMissingDiffTileFindSource({
            coverageMessage: SNAPSHOT_DIFF_MISSING_FIND_MESSAGE,
          })}
        />
        <SnapshotDiffSourceUnavailableBanner
          testId={`snapshot-diff-unavailable-${node.id}`}
        />
      </SnapshotDiffTileShell>
    );
  }

  if (isSnapshotCumulativeBundleDiffTileRef(node)) {
    return (
      <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
        <SnapshotBundleDiffTileContent
          node={node}
          viewTabId={viewTabId}
          entries={bundleEntries}
          opening={opening}
        />
      </SnapshotDiffTileShell>
    );
  }

  if (patch === null) return null;

  return (
    <SnapshotDiffTileShell node={node} viewTabId={viewTabId}>
      <SnapshotFileDiffContent
        node={node}
        patch={patch}
        resolved={resolved}
        diffViewerPreferences={diffViewerPreferences}
        onPaint={opening?.onPaint}
      />
    </SnapshotDiffTileShell>
  );
}

/**
 * Single-file snapshot diff body. Scoped to its own component (not inlined in
 * `SnapshotDiffTileResolved`) so the native scroll-restoration hook runs only
 * on the single-file path - the bundle path owns the same `instanceId` via its
 * Virtuoso restoration, and two hooks writing one anchor would conflict. Mounts
 * only once `patch` is resolved, so content is ready.
 */
function SnapshotFileDiffContent(props: {
  readonly node: SnapshotDiffTileRef;
  readonly patch: string;
  readonly resolved: ReadonlyArray<ResolvedSnapshotDiff>;
  readonly diffViewerPreferences: DiffViewerPreferences;
  readonly onPaint: (() => void) | undefined;
}): ReactNode {
  const { scrollContainerRef, onScroll } = useNativeDivScrollRestoration(
    props.node.instanceId,
    true,
  );
  const findNavigation = useDiffFindNavigation();
  const findSource = useMemo(
    () =>
      createLoadedDiffTileFindSource({
        patch: props.patch,
        metadataUnits: snapshotDiffMetadataUnits({
          node: props.node,
          filePaths: props.resolved.map((entry) => entry.filePath),
        }),
        cacheKey: `snapshot:${props.node.id}`,
        isPartial: false,
        partialMessage: null,
      }),
    [props.node, props.patch, props.resolved],
  );
  useRegisterDiffTileFindAdapter({
    tileInstanceId: props.node.instanceId,
    tileKind: "snapshot-diff",
    source: findSource,
    renderer: findNavigation,
  });
  const findScrollContainerRef = useCallback(
    (element: HTMLDivElement | null): void => {
      scrollContainerRef(element);
      findNavigation.setScrollContainer(element);
    },
    [findNavigation, scrollContainerRef],
  );

  return (
    <DiffContentFrame
      sizing="fill"
      scrollContainerRef={findScrollContainerRef}
      onScroll={onScroll}
      banner={null}
      fileIdentity={null}
    >
      <DiffContentPrimitive
        patch={props.patch}
        cacheScope={`snapshot:${props.node.id}`}
        mode={props.diffViewerPreferences.mode}
        wordWrap={props.diffViewerPreferences.wordWrap}
        backgrounds={props.diffViewerPreferences.backgrounds}
        lineNumbers={props.diffViewerPreferences.lineNumbers}
        indicatorStyle={props.diffViewerPreferences.indicatorStyle}
        fileHeaders={false}
        isEmptyFile={false}
        onDrawn={props.onPaint}
      />
    </DiffContentFrame>
  );
}

function SnapshotDiffFindRegistration(props: {
  readonly tileInstanceId: string;
  readonly source: DiffTileFindSource;
}): ReactNode {
  useRegisterDiffTileFindAdapter({
    tileInstanceId: props.tileInstanceId,
    tileKind: "snapshot-diff",
    source: props.source,
    renderer: null,
  });
  return null;
}

/**
 * The document (PDF, Word) a single-file tile is aimed at, or `null`.
 * Decided by PATH, not by content, for every single-file kind (hash-backed
 * OR cumulative): a binary document's blobs were never captured
 * (`SnapshotStore.capture` rejects non-text), so a content query would come
 * back `reason: "binary"` and fall into the generic source-unavailable
 * banner instead of the document copy - and an ASCII-authored PDF would
 * download and render source the tile must not show as a diff. Bundles
 * decide per row (`SnapshotBundleDiffTileContent`).
 *
 * EXISTENCE is the one thing path alone cannot answer. A cumulative tile
 * reads the LIVE accumulated set, where a path can leave (reverted, or
 * edited back to its original) after the tile was opened; every other kind
 * of file then falls to the source-unavailable banner. Short-circuiting on
 * extension would exempt documents from that and keep presenting a row that is
 * gone as one whose diff is merely not shown. Absence only counts once the
 * set is COMPLETE - in a delivered prefix it means "not arrived yet"
 * (`hostRowsComplete`) - and falling through costs no fetch, because a path
 * with no row has nothing fetchable in the first place.
 */
function snapshotTileDocument(args: {
  readonly diff: SnapshotDiffTilePayload;
  readonly segmentHashes: { readonly filePath: string } | null;
  readonly hostRows: ReadonlyArray<AccumulatedChangeRow>;
  readonly hostRowsComplete: boolean;
}): { readonly filePath: string; readonly kind: DocumentAssetKind } | null {
  const { diff } = args;
  if (diff.kind === "snapshot-cumulative-bundle") return null;
  const filePath = args.segmentHashes?.filePath ?? diff.filePath;
  const kind = documentAssetKindOf(filePath);
  if (kind === null) return null;
  if (diff.kind === "snapshot-cumulative" && args.hostRowsComplete) {
    const present = args.hostRows.some((row) => row.filePath === filePath);
    if (!present) return null;
  }
  return { filePath, kind };
}

/**
 * Which snapshot reads the tile sends. A document tile sends none: it draws
 * its copy line from the path alone. A hash-backed tile reads its segment by
 * hash, and every other kind resolves the accumulated set.
 *
 * The snapshot blobs live only on the chat's computer, so while that computer
 * is known to be unreachable no read is sent, and a tile that is not a
 * document names it (`onComputer`).
 */
function snapshotDiffReads(args: {
  readonly tileDocument: { readonly filePath: string } | null;
  readonly segmentHashes: { readonly filePath: string } | null;
  readonly computerOutOfReach: boolean;
}): {
  readonly segment: boolean;
  readonly cumulative: boolean;
  readonly onComputer: boolean;
} {
  const diffable = args.tileDocument === null;
  const sends = diffable && !args.computerOutOfReach;
  return {
    segment: sends && args.segmentHashes !== null,
    cumulative: sends && args.segmentHashes === null,
    onComputer: diffable && args.computerOutOfReach,
  };
}

function snapshotDiffMetadataUnits(args: {
  readonly node: SnapshotDiffTileRef;
  readonly filePaths: ReadonlyArray<string>;
}): ReadonlyArray<DiffFindMetadataUnitInput> {
  return args.filePaths.map((filePath, index) => {
    const directory = getDirname(filePath);
    return {
      id: `snapshot-file:${args.node.id}:${index}:${filePath}`,
      filePath,
      scopeId: null,
      text: [
        snapshotDiffFindTitle(args.node.diff, filePath),
        directory.length > 0 ? directory : "Repository root",
        filePath,
        snapshotDiffFindKindLabel(args.node.diff),
      ]
        .filter((part) => part.length > 0)
        .join(" "),
    };
  });
}

function snapshotDiffFindTitle(
  diff: SnapshotDiffTilePayload,
  filePath: string,
): string {
  if (
    diff.kind === "snapshot-hash" &&
    diff.title !== null &&
    diff.title.length > 0
  ) {
    return diff.title;
  }
  return getBasename(filePath);
}

function snapshotDiffFindKindLabel(diff: SnapshotDiffTilePayload): string {
  if (diff.kind === "snapshot-hash") return "Artifact diff";
  if (diff.kind === "snapshot-segment") return "Edit";
  if (diff.kind === "snapshot-cumulative") return "Changes";
  return "Cumulative agent changes";
}

function SnapshotDiffLoading(props: {
  readonly node: SnapshotDiffTileRef;
}): ReactNode {
  const { mode } = useDiffViewerPreferences();
  if (props.node.diff.kind === "snapshot-cumulative-bundle") {
    return <DiffBundleLoadingSkeleton mode={mode} />;
  }
  return (
    <DiffContentLoadingSkeleton
      mode={mode}
      sizing="fill"
      density="full"
      sectionIndex={0}
    />
  );
}

function diffToolbarView(
  preferences: DiffViewerPreferences,
  collapsedFilePaths: ReadonlyArray<string>,
): DiffTabToolbarView {
  return {
    ...preferences,
    collapsedFilePaths,
  };
}

function isSnapshotCumulativeBundleDiffTileRef(
  node: SnapshotDiffTileRef,
): node is SnapshotCumulativeBundleDiffTileRef {
  return node.diff.kind === "snapshot-cumulative-bundle";
}

function snapshotDiffCollapseAll(
  diff: SnapshotDiffTilePayload,
  collapsedFilePaths: ReadonlyArray<string>,
): {
  readonly allCollapsed: boolean;
  readonly filePaths: ReadonlyArray<string>;
} | null {
  if (diff.kind !== "snapshot-cumulative-bundle") return null;
  if (diff.filePaths.length === 0) return null;
  return {
    allCollapsed: diff.filePaths.every((filePath) =>
      collapsedFilePaths.includes(filePath),
    ),
    filePaths: diff.filePaths,
  };
}

function snapshotDiffPrimaryTitle(diff: SnapshotDiffTilePayload): string {
  if (diff.kind === "snapshot-cumulative-bundle") {
    return `${diff.filePaths.length} ${diff.filePaths.length === 1 ? "file" : "files"} changed`;
  }
  if (
    diff.kind === "snapshot-hash" &&
    diff.title !== null &&
    diff.title.length > 0
  ) {
    return diff.title;
  }
  return getBasename(diff.filePath);
}

function snapshotDiffSecondaryLine(diff: SnapshotDiffTilePayload): ReactNode {
  if (diff.kind === "snapshot-cumulative-bundle") {
    return "Cumulative agent changes";
  }
  if (diff.kind === "snapshot-hash") {
    return "Artifact diff";
  }
  const directory = getDirname(diff.filePath);
  return (
    <>
      {directory.length > 0 ? directory : "Repository root"}
      <span className="text-muted-foreground/50"> · </span>
      {diff.kind === "snapshot-segment" ? "Edit" : "Changes"}
    </>
  );
}
