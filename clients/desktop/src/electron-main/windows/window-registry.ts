import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import type { WindowSummary } from "../../ipc-contracts/window-types";
import { appIconBadgeWindows } from "./app-icon-badge-windows";
import { MruTracker } from "./mru-tracker";

export interface CreateWindowRequest {
  readonly windowId: string;
  readonly initialRoute: string | null;
}

export interface WindowRegistryCreateOptions {
  readonly initialRoute: string | null;
  readonly beforeLoad: ((windowId: string) => void | Promise<void>) | null;
}

export interface WindowRegistryCreateWithIdOptions {
  readonly windowId: string;
  readonly initialRoute: string | null;
  readonly beforeLoad: ((windowId: string) => void) | null;
}

export interface RegistryManagedWindow {
  readonly webContents: {
    readonly id: number;
  };
  close(): void;
  destroy(): void;
  focus(): void;
  getTitle(): string;
  isMaximized(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  isDestroyed(): boolean;
  isFocused(): boolean;
  isVisible(): boolean;
  show(): void;
  on(event: string, listener: () => void): void;
  off(event: string, listener: () => void): void;
}

export interface WindowRegistryOptions<
  TWindow extends RegistryManagedWindow = BrowserWindow,
> {
  createWindow(request: CreateWindowRequest): TWindow;
  loadWindow(window: TWindow): Promise<void>;
  readonly beforeForceClose?: (
    windowId: string,
    authorize: () => boolean,
    destroy: () => void,
  ) => Promise<void>;
}

export interface WindowRegistryRecord<
  TWindow extends RegistryManagedWindow = BrowserWindow,
> {
  readonly windowId: string;
  readonly webContentsId: number;
  readonly window: TWindow;
}

type WindowRegistryListener = () => void;

/**
 * `change` = the windows list itself changed (add/remove/focus/visibility/
 * title), i.e. a new `WindowSummary[]`. `geometry` = one window minimized /
 * restored / (un)maximized - nothing the summary carries, so only listeners
 * that actually reposition native content subscribe to it.
 */
type WindowRegistryEvent = "change" | "geometry";

export class WindowRegistry<
  TWindow extends RegistryManagedWindow = BrowserWindow,
> {
  private readonly events = new EventEmitter();
  private readonly createWindowFn: (request: CreateWindowRequest) => TWindow;
  private readonly loadWindowFn: (window: TWindow) => Promise<void>;
  private readonly beforeForceClose: WindowRegistryOptions<TWindow>["beforeForceClose"];
  private readonly mru = new MruTracker();
  private readonly recordsByWindowId = new Map<
    string,
    WindowRegistryRecord<TWindow>
  >();
  private readonly windowIdByWebContentsId = new Map<number, string>();
  private newWindowsRefused = false;
  private readonly disposersByWindowId = new Map<string, () => void>();

  constructor(options: WindowRegistryOptions<TWindow>) {
    this.createWindowFn = options.createWindow;
    this.loadWindowFn = options.loadWindow;
    this.beforeForceClose = options.beforeForceClose;
  }

  /** True while an authorized exit is under way: nothing may join it. */
  refuseNewWindows(refused: boolean): void {
    this.newWindowsRefused = refused;
  }

  isRefusingNewWindows(): boolean {
    return this.newWindowsRefused;
  }

  async create(options: WindowRegistryCreateOptions): Promise<string> {
    if (this.newWindowsRefused) {
      throw new Error("no new window while the app is quitting");
    }
    const windowId = randomUUID();
    this.createWithId({
      windowId,
      initialRoute: options.initialRoute,
      beforeLoad: null,
    });
    await options.beforeLoad?.(windowId);
    await this.loadById(windowId);
    return windowId;
  }

  createWithId(options: WindowRegistryCreateWithIdOptions): string {
    if (this.newWindowsRefused) {
      throw new Error("no new window while the app is quitting");
    }
    if (this.recordsByWindowId.has(options.windowId)) {
      throw new Error(`windowId is already registered: ${options.windowId}`);
    }
    const window = this.createWindowFn({
      windowId: options.windowId,
      initialRoute: options.initialRoute,
    });
    this.register(options.windowId, window);
    options.beforeLoad?.(options.windowId);
    return options.windowId;
  }

  async loadById(windowId: string): Promise<void> {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) {
      throw new Error(`windowId is not registered: ${windowId}`);
    }
    await this.loadWindowFn(record.window);
  }

