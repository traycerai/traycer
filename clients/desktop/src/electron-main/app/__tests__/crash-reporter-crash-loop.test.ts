import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SentryMessageCapture } from "../crash-reporter-state";

/**
 * `crash-reporter-state` keeps its enabled flag in module scope and exports
 * no reset. Each test loads a fresh module graph so one case's
 * `markSentryEnabled()` cannot leak into the next, and so the reload-history
 * map starts empty with it.
 */
const WINDOW_MS = 60_000;
const EXIT_CODE = -2147483645;
const EXIT_REASON = "crashed";
const CRASH_LOOP_MESSAGE = "Window left dead after repeated renderer crashes";
const T0 = new Date("2026-06-01T12:00:00.000Z");
const APP_WEB_CONTENTS_ID = 17;

interface GoneWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  getURL(): string;
  once(event: string, listener: () => void): void;
}

interface GoneDetails {
  readonly reason: string;
  readonly exitCode: number;
}

type AppListener = (
  event: unknown,
  webContents: GoneWebContents,
  details: GoneDetails,
) => void;

const harness = vi.hoisted(() => ({
  listeners: new Map<string, AppListener>(),
  reload: vi.fn(),
  error: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    on: (event: string, listener: AppListener): void => {
      harness.listeners.set(event, listener);
    },
    once: (): void => undefined,
  },
  BrowserWindow: {
    // The app window answers for its own renderer and for every contents it
    // embeds, as Electron's does: a `<webview>` guest resolves to it too.
    fromWebContents: (
      contents: GoneWebContents,
    ): {
      readonly webContents: { readonly id: number };
      isDestroyed(): boolean;
      reload(): void;
    } => {
      if (contents.isDestroyed())
        throw new TypeError("Object has been destroyed");
      return {
        webContents: { id: APP_WEB_CONTENTS_ID },
        isDestroyed: (): boolean => false,
        reload: harness.reload,
      };
    },
  },
  crashReporter: {
    start: (): void => undefined,
  },
}));

vi.mock("../logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: harness.error,
    debug: vi.fn(),
  },
}));

vi.mock("../../../config", () => ({
  config: { environment: "test", sentryDsn: "" },
  isDevBuild: false,
}));

vi.mock("@sentry/electron/main", () => ({
  captureMessage: harness.captureMessage,
}));

interface LoadedCrashReporter {
  readonly installProcessGoneListeners: () => void;
  readonly markSentryEnabled: (capture: SentryMessageCapture) => void;
}

const crashedWebContents: GoneWebContents = {
  id: APP_WEB_CONTENTS_ID,
  isDestroyed: () => false,
  getURL(): string {
    return "app://traycer/";
  },
  once(): void {
    return undefined;
  },
};

/** A real tab's `<webview>` guest, drawn inside the app window. */
const guestWebContents: GoneWebContents = {
  id: 20,
  isDestroyed: () => false,
  getURL(): string {
    return "http://localhost:5173/";
  },
  once(): void {
    return undefined;
  },
};

async function loadCrashReporter(): Promise<LoadedCrashReporter> {
  vi.resetModules();
  harness.listeners.clear();
  harness.reload.mockClear();
  harness.error.mockClear();
  harness.captureMessage.mockClear();
  const reporter = await import("../crash-reporter");
  const state = await import("../crash-reporter-state");
  return {
    installProcessGoneListeners: reporter.installProcessGoneListeners,
    markSentryEnabled: state.markSentryEnabled,
  };
}

function emitRendererCrash(): void {
  emitCrashOf(crashedWebContents);
}

