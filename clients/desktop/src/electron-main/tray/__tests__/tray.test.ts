import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import type { DesktopTrayEpic } from "../../../ipc-contracts/host-types";
import type { TrayManagedWindow } from "../tray";

const {
  mockAppState,
  mockMenuState,
  trayInstances,
  nativeThemeState,
  processState,
  execFileState,
  accessState,
  nativeImageState,
  electronLogState,
} = vi.hoisted(() => ({
  mockAppState: { appPath: "/unused-in-pure-helper-tests" },
  mockMenuState: {
    lastBuiltMenu: null as { template: CapturedMenuItemLike[] } | null,
  },
  trayInstances: [] as MockTrayInstanceLike[],
  nativeThemeState: {
    shouldUseDarkColorsForSystemIntegratedUI: true,
    listeners: new Map<string, Array<() => void>>(),
  },
  processState: { platform: "linux" },
  execFileState: {
    calls: [] as Array<{ file: string; args: string[]; options: unknown }>,
    callbacks: [] as Array<
      (error: Error | null, stdout: string, stderr: string) => void
    >,
  },
  accessState: {
    blockedPaths: new Set<string>(),
    releases: new Map<string, () => void>(),
    calls: [] as string[],
  },
  nativeImageState: { paths: [] as string[] },
  electronLogState: { debugCalls: 0 },
}));

interface MockTrayInstanceLike {
  readonly toolTips: string[];
  readonly images: unknown[];
  // Every menu handed to `setContextMenu`, in call order - lets a test count
  // rebuilds (`.length`) rather than only inspect the latest one.
  readonly contextMenus: unknown[];
  readonly eventHandlers: Record<string, Array<() => void>>;
  contextMenu: unknown;
  destroyed: boolean;
  destroyCallCount: number;
  setToolTip(text: string): void;
  setImage(image: unknown): void;
  on(event: string, handler: () => void): void;
  setContextMenu(menu: unknown): void;
  isDestroyed(): boolean;
  destroy(): void;
}

interface CapturedMenuItemLike {
  label?: string;
  sublabel?: string;
  type?: string;
  enabled?: boolean;
  click?: () => void;
  submenu?: CapturedMenuItemLike[];
  accelerator?: string;
  registerAccelerator?: boolean;
}

/**
 * The tray asset resolver is the load-bearing piece for the visibility
 * fix: a regression here re-introduces the invisible-tray failure mode that
 * shipped while `new Tray(nativeImage.createEmpty())` was in place. We test
 * the pure helper directly (no Electron runtime) and assert that the
 * dev-mode resolved path actually exists on disk so a missing or renamed
 * asset trips the test instead of slipping into a packaged build.
 */

// `electron` and `electron-log` have no Node-side implementation. The tray
// module reads `process.platform` / `process.resourcesPath` at call-time
// only, but the import itself still needs both modules to resolve.
vi.mock("electron", () => {
  class MockTrayClass implements MockTrayInstanceLike {
    readonly toolTips: string[] = [];
    readonly images: unknown[] = [];
    readonly contextMenus: unknown[] = [];
    readonly eventHandlers: Record<string, Array<() => void>> = {};
    contextMenu: unknown = null;
    destroyed = false;
    destroyCallCount = 0;

    constructor(_image: unknown) {
      trayInstances.push(this);
    }
    setToolTip(text: string): void {
      this.toolTips.push(text);
    }
    setImage(image: unknown): void {
      this.images.push(image);
    }
    on(event: string, handler: () => void): void {
      const bucket = this.eventHandlers[event] ?? [];
      bucket.push(handler);
      this.eventHandlers[event] = bucket;
    }
    setContextMenu(menu: unknown): void {
      this.contextMenu = menu;
      this.contextMenus.push(menu);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      this.destroyCallCount += 1;
      this.destroyed = true;
    }
  }

  return {
    app: {
      getAppPath: (): string => mockAppState.appPath,
      getPath: (): string => "/tmp",
      quit: vi.fn(),
    },
    BrowserWindow: class {
      isDestroyed(): boolean {
        return false;
      }
      isVisible(): boolean {
        return false;
      }
      show(): void {}
      focus(): void {}
    },
    Menu: {
      buildFromTemplate: (template: CapturedMenuItemLike[]): unknown => {
        mockMenuState.lastBuiltMenu = { template };
        return { template };
      },
    },
    Tray: MockTrayClass,
    nativeImage: {
      createFromPath: (path: string): unknown => {
        nativeImageState.paths.push(path);
        return {
          path,
          isEmpty: (): boolean => false,
          setTemplateImage: (): void => {},
        };
      },
      createFromNamedImage: (): unknown => ({
        isEmpty: (): boolean => true,
      }),
      createEmpty: (): unknown => ({ isEmpty: (): boolean => true }),
    },
    nativeTheme: {
      get shouldUseDarkColorsForSystemIntegratedUI() {
        return nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI;
      },
      on: (event: string, listener: () => void): void => {
        const bucket = nativeThemeState.listeners.get(event) ?? [];
        bucket.push(listener);
        nativeThemeState.listeners.set(event, bucket);
      },
      removeListener: (event: string, listener: () => void): void => {
        nativeThemeState.listeners.set(
          event,
          (nativeThemeState.listeners.get(event) ?? []).filter(
            (candidate) => candidate !== listener,
          ),
        );
      },
    },
  };
});

