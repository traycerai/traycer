import { recordTabReloadKey } from "../tab-reload-key";
import { EventEmitter } from "node:events";
import type { Input } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import type {
  DesktopAuthSessionSnapshot,
  MenuCommandId,
  WindowSummary,
} from "../../../ipc-contracts/window-types";
import type {
  IpcHostLifecycle,
  IpcPerWindowState,
  RunnerIpcBridge,
} from "../../ipc/runner-ipc-bridge";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { PerWindowState } from "../../windows/per-window-state";
import {
  DesktopTrayController,
  type DesktopTrayPresentation,
} from "../../tray/tray";
import { registerMenuIpc } from "../../ipc/menu-ipc";
import type {
  MenuLocalHostLanes,
  MenuManagedWindow,
  MenuWindowRecord,
  MenuWindowRegistry,
  MenuZoomController,
} from "../menu-controller";

interface CapturedMenuItem {
  readonly id?: string;
  readonly label?: string;
  readonly enabled?: boolean;
  readonly accelerator?: string;
  readonly registerAccelerator?: boolean;
  readonly submenu?: readonly CapturedMenuItem[];
  readonly click?: (
    menuItem: unknown,
    browserWindow: unknown,
    event: { readonly triggeredByAccelerator: boolean },
  ) => void;
}

const electronState = vi.hoisted(() => {
  const getAllWindows = vi.fn();
  const onApp = vi.fn();
  const offApp = vi.fn();
  const getFocusedWindow = vi.fn();
  const fromFrame = vi.fn();
  const getAllWebContents = vi.fn();
  const showMessageBox = vi.fn();
  type RendererListener = (event: unknown, payload: unknown) => void;
  let menuSync: ((...args: unknown[]) => unknown) | null = null;
  let menuInvoke: ((...args: unknown[]) => unknown) | null = null;
  const rendererListeners = new Map<string, Set<RendererListener>>();
  const dispatchRendererEvent = (channel: string, payload: unknown): void => {
    for (const listener of rendererListeners.get(channel) ?? []) {
      listener({}, payload);
    }
  };
  const resetIpc = (): void => {
    rendererListeners.clear();
    menuSync = null;
    menuInvoke = null;
  };
  const configureMenuIpc = (
    sync: (...args: unknown[]) => unknown,
    invoke: (...args: unknown[]) => unknown,
  ): void => {
    menuSync = sync;
    menuInvoke = invoke;
  };
  // A real class so `instanceof BrowserWindow` narrowing in the controller
  // works against the fake app windows below.
  class MockBrowserWindow {
    static getAllWindows(): unknown {
      return getAllWindows();
    }
    static getFocusedWindow(): unknown {
      return getFocusedWindow();
    }
    // No fake page is an app window's, so a guest reloads itself.
    static fromWebContents(_contents: unknown): unknown {
      return null;
    }
  }
  return {
    setApplicationMenu: vi.fn(),
    onApp,
    offApp,
    getAllWindows,
    getFocusedWindow,
    fromFrame,
    getAllWebContents,
    showMessageBox,
    ipcRenderer: {
      on: (channel: string, listener: RendererListener): void => {
        const listeners =
          rendererListeners.get(channel) ?? new Set<RendererListener>();
        listeners.add(listener);
        rendererListeners.set(channel, listeners);
      },
      removeListener: (channel: string, listener: RendererListener): void => {
        rendererListeners.get(channel)?.delete(listener);
      },
      sendSync: (_channel: string, ...args: unknown[]): unknown =>
        menuSync?.(...args) ?? null,
      invoke: (_channel: string, ...args: unknown[]): Promise<unknown> =>
        Promise.resolve(menuInvoke?.(...args)),
    },
    configureMenuIpc,
    dispatchRendererEvent,
    resetIpc,
    MockBrowserWindow,
    lastTemplate: null as readonly CapturedMenuItem[] | null,
  };
});

const configState = vi.hoisted(() => ({ canOpenDevTools: true }));

vi.mock("../../../config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../config")>();
  return {
    ...actual,
    get canOpenDevTools(): boolean {
      return configState.canOpenDevTools;
    },
  };
});

