import {
  NotificationDeliveryReceipts,
  projectNotificationFeedDisplay,
} from "@traycer-clients/shared/notifications/feed-delivery";
import type {
  DesktopNotificationFeedOccurrence,
  DesktopNotificationShowOutcome,
  DesktopNotificationLegacyShowOutcome,
  DesktopNotificationForegroundDisplay,
} from "../ipc-contracts/notification-types";
import { BrowserWindow, Notification, type NativeImage } from "electron";
import { log } from "./app/logger";
import { notificationPicture } from "./notification-picture/notification-picture";

const MAX_REPLACEABLE_NOTIFICATIONS = 100;
const MAX_DELIVERED_NOTIFICATION_KEYS = 5_000;
const replaceableNotifications = new Map<string, Notification>();
const deliveredNotificationKeys = new Set<string>();
const feedDeliveryReceipts = new NotificationDeliveryReceipts(
  MAX_DELIVERED_NOTIFICATION_KEYS,
);

export interface NativeNotificationOptions {
  readonly title: string;
  readonly body: string;
  /** The sender's picture beside the text, or `null` for none. */
  readonly icon: NativeImage | null;
  readonly replaceKey: string | null;
  readonly deliveryKey: string | null;
  /**
   * The caller's device does not let this kind interrupt: relay it to a
   * focused window, whose inbox would otherwise miss it, and with no window
   * focused show nothing. Never an OS notification.
   */
  readonly inboxOnly: boolean;
  readonly onClick: (() => void) | null;
  readonly onForegroundSuppressed: (() => void) | null;
}

/**
 * Shows a native notification when every Traycer window is unfocused. A
 * replacement key groups notifications that describe the same entity: a newer
 * notification closes and re-alerts over the prior one instead of leaving a
 * stack in the OS notification center.
 *
 * The returned outcome names the delivery decision so the calling renderer
 * can tell "someone is presenting this" from "nothing was and nothing will".
 * The delivery-key ledger makes `undeliverable` a single-winner outcome: the
 * first window to report an occurrence on an unsupported platform hears it,
 * every later window hears `duplicate` - which is what lets exactly one
 * renderer own the fallback cue without re-creating the per-window fan-out.
 */
export function showNativeNotification(
  options: NativeNotificationOptions,
): DesktopNotificationLegacyShowOutcome {
  if (
    options.deliveryKey !== null &&
    deliveredNotificationKeys.has(options.deliveryKey)
  ) {
    return "duplicate";
  }
  if (
    BrowserWindow.getAllWindows().some(
      (window) => !window.isDestroyed() && window.isFocused(),
    )
  ) {
    closeReplacement(options.replaceKey);
    options.onForegroundSuppressed?.();
    // Foreground suppression is an intentional delivery outcome. Remember an
    // exact key so another renderer cannot replay the same event after focus
    // changes; the suppression callback relays it to the foreground renderer.
    rememberDeliveredNotificationKey(options.deliveryKey);
    return "presented";
  }
  if (options.inboxOnly) {
    // Nothing to present and nobody in front to relay to: the decision is
    // made, so the key is spent like a presented one and no other window
    // raises the banner this one was told not to.
    rememberDeliveredNotificationKey(options.deliveryKey);
    return "presented";
  }
  if (!Notification.isSupported()) {
    log.warn("[notifications] not supported on this platform");
    rememberDeliveredNotificationKey(options.deliveryKey);
    return "undeliverable";
  }

  const notification = new Notification({
    title: options.title,
    body: options.body,
    icon: options.icon ?? undefined,
  });
  const replaceKey = options.replaceKey;

  if (replaceKey !== null) {
    const priorNotification = replaceableNotifications.get(replaceKey);
    if (priorNotification !== undefined) {
      priorNotification.close();
    }
    evictReplaceableNotifications();
    replaceableNotifications.set(replaceKey, notification);
    notification.on("close", () => {
      deleteReplacementIfCurrent(replaceKey, notification);
    });
    notification.on("click", () => {
      deleteReplacementIfCurrent(replaceKey, notification);
    });
  }

  if (options.onClick !== null) {
    notification.on("click", options.onClick);
  }
  notification.show();
  rememberDeliveredNotificationKey(options.deliveryKey);
  return "presented";
}

