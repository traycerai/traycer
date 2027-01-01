import { app, powerMonitor, type InputEvent, type WebContents } from "electron";
import { postDeskPresenceViaHttp } from "@traycer-clients/shared/host-client/desk-presence";
import {
  enabledNotificationSeverities,
  resolvePersistedNotificationNotify,
} from "@traycer-clients/shared/notification-notify";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { config } from "../../config";
import type { VerifiedDesktopAuthSessionSnapshot } from "../auth/desktop-auth-session";
import {
  createCachedIapTokenProvider,
  resolveIapKeyFilePath,
} from "../auth/iap-proxy-token";
import { isFromDebugger } from "../browser-view/manager/browser-view-agent-focus";
import type { DesktopStateService } from "../desktop-state/desktop-state-service";
import type {
  RegistryManagedWindow,
  WindowRegistry,
} from "../windows/window-registry";
import {
  DESK_PRESENCE_IDLE_SECONDS,
  DESK_PRESENCE_POLL_MS,
  DESK_PRESENCE_RENEWAL_MS,
  deskPresenceLeaseMs,
  DeskPresenceReporter,
} from "./desk-presence";
import { log } from "./logger";

const SETTINGS_KEY = "traycer-gui-app:settings";
const SHORT_LEASE_CHECK_LEAD_MS = 1_000;
type DeskPresenceWindows = Pick<
  WindowRegistry<RegistryManagedWindow>,
  | "windowIdsByRecency"
  | "on"
  | "off"
  | "getRecordById"
  | "getRecordByWebContentsId"
>;

const WINDOW_INPUT_TYPES = new Set<InputEvent["type"]>([
  "rawKeyDown",
  "keyDown",
  "keyUp",
  "mouseDown",
  "mouseUp",
  "mouseMove",
  "mouseWheel",
  "gestureScrollUpdate",
  "gesturePinchUpdate",
  "touchStart",
  "touchMove",
]);

export function installDesktopDeskPresence(
  preferences: Pick<DesktopStateService, "deviceRecordValues" | "onChange">,
  windows: DeskPresenceWindows,
): {
  readonly reporter: DeskPresenceReporter;
  readonly syncAuth: (session: VerifiedDesktopAuthSessionSnapshot) => void;
  readonly dispose: () => void;
} {
  const iapProxyToken = createCachedIapTokenProvider({
    keyFilePath: resolveIapKeyFilePath(process.resourcesPath),
    audience: config.iapAudience,
    fetch: globalThis.fetch,
    now: Date.now,
    warn: (message) => log.warn(message),
  });
  let renewal: NodeJS.Timeout | undefined;
  let shortLeaseCheck: NodeJS.Timeout | undefined;
  const reporter = new DeskPresenceReporter({
    now: () => performance.now(),
    readSystemIdleTime: () => powerMonitor.getSystemIdleTime(),
    readSystemLocked: () =>
      powerMonitor.getSystemIdleState(DESK_PRESENCE_IDLE_SECONDS) === "locked",
    send: async (token, report) => {
      if (report.state === "here") {
        clearTimeout(renewal);
        clearTimeout(shortLeaseCheck);
        renewal = setTimeout(
          () => reporter.renew(),
          DESK_PRESENCE_RENEWAL_MS,
        ).unref();
        const leaseMs = deskPresenceLeaseMs(report.idleMs);
        if (leaseMs <= DESK_PRESENCE_RENEWAL_MS) {
          shortLeaseCheck = setTimeout(
            () => reporter.checkShortLease(),
            Math.max(1, leaseMs - SHORT_LEASE_CHECK_LEAD_MS),
          ).unref();
        }
      }
      const proxyToken = await iapProxyToken();
      const result = await postDeskPresenceViaHttp(
        config.serverBaseUrl,
        token,
        proxyToken,
        report,
      );
      log.debug("[desk-presence] report", {
        seq: report.seq,
        state: report.state,
        alertSeverities: report.alertSeverities,
        result,
      });
      return result;
    },
  });
  const refreshSettings = (): void => {
    let settings: unknown;
    try {
      [settings] = preferences.deviceRecordValues([SETTINGS_KEY]);
    } catch {
      // An old settings record can still be importing from renderer storage.
      reporter.setAlertSeverities(null);
      return;
    }
    const state = isFieldRecord(settings) ? settings.state : null;
    reporter.setAlertSeverities(
      enabledNotificationSeverities(
        resolvePersistedNotificationNotify(
          isFieldRecord(state) ? state.notificationNotify : null,
        ),
      ),
    );
  };
  const syncAuth = (snapshot: VerifiedDesktopAuthSessionSnapshot): void => {
    const { profile, token, verified, status } = snapshot;
    reporter.setAccount(
      verified && status === "signed-in" && profile !== null && token !== null
        ? { userId: profile.userId, token }
        : null,
    );
  };
  const stopSettings = preferences.onChange((change) => {
    if (change.kind !== "record" || change.id.key === SETTINGS_KEY)
      refreshSettings();
  });
  refreshSettings();

  const loadedContents = new Set<number>();
  const refreshWindows = (): void => {
    // An unfocused renderer can still submit the feed to Electron's native
    // notification path, including when its window is hidden or minimized.
    reporter.setHasLiveWindow(
      windows.windowIdsByRecency().some((id) => {
        const record = windows.getRecordById(id);
        return record !== null && loadedContents.has(record.webContentsId);
      }),
    );
  };
  windows.on("change", refreshWindows);
  refreshWindows();
  const stopWindowContents = watchWindowContents(
    windows,
    () => reporter.noteInput(),
    (id, loaded) => {
      if (loaded) loadedContents.add(id);
      else loadedContents.delete(id);
      refreshWindows();
    },
  );
  const poll = setInterval(() => {
    refreshSettings();
    reporter.tick();
  }, DESK_PRESENCE_POLL_MS).unref();
  return {
    reporter,
    syncAuth,
    dispose: () => {
      clearInterval(poll);
      clearTimeout(renewal);
      clearTimeout(shortLeaseCheck);
      stopWindowContents();
      windows.off("change", refreshWindows);
      stopSettings();
    },
  };
}

