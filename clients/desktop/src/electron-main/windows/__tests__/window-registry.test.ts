import { describe, expect, it, onTestFinished } from "vitest";
import { WindowRegistry, type RegistryManagedWindow } from "../window-registry";

class FakeWebContents {
  private readonly listeners = new Set<() => void>();
  private crashed = false;

  constructor(readonly id: number) {}

  isCrashed(): boolean {
    return this.crashed;
  }

  on(_event: "render-process-gone", listener: () => void): void {
    this.listeners.add(listener);
  }

  off(_event: "render-process-gone", listener: () => void): void {
    this.listeners.delete(listener);
  }

  crash(): void {
    this.crashed = true;
    for (const listener of this.listeners) listener();
  }
}

class FakeWindow implements RegistryManagedWindow {
  readonly webContents: FakeWebContents;
  private readonly listeners = new Map<string, Set<() => void>>();
  private destroyed = false;
  private visible = false;
  private focused = false;
  private maximized = false;
  private minimized = false;
  private title = "";
  closeCalls = 0;
  destroyCalls = 0;
  focusCalls = 0;
  maximizeCalls = 0;
  minimizeCalls = 0;
  restoreCalls = 0;
  showCalls = 0;
  unmaximizeCalls = 0;

  constructor(webContentsId: number) {
    this.webContents = new FakeWebContents(webContentsId);
  }

  close(): void {
    this.closeCalls += 1;
    this.destroyed = true;
    this.emit("closed");
  }

  destroy(): void {
    this.destroyCalls += 1;
    this.destroyed = true;
    this.emit("closed");
  }

  focus(): void {
    this.focusCalls += 1;
    this.focused = true;
    this.emit("focus");
  }

  getTitle(): string {
    return this.title;
  }

  isMaximized(): boolean {
    return this.maximized;
  }

  isMinimized(): boolean {
    return this.minimized;
  }

  minimize(): void {
    this.minimizeCalls += 1;
    this.minimized = true;
  }

  restore(): void {
    this.restoreCalls += 1;
    this.minimized = false;
  }

  maximize(): void {
    this.maximizeCalls += 1;
    this.maximized = true;
  }

  unmaximize(): void {
    this.unmaximizeCalls += 1;
    this.maximized = false;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isFocused(): boolean {
    return this.focused;
  }

  isVisible(): boolean {
    return this.visible;
  }

  show(): void {
    this.showCalls += 1;
    this.visible = true;
    this.emit("show");
  }

  setTitle(next: string): void {
    this.title = next;
    this.emit("page-title-updated");
  }

  hide(): void {
    this.visible = false;
    this.emit("hide");
  }

  on(event: string, listener: () => void): void {
    const bucket = this.listeners.get(event) ?? new Set<() => void>();
    bucket.add(listener);
    this.listeners.set(event, bucket);
  }

  off(event: string, listener: () => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener();
    }
  }
}

