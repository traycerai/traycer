import { knownFeedPayload } from "@/lib/notifications/feed-payload";
import {
  NOTIFICATION_BATCH_REPLACE_KEY,
  NotificationDeliveryReceipts,
  projectNotificationFeedDisplay,
  type NotificationFeedDisplay,
  type NotificationFeedOccurrence,
  type NotificationSenderMark,
} from "@traycer-clients/shared/notifications/feed-delivery";
import { notificationBody } from "@/lib/notifications/reply-body";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { NotificationShow } from "@/hooks/notifications/use-notifications";
import type {
  NotificationFeedSource,
  NotificationForegroundAppLocal,
  NotificationForegroundDisplay,
  NotificationShowOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import { createElement, type ReactNode } from "react";
import { NotificationServiceMark } from "@/components/notifications/notification-service-mark";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { NotificationChatMark } from "@/components/notifications/notification-chat-mark";
import {
  NotificationToastButton,
  NotificationToastTitle,
} from "@/components/notifications/notification-toast-title";
import {
  notificationChatMarkKind,
  notificationChatOf,
  notificationSenderMark,
} from "@/components/notifications/notification-chat";
import { toast, type ExternalToast } from "sonner";
import {
  APP_LOCAL_NOTIFICATION_SEVERITY,
  hostFeedId,
  rowFromAppLocalEntry,
  rowFromCloudFeedRow,
  rowFromHostEntryForOrigin,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import type { AppLocalNotificationEntry } from "@/stores/notifications/app-local-notifications-store";
import type {
  HostNotificationChatSender,
  HostNotificationCloudEntryV218,
  HostNotificationsCloudFeedRowV118,
} from "@traycer/protocol/host/notifications/contracts";
import {
  acceptedNotificationEntity,
  notificationEntityFromHostEntry,
  notificationEntityFromPayload,
  notificationEntityMatchesPresence,
} from "@/lib/notifications/notification-entity";
import { occurrenceKeyForNotification } from "@/lib/notifications/notification-occurrence";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  isDocumentFocused,
  readFocusedHostNotificationPresence,
} from "@/lib/notifications/notification-presence";
import {
  buildNotificationActivationEnvelope,
  parseNotificationActivationPayload,
  type ParsedNotificationActivationPayload,
} from "@/lib/notifications/notification-activation-envelope";
import {
  isConnectorsNotice,
  type NotificationPayload,
} from "@/lib/notifications/payload";
import type { CommentNotice } from "@/lib/notifications/comment-notice";
import { isLiveAnnouncedNotification } from "@/lib/notifications/dropped-notification-kinds";
import {
  notificationChimeEventTypeForSeverities,
  playNotificationChimeSound,
  type NotificationChimeEventType,
} from "@/lib/notifications/notification-chime";
import { readBotAppearance } from "@/lib/task-bots/bot-appearance";
import { useSettingsStore } from "@/stores/settings/settings-store";

export interface NotificationDisplayTarget {
  readonly showNotification: NotificationShow;
  readonly playChime: (eventType: NotificationChimeEventType) => void;
  readonly onToastClick: (row: MergedNotificationRow) => void;
  /**
   * Whether this device lets a kind interrupt (Settings → Alerts). A kind it
   * refuses gets no OS notification request, no toast and no chime; the row
   * itself is untouched, so it still lists in the bell and counts as unread.
   */
  readonly notifies: (eventType: NotificationChimeEventType) => boolean;
}

interface NativeNotificationDisplayOptions {
  readonly deliveryKey: string | null;
  readonly originHostId: string | null;
  readonly foregroundAppLocal: NotificationForegroundAppLocal | null;
}

export interface ScopedHostNotificationId {
  readonly originHostId: string | null;
  readonly id: string;
}

export interface ResolvedRequestToastTarget {
  readonly requestIds: ReadonlyArray<string>;
  /** Globally unique cloud occurrence IDs (`row.entryId`), never `coalesceKey`. */
  readonly cloudEntryIds: ReadonlyArray<string>;
  /** Origin-scoped host wire IDs (`{ originHostId, id }`). */
  readonly hostNotificationIds: ReadonlyArray<ScopedHostNotificationId>;
}

interface RequestNotificationIdentity {
  readonly requestId: string | null;
  readonly cloudEntryId: string | null;
  readonly hostNotificationId: ScopedHostNotificationId | null;
}

interface ActiveRequestToast {
  readonly token: number;
  readonly identity: RequestNotificationIdentity;
}

// A renderer keeps its receipts across stream reconnects and serving-host
// changes. Account + origin identity prevents unrelated feeds colliding.
const feedDisplayReceipts = new NotificationDeliveryReceipts(5_000);
const pendingFeedOccurrences = new Map<string, Promise<void>>();
const pendingRequestOccurrences = new Map<
  string,
  RequestNotificationIdentity
>();
const resolvedRequestIdentities = new NotificationDeliveryReceipts(2_000);
const REQUEST_OPENED_ENTRY_ID_PREFIX = "request.opened:";
let nextRequestToastToken = 0;
/**
 * Tracks which active in-app toast slot (`replaceKey`) currently displays a
 * `request.opened` notification by its request id and wire notification ids.
 * Any later toast reusing the same `replaceKey` (such as `agent.stopped` or a
 * newer request on that chat) overwrites or clears the entry so resolving an
 * older request never dismisses a newer toast.
 */
const activeRequestToastByReplaceKey = new Map<string, ActiveRequestToast>();

export function resetNotificationRequestToastTracking(): void {
  activeRequestToastByReplaceKey.clear();
  pendingRequestOccurrences.clear();
  resolvedRequestIdentities.clear();
}

export function resetNotificationFeedDisplayReceiptsForTests(): void {
  feedDisplayReceipts.clear();
  pendingFeedOccurrences.clear();
  resetNotificationRequestToastTracking();
}

export function isResolvedRequestOpenedEntry(
  entry: HostNotificationCloudEntryV218,
): boolean {
  return entry.kind === "request.opened" && entry.resolvedAt !== null;
}

export function requestOpenedIdOfEntry(
  entry: HostNotificationCloudEntryV218,
): string | null {
  if (entry.kind !== "request.opened") return null;
  const sourceRef = nonEmptyId(entry.sourceRef);
  if (sourceRef !== null) return sourceRef;
  const known = knownFeedPayload(entry);
  return known?.kind === "agent_request" ? nonEmptyId(known.requestId) : null;
}

function nonEmptyId(value: string | null | undefined): string | null {
  return value !== null && value !== undefined && value.length > 0
    ? value
    : null;
}

function scopedHostNotificationKey(entry: ScopedHostNotificationId): string {
  return JSON.stringify([entry.originHostId, entry.id]);
}

function resolvedRequestKey(
  kind: "req" | "cloud" | "host",
  accountId: string | null,
  value: string,
): string {
  return JSON.stringify([kind, accountId, value]);
}

function requestIdentityMatchesTarget(
  identity: RequestNotificationIdentity,
  requestIds: ReadonlySet<string>,
  cloudEntryIds: ReadonlySet<string>,
  hostNotificationKeys: ReadonlySet<string>,
): boolean {
  if (identity.requestId !== null && requestIds.has(identity.requestId)) {
    return true;
  }
  if (
    identity.cloudEntryId !== null &&
    cloudEntryIds.has(identity.cloudEntryId)
  ) {
    return true;
  }
  return (
    identity.hostNotificationId !== null &&
    hostNotificationKeys.has(
      scopedHostNotificationKey(identity.hostNotificationId),
    )
  );
}

function isRequestIdentityResolved(
  identity: RequestNotificationIdentity,
  accountId: string | null,
): boolean {
  if (
    identity.requestId !== null &&
    resolvedRequestIdentities.has(
      resolvedRequestKey("req", accountId, identity.requestId),
    )
  ) {
    return true;
  }
  if (
    identity.cloudEntryId !== null &&
    resolvedRequestIdentities.has(
      resolvedRequestKey("cloud", accountId, identity.cloudEntryId),
    )
  ) {
    return true;
  }
  return (
    identity.hostNotificationId !== null &&
    resolvedRequestIdentities.has(
      resolvedRequestKey(
        "host",
        accountId,
        scopedHostNotificationKey(identity.hostNotificationId),
      ),
    )
  );
}

function buildRequestIdentity(input: {
  readonly requestId: string | null | undefined;
  readonly cloudEntryId: string | null | undefined;
  readonly hostNotificationId: ScopedHostNotificationId | null;
}): RequestNotificationIdentity | null {
  const requestId = nonEmptyId(input.requestId);
  const cloudEntryId = nonEmptyId(input.cloudEntryId);
  const hostId =
    input.hostNotificationId === null
      ? null
      : nonEmptyId(input.hostNotificationId.id);
  const hostNotificationId =
    hostId === null || input.hostNotificationId === null
      ? null
      : { originHostId: input.hostNotificationId.originHostId, id: hostId };
  if (
    requestId === null &&
    cloudEntryId === null &&
    hostNotificationId === null
  ) {
    return null;
  }
  return { requestId, cloudEntryId, hostNotificationId };
}

function requestIdentityFromRow(
  row: MergedNotificationRow,
  fallbackOriginHostId: string | null,
): RequestNotificationIdentity | null {
  if (row.hostKind !== "request.opened") return null;
  if (row.source === "cloud") {
    return buildRequestIdentity({
      requestId: row.sourceRef,
      cloudEntryId: row.sourceId,
      hostNotificationId: null,
    });
  }
  return buildRequestIdentity({
    requestId: row.sourceRef,
    cloudEntryId: null,
    hostNotificationId: {
      originHostId: row.originHostId ?? fallbackOriginHostId,
      id: row.sourceId,
    },
  });
}

function requestIdentityFromHostEntry(
  entry: HostNotificationCloudEntryV218,
  originHostId: string | null,
): RequestNotificationIdentity | null {
  if (entry.kind !== "request.opened") return null;
  return buildRequestIdentity({
    requestId: requestOpenedIdOfEntry(entry),
    cloudEntryId: null,
    hostNotificationId: { originHostId, id: entry.id },
  });
}

function requestIdentityFromCloudRow(
  row: HostNotificationsCloudFeedRowV118,
): RequestNotificationIdentity | null {
  if (row.entry.kind !== "request.opened") return null;
  // Use the unique occurrence id (`row.entryId`), never `row.coalesceKey`
  // which is a shared grouping key across replaced occurrences.
  return buildRequestIdentity({
    requestId: requestOpenedIdOfEntry(row.entry),
    cloudEntryId: row.entryId,
    hostNotificationId: null,
  });
}

export function dismissResolvedRequestNotificationToasts(
  target: ResolvedRequestToastTarget,
): void {
  const requestIds = new Set(
    target.requestIds.filter((value) => value.length > 0),
  );
  const cloudEntryIds = new Set(
    target.cloudEntryIds.filter((value) => value.length > 0),
  );
  const hostNotificationKeys = new Set(
    target.hostNotificationIds
      .filter((entry) => entry.id.length > 0)
      .map(scopedHostNotificationKey),
  );
  if (
    requestIds.size === 0 &&
    cloudEntryIds.size === 0 &&
    hostNotificationKeys.size === 0
  ) {
    return;
  }
  const accountId = currentAccountId();
  for (const requestId of requestIds) {
    resolvedRequestIdentities.record(
      resolvedRequestKey("req", accountId, requestId),
    );
  }
  for (const cloudEntryId of cloudEntryIds) {
    resolvedRequestIdentities.record(
      resolvedRequestKey("cloud", accountId, cloudEntryId),
    );
  }
  for (const hostKey of hostNotificationKeys) {
    resolvedRequestIdentities.record(
      resolvedRequestKey("host", accountId, hostKey),
    );
  }
  for (const [key, identity] of pendingRequestOccurrences) {
    if (
      requestIdentityMatchesTarget(
        identity,
        requestIds,
        cloudEntryIds,
        hostNotificationKeys,
      )
    ) {
      claimFeedOccurrence(key);
    }
  }
  for (const [replaceKey, active] of [...activeRequestToastByReplaceKey]) {
    if (
      !requestIdentityMatchesTarget(
        active.identity,
        requestIds,
        cloudEntryIds,
        hostNotificationKeys,
      )
    ) {
      continue;
    }
    activeRequestToastByReplaceKey.delete(replaceKey);
    toast.dismiss(replaceKey);
  }
}

function recordDisplayedToast(
  replaceKey: string,
  identity: RequestNotificationIdentity | null,
): (() => void) | undefined {
  if (identity === null) {
    activeRequestToastByReplaceKey.delete(replaceKey);
    return undefined;
  }
  const token = ++nextRequestToastToken;
  activeRequestToastByReplaceKey.set(replaceKey, { token, identity });
  return (): void => {
    const active = activeRequestToastByReplaceKey.get(replaceKey);
    if (active?.token === token) {
      activeRequestToastByReplaceKey.delete(replaceKey);
    }
  };
}

function parseRequestOpenedOccurrenceKey(key: string): {
  readonly originHostId: string | null;
  readonly coalesceKey: string;
  readonly requestId: string | null;
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed[0] !== "feed-occurrence-v1") {
    return null;
  }
  const parsedOrigin: unknown = parsed[2];
  const coalesceKey: unknown = parsed[3];
  const sourceRef: unknown = parsed[5];
  if (
    typeof coalesceKey !== "string" ||
    !coalesceKey.startsWith(REQUEST_OPENED_ENTRY_ID_PREFIX)
  ) {
    return null;
  }
  return {
    originHostId: typeof parsedOrigin === "string" ? parsedOrigin : null,
    coalesceKey,
    requestId: typeof sourceRef === "string" ? sourceRef : null,
  };
}

