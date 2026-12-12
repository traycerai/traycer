import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const fromFrame = vi.hoisted(() => vi.fn());
const fromWebContents = vi.hoisted(() => vi.fn());
const getAllWebContents = vi.hoisted(() => vi.fn());
const getFocusedWindow = vi.hoisted(() => vi.fn());
const logWarn = vi.hoisted(() => vi.fn());

vi.mock("electron", () => {
  class BaseWindow {}
  class BrowserWindow extends BaseWindow {
    static getFocusedWindow(): unknown {
      return getFocusedWindow();
    }
    static fromWebContents(contents: unknown): unknown {
      return fromWebContents(contents);
    }
    isDestroyed(): boolean {
      return false;
    }
  }
  return {
    BaseWindow,
    BrowserWindow,
    webContents: { fromFrame, getAllWebContents },
  };
});

vi.mock("../../app/logger", () => ({
  log: { warn: logWarn },
}));

import { BaseWindow, BrowserWindow } from "electron";
import { noteHeldGuestFocus } from "../../app/held-guest-focus";
import { refuseWindowReloads } from "../window-reload-controller";
import {
  reloadFocusedPage,
  reloadMenuPage,
  reportMenuReloadSession,
  takeMenuReloadTarget,
  watchMenuReloadPress,
} from "../reload-focused-page";

interface FakeContents {
  readonly id: number;
  readonly hostWebContents: FakeContents | null;
  focusedFrame: object | null;
  readonly devToolsWebContents: FakeContents | null;
  readonly isDestroyed: () => boolean;
  readonly isDevToolsFocused: () => boolean;
  readonly reload: Mock<() => void>;
  readonly reloadIgnoringCache: Mock<() => void>;
  readonly beforeMouseEvent:
    | ((event: object, input: { type: string; button: string }) => void)
    | null;
  destroy(): void;
  on(
    event: string,
    listener: (event: object, input: { type: string; button: string }) => void,
  ): void;
  off(
    event: string,
    listener: (event: object, input: { type: string; button: string }) => void,
  ): void;
  once(event: string, listener: () => void): void;
}

let nextContentsId = 0;

function fakeContents(options: {
  focusedFrame?: object | null;
  destroyed?: boolean;
  inspector?: FakeContents;
  devToolsFocused?: boolean;
  guestOf?: FakeContents;
}): FakeContents {
  let destroyed = options.destroyed === true;
  let beforeMouseEvent: FakeContents["beforeMouseEvent"] = null;
  const destroyedListeners = new Set<() => void>();
  nextContentsId += 1;
  return {
    id: nextContentsId,
    hostWebContents: options.guestOf ?? null,
    focusedFrame: options.focusedFrame ?? null,
    devToolsWebContents: options.inspector ?? null,
    isDestroyed: () => destroyed,
    isDevToolsFocused: () => options.devToolsFocused === true,
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    get beforeMouseEvent() {
      return beforeMouseEvent;
    },
    destroy: () => {
      destroyed = true;
      for (const listener of destroyedListeners) listener();
    },
    on: (_event, listener) => {
      beforeMouseEvent = listener;
    },
    off: (_event, listener) => {
      if (beforeMouseEvent === listener) beforeMouseEvent = null;
    },
    once: (_event, listener) => {
      destroyedListeners.add(listener);
    },
  };
}

/** A real `BrowserWindow` instance (per the mock) whose host is `host`. */
function buildWindow(host: FakeContents, destroyed: boolean): BrowserWindow {
  const window = new BrowserWindow();
  Object.defineProperty(window, "webContents", { value: host });
  window.isDestroyed = () => destroyed;
  return window;
}

function windowWith(host: FakeContents): BrowserWindow {
  return buildWindow(host, false);
}

function reloadWithWindowRequest(
  window: BaseWindow | undefined,
  ignoreCache: boolean,
  requestWindowReload: (owner: BrowserWindow, ignoreCache: boolean) => void,
): void {
  reloadFocusedPage(window, ignoreCache, requestWindowReload, () => false);
}

function expectNoReload(...all: readonly FakeContents[]): void {
  for (const contents of all) {
    expect(contents.reload).not.toHaveBeenCalled();
    expect(contents.reloadIgnoringCache).not.toHaveBeenCalled();
  }
}

