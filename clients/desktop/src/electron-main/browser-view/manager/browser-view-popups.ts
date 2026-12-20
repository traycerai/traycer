import {
  connectorGuestAction,
  guestVisibleUrl,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import { config } from "../../../config";
import type { BrowserWindowConstructorOptions, Event } from "electron";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import { log } from "../../app/logger";
import {
  handleExternalGuestScheme,
  installGuestNavigationGuard,
  isAllowedGuestNavigationUrl,
  traceRefusedGuestNavigation,
} from "../browser-guest-navigation";
import {
  trackBrowserViewPopupGesture,
  type BrowserViewPopupGesture,
} from "./browser-view-popup-gesture";
import {
  toTileKey,
  type BrowserViewEntry,
  type BrowserViewSend,
} from "./browser-view-entry";
import type { BrowserViewEntryKey } from "./browser-view-entry-registry";
import type {
  BrowserViewPopupCreateWindowOptions,
  BrowserViewPopupWebContents,
  BrowserViewPopupWindow,
  BrowserViewWindowOpenDetails,
  BrowserViewWindowOpenResult,
} from "../browser-view-port";

/**
 * Bounded so a page holding a real gesture stream cannot paper the desktop in
 * windows. Global across every browser tile the manager owns, which is tighter
 * than a real OAuth flow (one popup at a time) ever needs.
 */
export const MAX_BROWSER_VIEW_POPUPS = 4;

interface PopupGestureOpener {
  readonly on: NodeJS.EventEmitter["on"];
  readonly off: NodeJS.EventEmitter["off"];
}

/**
 * The opener context `handleWindowOpen` resolves a `window.open` against. For a
 * tile it is a live view of the tile's entry; for a popup it is the POPUP's own
 * context, so a popup-of-popup resolves relative URLs against the popup's
 * current location and routes tiles onto the popup's surface - never the
 * original tile's. `currentUrl` is read at open time, so a tracked popup that
 * has navigated resolves against where it actually is.
 */
interface BrowserViewPopupOpener {
  readonly guest: WeakRef<BrowserViewEntry>;
  readonly surface: BrowserViewEntryKey | null;
  readonly currentUrl: string;
  readonly takeTileActivation: (() => boolean) | null;
}

interface BrowserViewPopupsOptions {
  readonly reportConnectorRefusal: (entry: BrowserViewEntry) => void;
  readonly createPopupWindowOptions: () => BrowserWindowConstructorOptions;
  /**
   * Builds the popup `BrowserWindow` ADOPTING the pre-created contents in
   * `createWindowOptions.webContents`. Kept off the manager so the Electron
   * construction stays at the process boundary that owns the jar.
   */
  readonly createPopupWindow: (input: {
    readonly windowOptions: BrowserWindowConstructorOptions;
    readonly createWindowOptions: BrowserViewPopupCreateWindowOptions;
  }) => BrowserViewPopupWindow;
  readonly registerPopupWebContents: (
    webContents: BrowserViewPopupWebContents,
  ) => void;
  readonly send: BrowserViewSend;
}

/**
 * Decision #22: real popups keep their opener as a native window, while
 * `target=_blank` and tab dispositions become Traycer tiles carrying
 * Chromium's disposition (`background-tab` -> background, else foreground).
 */
export class BrowserViewPopups {
  readonly reportConnectorRefusal: (entry: BrowserViewEntry) => void;
  private readonly createPopupWindowOptions: () => BrowserWindowConstructorOptions;
  private readonly createPopupWindow: (input: {
    readonly windowOptions: BrowserWindowConstructorOptions;
    readonly createWindowOptions: BrowserViewPopupCreateWindowOptions;
  }) => BrowserViewPopupWindow;
  private readonly registerPopupWebContents: (
    webContents: BrowserViewPopupWebContents,
  ) => void;
  private readonly send: BrowserViewSend;
  /**
   * A native popup is still a browser guest. Keep the policy install keyed by
   * WebContents so a duplicate delivery cannot stack handlers, while allowing
   * each popup to recursively create policy-bound children of its own.
   */
  private readonly policyInstalledOn =
    new WeakSet<BrowserViewPopupWebContents>();
  private readonly trackedPopupWindows = new WeakSet<BrowserViewPopupWindow>();
  // `outlivesOpener: false` preserves Chromium's opener lifetime, while these
  // windows intentionally have no native BrowserWindow parent: a native child
  // of a fullscreen macOS window can black out its owner after closing. Keep
  // tracking them so manager disposal closes any popup that is still alive.
  private readonly openWindows = new Set<BrowserViewPopupWindow>();
  /**
   * The tile each open popup was opened from, by the popup's WebContents id
   * (read once at tracking: a closed window's contents throw on every read).
   * A popup has no tile of its own, so what it has to tell a person - a
   * download's progress, its Cancel - is shown on this one.
   */
  private readonly openerSurfaceByWebContentsId = new Map<
    number,
    BrowserViewEntryKey
  >();
  /**
   * Browser-process input timeline per opener: Electron's window-open details
   * carry no user-activation flag, so main tracks its own. The value's listener
   * is released on the opener's `destroyed`, breaking the value->key cycle so
   * the WeakMap entry can be collected.
   */
  private readonly gestures = new WeakMap<
    PopupGestureOpener,
    BrowserViewPopupGesture
  >();

  constructor(options: BrowserViewPopupsOptions) {
    this.createPopupWindowOptions = options.createPopupWindowOptions;
    this.createPopupWindow = options.createPopupWindow;
    this.registerPopupWebContents = options.registerPopupWebContents;
    this.send = options.send;
    this.reportConnectorRefusal = options.reportConnectorRefusal;
  }

  /**
   * Whether this WebContents is a popup window a person can see. A popup is a
   * native window of its own, so its opener's tile says nothing about it; its
   * own window does, and a popup that is hidden or minimized is as unattended
   * as a tab with no tile.
   */
  ownsShownWindow(webContentsId: number): boolean {
    for (const window of this.openWindows) {
      if (window.isDestroyed() || window.webContents.id !== webContentsId) {
        continue;
      }
      return window.isVisible() && !window.isMinimized();
    }
    return false;
  }

  /** The tile an open popup was opened from, or null for anything else. */
  openerSurfaceFor(webContentsId: number): BrowserViewEntryKey | null {
    return this.openerSurfaceByWebContentsId.get(webContentsId) ?? null;
  }

  /**
   * Start observing input on an opener before it can call `window.open`, so a
   * gesture-less popup (spam, or a page replaying an old click) fails the gate.
   * Idempotent per opener.
   */
  installGuestGesture(opener: PopupGestureOpener): void {
    if (this.gestures.has(opener)) return;
    const gesture = trackBrowserViewPopupGesture(opener, () => Date.now());
    this.gestures.set(opener, gesture);
    opener.on("destroyed", () => {
      this.gestures.delete(opener);
      gesture.dispose();
    });
  }

  /**
   * Whether a real user gesture landed on this guest recently, without
   * consuming it (unlike the native-popup gate). The external-scheme hand-off
   * uses it to let a clicked `mailto:`/`tel:` open straight through while an
   * on-load or scripted one falls to the confirm dialog.
   */
  hadRecentGuestGesture(opener: PopupGestureOpener): boolean {
    return this.gestures.get(opener)?.peek() ?? false;
  }

  handleWindowOpen(
    opener: BrowserViewPopupOpener,
    details: BrowserViewWindowOpenDetails,
    gestureOpener: PopupGestureOpener,
  ): BrowserViewWindowOpenResult {
    const { surface, guest } = opener;
    // The third door the guest scheme gate has to cover: a guest CAN open
    // windows, and both outcomes below carry the target onward - one into a
    // new tile, one into a real popup on the opener's jar. Resolved against
    // the opener first, because `window.open("/x")` is relative and a scheme
    // check on the raw string would be checking the wrong string.
    const target = normalizeOpenedUrl(details.url, opener.currentUrl);
    if (connectorGuestAction(target, config) === "deny") {
      this.reportOpenerRefusal(guest);
      return { action: "deny" };
    }
    if (surface === null) return { action: "deny" };
    if (!isAllowedGuestNavigationUrl(target)) {
      // Chromium must never open a non-web scheme, but a real external one
      // (mailto:, an app deep link) is handed to the OS rather than dropped;
      // handleExternalGuestScheme traces the refusal for a dangerous scheme.
      // window.open needs a gesture, so the safe-scheme fast-path is gated on
      // the opener actually having had a recent click.
      handleExternalGuestScheme(
        target,
        "window-open",
        this.hadRecentGuestGesture(gestureOpener),
      );
      return { action: "deny" };
    }
    // Electron exposes featureless scripted window.open the same as _blank
    // tab opens, so the available guardrail is non-empty popup features.
    // Keep a callback with private parameters on the native popup path.
    // A tile request would carry them through the renderer and session RPC.
    if (
      windowOpenShouldCreateTile(details) &&
      guestVisibleUrl(target, config) === target
    ) {
      this.send(surface.windowId, RunnerHostEvent.browserViewOpenTileRequest, {
        ...toTileKey(surface),
        url: target,
        disposition:
          details.disposition === "background-tab"
            ? "background"
            : "foreground",
        // A tile guest knows which input was local. Its activation is
        // independent of the gesture a native sign-in popup can consume.
        openerHadUserGesture:
          opener.takeTileActivation?.() ??
          this.hadRecentGuestGesture(gestureOpener),
      });
      return { action: "deny" };
    }
    // Native popup: allowed only for a real, recent user gesture on the opener
    // and while the concurrent-popup cap has room. A gesture-less open is spam;
    // GSI's post-async open still rides the click that started the flow.
    const gesture = this.gestures.get(gestureOpener);
    if (
      this.openWindows.size >= MAX_BROWSER_VIEW_POPUPS ||
      gesture === undefined ||
      !gesture.consume()
    ) {
      traceRefusedGuestNavigation(target, "window-open");
      return { action: "deny" };
    }
    // A popup shares its opener's jar. Adopting the contents Chromium already
    // created (below) is what carries that jar - and `window.opener` - into
    // the popup, so the window options stay chrome-only: passing
    // `webPreferences` alongside an adopted `webContents` is rejected by
    // Electron, and the adopted contents already carry the opener's prefs.
    const windowOptions = this.createPopupWindowOptions();
    return {
      action: "allow",
      overrideBrowserWindowOptions: windowOptions,
      outlivesOpener: false,
      createWindow: (createWindowOptions) => {
        const adopted = createWindowOptions.webContents;
        if (adopted === undefined) {
          // ponytail: Chromium always pre-creates contents for a scripted
          // popup that reaches the allow path; fail closed if that ever stops
          // holding rather than open an opener-less window that breaks OAuth.
          throw new Error("browser popup created without pre-created contents");
        }
        const window = this.createPopupWindow({
          windowOptions,
          createWindowOptions,
        });
        this.trackPopupWindow(surface, guest, target, window);
        return adopted;
      },
    };
  }

  private reportOpenerRefusal(guest: WeakRef<BrowserViewEntry>): void {
    const entry = guest.deref();
    if (entry !== undefined) this.reportConnectorRefusal(entry);
  }

  private trackPopupWindow(
    surface: BrowserViewEntryKey,
    guest: WeakRef<BrowserViewEntry>,
    initialUrl: string,
    window: BrowserViewPopupWindow,
  ): void {
    if (this.trackedPopupWindows.has(window)) return;
    this.trackedPopupWindows.add(window);
    this.registerPopupWebContents(window.webContents);
    this.installPopupPolicy(surface, guest, initialUrl, window.webContents);
    this.openWindows.add(window);
    const popupWebContentsId = window.webContents.id;
    this.openerSurfaceByWebContentsId.set(popupWebContentsId, surface);
    window.on("closed", () => {
      this.openWindows.delete(window);
      this.openerSurfaceByWebContentsId.delete(popupWebContentsId);
    });
    log.info("[browser-view] popup created", {
      popupWebContentsId: window.webContents.id,
    });
  }

  private installPopupPolicy(
    surface: BrowserViewEntryKey,
    guest: WeakRef<BrowserViewEntry>,
    initialUrl: string,
    webContents: BrowserViewPopupWebContents,
  ): void {
    if (this.policyInstalledOn.has(webContents)) return;
    this.policyInstalledOn.add(webContents);
    this.installGuestGesture(webContents);
    installGuestNavigationGuard(
      webContents,
      () => this.hadRecentGuestGesture(webContents),
      () => this.reportOpenerRefusal(guest),
    );
    // The popup's OWN opener context: its surface is the opener's (a popup
    // belongs to the tile that spawned the chain), but its `currentUrl` tracks
    // where the popup itself has navigated so a nested `window.open` resolves
    // against the popup, not the original tile.
    const popupOpener = { surface, currentUrl: initialUrl };
    webContents.on("did-navigate", (_event: Event, url: string) => {
      popupOpener.currentUrl = url;
    });
    webContents.setWindowOpenHandler((details) =>
      this.handleWindowOpen(
        {
          guest,
          surface: popupOpener.surface,
          currentUrl: popupOpener.currentUrl,
          takeTileActivation: null,
        },
        details,
        webContents,
      ),
    );
  }

  /** Closes every popup window a guest opened. */
  closeAll(): void {
    for (const window of Array.from(this.openWindows)) {
      this.openWindows.delete(window);
      if (!window.isDestroyed()) window.close();
    }
    this.openerSurfaceByWebContentsId.clear();
  }

  dispose(): void {
    this.closeAll();
  }
}

function windowOpenShouldCreateTile(
  details: BrowserViewWindowOpenDetails,
): boolean {
  if (
    details.disposition === "foreground-tab" ||
    details.disposition === "background-tab"
  ) {
    return true;
  }
  if (details.features.trim().length > 0) return false;
  if (details.frameName === "_blank") return true;
  return false;
}

function normalizeOpenedUrl(url: string, baseUrl: string): string {
  if (url.length === 0) return "about:blank";
  try {
    return new URL(url, baseUrl).href;
  } catch {
    return url;
  }
}