function requestIdentityFromFeedOccurrence(
  occurrence: NotificationFeedOccurrence,
): RequestNotificationIdentity | null {
  const keyParts = parseRequestOpenedOccurrenceKey(occurrence.key);
  if (keyParts === null) return null;
  const envelope =
    occurrence.payload === null
      ? null
      : parseNotificationActivationPayload(occurrence.payload);
  const feed = envelope?.kind === "v1" ? envelope.envelope.feed : null;
  if (feed?.source === "cloud" || occurrence.feedSource === "cloud") {
    // Cloud relays must never treat `coalesceKey` as a unique occurrence id.
    return buildRequestIdentity({
      requestId: keyParts.requestId,
      cloudEntryId: feed?.id ?? null,
      hostNotificationId: null,
    });
  }
  return buildRequestIdentity({
    requestId: keyParts.requestId,
    cloudEntryId: null,
    hostNotificationId: {
      originHostId: occurrence.originHostId ?? keyParts.originHostId,
      id: feed?.id ?? keyParts.coalesceKey,
    },
  });
}

function singleRelayedRequestOpenedIdentity(
  display: NotificationForegroundDisplay,
): RequestNotificationIdentity | null {
  if (display.feedOccurrences?.length !== 1) return null;
  return requestIdentityFromFeedOccurrence(display.feedOccurrences[0]);
}

