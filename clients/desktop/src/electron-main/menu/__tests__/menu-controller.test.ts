import { EventEmitter } from "node:events";
import type { BrowserWindow, Input } from "electron";
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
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
  readonly click?: (menuItem: unknown, browserWindow: unknown) => void;
}

const electronState = vi.hoisted(() => {
  const getAllWindows = vi.fn();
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
    // The menu last built, as Electron's live application menu: an item's
    // `click(event, window, contents)` runs its template click.
    getApplicationMenu: () => {
      const template = electronState.lastTemplate;
      if (template === null) return null;
      const find = (
        items: readonly CapturedMenuItem[],
        id: string,
      ): CapturedMenuItem | undefined => {
        for (const item of items) {
          if (item.id === id) return item;
          const nested = find(item.submenu ?? [], id);
          if (nested !== undefined) return nested;
        }
        return undefined;
      };
      return {
        getMenuItemById: (id: string) => {
          const item = find(template, id);
          return item === undefined
            ? null
            : {
                click: (_event: unknown, window: unknown) => {
                  item.click?.(item, window);
                },
              };
        },
      };
    },
  },
  BrowserWindow: electronState.MockBrowserWindow,
  app: {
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
import { noteGuestReloadKey, runGuestPageKeyReport } from "../reload-keys";
import type { BrowserViewKeyInput } from "../../browser-view/manager/browser-view-chords";
import {
  GUEST_PAGE_COVERED_MARK,
  type GuestPageKeyReport,
} from "../../../ipc-contracts/guest-page-channels";
import { installPageKeyCheck } from "../../../electron-preload/guest-page-keys";
import { JSDOM } from "jsdom";
import type { BrowserViewGuestHeldKey } from "@traycer-clients/shared/platform/browser-view";
import { implForWrapper } from "jsdom/lib/generated/idl/utils.js";
import * as JsdomEvent from "jsdom/lib/generated/idl/Event.js";
import * as JsdomKeyboardEvent from "jsdom/lib/generated/idl/KeyboardEvent.js";
import { fireAnEvent } from "jsdom/lib/jsdom/living/helpers/events.js";
import { isFromDebugger } from "../../browser-view/manager/browser-view-agent-focus";
import { debuggerKey } from "../../browser-view/manager/__tests__/input-event-fixtures";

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
    {
      type: "keyDown",
      key,
      code,
      control: modifiers.includes("control"),
      meta: modifiers.includes("meta"),
      shift: modifiers.includes("shift"),
      alt: false,
      isAutoRepeat: false,
    },
  );
  return preventDefault.mock.calls.length > 0;
}

/** Puts `window`'s keyboard focus in `frame`, one of `guest`'s. */
function focusGuestFrame(
  window: FakeAppWindow,
  guest: FakeGuestContents,
  frame: object,
): void {
  window.webContents.focusedFrame = frame;
  electronState.fromFrame.mockImplementation((focused: unknown) =>
    focused === frame ? guest : undefined,
  );
}

/**
 * Gives `frame` the preload's page key check as `contextBridge` runs it in
 * the frame's own world: serialized, so it reads nothing from outside its
 * body.
 */
function giveFrameKeyCheck(
  frame: object,
  report: (report: GuestPageKeyReport) => void,
): void {
  const install = runInPage(frame, `(${installPageKeyCheck.toString()})`);
  if (typeof install !== "function") throw new Error("expected a function");
  Reflect.apply(install, undefined, [report, GUEST_PAGE_COVERED_MARK]);
}

/** Runs `code` in `page`'s own world, as a script of its own. */
function runInPage(page: object, code: string): unknown {
  const run: unknown = Reflect.get(page, "eval");
  if (typeof run !== "function") throw new Error("expected a script page");
  return Reflect.apply(run, page, [code]);
}

/**
 * A frame of a guest's page as main sees it. `executeJavaScript` runs in
 * `page`, the frame's window, and refuses as Chromium does where the
 * document may not run script: `page` null.
 */
interface FakeFrame {
  readonly parent: FakeFrame | null;
  readonly origin: string;
  detached: boolean;
  readonly executeJavaScript: Mock<(code: string) => Promise<unknown>>;
}

function fakeFrame(
  parent: FakeFrame | null,
  origin: string,
  page: object | null,
): FakeFrame {
  return {
    parent,
    origin,
    detached: false,
    executeJavaScript: vi.fn((code: string) =>
      page === null
        ? Promise.reject(new Error("refused"))
        : Promise.resolve(runInPage(page, code)),
    ),
  };
}

function focusedGuestPage(platform: NodeJS.Platform): Promise<GuestPage> {
  return guestPage(platform, "same-origin");
}

const PAGE_ORIGIN = "https://page.example";

/**
 * The page's iframe: of its origin with the preload's check, an `about:blank`
 * one with none, one of another origin with its own, one sandboxed without
 * scripts, of an opaque origin or of the page's own, an `about:blank` one
 * of its own opaque origin, which only a sandboxed page's frame is, or a
 * scripted one of an opaque origin (a `data:` page) with its own. A
 * sandboxed one runs the preload too, and Chromium runs none of that check's
 * listeners.
 */
type IframeKind =
  | "same-origin"
  | "about-blank"
  | "cross-origin"
  | "sandboxed"
  | "sandboxed-same-origin"
  | "opaque-about-blank"
  | "opaque";

const IFRAMES: Readonly<
  Record<
    IframeKind,
    {
      readonly origin: string;
      readonly runsScript: boolean;
      readonly runsCheck: boolean;
    }
  >
