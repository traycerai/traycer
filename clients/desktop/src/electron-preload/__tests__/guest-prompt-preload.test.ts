import { afterEach, describe, expect, it, vi } from "vitest";
import { GUEST_PAGE_KEY_CHANNEL } from "../../ipc-contracts/guest-page-channels";

const electron = vi.hoisted(() => ({
  executeInMainWorld: vi.fn(),
  executeJavaScriptInIsolatedWorld: vi.fn(() => Promise.resolve()),
  send: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: { executeInMainWorld: electron.executeInMainWorld },
  ipcRenderer: { send: electron.send },
  webFrame: {
    executeJavaScriptInIsolatedWorld: electron.executeJavaScriptInIsolatedWorld,
  },
}));

/**
 * Runs the guest preload in a frame whose window is `frame`; resolves with
 * the key check it loaded.
 */
async function preloadIn(frame: { top: object }): Promise<unknown> {
  vi.resetModules();
  vi.stubGlobal("window", frame);
  await import("../guest-prompt-preload");
  return (await import("../guest-page-keys")).installPageKeyCheck;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("guest preload", () => {
  it.each([
    ["main frame", true],
    ["iframe", false],
  ])(
    "gives the %s's page the key check, and Chromium's prompt only to a main frame",
    async (_frame, isMainFrame) => {
      const frame = { top: {} };
      if (isMainFrame) frame.top = frame;

      const installPageKeyCheck = await preloadIn(frame);

      expect(electron.executeInMainWorld).toHaveBeenCalledOnce();
      const [{ func, args }] = electron.executeInMainWorld.mock.calls[0];
      expect(func).toBe(installPageKeyCheck);
      const report = {
        key: { key: "r", code: "KeyR", control: true },
        prevented: false,
      };
      Reflect.apply(args[0], undefined, [report]);
      expect(electron.send).toHaveBeenCalledWith(
        GUEST_PAGE_KEY_CHANNEL,
        report,
      );
      expect(electron.executeJavaScriptInIsolatedWorld.mock.calls.length).toBe(
        isMainFrame ? 1 : 0,
      );
    },
  );
});