function feedOccurrenceKey(
  originHostId: string | null,
  coalesceKey: string,
  entry: HostNotificationCloudEntryV218,
): string {
  const payload =
    entry.kind === "agent.stopped" && entry.outcome !== "errored"
      ? knownFeedPayload(entry)
      : null;
  const burstAt =
    payload?.kind === "chat" ? payload.personReply?.burstAt : undefined;
  const occurrenceRef =
    entry.kind === "request.opened"
      ? requestOpenedIdOfEntry(entry)
      : entry.sourceRef;
  return JSON.stringify([
    "feed-occurrence-v1",
    useAuthStore.getState().contextMetadata?.userId ?? null,
    originHostId,
    coalesceKey,
    burstAt ?? entry.updatedAt,
    occurrenceRef,
  ]);
}

function claimFeedOccurrence(key: string): boolean {
  if (feedDisplayReceipts.has(key)) return false;
  feedDisplayReceipts.record(key);
  return true;
}

/**
 * Structured feed relays are authorized by the shell's occurrence ledger.
 * Legacy relays remain a fallback while the receiving feed is unavailable.
 */
export function displayForwardedForegroundNotification(
  display: NotificationForegroundDisplay,
  target: {
    readonly playChime: (eventType: NotificationChimeEventType) => void;
    readonly onToastClick: (payload: unknown) => void;
    readonly notifies: (eventType: NotificationChimeEventType) => boolean;
  },
): void {
  const eligible = eligibleForegroundDisplay(display, target.notifies);
  if (eligible === null) return;
  const parsed =
    eligible.payload === null
      ? null
      : parseNotificationActivationPayload(eligible.payload);
  // An app-local relay names its kind by being one: every app-local row has
  // the same severity, and its payload (null for a host error) says nothing.
  const chimeEventType =
    eligible.foregroundAppLocal !== null
      ? APP_LOCAL_NOTIFICATION_SEVERITY
      : (notificationChimeEventTypeForSeverities(
          eligible.feedOccurrences?.map(
            (occurrence) => occurrence.chimeEventType,
          ) ?? [],
        ) ?? (parsed?.kind === "v1" ? parsed.envelope.chimeEventType : "done"));
  // A feed relay's occurrences were already narrowed to the kinds this device
  // shows; this settles a relay that carries none.
  if (!target.notifies(chimeEventType)) return;
  const actionable = eligible.payload !== null;
  const look = relayedToastLook(eligible, parsed);
  const onOpen = () => target.onToastClick(eligible.payload);
  const title = actionable
    ? createElement(NotificationToastTitle, {
        title: eligible.title,
        body: eligible.body,
        comment: isSingleRelay(eligible) ? envelopeCommentOf(parsed) : null,
        onOpen,
      })
    : eligible.title;
  const clearTrackedToast =
    eligible.replaceKey !== null
      ? recordDisplayedToast(
          eligible.replaceKey,
          singleRelayedRequestOpenedIdentity(eligible),
        )
      : undefined;
  toast(title, {
    description: actionable ? undefined : eligible.body,
    id: eligible.replaceKey ?? undefined,
    icon: look.icon,
    ...toastButton(look, onOpen),
    ...(clearTrackedToast === undefined
      ? {}
      : { onDismiss: clearTrackedToast, onAutoClose: clearTrackedToast }),
  });
  target.playChime(chimeEventType);
}

/**
 * A relayed toast's look, from the route and the sender its envelope carries,
 * for a toast about one notification; plain for a batch.
 */
function relayedToastLook(
  display: NotificationForegroundDisplay,
  parsed: ParsedNotificationActivationPayload | null,
): ToastLook {
  if (!isSingleRelay(display)) return PLAIN_TOAST;
  return toastLook(
    activationRoute(parsed),
    parsed?.kind === "v1" ? parsed.envelope.sender : null,
  );
}

function isSingleRelay(display: NotificationForegroundDisplay): boolean {
  // A relay without occurrences says it is a batch only by its key.
  return display.feedOccurrences === undefined
    ? display.replaceKey !== NOTIFICATION_BATCH_REPLACE_KEY
    : display.feedOccurrences.length === 1;
}

function envelopeCommentOf(
  parsed: ParsedNotificationActivationPayload | null,
): CommentNotice | null {
  return parsed?.kind === "v1" ? (parsed.envelope.comment ?? null) : null;
}

function eligibleForegroundDisplay(
  display: NotificationForegroundDisplay,
  notifies: (eventType: NotificationChimeEventType) => boolean,
): NotificationForegroundDisplay | null {
  const parsed =
    display.payload === null
      ? null
      : parseNotificationActivationPayload(display.payload);
  if (!isFeedRelay(display, parsed)) return display;
  if (display.feedOccurrences === undefined) {
    if (ownFeedIsDelivering(relayedFeedSource(display, parsed))) return null;
    return suppressedByFocusedEntity(parsed) ? null : display;
  }
  const fresh = display.feedOccurrences.filter((occurrence) => {
    if (!feedOccurrenceMatchesAccount(occurrence)) return false;
    if (feedDisplayReceipts.has(occurrence.key)) return false;
    const requestIdentity = requestIdentityFromFeedOccurrence(occurrence);
    if (
      requestIdentity !== null &&
      isRequestIdentityResolved(requestIdentity, occurrence.userId)
    ) {
      claimFeedOccurrence(occurrence.key);
      return false;
    }
    if (feedOccurrenceIsFocused(occurrence)) return false;
    // Claimed before the Notify check, so a kind turned on later never
    // replays an occurrence that arrived while it was off.
    return (
      claimFeedOccurrence(occurrence.key) && notifies(occurrence.chimeEventType)
    );
  });
  const projection = projectNotificationFeedDisplay(fresh);
  return projection === null ? null : { ...display, ...projection };
}

