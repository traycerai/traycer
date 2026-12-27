import { requestWindowReload } from "./window-reload-controller";
import {
  focusedPageIn,
  heldGuestIn,
  reloadFocusedPage,
  watchMenuReloadPress,
  type ReloadBrowserTab,
} from "./reload-focused-page";
import { isBrowserViewWebContents } from "../browser-view/browser-session";
import { isFromDebugger } from "../browser-view/manager/browser-view-agent-focus";
import { holdsAppKey } from "../app/held-guest-focus";
import {
  hostPlatformFromProcessPlatform,
  keyTypesChord,
  type BrowserViewKeyInput,
} from "../browser-view/manager/browser-view-chords";
import { BrowserWindow, Menu, app, type BaseWindow } from "electron";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import { canOpenDevTools, isDevBuild } from "../../config";
import { safelyOpenExternal } from "../app/security";
import type {
  DesktopAuthSessionSnapshot,
  MenuCommandId,
  PerWindowSnapshot,
  WindowSummary,
} from "../../ipc-contracts/window-types";
import type {
  DesktopTrayAccount,
  DesktopTrayAuthStatus,
  DesktopTrayController,
} from "../tray/tray";
import type {
  IpcHostLifecycle,
  IpcDesktopAuthSession,
  IpcPerWindowState,
} from "../ipc/runner-ipc-bridge";
import {
  buildApplicationMenu,
  viewReloadItems,
  type ViewReloadItem,
} from "./menu-builder";
import { tabForReloadKey, watchNonTabReloadKeys } from "./tab-reload-key";
import { toMenuHostPresentation, type MenuState } from "./menu-state";
import { log } from "../app/logger";

/**
 * The View reload item a key is, when its accelerator does not run it for the
 * app page's own key (Ctrl+R off macOS): main runs it while the app page
 * holds a guest's focus.
 */
function heldReloadItemFor(
  input: BrowserViewKeyInput,
  platform: NodeJS.Platform,
): ViewReloadItem | undefined {
  const chordPlatform = hostPlatformFromProcessPlatform(platform);
  return viewReloadItems(platform).find(
    (item) =>
      !item.runsForAppPage && keyTypesChord(input, item.chord, chordPlatform),
  );
}

export interface MenuManagedWindow {
  isDestroyed(): boolean;
  isFocused(): boolean;
  setMenu(menu: Electron.Menu): void;
  setMenuBarVisibility(visible: boolean): void;
}

export interface MenuWindowRecord {
  readonly windowId: string;
  readonly window: MenuManagedWindow;
}

export interface MenuWindowRegistry {
  create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string>;
  closeById(windowId: string): Promise<void>;
  minimizeById(windowId: string): Promise<void>;
  zoomById(windowId: string): Promise<void>;
  focusById(windowId: string): boolean;
  list(): readonly WindowSummary[];
  records(): readonly MenuWindowRecord[];
  mostRecentlyFocusedId(): string | null;
  on(event: "change", listener: () => void): void;
  off(event: "change", listener: () => void): void;
}

export interface MenuZoomController {
  zoomIn(): Promise<number>;
  zoomOut(): Promise<number>;
  reset(): Promise<number>;
}

export interface MenuControllerOptions {
  readonly appName: string;
  readonly platform: NodeJS.Platform;
  readonly windowRegistry: MenuWindowRegistry;
  readonly host: IpcHostLifecycle;
  readonly authSession: IpcDesktopAuthSession;
  readonly perWindowState: IpcPerWindowState;
  readonly tray: DesktopTrayController | null;
  readonly zoomController: MenuZoomController;
  // `hostUpdateVersion` carries the exact version a `host.installUpdate` row
  // was labelled with, so the renderer can pin the update to what the user
  // saw. `null` for every other command.
  readonly dispatchRendererCommand: (
    command: MenuCommandId,
    hostUpdateVersion: string | null,
  ) => boolean;
  readonly reloadBrowserTab: ReloadBrowserTab;
  readonly checkForUpdates: () => Promise<void>;
  // Whether this instance runs the local-host lanes, whether the running host
  // is a terminal's, and when either may have changed (`none` committed this
  // session, a foreground run started or ended). Feeds
  // `MenuState.offerRestartHost`.
  readonly localHostLanes: MenuLocalHostLanes;
}

