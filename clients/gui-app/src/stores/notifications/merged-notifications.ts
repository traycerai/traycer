import { weakMapMemoize } from "reselect";
import { useShallow } from "zustand/react/shallow";
import { shallow } from "zustand/shallow";
import { validatedFeedPayload } from "@/lib/notifications/feed-payload";
import {
  useSyncExternalStore,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import {
  resolveNamedHostClient,
  resolvePoolTierHostClient,
} from "@/lib/host/binding-host-client";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  Analytics,
  AnalyticsEvent,
  analyticsCountBucket,
} from "@/lib/analytics";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  useNotificationResolveHost,
  useNotificationResolveHostId,
} from "@/hooks/notifications/use-notification-host";
import { notificationsMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import {
  buildPayloadFromEvent,
  notificationEntityFromHostEntry,
  type NotificationPayload,
} from "@/lib/notifications";
import {
  invalidateNotificationIndicators,
  invalidateNotificationIndicatorsForEntities,
} from "@/lib/notifications/notification-indicator-cache";
import {
  categoryForHostNotification,
  categoryForNotificationSource,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import { NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import {
  classifyNotificationLifecycle,
  compareAttentionTiers,
  compareFeedIdAscending,
  type NotificationAttentionTier,
} from "@/lib/notifications/notification-lifecycle";
import { occurrenceKeyForNotification } from "@/lib/notifications/notification-occurrence";
import {
  useAppLocalNotificationsStore,
  type AppLocalNotificationEntry,
} from "@/stores/notifications/app-local-notifications-store";
import {
  type HostNotificationFeedEntry,
  selectHostNotificationAttentionCursor,
  selectHostNotificationRecentCursor,
  selectHostNotificationSummary,
  selectHostNotificationUnreadRecentCursor,
  selectHostNotificationUnreadRecentHasLoadedOnce,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  captureCloudBulkClearScope,
  cloudNotificationFeedId,
  hasConfirmedCloudEntryReadOverlay,
  isCloudEntryClearedInOverlay,
  isServerEndedCloudNotificationKind,
  type CloudBulkClearScope,
  type CloudNotificationsState,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  entriesContribution,
  getNotificationHostPlane,
  subscribeNotificationPlanes,
  hostRowsInMergedSet,
  mergedCopyDeltaContribution,
  otherOriginReading,
  type NotificationContribution,
  type NotificationHostPlane,
  type OtherOriginPlane,
} from "@/stores/notifications/host-copy-delta";
import { requestCloudEntityRead } from "@/lib/notifications/cloud-entity-read-driver";
import { NotificationCloudFeedPeerContext } from "@/lib/notifications/notification-feed-mode-context";
import { noteNotificationFeedConfirmedWrite } from "@/lib/view-replica/notification-feed-replica";
import {
  NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR,
  NOTIFICATIONS_PARTITIONED_LIST_MAJOR,
  NOTIFICATIONS_PARTITIONED_LIST_MINOR,
  NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR,
  useNotificationFeedMode,
  useNotificationFeedModeSettling,
  type NotificationFeedMode,
} from "@/lib/notifications/notification-feed-mode";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useNotificationsStore } from "@/stores/notifications/notifications-store";
import { severityForGlobalEvent } from "@/lib/notifications/global-notification-severity";
import {
  EVERY_SEVERITY_COUNTED,
  notificationCountsTowardUnread,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import {
  formatKnownHostNotificationPresentation,
  type HostNotificationsSummaryV110,
  type HostNotificationAgentRequestPayload,
  type HostNotificationChatSender,
  type HostOperationCommonPayload,
  type HostNotificationChatStoppedPayload,
  type HostNotificationCloudEntryV213,
  type HostNotificationKnownPayload,
  type HostNotificationOutcome,
  type HostNotificationPresentation,
  type HostNotificationSeverity,
  type HostNotificationsAttentionCursor,
  type HostNotificationsChronologicalCursor,
  type HostNotificationsCloudFeedRowV113,
  type HostNotificationsCloudFeedEntryRequest,
  type HostNotificationsEntityRef,
  HOST_NOTIFICATIONS_HOME_ORDER,
} from "@traycer/protocol/host/notifications/contracts";
import { markdownToPlainText } from "@/lib/markdown/markdown-to-plain-text";
import type { NotificationEntry } from "@traycer/protocol/notifications/notification-entry";
import { formatNotification } from "@traycer/protocol/notifications/notification-formatter";
import {
  isBotNotification,
  isDroppedNotification,
} from "@/lib/notifications/dropped-notification-kinds";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

export type MergedNotificationSource =
  | "host"
  | "app-local"
  | "global"
  | "cloud";

export interface MergedNotificationRow {
  readonly feedId: string;
  readonly source: MergedNotificationSource;
  readonly sourceId: string;
  readonly createdAt: number;
  readonly readAt: number | null;
  readonly title: string;
  readonly body: string;
  readonly payload: NotificationPayload | null;
  /** Presentation identity of an agent lifecycle row. Kept separately from
   * the normalized navigation payload, where GUI chats and TUI agents both
   * intentionally route through a chat-shaped target. */
  readonly agentSurface?: "gui" | "tui" | null;
  /** What an agent's request asks for, from a `request.opened` row's typed
   * payload. Absent or `null` on every other row, and on a request row whose
   * payload this build cannot read. */
  readonly requestKind?:
    | HostNotificationAgentRequestPayload["requestKind"]
    | null;
  /** A team's review queue and how many messages wait in it, from an
   * `a2a.review.pending` row's typed payload, so the row can name the team.
   * Absent or `null` on every other row. */
  readonly reviewQueue?: ReviewQueueDetail | null;
  /** Who a chat's row is from, as its host wrote it when the row was made:
   * the chat's kind and its bot. Absent or `null` on a row that carries none
   * (an older host, a chat whose kind was never stated) and on every row that
   * is not about a chat. */
  readonly chatSender?: HostNotificationChatSender | null;
  /** The chat name a prompt row was filed under, from the row itself (its
   * cloud presentation, else its payload), so a row from another host never
   * takes a name from this host's store. Absent or `null` when it names none. */
  readonly filedChatTitle?: string | null;
  readonly hostKind: HostNotificationFeedEntry["kind"] | null;
  readonly appLocalKind: AppLocalNotificationEntry["kind"] | null;
  readonly globalEntry: NotificationEntry | null;
  readonly severity: HostNotificationSeverity;
  readonly outcome: HostNotificationOutcome | null;
  /** Resolution of a prompt or actionable notice, independent of reading it. */
  readonly resolvedAt: number | null;
  /** The host entry's `sourceRef` (approval/interview id), part of the
   * dismiss occurrence token `(id, updatedAt, sourceRef)`. `null` for
   * non-host rows and host rows without a source ref. */
  readonly sourceRef: string | null;
  /** The machine the notification happened on. Display and NAVIGATION only:
   * a cloud approval must open on its owning host, never on whichever host
   * relayed the feed. Feed mutations never use it - they address the entry.
   * `null` for rows with no meaningful origin. */
  readonly originHostId: string | null;
  /** Product-vocabulary category, assigned by the projection so consumers
   * never branch on the internal source seam. A row's `source` answers for it
   * unless its kind names its own category. */
  readonly category: NotificationCategory;
}

function isHostUnsupportedError(error: unknown): boolean {
  return error instanceof HostRpcError && isUnservedMethodCode(error.code);
}

export interface MergedNotificationsActions {
  readonly markAsRead: (row: MergedNotificationRow | string) => void;
  /**
   * Marks one cloud entry read by its id, for an activation made before this
   * window holds the row (a push tapped while its row is still in flight). An
   * entry id names one occurrence, so the mark cannot reach another. Goes out
   * only while `originatingAccountId` is the live account and the feed is
   * cloud. Resolves `"applied"` only when the server applied the mark, and
   * `"failed"` for anything else, a mark never sent included.
   */
  readonly markCloudEntryRead: (
    entryId: string,
    originatingAccountId: string | null,
  ) => Promise<"applied" | "failed">;
  readonly clear: (row: MergedNotificationRow) => void;
  readonly clearAll: () => void;
  readonly markAllAsRead: () => void;
  /**
   * These rows and no other, for a gesture made over a filtered list. Resolves
   * once the last is answered, with how many of the cloud's are still unread.
   */
  readonly markRowsAsRead: (
    rows: readonly MergedNotificationRow[],
  ) => Promise<number>;
  /**
   * These rows and no other, each only while it is still as it was given: one
   * read or raised again meanwhile is left. Resolves once the last is
   * answered, with how many were not cleared.
   */
  readonly clearRows: (
    rows: readonly MergedNotificationRow[],
  ) => Promise<number>;
  /**
   * View consumption for one entity - the cloud counterpart of the v1
   * `host.notifications.markRead {kind:"entity"}` RPC, which in cloud mode
   * addresses rows the connected host may not even hold.
   *
   * Cloud mode only: local mode keeps issuing the host RPC from the session
   * provider, because there the host's own SQLite is the authority being
   * consumed. No-op in every other mode.
   */
  readonly markEntityAsRead: (
    originHostId: string | null,
    entity: HostNotificationsEntityRef,
  ) => void;
  readonly loadMoreHost: () => void;
  readonly canLoadMoreHost: boolean;
  readonly isLoadingMoreHost: boolean;
  readonly hasHostLoadError: boolean;
  readonly loadMoreAttention: () => void;
  readonly canLoadMoreAttention: boolean;
  readonly isLoadingMoreAttention: boolean;
  readonly hasAttentionLoadError: boolean;
  readonly loadMoreUnreadRecent: () => void;
  readonly canLoadMoreUnreadRecent: boolean;
  readonly isLoadingMoreUnreadRecent: boolean;
  readonly hasUnreadRecentLoadError: boolean;
}

interface FeedCandidate {
  readonly feedId: string;
  readonly createdAt: number;
}

interface ParsedFeedId {
  readonly source: MergedNotificationSource;
  readonly sourceId: string;
  /** For a `host` row of another origin's slice, that host; `null` for the
   * notification host's rows and every other source. */
  readonly originHostId: string | null;
}

interface HostNotificationMutationContext {
  readonly hostId: string | null;
  readonly snapshotEpoch: number;
  readonly liveLifecycleRevision: number;
}

interface CloudFeedMutationContext {
  readonly hostId: string | null;
  readonly sessionEpoch: number;
  readonly overlayEpoch: number;
  /**
   * The account the write was made as: feed versions are per account, so a
   * result that resolves after a switch is not the new account's.
   */
  readonly accountId: string | null;
}

interface CloudFeedMutationScope {
  /** The gesture owner survives queued dispatch and hook option updates. */
  readonly originatingAccountId: string | null;
  /** Shared with onMutate, but populated only at the actual RPC dispatch. */
  current: CloudFeedMutationContext | null;
}

interface CloudFeedEntryVariables extends HostNotificationsCloudFeedEntryRequest {
  readonly mutationContext: CloudFeedMutationScope;
}

interface NotificationFeedDispatchContext {
  readonly feedMode: NotificationFeedMode;
  readonly sessionEpoch: number;
}

interface CloudFeedBulkVariables {
  readonly observedVersion: number;
  readonly feed: NotificationFeedDispatchContext;
  readonly mutationContext: CloudFeedMutationScope;
}

interface CloudFeedMarkAllReadVariables extends CloudFeedBulkVariables {
  readonly readAt: number;
}

interface CloudFeedClearAllVariables extends CloudFeedBulkVariables {
  readonly bulkClearScope: CloudBulkClearScope;
}

interface HostFeedBulkVariables {
  readonly beforeUpdatedAt: number;
  readonly feed: NotificationFeedDispatchContext;
  /**
   * This client's last report to the host made it a delta reader
   * (`HostCopyReport.deltaReader`): the host's per-user lane answer no longer
   * follows this client's lane, so the request names the whole origin, as
   * the shipped lane-down answer did, rather than `home: "local"`.
   */
  readonly wholeOrigin: boolean;
}

/** A write to another origin's host, against its slice's rows. */
interface OtherOriginMutationContext {
  readonly hostId: string;
  readonly epoch: number;
}

interface OtherOriginRowVariables {
  readonly hostId: string;
  readonly sourceId: string;
}

interface OtherOriginBulkVariables {
  readonly hostId: string;
  readonly beforeUpdatedAt: number;
  readonly feed: NotificationFeedDispatchContext;
}

/** The other origins whose delta the merged set takes now: the hosts a bulk
 * gesture fans out to beside the notification host. */
function listedOtherOriginIds(): ReadonlyArray<string> {
  const currentCopyVersion = useCloudNotificationsStore.getState().copyVersion;
  const { otherOrigins } = useHostNotificationsStore.getState();
  return Object.keys(otherOrigins).filter(
    (hostId) =>
      otherOriginReading(otherOrigins[hostId], currentCopyVersion) === "delta",
  );
}

/** Whether another origin's row is in the merged set now. */
function otherOriginRowListed(hostId: string, id: string): boolean {
  const { otherOrigins } = useHostNotificationsStore.getState();
  return (
    listedOtherOriginIds().includes(hostId) &&
    Object.hasOwn(otherOrigins[hostId].byId, id)
  );
}

function captureOtherOriginContext(hostId: string): OtherOriginMutationContext {
  const { otherOrigins } = useHostNotificationsStore.getState();
  return {
    hostId,
    epoch: Object.hasOwn(otherOrigins, hostId)
      ? otherOrigins[hostId].epoch
      : -1,
  };
}

let cloudEntryReadOverlayTokenSequence = 0;

function nextCloudEntryReadOverlayToken(): string {
  cloudEntryReadOverlayTokenSequence += 1;
  return `cloud-entry-read-${cloudEntryReadOverlayTokenSequence}`;
}

/** Cloud rows sent at once by a bulk gesture that names each of its rows. */
const CLOUD_ROWS_AT_ONCE = 4;

/** The unread cloud rows a mark-all-read covers, split by who can reach them. */
interface CloudUnreadEntryIds {
  /** Server-ended rows, which the cloud's bulk read never reaches, so each is
   * marked read by id. */
  readonly serverEnded: ReadonlyArray<string>;
  /** Every other row, marked by id only when the cloud cannot mark all read. */
  readonly fallback: ReadonlyArray<string>;
}

function selectCloudUnreadEntryIds(
  cloudState: Pick<
    CloudNotificationsState,
    "rawSnapshot" | "rows" | "mutationOverlay"
  >,
): CloudUnreadEntryIds {
  const authoritativeRows =
    cloudState.rawSnapshot !== null
      ? cloudState.rawSnapshot.rowList
      : Object.values(cloudState.rows);
  const serverEnded: string[] = [];
  const fallback: string[] = [];
  for (const row of authoritativeRows) {
    if (
      row === undefined ||
      row.entry.readAt !== null ||
      isCloudEntryClearedInOverlay(row.entryId, cloudState.mutationOverlay) ||
      hasConfirmedCloudEntryReadOverlay(row.entryId, cloudState.mutationOverlay)
    ) {
      continue;
    }
    if (isServerEndedCloudNotificationKind(row.entry.kind)) {
      serverEnded.push(row.entryId);
    } else {
      fallback.push(row.entryId);
    }
  }
  return { serverEnded, fallback };
}

interface CloudMarkReadVariables extends CloudFeedEntryVariables {
  readonly readAt: number;
  readonly overlayToken: string;
  /** Null for a single-entry gesture; expansions retain the feed they began on. */
  readonly bulkFeed: NotificationFeedDispatchContext | null;
  /**
   * The entry is named by its occurrence id rather than by a row this window
   * holds (`markCloudEntryRead`): it goes out without the row, on the same
   * live-account gate.
   */
  readonly byOccurrence: boolean;
}

/** A queued gesture lost its feed before the request could leave. This is
 * cancellation, not evidence that the replacement feed is unavailable. */
class NotificationFeedChangedError extends HostRpcError {
  constructor(method: string) {
    super({
      code: "RPC_ERROR",
      method,
      message: "Notification feed changed before dispatch",
      requestId: "notification-feed-changed",
      fatalDetails: null,
    });
  }
}

export function hostFeedId(id: string): string {
  return `host:${id}`;
}

/**
 * The feed id of a row another origin's copy delta adds (`HostOriginSlice`):
 * a `host` row, keyed apart from the notification host's by its host, since
 * two hosts' local wire ids can coincide.
 */
export function otherOriginFeedId(hostId: string, id: string): string {
  return `host:@${encodeURIComponent(hostId)}/${id}`;
}

export function globalFeedId(id: string): string {
  return `global:${id}`;
}

export function appLocalFeedId(id: string): string {
  return `app-local:${id}`;
}

/** Newest-first; an ascending feed-id tie-break matches the host's SQLite
 * `id ASC` order so equal-timestamp rows don't disagree between the client
 * and host. */
function compareFeedCandidates(a: FeedCandidate, b: FeedCandidate): number {
  const createdAtDelta = b.createdAt - a.createdAt;
  if (createdAtDelta !== 0) return createdAtDelta;
  return compareFeedIdAscending(a.feedId, b.feedId);
}

/**
 * Newest-first across planes; the plane breaks a same-instant tie in the
 * protocol's home order before the feed id does, so equal-timestamp rows from
 * the two lanes still land in one deterministic order.
 */
function compareMergedRows(
  a: MergedNotificationRow,
  b: MergedNotificationRow,
): number {
  const createdAtDelta = b.createdAt - a.createdAt;
  if (createdAtDelta !== 0) return createdAtDelta;
  const planeDelta = notificationPlaneOrder(a) - notificationPlaneOrder(b);
  if (planeDelta !== 0) return planeDelta;
  return compareFeedIdAscending(a.feedId, b.feedId);
}

function subscribeNotifications(notify: () => void): () => void {
  const planes = subscribeNotificationPlanes(notify);
  const local = useAppLocalNotificationsStore.subscribe(notify);
  const room = useNotificationsStore.subscribe(notify);
  return () => {
    planes();
    local();
    room();
  };
}

// Read all four stores synchronously. subscribe + getSnapshot lets React
// check for changes during render without publishing a second, lagging feed.
function useNotificationSnapshot<T>(read: () => T): T {
  const select = useShallow(read);
  const snapshot = () => select(undefined);
  return useSyncExternalStore(subscribeNotifications, snapshot, snapshot);
}

const EMPTY_ROWS: readonly MergedNotificationRow[] = [];

// Equal results keep one reference across readers, including a view opened
// after a change to a different section. Order is part of the result.
export function sameOrderedItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

const roomEntriesById = weakMapMemoize(
  (entries: readonly NotificationEntry[]) =>
    new Map(entries.map((entry) => [entry.id, entry])),
);

const clientRows = weakMapMemoize(
  (
    appLocalById: Readonly<Record<string, AppLocalNotificationEntry>>,
    appLocalIds: readonly string[],
    globalEntries: readonly NotificationEntry[],
    globalIds: readonly string[],
  ) => {
    const rows: MergedNotificationRow[] = [];
    for (const id of appLocalIds)
      rows.push(rowFromAppLocalEntry(appLocalById[id]));
    const globalById = roomEntriesById(globalEntries);
    for (const id of globalIds) {
      const entry = globalById.get(id);
      if (entry !== undefined) rows.push(rowFromGlobalEntry(entry));
    }
    return rows;
  },
);

const mergedRows = weakMapMemoize(
  function mergedRows(
    hostById: NotificationHostPlane["hostById"],
    localRows: readonly MergedNotificationRow[],
    plane: NotificationHostPlane | null,
    notificationHostId: string | null,
  ): readonly MergedNotificationRow[] {
    const rows: MergedNotificationRow[] = [];
    if (plane === null || hostRowsInMergedSet(plane.reading)) {
      for (const entry of Object.values(hostById)) {
        if (isShownHostEntry(entry))
          rows.push(
            rowFromHostEntryForOrigin(
              entry,
              notificationHostId,
              hostFeedId(entry.id),
            ),
          );
      }
    }
    rows.push(...localRows);
    if (plane !== null) {
      for (const origin of plane.otherOrigins)
        rows.push(...otherOriginListedRows(origin));
      for (const row of Object.values(plane.copyRows)) {
        if (row !== undefined && !isAutomaticAgentRecovery(row.entry))
          rows.push(rowFromCloudFeedRow(row));
      }
    }
    // The origin clock is comparable across planes. Neither the cloud arrival
    // timestamp nor a marker touch participates in the order.
    return rows.sort(
      plane === null ? compareFeedCandidates : compareMergedRows,
    );
  },
  {
    // A new copy version may admit a host delta, so always evaluate the join.
    // Keep one ordered result for every reader when only the summary changed.
    resultEqualityCheck: sameOrderedItems,
  },
);

// Select a stable value. Shared projections compare their result once, so
// React can compare references without walking the list in every subscriber.
export function useMergedNotificationSelector<T>(
  select: (rows: readonly MergedNotificationRow[]) => T,
): T {
  const mode = useNotificationFeedMode();
  // File the host rows under the host that served them, never the active tab.
  const hostId = useNotificationResolveHostId();
  const read = () => {
    if (mode === "upgrade-required") return select(EMPTY_ROWS);
    const app = useAppLocalNotificationsStore.getState();
    const room = useNotificationsStore.getState();
    return select(
      mergedRows(
        useHostNotificationsStore.getState().byId,
        clientRows(app.byId, app.orderedIds, room.entries, room.entryIds),
        mode === "cloud" ? getNotificationHostPlane() : null,
        hostId,
      ),
    );
  };
  return useSyncExternalStore(subscribeNotifications, read, read);
}

export function useMergedNotificationRows(): readonly MergedNotificationRow[] {
  return useMergedNotificationSelector((rows) => rows);
}

export interface MergedNotificationOccurrenceEntry {
  readonly feedId: string;
  readonly occurrenceKey: string;
}

/** Full, unfiltered, newest-first occurrence order across every source and
 * section - the identity source live-arrival detection anchors against, so a
 * Recent filter that currently hides a row can never blind the arrival set to
 * it. Recurrence (same `feedId`, new `createdAt`) mints a new key; a
 * content-only retitle at the same `createdAt` keeps the same key. */
export function useMergedNotificationOccurrenceEntries(): ReadonlyArray<MergedNotificationOccurrenceEntry> {
  return useMergedNotificationSelector(occurrences);
}

const occurrence = weakMapMemoize((row: MergedNotificationRow) => ({
  feedId: row.feedId,
  occurrenceKey: occurrenceKeyForNotification(row),
}));

const occurrences = weakMapMemoize(
  (rows: readonly MergedNotificationRow[]) =>
    rows.map((row) => occurrence(row)),
  {
    // Read and resolution markers change the row without creating a new
    // arrival. The occurrence key includes feed id, timestamp and source ref.
    resultEqualityCheck: (previous, next) =>
      previous.length === next.length &&
      previous.every(
        (entry, index) => entry.occurrenceKey === next[index].occurrenceKey,
      ),
  },
);

/**
 * How many unread rows are BLOCKING on the user right now.
 *
 * Beside `useAttentionNotificationIds` and deliberately narrower than it: tier
 * is not a field on a row, it is what `classifyNotificationLifecycle` says
 * about one, and the unfiltered attention list also carries failures. The
 * layout editor's relay row is the caller (4.8) and it says "an agent is
 * waiting for you", which a failed task is not.
 */
export function useBlockingAttentionCount(): number {
  return useMergedNotificationSelector(blockingCount);
}

const blockingCount = weakMapMemoize(
  (rows: readonly MergedNotificationRow[]) =>
    rows.filter((row) => {
      const classification = classifyNotificationLifecycle(row);
      return (
        classification.section === "attention" &&
        classification.tier === "blocking"
      );
    }).length,
);

interface AttentionOrderEntry {
  readonly row: MergedNotificationRow;
  readonly tier: NotificationAttentionTier;
}

/** Attention, blocking-first, then failures, answers and invitations, newest
 * first within each tier, filtered by the selected notification kinds and
 * categories. */
export function useAttentionNotificationIds(): ReadonlyArray<string> {
  const severities = useNotificationsPopoverStore((state) => state.severities);
  const categories = useNotificationsPopoverStore((state) => state.categories);
  return useMergedNotificationSelector((rows) =>
    attentionIds(rows, severities, categories),
  );
}

const attentionIds = weakMapMemoize(
  (
    rows: readonly MergedNotificationRow[],
    severities: ReadonlySet<HostNotificationSeverity>,
    categories: ReadonlySet<NotificationCategory>,
  ) => {
    const attentionRows: AttentionOrderEntry[] = [];
    for (const row of rows) {
      if (!severities.has(row.severity) || !categories.has(row.category)) {
        continue;
      }
      const classification = classifyNotificationLifecycle(row);
      if (classification.section === "attention")
        attentionRows.push({ row, tier: classification.tier });
    }
    return attentionRows
      .sort(comparePartitionedAttentionOrder)
      .map((entry) => entry.row.feedId);
  },
  { resultEqualityCheck: sameOrderedItems },
);

/** What Mark read and Clear can reach among the rows a filter shows. */
export interface FilteredNotificationTargets {
  readonly shownCount: number;
  readonly unread: readonly MergedNotificationRow[];
  readonly clearable: readonly MergedNotificationRow[];
}

/**
 * The rows the current filter shows, as `useAttentionNotificationIds` and
 * `useRecentNotificationIds` list them, split by what each bulk gesture can
 * reach. Empty while no filter is on.
 */
export function useFilteredNotificationTargets(
  filterActive: boolean,
): FilteredNotificationTargets {
  const unreadOnly = useNotificationsPopoverStore((state) => state.unreadOnly);
  const severities = useNotificationsPopoverStore((state) => state.severities);
  const categories = useNotificationsPopoverStore((state) => state.categories);
  const cloudConnected = useCloudNotificationsStore(
    (state) => state.connectionState === "connected",
  );
  // What `cloudAuthorizedNow` asks at each write, as a rendered fact: without
  // it a row's write is refused, so it is not in a count either.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const hostConnected = useNotificationResolveHostId() !== null;
  return useMergedNotificationSelector((rows) =>
    bulkTargets(
      filterActive
        ? filteredRows(rows, severities, categories, unreadOnly)
        : EMPTY_ROWS,
      cloudConnected,
      cloudAuthorized,
      hostConnected,
    ),
  );
}

const filteredRows = weakMapMemoize(
  (
    rows: readonly MergedNotificationRow[],
    severities: ReadonlySet<HostNotificationSeverity>,
    categories: ReadonlySet<NotificationCategory>,
    unreadOnly: boolean,
  ) =>
    rows.filter(
      (row) =>
        severities.has(row.severity) &&
        categories.has(row.category) &&
        (!unreadOnly ||
          row.readAt === null ||
          classifyNotificationLifecycle(row).section === "attention"),
    ),
  { resultEqualityCheck: sameOrderedItems },
);

const bulkTargets = weakMapMemoize(
  (
    shown: readonly MergedNotificationRow[],
    cloudConnected: boolean,
    cloudAuthorized: boolean,
    hostConnected: boolean,
  ): FilteredNotificationTargets => {
    const reachable = shown.filter((row) => {
      switch (row.source) {
        case "app-local":
          return true;
        case "global":
          return cloudAuthorized;
        case "cloud":
          return cloudAuthorized && cloudConnected;
        case "host":
          return (
            cloudAuthorized &&
            (hostConnected || parseFeedId(row.feedId)?.originHostId !== null)
          );
      }
    });
    return {
      shownCount: shown.length,
      unread: reachable.filter((row) => row.readAt === null),
      clearable: reachable.filter(isRowClearableById),
    };
  },
);

/** Whether two readings of one row are the same occurrence in the same state. */
export function isSameRowState(
  left: MergedNotificationRow,
  right: MergedNotificationRow,
): boolean {
  return (
    left.feedId === right.feedId &&
    left.createdAt === right.createdAt &&
    left.readAt === right.readAt &&
    left.resolvedAt === right.resolvedAt &&
    left.severity === right.severity
  );
}

/**
 * Whether a clear can name this one row. A host clears its rows only all
 * together, and only the cloud ends a server-ended row.
 */
function isRowClearableById(row: MergedNotificationRow): boolean {
  if (row.source === "host") return false;
  return (
    row.source !== "cloud" ||
    row.hostKind === null ||
    !isServerEndedCloudNotificationKind(row.hostKind)
  );
}

/** Unfiltered loaded host Attention rows (`host:<id>`): Mark all with no
 * filter on acts on the whole feed. */
export function useLoadedHostAttentionCount(): number {
  return useMergedNotificationSelector(loadedHostAttentionCount);
}

const loadedHostAttentionCount = weakMapMemoize(
  (rows: readonly MergedNotificationRow[]) => {
    let count = 0;
    for (const row of rows) {
      if (!row.feedId.startsWith("host:")) continue;
      if (classifyNotificationLifecycle(row).section === "attention") {
        count += 1;
      }
    }
    return count;
  },
);

/**
 * Attention keeps its tiers first; inside a tier, rows are newest
 * first across both planes (`createdAt` is the origin clock in each), the
 * plane breaks a same-instant tie in the protocol's home order, and `feedId`
 * breaks whatever tie is left.
 */
function comparePartitionedAttentionOrder(
  left: AttentionOrderEntry,
  right: AttentionOrderEntry,
): number {
  const tierDelta = compareAttentionTiers(left.tier, right.tier);
  if (tierDelta !== 0) return tierDelta;
  return compareRecentOrder(left.row, right.row);
}

/**
 * Newest first across both planes, then the plane, then `feedId`. `createdAt`
 * is the origin host's clock in each lane, so the lanes interleave by date and
 * the plane only breaks a same-instant tie. Sorting the plane FIRST put every
 * stale local-lane row above every fresh cloud row, which read as
 * "notifications stopped".
 */
function compareRecentOrder(
  left: MergedNotificationRow,
  right: MergedNotificationRow,
): number {
  const createdAtDelta = right.createdAt - left.createdAt;
  if (createdAtDelta !== 0) return createdAtDelta;
  const planeDelta =
    notificationPlaneOrder(left) - notificationPlaneOrder(right);
  if (planeDelta !== 0) return planeDelta;
  if (left.feedId < right.feedId) return -1;
  if (left.feedId > right.feedId) return 1;
  return 0;
}

/**
 * Lane order, DERIVED from the wire contract rather than restated here.
 *
 * The host lane is the protocol's `"local"` home. Keeping local numeric
 * literals meant a change to the wire-level order would leave the GUI
 * silently disagreeing with the summaries, cursors and other clients that do
 * follow `HOST_NOTIFICATIONS_HOME_ORDER`.
 */
function notificationPlaneOrder(row: MergedNotificationRow): number {
  const home = row.source === "cloud" ? "cloud" : "local";
  return HOST_NOTIFICATIONS_HOME_ORDER.indexOf(home);
}

/** Every non-attention row, chronological, filtered by Unread-only and the
 * selected notification kinds and categories. Attention rows are always
 * excluded regardless of filter state. */
export function useRecentNotificationIds(): ReadonlyArray<string> {
  const unreadOnly = useNotificationsPopoverStore((state) => state.unreadOnly);
  const severities = useNotificationsPopoverStore((state) => state.severities);
  const categories = useNotificationsPopoverStore((state) => state.categories);
  return useMergedNotificationSelector((rows) =>
    recentIds(rows, severities, categories, unreadOnly),
  );
}

const recentIds = weakMapMemoize(
  (
    rows: readonly MergedNotificationRow[],
    severities: ReadonlySet<HostNotificationSeverity>,
    categories: ReadonlySet<NotificationCategory>,
    unreadOnly: boolean,
  ) =>
    rows
      .filter(
        (row) =>
          classifyNotificationLifecycle(row).section === "recent" &&
          severities.has(row.severity) &&
          categories.has(row.category) &&
          (!unreadOnly || row.readAt === null),
      )
      .sort(compareRecentOrder)
      .map((row) => row.feedId),
  { resultEqualityCheck: sameOrderedItems },
);

function rowFromLocalFeedId(input: {
  readonly parsed: ParsedFeedId;
  readonly feedMode: "local" | "cloud" | "upgrade-required";
  readonly hostEntry: HostNotificationFeedEntry | null;
  readonly appLocalEntry: AppLocalNotificationEntry | null;
  readonly globalEntry: NotificationEntry | null;
  readonly hostOriginId: string | null;
}): MergedNotificationRow | null {
  // Mode gates ONCE, at the top: every local-plane source renders in both
  // real modes now - host rows as the host plane beside the cloud copy in
  // cloud mode, app-local and global rows because no host or cloud feed can
  // reproduce them - so the only mode with nothing to say is
  // upgrade-required.
  if (input.feedMode === "upgrade-required") return null;
  switch (input.parsed.source) {
    case "host":
      return input.hostEntry === null || !isShownHostEntry(input.hostEntry)
        ? null
        : rowFromHostEntryForOrigin(
            input.hostEntry,
            input.hostOriginId,
            input.parsed.originHostId === null
              ? hostFeedId(input.hostEntry.id)
              : otherOriginFeedId(
                  input.parsed.originHostId,
                  input.hostEntry.id,
                ),
          );
    case "app-local":
      return input.appLocalEntry === null
        ? null
        : rowFromAppLocalEntry(input.appLocalEntry);
    case "global":
      return input.globalEntry === null
        ? null
        : rowFromGlobalEntry(input.globalEntry);
    case "cloud":
      return null;
  }
}

/** Another origin's rows the merged list shows: its accepted delta's, with
 * that host's identity. */
function otherOriginListedRows(
  origin: OtherOriginPlane,
): ReadonlyArray<MergedNotificationRow> {
  if (origin.reading !== "delta") return [];
  return Object.values(origin.byId)
    .filter((entry) => isShownHostEntry(entry))
    .map((entry) =>
      rowFromHostEntryForOrigin(
        entry,
        origin.hostId,
        otherOriginFeedId(origin.hostId, entry.id),
      ),
    );
}

/** What the rows of every other origin's accepted delta add to a count,
 * among the kinds `counted` admits. */
function otherOriginsContribution(
  origins: ReadonlyArray<OtherOriginPlane>,
  counted: CountedNotificationSeverities,
): NotificationContribution {
  let unread = 0;
  let attention = 0;
  for (const origin of origins) {
    if (origin.reading !== "delta") continue;
    const slice = entriesContribution(
      Object.values(origin.byId),
      isCountedHostEntry,
      counted,
    );
    unread += slice.unread;
    attention += slice.attention;
  }
  return { unread, attention };
}

function rowFromCloudFeedId(input: {
  readonly feedMode: "local" | "cloud" | "upgrade-required";
  readonly cloudRow: HostNotificationsCloudFeedRowV113 | undefined;
}): MergedNotificationRow | null {
  if (
    input.feedMode !== "cloud" ||
    input.cloudRow === undefined ||
    isAutomaticAgentRecovery(input.cloudRow.entry)
  )
    return null;
  return rowFromCloudFeedRow(input.cloudRow);
}

/** A host row the merged list shows: neither an automatic recovery nor a
 * kind the center no longer carries. */
function isShownHostEntry(entry: HostNotificationFeedEntry): boolean {
  return (
    !isAutomaticAgentRecovery(entry) && !isDroppedNotification(entry, null)
  );
}

/** A host row the merged list shows and counts: a bot's row is listed
 * uncounted. */
function isCountedHostEntry(entry: HostNotificationFeedEntry): boolean {
  return isShownHostEntry(entry) && !isBotNotification(entry);
}

/**
 * What the host plane and the cloud copy add to a cloud-mode count, from the
 * one row set the list shows (`host-copy-delta.ts`).
 *
 * The copy part is the copy's summary moved by every row an accepted delta
 * hides or patches, the notification host's and every other origin's. Each
 * other origin adds its accepted delta's rows. The notification host's part
 * follows how its plane reads:
 *
 * - `delta`: every listed host row - the delta's rows, which the copy cannot
 *   hold;
 * - `awaiting`: nothing - the previous frame's rows are not the delta's;
 * - `released` (an older host, or nothing reported): the host summary, as
 *   released. A disconnect nulls it while its rows stay listed, so the listed
 *   rows are counted from the entries then.
 */
function cloudModeContribution(input: {
  readonly cloudSummary: NotificationContribution | null;
  readonly cloudRows: NotificationHostPlane["copyRows"];
  readonly plane: NotificationHostPlane;
  readonly hostSummary: NotificationContribution | null;
  readonly counted: CountedNotificationSeverities;
}): NotificationContribution {
  const { plane, counted } = input;
  const copy = mergedCopyDeltaContribution({
    copyRows: input.cloudRows,
    copyBase: input.cloudSummary ?? { unread: 0, attention: 0 },
    delta: plane.appliedJoin,
    deltaEntries: [],
    keep: (entry) => !isBotNotification(entry),
    counted,
  });
  const others = otherOriginsContribution(plane.otherOrigins, counted);
  const host = hostPlaneContribution(plane, input.hostSummary, counted);
  return {
    unread: copy.unread + others.unread + host.unread,
    attention: copy.attention + others.attention + host.attention,
  };
}

/** The notification host's part of {@link cloudModeContribution}, among the
 * kinds `counted` admits. While released, its summary also counts rows past
 * the loaded page. */
const hostPlaneContribution = weakMapMemoize(function hostPlaneContribution(
  plane: NotificationHostPlane,
  hostSummary: NotificationContribution | null,
  counted: CountedNotificationSeverities,
): NotificationContribution {
  if (plane.reading === "released" && hostSummary !== null) return hostSummary;
  return entriesContribution(
    Object.values(plane.hostById),
    (entry) => isCountedHostEntry(entry) && hostRowsInMergedSet(plane.reading),
    counted,
  );
});

function contributionOfSummary(
  summary: {
    readonly unreadCount: number;
    readonly attentionCount: number;
  } | null,
): NotificationContribution | null {
  return summary === null
    ? null
    : { unread: summary.unreadCount, attention: summary.attentionCount };
}

/** `cloudModeContribution` among the kinds `counted` admits. */
function getCloudModeContribution(
  counted: CountedNotificationSeverities,
): NotificationContribution {
  const { summary, rows } = useCloudNotificationsStore.getState();
  return cloudContribution(
    getNotificationHostPlane(),
    counted,
    cloudCountInputs(rows, summary),
    getHostSummary(counted),
  );
}

const cloudCountInputs = weakMapMemoize(
  (
    cloudRows: CloudNotificationsState["rows"],
    summary: CloudNotificationsState["summary"],
  ) => ({ cloudRows, cloudSummary: contributionOfSummary(summary) }),
);

const cloudContribution = weakMapMemoize(
  (
    plane: NotificationHostPlane,
    counted: CountedNotificationSeverities,
    cloud: {
      readonly cloudRows: CloudNotificationsState["rows"];
      readonly cloudSummary: NotificationContribution | null;
    },
    hostSummary: NotificationContribution | null,
  ) =>
    cloudModeContribution({
      ...cloud,
      plane,
      hostSummary,
      counted,
    }),
);

/**
 * The notification host's unread as the cloud-mode count takes it. Mark all
 * reaches those rows over the host, whatever the cloud lane's connection, and
 * while its plane reads as released, rows past the loaded page are counted
 * but not listed.
 */
export function useCloudModeHostUnreadCount(): number {
  return useNotificationSnapshot(
    () =>
      hostPlaneContribution(
        getNotificationHostPlane(),
        getHostSummary(EVERY_SEVERITY_COUNTED),
        EVERY_SEVERITY_COUNTED,
      ).unread,
  );
}

/** Unread rows the list shows, by source. */
export interface ListedNotificationUnreadCounts {
  readonly cloud: number;
  readonly host: number;
  readonly appLocal: number;
  readonly global: number;
}

/**
 * The unread rows the merged list shows, by source: what Mark all can act
 * on. Not a count - it takes every listed unread row, invitations and
 * app-local rows included, which the count gate leaves out
 * (`notificationCountsTowardUnread`), so Mark all stays enabled beside any
 * unread row.
 */
export function useListedNotificationUnreadCounts(): ListedNotificationUnreadCounts {
  return useMergedNotificationSelector(listedCounts);
}

const listedCounts = weakMapMemoize(
  (rows: readonly MergedNotificationRow[]) => {
    const counts = { cloud: 0, host: 0, appLocal: 0, global: 0 };
    for (const row of rows) {
      if (row.readAt !== null) continue;
      switch (row.source) {
        case "cloud":
          counts.cloud += 1;
          break;
        case "host":
          counts.host += 1;
          break;
        case "app-local":
          counts.appLocal += 1;
          break;
        case "global":
          counts.global += 1;
          break;
      }
    }
    return counts;
  },
  { resultEqualityCheck: shallow },
);

/**
 * What the host summary counts for held rows the bell does not count, among
 * the kinds `counted` admits: the rows the merged list drops, and the bot rows
 * it lists uncounted.
 */
function uncountedHostSummaryContribution(
  hostById: Readonly<Record<string, HostNotificationFeedEntry>>,
  counted: CountedNotificationSeverities,
): NotificationContribution {
  return entriesContribution(
    Object.values(hostById),
    (entry) => isDroppedNotification(entry, null) || isBotNotification(entry),
    counted,
  );
}

/** Whether a kind of notification is switched off on this device. */
function narrowsSeverities(counted: CountedNotificationSeverities): boolean {
  return NOTIFICATION_SEVERITIES.some((severity) => !counted[severity]);
}

/** How many of the Notifications room's unread entries the count gate admits
 * among the kinds `counted` admits. Only an invitation is attention-grade, and
 * the gate never admits one, so the room lights a quiet dot at most. */
const countedRoomUnread = weakMapMemoize(
  (
    entries: readonly NotificationEntry[],
    counted: CountedNotificationSeverities,
  ): number => {
    let unread = 0;
    for (const entry of entries) {
      if (entry.readAt !== null) continue;
      if (
        !notificationCountsTowardUnread(
          { plane: "room", event: entry.event },
          counted,
        )
      ) {
        continue;
      }
      unread += 1;
    }
    return unread;
  },
);

/** A successful non-human turn advances terminal glyph chronology but is not
 * itself notification history. The durable row must reach cloud indicator
 * projection, so presentation filters it here instead of deleting it from the
 * feed upstream. */
function isAutomaticAgentRecovery(entry: {
  readonly kind: string;
  readonly payload: unknown;
}): boolean {
  if (entry.kind !== "agent.stopped") return false;
  const payload = entry.payload;
  return (
    typeof payload === "object" &&
    payload !== null &&
    "automaticRecovery" in payload &&
    payload.automaticRecovery === true
  );
}

function listedHostEntry(
  id: string,
  origin: string | null,
  feedMode: NotificationFeedMode,
): HostNotificationFeedEntry | null {
  if (origin !== null) {
    const slice = getNotificationHostPlane().otherOrigins.find(
      (item) => item.hostId === origin,
    );
    return slice?.reading === "delta" && Object.hasOwn(slice.byId, id)
      ? slice.byId[id]
      : null;
  }
  const { byId } = useHostNotificationsStore.getState();
  if (!Object.hasOwn(byId, id)) return null;
  if (
    feedMode === "cloud" &&
    !hostRowsInMergedSet(getNotificationHostPlane().reading)
  )
    return null;
  return byId[id];
}

export function useMergedNotificationRow(
  feedId: string,
): MergedNotificationRow | null {
  const feedMode = useNotificationFeedMode();
  const notificationHostId = useNotificationResolveHostId();
  const parsed = parseFeedId(feedId);
  return useNotificationSnapshot(() => {
    if (parsed === null || feedMode === "upgrade-required") return null;
    if (parsed.source === "cloud") {
      return rowFromCloudFeedId({
        feedMode,
        cloudRow: getNotificationHostPlane().copyRows[feedId],
      });
    }
    const id = parsed.sourceId;
    const origin = parsed.originHostId;
    const hostEntry =
      parsed.source === "host" ? listedHostEntry(id, origin, feedMode) : null;
    return rowFromLocalFeedId({
      parsed,
      feedMode,
      hostEntry,
      appLocalEntry:
        parsed.source === "app-local"
          ? (useAppLocalNotificationsStore.getState().byId[id] ?? null)
          : null,
      globalEntry:
        parsed.source === "global"
          ? (roomEntriesById(useNotificationsStore.getState().entries).get(
              id,
            ) ?? null)
          : null,
      hostOriginId: origin ?? notificationHostId,
    });
  });
}

function getHostSummary(
  counted: CountedNotificationSeverities,
): NotificationContribution | null {
  const host = useHostNotificationsStore.getState();
  return shownHostSummary(
    host.byId,
    selectHostNotificationSummary(host),
    counted,
  );
}

/**
 * The host summary less the held rows the bell does not count: the one
 * adjusted host summary behind the bell, the unread count and the Mark-all
 * gate. A host whose protocol hides the dropped kinds already leaves them out
 * of its summary, so nothing is subtracted for them there; that part is the
 * fallback for an older host.
 *
 * With a kind switched off, it is the summary's counts for the kinds
 * `counted` admits (`bySeverity`). A host whose summary has no per-kind
 * counts gives its totals, every kind included.
 */
const shownHostSummary = weakMapMemoize(
  (
    hostById: NotificationHostPlane["hostById"],
    rawHostSummary: HostNotificationsSummaryV110 | null,
    counted: CountedNotificationSeverities,
  ): NotificationContribution | null => {
    if (rawHostSummary === null) return null;
    const bySeverity = rawHostSummary.bySeverity;
    if (bySeverity === undefined || !narrowsSeverities(counted)) {
      const dropped = uncountedHostSummaryContribution(
        hostById,
        EVERY_SEVERITY_COUNTED,
      );
      return {
        unread: Math.max(0, rawHostSummary.unreadCount - dropped.unread),
        attention: Math.max(
          0,
          rawHostSummary.attentionCount - dropped.attention,
        ),
      };
    }
    let unread = 0;
    let attention = 0;
    for (const severity of NOTIFICATION_SEVERITIES) {
      if (!counted[severity]) continue;
      unread += bySeverity[severity].unread;
      attention += bySeverity[severity].attention;
    }
    const dropped = uncountedHostSummaryContribution(hostById, counted);
    return {
      unread: Math.max(0, unread - dropped.unread),
      attention: Math.max(0, attention - dropped.attention),
    };
  },
);

/**
 * The list's unread count, behind Mark all read. App-local rows are listed but
 * never counted: they are one device's own state, which no other device and
 * no closed-phone count can see. Every kind counts here, whatever Settings →
 * Alerts switches off; the marks read `useNotificationBellState` instead.
 */
export function useMergedNotificationUnreadCount(): number {
  const feedMode = useNotificationFeedMode();
  return useNotificationSnapshot(() => {
    if (feedMode === "upgrade-required") return 0;
    const globalUnread = useNotificationsStore.getState().unreadCount;
    if (feedMode === "cloud")
      return (
        getCloudModeContribution(EVERY_SEVERITY_COUNTED).unread + globalUnread
      );
    // A disconnect nulls the summary but leaves the host entries listed.
    const hostSummary = getHostSummary(EVERY_SEVERITY_COUNTED);
    return (
      (hostSummary?.unread ??
        listedHostUnread(useHostNotificationsStore.getState().byId)) +
      globalUnread
    );
  });
}

const listedHostUnread = weakMapMemoize(
  (hostById: NotificationHostPlane["hostById"]) =>
    entriesContribution(
      Object.values(hostById),
      isCountedHostEntry,
      EVERY_SEVERITY_COUNTED,
    ).unread,
);

export type NotificationBellState =
  | { readonly kind: "unknown" }
  | { readonly kind: "clear" }
  | { readonly kind: "quietDot" }
  | { readonly kind: "attention"; readonly count: number };

/**
 * The bell's exact/quiet-dot/clear/unknown state. `unknown` wins outright
 * whenever the serving feed's summary is null - the cloud's in cloud mode,
 * the host's otherwise - so a partial-but-exact collaboration/system
 * contribution never gets promoted into a composite number, per the "never
 * present a stale/understated count as exact" invariant.
 *
 * Attention is the count of what needs the person: the serving feed's
 * summary (in cloud mode, the cloud copy and the host plane as one row set,
 * `cloudModeContribution`). Invitations and app-local rows are listed but not
 * counted (`notificationCountsTowardUnread`). Every other collaboration row is
 * unread activity, the quiet dot.
 *
 * `unknown` RENDERS DISTINGUISHABLY from `clear` - `s5-parity-gaps` gap 3,
 * and `s5-status-truthfulness`'s class rule.
 *
 * It used to render identically: no dot, plain bell. The reasoning was that a
 * bare gray dot with no path forward was confusing about whether the cause was
 * "still connecting" or "this host will never support notifications" - a real
 * objection, and the wrong conclusion. The modern free tier selects
 * mixed/cloud mode, where an unavailable cloud summary drives this straight to
 * `unknown`, so the case is the STEADY STATE for those users rather than a
 * connecting blip. Rendered as `clear` it is a positive claim that nothing is
 * waiting, made by a UI that does not know.
 *
 * The confusion objection is answered where it actually belongs - in the
 * indicator's own affordance (a muted outline dot with an explanatory label)
 * rather than by suppressing the state.
 *
 * Only the kinds switched on in Settings → Alerts on this device count
 * (`useCountedNotificationSeverities`), in every term: a row of a kind that
 * is off is still listed, unread, and lights nothing. A bot's row is listed
 * and never counts.
 */
export function useNotificationBellState(): NotificationBellState {
  const feedMode = useNotificationFeedMode();
  const counted = useCountedNotificationSeverities();
  return useNotificationSnapshot<NotificationBellState>(() => {
    if (feedMode === "upgrade-required") return { kind: "clear" };
    if (
      feedMode === "cloud" &&
      useCloudNotificationsStore.getState().summary === null
    )
      return { kind: "unknown" };
    const summary =
      feedMode === "cloud"
        ? getCloudModeContribution(counted)
        : getHostSummary(counted);
    if (summary === null) return { kind: "unknown" };
    if (summary.attention > 0)
      return { kind: "attention", count: summary.attention };
    const roomUnread = countedRoomUnread(
      useNotificationsStore.getState().entries,
      counted,
    );
    return summary.unread + roomUnread > 0
      ? { kind: "quietDot" }
      : { kind: "clear" };
  });
}

/** Screen-reader label matching the visual bell state exactly - never a bare
 * count with no state context. `unknown` has its OWN label now: it renders its
 * own indicator, and a screen-reader user hearing "Notifications" for a state
 * that visibly differs is the same false-clear one layer down. */
export function notificationBellAccessibleLabel(
  state: NotificationBellState,
): string {
  switch (state.kind) {
    case "unknown":
      return "Notifications, status unavailable";
    case "clear":
      return "Notifications";
    case "quietDot":
      return "Notifications, unread activity";
    case "attention": {
      const noun =
        state.count === 1 ? "notification needs" : "notifications need";
      return `Notifications, ${state.count} ${noun} attention`;
    }
  }
}

export interface NotificationCenterHostState {
  readonly hostLabel: string | null;
  /** True when task activity cannot be shown as complete right now - either
   * there is no active host or its exact summary hasn't landed yet.
   * Collaboration/system rows remain valid and visible either way. */
  readonly isPartial: boolean;
}

/** Active-host subtitle/partial-state selector for the center header. */
export function useNotificationCenterHostState(): NotificationCenterHostState {
  const notificationHostId = useNotificationResolveHostId();
  const hostEntry = useHostDirectoryEntry(notificationHostId ?? "");
  const feedMode = useNotificationFeedMode();
  const isPartial = useNotificationSnapshot(() => {
    if (
      notificationHostId === null ||
      selectHostNotificationSummary(useHostNotificationsStore.getState()) ===
        null
    )
      return true;
    if (feedMode !== "cloud") return false;
    if (useCloudNotificationsStore.getState().summary === null) return true;
    // Every origin can still supply rows the cloud copy does not hold.
    const plane = getNotificationHostPlane();
    return (
      plane.reading === "awaiting" ||
      plane.otherOrigins.some((origin) => origin.reading === "awaiting")
    );
  });
  return { hostLabel: hostEntry?.label ?? null, isPartial };
}

/**
 * The LIVE cloud verdict, read at dispatch time.
 *
 * `feedMode === "cloud"` is a rendered fact: the session provider closes and
 * resets the cloud lanes in an effect when a signed-in session is demoted to
 * `unverified`, so for the commit/effect window in between the popover (or
 * its clear confirmation) still holds actionable cloud rows and callbacks.
 * The retained local-host connection carries no renderer verdict, so a cloud
 * write dispatched in that window goes out on the still-valid bearer after
 * authorization was withdrawn. Every cloud-feed mutation below re-reads the
 * store here instead of trusting its closure.
 */
function cloudAuthorizedNow(): boolean {
  return authorizesCloudCapability(useAuthStore.getState().status);
}

/** The gesture and current feed must both belong to the live account.
 * Checking the feed owner also closes an identity change's commit/effect gap. */
function cloudFeedAuthorizedNow(originatingAccountId: string | null): boolean {
  const accountId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return (
    cloudAuthorizedNow() &&
    accountId !== null &&
    originatingAccountId === accountId &&
    useCloudNotificationsStore.getState().accountId === accountId
  );
}

/**
 * Whether a host-plane write may go out now.
 *
 * Every host write that takes this gate is WHOLE-ORIGIN: it reaches the
 * cloud-home replicas the host's origin store holds beside its local rows.
 * That is `markRead` (its request is `{ kind: "ids" | "entity" }` with no
 * `home` selector at any negotiated version, in every mode), `clearAll@1.0`
 * (no selector either), and `markAllRead` in `local` mode, where the host is
 * below the partition floors. A session whose verdict was withdrawn
 * (`unverified`) is still admitted to the host lane, so without this gate a
 * marker it set there became a cloud write deferred past the authorization
 * that withheld it, once the origin replicated. Same rule as the
 * Notifications-room lanes, same dispatch-time read.
 *
 * Exactly ONE host write is exempt and does not call this: `markAllRead` in
 * `cloud` mode, whose request carries `home: "local"` (`@1.1`) and touches
 * local-home rows only - rows that need no cloud verdict.
 */
function hostOriginWriteAuthorized(): boolean {
  return cloudAuthorizedNow();
}

type NotificationReadActions = Pick<
  MergedNotificationsActions,
  "markAsRead" | "markCloudEntryRead" | "markEntityAsRead"
>;

// Reading a row or acknowledging a click never depends on a page cursor or
// the version a bulk gesture would cover. Keep the same live dispatch guards
// for these callers and the notification center.
export function useNotificationReadActions(): NotificationReadActions {
  return useNotificationReadDispatch().readActions;
}

function useNotificationReadDispatch() {
  const originatingAccountId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const feedMode = useNotificationFeedMode();
  // See `HeldNotificationFeedModeResult.settling`: partition-dependent unary
  // calls wait while a held `cloud` host is re-negotiating.
  const feedModeSettling = useNotificationFeedModeSettling();
  // Async row actions can retain an older hook result. Publish only committed
  // mode changes, so those callbacks never dispatch using their render's mode.
  const liveFeedMode = useRef(feedMode);
  const liveFeedModeSettling = useRef(feedModeSettling);
  useLayoutEffect(() => {
    liveFeedMode.current = feedMode;
    liveFeedModeSettling.current = feedModeSettling;
  }, [feedMode, feedModeSettling]);
  const canMutateCloudEntry = useCallback(
    (entryId: string, accountId: string | null): boolean =>
      liveFeedMode.current === "cloud" &&
      cloudFeedAuthorizedNow(accountId) &&
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId(entryId)
      ] !== undefined,
    [],
  );
  // Bound to the host that OWNS the notification streams, not the app-wide
  // active host. Every mutation below addresses a row that came from that
  // host's origin store (or its relayed cloud lane), so routing them anywhere
  // else marks the wrong store read and pages the wrong cursor.
  const notificationHost = useNotificationResolveHost();
  const notificationHostId = notificationHost.hostId;
  const client = notificationHost.client;
  // Cloud mutations address the peer that owns the open cloud stream.
  const hostBinding = useHostBinding();
  const cloudFeedPeerHostId = useContext(NotificationCloudFeedPeerContext);
  const cloudFeedClient = useMemo(() => {
    if (cloudFeedPeerHostId !== undefined) {
      if (cloudFeedPeerHostId === null) return null;
      return resolveNamedHostClient(hostBinding, cloudFeedPeerHostId);
    }
    if (
      client !== null ||
      hostBinding === null ||
      readProcessHostRpcTierPlan().pool === null
    )
      return client;
    return resolvePoolTierHostClient(hostBinding.hostClient);
  }, [client, cloudFeedPeerHostId, hostBinding]);
  const queryClient = useQueryClient();
  const globalMarkAsRead = useNotificationsStore((state) => state.markAsRead);
  const appLocalMarkAsRead = useAppLocalNotificationsStore(
    (state) => state.markAsRead,
  );
  const isCurrentFeed = useCallback(
    (feed: NotificationFeedDispatchContext): boolean =>
      liveFeedMode.current === feed.feedMode &&
      useCloudNotificationsStore.getState().sessionEpoch === feed.sessionEpoch,
    [],
  );
  const captureCurrentFeed = useCallback(
    (): NotificationFeedDispatchContext => ({
      feedMode: liveFeedMode.current,
      sessionEpoch: useCloudNotificationsStore.getState().sessionEpoch,
    }),
    [],
  );
  const requireCurrentFeed = useCallback(
    (feed: NotificationFeedDispatchContext, method: string): void => {
      if (
        !isCurrentFeed(feed) ||
        liveFeedMode.current === "upgrade-required" ||
        liveFeedModeSettling.current
      ) {
        throw new NotificationFeedChangedError(method);
      }
    },
    [isCurrentFeed],
  );

  const captureCloudMutationContext = useCallback(
    (): CloudFeedMutationContext => ({
      hostId: cloudFeedClient?.getActiveHostId() ?? null,
      sessionEpoch: useCloudNotificationsStore.getState().sessionEpoch,
      overlayEpoch: useCloudNotificationsStore.getState().overlayEpoch,
      accountId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
    [cloudFeedClient],
  );
  const isCurrentCloudMutation = useCallback(
    (context: CloudFeedMutationContext | null): boolean =>
      context !== null &&
      liveFeedMode.current === "cloud" &&
      cloudFeedAuthorizedNow(context.accountId) &&
      cloudFeedClient?.getActiveHostId() === context.hostId &&
      useCloudNotificationsStore.getState().sessionEpoch ===
        context.sessionEpoch &&
      (useAuthStore.getState().contextMetadata?.userId ?? null) ===
        context.accountId,
    [cloudFeedClient],
  );
  /**
   * Records a confirmed cloud write's feed version as the account's floor so a
   * cached replica from before the write is not shown on the next cold open.
   * Write refusals (`unavailable`) never degrade the read stream's
   * `connectionState`: mutations are stateless and the stream owns its own
   * connectivity state.
   */
  const recordCloudConfirmedWrite = (
    version: number,
    context: CloudFeedMutationContext | null,
  ): void => {
    if (context === null) return;
    const liveAccountId =
      useAuthStore.getState().contextMetadata?.userId ?? null;
    if (
      context.accountId !== null &&
      context.accountId === liveAccountId &&
      cloudAuthorizedNow()
    ) {
      noteNotificationFeedConfirmedWrite(context.accountId, version);
    }
  };
  const cloudMarkRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.markRead",
    CloudFeedMutationScope,
    CloudMarkReadVariables
  >({
    client: cloudFeedClient,
    method: "host.notifications.cloudFeed.markRead",
    mapVariables: (variables) => {
      if (variables.bulkFeed !== null) {
        requireCurrentFeed(
          variables.bulkFeed,
          "host.notifications.cloudFeed.markRead",
        );
      }
      const accountId = variables.mutationContext.originatingAccountId;
      if (
        variables.byOccurrence
          ? liveFeedMode.current !== "cloud" ||
            !cloudFeedAuthorizedNow(accountId)
          : !canMutateCloudEntry(variables.entryId, accountId)
      ) {
        throw new NotificationFeedChangedError(
          "host.notifications.cloudFeed.markRead",
        );
      }
      variables.mutationContext.current = captureCloudMutationContext();
      return { entryId: variables.entryId };
    },
    options: {
      mutationKey: notificationsMutationKeys.cloudMarkRead(),
      onMutate: (variables) => variables.mutationContext,
      onSuccess: (data, variables, context) => {
        const accountId =
          context.current?.accountId ??
          variables.mutationContext.originatingAccountId;
        const overlayEpoch =
          context.current?.overlayEpoch ??
          useCloudNotificationsStore.getState().overlayEpoch;
        if (data.status === "applied" && data.version !== null) {
          useCloudNotificationsStore.getState().confirmEntryReadOverlay({
            entryId: variables.entryId,
            version: data.version,
            readAt: variables.readAt,
            token: variables.overlayToken,
            accountId,
            overlayEpoch,
          });
          recordCloudConfirmedWrite(data.version, context.current);
          return;
        }
        useCloudNotificationsStore.getState().dropEntryReadOverlay({
          entryId: variables.entryId,
          token: variables.overlayToken,
          accountId,
          overlayEpoch,
        });
      },
      onError: (_error, variables, context) => {
        const accountId =
          context?.current?.accountId ??
          variables.mutationContext.originatingAccountId;
        const overlayEpoch =
          context?.current?.overlayEpoch ??
          useCloudNotificationsStore.getState().overlayEpoch;
        useCloudNotificationsStore.getState().dropEntryReadOverlay({
          entryId: variables.entryId,
          token: variables.overlayToken,
          accountId,
          overlayEpoch,
        });
      },
    },
  });
  const markHostRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.markRead",
    HostNotificationMutationContext,
    { readonly feedId: string; readonly sourceId: string }
  >({
    client,
    method: "host.notifications.markRead",
    mapVariables: (variables) => {
      if (
        liveFeedMode.current === "upgrade-required" ||
        !Object.hasOwn(
          useHostNotificationsStore.getState().byId,
          variables.sourceId,
        ) ||
        !hostOriginWriteAuthorized()
      ) {
        throw new NotificationFeedChangedError("host.notifications.markRead");
      }
      return { kind: "ids", ids: [variables.sourceId] };
    },
    options: {
      mutationKey: notificationsMutationKeys.markRead(),
      onMutate: () => captureHostNotificationMutationContext(client),
      onSuccess: (_data, variables, context) => {
        if (!isCurrentHostNotificationMutation(client, context)) return;
        useHostNotificationsStore
          .getState()
          .markReadLocally(
            [variables.sourceId],
            Date.now(),
            context.snapshotEpoch,
          );
        // Tab/sidebar indicators are otherwise refreshed only by this row's
        // `readStateChanged` echo on the feed stream; invalidate here too so
        // a successful mark-read clears them over the unary channel even
        // while that stream is down.
        invalidateIndicatorsForHostRow(
          queryClient,
          client,
          context.hostId,
          variables.sourceId,
        );
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (!isCurrentHostNotificationMutation(client, context)) return;
        toastFromHostError(error, "Couldn't mark the notification as read.");
      },
    },
  });

  // Another origin's rows mutate through that origin's own host, never the
  // notification host: its rows live in that host's store alone. Each write
  // re-projects that host's stream, whose next delta carries the change; the
  // local write below only shows it before then.
  // A surface that asks that host for its dots (local mode, or the serving
  // host while the cloud feed is not live) holds a cached `indicatorState`, so
  // each write through it re-asks that cache, as the notification host's
  // writes do, whether or not the local write lands.
  const invalidateOriginIndicators = (hostId: string): void => {
    invalidateNotificationIndicators(
      queryClient,
      hostId,
      resolveNamedHostClient(hostBinding, hostId),
    );
  };
  const otherOriginMarkRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.markRead",
    OtherOriginMutationContext,
    OtherOriginRowVariables
  >({
    client: (variables) =>
      resolveNamedHostClient(hostBinding, variables.hostId),
    method: "host.notifications.markRead",
    mapVariables: (variables) => {
      if (
        liveFeedMode.current !== "cloud" ||
        !otherOriginRowListed(variables.hostId, variables.sourceId) ||
        !hostOriginWriteAuthorized()
      ) {
        throw new NotificationFeedChangedError("host.notifications.markRead");
      }
      return { kind: "ids", ids: [variables.sourceId] };
    },
    options: {
      mutationKey: notificationsMutationKeys.markRead(),
      onMutate: (variables) => captureOtherOriginContext(variables.hostId),
      onSuccess: (_data, variables, context) => {
        useHostNotificationsStore
          .getState()
          .markOriginReadLocally(
            context.hostId,
            [variables.sourceId],
            Date.now(),
            context.epoch,
          );
        invalidateOriginIndicators(context.hostId);
      },
      onError: (error) => {
        if (error instanceof NotificationFeedChangedError) return;
        toastFromHostError(error, "Couldn't mark the notification as read.");
      },
    },
  });
  // Another origin's row, through its own host. Whole-origin, as every
  // `markRead` is, so it takes the verdict gate.
  const otherOriginMarkReadMutate = otherOriginMarkRead.mutate;
  const markOtherOriginRowRead = useCallback(
    (hostId: string, sourceId: string): void => {
      if (
        liveFeedMode.current !== "cloud" ||
        !otherOriginRowListed(hostId, sourceId) ||
        !hostOriginWriteAuthorized()
      ) {
        return;
      }
      otherOriginMarkReadMutate({ hostId, sourceId });
    },
    [otherOriginMarkReadMutate],
  );
  const markHostReadMutate = markHostRead.mutate;
  const markHostRowRead = useCallback(
    (feedId: string, parsed: ParsedFeedId): void => {
      if (parsed.originHostId !== null) {
        markOtherOriginRowRead(parsed.originHostId, parsed.sourceId);
        return;
      }
      if (
        !Object.hasOwn(
          useHostNotificationsStore.getState().byId,
          parsed.sourceId,
        )
      )
        return;
      // Both halves, matching `markAllAsRead` / `clearAll`. A retained
      // `host:` row outlives the host that minted it, and after that
      // disconnect the client can still be non-null while
      // `notificationHostId` is already null - dispatching then sends an
      // unbound mutation whose only visible effect is an error toast on a
      // row that was never going to update.
      if (client === null || notificationHostId === null) return;
      // Whole-origin in EVERY mode: `markRead` has no `home` selector, and
      // a retained `host:` row in cloud mode can name an epic that is
      // cloud-homed by the time the click lands.
      if (!hostOriginWriteAuthorized()) return;
      markHostReadMutate({ feedId, sourceId: parsed.sourceId });
    },
    [markOtherOriginRowRead, client, notificationHostId, markHostReadMutate],
  );

  /** Shows the row read at once, and unread again if the cloud refuses. */
  const markCloudRowRead = useCallback(
    async (
      entryId: string,
      bulkFeed: NotificationFeedDispatchContext | null,
    ): Promise<boolean> => {
      if (!canMutateCloudEntry(entryId, originatingAccountId)) return false;
      const readAt = Date.now();
      const overlayToken = nextCloudEntryReadOverlayToken();
      const cloudStore = useCloudNotificationsStore.getState();
      cloudStore.markReadLocally(entryId, readAt);
      cloudStore.beginEntryReadOverlay({
        entryId,
        readAt,
        token: overlayToken,
        accountId: originatingAccountId,
        overlayEpoch: cloudStore.overlayEpoch,
      });
      return cloudMarkRead
        .mutateAsync({
          entryId,
          readAt,
          overlayToken,
          bulkFeed,
          byOccurrence: false,
          mutationContext: { originatingAccountId, current: null },
        })
        .then(
          (result) => result.status === "applied",
          () => false,
        );
    },
    [canMutateCloudEntry, cloudMarkRead, originatingAccountId],
  );

  const readActions = useMemo<NotificationReadActions>(
    () => ({
      markAsRead: (target) => {
        if (liveFeedMode.current === "upgrade-required") return;
        const feedId = typeof target === "string" ? target : target.feedId;
        const parsed = parseFeedId(feedId);
        if (parsed === null) return;
        if (parsed.source === "app-local") {
          if (
            !Object.hasOwn(
              useAppLocalNotificationsStore.getState().byId,
              parsed.sourceId,
            )
          )
            return;
          appLocalMarkAsRead(parsed.sourceId, Date.now());
          return;
        }
        if (parsed.source === "cloud") {
          if (typeof target !== "string")
            void markCloudRowRead(target.sourceId, null);
          return;
        }
        if (parsed.source === "host") {
          markHostRowRead(feedId, parsed);
          return;
        }
        // Only `global` remains once the three cases above return.
        if (
          !useNotificationsStore.getState().entryIds.includes(parsed.sourceId)
        )
          return;
        // The Notifications room is account-backed Yjs state. Its stream is
        // closed on verdict loss but the replica stays rendered, so a local
        // transaction made now is an offline delta the reopen reconciles
        // upstream - a cloud write deferred past the authorization that
        // withheld it. Same rule as the cloud-feed leg above, and the same
        // dispatch-time read.
        if (!cloudAuthorizedNow()) return;
        globalMarkAsRead(parsed.sourceId);
      },
      markCloudEntryRead: async (entryId, clickAccountId) => {
        if (
          liveFeedMode.current !== "cloud" ||
          !cloudFeedAuthorizedNow(clickAccountId)
        ) {
          return "failed";
        }
        const readAt = Date.now();
        const overlayToken = nextCloudEntryReadOverlayToken();
        const cloudStore = useCloudNotificationsStore.getState();
        cloudStore.markReadLocally(entryId, readAt);
        cloudStore.beginEntryReadOverlay({
          entryId,
          readAt,
          token: overlayToken,
          accountId: clickAccountId,
          overlayEpoch: cloudStore.overlayEpoch,
        });
        try {
          const result = await cloudMarkRead.mutateAsync({
            entryId,
            readAt,
            overlayToken,
            bulkFeed: null,
            byOccurrence: true,
            mutationContext: {
              originatingAccountId: clickAccountId,
              current: null,
            },
          });
          return result.status === "applied" ? "applied" : "failed";
        } catch {
          return "failed";
        }
      },
      markEntityAsRead: (originHostId, entity) => {
        if (
          liveFeedMode.current !== "cloud" ||
          !cloudFeedAuthorizedNow(originatingAccountId)
        ) {
          return;
        }
        const consumptionFeed = captureCurrentFeed();
        // Selection, single-flight, backoff and the retry timer all live in
        // the driver: they have to outlive this render and stay single-flight
        // across every caller. There is no cloud mark-many RPC, so the driver
        // serializes per entry the way `markAllAsRead` does.
        requestCloudEntityRead(originHostId, entity, {
          isActive: () =>
            isCurrentFeed(consumptionFeed) &&
            cloudFeedAuthorizedNow(originatingAccountId),
          markRead: async (entryId) => {
            // Thrown rather than skipped: the driver records a resolved
            // `markRead` as done, and a withdrawn verdict is not done - it is
            // a retry once the session is verified again.
            if (!canMutateCloudEntry(entryId, originatingAccountId)) {
              throw new Error("cloud feed entry unavailable");
            }
            const readAt = Date.now();
            const overlayToken = nextCloudEntryReadOverlayToken();
            const currentStore = useCloudNotificationsStore.getState();
            currentStore.beginEntryReadOverlay({
              entryId,
              readAt,
              token: overlayToken,
              accountId: originatingAccountId,
              overlayEpoch: currentStore.overlayEpoch,
            });
            const result = await cloudMarkRead.mutateAsync({
              entryId,
              readAt,
              overlayToken,
              bulkFeed: consumptionFeed,
              byOccurrence: false,
              mutationContext: { originatingAccountId, current: null },
            });
            // `unavailable` is a refusal, not a transport failure - the
            // mutation resolves, so the driver has to be told explicitly or it
            // would record a success the server never performed.
            if (result.status === "unavailable") {
              throw new Error("cloud feed unavailable");
            }
          },
          now: () => Date.now(),
          random: () => Math.random(),
        });
      },
    }),
    [
      globalMarkAsRead,
      appLocalMarkAsRead,
      markHostRowRead,
      captureCurrentFeed,
      isCurrentFeed,
      markCloudRowRead,
      canMutateCloudEntry,
      originatingAccountId,
      cloudMarkRead,
    ],
  );
  return {
    readActions,
    markCloudRowRead,
    originatingAccountId,
    feedMode,
    feedModeSettling,
    liveFeedMode,
    liveFeedModeSettling,
    canMutateCloudEntry,
    notificationHostId,
    client,
    hostBinding,
    cloudFeedClient,
    queryClient,
    isCurrentFeed,
    requireCurrentFeed,
    captureCloudMutationContext,
    isCurrentCloudMutation,
    recordCloudConfirmedWrite,
    cloudMarkRead,
    invalidateOriginIndicators,
  };
}

export function useMergedNotificationsActions(): MergedNotificationsActions {
  const {
    readActions,
    markCloudRowRead,
    originatingAccountId,
    feedMode,
    feedModeSettling,
    liveFeedMode,
    liveFeedModeSettling,
    canMutateCloudEntry,
    notificationHostId,
    client,
    hostBinding,
    cloudFeedClient,
    queryClient,
    isCurrentFeed,
    requireCurrentFeed,
    captureCloudMutationContext,
    isCurrentCloudMutation,
    recordCloudConfirmedWrite,
    cloudMarkRead,
    invalidateOriginIndicators,
  } = useNotificationReadDispatch();
  /**
   * ONE reading of "does this call name the local partition?", spent by every
   * request below that attaches `home` AND by the dispatch floors that some of
   * them claim for it.
   *
   * Hoisted here rather than repeated per call because a floor derived from a
   * second copy of this condition is a floor that can disagree with the frame
   * it is supposed to be about - which is the whole defect the floors exist to
   * close, reintroduced one layer up.
   */
  const sendsHomeSelector = feedMode === "cloud";
  /**
   * The same reading for a bulk write, which also leaves `home` out to a host
   * this client is a delta reader of (`HostFeedBulkVariables.wholeOrigin`).
   * `mapVariables` and the dispatch floor both read it, so a frame never
   * carries a selector no floor was claimed for.
   */
  const bulkSendsHome = (variables: HostFeedBulkVariables): boolean =>
    sendsHomeSelector && !variables.wholeOrigin;
  /**
   * The `list` floor, written ONCE for the three pagination mutations below.
   *
   * They are byte-identical in this respect, and three copies of a floor is
   * three chances to add a fourth pager without one. `list` is the member this
   * class nearly lost: its `@2.2 -> @1.0` downgrade refuses a request carrying
   * `home`, which reads like protection until you notice a downgrade bridges
   * MAJORS. A rollback to `@2.1` or `@2.0` never reaches it - the transport
   * projects the params through the older MINOR's plain `z.object`, which
   * strips `home` and succeeds - so the peer merges whole-origin rows into the
   * cloud lane and answers 200.
   */
  const partitionedListFloor = (): RequiredHostMethodVersion | null =>
    sendsHomeSelector
      ? {
          method: "host.notifications.list",
          version: {
            major: NOTIFICATIONS_PARTITIONED_LIST_MAJOR,
            minor: NOTIFICATIONS_PARTITIONED_LIST_MINOR,
          },
        }
      : null;
  const globalMarkAllAsRead = useNotificationsStore(
    (state) => state.markAllAsRead,
  );
  const appLocalMarkAllAsRead = useAppLocalNotificationsStore(
    (state) => state.markAllAsRead,
  );
  const globalClear = useNotificationsStore((state) => state.clear);
  const appLocalClear = useAppLocalNotificationsStore((state) => state.clear);
  const globalClearAll = useNotificationsStore((state) => state.clearAll);
  const appLocalClearAll = useAppLocalNotificationsStore(
    (state) => state.clearAll,
  );
  const hostNextCursor = useHostNotificationsStore(
    selectHostNotificationRecentCursor,
  );
  const hostAttentionCursor = useHostNotificationsStore(
    selectHostNotificationAttentionCursor,
  );
  const hostUnreadRecentCursor = useHostNotificationsStore(
    selectHostNotificationUnreadRecentCursor,
  );
  const unreadRecentHasLoadedOnce = useHostNotificationsStore(
    selectHostNotificationUnreadRecentHasLoadedOnce,
  );
  const hasHostLoadError = useHostNotificationsStore(
    (state) => state.recentStatus === "error",
  );
  const hasAttentionLoadError = useHostNotificationsStore(
    (state) => state.attentionStatus === "error",
  );
  const hasUnreadRecentLoadError = useHostNotificationsStore(
    (state) => state.unreadRecentStatus === "error",
  );
  const cloudVersion = useCloudNotificationsStore((state) => state.version);
  const cloudSessionEpoch = useCloudNotificationsStore(
    (state) => state.sessionEpoch,
  );
  const cloudConnectionState = useCloudNotificationsStore(
    (state) => state.connectionState,
  );

  // Bulk gestures and cursors describe one rendered feed. A replacement may
  // reuse its version, so matching the version alone cannot establish ownership.
  const renderedFeed = useMemo(
    (): NotificationFeedDispatchContext => ({
      feedMode,
      sessionEpoch: cloudSessionEpoch,
    }),
    [feedMode, cloudSessionEpoch],
  );
  const cloudMarkAllRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.markAllRead",
    CloudFeedMutationScope,
    CloudFeedMarkAllReadVariables
  >({
    client: cloudFeedClient,
    method: "host.notifications.cloudFeed.markAllRead",
    mapVariables: (variables) => {
      if (
        !isCurrentFeed(variables.feed) ||
        liveFeedMode.current !== "cloud" ||
        liveFeedModeSettling.current ||
        !cloudFeedAuthorizedNow(variables.mutationContext.originatingAccountId)
      ) {
        throw new NotificationFeedChangedError(
          "host.notifications.cloudFeed.markAllRead",
        );
      }
      variables.mutationContext.current = captureCloudMutationContext();
      return { observedVersion: variables.observedVersion };
    },
    options: {
      mutationKey: notificationsMutationKeys.cloudMarkAllRead(),
      onMutate: (variables) => variables.mutationContext,
      onSuccess: (data, variables, context) => {
        const accountId =
          context.current?.accountId ??
          variables.mutationContext.originatingAccountId;
        const overlayEpoch =
          context.current?.overlayEpoch ??
          useCloudNotificationsStore.getState().overlayEpoch;
        if (data.status === "applied" && data.version !== null) {
          useCloudNotificationsStore.getState().confirmBulkReadOverlay({
            version: data.version,
            readAt: variables.readAt,
            accountId,
            overlayEpoch,
          });
          recordCloudConfirmedWrite(data.version, context.current);
          return;
        }
        useCloudNotificationsStore.getState().dropBulkReadOverlay({
          readAt: variables.readAt,
          accountId,
          overlayEpoch,
        });
      },
      onError: (_error, variables, context) => {
        const accountId =
          context?.current?.accountId ??
          variables.mutationContext.originatingAccountId;
        const overlayEpoch =
          context?.current?.overlayEpoch ??
          useCloudNotificationsStore.getState().overlayEpoch;
        useCloudNotificationsStore.getState().dropBulkReadOverlay({
          readAt: variables.readAt,
          accountId,
          overlayEpoch,
        });
      },
    },
  });
  const cloudClear = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.clear",
    CloudFeedMutationScope,
    CloudFeedEntryVariables
  >({
    client: cloudFeedClient,
    method: "host.notifications.cloudFeed.clear",
    mapVariables: (variables) => {
      if (
        !canMutateCloudEntry(
          variables.entryId,
          variables.mutationContext.originatingAccountId,
        )
      ) {
        throw new NotificationFeedChangedError(
          "host.notifications.cloudFeed.clear",
        );
      }
      variables.mutationContext.current = captureCloudMutationContext();
      return { entryId: variables.entryId };
    },
    options: {
      mutationKey: notificationsMutationKeys.cloudClear(),
      onMutate: (variables) => variables.mutationContext,
      onSuccess: (data, variables, context) => {
        if (data.status !== "applied" || data.version === null) return;
        const accountId =
          context.current?.accountId ??
          variables.mutationContext.originatingAccountId;
        const overlayEpoch =
          context.current?.overlayEpoch ??
          useCloudNotificationsStore.getState().overlayEpoch;
        useCloudNotificationsStore.getState().confirmEntryClearOverlay({
          entryId: variables.entryId,
          version: data.version,
          accountId,
          overlayEpoch,
        });
        recordCloudConfirmedWrite(data.version, context.current);
      },
    },
  });
  const cloudClearAll = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.clearAll",
    CloudFeedMutationScope,
    CloudFeedClearAllVariables
  >({
    client: cloudFeedClient,
    method: "host.notifications.cloudFeed.clearAll",
    mapVariables: (variables) => {
      if (
        !isCurrentFeed(variables.feed) ||
        liveFeedMode.current !== "cloud" ||
        liveFeedModeSettling.current ||
        !cloudFeedAuthorizedNow(variables.mutationContext.originatingAccountId)
      ) {
        throw new NotificationFeedChangedError(
          "host.notifications.cloudFeed.clearAll",
        );
      }
      variables.mutationContext.current = captureCloudMutationContext();
      return { observedVersion: variables.observedVersion };
    },
    options: {
      mutationKey: notificationsMutationKeys.cloudClearAll(),
      onMutate: (variables) => variables.mutationContext,
      onSuccess: (data, variables, context) => {
        if (data.status !== "applied" || data.version === null) return;
        const accountId =
          context.current?.accountId ??
          variables.mutationContext.originatingAccountId;
        const overlayEpoch =
          context.current?.overlayEpoch ??
          useCloudNotificationsStore.getState().overlayEpoch;
        useCloudNotificationsStore.getState().confirmBulkClearOverlay({
          scope: variables.bulkClearScope,
          version: data.version,
          accountId,
          overlayEpoch,
        });
        recordCloudConfirmedWrite(data.version, context.current);
      },
    },
  });

  const markHostAllRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.markAllRead",
    HostNotificationMutationContext,
    HostFeedBulkVariables
  >({
    client,
    method: "host.notifications.markAllRead",
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.markAllRead");
      const home = bulkSendsHome(variables);
      if (!home && !hostOriginWriteAuthorized()) {
        throw new NotificationFeedChangedError(
          "host.notifications.markAllRead",
        );
      }
      return {
        beforeUpdatedAt: variables.beforeUpdatedAt,
        ...(home ? { home: "local" as const } : {}),
      };
    },
    // Same class as `clearHostAll` below, and for the same structural reason:
    // `markAllRead` has an EMPTY `downgradePathsFromLatest`, so a peer that
    // came back below `@1.1` parses this against its frozen `@1.0` schema and
    // STRIPS `home` rather than refusing it - marking cloud-home rows read
    // that this session was never shown. The settling hold closes the window
    // the renderer can observe; only a dispatch-bound floor closes the one
    // between a settled render and the frame being written.
    //
    // Its sibling `list` carries the same floor, three pagers down. It was
    // briefly excluded here on the grounds that `@2.2` REFUSES a downgrade
    // carrying `home`, which is true and irrelevant: a downgrade path bridges
    // MAJORS, and a rollback to `@2.1` never reaches one. Left as written,
    // that sentence would have contradicted the floors two functions away.
    requiredHostMethodVersion: (variables) =>
      bulkSendsHome(variables)
        ? {
            method: "host.notifications.markAllRead",
            version: {
              major: 1,
              minor: NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR,
            },
          }
        : null,
    options: {
      mutationKey: notificationsMutationKeys.markAllRead(),
      onMutate: () => captureHostNotificationMutationContext(client),
      onSuccess: (_data, variables, context) => {
        if (!isCurrentHostNotificationMutation(client, context)) return;
        useHostNotificationsStore
          .getState()
          .markAllReadLocally(
            variables.beforeUpdatedAt,
            Date.now(),
            context.snapshotEpoch,
          );
        // Same stream-independence rationale as the row-level mark-read; a
        // mark-all has no entity list, so the whole host scope refetches.
        if (context.hostId !== null) {
          invalidateNotificationIndicators(queryClient, context.hostId, client);
        }
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (!isCurrentHostNotificationMutation(client, context)) return;
        toastFromHostError(error, "Couldn't mark notifications as read.");
      },
    },
  });

  const clearHostAll = useHostMutation<
    HostRpcRegistry,
    "host.notifications.clearAll",
    HostNotificationMutationContext,
    HostFeedBulkVariables
  >({
    client,
    method: "host.notifications.clearAll",
    // The same partition selector its three siblings already send, on the
    // same condition. `clearAll@1.1` closes the gap documented at the call
    // site below: in mixed mode this clear now names the local partition
    // instead of silently taking the whole origin.
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.clearAll");
      if (!hostOriginWriteAuthorized()) {
        throw new NotificationFeedChangedError("host.notifications.clearAll");
      }
      return {
        beforeUpdatedAt: variables.beforeUpdatedAt,
        ...(bulkSendsHome(variables) ? { home: "local" as const } : {}),
      };
    },
    // The floor is owed exactly when the frame CARRIES the selector, so it
    // reads the same predicate `mapVariables` does rather than re-deriving
    // the condition - two copies of "are we sending `home`?" is how a frame
    // ends up carrying a selector no floor was claimed for.
    //
    // Why a dispatch floor when the action already holds through settling:
    // the render guard closes the interval the renderer can OBSERVE. A host
    // process can still be replaced between a settled render and the frame
    // being written, which is the gap `use-host-query.ts` documents for
    // `epic.create`. On an `@1.0` peer `home` is an OPTIONAL field, so the
    // replacement STRIPS it and answers 200 - a whole-origin delete wearing
    // the shape of a partitioned one, and the least recoverable of the four
    // selectors to get wrong. Refusing before send is the only place that
    // answer can still be prevented.
    requiredHostMethodVersion: (variables) =>
      bulkSendsHome(variables)
        ? {
            method: "host.notifications.clearAll",
            version: {
              major: 1,
              minor: NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR,
            },
          }
        : null,
    options: {
      mutationKey: notificationsMutationKeys.clearAll(),
      onMutate: () => captureHostNotificationMutationContext(client),
      onSuccess: (_data, variables, context) => {
        if (!isCurrentHostNotificationMutation(client, context)) return;
        useHostNotificationsStore
          .getState()
          .clearAllLocally(variables.beforeUpdatedAt, context.snapshotEpoch);
        if (context.hostId !== null) {
          invalidateNotificationIndicators(queryClient, context.hostId, client);
        }
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (!isCurrentHostNotificationMutation(client, context)) return;
        toastFromHostError(error, "Couldn't clear notifications.");
      },
    },
  });

  const otherOriginMarkAllRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.markAllRead",
    OtherOriginMutationContext,
    OtherOriginBulkVariables
  >({
    client: (variables) =>
      resolveNamedHostClient(hostBinding, variables.hostId),
    method: "host.notifications.markAllRead",
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.markAllRead");
      if (liveFeedMode.current !== "cloud" || !hostOriginWriteAuthorized()) {
        throw new NotificationFeedChangedError(
          "host.notifications.markAllRead",
        );
      }
      return { beforeUpdatedAt: variables.beforeUpdatedAt };
    },
    options: {
      mutationKey: notificationsMutationKeys.markAllRead(),
      onMutate: (variables) => captureOtherOriginContext(variables.hostId),
      onSuccess: (_data, variables, context) => {
        useHostNotificationsStore
          .getState()
          .markOriginReadLocally(
            context.hostId,
            { beforeUpdatedAt: variables.beforeUpdatedAt },
            Date.now(),
            context.epoch,
          );
        invalidateOriginIndicators(context.hostId);
      },
      onError: (error) => {
        if (error instanceof NotificationFeedChangedError) return;
        toastFromHostError(error, "Couldn't mark notifications as read.");
      },
    },
  });
  const otherOriginClearAll = useHostMutation<
    HostRpcRegistry,
    "host.notifications.clearAll",
    OtherOriginMutationContext,
    OtherOriginBulkVariables
  >({
    client: (variables) =>
      resolveNamedHostClient(hostBinding, variables.hostId),
    method: "host.notifications.clearAll",
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.clearAll");
      if (liveFeedMode.current !== "cloud" || !hostOriginWriteAuthorized()) {
        throw new NotificationFeedChangedError("host.notifications.clearAll");
      }
      return { beforeUpdatedAt: variables.beforeUpdatedAt };
    },
    options: {
      mutationKey: notificationsMutationKeys.clearAll(),
      onMutate: (variables) => captureOtherOriginContext(variables.hostId),
      onSuccess: (_data, _variables, context) => {
        invalidateOriginIndicators(context.hostId);
      },
      onError: (error) => {
        if (error instanceof NotificationFeedChangedError) return;
        toastFromHostError(error, "Couldn't clear notifications.");
      },
    },
  });

  // Every other origin whose delta the list shows, through its own host: its
  // rows count, so a bulk gesture must reach them too. Whole origin, as a
  // delta reader's own calls are.
  const otherOriginMarkAllReadMutate = otherOriginMarkAllRead.mutate;
  const markOtherOriginsAllRead = useCallback(
    (beforeUpdatedAt: number, feed: NotificationFeedDispatchContext): void => {
      for (const hostId of listedOtherOriginIds()) {
        otherOriginMarkAllReadMutate({ hostId, beforeUpdatedAt, feed });
      }
    },
    [otherOriginMarkAllReadMutate],
  );
  const otherOriginClearAllMutate = otherOriginClearAll.mutate;
  const clearOtherOriginsAll = useCallback(
    (beforeUpdatedAt: number, feed: NotificationFeedDispatchContext): void => {
      if (!hostOriginWriteAuthorized()) return;
      for (const hostId of listedOtherOriginIds()) {
        otherOriginClearAllMutate({ hostId, beforeUpdatedAt, feed });
      }
    },
    [otherOriginClearAllMutate],
  );

  const loadMoreHost = useHostMutation<
    HostRpcRegistry,
    "host.notifications.list",
    HostNotificationMutationContext,
    {
      readonly cursor: NonNullable<typeof hostNextCursor>;
      readonly feed: NotificationFeedDispatchContext;
    }
  >({
    client,
    method: "host.notifications.list",
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.list");
      return {
        filter: "recent",
        limit: HOST_PAGE_LIMIT,
        cursor: variables.cursor,
        ...(sendsHomeSelector ? { home: "local" as const } : {}),
      };
    },
    requiredHostMethodVersion: partitionedListFloor,
    options: {
      mutationKey: notificationsMutationKeys.loadMore(),
      onMutate: (variables) => {
        requireCurrentFeed(variables.feed, "host.notifications.list");
        return beginHostNotificationMutation(client, "recent");
      },
      onSuccess: (data, variables, context) => {
        if (!isCurrentHostNotificationMutation(client, context)) return;
        // Track only when the revision guard the merge itself applies would
        // also accept this response - a live lifecycle frame crossing this
        // request must not report success for a page the store discards.
        if (isCurrentHostNotificationPageMutation(client, context)) {
          trackNotificationPageLoadedSuccess(
            "recent",
            data.entries.length,
            data.nextCursor !== null,
          );
        }
        useHostNotificationsStore
          .getState()
          .mergeRecentPage(data.entries, asRecentCursor(data.nextCursor), {
            snapshotEpoch: context.snapshotEpoch,
            liveLifecycleRevision: context.liveLifecycleRevision,
            cursor: variables.cursor,
          });
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (!isCurrentHostNotificationPageMutation(client, context)) return;
        useHostNotificationsStore.getState().setPageStatus("recent", "error");
        trackNotificationPageLoadedFailure("recent");
        toastFromHostError(error, "Couldn't load older notifications.");
      },
    },
  });

  const loadMoreAttention = useHostMutation<
    HostRpcRegistry,
    "host.notifications.list",
    HostNotificationMutationContext,
    {
      readonly cursor: NonNullable<typeof hostAttentionCursor>;
      readonly feed: NotificationFeedDispatchContext;
    }
  >({
    client,
    method: "host.notifications.list",
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.list");
      return {
        filter: "attention",
        limit: HOST_PAGE_LIMIT,
        cursor: variables.cursor,
        ...(sendsHomeSelector ? { home: "local" as const } : {}),
      };
    },
    requiredHostMethodVersion: partitionedListFloor,
    options: {
      mutationKey: notificationsMutationKeys.loadMoreAttention(),
      onMutate: (variables) => {
        requireCurrentFeed(variables.feed, "host.notifications.list");
        return beginHostNotificationMutation(client, "attention");
      },
      onSuccess: (data, variables, context) => {
        if (!isCurrentHostNotificationMutation(client, context)) return;
        // Track only when the revision guard the merge itself applies would
        // also accept this response - a live lifecycle frame crossing this
        // request must not report success for a page the store discards.
        if (isCurrentHostNotificationPageMutation(client, context)) {
          trackNotificationPageLoadedSuccess(
            "attention",
            data.entries.length,
            data.nextCursor !== null,
          );
        }
        useHostNotificationsStore
          .getState()
          .mergeAttentionPage(
            data.entries,
            asAttentionCursor(data.nextCursor),
            {
              snapshotEpoch: context.snapshotEpoch,
              liveLifecycleRevision: context.liveLifecycleRevision,
              cursor: variables.cursor,
            },
          );
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (!isCurrentHostNotificationPageMutation(client, context)) return;
        useHostNotificationsStore
          .getState()
          .setPageStatus("attention", "error");
        trackNotificationPageLoadedFailure("attention");
        toastFromHostError(error, "Couldn't load more attention items.");
      },
    },
  });

  const loadMoreUnreadRecent = useHostMutation<
    HostRpcRegistry,
    "host.notifications.list",
    HostNotificationMutationContext,
    {
      readonly cursor: HostNotificationsChronologicalCursor | null;
      readonly feed: NotificationFeedDispatchContext;
    }
  >({
    client,
    method: "host.notifications.list",
    mapVariables: (variables) => {
      requireCurrentFeed(variables.feed, "host.notifications.list");
      return {
        filter: "unreadRecent",
        limit: HOST_PAGE_LIMIT,
        cursor: variables.cursor ?? undefined,
        ...(sendsHomeSelector ? { home: "local" as const } : {}),
      };
    },
    requiredHostMethodVersion: partitionedListFloor,
    options: {
      mutationKey: notificationsMutationKeys.loadMoreUnreadRecent(),
      onMutate: (variables) => {
        requireCurrentFeed(variables.feed, "host.notifications.list");
        return beginHostNotificationMutation(client, "unreadRecent");
      },
      onSuccess: (data, variables, context) => {
        if (!isCurrentHostNotificationMutation(client, context)) return;
        // Track only when the revision guard the merge itself applies would
        // also accept this response - a live lifecycle frame crossing this
        // request must not report success for a page the store discards.
        if (isCurrentHostNotificationPageMutation(client, context)) {
          trackNotificationPageLoadedSuccess(
            "recent",
            data.entries.length,
            data.nextCursor !== null,
          );
        }
        useHostNotificationsStore
          .getState()
          .mergeUnreadRecentPage(
            data.entries,
            asRecentCursor(data.nextCursor),
            {
              snapshotEpoch: context.snapshotEpoch,
              liveLifecycleRevision: context.liveLifecycleRevision,
              cursor: variables.cursor,
            },
          );
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (!isCurrentHostNotificationPageMutation(client, context)) return;
        useHostNotificationsStore
          .getState()
          .setPageStatus("unreadRecent", "error");
        trackNotificationPageLoadedFailure("recent");
        toastFromHostError(error, "Couldn't load more unread notifications.");
      },
    },
  });

  return useMemo(
    () => ({
      ...readActions,
      markRowsAsRead: async (rows) => {
        if (!isCurrentFeed(renderedFeed) || liveFeedModeSettling.current)
          return rows.length;
        for (const row of rows)
          if (row.source !== "cloud") readActions.markAsRead(row);
        const marked = await mapWithConcurrency(
          rows.filter((row) => row.source === "cloud"),
          CLOUD_ROWS_AT_ONCE,
          (row) => markCloudRowRead(row.sourceId, renderedFeed),
        );
        return marked.filter((applied) => !applied).length;
      },
      clearRows: async (rows) => {
        if (!isCurrentFeed(renderedFeed) || liveFeedModeSettling.current)
          return rows.length;
        const clearable = rows.filter(isRowClearableById);
        const from = (source: MergedNotificationSource) =>
          clearable.filter((row) => row.source === source);
        appLocalClear(
          new Map(
            from("app-local").map((row) => [row.sourceId, row.createdAt]),
          ),
        );
        // A clear made without the verdict is a deferred cloud delete.
        const roomAuthorized = cloudAuthorizedNow();
        if (roomAuthorized)
          globalClear(new Set(from("global").map((row) => row.sourceId)));
        const clearCloudRow = async (
          row: MergedNotificationRow,
        ): Promise<boolean> => {
          const live = rowFromCloudFeedId({
            feedMode: "cloud",
            cloudRow: getNotificationHostPlane().copyRows[row.feedId],
          });
          // Asked again for each: the last is sent long after the press.
          if (
            live === null ||
            !isSameRowState(live, row) ||
            !isCurrentFeed(renderedFeed) ||
            !canMutateCloudEntry(row.sourceId, originatingAccountId)
          )
            return false;
          return cloudClear
            .mutateAsync({
              entryId: row.sourceId,
              mutationContext: { originatingAccountId, current: null },
            })
            .then(
              (result) => result.status === "applied",
              () => false,
            );
        };
        const cleared = await mapWithConcurrency(
          from("cloud"),
          CLOUD_ROWS_AT_ONCE,
          clearCloudRow,
        );
        return (
          rows.length -
          from("app-local").length -
          (roomAuthorized ? from("global").length : 0) -
          cleared.filter(Boolean).length
        );
      },
      markAllAsRead: () => {
        if (!isCurrentFeed(renderedFeed)) return;
        // A held `cloud` whose host is re-negotiating: the host `markAllRead`
        // below would carry `home: "local"` to a host that may come back
        // below the floor and strip it, reaching cloud-home rows. The whole
        // gesture waits rather than half of it landing.
        if (liveFeedModeSettling.current) return;
        if (feedMode === "cloud") {
          // Renderer-local failures never replicate into the cloud feed, so
          // they (and the collaboration entries in the Notifications room)
          // must be acknowledged alongside it rather than hidden behind the
          // cloud-only early return below.
          appLocalMarkAllAsRead(Date.now());
          // The Notifications-room leg is a cloud write in waiting (see
          // `markAsRead`'s `global` arm), so it takes the verdict gate too.
          if (cloudAuthorizedNow()) globalMarkAllAsRead();
          // The HOST leg runs before that early return too, and for the same
          // independence reason: the host plane is a separate origin store
          // whose liveness is the notification host's, not the relay's. A
          // mark-all issued while the cloud is reconnecting must still clear
          // the live host's `home: local` partition, or those rows stay
          // unread behind an enabled button. Marking read never resolves the
          // underlying question or permission request.
          const beforeUpdatedAt = Date.now();
          if (client !== null && notificationHostId !== null) {
            markHostAllRead.mutate({
              beforeUpdatedAt,
              feed: renderedFeed,
              wholeOrigin: useHostNotificationsStore.getState().deltaReader,
            });
          }
          markOtherOriginsAllRead(beforeUpdatedAt, renderedFeed);
          // The cloud leg, and only it, is gated on the live verdict: the
          // lanes above are local state and the host plane.
          if (!cloudFeedAuthorizedNow(originatingAccountId)) return;
          if (cloudConnectionState !== "connected" || cloudVersion === null) {
            return;
          }
          // `cloudVersion` belongs to the rendered action closure, whereas a
          // frame can update the store before the click reaches this handler.
          // Do not locally consume rows that the versioned bulk command will
          // deliberately leave unread.
          const cloudState = useCloudNotificationsStore.getState();
          if (cloudState.version !== cloudVersion) return;
          const unreadEntryIds = selectCloudUnreadEntryIds(cloudState);
          const readAt = Date.now();
          const entryContext = captureCloudMutationContext();
          cloudState.markAllReadLocally(readAt);
          /**
           * Marks each entry read by id, in turn. `showReadUntilAnswered`
           * keeps a row the local mark-all already showed read shown so
           * while its read is in flight; without it, a row shows read only
           * once its read is applied.
           */
          const markEntriesRead = async (
            entryIds: ReadonlyArray<string>,
            showReadUntilAnswered: boolean,
          ): Promise<void> => {
            for (const entryId of entryIds) {
              if (!isCurrentCloudMutation(entryContext)) return;
              // Re-read per entry: this loop outlives the click by one
              // round-trip per row, which is longer than a demotion takes.
              if (!cloudFeedAuthorizedNow(originatingAccountId)) return;
              if (!canMutateCloudEntry(entryId, originatingAccountId)) continue;
              const overlayToken = nextCloudEntryReadOverlayToken();
              if (showReadUntilAnswered) {
                const currentStore = useCloudNotificationsStore.getState();
                currentStore.beginEntryReadOverlay({
                  entryId,
                  readAt,
                  token: overlayToken,
                  accountId: originatingAccountId,
                  overlayEpoch: currentStore.overlayEpoch,
                });
              }
              try {
                await cloudMarkRead.mutateAsync({
                  entryId,
                  readAt,
                  overlayToken,
                  bulkFeed: renderedFeed,
                  byOccurrence: false,
                  mutationContext: { originatingAccountId, current: null },
                });
              } catch {
                // Each per-entry marker is independent and idempotent. A
                // transient failure must not prevent later entries from being
                // persisted.
                continue;
              }
            }
          };
          // The cloud's mark-all-read never reaches a server-ended row, so
          // the rows of that kind on screen are marked by id whatever it
          // answers, and each shows read only once its own read lands.
          void markEntriesRead(unreadEntryIds.serverEnded, false);
          // An older cloud server cannot atomically include rows it did not
          // render, but it can preserve the released per-entry behavior for
          // every renderable row.
          void cloudMarkAllRead
            .mutateAsync({
              observedVersion: cloudVersion,
              readAt,
              feed: renderedFeed,
              mutationContext: { originatingAccountId, current: null },
            })
            .then(async (result) => {
              if (result.status === "unsupported") {
                await markEntriesRead(unreadEntryIds.fallback, true);
              }
            })
            .catch(async (error: unknown) => {
              if (!isHostUnsupportedError(error)) return;
              await markEntriesRead(unreadEntryIds.fallback, true);
            });
          return;
        }
        if (feedMode !== "local") return;
        if (cloudAuthorizedNow()) globalMarkAllAsRead();
        appLocalMarkAllAsRead(Date.now());
        // The host mutation applies only against a LIVE notification host. A
        // disconnect keeps the runtime binding (`client !== null`) and the
        // retained host replica, but the reactive local-host entry goes away
        // and the exact summary degrades to unknown; firing the host mutation
        // then only yields an unbound-rejection error toast while the
        // rendered rows cannot change. Gate BOTH on that same liveness signal
        // - the one that also picked the client these rows came from - NOT on
        // `client !== null`. The local global/app-local mark-all above always
        // run. Marking read never resolves the underlying question or
        // permission request.
        //
        // Whole-origin (no `home` selector reaches a host below the floors),
        // so it takes the verdict gate too - see `hostOriginWriteAuthorized`.
        if (
          client !== null &&
          notificationHostId !== null &&
          hostOriginWriteAuthorized()
        ) {
          markHostAllRead.mutate({
            beforeUpdatedAt: Date.now(),
            feed: renderedFeed,
            wholeOrigin: false,
          });
        }
      },
      clear: (row) => {
        // A server-ended row is ended only by the cloud, which ignores a
        // clear for it.
        if (
          row.source !== "cloud" ||
          !isRowClearableById(row) ||
          !canMutateCloudEntry(row.sourceId, originatingAccountId)
        )
          return;
        cloudClear.mutate({
          entryId: row.sourceId,
          mutationContext: { originatingAccountId, current: null },
        });
      },
      clearAll: () => {
        if (!isCurrentFeed(renderedFeed)) return;
        if (feedMode === "upgrade-required") return;
        // The same hold `markAllAsRead` takes above, and clear-all needs it
        // for the same reason plus a sharper one. `useHeldNotificationFeedMode`
        // deliberately keeps reporting `cloud` through a same-host
        // renegotiation, so a dispatch inside that window can land on a host
        // that has just rolled back below `clearAll@1.1` - which STRIPS the
        // `home` selector `mapVariables` attaches and turns this into a
        // whole-origin clear, defeating the sixth floor at the one moment the
        // floor cannot see. Mark-all's version of this reaches cloud-home rows;
        // this one DELETES them. The whole gesture waits rather than half of it
        // landing.
        if (liveFeedModeSettling.current) return;
        // The confirmation describes the whole feed, including filtered and
        // older rows. In mixed mode the feed renders four lanes, not one, so
        // the fan-out is the same shape mark-all
        // already has: every CLOUD-INDEPENDENT lane runs unconditionally, and
        // the cloud call is the one leg gated on the relay.
        //
        // The renderer-local lanes are pure client state, so they clear
        // whatever the relay and the host are doing.
        appLocalClearAll();
        // Verdict-gated like every other Notifications-room write: a clear
        // made without one is a deferred cloud delete, not a local act.
        if (cloudAuthorizedNow()) globalClearAll();
        // The host plane is a separate origin store whose liveness is the
        // NOTIFICATION host's, not the relay's - the same gate mark-all uses,
        // and deliberately not `client !== null`, which survives a disconnect
        // that has already taken the rows' host away.
        //
        // The gap this comment used to describe is CLOSED. It read: clear-all
        // is still `@1.0`, whose request is `{ beforeUpdatedAt }` and nothing
        // else, so in mixed mode it clears the host's WHOLE origin rather than
        // its `home: "local"` partition - every sibling in the class
        // (`list@2.2`, `markAllRead@1.1`, `indicatorState@1.1`) was
        // partitioned and clear-all was missed. The consequence was that a
        // cloud-home occurrence absent from the observed relay snapshot (one
        // arriving while the relay lags) was cleared here even though the
        // version-bounded `cloudClearAll` below deliberately excludes it.
        //
        // `clearAll@1.1` adds the selector, `mapVariables` above sends it on
        // the same `feedMode === "cloud"` condition as its siblings, and
        // `useNotificationFeedModeFor` will not choose mixed mode against a
        // host below `@1.1` - which is the half that matters, because the
        // selector is an OPTIONAL field and an `@1.0` peer STRIPS it and
        // clears everything while looking like it complied.
        //
        // What IS gated is the verdict: a whole-origin clear from a session
        // that no longer holds one would delete cloud-home replicas the
        // cloud leg below deliberately refuses to touch
        // (`hostOriginWriteAuthorized`). The renderer-local lanes above have
        // already cleared, so the button's promise is kept for what this
        // session may speak for.
        const beforeUpdatedAt = Date.now();
        if (
          client !== null &&
          notificationHostId !== null &&
          hostOriginWriteAuthorized()
        ) {
          clearHostAll.mutate({
            beforeUpdatedAt,
            feed: renderedFeed,
            wholeOrigin:
              feedMode === "cloud" &&
              useHostNotificationsStore.getState().deltaReader,
          });
        }
        if (feedMode === "cloud") {
          clearOtherOriginsAll(beforeUpdatedAt, renderedFeed);
        }
        if (feedMode !== "cloud" || cloudVersion === null) return;
        if (!cloudFeedAuthorizedNow(originatingAccountId)) return;
        const cloudState = useCloudNotificationsStore.getState();
        if (cloudState.version !== cloudVersion) return;
        // Send the version of the snapshot the user is LOOKING AT, not
        // whatever the cloud head has reached by the time this lands. The
        // fan-out then covers exactly the rows on screen, and an entry that
        // arrives in between survives however many times a lost-response
        // retry replays this call.
        const bulkClearScope = captureCloudBulkClearScope(cloudState);
        cloudClearAll.mutate({
          observedVersion: cloudVersion,
          bulkClearScope,
          feed: renderedFeed,
          mutationContext: { originatingAccountId, current: null },
        });
      },
      loadMoreHost: () => {
        if (!isCurrentFeed(renderedFeed)) return;
        if (feedMode === "upgrade-required" || liveFeedModeSettling.current)
          return;
        if (hostNextCursor === null || client === null) return;
        loadMoreHost.mutate({ cursor: hostNextCursor, feed: renderedFeed });
      },
      canLoadMoreHost:
        feedMode !== "upgrade-required" &&
        !feedModeSettling &&
        hostNextCursor !== null &&
        client !== null,
      isLoadingMoreHost: loadMoreHost.isPending,
      hasHostLoadError,
      loadMoreAttention: () => {
        if (!isCurrentFeed(renderedFeed)) return;
        if (feedMode === "upgrade-required" || liveFeedModeSettling.current)
          return;
        if (hostAttentionCursor === null || client === null) return;
        loadMoreAttention.mutate({
          cursor: hostAttentionCursor,
          feed: renderedFeed,
        });
      },
      canLoadMoreAttention:
        feedMode !== "upgrade-required" &&
        !feedModeSettling &&
        hostAttentionCursor !== null &&
        client !== null,
      isLoadingMoreAttention: loadMoreAttention.isPending,
      hasAttentionLoadError,
      // Unlike the other two tracks, a `null` cursor here is ambiguous on its
      // own between "never loaded" (Unread only just enabled) and
      // "exhausted" - the RPC's `cursor` is optional and starts a fresh first
      // page when omitted either way. `unreadRecentHasLoadedOnce` disambiguates
      // it: only once a page has actually loaded does a `null` cursor mean
      // genuine exhaustion.
      loadMoreUnreadRecent: () => {
        if (!isCurrentFeed(renderedFeed)) return;
        if (feedMode === "upgrade-required" || liveFeedModeSettling.current)
          return;
        if (client === null) return;
        loadMoreUnreadRecent.mutate({
          cursor: hostUnreadRecentCursor,
          feed: renderedFeed,
        });
      },
      canLoadMoreUnreadRecent:
        feedMode !== "upgrade-required" &&
        !feedModeSettling &&
        client !== null &&
        (hostUnreadRecentCursor !== null || !unreadRecentHasLoadedOnce),
      isLoadingMoreUnreadRecent: loadMoreUnreadRecent.isPending,
      hasUnreadRecentLoadError,
    }),
    [
      readActions,
      markCloudRowRead,
      liveFeedModeSettling,
      globalMarkAllAsRead,
      appLocalMarkAllAsRead,
      globalClear,
      appLocalClear,
      globalClearAll,
      appLocalClearAll,
      markHostAllRead,
      clearHostAll,
      markOtherOriginsAllRead,
      clearOtherOriginsAll,
      loadMoreHost,
      hostNextCursor,
      hasHostLoadError,
      loadMoreAttention,
      hostAttentionCursor,
      hasAttentionLoadError,
      loadMoreUnreadRecent,
      hostUnreadRecentCursor,
      unreadRecentHasLoadedOnce,
      hasUnreadRecentLoadError,
      client,
      notificationHostId,
      feedMode,
      feedModeSettling,
      cloudVersion,
      isCurrentFeed,
      renderedFeed,
      canMutateCloudEntry,
      originatingAccountId,
      cloudConnectionState,
      captureCloudMutationContext,
      isCurrentCloudMutation,
      cloudMarkRead,
      cloudMarkAllRead,
      cloudClear,
      cloudClearAll,
    ],
  );
}