vi.mock("node:child_process", () => {
  const execFile = (
    file: string,
    args: string[],
    options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): void => {
    execFileState.calls.push({ file, args, options });
    execFileState.callbacks.push(callback);
  };
  Object.defineProperty(execFile, Symbol.for("nodejs.util.promisify.custom"), {
    value: (
      file: string,
      args: string[],
      options: unknown,
    ): Promise<{ stdout: string; stderr: string }> =>
      new Promise((resolve, reject) => {
        execFileState.calls.push({ file, args, options });
        execFileState.callbacks.push((error, stdout, stderr) => {
          if (error !== null) reject(error);
          else resolve({ stdout, stderr });
        });
      }),
  });
  return { execFile };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    access: (
      path: Parameters<typeof actual.access>[0],
      mode: number | undefined,
    ): Promise<void> => {
      const normalizedPath = String(path);
      accessState.calls.push(normalizedPath);
      if (accessState.blockedPaths.has(normalizedPath)) {
        return new Promise<void>((resolve) => {
          accessState.releases.set(normalizedPath, resolve);
        });
      }
      return actual.access(path, mode);
    },
  };
});

vi.mock("node:process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:process")>();
  return {
    ...actual,
    get platform() {
      return processState.platform;
    },
  };
});

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(() => {
      electronLogState.debugCalls += 1;
    }),
  },
}));

// `resolveTrayDir` keys off the deploy slot (`config.isDevBuild`), not
// `app.isPackaged`. These tests point `process.resourcesPath` at the
// workspace `resources/`, so pin the dev predicate false to take the
// shipped `<resources>/tray` branch.
vi.mock("../../../config", async (importActual) => {
  const actual = await importActual<typeof import("../../../config")>();
  return { ...actual, isDevBuild: false };
});

import { nativeImage } from "electron";
import {
  buildTrayAssetContext,
  DesktopTrayController,
  resolveTrayIconPath,
} from "../tray";

// The controller now receives a pre-loaded image (icon loading moved to the
// async `loadTrayIconImage`), so menu-structure tests pass a stub from the
// mocked `nativeImage`.
function trayImage(): Electron.NativeImage {
  return nativeImage.createFromPath("/tray.png");
}

const REPO_DESKTOP_ROOT = resolvePath(__dirname, "..", "..", "..", "..");
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

describe("resolveTrayIconPath", () => {
  it("returns <trayDir>/trayTemplate.png on macOS", () => {
    const asset = resolveTrayIconPath({
      platform: "darwin",
      trayDir: "/packaged/Resources/tray",
      systemUsesDarkColors: true,
    });
    expect(asset.path).toBe(
      join("/packaged/Resources/tray", "trayTemplate.png"),
    );
    expect(asset.isTemplate).toBe(true);
  });

  it("chooses the Windows glyph from system colors and leaves Linux unchanged", () => {
    const windowsDark = resolveTrayIconPath({
      platform: "win32",
      trayDir: "/packaged/Resources/tray",
      systemUsesDarkColors: true,
    });
    const windowsLight = resolveTrayIconPath({
      platform: "win32",
      trayDir: "/packaged/Resources/tray",
      systemUsesDarkColors: false,
    });
    expect(windowsDark.path).toBe(join("/packaged/Resources/tray", "tray.png"));
    expect(windowsLight.path).toBe(
      join("/packaged/Resources/tray", "tray-dark.png"),
    );
    const linux = resolveTrayIconPath({
      platform: "linux",
      trayDir: "/packaged/Resources/tray",
      systemUsesDarkColors: false,
    });
    expect(linux.path).toBe(join("/packaged/Resources/tray", "tray.png"));
    expect(windowsLight.isTemplate).toBe(false);
  });

  it("uses the supplied tray directory verbatim regardless of platform", () => {
    const macAsset = resolveTrayIconPath({
      platform: "darwin",
      trayDir: "/fake/app/path/resources/tray",
      systemUsesDarkColors: false,
    });
    expect(macAsset.path).toBe(
      join("/fake/app/path/resources/tray", "trayTemplate.png"),
    );
    expect(macAsset.isTemplate).toBe(true);

    const linuxAsset = resolveTrayIconPath({
      platform: "linux",
      trayDir: "/fake/app/path/resources/tray",
      systemUsesDarkColors: false,
    });
    expect(linuxAsset.path).toBe(
      join("/fake/app/path/resources/tray", "tray.png"),
    );
    expect(linuxAsset.isTemplate).toBe(false);
  });

  it("resolves to a real PNG on disk for every supported platform when pointed at the workspace tray dir", () => {
    // The dev orchestrator sets `TRAYCER_DESKTOP_TRAY_DIR` to the
    // workspace's `resources/tray/`. Assert that the staged PNGs exist
    // alongside this source tree - exactly what the helper resolves at
    // runtime when the override is set.
    const trayDir = join(REPO_DESKTOP_ROOT, "resources", "tray");
    const assets = [
      { platform: "darwin", systemUsesDarkColors: true },
      { platform: "win32", systemUsesDarkColors: true },
      { platform: "win32", systemUsesDarkColors: false },
      { platform: "linux", systemUsesDarkColors: true },
    ] as const;
    for (const context of assets) {
      const asset = resolveTrayIconPath({ ...context, trayDir });
      expect(existsSync(asset.path), `expected ${asset.path} to exist`).toBe(
        true,
      );
      // Read once and assert against the buffer — reading a directory would
      // throw, so this also covers the "is a regular file" expectation without
      // a separate stat() that could race the read.
      const contents = readFileSync(asset.path);
      expect(
        contents.length,
        `expected ${asset.path} to be non-empty`,
      ).toBeGreaterThan(0);
      const head = contents.subarray(0, 8);
      expect(
        head.equals(PNG_SIGNATURE),
        `expected ${asset.path} to start with the PNG signature`,
      ).toBe(true);
    }
  });

  it("ships a retina @2x companion next to every base asset", () => {
    const trayDir = join(REPO_DESKTOP_ROOT, "resources", "tray");
    for (const base of ["trayTemplate.png", "tray.png", "tray-dark.png"]) {
      const retina = base.replace(".png", "@2x.png");
      expect(existsSync(join(trayDir, retina))).toBe(true);
    }
  });
});