function currentAccountId(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}

function feedOccurrenceMatchesAccount(
  occurrence: NotificationFeedOccurrence,
): boolean {
  return occurrence.userId === currentAccountId();
}

function feedOccurrenceIsFocused(
  occurrence: NotificationFeedOccurrence,
): boolean {
  if (occurrence.epicId === null) return false;
  const focused = readFocusedHostNotificationPresence();
  return (
    focused !== null &&
    notificationOriginMatchesFocus(
      occurrence.originHostId,
      focused.originHostId,
    ) &&
    notificationEntityMatchesPresence(
      {
        epicId: occurrence.epicId,
        ...(occurrence.chatId === null ? {} : { chatId: occurrence.chatId }),
      },
      focused.entity,
    )
  );
}

/**
 * Whether a relayed display is a feed row, which every window receives on its
 * own subscription.
 *
 * Only app-local displays are excluded, and they are identified POSITIVELY -
 * by `foregroundAppLocal`, which their path always sets, or by an app-local
 * envelope. Everything else counts as a feed row, deliberately including a
 * display whose activation payload is `null`: the row's payload parse degrades
 * an unrecognized payload (a newer host's shape, a cross-kind row) to null
 * while the row's durable `epicId`/`chatId` stay authoritative. Treating
 * those as unattributable would hand precisely the rows the entity gate
 * cannot inspect straight past it - and the receiving window's own feed
 * copy, which IS gated on the durable columns, would be the one suppressed.
 */
function isFeedRelay(
  display: NotificationForegroundDisplay,
  parsed: ParsedNotificationActivationPayload | null,
): boolean {
  if (display.foregroundAppLocal !== null) return false;
  if (display.feedSource !== null) return display.feedSource !== "app-local";
  if (parsed === null) return true;
  return !(parsed.kind === "v1" && parsed.envelope.feed.source === "app-local");
}

/**
 * The feed that produced a relayed display. The display's own `feedSource`
 * field is authoritative: it is stamped from the row at send time and
 * survives payload degradation, which the activation envelope does not - a
 * row whose payload degraded to null ships a null envelope, and deriving
 * provenance from it would erase "cloud" exactly on the rows the coverage
 * check below must not hand to the local feed. The envelope is kept as a
 * fallback for a display minted without the field.
 */
function relayedFeedSource(
  display: NotificationForegroundDisplay,
  parsed: ParsedNotificationActivationPayload | null,
): NotificationFeedSource | null {
  if (display.feedSource !== null) return display.feedSource;
  return parsed?.kind === "v1" ? parsed.envelope.feed.source : null;
}

/**
 * Whether this window's own feed subscription can reproduce the relayed row -
 * meaning ignoring the relay loses nothing, because the row is already
 * arriving here directly.
 *
 * A stream can go terminal without the window noticing, and then the relay is
 * the only copy of the row this window will ever see - dropping it as
 * "redundant" would make a broken feed silently swallow notifications too.
 *
 * Reproducibility is directional across the two feeds. The cloud feed carries
 * every host row (each host replicates up), so a delivering cloud feed covers
 * host-source and unattributable relays too. The v1 local feed carries only
 * THIS machine's rows, so it never covers a cloud-source relay: windows can
 * transiently disagree on feed mode (capability negotiation is per-window),
 * and a cloud arrival relayed from a cloud-mode window can name a remote
 * host's occurrence the local feed will never emit - and once this window
 * upgrades, that occurrence lands inside its silent baseline snapshot.
 */
function ownFeedIsDelivering(source: NotificationFeedSource | null): boolean {
  const cloud = useCloudNotificationsStore.getState();
  if (cloud.connectionState === "connected" && cloud.hasSnapshot) return true;
  if (source === "cloud") return false;
  const host = useHostNotificationsStore.getState();
  // Transport `open` is not usability: the host stream reports open before its
  // first snapshot lands, and a baseline snapshot never calls the channel
  // emission. Relays dropped in that window would be the only copy of an
  // occurrence this renderer had. `summary` is the host analogue of the cloud
  // `hasSnapshot` flag - applied with each snapshot and nulled again whenever
  // the transport leaves `open`, so it cannot go stale across a reconnect.
  return host.connectionStatus === "open" && host.summary !== null;
}

export function displayNotificationRows(
  rows: ReadonlyArray<MergedNotificationRow>,
  target: NotificationDisplayTarget,
  originHostId: string | null,
): void {
  displayFeedRows(rows, target, originHostId, feedRowsDeliveryKey(rows));
}

function displayFeedRows(
  rows: ReadonlyArray<MergedNotificationRow>,
  target: NotificationDisplayTarget,
  originHostId: string | null,
  deliveryKey: string | null,
): void {
  void displayNotificationRowsAwaitNative(rows, target, {
    deliveryKey,
    originHostId,
    foregroundAppLocal: null,
  }).catch(() => {
    // The feed remains authoritative; a failed native toast is non-critical.
  });
}

/** Generic display callers retain their source-specific delivery identity.
 * Host/cloud entry points instead supply source-independent occurrence keys. */
function feedRowsDeliveryKey(
  rows: ReadonlyArray<MergedNotificationRow>,
): string | null {
  if (rows.length === 0) return null;
  return JSON.stringify(rows.map(occurrenceKeyForNotification));
}