/** `host.notifications.list` always returns `nextCursor` in the requested
 * filter's cursor kind; the `recent` filter used for "load older" always
 * yields `chronological` (or `null`), never `attention`. */
function asRecentCursor(
  cursor:
    | HostNotificationsChronologicalCursor
    | HostNotificationsAttentionCursor
    | null,
): HostNotificationsChronologicalCursor | null {
  return cursor !== null && cursor.kind === "chronological" ? cursor : null;
}

/** Mirror of `asRecentCursor` for the `attention` filter, which always
 * yields an `attention` cursor (or `null`), never `chronological`. */
function asAttentionCursor(
  cursor:
    | HostNotificationsChronologicalCursor
    | HostNotificationsAttentionCursor
    | null,
): HostNotificationsAttentionCursor | null {
  return cursor !== null && cursor.kind === "attention" ? cursor : null;
}

/** `unreadRecent` pagination is a filtered view of Recent, not its own
 * analytics section - both collapse to `"recent"` so the section enum stays
 * at two values. */
function trackNotificationPageLoadedSuccess(
  section: "attention" | "recent",
  entryCount: number,
  hasMore: boolean,
): void {
  Analytics.getInstance().track(AnalyticsEvent.NotificationPageLoaded, {
    section,
    outcome: "success",
    result_count_bucket: analyticsCountBucket(entryCount),
    has_more: hasMore,
  });
}