function mostRecentTray(): MockTrayInstanceLike {
  const tray = trayInstances[trayInstances.length - 1];
  if (tray === undefined) {
    throw new Error("expected a tray instance to have been constructed");
  }
  return tray;
}

function latestMenuTemplate(): CapturedMenuItemLike[] {
  const built = mockMenuState.lastBuiltMenu;
  if (built === null) {
    throw new Error("expected a menu template to have been built");
  }
  return built.template;
}

interface WindowCallCounter {
  show: number;
  focus: number;
}

function makeWindow(): TrayManagedWindow & { calls: WindowCallCounter } {
  const calls: WindowCallCounter = { show: 0, focus: 0 };
  return {
    calls,
    isDestroyed: () => false,
    isVisible: () => false,
    show: () => {
      calls.show += 1;
    },
    focus: () => {
      calls.focus += 1;
    },
  };
}

function makeMruWindowProxy(
  getCurrentWindow: () => TrayManagedWindow,
): TrayManagedWindow {
  return {
    isDestroyed: () => getCurrentWindow().isDestroyed(),
    isVisible: () => getCurrentWindow().isVisible(),
    show: () => {
      getCurrentWindow().show();
    },
    focus: () => {
      getCurrentWindow().focus();
    },
  };
}

describe("DesktopTrayController menu structure", () => {
  beforeEach(() => {
    processState.platform = "linux";
    nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI = true;
    nativeThemeState.listeners.clear();
    execFileState.calls.length = 0;
    execFileState.callbacks.length = 0;
    accessState.blockedPaths.clear();
    accessState.releases.clear();
    accessState.calls.length = 0;
    nativeImageState.paths.length = 0;
    electronLogState.debugCalls = 0;
    mockAppState.appPath = REPO_DESKTOP_ROOT;
    mockMenuState.lastBuiltMenu = null;
    trayInstances.length = 0;
    // The controller resolves the tray directory from `<resources>/tray`
    // (the config mock pins `isDevBuild` false → shipped branch). Point
    // `process.resourcesPath` at the workspace `resources/` so the icon-load
    // preflight in `loadTrayIconImage` finds the real PNG on disk.
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: join(REPO_DESKTOP_ROOT, "resources"),
    });
  });

  it("starts with the white glyph while the Windows registry theme is pending", () => {
    processState.platform = "win32";
    const context = buildTrayAssetContext();
    expect(context.systemUsesDarkColors).toBe(true);
    expect(resolveTrayIconPath(context).path).toBe(
      join(context.trayDir, "tray.png"),
    );
  });

  it.each([
    {
      registryValue: "0x1",
      appUsesDarkColors: true,
      expected: "tray-dark.png",
    },
    { registryValue: "0x0", appUsesDarkColors: false, expected: "tray.png" },
  ])(
    "uses SystemUsesLightTheme $registryValue even when app dark is $appUsesDarkColors",
    async ({ registryValue, appUsesDarkColors, expected }) => {
      processState.platform = "win32";
      nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI =
        appUsesDarkColors;
      const controller = new DesktopTrayController(makeWindow(), trayImage(), {
        onEpicSelected: null,
        onCommand: null,
      });
      const tray = mostRecentTray();
      expect(execFileState.calls).toHaveLength(1);
      expect(execFileState.calls[0]).toMatchObject({
        args: [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
          "/v",
          "SystemUsesLightTheme",
        ],
        options: {
          timeout: 1_000,
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: 4_096,
        },
      });
      expect(execFileState.calls[0]?.file.endsWith("\\System32\\reg.exe")).toBe(
        true,
      );
      const completeProbe = execFileState.callbacks[0];
      if (completeProbe === undefined) {
        throw new Error("registry probe was not recorded");
      }
      completeProbe(
        null,
        `    SystemUsesLightTheme    REG_DWORD    ${registryValue}\r\n`,
        "",
      );
      await vi.waitFor(() => expect(tray.images).toHaveLength(1));
      expect((tray.images[0] as { path: string }).path).toBe(
        join(REPO_DESKTOP_ROOT, "resources", "tray", expected),
      );
      controller.dispose();
    },
  );

  it("falls back to the live native theme when the Windows registry probe fails", async () => {
    processState.platform = "win32";
    nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI = false;
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    const completeProbe = execFileState.callbacks[0];
    if (completeProbe === undefined) {
      throw new Error("registry probe was not recorded");
    }
    completeProbe(new Error("registry unavailable"), "", "");
    await vi.waitFor(() => expect(tray.images).toHaveLength(1));
    expect((tray.images[0] as { path: string }).path).toBe(
      join(REPO_DESKTOP_ROOT, "resources", "tray", "tray-dark.png"),
    );
    controller.dispose();
  });

  it("uses live native theme updates and removes its listener on disposal", async () => {
    processState.platform = "win32";
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    expect(nativeThemeState.listeners.get("updated")).toHaveLength(1);
    nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI = false;
    for (const listener of nativeThemeState.listeners.get("updated") ?? [])
      listener();
    await vi.waitFor(() => expect(tray.images).toHaveLength(1));
    expect((tray.images[0] as { path: string }).path).toBe(
      join(REPO_DESKTOP_ROOT, "resources", "tray", "tray-dark.png"),
    );
    controller.dispose();
    expect(nativeThemeState.listeners.get("updated")).toHaveLength(0);
  });

  it("lets a live theme update supersede a pending registry result", async () => {
    processState.platform = "win32";
    nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI = false;
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI = false;
    for (const listener of nativeThemeState.listeners.get("updated") ?? []) {
      listener();
    }
    await vi.waitFor(() => expect(tray.images).toHaveLength(1));

    const completeProbe = execFileState.callbacks[0];
    if (completeProbe === undefined) {
      throw new Error("registry probe was not recorded");
    }
    completeProbe(null, "unparseable registry result", "");
    await vi.waitFor(() => expect(electronLogState.debugCalls).toBe(1));
    expect(accessState.calls).toHaveLength(1);
    expect(tray.images).toHaveLength(1);
    expect((tray.images[0] as { path: string }).path).toMatch(
      /tray-dark\.png$/,
    );
    controller.dispose();
  });

  it("ignores a registry result that arrives after controller disposal", async () => {
    processState.platform = "win32";
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    controller.dispose();
    const completeProbe = execFileState.callbacks[0];
    if (completeProbe === undefined) {
      throw new Error("registry probe was not recorded");
    }
    completeProbe(null, "unparseable registry result", "");
    await vi.waitFor(() => expect(electronLogState.debugCalls).toBe(1));
    expect(accessState.calls).toHaveLength(0);
    expect(tray.images).toHaveLength(0);
    expect(nativeThemeState.listeners.get("updated")).toHaveLength(0);
  });

  it("does not set an image whose load finishes after the controller is disposed", async () => {
    processState.platform = "win32";
    nativeThemeState.shouldUseDarkColorsForSystemIntegratedUI = false;
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    const darkPath = join(
      REPO_DESKTOP_ROOT,
      "resources",
      "tray",
      "tray-dark.png",
    );
    accessState.blockedPaths.add(darkPath);
    for (const listener of nativeThemeState.listeners.get("updated") ?? []) {
      listener();
    }
    await vi.waitFor(() =>
      expect(accessState.releases.has(darkPath)).toBe(true),
    );

    controller.dispose();
    const releaseLoad = accessState.releases.get(darkPath);
    if (releaseLoad === undefined) throw new Error("icon load was not pending");
    releaseLoad();
    await vi.waitFor(() => expect(nativeImageState.paths).toContain(darkPath));
    expect(tray.images).toHaveLength(0);
    expect(nativeThemeState.listeners.get("updated")).toHaveLength(0);
  });

  it("does not query the Windows registry or subscribe to theme updates on Linux or macOS", () => {
    for (const platform of ["linux", "darwin"] as const) {
      processState.platform = platform;
      const controller = new DesktopTrayController(makeWindow(), trayImage(), {
        onEpicSelected: null,
        onCommand: null,
      });
      expect(execFileState.calls).toHaveLength(0);
      expect(nativeThemeState.listeners.get("updated") ?? []).toHaveLength(0);
      controller.dispose();
    }
  });

  it("renders a disabled 'No recent tasks' item when the epic list is empty", () => {
    new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });

    const template = latestMenuTemplate();
    const labels = template.map((entry) => entry.label);
    expect(labels).toContain("No recent tasks");
    expect(labels).toContain("Open Traycer");
    expect(labels).toContain("Quit Traycer");

    const placeholder = template.find(
      (entry) => entry.label === "No recent tasks",
    );
    expect(placeholder?.enabled).toBe(false);
  });

  it("does not render a 'Status:' row (status drives the tooltip instead)", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    controller.setIndicator("attention");

    const template = latestMenuTemplate();
    const statusRow = template.find(
      (entry) =>
        typeof entry.label === "string" && entry.label.startsWith("Status:"),
    );
    expect(statusRow).toBeUndefined();

    const tray = mostRecentTray();
    expect(tray.toolTips[tray.toolTips.length - 1]).toBe("Traycer (attention)");
  });

  it("renders epic rows under separators alongside Open Traycer and Quit Traycer", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const epics: readonly DesktopTrayEpic[] = [
      { epicId: "e1", title: "First Epic", subtitle: "2 hours ago" },
      { epicId: "e2", title: "Second Epic", subtitle: "yesterday" },
    ];
    controller.setEpics(epics);

    const template = latestMenuTemplate();
    const labels = template.map((entry) => entry.label ?? `<${entry.type}>`);

    expect(labels[0]).toBe("Open Traycer");
    expect(labels).toContain("First Epic");
    expect(labels).toContain("Second Epic");
    expect(labels[labels.length - 1]).toBe("Quit Traycer");

    // Recency reads as native `sublabel` metadata beneath the epic title.
    expect(
      template.find((entry) => entry.label === "First Epic")?.sublabel,
    ).toBe("2 hours ago");
    expect(
      template.find((entry) => entry.label === "Second Epic")?.sublabel,
    ).toBe("yesterday");

    // No "No recent tasks" placeholder when epics are present.
    expect(labels).not.toContain("No recent tasks");
  });

  it("opens the clicked epic and brings the window forward", () => {
    const selectedIds: string[] = [];
    const window = makeWindow();
    const controller = new DesktopTrayController(window, trayImage(), {
      onEpicSelected: (epicId) => {
        selectedIds.push(epicId);
      },
      onCommand: null,
    });
    const epics: readonly DesktopTrayEpic[] = [
      { epicId: "e1", title: "First", subtitle: "just now" },
      { epicId: "e2", title: "Second", subtitle: "1 day ago" },
    ];
    controller.setEpics(epics);

    const template = latestMenuTemplate();
    const firstEpicRow = template.find((entry) => entry.label === "First");
    if (firstEpicRow?.click === undefined) {
      throw new Error("expected first epic row to have a click handler");
    }
    firstEpicRow.click();

    expect(selectedIds).toEqual(["e1"]);
    // A tray epic click forwards the id AND brings the window forward.
    expect(window.calls.show).toBe(1);
    expect(window.calls.focus).toBe(1);

    const secondEpicRow = template.find((entry) => entry.label === "Second");
    secondEpicRow?.click?.();
    expect(selectedIds).toEqual(["e1", "e2"]);
    expect(window.calls.show).toBe(2);
    expect(window.calls.focus).toBe(2);
  });

  it("opens epics on the current MRU window through the managed-window seam", () => {
    const selectedIds: string[] = [];
    const windowA = makeWindow();
    const windowB = makeWindow();
    let currentWindow: TrayManagedWindow = windowA;
    const controller = new DesktopTrayController(
      makeMruWindowProxy(() => currentWindow),
      trayImage(),
      {
        onEpicSelected: (epicId) => {
          selectedIds.push(epicId);
        },
        onCommand: null,
      },
    );

    const firstTemplate = latestMenuTemplate();
    const openRow = firstTemplate.find(
      (entry) => entry.label === "Open Traycer",
    );
    if (openRow?.click === undefined) {
      throw new Error("expected Open Traycer row to have a click handler");
    }

    openRow.click();
    currentWindow = windowB;
    openRow.click();

    controller.setEpics([
      { epicId: "mru-epic", title: "MRU", subtitle: "moments ago" },
    ]);
    const epicRow = latestMenuTemplate().find((entry) => entry.label === "MRU");
    if (epicRow?.click === undefined) {
      throw new Error("expected epic row to have a click handler");
    }
    epicRow.click();

    // Two Open Traycer clicks (one per MRU window) plus the epic click landing
    // on the current MRU window (windowB), which also forwards the epicId.
    expect(windowA.calls).toEqual({ show: 1, focus: 1 });
    expect(windowB.calls).toEqual({ show: 2, focus: 2 });
    expect(selectedIds).toEqual(["mru-epic"]);
  });

  it("supports swapping the epic-selected handler after construction", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const received: string[] = [];
    controller.setEpicSelectedHandler((epicId) => {
      received.push(epicId);
    });
    controller.setEpics([
      { epicId: "late-bind", title: "Late", subtitle: "earlier" },
    ]);
    const template = latestMenuTemplate();
    const row = template.find((entry) => entry.label === "Late");
    row?.click?.();
    expect(received).toEqual(["late-bind"]);

    controller.setEpicSelectedHandler(null);
    row?.click?.();
    expect(received).toEqual(["late-bind"]);
  });

  it("renders the signed-in identity beside Sign Out and the quick actions", () => {
    const commands: string[] = [];
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: (command) => {
        commands.push(command);
      },
    });
    controller.setPresentation({
      authStatus: "signed-in",
      account: { name: "Ada Lovelace", email: "ada@example.com" },
      canCheckForUpdates: true,
      hostUpdateAvailableVersion: null,
    });

    const template = latestMenuTemplate();
    const labels = template.map((entry) => entry.label ?? `<${entry.type}>`);
    expect(labels[0]).toBe("Open Traycer");
    // Identity shows as `Name (email)` and sits directly above Sign Out.
    expect(labels).toContain("Ada Lovelace (ada@example.com)");
    const identityIndex = labels.indexOf("Ada Lovelace (ada@example.com)");
    expect(labels[identityIndex + 1]).toBe("Sign Out");
    // The host version row is gone.
    expect(labels.some((l) => l.startsWith("Host"))).toBe(false);
    expect(labels).toContain("Open Logs");
    expect(labels).toContain("No recent tasks");
    expect(labels[labels.length - 1]).toBe("Quit Traycer");

    template.find((entry) => entry.label === "Open Logs")?.click?.();
    template.find((entry) => entry.label === "Check for Updates")?.click?.();
    expect(commands).toEqual(["app.openLogs", "app.checkForUpdates"]);
  });

  it("falls back to the email when no display name is known", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    controller.setPresentation({
      authStatus: "signed-in",
      account: { name: null, email: "solo@example.com" },
      canCheckForUpdates: false,
      hostUpdateAvailableVersion: null,
    });
    const labels = latestMenuTemplate().map((entry) => entry.label);
    expect(labels).toContain("solo@example.com");
    expect(labels).toContain("Sign Out");
  });

  it("shows Sign In and no identity row when signed out", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    controller.setPresentation({
      authStatus: "signed-out",
      account: null,
      canCheckForUpdates: false,
      hostUpdateAvailableVersion: null,
    });
    const labels = latestMenuTemplate().map((entry) => entry.label);
    expect(labels).toContain("Sign In");
    expect(labels).not.toContain("Sign Out");
  });

  it("collapses epics beyond the inline limit into a 'More' submenu", () => {
    const selectedIds: string[] = [];
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: (epicId) => {
        selectedIds.push(epicId);
      },
      onCommand: null,
    });
    const epics: DesktopTrayEpic[] = Array.from(
      { length: 7 },
      (_unused, i) => ({
        epicId: `e${i}`,
        title: `Epic ${i}`,
        subtitle: "recent",
      }),
    );
    controller.setEpics(epics);

    const template = latestMenuTemplate();
    const labels = template.map((entry) => entry.label ?? `<${entry.type}>`);
    // First five epics render inline.
    expect(labels).toContain("Epic 0");
    expect(labels).toContain("Epic 4");
    // The sixth and seventh do not - they live under "More".
    expect(labels).not.toContain("Epic 5");
    expect(labels).toContain("More");

    const moreRow = template.find((entry) => entry.label === "More");
    const overflow = moreRow?.submenu ?? [];
    expect(overflow.map((entry) => entry.label)).toEqual(["Epic 5", "Epic 6"]);

    // Submenu clicks open the epic just like inline rows.
    overflow.find((entry) => entry.label === "Epic 6")?.click?.();
    expect(selectedIds).toEqual(["e6"]);
  });

  it("inserts an 'Update to <version>' row that dispatches host.installUpdate with the captured version", () => {
    const commands: Array<{
      command: string;
      hostUpdateVersion: string | null;
    }> = [];
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: (command, hostUpdateVersion) => {
        commands.push({ command, hostUpdateVersion });
      },
    });
    controller.setPresentation({
      authStatus: "signed-in",
      account: { name: null, email: "user@example.com" },
      canCheckForUpdates: true,
      hostUpdateAvailableVersion: "1.4.2",
    });

    const template = latestMenuTemplate();
    const updateRow = template.find(
      (entry) =>
        typeof entry.label === "string" &&
        entry.label.includes("Update to 1.4.2"),
    );
    expect(updateRow).toBeDefined();
    updateRow?.click?.();
    expect(commands).toEqual([
      { command: "host.installUpdate", hostUpdateVersion: "1.4.2" },
    ]);
  });

  // Cold-review #3: an already-open native tray menu can fire the click for a
  // row labelled with version A after presentation has rebuilt to B. The
  // item's closure must keep A so main refuses a mismatched current target.
  it("dispatches the labelled version A when a stale open-menu click fires after presentation moves to B", () => {
    const commands: Array<{
      command: string;
      hostUpdateVersion: string | null;
    }> = [];
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: (command, hostUpdateVersion) => {
        commands.push({ command, hostUpdateVersion });
      },
    });
    controller.setPresentation({
      authStatus: "signed-in",
      account: { name: null, email: "user@example.com" },
      canCheckForUpdates: true,
      hostUpdateAvailableVersion: "1.4.2",
    });

    const versionATemplate = latestMenuTemplate();
    const staleUpdateRow = versionATemplate.find(
      (entry) =>
        typeof entry.label === "string" &&
        entry.label.includes("Update to 1.4.2"),
    );
    if (staleUpdateRow?.click === undefined) {
      throw new Error("expected Update to 1.4.2 row with a click handler");
    }
    const staleClick = staleUpdateRow.click;

    // Presentation rebuilds to B (and a new menu template). The open menu's
    // old item callback must still pin A.
    controller.setPresentation({
      authStatus: "signed-in",
      account: { name: null, email: "user@example.com" },
      canCheckForUpdates: true,
      hostUpdateAvailableVersion: "1.6.0-rc.1",
    });
    const versionBTemplate = latestMenuTemplate();
    expect(
      versionBTemplate.some(
        (entry) =>
          typeof entry.label === "string" &&
          entry.label.includes("Update to 1.6.0-rc.1"),
      ),
    ).toBe(true);

    staleClick();
    expect(commands).toEqual([
      { command: "host.installUpdate", hostUpdateVersion: "1.4.2" },
    ]);
    expect(commands[0]?.hostUpdateVersion).not.toBe("1.6.0-rc.1");
  });

  // Decision 9: the "Open Traycer" item is display-only for the summon
  // chord - `registerAccelerator: false` means the OS never binds it from
  // the menu, only the global-shortcuts registry does. Deleting either the
  // `accelerator` assignment or the `registerAccelerator: false` line from
  // `rebuildMenu()` must fail this test, not just checking the method exists.
  it("shows the live summon accelerator on Open Traycer as display-only, and none when disabled", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });

    const beforeSet = latestMenuTemplate().find(
      (entry) => entry.label === "Open Traycer",
    );
    expect(beforeSet?.accelerator).toBeUndefined();
    expect(beforeSet?.registerAccelerator).toBe(false);

    controller.setSummonAccelerator("CommandOrControl+Shift+Space");
    const withAccelerator = latestMenuTemplate().find(
      (entry) => entry.label === "Open Traycer",
    );
    expect(withAccelerator?.accelerator).toBe("CommandOrControl+Shift+Space");
    expect(withAccelerator?.registerAccelerator).toBe(false);

    controller.setSummonAccelerator(null);
    const afterDisable = latestMenuTemplate().find(
      (entry) => entry.label === "Open Traycer",
    );
    expect(afterDisable?.accelerator).toBeUndefined();
    expect(afterDisable?.registerAccelerator).toBe(false);
  });

  it("rebuilds the menu when the summon accelerator changes, but not when it is set to the same value", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });

    controller.setSummonAccelerator("CommandOrControl+Shift+Space");
    const templateAfterFirstSet = latestMenuTemplate();
    mockMenuState.lastBuiltMenu = null;

    controller.setSummonAccelerator("CommandOrControl+Shift+Space");
    expect(mockMenuState.lastBuiltMenu).toBeNull();

    controller.setSummonAccelerator("CommandOrControl+Alt+X");
    expect(mockMenuState.lastBuiltMenu).not.toBeNull();
    const templateAfterChange = latestMenuTemplate();
    expect(
      templateAfterChange.find((entry) => entry.label === "Open Traycer")
        ?.accelerator,
    ).toBe("CommandOrControl+Alt+X");
    expect(templateAfterFirstSet).not.toBe(templateAfterChange);
  });

  it("does not render an update row when no host update is queued", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    controller.setPresentation({
      authStatus: "signed-in",
      account: { name: null, email: "user@example.com" },
      canCheckForUpdates: true,
      hostUpdateAvailableVersion: null,
    });
    const template = latestMenuTemplate();
    const labels = template.map((entry) => entry.label ?? "");
    expect(labels.some((l) => l.toString().startsWith("Update to"))).toBe(
      false,
    );
  });

  // Cold-review: the controller outlives its tray during quit, when
  // subscriptions (epics, presentation, the summon accelerator, the
  // indicator) can still push updates after `dispose()` has already
  // destroyed the native tray. Electron throws "Object has been destroyed"
  // on any call into a destroyed Tray, so every setter above must check
  // `this.tray.isDestroyed()` first and become a no-op rather than crash.
  it("rebuilds for an epic change but skips equivalent snapshots", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    const epic = { epicId: "e1", title: "Project", subtitle: "Running" };
    controller.setEpics([epic]);
    const menus = tray.contextMenus.length;

    controller.setEpics([{ ...epic }]);
    expect(tray.contextMenus).toHaveLength(menus);

    controller.setEpics([{ ...epic, subtitle: "Finished" }]);
    expect(tray.contextMenus).toHaveLength(menus + 1);
  });

  it("rebuilds for a presentation change but skips equivalent snapshots", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();
    const account = { name: "Example", email: "person@example.invalid" };
    const presentation = {
      authStatus: "signed-in" as const,
      account,
      canCheckForUpdates: true,
      hostUpdateAvailableVersion: null,
    };
    controller.setPresentation(presentation);
    const menus = tray.contextMenus.length;

    controller.setPresentation({ ...presentation, account: { ...account } });
    expect(tray.contextMenus).toHaveLength(menus);

    controller.setPresentation({
      ...presentation,
      hostUpdateAvailableVersion: "1.6.0",
    });
    expect(tray.contextMenus).toHaveLength(menus + 1);
  });

  describe("dispose", () => {
    it("drives the native tray before dispose() - control for the no-op assertions below", () => {
      const controller = new DesktopTrayController(makeWindow(), trayImage(), {
        onEpicSelected: null,
        onCommand: null,
      });
      const tray = mostRecentTray();
      const contextMenuCallsBefore = tray.contextMenus.length;

      controller.setEpics([
        { epicId: "e1", title: "Before Dispose", subtitle: "just now" },
      ]);

      // The harness can genuinely observe a rebuild - so the "no rebuild
      // after dispose" assertions in the next test aren't vacuously true.
      expect(tray.contextMenus.length).toBeGreaterThan(contextMenuCallsBefore);
    });

    it("stops driving the native tray once destroyed, without throwing", () => {
      const controller = new DesktopTrayController(makeWindow(), trayImage(), {
        onEpicSelected: null,
        onCommand: null,
      });
      const tray = mostRecentTray();

      controller.dispose();
      expect(tray.isDestroyed()).toBe(true);

      const contextMenuCallsAfterDispose = tray.contextMenus.length;
      const toolTipCallsAfterDispose = tray.toolTips.length;

      expect(() => {
        controller.setEpics([
          { epicId: "e2", title: "After Dispose", subtitle: "later" },
        ]);
        controller.setPresentation({
          authStatus: "signed-in",
          account: { name: "Post Dispose", email: "post@example.com" },
          canCheckForUpdates: true,
          hostUpdateAvailableVersion: "9.9.9",
        });
        controller.setSummonAccelerator("CommandOrControl+Shift+Space");
        controller.setIndicator("attention");
      }).not.toThrow();

      // None of the four setters above reached `setContextMenu` /
      // `setToolTip` again - the destroyed tray was left alone.
      expect(tray.contextMenus.length).toBe(contextMenuCallsAfterDispose);
      expect(tray.toolTips.length).toBe(toolTipCallsAfterDispose);
    });

    it("is idempotent: a second dispose() does not call destroy() again", () => {
      const controller = new DesktopTrayController(makeWindow(), trayImage(), {
        onEpicSelected: null,
        onCommand: null,
      });
      const tray = mostRecentTray();

      controller.dispose();
      expect(tray.destroyCallCount).toBe(1);
      expect(tray.isDestroyed()).toBe(true);

      controller.dispose();
      expect(tray.destroyCallCount).toBe(1);
    });
  });
});