> = {
  "same-origin": { origin: PAGE_ORIGIN, runsScript: true, runsCheck: true },
  "about-blank": { origin: PAGE_ORIGIN, runsScript: true, runsCheck: false },
  "cross-origin": {
    origin: "https://other.example",
    runsScript: true,
    runsCheck: true,
  },
  sandboxed: { origin: "null", runsScript: false, runsCheck: false },
  "sandboxed-same-origin": {
    origin: PAGE_ORIGIN,
    runsScript: false,
    runsCheck: false,
  },
  "opaque-about-blank": { origin: "null", runsScript: true, runsCheck: false },
  opaque: { origin: "null", runsScript: true, runsCheck: true },
};

interface GuestPage {
  readonly window: FakeAppWindow;
  readonly guest: FakeGuestContents;
  readonly controller: MenuController;
  readonly mainFrame: FakeFrame;
  readonly iframeFrame: FakeFrame;
  readonly field: HTMLElement;
  readonly iframeField: HTMLElement;
  readonly tileWindow: (sender: object) => BrowserWindow | null;
  /** Every report sent on the page-key channel, oldest first. */
  readonly reports: readonly GuestPageKeyReport[];
  readonly focusIframe: () => void;
  readonly reopenDocument: () => HTMLElement;
  /** `reopenDocument` writing `markup`; the reopened document. */
  readonly reopenWith: (markup: string) => Document;
}

/**
 * `heldGuestWindows`' guest with focus in its page's main frame. The page is
 * a DOM whose main frame runs the preload's key check, with an iframe of
 * `kind`, loaded once this settles: one of another origin is a DOM of its
 * own, out of the page's reach. Reports go to main's handler for the page-key
 * channel from the guest's process, as from the frame that sent them, kept
 * in `reports`, and `tileWindow` finds the window holding the guest.
 * `focusIframe` moves the window's focus into the iframe.
 * `reopenDocument` runs the page's `document.open()`, which in Chromium also
 * erases every listener on the page's window and document; jsdom keeps them,
 * so this erases the check's itself. It returns the reopened page's field.
 */
async function guestPage(
  platform: NodeJS.Platform,
  kind: IframeKind,
): Promise<GuestPage> {
  const { window, guest, controller } = heldGuestWindows(platform);
  noteHeldGuestFocus(guest, false);
  const iframeOf = IFRAMES[kind];
  const tileWindow = (sender: object): BrowserWindow | null =>
    sender === guest ? (window as never) : null;
  const page = new JSDOM(`<input id="field">`, {
    runScripts: "outside-only",
  }).window;
  const mainFrame = fakeFrame(null, PAGE_ORIGIN, page);
  focusGuestFrame(window, guest, mainFrame);
  // The check adds its listeners through the realm's own method.
  const listening = vi.spyOn(page.EventTarget.prototype, "addEventListener");
  const reports: GuestPageKeyReport[] = [];
  const reportFrom =
    (frame: FakeFrame) =>
    (report: GuestPageKeyReport): void => {
      reports.push(report);
      runGuestPageKeyReport(report, guest, frame, platform, tileWindow);
    };
  giveFrameKeyCheck(page, reportFrom(mainFrame));
  const framed = (inner: object): FakeFrame => {
    const frame = fakeFrame(
      mainFrame,
      iframeOf.origin,
      iframeOf.runsScript ? inner : null,
    );
    if (iframeOf.runsCheck) giveFrameKeyCheck(inner, reportFrom(frame));
    return frame;
  };
  let iframe: { readonly document: Document };
  let iframeFrame: FakeFrame;
  if (iframeOf.origin === PAGE_ORIGIN) {
    const element = page.document.createElement("iframe");
    const loaded = new Promise((resolve) => {
      element.addEventListener("load", resolve, { once: true });
    });
    page.document.body.append(element);
    if (element.contentWindow === null) throw new Error("expected an iframe");
    iframe = element.contentWindow;
    iframe.document.body.innerHTML = `<input id="field">`;
    iframeFrame = framed(iframe);
    await loaded;
  } else {
    iframe = new JSDOM(`<input id="field">`, {
      runScripts: "outside-only",
    }).window;
    iframeFrame = framed(iframe);
  }
  const mainSide = (input: BrowserViewKeyInput, byPerson: boolean): void => {
    noteGuestReloadKey(input, byPerson, platform, guest, tileWindow);
  };
  mainSideOf.set(page, mainSide);
  mainSideOf.set(iframe, mainSide);
  const reopenWith = (markup: string): Document => {
    dropListeners(listening, page);
    dropListeners(listening, page.document);
    page.document.open();
    page.document.write(markup);
    page.document.close();
    return page.document;
  };
  const reopenDocument = (): HTMLElement =>
    fieldOf(reopenWith(`<input id="field">`));
  return {
    window,
    guest,
    controller,
    mainFrame,
    iframeFrame,
    field: fieldOf(page.document),
    iframeField: fieldOf(iframe.document),
    tileWindow,
    reports,
    focusIframe: () => {
      focusGuestFrame(window, guest, iframeFrame);
      fieldOf(iframe.document).focus();
    },
    reopenDocument,
    reopenWith,
  };
}

function fieldOf(document: Document): HTMLElement {
  const field = document.getElementById("field");
  if (field === null) throw new Error("expected a field");
  return field;
}

/** A frame appended to `parent` of `document`, once it loads. */
async function appendFrame(
  document: Document,
  parent: ParentNode,
): Promise<Window> {
  const element = document.createElement("iframe");
  const loaded = new Promise((resolve) => {
    element.addEventListener("load", resolve, { once: true });
  });
  parent.append(element);
  const frame = element.contentWindow;
  if (frame === null) throw new Error("expected a frame");
  await loaded;
  return frame;
}

/** A window as a page of another origin reads it. */
interface OtherOriginWindow {
  parent: object;
}