vi.mock("electron", () => ({
  ipcRenderer: electronState.ipcRenderer,
  Menu: {
    buildFromTemplate: (template: readonly CapturedMenuItem[]) => {
      electronState.lastTemplate = template;
      return { template };
    },
    setApplicationMenu: electronState.setApplicationMenu,
  },
  BrowserWindow: electronState.MockBrowserWindow,
  app: {
    on: electronState.onApp,
    off: electronState.offApp,
    isPackaged: false,
    quit: vi.fn(),
    showAboutPanel: vi.fn(),
  },
  shell: {
    openExternal: vi.fn(() => Promise.resolve()),
  },
  dialog: {
    showMessageBox: (...args: unknown[]) =>
      electronState.showMessageBox(...args),
  },
  webContents: {
    fromFrame: (...args: unknown[]) => electronState.fromFrame(...args),
    getAllWebContents: (...args: unknown[]) =>
      electronState.getAllWebContents(...args),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { app } from "electron";
import log from "electron-log";
import { buildMenuBridge } from "../../../electron-preload/menu-bridge";
import { MenuController } from "../menu-controller";
import {
  noteAppKeyHolder,
  noteHeldGuestFocus,
} from "../../app/held-guest-focus";
import { isFromDebugger } from "../../browser-view/manager/browser-view-agent-focus";
import { registerBrowserViewWebContents } from "../../browser-view/browser-session";
import {
  debuggerKey,
  personKey,
} from "../../browser-view/manager/__tests__/input-event-fixtures";

class FakeHost extends EventEmitter implements IpcHostLifecycle {
  private snapshot: DesktopPublishedHostSnapshot | null = null;
  respawnCalls = 0;
  notifyRespawningCalls = 0;
  reloadSnapshotCalls = 0;
  ensureWatcherCalls = 0;
  noteEndpointAnsweredCalls = 0;
  readonly pidMetadataFile = "/tmp/fake-traycer-host/pid.json";
  readonly identityEnrollmentFile =
    "/tmp/fake-traycer-host/identity/enrollment.json";
  isDisposed = false;

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return this.snapshot;
  }

  setSnapshot(snapshot: DesktopPublishedHostSnapshot | null): void {
    this.snapshot = snapshot;
    this.emit("change", snapshot);
  }

  async respawn(): Promise<void> {
    this.respawnCalls += 1;
  }
  notifyRespawning(): void {
    this.notifyRespawningCalls += 1;
    this.snapshot = null;
    this.emit("change", null);
  }
  async reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null> {
    this.reloadSnapshotCalls += 1;
    return this.getSnapshot();
  }
  ensureWatcherInstalled(): void {
    this.ensureWatcherCalls += 1;
  }
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  noteEndpointAnswered(): void {
    this.noteEndpointAnsweredCalls += 1;
  }
  async installService(): Promise<void> {}
  async uninstallService(_purge: boolean): Promise<void> {}
  async startService(): Promise<void> {}
  async stopService(): Promise<void> {}
  async restartService(): Promise<void> {}
  async upgradeService(): Promise<void> {}
  async enableLinger(): Promise<void> {}
  async getRecentLogTail(_maxLines: number): Promise<string | null> {
    return null;
  }
}

class FakeWindow implements MenuManagedWindow {
  menus: Electron.Menu[] = [];
  readonly menuBarVisibilityCalls: boolean[] = [];
  focused = true;
  destroyed = false;

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isFocused(): boolean {
    return this.focused;
  }

  setMenu(menu: Electron.Menu): void {
    this.menus.push(menu);
  }

  setMenuBarVisibility(visible: boolean): void {
    this.menuBarVisibilityCalls.push(visible);
  }
}

class FakeWindowRegistry extends EventEmitter implements MenuWindowRegistry {
  readonly window = new FakeWindow();
  readonly closeRequests: string[] = [];
  readonly minimizeRequests: string[] = [];
  readonly zoomRequests: string[] = [];
  readonly createRequests: Array<{
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }> = [];

  async create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    this.createRequests.push(options);
    return "window-created";
  }

  closeById(windowId: string): Promise<void> {
    this.closeRequests.push(windowId);
    return Promise.resolve();
  }

  minimizeById(windowId: string): Promise<void> {
    this.minimizeRequests.push(windowId);
    return Promise.resolve();
  }

  zoomById(windowId: string): Promise<void> {
    this.zoomRequests.push(windowId);
    return Promise.resolve();
  }

  focusById(_windowId: string): boolean {
    this.window.focused = true;
    return true;
  }

  list(): readonly WindowSummary[] {
    return [
      {
        windowId: "window-a",
        title: "Window A",
        isFocused: this.window.focused,
        isVisible: true,
      },
    ];
  }

  records(): readonly MenuWindowRecord[] {
    return [
      {
        windowId: "window-a",
        window: this.window,
      },
    ];
  }

  mostRecentlyFocusedId(): string | null {
    return "window-a";
  }

  emitChange(): void {
    this.emit("change");
  }
}

class FakeZoomController implements MenuZoomController {
  readonly requests: string[] = [];

  zoomIn(): Promise<number> {
    this.requests.push("in");
    return Promise.resolve(110);
  }

  zoomOut(): Promise<number> {
    this.requests.push("out");
    return Promise.resolve(90);
  }

  reset(): Promise<number> {
    this.requests.push("reset");
    return Promise.resolve(100);
  }
}

/**
 * Fake `MenuLocalHostLanes`. `active` starts the object's
 * `localHostLanesActive()` answer and can be flipped directly between
 * assertions; `foreground` starts `localHostRunIsForeground()`'s answer
 * (a person started the running host in a terminal) and is likewise
 * mutable; `fireChange()` replays what `HostLifecycleService` does on a
 * real lane transition, and `listenerCount` lets a test prove `dispose()`
 * actually unsubscribed rather than merely not crashing.
 */
class FakeLocalHostLanes implements MenuLocalHostLanes {
  active: boolean;
  foreground: boolean;
  private readonly listeners = new Set<() => void>();

  constructor(active: boolean, foreground: boolean) {
    this.active = active;
    this.foreground = foreground;
  }

  localHostLanesActive(): boolean {
    return this.active;
  }

  localHostRunIsForeground(): boolean {
    return this.foreground;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  fireChange(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

class EmptyWindowRegistry extends EventEmitter implements MenuWindowRegistry {
  readonly createRequests: Array<{
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }> = [];
  private readonly createError: Error | null;

  constructor(createError: Error | null) {
    super();
    this.createError = createError;
  }

  async create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    this.createRequests.push(options);
    if (this.createError !== null) {
      throw this.createError;
    }
    return "window-created";
  }

  closeById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }

  minimizeById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }

  zoomById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }

  focusById(_windowId: string): boolean {
    return false;
  }

  list(): readonly WindowSummary[] {
    return [];
  }

  records(): readonly MenuWindowRecord[] {
    return [];
  }

  mostRecentlyFocusedId(): string | null {
    return null;
  }
}

class MultiWindowRegistry extends EventEmitter implements MenuWindowRegistry {
  readonly windowA = new FakeWindow();
  readonly windowB = new FakeWindow();
  readonly closeRequests: string[] = [];
  readonly minimizeRequests: string[] = [];
  readonly zoomRequests: string[] = [];

  constructor() {
    super();
    this.windowA.focused = true;
    this.windowB.focused = false;
  }

  async create(_options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    return "window-created";
  }

  closeById(windowId: string): Promise<void> {
    this.closeRequests.push(windowId);
    return Promise.resolve();
  }

  minimizeById(windowId: string): Promise<void> {
    this.minimizeRequests.push(windowId);
    return Promise.resolve();
  }

  zoomById(windowId: string): Promise<void> {
    this.zoomRequests.push(windowId);
    return Promise.resolve();
  }

  focusById(windowId: string): boolean {
    if (windowId === "window-a") {
      this.windowA.focused = true;
      this.windowB.focused = false;
      return true;
    }
    if (windowId === "window-b") {
      this.windowA.focused = false;
      this.windowB.focused = true;
      return true;
    }
    return false;
  }

  list(): readonly WindowSummary[] {
    return this.records().map((record) => ({
      windowId: record.windowId,
      title: record.windowId,
      isFocused: record.window.isFocused(),
      isVisible: true,
    }));
  }

  records(): readonly MenuWindowRecord[] {
    return [
      {
        windowId: "window-a",
        window: this.windowA,
      },
      {
        windowId: "window-b",
        window: this.windowB,
      },
    ];
  }

  mostRecentlyFocusedId(): string | null {
    return "window-b";
  }
}

class FakeAppContents {
  private static nextId = 1;
  readonly id = FakeAppContents.nextId++;
  private readonly emitter = new EventEmitter();
  destroyed = false;
  devToolsFocused = false;
  focusedFrame: object | null = null;
  readonly toggleDevTools = vi.fn<() => void>();
  readonly reload = vi.fn<() => void>();
  readonly reloadIgnoringCache = vi.fn<() => void>();
  readonly send = vi.fn((channel: string, payload: unknown) => {
    electronState.dispatchRendererEvent(channel, payload);
  });

  on(event: string, listener: (...args: unknown[]) => void): this {
    this.emitter.on(event, listener);
    return this;
  }
  once(event: string, listener: (...args: unknown[]) => void): this {
    this.emitter.once(event, listener);
    return this;
  }
  getType(): "window" | "webview" {
    return "window";
  }
  off(event: string, listener: (...args: unknown[]) => void): this {
    this.emitter.off(event, listener);
    return this;
  }
  emit(event: string, ...args: Array<unknown>): boolean {
    return this.emitter.emit(event, ...args);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }
  isCrashed(): boolean {
    return false;
  }
  isDevToolsFocused(): boolean {
    return this.devToolsFocused;
  }
}

/** A browser tile's page inside `hostWebContents`. */
class FakeGuestContents extends FakeAppContents {
  override getType(): "webview" {
    return "webview";
  }

  readonly hostWebContents: FakeAppContents;
  readonly devToolsWebContents = null;

  constructor(host: FakeAppContents) {
    super();
    this.hostWebContents = host;
  }
}

/** A registered (or inspector) `BrowserWindow` with an observable app webContents. */
class FakeAppWindow
  extends electronState.MockBrowserWindow
  implements MenuManagedWindow
{
  focused = false;
  destroyed = false;
  parent: FakeAppWindow | null = null;
  readonly webContents = new FakeAppContents();

  isDestroyed(): boolean {
    return this.destroyed;
  }
  isFocused(): boolean {
    return this.focused;
  }
  getParentWindow(): FakeAppWindow | null {
    return this.parent;
  }
  setMenu(_menu: Electron.Menu): void {}
  setMenuBarVisibility(_visible: boolean): void {}
}

class AppWindowRegistry extends EventEmitter implements MenuWindowRegistry {
  private readonly entries: ReadonlyArray<{
    readonly windowId: string;
    readonly window: FakeAppWindow;
  }>;
  private readonly mruId: string | null;

  constructor(
    entries: ReadonlyArray<{
      readonly windowId: string;
      readonly window: FakeAppWindow;
    }>,
    mruId: string | null,
  ) {
    super();
    this.entries = entries;
    this.mruId = mruId;
  }

  async create(_options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    return "window-created";
  }
  closeById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }
  minimizeById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }
  zoomById(_windowId: string): Promise<void> {
    return Promise.resolve();
  }
  focusById(_windowId: string): boolean {
    return false;
  }
  list(): readonly WindowSummary[] {
    return this.entries.map((entry) => ({
      windowId: entry.windowId,
      title: entry.windowId,
      isFocused: entry.window.isFocused(),
      isVisible: true,
    }));
  }
  records(): readonly MenuWindowRecord[] {
    return this.entries;
  }
  mostRecentlyFocusedId(): string | null {
    return this.mruId;
  }
}

function createController(options: {
  readonly registry: MenuWindowRegistry;
  readonly host: FakeHost;
  readonly authSession: DesktopAuthSession;
  readonly perWindowState: IpcPerWindowState;
  readonly dispatchRendererCommand: (
    command: MenuCommandId,
    hostUpdateVersion: string | null,
  ) => boolean;
}): MenuController {
  return new MenuController({
    appName: "Traycer",
    platform: "darwin",
    windowRegistry: options.registry,
    host: options.host,
    authSession: options.authSession,
    perWindowState: options.perWindowState,
    tray: null,
    zoomController: new FakeZoomController(),
    dispatchRendererCommand: options.dispatchRendererCommand,
    reloadBrowserTab: () => false,
    checkForUpdates: () => Promise.resolve(),
    // The managed default: existing fixtures using this helper are not
    // about the `offerRestartHost` mechanism, so lanes are active.
    localHostLanes: new FakeLocalHostLanes(true, false),
  });
}

function menuItem(label: string): CapturedMenuItem {
  return menuItemInTopLevel("File", label);
}

function windowMenuItem(label: string): CapturedMenuItem {
  return menuItemInTopLevel("Window", label);
}

