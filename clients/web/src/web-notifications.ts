import alertIconUrl from "@traycer-clients/gui-app/src/assets/soundtrack/traycer-icon.png";
import { isRecord } from "@traycer-clients/shared/auth/refresh-request";
import {
  readWebSessionRecord,
  subscribeWebSession,
} from "@traycer-clients/shared/auth/web-session/slot";
import {
  projectNotificationFeedDisplay,
  type NotificationFeedOccurrence,
  type NotificationSenderMark,
} from "@traycer-clients/shared/notifications/feed-delivery";
import { shownAlertsKey } from "@traycer-clients/shared/notifications/shown-alerts";
import type {
  BrowserPermissionState,
  IBrowserPermissionHost,
  INotificationHost,
  NotificationFeedSource,
  NotificationForegroundAppLocal,
  NotificationForegroundDisplay,
  NotificationShowOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import {
  addHandler,
  type Disposable,
} from "@traycer-clients/shared/platform/uri-callback";

/** One decision at a time across every tab of this address. */
const DECISION_LOCK = "traycer-alerts";
/** Held by the tab with focus. The browser frees it when that tab goes. */
const IN_FRONT_LOCK = "traycer-in-front";
const HAND_OVER_CHANNEL = "traycer-alerts";
const HAND_OVER_WAIT_MS = 500;
/** An offer is taken in time only when its answer can still be heard. */
const TAKE_WITHIN_MS = HAND_OVER_WAIT_MS / 2;
const MAX_SHOWN_KEYS = 500;

/** A tab offers a notice to the tab in front, which says that it took it. */
type HandOverMessage =
  | {
      readonly kind: "offer";
      readonly id: string;
      readonly userId: string;
      readonly display: NotificationForegroundDisplay;
      /** From here on the tab that offered it shows it itself. */
      readonly until: number;
    }
  | { readonly kind: "took"; readonly id: string };

type Decision = "presented" | "handed-over" | "undeliverable" | "dropped";

interface AlertRequest {
  readonly userId: string;
  readonly display: NotificationForegroundDisplay;
  /** This tab went away or its person changed since `show` was called. */
  readonly isStale: () => boolean;
}

/**
 * The browser's side of the app's alerts, with the desktop main process's
 * rules (`desktop/src/electron-main/notifications.ts`). Tabs have no such
 * process, so they share a list of what was shown, a lock and a channel. Where
 * a browser lacks one of those, each tab decides for itself: an alert shown
 * twice is better than none.
 */
export class WebNotifications implements INotificationHost {
  readonly systemSettings = null;
  readonly browserPermission: IBrowserPermissionHost;
  private readonly clickHandlers = new Set<(payload: unknown) => void>();
  private readonly foregroundHandlers = new Set<
    (display: NotificationForegroundDisplay) => void
  >();
  private readonly permissionHandlers = new Set<() => void>();
  /** This tab's alerts on screen, with the key a newer one replaces them by. */
  private readonly openAlerts = new Map<Notification, string | null>();
  private readonly offers = new Map<string, (taken: boolean) => void>();
  private readonly channel: BroadcastChannel | null;
  private userId = signedInUserId();
  /** Goes up when the notices still being decided must be forgotten. */
  private era = 0;
  private stopBeingInFront: (() => void) | null = null;

  constructor() {
    this.browserPermission = {
      get: async () => permissionNow(),
      request: requestPermission,
      onChange: (handler) => addHandler(this.permissionHandlers, handler),
    };
    this.channel = openChannel((message) => this.hear(message));
    this.followPermission();
    this.followFocus();
    subscribeWebSession(() => {
      const userId = signedInUserId();
      if (userId === this.userId) return;
      this.userId = userId;
      this.forgetAlerts();
    });
    window.addEventListener("pagehide", () => this.forgetAlerts());
  }

  async show(
    title: string,
    body: string,
    payload: unknown,
    replaceKey: string | null,
    deliveryKey: string | null,
    feedSource: NotificationFeedSource | null,
    foregroundAppLocal: NotificationForegroundAppLocal | null,
    feedOccurrences: ReadonlyArray<NotificationFeedOccurrence> | null,
    senderMark: NotificationSenderMark | null,
  ): Promise<NotificationShowOutcome> {
    // A page has no picture file of a chat's mark to give the browser.
    void senderMark;
    const userId = signedInUserId();
    if (userId === null) return "duplicate";
    const era = this.era;
    const isStale = (): boolean =>
      this.era !== era || signedInUserId() !== userId;

    return underDecisionLock(async () => {
      if (isStale()) return "duplicate";
      if (feedOccurrences !== null) {
        return this.showFeed(feedOccurrences, userId, isStale);
      }
      const keys = deliveryKey === null ? [] : [deliveryKey];
      if (keys.some((key) => readShownKeys(userId).includes(key))) {
        return "duplicate";
      }
      if (foregroundAppLocal !== null && foregroundAppLocal.userId !== userId) {
        return "duplicate";
      }
      const decision = await this.decide({
        userId,
        isStale,
        display: {
          title,
          body,
          payload,
          replaceKey,
          deliveryKey,
          feedSource,
          foregroundAppLocal,
        },
      });
      if (decision === "dropped") return "duplicate";
      await rememberShownKeys(userId, keys);
      return decision === "undeliverable" ? "undeliverable" : "presented";
    });
  }

  onClick(handler: (payload: unknown) => void): Disposable {
    return addHandler(this.clickHandlers, handler);
  }

  onForegroundDisplay(
    handler: (display: NotificationForegroundDisplay) => void,
  ): Disposable {
    return addHandler(this.foregroundHandlers, handler);
  }

  private async showFeed(
    occurrences: ReadonlyArray<NotificationFeedOccurrence>,
    userId: string,
    isStale: () => boolean,
  ): Promise<NotificationShowOutcome> {
    const seen = new Set(readShownKeys(userId));
    const fresh = occurrences.filter((occurrence) => {
      if (occurrence.userId !== null && occurrence.userId !== userId) {
        return false;
      }
      if (seen.has(occurrence.key)) return false;
      seen.add(occurrence.key);
      return true;
    });
    const display = projectNotificationFeedDisplay(fresh);
    if (display === null) return "duplicate";
    const decision = await this.decide({
      userId,
      isStale,
      display: { ...display, foregroundAppLocal: null },
    });
    if (decision === "dropped") return "duplicate";
    await rememberShownKeys(
      userId,
      fresh.map((occurrence) => occurrence.key),
    );
    return {
      kind: "feed",
      outcome: decision === "undeliverable" ? "undeliverable" : "presented",
      display: decision === "handed-over" ? null : display,
    };
  }

  /** Throws only when nothing was shown, so the caller can try again. */
  private async decide(request: AlertRequest): Promise<Decision> {
    const { display, userId, isStale } = request;
    const taken = !document.hasFocus() && (await this.offer(userId, display));
    if (isStale()) return "dropped";
    if (taken) {
      this.closeReplaced(display.replaceKey);
      return "handed-over";
    }
    if (document.hasFocus()) {
      this.closeReplaced(display.replaceKey);
      // The app draws a plain notice by itself. A feed's it leaves to this
      // decision, so it comes back the way another tab's would, with its sound.
      if (display.feedOccurrences === undefined) return "presented";
      if (!this.displayHere(display)) {
        throw new Error("No part of the app draws notices in this tab");
      }
      return "handed-over";
    }
    if (display.foregroundAppLocal?.inboxOnly === true) return "presented";
    if (permissionNow() !== "granted") return "undeliverable";
    return this.raise(request) ? "presented" : "undeliverable";
  }

  /** `false` where the browser refuses the alert after all. */
  private raise({ display, userId }: AlertRequest): boolean {
    const { replaceKey } = display;
    // `renotify` is not in TypeScript's own list yet. Browsers throw for one
    // without a tag.
    const options: NotificationOptions & { readonly renotify: boolean } = {
      body: display.body,
      icon: alertIconUrl,
      tag: replaceKey ?? undefined,
      renotify: replaceKey !== null,
    };
    let alert: Notification;
    try {
      alert = new Notification(display.title, options);
    } catch {
      return false;
    }
    // The shared tag already took the older alert off the screen. Closing that
    // one by hand could close this one, which goes by the same tag.
    for (const [older, key] of [...this.openAlerts]) {
      if (replaceKey !== null && key === replaceKey) {
        this.openAlerts.delete(older);
      }
    }
    this.openAlerts.set(alert, replaceKey);
    alert.onclose = () => {
      this.openAlerts.delete(alert);
    };
    alert.onclick = () => {
      this.closeAlert(alert);
      if (signedInUserId() !== userId) return;
      window.focus();
      for (const handler of [...this.clickHandlers]) handler(display.payload);
    };
    return true;
  }

  private closeAlert(alert: Notification): void {
    this.openAlerts.delete(alert);
    alert.close();
  }

  private closeReplaced(replaceKey: string | null): void {
    if (replaceKey === null) return;
    for (const [alert, key] of [...this.openAlerts]) {
      if (key === replaceKey) this.closeAlert(alert);
    }
  }

  private closeAllAlerts(): void {
    for (const alert of [...this.openAlerts.keys()]) this.closeAlert(alert);
  }

  /** Nobody would hear a click on them any more. */
  private forgetAlerts(): void {
    this.era += 1;
    this.closeAllAlerts();
  }

  private displayHere(display: NotificationForegroundDisplay): boolean {
    for (const handler of [...this.foregroundHandlers]) handler(display);
    return this.foregroundHandlers.size > 0;
  }

  /**
   * Whether the tab in front took `display`. It can be closing, or belong to
   * another person by now, so only its own answer counts.
   */
  private async offer(
    userId: string,
    display: NotificationForegroundDisplay,
  ): Promise<boolean> {
    if (this.channel === null || !(await isATabInFront())) return false;
    const id = crypto.randomUUID();
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.offers.set(id, resolve);
    const timer = setTimeout(() => resolve(false), HAND_OVER_WAIT_MS);
    try {
      const message: HandOverMessage = {
        kind: "offer",
        id,
        userId,
        display,
        until: Date.now() + TAKE_WITHIN_MS,
      };
      this.channel.postMessage(message);
      return await promise;
    } catch {
      // A payload the channel cannot copy. The person gets the alert instead.
      return false;
    } finally {
      clearTimeout(timer);
      this.offers.delete(id);
    }
  }

  private hear(message: HandOverMessage): void {
    if (message.kind === "took") {
      this.offers.get(message.id)?.(true);
      return;
    }
    if (Date.now() > message.until) return;
    if (!document.hasFocus() || signedInUserId() !== message.userId) return;
    if (!this.displayHere(message.display)) return;
    const answer: HandOverMessage = { kind: "took", id: message.id };
    this.channel?.postMessage(answer);
  }

  private followPermission(): void {
    const changed = (): void => {
      if (permissionNow() !== "granted") this.closeAllAlerts();
      for (const handler of [...this.permissionHandlers]) handler();
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") changed();
    });
    void watchPermission(changed);
  }

  /** Several windows can overlap for a moment, so the lock is shared. */
  private followFocus(): void {
    const locks = webLocks();
    if (locks === null) return;
    const update = (): void => {
      // `blur` also fires when the person clicks into a frame in this page.
      if (!document.hasFocus()) {
        this.stopBeingInFront?.();
        this.stopBeingInFront = null;
        return;
      }
      if (this.stopBeingInFront !== null) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      this.stopBeingInFront = resolve;
      locks
        .request(IN_FRONT_LOCK, { mode: "shared" }, () => promise)
        .catch(() => undefined);
    };
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    update();
  }
}

