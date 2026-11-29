import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  type RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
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
import {
  classifyNotificationLifecycle,
  compareAttentionTiers,
  compareFeedIdAscending,
  type NotificationAttentionTier,
} from "@/lib/notifications/notification-lifecycle";
import { occurrenceKeyForNotification } from "@/lib/notifications/notification-occurrence";
import {
  useAppLocalNotificationById,
  useAppLocalNotificationIds,
  useAppLocalNotificationUnreadCount,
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
  useHostNotificationById,
  useHostNotificationIds,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import {
  cloudEntityReadBackoffMs,
  requestCloudEntityRead,
} from "@/lib/notifications/cloud-entity-read-driver";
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
import {
  useNotificationAttentionCount,
  useNotificationEntries,
  useNotificationEntryById,
  useNotificationEntryIds,
  useNotificationUnreadCount,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";
import { severityForGlobalEvent } from "@/lib/notifications/global-notification-severity";
import {
  formatHostNotificationPresentation,
  isBotConversationAttention,
  isBotThreadVerdictNotification,
  parseKnownHostNotificationPayloadForKind,
  type HostNotificationChatStoppedPayload,
  type HostNotificationKnownPayload,
  type HostNotificationOutcome,
  type HostNotificationSeverity,
  type HostNotificationsAttentionCursor,
  type HostNotificationsChronologicalCursor,
  type HostNotificationKind,
  type HostNotificationsCloudFeedRowV19,
  type HostNotificationsCloudFeedSummary,
  type HostNotificationsCloudFeedEntryRequest,
  type HostNotificationsEntityRef,
  type HostNotificationsSummary,
  HOST_NOTIFICATIONS_HOME_ORDER,
} from "@traycer/protocol/host/notifications/contracts";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEntry,
} from "@traycer/protocol/notifications/notification-entry";
import { formatNotification } from "@traycer/protocol/notifications/notification-formatter";
import {
  secretsNotificationDetail,
  type SecretsNotificationDetail,
} from "@/lib/notifications/secrets-notification-detail";
import {
  feedSummaryContribution,
  isDroppedNotification,
  notificationSummaryContribution,
} from "@/lib/notifications/dropped-notification-kinds";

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
  /** A secrets row's own facts (the grant request to decide, the export's
   * expiry), read from its typed payload. Absent or `null` on every other
   * row, and on a secrets row whose payload this build cannot read. */
  readonly secrets?: SecretsNotificationDetail | null;
  /** A bot's answer to the person, a reply in a thread they follow or a
   * row that mentions them: Attention's last class while unread. Absent or
   * `false` on every other row. */
  readonly botAnswer?: boolean;
  /** The member who wrote the bot conversation row this notice is about.
   * Absent or `null` on the bot's own rows and on every other row. */
  readonly botAuthorUserId?: string | null;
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
  return error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED";
}

export interface MergedNotificationsActions {
  readonly markAsRead: (row: MergedNotificationRow | string) => void;
  readonly clear: (row: MergedNotificationRow) => void;
  readonly clearAll: () => void;
  readonly markAllAsRead: () => void;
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
  /** Reads the unread copy of every invitation whose other copy is read. */
  readonly reconcileInvitationReads: () => void;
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
}

interface HostNotificationMutationContext {
  readonly hostId: string | null;
  readonly snapshotEpoch: number;
  readonly liveLifecycleRevision: number;
}