async function displayNotificationRowsAwaitNative(
  rows: ReadonlyArray<MergedNotificationRow>,
  target: NotificationDisplayTarget,
  options: NativeNotificationDisplayOptions,
): Promise<void> {
  // An app-local row of a kind this device refuses still goes to the shell,
  // marked inbox-only: another Traycer window in front learns of it only
  // through that relay, and Notify off must not take it out of that window's
  // bell. It shows nothing here and the shell raises nothing for it.
  const inboxOnly = options.foregroundAppLocal?.inboxOnly === true;
  const accountId = currentAccountId();
  const shown = inboxOnly
    ? rows
    : rows.filter((row) => {
        if (!target.notifies(chimeEventTypeForRows([row]))) return false;
        const identity = requestIdentityFromRow(row, options.originHostId);
        return (
          identity === null || !isRequestIdentityResolved(identity, accountId)
        );
      });
  if (shown.length === 0) return;
  const content = buildNotificationToastContent(shown);
  const nativePayload =
    content.payload === null
      ? null
      : buildNotificationActivationEnvelope({
          route: content.payload,
          feed: { source: content.row.source, id: content.row.sourceId },
          chimeEventType: content.chimeEventType,
          originHostId: options.originHostId,
          sender: toastChatSender(content),
          comment: toastComment(content),
        });
  let nativeDisplay: Promise<NotificationShowOutcome>;
  try {
    nativeDisplay = target.showNotification({
      title: content.title,
      body: content.body,
      payload: nativePayload,
      replaceKey: content.replaceKey,
      deliveryKey: options.deliveryKey,
      // Provenance for the receive-side relay gates, independent of the
      // activation payload: the payload degrades to null for unrecognized
      // rows, and a batch's rows share one source (batches only come from
      // the v1 host emission).
      feedSource: content.row.source,
      foregroundAppLocal: options.foregroundAppLocal,
      senderMark: toastSenderMark(content),
    });
  } catch (error) {
    if (!inboxOnly) {
      renderNotificationToast(
        content,
        target,
        "focused",
        requestIdentityFromRow(content.row, options.originHostId),
      );
    }
    throw error;
  }
  if (inboxOnly) {
    // Awaited so a failed relay rejects and the caller retries it later.
    await nativeDisplay;
    return;
  }
  const renderChimed = renderNotificationToast(
    content,
    target,
    "focused",
    requestIdentityFromRow(content.row, options.originHostId),
  );
  const outcome = await nativeDisplay;
  // `undeliverable`: the platform cannot present notifications and no window
  // was focused, so nothing was shown or relayed and the burnt delivery key
  // makes it unretryable - this window (the ledger's single winner; every
  // other window heard `duplicate`) owns the only audible cue there will be.
  // The single-voice guard is the RECORDED fact that the render-time chime
  // ran, never a second focus read: focus can flip while the outcome is
  // pending, and a re-read would double-chime on focused-then-blurred and
  // stay silent on blurred-then-focused.
  if (outcome === "undeliverable" && !renderChimed) {
    target.playChime(content.chimeEventType);
  }
}

/** The sender a toast about one chat carries; a batch names no one chat. */
function toastChatSender(
  content: NotificationToastContent,
): HostNotificationChatSender | null {
  return content.single ? (content.row.chatSender ?? null) : null;
}

/** The comment a toast is about; a batch is about no one comment. */
function toastComment(content: NotificationToastContent): CommentNotice | null {
  return content.single ? (content.row.comment ?? null) : null;
}

/**
 * The mark a system notification about one chat is drawn with, decided as
 * the toast's icon is; `null` for a batch, a notification about no chat and
 * a chat neither its live record nor its row's sender gives a mark.
 */
function toastSenderMark(
  content: NotificationToastContent,
): NotificationSenderMark | null {
  if (!content.single) return null;
  const chat = notificationChatOf(content.payload, toastChatSender(content));
  const mark = chat === null ? null : notificationSenderMark(chat);
  if (chat === null || mark?.kind !== "bot") return mark;
  const { epicId } = chat;
  return { ...mark, appearance: readBotAppearance(epicId, mark.appearance) };
}

/**
 * A toast's icon for a notification about one chat whose mark is known: the
 * bot's mascot, the thread mark or the worker mark; for one about a connector,
 * its service's mark. `undefined` keeps the toast as it was, with no icon: a
 * chat neither its live record nor its row's sender gives a mark, and a
 * notification about anything else.
 */
function toastIcon(
  payload: NotificationPayload | null,
  sender: HostNotificationChatSender | null,
): ReactNode {
  if (payload?.kind === "connectorsPage") {
    return createElement(NotificationServiceMark, { payload, fallback: null });
  }
  const chat = notificationChatOf(payload, sender);
  if (chat === null || notificationChatMarkKind(chat) === null) {
    return undefined;
  }
  return createElement(NotificationChatMark, {
    chat,
    className: "size-4",
    badge: null,
    fallback: null,
  });
}

interface ToastLook {
  readonly icon: ReactNode;
  /** What a press opens, said on a button of its own. */
  readonly button: string | null;
}

/** A batch, which is about no one thing. */
const PLAIN_TOAST: ToastLook = { icon: undefined, button: null };

/** The toast's own button, below its mark and words. */
function toastButton(look: ToastLook, onOpen: () => void): ExternalToast {
  if (look.button === null) return {};
  return {
    action: createElement(NotificationToastButton, {
      label: look.button,
      onOpen,
    }),
    classNames: { toast: "flex-wrap" },
  };
}

/** How a toast about one notification leads, and what it offers to press. */
function toastLook(
  payload: NotificationPayload | null,
  sender: HostNotificationChatSender | null,
): ToastLook {
  if (payload?.kind === "connectors") {
    const icon = createElement(ConnectorMarkImage, {
      id: payload.catalogueId,
      className: "size-4",
      fallback: null,
    });
    return { icon, button: "Connect" };
  }
  const told = payload?.kind === "chat" && payload.told !== undefined;
  return {
    icon: toastIcon(payload, sender),
    button: told ? "Open" : null,
  };
}

/** Renders the in-app toast and returns whether the focus-gated chime ran. */
function renderNotificationToast(
  content: NotificationToastContent,
  target: NotificationDisplayTarget,
  chime: "focused" | "always" | "never",
  requestIdentity: RequestNotificationIdentity | null,
): boolean {
  const isActionable = content.row.payload !== null;
  const look = content.single
    ? toastLook(content.payload, toastChatSender(content))
    : PLAIN_TOAST;
  const onOpen = () => target.onToastClick(content.row);
  const toastTitle = isActionable
    ? createElement(NotificationToastTitle, {
        title: content.title,
        body: content.body,
        comment: toastComment(content),
        onOpen,
      })
    : content.title;
  const clearTrackedToast = recordDisplayedToast(
    content.replaceKey,
    content.single ? requestIdentity : null,
  );
  toast(toastTitle, {
    description: isActionable ? undefined : content.body,
    id: content.replaceKey,
    icon: look.icon,
    ...toastButton(look, onOpen),
    ...(clearTrackedToast === undefined
      ? {}
      : { onDismiss: clearTrackedToast, onAutoClose: clearTrackedToast }),
  });
  // Only the CHIME is focus-gated, never the toast. The main process treats a
  // focused sender as already-delivered and relays nothing back to it, so a
  // renderer that skipped its own toast on an independent focus read would
  // leave the arrival with no surface at all whenever focus landed between
  // the two checks - and the burnt delivery key makes that unretryable.
  // Rendering unconditionally keeps delivery a single decision (the main
  // process picks banner or relay) and leaves the renderer only this one,
  // which is never the sole delivery: an unseen toast is harmless, while a
  // chime from a window nobody is looking at is not.
  if (chime === "never" || (chime === "focused" && !isDocumentFocused())) {
    return false;
  }
  target.playChime(content.chimeEventType);
  return true;
}

