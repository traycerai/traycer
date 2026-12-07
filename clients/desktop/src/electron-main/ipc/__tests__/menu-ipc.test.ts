import { EventEmitter } from "node:events";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const electronState = vi.hoisted(() => ({
  fromWebContents: vi.fn(),
  getApplicationMenu: vi.fn(),
  getMenuItemById: vi.fn(),
  popup: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    fromWebContents: (...args: unknown[]) =>
      electronState.fromWebContents(...args),
  },
  Menu: {
    getApplicationMenu: (...args: unknown[]) =>
      electronState.getApplicationMenu(...args),
  },
}));

import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import { registerMenuIpc, scaleMenuAnchor } from "../menu-ipc";

interface FakeBridge {
  channel: string | null;
  handler: ((event: unknown, ...args: unknown[]) => unknown) | null;
  handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
  syncHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>;
  resolveSenderWindowId(event: unknown): string | null;
  reloadBrowserTab(webContentsId: number, ignoreCache: boolean): boolean;
  handleSync(
    channel: string,
    handler: (event: unknown, ...args: unknown[]) => unknown,
  ): void;
  handleInvoke(
    channel: string,
    handler: (event: unknown, ...args: unknown[]) => unknown,
  ): void;
}

function makeBridge(): FakeBridge {
  return {
    channel: null,
    handler: null,
    handlers: new Map(),
    syncHandlers: new Map(),
    resolveSenderWindowId: vi.fn(() => "window-a"),
    reloadBrowserTab: vi.fn(() => false),
    handleSync(channel, handler) {
      this.syncHandlers.set(channel, handler);
    },
    handleInvoke(channel, handler) {
      this.channel = channel;
      this.handler = handler;
      this.handlers.set(channel, handler);
    },
  };
}

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "platform",
);

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });
}

function registerForTest(): {
  readonly bridge: FakeBridge;
  readonly window: {
    readonly isDestroyed: () => boolean;
    readonly webContents: { readonly getZoomFactor: () => number };
  };
} {
  const window = {
    isDestroyed: () => false,
    webContents: { getZoomFactor: () => 1.5 },
  };
  electronState.fromWebContents.mockReturnValue(window);
  electronState.getApplicationMenu.mockReturnValue({
    getMenuItemById: electronState.getMenuItemById,
  });
  electronState.getMenuItemById.mockReturnValue({
    submenu: { popup: electronState.popup },
  });
  const bridge = makeBridge();
  registerMenuIpc(bridge as never);
  return { bridge, window };
}

beforeEach(() => {
  setPlatform("linux");
  electronState.fromWebContents.mockReset();
  electronState.getApplicationMenu.mockReset();
  electronState.getMenuItemById.mockReset();
  electronState.popup.mockReset();
});

afterAll(() => {
  if (originalPlatformDescriptor !== undefined) {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);
  }
});

describe("scaleMenuAnchor", () => {
  it("converts renderer CSS coordinates to zoomed popup coordinates", () => {
    expect(scaleMenuAnchor(40, 1.5)).toBe(60);
    expect(scaleMenuAnchor(40, 0.67)).toBe(27);
  });

  it("clamps negative coordinates and rejects invalid zoom factors", () => {
    expect(scaleMenuAnchor(-12, 2)).toBe(0);
    expect(scaleMenuAnchor(40, Number.NaN)).toBe(40);
  });
});

