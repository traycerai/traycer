import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import log from "electron-log";

const electronState = vi.hoisted(() => ({
  appPath: "/desktop-app",
  browserWindowOptions: [] as unknown[],
  browserWindows: [] as Array<{
    readonly readyToShow: () => void;
    readonly maximizeCalls: number;
    readonly pageTitleUpdated: () => void;
    readonly preventDefault: () => void;
    readonly setTitleCalls: string[];
    readonly setMenuBarVisibilityCalls: boolean[];
  }>,
  webContentsOnChannels: [] as string[],
  // Captures the LATEST listener registered per channel, so a test can drive
  // it directly (e.g. `console-message`) without wiring a real BrowserWindow.
  webContentsListeners: new Map<string, (...args: unknown[]) => void>(),
  // EVERY listener registered, in order: the map above keeps only the latest
  // per channel, and several modules listen on `render-process-gone`.
  webContentsListenerLog: [] as Array<{
    readonly channel: string;
    readonly listener: (...args: unknown[]) => void;
  }>,
  // The webContents' background-throttling state; Electron's default is on.
  throttlingAllowed: true,
  setBadge: vi.fn(),
}));

const perfTelemetryState = vi.hoisted(() => ({
  events: [] as unknown[],
}));

// The renderer-load branch keys off the deploy slot (`config.isDevBuild`),
// not `app.isPackaged`: dev → Vite dev server, shipped → `app://`.
// DevTools have their own production-only policy so staging can keep the
// inspector while still using shipped renderer/runtime wiring.
const configState = vi.hoisted(() => ({
  isDevBuild: true,
  canOpenDevTools: true,
}));

vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("../../perf/perf-telemetry-writer", async () => {
  const actual = await vi.importActual<
    typeof import("../../perf/perf-telemetry-writer")
  >("../../perf/perf-telemetry-writer");
  return {
    ...actual,
    appendPerfEvent: (event: unknown) => {
      perfTelemetryState.events.push(event);
    },
  };
});

vi.mock("electron", () => ({
  app: {
    getAppPath: (): string => electronState.appPath,
    getPath: (): string => "/tmp/traycer-user-data",
    on: vi.fn(),
    dock: { setBadge: electronState.setBadge },
  },
  BrowserWindow: class {
    maximizeCalls = 0;
    setTitleCalls: string[] = [];
    setMenuBarVisibilityCalls: boolean[] = [];
    private readyToShow: (() => void) | null = null;
    private pageTitleUpdated:
      | ((event: { preventDefault(): void }) => void)
      | null = null;
    readonly webContents = {
      setVisualZoomLevelLimits: vi.fn(() => Promise.resolve()),
      setWindowOpenHandler: vi.fn(),
      isDestroyed: (): boolean => false,
      getBackgroundThrottling: (): boolean => electronState.throttlingAllowed,
      setBackgroundThrottling: (allowed: boolean) => {
        electronState.throttlingAllowed = allowed;
      },
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        electronState.webContentsOnChannels.push(channel);
        electronState.webContentsListeners.set(channel, listener);
        electronState.webContentsListenerLog.push({ channel, listener });
      },
    };

    constructor(options: unknown) {
      const self = this;
      const preventDefault = vi.fn();
      electronState.browserWindowOptions.push(options);
      electronState.browserWindows.push({
        readyToShow: () => {
          this.readyToShow?.();
        },
        get maximizeCalls() {
          return self.maximizeCalls;
        },
        pageTitleUpdated: () => {
          self.pageTitleUpdated?.({ preventDefault });
        },
        preventDefault,
        get setTitleCalls() {
          return self.setTitleCalls;
        },
        get setMenuBarVisibilityCalls() {
          return self.setMenuBarVisibilityCalls;
        },
      });
    }

    once(event: string, listener: () => void): void {
      if (event === "ready-to-show") {
        this.readyToShow = listener;
      }
    }

    on(
      event: string,
      listener: (event: { preventDefault(): void }) => void,
    ): void {
      if (event === "page-title-updated") {
        this.pageTitleUpdated = listener;
      }
    }

    maximize(): void {
      this.maximizeCalls += 1;
    }

    show(): void {}

    hide(): void {}

    minimize(): void {}

    setSkipTaskbar(): void {}

    setTitle(title: string): void {
      this.setTitleCalls.push(title);
    }

    setMenuBarVisibility(visible: boolean): void {
      this.setMenuBarVisibilityCalls.push(visible);
    }
  },
  shell: { openExternal: vi.fn() },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info", resolvePathFn: null },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../../config", async (importActual) => {
  const actual = await importActual<typeof import("../../../config")>();
  return {
    ...actual,
    get isDevBuild(): boolean {
      return configState.isDevBuild;
    },
    get canOpenDevTools(): boolean {
      return configState.canOpenDevTools;
    },
  };
});

import { installAppIconBadgeOutput } from "../../app/app-icon-badge";
import { sanitizeLogValue } from "../../app/logger";
import { appIconBadgeWindows } from "../app-icon-badge-windows";
import { holdBackgroundRendering } from "../background-rendering";
import {
  createMainWindow,
  loadMainWindow,
  type MainWindowOptions,
  type MainWindowLoadTarget,
} from "../window-factory";
import { createFirstLaunchWindowPlacement } from "../window-geometry";
import { PageWithHosts } from "./page-with-hosts";
import { receiveDirectoryGet } from "@traycer-clients/shared/host-client/directory-get-timing";
import {
  observeDirectoryReads,
  type DirectoryTiming,
} from "@/lib/host/directory-timing";
import type { StartTiming } from "@/lib/sandboxes/new-sandbox-start";
import {
  finishSandboxDelivery,
  markSandboxDeliveryReadiness,
  recordStartTiming,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  stagedSandboxLineage,
} from "@/stores/composer/staged-sandbox-store";

const originalResourcesPathDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "resourcesPath",
);
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "platform",
);
const originalEnv = process.env;