function trackNotificationPageLoadedFailure(
  section: "attention" | "recent",
): void {
  Analytics.getInstance().track(AnalyticsEvent.NotificationPageLoaded, {
    section,
    outcome: "failure",
    result_count_bucket: null,
    has_more: null,
  });
}

export function rowFromHostEntry(
  entry: HostNotificationFeedEntry,
): MergedNotificationRow {
  return rowFromHostEntryForOrigin(entry, null, hostFeedId(entry.id));
}

/**
 * Older hosts and already-stored feed rows can hold raw markdown in a reply's
 * preview; strip only the preview so agent names and status prefixes stay verbatim.
 */
function formatHostNotificationRowPresentation(
  entry: HostNotificationCloudEntryV213,
  known: HostNotificationKnownPayload | null,
  sender: HostNotificationChatSender | null,
  common: HostOperationCommonPayload | null,
): HostNotificationPresentation {
  if (
    entry.kind !== "agent.stopped" ||
    entry.outcome === "errored" ||
    known?.kind !== "chat" ||
    known.personReply === undefined
  ) {
    return formatKnownHostNotificationPresentation(
      entry,
      known,
      sender,
      common,
    );
  }
  const rawPreview = known.personReply.preview;
  const plain = markdownToPlainText(rawPreview).replace(/\s+/g, " ").trim();
  const preview =
    plain.length > 0 ? plain : rawPreview.replace(/\s+/g, " ").trim();
  if (preview === rawPreview) {
    return formatKnownHostNotificationPresentation(
      entry,
      known,
      sender,
      common,
    );
  }
  return formatKnownHostNotificationPresentation(
    entry,
    {
      ...known,
      personReply: { ...known.personReply, preview },
    },
    sender,
    common,
  );
}