/** The slice of `HostLifecycleService` the menu reads. */
export interface MenuLocalHostLanes {
  localHostLanesActive(): boolean;
  /** The running host's supervisor was admitted `foreground`. */
  localHostRunIsForeground(): boolean;
  onChange(listener: () => void): () => void;
}

export class MenuController {
  private readonly options: MenuControllerOptions;
  private readonly disposers: Array<() => void> = [];
  private hostUpdateAvailableVersion: string | null = null;
  private readonly routesReloadKeys: boolean;
  private readonly reloadKeyListeners = new Map<
    Electron.WebContents,
    (event: Electron.Event, input: Electron.Input) => void
  >();
  private readonly menuPressListeners = new Map<
    Electron.WebContents,
    () => void
  >();

  constructor(options: MenuControllerOptions) {
    this.options = options;
    this.routesReloadKeys = viewReloadItems(options.platform).some(
      (item) => !item.runsForAppPage,
    );
  }

  install(): void {
    if (this.options.platform !== "darwin") {
      this.disposers.push(
        watchNonTabReloadKeys(this.options.platform, isFromDebugger),
      );
    }
    this.options.tray?.setCommandHandler((command, hostUpdateVersion) => {
      this.handleCommand(command, null, hostUpdateVersion);
    });
    const onWindowChange = (): void => {
      this.rebuild();
    };
    const onHostChange = (): void => {
      this.rebuild();
    };
    const onAuthChange = (_snapshot: DesktopAuthSessionSnapshot): void => {
      this.rebuild();
    };
    const onPerWindowStateChange = (): void => {
      this.rebuild();
    };
    this.options.windowRegistry.on("change", onWindowChange);
    this.options.host.on("change", onHostChange);
    this.options.authSession.on("change", onAuthChange);
    this.options.perWindowState.on("change", onPerWindowStateChange);
    this.disposers.push(() => {
      this.options.windowRegistry.off("change", onWindowChange);
    });
    this.disposers.push(() => {
      this.options.host.off("change", onHostChange);
    });
    this.disposers.push(() => {
      this.options.authSession.off("change", onAuthChange);
    });
    this.disposers.push(() => {
      this.options.perWindowState.off("change", onPerWindowStateChange);
    });
    this.disposers.push(
      this.options.localHostLanes.onChange(() => {
        this.rebuild();
      }),
    );
    this.rebuild();
  }

  dispose(): void {
    for (const dispose of this.disposers) {
      dispose();
    }
    this.disposers.length = 0;
    for (const [host, onKey] of this.reloadKeyListeners) {
      if (!host.isDestroyed()) host.off("before-input-event", onKey);
    }
    this.reloadKeyListeners.clear();
    for (const dispose of this.menuPressListeners.values()) dispose();
    this.menuPressListeners.clear();
    this.options.tray?.setCommandHandler(null);
    Menu.setApplicationMenu(null);
  }

  /**
   * Entry point for commands that originate outside any window or native
   * menu - currently the Windows jump-list task flags delivered via
   * second-instance argv (`--new-epic`, `--open-settings`).
   */
  dispatchShellCommand(command: MenuCommandId): void {
    this.handleCommand(command, null, null);
  }