describe("DesktopTrayController host lifecycle", () => {
  beforeEach(() => {
    mockAppState.appPath = REPO_DESKTOP_ROOT;
    mockMenuState.lastBuiltMenu = null;
    trayInstances.length = 0;
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: join(REPO_DESKTOP_ROOT, "resources"),
    });
  });

  function newController(): DesktopTrayController {
    return new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
  }

  function labels(): (string | undefined)[] {
    return latestMenuTemplate().map((entry) => entry.label);
  }

  it("shows the mode line as a disabled row and in the tooltip", () => {
    const controller = newController();
    controller.setIndicator("attention");
    controller.setHostLifecyclePresentation({
      line: "Host: running · stops with app",
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });
    const row = latestMenuTemplate().find(
      (entry) => entry.label === "Host: running · stops with app",
    );
    expect(row?.enabled).toBe(false);
    expect(row?.click).toBeUndefined();
    const tray = mostRecentTray();
    expect(tray.toolTips.at(-1)).toBe(
      "Traycer (attention)\nHost: running · stops with app",
    );
  });

  it("a null line hides the row and leaves the tooltip as the indicator alone", () => {
    const controller = newController();
    controller.setHostLifecyclePresentation({
      line: "Host: running · x",
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });
    controller.setHostLifecyclePresentation({
      line: null,
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });
    expect(labels().some((label) => label?.startsWith("Host:"))).toBe(false);
    expect(mostRecentTray().toolTips.at(-1)).toBe("Traycer (idle)");
  });

  it("'Quit and Stop Host' appears only when offered, right above 'Quit Traycer' (which stays last), and runs its handler", () => {
    const controller = newController();
    let ran = 0;
    controller.setQuitAndStopHostHandler(() => {
      ran += 1;
    });
    expect(labels()).not.toContain("Quit and Stop Host");

    controller.setHostLifecyclePresentation({
      line: "Host: running · keeps running after quit",
      offerQuitAndStopHost: true,
      offerRestartHost: true,
    });
    const all = labels();
    const at = all.indexOf("Quit and Stop Host");
    expect(at).toBeGreaterThan(-1);
    expect(all[at + 1]).toBe("Quit Traycer");
    expect(all[all.length - 1]).toBe("Quit Traycer");

    latestMenuTemplate()[at].click?.();
    expect(ran).toBe(1);

    controller.setHostLifecyclePresentation({
      line: "Host: running · stops with app",
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });
    expect(labels()).not.toContain("Quit and Stop Host");
  });

  it("an identical presentation is a no-op: no tooltip write, no menu rebuild", () => {
    const controller = newController();
    controller.setHostLifecyclePresentation({
      line: "Host: a",
      offerQuitAndStopHost: true,
      offerRestartHost: true,
    });
    const tips = mostRecentTray().toolTips.length;
    const menu = mockMenuState.lastBuiltMenu;
    controller.setHostLifecyclePresentation({
      line: "Host: a",
      offerQuitAndStopHost: true,
      offerRestartHost: true,
    });
    expect(mostRecentTray().toolTips).toHaveLength(tips);
    expect(mockMenuState.lastBuiltMenu).toBe(menu);
  });

  it("setQuitStopping(true) puts 'Stopping host…' in the tooltip and a disabled menu row; false restores the presentation line", () => {
    const controller = newController();
    controller.setIndicator("active");
    controller.setHostLifecyclePresentation({
      line: "Host: running · stops with app",
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });

    controller.setQuitStopping(true);
    const tray = mostRecentTray();
    expect(tray.toolTips.at(-1)).toBe("Traycer (active)\nStopping host…");
    const stopping = latestMenuTemplate().find(
      (entry) => entry.label === "Stopping host…",
    );
    expect(stopping?.enabled).toBe(false);
    expect(labels()).not.toContain("Host: running · stops with app");

    controller.setQuitStopping(false);
    expect(tray.toolTips.at(-1)).toBe(
      "Traycer (active)\nHost: running · stops with app",
    );
    expect(labels()).toContain("Host: running · stops with app");
    expect(labels()).not.toContain("Stopping host…");
  });

  it("a repeated setQuitStopping(true) makes no extra setToolTip call and no menu rebuild (a change does)", () => {
    const controller = newController();
    controller.setQuitStopping(true);
    const tray = mostRecentTray();
    const tips = tray.toolTips.length;
    const menu = mockMenuState.lastBuiltMenu;
    controller.setQuitStopping(true);
    expect(tray.toolTips).toHaveLength(tips);
    expect(mockMenuState.lastBuiltMenu).toBe(menu);

    controller.setQuitStopping(false);
    expect(tray.toolTips).toHaveLength(tips + 1);
    expect(mockMenuState.lastBuiltMenu).not.toBe(menu);
  });

  it("repeating false while off is also a no-op", () => {
    const controller = newController();
    const tray = mostRecentTray();
    const tips = tray.toolTips.length;
    controller.setQuitStopping(false);
    expect(tray.toolTips).toHaveLength(tips);
  });

  // The deliberate fail-open default: before any
  // host-lifecycle presentation has landed, Restart Host must still be
  // reachable - a policy read that never arrives must not silently remove
  // the remedy control.
  it("offers Restart Host by default, before any host-lifecycle presentation is set", () => {
    newController();
    expect(labels()).toContain("Restart Host");
  });

  it("hides Restart Host when offerRestartHost is false, shows and dispatches it when true", () => {
    const commands: string[] = [];
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: (command) => {
        commands.push(command);
      },
    });

    controller.setHostLifecyclePresentation({
      line: "No local host",
      offerQuitAndStopHost: false,
      offerRestartHost: false,
    });
    expect(labels()).not.toContain("Restart Host");

    controller.setHostLifecyclePresentation({
      line: "Host: running · stops with app",
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });
    expect(labels()).toContain("Restart Host");

    latestMenuTemplate()
      .find((entry) => entry.label === "Restart Host")
      ?.click?.();
    expect(commands).toEqual(["host.restart"]);
  });

  // The no-change check must compare `offerRestartHost` too, not just
  // `line` and `offerQuitAndStopHost` - otherwise a presentation that only
  // flips this field early-returns and the menu is never rebuilt.
  it("rebuilds the menu when only offerRestartHost changes between presentations", () => {
    const controller = newController();
    controller.setHostLifecyclePresentation({
      line: "Host: a",
      offerQuitAndStopHost: true,
      offerRestartHost: true,
    });
    expect(labels()).toContain("Restart Host");
    const menu = mockMenuState.lastBuiltMenu;

    controller.setHostLifecyclePresentation({
      line: "Host: a",
      offerQuitAndStopHost: true,
      offerRestartHost: false,
    });

    expect(mockMenuState.lastBuiltMenu).not.toBe(menu);
    expect(labels()).not.toContain("Restart Host");
  });
});