/**
 * Whether a FALLBACK relay - one this window is rendering because its own
 * feed is not delivering - is addressed to the entity currently in focus.
 * Reached only on that path; when our feed is live the relay is ignored
 * outright. A payload that names no entity (degraded or unparseable) cannot
 * be gated and therefore renders: on a broken feed, a redundant toast beats
 * silence.
 */
function suppressedByFocusedEntity(
  parsed: ParsedNotificationActivationPayload | null,
): boolean {
  if (parsed === null) return false;
  const route = activationRoute(parsed);
  if (route === null) return false;
  const entity = notificationEntityFromPayload(route);
  if (entity === null) return false;
  const focused = readFocusedHostNotificationPresence();
  return (
    focused !== null &&
    notificationOriginMatchesFocus(
      activationOriginHostId(parsed),
      focused.originHostId,
    ) &&
    notificationEntityMatchesPresence(entity, focused.entity)
  );
}

function activationOriginHostId(
  parsed: ParsedNotificationActivationPayload,
): string | null {
  return parsed.kind === "v1" ? parsed.envelope.originHostId : null;
}

function notificationOriginMatchesFocus(
  originHostId: string | null,
  focusedOriginHostId: string | null,
): boolean {
  return (
    focusedOriginHostId === null ||
    (originHostId !== null && originHostId === focusedOriginHostId)
  );
}

function activationRoute(
  parsed: ParsedNotificationActivationPayload | null,
): NotificationPayload | null {
  if (parsed === null) return null;
  switch (parsed.kind) {
    case "v1":
      return parsed.envelope.route;
    case "legacy":
      return parsed.payload;
    case "taskLink":
    case "chatLink":
    case "connectorLink":
    case "unknown":
      return null;
  }
}

/** Keep host batching while sharing occurrence receipts with cloud arrivals. */
export async function displayHostChannelEmission(
  entries: ReadonlyArray<HostNotificationCloudEntryV218>,
  target: NotificationDisplayTarget,
  originHostId: string | null,
): Promise<void> {
  const focused = readFocusedHostNotificationPresence();
  const userId = currentAccountId();
  const rows: MergedNotificationRow[] = [];
  const kept: {
    readonly key: string;
    readonly entry: HostNotificationCloudEntryV218;
    readonly requestIdentity: RequestNotificationIdentity | null;
  }[] = [];
  for (const entry of entries) {
    if (!isLiveAnnouncedNotification(entry, null)) continue;
    const key = feedOccurrenceKey(originHostId, entry.id, entry);
    const requestIdentity = requestIdentityFromHostEntry(entry, originHostId);
    if (
      feedDisplayReceipts.has(key) ||
      entry.readAt !== null ||
      isResolvedRequestOpenedEntry(entry)
    ) {
      continue;
    }
    if (
      requestIdentity !== null &&
      isRequestIdentityResolved(requestIdentity, userId)
    ) {
      claimFeedOccurrence(key);
      continue;
    }
    const entity = notificationEntityFromHostEntry(entry);
    if (
      focused !== null &&
      notificationOriginMatchesFocus(originHostId, focused.originHostId) &&
      entity !== null &&
      notificationEntityMatchesPresence(entity, focused.entity)
    ) {
      continue;
    }
    const row = rowFromHostEntryForOrigin(
      entry,
      originHostId,
      hostFeedId(entry.id),
    );
    if (settledAsRefused(row, key, target)) continue;
    rows.push(row);
    kept.push({ key, entry, requestIdentity });
  }
  await displayFeedOccurrences(
    rows,
    rows.map((row, index) =>
      feedOccurrenceDisplay({
        row,
        key: kept[index].key,
        userId,
        feedSource: "host",
        entry: kept[index].entry,
      }),
    ),
    kept.map((item) => item.requestIdentity),
    target,
  );
}

/**
 * Whether this device refuses the row's kind, settling the occurrence if so.
 * Decided on arrival, before anything waits: a batch waits on a concurrent
 * copy's delivery, and a kind turned on during that wait must not replay an
 * occurrence that arrived while it was off. `displayFeedOccurrences`
 * asks again after the wait, for a kind turned off during it.
 */
function settledAsRefused(
  row: MergedNotificationRow,
  key: string,
  target: NotificationDisplayTarget,
): boolean {
  if (target.notifies(chimeEventTypeForRows([row]))) return false;
  claimFeedOccurrence(key);
  return true;
}

/** Cloud copies use the origin's semantic key, never their replica row id. */
export async function displayCloudSnapshotArrivals(
  entries: ReadonlyArray<HostNotificationsCloudFeedRowV118>,
  target: NotificationDisplayTarget,
): Promise<void> {
  const focused = readFocusedHostNotificationPresence();
  const userId = currentAccountId();
  const deliveries: Promise<void>[] = [];
  for (const entry of entries) {
    // An arrival is a row the cloud store already KEPT, so the read policy has
    // run; what is left to decide is whether this kind announces itself.
    if (!isLiveAnnouncedNotification(entry.entry, entry.entryId)) continue;
    const key = feedOccurrenceKey(
      entry.originHostId,
      entry.coalesceKey,
      entry.entry,
    );
    const requestIdentity = requestIdentityFromCloudRow(entry);
    if (
      feedDisplayReceipts.has(key) ||
      entry.entry.readAt !== null ||
      isResolvedRequestOpenedEntry(entry.entry)
    ) {
      continue;
    }
    if (
      requestIdentity !== null &&
      isRequestIdentityResolved(requestIdentity, userId)
    ) {
      claimFeedOccurrence(key);
      continue;
    }
    const entity = acceptedNotificationEntity(entry.entry);
    if (
      focused !== null &&
      notificationOriginMatchesFocus(
        entry.originHostId,
        focused.originHostId,
      ) &&
      entity !== null &&
      notificationEntityMatchesPresence(entity, focused.entity)
    ) {
      continue;
    }
    const row = rowFromCloudFeedRow(entry);
    if (settledAsRefused(row, key, target)) continue;
    deliveries.push(
      displayFeedOccurrences(
        [row],
        [
          feedOccurrenceDisplay({
            row,
            key,
            userId,
            feedSource: "cloud",
            entry: entry.entry,
          }),
        ],
        [requestIdentity],
        target,
      ),
    );
  }
  await Promise.all(deliveries);
}

function feedOccurrenceDisplay({
  row,
  key,
  userId,
  feedSource,
  entry,
}: {
  readonly row: MergedNotificationRow;
  readonly key: string;
  readonly userId: string | null;
  readonly feedSource: "host" | "cloud";
  readonly entry: HostNotificationCloudEntryV218;
}): NotificationFeedOccurrence {
  const content = buildNotificationToastContent([row]);
  const { originHostId } = row;
  return {
    key,
    userId,
    chimeEventType: content.chimeEventType,
    title: content.title,
    body: content.body,
    replaceKey: content.replaceKey,
    payload:
      content.payload === null
        ? null
        : buildNotificationActivationEnvelope({
            route: content.payload,
            feed: { source: row.source, id: row.sourceId },
            chimeEventType: content.chimeEventType,
            originHostId,
            sender: toastChatSender(content),
            comment: toastComment(content),
          }),
    feedSource,
    originHostId,
    epicId: entry.epicId,
    chatId: entry.chatId,
    senderMark: toastSenderMark(content),
  };
}