/**
 * A window of another origin holding `frames`: a page reads its frames and
 * its parent, and never its document. It is its own parent until given one.
 */
function otherOriginWindow(frames: readonly object[]): OtherOriginWindow {
  const window: OtherOriginWindow = Object.defineProperty(
    {
      ...Object.fromEntries(frames.entries()),
      parent: {},
      length: frames.length,
    },
    "document",
    {
      get(): never {
        throw new DOMException("Blocked a frame", "SecurityError");
      },
    },
  );
  window.parent = window;
  return window;
}

/** Puts `frame`'s window below `parent`, as its page reads its parent. */
function placeBelow(frame: object, parent: object): void {
  Object.defineProperty(frame, "parent", { value: parent });
}

/**
 * Removes every listener `listening` saw added to `target`, as Chromium does
 * on `document.open()`, which jsdom leaves.
 */
function dropListeners(
  listening: MockInstance<EventTarget["addEventListener"]>,
  target: EventTarget,
): void {
  listening.mock.calls.forEach(([type, listener, options], call) => {
    if (listening.mock.contexts[call] === target && listener !== null) {
      target.removeEventListener(type, listener, options);
    }
  });
}

/** A page that takes a reload key, and one that leaves it to the browser. */
const PAGE_ANSWERS = [
  { page: "takes it", prevents: true, reloads: 0 },
  { page: "leaves it to the browser", prevents: false, reloads: 1 },
];

/** Who sends a key-down into a page. */
type KeySender = "person" | "agent" | "page";

/**
 * Main's `before-input-event` side of a key going to a page, as `guestPage`
 * wires it for that page's frames.
 */
const mainSideOf = new WeakMap<
  object,
  (input: BrowserViewKeyInput, byPerson: boolean) => void
>();

/**
 * A key-down sent into `target`'s page. A person's or an agent's (one a
 * DevTools client sent) reaches main's `before-input-event` first and the
 * browser fires it trusted; a page's own goes through `dispatchEvent`. The
 * browser runs the microtasks queued by then before its next task.
 */
function pressInPage(
  target: HTMLElement,
  init: KeyboardEventInit,
  by: KeySender,
): void {
  const page = target.ownerDocument.defaultView;
  if (page === null) throw new Error("expected a page window");
  const attributes = { bubbles: true, cancelable: true, ...init };
  if (by !== "page") {
    mainSideOf.get(page)?.(
      {
        key: init.key ?? "",
        code: init.code ?? "",
        control: init.ctrlKey ?? false,
        meta: init.metaKey ?? false,
        shift: init.shiftKey ?? false,
        alt: init.altKey ?? false,
        isAutoRepeat: false,
      },
      by === "person",
    );
    const node = implForWrapper(target);
    if (node === null) throw new Error("expected a jsdom node");
    fireAnEvent("keydown", node, JsdomKeyboardEvent, attributes);
  } else {
    target.dispatchEvent(new page.KeyboardEvent("keydown", attributes));
  }
}

function windowOf(target: HTMLElement): Window {
  const page = target.ownerDocument.defaultView;
  if (page === null) throw new Error("expected a page window");
  return page;
}

/** Settles once `target`'s page has run the tasks queued by now. */
async function pageTasksRun(target: HTMLElement): Promise<void> {
  await new Promise((resolve) => windowOf(target).setTimeout(resolve, 0));
}

