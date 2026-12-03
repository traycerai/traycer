import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  /** Chromium's own prompt, as the untouched world hands it back. */
  native: (message: string) => `answered ${message}`,
}));

vi.mock("electron", () => ({
  contextBridge: {
    executeInMainWorld: ({
      func,
      args,
    }: {
      func: (...args: unknown[]) => unknown;
      args: unknown[];
    }) => Reflect.apply(func, undefined, args),
  },
  ipcRenderer: { sendSync: () => true },
  webFrame: {
    executeJavaScriptInIsolatedWorld: (
      _worldId: number,
      _scripts: unknown,
      _userGesture: boolean,
      callback: (result: unknown) => void,
    ) => {
      callback(electron.native);
      return Promise.resolve();
    },
  },
}));

/** A frame's window, as far as the preload reads and writes it. */
interface FakeFrame {
  top: object;
  prompt: ((message: string) => unknown) | undefined;
}

/** Runs the guest preload in a main frame or an iframe; returns its window. */
async function preloadIn(mainFrame: boolean): Promise<FakeFrame> {
  const frame: FakeFrame = { top: {}, prompt: undefined };
  if (mainFrame) frame.top = frame;
  vi.resetModules();
  vi.stubGlobal("window", frame);
  await import("../guest-prompt-preload");
  return frame;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("guest prompt preload", () => {
  it("gives a main frame's page Chromium's prompt", async () => {
    const frame = await preloadIn(true);

    expect(frame.prompt?.("x")).toBe("answered x");
  });

  it("leaves an iframe's page Electron's prompt", async () => {
    const frame = await preloadIn(false);

    expect(frame.prompt).toBeUndefined();
  });
});