function emitCrashOf(webContents: GoneWebContents): void {
  const listener = harness.listeners.get("render-process-gone");
  if (listener === undefined) {
    throw new Error("render-process-gone listener was not registered");
  }
  listener(undefined, webContents, {
    reason: EXIT_REASON,
    exitCode: EXIT_CODE,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("installProcessGoneListeners", () => {
  it("logs a destroyed guest without consulting its native owner", async () => {
    const { installProcessGoneListeners } = await loadCrashReporter();
    installProcessGoneListeners();
    const getURL = vi.fn(() => {
      throw new TypeError("Object has been destroyed");
    });
    emitCrashOf({ ...guestWebContents, isDestroyed: () => true, getURL });

    expect(getURL).not.toHaveBeenCalled();
    expect(harness.error).toHaveBeenCalledWith(
      "[crash-reporter] render-process-gone",
      { reason: EXIT_REASON, exitCode: EXIT_CODE },
    );
    expect(harness.reload).not.toHaveBeenCalled();
  });

  it("still reloads a live window when Electron rejects the address read", async () => {
    const { installProcessGoneListeners } = await loadCrashReporter();
    installProcessGoneListeners();
    emitCrashOf({
      ...crashedWebContents,
      getURL() {
        throw new TypeError("Object has been destroyed");
      },
    });

    expect(harness.error).toHaveBeenCalledWith(
      "[crash-reporter] render-process-gone",
      { reason: EXIT_REASON, exitCode: EXIT_CODE },
    );
    expect(harness.reload).toHaveBeenCalledTimes(1);
  });

  it("propagates unrelated address errors", async () => {
    const { installProcessGoneListeners } = await loadCrashReporter();
    installProcessGoneListeners();
    const failure = new TypeError("unexpected URL error");
    expect(() =>
      emitCrashOf({
        ...crashedWebContents,
        getURL() {
          throw failure;
        },
      }),
    ).toThrow(failure);
  });

  it("never reloads the app window for a crash of a guest drawn in it, and still reloads it for its own renderer's", async () => {
    const { installProcessGoneListeners, markSentryEnabled } =
      await loadCrashReporter();
    markSentryEnabled(vi.fn());
    installProcessGoneListeners();

    // A site crashing in a real tab, three times: the tab is the one that
    // died, and the window with every other tab and pane stays as it is.
    emitCrashOf(guestWebContents);
    emitCrashOf(guestWebContents);
    emitCrashOf(guestWebContents);
    expect(harness.reload).not.toHaveBeenCalled();
    expect(harness.captureMessage).not.toHaveBeenCalled();

    emitRendererCrash();
    expect(harness.reload).toHaveBeenCalledTimes(1);
  });

  it("reloads the same window twice and captures one message on the third crash within 60s", async () => {
    const { installProcessGoneListeners, markSentryEnabled } =
      await loadCrashReporter();
    markSentryEnabled(vi.fn());
    installProcessGoneListeners();

    emitRendererCrash();
    emitRendererCrash();
    emitRendererCrash();

    expect(harness.reload).toHaveBeenCalledTimes(2);
    expect(harness.captureMessage).toHaveBeenCalledTimes(1);
    expect(harness.captureMessage).toHaveBeenCalledWith(CRASH_LOOP_MESSAGE, {
      level: "error",
      tags: {
        "renderer.exit_reason": EXIT_REASON,
        "renderer.exit_code": String(EXIT_CODE),
      },
    });
  });

  it("reloads the same window twice and captures nothing when Sentry is not enabled", async () => {
    const { installProcessGoneListeners } = await loadCrashReporter();
    installProcessGoneListeners();

    emitRendererCrash();
    emitRendererCrash();
    emitRendererCrash();

    expect(harness.reload).toHaveBeenCalledTimes(2);
    expect(harness.captureMessage).not.toHaveBeenCalled();
  });

  it("reloads a crash that arrives after the 60s window and captures nothing", async () => {
    const { installProcessGoneListeners, markSentryEnabled } =
      await loadCrashReporter();
    markSentryEnabled(vi.fn());
    installProcessGoneListeners();

    emitRendererCrash();
    emitRendererCrash();
    vi.setSystemTime(new Date(T0.getTime() + WINDOW_MS));
    emitRendererCrash();

    expect(harness.reload).toHaveBeenCalledTimes(3);
    expect(harness.captureMessage).not.toHaveBeenCalled();
  });
});