function requestIdentityMapForOccurrences(
  occurrences: ReadonlyArray<NotificationFeedOccurrence>,
  requestIdentities: ReadonlyArray<RequestNotificationIdentity | null>,
): ReadonlyMap<string, RequestNotificationIdentity> {
  const byKey = new Map<string, RequestNotificationIdentity>();
  for (const [index, occurrence] of occurrences.entries()) {
    const identity = requestIdentities[index];
    if (identity !== null && !byKey.has(occurrence.key)) {
      byKey.set(occurrence.key, identity);
    }
  }
  return byKey;
}

function isOccurrenceRequestResolved(
  occurrence: NotificationFeedOccurrence,
  requestIdentityByKey: ReadonlyMap<string, RequestNotificationIdentity>,
): boolean {
  const requestIdentity =
    requestIdentityByKey.get(occurrence.key) ??
    requestIdentityFromFeedOccurrence(occurrence);
  return (
    requestIdentity !== null &&
    isRequestIdentityResolved(requestIdentity, occurrence.userId)
  );
}

function selectReadyFeedOccurrences(
  occurrences: ReadonlyArray<NotificationFeedOccurrence>,
  requestIdentityByKey: ReadonlyMap<string, RequestNotificationIdentity>,
  target: NotificationDisplayTarget,
): NotificationFeedOccurrence[] {
  const seen = new Set<string>();
  return occurrences.filter((occurrence) => {
    if (
      feedDisplayReceipts.has(occurrence.key) ||
      !feedOccurrenceMatchesAccount(occurrence) ||
      seen.has(occurrence.key) ||
      feedOccurrenceIsFocused(occurrence)
    ) {
      return false;
    }
    if (isOccurrenceRequestResolved(occurrence, requestIdentityByKey)) {
      claimFeedOccurrence(occurrence.key);
      return false;
    }
    seen.add(occurrence.key);
    if (target.notifies(occurrence.chimeEventType)) return true;
    // Settled without reaching the shell. The receipt is taken like a shown
    // occurrence's, so turning the kind on later never replays this one, and
    // a host or cloud copy still in flight finds it taken.
    claimFeedOccurrence(occurrence.key);
    return false;
  });
}

function claimAcceptedFeedKeys(
  accepted: ReadonlyArray<NotificationFeedOccurrence>,
  requestIdentityByKey: ReadonlyMap<string, RequestNotificationIdentity>,
): Set<string> {
  return new Set(
    accepted
      .filter((occurrence) => {
        if (!feedOccurrenceMatchesAccount(occurrence)) return false;
        if (feedOccurrenceIsFocused(occurrence)) return false;
        if (isOccurrenceRequestResolved(occurrence, requestIdentityByKey)) {
          claimFeedOccurrence(occurrence.key);
          return false;
        }
        return claimFeedOccurrence(occurrence.key);
      })
      .map((occurrence) => occurrence.key),
  );
}

function pendingDeliveriesForOccurrences(
  occurrences: ReadonlyArray<NotificationFeedOccurrence>,
): Promise<void>[] {
  const pending: Promise<void>[] = [];
  for (const occurrence of occurrences) {
    const delivery = pendingFeedOccurrences.get(occurrence.key);
    if (delivery !== undefined) {
      pending.push(delivery);
    }
  }
  return pending;
}

function reservePendingFeedOccurrences(
  ready: ReadonlyArray<NotificationFeedOccurrence>,
  requestIdentityByKey: ReadonlyMap<string, RequestNotificationIdentity>,
): () => void {
  let release = (): void => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const occurrence of ready) {
    pendingFeedOccurrences.set(occurrence.key, pending);
    const requestIdentity = requestIdentityByKey.get(occurrence.key);
    if (requestIdentity !== undefined) {
      pendingRequestOccurrences.set(occurrence.key, requestIdentity);
    }
  }
  return (): void => {
    for (const occurrence of ready) {
      pendingFeedOccurrences.delete(occurrence.key);
      pendingRequestOccurrences.delete(occurrence.key);
    }
    release();
  };
}

function collectFreshFeedEntries(
  rows: ReadonlyArray<MergedNotificationRow>,
  occurrences: ReadonlyArray<NotificationFeedOccurrence>,
  requestIdentities: ReadonlyArray<RequestNotificationIdentity | null>,
  freshKeys: Set<string>,
): ReadonlyArray<{
  readonly row: MergedNotificationRow;
  readonly requestIdentity: RequestNotificationIdentity | null;
}> {
  const freshEntries: {
    readonly row: MergedNotificationRow;
    readonly requestIdentity: RequestNotificationIdentity | null;
  }[] = [];
  for (const [index, row] of rows.entries()) {
    if (freshKeys.delete(occurrences[index].key)) {
      freshEntries.push({
        row,
        requestIdentity: requestIdentities[index],
      });
    }
  }
  return freshEntries;
}

function chimeForFeedOutcome(
  result: NotificationShowOutcome | "local-fallback",
): "always" | "focused" | "never" {
  const outcome = typeof result === "string" ? result : result.outcome;
  if (outcome === "undeliverable") return "always";
  return typeof result === "string" ? "focused" : "never";
}

async function displayFeedOccurrences(
  rows: ReadonlyArray<MergedNotificationRow>,
  occurrences: ReadonlyArray<NotificationFeedOccurrence>,
  requestIdentities: ReadonlyArray<RequestNotificationIdentity | null>,
  target: NotificationDisplayTarget,
): Promise<void> {
  // Keep the empty-pending check and reservation synchronous: yielding before
  // reserving would let same-turn host and cloud copies both observe an empty
  // pending map and submit the same occurrence twice.
  for (;;) {
    const pending = pendingDeliveriesForOccurrences(occurrences);
    if (pending.length === 0) break;
    await Promise.all(pending);
  }
  const requestIdentityByKey = requestIdentityMapForOccurrences(
    occurrences,
    requestIdentities,
  );
  const ready = selectReadyFeedOccurrences(
    occurrences,
    requestIdentityByKey,
    target,
  );
  const display = projectNotificationFeedDisplay(ready);
  if (display === null) return;
  const releasePending = reservePendingFeedOccurrences(
    ready,
    requestIdentityByKey,
  );
  try {
    const result = await submitFeedDisplay(
      display,
      requestIdentityByKey,
      target,
    );
    if (result === "duplicate") return;
    const accepted =
      typeof result === "string"
        ? ready
        : (result.display?.feedOccurrences ?? []);
    const freshKeys = claimAcceptedFeedKeys(accepted, requestIdentityByKey);
    const freshEntries = collectFreshFeedEntries(
      rows,
      occurrences,
      requestIdentities,
      freshKeys,
    );
    if (freshEntries.length === 0) return;
    renderNotificationToast(
      buildNotificationToastContent(freshEntries.map((entry) => entry.row)),
      target,
      chimeForFeedOutcome(result),
      freshEntries.length === 1 ? freshEntries[0].requestIdentity : null,
    );
  } finally {
    releasePending();
  }
}