/** `pressInPage`, settled once the preload's check has run. */
async function typeInPage(
  target: HTMLElement,
  init: KeyboardEventInit,
  by: KeySender,
): Promise<void> {
  pressInPage(target, init, by);
  await pageTasksRun(target);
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
        buttons: ["Reload anyway", "Keep open"],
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
          buttons: ["Reload anyway", "Keep open"],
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

  it("runs Reload for its Ctrl+R off macOS, which the native menu leaves unregistered, on the guest the app page holds", () => {
    const { window, guest, controller } = heldGuestWindows("linux");
    expect(menuItemInTopLevel("View", "Reload").registerAccelerator).toBe(
      false,
    );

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

  it("runs Reload for Ctrl+R in a focused guest, then again once the card it dismissed is gone", () => {
    const { window, guest, controller } = heldGuestWindows("linux");
    const ctrlR = {
      key: "r",
      code: "KeyR",
      control: true,
      meta: false,
      shift: false,
      alt: false,
      isAutoRepeat: false,
    };

    // The card's field has focus: the app page holds the guest's.
    expect(pressOnAppPage(window, "r", "KeyR", ["control"])).toBe(true);
    // The reload dismissed the card, and focus is in the page, which
    // leaves the key to the browser.
    noteHeldGuestFocus(guest, false);
    const guestFrame = fakeFrame(null, PAGE_ORIGIN, null);
    focusGuestFrame(window, guest, guestFrame);
    noteGuestReloadKey(ctrlR, true, "linux", guest, () => window as never);
    runGuestPageKeyReport(
      { key: ctrlR, prevented: false },
      guest,
      guestFrame,
      "linux",
      () => window as never,
    );

    expect(guest.reload).toHaveBeenCalledTimes(2);
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each([
    ["darwin", { key: "r", code: "KeyR", metaKey: true }],
    ["linux", { key: "R", code: "KeyR", ctrlKey: true, shiftKey: true }],
  ] as const)(
    "on %s, leaves a page's registered reload key to the native menu",
    async (platform, init) => {
      const { guest, field, controller } = await focusedGuestPage(platform);

      await typeInPage(field, init, "person");

      expect(guest.reload).not.toHaveBeenCalled();
      expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  // The native menu claims these itself, and its click reloads the held
  // guest (`reload-focused-page.test.ts`).
  it.each([
    ["linux", "Force Reload", "R", ["control", "shift"]],
    ["darwin", "Reload", "r", ["meta"]],
  ] as const)(
    "on %s, leaves %s's registered key to the native menu",
    (platform, label, key, modifiers) => {
      const { window, guest, controller } = heldGuestWindows(platform);
      expect(menuItemInTopLevel("View", label).registerAccelerator).not.toBe(
        false,
      );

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

  const pageCtrlR = { key: "r", code: "KeyR", ctrlKey: true };
  const heldCtrlR: BrowserViewGuestHeldKey = {
    key: "r",
    code: "KeyR",
    control: true,
    meta: false,
    shift: false,
    alt: false,
    isAutoRepeat: false,
  };

  it("reloads a focused page once for a Ctrl+R it leaves to the browser", async () => {
    const { window, guest, field, controller } =
      await focusedGuestPage("linux");

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("leaves Ctrl+R to a page that takes it, as a web terminal's reverse search does", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");
    field.addEventListener("keydown", (event) => {
      event.preventDefault();
    });

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads for a Ctrl+R the page only stops from propagating", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");
    field.addEventListener("keydown", (event) => {
      event.stopPropagation();
    });

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("reloads nothing for a page's own synthetic Ctrl+R, or for typing", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");

    await typeInPage(field, pageCtrlR, "page");
    await typeInPage(field, { key: "r", code: "KeyR" }, "person");
    await typeInPage(
      field,
      { key: "R", code: "KeyR", shiftKey: true },
      "person",
    );

    expect(guest.reload).not.toHaveBeenCalled();
    expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
    controller.dispose();
  });

  // Agent-focus moves focus into the agent's tab before each key it sends.
  it("leaves an agent's Ctrl+R to the page in the tab it focused, and reloads nothing", async () => {
    const { window, guest, field, controller } =
      await focusedGuestPage("linux");
    const heard = vi.fn();
    field.addEventListener("keydown", heard);

    await typeInPage(field, pageCtrlR, "agent");

    expect(heard).toHaveBeenCalledOnce();
    expect(guest.reload).not.toHaveBeenCalled();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("never reads an agent's Ctrl+R as the person's after a key of theirs whose report was lost", async () => {
    const { window, guest, field, tileWindow, controller } =
      await focusedGuestPage("linux");
    // Its page went away before it could report it.
    noteGuestReloadKey(heldCtrlR, true, "linux", guest, tileWindow);

    await typeInPage(field, pageCtrlR, "agent");
    expect(guest.reload).not.toHaveBeenCalled();
    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("matches each report to its own key: an agent's after a person's the page took reloads nothing", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");
    const takeFirst = (event: KeyboardEvent): void => {
      event.preventDefault();
      field.removeEventListener("keydown", takeFirst);
    };
    field.addEventListener("keydown", takeFirst);

    await typeInPage(field, pageCtrlR, "person");
    await typeInPage(field, pageCtrlR, "agent");
    expect(guest.reload).not.toHaveBeenCalled();
    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("reads the page's answer in a task after its dispatch, not in a microtask", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");

    pressInPage(field, pageCtrlR, "person");
    await Promise.resolve();
    expect(guest.reload).not.toHaveBeenCalled();
    await pageTasksRun(field);

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("still reloads a page for its Ctrl+R after the page reopens its document", async () => {
    const { guest, reopenDocument, controller } =
      await focusedGuestPage("linux");

    const field = reopenDocument();
    await pageTasksRun(field);
    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("reloads nothing for a malformed report on the page-key channel", async () => {
    const { guest, mainFrame, tileWindow, controller } =
      await focusedGuestPage("linux");

    for (const report of [null, "r", { key: "r", control: true }]) {
      runGuestPageKeyReport(report, guest, mainFrame, "linux", tileWindow);
    }

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads nothing for a report no key of the person's went with", async () => {
    const { guest, mainFrame, tileWindow, controller } =
      await focusedGuestPage("linux");

    runGuestPageKeyReport(
      { key: heldCtrlR, prevented: false },
      guest,
      mainFrame,
      "linux",
      tileWindow,
    );

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads nothing for a focused page that is not a tile guest's", async () => {
    const { guest, mainFrame, controller } = await focusedGuestPage("linux");
    noteGuestReloadKey(heldCtrlR, true, "linux", guest, () => null);

    runGuestPageKeyReport(
      { key: heldCtrlR, prevented: false },
      guest,
      mainFrame,
      "linux",
      () => null,
    );

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads nothing for a frame's report while another frame has the window's focus", async () => {
    const { guest, iframeField, controller } = await focusedGuestPage("linux");

    await typeInPage(iframeField, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reads a key as the browser gives it, whatever the page redefines", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");
    const pageKeyboardEvent: unknown = Reflect.get(
      windowOf(field),
      "KeyboardEvent",
    );
    if (typeof pageKeyboardEvent !== "function") {
      throw new Error("expected the page's KeyboardEvent");
    }
    Object.defineProperty(pageKeyboardEvent.prototype, "key", {
      get: () => "r",
    });

    await typeInPage(
      field,
      { key: "c", code: "KeyC", ctrlKey: true },
      "person",
    );

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each(PAGE_ANSWERS)(
    "for a Ctrl+R in a same-origin iframe that runs no check of its own, whose page $page, reloads $reloads times",
    async ({ prevents, reloads }) => {
      const { guest, iframeField, focusIframe, controller } = await guestPage(
        "linux",
        "about-blank",
      );
      focusIframe();
      // The page's own script, from its main frame.
      iframeField.addEventListener("keydown", (event) => {
        if (prevents) event.preventDefault();
      });

      await typeInPage(iframeField, pageCtrlR, "person");

      expect(guest.reload).toHaveBeenCalledTimes(reloads);
      controller.dispose();
    },
  );

  it("reloads nothing for a frame's report on a key in a frame of another origin below it", async () => {
    const { guest, mainFrame, focusIframe, tileWindow, controller } =
      await guestPage("linux", "cross-origin");
    focusIframe();
    noteGuestReloadKey(heldCtrlR, true, "linux", guest, tileWindow);

    runGuestPageKeyReport(
      { key: heldCtrlR, prevented: false },
      guest,
      mainFrame,
      "linux",
      tileWindow,
    );

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each(PAGE_ANSWERS)(
    "for a Ctrl+R in a same-origin iframe that may run no script, whose page $page, reloads $reloads times",
    async ({ prevents, reloads }) => {
      const {
        guest,
        mainFrame,
        iframeFrame,
        iframeField,
        focusIframe,
        controller,
      } = await guestPage("linux", "sandboxed-same-origin");
      focusIframe();
      // The page's own script, from its main frame, which may run script.
      iframeField.addEventListener("keydown", (event) => {
        if (prevents) event.preventDefault();
      });

      await typeInPage(iframeField, pageCtrlR, "person");

      expect(guest.reload).toHaveBeenCalledTimes(reloads);
      expect(mainFrame.executeJavaScript).toHaveBeenCalledOnce();
      expect(iframeFrame.executeJavaScript).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  it("reloads a page for the person's Ctrl+R in a frame no check covers, which no page script can reach", async () => {
    const {
      guest,
      iframeFrame,
      iframeField,
      focusIframe,
      reports,
      controller,
    } = await guestPage("linux", "opaque-about-blank");
    focusIframe();

    await typeInPage(iframeField, pageCtrlR, "person");

    expect(iframeFrame.executeJavaScript).toHaveBeenCalledOnce();
    expect(reports).toEqual([]);
    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  /**
   * A focused guest page holding a frame of an opaque origin (a `data:`
   * page) with the preload's check, and in that frame the focused one, also
   * reading "null": a scripted `about:blank` one it writes, which it reaches,
   * in its document or in a shadow root its parser attaches, or one apart
   * from it, which it does not, that may run script or may not. Chromium
   * gives each frame inside a sandboxed page an opaque origin of its own.
   */
  async function opaqueHostPage(
    focused:
      | "written"
      | "written-in-parsed-root"
      | "apart"
      | "apart-scriptless",
  ): Promise<{
    readonly guest: FakeGuestContents;
    readonly field: HTMLElement;
    readonly controller: MenuController;
  }> {
    const { window, guest, iframeFrame, iframeField, controller } =
      await guestPage("linux", "opaque");
    const host = windowOf(iframeField);
    let inner: { readonly document: Document };
    if (focused === "written") {
      inner = await appendFrame(host.document, host.document.body);
    } else if (focused === "written-in-parsed-root") {
      // A declarative shadow root: the parser attaches it, not the page's
      // `attachShadow`; jsdom parses none, and another realm's attaches it.
      const holder = host.document.createElement("div");
      host.document.body.append(holder);
      const { attachShadow } = new JSDOM("").window.Element.prototype;
      inner = await appendFrame(
        host.document,
        attachShadow.call(holder, { mode: "open" }),
      );
    } else {
      const apart = new JSDOM("", { runScripts: "outside-only" }).window;
      // To the frame, its host and the page above are of other origins.
      const sandboxedHost = otherOriginWindow([apart]);
      placeBelow(sandboxedHost, otherOriginWindow([sandboxedHost]));
      placeBelow(apart, sandboxedHost);
      inner = apart;
    }
    inner.document.body.innerHTML = `<input id="field">`;
    const mainSide = mainSideOf.get(host);
    if (mainSide === undefined) throw new Error("expected main's side");
    mainSideOf.set(inner, mainSide);
    focusGuestFrame(
      window,
      guest,
      fakeFrame(
        iframeFrame,
        "null",
        focused === "apart-scriptless" ? null : inner,
      ),
    );
    const field = fieldOf(inner.document);
    field.focus();
    return { guest, field, controller };
  }

  it.each(PAGE_ANSWERS)(
    "for a Ctrl+R in an about:blank frame an opaque-origin page writes, whose page $page, reloads $reloads times",
    async ({ prevents, reloads }) => {
      const { guest, field, controller } = await opaqueHostPage("written");
      // The host page's own script, reaching into the frame it wrote.
      field.addEventListener("keydown", (event) => {
        if (prevents) event.preventDefault();
      });

      await typeInPage(field, pageCtrlR, "person");

      expect(guest.reload).toHaveBeenCalledTimes(reloads);
      controller.dispose();
    },
  );

  it("reloads nothing for the person's Ctrl+R in a frame that may run no script, under an opaque-origin frame that may reach it", async () => {
    const { guest, field, controller } =
      await opaqueHostPage("apart-scriptless");

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads nothing for the person's Ctrl+R in a frame no check covers, which an opaque-origin page reaches", async () => {
    const { guest, field, controller } = await opaqueHostPage(
      "written-in-parsed-root",
    );

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads a page for the person's Ctrl+R in a frame no check covers, inside an opaque-origin frame that cannot reach it", async () => {
    const { guest, field, controller } = await opaqueHostPage("apart");

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("reloads nothing for the person's Ctrl+R in a frame no check covers, which a page of its origin in a frame beside it reaches", async () => {
    const { window, guest, mainFrame, tileWindow, controller } =
      await focusedGuestPage("linux");
    // Both frames are of one origin, inside a page of another.
    const frame = new JSDOM(`<input id="field">`, {
      runScripts: "outside-only",
    }).window;
    const beside = new JSDOM("").window;
    const top = otherOriginWindow([beside, frame]);
    placeBelow(beside, top);
    placeBelow(frame, top);
    mainSideOf.set(frame, (input, byPerson) => {
      noteGuestReloadKey(input, byPerson, "linux", guest, tileWindow);
    });
    const topFrame = fakeFrame(null, "https://other.example", null);
    focusGuestFrame(window, guest, fakeFrame(topFrame, PAGE_ORIGIN, frame));
    const field = fieldOf(frame.document);
    field.focus();

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads nothing for the person's Ctrl+R in a frame no check covers, which a page of its origin reaches past a frame of another origin", async () => {
    const {
      window,
      guest,
      mainFrame,
      field: pageField,
      controller,
    } = await focusedGuestPage("linux");
    const page = windowOf(pageField);
    // The page navigated the frame of another origin's own frame to
    // `about:blank`, of the page's origin; nothing loads in the page's
    // document, so no check covers it.
    const frame = new JSDOM(`<input id="field">`, {
      runScripts: "outside-only",
    }).window;
    const between = otherOriginWindow([frame]);
    placeBelow(between, page);
    placeBelow(frame, between);
    const mainSide = mainSideOf.get(page);
    if (mainSide === undefined) throw new Error("expected main's side");
    mainSideOf.set(frame, mainSide);
    const betweenFrame = fakeFrame(mainFrame, "https://other.example", null);
    focusGuestFrame(window, guest, fakeFrame(betweenFrame, PAGE_ORIGIN, frame));
    const field = fieldOf(frame.document);
    field.focus();

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("covers each document a frame loads, though the frame keeps its window", async () => {
    const { window, guest, controller } = heldGuestWindows("linux");
    noteHeldGuestFocus(guest, false);
    const tileWindow = (sender: object): BrowserWindow | null =>
      sender === guest ? (window as never) : null;
    const page = new JSDOM(`<input id="field">`, {
      runScripts: "outside-only",
    }).window;
    const mainFrame = fakeFrame(null, PAGE_ORIGIN, page);
    const element = page.document.createElement("iframe");
    // Chromium's frame keeps one window for each document it loads; jsdom
    // makes a window per document. The realm's own accessors answer as
    // Chromium's do, for the check to take as it installs.
    const frameWindow = new page.EventTarget();
    const first = page.document.implementation.createHTMLDocument();
    const second = page.document.implementation.createHTMLDocument();
    let loaded = first;
    Object.defineProperty(frameWindow, "document", { get: () => loaded });
    const contentDocument = Object.getOwnPropertyDescriptor(
      page.HTMLIFrameElement.prototype,
      "contentDocument",
    )?.get;
    Object.defineProperty(page.HTMLIFrameElement.prototype, "contentDocument", {
      configurable: true,
      get(this: HTMLIFrameElement) {
        return this === element ? loaded : contentDocument?.call(this);
      },
    });
    const defaultView = Object.getOwnPropertyDescriptor(
      page.Document.prototype,
      "defaultView",
    )?.get;
    Object.defineProperty(page.Document.prototype, "defaultView", {
      configurable: true,
      get(this: Document) {
        return this === first || this === second
          ? frameWindow
          : defaultView?.call(this);
      },
    });
    const listening = vi.spyOn(page.EventTarget.prototype, "addEventListener");
    const reports: GuestPageKeyReport[] = [];
    giveFrameKeyCheck(page, (report) => {
      reports.push(report);
      runGuestPageKeyReport(report, guest, mainFrame, "linux", tileWindow);
    });
    page.document.body.append(element);
    // The frame loads its second document: Chromium's new window behind the
    // same object holds none of the first document's listeners.
    dropListeners(listening, frameWindow);
    loaded = second;
    const frameElement = implForWrapper(element);
    if (frameElement === null) throw new Error("expected a jsdom node");
    fireAnEvent("load", frameElement, JsdomEvent, {});
    focusGuestFrame(window, guest, fakeFrame(mainFrame, PAGE_ORIGIN, null));
    noteGuestReloadKey(heldCtrlR, true, "linux", guest, tileWindow);
    const target = implForWrapper(frameWindow);
    if (target === null) throw new Error("expected a jsdom target");

    fireAnEvent("keydown", target, JsdomKeyboardEvent, {
      ...pageCtrlR,
      cancelable: true,
    });
    await pageTasksRun(page.document.body);

    expect(reports).toHaveLength(1);
    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it.each(PAGE_ANSWERS)(
    "for a Ctrl+R in a frame a page writes into its reopened document, whose page $page, reloads $reloads times",
    async ({ prevents, reloads }) => {
      const { window, guest, mainFrame, tileWindow, reopenWith, controller } =
        await focusedGuestPage("linux");

      // The frame loads as it is written, while the reopened document's
      // listeners are gone; its records reach the check before any key.
      const reopened = reopenWith(`<iframe></iframe>`);
      const frame = reopened.querySelector("iframe")?.contentWindow;
      if (frame === null || frame === undefined)
        throw new Error("expected a frame");
      frame.document.body.innerHTML = `<input id="field">`;
      const field = fieldOf(frame.document);
      field.addEventListener("keydown", (event) => {
        if (prevents) event.preventDefault();
      });
      mainSideOf.set(frame, (input, byPerson) => {
        noteGuestReloadKey(input, byPerson, "linux", guest, tileWindow);
      });
      focusGuestFrame(window, guest, fakeFrame(mainFrame, PAGE_ORIGIN, frame));
      field.focus();
      await pageTasksRun(field);

      await typeInPage(field, pageCtrlR, "person");

      expect(guest.reload).toHaveBeenCalledTimes(reloads);
      controller.dispose();
    },
  );

  it.each(PAGE_ANSWERS)(
    "for a Ctrl+R in a frame inside a closed shadow root, whose page $page, reloads $reloads times",
    async ({ prevents, reloads }) => {
      const {
        window,
        guest,
        mainFrame,
        field: pageField,
        controller,
      } = await focusedGuestPage("linux");
      const page = windowOf(pageField);
      // The page's own script: a web component holding the frame.
      const holder = page.document.createElement("div");
      page.document.body.append(holder);
      const frame = await appendFrame(
        page.document,
        holder.attachShadow({ mode: "closed" }),
      );
      frame.document.body.innerHTML = `<input id="field">`;
      const field = fieldOf(frame.document);
      field.addEventListener("keydown", (event) => {
        if (prevents) event.preventDefault();
      });
      const mainSide = mainSideOf.get(page);
      if (mainSide === undefined) throw new Error("expected main's side");
      mainSideOf.set(frame, mainSide);
      focusGuestFrame(window, guest, fakeFrame(mainFrame, PAGE_ORIGIN, frame));
      field.focus();

      await typeInPage(field, pageCtrlR, "person");

      expect(guest.reload).toHaveBeenCalledTimes(reloads);
      controller.dispose();
    },
  );

  it("adds nothing a page can see for a load it fires at its own document", async () => {
    const { field, controller } = await focusedGuestPage("linux");
    const page = field.ownerDocument.defaultView;
    if (page === null) throw new Error("expected a page window");
    const errors = vi.fn();
    page.addEventListener("error", errors);

    page.document.dispatchEvent(new page.Event("load"));

    expect(errors).not.toHaveBeenCalled();
    controller.dispose();
  });

  /** A focused guest page whose iframe, sandboxed, may run no script. */
  async function scriptlessIframe(): Promise<GuestPage> {
    const page = await guestPage("linux", "sandboxed");
    page.focusIframe();
    return page;
  }

  it("reloads a page for the person's Ctrl+R in a frame that may run no script, asking the frame once", async () => {
    const { window, guest, iframeFrame, iframeField, controller } =
      await scriptlessIframe();

    await typeInPage(iframeField, pageCtrlR, "person");

    expect(iframeFrame.executeJavaScript).toHaveBeenCalledOnce();
    expect(guest.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each<[string, KeyboardEventInit, KeySender]>([
    ["an agent's Ctrl+R", pageCtrlR, "agent"],
    ["the person's r", { key: "r", code: "KeyR" }, "person"],
  ])(
    "neither asks nor reloads for %s in a frame that may run no script",
    async (_key, init, by) => {
      const { guest, iframeFrame, iframeField, controller } =
        await scriptlessIframe();

      await typeInPage(iframeField, init, by);

      expect(iframeFrame.executeJavaScript).not.toHaveBeenCalled();
      expect(guest.reload).not.toHaveBeenCalled();
      controller.dispose();
    },
  );

  it.each([
    [
      "went away",
      (page: GuestPage) => {
        page.iframeFrame.detached = true;
      },
    ],
    [
      "lost the focus",
      (page: GuestPage) => {
        focusGuestFrame(page.window, page.guest, page.mainFrame);
      },
    ],
  ] as const)(
    "reloads nothing for a frame that may run no script, which %s before it answered",
    async (_change, change) => {
      const page = await scriptlessIframe();
      const { promise: answer, reject } = Promise.withResolvers<unknown>();
      page.iframeFrame.executeJavaScript.mockReturnValueOnce(answer);

      await typeInPage(page.iframeField, pageCtrlR, "person");
      change(page);
      reject(new Error("refused"));
      await pageTasksRun(page.iframeField);

      expect(page.guest.reload).not.toHaveBeenCalled();
      page.controller.dispose();
    },
  );

  // Every other test's frame answers before its report.
  it("keeps Ctrl+R for a page that takes it, whose frame refuses the probe only after its report", async () => {
    const { guest, mainFrame, field, controller } =
      await focusedGuestPage("linux");
    const { promise: answer, reject } = Promise.withResolvers<unknown>();
    mainFrame.executeJavaScript.mockReturnValueOnce(answer);
    field.addEventListener("keydown", (event) => {
      event.preventDefault();
    });

    await typeInPage(field, pageCtrlR, "person");
    reject(new Error("refused"));
    await pageTasksRun(field);

    expect(mainFrame.executeJavaScript).toHaveBeenCalledOnce();
    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reports a key once, though the iframe's own check and its page's both hear it", async () => {
    const { iframeField, focusIframe, reports, controller } =
      await focusedGuestPage("linux");
    focusIframe();

    await typeInPage(iframeField, pageCtrlR, "person");

    expect(reports).toHaveLength(1);
    controller.dispose();
  });

  it("keeps Ctrl+R for an iframe's page that takes it", async () => {
    const { guest, iframeField, focusIframe, controller } =
      await focusedGuestPage("linux");
    focusIframe();
    iframeField.addEventListener("keydown", (event) => {
      event.preventDefault();
    });

    await typeInPage(iframeField, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads the tab once for a Ctrl+R an iframe's page leaves to the browser", async () => {
    const { window, guest, iframeField, focusIframe, controller } =
      await focusedGuestPage("linux");
    focusIframe();

    await typeInPage(iframeField, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    expect(window.webContents.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads for a Ctrl+R a reopened page stops before its key check runs", async () => {
    const { guest, reopenDocument, controller } =
      await focusedGuestPage("linux");
    const field = reopenDocument();
    // The reopened page's own script, ahead of the check's listener.
    windowOf(field).addEventListener(
      "keydown",
      (event) => {
        event.stopImmediatePropagation();
      },
      { capture: true },
    );
    await pageTasksRun(field);

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("keeps Ctrl+R for a reopened page that stops and prevents it before its key check runs", async () => {
    const { guest, reopenDocument, controller } =
      await focusedGuestPage("linux");
    const field = reopenDocument();
    windowOf(field).addEventListener(
      "keydown",
      (event) => {
        event.stopImmediatePropagation();
        event.preventDefault();
      },
      { capture: true },
    );
    await pageTasksRun(field);

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("reloads once for a Ctrl+R a page stops after its key check saw it", async () => {
    const { guest, field, controller } = await focusedGuestPage("linux");
    field.addEventListener("keydown", (event) => {
      event.stopImmediatePropagation();
    });

    await typeInPage(field, pageCtrlR, "person");

    expect(guest.reload).toHaveBeenCalledOnce();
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
    } satisfies DesktopAuthSessionSnapshot);
    perWindowState.update("window-a", {
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          composerMode: null,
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
      checkForUpdates: () => Promise.resolve(),
      localHostLanes: new FakeLocalHostLanes(true, false),
    });

    controller.install();

    expect(liveSend).toHaveBeenCalledWith(RunnerHostEvent.menuChanged);
    expect(destroyedSend).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("dispatches Close Tab through the renderer command path", () => {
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
    const closeTab = menuItem("Close Tab");
    expect(closeTab.enabled).toBe(true);
    closeTab.click?.(null, null);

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

  it("dispatches Restart Host through the renderer confirmation path", () => {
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

  it("opens a window and retries Restart Host when no renderer is available", async () => {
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

  it("logs when Restart Host opens a window but still has no renderer target", async () => {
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

  it("logs when Restart Host cannot open a renderer window", async () => {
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

  it("uses the main-process close path for Close Window", () => {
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

    expect(menuItem("Close Tab").enabled).toBe(false);
    expect(windowMenuItem("Close Window").enabled).toBe(true);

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
    expect(windowMenuItem("Close Window").enabled).toBe(true);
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

  describe("Toggle Developer Tools", () => {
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
      menuItemInTopLevel("Help", "Toggle Developer Tools").click?.(
        null,
        window,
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
      const item = menuItemInTopLevel("Help", "Toggle Developer Tools");

      configState.canOpenDevTools = false;
      item.click?.(null, a);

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
        menuItemInTopLevel("Help", "Toggle Developer Tools"),
      ).toThrow("missing");
      controller.dispose();
    });
  });

  describe("offerRestartHost (localHostLanes)", () => {
    it("omits Restart Host while lanes are inactive, shows it once onChange fires them active, and dispose() unsubscribes", () => {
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
        checkForUpdates: () => Promise.resolve(),
        localHostLanes,
      });

      controller.install();
      expect(() => menuItemInTopLevel("Traycer", "Restart Host")).toThrow(
        "missing",
      );
      expect(() => menuItemInTopLevel("Help", "Restart Host")).toThrow(
        "missing",
      );
      expect(localHostLanes.listenerCount).toBe(1);

      localHostLanes.active = true;
      localHostLanes.fireChange();

      expect(menuItemInTopLevel("Traycer", "Restart Host")).toBeDefined();
      expect(menuItemInTopLevel("Help", "Restart Host")).toBeDefined();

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
        checkForUpdates: () => Promise.resolve(),
        localHostLanes,
      });
    }

    // "The desktop leaves a host that a person started in a terminal
    // untouched; the mode governs the service run only." Restart Host
    // targets the SERVICE run, so it must never be offered for a run the
    // service does not own either - the review ruling extends the same hiding
    // Quit-and-Stop-Host already gets.
    it("(i) lanes active + foreground: NO Restart Host row", () => {
      const localHostLanes = new FakeLocalHostLanes(true, true);
      const controller = newController(localHostLanes);
      controller.install();
      expect(() => menuItemInTopLevel("Traycer", "Restart Host")).toThrow(
        "missing",
      );
      expect(() => menuItemInTopLevel("Help", "Restart Host")).toThrow(
        "missing",
      );
      controller.dispose();
    });

    it("(ii) lanes active + not foreground: the row is present (guard)", () => {
      const localHostLanes = new FakeLocalHostLanes(true, false);
      const controller = newController(localHostLanes);
      controller.install();
      expect(menuItemInTopLevel("Traycer", "Restart Host")).toBeDefined();
      expect(menuItemInTopLevel("Help", "Restart Host")).toBeDefined();
      controller.dispose();
    });

    it("(iii) foreground flips true then false, each with fireChange(): the row hides, then comes back", () => {
      const localHostLanes = new FakeLocalHostLanes(true, false);
      const controller = newController(localHostLanes);
      controller.install();
      expect(menuItemInTopLevel("Traycer", "Restart Host")).toBeDefined();

      localHostLanes.foreground = true;
      localHostLanes.fireChange();
      expect(() => menuItemInTopLevel("Traycer", "Restart Host")).toThrow(
        "missing",
      );

      localHostLanes.foreground = false;
      localHostLanes.fireChange();
      expect(menuItemInTopLevel("Traycer", "Restart Host")).toBeDefined();

      controller.dispose();
    });

    it("(iv) lanes inactive + foreground: no row (guard)", () => {
      const localHostLanes = new FakeLocalHostLanes(false, true);
      const controller = newController(localHostLanes);
      controller.install();
      expect(() => menuItemInTopLevel("Traycer", "Restart Host")).toThrow(
        "missing",
      );
      expect(() => menuItemInTopLevel("Help", "Restart Host")).toThrow(
        "missing",
      );
      controller.dispose();
    });
  });
});
