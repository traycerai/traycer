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
import { NotificationChatMark } from "@/components/notifications/notification-chat-mark";
import {
  notificationChatMarkKind,
  notificationChatOf,
  notificationSenderMark,
} from "@/components/notifications/notification-chat";
import { toast } from "sonner";
import {
  APP_LOCAL_NOTIFICATION_SEVERITY,
  rowFromAppLocalEntry,
  rowFromCloudFeedRow,
  rowFromHostEntry,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import type { AppLocalNotificationEntry } from "@/stores/notifications/app-local-notifications-store";
import type {
  HostNotificationChatSender,
  HostNotificationCloudEntryV212,
  HostNotificationsCloudFeedRowV112,
} from "@traycer/protocol/host/notifications/contracts";
import {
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
import type { NotificationPayload } from "@/lib/notifications/payload";
import { isLiveAnnouncedNotification } from "@/lib/notifications/dropped-notification-kinds";
import {
  notificationChimeEventTypeForSeverities,
  playNotificationChimeSound,
  type NotificationChimeEventType,
} from "@/lib/notifications/notification-chime";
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

// A renderer keeps its receipts across stream reconnects and serving-host
// changes. Account + origin identity prevents unrelated feeds colliding.
const feedDisplayReceipts = new NotificationDeliveryReceipts(5_000);
const pendingFeedOccurrences = new Map<string, Promise<void>>();
const REQUEST_OPENED_ENTRY_ID_PREFIX = "request.opened:";
/**
 * Tracks which active in-app toast slot (`replaceKey`) currently displays a
 * `request.opened` notification by its `requestId`. Any later toast reusing
 * the same `replaceKey` (such as `agent.stopped` or a newer request on that
 * chat) overwrites or clears the entry so resolving an older request never
 * dismisses a newer toast.
 */
const activeRequestToastByReplaceKey = new Map<string, string>();

export function resetNotificationFeedDisplayReceiptsForTests(): void {
  feedDisplayReceipts.clear();
  pendingFeedOccurrences.clear();
  activeRequestToastByReplaceKey.clear();
}

export function requestIdFromNotificationEntryId(
  entryId: string,
): string | null {
  if (!entryId.startsWith(REQUEST_OPENED_ENTRY_ID_PREFIX)) return null;
  const requestId = entryId.slice(REQUEST_OPENED_ENTRY_ID_PREFIX.length);
  return requestId.length > 0 ? requestId : null;
}

export function resolvedRequestOpenedId(
  entry: HostNotificationCloudEntryV212,
): string | null {
  if (
    entry.kind !== "request.opened" ||
    entry.resolvedAt === null ||
    entry.sourceRef === null
  ) {
    return null;
  }
  return entry.sourceRef;
}

export function dismissResolvedRequestNotificationToasts(
  requestIds: ReadonlyArray<string>,
): void {
  if (requestIds.length === 0 || activeRequestToastByReplaceKey.size === 0) {
    return;
  }
  const resolved = new Set(requestIds);
  for (const [replaceKey, requestId] of [...activeRequestToastByReplaceKey]) {
    if (!resolved.has(requestId)) continue;
    activeRequestToastByReplaceKey.delete(replaceKey);
    toast.dismiss(replaceKey);
  }
}

function recordDisplayedToast(
  replaceKey: string,
  requestId: string | null,
): void {
  if (requestId !== null) {
    activeRequestToastByReplaceKey.set(replaceKey, requestId);
    return;
  }
  activeRequestToastByReplaceKey.delete(replaceKey);
}

function requestIdFromFeedOccurrenceKey(key: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed[0] !== "feed-occurrence-v1") {
    return null;
  }
  const coalesceKey: unknown = parsed[3];
  const sourceRef: unknown = parsed[5];
  if (
    typeof coalesceKey !== "string" ||
    !coalesceKey.startsWith(REQUEST_OPENED_ENTRY_ID_PREFIX) ||
    typeof sourceRef !== "string" ||
    sourceRef.length === 0
  ) {
    return null;
  }
  return sourceRef;
}

function singleRelayedRequestOpenedId(
  display: NotificationForegroundDisplay,
): string | null {
  if (display.feedOccurrences?.length !== 1) return null;
  return requestIdFromFeedOccurrenceKey(display.feedOccurrences[0].key);
}

function feedOccurrenceKey(
  originHostId: string | null,
  coalesceKey: string,
  entry: HostNotificationCloudEntryV212,
): string {
  const payload =
    entry.kind === "agent.stopped" && entry.outcome !== "errored"
      ? knownFeedPayload(entry)
      : null;
  const burstAt =
    payload?.kind === "chat" ? payload.personReply?.burstAt : undefined;
  return JSON.stringify([
    "feed-occurrence-v1",
    useAuthStore.getState().contextMetadata?.userId ?? null,
    originHostId,
    coalesceKey,
    burstAt ?? entry.updatedAt,
    entry.sourceRef,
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
  const title = actionable
    ? createElement(
        "button",
        {
          type: "button",
          "aria-label": `${eligible.title} ${eligible.body}`,
          "data-notification-toast-action": "",
          className: "min-w-0 text-left",
          onClick: () => target.onToastClick(eligible.payload),
        },
        createElement(
          "span",
          { className: "block font-medium leading-normal" },
          eligible.title,
        ),
        createElement(
          "span",
          {
            className:
              "mt-0.5 block text-sm leading-snug text-muted-foreground",
          },
          eligible.body,
        ),
      )
    : eligible.title;
  if (eligible.replaceKey !== null) {
    recordDisplayedToast(
      eligible.replaceKey,
      singleRelayedRequestOpenedId(eligible),
    );
  }
  toast(title, {
    description: actionable ? undefined : eligible.body,
    id: eligible.replaceKey ?? undefined,
    icon: relayedToastIcon(eligible, parsed),
  });
  target.playChime(chimeEventType);
}

/**
 * A relayed toast's icon: its chat's mark, from the route and the sender its
 * envelope carries, for a toast about one notification; none for a batch.
 */
function relayedToastIcon(
  display: NotificationForegroundDisplay,
  parsed: ParsedNotificationActivationPayload | null,
): ReactNode {
  // A relay without occurrences says it is a batch only by its key.
  const single =
    display.feedOccurrences === undefined
      ? display.replaceKey !== NOTIFICATION_BATCH_REPLACE_KEY
      : display.feedOccurrences.length === 1;
  if (!single) return undefined;
  return chatToastIcon(
    activationRoute(parsed),
    parsed?.kind === "v1" ? parsed.envelope.sender : null,
  );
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
  const shown = inboxOnly
    ? rows
    : rows.filter((row) => target.notifies(chimeEventTypeForRows([row])));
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
    if (!inboxOnly) renderNotificationToast(content, target, "focused");
    throw error;
  }
  if (inboxOnly) {
    // Awaited so a failed relay rejects and the caller retries it later.
    await nativeDisplay;
    return;
  }
  const renderChimed = renderNotificationToast(content, target, "focused");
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
  return chat === null ? null : notificationSenderMark(chat);
}

/**
 * A toast's icon for a notification about one chat whose mark is known: the
 * bot's mascot, the thread mark or the worker mark. `undefined` keeps the
 * toast as it was, with no icon: a chat neither its live record nor its
 * row's sender gives a mark, and a notification about anything else.
 */
function chatToastIcon(
  payload: NotificationPayload | null,
  sender: HostNotificationChatSender | null,
): ReactNode {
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

/** Renders the in-app toast and returns whether the focus-gated chime ran. */
function renderNotificationToast(
  content: NotificationToastContent,
  target: NotificationDisplayTarget,
  chime: "focused" | "always" | "never",
): boolean {
  const isActionable = content.row.payload !== null;
  const toastTitle = isActionable
    ? createElement(
        "button",
        {
          type: "button",
          "aria-label": `${content.title} ${content.body}`,
          "data-notification-toast-action": "",
          className: "min-w-0 text-left",
          onClick: () => target.onToastClick(content.row),
        },
        createElement(
          "span",
          { className: "block font-medium leading-normal" },
          content.title,
        ),
        createElement(
          "span",
          {
            className:
              "mt-0.5 block text-sm leading-snug text-muted-foreground",
          },
          content.body,
        ),
      )
    : content.title;
  recordDisplayedToast(
    content.replaceKey,
    content.single && content.row.hostKind === "request.opened"
      ? content.row.sourceRef
      : null,
  );
  toast(toastTitle, {
    description: isActionable ? undefined : content.body,
    id: content.replaceKey,
    icon: content.single
      ? chatToastIcon(content.payload, toastChatSender(content))
      : undefined,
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
    case "unknown":
      return null;
  }
}

/** Keep host batching while sharing occurrence receipts with cloud arrivals. */
export async function displayHostChannelEmission(
  entries: ReadonlyArray<HostNotificationCloudEntryV212>,
  target: NotificationDisplayTarget,
  originHostId: string | null,
): Promise<void> {
  const focused = readFocusedHostNotificationPresence();
  const rows: MergedNotificationRow[] = [];
  const kept: {
    readonly key: string;
    readonly entry: HostNotificationCloudEntryV212;
  }[] = [];
  for (const entry of entries) {
    if (!isLiveAnnouncedNotification(entry, null)) continue;
    const key = feedOccurrenceKey(originHostId, entry.id, entry);
    if (
      feedDisplayReceipts.has(key) ||
      entry.readAt !== null ||
      resolvedRequestOpenedId(entry) !== null
    ) {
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
    const row = rowFromHostEntry(entry);
    if (settledAsRefused(row, key, target)) continue;
    rows.push(row);
    kept.push({ key, entry });
  }
  const userId = currentAccountId();
  await displayFeedOccurrences(
    rows,
    rows.map((row, index) =>
      feedOccurrenceDisplay({
        row,
        key: kept[index].key,
        userId,
        originHostId,
        feedSource: "host",
        entry: kept[index].entry,
      }),
    ),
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
  entries: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
  target: NotificationDisplayTarget,
): Promise<void> {
  const focused = readFocusedHostNotificationPresence();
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
    if (
      feedDisplayReceipts.has(key) ||
      entry.entry.readAt !== null ||
      resolvedRequestOpenedId(entry.entry) !== null
    ) {
      continue;
    }
    const entity = notificationEntityFromHostEntry(entry.entry);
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
            userId: currentAccountId(),
            originHostId: entry.originHostId,
            feedSource: "cloud",
            entry: entry.entry,
          }),
        ],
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
  originHostId,
  feedSource,
  entry,
}: {
  readonly row: MergedNotificationRow;
  readonly key: string;
  readonly userId: string | null;
  readonly originHostId: string | null;
  readonly feedSource: "host" | "cloud";
  readonly entry: HostNotificationCloudEntryV212;
}): NotificationFeedOccurrence {
  const content = buildNotificationToastContent([row]);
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
          }),
    feedSource,
    originHostId,
    epicId: entry.epicId,
    chatId: entry.chatId,
    senderMark: toastSenderMark(content),
  };
}