  rebuild(): void {
    const state = this.buildState();
    const menu = buildApplicationMenu(state, {
      command: (command, senderWindow) =>
        this.handleCommand(command, senderWindow, null),
      reloadKeyAllowed: (item, senderWindow) => {
        const tabId = tabForReloadKey(item.command);
        if (tabId === undefined && item.runsForAppPage) return true;
        if (
          !(senderWindow instanceof BrowserWindow) ||
          senderWindow.isDestroyed()
        )
          return false;
        const host = senderWindow.webContents;
        if (host.isDestroyed()) return false;
        // Keyboard selection of a native menu item also counts as an accelerator.
        if (
          item.command === "view.reload" &&
          senderWindow.isFocused() &&
          isBrowserViewWebContents(host)
        )
          return true;
        const focused = focusedPageIn(host);
        // A tab's page can answer after focus has moved. Its key can then
        // reach the menu, but cannot reload the page now using that focus.
        if (tabId !== undefined) return focused.id === tabId;
        return focused !== host;
      },
      toggleAppDevTools: (senderWindow) => this.toggleAppDevTools(senderWindow),
      focusWindow: (windowId) => {
        this.options.windowRegistry.focusById(windowId);
      },
      openExternal: (url) => {
        void safelyOpenExternal(url);
      },
    });
    Menu.setApplicationMenu(menu);
    if (this.options.platform !== "darwin") {
      for (const host of this.menuPressListeners.keys()) {
        if (host.isDestroyed()) this.menuPressListeners.delete(host);
      }
      for (const record of this.options.windowRegistry.records()) {
        const window = record.window;
        if (!(window instanceof BrowserWindow) || window.isDestroyed())
          continue;
        const host = window.webContents;
        if (!this.menuPressListeners.has(host))
          this.menuPressListeners.set(host, watchMenuReloadPress(host));
      }
    }
    if (this.routesReloadKeys) {
      for (const host of this.reloadKeyListeners.keys()) {
        if (host.isDestroyed()) this.reloadKeyListeners.delete(host);
      }
      for (const record of this.options.windowRegistry.records()) {
        this.routeHeldGuestReloadKeys(record.window);
      }
    }
    if (this.options.platform !== "darwin") {
      for (const record of this.options.windowRegistry.records()) {
        record.window.setMenu(menu);
        if (this.options.platform === "linux") {
          record.window.setMenuBarVisibility(false);
        }
      }
    }
    // Open renderer menus must track rebuilds caused by host, auth, or window
    // changes; otherwise a visible Settings command can retain a stale revision.
    if (this.options.platform !== "darwin") {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(RunnerHostEvent.menuChanged);
        }
      }
    }
    this.options.tray?.setPresentation({
      ...buildTrayAccount(state.authSession),
      canCheckForUpdates: state.canCheckForUpdates,
      hostUpdateAvailableVersion: state.hostUpdateAvailableVersion,
    });
  }

  /**
   * Update the cached host-update version surfaced through the tray
   * (Flow 6). The launch-time registry probe in `main-process.ts` calls
   * this with the latest registry version when an upgrade is available;
   * `null` clears the tray row.
   *
   * Every host status broadcast calls this, whether or not the version moved.
   * The same version changes nothing the menu or the tray shows, so it builds
   * nothing: a rebuild replaces the native menu and, off macOS, makes every
   * window fetch the menu again.
   */
  setHostUpdateAvailableVersion(version: string | null): void {
    if (version === this.hostUpdateAvailableVersion) return;
    this.hostUpdateAvailableVersion = version;
    this.rebuild();
  }

  /**
   * The View menu's reload keys whose accelerators run nothing for the app
   * page's key (Ctrl+R off macOS, for terminals) run their item while the app
   * page holds a guest's focus: the card over a page waiting on `prompt()`, or
   * the key catcher. No terminal has the key then.
   */
  private routeHeldGuestReloadKeys(window: MenuManagedWindow): void {
    if (!(window instanceof BrowserWindow) || window.isDestroyed()) return;
    const host = window.webContents;
    if (this.reloadKeyListeners.has(host)) return;
    const onKey = (event: Electron.Event, input: Electron.Input): void => {
      if (input.type !== "keyDown") return;
      const item = heldReloadItemFor(input, this.options.platform);
      // A key agent-focus holds runs when it is sent on, after the keys
      // typed before it, and so once.
      if (
        item === undefined ||
        heldGuestIn(host) === undefined ||
        holdsAppKey(host, input)
      )
        return;
      event.preventDefault();
      this.handleCommand(item.command, window, null);
    };
    host.on("before-input-event", onKey);
    this.reloadKeyListeners.set(host, onKey);
  }

  private buildState(): MenuState {
    const focusedWindowId = resolveFocusedWindowId(this.options.windowRegistry);
    return {
      appName: this.options.appName,
      platform: this.options.platform,
      authSession: this.options.authSession.get(),
      host: toMenuHostPresentation(this.options.host.getSnapshot()),
      windows: this.options.windowRegistry.list(),
      focusedWindowId,
      canCloseTab:
        focusedWindowId !== null &&
        canCloseTab(this.options.perWindowState.get(focusedWindowId)),
      // Updates only apply to shipped builds; the dev slot has no update
      // feed (the updater is disabled there).
      canCheckForUpdates: !isDevBuild,
      canOpenDevTools,
      hostUpdateAvailableVersion: this.hostUpdateAvailableVersion,
      offerRestartHost:
        this.options.localHostLanes.localHostLanesActive() &&
        !this.options.localHostLanes.localHostRunIsForeground(),
    };
  }

  private toggleAppDevTools(senderWindow: BaseWindow | undefined): void {
    try {
      if (!canOpenDevTools) return;
      // Built-in detached inspectors have no callback window; custom browser
      // inspectors are child windows. Resolve both back to a registered app.
      const sender = senderWindow ?? BrowserWindow.getFocusedWindow();
      if (sender?.isDestroyed()) return;
      const owner =
        sender instanceof BrowserWindow
          ? (sender.getParentWindow() ?? sender)
          : sender;
      const windowId =
        owner === null
          ? (this.options.windowRegistry
              .records()
              .find(
                (record) =>
                  record.window instanceof BrowserWindow &&
                  !record.window.isDestroyed() &&
                  !record.window.webContents.isDestroyed() &&
                  record.window.webContents.isDevToolsFocused(),
              )?.windowId ??
            resolveSenderFocusedOrMruWindowId(
              this.options.windowRegistry,
              null,
            ))
          : resolveSenderFocusedOrMruWindowId(
              this.options.windowRegistry,
              owner,
            );
      const target = this.options.windowRegistry
        .records()
        .find((record) => record.windowId === windowId)?.window;
      if (
        target instanceof BrowserWindow &&
        !target.isDestroyed() &&
        !target.webContents.isDestroyed()
      ) {
        target.webContents.toggleDevTools();
      }
    } catch (err) {
      log.warn("[menu] toggleAppDevTools failed", err);
    }
  }

  // Menu/tray commands are invoked synchronously by Electron off the AppKit
  // action path (including keyboard accelerators). An exception escaping here
  // - or an un-`.catch()`'d rejection from a dispatched promise below - has no
  // caller to absorb it and fatally aborts the main process. Wrap dispatch so
  // a single broken command degrades to a log line instead of a SIGTRAP.
  private handleCommand(
    command: MenuCommandId,
    senderWindow: BaseWindow | null,
    hostUpdateVersion: string | null,
  ): void {
    try {
      this.dispatchCommand(command, senderWindow, hostUpdateVersion);
    } catch (err) {
      log.warn("[menu] command threw", { command, err });
    }
  }

  private dispatchCommand(
    command: MenuCommandId,
    senderWindow: BaseWindow | null,
    hostUpdateVersion: string | null,
  ): void {
    if (command === "app.quit") {
      app.quit();
      return;
    }
    if (command === "app.checkForUpdates") {
      void this.options.checkForUpdates().catch((err) => {
        log.warn("[menu] app.checkForUpdates failed", err);
      });
      return;
    }
    if (command === "host.restart") {
      // The renderer owns the whole restart flow (`LocalHostRestartFlow`):
      // confirm, then the cooperative claim-gated `host.restart` RPC, with
      // runnerHost.requestHostRespawn() - the shared main-process respawn
      // entrypoint - reserved for the explicit Force choice and for a host
      // that cannot take the cooperative path.
      if (this.options.dispatchRendererCommand(command, null)) return;

      void this.options.windowRegistry
        .create({
          initialRoute: null,
          beforeLoad: null,
        })
        .then(() => {
          if (!this.options.dispatchRendererCommand(command, null)) {
            log.warn(
              "[menu] host.restart had no renderer after opening window",
              {
                command,
              },
            );
          }
        })
        .catch((err) => {
          log.warn("[menu] host.restart window creation failed", err);
        });
      return;
    }
    if (command === "host.installUpdate") {
      // The tray's "Update to <version>" row dispatches here. The version
      // must come from the *item callback that was built with the label*,
      // not from live MenuController state: an already-open native tray
      // menu can fire its old click after setHostUpdateAvailableVersion
      // has moved the controller to a different target (cold-review #3).
      // The renderer echoes this as `expectedVersion` so main refuses a
      // mismatch rather than installing a target the user never confirmed.
      const dispatched = this.options.dispatchRendererCommand(
        command,
        hostUpdateVersion,
      );
      if (!dispatched) {
        log.warn(
          "[menu] host.installUpdate ignored - no renderer window available",
          {},
        );
      }
      return;
    }
    if (command === "epic.newWindow") {
      void this.options.windowRegistry
        .create({
          initialRoute: null,
          beforeLoad: null,
        })
        .catch((err) => {
          log.warn("[menu] epic.newWindow failed", err);
        });
      return;
    }
    if (command === "app.about") {
      app.showAboutPanel();
      return;
    }
    if (command === "window.minimizeWindow") {
      const windowId = resolveSenderFocusedOrMruWindowId(
        this.options.windowRegistry,
        senderWindow,
      );
      if (windowId === null) {
        log.warn("[menu] minimize-window command had no target", {});
        return;
      }
      void this.options.windowRegistry.minimizeById(windowId).catch((err) => {
        log.warn("[menu] window.minimizeWindow failed", err);
      });
      return;
    }
    if (command === "view.reload" || command === "view.forceReload") {
      reloadFocusedPage(
        senderWindow ?? undefined,
        command === "view.forceReload",
        (window) => {
          const record = this.options.windowRegistry
            .records()
            .find((candidate) => candidate.window === window);
          if (record === undefined) return false;
          requestWindowReload(
            window,
            record.windowId,
            command === "view.forceReload",
          );
          return true;
        },
        this.options.reloadBrowserTab,
      );
      return;
    }
    if (command === "view.zoomIn") {
      void this.options.zoomController.zoomIn().catch((err) => {
        log.warn("[menu] view.zoomIn failed", err);
      });
      return;
    }
    if (command === "view.zoomOut") {
      void this.options.zoomController.zoomOut().catch((err) => {
        log.warn("[menu] view.zoomOut failed", err);
      });
      return;
    }
    if (command === "view.resetZoom") {
      void this.options.zoomController.reset().catch((err) => {
        log.warn("[menu] view.resetZoom failed", err);
      });
      return;
    }
    if (command === "window.zoomWindow") {
      const windowId = resolveSenderFocusedOrMruWindowId(
        this.options.windowRegistry,
        senderWindow,
      );
      if (windowId === null) {
        log.warn("[menu] zoom-window command had no target", {});
        return;
      }
      void this.options.windowRegistry.zoomById(windowId).catch((err) => {
        log.warn("[menu] window.zoomWindow failed", err);
      });
      return;
    }
    if (command === "window.closeWindow") {
      const windowId = resolveSenderFocusedOrMruWindowId(
        this.options.windowRegistry,
        senderWindow,
      );
      if (windowId === null) {
        log.warn("[menu] close-window command had no target", {});
        return;
      }
      void this.options.windowRegistry.closeById(windowId).catch((err) => {
        log.warn("[menu] window.closeWindow failed", err);
      });
      return;
    }
    if (isRendererHostedCommand(command)) {
      if (!this.options.dispatchRendererCommand(command, null)) {
        log.warn("[menu] renderer-hosted command had no target", { command });
      }
      return;
    }
    log.warn("[menu] command is disabled or not implemented", { command });
  }
}

