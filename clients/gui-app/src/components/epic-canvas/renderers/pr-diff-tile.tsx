import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  useQueryClient,
  type Query,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  PrDetailCore,
  PrGetLocalDiffResponse,
  PrGetLocalDiffSummaryResponseV11,
} from "@traycer/protocol/host/pr-schemas";
import { prLocalDiffPathKey } from "@/lib/pr/pr-local-diff-file-key";
import type { PrDiffTileRef } from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { BoundedTileLoad } from "@/components/epic-canvas/renderers/tile-host-load-state";
import { usePrDetailSubscription } from "@/hooks/pr/use-pr-detail-subscription";
import {
  isHostUnsupportedError,
  prLocalDiffTarget,
  usePrLocalDiffQuery,
  usePrLocalDiffSummaryQuery,
  type PrLocalDiffTarget,
} from "@/hooks/pr/use-pr-local-diff";
import { prQueryKeys } from "@/lib/query-keys/pr-query-keys";
import { DiffTabShell } from "@/components/epic-canvas/git-diff/diff-tab-shell";
import {
  DiffTabToolbar,
  type DiffTabToolbarView,
  type DiffTabToolbarViewPatch,
} from "@/components/epic-canvas/git-diff/diff-tab-toolbar";
import { DiffBundleLoadingSkeleton } from "@/components/epic-canvas/git-diff/diff-bundle-loading-skeleton";
import { PrLocalDiffBody } from "@/components/epic-canvas/pr/pr-local-diff-body";
import { PrDetailDeadTileBanner } from "./dead-tile-banner";

interface PrDiffTileProps {
  readonly node: PrDiffTileRef;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly isActive: boolean;
}

/**
 * A separate tile gives the local checkout's `base...head` diff the full
 * pane or a split beside the conversation, with persistent collapse state.
 * Both sources use the tab's bound host, so an app-active-host mismatch
 * must not blank the tile.
 */
export function PrDiffTile(props: PrDiffTileProps): ReactNode {
  const tabHostId = useTabHostId();
  const reachability = useHostReachability(tabHostId);

  if (reachability.status === "unreachable") {
    return (
      <PrDetailDeadTileBanner
        hostLabel={reachability.hostLabel}
        testId={`pr-diff-tile-${props.node.id}`}
      />
    );
  }

  return (
    <PrDiffTileLive
      node={props.node}
      epicId={props.epicId}
      viewTabId={props.viewTabId}
      isActive={props.isActive}
    />
  );
}

/**
 * Collapse-all must use canonical `prLocalDiffFileKey` values so rows and
 * find agree. Display paths aren't keys. The header only needs the count.
 */
interface PrDiffRangeMeta {
  readonly resolvedBaseRef: string;
  readonly fileKeys: readonly string[];
}

interface PrLocalDiffTileData {
  readonly summaryQuery: UseQueryResult<
    PrGetLocalDiffSummaryResponseV11,
    HostRpcError
  >;
  readonly monolithQuery: UseQueryResult<PrGetLocalDiffResponse, HostRpcError>;
  readonly summaryUnsupported: boolean;
  /**
   * TanStack retains stale data alongside `E_HOST_UNSUPPORTED` on downgrade.
   * Suppress it or sections keep calling missing per-file methods and ignore
   * the monolith fallback.
   */
  readonly summaryData: PrGetLocalDiffSummaryResponseV11 | null;
  /**
   * Gate both responses together so only one mode can supply data.
   */
  readonly monolithData: PrGetLocalDiffResponse | null;
  readonly range: PrDiffRangeMeta | null;
  readonly isPending: boolean;
}

/**
 * The negotiated manifest isn't available in render on a fresh tile.
 * Try the summary first and pay for the whole PR only on
 * `E_HOST_UNSUPPORTED`.
 */
function usePrLocalDiffTileData(args: {
  readonly target: PrLocalDiffTarget | null;
  readonly ignoreWhitespace: boolean;
  readonly enabled: boolean;
}): PrLocalDiffTileData {
  const summaryQuery = usePrLocalDiffSummaryQuery(args);
  const summaryUnsupported = isHostUnsupportedError(summaryQuery.error);
  const monolithQuery = usePrLocalDiffQuery({
    target: args.target,
    ignoreWhitespace: args.ignoreWhitespace,
    enabled: args.enabled && summaryUnsupported,
  });

  const summaryData = summaryUnsupported ? null : (summaryQuery.data ?? null);
  const monolithData = summaryUnsupported ? (monolithQuery.data ?? null) : null;
  const range = useMemo(
    () => resolvedRangeMeta(summaryData, monolithData, summaryUnsupported),
    [summaryData, monolithData, summaryUnsupported],
  );
  const isPending = summaryUnsupported
    ? monolithQuery.isPending
    : summaryQuery.isPending;
  return {
    summaryQuery,
    monolithQuery,
    summaryUnsupported,
    summaryData,
    monolithData,
    range,
    isPending,
  };
}