interface CloudFeedMutationContext {
  readonly hostId: string | null;
  readonly sessionEpoch: number;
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

interface HostFeedBulkVariables {
  readonly beforeUpdatedAt: number;
  readonly feed: NotificationFeedDispatchContext;
}

interface CloudMarkReadVariables extends CloudFeedEntryVariables {
  /** Null for a single-entry gesture; expansions retain the feed they began on. */
  readonly bulkFeed: NotificationFeedDispatchContext | null;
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

type CloudFeedRows = CloudNotificationsState["rows"];

/** The `task.invited` cloud row a room invitation names, when the cloud store
 * holds it. */
function heldCloudInvitationRow(
  entry: NotificationEntry,
  cloudRows: CloudFeedRows,
): HostNotificationsCloudFeedRowV19 | null {
  const { event } = entry;
  if (
    event.kind !== NOTIFICATION_EVENT_TYPES.INVITED ||
    event.invitationId === null
  ) {
    return null;
  }
  const row = cloudRows[cloudNotificationFeedId(event.invitationId)];
  return row !== undefined && row.entry.kind === "task.invited" ? row : null;
}

/**
 * Whether a Notifications-room entry is an invitation whose `task.invited`
 * row the cloud feed in view holds. That row stands for both copies, so the
 * room copy is neither shown nor counted. Outside cloud mode no cloud row is
 * shown, and the room copy is.
 */
export function isGlobalEntryShadowedByCloudRow(
  entry: NotificationEntry,
  feedMode: NotificationFeedMode,
  cloudRows: CloudFeedRows,
): boolean {
  return (
    feedMode === "cloud" && heldCloudInvitationRow(entry, cloudRows) !== null
  );
}

/** The room invitation that is the twin of cloud entry `entryId`. */
function roomInvitationFor(
  entryId: string,
  entries: ReadonlyArray<NotificationEntry>,
): NotificationEntry | undefined {
  return entries.find(
    (entry) =>
      entry.event.kind === NOTIFICATION_EVENT_TYPES.INVITED &&
      entry.event.invitationId === entryId,
  );
}

interface InvitationReadDrift {
  /** Cloud rows to mark read: their room twin is read. */
  readonly cloudEntryIds: ReadonlyArray<string>;
  /** Room entries to mark read: their cloud twin is read. */
  readonly roomEntryIds: ReadonlyArray<string>;
}

/**
 * Invitations whose two copies disagree on being read, as a released client
 * leaves them by reading only the copy it holds. A cloud row this session
 * already sent, or is sending, a marker for is not picked again.
 */
function invitationReadDrift(
  entries: ReadonlyArray<NotificationEntry>,
  cloudState: Pick<
    CloudNotificationsState,
    "rows" | "entityReadSucceeded" | "entityReadRetries"
  >,
): InvitationReadDrift {
  const cloudEntryIds: string[] = [];
  const roomEntryIds: string[] = [];
  for (const entry of entries) {
    const twin = heldCloudInvitationRow(entry, cloudState.rows);
    if (twin === null) continue;
    const roomRead = entry.readAt !== null;
    const cloudRead = twin.entry.readAt !== null;
    if (roomRead === cloudRead) continue;
    if (!roomRead) {
      roomEntryIds.push(entry.id);
      continue;
    }
    if (
      !cloudState.entityReadSucceeded.has(twin.entryId) &&
      !Object.hasOwn(cloudState.entityReadRetries, twin.entryId)
    ) {
      cloudEntryIds.push(twin.entryId);
    }
  }
  return { cloudEntryIds, roomEntryIds };
}

interface UnreadAttentionCounts {
  readonly unread: number;
  readonly attention: number;
}

interface SummaryCountedEntry {
  readonly kind: HostNotificationKind;
  readonly severity: HostNotificationSeverity;
  readonly readAt: number | null;
  readonly payload: unknown;
}

/** What `entries` add to their feed's summary that the count gate leaves out:
 * the summary's own contribution less the counted one. */
function uncountedSummaryContribution(
  entries: Iterable<SummaryCountedEntry>,
): UnreadAttentionCounts {
  let unread = 0;
  let attention = 0;
  for (const entry of entries) {
    const summarized = feedSummaryContribution(entry);
    const counted = notificationSummaryContribution(entry);
    unread += summarized.unread - counted.unread;
    attention += summarized.attention - counted.attention;
  }
  return { unread, attention };
}

interface SummaryCounts {
  readonly unreadCount: number;
  readonly attentionCount: number;
}

/** A summary's counts less `less`, for spreading over that summary. */
function summaryCountsLess(
  summary: SummaryCounts,
  less: UnreadAttentionCounts,
): SummaryCounts {
  return {
    unreadCount: Math.max(0, summary.unreadCount - less.unread),
    attentionCount: Math.max(0, summary.attentionCount - less.attention),
  };
}

/** The room's unread entries the list shows, uncounted ones included: what
 * the Mark-all gate acts on. Nothing renders it. */
export function useListedGlobalUnreadCount(): number {
  const feedMode = useNotificationFeedMode();
  const entries = useNotificationEntries();
  const cloudRows = useCloudNotificationsStore((state) => state.rows);
  return useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.readAt === null &&
          !isGlobalEntryShadowedByCloudRow(entry, feedMode, cloudRows),
      ).length,
    [entries, feedMode, cloudRows],
  );
}

/** The cloud summary less what its rows add that the count gate leaves out.
 * The feed snapshot is complete, so every row the summary counts is held. */
function useCountedCloudNotificationSummary(): HostNotificationsCloudFeedSummary | null {
  const summary = useCloudNotificationsStore((state) => state.summary);
  const rows = useCloudNotificationsStore((state) => state.rows);
  return useMemo(() => {
    if (summary === null) return null;
    const entries = Object.values(rows)
      .filter(
        (row): row is HostNotificationsCloudFeedRowV19 => row !== undefined,
      )
      .map((row) => row.entry);
    return {
      ...summary,
      ...summaryCountsLess(summary, uncountedSummaryContribution(entries)),
    };
  }, [summary, rows]);
}

export function mergedUnreadCount(input: {
  readonly hostUnread: number;
  readonly appLocalUnread: number;
  readonly globalUnread: number;
}): number {
  return input.hostUnread + input.appLocalUnread + input.globalUnread;
}

/** Every merged row, newest-first across the active feed plus renderer-local
 * failures - the shared base the id/Attention/Recent projections all derive
 * from without recomputing their own source subscriptions. */
export function useMergedNotificationRows(): ReadonlyArray<MergedNotificationRow> {
  const feedMode = useNotificationFeedMode();
  // The host that SERVED these rows, not whichever host is app-wide active -
  // `originHostId` routes activation and names the machine in the row, so the
  // active host's id here sent a local row's click to a different machine.
  const notificationHostId = useNotificationResolveHostId();
  const hostIds = useHostNotificationIds();
  const appLocalIds = useAppLocalNotificationIds();
  const globalIds = useNotificationEntryIds();
  const globalEntries = useNotificationEntries();
  const hostById = useHostNotificationsStore((state) => state.byId);
  const appLocalById = useAppLocalNotificationsStore((state) => state.byId);
  const cloudRows = useCloudNotificationsStore((state) => state.rows);
  return useMemo(() => {
    const globalEntriesById = new Map(
      globalEntries.map((entry) => [entry.id, entry]),
    );
    const orderedGlobalEntries = globalIds
      .map((id) => globalEntriesById.get(id))
      .filter((entry): entry is NotificationEntry => entry !== undefined);
    if (feedMode === "cloud") {
      // One newest-first list across both planes. Every row's `createdAt` is
      // the origin host's clock - the cloud store keeps it verbatim - so the
      // planes share a comparable axis; the cloud-arrival and marker-touch
      // timestamps the cloud row also carries are the ones that must never be
      // compared, and nothing here reads them. App-local failure rows and
      // global notices are this machine's client-side state - no host or
      // cloud feed can reproduce them - so they ride in the local lane beside
      // the `home: local` partition rows (empty while the cloud lane serves).
      const rows: MergedNotificationRow[] = [
        ...hostIds
          .filter((id) => isShownHostEntry(hostById[id]))
          .map((id) =>
            rowFromHostEntryForOrigin(hostById[id], notificationHostId),
          ),
        ...appLocalIds.map((id) => rowFromAppLocalEntry(appLocalById[id])),
        ...orderedGlobalEntries
          .filter(
            (entry) =>
              !isGlobalEntryShadowedByCloudRow(entry, feedMode, cloudRows),
          )
          .map((entry) => rowFromGlobalEntry(entry)),
        ...Object.values(cloudRows)
          .filter(
            (row): row is HostNotificationsCloudFeedRowV19 => row !== undefined,
          )
          .filter((row) => !isAutomaticAgentRecovery(row.entry))
          .map(rowFromCloudFeedRow),
      ];
      rows.sort(compareMergedRows);
      return rows;
    }
    if (feedMode === "upgrade-required") return [];
    const rows: MergedNotificationRow[] = [
      ...hostIds
        .filter((id) => isShownHostEntry(hostById[id]))
        .map((id) =>
          rowFromHostEntryForOrigin(hostById[id], notificationHostId),
        ),
      ...appLocalIds.map((id) => rowFromAppLocalEntry(appLocalById[id])),
      ...orderedGlobalEntries.map((entry) => rowFromGlobalEntry(entry)),
    ];
    rows.sort(compareFeedCandidates);
    return rows;
  }, [
    feedMode,
    cloudRows,
    hostIds,
    hostById,
    appLocalIds,
    appLocalById,
    globalIds,
    globalEntries,
    notificationHostId,
  ]);
}