/** The v1 host store is scoped to the connected host. Preserve that source
 * identity in interactive row projections so approval/interview routing never
 * guesses across hosts. The legacy public formatter remains host-less for
 * native display callers that pass origin separately in their envelope. */
const rowFromHostEntryForOrigin = weakMapMemoize(
  function rowFromHostEntryForOrigin(
    entry: HostNotificationFeedEntry,
    originHostId: string | null,
    feedId: string,
  ): MergedNotificationRow {
    const { known, sender, chatSender, common } = validatedFeedPayload(entry);
    const presentation = formatHostNotificationRowPresentation(
      entry,
      known,
      sender,
      common,
    );
    return {
      feedId,
      source: "host",
      sourceId: entry.id,
      createdAt: entry.updatedAt,
      readAt: entry.readAt,
      title: presentation.title,
      body: presentation.body,
      payload:
        known === null
          ? null
          : navigationPayloadFromKnown(known, entry.readAt, entry.epicId),
      agentSurface: agentSurfaceOfKnown(known),
      requestKind: requestKindOfKnown(known),
      chatSender,
      filedChatTitle: promptChatTitleOfKnown(known),
      hostKind: entry.kind,
      appLocalKind: null,
      globalEntry: null,
      severity: entry.severity,
      outcome: entry.outcome,
      resolvedAt: "resolvedAt" in entry ? (entry.resolvedAt ?? null) : null,
      sourceRef: entry.sourceRef,
      originHostId,
      category: categoryForHostNotification("host", entry.kind),
    };
  },
);