function createMainWindowForTest(
  options: Omit<MainWindowOptions, "devWindowTitle">,
): void {
  createMainWindow({
    devWindowTitle: "Traycer Dev — spry-panda",
    ...options,
  });
}

describe("loadMainWindow", () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    configState.isDevBuild = true;
    configState.canOpenDevTools = true;
    electronState.appPath = "/desktop-app";
    electronState.browserWindowOptions = [];
    electronState.browserWindows = [];
    electronState.webContentsOnChannels = [];
    electronState.webContentsListeners.clear();
    electronState.webContentsListenerLog = [];
    electronState.throttlingAllowed = true;
    perfTelemetryState.events = [];
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: "/packaged/Resources",
    });
  });

  afterEach(() => {
    process.env = originalEnv;
    restoreProcessProperty("resourcesPath", originalResourcesPathDescriptor);
    restoreProcessProperty("platform", originalPlatformDescriptor);
  });

  it("loads the shipped renderer shell root", async () => {
    configState.isDevBuild = false;
    const target = createLoadTarget(loads);

    await loadMainWindow(target);

    // Shipped (non-dev) builds load through the privileged `app://` scheme so
    // the renderer gets a real web origin (service workers, strict CSP). The
    // protocol handler serves files from disk, so app routes must travel via
    // the preload, which asks main, rather than the app:// URL path.
    expect(target.loadedUrls).toEqual(["app://renderer/"]);
  });

  // Electron starts a page process ahead of the first window. A window whose
  // page has start arguments of its own cannot use it and waits for another.
  it("gives its page no start arguments", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    const [options] = electronState.browserWindowOptions;
    expect(options).toHaveProperty("webPreferences.webviewTag", true);
    expect(options).not.toHaveProperty("webPreferences.additionalArguments");
  });

  it("installs webview attach guards on the trusted main window", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.webContentsOnChannels).toEqual(
      expect.arrayContaining([
        "will-attach-webview",
        "did-attach-webview",
        "did-start-navigation",
        "render-process-gone",
        "destroyed",
      ]),
    );
  });

  it("keeps the dev display name after the renderer updates its document title", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({ title: "Traycer Dev — spry-panda" }),
    ]);

    electronState.browserWindows[0].pageTitleUpdated();

    expect(
      electronState.browserWindows[0].preventDefault,
    ).toHaveBeenCalledOnce();
    expect(electronState.browserWindows[0].setTitleCalls).toEqual([
      "Traycer Dev — spry-panda",
    ]);
  });

  it("leaves the renderer title flow unchanged when no dev slot is active", () => {
    createMainWindow({
      devWindowTitle: null,
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions[0]).not.toHaveProperty("title");

    electronState.browserWindows[0].pageTitleUpdated();

    expect(electronState.browserWindows[0].setTitleCalls).toEqual([]);
  });

  it("applies the zoom factor without scaling native window bounds", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1.5,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        width: 1280,
        height: 800,
        minWidth: 960,
        minHeight: 600,
        webPreferences: expect.objectContaining({
          zoomFactor: 1.5,
        }),
      }),
    ]);
  });

  it("keeps the original macOS hidden-inset overlay titlebar", () => {
    setProcessPlatform("darwin");

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: 12, y: 12 },
        titleBarOverlay: true,
      }),
    ]);
  });

  it("scales the Window Controls Overlay configuration with initial zoom on Windows", () => {
    setProcessPlatform("win32");

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1.5,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: "#0b0b0d",
          symbolColor: "#e5e5e5",
          height: 54,
        },
      }),
    ]);
  });

  it("uses the integrated title bar overlay and hides the native menu bar on Linux", () => {
    setProcessPlatform("linux");

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1.5,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: "#0b0b0d",
          symbolColor: "#e5e5e5",
          height: 54,
        },
      }),
    ]);
    expect(electronState.browserWindows[0]?.setMenuBarVisibilityCalls).toEqual([
      false,
    ]);
  });

  it("creates the window background-throttled and wires the reset to a committed navigation, a failed main-frame load and a renderer crash", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    // Throttled by default: a covered (macOS), minimised or hidden window must
    // be allowed to stop rendering (traycer#2355).
    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          backgroundThrottling: true,
        }),
      }),
    ]);

    // A demand a document made (throttling off) must not outlive that
    // document, whichever way it ends.
    // `did-fail-load` carries (event, code, description, url, isMainFrame);
    // the factory's own logging listener on it reads the first four too.
    for (const channel of [
      "did-navigate",
      "did-fail-load",
      "render-process-gone",
    ]) {
      electronState.throttlingAllowed = false;
      for (const entry of electronState.webContentsListenerLog) {
        if (entry.channel === channel) {
          entry.listener({}, -105, "ERR_NAME_NOT_RESOLVED", "app://x", true);
        }
      }
      expect(electronState.throttlingAllowed, channel).toBe(true);
    }
  });

  it("keeps DevTools enabled for the shipped staging policy", () => {
    configState.isDevBuild = false;
    configState.canOpenDevTools = true;

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          devTools: true,
        }),
      }),
    ]);
  });

  it("disables DevTools at the BrowserWindow level for production policy", () => {
    configState.isDevBuild = false;
    configState.canOpenDevTools = false;

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          devTools: false,
        }),
      }),
    ]);
  });

  it("does not subscribe to Chromium native find result events", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.webContentsOnChannels).not.toContain("found-in-page");
  });

  it("redacts a secret-bearing string field on a perf-telemetry console line before persisting it", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    const consoleMessageListener =
      electronState.webContentsListeners.get("console-message");
    expect(consoleMessageListener).toBeDefined();

    const perfLine = `[traycer-perf] ${JSON.stringify({
      name: "test-event",
      tsMs: 1_700_000_000_000,
      fields: {
        // A future call site could pass a user-derived string as a field -
        // this must scrub the same way every other renderer log path does.
        detail: "Bearer abc123secrettoken",
        count: 3,
      },
    })}`;
    consoleMessageListener?.({
      level: "info",
      message: perfLine,
      lineNumber: 0,
      sourceId: "app://renderer/",
    });

    expect(perfTelemetryState.events).toEqual([
      {
        name: "test-event",
        tsMs: 1_700_000_000_000,
        fields: { detail: "Bearer <redacted>", count: 3 },
      },
    ]);
  });

  it("keeps every [sandbox-delivery] row and directory timing through both log sanitizers", () => {
    // What a new Send's start gathers, from a Create settled at `origin`.
    const origin = 1_000_000;
    const directory: DirectoryTiming = {
      counts: { create: 1, paced: 1, registration: 1, proof: 1 },
      reads: [
        { step: "create", ms: 60 },
        { step: "paced", ms: 70 },
        { step: "registration", ms: 80 },
        { step: "proof", ms: 90 },
      ],
    };
    observeDirectoryReads({}, {}, origin, directory)();
    // Main's notices, as the desktop bridge hands them on. The first GET left
    // before the origin and the last is still out at delivery.
    for (const [sequence, path, start, end] of [
      [1, "directory", -40, 20],
      [2, "directory", 61, 66],
      [3, "fleet", 91, 99],
      [4, "fleet", 110, undefined],
    ] as const) {
      const issued = { sequence, path, start: origin + start };
      receiveDirectoryGet(issued);
      if (end !== undefined)
        receiveDirectoryGet({ ...issued, end: origin + end });
    }
    const timing: StartTiming = {
      settingsChecks: [],
      observation: {
        rows: [
          { trigger: "initial", startMs: 10, endMs: 15 },
          { trigger: "sleep", startMs: 30, endMs: 35 },
          { trigger: "registration", startMs: 50, endMs: 55 },
        ],
        rowCount: 3,
        registrationChanges: 0,
        invalidated: 0,
        mountedAwake: 0,
        mountedConfigured: 0,
        handoffMs: 100,
      },
      directory,
    };

    const surfaceKey = "sandbox-delivery-log";
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 4_320,
      },
      name: "",
      wakeString: null,
    });
    useStagedSandboxStore.getState().report(surfaceKey, { phase: "handoff" });
    onTestFinished(() => {
      useStagedSandboxStore.setState({ bySurface: {} });
    });
    const stage = readStagedSandbox(surfaceKey);
    if (stage === null) throw new Error("Expected a staged handoff");
    recordStartTiming(stagedSandboxLineage(stage), timing);
    markSandboxDeliveryReadiness(
      "pending-delivery-log",
      { settingsReady: true, agentReady: true, modelReady: true },
      { agents: true, providers: true },
      stagedSandboxLineage(stage),
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    finishSandboxDelivery("pending-delivery-log", "delivered");
    const line: unknown = warn.mock.calls
      .map(([first]) => first)
      .find((first) => String(first).includes("[sandbox-delivery]"));
    if (typeof line !== "string") throw new Error("Expected a delivery line");

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });
    vi.mocked(log.info).mockClear();
    electronState.webContentsListeners.get("console-message")?.({
      level: "warning",
      message: line,
      lineNumber: 0,
      sourceId: "app://renderer/",
    });
    expect(log.info).toHaveBeenCalledOnce();
    // The hook `initLogger` installs runs this over each object argument.
    const written = sanitizeLogValue(vi.mocked(log.info).mock.calls[0]?.[1], 0);

    expect(written).toHaveProperty("fields.rows", [
      { trigger: "initial", startMs: 10, endMs: 15 },
      { trigger: "sleep", startMs: 30, endMs: 35 },
      { trigger: "registration", startMs: 50, endMs: 55 },
    ]);
    expect(written).toHaveProperty("fields.directoryReads", [
      { step: "create", ms: 60 },
      { step: "paced", ms: 70 },
      { step: "registration", ms: 80 },
      { step: "proof", ms: 90 },
    ]);
    expect(written).toHaveProperty("fields.directoryGets", [
      { path: "directory", ms: 61, endMs: 66 },
      { path: "fleet", ms: 91, endMs: 99 },
      { path: "fleet", ms: 110 },
    ]);
    expect(written).toHaveProperty("fields.directory", {
      counts: {
        create: 1,
        paced: 1,
        registration: 1,
        proof: 1,
        get: 3,
        directory: 1,
        fleet: 2,
        pending: 1,
      },
    });
    expect(written).toHaveProperty("fields.observation", {
      rowCount: 3,
      registrationChanges: 0,
      invalidated: 0,
      mountedAwake: 0,
      mountedConfigured: 0,
      handoffMs: 100,
    });
  });

  it("honors resolution harness window bounds without changing zoom minimums", () => {
    process.env.TRAYCER_RESOLUTION_TEST_WINDOW_BOUNDS = "3840x2160";
    process.env.TRAYCER_RESOLUTION_TEST_DISABLE_MAXIMIZE = "1";

    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        width: 3840,
        height: 2160,
        minWidth: 960,
        minHeight: 600,
      }),
    ]);

    electronState.browserWindows[0].readyToShow();

    expect(electronState.browserWindows[0].maximizeCalls).toBe(0);
  });

  it("creates maximized restored windows at their remembered normal bounds", () => {
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "window-a",
      zoomFactor: 1,
      placement: {
        x: 120,
        y: 140,
        width: 1800,
        height: 1200,
        maximized: true,
      },
    });

    expect(electronState.browserWindowOptions).toEqual([
      expect.objectContaining({
        x: 120,
        y: 140,
        width: 1800,
        height: 1200,
      }),
    ]);

    electronState.browserWindows[0].readyToShow();

    expect(electronState.browserWindows[0].maximizeCalls).toBe(1);
  });

  it("draws the Dock badge for a window the app shows at ready-to-show, with no show or focus event", () => {
    // The fake window emits neither: macOS emits `show` only when the window
    // stops being covered, and neither while the screen is locked.
    setProcessPlatform("darwin");
    // The output keeps its subscription for the process; this case takes it
    // back so nothing stays on the singleton.
    const subscribe = vi.spyOn(appIconBadgeWindows, "subscribe");
    installAppIconBadgeOutput(appIconBadgeWindows, () => null);
    const unsubscribe = subscribe.mock.results[0]?.value;
    subscribe.mockRestore();
    if (typeof unsubscribe !== "function") {
      throw new Error("the Dock output did not subscribe");
    }
    createMainWindowForTest({
      preloadPath: "/preload.js",
      windowId: "badge-window",
      zoomFactor: 1,
      placement: createFirstLaunchWindowPlacement(),
    });
    appIconBadgeWindows.setCount("badge-window", 2);
    expect(electronState.setBadge).not.toHaveBeenCalled();

    electronState.browserWindows[0].readyToShow();

    expect(electronState.setBadge.mock.calls).toEqual([["2"]]);
    unsubscribe();
    appIconBadgeWindows.forget("badge-window");
  });

  it("can load the built renderer in a dev build for resolution screenshots", async () => {
    configState.isDevBuild = true;
    process.env.TRAYCER_RESOLUTION_TEST_USE_BUILT_RENDERER = "1";
    const target = createLoadTarget(loads);

    await loadMainWindow(target);

    expect(target.loadedUrls).toEqual(["app://renderer/"]);
  });

  it("loads the Vite dev renderer shell on the dev slot without auto-opening DevTools", async () => {
    configState.isDevBuild = true;
    const target = createLoadTarget(loads);

    await loadMainWindow(target);

    // DevTools must NOT auto-open - they're opt-in via the View menu's
    // "Toggle Developer Tools". We assert the loaded URL only; the target has
    // no devtools hook to call.
    expect(target.loadedUrls).toEqual(["http://localhost:5173"]);
  });

  it("loads the dynamic Vite dev renderer URL when provided", async () => {
    configState.isDevBuild = true;
    process.env.TRAYCER_DESKTOP_DEV_URL = "http://localhost:21005";
    const target = createLoadTarget(loads);

    await loadMainWindow(target);

    expect(target.loadedUrls).toEqual(["http://localhost:21005"]);
  });

  it("keeps a loading window's process out of the background, and lets it go back once loaded", async () => {
    configState.isDevBuild = false;
    const target = createLoadTarget(loads);

    await loadMainWindow(target);

    expect(target.backgroundDuringLoad).toEqual([false]);
    target.hide();
    expect(target.isBackground()).toBe(true);
  });

  it("lets a window hidden after its page arrived go to the background while the load still runs", async () => {
    configState.isDevBuild = false;
    const target = createLoadTarget((_url, window) => {
      window.arrive();
      window.hide();
      window.backgroundDuringLoad.push(window.isBackground());
      return Promise.resolve();
    });

    await loadMainWindow(target);

    expect(target.backgroundDuringLoad).toEqual([false, true]);
  });

  it("leaves nothing held when the page is reloaded after it arrived but before its load ended", async () => {
    configState.isDevBuild = false;
    const target = createLoadTarget((_url, window) => {
      window.arrive();
      window.beginReload();
      return Promise.reject(new Error("ERR_ABORTED (-3)"));
    });

    await expect(loadMainWindow(target)).rejects.toThrow("ERR_ABORTED (-3)");
    target.arrive();
    target.hide();

    expect(target.backgroundDuringLoad).toEqual([false]);
    expect(target.isBackground()).toBe(true);
  });

  it("lets a window whose load failed go back to the background", async () => {
    configState.isDevBuild = false;
    const target = createLoadTarget(() =>
      Promise.reject(new Error("ERR_FAILED (-2) loading 'app://renderer/'")),
    );

    await expect(loadMainWindow(target)).rejects.toThrow("ERR_FAILED (-2)");
    target.hide();

    expect(target.backgroundDuringLoad).toEqual([false]);
    expect(target.isBackground()).toBe(true);
  });

  it("reports the load's own error when a closing window's page goes before the window", async () => {
    configState.isDevBuild = false;
    const target = createLoadTarget((_url, window) => {
      window.destroyPage();
      return Promise.reject(new Error("ERR_FAILED (-2) window closed"));
    });

    await expect(loadMainWindow(target)).rejects.toThrow("window closed");

    expect(target.backgroundDuringLoad).toEqual([false]);
  });

  it("leaves a window that another reader still holds drawing after its load", async () => {
    configState.isDevBuild = false;
    const readers: { release(): void }[] = [];
    const target = createLoadTarget((_url, window) => {
      readers.push(holdBackgroundRendering(window.webContents));
      window.arrive();
      return Promise.resolve();
    });

    await loadMainWindow(target);

    target.hide();
    expect(target.isBackground()).toBe(false);
    readers.forEach((reader) => reader.release());
    expect(target.isBackground()).toBe(true);
  });

  it("leaves nothing held when the dev server does not answer and the built renderer loads", async () => {
    configState.isDevBuild = true;
    const target = createLoadTarget((url, window) => {
      if (url.startsWith("http:")) {
        window.arriveAsErrorPage();
        return Promise.reject(new Error("ERR_CONNECTION_REFUSED (-102)"));
      }
      window.arrive();
      return Promise.resolve();
    });

    await loadMainWindow(target);
    target.hide();

    expect(target.loadedUrls).toEqual([
      "http://localhost:5173",
      "app://renderer/",
    ]);
    expect(target.backgroundDuringLoad[0]).toBe(false);
    expect(target.isBackground()).toBe(true);
    expect(target.webContents.getBackgroundThrottling()).toBe(true);
  });

  it("rejects non-loopback dev renderer URLs", async () => {
    configState.isDevBuild = true;
    process.env.TRAYCER_DESKTOP_DEV_URL = "http://example.com:21005";
    const target = createLoadTarget(loads);

    await expect(loadMainWindow(target)).rejects.toThrow(/loopback/);
    expect(target.loadedUrls).toEqual([]);
  });
});