/** Read each time: another tab can sign out or switch at any moment. */
function signedInUserId(): string | null {
  try {
    return readWebSessionRecord().session?.user.id ?? null;
  } catch {
    return null;
  }
}

function webLocks(): LockManager | null {
  const browser: { readonly locks?: LockManager } = navigator;
  return browser.locks ?? null;
}

/** Runs `decide` alone among the tabs, or directly where there is no lock. */
async function underDecisionLock<T>(decide: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  if (locks === null) return decide();
  let started = false;
  try {
    return await locks.request(DECISION_LOCK, () => {
      started = true;
      return decide();
    });
  } catch (error) {
    if (started) throw error;
    return decide();
  }
}

async function isATabInFront(): Promise<boolean> {
  try {
    const held = (await webLocks()?.query())?.held ?? [];
    return held.some((lock) => lock.name === IN_FRONT_LOCK);
  } catch {
    return false;
  }
}

function openChannel(
  hear: (message: HandOverMessage) => void,
): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    const channel = new BroadcastChannel(HAND_OVER_CHANNEL);
    channel.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (isHandOverMessage(event.data)) hear(event.data);
    });
    return channel;
  } catch {
    return null;
  }
}

/** Only this app's own tabs post here, but a tab can run an older build. */
function isHandOverMessage(value: unknown): value is HandOverMessage {
  if (!isRecord(value) || typeof value.id !== "string") return false;
  if (value.kind === "took") return true;
  return (
    value.kind === "offer" &&
    typeof value.userId === "string" &&
    typeof value.until === "number" &&
    isRecord(value.display) &&
    typeof value.display.title === "string" &&
    typeof value.display.body === "string"
  );
}