function watchWindowContents(
  windows: DeskPresenceWindows,
  noteInput: () => void,
  onDocumentLoad: (id: number, loaded: boolean) => void,
): () => void {
  const watched = new Map<WebContents, () => void>();
  const watch = (contents: WebContents): void => {
    if (contents.isDestroyed() || watched.has(contents)) return;
    const type = contents.getType();
    if (type !== "window" && type !== "webview") return;
    const id = contents.id;
    const onInput = (_event: Electron.Event, input: InputEvent): void => {
      if (!WINDOW_INPUT_TYPES.has(input.type) || isFromDebugger(input)) return;
      const root = contents.hostWebContents ?? contents;
      if (windows.getRecordByWebContentsId(root.id)?.window.isFocused())
        noteInput();
    };
    let failed = false;
    const onNavigationStart = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ): void => {
      if (!event.isMainFrame || event.isSameDocument) return;
      failed = false;
    };
    // At the commit, not the start: a navigation the navigation guard cancels
    // also starts, and leaves the loaded document in place.
    const onNavigated = (): void => onDocumentLoad(id, false);
    const onFinish = (): void => {
      // Chromium can finish loading an error document or a page with a failed preload.
      if (!failed) onDocumentLoad(id, true);
    };
    const markLoadFailed = (): void => {
      failed = true;
      onDocumentLoad(id, false);
    };
    const onFail = (
      _event: Electron.Event,
      _errorCode: number,
      _errorDescription: string,
      _url: string,
      isMainFrame: boolean,
    ): void => {
      if (isMainFrame) markLoadFailed();
    };
    const onCrash = (): void => onDocumentLoad(id, false);
    const onDestroyed = (): void => {
      if (type === "window") onDocumentLoad(id, false);
      watched.delete(contents);
    };
    contents.on("input-event", onInput);
    if (type === "window") {
      contents.on("did-start-navigation", onNavigationStart);
      contents.on("did-navigate", onNavigated);
      contents.on("did-finish-load", onFinish);
      contents.on("did-fail-load", onFail);
      contents.on("preload-error", markLoadFailed);
      contents.on("render-process-gone", onCrash);
    }
    contents.once("destroyed", onDestroyed);
    watched.set(contents, () => {
      contents.off("input-event", onInput);
      if (type === "window") {
        contents.off("did-start-navigation", onNavigationStart);
        contents.off("did-navigate", onNavigated);
        contents.off("did-finish-load", onFinish);
        contents.off("did-fail-load", onFail);
        contents.off("preload-error", markLoadFailed);
        contents.off("render-process-gone", onCrash);
      }
      contents.off("destroyed", onDestroyed);
    });
  };
  const onCreated = (_event: Electron.Event, contents: WebContents): void =>
    watch(contents);
  // Installed before the launch windows are created. Their guests use the
  // same Electron event as windows opened later.
  app.on("web-contents-created", onCreated);
  return () => {
    app.off("web-contents-created", onCreated);
    for (const stop of watched.values()) stop();
    watched.clear();
  };
}