function menuItemInTopLevel(
  topLevelLabel: string,
  label: string,
): CapturedMenuItem {
  const template = electronState.lastTemplate;
  if (template === null) {
    throw new Error("menu template missing");
  }
  const topLevel = template.find((item) => item.label === topLevelLabel);
  const item = topLevel?.submenu?.find((entry) => entry.label === label);
  if (item === undefined) {
    throw new Error(`menu item ${topLevelLabel}/${label} missing`);
  }
  return item;
}

function runControllerCommand(
  controller: MenuController,
  command: MenuCommandId,
  senderWindow: MenuManagedWindow | null,
  hostUpdateVersion: string | null,
): void {
  const handleCommand = Reflect.get(controller, "handleCommand");
  if (typeof handleCommand !== "function") {
    throw new Error("handleCommand missing");
  }
  handleCommand.call(controller, command, senderWindow, hostUpdateVersion);
}

function createReloadIpcHarness(window: FakeAppWindow): {
  readonly report: (fact: unknown) => void;
  readonly invoke: (request: unknown) => void;
} {
  type SyncHandler = Parameters<RunnerIpcBridge["handleSync"]>[1];
  type InvokeHandler = Parameters<RunnerIpcBridge["handleInvoke"]>[1];
  const syncHandlers = new Map<string, SyncHandler>();
  const invokeHandlers = new Map<string, InvokeHandler>();
  const bridge: Pick<
    RunnerIpcBridge,
    "handleSync" | "handleInvoke" | "resolveSenderWindowId"
  > = {
    handleSync: (channel, handler) => {
      syncHandlers.set(channel, handler);
    },
    handleInvoke: (channel, handler) => {
      invokeHandlers.set(channel, handler);
    },
    resolveSenderWindowId: () => "window-a",
  };
  registerMenuIpc(bridge as never);
  const sync = syncHandlers.get(RunnerHostInvoke.menuExecuteItem);
  const invoke = invokeHandlers.get(RunnerHostInvoke.menuExecuteItem);
  if (sync === undefined || invoke === undefined) {
    throw new Error("window reload IPC handlers missing");
  }
  electronState.configureMenuIpc(
    (fact) => sync({ sender: window.webContents } as never, fact),
    (request) => invoke({ sender: window.webContents } as never, request, null),
  );
  return {
    report: (fact) => {
      sync({ sender: window.webContents } as never, fact);
    },
    invoke: (request) => {
      invoke({ sender: window.webContents } as never, request, null);
    },
  };
}

/**
 * App windows whose pages each hold a guest's keyboard focus, as the card over
 * a page waiting on `prompt()` or the key catcher reports it. `addWindow`
 * registers another and tells the controller through the registry's `change`.
 */
function heldGuestWindows(platform: NodeJS.Platform): {
  readonly window: FakeAppWindow;
  readonly guest: FakeGuestContents;
  readonly controller: MenuController;
  readonly addWindow: (windowId: string) => {
    readonly window: FakeAppWindow;
    readonly guest: FakeGuestContents;
  };
} {
  const records: { windowId: string; window: FakeAppWindow }[] = [];
  const pages: FakeAppContents[] = [];
  electronState.getAllWebContents.mockReturnValue(pages);
  const registry = new AppWindowRegistry(records, "window-a");
  const addWindow = (windowId: string) => {
    const window = new FakeAppWindow();
    const guest = new FakeGuestContents(window.webContents);
    pages.push(window.webContents, guest);
    noteHeldGuestFocus(guest, true);
    records.push({ windowId, window });
    registry.emit("change");
    return { window, guest };
  };
  const first = addWindow("window-a");
  const controller = new MenuController({
    appName: "Traycer",
    platform,
    windowRegistry: registry,
    host: new FakeHost(),
    authSession: new DesktopAuthSession(),
    perWindowState: new PerWindowState(null),
    tray: null,
    zoomController: new FakeZoomController(),
    dispatchRendererCommand: () => true,
    reloadBrowserTab: () => false,
    checkForUpdates: () => Promise.resolve(),
    localHostLanes: new FakeLocalHostLanes(true, false),
  });
  controller.install();
  return { ...first, controller, addWindow };
}

type Modifier = "control" | "meta" | "shift";

/** A key-down reaching the app page; true when main claimed it. */
function pressOnAppPage(
  window: FakeAppWindow,
  key: string,
  code: string,
  modifiers: readonly Modifier[],
): boolean {
  const preventDefault = vi.fn();
  window.webContents.emit(
    "before-input-event",
    { preventDefault },
    keyDown(key, code, modifiers),
  );
  return preventDefault.mock.calls.length > 0;
}

/** The person's key-down, as Electron's `before-input-event` gives it. */
function keyDown(
  key: string,
  code: string,
  modifiers: readonly Modifier[],
): Input {
  return {
    ...personKey(key, code),
    control: modifiers.includes("control"),
    meta: modifiers.includes("meta"),
    shift: modifiers.includes("shift"),
  };
}

/**
 * `heldGuestWindows`' guest as a tile no longer held, whose page has the
 * window's keyboard focus until `focusAppPage` moves it to the app page.
 */
function focusedTile(platform: NodeJS.Platform): {
  readonly window: FakeAppWindow;
  readonly guest: FakeGuestContents;
  readonly controller: MenuController;
  readonly focusAppPage: () => void;
} {
  const { window, guest, controller } = heldGuestWindows(platform);
  noteHeldGuestFocus(guest, false);
  const guestFrame = {};
  const appFrame = {};
  window.webContents.focusedFrame = guestFrame;
  electronState.fromFrame.mockImplementation((frame: unknown) =>
    frame === guestFrame
      ? guest
      : frame === appFrame
        ? window.webContents
        : undefined,
  );
  return {
    window,
    guest,
    controller,
    focusAppPage: () => {
      window.webContents.focusedFrame = appFrame;
    },
  };
}

/**
 * Fires an item's accelerator in `window`, as the native menu does for a key
 * its page left unconsumed.
 */
function fireAccelerator(
  topLevel: string,
  label: string,
  window: FakeAppWindow,
): void {
  menuItemInTopLevel(topLevel, label).click?.({}, window, {
    triggeredByAccelerator: true,
  });
}

function requestIdFromCommand(payload: unknown): string {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("reloadRequestId" in payload) ||
    typeof payload.reloadRequestId !== "string"
  ) {
    throw new Error("reload request id missing");
  }
  return payload.reloadRequestId;
}

