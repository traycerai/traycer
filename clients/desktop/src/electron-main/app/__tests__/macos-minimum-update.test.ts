// @vitest-environment node
import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  AppUpdater,
  type DownloadExecutorResult,
  type DownloadUpdateOptions,
} from "electron-updater/out/AppUpdater";

type UpdaterModule = typeof import("../updater");

const INSTALLED_VERSION = "1.0.0";
const RELEASE_VERSION = "2.0.0";
const CDN = "https://releases.traycer.ai/desktop/";
const INSTALLERS = [
  "traycer-desktop-macos-x64.zip",
  "traycer-desktop-macos-x64.dmg",
];
// `os.release()` is the Darwin kernel version, not the macOS version.
const MACOS_12_KERNEL = "21.6.0";
const MACOS_13_KERNEL = "22.0.0";

interface UpdateInfoBuilder {
  createUpdateInfoTasks(
    event: object,
    publish: readonly object[],
  ): Promise<object[]>;
  writeUpdateInfoFiles(tasks: object[], packager: object): Promise<void>;
}

const desktopPackage = JSON.parse(
  readFileSync(join(process.cwd(), "package.json"), "utf8"),
) as { build: { mac: object; publish: readonly object[] } };

// The electron-builder this package releases with, whose app-builder-lib is
// not hoisted to anywhere this file can import it from.
const load = createRequire(import.meta.url);
const packager = createRequire(load.resolve("electron-builder"));

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalResourcesPath = Object.getOwnPropertyDescriptor(
  process,
  "resourcesPath",
);

let root = "";
let feed = "";

/** The `latest-mac.yml` electron-builder writes from package.json's `build`. */
async function generateMacFeed(outDir: string): Promise<string> {
  const { Arch, Platform } = packager("app-builder-lib") as {
    Arch: { x64: number };
    Platform: { MAC: object };
  };
  const { createUpdateInfoTasks, writeUpdateInfoFiles } = packager(
    "app-builder-lib/out/publish/updateInfoBuilder",
  ) as UpdateInfoBuilder;
  const macPackager = {
    platform: Platform.MAC,
    config: desktopPackage.build,
    platformSpecificBuildOptions: desktopPackage.build.mac,
    appInfo: { version: RELEASE_VERSION },
    info: { metadata: desktopPackage },
    getResource: () => Promise.resolve(null),
  };
  const tasks: object[] = [];
  for (const name of INSTALLERS) {
    tasks.push(
      ...(await createUpdateInfoTasks(
        {
          file: join(outDir, name),
          arch: Arch.x64,
          packager: macPackager,
          target: { outDir },
          updateInfo: { sha512: "aGVsbG8=", size: 1024 },
        },
        desktopPackage.build.publish,
      )),
    );
  }
  await writeUpdateInfoFiles(tasks, {
    emitArtifactCreated: () => Promise.resolve(),
  });
  return readFileSync(join(outDir, "latest-mac.yml"), "utf8");
}

/**
 * electron-updater's own check, offer and download gate, recording a download
 * instead of fetching it. `MacUpdater` inherits all three from `AppUpdater` and
 * adds only the Squirrel.Mac install, which needs Electron's native updater.
 */
class RecordingUpdater extends AppUpdater {
  readonly offered: string[] = [];
  readonly downloaded: string[] = [];
  readonly downloadStarted = Promise.withResolvers<void>();

  constructor() {
    super(null, {
      version: INSTALLED_VERSION,
      name: "Traycer",
      isPackaged: true,
      appUpdateConfigPath: join(root, "app-update.yml"),
      userDataPath: root,
      baseCachePath: root,
      whenReady: () => Promise.resolve(),
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: () => undefined,
    });
    this.logger = null;
    // Set by the constructor only for a real Electron app.
    Reflect.set(this, "httpExecutor", {
      request: () => Promise.resolve(feed),
    });
    this.on("update-available", (info) => {
      this.offered.push(info.version);
    });
    this.on("error", () => undefined);
  }

  protected override doDownloadUpdate(
    options: DownloadUpdateOptions,
  ): Promise<DownloadExecutorResult> {
    this.downloaded.push(options.updateInfoAndProvider.info.version);
    this.downloadStarted.resolve();
    return Promise.resolve({ updateFile: join(root, INSTALLERS[0]) });
  }

  override quitAndInstall(): void {
    throw new Error("No update may be installed in this test");
  }
}

// The updater reads `release` through an ESM import and electron-updater
// through `require("os")`; syncing the builtin's exports covers both.
function runOnKernel(release: string): void {
  vi.spyOn(os, "release").mockReturnValue(release);
  syncBuiltinESMExports();
}

function serveRelease(): void {
  const releaseBase = `${CDN}${RELEASE_VERSION}/`;
  const index = {
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2026-01-01T00:00:00.000Z",
    stableHead: RELEASE_VERSION,
    versions: [
      {
        version: RELEASE_VERSION,
        tag: `desktop-v${RELEASE_VERSION}`,
        channel: "stable",
        publishedAt: "2026-01-01T00:00:00.000Z",
        draft: false,
        assets: ["latest-mac.yml", ...INSTALLERS].map((name) => ({
          name,
          url: `${releaseBase}${name}`,
          size: 1024,
        })),
      },
    ],
  };
  const githubBase = `https://github.com/traycerai/traycer/releases/download/desktop-v${RELEASE_VERSION}/`;
  const bodies = new Map([
    [`${CDN}stable/index.json`, JSON.stringify(index)],
    [`${releaseBase}latest-mac.yml`, feed],
    [`${githubBase}latest-mac.yml`, feed],
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown) => {
      const body = bodies.get(String(input));
      return body === undefined
        ? Promise.reject(new Error(`Unexpected fetch: ${String(input)}`))
        : Promise.resolve(new Response(body, { status: 200 }));
    }),
  );
}