async function displayFeedOccurrences(
  rows: ReadonlyArray<MergedNotificationRow>,
  occurrences: ReadonlyArray<NotificationFeedOccurrence>,
  target: NotificationDisplayTarget,
): Promise<void> {
  // Keep a concurrent copy available to retry if the first submission fails.
  // Waiting also prevents host/cloud races from claiming the same local toast.
  for (;;) {
    const pending = occurrences.flatMap((occurrence) => {
      const delivery = pendingFeedOccurrences.get(occurrence.key);
      return delivery === undefined ? [] : [delivery];
    });
    if (pending.length === 0) break;
    await Promise.all(pending);
  }
  const seen = new Set<string>();
  const ready = occurrences.filter((occurrence) => {
    if (
      feedDisplayReceipts.has(occurrence.key) ||
      !feedOccurrenceMatchesAccount(occurrence) ||
      seen.has(occurrence.key) ||
      feedOccurrenceIsFocused(occurrence)
    ) {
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
  const display = projectNotificationFeedDisplay(ready);
  if (display === null) return;
  let release = (): void => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const occurrence of ready) {
    pendingFeedOccurrences.set(occurrence.key, pending);
  }
  try {
    const result = await submitFeedDisplay(display, target);
    if (result === "duplicate") return;
    const accepted =
      typeof result === "string"
        ? ready
        : (result.display?.feedOccurrences ?? []);
    const freshKeys = new Set(
      accepted
        .filter(
          (occurrence) =>
            feedOccurrenceMatchesAccount(occurrence) &&
            !feedOccurrenceIsFocused(occurrence) &&
            claimFeedOccurrence(occurrence.key),
        )
        .map((occurrence) => occurrence.key),
    );
    const freshRows = rows.filter((_row, index) =>
      freshKeys.delete(occurrences[index].key),
    );
    if (freshRows.length === 0) return;
    const outcome = typeof result === "string" ? result : result.outcome;
    // A native banner owns its sound. Only an unsupported platform grants
    // this caller the fallback chime; foreground delivery uses the relay.
    let chime: "always" | "focused" | "never" =
      typeof result === "string" ? "focused" : "never";
    if (outcome === "undeliverable") chime = "always";
    renderNotificationToast(
      buildNotificationToastContent(freshRows),
      target,
      chime,
    );
  } finally {
    for (const occurrence of ready) {
      pendingFeedOccurrences.delete(occurrence.key);
    }
    release();
  }
}

async function submitFeedDisplay(
  display: NotificationFeedDisplay,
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
    // Retry once, fencing account/focus changes during the failed request.
    const retry = projectNotificationFeedDisplay(
      display.feedOccurrences.filter(
        (occurrence) =>
          feedOccurrenceMatchesAccount(occurrence) &&
          !feedDisplayReceipts.has(occurrence.key) &&
          !feedOccurrenceIsFocused(occurrence),
      ),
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
  if (payload === null) return null;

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
    case "session":
      return null;
    // One queue per environment: a newer count replaces the older row.
    case "a2aReviewQueue":
      return `host:a2a-review-queue:${payload.environmentId}`;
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