describe("WindowRegistry", () => {
  it("tracks windows, webContents ids, MRU focus, and close removal", async () => {
    let nextWebContentsId = 10;
    const created: FakeWindow[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(nextWebContentsId);
        nextWebContentsId += 1;
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });
    const changes: number[] = [];
    registry.on("change", () => {
      changes.push(registry.list().length);
    });

    const windowA = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    const windowB = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    created[0].setTitle("Alpha");
    created[1].setTitle("Beta");

    expect(registry.records().map((record) => record.windowId)).toEqual([
      windowA,
      windowB,
    ]);
    expect(registry.getRecordByWebContentsId(10)?.windowId).toBe(windowA);
    expect(registry.mostRecentlyFocusedId()).toBe(windowB);

    expect(registry.focusById(windowA)).toBe(true);
    expect(created[0].showCalls).toBe(1);
    expect(created[0].focusCalls).toBe(1);
    expect(registry.mostRecentlyFocusedId()).toBe(windowA);
    expect(registry.list()).toContainEqual({
      windowId: windowA,
      title: "Alpha",
      isFocused: true,
      isVisible: true,
    });

    await registry.closeById(windowA);
    expect(created[0].closeCalls).toBe(1);
    expect(registry.getRecordById(windowA)).toBeNull();
    expect(registry.mostRecentlyFocusedId()).toBe(windowB);
    expect(changes.length).toBeGreaterThan(0);
  });

  it("skips a destroyed window before reading its webContents", () => {
    const window = new FakeWindow(10);
    const registry = new WindowRegistry({
      createWindow: () => window,
      loadWindow: async () => undefined,
    });
    // Run before the registry's own closed listener removes the record.
    window.on("closed", () => {
      Object.defineProperty(window, "webContents", {
        get() {
          throw new TypeError("Object has been destroyed");
        },
      });
      expect(registry.windowIdsByRecency()).toEqual([]);
    });
    registry.register("closing", window, null);
    window.destroy();
  });

  it("drops a crashed renderer from the MRU candidates and signals the sibling", async () => {
    let nextWebContentsId = 50;
    const created: FakeWindow[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(nextWebContentsId);
        nextWebContentsId += 1;
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });
    let changes = 0;
    registry.on("change", () => {
      changes += 1;
    });
    const siblingId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    await registry.create({ initialRoute: "/", beforeLoad: null });
    const crashedWindow = created[1];
    if (crashedWindow === undefined)
      throw new Error("missing crashed window fixture");
    const beforeCrash = changes;

    expect(registry.windowIdsByRecency()).toHaveLength(2);
    crashedWindow.webContents.crash();

    expect(changes).toBeGreaterThan(beforeCrash);
    expect(registry.windowIdsByRecency()).toEqual([siblingId]);
  });

  it("brings a minimised window back when it is focused", async () => {
    const created: FakeWindow[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(30);
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });
    const windowId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    created[0].minimize();

    expect(registry.focusById(windowId)).toBe(true);

    expect(created[0].isMinimized()).toBe(false);
    expect(created[0].isFocused()).toBe(true);
  });

  // Restoring a window that is not minimised can undo its maximised state.
  it("leaves a maximised window as it is when it is focused", async () => {
    const created: FakeWindow[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(40);
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });
    const windowId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    created[0].maximize();

    expect(registry.focusById(windowId)).toBe(true);

    expect(created[0].restoreCalls).toBe(0);
    expect(created[0].isMaximized()).toBe(true);
    expect(created[0].isFocused()).toBe(true);
  });

  it("force-closes a hidden window that intercepted normal close", async () => {
    let nextWebContentsId = 20;
    const created: FakeWindow[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(nextWebContentsId);
        nextWebContentsId += 1;
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });

    const windowId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    created[0].close = (): void => {
      created[0].closeCalls += 1;
      created[0].hide();
    };

    await registry.closeById(windowId);
    expect(created[0].closeCalls).toBe(1);
    expect(registry.getRecordById(windowId)).not.toBeNull();

    await registry.forceCloseById(windowId, undefined);
    expect(created[0].destroyCalls).toBe(1);
    expect(registry.getRecordById(windowId)).toBeNull();
  });

  it("minimizes and toggles zoom for registered windows", async () => {
    let nextWebContentsId = 25;
    const created: FakeWindow[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(nextWebContentsId);
        nextWebContentsId += 1;
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });

    const windowId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });

    await registry.minimizeById(windowId);
    await registry.zoomById(windowId);
    await registry.zoomById(windowId);

    expect(created[0].minimizeCalls).toBe(1);
    expect(created[0].maximizeCalls).toBe(1);
    expect(created[0].unmaximizeCalls).toBe(1);
  });

  it("registers an explicit persisted id and defers load until loadById", async () => {
    let nextWebContentsId = 30;
    const created: FakeWindow[] = [];
    const loadCalls: Array<{
      webContentsId: number;
    }> = [];
    const beforeLoadCalls: string[] = [];
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(nextWebContentsId);
        nextWebContentsId += 1;
        created.push(window);
        return window;
      },
      loadWindow: async (window) => {
        loadCalls.push({ webContentsId: window.webContents.id });
      },
    });

    const windowId = registry.createWithId({
      windowId: "persisted-window-a",
      initialRoute: "/epics/epic-a/tab-a",
      beforeLoad: (id) => beforeLoadCalls.push(id),
    });

    expect(windowId).toBe("persisted-window-a");
    expect(registry.getRecordById("persisted-window-a")?.windowId).toBe(
      "persisted-window-a",
    );
    expect(beforeLoadCalls).toEqual(["persisted-window-a"]);
    // create/register only - no renderer load yet.
    expect(loadCalls).toEqual([]);

    await registry.loadById("persisted-window-a");
    expect(loadCalls).toEqual([{ webContentsId: 30 }]);
    expect(registry.mostRecentlyFocusedId()).toBe("persisted-window-a");
  });

  it("rejects duplicate live window ids", async () => {
    let nextWebContentsId = 40;
    const registry = new WindowRegistry<FakeWindow>({
      createWindow: () => {
        const window = new FakeWindow(nextWebContentsId);
        nextWebContentsId += 1;
        return window;
      },
      loadWindow: async () => undefined,
    });

    registry.createWithId({
      windowId: "dup-window",
      initialRoute: "/",
      beforeLoad: null,
    });

    expect(() =>
      registry.createWithId({
        windowId: "dup-window",
        initialRoute: "/",
        beforeLoad: null,
      }),
    ).toThrow(/already registered/);
    expect(() =>
      registry.register("dup-window", new FakeWindow(99), null),
    ).toThrow(/already registered/);
    await expect(registry.loadById("missing-window")).rejects.toThrow(
      /not registered/,
    );
  });

  it.each([
    { platform: "linux", moveEvent: "move" },
    { platform: "darwin", moveEvent: "moved" },
    { platform: "win32", moveEvent: "moved" },
  ])(
    "reports a window's $moveEvent on $platform until the window closes",
    ({ platform, moveEvent }) => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", {
        configurable: true,
        value: platform,
      });
      onTestFinished(() => {
        Object.defineProperty(process, "platform", {
          configurable: true,
          value: originalPlatform,
        });
      });
      const window = new FakeWindow(60);
      const registry = new WindowRegistry<FakeWindow>({
        createWindow: () => window,
        loadWindow: async () => undefined,
      });
      let moves = 0;
      registry.on("moved", () => {
        moves += 1;
      });
      registry.register("moving-window", window, null);

      window.emit(moveEvent);
      expect(moves).toBe(1);

      window.close();
      window.emit(moveEvent);
      expect(moves).toBe(1);
    },
  );
});