/**
 * Errors and `unavailable` can change with repo state. Successful patches
 * are OID-immutable, so broad invalidation would refetch identical bytes.
 */
function isMutableFileDiffEntry(query: Query): boolean {
  if (query.state.status === "error") return true;
  const data: unknown = query.state.data;
  return (
    typeof data === "object" &&
    data !== null &&
    "kind" in data &&
    data.kind === "unavailable"
  );
}

/** The OID pair naming a resolved summary range, for drift-recovery gating. */
function summaryRangeKey(
  summary: PrGetLocalDiffSummaryResponseV11 | null,
): string | null {
  if (summary?.kind !== "summary") return null;
  return `${summary.mergeBaseOid}..${summary.localHeadOid}`;
}

/**
 * The toolbar round-trips canonical keys in `filePaths` without reading
 * them. Use the same keys as the row chevron and find session.
 */
function collapseAllFor(
  range: PrDiffRangeMeta | null,
  collapsedFileKeys: ReadonlyArray<string>,
): { allCollapsed: boolean; filePaths: readonly string[] } | null {
  if (range === null || range.fileKeys.length === 0) return null;
  const collapsed = new Set(collapsedFileKeys);
  return {
    allCollapsed: range.fileKeys.every((key) => collapsed.has(key)),
    filePaths: range.fileKeys,
  };
}

function resolvedRangeMeta(
  summary: PrGetLocalDiffSummaryResponseV11 | null,
  monolith: PrGetLocalDiffResponse | null,
  summaryUnsupported: boolean,
): PrDiffRangeMeta | null {
  if (summary?.kind === "summary") {
    return {
      resolvedBaseRef: summary.resolvedBaseRef,
      fileKeys: summary.files.map((file) =>
        prLocalDiffPathKey(file.path, file.pathBytes),
      ),
    };
  }
  if (summaryUnsupported && monolith?.kind === "diff") {
    return {
      resolvedBaseRef: monolith.resolvedBaseRef,
      // Monolith files carry no sidecars (a 1.0-only host), so every key is
      // the clean-path form - the same normalization the body's mode seam
      // applies.
      fileKeys: monolith.files.map((file) =>
        prLocalDiffPathKey(file.path, null),
      ),
    };
  }
  return null;
}