describe("registerMenuIpc", () => {
  it("serializes stale mouse Reload selection failures over the sync channel", () => {
    const { bridge } = registerForTest();
    const handler = bridge.syncHandlers.get(RunnerHostInvoke.menuExecuteItem);
    if (handler === undefined) throw new Error("sync menu handler missing");

    expect(
      handler(
        { sender: new EventEmitter() },
        { kind: "mouseMenuReload", revision: 4, itemId: "view/0" },
      ),
    ).toEqual({
      ok: false,
      error: "The application menu changed. Open it again to continue.",
    });
  });

  it("records menu open and close modality synchronously per sender", () => {
    const { bridge } = registerForTest();
    const handler = bridge.syncHandlers.get(RunnerHostInvoke.menuExecuteItem);
    if (handler === undefined) throw new Error("sync menu handler missing");
    const sender = new EventEmitter();

    expect(
      handler(
        { sender },
        { kind: "menuSession", phase: "open", modality: "mouse" },
      ),
    ).toBeNull();
    expect(
      handler(
        { sender },
        { kind: "menuSession", phase: "close", modality: "mouse" },
      ),
    ).toBeNull();
    expect(
      handler(
        { sender },
        { kind: "menuSession", phase: "open", modality: "keyboard" },
      ),
    ).toBeNull();
    expect(
      handler(
        { sender },
        { kind: "menuSession", phase: "close", modality: "keyboard" },
      ),
    ).toBeNull();
  });

  it("passes the menu selection modality with the item execution", () => {
    const { bridge } = registerForTest();
    const handler = bridge.handlers.get(RunnerHostInvoke.menuExecuteItem);
    if (handler === undefined) throw new Error("menu handler missing");
    const sender = new EventEmitter();

    expect(() => handler({ sender }, 3, "view/2/1")).toThrow(
      "The application menu changed",
    );
  });

  it("opens the requested native submenu on Linux with zoomed coordinates", () => {
    const { bridge } = registerForTest();

    expect(bridge.channel).toBe(RunnerHostInvoke.menuOpenTopLevel);
    bridge.handler?.({ sender: {} }, "file", 40, 20);

    expect(electronState.getMenuItemById).toHaveBeenCalledWith(
      "traycer.top-level-menu.file",
    );
    expect(electronState.popup).toHaveBeenCalledWith({
      window: expect.any(Object),
      x: 60,
      y: 30,
    });
  });

  it("keeps menu id and coordinate validation on Linux", () => {
    const { bridge } = registerForTest();
    const handler = bridge.handler;
    if (handler === null) throw new Error("menu handler missing");

    expect(() => handler({ sender: {} }, "unknown", 0, 0)).toThrow(
      "menu.openTopLevel requires a known menu id",
    );
    expect(() => handler({ sender: {} }, "file", Number.NaN, 0)).toThrow(
      "menu.openTopLevel requires a finite x coordinate",
    );
    expect(() =>
      handler({ sender: {} }, "file", 0, Number.POSITIVE_INFINITY),
    ).toThrow("menu.openTopLevel requires a finite y coordinate");
  });

  it("continues to ignore the request on macOS", () => {
    setPlatform("darwin");
    const { bridge } = registerForTest();

    bridge.handler?.({ sender: {} }, "file", 40, 20);

    expect(electronState.getApplicationMenu).not.toHaveBeenCalled();
    expect(electronState.popup).not.toHaveBeenCalled();
  });

  it("records dirty state and dialog availability synchronously per WebContents", () => {
    const { bridge } = registerForTest();
    const handler = bridge.syncHandlers.get(RunnerHostInvoke.menuExecuteItem);
    if (handler === undefined) throw new Error("sync menu handler missing");
    const sender = new EventEmitter();

    expect(
      handler({ sender }, { kind: "windowReloadDirty", dirty: true }),
    ).toBeNull();
    expect(
      handler(
        { sender },
        {
          kind: "windowReloadDialogAvailable",
          available: true,
        },
      ),
    ).toBeNull();
    expect(sender.listenerCount("did-navigate")).toBe(1);
    expect(sender.listenerCount("did-fail-load")).toBe(0);
    expect(sender.listenerCount("render-process-gone")).toBe(1);
    expect(sender.listenerCount("unresponsive")).toBe(1);
    expect(sender.listenerCount("responsive")).toBe(1);

    expect(
      handler(
        { sender },
        {
          kind: "windowReloadDialogAvailable",
          available: false,
        },
      ),
    ).toBeNull();
  });

  it.each([false, true])(
    "routes a clean reload request through its owning WebContents with ignoreCache=%s",
    (ignoreCache) => {
      const bridge = makeBridge();
      registerMenuIpc(bridge as never);
      const handler = bridge.handlers.get(RunnerHostInvoke.menuExecuteItem);
      if (handler === undefined) throw new Error("menu handler missing");
      const sender = Object.assign(new EventEmitter(), {
        isDestroyed: vi.fn(() => false),
        reload: vi.fn(),
        reloadIgnoringCache: vi.fn(),
      });
      const window = {
        isDestroyed: vi.fn(() => false),
        webContents: sender,
      };
      const focusedWindowContents = {
        reload: vi.fn(),
        reloadIgnoringCache: vi.fn(),
      };
      electronState.fromWebContents.mockReturnValue({
        webContents: focusedWindowContents,
      });
      electronState.fromWebContents.mockReturnValueOnce(window);

      handler({ sender }, { kind: "requestWindowReload", ignoreCache }, null);

      expect(electronState.fromWebContents).toHaveBeenCalledExactlyOnceWith(
        sender,
      );
      expect(bridge.resolveSenderWindowId).toHaveBeenCalledExactlyOnceWith({
        sender,
      });
      expect(window.isDestroyed).toHaveBeenCalledOnce();
      expect(sender.reload).toHaveBeenCalledTimes(ignoreCache ? 0 : 1);
      expect(sender.reloadIgnoringCache).toHaveBeenCalledTimes(
        ignoreCache ? 1 : 0,
      );
      expect(focusedWindowContents.reload).not.toHaveBeenCalled();
      expect(focusedWindowContents.reloadIgnoringCache).not.toHaveBeenCalled();
    },
  );
});
