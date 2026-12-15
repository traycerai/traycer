import {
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
  signedInUserId,
  useAuthStore,
  type AuthStatus,
  type SignedOutCause,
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
  useHostNotificationIds,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  captureCloudBulkClearScope,
  cloudNotificationFeedId,
  hasConfirmedCloudEntryReadOverlay,
  isCloudEntryClearedInOverlay,
  type CloudBulkClearScope,
  type CloudNotificationsState,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  copyRowUnderDelta,
  entriesContribution,
  hostPlaneReading,
  hostPlaneReadingOf,
  hostRowsInMergedSet,
  mergedCopyDeltaContribution,
  otherOriginReading,
  useAppliedCopyDeltaJoin,
  useNotificationHostPlane,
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
import {
  useNotificationEntries,
  useNotificationEntryById,
  useNotificationEntryIds,
  useNotificationUnreadCount,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";
import { severityForGlobalEvent } from "@/lib/notifications/global-notification-severity";
import {
  EVERY_SEVERITY_COUNTED,
  notificationCountsTowardUnread,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import {
  formatHostNotificationPresentation,
  parseHostNotificationChatSender,
  parseKnownHostNotificationPayloadForKind,
  type HostNotificationAgentRequestPayload,
  type HostNotificationChatSender,
  type HostNotificationChatStoppedPayload,
  type HostNotificationKnownPayload,
  type HostNotificationOutcome,
  type HostNotificationSeverity,
  type HostNotificationsAttentionCursor,
  type HostNotificationsChronologicalCursor,
  type HostNotificationsCloudFeedRowV110,
  type HostNotificationsCloudFeedEntryRequest,
  type HostNotificationsEntityRef,
  HOST_NOTIFICATIONS_HOME_ORDER,
} from "@traycer/protocol/host/notifications/contracts";
import type { NotificationEntry } from "@traycer/protocol/notifications/notification-entry";
import { formatNotification } from "@traycer/protocol/notifications/notification-formatter";
import {
  gateSecretGrantRequestDetail,
  isTerminalSecretRequestDecision,
  sameSecretGrantRequest,
  secretsNotificationDetail,
  type SecretsNotificationDetail,
} from "@/lib/notifications/secrets-notification-detail";
import {
  buildProjectedActionsByKey,
  secretGrantRowWarrantsInboxAttention,
  type SecretGrantInboxGatingContext,
} from "@/lib/notifications/secret-grant-inbox-attention";
import {
  findSettledSecretGrantRequest,
  resolveSecretDetailAccess,
  useSecretGrantRequestsStore,
  type ProjectedSecretGrantRequest,
  type SecretEnvironmentAccessVerdict,
  type SettledSecretGrantRequest,
} from "@/stores/notifications/secret-grant-requests-store";
import {
  buildAttentionProjectedSecretGrantRows,
  buildRecentProjectedSecretGrantRows,
  isProjectedSecretRequestFeedId,
  mergedRowFromProjectedSecretGrantRequest,
  mergedRowFromSettledProjectedSecretGrantRequest,
} from "@/stores/notifications/projected-secret-grant-rows";
import {
  useProjectedSecretGrantRequests,
  useSettledProjectedSecretGrantRequests,
} from "@/stores/notifications/secret-grant-requests-store";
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
  /** A secrets row's own facts (the grant request to decide, the export's
   * expiry), read from its typed payload. Absent or `null` on every other
   * row, and on a secrets row whose payload this build cannot read. */
  readonly secrets?: SecretsNotificationDetail | null;
  /** What an agent's request asks for, from a `request.opened` row's typed
   * payload. Absent or `null` on every other row, and on a request row whose
   * payload this build cannot read. */
  readonly requestKind?:
    | HostNotificationAgentRequestPayload["requestKind"]
    | null;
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

function selectFallbackCloudUnreadEntryIds(
  cloudState: Pick<
    CloudNotificationsState,
    "rawSnapshot" | "rows" | "mutationOverlay"
  >,
): ReadonlyArray<string> {
  const authoritativeRows =
    cloudState.rawSnapshot !== null
      ? cloudState.rawSnapshot.rowList
      : Object.values(cloudState.rows);
  return authoritativeRows
    .filter(
      (row): row is HostNotificationsCloudFeedRowV110 =>
        row !== undefined &&
        row.entry.readAt === null &&
        !isCloudEntryClearedInOverlay(
          row.entryId,
          cloudState.mutationOverlay,
        ) &&
        !hasConfirmedCloudEntryReadOverlay(
          row.entryId,
          cloudState.mutationOverlay,
        ),
    )
    .map((row) => row.entryId);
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

function appendProjectedSecretGrantRows(
  rows: ReadonlyArray<MergedNotificationRow>,
  pending: readonly ProjectedSecretGrantRequest[],
  settled: readonly SettledSecretGrantRequest[],
): ReadonlyArray<MergedNotificationRow> {
  const hasHostOrCloudRow = (
    environmentId: string | null,
    requestId: string,
  ): boolean =>
    rows.some((row) => {
      if (isProjectedSecretRequestFeedId(row.feedId)) return false;
      if (row.hostKind !== "secret.grant.requested") return false;
      const detail = row.secrets ?? null;
      if (detail === null) return false;
      return sameSecretGrantRequest(
        detail.environmentId,
        detail.requestId,
        environmentId,
        requestId,
      );
    });
  const pendingRows = buildAttentionProjectedSecretGrantRows(
    pending.filter(
      (item) => !hasHostOrCloudRow(item.environmentId, item.detail.requestId),
    ),
  );
  const settledRows = buildRecentProjectedSecretGrantRows(
    settled.filter((entry) => {
      const env = entry.environmentId ?? entry.projected?.environmentId ?? null;
      return !hasHostOrCloudRow(env, entry.requestId);
    }),
  );
  if (pendingRows.length === 0 && settledRows.length === 0) return rows;
  return [...rows, ...pendingRows, ...settledRows];
}
const NO_SETTLED_SECRET_REQUESTS: readonly SettledSecretGrantRequest[] = [];

interface SecretGrantRowReconcileContext {
  readonly authStatus: AuthStatus;
  readonly signedOutCause: SignedOutCause | null;
  readonly userId: string | null;
  readonly environmentAccessById: Readonly<
    Record<string, SecretEnvironmentAccessVerdict>
  >;
  readonly settledList: readonly SettledSecretGrantRequest[];
  readonly inboxGating: SecretGrantInboxGatingContext;
}

/** What this window knows of a request's terminal outcome from one source. */
interface SecretGrantTerminalFacts {
  readonly environmentId: string | null;
  readonly status: string | null;
  readonly decidedBy: string | null;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly settledAt: number;
}

interface ObservedSecretTerminal extends SecretGrantTerminalFacts {
  readonly requestId: string;
}

/** A grant request row with the detail it is keyed by. */
interface SecretGrantRowWithDetail {
  readonly row: MergedNotificationRow;
  readonly detail: SecretsNotificationDetail;
}

function secretGrantRowWithDetail(
  row: MergedNotificationRow,
): SecretGrantRowWithDetail | null {
  const detail = row.secrets ?? null;
  if (row.hostKind !== "secret.grant.requested" || detail === null) {
    return null;
  }
  return { row, detail };
}

/** The sources that know a request's outcome, the settled ledger first. */
function terminalSourcesOf(
  settled: SecretGrantTerminalFacts | null,
  peer: SecretGrantTerminalFacts | null,
): readonly SecretGrantTerminalFacts[] {
  const sources: SecretGrantTerminalFacts[] = [];
  if (settled !== null) sources.push(settled);
  if (peer !== null) sources.push(peer);
  return sources;
}

/** The first fact a source knows, the settled ledger before a peer row. */
function firstKnownFact<T>(
  sources: readonly SecretGrantTerminalFacts[],
  pick: (facts: SecretGrantTerminalFacts) => T | null,
): T | null {
  for (const facts of sources) {
    const value = pick(facts);
    if (value !== null) return value;
  }
  return null;
}

/** A known resolution kind, keeping the key off a detail no source fills. */
function reconciledResolutionKind(
  detail: SecretsNotificationDetail,
  settled: SecretGrantTerminalFacts | null,
  peer: SecretGrantTerminalFacts | null,
): Pick<SecretsNotificationDetail, "resolutionKind"> {
  if (
    detail.resolutionKind === undefined &&
    settled?.resolutionKind === null &&
    peer?.resolutionKind === null
  ) {
    return {};
  }
  return {
    resolutionKind:
      detail.resolutionKind ??
      settled?.resolutionKind ??
      peer?.resolutionKind ??
      null,
  };
}

function withTerminalFacts(
  detail: SecretsNotificationDetail,
  terminalStatus: string | null,
  settled: SecretGrantTerminalFacts | null,
  peer: SecretGrantTerminalFacts | null,
): SecretsNotificationDetail {
  const sources = terminalSourcesOf(settled, peer);
  return {
    ...detail,
    environmentId:
      detail.environmentId ??
      firstKnownFact(sources, (facts) => facts.environmentId),
    secretName:
      detail.secretName ?? firstKnownFact(sources, (facts) => facts.secretName),
    decision: terminalStatus ?? detail.decision,
    decidedBy:
      detail.decidedBy ?? firstKnownFact(sources, (facts) => facts.decidedBy),
    ...reconciledResolutionKind(detail, settled, peer),
  };
}

/** A pending row that no longer warrants attention reads as information. */
function reconciledSeverity(
  next: MergedNotificationRow,
  inboxGating: SecretGrantInboxGatingContext,
): MergedNotificationRow["severity"] {
  if (next.severity !== "needs_action" || next.resolvedAt !== null) {
    return next.severity;
  }
  return secretGrantRowWarrantsInboxAttention(next, inboxGating)
    ? next.severity
    : "info";
}

function applySecretGrantRowReconciliation(
  row: MergedNotificationRow,
  observedTerminals: readonly ObservedSecretTerminal[],
  context: SecretGrantRowReconcileContext,
): MergedNotificationRow {
  const grant = secretGrantRowWithDetail(row);
  if (grant === null) return row;
  const { detail } = grant;
  const settled: SecretGrantTerminalFacts | null =
    findSettledSecretGrantRequest({
      userId: context.userId,
      settledList: context.settledList,
      environmentId: detail.environmentId,
      requestId: detail.requestId,
    });
  const peer: SecretGrantTerminalFacts | null =
    observedTerminals.find((candidate) =>
      sameSecretGrantRequest(
        candidate.environmentId,
        candidate.requestId,
        detail.environmentId,
        detail.requestId,
      ),
    ) ?? null;
  const sources = terminalSourcesOf(settled, peer);
  const terminalStatus =
    (isTerminalSecretRequestDecision(detail.decision)
      ? detail.decision
      : null) ?? firstKnownFact(sources, (facts) => facts.status);
  const resolvedAt =
    row.resolvedAt ??
    firstKnownFact(sources, (facts) => facts.settledAt) ??
    (terminalStatus === null ? null : row.createdAt);
  const mergedDetail = withTerminalFacts(detail, terminalStatus, settled, peer);

  const access = resolveSecretDetailAccess({
    detail: mergedDetail,
    authStatus: context.authStatus,
    signedOutCause: context.signedOutCause,
    userId: context.userId,
    environmentAccessById: context.environmentAccessById,
    enforceSignIn: false,
  });
  const gated: MergedNotificationRow = {
    ...row,
    // Preserve `readAt` independently from `resolvedAt` and keep `(feedId, createdAt, sourceRef)` intact.
    resolvedAt,
    secrets: gateSecretGrantRequestDetail(mergedDetail, access),
    filedChatTitle: access.canReadOrigin ? (row.filedChatTitle ?? null) : null,
  };
  return {
    ...gated,
    severity: reconciledSeverity(gated, context.inboxGating),
  };
}

function observedSecretTerminalOf(
  row: MergedNotificationRow,
): ObservedSecretTerminal | null {
  const grant = secretGrantRowWithDetail(row);
  if (grant === null) return null;
  const { detail } = grant;
  const decided = isTerminalSecretRequestDecision(detail.decision);
  if (row.resolvedAt === null && !decided) return null;
  return {
    environmentId: detail.environmentId,
    requestId: detail.requestId,
    status: decided ? detail.decision : null,
    decidedBy: detail.decidedBy,
    resolutionKind: detail.resolutionKind ?? null,
    secretName: detail.secretName,
    settledAt: row.resolvedAt ?? row.createdAt,
  };
}

function mergeSameSecretGrantDetails(
  primary: SecretsNotificationDetail,
  secondary: SecretsNotificationDetail,
): SecretsNotificationDetail {
  return {
    ...primary,
    hostId: primary.hostId ?? secondary.hostId ?? null,
    environmentId: primary.environmentId ?? secondary.environmentId,
    teamName: primary.teamName ?? secondary.teamName,
    sandboxName: primary.sandboxName ?? secondary.sandboxName,
    secretName: primary.secretName ?? secondary.secretName,
    decision: primary.decision ?? secondary.decision,
    decidedBy: primary.decidedBy ?? secondary.decidedBy,
  };
}

/**
 * Cross-plane or duplicate rows for one request as one canonical row, a
 * resolved row first, without losing a non-null `environmentId`,
 * `resolvedAt`, or `readAt`.
 */
function mergeSameSecretGrantRows(
  kept: SecretGrantRowWithDetail,
  incoming: SecretGrantRowWithDetail,
): SecretGrantRowWithDetail {
  const preferIncoming =
    kept.row.resolvedAt === null && incoming.row.resolvedAt !== null;
  const primary = preferIncoming ? incoming : kept;
  const secondary = preferIncoming ? kept : incoming;
  const detail = mergeSameSecretGrantDetails(primary.detail, secondary.detail);
  return {
    row: {
      ...primary.row,
      readAt: primary.row.readAt ?? secondary.row.readAt,
      resolvedAt: primary.row.resolvedAt ?? secondary.row.resolvedAt,
      payload: primary.row.payload ?? secondary.row.payload,
      filedChatTitle:
        primary.row.filedChatTitle ?? secondary.row.filedChatTitle,
      secrets: detail,
    },
    detail,
  };
}

function reconcileSecretGrantRows(
  rows: ReadonlyArray<MergedNotificationRow>,
  context: SecretGrantRowReconcileContext,
): ReadonlyArray<MergedNotificationRow> {
  if (!rows.some((row) => row.hostKind === "secret.grant.requested")) {
    return rows;
  }
  const observedTerminals = rows.flatMap((row) => {
    const terminal = observedSecretTerminalOf(row);
    return terminal === null ? [] : [terminal];
  });
  const reconciled: MergedNotificationRow[] = [];
  const grants = new Map<number, SecretGrantRowWithDetail>();
  for (const rawRow of rows) {
    const nextRow = applySecretGrantRowReconciliation(
      rawRow,
      observedTerminals,
      context,
    );
    const grant = secretGrantRowWithDetail(nextRow);
    if (grant === null) {
      reconciled.push(nextRow);
      continue;
    }
    const existing = [...grants].find(([, kept]) =>
      sameSecretGrantRequest(
        kept.detail.environmentId,
        kept.detail.requestId,
        grant.detail.environmentId,
        grant.detail.requestId,
      ),
    );
    if (existing === undefined) {
      grants.set(reconciled.length, grant);
      reconciled.push(nextRow);
      continue;
    }
    const [index, kept] = existing;
    const merged = mergeSameSecretGrantRows(kept, grant);
    grants.set(index, merged);
    reconciled[index] = merged.row;
  }
  return reconciled;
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
  const plane = useNotificationHostPlane();
  const authStatus = useAuthStore((state) => state.status);
  const signedOutCause = useAuthStore((state) => state.signedOutCause);
  const userId = useAuthStore(signedInUserId);
  const environmentAccessById = useSecretGrantRequestsStore(
    (state) => state.environmentAccessById,
  );
  const settledList = useSecretGrantRequestsStore((state) =>
    userId !== null
      ? (state.settledByUserId[userId] ?? NO_SETTLED_SECRET_REQUESTS)
      : NO_SETTLED_SECRET_REQUESTS,
  );
  const projectedPending = useProjectedSecretGrantRequests();
  const projectedSettled = useSettledProjectedSecretGrantRequests();
  return useMemo(() => {
    const secretContext: SecretGrantRowReconcileContext = {
      authStatus,
      signedOutCause,
      userId,
      environmentAccessById,
      settledList,
      inboxGating: {
        environmentAccessById,
        projectedActionsByKey: buildProjectedActionsByKey(projectedPending),
      },
    };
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
      // the host rows. The copy and the host plane are one row set
      // (`host-copy-delta.ts`): the copy under the host's delta, plus the
      // host rows that set takes.
      const rows: MergedNotificationRow[] = [
        ...hostIds
          .filter(
            (id) =>
              isShownHostEntry(hostById[id]) &&
              hostRowsInMergedSet(plane.reading),
          )
          .map((id) =>
            rowFromHostEntryForOrigin(
              hostById[id],
              notificationHostId,
              hostFeedId(id),
            ),
          ),
        ...plane.otherOrigins.flatMap((origin) =>
          otherOriginListedRows(origin),
        ),
        ...appLocalIds.map((id) => rowFromAppLocalEntry(appLocalById[id])),
        ...orderedGlobalEntries.map((entry) => rowFromGlobalEntry(entry)),
        ...Object.values(plane.copyRows)
          .filter(
            (row): row is HostNotificationsCloudFeedRowV110 =>
              row !== undefined,
          )
          .filter((row) => !isAutomaticAgentRecovery(row.entry))
          .map(rowFromCloudFeedRow),
      ];
      rows.sort(compareMergedRows);
      const reconciled = reconcileSecretGrantRows(rows, secretContext);
      const withProjected = appendProjectedSecretGrantRows(
        reconciled,
        projectedPending,
        projectedSettled,
      );
      return withProjected === reconciled
        ? reconciled
        : [...withProjected].sort(compareMergedRows);
    }
    if (feedMode === "upgrade-required") return [];
    const rows: MergedNotificationRow[] = [
      ...hostIds
        .filter((id) => isShownHostEntry(hostById[id]))
        .map((id) =>
          rowFromHostEntryForOrigin(
            hostById[id],
            notificationHostId,
            hostFeedId(id),
          ),
        ),
      ...appLocalIds.map((id) => rowFromAppLocalEntry(appLocalById[id])),
      ...orderedGlobalEntries.map((entry) => rowFromGlobalEntry(entry)),
    ];
    rows.sort(compareFeedCandidates);
    const reconciled = reconcileSecretGrantRows(rows, secretContext);
    const withProjected = appendProjectedSecretGrantRows(
      reconciled,
      projectedPending,
      projectedSettled,
    );
    return withProjected === reconciled
      ? reconciled
      : [...withProjected].sort(compareFeedCandidates);
  }, [
    feedMode,
    plane,
    hostIds,
    hostById,
    appLocalIds,
    appLocalById,
    globalIds,
    globalEntries,
    notificationHostId,
    authStatus,
    signedOutCause,
    userId,
    environmentAccessById,
    settledList,
    projectedPending,
    projectedSettled,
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

/** Attention, blocking-first, then failures, answers and invitations, newest
 * first within each tier.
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
  readonly cloudRow: HostNotificationsCloudFeedRowV110 | undefined;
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
function hostPlaneContribution(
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
}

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
function useCloudModeContribution(
  counted: CountedNotificationSeverities,
): NotificationContribution {
  const cloudSummary = useCloudNotificationsStore((state) => state.summary);
  const cloudRows = useCloudNotificationsStore((state) => state.rows);
  const plane = useNotificationHostPlane();
  const hostSummary = useShownHostNotificationSummary(counted);
  return useMemo(
    () =>
      cloudModeContribution({
        cloudSummary: contributionOfSummary(cloudSummary),
        cloudRows,
        plane,
        hostSummary,
        counted,
      }),
    [cloudSummary, cloudRows, plane, hostSummary, counted],
  );
}

/**
 * The notification host's unread as the cloud-mode count takes it. Mark all
 * reaches those rows over the host, whatever the cloud lane's connection, and
 * while its plane reads as released, rows past the loaded page are counted
 * but not listed.
 */
export function useCloudModeHostUnreadCount(): number {
  const plane = useNotificationHostPlane();
  const hostSummary = useShownHostNotificationSummary(EVERY_SEVERITY_COUNTED);
  return useMemo(
    () =>
      hostPlaneContribution(plane, hostSummary, EVERY_SEVERITY_COUNTED).unread,
    [plane, hostSummary],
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
  const rows = useMergedNotificationRows();
  return useMemo(() => {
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
  }, [rows]);
}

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

const HOST_NOTIFICATION_SEVERITIES: ReadonlyArray<HostNotificationSeverity> = [
  "needs_action",
  "failure",
  "done",
  "info",
];

/** Whether a kind of notification is switched off on this device. */
function narrowsSeverities(counted: CountedNotificationSeverities): boolean {
  return HOST_NOTIFICATION_SEVERITIES.some((severity) => !counted[severity]);
}

/** How many of the Notifications room's unread entries the count gate admits
 * among the kinds `counted` admits. Only an invitation is attention-grade, and
 * the gate never admits one, so the room lights a quiet dot at most. */
function useCountedRoomUnreadCount(
  counted: CountedNotificationSeverities,
): number {
  const entries = useNotificationEntries();
  return useMemo(() => {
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
  }, [entries, counted]);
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
  const hostEntry = useListedHostEntry(parsed, feedMode);
  const appLocalEntry = useAppLocalNotificationById(
    parsed?.source === "app-local" ? parsed.sourceId : "",
  );
  const globalEntry = useNotificationEntryById(
    parsed?.source === "global" ? parsed.sourceId : "",
  );
  const copyRow = useCloudNotificationsStore((state) => state.rows[feedId]);
  // Under every accepted copy delta: the row as `useMergedNotificationRows`
  // lists it, hidden or with patched markers.
  const copyDelta = useAppliedCopyDeltaJoin();
  const cloudRow = useMemo(
    () =>
      copyRow === undefined
        ? undefined
        : (copyRowUnderDelta(copyRow, copyDelta) ?? undefined),
    [copyRow, copyDelta],
  );
  const authStatus = useAuthStore((state) => state.status);
  const signedOutCause = useAuthStore((state) => state.signedOutCause);
  const userId = useAuthStore(signedInUserId);
  const environmentAccessById = useSecretGrantRequestsStore(
    (state) => state.environmentAccessById,
  );
  const settledList = useSecretGrantRequestsStore((state) =>
    userId !== null
      ? (state.settledByUserId[userId] ?? NO_SETTLED_SECRET_REQUESTS)
      : NO_SETTLED_SECRET_REQUESTS,
  );
  const projectedPending = useProjectedSecretGrantRequests();
  const projectedSettled = useSettledProjectedSecretGrantRequests();
  const baseRow = isProjectedSecretRequestFeedId(feedId)
    ? projectedSecretGrantRowOf(feedId, projectedPending, projectedSettled)
    : rowFromParsedFeedId({
        parsed,
        feedMode,
        cloudRow,
        hostEntry,
        appLocalEntry,
        globalEntry,
        notificationHostId,
      });
  return useMemo(() => {
    if (baseRow === null) return null;
    return applySecretGrantRowReconciliation(baseRow, [], {
      authStatus,
      signedOutCause,
      userId,
      environmentAccessById,
      settledList,
      inboxGating: {
        environmentAccessById,
        projectedActionsByKey: buildProjectedActionsByKey(projectedPending),
      },
    });
  }, [
    baseRow,
    authStatus,
    signedOutCause,
    userId,
    environmentAccessById,
    settledList,
    projectedPending,
  ]);
}

/** A projected request's row by its feed id: still open, else settled this session. */
function projectedSecretGrantRowOf(
  feedId: string,
  pending: readonly ProjectedSecretGrantRequest[],
  settled: readonly SettledSecretGrantRequest[],
): MergedNotificationRow | null {
  const open = pending.find((item) => item.feedId === feedId);
  if (open !== undefined) {
    return mergedRowFromProjectedSecretGrantRequest(open, {
      readAt: null,
      resolvedAt: null,
    });
  }
  for (const entry of settled) {
    const settledRow = mergedRowFromSettledProjectedSecretGrantRequest(entry);
    if (settledRow !== null && settledRow.feedId === feedId) return settledRow;
  }
  return null;
}

/** A cloud, host, app-local or global row by its parsed feed id. */
function rowFromParsedFeedId(input: {
  readonly parsed: ParsedFeedId | null;
  readonly feedMode: NotificationFeedMode;
  readonly cloudRow: HostNotificationsCloudFeedRowV110 | undefined;
  readonly hostEntry: HostNotificationFeedEntry | null;
  readonly appLocalEntry: AppLocalNotificationEntry | null;
  readonly globalEntry: NotificationEntry | null;
  readonly notificationHostId: string | null;
}): MergedNotificationRow | null {
  const { parsed, feedMode } = input;
  if (parsed === null) return null;
  if (parsed.source === "cloud") {
    return rowFromCloudFeedId({ feedMode, cloudRow: input.cloudRow });
  }
  return rowFromLocalFeedId({
    parsed,
    feedMode,
    hostEntry: input.hostEntry,
    appLocalEntry: input.appLocalEntry,
    globalEntry: input.globalEntry,
    hostOriginId: parsed.originHostId ?? input.notificationHostId,
  });
}

/** A `host` row's entry from the slice its feed id names, as the list shows
 * it: the notification host's, or another origin's while its delta is
 * accepted. */
function useListedHostEntry(
  parsed: ParsedFeedId | null,
  feedMode: NotificationFeedMode,
): HostNotificationFeedEntry | null {
  const host = parsed !== null && parsed.source === "host" ? parsed : null;
  const notificationHostEntry = useNotificationHostListedEntry(
    host !== null && host.originHostId === null ? host.sourceId : "",
    feedMode === "cloud",
  );
  const otherOriginEntry = useOtherOriginListedEntry(
    host?.originHostId ?? null,
    host?.sourceId ?? "",
  );
  if (host === null) return null;
  return host.originHostId === null ? notificationHostEntry : otherOriginEntry;
}

/** The notification host's row. In cloud mode it is `null` while the host
 * plane is `awaiting`, the reading whose rows the list leaves out
 * (`hostRowsInMergedSet`). */
function useNotificationHostListedEntry(
  id: string,
  cloudMode: boolean,
): HostNotificationFeedEntry | null {
  const currentCopyVersion = useCloudNotificationsStore(
    (state) => state.copyVersion,
  );
  return useHostNotificationsStore((state) => {
    if (!Object.hasOwn(state.byId, id)) return null;
    if (
      cloudMode &&
      !hostRowsInMergedSet(
        hostPlaneReading({
          copyReport: state.copyReport,
          copyDelta: state.copyDelta,
          currentCopyVersion,
          // It holds `id`.
          hostRowsEmpty: false,
        }),
      )
    ) {
      return null;
    }
    return state.byId[id];
  });
}

/** Another origin's row while its delta is accepted: what the list shows,
 * and `null` otherwise. */
function useOtherOriginListedEntry(
  hostId: string | null,
  id: string,
): HostNotificationFeedEntry | null {
  const currentCopyVersion = useCloudNotificationsStore(
    (state) => state.copyVersion,
  );
  return useHostNotificationsStore((state) => {
    if (hostId === null || !Object.hasOwn(state.otherOrigins, hostId)) {
      return null;
    }
    const slice = state.otherOrigins[hostId];
    if (otherOriginReading(slice, currentCopyVersion) !== "delta") return null;
    return Object.hasOwn(slice.byId, id) ? slice.byId[id] : null;
  });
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
function useShownHostNotificationSummary(
  counted: CountedNotificationSeverities,
): NotificationContribution | null {
  const rawHostSummary = useHostNotificationsStore(
    selectHostNotificationSummary,
  );
  const hostById = useHostNotificationsStore((state) => state.byId);
  return useMemo(() => {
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
    for (const severity of HOST_NOTIFICATION_SEVERITIES) {
      if (!counted[severity]) continue;
      unread += bySeverity[severity].unread;
      attention += bySeverity[severity].attention;
    }
    const dropped = uncountedHostSummaryContribution(hostById, counted);
    return {
      unread: Math.max(0, unread - dropped.unread),
      attention: Math.max(0, attention - dropped.attention),
    };
  }, [rawHostSummary, hostById, counted]);
}

/**
 * The list's unread count, behind Mark all read. App-local rows are listed but
 * never counted: they are one device's own state, which no other device and
 * no closed-phone count can see. Every kind counts here, whatever Settings →
 * Alerts switches off; the marks read `useNotificationBellState` instead.
 */
export function useMergedNotificationUnreadCount(): number {
  const feedMode = useNotificationFeedMode();
  const hostSummary = useShownHostNotificationSummary(EVERY_SEVERITY_COUNTED);
  const hostById = useHostNotificationsStore((state) => state.byId);
  const cloudMode = useCloudModeContribution(EVERY_SEVERITY_COUNTED);
  const globalUnread = useNotificationUnreadCount();
  // A disconnect that nulls the host summary leaves its rows listed, so they
  // are counted from the entries.
  const listedHostUnread = useMemo(
    () =>
      entriesContribution(
        Object.values(hostById),
        isCountedHostEntry,
        EVERY_SEVERITY_COUNTED,
      ).unread,
    [hostById],
  );
  if (feedMode === "cloud") return cloudMode.unread + globalUnread;
  if (feedMode === "upgrade-required") return 0;
  return (hostSummary?.unread ?? listedHostUnread) + globalUnread;
}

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
  // The cloud store's summary already leaves the dropped kinds out.
  const hostSummary = useShownHostNotificationSummary(counted);
  const cloudMode = useCloudModeContribution(counted);
  const roomUnread = useCountedRoomUnreadCount(counted);
  const cloudSummary = useCloudNotificationsStore((state) => state.summary);
  if (feedMode === "cloud") {
    if (cloudSummary === null) return { kind: "unknown" };
    if (cloudMode.attention > 0) {
      return { kind: "attention", count: cloudMode.attention };
    }
    return cloudMode.unread + roomUnread > 0
      ? { kind: "quietDot" }
      : { kind: "clear" };
  }
  if (feedMode === "upgrade-required") return { kind: "clear" };
  if (hostSummary === null) return { kind: "unknown" };
  if (hostSummary.attention > 0) {
    return { kind: "attention", count: hostSummary.attention };
  }
  return hostSummary.unread + roomUnread > 0
    ? { kind: "quietDot" }
    : { kind: "clear" };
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
  const currentCopyVersion = useCloudNotificationsStore(
    (state) => state.copyVersion,
  );
  const awaitingCopyDelta = useHostNotificationsStore(
    (state) =>
      hostPlaneReadingOf(state, currentCopyVersion) === "awaiting" ||
      Object.values(state.otherOrigins).some(
        (slice) => otherOriginReading(slice, currentCopyVersion) === "awaiting",
      ),
  );
  // In cloud mode the host planes can still add rows the cloud copy cannot
  // hold yet, so a null in either lane - or any origin whose delta for the
  // reported copy has not arrived - makes the unified center partial rather
  // than pretending the other lane is complete truth.
  const summary = feedMode === "cloud" ? cloudSummary : localSummary;
  return {
    hostLabel: hostEntry?.label ?? null,
    isPartial:
      notificationHostId === null ||
      summary === null ||
      (feedMode === "cloud" && (localSummary === null || awaitingCopyDelta)),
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
  const globalMarkAllAsRead = useNotificationsStore(
    (state) => state.markAllAsRead,
  );
  const appLocalMarkAsRead = useAppLocalNotificationsStore(
    (state) => state.markAsRead,
  );
  const appLocalMarkAllAsRead = useAppLocalNotificationsStore(
    (state) => state.markAllAsRead,
  );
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

  // Another origin's rows mutate through that origin's own host, never the
  // notification host: its rows live in that host's store alone. Each write
  // re-projects that host's stream, whose next delta carries the change; the
  // local write below only shows it before then.
  // That host's dots read its own `indicatorState` again once it leaves the
  // fork-only set (`useCloudIndicatorRows`), so each write through it
  // re-asks that cache, as the notification host's writes do, whether or not
  // the local write lands.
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
          if (
            typeof target === "string" ||
            !canMutateCloudEntry(parsed.sourceId, originatingAccountId)
          )
            return;
          const readAt = Date.now();
          const overlayToken = nextCloudEntryReadOverlayToken();
          const cloudStore = useCloudNotificationsStore.getState();
          cloudStore.markReadLocally(target.sourceId, readAt);
          cloudStore.beginEntryReadOverlay({
            entryId: target.sourceId,
            readAt,
            token: overlayToken,
            accountId: originatingAccountId,
            overlayEpoch: cloudStore.overlayEpoch,
          });
          cloudMarkRead.mutate({
            entryId: target.sourceId,
            readAt,
            overlayToken,
            bulkFeed: null,
            byOccurrence: false,
            mutationContext: { originatingAccountId, current: null },
          });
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
          const fallbackEntryIds =
            selectFallbackCloudUnreadEntryIds(cloudState);
          const readAt = Date.now();
          const fallbackContext = captureCloudMutationContext();
          cloudState.markAllReadLocally(readAt);
          const fallBackToEntryMutations = async (): Promise<void> => {
            // An older cloud server cannot atomically include rows it did not
            // render, but it can preserve the released per-entry behavior for
            // every renderable row.
            for (const entryId of fallbackEntryIds) {
              if (!isCurrentCloudMutation(fallbackContext)) return;
              // Re-read per entry: this loop outlives the click by one
              // round-trip per row, which is longer than a demotion takes.
              if (!cloudFeedAuthorizedNow(originatingAccountId)) return;
              if (!canMutateCloudEntry(entryId, originatingAccountId)) continue;
              const overlayToken = nextCloudEntryReadOverlayToken();
              const currentStore = useCloudNotificationsStore.getState();
              currentStore.beginEntryReadOverlay({
                entryId,
                readAt,
                token: overlayToken,
                accountId: originatingAccountId,
                overlayEpoch: currentStore.overlayEpoch,
              });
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
                // persisted on the older relay.
                continue;
              }
            }
          };
          void cloudMarkAllRead
            .mutateAsync({
              observedVersion: cloudVersion,
              readAt,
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
            wholeOrigin: false,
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
      globalMarkAsRead,
      globalMarkAllAsRead,
      appLocalMarkAsRead,
      appLocalMarkAllAsRead,
      globalClearAll,
      appLocalClearAll,
      markHostAllRead,
      clearHostAll,
      markHostRowRead,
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

/** The v1 host store is scoped to the connected host. Preserve that source
 * identity in interactive row projections so approval/interview routing never
 * guesses across hosts. The legacy public formatter remains host-less for
 * native display callers that pass origin separately in their envelope. */
function rowFromHostEntryForOrigin(
  entry: HostNotificationFeedEntry,
  originHostId: string | null,
  feedId: string,
): MergedNotificationRow {
  const presentation = formatHostNotificationPresentation(entry);
  const known = knownPayloadOfHostEntry(entry);
  return {
    feedId,
    source: "host",
    sourceId: entry.id,
    createdAt: entry.updatedAt,
    readAt: entry.readAt,
    title: presentation.title,
    body: presentation.body,
    payload: known === null ? null : navigationPayloadFromKnown(known),
    agentSurface: agentSurfaceOfKnown(known),
    secrets: secretsNotificationDetail(entry.kind, entry.payload),
    requestKind: requestKindOfKnown(known),
    chatSender: chatSenderOfKnown(known),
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
  row: HostNotificationsCloudFeedRowV110,
): MergedNotificationRow {
  const fallback = formatHostNotificationPresentation(row.entry);
  const known = knownPayloadOfHostEntry(row.entry);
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
    payload: known === null ? null : navigationPayloadFromKnown(known),
    agentSurface: agentSurfaceOfKnown(known),
    secrets: secretsNotificationDetail(row.entry.kind, row.entry.payload),
    requestKind: requestKindOfKnown(known),
    chatSender: chatSenderOfKnown(known),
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

/**
 * Second-stage semantic parse, shared by a row's navigation, request kind,
 * surface, sender and filed chat name (the presentation and the secrets
 * detail read the payload on their own): the known payload schemas are the
 * ONLY contract. A payload this build understands, under its matching row
 * kind, maps to a typed navigation target compile-linked to the producer
 * schemas; anything else (a payload from a newer host, a malformed row, or a
 * cross-kind contradiction) renders generically with no deep link, no request
 * kind, no surface and no sender. Degrade, never error.
 */
function knownPayloadOfHostEntry(
  entry: HostNotificationFeedEntry,
): HostNotificationKnownPayload | null {
  return parseKnownHostNotificationPayloadForKind(entry.kind, entry.payload);
}

function requestKindOfKnown(
  known: HostNotificationKnownPayload | null,
): HostNotificationAgentRequestPayload["requestKind"] | null {
  return known?.kind === "agent_request" ? known.requestKind : null;
}

/** The row's sender; a terminal agent's row is not a chat's and has none. */
function chatSenderOfKnown(
  known: HostNotificationKnownPayload | null,
): HostNotificationChatSender | null {
  return known === null || known.kind === "epic"
    ? null
    : parseHostNotificationChatSender(known);
}

/** The chat name a prompt's payload carries, for its Needs you line. */
function promptChatTitleOfKnown(
  known: HostNotificationKnownPayload | null,
): string | null {
  if (known === null) return null;
  if (
    known.kind === "approval" ||
    known.kind === "interview" ||
    known.kind === "agent_request"
  ) {
    return known.chatTitle.length > 0 ? known.chatTitle : null;
  }
  if (
    known.kind === "secret_grant_request" &&
    Object.hasOwn(known, "chatTitle") &&
    typeof known.chatTitle === "string" &&
    known.chatTitle.length > 0
  ) {
    return known.chatTitle;
  }
  return null;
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
  if (isCollabRowPayload(known)) return navigationPayloadForCollabRow(known);
  switch (known.kind) {
    case "chat":
      return navigationPayloadForChatStopped(known);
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
    // A grant request is about a sandbox agent's chat when the host could name
    // one, and about nothing navigable otherwise: the decision is complete on
    // the row itself.
    case "secret_grant_request":
      return navigationPayloadForSecretsRow(known.epicId, known.chatId);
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
  const personReply =
    known.outcome === "errored" ? undefined : known.personReply;
  const includeTranscriptAnchor =
    personReply !== undefined ||
    known.outcome === "errored" ||
    known.backgroundWorkRunning === true;
  const scrollToEnd =
    personReply === undefined &&
    known.outcome === "completed" &&
    known.backgroundWorkRunning !== true;
  return {
    kind: "chat",
    epicId: known.epicId,
    chatId: known.chatId ?? undefined,
    ...(known.hostId === undefined ? {} : { hostId: known.hostId }),
    ...(personReply === undefined
      ? {}
      : { personReply: { blockId: personReply.blockId } }),
    messageId: includeTranscriptAnchor ? known.messageId : undefined,
    eventId: includeTranscriptAnchor ? known.eventId : undefined,
    ...(scrollToEnd ? { scrollToEnd: true as const } : {}),
  };
}

const HOST_PAGE_LIMIT = 50;