/**
 * Every app-local row is a failure: they are this renderer's own terminal,
 * stream and host errors. Also read by the display path, which has only a
 * relayed entry to go on.
 */
export const APP_LOCAL_NOTIFICATION_SEVERITY =
  "failure" satisfies HostNotificationSeverity;

export const rowFromAppLocalEntry = weakMapMemoize(
  function rowFromAppLocalEntry(
    entry: AppLocalNotificationEntry,
  ): MergedNotificationRow {
    return {
      feedId: appLocalFeedId(entry.id),
      source: "app-local",
      sourceId: entry.id,
      createdAt: entry.updatedAt,
      readAt: entry.readAt,
      title: entry.message,
      body: entry.detail ?? "Traycer notification",
      payload: entry.payload,
      hostKind: null,
      appLocalKind: entry.kind,
      globalEntry: null,
      severity: APP_LOCAL_NOTIFICATION_SEVERITY,
      outcome: null,
      resolvedAt: null,
      sourceRef: null,
      originHostId: entry.originHostId ?? null,
      category: categoryForNotificationSource("app-local"),
    };
  },
);

export const rowFromGlobalEntry = weakMapMemoize(function rowFromGlobalEntry(
  entry: NotificationEntry,
): MergedNotificationRow {
  return {
    feedId: globalFeedId(entry.id),
    source: "global",
    sourceId: entry.id,
    createdAt: entry.createdAt,
    readAt: entry.readAt,
    title: formatNotification(entry.event, undefined),
    body: "Collaboration",
    payload: buildPayloadFromEvent(entry.event),
    hostKind: null,
    appLocalKind: null,
    globalEntry: entry,
    severity: severityForGlobalEvent(entry.event),
    outcome: null,
    resolvedAt: null,
    sourceRef: null,
    originHostId: null,
    category: categoryForNotificationSource("global"),
  };
});