function resolveFocusedWindowId(registry: MenuWindowRegistry): string | null {
  return (
    registry
      .records()
      .find(
        (record) => record.window.isFocused() && !record.window.isDestroyed(),
      )?.windowId ?? null
  );
}

function isRendererHostedCommand(command: MenuCommandId): boolean {
  return (
    command === "app.openSettings" ||
    command === "app.signIn" ||
    command === "app.signOut" ||
    command === "app.openLogs" ||
    command === "app.aboutDetails" ||
    command === "app.reportIssue" ||
    command === "app.whatsNew" ||
    command === "epic.openInNewWindow" ||
    command === "epic.closeTab" ||
    command === "view.findInPage" ||
    command === "view.findNext" ||
    command === "view.findPrevious"
  );
}

function resolveSenderFocusedOrMruWindowId(
  registry: MenuWindowRegistry,
  senderWindow: BaseWindow | null,
): string | null {
  if (senderWindow !== null) {
    const senderRecord = registry
      .records()
      .find(
        (record) =>
          record.window === senderWindow && !record.window.isDestroyed(),
      );
    if (senderRecord !== undefined) {
      return senderRecord.windowId;
    }
  }
  return resolveFocusedWindowId(registry) ?? registry.mostRecentlyFocusedId();
}

function canCloseTab(snapshot: PerWindowSnapshot): boolean {
  return snapshot.activeTabId !== null || snapshot.landingDrafts.length > 0;
}

function buildTrayAccount(snapshot: DesktopAuthSessionSnapshot): {
  authStatus: DesktopTrayAuthStatus;
  account: DesktopTrayAccount | null;
} {
  if (snapshot.status === "signed-in" && snapshot.profile !== null) {
    const name = snapshot.profile.userName.trim();
    return {
      authStatus: "signed-in",
      account: {
        name: name.length > 0 ? name : null,
        email: snapshot.profile.email,
      },
    };
  }
  if (snapshot.status === "signing-in") {
    return { authStatus: "signing-in", account: null };
  }
  return { authStatus: "signed-out", account: null };
}