/** Deduplicate individual occurrences before projecting native batch content. */
export function showNativeFeedNotification(
  occurrences: ReadonlyArray<DesktopNotificationFeedOccurrence>,
  onClick: (payload: unknown) => void,
  onForegroundSuppressed: (
    display: DesktopNotificationForegroundDisplay,
  ) => void,
): DesktopNotificationShowOutcome {
  const seen = new Set<string>();
  const fresh = occurrences.filter((occurrence) => {
    if (feedDeliveryReceipts.has(occurrence.key) || seen.has(occurrence.key)) {
      return false;
    }
    seen.add(occurrence.key);
    return true;
  });
  const display = projectNotificationFeedDisplay(fresh);
  if (display === null) return "duplicate";
  let relayed = false;
  // A batch speaks for several chats, so it shows no one chat's picture.
  const senderMark = fresh.length === 1 ? fresh[0].senderMark : null;
  const outcome = showNativeNotification({
    title: display.title,
    body: display.body,
    icon: senderMark === null ? null : notificationPicture(senderMark),
    replaceKey: display.replaceKey,
    // Per-occurrence receipts above own deduplication. A batch key cannot
    // reconcile the same rows arriving separately or in different batches.
    deliveryKey: null,
    // Every window reads the feed itself, so a kind it refuses never needs a
    // relay; renderers send only the kinds that interrupt.
    inboxOnly: false,
    onClick: () => onClick(display.payload),
    onForegroundSuppressed: () => {
      onForegroundSuppressed({ ...display, foregroundAppLocal: null });
      relayed = true;
    },
  });
  // A throwing relay/show has not delivered anything and remains retryable.
  for (const occurrence of fresh) feedDeliveryReceipts.record(occurrence.key);
  if (outcome === "duplicate") return outcome;
  return { kind: "feed", outcome, display: relayed ? null : display };
}

function closeReplacement(replaceKey: string | null): void {
  if (replaceKey === null) return;
  const priorNotification = replaceableNotifications.get(replaceKey);
  if (priorNotification === undefined) return;
  replaceableNotifications.delete(replaceKey);
  priorNotification.close();
}

function rememberDeliveredNotificationKey(deliveryKey: string | null): void {
  if (deliveryKey === null || deliveredNotificationKeys.has(deliveryKey)) {
    return;
  }
  while (deliveredNotificationKeys.size >= MAX_DELIVERED_NOTIFICATION_KEYS) {
    const oldest = deliveredNotificationKeys.values().next();
    if (oldest.done) return;
    deliveredNotificationKeys.delete(oldest.value);
  }
  deliveredNotificationKeys.add(deliveryKey);
}

/**
 * Bounds bookkeeping for platforms that do not report notification closes.
 * It deliberately does not dismiss native notifications; once capacity is
 * reached, a later same-key notification may stack rather than replace the
 * oldest forgotten entry.
 */
function evictReplaceableNotifications(): void {
  while (replaceableNotifications.size >= MAX_REPLACEABLE_NOTIFICATIONS) {
    const oldest = replaceableNotifications.entries().next();
    if (oldest.done) return;
    const [replaceKey, notification] = oldest.value;
    if (replaceableNotifications.get(replaceKey) !== notification) continue;
    replaceableNotifications.delete(replaceKey);
  }
}

function deleteReplacementIfCurrent(
  replaceKey: string,
  notification: Notification,
): void {
  if (replaceableNotifications.get(replaceKey) === notification) {
    replaceableNotifications.delete(replaceKey);
  }
}

/**
 * Shows a plain title/body notification whose only interaction is a body click.
 * Used where there is no command to route - the click handler runs directly
 * (e.g. bring the app forward).
 */
export function showSimpleNotification(
  title: string,
  body: string,
  onClick: () => void,
): void {
  showNativeNotification({
    title,
    body,
    icon: null,
    replaceKey: null,
    deliveryKey: null,
    inboxOnly: false,
    onClick,
    onForegroundSuppressed: null,
  });
}

/**
 * Logs cold-start notification activations (clicks/buttons/replies that
 * launched the app from background). The static `Notification.handleActivation`
 * hook ships in the Electron typedefs ahead of the runtime in some 42.x
 * point releases - guard the call so the absence is a no-op log rather
 * than an unhandled rejection at app startup. Without a `toastXml`
 * integration to embed routing metadata in the Windows activation string,
 * the handler currently only logs; future work can decode
 * `details.arguments` to route commands.
 */
export function installNotificationActivationHandler(): void {
  if (typeof Notification.handleActivation !== "function") {
    log.info(
      "[notifications] handleActivation not available in this Electron build",
    );
    return;
  }
  Notification.handleActivation((details) => {
    log.info("[notifications] cold-start activation", {
      type: details.type,
      actionIndex: details.actionIndex,
      hasReply: details.reply !== undefined,
    });
  });
}