function PrDiffTileLive(props: PrDiffTileProps): ReactNode {
  const { node } = props;
  const tabHostId = useTabHostId();
  const queryClient = useQueryClient();
  const preferences = useSettingsStore((state) => state.diffViewerPreferences);
  const patchPreferences = useSettingsStore(
    (state) => state.patchDiffViewerPreferences,
  );
  const updateView = useEpicCanvasStore(
    (state) => state.updatePrDiffTileViewInTab,
  );

  // The range is re-derived from the detail stream rather than frozen into the
  // tile: a tile reopened after a force-push must diff what the PR IS, not
  // replay a range that no longer exists.
  const subscription = usePrDetailSubscription({
    epicId: props.epicId,
    githubHost: node.githubHost,
    owner: node.owner,
    repo: node.repo,
    prNumber: node.prNumber,
    enabled: props.isActive,
  });
  const core = subscription.data?.core ?? null;
  // Stable target identity keeps fetch-state changes from recreating drift
  // callbacks and rearming section effects in a failed recovery loop.
  const { epicId } = props;
  const target = useMemo(
    () => (core === null ? null : prLocalDiffTarget(core, epicId)),
    [core, epicId],
  );
  const {
    summaryQuery,
    monolithQuery,
    summaryUnsupported,
    summaryData,
    monolithData,
    range,
    isPending,
  } = usePrLocalDiffTileData({
    target,
    ignoreWhitespace: preferences.ignoreWhitespace,
    enabled: props.isActive,
  });

  // Refresh and drift recovery share this checkout's mutable entries.
  const invalidateFileDiffs = useCallback((): void => {
    if (target === null) return;
    void queryClient.invalidateQueries({
      queryKey: prQueryKeys.localFileDiffScope({
        hostId: tabHostId,
        epicId: target.epicId,
        linkGroupKey: target.linkGroupKey,
        owner: target.repoIdentifier.owner,
        repo: target.repoIdentifier.repo,
        repoRole: target.repoRole,
      }),
      predicate: isMutableFileDiffEntry,
    });
  }, [queryClient, tabHostId, target]);

  // Map toolbar paths back to canonical `collapsedFileKeys`, never the
  // legacy bare-path field.
  const toolbarView = useMemo<DiffTabToolbarView>(
    () => ({
      ...preferences,
      collapsedFilePaths: node.view.collapsedFileKeys,
    }),
    [preferences, node.view.collapsedFileKeys],
  );

  const handleViewPatch = useCallback(
    (patch: DiffTabToolbarViewPatch): void => {
      if ("collapsedFilePaths" in patch) {
        updateView(props.viewTabId, node.id, {
          ...node.view,
          collapsedFileKeys: patch.collapsedFilePaths,
        });
        return;
      }
      patchPreferences(patch);
    },
    [node.id, node.view, patchPreferences, props.viewTabId, updateView],
  );

  const { refetch: refetchSummary } = summaryQuery;
  const { refetch: refetchMonolith } = monolithQuery;
  const handleRefresh = useCallback((): void => {
    // New OIDs re-key patches automatically. Wait for summary resolution
    // before retrying mutable entries so they don't race a range change.
    // In fallback mode refresh the monolith instead.
    if (summaryUnsupported) {
      void refetchMonolith();
      return;
    }
    void refetchSummary().then(() => {
      invalidateFileDiffs();
    });
  }, [
    invalidateFileDiffs,
    refetchMonolith,
    refetchSummary,
    summaryUnsupported,
  ]);

  // Use a ref to coalesce simultaneous reports of missing OIDs and avoid
  // refetch loops. Release on error so transient failures allow a retry.
  // Success with unchanged OIDs needs invalidation because cached
  // `unavailable` answers won't get a new key.
  const recoveredRangeRef = useRef<string | null>(null);
  // Allow one recovery per continuous range. A force-push from A to B and
  // back can reuse cached A answers and must get a fresh chance to recover.
  // Child effects report drift before the parent effect, so the handler
  // opens a new episode lazily. The effect also tracks changes with no
  // reports so even a silent trip to B ends A's episode.
  const episodeRangeRef = useRef<string | null>(null);
  const rangeKey = summaryRangeKey(summaryData);
  const handleRangeDrift = useCallback((): void => {
    if (rangeKey === null) return;
    if (episodeRangeRef.current !== rangeKey) {
      episodeRangeRef.current = rangeKey;
      recoveredRangeRef.current = null;
    }
    if (recoveredRangeRef.current === rangeKey) return;
    recoveredRangeRef.current = rangeKey;
    void refetchSummary().then((result) => {
      if (result.error !== null) {
        recoveredRangeRef.current = null;
        return;
      }
      invalidateFileDiffs();
    });
  }, [invalidateFileDiffs, refetchSummary, rangeKey]);
  useEffect(() => {
    if (episodeRangeRef.current === rangeKey) return;
    episodeRangeRef.current = rangeKey;
    recoveredRangeRef.current = null;
  }, [rangeKey]);

  const collapseAll = collapseAllFor(range, node.view.collapsedFileKeys);
  const header = prDiffTileHeader(node, core, range);

  return (
    <DiffTabShell
      primaryTitle={header.primaryTitle}
      secondaryLine={header.secondaryLine}
      contextLabel={null}
      toolbar={
        <DiffTabToolbar
          view={toolbarView}
          onViewPatch={handleViewPatch}
          collapseAll={collapseAll}
          refreshing={summaryQuery.isFetching || monolithQuery.isFetching}
          onRefresh={handleRefresh}
          // No editor-open row: a PR diff spans many files and the range's
          // endpoints are commits, so there is no single path to hand an
          // editor. The per-file sections keep their own affordances.
          openFile={null}
        />
      }
    >
      {subscription.isPending || (target !== null && isPending) ? (
        // Reachability covers a dropped host. Bound a silent PR stream too.
        <BoundedTileLoad
          hostId={tabHostId}
          subject="pull-request"
          onRetry={null}
          testId={`pr-diff-tile-load-${node.id}`}
          fallback={<DiffBundleLoadingSkeleton mode={preferences.mode} />}
        />
      ) : (
        <PrLocalDiffBody
          node={node}
          viewTabId={props.viewTabId}
          target={target}
          summary={summaryData}
          monolith={monolithData}
          onRangeDrift={handleRangeDrift}
          prUrl={core?.prUrl ?? null}
          preferences={preferences}
        />
      )}
    </DiffTabShell>
  );
}

/**
 * Persisted coordinates keep the header populated while detail loads.
 */
function prDiffTileHeader(
  node: PrDiffTileRef,
  core: PrDetailCore | null,
  range: PrDiffRangeMeta | null,
): { readonly primaryTitle: string; readonly secondaryLine: string } {
  const coordinates = `${node.owner}/${node.repo}#${node.prNumber}`;
  if (range === null) {
    return {
      primaryTitle: core?.title ?? coordinates,
      secondaryLine: coordinates,
    };
  }
  const count = range.fileKeys.length;
  const fileCount = `${count} file${count === 1 ? "" : "s"}`;
  const head = core?.headRefName ?? "head";
  return {
    primaryTitle: core?.title ?? coordinates,
    secondaryLine: `${range.resolvedBaseRef} … ${head} · ${fileCount}`,
  };
}