  register(windowId: string, window: TWindow): void {
    if (this.recordsByWindowId.has(windowId)) {
      throw new Error(`windowId is already registered: ${windowId}`);
    }
    if (this.windowIdByWebContentsId.has(window.webContents.id)) {
      throw new Error(
        `webContents id is already registered: ${window.webContents.id}`,
      );
    }
    const record = {
      windowId,
      webContentsId: window.webContents.id,
      window,
    };
    this.recordsByWindowId.set(windowId, record);
    this.windowIdByWebContentsId.set(record.webContentsId, windowId);
    this.mru.touch(windowId);

    const onClosed = (): void => {
      this.unregister(record);
    };
    const onFocus = (): void => {
      this.mru.touch(windowId);
      this.emitChange();
    };
    const onChange = (): void => {
      this.emitChange();
    };
    // Geometry transitions carry nothing `WindowSummary` exposes, so they get
    // their own signal rather than fanning a full windows-list broadcast at
    // every renderer on each maximize.
    const onGeometry = (): void => {
      this.events.emit("geometry");
    };
    window.on("closed", onClosed);
    window.on("focus", onFocus);
    window.on("show", onChange);
    window.on("hide", onChange);
    window.on("minimize", onGeometry);
    window.on("restore", onGeometry);
    window.on("maximize", onGeometry);
    window.on("unmaximize", onGeometry);
    window.on("page-title-updated", onChange);
    this.disposersByWindowId.set(windowId, () => {
      window.off("closed", onClosed);
      window.off("focus", onFocus);
      window.off("show", onChange);
      window.off("hide", onChange);
      window.off("minimize", onGeometry);
      window.off("restore", onGeometry);
      window.off("maximize", onGeometry);
      window.off("unmaximize", onGeometry);
      window.off("page-title-updated", onChange);
    });
    this.emitChange();
  }

  closeById(windowId: string): Promise<void> {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined || record.window.isDestroyed()) {
      return Promise.resolve();
    }
    record.window.close();
    return Promise.resolve();
  }

  minimizeById(windowId: string): Promise<void> {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined || record.window.isDestroyed()) {
      return Promise.resolve();
    }
    record.window.minimize();
    return Promise.resolve();
  }

  zoomById(windowId: string): Promise<void> {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined || record.window.isDestroyed()) {
      return Promise.resolve();
    }
    if (record.window.isMaximized()) {
      record.window.unmaximize();
      return Promise.resolve();
    }
    record.window.maximize();
    return Promise.resolve();
  }

  async forceCloseById(
    windowId: string,
    authorizeDestroy: (() => boolean) | undefined,
  ): Promise<void> {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) return;
    const authorize = (): boolean =>
      this.recordsByWindowId.get(windowId) === record &&
      (authorizeDestroy === undefined || authorizeDestroy());
    const destroy = (): void => {
      this.unregister(record);
      if (!record.window.isDestroyed()) record.window.destroy();
    };
    if (this.beforeForceClose !== undefined) {
      await this.beforeForceClose(windowId, authorize, destroy);
    } else if (authorize()) {
      destroy();
    }
  }

  focusMru(): boolean {
    const windowId = this.mru.mostRecent();
    if (windowId === null) {
      return false;
    }
    return this.focusById(windowId);
  }

  focusById(windowId: string): boolean {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined || record.window.isDestroyed()) {
      return false;
    }
    if (!record.window.isVisible()) {
      record.window.show();
      appIconBadgeWindows.shown(windowId);
    }
    record.window.focus();
    this.mru.touch(windowId);
    this.emitChange();
    return true;
  }

  list(): readonly WindowSummary[] {
    return Array.from(this.recordsByWindowId.values()).map((record) => ({
      windowId: record.windowId,
      title: readWindowTitle(record.window),
      isFocused: record.window.isFocused(),
      isVisible: record.window.isVisible(),
    }));
  }

  records(): readonly WindowRegistryRecord<TWindow>[] {
    return Array.from(this.recordsByWindowId.values());
  }

  getWindowById(windowId: string): TWindow | null {
    return this.recordsByWindowId.get(windowId)?.window ?? null;
  }

  getRecordById(windowId: string): WindowRegistryRecord<TWindow> | null {
    return this.recordsByWindowId.get(windowId) ?? null;
  }

  getRecordByWebContentsId(
    webContentsId: number,
  ): WindowRegistryRecord<TWindow> | null {
    const windowId = this.windowIdByWebContentsId.get(webContentsId);
    if (windowId === undefined) {
      return null;
    }
    return this.getRecordById(windowId);
  }

  getWebContentsById(windowId: string): TWindow["webContents"] | null {
    return this.recordsByWindowId.get(windowId)?.window.webContents ?? null;
  }

  mostRecentlyFocusedId(): string | null {
    return this.mru.mostRecent();
  }

  getMruRecord(): WindowRegistryRecord<TWindow> | null {
    const windowId = this.mru.mostRecent();
    if (windowId === null) {
      return null;
    }
    return this.getRecordById(windowId);
  }

  on(event: WindowRegistryEvent, listener: WindowRegistryListener): void {
    this.events.on(event, listener);
  }

  off(event: WindowRegistryEvent, listener: WindowRegistryListener): void {
    this.events.off(event, listener);
  }

  dispose(): void {
    for (const dispose of this.disposersByWindowId.values()) {
      dispose();
    }
    this.disposersByWindowId.clear();
    this.recordsByWindowId.clear();
    this.windowIdByWebContentsId.clear();
  }

  private emitChange(): void {
    this.events.emit("change");
  }

  private unregister(record: WindowRegistryRecord<TWindow>): void {
    this.recordsByWindowId.delete(record.windowId);
    this.windowIdByWebContentsId.delete(record.webContentsId);
    this.mru.remove(record.windowId);
    this.disposersByWindowId.get(record.windowId)?.();
    this.disposersByWindowId.delete(record.windowId);
    this.emitChange();
  }
}

function readWindowTitle(window: RegistryManagedWindow): string {
  const title = window.getTitle();
  return title.length === 0 ? "Traycer" : title;
}