interface FakeLoadTarget extends MainWindowLoadTarget {
  readonly loadedUrls: string[];
  /** Whether the page's process is a background one, as each load began. */
  readonly backgroundDuringLoad: boolean[];
  readonly webContents: PageWithHosts;
  /** The page being loaded arrives: Chromium shows it, even in a window that was never shown. */
  arrive(): void;
  /** Chromium's error page arrives in its place, which is no navigation. */
  arriveAsErrorPage(): void;
  /** A reload gets a page host of its own, which takes over when it arrives. */
  beginReload(): void;
  hide(): void;
  /** On an ordinary close the page is destroyed first, the window after it. */
  destroyPage(): void;
  isBackground(): boolean;
}

function createLoadTarget(
  load: (url: string, target: FakeLoadTarget) => Promise<void>,
): FakeLoadTarget {
  const page = new PageWithHosts();
  const target: FakeLoadTarget = {
    loadedUrls: [],
    backgroundDuringLoad: [],
    webContents: page,
    arrive: () => page.arrive(),
    arriveAsErrorPage: () => page.arriveAsErrorPage(),
    beginReload: () => page.beginLoad(),
    hide: () => page.hideWindow(),
    destroyPage: () => page.destroy(),
    isBackground: () => page.isBackground(),
    loadURL: async (url) => {
      target.loadedUrls.push(url);
      page.beginLoad();
      // The caller has its turn before the page starts to load.
      await Promise.resolve();
      target.backgroundDuringLoad.push(target.isBackground());
      await load(url, target);
    },
  };
  return target;
}

function loads(_url: string, target: FakeLoadTarget): Promise<void> {
  target.arrive();
  return Promise.resolve();
}

function restoreProcessProperty(
  key: "resourcesPath" | "platform",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(process, key);
    return;
  }
  Object.defineProperty(process, key, descriptor);
}

function setProcessPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    writable: true,
    configurable: true,
  });
}