async function submitFeedDisplay(
  display: NotificationFeedDisplay,
  requestIdentityByKey: ReadonlyMap<string, RequestNotificationIdentity>,
  target: NotificationDisplayTarget,
): Promise<NotificationShowOutcome | "local-fallback"> {
  try {
    return await target.showNotification({
      ...display,
      foregroundAppLocal: null,
      // Each occurrence carries its own.
      senderMark: null,
    });
  } catch {
    // A host-only or remote-only arrival may never have another feed copy.
    // Retry once, fencing account/focus/resolution changes during the failure.
    const retry = projectNotificationFeedDisplay(
      display.feedOccurrences.filter((occurrence) => {
        if (
          !feedOccurrenceMatchesAccount(occurrence) ||
          feedDisplayReceipts.has(occurrence.key) ||
          feedOccurrenceIsFocused(occurrence)
        ) {
          return false;
        }
        const requestIdentity =
          requestIdentityByKey.get(occurrence.key) ??
          requestIdentityFromFeedOccurrence(occurrence);
        return (
          requestIdentity === null ||
          !isRequestIdentityResolved(requestIdentity, occurrence.userId)
        );
      }),
    );
    if (retry === null) return "duplicate";
    try {
      return await target.showNotification({
        ...retry,
        foregroundAppLocal: null,
        senderMark: null,
      });
    } catch {
      // No shell-elected winner: only a focused renderer may sound its local
      // fallback, otherwise several failing windows would all chime.
      return "local-fallback";
    }
  }
}

/**
 * `inboxOnly` is the caller's decision, made once per version: the row's kind
 * does not interrupt on this device, so it is sent only for a focused sibling
 * window's bell, with nothing shown or sounded here.
 */
export function displayAppLocalNotification(
  entry: AppLocalNotificationEntry,
  target: NotificationDisplayTarget,
  delivery: {
    readonly deliveryKey: string;
    readonly userId: string;
    readonly inboxOnly: boolean;
  },
): Promise<void> {
  return displayNotificationRowsAwaitNative(
    [rowFromAppLocalEntry(entry)],
    target,
    {
      deliveryKey: delivery.deliveryKey,
      originHostId: entry.originHostId ?? null,
      foregroundAppLocal: {
        userId: delivery.userId,
        entry,
        inboxOnly: delivery.inboxOnly,
      },
    },
  );
}

export function playNotificationChime(
  eventType: NotificationChimeEventType,
): void {
  playNotificationChimeSound(
    useSettingsStore.getState().notificationChimeSounds[eventType],
  );
}

interface NotificationToastContent {
  readonly title: string;
  readonly body: string;
  readonly row: MergedNotificationRow;
  readonly payload: NotificationPayload | null;
  /** One notification, not a batch that names several. */
  readonly single: boolean;
  readonly replaceKey: string;
  readonly chimeEventType: NotificationChimeEventType;
}

function chimeEventTypeForRows(
  rows: ReadonlyArray<MergedNotificationRow>,
): NotificationChimeEventType {
  return (
    notificationChimeEventTypeForSeverities(rows.map((row) => row.severity)) ??
    "done"
  );
}

function buildNotificationToastContent(
  rows: ReadonlyArray<MergedNotificationRow>,
): NotificationToastContent {
  const first = rows[0];
  const chimeEventType = chimeEventTypeForRows(rows);
  if (rows.length === 1) {
    return {
      title: first.title,
      body: notificationBody(first, useAgentActivityStore.getState().byHost),
      row: first,
      payload: first.payload,
      single: true,
      replaceKey: notificationReplaceKey(first),
      chimeEventType,
    };
  }
  return {
    title: "Traycer",
    body: `${rows.length} new notifications`,
    row: first,
    payload: first.payload,
    single: false,
    replaceKey: NOTIFICATION_BATCH_REPLACE_KEY,
    chimeEventType,
  };
}

export function notificationReplaceKey(row: MergedNotificationRow): string {
  if (row.source === "app-local") return row.sourceId;
  return hostEntityReplaceKey(row.payload) ?? `host:id:${row.sourceId}`;
}

function hostEntityReplaceKey(
  payload: MergedNotificationRow["payload"],
): string | null {
  if (payload === null || isConnectorsNotice(payload)) return null;

  switch (payload.kind) {
    case "approval":
    case "chat":
      return chatOrEpicReplaceKey(payload.chatId, payload.epicId);
    case "interview":
      return chatReplaceKey(payload.epicId, payload.chatId);
    // Per-draft: two drafts in one chat are two separate decisions.
    case "feedbackDraft":
      return `host:feedback-draft:${payload.blockId}`;
    case "artifact":
    case "epic":
    case "terminal":
      return epicReplaceKey(payload.epicId);
    // Per-session, not per-epic: two parked sessions are two separate people-
    // needed steps, and collapsing them would hide one behind the other.
    case "browserSession":
      return `host:browser-session:${payload.sessionId}`;
    // Falls through to the per-row id key. Coalescing by entity is right for
    // repeated activity ON one chat or epic; two finished commands are two
    // separate results, and replacing the first toast with the second would
    // hide a failure behind a later success.
    case "hostSurface":
    case "sandboxSetup":
    case "session":
      return null;
    // One queue per environment: a newer count replaces the older row.
    case "a2aReviewQueue":
      return `host:a2a-review-queue:${payload.environmentId}`;
    case "taskMoveRequest":
      return `host:task-move-request:${payload.moveId}`;
  }
}

function chatOrEpicReplaceKey(
  chatId: string | undefined,
  epicId: string | undefined,
): string | null {
  if (chatId !== undefined) return chatReplaceKey(epicId, chatId);
  return epicReplaceKey(epicId);
}

// The task is part of a chat's key: two tasks can each hold a chat with the
// same id, and one's notice must not replace the other's. A JSON pair, so no
// character in either id can make two pairs collide.
function chatReplaceKey(epicId: string | undefined, chatId: string): string {
  return `host:chat:${JSON.stringify([epicId ?? null, chatId])}`;
}

function epicReplaceKey(epicId: string | undefined): string | null {
  return epicId === undefined ? null : `host:epic:${epicId}`;
}