export function useMergedNotificationIds(): ReadonlyArray<string> {
  const rows = useMergedNotificationRows();
  return useMemo(() => rows.map((row) => row.feedId), [rows]);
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
  const rows = useMergedNotificationRows();
  return useMemo(
    () =>
      rows.map((row) => ({
        feedId: row.feedId,
        occurrenceKey: occurrenceKeyForNotification(row),
      })),
    [rows],
  );
}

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
  const rows = useMergedNotificationRows();
  return useMemo(
    () =>
      rows.filter((row) => {
        const classification = classifyNotificationLifecycle(row);
        return (
          classification.section === "attention" &&
          classification.tier === "blocking"
        );
      }).length,
    [rows],
  );
}

interface AttentionOrderEntry {
  readonly row: MergedNotificationRow;
  readonly tier: NotificationAttentionTier;
}

/** Attention, blocking-first, then failures and answers, newest first within
 * each tier.
 * Never filtered - Attention is complete and filter-invariant by design. */
export function useAttentionNotificationIds(): ReadonlyArray<string> {
  const rows = useMergedNotificationRows();
  return useMemo(() => {
    const attentionRows: AttentionOrderEntry[] = rows
      .map((row) => ({
        row,
        classification: classifyNotificationLifecycle(row),
      }))
      .filter(
        (
          entry,
        ): entry is {
          row: MergedNotificationRow;
          classification: {
            section: "attention";
            tier: NotificationAttentionTier;
          };
        } => entry.classification.section === "attention",
      )
      .map(({ row, classification }) => ({ row, tier: classification.tier }));
    attentionRows.sort(comparePartitionedAttentionOrder);
    return attentionRows.map((entry) => entry.row.feedId);
  }, [rows]);
}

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

/** Every non-attention row, chronological, filtered by the open-session
 * Unread-only/category selections. Attention rows are always excluded
 * regardless of filter state. */
export function useRecentNotificationIds(): ReadonlyArray<string> {
  const rows = useMergedNotificationRows();
  const unreadOnly = useNotificationsPopoverStore((state) => state.unreadOnly);
  const categories = useNotificationsPopoverStore((state) => state.categories);
  return useMemo(
    () =>
      rows
        .filter(
          (row) => classifyNotificationLifecycle(row).section === "recent",
        )
        .filter((row) => categories.has(row.category))
        .filter((row) => !unreadOnly || row.readAt === null)
        .sort(compareRecentOrder)
        .map((row) => row.feedId),
    [rows, unreadOnly, categories],
  );
}