describe("reloadFocusedPage", () => {
  beforeEach(() => {
    fromFrame.mockReset();
    fromWebContents.mockReset();
    getAllWebContents.mockReset();
    getAllWebContents.mockReturnValue([]);
    getFocusedWindow.mockReset();
    getFocusedWindow.mockReturnValue(null);
    logWarn.mockReset();
  });

  it.each([
    ["Reload", false],
    ["Force Reload", true],
  ] as const)(
    "uses the guest captured before mouse focus changes for %s",
    (_label, ignoreCache) => {
      const frame = {};
      const host = fakeContents({ focusedFrame: frame });
      const guest = fakeContents({ guestOf: host });
      const owner = windowWith(host);
      fromFrame.mockReturnValue(guest);
      const dispose = watchMenuReloadPress(owner.webContents);

      host.beforeMouseEvent?.({}, { type: "mouseDown", button: "left" });
      host.focusedFrame = null;
      reportMenuReloadSession(owner.webContents, "open", "mouse");
      const target = takeMenuReloadTarget(owner.webContents);
      reloadMenuPage(owner, ignoreCache, undefined, () => false, target);

      expect(
        ignoreCache ? guest.reloadIgnoringCache : guest.reload,
      ).toHaveBeenCalledTimes(1);
      expectNoReload(host);
      dispose();
    },
  );

  it.each(["keyboard", "closed mouse menu"] as const)(
    "does not use a stale mouse target after %s selection or cancellation",
    (path) => {
      const frame = {};
      const host = fakeContents({ focusedFrame: frame });
      const guest = fakeContents({ guestOf: host });
      const owner = windowWith(host);
      fromFrame.mockReturnValue(guest);
      const dispose = watchMenuReloadPress(owner.webContents);

      host.beforeMouseEvent?.({}, { type: "mouseDown", button: "left" });
      host.focusedFrame = null;
      reportMenuReloadSession(owner.webContents, "open", "mouse");
      if (path === "keyboard") {
        takeMenuReloadTarget(owner.webContents);
        reloadFocusedPage(owner, false, undefined, () => false);
      } else {
        reportMenuReloadSession(owner.webContents, "close", "mouse");
        reloadFocusedPage(owner, false, undefined, () => false);
      }

      expect(host.reload).toHaveBeenCalledTimes(1);
      expectNoReload(guest);
      dispose();
    },
  );

  it("does not reload a guest destroyed after the menubar press", () => {
    const frame = {};
    const host = fakeContents({ focusedFrame: frame });
    const guest = fakeContents({ guestOf: host });
    const owner = windowWith(host);
    fromFrame.mockReturnValue(guest);
    const dispose = watchMenuReloadPress(owner.webContents);

    host.beforeMouseEvent?.({}, { type: "mouseDown", button: "left" });
    guest.destroy();
    host.focusedFrame = null;
    reportMenuReloadSession(owner.webContents, "open", "mouse");
    const target = takeMenuReloadTarget(owner.webContents);
    reloadMenuPage(owner, true, undefined, () => false, target);

    expect(host.reloadIgnoringCache).toHaveBeenCalledTimes(1);
    expectNoReload(guest);
    dispose();
  });

  it("consumes a selected target before reentry can capture the next press", () => {
    const firstFrame = {};
    const secondFrame = {};
    const host = fakeContents({ focusedFrame: firstFrame });
    const owner = windowWith(host);
    const firstGuest = fakeContents({ guestOf: host });
    const secondGuest = fakeContents({ guestOf: host });
    fromFrame.mockReturnValueOnce(firstGuest).mockReturnValueOnce(secondGuest);
    const dispose = watchMenuReloadPress(owner.webContents);

    host.beforeMouseEvent?.({}, { type: "mouseDown", button: "left" });
    reportMenuReloadSession(owner.webContents, "open", "mouse");
    const consumed = takeMenuReloadTarget(owner.webContents);
    host.focusedFrame = secondFrame;
    host.beforeMouseEvent?.({}, { type: "mouseDown", button: "left" });
    reportMenuReloadSession(owner.webContents, "open", "mouse");

    expect(consumed).toBe(firstGuest);
    expect(takeMenuReloadTarget(owner.webContents)).toBe(secondGuest);
    dispose();
  });

  it.each([false, true])(
    "leaves a browser tab's reload to the tab (ignoreCache %s)",
    (ignoreCache) => {
      const host = fakeContents({ focusedFrame: {} });
      const guest = fakeContents({ guestOf: host });
      fromFrame.mockReturnValue(guest);
      const reloadBrowserTab = vi.fn(() => true);

      reloadMenuPage(
        windowWith(host),
        ignoreCache,
        undefined,
        reloadBrowserTab,
        undefined,
      );

      expect(reloadBrowserTab).toHaveBeenCalledExactlyOnceWith(
        guest.id,
        ignoreCache,
      );
      expectNoReload(guest, host);
    },
  );

  it("is a no-op without a window", () => {
    expect(() =>
      reloadFocusedPage(undefined, false, undefined, () => false),
    ).not.toThrow();
    expect(fromFrame).not.toHaveBeenCalled();
  });

  it("stays a no-op without a window when no BrowserWindow is focused", () => {
    getFocusedWindow.mockReturnValue(null);
    expect(() =>
      reloadFocusedPage(undefined, false, undefined, () => false),
    ).not.toThrow();
    expect(fromFrame).not.toHaveBeenCalled();
    expect(getAllWebContents).not.toHaveBeenCalled();
  });

  it("ignores a BaseWindow that is not a BrowserWindow", () => {
    expect(() =>
      reloadFocusedPage(new BaseWindow(), false, undefined, () => false),
    ).not.toThrow();
    expect(fromFrame).not.toHaveBeenCalled();
  });

  it("does nothing when the window itself is destroyed", () => {
    const host = fakeContents({ focusedFrame: {} });
    reloadFocusedPage(buildWindow(host, true), false, undefined, () => false);
    expect(fromFrame).not.toHaveBeenCalled();
    expectNoReload(host);
  });

  it("does nothing when the window's host is destroyed", () => {
    const host = fakeContents({ focusedFrame: {}, destroyed: true });
    reloadFocusedPage(windowWith(host), false, undefined, () => false);
    expect(fromFrame).not.toHaveBeenCalled();
    expectNoReload(host);
  });

  it("swallows and logs reload failures from a direct menu action", () => {
    const failure = new Error("reload failed");
    const host = fakeContents({ focusedFrame: null });
    host.reload.mockImplementation(() => {
      throw failure;
    });

    expect(() =>
      reloadFocusedPage(windowWith(host), false, undefined, () => false),
    ).not.toThrow();
    expect(logWarn).toHaveBeenCalledWith(
      "[menu] reloadFocusedPage failed",
      failure,
    );
  });

  it("reloads the guest that owns the focused frame, not the host", () => {
    const frame = {};
    const guest = fakeContents({});
    const host = fakeContents({ focusedFrame: frame });
    fromFrame.mockReturnValue(guest);

    reloadFocusedPage(windowWith(host), false, undefined, () => false);

    expect(fromFrame).toHaveBeenCalledWith(frame);
    expect(guest.reload).toHaveBeenCalledTimes(1);
    expect(guest.reloadIgnoringCache).not.toHaveBeenCalled();
    expectNoReload(host);
  });

  it("reloads the guest the app page holds keyboard focus for, until it no longer does", () => {
    const host = fakeContents({ focusedFrame: {} });
    const otherHost = fakeContents({});
    const guest = fakeContents({ guestOf: host });
    const otherGuest = fakeContents({ guestOf: otherHost });
    const requestWindowReload = vi.fn();
    fromFrame.mockReturnValue(host);
    fromWebContents.mockReturnValue(null);
    getAllWebContents.mockReturnValue([host, otherHost, otherGuest, guest]);
    noteHeldGuestFocus(guest, true);
    noteHeldGuestFocus(otherGuest, true);
    const owner = windowWith(host);

    reloadWithWindowRequest(owner, true, requestWindowReload);
    expect(guest.reloadIgnoringCache).toHaveBeenCalledTimes(1);
    expectNoReload(host, otherHost, otherGuest);
    expect(requestWindowReload).not.toHaveBeenCalled();

    noteHeldGuestFocus(guest, false);
    noteHeldGuestFocus(otherGuest, false);
    reloadWithWindowRequest(owner, true, requestWindowReload);
    expect(guest.reloadIgnoringCache).toHaveBeenCalledTimes(1);
    expect(requestWindowReload).toHaveBeenCalledExactlyOnceWith(owner, true);
  });

  it("reloads nothing while an authorized exit is under way, and again once it is lifted", () => {
    const frame = {};
    const host = fakeContents({ focusedFrame: frame });
    fromFrame.mockReturnValue(host);
    const owner = windowWith(host);

    refuseWindowReloads(true);
    try {
      reloadFocusedPage(owner, false, undefined, () => false);
      expectNoReload(host);
    } finally {
      refuseWindowReloads(false);
    }
    reloadFocusedPage(owner, false, undefined, () => false);
    expect(host.reload).toHaveBeenCalledTimes(1);
  });

  it("reloads the host when the focused frame is the application's own", () => {
    const frame = {};
    const host = fakeContents({ focusedFrame: frame });
    fromFrame.mockReturnValue(host);

    reloadFocusedPage(windowWith(host), false, undefined, () => false);

    expect(host.reload).toHaveBeenCalledTimes(1);
  });

  it("routes an application-window reload through the renderer request seam", () => {
    const host = fakeContents({ focusedFrame: {} });
    const owner = windowWith(host);
    const requestWindowReload = vi.fn();
    fromFrame.mockReturnValue(host);

    reloadWithWindowRequest(owner, false, requestWindowReload);

    expect(requestWindowReload).toHaveBeenCalledExactlyOnceWith(owner, false);
    expectNoReload(host);
  });

  it("keeps force reload on the application-window request seam", () => {
    const host = fakeContents({ focusedFrame: {} });
    const owner = windowWith(host);
    const requestWindowReload = vi.fn();
    fromFrame.mockReturnValue(host);

    reloadWithWindowRequest(owner, true, requestWindowReload);

    expect(requestWindowReload).toHaveBeenCalledExactlyOnceWith(owner, true);
    expectNoReload(host);
  });

  it("still reloads a focused guest directly without requesting a window reload", () => {
    const frame = {};
    const guest = fakeContents({});
    const host = fakeContents({ focusedFrame: frame });
    const requestWindowReload = vi.fn();
    fromFrame.mockReturnValue(guest);
    fromWebContents.mockReturnValue(null);

    reloadWithWindowRequest(windowWith(host), false, requestWindowReload);

    expect(guest.reload).toHaveBeenCalledTimes(1);
    expect(requestWindowReload).not.toHaveBeenCalled();
    expectNoReload(host);
  });

  it("routes attached DevTools reloads through the owning application window", () => {
    const host = fakeContents({ focusedFrame: {}, devToolsFocused: true });
    const owner = windowWith(host);
    const requestWindowReload = vi.fn();
    fromWebContents.mockReturnValue(owner);

    reloadWithWindowRequest(owner, false, requestWindowReload);

    expect(fromWebContents).not.toHaveBeenCalled();
    expect(requestWindowReload).toHaveBeenCalledExactlyOnceWith(owner, false);
    expectNoReload(host);
  });

  it("routes a detached inspector reload through the inspected application window", () => {
    const inspector = fakeContents({});
    const inspectedHost = fakeContents({ inspector });
    const inspectedWindow = windowWith(inspectedHost);
    const ownerHost = fakeContents({ focusedFrame: {} });
    const owner = windowWith(ownerHost);
    const requestWindowReload = vi.fn();
    fromFrame.mockReturnValue(inspector);
    fromWebContents.mockReturnValue(inspectedWindow);
    getAllWebContents.mockReturnValue([inspectedHost, ownerHost]);

    reloadWithWindowRequest(owner, true, requestWindowReload);

    expect(fromWebContents).toHaveBeenCalledExactlyOnceWith(inspectedHost);
    expect(requestWindowReload).toHaveBeenCalledExactlyOnceWith(
      inspectedWindow,
      true,
    );
    expectNoReload(inspector, inspectedHost, ownerHost);
  });

  it("keeps a detached inspector's inspected guest on the direct reload path", () => {
    const inspector = fakeContents({});
    const inspectedGuest = fakeContents({ inspector });
    const ownerHost = fakeContents({ focusedFrame: {} });
    const owner = windowWith(ownerHost);
    const requestWindowReload = vi.fn();
    fromFrame.mockReturnValue(inspector);
    fromWebContents.mockReturnValue(null);
    getAllWebContents.mockReturnValue([inspectedGuest, ownerHost]);

    reloadWithWindowRequest(owner, false, requestWindowReload);

    expect(fromWebContents).toHaveBeenCalledExactlyOnceWith(inspectedGuest);
    expect(inspectedGuest.reload).toHaveBeenCalledOnce();
    expect(requestWindowReload).not.toHaveBeenCalled();
    expectNoReload(inspector, ownerHost);
  });

  it("falls back to the host when no frame is focused", () => {
    const host = fakeContents({ focusedFrame: null });
    fromFrame.mockReturnValue(undefined);

    reloadFocusedPage(windowWith(host), false, undefined, () => false);

    expect(host.reload).toHaveBeenCalledTimes(1);
  });

  it("falls back to the host when the frame maps to no contents", () => {
    const host = fakeContents({ focusedFrame: {} });
    fromFrame.mockReturnValue(undefined);

    reloadFocusedPage(windowWith(host), false, undefined, () => false);

    expect(host.reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload anything when the resolved guest is destroyed", () => {
    const guest = fakeContents({ destroyed: true });
    const host = fakeContents({ focusedFrame: {} });
    fromFrame.mockReturnValue(guest);

    reloadFocusedPage(windowWith(host), false, undefined, () => false);

    expectNoReload(guest, host);
  });

  it("force reload calls reloadIgnoringCache on the focused guest only", () => {
    const guest = fakeContents({});
    const host = fakeContents({ focusedFrame: {} });
    fromFrame.mockReturnValue(guest);

    reloadFocusedPage(windowWith(host), true, undefined, () => false);

    expect(guest.reloadIgnoringCache).toHaveBeenCalledTimes(1);
    expect(guest.reload).not.toHaveBeenCalled();
    expectNoReload(host);
  });

  it("force reload on the host uses reloadIgnoringCache too", () => {
    const host = fakeContents({ focusedFrame: null });

    reloadFocusedPage(windowWith(host), true, undefined, () => false);

    expect(host.reloadIgnoringCache).toHaveBeenCalledTimes(1);
    expect(host.reload).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "reloads the inspected guest when its detached inspector is focused (ignoreCache=%s)",
    (ignoreCache) => {
      const inspector = fakeContents({});
      const guest = fakeContents({ inspector });
      const other = fakeContents({});
      const host = fakeContents({ focusedFrame: {} });
      fromFrame.mockReturnValue(inspector);
      getAllWebContents.mockReturnValue([other, host, guest]);

      reloadFocusedPage(windowWith(host), ignoreCache, undefined, () => false);

      const reloaded = ignoreCache ? "reloadIgnoringCache" : "reload";
      const untouched = ignoreCache ? "reload" : "reloadIgnoringCache";
      expect(guest[reloaded]).toHaveBeenCalledTimes(1);
      expect(guest[untouched]).not.toHaveBeenCalled();
      expectNoReload(inspector, other, host);
    },
  );

  it.each([false, true])(
    "reloads the application when its own inspector is focused (ignoreCache=%s)",
    (ignoreCache) => {
      const inspector = fakeContents({});
      const host = fakeContents({ focusedFrame: {}, inspector });
      const guest = fakeContents({});
      fromFrame.mockReturnValue(inspector);
      getAllWebContents.mockReturnValue([guest, host]);

      reloadFocusedPage(windowWith(host), ignoreCache, undefined, () => false);

      const reloaded = ignoreCache ? "reloadIgnoringCache" : "reload";
      expect(host[reloaded]).toHaveBeenCalledTimes(1);
      expectNoReload(inspector, guest);
    },
  );

  it("does not reload when the inspected page is destroyed", () => {
    const inspector = fakeContents({});
    const guest = fakeContents({ inspector, destroyed: true });
    const host = fakeContents({ focusedFrame: {} });
    fromFrame.mockReturnValue(inspector);
    getAllWebContents.mockReturnValue([guest, host]);

    reloadFocusedPage(windowWith(host), false, undefined, () => false);

    expectNoReload(inspector, guest, host);
  });

  it.each([false, true])(
    "reloads the app when its built-in DevTools has focus although the last focused frame was a guest (ignoreCache=%s)",
    (ignoreCache) => {
      const guest = fakeContents({});
      const host = fakeContents({ focusedFrame: {}, devToolsFocused: true });
      fromFrame.mockReturnValue(guest);
      getAllWebContents.mockReturnValue([guest, host]);

      reloadFocusedPage(windowWith(host), ignoreCache, undefined, () => false);

      const reloaded = ignoreCache ? "reloadIgnoringCache" : "reload";
      expect(host[reloaded]).toHaveBeenCalledTimes(1);
      expectNoReload(guest);
    },
  );

  it("resolves an undefined callback window to the focused BrowserWindow when built-in DevTools has focus", () => {
    const guest = fakeContents({});
    const host = fakeContents({ focusedFrame: {}, devToolsFocused: true });
    fromFrame.mockReturnValue(guest);
    getAllWebContents.mockReturnValue([guest, host]);
    getFocusedWindow.mockReturnValue(windowWith(host));

    reloadFocusedPage(undefined, false, undefined, () => false);

    expect(host.reload).toHaveBeenCalledTimes(1);
    expectNoReload(guest);
  });
});
