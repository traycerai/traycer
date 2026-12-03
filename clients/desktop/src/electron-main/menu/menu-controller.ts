import { requestWindowReload } from "./window-reload-controller";
import {
  heldGuestIn,
  inspectedPage,
  reloadFocusedPage,
  reloadPage,
} from "./reload-focused-page";
import {
  menubarItemPage,
  menubarPage,
  noteKeySource,
  notePress,
  noteReloadKey,
  noteTyped,
  rememberMenuReload,
  takeReloadKey,
  viewReloadItemFor,
} from "./menu-reload-target";
import { holdsAppKey } from "../app/held-guest-focus";
import {
  isButtonless,
  isFromDebugger,
} from "../browser-view/manager/browser-view-agent-focus";
import { BrowserWindow, Menu, app, type BaseWindow } from "electron";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import { canOpenDevTools, isDevBuild } from "../../config";
import { safelyOpenExternal } from "../app/security";
import { desktopTopLevelMenuItemId } from "../../ipc-contracts/window-types";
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
import { buildApplicationMenu, type ViewReloadItem } from "./menu-builder";
import { toMenuHostPresentation, type MenuState } from "./menu-state";
import { log } from "../app/logger";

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
  /** Each app page's listeners, removed with `dispose`. */
  private readonly watchedPages = new Map<Electron.WebContents, () => void>();

  constructor(options: MenuControllerOptions) {
    this.options = options;
  }

  install(): void {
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
    for (const [host, unwatch] of this.watchedPages) {
      if (!host.isDestroyed()) unwatch();
    }
    this.watchedPages.clear();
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
    let nativeViewPage: Electron.WebContents | null = null;
    const menu = buildApplicationMenu(state, {
      command: (command, senderWindow) =>
        this.handleCommand(command, senderWindow, null),
      reload: (item, senderWindow, byKey) => {
        this.reload(
          item,
          senderWindow,
          byKey,
          menubarItemPage() ?? nativeViewPage,
        );
      },
      toggleAppDevTools: (senderWindow) => this.toggleAppDevTools(senderWindow),
      focusWindow: (windowId) => {
        this.options.windowRegistry.focusById(windowId);
      },
      openExternal: (url) => {
        void safelyOpenExternal(url);
      },
    });
    if (this.options.platform === "darwin") {
      menu
        .getMenuItemById(desktopTopLevelMenuItemId("view"))
        ?.submenu?.on("menu-will-show", () => {
          const window = BrowserWindow.getFocusedWindow();
          const host = window?.webContents;
          if (host === undefined || host.isDestroyed()) {
            nativeViewPage = null;
            return;
          }
          notePress(host);
          nativeViewPage = menubarPage(host);
        });
    }
    Menu.setApplicationMenu(menu);
    for (const host of this.watchedPages.keys()) {
      if (host.isDestroyed()) this.watchedPages.delete(host);
    }
    for (const record of this.options.windowRegistry.records()) {
      this.watchAppPage(record.window);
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
   */
  setHostUpdateAvailableVersion(version: string | null): void {
    this.hostUpdateAvailableVersion = version;
    this.rebuild();
  }

  /**
   * What the person does in a window's app page that decides what a View
   * reload acts on: where focus was as they pressed there, the menubar's
   * page, and which page each reload key reached. Off macOS, Reload's key runs
   * nothing for the app page's own key (a terminal or composer keeps Ctrl+R),
   * so while the app page holds a guest's focus, the card over a page waiting
   * on `prompt()` or the key catcher, main runs it for the guest at once.
   */
  private watchAppPage(window: MenuManagedWindow): void {
    if (!(window instanceof BrowserWindow) || window.isDestroyed()) return;
    const host = window.webContents;
    if (this.watchedPages.has(host)) return;
    const onMouse = (
      _event: Electron.Event,
      mouse: Electron.MouseInputEvent,
    ): void => {
      if (mouse.type === "mouseDown" && !isButtonless(mouse)) notePress(host);
    };
    const onKey = (event: Electron.Event, input: Electron.Input): void => {
      if (input.type !== "keyDown") return;
      noteTyped(host);
      // A key agent-focus holds runs when it is sent on, after the keys
      // typed before it, and so once.
      if (holdsAppKey(host, input)) return;
      noteKeySource(host);
      if (!isFromDebugger(input)) host.setIgnoreMenuShortcuts(false);
      const item = viewReloadItemFor(input, this.options.platform);
      if (item === undefined) return;
      const heldGuest = heldGuestIn(host);
      if (!item.runsForAppPage && heldGuest !== undefined) {
        event.preventDefault();
        this.handleCommand(item.command, window, null);
        return;
      }
      noteReloadKey(
        item.command,
        item.runsForAppPage ? (heldGuest ?? host) : null,
      );
    };
    host.on("before-mouse-event", onMouse);
    host.on("before-input-event", onKey);
    this.watchedPages.set(host, () => {
      host.off("before-mouse-event", onMouse);
      host.off("before-input-event", onKey);
    });
  }

  /**
   * A View reload item runs. For a key, on the page the key reached, or for
   * nothing when that is the app page and the item runs nothing there; for
   * the person's choice in the menu, on the page they were using as they
   * opened it.
   */
  private reload(
    item: ViewReloadItem,
    senderWindow: BaseWindow | null,
    byKey: boolean,
    menuPage: Electron.WebContents | null,
  ): void {
    const ignoreCache = item.command === "view.forceReload";
    const requestReload = (window: BrowserWindow): boolean =>
      this.requestWindowReload(window, ignoreCache);
    const owner =
      senderWindow instanceof BrowserWindow && !senderWindow.isDestroyed()
        ? senderWindow
        : null;
    const page = byKey ? takeReloadKey(item.command) : menuPage;
    if (page === undefined) {
      // An inspector gets its own keys outside the registered app and tab
      // listeners. Only that inspector's page can supply a reload target.
      if (!item.runsForAppPage) return;
      const host = (owner ?? BrowserWindow.getFocusedWindow())?.webContents;
      if (host === undefined || host.isDestroyed()) return;
      const inspected = host.isDevToolsFocused() ? host : inspectedPage(host);
      if (inspected !== undefined)
        reloadPage(owner, inspected, ignoreCache, requestReload);
      return;
    }
    if (page === null) {
      if (!byKey)
        reloadFocusedPage(owner ?? undefined, ignoreCache, requestReload);
      return;
    }

    reloadPage(owner, page, ignoreCache, requestReload);
    if (!byKey && owner !== null && !page.isDestroyed()) {
      rememberMenuReload(owner.webContents, page);
    }
  }

  /** Asks a registered window's page to reload, as its renderer allows. */
  private requestWindowReload(
    window: BrowserWindow,
    ignoreCache: boolean,
  ): boolean {
    const record = this.options.windowRegistry
      .records()
      .find((candidate) => candidate.window === window);
    if (record === undefined) return false;
    requestWindowReload(window, record.windowId, ignoreCache);
    return true;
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
      const ignoreCache = command === "view.forceReload";
      reloadFocusedPage(senderWindow ?? undefined, ignoreCache, (window) =>
        this.requestWindowReload(window, ignoreCache),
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