function permissionNow(): BrowserPermissionState {
  try {
    // Chrome on Android has the function and refuses every call to it.
    if (
      typeof Notification === "undefined" ||
      /android/i.test(navigator.userAgent)
    ) {
      return "unsupported";
    }
    const { permission } = Notification;
    return permission === "default" ? "prompt" : permission;
  } catch {
    return "unsupported";
  }
}

async function requestPermission(): Promise<BrowserPermissionState> {
  try {
    await Notification.requestPermission();
    return permissionNow();
  } catch {
    return "unsupported";
  }
}

async function watchPermission(changed: () => void): Promise<void> {
  try {
    const status = await navigator.permissions.query({ name: "notifications" });
    status.addEventListener("change", changed);
  } catch {
    // This browser does not say. The page becoming visible has it read again.
  }
}

/** Oldest first. An entry that cannot be read counts as empty. */
function readShownKeys(userId: string): readonly string[] {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(shownAlertsKey(userId)) ?? "[]",
    );
    return Array.isArray(stored)
      ? stored.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

/**
 * How long a tab keeps the lock after its write while another waits for it. A
 * browser carries a tab's storage writes to the other tabs on another road than
 * its Web Locks, and a tab that does not see the list yet shows an alert twice.
 * ponytail: a margin, not a proof; number the writes as the sign-in slot does if
 * a second alert is ever seen.
 */
const WRITE_ARRIVES_MS = 50;

async function waitForStorageWrite(
  locks: LockManager,
  lockName: string,
): Promise<void> {
  const { pending = [] } = await locks.query();
  if (pending.some(({ name }) => name === lockName)) {
    await new Promise((settle) => setTimeout(settle, WRITE_ARRIVES_MS));
  }
}

async function rememberShownKeys(
  userId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  try {
    localStorage.setItem(
      shownAlertsKey(userId),
      JSON.stringify(
        [...readShownKeys(userId), ...keys].slice(-MAX_SHOWN_KEYS),
      ),
    );
    const locks = webLocks();
    if (locks !== null) await waitForStorageWrite(locks, DECISION_LOCK);
  } catch {
    // Without storage each tab decides for itself.
  }
}