export const rowFromCloudFeedRow = weakMapMemoize(function rowFromCloudFeedRow(
  row: HostNotificationsCloudFeedRowV113,
): MergedNotificationRow {
  const { known, sender, chatSender, common } = validatedFeedPayload(row.entry);
  const fallback = formatHostNotificationRowPresentation(
    row.entry,
    known,
    sender,
    common,
  );
  const epicTitle = nonEmptyCloudPresentationTitle(row.presentation.epicTitle);
  const title =
    taskMoveRowTitle(row.entry.kind, epicTitle, fallback.title) ??
    epicTitle ??
    nonEmptyCloudPresentationTitle(row.presentation.chatTitle) ??
    fallback.title;
  return {
    feedId: cloudNotificationFeedId(row.entryId),
    source: "cloud",
    // `sourceId` IS the `entryId` - the one thing every cloud mutation needs.
    sourceId: row.entryId,
    createdAt: row.entry.updatedAt,
    readAt: row.entry.readAt,
    title,
    body: taskMoveRowBody(row.entry.kind, epicTitle, fallback),
    payload:
      known === null
        ? null
        : navigationPayloadFromKnown(known, row.entry.readAt, row.entry.epicId),
    agentSurface: agentSurfaceOfKnown(known),
    requestKind: requestKindOfKnown(known),
    reviewQueue: reviewQueueOfKnown(known),
    chatSender,
    filedChatTitle:
      nonEmptyCloudPresentationTitle(row.presentation.chatTitle) ??
      promptChatTitleOfKnown(known),
    hostKind: row.entry.kind,
    appLocalKind: null,
    globalEntry: null,
    severity: row.entry.severity,
    outcome: row.entry.outcome,
    resolvedAt:
      "resolvedAt" in row.entry ? (row.entry.resolvedAt ?? null) : null,
    sourceRef: row.entry.sourceRef,
    originHostId: row.originHostId,
    category: categoryForHostNotification("cloud", row.entry.kind),
  };
});