// A caller can land after `dispose()`: the lifecycle line is pushed from an
// async policy read that may resolve during quit, same as the indicator and
// presentation setters. Electron throws on any call into a destroyed tray,
// so `refreshToolTip` must leave a destroyed tray alone instead of crashing.
describe("a destroyed tray is left alone by the host lifecycle line", () => {
  beforeEach(() => {
    mockAppState.appPath = REPO_DESKTOP_ROOT;
    mockMenuState.lastBuiltMenu = null;
    trayInstances.length = 0;
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: join(REPO_DESKTOP_ROOT, "resources"),
    });
  });

  it("control: before dispose, a changed lifecycle line and setQuitStopping(true) each write a tooltip", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();

    const tipsBeforeLine = tray.toolTips.length;
    controller.setHostLifecyclePresentation({
      line: "Host: running · stops with app",
      offerQuitAndStopHost: false,
      offerRestartHost: true,
    });
    expect(tray.toolTips.length).toBeGreaterThan(tipsBeforeLine);

    const tipsBeforeQuitStopping = tray.toolTips.length;
    controller.setQuitStopping(true);
    expect(tray.toolTips.length).toBeGreaterThan(tipsBeforeQuitStopping);
  });

  it("after dispose(), a changed lifecycle line and setQuitStopping(true) neither throw nor write a tooltip", () => {
    const controller = new DesktopTrayController(makeWindow(), trayImage(), {
      onEpicSelected: null,
      onCommand: null,
    });
    const tray = mostRecentTray();

    controller.dispose();
    expect(tray.isDestroyed()).toBe(true);

    const tipsAfterDispose = tray.toolTips.length;
    expect(() => {
      controller.setHostLifecyclePresentation({
        line: "Host: running · stops with app",
        offerQuitAndStopHost: false,
        offerRestartHost: true,
      });
      controller.setQuitStopping(true);
    }).not.toThrow();
    expect(tray.toolTips.length).toBe(tipsAfterDispose);
  });
});