describe("MenuController", () => {
  beforeEach(() => {
    electronState.setApplicationMenu.mockClear();
    electronState.onApp.mockClear();
    electronState.offApp.mockClear();
    electronState.getAllWindows.mockClear();
    electronState.getAllWindows.mockReturnValue([]);
    electronState.getFocusedWindow.mockReset();
    electronState.getFocusedWindow.mockReturnValue(null);
    electronState.fromFrame.mockReset();
    electronState.fromFrame.mockReturnValue(undefined);
    electronState.getAllWebContents.mockReset();
    electronState.getAllWebContents.mockReturnValue([]);
    configState.canOpenDevTools = true;
    electronState.lastTemplate = null;
    electronState.showMessageBox.mockReset();
    electronState.resetIpc();
  });

  it.each([false, true])(
    "reloads clean windows directly with ignoreCache=%s, including after dirty clears",
    (ignoreCache) => {
      const window = new FakeAppWindow();
      const controller = createController({
        registry: new AppWindowRegistry(
          [{ windowId: "window-a", window }],
          "window-a",
        ),
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        dispatchRendererCommand: () => true,
      });
      const ipc = createReloadIpcHarness(window);
      controller.install();

      runControllerCommand(
        controller,
        ignoreCache ? "view.forceReload" : "view.reload",
        window,
        null,
      );
      expect(window.webContents.reload).toHaveBeenCalledTimes(
        ignoreCache ? 0 : 1,
      );
      expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledTimes(
        ignoreCache ? 1 : 0,
      );

      ipc.report({ kind: "windowReloadDirty", dirty: true });
      ipc.report({ kind: "windowReloadDirty", dirty: false });
      runControllerCommand(
        controller,
        ignoreCache ? "view.forceReload" : "view.reload",
        window,
        null,
      );

      expect(window.webContents.reload).toHaveBeenCalledTimes(
        ignoreCache ? 0 : 2,
      );
      expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledTimes(
        ignoreCache ? 2 : 0,
      );
      expect(electronState.showMessageBox).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  it.each([false, true])(
    "sends dirty reload requests to the live renderer and honors confirm with ignoreCache=%s",
    (ignoreCache) => {
      const window = new FakeAppWindow();
      const controller = createController({
        registry: new AppWindowRegistry(
          [{ windowId: "window-a", window }],
          "window-a",
        ),
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        dispatchRendererCommand: () => true,
      });
      const ipc = createReloadIpcHarness(window);
      ipc.report({ kind: "windowReloadDirty", dirty: true });
      ipc.report({ kind: "windowReloadDialogAvailable", available: true });
      controller.install();

      runControllerCommand(
        controller,
        ignoreCache ? "view.forceReload" : "view.reload",
        window,
        null,
      );

      const command = window.webContents.send.mock.calls[0]?.[1];
      expect(command).toEqual({
        command: ignoreCache ? "view.forceReload" : "view.reload",
        windowId: "window-a",
        reloadRequestId: expect.any(String),
      });
      expect(electronState.showMessageBox).not.toHaveBeenCalled();
      expect(window.webContents.reload).not.toHaveBeenCalled();
      expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();

      ipc.invoke({
        kind: "windowReloadDecision",
        requestId: requestIdFromCommand(command),
        decision: "confirm",
      });

      expect(window.webContents.reload).toHaveBeenCalledTimes(
        ignoreCache ? 0 : 1,
      );
      expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledTimes(
        ignoreCache ? 1 : 0,
      );
      runControllerCommand(
        controller,
        ignoreCache ? "view.forceReload" : "view.reload",
        window,
        null,
      );
      ipc.invoke({
        kind: "windowReloadDecision",
        requestId: requestIdFromCommand(
          window.webContents.send.mock.calls.at(-1)?.[1],
        ),
        decision: "cancel",
      });
      expect(window.webContents.reload).toHaveBeenCalledTimes(
        ignoreCache ? 0 : 1,
      );
      expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledTimes(
        ignoreCache ? 1 : 0,
      );
      expect(electronState.showMessageBox).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  it("routes an in-transit preload request without a React handler to the native prompt", () => {
    const window = new FakeAppWindow();
    const controller = createController({
      registry: new AppWindowRegistry(
        [{ windowId: "window-a", window }],
        "window-a",
      ),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand: () => true,
    });
    createReloadIpcHarness(window);
    const menu = buildMenuBridge().menu;
    const dialogResult = Promise.withResolvers<{ response: number }>();
    electronState.showMessageBox.mockReturnValue(dialogResult.promise);
    menu.setWindowReloadDirty(true);
    menu.setWindowReloadDialogAvailable(true);
    controller.install();

    runControllerCommand(controller, "view.forceReload", window, null);

    const request = window.webContents.send.mock.calls[0]?.[1];
    expect(request).toMatchObject({
      command: "view.forceReload",
      windowId: "window-a",
      reloadRequestId: expect.any(String),
    });
    expect(electronState.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      window,
      {
        type: "warning",
        message: "You have unsynced changes.",
        detail: "They'll be discarded if you reload this window now.",
        buttons: ["Discard changes and reload", "Keep open"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      },
    );
    expect(window.webContents.send.mock.calls.at(-1)?.[1]).toEqual({
      command: "view.cancelReload",
      windowId: "window-a",
      reloadRequestId: requestIdFromCommand(request),
    });
    expect(window.webContents.reload).not.toHaveBeenCalled();
    expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();

    dialogResult.resolve({ response: 1 });
    return dialogResult.promise.then(() => {
      expect(window.webContents.reload).not.toHaveBeenCalled();
      expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();
      controller.dispose();
    });
  });

  it.each([
    { ignoreCache: false, route: "withdrawn" },
    { ignoreCache: true, route: "withdrawn" },
    { ignoreCache: false, route: "in-transit" },
    { ignoreCache: true, route: "in-transit" },
    { ignoreCache: false, route: "unresponsive", response: 0 },
    { ignoreCache: true, route: "unresponsive", response: 1 },
  ])(
    "uses the owning window's native prompt when the renderer is unavailable (ignoreCache=$ignoreCache, route=$route, response=$response)",
    ({ ignoreCache, route, response = 0 }) => {
      const window = new FakeAppWindow();
      const controller = createController({
        registry: new AppWindowRegistry(
          [{ windowId: "window-a", window }],
          "window-a",
        ),
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        dispatchRendererCommand: () => true,
      });
      const ipc = createReloadIpcHarness(window);
      const dialogResult = Promise.withResolvers<{ response: number }>();
      electronState.showMessageBox.mockReturnValue(dialogResult.promise);
      ipc.report({ kind: "windowReloadDialogAvailable", available: true });
      ipc.report({ kind: "windowReloadDirty", dirty: true });
      controller.install();

      if (route === "in-transit") {
        runControllerCommand(
          controller,
          ignoreCache ? "view.forceReload" : "view.reload",
          window,
          null,
        );
        const command = window.webContents.send.mock.calls[0]?.[1];
        ipc.invoke({
          kind: "windowReloadDecision",
          requestId: requestIdFromCommand(command),
          decision: "unavailable",
        });
      } else if (route === "withdrawn") {
        // The renderer had registered, then withdrew after React was torn down.
        ipc.report({ kind: "windowReloadDialogAvailable", available: false });
        runControllerCommand(
          controller,
          ignoreCache ? "view.forceReload" : "view.reload",
          window,
          null,
        );
      } else {
        window.webContents.emit("unresponsive");
        runControllerCommand(
          controller,
          ignoreCache ? "view.forceReload" : "view.reload",
          window,
          null,
        );
      }

      expect(electronState.showMessageBox).toHaveBeenCalledExactlyOnceWith(
        window,
        {
          type: "warning",
          message: "You have unsynced changes.",
          detail: "They'll be discarded if you reload this window now.",
          buttons: ["Discard changes and reload", "Keep open"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        },
      );
      if (route === "in-transit") {
        const cancellation = window.webContents.send.mock.calls.at(-1)?.[1];
        expect(cancellation).toEqual({
          command: "view.cancelReload",
          windowId: "window-a",
          reloadRequestId: expect.any(String),
        });
        expect(requestIdFromCommand(cancellation)).toBe(
          requestIdFromCommand(window.webContents.send.mock.calls[0]?.[1]),
        );
      }

      dialogResult.resolve({ response });
      return dialogResult.promise.then(() => {
        expect(window.webContents.reload).toHaveBeenCalledTimes(
          response === 0 && !ignoreCache ? 1 : 0,
        );
        expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledTimes(
          response === 0 && ignoreCache ? 1 : 0,
        );
        controller.dispose();
      });
    },
  );

  it("runs Reload for its Ctrl+R off macOS on the guest the app page holds", () => {
    const { window, guest, controller } = heldGuestWindows("linux");

    expect(pressOnAppPage(window, "r", "KeyR", ["control"])).toBe(true);

    expect(guest.reload).toHaveBeenCalledOnce();
    expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();
    controller.dispose();
  });

  // As the native accelerators read it: Colemak types R on the key where US
  // has S, and P where US has R.
  it("reads Reload's key by the letter it types, not where it sits", () => {
    const { window, guest, controller } = heldGuestWindows("linux");

    expect(pressOnAppPage(window, "r", "KeyS", ["control"])).toBe(true);
    expect(pressOnAppPage(window, "p", "KeyR", ["control"])).toBe(false);

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("runs Reload once, after the earlier keys, for a Ctrl+R held while focus is handed back", () => {
    const { window, guest, controller } = heldGuestWindows("linux");
    // Agent-focus's contract (`noteAppKeyHolder`): the person's keys are
    // held for a hand-back, and sent on through the debugger.
    noteAppKeyHolder(window.webContents, (input) => !isFromDebugger(input));
    const sentOn = (input: Input): void => {
      window.webContents.emit(
        "before-input-event",
        { preventDefault: () => undefined },
        input,
      );
    };

    expect(pressOnAppPage(window, "a", "KeyA", [])).toBe(false);
    expect(pressOnAppPage(window, "r", "KeyR", ["control"])).toBe(false);
    expect(guest.reload).not.toHaveBeenCalled();
    sentOn(debuggerKey("a", "KeyA"));
    expect(guest.reload).not.toHaveBeenCalled();
    sentOn({ ...debuggerKey("r", "KeyR"), control: true });
    expect(guest.reload).toHaveBeenCalledOnce();

    noteAppKeyHolder(window.webContents, null);
    controller.dispose();
  });

  it("runs Reload for a window registered after install", () => {
    const { addWindow, controller } = heldGuestWindows("linux");
    const later = addWindow("window-b");

    expect(pressOnAppPage(later.window, "r", "KeyR", ["control"])).toBe(true);

    expect(later.guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  // The native menu's accelerator runs these for the app page's key, and its
  // click reloads the held guest (`reload-focused-page.test.ts`).
  it.each([
    ["linux", "Force reload", "R", ["control", "shift"]],
    ["darwin", "Reload", "r", ["meta"]],
  ] as const)(
    "on %s, leaves %s's key to the native menu",
    (platform, _label, key, modifiers) => {
      const { window, guest, controller } = heldGuestWindows(platform);

      expect(pressOnAppPage(window, key, "KeyR", modifiers)).toBe(false);

      expect(guest.reload).not.toHaveBeenCalled();
      expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  it("leaves typing, and Ctrl+R in a focused terminal or composer, to the app page", () => {
    const { window, guest, controller } = heldGuestWindows("linux");

    expect(pressOnAppPage(window, "r", "KeyR", [])).toBe(false);
    expect(pressOnAppPage(window, "R", "KeyR", ["shift"])).toBe(false);
    noteHeldGuestFocus(guest, false);
    expect(pressOnAppPage(window, "r", "KeyR", ["control"])).toBe(false);

    expect(guest.reload).not.toHaveBeenCalled();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("drops a tab's late Reload after focus moves to another tab", () => {
    const { window, guest, controller } = focusedTile("linux");
    const other = new FakeGuestContents(window.webContents);
    const otherFrame = {};
    recordTabReloadKey(keyDown("r", "KeyR", ["control"]), guest.id, "linux");
    window.webContents.focusedFrame = otherFrame;
    electronState.fromFrame.mockReturnValue(other);

    fireAccelerator("View", "Reload", window);

    expect(other.reload).not.toHaveBeenCalled();
    expect(guest.reload).not.toHaveBeenCalled();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each([1, 2])(
    "drops %s late Force reload callbacks after focus moves from the receiving tab to the app page",
    (presses) => {
      const { window, guest, controller, focusAppPage } = focusedTile("linux");
      const key = keyDown("R", "KeyR", ["control", "shift"]);
      for (let press = 0; press < presses; press++) {
        recordTabReloadKey(key, guest.id, "linux");
      }
      focusAppPage();

      for (let press = 0; press < presses; press++) {
        fireAccelerator("View", "Force reload", window);
      }

      expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();
      expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  it("runs Reload for a tab's Ctrl+R its page left", () => {
    const { window, guest, controller } = focusedTile("linux");
    recordTabReloadKey(keyDown("r", "KeyR", ["control"]), guest.id, "linux");

    fireAccelerator("View", "Reload", window);

    expect(guest.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("runs Reload for nothing on the app page's Ctrl+R with a tab open, and Force reload on the app page's key", () => {
    const { window, guest, controller, focusAppPage } = focusedTile("linux");
    recordTabReloadKey(
      keyDown("R", "KeyR", ["control", "shift"]),
      guest.id,
      "linux",
    );
    focusAppPage();

    fireAccelerator("View", "Reload", window);
    pressOnAppPage(window, "R", "KeyR", ["control", "shift"]);
    fireAccelerator("View", "Force reload", window);

    expect(guest.reload).not.toHaveBeenCalled();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("lets a popup answer its own Force reload after a tab kept the earlier key", () => {
    const { window, guest, controller } = focusedTile("linux");
    recordTabReloadKey(
      keyDown("R", "KeyR", ["control", "shift"]),
      guest.id,
      "linux",
    );
    const popup = new FakeAppWindow();
    const created = electronState.onApp.mock.calls.find(
      ([event]) => event === "web-contents-created",
    )?.[1];
    if (typeof created !== "function")
      throw new Error("Popup key listener missing");
    created({}, popup.webContents);
    pressOnAppPage(popup, "R", "KeyR", ["control", "shift"]);

    fireAccelerator("View", "Force reload", popup);

    expect(popup.webContents.reloadIgnoringCache).toHaveBeenCalledOnce();
    expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();
    expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each(["linux", "win32"] as const)(
    "reloads a focused browser popup from the keyboard menu on %s",
    (platform) => {
      const { window, guest, controller } = focusedTile(platform);
      const popup = new FakeAppWindow();
      popup.focused = true;
      window.focused = false;
      registerBrowserViewWebContents(popup.webContents);

      fireAccelerator("View", "Reload", popup);

      expect(popup.webContents.reload).toHaveBeenCalledOnce();
      expect(window.webContents.reload).not.toHaveBeenCalled();
      expect(guest.reload).not.toHaveBeenCalled();
      popup.webContents.emit("destroyed");
      controller.dispose();
    },
  );

  it("runs Reload clicked in the menu with the app page focused", () => {
    const { window, controller, focusAppPage } = focusedTile("linux");
    focusAppPage();

    menuItemInTopLevel("View", "Reload").click?.({}, window, {
      triggeredByAccelerator: false,
    });

    expect(window.webContents.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("preserves a pending approval after a failed load and resets on replacement or process loss", () => {
    const window = new FakeAppWindow();
    const registry = new AppWindowRegistry(
      [{ windowId: "window-a", window }],
      "window-a",
    );
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand: () => true,
    });
    const ipc = createReloadIpcHarness(window);
    controller.install();

    ipc.report({ kind: "windowReloadDialogAvailable", available: true });
    ipc.report({ kind: "windowReloadDirty", dirty: true });
    runControllerCommand(controller, "view.reload", window, null);
    window.webContents.emit("did-fail-load", {}, -2, "failed", "", true);

    const requestId = requestIdFromCommand(
      window.webContents.send.mock.calls[0]?.[1],
    );
    ipc.invoke({
      kind: "windowReloadDecision",
      requestId,
      decision: "confirm",
    });
    expect(window.webContents.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();

    ipc.report({ kind: "windowReloadDirty", dirty: true });
    ipc.report({ kind: "windowReloadDialogAvailable", available: true });
    window.webContents.emit("did-navigate", {}, "https://traycer.test/");
    runControllerCommand(controller, "view.forceReload", window, null);
    expect(window.webContents.reloadIgnoringCache).toHaveBeenCalledOnce();

    ipc.report({ kind: "windowReloadDirty", dirty: true });
    ipc.report({ kind: "windowReloadDialogAvailable", available: true });
    window.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    runControllerCommand(controller, "view.reload", window, null);
    expect(window.webContents.reload).toHaveBeenCalledTimes(2);
    expect(electronState.showMessageBox).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("ignores a stale confirmation after replacement even when the cache mode changes", () => {
    const window = new FakeAppWindow();
    const controller = createController({
      registry: new AppWindowRegistry(
        [{ windowId: "window-a", window }],
        "window-a",
      ),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand: () => true,
    });
    const ipc = createReloadIpcHarness(window);
    ipc.report({ kind: "windowReloadDirty", dirty: true });
    ipc.report({ kind: "windowReloadDialogAvailable", available: true });
    controller.install();

    runControllerCommand(controller, "view.forceReload", window, null);
    const staleRequestId = requestIdFromCommand(
      window.webContents.send.mock.calls.at(-1)?.[1],
    );
    window.webContents.emit("did-navigate", {}, "https://traycer.test/new");

    ipc.report({ kind: "windowReloadDirty", dirty: true });
    ipc.report({ kind: "windowReloadDialogAvailable", available: true });
    runControllerCommand(controller, "view.reload", window, null);
    const currentRequestId = requestIdFromCommand(
      window.webContents.send.mock.calls.at(-1)?.[1],
    );
    expect(currentRequestId).not.toBe(staleRequestId);

    ipc.invoke({
      kind: "windowReloadDecision",
      requestId: staleRequestId,
      decision: "confirm",
    });
    expect(window.webContents.reload).not.toHaveBeenCalled();
    expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();

    ipc.invoke({
      kind: "windowReloadDecision",
      requestId: currentRequestId,
      decision: "confirm",
    });
    expect(window.webContents.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reloadIgnoringCache).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("rebuilds when window, auth, host, or per-window state changes", () => {
    const registry = new FakeWindowRegistry();
    const host = new FakeHost();
    const authSession = new DesktopAuthSession();
    const perWindowState = new PerWindowState(null);
    const controller = createController({
      registry,
      host,
      authSession,
      perWindowState,
      dispatchRendererCommand: () => true,
    });

    controller.install();
    expect(electronState.setApplicationMenu).toHaveBeenCalledTimes(1);

    registry.emitChange();
    host.setSnapshot({
      hostId: "host-a",
      websocketUrl: "ws://127.0.0.1:9000/rpc",
      version: "0.1.0",
      pid: 123,
      systemHostName: "host-a",
      displayName: "host-a",
      availability: "available",
    });
    authSession.set({
      status: "signed-in",
      token: "token",
      profile: {
        userId: "test-user",
        userName: "Test User",
        email: "test@example.com",
      },
      credentialVersion: 0,
    } satisfies DesktopAuthSessionSnapshot);
    perWindowState.update("window-a", {
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    expect(electronState.setApplicationMenu).toHaveBeenCalledTimes(5);
    controller.dispose();
  });

  it("keeps Linux native menu bars hidden across menu rebuilds", () => {
    const registry = new FakeWindowRegistry();
    const controller = new MenuController({
      appName: "Traycer",
      platform: "linux",
      windowRegistry: registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      tray: null,
      zoomController: new FakeZoomController(),
      dispatchRendererCommand: () => true,
      reloadBrowserTab: () => false,
      checkForUpdates: () => Promise.resolve(),
      localHostLanes: new FakeLocalHostLanes(true, false),
    });

    controller.install();
    registry.emitChange();

    expect(registry.window.menuBarVisibilityCalls).toEqual([false, false]);
    expect(registry.window.menus).toHaveLength(2);
    controller.dispose();
  });

  it("broadcasts menu changes to live renderer windows after a rebuild", () => {
    const liveSend = vi.fn();
    const destroyedSend = vi.fn();
    electronState.getAllWindows.mockReturnValue([
      {
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send: liveSend },
      },
      {
        isDestroyed: () => true,
        webContents: { isDestroyed: () => false, send: destroyedSend },
      },
    ]);
    const controller = new MenuController({
      appName: "Traycer",
      platform: "linux",
      windowRegistry: new FakeWindowRegistry(),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      tray: null,
      zoomController: new FakeZoomController(),
      dispatchRendererCommand: () => true,
      reloadBrowserTab: () => false,
      checkForUpdates: () => Promise.resolve(),
      localHostLanes: new FakeLocalHostLanes(true, false),
    });

    controller.install();

    expect(liveSend).toHaveBeenCalledWith(RunnerHostEvent.menuChanged);
    expect(destroyedSend).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("dispatches Close tab through the renderer command path", () => {
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry: new FakeWindowRegistry(),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState,
      dispatchRendererCommand,
    });

    controller.install();
    const closeTab = menuItem("Close tab");
    expect(closeTab.enabled).toBe(true);
    closeTab.click?.(null, null, { triggeredByAccelerator: false });

    expect(dispatchRendererCommand).toHaveBeenCalledWith("epic.closeTab", null);
    controller.dispose();
  });

  // Cold-review #3 / review finding 5: the version dispatched with
  // `host.installUpdate` is the value captured into the tray item callback
  // when the row was labelled - not live MenuController state - so a stale
  // open-menu click after presentation moves on still pins the version the
  // user saw.
  it("dispatches host.installUpdate with the version captured by the tray item callback", () => {
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry: new FakeWindowRegistry(),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });
    controller.install();
    // Live controller state may already disagree with the captured click.
    controller.setHostUpdateAvailableVersion("1.7.0-rc.9");

    runControllerCommand(controller, "host.installUpdate", null, "1.6.0-rc.1");

    expect(dispatchRendererCommand).toHaveBeenCalledWith(
      "host.installUpdate",
      "1.6.0-rc.1",
    );
    controller.dispose();
  });

  it("dispatches host.installUpdate with null when the item callback captured no version", () => {
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry: new FakeWindowRegistry(),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });
    controller.install();
    controller.setHostUpdateAvailableVersion("1.6.0-rc.1");

    runControllerCommand(controller, "host.installUpdate", null, null);

    expect(dispatchRendererCommand).toHaveBeenCalledWith(
      "host.installUpdate",
      null,
    );
    controller.dispose();
  });

  // Stale open-menu capture of version A after presentation moves to B is
  // covered end-to-end at the tray boundary in tray.test.ts (DesktopTrayController
  // private fields make a real tray fixture impractical here). The cases above
  // prove MenuController dispatches the callback-captured version rather than
  // live hostUpdateAvailableVersion.

  // Every host status broadcast sets the version, moved or not. A rebuild
  // replaces the native menu and, off macOS, every window's menu, tells every
  // window to fetch it again, and rebuilds the tray: none of it for a version
  // that did not move.
  describe("setHostUpdateAvailableVersion", () => {
    function observedController() {
      const sends = vi.fn();
      electronState.getAllWindows.mockReturnValue([
        {
          isDestroyed: () => false,
          webContents: { isDestroyed: () => false, send: sends },
        },
      ]);
      const presentations: DesktopTrayPresentation[] = [];
      // The tray's constructor opens a native tray, which this suite cannot
      // host: the prototype carries the real type, and the two methods the
      // controller calls record what it was told.
      const tray: DesktopTrayController = Object.assign(
        Object.create(DesktopTrayController.prototype),
        {
          setCommandHandler: (): void => undefined,
          setPresentation: (presentation: DesktopTrayPresentation): void => {
            presentations.push(presentation);
          },
        },
      );
      const registry = new FakeWindowRegistry();
      const controller = new MenuController({
        appName: "Traycer",
        platform: "linux",
        windowRegistry: registry,
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        tray,
        zoomController: new FakeZoomController(),
        dispatchRendererCommand: () => true,
        reloadBrowserTab: () => false,
        checkForUpdates: () => Promise.resolve(),
        localHostLanes: new FakeLocalHostLanes(true, false),
      });
      controller.install();
      /** Everything one rebuild does, counted. */
      const builds = () => ({
        applicationMenus: electronState.setApplicationMenu.mock.calls.length,
        windowMenus: registry.window.menus.length,
        menuChangedSends: sends.mock.calls.length,
        trayPresentations: presentations.length,
      });
      return { controller, presentations, builds };
    }

    it("builds nothing for the version it already holds", () => {
      const { controller, builds } = observedController();
      controller.setHostUpdateAvailableVersion("1.7.0");
      const afterFirst = builds();

      controller.setHostUpdateAvailableVersion("1.7.0");
      controller.setHostUpdateAvailableVersion("1.7.0");

      expect(builds()).toEqual(afterFirst);
      controller.dispose();
    });

    it("rebuilds once for a different version, with it in the tray", () => {
      const { controller, presentations, builds } = observedController();
      controller.setHostUpdateAvailableVersion("1.7.0");
      const before = builds();

      controller.setHostUpdateAvailableVersion("1.8.0");

      expect(builds()).toEqual({
        applicationMenus: before.applicationMenus + 1,
        windowMenus: before.windowMenus + 1,
        menuChangedSends: before.menuChangedSends + 1,
        trayPresentations: before.trayPresentations + 1,
      });
      expect(presentations.at(-1)?.hostUpdateAvailableVersion).toBe("1.8.0");
      controller.dispose();
    });

    it("builds nothing for null after install, and twice for null to a version and back", () => {
      const { controller, presentations, builds } = observedController();
      const installed = builds();

      controller.setHostUpdateAvailableVersion(null);
      expect(builds()).toEqual(installed);

      controller.setHostUpdateAvailableVersion("1.7.0");
      controller.setHostUpdateAvailableVersion(null);

      expect(builds()).toEqual({
        applicationMenus: installed.applicationMenus + 2,
        windowMenus: installed.windowMenus + 2,
        menuChangedSends: installed.menuChangedSends + 2,
        trayPresentations: installed.trayPresentations + 2,
      });
      expect(presentations.at(-1)?.hostUpdateAvailableVersion).toBeNull();
      controller.dispose();
    });
  });

  it("dispatches Restart host through the renderer confirmation path", () => {
    const host = new FakeHost();
    const registry = new FakeWindowRegistry();
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry,
      host,
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    runControllerCommand(controller, "host.restart", null, null);

    expect(dispatchRendererCommand).toHaveBeenCalledWith("host.restart", null);
    expect(host.respawnCalls).toBe(0);
    expect(registry.createRequests).toEqual([]);
    controller.dispose();
  });

  it("opens a window and retries Restart host when no renderer is available", async () => {
    const host = new FakeHost();
    const registry = new EmptyWindowRegistry(null);
    const dispatchRendererCommand = vi
      .fn<(_command: MenuCommandId) => boolean>()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const controller = createController({
      registry,
      host,
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    runControllerCommand(controller, "host.restart", null, null);
    await Promise.resolve();

    expect(registry.createRequests).toEqual([
      { initialRoute: null, beforeLoad: null },
    ]);
    expect(dispatchRendererCommand).toHaveBeenCalledTimes(2);
    expect(dispatchRendererCommand).toHaveBeenNthCalledWith(
      1,
      "host.restart",
      null,
    );
    expect(dispatchRendererCommand).toHaveBeenNthCalledWith(
      2,
      "host.restart",
      null,
    );
    expect(host.respawnCalls).toBe(0);
    controller.dispose();
  });

  it("logs when Restart host opens a window but still has no renderer target", async () => {
    const host = new FakeHost();
    const registry = new EmptyWindowRegistry(null);
    const dispatchRendererCommand = vi.fn(() => false);
    const controller = createController({
      registry,
      host,
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    vi.mocked(log.warn).mockClear();
    runControllerCommand(controller, "host.restart", null, null);
    await Promise.resolve();
    await Promise.resolve();

    expect(registry.createRequests).toEqual([
      { initialRoute: null, beforeLoad: null },
    ]);
    expect(dispatchRendererCommand).toHaveBeenCalledTimes(2);
    expect(dispatchRendererCommand).toHaveBeenNthCalledWith(
      1,
      "host.restart",
      null,
    );
    expect(dispatchRendererCommand).toHaveBeenNthCalledWith(
      2,
      "host.restart",
      null,
    );
    expect(host.respawnCalls).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      "[menu] host.restart had no renderer after opening window",
      { command: "host.restart" },
    );
    controller.dispose();
  });

  it("logs when Restart host cannot open a renderer window", async () => {
    const createError = new Error("create failed");
    const host = new FakeHost();
    const registry = new EmptyWindowRegistry(createError);
    const dispatchRendererCommand = vi.fn(() => false);
    const controller = createController({
      registry,
      host,
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    vi.mocked(log.warn).mockClear();
    runControllerCommand(controller, "host.restart", null, null);
    await Promise.resolve();
    await Promise.resolve();

    expect(registry.createRequests).toEqual([
      { initialRoute: null, beforeLoad: null },
    ]);
    expect(dispatchRendererCommand).toHaveBeenCalledTimes(1);
    expect(dispatchRendererCommand).toHaveBeenCalledWith("host.restart", null);
    expect(host.respawnCalls).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      "[menu] host.restart window creation failed",
      createError,
    );
    controller.dispose();
  });

  it("uses the main-process close path for Close window", () => {
    const registry = new FakeWindowRegistry();
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    runControllerCommand(
      controller,
      "window.closeWindow",
      registry.window,
      null,
    );

    expect(registry.closeRequests).toEqual(["window-a"]);
    expect(dispatchRendererCommand).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("uses main-process paths for Minimize and Zoom", () => {
    const registry = new FakeWindowRegistry();
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    runControllerCommand(
      controller,
      "window.minimizeWindow",
      registry.window,
      null,
    );
    runControllerCommand(
      controller,
      "window.zoomWindow",
      registry.window,
      null,
    );

    expect(registry.minimizeRequests).toEqual(["window-a"]);
    expect(registry.zoomRequests).toEqual(["window-a"]);
    expect(dispatchRendererCommand).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("routes View zoom commands through the zoom controller", async () => {
    const zoomController = new FakeZoomController();
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = new MenuController({
      appName: "Traycer",
      platform: "darwin",
      windowRegistry: new FakeWindowRegistry(),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      tray: null,
      zoomController,
      dispatchRendererCommand,
      reloadBrowserTab: () => false,
      checkForUpdates: () => Promise.resolve(),
      localHostLanes: new FakeLocalHostLanes(true, false),
    });

    controller.install();
    runControllerCommand(controller, "view.zoomIn", null, null);
    runControllerCommand(controller, "view.zoomOut", null, null);
    runControllerCommand(controller, "view.resetZoom", null, null);
    await Promise.resolve();

    expect(zoomController.requests).toEqual(["in", "out", "reset"]);
    expect(dispatchRendererCommand).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("opens fresh windows without an explicit route override", () => {
    const registry = new FakeWindowRegistry();
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand: () => true,
    });

    controller.install();
    runControllerCommand(controller, "epic.newWindow", null, null);

    expect(
      registry.createRequests.map((request) => request.initialRoute),
    ).toEqual([null]);
    controller.dispose();
  });

  it("disables renderer focused-window commands when no window is focused", () => {
    const registry = new FakeWindowRegistry();
    registry.window.focused = false;
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState,
      dispatchRendererCommand,
    });

    controller.install();

    expect(menuItem("Close tab").enabled).toBe(false);
    expect(windowMenuItem("Close window").enabled).toBe(true);

    expect(registry.closeRequests).toEqual([]);
    expect(dispatchRendererCommand).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("falls back to the MRU window for Window menu actions without a focused sender", () => {
    const registry = new FakeWindowRegistry();
    registry.window.focused = false;
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    runControllerCommand(controller, "window.minimizeWindow", null, null);
    runControllerCommand(controller, "window.zoomWindow", null, null);
    runControllerCommand(controller, "window.closeWindow", null, null);

    expect(registry.minimizeRequests).toEqual(["window-a"]);
    expect(registry.zoomRequests).toEqual(["window-a"]);
    expect(registry.closeRequests).toEqual(["window-a"]);
    expect(dispatchRendererCommand).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("swallows a synchronous command failure instead of aborting the process", () => {
    const controller = createController({
      registry: new FakeWindowRegistry(),
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand: () => true,
    });

    controller.install();
    vi.mocked(log.warn).mockClear();
    vi.mocked(app.showAboutPanel).mockImplementationOnce(() => {
      throw new Error("about panel boom");
    });

    expect(() =>
      runControllerCommand(controller, "app.about", null, null),
    ).not.toThrow();
    expect(log.warn).toHaveBeenCalledWith(
      "[menu] command threw",
      expect.objectContaining({ command: "app.about" }),
    );
    controller.dispose();
  });

  it("absorbs a rejected dispatch promise without an unhandled rejection", async () => {
    const registry = new FakeWindowRegistry();
    registry.create = () => Promise.reject(new Error("create boom"));
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand: () => true,
    });

    controller.install();
    vi.mocked(log.warn).mockClear();
    runControllerCommand(controller, "epic.newWindow", null, null);
    // Flush the microtask that runs the attached `.catch`.
    await Promise.resolve();

    expect(log.warn).toHaveBeenCalledWith(
      "[menu] epic.newWindow failed",
      expect.any(Error),
    );
    controller.dispose();
  });

  it("preserves Electron sender-window targeting for Window menu actions", () => {
    const registry = new MultiWindowRegistry();
    const dispatchRendererCommand = vi.fn(() => true);
    const controller = createController({
      registry,
      host: new FakeHost(),
      authSession: new DesktopAuthSession(),
      perWindowState: new PerWindowState(null),
      dispatchRendererCommand,
    });

    controller.install();
    expect(windowMenuItem("Close window").enabled).toBe(true);
    runControllerCommand(
      controller,
      "window.minimizeWindow",
      registry.windowB,
      null,
    );
    runControllerCommand(
      controller,
      "window.zoomWindow",
      registry.windowB,
      null,
    );
    runControllerCommand(
      controller,
      "window.closeWindow",
      registry.windowB,
      null,
    );

    expect(registry.minimizeRequests).toEqual(["window-b"]);
    expect(registry.zoomRequests).toEqual(["window-b"]);
    expect(registry.closeRequests).toEqual(["window-b"]);
    expect(dispatchRendererCommand).not.toHaveBeenCalled();
    controller.dispose();
  });

  describe("Toggle developer tools", () => {
    function installWithWindows(
      windows: ReadonlyArray<{
        readonly windowId: string;
        readonly window: FakeAppWindow;
      }>,
      mruId: string | null,
    ): MenuController {
      const controller = createController({
        registry: new AppWindowRegistry(windows, mruId),
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        dispatchRendererCommand: vi.fn(() => true),
      });
      controller.install();
      return controller;
    }

    function toggleDevTools(window: unknown): void {
      menuItemInTopLevel("Help", "Toggle developer tools").click?.(
        null,
        window,
        { triggeredByAccelerator: false },
      );
    }

    it("toggles only the sender window's app webContents, whichever window is focused", () => {
      const a = new FakeAppWindow();
      const b = new FakeAppWindow();
      a.focused = true;
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: a },
          { windowId: "window-b", window: b },
        ],
        "window-a",
      );

      toggleDevTools(b);
      expect(b.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(a.webContents.toggleDevTools).not.toHaveBeenCalled();

      toggleDevTools(a);
      expect(a.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(b.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      controller.dispose();
    });

    it("targets the parent app window when a custom inspector window sends the command", () => {
      const a = new FakeAppWindow();
      const b = new FakeAppWindow();
      a.focused = true;
      const inspector = new FakeAppWindow();
      inspector.parent = b;
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: a },
          { windowId: "window-b", window: b },
        ],
        "window-a",
      );

      toggleDevTools(inspector);

      expect(b.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(a.webContents.toggleDevTools).not.toHaveBeenCalled();
      expect(inspector.webContents.toggleDevTools).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("falls back to the focused registered window for a parentless, unregistered inspector sender", () => {
      const a = new FakeAppWindow();
      const b = new FakeAppWindow();
      b.focused = true;
      const inspector = new FakeAppWindow();
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: a },
          { windowId: "window-b", window: b },
        ],
        "window-a",
      );

      toggleDevTools(inspector);

      expect(b.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(a.webContents.toggleDevTools).not.toHaveBeenCalled();
      expect(inspector.webContents.toggleDevTools).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("uses the focused BrowserWindow when the callback window is missing", () => {
      const a = new FakeAppWindow();
      const b = new FakeAppWindow();
      const inspector = new FakeAppWindow();
      inspector.parent = a;
      electronState.getFocusedWindow.mockReturnValue(inspector);
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: a },
          { windowId: "window-b", window: b },
        ],
        "window-b",
      );

      toggleDevTools(undefined);

      expect(a.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(b.webContents.toggleDevTools).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("built-in detached app DevTools (null callback window, no focused BrowserWindow) targets the MRU app window", () => {
      const a = new FakeAppWindow();
      const b = new FakeAppWindow();
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: a },
          { windowId: "window-b", window: b },
        ],
        "window-b",
      );

      toggleDevTools(undefined);

      expect(b.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(a.webContents.toggleDevTools).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("built-in detached app DevTools picks the app whose DevTools is focused, even when another app is MRU", () => {
      const a = new FakeAppWindow();
      const b = new FakeAppWindow();
      a.webContents.devToolsFocused = true;
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: a },
          { windowId: "window-b", window: b },
        ],
        "window-b",
      );

      toggleDevTools(undefined);

      expect(a.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(b.webContents.toggleDevTools).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("swallows and logs a synchronous toggleDevTools exception", () => {
      const a = new FakeAppWindow();
      const failure = new Error("toggleDevTools boom");
      a.webContents.toggleDevTools.mockImplementation(() => {
        throw failure;
      });
      const controller = installWithWindows(
        [{ windowId: "window-a", window: a }],
        "window-a",
      );
      vi.mocked(log.warn).mockClear();

      expect(() => toggleDevTools(a)).not.toThrow();

      expect(a.webContents.toggleDevTools).toHaveBeenCalledTimes(1);
      expect(
        vi.mocked(log.warn).mock.calls.some((call) => call.includes(failure)),
      ).toBe(true);
      controller.dispose();
    });

    it("does nothing when no app window can be resolved", () => {
      const controller = installWithWindows([], null);

      expect(() => toggleDevTools(undefined)).not.toThrow();
      controller.dispose();
    });

    it("does nothing when the resolved app window or its webContents is destroyed", () => {
      const destroyedWindow = new FakeAppWindow();
      destroyedWindow.destroyed = true;
      const destroyedContents = new FakeAppWindow();
      destroyedContents.webContents.destroyed = true;
      const controller = installWithWindows(
        [
          { windowId: "window-a", window: destroyedWindow },
          { windowId: "window-b", window: destroyedContents },
        ],
        "window-a",
      );

      expect(() => toggleDevTools(destroyedWindow)).not.toThrow();
      expect(() => toggleDevTools(destroyedContents)).not.toThrow();
      expect(() => toggleDevTools(undefined)).not.toThrow();

      expect(destroyedWindow.webContents.toggleDevTools).not.toHaveBeenCalled();
      expect(
        destroyedContents.webContents.toggleDevTools,
      ).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("ignores a stale captured callback once the policy disables DevTools", () => {
      const a = new FakeAppWindow();
      const controller = installWithWindows(
        [{ windowId: "window-a", window: a }],
        "window-a",
      );
      const item = menuItemInTopLevel("Help", "Toggle developer tools");

      configState.canOpenDevTools = false;
      item.click?.(null, a, { triggeredByAccelerator: false });

      expect(a.webContents.toggleDevTools).not.toHaveBeenCalled();
      controller.dispose();
    });

    it("does not install the command when the production policy disables DevTools", () => {
      configState.canOpenDevTools = false;
      const controller = installWithWindows(
        [{ windowId: "window-a", window: new FakeAppWindow() }],
        "window-a",
      );

      expect(() =>
        menuItemInTopLevel("Help", "Toggle developer tools"),
      ).toThrow("missing");
      controller.dispose();
    });
  });

  describe("offerRestartHost (localHostLanes)", () => {
    it("omits Restart host while lanes are inactive, shows it once onChange fires them active, and dispose() unsubscribes", () => {
      const localHostLanes = new FakeLocalHostLanes(false, false);
      const controller = new MenuController({
        appName: "Traycer",
        platform: "darwin",
        windowRegistry: new FakeWindowRegistry(),
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        tray: null,
        zoomController: new FakeZoomController(),
        dispatchRendererCommand: () => true,
        reloadBrowserTab: () => false,
        checkForUpdates: () => Promise.resolve(),
        localHostLanes,
      });

      controller.install();
      expect(() => menuItemInTopLevel("Traycer", "Restart host…")).toThrow(
        "missing",
      );
      expect(() => menuItemInTopLevel("Help", "Restart host…")).toThrow(
        "missing",
      );
      expect(localHostLanes.listenerCount).toBe(1);

      localHostLanes.active = true;
      localHostLanes.fireChange();

      expect(menuItemInTopLevel("Traycer", "Restart host…")).toBeDefined();
      expect(menuItemInTopLevel("Help", "Restart host…")).toBeDefined();

      controller.dispose();
      expect(localHostLanes.listenerCount).toBe(0);
    });

    function newController(localHostLanes: FakeLocalHostLanes): MenuController {
      return new MenuController({
        appName: "Traycer",
        platform: "darwin",
        windowRegistry: new FakeWindowRegistry(),
        host: new FakeHost(),
        authSession: new DesktopAuthSession(),
        perWindowState: new PerWindowState(null),
        tray: null,
        zoomController: new FakeZoomController(),
        dispatchRendererCommand: () => true,
        reloadBrowserTab: () => false,
        checkForUpdates: () => Promise.resolve(),
        localHostLanes,
      });
    }

    // "The desktop leaves a host that a person started in a terminal
    // untouched; the mode governs the service run only." Restart host
    // targets the SERVICE run, so it must never be offered for a run the
    // service does not own either - the review ruling extends the same hiding
    // Quit-and-Stop-Host already gets.
    it("(i) lanes active + foreground: NO Restart host row", () => {
      const localHostLanes = new FakeLocalHostLanes(true, true);
      const controller = newController(localHostLanes);
      controller.install();
      expect(() => menuItemInTopLevel("Traycer", "Restart host…")).toThrow(
        "missing",
      );
      expect(() => menuItemInTopLevel("Help", "Restart host…")).toThrow(
        "missing",
      );
      controller.dispose();
    });

    it("(ii) lanes active + not foreground: the row is present (guard)", () => {
      const localHostLanes = new FakeLocalHostLanes(true, false);
      const controller = newController(localHostLanes);
      controller.install();
      expect(menuItemInTopLevel("Traycer", "Restart host…")).toBeDefined();
      expect(menuItemInTopLevel("Help", "Restart host…")).toBeDefined();
      controller.dispose();
    });

    it("(iii) foreground flips true then false, each with fireChange(): the row hides, then comes back", () => {
      const localHostLanes = new FakeLocalHostLanes(true, false);
      const controller = newController(localHostLanes);
      controller.install();
      expect(menuItemInTopLevel("Traycer", "Restart host…")).toBeDefined();

      localHostLanes.foreground = true;
      localHostLanes.fireChange();
      expect(() => menuItemInTopLevel("Traycer", "Restart host…")).toThrow(
        "missing",
      );

      localHostLanes.foreground = false;
      localHostLanes.fireChange();
      expect(menuItemInTopLevel("Traycer", "Restart host…")).toBeDefined();

      controller.dispose();
    });

    it("(iv) lanes inactive + foreground: no row (guard)", () => {
      const localHostLanes = new FakeLocalHostLanes(false, true);
      const controller = newController(localHostLanes);
      controller.install();
      expect(() => menuItemInTopLevel("Traycer", "Restart host…")).toThrow(
        "missing",
      );
      expect(() => menuItemInTopLevel("Help", "Restart host…")).toThrow(
        "missing",
      );
      controller.dispose();
    });
  });
});