/**
 * A move request asks about its task by name: "Take over “Checkout
 * latency”?". A move's end keeps the task's name as its title, as every row
 * about a task does, and says how it ended in the body. `null` for others.
 */
function taskMoveRowTitle(
  kind: HostNotificationFeedEntry["kind"],
  epicTitle: string | null,
  title: string,
): string | null {
  if (kind !== "task.move.requested") return null;
  return epicTitle === null ? title : `Take over “${epicTitle}”?`;
}

function taskMoveRowBody(
  kind: HostNotificationFeedEntry["kind"],
  epicTitle: string | null,
  fallback: { readonly title: string; readonly body: string },
): string {
  return kind === "task.move.ended" && epicTitle !== null
    ? `${fallback.title}. ${fallback.body}`
    : fallback.body;
}

function nonEmptyCloudPresentationTitle(title: string | null): string | null {
  return title !== null && title.length > 0 ? title : null;
}

function parseFeedId(feedId: string): ParsedFeedId | null {
  const delimiterIndex = feedId.indexOf(":");
  if (delimiterIndex <= 0) return null;
  const source = feedId.slice(0, delimiterIndex);
  const sourceId = feedId.slice(delimiterIndex + 1);
  if (sourceId.length === 0) return null;
  if (source === "host" && sourceId.startsWith("@")) {
    return parseOtherOriginSourceId(sourceId);
  }
  if (
    source === "host" ||
    source === "app-local" ||
    source === "global" ||
    source === "cloud"
  ) {
    return { source, sourceId, originHostId: null };
  }
  return null;
}