function rowFromLocalFeedId(input: {
  readonly parsed: ParsedFeedId;
  readonly feedMode: "local" | "cloud" | "upgrade-required";
  readonly hostEntry: HostNotificationFeedEntry | null;
  readonly appLocalEntry: AppLocalNotificationEntry | null;
  readonly globalEntry: NotificationEntry | null;
  readonly hostOriginId: string | null;
}): MergedNotificationRow | null {
  // Mode gates ONCE, at the top: every local-plane source renders in both
  // real modes now - host rows as the mixed feed's `home: local` partition,
  // app-local and global rows because no host or cloud feed can reproduce
  // them - so the only mode with nothing to say is upgrade-required.
  if (input.feedMode === "upgrade-required") return null;
  switch (input.parsed.source) {
    case "host":
      return input.hostEntry === null || !isShownHostEntry(input.hostEntry)
        ? null
        : rowFromHostEntryForOrigin(input.hostEntry, input.hostOriginId);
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

function rowFromCloudFeedId(input: {
  readonly feedMode: "local" | "cloud" | "upgrade-required";
  readonly cloudRow: HostNotificationsCloudFeedRowV19 | undefined;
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

/** What the host summary counts for held rows the merged list drops. */
function droppedHostSummaryContribution(
  hostById: Readonly<Record<string, HostNotificationFeedEntry>>,
): { readonly unread: number; readonly attention: number } {
  let unread = 0;
  let attention = 0;
  for (const entry of Object.values(hostById)) {
    if (!isDroppedNotification(entry, null)) continue;
    const summarized = feedSummaryContribution(entry);
    unread += summarized.unread;
    attention += summarized.attention;
  }
  return { unread, attention };
}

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

export function useMergedNotificationRow(
  feedId: string,
): MergedNotificationRow | null {
  const feedMode = useNotificationFeedMode();
  const notificationHostId = useNotificationResolveHostId();
  const parsed = parseFeedId(feedId);
  const hostEntry = useHostNotificationById(
    parsed?.source === "host" ? parsed.sourceId : "",
  );
  const appLocalEntry = useAppLocalNotificationById(
    parsed?.source === "app-local" ? parsed.sourceId : "",
  );
  const globalEntry = useNotificationEntryById(
    parsed?.source === "global" ? parsed.sourceId : "",
  );
  const cloudRow = useCloudNotificationsStore((state) => state.rows[feedId]);
  const globalEntryShadowed = useCloudNotificationsStore(
    (state) =>
      globalEntry !== null &&
      isGlobalEntryShadowedByCloudRow(globalEntry, feedMode, state.rows),
  );
  if (parsed === null) return null;
  if (parsed.source === "cloud") {
    return rowFromCloudFeedId({ feedMode, cloudRow });
  }
  return rowFromLocalFeedId({
    parsed,
    feedMode,
    hostEntry,
    appLocalEntry,
    globalEntry: globalEntryShadowed ? null : globalEntry,
    hostOriginId: notificationHostId,
  });
}

/**
 * The host summary less the held rows the merged list drops: the listed host
 * summary the Mark-all gate reads, and the base of the counted one. A host
 * whose protocol hides those kinds already leaves them out of its summary, so
 * nothing is subtracted there; this is the fallback for an older host.
 */
function useShownHostNotificationSummary(): HostNotificationsSummary | null {
  const rawHostSummary = useHostNotificationsStore(
    selectHostNotificationSummary,
  );
  const hostById = useHostNotificationsStore((state) => state.byId);
  return useMemo(
    () =>
      rawHostSummary === null
        ? null
        : {
            ...rawHostSummary,
            ...summaryCountsLess(
              rawHostSummary,
              droppedHostSummaryContribution(hostById),
            ),
          },
    [rawHostSummary, hostById],
  );
}

/** The listed host summary less what its held rows add that the count gate
 * leaves out: the host summary behind the bell and the unread count. */
function useCountedHostNotificationSummary(): HostNotificationsSummary | null {
  const shownHostSummary = useShownHostNotificationSummary();
  const hostById = useHostNotificationsStore((state) => state.byId);
  return useMemo(
    () =>
      shownHostSummary === null
        ? null
        : {
            ...shownHostSummary,
            ...summaryCountsLess(
              shownHostSummary,
              uncountedSummaryContribution(
                Object.values(hostById).filter(
                  (entry) => !isDroppedNotification(entry, null),
                ),
              ),
            ),
          },
    [shownHostSummary, hostById],
  );
}

/** The host plane's unread rows as the merged list shows them, uncounted
 * ones included. */
export function useShownHostNotificationUnreadCount(): number {
  return useShownHostNotificationSummary()?.unreadCount ?? 0;
}

function combinedUnreadCount(input: {
  readonly feedMode: NotificationFeedMode;
  readonly hostSummary: HostNotificationsSummary | null;
  readonly cloudSummary: HostNotificationsCloudFeedSummary | null;
  readonly appLocalUnread: number;
  readonly globalUnread: number;
}): number {
  if (input.feedMode === "upgrade-required") return 0;
  if (input.feedMode === "cloud") {
    if (input.hostSummary === null || input.cloudSummary === null) return 0;
    return (
      input.hostSummary.unreadCount +
      input.cloudSummary.unreadCount +
      input.appLocalUnread +
      input.globalUnread
    );
  }
  return mergedUnreadCount({
    hostUnread: input.hostSummary?.unreadCount ?? 0,
    appLocalUnread: input.appLocalUnread,
    globalUnread: input.globalUnread,
  });
}

/** Every lane's unread count, as the count gate admits rows to it. */
export function useMergedNotificationUnreadCount(): number {
  return combinedUnreadCount({
    feedMode: useNotificationFeedMode(),
    hostSummary: useCountedHostNotificationSummary(),
    cloudSummary: useCountedCloudNotificationSummary(),
    appLocalUnread: useAppLocalNotificationUnreadCount(),
    globalUnread: useNotificationUnreadCount(),
  });
}

/** Every unread row the list shows, uncounted ones included: what the
 * Mark-all gate acts on. Nothing renders it. */
export function useListedNotificationUnreadCount(): number {
  return combinedUnreadCount({
    feedMode: useNotificationFeedMode(),
    hostSummary: useShownHostNotificationSummary(),
    cloudSummary: useCloudNotificationsStore((state) => state.summary),
    appLocalUnread: useAppLocalNotificationUnreadCount(),
    globalUnread: useListedGlobalUnreadCount(),
  });
}

export type NotificationBellState =
  | { readonly kind: "unknown" }
  | { readonly kind: "clear" }
  | { readonly kind: "quietDot" }
  | { readonly kind: "attention"; readonly count: number };

/**
 * The bell's exact/quiet-dot/clear/unknown state. `unknown` wins outright
 * whenever the host summary is null - a partial-but-exact
 * collaboration/system contribution never gets promoted into a composite
 * number, per the "never present a stale/understated count as exact"
 * invariant.
 *
 * Attention is every lane's count of what needs the person, and unread every
 * lane's unread rows, each as the count gate admits them
 * (`notificationCountsTowardUnread`): the hosts' and the cloud's summaries,
 * renderer-local failures and the Notifications room. Unread that is not
 * attention is the quiet dot.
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
 */
export function useNotificationBellState(): NotificationBellState {
  const feedMode = useNotificationFeedMode();
  const hostSummary = useCountedHostNotificationSummary();
  // App-local rows are always severity "failure" (`rowFromAppLocalEntry`
  // hardcodes it), so the app-local unread count already IS its
  // unread-failure count - no extra filter needed to fold it into attention.
  const appLocalUnread = useAppLocalNotificationUnreadCount();
  const globalUnread = useNotificationUnreadCount();
  const globalAttention = useNotificationAttentionCount();
  const cloudSummary = useCountedCloudNotificationSummary();
  if (feedMode === "cloud") {
    if (hostSummary === null || cloudSummary === null) {
      return { kind: "unknown" };
    }
    const attention =
      hostSummary.attentionCount +
      cloudSummary.attentionCount +
      appLocalUnread +
      globalAttention;
    if (attention > 0) {
      return { kind: "attention", count: attention };
    }
    return hostSummary.unreadCount +
      cloudSummary.unreadCount +
      appLocalUnread +
      globalUnread >
      0
      ? { kind: "quietDot" }
      : { kind: "clear" };
  }
  if (feedMode === "upgrade-required") return { kind: "clear" };
  if (hostSummary === null) return { kind: "unknown" };
  const attention =
    hostSummary.attentionCount + appLocalUnread + globalAttention;
  if (attention > 0) return { kind: "attention", count: attention };
  const unread = mergedUnreadCount({
    hostUnread: hostSummary.unreadCount,
    appLocalUnread,
    globalUnread,
  });
  return unread > 0 ? { kind: "quietDot" } : { kind: "clear" };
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
  const localSummary = useHostNotificationsStore(selectHostNotificationSummary);
  const cloudSummary = useCloudNotificationsStore((state) => state.summary);
  // In mixed mode BOTH summaries are exact partitions. A null in either lane
  // makes the unified center partial rather than pretending the other lane is
  // complete truth.
  const summary = feedMode === "cloud" ? cloudSummary : localSummary;
  return {
    hostLabel: hostEntry?.label ?? null,
    isPartial:
      notificationHostId === null ||
      summary === null ||
      (feedMode === "cloud" && localSummary === null),
  };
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

export function useMergedNotificationsActions(): MergedNotificationsActions {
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
  // Bound to the host that OWNS the notification streams, not the app-wide
  // active host. Every mutation below addresses a row that came from that
  // host's origin store (or its relayed cloud lane), so routing them anywhere
  // else marks the wrong store read and pages the wrong cursor.
  const notificationHost = useNotificationResolveHost();
  const notificationHostId = notificationHost.hostId;
  const client = notificationHost.client;
  const queryClient = useQueryClient();
  const globalMarkAsRead = useNotificationsStore((state) => state.markAsRead);
  const globalMarkAllAsRead = useNotificationsStore(
    (state) => state.markAllAsRead,
  );
  const appLocalMarkAsRead = useAppLocalNotificationsStore(
    (state) => state.markAsRead,
  );
  const appLocalMarkAllAsRead = useAppLocalNotificationsStore(
    (state) => state.markAllAsRead,
  );
  const globalClear = useNotificationsStore((state) => state.clear);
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

  const markCloudUnavailable = (): void => {
    useCloudNotificationsStore.getState().setConnectionState("unavailable");
  };
  const handleCloudMutationResult = (data: {
    readonly status: "applied" | "unavailable";
    readonly version: number | null;
  }): void => {
    if (data.status === "unavailable") {
      markCloudUnavailable();
      return;
    }
    // A cached feed from before this write would show it undone on the next
    // cold open.
    const accountId = useAuthStore.getState().contextMetadata?.userId ?? null;
    if (accountId !== null) {
      noteNotificationFeedConfirmedWrite(accountId, data.version);
    }
  };
  const captureCloudMutationContext = useCallback(
    (): CloudFeedMutationContext => ({
      hostId: client?.getActiveHostId() ?? null,
      sessionEpoch: useCloudNotificationsStore.getState().sessionEpoch,
      accountId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
    [client],
  );
  const isCurrentCloudMutation = useCallback(
    (context: CloudFeedMutationContext | null): boolean =>
      context !== null &&
      liveFeedMode.current === "cloud" &&
      cloudFeedAuthorizedNow(context.accountId) &&
      client?.getActiveHostId() === context.hostId &&
      useCloudNotificationsStore.getState().sessionEpoch ===
        context.sessionEpoch &&
      (useAuthStore.getState().contextMetadata?.userId ?? null) ===
        context.accountId,
    [client],
  );
  const cloudMarkRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.markRead",
    CloudFeedMutationScope,
    CloudMarkReadVariables
  >({
    client,
    method: "host.notifications.cloudFeed.markRead",
    mapVariables: (variables) => {
      if (variables.bulkFeed !== null) {
        requireCurrentFeed(
          variables.bulkFeed,
          "host.notifications.cloudFeed.markRead",
        );
      }
      if (
        !canMutateCloudEntry(
          variables.entryId,
          variables.mutationContext.originatingAccountId,
        )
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
      onSuccess: (data, _variables, context) => {
        if (
          context.current !== null &&
          isCurrentCloudMutation(context.current)
        ) {
          handleCloudMutationResult(data);
        }
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (context !== undefined && isCurrentCloudMutation(context.current)) {
          markCloudUnavailable();
        }
      },
    },
  });
  const cloudMarkAllRead = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.markAllRead",
    CloudFeedMutationScope,
    CloudFeedBulkVariables
  >({
    client,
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
      onSuccess: (data, _variables, context) => {
        if (
          context.current === null ||
          !isCurrentCloudMutation(context.current)
        )
          return;
        if (data.status === "applied") {
          handleCloudMutationResult({
            status: "applied",
            version: data.version,
          });
        } else if (data.status === "unavailable") {
          handleCloudMutationResult({ status: "unavailable", version: null });
        }
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        // This is an optional RPC. Older cloud relays still support the
        // established per-entry write used by the compatibility fallback.
        if (isHostUnsupportedError(error)) return;
        if (context !== undefined && isCurrentCloudMutation(context.current)) {
          markCloudUnavailable();
        }
      },
    },
  });
  const cloudClear = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.clear",
    CloudFeedMutationScope,
    CloudFeedEntryVariables
  >({
    client,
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
      onSuccess: (data, _variables, context) => {
        if (
          context.current !== null &&
          isCurrentCloudMutation(context.current)
        ) {
          handleCloudMutationResult(data);
        }
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (context !== undefined && isCurrentCloudMutation(context.current)) {
          markCloudUnavailable();
        }
      },
    },
  });
  const cloudClearAll = useHostMutation<
    HostRpcRegistry,
    "host.notifications.cloudFeed.clearAll",
    CloudFeedMutationScope,
    CloudFeedBulkVariables
  >({
    client,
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
      onSuccess: (data, _variables, context) => {
        if (
          context.current !== null &&
          isCurrentCloudMutation(context.current)
        ) {
          handleCloudMutationResult(data);
        }
      },
      onError: (error, _variables, context) => {
        if (error instanceof NotificationFeedChangedError) return;
        if (context !== undefined && isCurrentCloudMutation(context.current)) {
          markCloudUnavailable();
        }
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
      if (variables.feed.feedMode !== "cloud" && !hostOriginWriteAuthorized()) {
        throw new NotificationFeedChangedError(
          "host.notifications.markAllRead",
        );
      }
      return {
        beforeUpdatedAt: variables.beforeUpdatedAt,
        ...(sendsHomeSelector ? { home: "local" as const } : {}),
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
    requiredHostMethodVersion: () =>
      sendsHomeSelector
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
        ...(sendsHomeSelector ? { home: "local" as const } : {}),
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
    requiredHostMethodVersion: () =>
      sendsHomeSelector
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

  return useMemo((): MergedNotificationsActions => {
    /** False, sending nothing, when the feed in view may not take the write. */
    const markCloudRowRead = (entryId: string): boolean => {
      if (!canMutateCloudEntry(entryId, originatingAccountId)) return false;
      useCloudNotificationsStore
        .getState()
        .markReadLocally(entryId, Date.now());
      cloudMarkRead.mutate({
        entryId,
        bulkFeed: null,
        mutationContext: { originatingAccountId, current: null },
      });
      return true;
    };
    // An invitation is one notice held twice: a room entry and its
    // `task.invited` cloud row. Reading or clearing either copy does the same
    // to the other, so the copy shown when the other is gone agrees with it.
    // The room writes take the verdict gate of `markAsRead`'s `global` arm.
    const markRoomInvitationRead = (entryId: string): void => {
      if (!cloudAuthorizedNow()) return;
      const twin = roomInvitationFor(
        entryId,
        useNotificationsStore.getState().entries,
      );
      if (twin !== undefined && twin.readAt === null) globalMarkAsRead(twin.id);
    };
    const clearRoomInvitation = (entryId: string): void => {
      if (!cloudAuthorizedNow()) return;
      const twin = roomInvitationFor(
        entryId,
        useNotificationsStore.getState().entries,
      );
      if (twin !== undefined) globalClear(twin.id);
    };
    const markCloudInvitationRead = (roomEntryId: string): void => {
      const entry = useNotificationsStore
        .getState()
        .entries.find((candidate) => candidate.id === roomEntryId);
      if (entry === undefined) return;
      const twin = heldCloudInvitationRow(
        entry,
        useCloudNotificationsStore.getState().rows,
      );
      if (twin !== null && twin.entry.readAt === null) {
        markCloudRowRead(twin.entryId);
      }
    };
    // Claimed in the store's view-consumption ledger, which is per relay
    // session: an entry is sent once, and again only after a failure's
    // backoff, never while in flight or once the server took it.
    const sendReconciledCloudReads = (
      entryIds: ReadonlyArray<string>,
    ): void => {
      const claimable = entryIds.filter((entryId) =>
        canMutateCloudEntry(entryId, originatingAccountId),
      );
      if (claimable.length === 0) return;
      const feed = captureCurrentFeed();
      useCloudNotificationsStore
        .getState()
        .beginEntityRead(claimable, Date.now());
      for (const entryId of claimable) {
        const record = (applied: boolean): void => {
          const state = useCloudNotificationsStore.getState();
          if (state.sessionEpoch !== feed.sessionEpoch) return;
          if (applied) {
            state.recordEntityReadSuccess(entryId);
            return;
          }
          const attempts =
            (state.entityReadRetries[entryId]?.attempts ?? 0) + 1;
          state.recordEntityReadFailure(
            entryId,
            Date.now() + cloudEntityReadBackoffMs(attempts, Math.random),
          );
        };
        void cloudMarkRead
          .mutateAsync({
            entryId,
            bulkFeed: feed,
            mutationContext: { originatingAccountId, current: null },
          })
          .then((result) => record(result.status === "applied"))
          .catch(() => record(false));
      }
    };
    return {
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
          if (typeof target === "string") return;
          if (markCloudRowRead(target.sourceId)) {
            markRoomInvitationRead(target.sourceId);
          }
          return;
        }
        if (parsed.source === "host") {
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
          markHostRead.mutate({
            feedId,
            sourceId: parsed.sourceId,
          });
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
        markCloudInvitationRead(parsed.sourceId);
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
          if (client !== null && notificationHostId !== null) {
            markHostAllRead.mutate({
              beforeUpdatedAt: Date.now(),
              feed: renderedFeed,
            });
          }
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
          const fallbackEntryIds = Object.values(cloudState.rows)
            .filter(
              (row): row is HostNotificationsCloudFeedRowV19 =>
                row !== undefined && row.entry.readAt === null,
            )
            .map((row) => row.entryId);
          const fallbackContext = captureCloudMutationContext();
          cloudState.markAllReadLocally(Date.now());
          const fallBackToEntryMutations = async (): Promise<void> => {
            // An older cloud server cannot atomically include rows it did not
            // render, but it can preserve the released per-entry behavior for
            // every renderable row.
            for (const entryId of fallbackEntryIds) {
              if (!isCurrentCloudMutation(fallbackContext)) return;
              // Re-read per entry: this loop outlives the click by one
              // round-trip per row, which is longer than a demotion takes.
              if (!canMutateCloudEntry(entryId, originatingAccountId)) return;
              try {
                await cloudMarkRead.mutateAsync({
                  entryId,
                  bulkFeed: renderedFeed,
                  mutationContext: { originatingAccountId, current: null },
                });
              } catch {
                // Each per-entry marker is independent and idempotent. A
                // transient failure must not prevent later entries from being
                // persisted on the older relay.
                continue;
              }
            }
          };
          void cloudMarkAllRead
            .mutateAsync({
              observedVersion: cloudVersion,
              feed: renderedFeed,
              mutationContext: { originatingAccountId, current: null },
            })
            .then(async (result) => {
              if (result.status === "unsupported") {
                await fallBackToEntryMutations();
              }
            })
            .catch(async (error: unknown) => {
              if (!isHostUnsupportedError(error)) return;
              await fallBackToEntryMutations();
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
          });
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
            markRoomInvitationRead(entryId);
            const result = await cloudMarkRead.mutateAsync({
              entryId,
              bulkFeed: consumptionFeed,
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
      reconcileInvitationReads: () => {
        if (liveFeedMode.current !== "cloud" || liveFeedModeSettling.current) {
          return;
        }
        const cloudState = useCloudNotificationsStore.getState();
        // Seeded replica rows are not the feed's current state.
        if (!cloudState.hasSnapshot) return;
        const drift = invitationReadDrift(
          useNotificationsStore.getState().entries,
          cloudState,
        );
        if (drift.roomEntryIds.length > 0 && cloudAuthorizedNow()) {
          for (const entryId of drift.roomEntryIds) globalMarkAsRead(entryId);
        }
        sendReconciledCloudReads(drift.cloudEntryIds);
      },
      clear: (row) => {
        if (
          row.source !== "cloud" ||
          !canMutateCloudEntry(row.sourceId, originatingAccountId)
        )
          return;
        cloudClear.mutate({
          entryId: row.sourceId,
          mutationContext: { originatingAccountId, current: null },
        });
        clearRoomInvitation(row.sourceId);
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
        // The confirmation this sits behind promises "every notification
        // currently visible in this feed", and in mixed mode the feed renders
        // four lanes, not one. So the fan-out is the same shape mark-all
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
        if (
          client !== null &&
          notificationHostId !== null &&
          hostOriginWriteAuthorized()
        ) {
          clearHostAll.mutate({
            beforeUpdatedAt: Date.now(),
            feed: renderedFeed,
          });
        }
        if (feedMode !== "cloud" || cloudVersion === null) return;
        if (!cloudFeedAuthorizedNow(originatingAccountId)) return;
        // Send the version of the snapshot the user is LOOKING AT, not
        // whatever the cloud head has reached by the time this lands. The
        // fan-out then covers exactly the rows on screen, and an entry that
        // arrives in between survives however many times a lost-response
        // retry replays this call.
        cloudClearAll.mutate({
          observedVersion: cloudVersion,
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
    };
  }, [
    globalMarkAsRead,
    globalMarkAllAsRead,
    globalClear,
    appLocalMarkAsRead,
    appLocalMarkAllAsRead,
    globalClearAll,
    appLocalClearAll,
    markHostRead,
    markHostAllRead,
    clearHostAll,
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
    captureCurrentFeed,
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
  ]);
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
  return rowFromHostEntryForOrigin(entry, null);
}

/** The v1 host store is scoped to the connected host. Preserve that source
 * identity in interactive row projections so approval/interview routing never
 * guesses across hosts. The legacy public formatter remains host-less for
 * native display callers that pass origin separately in their envelope. */
function rowFromHostEntryForOrigin(
  entry: HostNotificationFeedEntry,
  originHostId: string | null,
): MergedNotificationRow {
  const presentation = formatHostNotificationPresentation(entry);
  return {
    feedId: hostFeedId(entry.id),
    source: "host",
    sourceId: entry.id,
    createdAt: entry.updatedAt,
    readAt: entry.readAt,
    title: presentation.title,
    body: presentation.body,
    payload: payloadFromHostEntry(entry),
    agentSurface: agentSurfaceFromHostEntry(entry),
    secrets: secretsNotificationDetail(entry.kind, entry.payload),
    botAnswer: isBotAttention(entry),
    botAuthorUserId: botConversationAuthorUserId(entry),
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
}

/**
 * Every app-local row is a failure: they are this renderer's own terminal,
 * stream and host errors. Also read by the display path, which has only a
 * relayed entry to go on.
 */
export const APP_LOCAL_NOTIFICATION_SEVERITY =
  "failure" satisfies HostNotificationSeverity;

export function rowFromAppLocalEntry(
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
}

export function rowFromGlobalEntry(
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
}

export function rowFromCloudFeedRow(
  row: HostNotificationsCloudFeedRowV19,
): MergedNotificationRow {
  const fallback = formatHostNotificationPresentation(row.entry);
  const title =
    nonEmptyCloudPresentationTitle(row.presentation.epicTitle) ??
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
    body: fallback.body,
    payload: payloadFromHostEntry(row.entry),
    agentSurface: agentSurfaceFromHostEntry(row.entry),
    secrets: secretsNotificationDetail(row.entry.kind, row.entry.payload),
    botAnswer: isBotAttention(row.entry),
    botAuthorUserId: botConversationAuthorUserId(row.entry),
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
  if (
    source === "host" ||
    source === "app-local" ||
    source === "global" ||
    source === "cloud"
  ) {
    return { source, sourceId };
  }
  return null;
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

function payloadFromHostEntry(
  entry: HostNotificationFeedEntry,
): NotificationPayload | null {
  // Second-stage semantic parse: the known payload schemas are the ONLY
  // contract - a payload this build understands, under its matching row
  // kind, maps to a typed navigation target compile-linked to the producer
  // schemas; anything else (a payload from a newer host, a malformed row, or
  // a cross-kind contradiction) renders generically with no deep-link.
  // Degrade, never error.
  const known = parseKnownHostNotificationPayloadForKind(
    entry.kind,
    entry.payload,
  );
  return known === null ? null : navigationPayloadFromKnown(known);
}

function agentSurfaceFromHostEntry(
  entry: HostNotificationFeedEntry,
): "gui" | "tui" | null {
  const known = parseKnownHostNotificationPayloadForKind(
    entry.kind,
    entry.payload,
  );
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
 * open.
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
] as const satisfies readonly HostNotificationKnownPayload["kind"][];

type RowCompletePayload = Extract<
  HostNotificationKnownPayload,
  { readonly kind: (typeof ROW_COMPLETE_PAYLOAD_KINDS)[number] }
>;

const ROW_COMPLETE_PAYLOAD_KIND_SET: ReadonlySet<
  HostNotificationKnownPayload["kind"]
> = new Set(ROW_COMPLETE_PAYLOAD_KINDS);

function isRowCompletePayload(
  known: HostNotificationKnownPayload,
): known is RowCompletePayload {
  return ROW_COMPLETE_PAYLOAD_KIND_SET.has(known.kind);
}

/** Never shown: readers drop these rows. */
const UNSHOWN_PAYLOAD_KINDS = [
  "notification_hooks_removed",
  "worktree_deletion",
  "worktree_auto_cleanup",
  "secret_export_minted",
] as const;

type UnshownPayload = Extract<
  HostNotificationKnownPayload,
  { readonly kind: (typeof UNSHOWN_PAYLOAD_KINDS)[number] }
>;

const UNSHOWN_PAYLOAD_KIND_SET: ReadonlySet<
  HostNotificationKnownPayload["kind"]
> = new Set(UNSHOWN_PAYLOAD_KINDS);

function isUnshownPayload(
  known: HostNotificationKnownPayload,
): known is UnshownPayload {
  return UNSHOWN_PAYLOAD_KIND_SET.has(known.kind);
}

function navigationPayloadFromKnown(
  known: HostNotificationKnownPayload,
): NotificationPayload | null {
  if (isRowCompletePayload(known) || isUnshownPayload(known)) return null;
  // A bot's row opens the bot's tab on it, as its push does.
  if (isBotRowPayload(known)) return navigationPayloadForBotRow(known);
  switch (known.kind) {
    case "chat":
      return navigationPayloadForChatStopped(known);
    case "agent_stalled":
      return { kind: "chat", epicId: known.epicId, chatId: known.chatId };
    case "workspace_operation_failed":
      return { kind: "chat", epicId: known.epicId, chatId: known.chatId };
    case "epic":
      // TUI agent-stopped rows use the persisted `epic` payload shape, but
      // their actionable entity is the terminal agent itself. The canvas
      // addresses that record through the same chat-shaped route used for
      // `terminal-agent` tiles, so retain `tuiAgentId` instead of degrading
      // the click to the owning epic.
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
      };
    // The chat's queue is paused and its remedy lives in that chat.
    case "managed_command_delivery_parked":
      return { kind: "chat", epicId: known.epicId, chatId: known.chatId };
    // A chat's recovery opens that chat. A terminal agent's opens its task:
    // the detached folder is a fact about the task's workspace, and the row
    // never names the agent's tile.
    case "workspace_recovery":
      return navigationPayloadForWorkspaceRecovery(known);
    // A grant request is about a sandbox agent's chat when the host could name
    // one, and about nothing navigable otherwise: the decision is complete on
    // the row itself.
    case "secret_grant_request":
      return navigationPayloadForSecretsRow(known.epicId, known.chatId);
    // An invitation opens the task it gave, as the room's invitation does.
    case "task_invited":
      return { kind: "epic", epicId: known.taskId };
  }
}

function navigationPayloadForWorkspaceRecovery(
  known: Extract<
    HostNotificationKnownPayload,
    { readonly kind: "workspace_recovery" }
  >,
): NotificationPayload {
  return known.chatId === null
    ? { kind: "epic", epicId: known.epicId }
    : { kind: "chat", epicId: known.epicId, chatId: known.chatId };
}

type BotRowPayload = Extract<
  HostNotificationKnownPayload,
  { readonly kind: "bot_thread_verdict" | "bot_conversation" }
>;

function isBotRowPayload(
  known: HostNotificationKnownPayload,
): known is BotRowPayload {
  return (
    known.kind === "bot_thread_verdict" || known.kind === "bot_conversation"
  );
}

function navigationPayloadForBotRow(known: BotRowPayload): NotificationPayload {
  const verdict = known.kind === "bot_thread_verdict";
  return {
    kind: "chat",
    epicId: known.botId,
    chatId: verdict ? known.threadId : (known.threadId ?? known.conversationId),
    bot: {
      botId: known.botId,
      threadId: known.threadId,
      messageId: verdict ? known.replyMessageId : known.messageId,
    },
  };
}

function navigationPayloadForSecretsRow(
  epicId: string | undefined,
  chatId: string | undefined,
): NotificationPayload | null {
  if (epicId === undefined || chatId === undefined) return null;
  return { kind: "chat", epicId, chatId };
}

function navigationPayloadForChatStopped(
  known: HostNotificationChatStoppedPayload,
): NotificationPayload {
  // A final, unqualified Done describes the current end-state, so it always
  // opens at the end of the transcript. Failures and qualified Done rows
  // retain their occurrence anchor.
  const includeTranscriptAnchor =
    known.outcome === "errored" || known.backgroundWorkRunning === true;
  const scrollToEnd =
    known.outcome === "completed" && known.backgroundWorkRunning !== true;
  return {
    kind: "chat",
    epicId: known.epicId,
    chatId: known.chatId ?? undefined,
    ...(known.hostId === undefined ? {} : { hostId: known.hostId }),
    messageId: includeTranscriptAnchor ? known.messageId : undefined,
    eventId: includeTranscriptAnchor ? known.eventId : undefined,
    ...(scrollToEnd ? { scrollToEnd: true as const } : {}),
  };
}

function botConversationAuthorUserId(entry: {
  readonly kind: HostNotificationFeedEntry["kind"];
  readonly payload: HostNotificationFeedEntry["payload"];
}): string | null {
  const known = parseKnownHostNotificationPayloadForKind(
    entry.kind,
    entry.payload,
  );
  return known?.kind === "bot_conversation" ? known.authorUserId : null;
}

const HOST_PAGE_LIMIT = 50;

/**
 * Whether a row is one of a bot's that needs the person: its answer, a reply
 * in a thread they follow, or a row that mentions them, as the hosts'
 * summaries count them.
 */
function isBotAttention(entry: {
  readonly kind: string;
  readonly payload: unknown;
}): boolean {
  return (
    isBotThreadVerdictNotification(entry) || isBotConversationAttention(entry)
  );
}