async function loadShippedUpdater(
  autoUpdater: RecordingUpdater,
): Promise<UpdaterModule> {
  vi.resetModules();
  vi.doMock("electron", () => ({
    app: { getVersion: () => INSTALLED_VERSION },
    autoUpdater: new EventEmitter(),
  }));
  vi.doMock("electron-updater", () => ({ autoUpdater }));
  vi.doMock("../../notifications", () => ({ showSimpleNotification: vi.fn() }));
  vi.doMock("../logger", () => ({
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }));
  vi.doMock("../update-preferences", () => ({
    hydrateUpdatePreferences: () => Promise.resolve({ allowPrerelease: false }),
    prereleaseUpdatesEnabled: () => false,
    setPrereleaseUpdatesEnabled: vi.fn(),
  }));
  const updater = await import("../updater");
  // `true` skips only the automatic startup check.
  await updater.installAutoUpdater(true, {
    isAnyWindowFocused: () => true,
    focusPrimaryWindow: () => undefined,
    installBlockedReason: () => null,
  });
  return updater;
}

beforeAll(async () => {
  root = mkdtempSync(join(os.tmpdir(), "traycer-macos-minimum-"));
  const outDir = join(root, "release");
  mkdirSync(outDir);
  // Marks a shipped build to `canCheckForUpdates`.
  writeFileSync(join(root, "app-update.yml"), "provider: github\n");
  feed = await generateMacFeed(outDir);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: "darwin",
  });
  Object.defineProperty(process, "resourcesPath", {
    configurable: true,
    value: root,
  });
});

afterEach(() => {
  if (originalPlatform !== undefined) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
  if (originalResourcesPath === undefined) {
    Reflect.deleteProperty(process, "resourcesPath");
  } else {
    Object.defineProperty(process, "resourcesPath", originalResourcesPath);
  }
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  vi.unstubAllGlobals();
  vi.doUnmock("electron");
  vi.doUnmock("electron-updater");
  vi.doUnmock("../../notifications");
  vi.doUnmock("../logger");
  vi.doUnmock("../update-preferences");
  vi.resetModules();
});

describe("a release that requires macOS 13", () => {
  it("is packaged from a build config electron-builder accepts", async () => {
    const { validateConfiguration } = packager(
      "app-builder-lib/out/util/config/config",
    ) as {
      validateConfiguration(config: object, debugLogger: object): Promise<void>;
    };

    await expect(
      validateConfiguration(desktopPackage.build, { isEnabled: false }),
    ).resolves.toBeUndefined();
  });

  describe("in the shipped updater", () => {
    it("is neither offered nor downloaded on macOS 12", async () => {
      runOnKernel(MACOS_12_KERNEL);
      serveRelease();
      const autoUpdater = new RecordingUpdater();
      const updater = await loadShippedUpdater(autoUpdater);

      await expect(
        updater.checkForUpdatesNow(false, "manual"),
      ).resolves.toMatchObject({
        status: "up-to-date",
        latestVersion: INSTALLED_VERSION,
        errorMessage: null,
      });
      expect(updater.startUpdateDownload().status).toBe("up-to-date");
      expect(autoUpdater.offered).toEqual([]);
      expect(autoUpdater.downloaded).toEqual([]);
    });

    it("is offered and downloaded on macOS 13", async () => {
      runOnKernel(MACOS_13_KERNEL);
      serveRelease();
      const autoUpdater = new RecordingUpdater();
      const updater = await loadShippedUpdater(autoUpdater);

      await expect(
        updater.checkForUpdatesNow(false, "manual"),
      ).resolves.toMatchObject({
        status: "available",
        latestVersion: RELEASE_VERSION,
      });
      expect(updater.startUpdateDownload().status).toBe("downloading");
      await autoUpdater.downloadStarted.promise;
      expect(autoUpdater.downloaded).toEqual([RELEASE_VERSION]);
    });
  });

  // Desktop 1.0.0 to 1.1.7 have no manifest check of their own before
  // electron-updater's. Automatic download is the least protected setting.
  describe("in electron-updater alone", () => {
    function updaterOnFeed(): RecordingUpdater {
      const autoUpdater = new RecordingUpdater();
      autoUpdater.autoDownload = true;
      autoUpdater.setFeedURL({
        provider: "generic",
        url: `${CDN}${RELEASE_VERSION}/`,
      });
      return autoUpdater;
    }

    it("is neither offered nor downloaded on macOS 12", async () => {
      runOnKernel(MACOS_12_KERNEL);
      const autoUpdater = updaterOnFeed();

      await expect(autoUpdater.checkForUpdates()).resolves.toMatchObject({
        isUpdateAvailable: false,
        updateInfo: { version: RELEASE_VERSION },
      });
      await expect(autoUpdater.downloadUpdate()).rejects.toThrow(
        "Please check update first",
      );
      expect(autoUpdater.offered).toEqual([]);
      expect(autoUpdater.downloaded).toEqual([]);
    });

    it("is offered and downloaded on macOS 13", async () => {
      runOnKernel(MACOS_13_KERNEL);
      const autoUpdater = updaterOnFeed();

      await expect(autoUpdater.checkForUpdates()).resolves.toMatchObject({
        isUpdateAvailable: true,
      });
      await autoUpdater.downloadStarted.promise;
      expect(autoUpdater.offered).toEqual([RELEASE_VERSION]);
      expect(autoUpdater.downloaded).toEqual([RELEASE_VERSION]);
    });
  });
});