/** `@<host>/<id>` of an {@link otherOriginFeedId}. */
function parseOtherOriginSourceId(sourceId: string): ParsedFeedId | null {
  const slash = sourceId.indexOf("/");
  if (slash <= 1 || slash === sourceId.length - 1) return null;
  let originHostId: string;
  try {
    originHostId = decodeURIComponent(sourceId.slice(1, slash));
  } catch {
    return null;
  }
  return {
    source: "host",
    sourceId: sourceId.slice(slash + 1),
    originHostId,
  };
}

/** Entity-scoped indicator invalidation for one acknowledged host row. A row
 * already pruned from the replica (or one without an epic ref) can't name its
 * entity, so it degrades to the full host scope rather than staying stale. */
function invalidateIndicatorsForHostRow(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  sourceId: string,
): void {
  if (hostId === null) return;
  const byId = useHostNotificationsStore.getState().byId;
  const entity = Object.hasOwn(byId, sourceId)
    ? notificationEntityFromHostEntry(byId[sourceId])
    : null;
  if (entity === null) {
    invalidateNotificationIndicators(queryClient, hostId, client);
    return;
  }
  invalidateNotificationIndicatorsForEntities(
    queryClient,
    hostId,
    [entity],
    client,
  );
}

function captureHostNotificationMutationContext(
  client: HostClient<HostRpcRegistry> | null,
): HostNotificationMutationContext {
  const state = useHostNotificationsStore.getState();
  return {
    hostId: client?.getActiveHostId() ?? null,
    snapshotEpoch: state.snapshotEpoch,
    liveLifecycleRevision: state.liveLifecycleRevision,
  };
}

/** Marks the track "loading" for the recoverable inline error/retry surface,
 * then captures the same stale-rejection context every merge/error path
 * already gates on. */
function beginHostNotificationMutation(
  client: HostClient<HostRpcRegistry> | null,
  track: "attention" | "recent" | "unreadRecent",
): HostNotificationMutationContext {
  useHostNotificationsStore.getState().setPageStatus(track, "loading");
  return captureHostNotificationMutationContext(client);
}

function isCurrentHostNotificationMutation(
  client: HostClient<HostRpcRegistry> | null,
  context: HostNotificationMutationContext | undefined,
): context is HostNotificationMutationContext {
  if (context === undefined) return false;
  if (
    useHostNotificationsStore.getState().snapshotEpoch !== context.snapshotEpoch
  ) {
    return false;
  }
  return (client?.getActiveHostId() ?? null) === context.hostId;
}

/** Page-load error eligibility, scoped to the three `attention`/`recent`/
 * `unreadRecent` load-more tracks only - NOT used by markRead/markAllRead,
 * whose acknowledgment semantics don't depend on `liveLifecycleRevision`
 * staying put. Their matching success path (`mergeXPage`) already rejects a
 * crossed `liveLifecycleRevision` before merging; without this, an error
 * whose request started before an intervening live frame could still set the
 * page status to "error" even though the equivalent success would have been
 * discarded as stale. */
function isCurrentHostNotificationPageMutation(
  client: HostClient<HostRpcRegistry> | null,
  context: HostNotificationMutationContext | undefined,
): context is HostNotificationMutationContext {
  if (!isCurrentHostNotificationMutation(client, context)) return false;
  return (
    useHostNotificationsStore.getState().liveLifecycleRevision ===
    context.liveLifecycleRevision
  );
}

function requestKindOfKnown(
  known: HostNotificationKnownPayload | null,
): HostNotificationAgentRequestPayload["requestKind"] | null {
  return known?.kind === "agent_request" ? known.requestKind : null;
}

/** A team's waiting count, as a row names it. */
export interface ReviewQueueDetail {
  readonly environmentId: string;
  readonly pendingCount: number;
}

function reviewQueueOfKnown(
  known: HostNotificationKnownPayload | null,
): ReviewQueueDetail | null {
  return known?.kind === "a2a_review_pending"
    ? { environmentId: known.environmentId, pendingCount: known.pendingCount }
    : null;
}

/** The chat name a prompt's payload carries, for its Needs you line. */
function promptChatTitleOfKnown(
  known: HostNotificationKnownPayload | null,
): string | null {
  if (
    known === null ||
    (known.kind !== "approval" &&
      known.kind !== "interview" &&
      known.kind !== "agent_request")
  ) {
    return null;
  }
  return known.chatTitle.length > 0 ? known.chatTitle : null;
}

function agentSurfaceOfKnown(
  known: HostNotificationKnownPayload | null,
): "gui" | "tui" | null {
  if (known === null) return null;
  if (known.kind === "epic") return "tui";
  if (
    known.kind === "chat" ||
    known.kind === "agent_stalled" ||
    known.kind === "workspace_operation_failed"
  ) {
    return "gui";
  }
  return null;
}

/**
 * Payload kinds whose row is complete on itself: a rotation, the team rows
 * and the environment rows name secrets, hosts and people, never a chat to
 * open. A bot's rows name a conversation nothing in the app opens.
 */
const ROW_COMPLETE_PAYLOAD_KINDS = [
  "secret_rotated",
  "team_member_removed",
  "team_member_joined",
  "team_policy_unapplied",
  "team_policy_authority_expired",
  "team_installing_admin_gone",
  "team_plan_unlinked",
  "team_pods_full",
  "environment_move_stalled",
  "environment_apply_failed",
  "team_role_changed",
  "readonly_access_retired",
  "team_host_returned",
  "secret_removed",
  "sandbox_notice",
  "bot_thread_verdict",
  "bot_conversation",
] as const satisfies readonly HostNotificationKnownPayload["kind"][];

/** Never shown: readers drop these rows. */
const UNSHOWN_PAYLOAD_KINDS = [
  "notification_hooks_removed",
  "worktree_deletion",
  "worktree_auto_cleanup",
  "secret_export_minted",
  "secret_grant_request",
] as const;

/** A complete or never-shown row: nothing to open. */
type UnnavigablePayload = Extract<
  HostNotificationKnownPayload,
  {
    readonly kind:
      | (typeof ROW_COMPLETE_PAYLOAD_KINDS)[number]
      | (typeof UNSHOWN_PAYLOAD_KINDS)[number];
  }
>;

const UNNAVIGABLE_PAYLOAD_KIND_SET: ReadonlySet<
  HostNotificationKnownPayload["kind"]
> = new Set([...ROW_COMPLETE_PAYLOAD_KINDS, ...UNSHOWN_PAYLOAD_KINDS]);

function isUnnavigablePayload(
  known: HostNotificationKnownPayload,
): known is UnnavigablePayload {
  return UNNAVIGABLE_PAYLOAD_KIND_SET.has(known.kind);
}

/**
 * Where a row's click goes. `epicId` is the row's own task (its durable
 * column): a task move's payload names no task, the row does.
 */
function navigationPayloadFromKnown(
  known: HostNotificationKnownPayload,
  readAt: number | null,
  epicId: string | null,
): NotificationPayload | null {
  if (isUnnavigablePayload(known)) return null;
  if (isTaskMoveRowPayload(known)) {
    return navigationPayloadForTaskMoveRow(known, epicId);
  }
  if (isCollabRowPayload(known)) return navigationPayloadForCollabRow(known);
  if (isA2aReviewRowPayload(known)) {
    return navigationPayloadForA2aReviewRow(known);
  }
  switch (known.kind) {
    case "chat":
      return navigationPayloadForChatStopped(known, readAt);
    case "agent_stalled":
    case "agent_request":
    case "workspace_operation_failed":
    case "managed_command_delivery_parked":
      return { kind: "chat", epicId: known.epicId, chatId: known.chatId };
    case "epic":
      // Old terminal-agent-stopped rows use the persisted `epic` payload
      // shape. The agent they name is a chat with the same id now, so the
      // click opens that chat instead of degrading to the owning epic.
      return {
        kind: "chat",
        epicId: known.epicId,
        chatId: known.tuiAgentId,
      };
    case "approval":
      return {
        kind: "approval",
        epicId: known.epicId,
        chatId: known.chatId,
        approvalId: known.approvalId,
        sessionId: undefined,
        artifactId: undefined,
      };
    case "interview":
      return {
        kind: "interview",
        epicId: known.epicId,
        chatId: known.chatId,
        interviewBlockId: known.interviewBlockId,
      };
    case "feedback_draft":
      return {
        kind: "feedbackDraft",
        epicId: known.epicId,
        chatId: known.chatId,
        blockId: known.blockId,
      };
    case "browser_human_needed":
      return {
        kind: "browserSession",
        epicId: known.epicId,
        sessionId: known.sessionId,
        tabId: known.tabId,
        requestingChatId: known.chatId,
      };
    // A chat's recovery opens that chat. A row naming no chat opens its task:
    // the detached folder is a fact about the task's workspace.
    case "workspace_recovery":
      return navigationPayloadForWorkspaceRecovery(known.epicId, known.chatId);
  }
}

type TaskMoveRowPayload = Extract<
  HostNotificationKnownPayload,
  { readonly kind: "task_move_requested" | "task_move_ended" }
>;

function isTaskMoveRowPayload(
  known: HostNotificationKnownPayload,
): known is TaskMoveRowPayload {
  return (
    known.kind === "task_move_requested" || known.kind === "task_move_ended"
  );
}

/**
 * A move request opens the task with the request over it, to accept or
 * decline; a move's end opens the task, wherever it is now, unless the
 * reader can no longer open it.
 */
function navigationPayloadForTaskMoveRow(
  known: TaskMoveRowPayload,
  epicId: string | null,
): NotificationPayload | null {
  if (epicId === null) return null;
  if (known.kind === "task_move_ended" && known.readerLostAccess) return null;
  return known.kind === "task_move_requested"
    ? { kind: "taskMoveRequest", epicId, moveId: known.moveId }
    : { kind: "epic", epicId };
}

const A2A_REVIEW_ROW_PAYLOAD_KINDS = [
  "a2a_review_decided",
  "a2a_review_pending",
] as const satisfies readonly HostNotificationKnownPayload["kind"][];

type A2aReviewRowPayload = Extract<
  HostNotificationKnownPayload,
  { readonly kind: (typeof A2A_REVIEW_ROW_PAYLOAD_KINDS)[number] }
>;

const A2A_REVIEW_ROW_PAYLOAD_KIND_SET: ReadonlySet<
  HostNotificationKnownPayload["kind"]
> = new Set(A2A_REVIEW_ROW_PAYLOAD_KINDS);

function isA2aReviewRowPayload(
  known: HostNotificationKnownPayload,
): known is A2aReviewRowPayload {
  return A2A_REVIEW_ROW_PAYLOAD_KIND_SET.has(known.kind);
}

/**
 * A review decision opens the sending agent on the host it is bound to: the
 * feed's server origin names no host. The row's `surface` rides along: a chat
 * sender opens its chat whatever same-id terminal tile is open, and a terminal
 * sender, which may have become a chat since, is resolved when the row is
 * opened, never opened as a chat tile it may not be.
 *
 * A team's waiting count opens the team's review queue. The cloud row names
 * no host, so the queue opens on the window's own, and it rechecks the
 * reader's admin rights.
 */
function navigationPayloadForA2aReviewRow(
  known: A2aReviewRowPayload,
): NotificationPayload {
  switch (known.kind) {
    case "a2a_review_decided":
      return {
        kind: "chat",
        epicId: known.epicId,
        chatId: known.chatId,
        hostId: known.hostId,
        surface: known.surface,
      };
    case "a2a_review_pending":
      return { kind: "a2aReviewQueue", environmentId: known.environmentId };
  }
}

const COLLAB_ROW_PAYLOAD_KINDS = [
  "collab_invited",
  "collab_role_changed",
  "collab_revoked",
  "collab_thread_created",
  "collab_comment_added",
  "collab_thread_resolved",
  "collab_thread_deleted",
] as const satisfies readonly HostNotificationKnownPayload["kind"][];

type CollabRowPayload = Extract<
  HostNotificationKnownPayload,
  { readonly kind: (typeof COLLAB_ROW_PAYLOAD_KINDS)[number] }
>;

const COLLAB_ROW_PAYLOAD_KIND_SET: ReadonlySet<
  HostNotificationKnownPayload["kind"]
> = new Set(COLLAB_ROW_PAYLOAD_KINDS);

function isCollabRowPayload(
  known: HostNotificationKnownPayload,
): known is CollabRowPayload {
  return COLLAB_ROW_PAYLOAD_KIND_SET.has(known.kind);
}

function navigationPayloadForWorkspaceRecovery(
  epicId: string,
  chatId: string | null,
): NotificationPayload {
  return chatId === null
    ? { kind: "epic", epicId }
    : { kind: "chat", epicId, chatId };
}

function navigationPayloadForCollabRow(
  known: CollabRowPayload,
): NotificationPayload {
  switch (known.kind) {
    case "collab_invited":
    case "collab_role_changed":
    case "collab_revoked":
      return { kind: "epic", epicId: known.epicId };
    case "collab_thread_created":
    case "collab_comment_added":
    case "collab_thread_resolved":
    case "collab_thread_deleted":
      return {
        kind: "artifact",
        epicId: known.epicId,
        artifactId: known.artifactId,
        threadId: known.threadId,
      };
  }
}

function navigationPayloadForChatStopped(
  known: HostNotificationChatStoppedPayload,
  readAt: number | null,
): NotificationPayload {
  const chat = {
    kind: "chat" as const,
    epicId: known.epicId,
    chatId: known.chatId ?? undefined,
    ...(known.hostId === undefined ? {} : { hostId: known.hostId }),
  };
  if (known.outcome !== "errored" && known.personReply !== undefined) {
    const latest = readAt === null ? undefined : known.personReply.latest;
    // A preview without a block must fall back to its own message.
    return {
      ...chat,
      personReply: { blockId: (latest ?? known.personReply).blockId },
      messageId: latest?.messageId ?? known.messageId,
      eventId: latest === undefined ? known.eventId : undefined,
    };
  }
  // Final Done describes the current end of the transcript.
  const includeTranscriptAnchor =
    known.outcome === "errored" || known.backgroundWorkRunning === true;
  const scrollToEnd =
    known.outcome === "completed" && known.backgroundWorkRunning !== true;
  return {
    ...chat,
    messageId: includeTranscriptAnchor ? known.messageId : undefined,
    eventId: includeTranscriptAnchor ? known.eventId : undefined,
    ...(scrollToEnd ? { scrollToEnd: true as const } : {}),
  };
}

const HOST_PAGE_LIMIT = 50;
