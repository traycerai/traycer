import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  /** Chromium's own prompt, as the untouched world hands it back. */
  native: (message: string) => `answered ${message}`,
  /** Every call the preload makes into Electron. */
  calls: [] as string[],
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
  ipcRenderer: {
    sendSync: () => true,
    on: () => {
      electron.calls.push("ipcRenderer.on");
    },
  },
  webFrame: {
    executeJavaScriptInIsolatedWorld: (
      _worldId: number,
      _scripts: unknown,
      _userGesture: boolean,
      callback: (result: unknown) => void,
    ) => {
      electron.calls.push("webFrame.executeJavaScriptInIsolatedWorld");
      callback(electron.native);
      return Promise.resolve();
    },
  },
}));

async function loadPreload(page: "main frame" | "embedded page") {
  const frame: {
    prompt: ((message: string) => unknown) | undefined;
    top: object | null;
    addEventListener: () => void;
  } = {
    prompt: undefined,
    top: null,
    // The preload listens for the page's presses as it loads.
    addEventListener: () => {
      electron.calls.push("window.addEventListener");
    },
  };
  frame.top = page === "main frame" ? frame : {};
  vi.resetModules();
  vi.stubGlobal("window", frame);
  await import("../guest-prompt-preload");
  return frame;
}

afterEach(() => {
  electron.calls.length = 0;
  vi.unstubAllGlobals();
});

describe("guest prompt preload", () => {
  it("gives a main frame's page Chromium's prompt", async () => {
    const frame = await loadPreload("main frame");

    expect(frame.prompt?.("x")).toBe("answered x");
  });

  it("does nothing in an embedded page", async () => {
    const frame = await loadPreload("embedded page");

    expect(electron.calls).toEqual([]);
    expect(frame.prompt).toBeUndefined();
  });
});
