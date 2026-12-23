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
  // The preload also listens for main's questions as it loads.
  ipcRenderer: { sendSync: () => true, on: () => undefined },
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

async function loadPreload() {
  const frame: {
    prompt: ((message: string) => unknown) | undefined;
    addEventListener: () => void;
  } = {
    prompt: undefined,
    // The preload listens for the page's presses as it loads.
    addEventListener: () => undefined,
  };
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
    const frame = await loadPreload();

    expect(frame.prompt?.("x")).toBe("answered x");
  });
});
