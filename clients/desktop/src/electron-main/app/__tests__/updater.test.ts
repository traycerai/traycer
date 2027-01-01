import { stubHome } from "../../../../../../scripts/test-home";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { UpdateCheckResult } from "electron-updater";
import { parseUpdateInfo } from "electron-updater/out/providers/Provider";
import { platformChannelFile } from "../desktop-release-feed";
import type {
  DesktopAppUpdateSnapshot,
  DesktopCompatRecoveryPlan,
} from "../../../ipc-contracts/app-update-types";

type UpdaterModule = typeof import("../updater");

// Stands in for `electron`'s native `autoUpdater` (Squirrel.Mac), which
// `updater.ts` imports directly to learn when macOS preparation actually
// finishes - `electron-updater`'s own `MacUpdater` never re-emits that success
// on itself, only the failure (see `FakeAutoUpdater`'s constructor below).
class FakeNativeAutoUpdater extends EventEmitter {
  readonly checkForUpdates = vi.fn((): void => undefined);
  readonly quitAndInstall = vi.fn((): void => undefined);
  readonly setFeedURL = vi.fn((_options: unknown): void => undefined);
}

class FakeAutoUpdater extends EventEmitter {
  logger: unknown = null;
  autoDownload = false;
  autoInstallOnAppQuit = false;
  autoRunAppAfterInstall = true;
  // electron-updater auto-derives this to `true` for a prerelease app version;
  // installAutoUpdater must force it back to `false`.
  allowPrerelease = true;
  requestHeaders: Record<string, string> | null = null;
  readonly setFeedURL = vi.fn((_options: unknown): void => undefined);
  readonly checkForUpdates = vi.fn((): Promise<UpdateCheckResult | null> =>
    Promise.resolve(fakeUpdateCheckResult()),
  );
  readonly downloadUpdate = vi.fn((): Promise<string[]> => Promise.resolve([]));
  readonly quitAndInstall = vi.fn(
    (_isSilent: boolean, _isForceRunAfter: boolean): void => undefined,
  );
  // macOS readiness requires native preparation after the wrapper event.
  // Set false to drive nativeAutoUpdater separately and test the gap.
  autoForwardNativeSuccess = true;

  constructor(readonly nativeAutoUpdater: FakeNativeAutoUpdater) {
    super();
    // Mirrors real `MacUpdater`'s constructor, which re-emits every native
    // `error` as the wrapper's OWN `error` event - in production that is the
    // only way a native preparation failure reaches `autoUpdater.on("error",
    // ...)`, since `electron-updater` is otherwise mocked away wholesale here.
    this.nativeAutoUpdater.on("error", (err) => {
      super.emit("error", err);
    });
  }

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const result = super.emit(event, ...args);
    if (event === "update-downloaded" && this.autoForwardNativeSuccess) {
      this.nativeAutoUpdater.emit("update-downloaded");
    }
    return result;
  }
}

// Window-focus deps the updater needs. Default focused=true so the OS
// notification path stays dormant unless a test opts into the unfocused case.
function makeDeps(focused: boolean) {
  return {
    isAnyWindowFocused: () => focused,
    focusPrimaryWindow: vi.fn(),
    installBlockedReason: () => null,
  };
}

const originalResourcesPathDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "resourcesPath",
);
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "platform",
);

function setPlatform(value: string): void {
  Object.defineProperty(process, "platform", { configurable: true, value });
}

const originalPrivateUpdateRepo = process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO;
const originalPrivateUpdateToken =
  process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN;
const originalStagingReleaseToken = process.env.TRAYCER_STAGING_RELEASE_TOKEN;
let lastChannelManifest: {
  readonly raw: string;
  readonly url: string;
  readonly channelFile: string;
} | null = null;
let unstubbedFetchCalls: string[] = [];

let noNewPrivileges = false;
beforeEach(() => {
  // A runner may itself be restricted. Never inherit that state in tests.
  noNewPrivileges = false;
  vi.doMock("node:fs", async (original) => {
    const fs = await original<typeof import("node:fs")>();
    return {
      ...fs,
      readFileSync: (path: string, encoding: BufferEncoding) =>
        path === "/proc/self/status"
          ? `State:\tR\nNoNewPrivs:\t${noNewPrivileges ? 1 : 0}\nSeccomp:\t2\n`
          : fs.readFileSync(path, encoding),
    };
  });
  lastChannelManifest = null;
  unstubbedFetchCalls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(rawUrl);
      const target = `${url.origin}${url.pathname}`;
      unstubbedFetchCalls.push(target);
      throw new Error(`Unstubbed fetch in updater test: ${target}`);
    }),
  );
  Reflect.deleteProperty(process.env, "VITE_TRAYCER_DESKTOP_UPDATE_REPO");
  Reflect.deleteProperty(process.env, "VITE_TRAYCER_DESKTOP_UPDATE_TOKEN");
  Object.defineProperty(process, "resourcesPath", {
    configurable: true,
    value: "/tmp/traycer-test-resources",
    writable: true,
  });
  // Default to macOS so the read-only-volume message mapping is exercised;
  // platform-specific tests override this.
  setPlatform("darwin");
});

afterEach(() => {
  if (originalResourcesPathDescriptor === undefined) {
    Reflect.deleteProperty(process, "resourcesPath");
  } else {
    Object.defineProperty(
      process,
      "resourcesPath",
      originalResourcesPathDescriptor,
    );
  }
  if (originalPlatformDescriptor !== undefined) {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);
  }
  vi.resetModules();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock("electron");
  vi.doUnmock("node:child_process");
  vi.doUnmock("node:fs");
  vi.doUnmock("electron-updater");
  vi.doUnmock("../../../config");
  vi.doUnmock("node:fs/promises");
  vi.doUnmock("../logger");
  vi.doUnmock("../linux-update-guidance");
  restoreEnvValue(
    "VITE_TRAYCER_DESKTOP_UPDATE_REPO",
    originalPrivateUpdateRepo,
  );
  restoreEnvValue(
    "VITE_TRAYCER_DESKTOP_UPDATE_TOKEN",
    originalPrivateUpdateToken,
  );
  restoreEnvValue("TRAYCER_STAGING_RELEASE_TOKEN", originalStagingReleaseToken);
  // Only the architecture-selection test sets this; clean up unconditionally
  // so it can never leak into a later test's `platformChannelFile()` call.
  Reflect.deleteProperty(process.env, "TEST_UPDATER_ARCH");
  expect(unstubbedFetchCalls).toEqual([]);
});

describe("desktop app updater", () => {
  it("does not override the generated update feed when no private token is baked", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("configures a private GitHub feed when the testing token is baked", async () => {
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO = "traycerai/private-traycer";
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN = "test-token";
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: "github",
      owner: "traycerai",
      repo: "private-traycer",
      private: true,
      token: "test-token",
    });
  });

  it("emits an error instead of staying stuck when a download fails", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "automatic");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");
    await untilDownloadStarts(autoUpdater);
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);

    autoUpdater.emit("error", new Error("download failed"));

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      downloadProgress: null,
      errorMessage:
        "Traycer ran into a problem while updating. Please try again in a little while.",
      // The download was user-initiated, so its failure is manual-intent.
      lastCheckIntent: "manual",
    });
  });

  it("does not start a second check when the user checks during a download", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    updater.startUpdateDownload();
    // The download asks the feed once more before it fetches; only a check the
    // user starts after that is the one that must be refused.
    await untilDownloadStarts(autoUpdater);
    autoUpdater.checkForUpdates.mockClear();

    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "downloading",
      lastCheckIntent: "manual",
    });
  });

  it("replaces the offer with a newer build found by a later check, without notifying again", async () => {
    const { autoUpdater, notify, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    let feedVersion = "2.0.0";
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: feedVersion });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(false));
    await updater.checkForUpdatesNow(false, "automatic");
    expect(updater.getAppUpdateSnapshot().latestVersion).toBe("2.0.0");

    await updater.checkForUpdatesNow(false, "automatic");
    const sameVersionSequence = updater.getAppUpdateSnapshot().sequence;
    await updater.checkForUpdatesNow(false, "automatic");
    expect(updater.getAppUpdateSnapshot().sequence).toBe(sameVersionSequence);

    feedVersion = "2.1.0";
    await updater.checkForUpdatesNow(false, "automatic");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "available",
      latestVersion: "2.1.0",
    });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("downloads the newest build the feed offers, not the one first announced", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    let feedVersion = "2.0.0";
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: feedVersion });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    feedVersion = "2.1.0";
    autoUpdater.checkForUpdates.mockClear();

    updater.startUpdateDownload();
    await untilDownloadStarts(autoUpdater);

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(
      autoUpdater.checkForUpdates.mock.invocationCallOrder[0],
    ).toBeLessThan(autoUpdater.downloadUpdate.mock.invocationCallOrder[0]);
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "downloading",
      latestVersion: "2.1.0",
    });
  });

  it("does not download when the pre-download check finds nothing newer", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementationOnce(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-not-available", { version: "1.0.0" });
      return Promise.resolve(null);
    });

    updater.startUpdateDownload();
    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("up-to-date");
    });

    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("holds a download pressed during an automatic check until that check settles", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const checkControl: { finish: (() => void) | null } = { finish: null };
    autoUpdater.checkForUpdates.mockImplementationOnce(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.checkForUpdates.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          checkControl.finish = () => resolve(null);
        }),
    );

    const automaticCheck = updater.checkForUpdatesNow(false, "automatic");
    await vi.waitFor(() => {
      expect(checkControl.finish).not.toBeNull();
    });
    updater.startUpdateDownload();
    await flushPromises();
    await flushPromises();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();

    const finishCheck = checkControl.finish;
    if (finishCheck === null) {
      throw new Error("Expected the automatic check to be in flight");
    }
    autoUpdater.emit("update-available", { version: "2.0.0" });
    finishCheck();
    await automaticCheck;
    await untilDownloadStarts(autoUpdater);

    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it("answers a Download pressed during an automatic check that finds no newer release with up to date", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    const indexControl = gatedRunningBuildIndex();
    vi.stubGlobal("fetch", indexControl.fetch);
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.emit("update-available", {
      version: "2.0.0",
      compatibilityEpoch: 1,
    });
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "available",
      latestCompatibilityEpoch: 1,
    });

    const automaticCheck = updater.checkForUpdatesNow(false, "automatic");
    await vi.waitFor(() => {
      expect(indexControl.fetch).toHaveBeenCalled();
    });
    updater.startUpdateDownload();
    indexControl.release();
    await automaticCheck;
    await flushPromises();

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "up-to-date",
      lastCheckIntent: "manual",
      latestCompatibilityEpoch: null,
    });
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("refuses a Download pressed while a channel change is waiting on persistence", async () => {
    const persistControl: PersistPrereleaseControl = { calls: [], gate: null };
    const persistGate: { release: (() => void) | null } = { release: null };
    persistControl.gate = new Promise<void>((resolve) => {
      persistGate.release = resolve;
    });
    const { autoUpdater, updater } = await loadUpdaterWithPersistControl(
      NOT_LINUX_GUIDANCE,
      persistControl,
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.emit("update-available", { version: "2.0.0" });
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
    autoUpdater.checkForUpdates.mockClear();

    const statuses: string[] = [];
    updater.onAppUpdateChange((snapshot) => statuses.push(snapshot.status));
    const channelChange = updater.setAllowPrereleaseUpdates(true);
    await vi.waitFor(() => {
      expect(persistControl.calls).toEqual([true]);
    });
    updater.startUpdateDownload();
    await flushPromises();
    await flushPromises();

    expect(updater.getAppUpdateSnapshot().status).toBe("available");
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();

    persistGate.release?.();
    await channelChange;

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "idle",
      allowPrerelease: true,
    });
    expect(statuses).not.toContain("downloading");
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("marks a newer build found by an automatic check as an automatic answer", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    let feedVersion = "2.0.0";
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: feedVersion });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().lastCheckIntent).toBe("manual");

    feedVersion = "2.1.0";
    await updater.checkForUpdatesNow(false, "automatic");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "available",
      latestVersion: "2.1.0",
      lastCheckIntent: "automatic",
    });
  });

  it("lets a manual click claim an in-flight automatic check result", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const checkControl: { finish: (() => void) | null } = { finish: null };
    autoUpdater.checkForUpdates.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          checkControl.finish = () => resolve(null);
        }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    const automaticCheck = updater.checkForUpdatesNow(false, "automatic");
    await flushPromises();
    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    autoUpdater.emit("update-not-available", { version: "1.0.0" });
    const finishCheck = checkControl.finish;
    if (finishCheck === null) {
      throw new Error("Expected the update check to be in flight");
    }
    finishCheck();
    await automaticCheck;

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "up-to-date",
      lastCheckIntent: "manual",
    });
  });

  it("emits ready feedback for a manual check after an update is downloaded", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    const previousSequence = updater.getAppUpdateSnapshot().sequence;

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      sequence: previousSequence + 1,
      status: "ready",
      lastCheckIntent: "manual",
    });
  });

  it("disarms a downloaded Windows installer for an authorized host reopen", async () => {
    setPlatform("win32");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    expect(updater.isInstallingUpdate()).toBe(false);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    updater.disarmQuitInstall();
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it("does not flag an update install before the user requests a restart", async () => {
    const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));

    expect(updater.isInstallingUpdate()).toBe(false);
  });

  it("flags an in-progress install once a ready update is restarted", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    expect(updater.getAppUpdateSnapshot().status).toBe("ready");
    expect(updater.isInstallingUpdate()).toBe(false);

    updater.installDownloadedUpdate();

    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(updater.isInstallingUpdate()).toBe(true);
  });

  it("publishes the in-flight install to the renderer without leaving ready", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    const readySequence = updater.getAppUpdateSnapshot().sequence;
    expect(updater.getAppUpdateSnapshot().installInFlight).toBe(false);

    updater.installDownloadedUpdate();

    // A successful install emits nothing further - it ends the process - so
    // this is the renderer's only signal that the restart it asked for is
    // under way, and the only thing that disarms the restart affordances.
    // Status stays "ready": the artifact is still staged, and the updater's
    // own "ready" guards key on that.
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      sequence: readySequence + 1,
      status: "ready",
      installInFlight: true,
    });
  });

  it("ignores a repeat install request while one is already in flight", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    updater.installDownloadedUpdate();

    // The quit is bounded but not instant, and the restart affordances live in
    // every window - so a second request can arrive mid-quit. Status is still
    // "ready" then, so the readiness guard can't catch it.
    updater.installDownloadedUpdate();

    expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      installInFlight: true,
    });
  });

  it("surfaces an install handoff that throws synchronously", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    autoUpdater.quitAndInstall.mockImplementation(() => {
      throw new Error("Cannot update while running on a read-only volume.");
    });

    updater.installDownloadedUpdate();

    // A synchronous throw never reaches the "error" event, so without an
    // explicit catch the renderer would never learn the install died - every
    // restart affordance would stay disabled with no way back.
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Move Traycer to your Applications folder to install updates.",
      installInFlight: false,
    });
    expect(updater.isInstallingUpdate()).toBe(false);
  });

  it("surfaces an install failure that arrives after the user chose Restart", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    updater.installDownloadedUpdate();
    expect(updater.isInstallingUpdate()).toBe(true);

    // quitAndInstall fails asynchronously (e.g. macOS read-only volume). This
    // must NOT be swallowed by the "ready" guard - the user needs feedback and
    // a chance to retry.
    autoUpdater.emit(
      "error",
      new Error("Cannot update while running on a read-only volume."),
    );

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Move Traycer to your Applications folder to install updates.",
      installInFlight: false,
    });
    expect(updater.isInstallingUpdate()).toBe(false);
  });

  it("does not show the macOS 'move to Applications' message off macOS", async () => {
    setPlatform("win32");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    updater.installDownloadedUpdate();

    autoUpdater.emit(
      "error",
      new Error("Cannot update while running on a read-only volume."),
    );

    const message = updater.getAppUpdateSnapshot().errorMessage ?? "";
    expect(message).not.toContain("Applications folder");
    expect(updater.getAppUpdateSnapshot().status).toBe("error");
  });

  it("does not flag an install when no update is ready to restart", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));

    updater.installDownloadedUpdate();

    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(updater.isInstallingUpdate()).toBe(false);
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage: "No downloaded update is ready to install.",
    });
  });

  it("emits one error snapshot when electron-updater both emits and rejects", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const snapshots: DesktopAppUpdateSnapshot[] = [];
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("error", new Error("feed failed"));
      return Promise.reject(new Error("feed failed"));
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    updater.onAppUpdateChange((snapshot) => {
      snapshots.push(snapshot);
    });

    await updater.checkForUpdatesNow(false, "manual");

    expect(
      snapshots.filter((snapshot) => snapshot.status === "error"),
    ).toHaveLength(1);
  });

  it("does not expose raw GitHub feed 404 details in manual-check feedback", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const rawGitHubError =
      '404 "method: GET url: https://github.com/traycerai/traycer/releases.atom\\n\\nPlease double check that your authentication token is correct." Headers: { "set-cookie": [ "_gh_sess=secret" ] }';
    autoUpdater.checkForUpdates.mockRejectedValue(new Error(rawGitHubError));
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't reach the update service right now. Please try again in a little while.",
      lastCheckIntent: "manual",
    });
    const leakedMessage = updater.getAppUpdateSnapshot().errorMessage ?? "";
    expect(leakedMessage).not.toContain("set-cookie");
    expect(leakedMessage).not.toContain("authentication token");
    expect(leakedMessage).not.toContain("releases.atom");
    expect(leakedMessage).not.toContain("github.com");
  });

  it("shows a connection-friendly message when the check fails offline", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockRejectedValue(
      new Error("net::ERR_INTERNET_DISCONNECTED"),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't connect to check for updates. Please check your internet connection and try again.",
      lastCheckIntent: "manual",
    });
  });

  it("shows a service message when the update feed returns an HTTP error", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockRejectedValue(
      new Error("HttpError: 503 Service Unavailable"),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Traycer couldn't reach the update service right now. Please try again in a little while.",
    );
  });

  it("shows a download-failure message when verification fails mid-download", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    autoUpdater.emit(
      "error",
      new Error("sha512 checksum mismatch, expected abc got def"),
    );

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't download and install the latest update. Please try again in a little while.",
    });
  });

  it.each([
    ["darwin", new Error("Unexpected updater failure")],
    [
      "darwin",
      new Error(
        "ENOENT: no such file or directory, open '/Volumes/-60006/Traycer.app/Contents/Resources/config.json'",
      ),
    ],
    [
      "darwin",
      new Error(
        "ENOENT: no such file or directory, open '/Users/Shared/更新-60007.zip'",
      ),
    ],
    ["darwin", new Error("Invalid byte range bytes=-60006")],
    ["darwin", new Error("Invalid version 2.0.3--60005")],
    [
      "darwin",
      Object.assign(new Error("Internal error"), {
        domain: "NSOSStatusErrorDomain",
        code: -60008,
      }),
    ],
    [
      "darwin",
      Object.assign(new Error("Unexpected status"), {
        domain: "NSOSStatusErrorDomain",
        code: "-60006",
      }),
    ],
    [
      "win32",
      Object.assign(new Error("Unexpected status"), {
        domain: "NSOSStatusErrorDomain",
        code: -60006,
      }),
    ],
  ] as const)(
    "keeps unrelated errors generic on %s: %s",
    async (platform, error) => {
      setPlatform(platform);
      const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      autoUpdater.checkForUpdates.mockRejectedValue(error);
      await updater.installAutoUpdater(true, makeDeps(true));

      await updater.checkForUpdatesNow(false, "manual");

      expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
        "Traycer ran into a problem while updating. Please try again in a little while.",
      );
    },
  );

  // On Windows a completed, sha512-verified download is thrown away whenever
  // electron-updater's Authenticode check REJECTS - which its PowerShell call
  // does routinely, because it carries a hardcoded 20s timeout and has to hash
  // the whole ~138MB installer. The wrapper tolerates that. What it must not
  // tolerate is the two rejections that are security verdicts rather than
  // infrastructure failures.
  describe("tolerateUnrunnableSignatureCheck", () => {
    const SIGNED_OK = null;

    // REAL `execFile` errors, not hand-built ones. The discriminator is a
    // property Node stamps onto its own errors, so a fabricated `{ cmd: "…" }`
    // would assert nothing beyond this test agreeing with the wrapper about
    // what Node does - the exact shape of vacuous test both would pass.
    function failingChild(
      script: string,
      timeout: number | undefined,
    ): Promise<Error> {
      return new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          ["-e", script],
          timeout === undefined ? {} : { timeout },
          (err) => {
            if (err === null) {
              reject(new Error("expected the child process to fail"));
              return;
            }
            resolve(err);
          },
        );
      });
    }

    it("proceeds when the verifier subprocess is killed by its timeout", async () => {
      const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      const timeoutKill = await failingChild("setTimeout(() => {}, 10000)", 50);
      // The field fingerprint: killed, no exit code, empty stderr.
      expect(timeoutKill).toMatchObject({ killed: true, signal: "SIGTERM" });

      const verify = updater.tolerateUnrunnableSignatureCheck(() =>
        Promise.reject(timeoutKill),
      );

      await expect(verify(["CN=TRAYCER AI INC."], "C:\\a.exe")).resolves.toBe(
        SIGNED_OK,
      );
    });

    it("proceeds when the verifier subprocess exits non-zero", async () => {
      const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      // The fourth field machine: PowerShell ran, failed to load
      // Microsoft.PowerShell.Security, and exited non-zero in under a second.
      const nonZeroExit = await failingChild(
        "console.error('CouldNotAutoloadMatchingModule'); process.exit(1)",
        undefined,
      );
      expect(nonZeroExit).toMatchObject({ killed: false, code: 1 });

      const verify = updater.tolerateUnrunnableSignatureCheck(() =>
        Promise.reject(nonZeroExit),
      );

      await expect(verify(["CN=TRAYCER AI INC."], "C:\\a.exe")).resolves.toBe(
        SIGNED_OK,
      );
    });

    it("re-throws a LiteralPath mismatch, which is an anti-substitution verdict", async () => {
      const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      // electron-updater mints this one by hand when the file PowerShell
      // reported on is not the file we are about to install. It carries none of
      // Node's child-process properties, which is exactly what distinguishes it.
      const substitution = new Error(
        "LiteralPath of C:\\other.exe is different than C:\\pending\\temp.exe",
      );

      const verify = updater.tolerateUnrunnableSignatureCheck(() =>
        Promise.reject(substitution),
      );

      await expect(verify(["CN=TRAYCER AI INC."], "C:\\a.exe")).rejects.toBe(
        substitution,
      );
    });

    it("re-throws the unknown-stderr rejection, which upstream fails closed on", async () => {
      const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      const unknownStderr = new Error(
        "Cannot execute Get-AuthenticodeSignature, stderr: ??. Failing signature validation due to unknown stderr.",
      );

      const verify = updater.tolerateUnrunnableSignatureCheck(() =>
        Promise.reject(unknownStderr),
      );

      await expect(verify(["CN=TRAYCER AI INC."], "C:\\a.exe")).rejects.toBe(
        unknownStderr,
      );
    });

    it("passes a publisher mismatch through untouched", async () => {
      const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      // A genuine mismatch RESOLVES with a reason string rather than rejecting,
      // and NsisUpdater fails the update on any non-null result. The wrapper
      // must not flatten that to null.
      const mismatch = "publisherNames: CN=TRAYCER AI INC., raw info: {}";

      const verify = updater.tolerateUnrunnableSignatureCheck(() =>
        Promise.resolve(mismatch),
      );

      await expect(verify(["CN=TRAYCER AI INC."], "C:\\a.exe")).resolves.toBe(
        mismatch,
      );
    });
  });

  // `formatUserVisibleUpdateError` is first-match-wins, so bucket ORDER is part
  // of the behavior and not an implementation detail.
  describe("update failure classification", () => {
    const SIGNATURE_MESSAGE =
      "Traycer couldn't verify this update and did not install it. Please download Traycer again from traycer.ai.";
    const DOWNLOAD_MESSAGE =
      "Traycer couldn't download and install the latest update. Please try again in a little while.";
    const SERVICE_MESSAGE =
      "Traycer couldn't reach the update service right now. Please try again in a little while.";

    async function messageFor(raw: string): Promise<string | null> {
      const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      autoUpdater.checkForUpdates.mockRejectedValue(new Error(raw));
      await updater.installAutoUpdater(true, makeDeps(true));

      await updater.checkForUpdatesNow(false, "manual");

      return updater.getAppUpdateSnapshot().errorMessage;
    }

    it("tells the user an update failed verification rather than failed to download", async () => {
      // INSTALL_ERROR_HINTS also matches "not signed", so this only reaches the
      // signature bucket because that bucket is checked first.
      await expect(
        messageFor(
          "New version 1.2.0 is not signed by the application owner: publisherNames: CN=TRAYCER AI INC., raw info: {}",
        ),
      ).resolves.toBe(SIGNATURE_MESSAGE);
    });

    it("classifies a LiteralPath substitution as a verification failure", async () => {
      await expect(
        messageFor(
          "LiteralPath of C:\\other.exe is different than C:\\pending\\temp.exe",
        ),
      ).resolves.toBe(SIGNATURE_MESSAGE);
    });

    it("classifies the unknown-stderr fail-closed as a verification failure", async () => {
      await expect(
        messageFor(
          "Cannot execute Get-AuthenticodeSignature, stderr: ??. Failing signature validation due to unknown stderr.",
        ),
      ).resolves.toBe(SIGNATURE_MESSAGE);
    });

    it("still calls a checksum mismatch a download failure, not a verification one", async () => {
      // The boundary that keeps the new bucket from swallowing the old one.
      await expect(
        messageFor("sha512 checksum mismatch, expected abc got def"),
      ).resolves.toBe(DOWNLOAD_MESSAGE);
    });

    it("does not mistake `chcp 65001` for HTTP 500", async () => {
      // The reason the service hints no longer carry bare digits: "500" is a
      // substring of "65001", and that code page appears in EVERY Windows
      // signature-verifier error.
      await expect(
        messageFor(
          'Command failed: set "PSModulePath=" & chcp 65001 >NUL & powershell.exe -Command "Get-AuthenticodeSignature -LiteralPath \'C:\\pending\\temp.exe\'"',
        ),
      ).resolves.toBe(DOWNLOAD_MESSAGE);
    });

    it("still routes a real HTTP status code to the service message", async () => {
      // Dropping the bare-digit hints must not cost genuine status detection;
      // this message carries no other service hint, so only the whole-number
      // match can classify it.
      await expect(
        messageFor("unexpected response 503 while fetching the update"),
      ).resolves.toBe(SERVICE_MESSAGE);
    });
  });

  it("defaults allowPrerelease off so RC builds use the stable feed", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    expect(autoUpdater.allowPrerelease).toBe(true);

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.allowPrerelease).toBe(false);
  });

  it("persists an explicit prerelease opt-in and selects only desktop-tagged releases", async () => {
    const { autoUpdater, preferences, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          { tag_name: "host-v9.0.0-rc.1", draft: false, prerelease: true },
          { tag_name: "cli-v8.0.0-rc.1", draft: false, prerelease: true },
          macReleaseFixture("desktop-v1.3.0-rc.2", true),
          macReleaseFixture("desktop-v1.3.0-rc.1", true),
          macReleaseFixture("desktop-v1.2.0", false),
        ],
        {
          "desktop-v1.3.0-rc.2": manifestYamlForTag(
            "desktop-v1.3.0-rc.2",
            macZipAssetName("desktop-v1.3.0-rc.2"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expect(preferences.allowPrerelease).toBe(true);
    expect(autoUpdater.allowPrerelease).toBe(true);
    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.3.0-rc.2/",
    );
  });

  it("surfaces a stable-feed 'no production release' 404 as a service error", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        requests.push(`${url.origin}${url.pathname}`);
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't reach the update service right now. Please try again in a little while.",
    });
    expect(
      requests.some((url) => url.endsWith("/desktop/stable/index.json")),
    ).toBe(true);
    expect(requests.some((url) => url.endsWith("/releases/latest"))).toBe(true);
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("never queries the stable feed from a canonical RC build", async () => {
    // The other half of the removal: the fallback is unreachable rather than
    // merely unused. An RC build configures `allowPrerelease` from its mode, so
    // every check resolves through the desktop-tag selector, and "nothing
    // selectable" is a null feed (a genuine up-to-date) rather than a 404.
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    vi.stubGlobal("fetch", fetchRouter([], {}));

    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.allowPrerelease).toBe(true);
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "up-to-date",
      errorMessage: null,
    });
  });

  it("still surfaces a genuine error on a prerelease build", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      const err = new Error("Unexpected updater failure");
      autoUpdater.emit("error", err);
      return Promise.reject(err);
    });
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot().status).toBe("error");
  });

  it("surfaces an available update without auto-downloading it", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "automatic");

    expect(autoUpdater.autoDownload).toBe(false);
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "available",
      latestVersion: "2.0.0",
      latestCompatibilityEpoch: null,
      downloadProgress: null,
    });
  });

  it("blocks downloads and surfaces the reason when the location is read-only", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, {
      isAnyWindowFocused: () => true,
      focusPrimaryWindow: vi.fn(),
      installBlockedReason: () => "Move Traycer to your Applications folder.",
    });
    await updater.checkForUpdatesNow(false, "automatic");
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "available",
      installBlockedReason: "Move Traycer to your Applications folder.",
    });

    updater.startUpdateDownload();

    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
  });

  describe("on a Scoop install", () => {
    let resources = "";

    beforeEach(() => {
      setPlatform("win32");
      resources = mkdtempSync(join(tmpdir(), "traycer-scoop-resources-"));
      writeFileSync(join(resources, "package-type"), "scoop\n");
      Object.defineProperty(process, "resourcesPath", {
        configurable: true,
        value: resources,
        writable: true,
      });
    });

    afterEach(() => {
      rmSync(resources, { recursive: true, force: true });
    });

    async function availableUpdate(version: string) {
      const loaded = await loadUpdater(NOT_LINUX_GUIDANCE);
      loaded.autoUpdater.checkForUpdates.mockImplementation(() => {
        loaded.autoUpdater.emit("update-available", { version });
        return Promise.resolve(null);
      });
      await loaded.updater.installAutoUpdater(true, makeDeps(true));
      await loaded.updater.checkForUpdatesNow(false, "automatic");
      return loaded;
    }

    it("leaves a stable update to scoop update instead of downloading the installer", async () => {
      const { autoUpdater, updater } = await availableUpdate("2.0.0");
      expect(updater.getAppUpdateSnapshot()).toMatchObject({
        status: "available",
        installBlockedReason:
          "Run scoop update traycer-desktop to install updates.",
      });

      updater.startUpdateDownload();

      expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
      expect(updater.getAppUpdateSnapshot().status).toBe("available");
    });

    // A release candidate reaches a Scoop install only through compatibility
    // recovery's opt-in, and the bucket follows stable tags, so `scoop update`
    // can never deliver it.
    it("points a release candidate at the releases page, not scoop update", async () => {
      const { autoUpdater, updater } = await availableUpdate("2.0.0-rc.1");
      expect(updater.getAppUpdateSnapshot()).toMatchObject({
        status: "available",
        latestVersion: "2.0.0-rc.1",
        installBlockedReason:
          "Scoop has stable releases only. Download v2.0.0-rc.1 from https://github.com/traycerai/traycer/releases.",
      });

      updater.startUpdateDownload();

      expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    });
  });

  it("downloads only on user request and tracks whole-percent progress", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");

    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "downloading",
      downloadProgress: 0,
    });
    await untilDownloadStarts(autoUpdater);
    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);

    autoUpdater.emit("download-progress", { percent: 42.7 });
    expect(updater.getAppUpdateSnapshot().downloadProgress).toBe(43);

    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      downloadProgress: null,
    });
  });

  it("notifies on availability only when no window is focused", async () => {
    const { autoUpdater, notify, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(false));

    await updater.checkForUpdatesNow(false, "automatic");

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      "Traycer update available",
      "Open Traycer to download v2.0.0.",
      expect.any(Function),
    );
  });

  it("does not notify on availability while a window is focused", async () => {
    const { autoUpdater, notify, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "automatic");

    expect(notify).not.toHaveBeenCalled();
  });

  it("recovers from a synchronous throw inside downloadUpdate, taking the same error transition as an async rejection (finding 7)", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    // Simulates an updater implementation that throws synchronously while
    // resolving the download (e.g. during file resolution) rather than
    // returning a rejected promise.
    autoUpdater.downloadUpdate.mockImplementation(() => {
      throw new Error("cannot resolve update file");
    });

    const snapshot = updater.startUpdateDownload();
    expect(snapshot.status).toBe("downloading");

    // The synchronous throw is funneled into the same async `.catch` as a
    // rejection, so it lands on a later tick.
    await flushPromises();
    await flushPromises();

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      downloadProgress: null,
    });

    // The stuck-`downloading` flag must not survive the synchronous throw: a
    // fresh check can surface "available" again, and a retry must actually
    // reach `downloadUpdate` rather than silently no-op on a stale
    // `downloadInProgress`.
    autoUpdater.downloadUpdate.mockImplementation((): Promise<string[]> =>
      Promise.resolve([]),
    );
    await updater.checkForUpdatesNow(false, "automatic");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    const retry = updater.startUpdateDownload();

    expect(retry.status).toBe("downloading");
    await vi.waitFor(() => {
      expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(2);
    });
  });
});

describe("updater initialization readiness barrier", () => {
  it("parks a pre-init manual check until installAutoUpdater completes, then proceeds (finding 1)", async () => {
    const hydrationControl: DeferredHydrationControl = { resolve: null };
    const { autoUpdater, updater } = await loadUpdaterWithHydration(
      NOT_LINUX_GUIDANCE,
      { kind: "deferred", control: hydrationControl },
    );

    const installPromise = updater.installAutoUpdater(true, makeDeps(true));
    await flushPromises();

    const checkPromise = updater.checkForUpdatesNow(false, "manual");
    await flushPromises();

    // Parked: initialization hasn't completed, so the check must not have
    // touched electron-updater or emitted any terminal snapshot yet.
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot().status).toBe("idle");

    const resolveHydration = hydrationControl.resolve;
    if (resolveHydration === null) {
      throw new Error("Expected hydration to be pending");
    }
    resolveHydration();
    await installPromise;
    await checkPromise;

    // Once initialization completes, the parked check proceeds against the
    // now-authoritative channel/feed.
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("settles the barrier as failed when initialization rejects, refusing checks and downloads without hanging (finding 1)", async () => {
    const initError = new Error("preferences store unavailable");
    const { autoUpdater, updater } = await loadUpdaterWithHydration(
      NOT_LINUX_GUIDANCE,
      { kind: "rejects", error: initError },
    );

    // installAutoUpdater must resolve (not hang or throw) even though a
    // configuration step rejected partway through.
    await updater.installAutoUpdater(true, makeDeps(true));

    const snapshot = await updater.checkForUpdatesNow(false, "manual");
    expect(snapshot.status).toBe("error");
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    const downloadSnapshot = updater.startUpdateDownload();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(downloadSnapshot.status).toBe("error");
  });
});

describe("RC release discovery and channel safety", () => {
  it("filters alpha/beta/nightly prereleases and drafts/inconsistent-metadata entries, selecting the eligible rc", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macReleaseFixture("desktop-v2.0.0-alpha.1", true),
          macReleaseFixture("desktop-v2.0.0-beta.1", true),
          macReleaseFixture("desktop-v2.0.0-nightly.1", true),
          {
            ...macReleaseFixture("desktop-v1.6.0-rc.1", true),
            draft: true,
          },
          {
            ...macReleaseFixture("desktop-v1.7.0-rc.1", true),
            prerelease: false,
          },
          macReleaseFixture("desktop-v1.5.0-rc.1", true),
          macReleaseFixture("desktop-v1.4.0", false),
        ],
        {
          "desktop-v1.5.0-rc.1": manifestYamlForTag(
            "desktop-v1.5.0-rc.1",
            macZipAssetName("desktop-v1.5.0-rc.1"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.5.0-rc.1/",
    );
  });

  it("selects the global maximum across pagination, not just the first page", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    const page1 = [
      macReleaseFixture("desktop-v1.2.0", false),
      ...Array.from({ length: 99 }, (_, index) => fillerRelease(index)),
    ];
    const page2 = [macReleaseFixture("desktop-v1.5.0-rc.1", true)];
    const manifests: Record<string, string> = {
      "desktop-v1.5.0-rc.1": manifestYamlForTag(
        "desktop-v1.5.0-rc.1",
        macZipAssetName("desktop-v1.5.0-rc.1"),
      ),
    };
    let paginationCalls = 0;
    const fetchMock = vi.fn((input: unknown) => {
      const url = new URL(String(input));
      const page = url.searchParams.get("page");
      if (page !== null) {
        paginationCalls += 1;
        const body = page === "2" ? page2 : page1;
        return Promise.resolve(
          new Response(JSON.stringify(body), { status: 200 }),
        );
      }
      const tag = Object.keys(manifests).find(
        (candidateTag) =>
          url.pathname.includes(`/releases/download/${candidateTag}/`) ||
          url.pathname.endsWith(`/${candidateTag}-manifest`),
      );
      if (tag === undefined) {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      return Promise.resolve(new Response(manifests[tag], { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    // Exactly the two pagination pages were fetched - pagination correctly
    // stopped once the short (non-full) second page signaled the end, and did
    // not spin further pages. The manifest fetch for the winning candidate is
    // a separate call, counted independently.
    expect(paginationCalls).toBe(2);
    expectPublicFeedUrl(
      autoUpdater,
      "https://releases.traycer.ai/desktop/1.5.0-rc.1/",
    );
  });

  it("surfaces a discovery error (not up-to-date) when pagination exceeds the safety cap", async () => {
    const { updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    const fullPage = Array.from({ length: 100 }, (_, index) =>
      fillerRelease(index),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(fullPage), { status: 200 }),
        ),
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    const snapshot = updater.getAppUpdateSnapshot();
    expect(snapshot.status).toBe("error");
    expect(snapshot.status).not.toBe("up-to-date");
  });

  it("falls back to an older release that carries the running platform's assets", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          windowsReleaseFixture("desktop-v1.5.0-rc.2", true),
          macReleaseFixture("desktop-v1.4.0-rc.1", true),
        ],
        {
          // The newer Windows-only release fails the cheap platform gate
          // (darwin has no `latest.yml`) before any manifest fetch, so it
          // deliberately gets no manifest entry here.
          "desktop-v1.4.0-rc.1": manifestYamlForTag(
            "desktop-v1.4.0-rc.1",
            macZipAssetName("desktop-v1.4.0-rc.1"),
          ),
        },
      ),
    );
    // Default test platform is darwin (see the top-level `beforeEach`).
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.4.0-rc.1/",
    );
  });

  it("routes a private RC feed through the authenticated custom provider, never the public generic feed", async () => {
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO = "traycerai/private-traycer";
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN = "test-token";
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter([macReleaseFixture("desktop-v1.5.0-rc.1", true)], {
        "desktop-v1.5.0-rc.1": manifestYamlForTag(
          "desktop-v1.5.0-rc.1",
          macZipAssetName("desktop-v1.5.0-rc.1"),
        ),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    const feedArg = autoUpdater.setFeedURL.mock.calls.at(-1)?.[0];
    if (!isRecord(feedArg)) {
      throw new Error("Expected setFeedURL to receive an object");
    }
    expect(feedArg.provider).toBe("custom");
    expect(typeof feedArg.updateProvider).toBe("function");
    expect(Array.isArray(feedArg.assets)).toBe(true);
    expect(feedArg.token).toBe("test-token");
  });

  it("fails closed and never falls back to the public feed when the private repo coordinate is malformed", async () => {
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO = "not-a-coordinate";
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN = "test-token";
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot().status).toBe("error");
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("drops a stale RC discovery result and lands on the stable channel after an opt-out mid-check", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const discoveryControl: { resolve: ((response: Response) => void) | null } =
      {
        resolve: null,
      };
    let listingCalls = 0;
    // The releases-list fetch is deferred so the test can control exactly
    // when discovery observes the RC release; a manifest fetch for whichever
    // candidate discovery lands on resolves immediately with a valid
    // manifest, so the (now generation-stale) result still fully resolves
    // rather than hanging on a second unresolved fetch.
    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown) => {
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          listingCalls += 1;
          if (listingCalls > 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify([macReleaseFixture("desktop-v1.4.0", false)]),
                { status: 200 },
              ),
            );
          }
          return new Promise<Response>((resolve) => {
            discoveryControl.resolve = resolve;
          });
        }
        const tag = url.pathname.includes("desktop-v1.9.0-rc.9")
          ? "desktop-v1.9.0-rc.9"
          : "desktop-v1.4.0";
        const raw = manifestYamlForTag(tag, macZipAssetName(tag));
        lastChannelManifest = {
          raw,
          url: url.href,
          channelFile: platformChannelFile(),
        };
        return Promise.resolve(new Response(raw, { status: 200 }));
      }),
    );
    const allowPrereleaseAtCheckTime: boolean[] = [];
    autoUpdater.checkForUpdates.mockImplementation(() => {
      allowPrereleaseAtCheckTime.push(autoUpdater.allowPrerelease);
      autoUpdater.emit("update-not-available", { version: "1.4.0" });
      return Promise.resolve(fakeUpdateNotAvailableResult());
    });
    const snapshots: DesktopAppUpdateSnapshot[] = [];
    await updater.installAutoUpdater(true, makeDeps(true));
    updater.onAppUpdateChange((snapshot) => snapshots.push(snapshot));
    await updater.setAllowPrereleaseUpdates(true);

    const rcCheck = updater.checkForUpdatesNow(false, "automatic");
    await flushPromises();

    // Opt back out to stable while the RC discovery fetch above is still
    // pending, then request a fresh check - it must be queued behind the
    // stale RC check rather than dropped.
    await updater.setAllowPrereleaseUpdates(false);
    void updater.checkForUpdatesNow(false, "manual");

    const release = discoveryControl.resolve;
    if (release === null) {
      throw new Error("Expected the RC discovery fetch to be pending");
    }
    release(
      new Response(
        JSON.stringify([macReleaseFixture("desktop-v1.9.0-rc.9", true)]),
        { status: 200 },
      ),
    );
    await rcCheck;
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(JSON.stringify(autoUpdater.setFeedURL.mock.calls)).not.toContain(
      "desktop-v1.9.0-rc.9",
    );
    expect(autoUpdater.setFeedURL.mock.calls.at(-1)?.[0]).toMatchObject({
      provider: "github",
      owner: "traycerai",
      repo: "traycer",
    });
    expect(
      snapshots.some(
        (snapshot) =>
          snapshot.status === "available" &&
          snapshot.latestVersion === "1.9.0-rc.9",
      ),
    ).toBe(false);
    expect(allowPrereleaseAtCheckTime).toContain(false);
    expect(updater.getAppUpdateSnapshot().status).toBe("up-to-date");
  });

  it("resets to idle and refuses a download when opting out while an update is available", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter([macReleaseFixture("desktop-v1.6.0-rc.1", true)], {
        "desktop-v1.6.0-rc.1": manifestYamlForTag(
          "desktop-v1.6.0-rc.1",
          macZipAssetName("desktop-v1.6.0-rc.1"),
        ),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "1.6.0-rc.1" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    await updater.setAllowPrereleaseUpdates(false);

    expect(updater.getAppUpdateSnapshot().status).toBe("idle");
    updater.startUpdateDownload();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("ignores an update-available event whose check generation was superseded", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const discoveryControl: { resolve: ((response: Response) => void) | null } =
      {
        resolve: null,
      };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/desktop/rc/index.json")) {
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        }
        return new Promise<Response>((resolve) => {
          discoveryControl.resolve = resolve;
        });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);
    const rcCheck = updater.checkForUpdatesNow(false, "automatic");
    await flushPromises();

    // Bumps channelGeneration, superseding the in-flight RC check.
    await updater.setAllowPrereleaseUpdates(false);
    autoUpdater.emit("update-available", { version: "9.9.9-rc.1" });

    expect(updater.getAppUpdateSnapshot().status).not.toBe("available");

    const release = discoveryControl.resolve;
    if (release === null) {
      throw new Error("Expected the RC discovery fetch to be pending");
    }
    release(new Response(JSON.stringify([]), { status: 200 }));
    await rcCheck;
  });

  it("refuses a channel change while a download is in progress, leaving the RC channel and download intact", async () => {
    const { autoUpdater, preferences, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter([macReleaseFixture("desktop-v1.6.0-rc.1", true)], {
        "desktop-v1.6.0-rc.1": manifestYamlForTag(
          "desktop-v1.6.0-rc.1",
          macZipAssetName("desktop-v1.6.0-rc.1"),
        ),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "1.6.0-rc.1" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.checkForUpdatesNow(false, "manual");
    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");
    autoUpdater.setFeedURL.mockClear();

    const change = await updater.setAllowPrereleaseUpdates(false);

    // Rejected before persistence: channel unchanged, download untouched, and
    // the stable feed is never configured (so no stale RC artifact can strand).
    // The refusal is reported explicitly so the IPC layer raises it as an
    // error instead of reading an unchanged snapshot as success.
    expect(change.outcome).toBe("refused-update-pending");
    expect(change.snapshot.allowPrerelease).toBe(true);
    expect(preferences.allowPrerelease).toBe(true);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("fails closed on the stable channel when the private repo coordinate is malformed (no network, no public fallback)", async () => {
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO = "not-a-coordinate";
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN = "test-token";
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response("[]", { status: 200 })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    // Stable channel (allowPrerelease defaults off) - no opt-in.
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot().status).toBe("error");
    // Neither the stable electron-updater check nor RC discovery runs, and no
    // packaged/public feed is configured as a fallback.
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("skips a newer macOS release shipping only the install-only DMG and falls back to an older updatable release", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macDmgOnlyReleaseFixture("desktop-v1.7.0-rc.1", true),
          macReleaseFixture("desktop-v1.6.0-rc.1", true),
        ],
        {
          // The DMG-only release fails the cheap platform gate (no `.zip`
          // asset) before any manifest fetch, so it deliberately gets no
          // manifest entry here.
          "desktop-v1.6.0-rc.1": manifestYamlForTag(
            "desktop-v1.6.0-rc.1",
            macZipAssetName("desktop-v1.6.0-rc.1"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.6.0-rc.1/",
    );
  });

  it("keeps a channel switch refused after an install attempt on a staged artifact errors (finding 2)", async () => {
    const { autoUpdater, preferences, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter([macReleaseFixture("desktop-v1.6.0-rc.1", true)], {
        "desktop-v1.6.0-rc.1": manifestYamlForTag(
          "desktop-v1.6.0-rc.1",
          macZipAssetName("desktop-v1.6.0-rc.1"),
        ),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "1.6.0-rc.1" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.checkForUpdatesNow(false, "manual");
    updater.startUpdateDownload();
    autoUpdater.emit("update-downloaded", { version: "1.6.0-rc.1" });
    expect(updater.getAppUpdateSnapshot().status).toBe("ready");

    updater.installDownloadedUpdate();
    // The install attempt fails (e.g. macOS read-only volume) - the artifact
    // stays staged on disk even though status drops to "error".
    autoUpdater.emit(
      "error",
      new Error("Cannot update while running on a read-only volume."),
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("error");
    autoUpdater.setFeedURL.mockClear();

    const change = await updater.setAllowPrereleaseUpdates(false);

    // Still refused: the blocker is the staged artifact, not the "ready"
    // status, so an install error must not reopen the channel-switch gap.
    expect(change.outcome).toBe("refused-update-pending");
    expect(change.snapshot.allowPrerelease).toBe(true);
    expect(preferences.allowPrerelease).toBe(true);
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("falls back to an older RC release when the newest RC's channel manifest is broken (finding 4)", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macReleaseFixture("desktop-v1.6.0-rc.2", true),
          macReleaseFixture("desktop-v1.6.0-rc.1", true),
        ],
        {
          // Unparseable YAML - the newest RC's manifest is broken.
          "desktop-v1.6.0-rc.2": "version: 1.6.0-rc.2\nfiles: [1, 2",
          "desktop-v1.6.0-rc.1": manifestYamlForTag(
            "desktop-v1.6.0-rc.1",
            macZipAssetName("desktop-v1.6.0-rc.1"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.6.0-rc.1/",
    );
  });

  it("falls back to an older release when the newest release's manifest version disagrees with its tag (finding 4)", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macReleaseFixture("desktop-v1.8.0-rc.1", true),
          macReleaseFixture("desktop-v1.7.0-rc.1", true),
        ],
        {
          // Publishing error: the manifest names a different version than
          // the release tag it was fetched from.
          "desktop-v1.8.0-rc.1": manifestYamlForTag(
            "desktop-v1.8.0-rc.2",
            macZipAssetName("desktop-v1.8.0-rc.1"),
          ),
          "desktop-v1.7.0-rc.1": manifestYamlForTag(
            "desktop-v1.7.0-rc.1",
            macZipAssetName("desktop-v1.7.0-rc.1"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.7.0-rc.1/",
    );
  });
  it("never selects a tag with a leading-zero identifier, falling back to a strict-SemVer release", async () => {
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          // Malformed strict SemVer (leading-zero rc identifier) - never a
          // candidate, even though it is the highest-looking tag.
          macReleaseFixture("desktop-v2.0.0-rc.01", true),
          macReleaseFixture("desktop-v1.9.0-rc.1", true),
        ],
        {
          "desktop-v1.9.0-rc.1": manifestYamlForTag(
            "desktop-v1.9.0-rc.1",
            macZipAssetName("desktop-v1.9.0-rc.1"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.9.0-rc.1/",
    );
  });

  it("does not let a stale RC check's discovery error overwrite the current (stable) channel's snapshot (finding 8)", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const discoveryControl: { reject: ((err: unknown) => void) | null } = {
      reject: null,
    };
    let listingCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown) => {
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          listingCalls += 1;
          if (listingCalls > 1) {
            return Promise.resolve(
              new Response(JSON.stringify([]), { status: 200 }),
            );
          }
          return new Promise<Response>((_resolve, reject) => {
            discoveryControl.reject = reject;
          });
        }
        const tag = url.pathname.includes("desktop-v1.9.0-rc.9")
          ? "desktop-v1.9.0-rc.9"
          : "desktop-v1.4.0";
        const raw = manifestYamlForTag(tag, macZipAssetName(tag));
        lastChannelManifest = {
          raw,
          url: url.href,
          channelFile: platformChannelFile(),
        };
        return Promise.resolve(new Response(raw, { status: 200 }));
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-not-available", { version: "1.4.0" });
      return Promise.resolve(fakeUpdateNotAvailableResult());
    });
    const snapshots: DesktopAppUpdateSnapshot[] = [];
    await updater.installAutoUpdater(true, makeDeps(true));
    updater.onAppUpdateChange((snapshot) => snapshots.push(snapshot));
    await updater.setAllowPrereleaseUpdates(true);

    const rcCheck = updater.checkForUpdatesNow(false, "automatic");
    await flushPromises();

    // Opt back out to stable while the RC discovery fetch is still pending
    // (bumps channelGeneration), then queue a fresh check for the new
    // channel.
    await updater.setAllowPrereleaseUpdates(false);
    void updater.checkForUpdatesNow(false, "manual");

    const rejectDiscovery = discoveryControl.reject;
    if (rejectDiscovery === null) {
      throw new Error("Expected the RC discovery fetch to be pending");
    }
    rejectDiscovery(new Error("network blip during stale RC discovery"));
    await rcCheck;
    await flushPromises();
    await flushPromises();
    await flushPromises();

    // The stale RC check's discovery failure belongs to a superseded
    // channel and must never surface as an error - the queued check for the
    // current (stable) channel owns the outcome.
    expect(snapshots.some((snapshot) => snapshot.status === "error")).toBe(
      false,
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("up-to-date");
  });
});

describe("architecture-specific channel manifest selection", () => {
  it("selects the arm64 channel manifest over an x64-only release on Linux arm64 (finding 4)", async () => {
    setPlatform("linux");
    process.env.TEST_UPDATER_ARCH = "arm64";
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    const x64Only = linuxReleaseFixture(
      "desktop-v1.9.0-rc.2",
      true,
      "latest-linux.yml",
      "traycer-1.9.0-rc.2-x86_64.appimage",
    );
    const arm64 = linuxReleaseFixture(
      "desktop-v1.9.0-rc.1",
      true,
      "latest-linux-arm64.yml",
      "traycer-1.9.0-rc.1-arm64.appimage",
    );
    vi.stubGlobal(
      "fetch",
      fetchRouter([x64Only, arm64], {
        // The newer x64-only release fails the cheap platform gate (no
        // `latest-linux-arm64.yml` manifest asset), so it deliberately gets
        // no manifest entry here.
        "desktop-v1.9.0-rc.1": [
          "version: 1.9.0-rc.1",
          "files:",
          "  - url: traycer-1.9.0-rc.1-arm64.appimage",
          "    sha512: aGVsbG8=",
          "    size: 1024",
          "path: traycer-1.9.0-rc.1-arm64.appimage",
          "sha512: aGVsbG8=",
          "releaseDate: '2026-01-01T00:00:00.000Z'",
        ].join("\n"),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.9.0-rc.1/",
    );
  });

  it("skips an arm64-only newest release on an x64 Mac and falls back to an older applicable release (finding 4)", async () => {
    setPlatform("darwin");
    process.env.TEST_UPDATER_ARCH = "x64";
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macArm64OnlyReleaseFixture("desktop-v1.9.0-rc.2", true),
          macReleaseFixture("desktop-v1.9.0-rc.1", true),
        ],
        {
          "desktop-v1.9.0-rc.2": manifestYamlForTag(
            "desktop-v1.9.0-rc.2",
            macArm64ZipAssetName("desktop-v1.9.0-rc.2"),
          ),
          "desktop-v1.9.0-rc.1": manifestYamlForTag(
            "desktop-v1.9.0-rc.1",
            macZipAssetName("desktop-v1.9.0-rc.1"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    // MacUpdater would drop the arm64 ZIP on an x64 Mac and throw
    // ZIP_FILE_NOT_FOUND, so discovery rejects the newest and falls back.
    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.9.0-rc.1/",
    );
  });

  it("selects an arm64-only newest release on an arm64 Mac (finding 4)", async () => {
    setPlatform("darwin");
    process.env.TEST_UPDATER_ARCH = "arm64";
    const { autoUpdater, updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macArm64OnlyReleaseFixture("desktop-v1.9.0-rc.2", true),
          macReleaseFixture("desktop-v1.9.0-rc.1", true),
        ],
        {
          "desktop-v1.9.0-rc.2": manifestYamlForTag(
            "desktop-v1.9.0-rc.2",
            macArm64ZipAssetName("desktop-v1.9.0-rc.2"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    expectPublicFeedUrl(
      autoUpdater,
      "https://github.com/traycerai/traycer/releases/download/desktop-v1.9.0-rc.2/",
    );
  });
});

describe("channel-change queue ordering", () => {
  it("serializes concurrent channel changes so the last-admitted request wins, without interleaving idempotence checks", async () => {
    const persistControl: PersistPrereleaseControl = { calls: [], gate: null };
    const gateControl: { release: (() => void) | null } = { release: null };
    persistControl.gate = new Promise<void>((resolve) => {
      gateControl.release = resolve;
    });
    const { autoUpdater, preferences, updater } =
      await loadUpdaterWithPersistControl(NOT_LINUX_GUIDANCE, persistControl);
    await updater.installAutoUpdater(true, makeDeps(true));

    // Fire both calls without awaiting between them - both are admitted onto
    // the serialized queue before either persist resolves.
    const a = updater.setAllowPrereleaseUpdates(true);
    const b = updater.setAllowPrereleaseUpdates(false);

    await flushPromises();
    await flushPromises();
    await flushPromises();
    // Only the first (admitted-first) request has reached persistence; the
    // second is queued behind it rather than racing its own idempotence
    // check against a stale pre-persist value.
    expect(persistControl.calls).toEqual([true]);

    const release = gateControl.release;
    if (release === null) {
      throw new Error("Expected the persist gate to be pending");
    }
    release();

    const [ra, rb] = await Promise.all([a, b]);

    // Admission order equals call order, and the last-admitted request
    // (false) is the final live state - it correctly saw the (now
    // persisted) `true` and proceeded to change rather than reading a stale
    // value and returning "unchanged".
    expect(persistControl.calls).toEqual([true, false]);
    expect(ra.outcome).toBe("changed");
    expect(rb.outcome).toBe("changed");
    expect(preferences.allowPrerelease).toBe(false);
    expect(autoUpdater.allowPrerelease).toBe(false);
    expect(autoUpdater.setFeedURL.mock.calls.at(-1)?.[0]).toMatchObject({
      provider: "github",
      owner: "traycerai",
      repo: "traycer",
    });
    expect(updater.getAppUpdateSnapshot().status).not.toBe("downloading");

    // No stranded state: a subsequent download with no candidate is a no-op.
    const downloadSnapshot = updater.startUpdateDownload();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
    expect(downloadSnapshot.status).not.toBe("downloading");
  });
});

describe("Linux deb/rpm silent-install gating", () => {
  const originalArgv = process.argv;
  const launchArgs = [
    "--user-data-dir=custom profile",
    "--lang=de",
    "literal $HOME %h",
  ];
  afterEach(() => {
    process.argv = originalArgv;
    vi.unstubAllEnvs();
  });

  async function readyPackage(type: "deb" | "rpm", restricted: boolean) {
    setPlatform("linux");
    process.argv = [process.execPath, ...launchArgs];
    const execFileSync =
      vi.fn<
        (file: string, args: string[], options: { stdio: string }) => void
      >();
    const unref = vi.fn();
    const spawn = vi.fn(() => ({ unref, once: vi.fn(), pid: 123 }));
    vi.doMock("node:child_process", async (original) => ({
      ...(await original<typeof import("node:child_process")>()),
      execFileSync,
      spawn,
    }));
    noNewPrivileges = restricted;
    const loaded = await loadUpdater({
      packageType: type,
      silentInstallSupported: true,
      isEscalationError: false,
    });
    const { app } = await import("electron");
    loaded.autoUpdater.checkForUpdates.mockImplementation(() => {
      loaded.autoUpdater.emit("update-available", { version: "2.0.1" });
      return Promise.resolve(null);
    });
    await loaded.updater.installAutoUpdater(true, makeDeps(true));
    await loaded.updater.checkForUpdatesNow(false, "automatic");
    const file = `/home/user/Cache $HOME/Traycer's update.${type}`;
    loaded.autoUpdater.emit("update-downloaded", {
      version: "2.0.1",
      downloadedFile: file,
    });
    expect(loaded.updater.getAppUpdateSnapshot().status).toBe("ready");
    return { ...loaded, app, execFileSync, spawn, unref, file };
  }

  it.each(["deb", "rpm"] as const)(
    "restarts a successful %s after releasing the single-instance lock",
    async (type) => {
      const { updater, autoUpdater, nativeAutoUpdater, app, spawn, unref } =
        await readyPackage(type, false);
      updater.installDownloadedUpdate();
      expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
      expect(autoUpdater.autoRunAppAfterInstall).toBe(false);
      nativeAutoUpdater.emit("before-quit-for-update");
      expect(spawn).not.toHaveBeenCalled();
      app.emit("quit");
      expect(app.releaseSingleInstanceLock).toHaveBeenCalledBefore(spawn);
      expect(spawn).toHaveBeenCalledWith(process.execPath, launchArgs, {
        detached: true,
        stdio: "ignore",
      });
      expect(unref).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["deb", "dpkg", "-i"],
    ["rpm", "rpm", "-U"],
  ] as const)(
    "hands a restricted %s to polkit once and reopens through the desktop session",
    async (type, manager, action) => {
      vi.stubEnv(
        "XDG_CONFIG_HOME",
        type === "deb" ? "/tmp/custom config" : undefined,
      );
      stubHome("/tmp/custom home", vi);
      const { updater, autoUpdater, app, execFileSync, spawn, file } =
        await readyPackage(type, true);
      updater.installDownloadedUpdate();
      updater.installDownloadedUpdate();
      expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
      expect(execFileSync).toHaveBeenCalledExactlyOnceWith(
        "/usr/bin/systemd-run",
        [
          "--user",
          "--quiet",
          "--collect",
          "--service-type=exec",
          "--expand-environment=no",
          "--wait",
          "--",
          "/usr/bin/pkexec",
          "--disable-internal-agent",
          `/usr/bin/${manager}`,
          action,
          file,
        ],
        { stdio: "ignore" },
      );
      expect(app.quit).toHaveBeenCalledOnce();
      app.emit("quit");
      const restart = execFileSync.mock.lastCall?.[1];
      expect(restart?.slice(-launchArgs.length - 2)).toEqual([
        "--",
        process.execPath,
        ...launchArgs,
      ]);
      expect(execFileSync).toHaveBeenLastCalledWith(
        "/usr/bin/systemd-run",
        expect.arrayContaining([
          "--user",
          "--same-dir",
          "--expand-environment=no",
          "--setenv=HOME",
          type === "deb"
            ? "--setenv=XDG_CONFIG_HOME"
            : "--property=UnsetEnvironment=XDG_CONFIG_HOME",
        ]),
        { stdio: "ignore" },
      );
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it("asks the user to reopen if the session fails to start the installed app", async () => {
    const { updater, app, execFileSync } = await readyPackage("rpm", true);
    const { dialog } = await import("electron");
    updater.installDownloadedUpdate();
    execFileSync.mockImplementation(() => {
      throw new Error("Service unavailable");
    });
    app.emit("quit");
    expect(dialog.showErrorBox).toHaveBeenCalledWith(
      "Traycer updated",
      expect.stringContaining("Open Traycer again"),
    );
  });

  it.each([
    ["deb", { status: 126 }, "sudo dpkg -i"],
    ["rpm", { status: 127 }, "sudo rpm -U"],
    ["deb", { status: 1 }, "sudo dpkg -i"],
    ["rpm", { code: "ENOENT" }, "sudo rpm -U"],
  ] as const)(
    "keeps manual %s instructions if the restricted install fails (%j)",
    async (type, failure, command) => {
      const { updater, autoUpdater, app, execFileSync, spawn, file } =
        await readyPackage(type, true);
      execFileSync.mockImplementation(() => {
        throw Object.assign(new Error("install failed"), failure);
      });
      expect(updater.installDownloadedUpdate()).toMatchObject({
        status: "error",
        installInFlight: false,
        installGuidance: {
          command: `${command} "${file.replace("$HOME", "\\$HOME")}"`,
        },
        errorMessage: expect.stringContaining(
          "Quit and reopen Traycer, then update",
        ),
      });
      expect(app.quit).not.toHaveBeenCalled();
      expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
      app.emit("quit");
      expect(execFileSync).toHaveBeenCalledOnce();
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it("keeps autoInstallOnAppQuit enabled off Linux", async () => {
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
  });

  it("keeps autoInstallOnAppQuit enabled for a Linux AppImage build (no package-type)", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(autoUpdater.autoRunAppAfterInstall).toBe(true);
  });
  it("disables autoInstallOnAppQuit for a Linux deb build regardless of registration", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "deb",
      silentInstallSupported: true,
      isEscalationError: false,
    });

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it("disables autoInstallOnAppQuit for a Linux rpm build", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "rpm",
      silentInstallSupported: false,
      isEscalationError: false,
    });

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  });
  it("populates installGuidance on ready when silent install isn't supported", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "deb",
      silentInstallSupported: false,
      isEscalationError: false,
    });
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");

    autoUpdater.emit("update-downloaded", {
      version: "2.0.0",
      downloadedFile: "/home/user/.cache/updater/pending/traycer.deb",
    });

    const snapshot = updater.getAppUpdateSnapshot();
    expect(snapshot.status).toBe("ready");
    expect(snapshot.installGuidance).toMatchObject({
      command: 'sudo dpkg -i "/home/user/.cache/updater/pending/traycer.deb"',
    });
  });

  it("leaves installGuidance null on ready when silent install is supported", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "deb",
      silentInstallSupported: true,
      isEscalationError: false,
    });
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");

    autoUpdater.emit("update-downloaded", {
      version: "2.0.0",
      downloadedFile: "/home/user/.cache/updater/pending/traycer.deb",
    });

    expect(updater.getAppUpdateSnapshot().installGuidance).toBeNull();
  });

  it("falls back to guidance when a live install click hits an escalation failure", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "deb",
      silentInstallSupported: true,
      isEscalationError: true,
    });
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", {
      version: "2.0.0",
      downloadedFile: "/home/user/.cache/updater/pending/traycer.deb",
    });
    // Pre-flight said this should work (installGuidance is null here) - the
    // one-click path is offered, matching a normal desktop Linux session.
    expect(updater.getAppUpdateSnapshot().installGuidance).toBeNull();

    updater.installDownloadedUpdate();
    autoUpdater.emit("error", new Error("Command pkexec exited with code 127"));

    const snapshot = updater.getAppUpdateSnapshot();
    expect(snapshot.status).toBe("error");
    expect(snapshot.errorMessage).toBe(
      "Traycer couldn't finish installing the update automatically. Follow the instructions below to finish it manually.",
    );
    expect(snapshot.installGuidance).toMatchObject({
      command: 'sudo dpkg -i "/home/user/.cache/updater/pending/traycer.deb"',
    });
  });

  it("does not misclassify an unrelated install failure as an escalation failure", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "deb",
      silentInstallSupported: true,
      isEscalationError: false,
    });
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    autoUpdater.emit("update-downloaded", {
      version: "2.0.0",
      downloadedFile: "/home/user/.cache/updater/pending/traycer.deb",
    });

    updater.installDownloadedUpdate();
    autoUpdater.emit("error", new Error("ENOSPC: no space left on device"));

    const snapshot = updater.getAppUpdateSnapshot();
    expect(snapshot.installGuidance).toBeNull();
    expect(snapshot.errorMessage).toBe(
      "Traycer couldn't download and install the latest update. Please try again in a little while.",
    );
  });
});

describe("compat recovery: staged-artifact policy", () => {
  async function stageReadyBuild(
    updater: UpdaterModule,
    autoUpdater: FakeAutoUpdater,
  ): Promise<void> {
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", {
        version: "2.0.0",
        compatibilityEpoch: 1,
      });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    updater.startUpdateDownload();
    autoUpdater.emit("update-downloaded", {
      version: "2.0.0",
      compatibilityEpoch: 1,
    });
    expect(updater.getAppUpdateSnapshot().status).toBe("ready");
  }

  it("an idle updater on win32 does not disarm quit-install", async () => {
    // The dialog's common case: nothing is staged and nothing is downloading.
    // autoInstallOnAppQuit never comes back up within a process once lowered,
    // so disarming here would cost a later, perfectly good update its
    // quit-time install to defend against an artifact that does not exist.
    setPlatform("win32");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));
    expect(updater.getAppUpdateSnapshot().status).toBe("idle");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: false,
    });

    expect(plan.route).toBe("manual");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
  });

  it("disarms quit-install for an insufficient candidate that is only available", async () => {
    // The third of three quit-install outcomes on non-darwin, and the one with
    // no other coverage: nothing is staged yet, but a candidate IS held. The
    // artifact has not landed, so `updateArtifactStaged` is false and the
    // staged-discard branch does not run - only `holdsCandidate` reaches the
    // disarm. Deleting that branch keeps both neighbouring tests green.
    setPlatform("win32");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.emit("update-available", {
      version: "2.0.0",
      compatibilityEpoch: 1,
    });
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: false,
    });

    expect(plan.route).toBe("manual");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
    // The snapshot is NOT transitioned here - nothing was staged to discard.
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
  });

  it("discards an insufficient staged build on non-darwin: disarms quit-install and leaves ready", async () => {
    setPlatform("win32");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageReadyBuild(updater, autoUpdater);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: false,
    });

    expect(plan.route).toBe("manual");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
    expect(updater.getAppUpdateSnapshot().status).toBe("idle");
    expect(updater.getAppUpdateSnapshot().latestCompatibilityEpoch).toBeNull();
  });

  it("keeps the manual steps of a failed Linux install whose build clears the floor", async () => {
    setPlatform("linux");
    const { autoUpdater, updater } = await loadUpdater({
      packageType: "deb",
      silentInstallSupported: true,
      isEscalationError: true,
    });
    await stageReadyBuild(updater, autoUpdater);
    updater.installDownloadedUpdate();
    autoUpdater.emit("error", new Error("Command pkexec exited with code 127"));
    const failed = updater.getAppUpdateSnapshot();
    expect(failed.status).toBe("error");
    expect(failed.installGuidance).not.toBeNull();

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 1,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("update-available");
    expect(updater.getAppUpdateSnapshot()).toEqual(failed);
  });

  it("on darwin, an insufficient staged build routes restart-to-clear-staged and mutates nothing", async () => {
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageReadyBuild(updater, autoUpdater);
    const before = updater.getAppUpdateSnapshot();

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("restart-to-clear-staged");
    expect(plan.stagedVersion).toBe("2.0.0");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      latestVersion: before.latestVersion,
    });

    const change = await updater.setAllowPrereleaseUpdates(true);
    expect(change.outcome).toBe("refused-update-pending");
  });

  it("on non-darwin, discard-then-switch lets setAllowPrereleaseUpdates succeed", async () => {
    setPlatform("win32");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageReadyBuild(updater, autoUpdater);

    const change = await updater.setAllowPrereleaseUpdates(true);
    expect(change.outcome).toBe("changed");
    expect(updater.getAppUpdateSnapshot().status).toBe("idle");
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it.each(["darwin", "win32", "linux"] as const)(
    "refuses a channel change while downloading on %s",
    async (platform) => {
      setPlatform(platform);
      const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
      autoUpdater.checkForUpdates.mockImplementation(() => {
        autoUpdater.emit("update-available", { version: "2.0.0" });
        return Promise.resolve(null);
      });
      await updater.installAutoUpdater(true, makeDeps(true));
      await updater.checkForUpdatesNow(false, "automatic");
      updater.startUpdateDownload();
      expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

      const change = await updater.setAllowPrereleaseUpdates(true);
      expect(change.outcome).toBe("refused-update-pending");
      expect(updater.getAppUpdateSnapshot().status).toBe("downloading");
    },
  );
});

describe("compat recovery: RC probe", () => {
  function stampedYaml(tag: string, epoch: number | null): string {
    const body = manifestYamlForTag(tag, macZipAssetName(tag));
    if (epoch === null) return body;
    return `${body}\ncompatibilityEpoch: ${epoch}\n`;
  }

  async function probe(
    updater: UpdaterModule,
    autoUpdater: FakeAutoUpdater,
    releases: ReadonlyArray<{
      readonly tag: string;
      readonly prerelease: boolean;
      readonly epoch: number | null;
    }>,
  ): Promise<DesktopCompatRecoveryPlan> {
    const fixtures = releases.map((entry) =>
      macReleaseFixture(entry.tag, entry.prerelease),
    );
    const manifests: Record<string, string> = {};
    for (const entry of releases) {
      manifests[entry.tag] = stampedYaml(entry.tag, entry.epoch);
    }
    vi.stubGlobal("fetch", fetchRouter(fixtures, manifests));
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.setFeedURL.mockClear();
    const generationBefore = autoUpdater.setFeedURL.mock.calls.length;
    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });
    expect(autoUpdater.setFeedURL).toHaveBeenCalledTimes(generationBefore);
    return plan;
  }

  it("waits for an in-flight selected-feed check before offering RC", async () => {
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    let finishCheck = (): void => {
      throw new Error("check did not start");
    };
    autoUpdater.checkForUpdates.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          finishCheck = () => {
            autoUpdater.emit("update-available", {
              version: "2.0.0",
              compatibilityEpoch: 2,
            });
            resolve(null);
          };
        }),
    );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await updater.installAutoUpdater(true, makeDeps(true));

    const check = updater.checkForUpdatesNow(false, "automatic");
    await flushPromises();
    const recovery = updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalled();

    finishCheck();
    await check;
    await expect(recovery).resolves.toMatchObject({
      route: "update-available",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns manual when the probe's network wait exceeds its deadline", async () => {
    // A stalled request never rejects, so without a wall-clock ceiling the
    // `manual` fallback is unreachable and the blocking dialog sits on a
    // spinner forever - the one outcome every arm of this surface avoids.
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.setFeedURL.mockClear();
    let recoverySignal: AbortSignal | undefined;
    // Never settles on its own. It rejects only when the recovery deadline
    // aborts it, proving the fallback does not leave a live request behind.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: string | URL | Request, init: RequestInit | undefined) =>
          new Promise((_resolve, reject) => {
            recoverySignal = init?.signal ?? undefined;
            recoverySignal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      ),
    );

    vi.useFakeTimers();
    try {
      const pending = updater.resolveCompatRecovery({
        minimumEpoch: 2,
        hostAllowsRcRecovery: true,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      const plan = await pending;
      expect(plan.route).toBe("manual");
      expect(plan.rcCandidateVersion).toBeNull();
      expect(recoverySignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    // Still read-only on the timeout path.
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("skips an RC that clears the floor but is not newer than the running build", async () => {
    // The running build is `1.0.0` (see `STABLE_APP_VERSION`). A sufficient
    // RC that is OLDER by SemVer is a real shape - a release line predating an
    // epoch backport produces one - and this updater never sets
    // `allowDowngrade`, so electron-updater would report it as not available
    // AFTER the user had already consented to the RC channel. Offering it is
    // therefore a promise that cannot be kept.
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const plan = await probe(updater, autoUpdater, [
      { tag: "desktop-v1.0.0-rc.1", prerelease: true, epoch: 2 },
    ]);
    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
  });

  it("does not offer the RC hop while a download is in flight", async () => {
    // `performChannelChange` refuses unconditionally while a transfer is
    // active - no CancellationToken is plumbed - so an `enable-rc` button here
    // could only ever return `refused-update-pending`, which the dialog shows
    // as nothing happening at all.
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      fetchRouter([macReleaseFixture("desktop-v2.0.0-rc.1", true)], {
        "desktop-v2.0.0-rc.1": stampedYaml("desktop-v2.0.0-rc.1", 2),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    autoUpdater.emit("update-available", {
      version: "1.5.0",
      compatibilityEpoch: 1,
    });
    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("manual");
  });

  it("short-circuits on the PERSISTED channel, not the snapshot's copy", async () => {
    // `currentSnapshot.allowPrerelease` can lag `prereleaseUpdatesEnabled()` -
    // `getAppUpdateSnapshot` reconciles them on every read for that reason.
    // Reading the unreconciled field would let the probe run against the feed
    // the user is ALREADY on and offer an opt-in they already have, whose
    // `setAllowPrereleaseUpdates(true)` then answers `unchanged`.
    const persistControl: PersistPrereleaseControl = { calls: [], gate: null };
    const gateControl: { release: (() => void) | null } = { release: null };
    persistControl.gate = new Promise<void>((resolve) => {
      gateControl.release = resolve;
    });
    const { autoUpdater, preferences, updater } =
      await loadUpdaterWithPersistControl(NOT_LINUX_GUIDANCE, persistControl);
    vi.stubGlobal(
      "fetch",
      fetchRouter([macReleaseFixture("desktop-v2.0.0-rc.1", true)], {
        "desktop-v2.0.0-rc.1": stampedYaml("desktop-v2.0.0-rc.1", 2),
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    const pendingChannelChange = updater.setAllowPrereleaseUpdates(true);
    await vi.waitFor(() => expect(persistControl.calls).toEqual([true]));
    // Persistence is already externally observable while performChannelChange
    // is still gated before its snapshot update: the exact split state this
    // test exists to exercise.
    preferences.allowPrerelease = true;

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("manual");
    const release = gateControl.release;
    if (release === null)
      throw new Error("Expected the persist gate to be pending");
    release();
    await pendingChannelChange;
  });

  it("a held sufficient candidate is update-available, even when the host is on RC", async () => {
    // The shorter path: no channel change, and the probe must not run. A
    // sufficient RC in the listing would otherwise become enable-rc.
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const fetchMock = fetchRouter(
      [macReleaseFixture("desktop-v1.2.0-rc.1", true)],
      {
        "desktop-v1.2.0-rc.1": stampedYaml("desktop-v1.2.0-rc.1", 2),
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", {
        version: "1.2.0",
        compatibilityEpoch: 2,
      });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    fetchMock.mockClear();

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });
    expect(plan.route).toBe("update-available");
    expect(plan.rcCandidateVersion).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never calls setFeedURL and never bumps channelGeneration", async () => {
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const plan = await probe(updater, autoUpdater, [
      { tag: "desktop-v1.2.0-rc.1", prerelease: true, epoch: 2 },
    ]);
    expect(plan.route).toBe("enable-rc");
    expect(plan.rcCandidateVersion).toBe("1.2.0-rc.1");
    expect(updater.getAppUpdateSnapshot().allowPrerelease).toBe(false);
  });

  it("does not offer an RC channel switch when the post-opt-in selector chooses stable", async () => {
    // projectDesktopRelease accepts stable and RC alike. The probe must inspect
    // the same first usable candidate as the shipping selector, then refuse to
    // describe a stable build as the result of "Enable RC updates".
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const plan = await probe(updater, autoUpdater, [
      { tag: "desktop-v1.3.0", prerelease: false, epoch: 2 },
      { tag: "desktop-v1.2.0-rc.1", prerelease: true, epoch: 1 },
    ]);
    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
  });

  it("does not offer an older sufficient RC when the post-opt-in selector chooses a newer insufficient stable", async () => {
    // Enabling prereleases makes the shipping resolver sort stable and RC
    // desktop tags together. The first usable build is therefore the stable
    // one, even though its epoch does not clear the host floor. Skipping it in
    // the probe would promise the older RC while the updater installs (or
    // offers) a different build.
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const plan = await probe(updater, autoUpdater, [
      { tag: "desktop-v1.3.0", prerelease: false, epoch: 1 },
      { tag: "desktop-v1.2.0-rc.1", prerelease: true, epoch: 2 },
    ]);
    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
  });

  it("skips an unstamped RC candidate (never infers epoch 1)", async () => {
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const plan = await probe(updater, autoUpdater, [
      { tag: "desktop-v1.2.0-rc.1", prerelease: true, epoch: null },
    ]);
    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
  });

  it("stops at the 5-manifest budget, even if a later RC would clear the floor", async () => {
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const releases = [1, 2, 3, 4, 5, 6].map((n) => ({
      tag: `desktop-v1.2.0-rc.${n}`,
      prerelease: true,
      // Newest five (rc.6 … rc.2) are unstamped; the sixth is the sufficient
      // one. Newest-first means the budget truncates before it is fetched.
      epoch: n === 1 ? 2 : null,
    }));
    const plan = await probe(updater, autoUpdater, releases);
    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
  });

  it("already following RC has no second line: insufficient feed → manual, probe not started", async () => {
    // A sufficient RC exists in the listing. If the already-on-RC short-circuit
    // were dropped, this would become enable-rc — opting into a channel the
    // user is already on, to reach a build their feed already could not.
    setPlatform("darwin");
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const fetchMock = fetchRouter(
      [macReleaseFixture("desktop-v1.2.0-rc.1", true)],
      {
        "desktop-v1.2.0-rc.1": stampedYaml("desktop-v1.2.0-rc.1", 2),
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);
    fetchMock.mockClear();

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });
    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a probe failure is not a verdict about RC: route manual, do not throw", async () => {
    setPlatform("darwin");
    const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("GitHub unreachable"))),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await expect(
      updater.resolveCompatRecovery({
        minimumEpoch: 2,
        hostAllowsRcRecovery: true,
      }),
    ).resolves.toEqual({
      route: "manual",
      rcCandidateVersion: null,
      stagedVersion: null,
    });
  });

  it("in-flight probes for the same floor share one GitHub walk", async () => {
    setPlatform("darwin");
    const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const listingWaits: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn((input: unknown) => {
      const url = new URL(String(input));
      if (url.searchParams.has("per_page")) {
        return new Promise<Response>((resolve) => {
          listingWaits.push(resolve);
        });
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    await updater.installAutoUpdater(true, makeDeps(true));

    const first = updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });
    const second = updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });
    await flushPromises();
    expect(listingWaits).toHaveLength(1);

    listingWaits[0]?.(new Response(JSON.stringify([]), { status: 200 }));
    const [a, b] = await Promise.all([first, second]);
    expect(a.route).toBe("manual");
    expect(b.route).toBe("manual");
  });
});

/**
 * The three-mode channel model, exercised through the real selector.
 *
 * The mode derivation, the release-line vocabulary, and the
 * persist-vs-transition split are table-tested as pure functions in
 * `update-channel-mode.test.ts`; what these tests own is the wiring - that the
 * derived mode actually reaches `allowPrerelease`, the namespaced selector, the
 * channel-change choreography, and the recovery dialog.
 */
describe("implicit RC-line following", () => {
  // Every release below carries the mac manifest + ZIP, so the only thing that
  // decides selection is the channel mode's candidate filter.
  function stubReleases(tags: readonly string[]): void {
    const fixtures = tags.map((tag) =>
      macReleaseFixture(tag, tag.includes("-rc.")),
    );
    const manifests: Record<string, string> = {};
    for (const tag of tags) {
      manifests[tag] = manifestYamlForTag(tag, macZipAssetName(tag));
    }
    vi.stubGlobal("fetch", fetchRouter(fixtures, manifests));
  }

  function selectedFeedUrl(autoUpdater: FakeAutoUpdater): string | null {
    const calls = autoUpdater.setFeedURL.mock.calls;
    const feed = calls.length === 0 ? null : calls[calls.length - 1][0];
    if (!isRecord(feed)) return null;
    if (typeof feed.url === "string") return feed.url;
    return isRecord(feed.origin) && typeof feed.origin.url === "string"
      ? feed.origin.url
      : null;
  }

  it("allows prereleases from the installed version alone, persisting nothing", async () => {
    const { autoUpdater, preferences, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );

    await updater.installAutoUpdater(true, makeDeps(true));

    expect(autoUpdater.allowPrerelease).toBe(true);
    // Implicit participation is derived, never written to disk: the next stable
    // install must return to stable-only with no preference to undo.
    expect(preferences.allowPrerelease).toBe(false);
    // The snapshot reports what a check EFFECTIVELY does, which is what every
    // consumer asks it. Explicit provenance would be a distinct field.
    expect(updater.getAppUpdateSnapshot().allowPrerelease).toBe(true);
  });

  it("selects a later RC on its own line and ignores a newer one on another", async () => {
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases([
      "desktop-v2.1.0-rc.1",
      "desktop-v2.0.0-rc.2",
      "desktop-v2.0.0-rc.1",
    ]);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(selectedFeedUrl(autoUpdater)).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v2.0.0-rc.2/",
    );
  });

  it("prefers the line's stable release over a later RC on the same line", async () => {
    // The termination guarantee: once `2.0.0` exists it outranks every
    // `2.0.0-rc.*`, so the follower lands on stable and the next launch is a
    // stable build in stable-only mode.
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases([
      "desktop-v2.1.0-rc.1",
      "desktop-v2.0.0-rc.3",
      "desktop-v2.0.0",
    ]);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(selectedFeedUrl(autoUpdater)).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v2.0.0/",
    );
  });

  it("falls back to the highest usable later RC when the line's stable is unusable", async () => {
    // "Prefer stable `X.Y.Z` IF USABLE, otherwise the highest later
    // `X.Y.Z-rc.M`". Stable is still evaluated first (newest-first ordering),
    // but a release whose manifest disagrees with its own tag is a publishing
    // error the validate-and-skip loop rejects - and the fallback must be the
    // NEWEST remaining same-line RC, not merely any of them.
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          macReleaseFixture("desktop-v2.0.0", false),
          macReleaseFixture("desktop-v2.0.0-rc.3", true),
          macReleaseFixture("desktop-v2.0.0-rc.2", true),
        ],
        {
          // Declares 2.0.1 under the desktop-v2.0.0 tag: rejected.
          "desktop-v2.0.0": manifestYamlForTag(
            "desktop-v2.0.1",
            macZipAssetName("desktop-v2.0.0"),
          ),
          "desktop-v2.0.0-rc.3": manifestYamlForTag(
            "desktop-v2.0.0-rc.3",
            macZipAssetName("desktop-v2.0.0-rc.3"),
          ),
          "desktop-v2.0.0-rc.2": manifestYamlForTag(
            "desktop-v2.0.0-rc.2",
            macZipAssetName("desktop-v2.0.0-rc.2"),
          ),
        },
      ),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(selectedFeedUrl(autoUpdater)).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v2.0.0-rc.3/",
    );
  });

  it("moves straight to the newest stable on any line, past its own line's stable", async () => {
    // The one-hop guarantee: an RC whose line's stable has already been
    // superseded takes the newest stable directly, rather than its own `2.0.0`
    // and then, relaunched as a stable build, `2.1.0`. The newer line's RC is
    // still not a candidate.
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases([
      "desktop-v2.1.0-rc.1",
      "desktop-v2.1.0",
      "desktop-v2.0.0",
      "desktop-v2.0.0-rc.2",
    ]);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(selectedFeedUrl(autoUpdater)).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v2.1.0/",
    );
  });

  it("reports up-to-date rather than taking another line's RC when nothing stable is newer", async () => {
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases(["desktop-v2.1.0-rc.1", "desktop-v1.9.0"]);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "up-to-date",
      latestVersion: RC_APP_VERSION,
      errorMessage: null,
    });
  });

  it("does not re-select the installed RC or an older one on its line", async () => {
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases(["desktop-v2.0.0-rc.1", "desktop-v2.0.0-rc.0"]);
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot().status).toBe("up-to-date");
  });

  it("keeps the explicit opt-in broad: an RC build that opts in may cross lines", async () => {
    const { autoUpdater, preferences, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases(["desktop-v2.1.0-rc.1", "desktop-v2.0.0-rc.2"]);
    await updater.installAutoUpdater(true, makeDeps(true));

    const change = await updater.setAllowPrereleaseUpdates(true);
    await updater.checkForUpdatesNow(false, "manual");

    // Implicit → explicit IS an effective mode change (the eligible candidate
    // set genuinely widens), so the full transition choreography runs.
    expect(change.outcome).toBe("changed");
    expect(preferences.allowPrerelease).toBe(true);
    expect(selectedFeedUrl(autoUpdater)).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v2.1.0-rc.1/",
    );
  });

  it("returns an RC build that opted out to its own line rather than to stable-only", async () => {
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    stubReleases(["desktop-v2.1.0-rc.1", "desktop-v2.0.0-rc.2"]);
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);

    const change = await updater.setAllowPrereleaseUpdates(false);
    await updater.checkForUpdatesNow(false, "manual");

    expect(change.outcome).toBe("changed");
    // Opting out of the broad preference does NOT put an RC build on the stable
    // feed - implicit following is derived from the installed version and
    // survives the opt-out.
    expect(autoUpdater.allowPrerelease).toBe(true);
    expect(selectedFeedUrl(autoUpdater)).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v2.0.0-rc.2/",
    );
  });

  it("restores stable-only behavior once the line's stable build is what is installed", async () => {
    // No preference was ever saved, so nothing has to be undone: installing
    // `2.0.0` is by itself the exit from implicit following.
    const { autoUpdater, preferences, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      "2.0.0",
    );
    const fetchMock = stableIndexFetchMock("2.0.0");
    vi.stubGlobal("fetch", fetchMock);
    autoUpdater.checkForUpdates.mockImplementation(() =>
      Promise.resolve(fakeUpdateNotAvailableResult()),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.allowPrerelease).toBe(false);
    expect(preferences.allowPrerelease).toBe(false);
    // Stable-only reads the stable index and never probes the RC index.
    expect(
      fetchMock.mock.calls.some(
        ([input]) =>
          new URL(String(input)).pathname === "/desktop/stable/index.json",
      ),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(
        ([input]) =>
          new URL(String(input)).pathname === "/desktop/rc/index.json",
      ),
    ).toBe(false);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it("leaves a non-canonical prerelease build on the stable channel", async () => {
    const { autoUpdater, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      "2.0.0-beta.1",
    );
    const fetchMock = stableIndexFetchMock("2.0.0");
    vi.stubGlobal("fetch", fetchMock);
    autoUpdater.checkForUpdates.mockImplementation(() =>
      Promise.resolve(fakeUpdateNotAvailableResult()),
    );

    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(autoUpdater.allowPrerelease).toBe(false);
    expect(
      fetchMock.mock.calls.some(
        ([input]) =>
          new URL(String(input)).pathname === "/desktop/stable/index.json",
      ),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(
        ([input]) =>
          new URL(String(input)).pathname === "/desktop/rc/index.json",
      ),
    ).toBe(false);
  });

  it("never offers or persists enable-rc while following a line implicitly", async () => {
    // The dialog's offer would change no current discovery behavior AND would
    // write a broad prerelease preference the user never asked for - one that
    // outlives the RC install. A sufficient RC on another line is published
    // here precisely so a probe, if one ran, would have something to offer.
    const { autoUpdater, preferences, updater } = await loadUpdaterForVersion(
      NOT_LINUX_GUIDANCE,
      RC_APP_VERSION,
    );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await updater.installAutoUpdater(true, makeDeps(true));
    fetchMock.mockClear();
    autoUpdater.setFeedURL.mockClear();

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("manual");
    expect(plan.rcCandidateVersion).toBeNull();
    // Short-circuited before the probe: no listing walk, no manifest fetches.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(preferences.allowPrerelease).toBe(false);
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
  });

  it("never offers enable-rc to an explicit opt-in either", async () => {
    const { updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.setAllowPrereleaseUpdates(true);
    fetchMock.mockClear();

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("manual");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("staging updater release authentication and channel", () => {
  async function loadStagingUpdater(): Promise<LoadedUpdater> {
    return loadUpdaterWithControls(
      NOT_LINUX_GUIDANCE,
      { kind: "immediate" },
      null,
      STABLE_APP_VERSION,
      "staging",
      false,
    );
  }

  it("uses explicit-prerelease mode and treats a channel change as unchanged", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "staging-token";
    const { updater } = await loadStagingUpdater();
    await updater.installAutoUpdater(true, makeDeps(true));

    expect(updater.getAppUpdateSnapshot().allowPrerelease).toBe(true);
    await expect(
      updater.setAllowPrereleaseUpdates(false),
    ).resolves.toMatchObject({
      outcome: "unchanged",
    });
  });

  it("discovers a staging-tagged release through the staging selector", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "staging-token";
    const { autoUpdater, updater } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.1.gabcdef0";
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(tag, true)], {
        [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0-staging.1" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot().status).toBe("available");
    expect(autoUpdater.setFeedURL).toHaveBeenCalled();
    expect(JSON.stringify(autoUpdater.setFeedURL.mock.calls[0]?.[0])).toContain(
      "staging",
    );
  });

  it("points the download at the newest staging release listed since the offer", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "staging-token";
    const { autoUpdater, updater } = await loadStagingUpdater();
    const firstTag = "desktop-v2.0.0-staging.1.gabcdef0";
    const newestTag = "desktop-v2.0.0-staging.2.gabcdef1";
    const manifests = {
      [firstTag]: manifestYamlForTag(firstTag, macZipAssetName(firstTag)),
      [newestTag]: manifestYamlForTag(newestTag, macZipAssetName(newestTag)),
    };
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(firstTag, true)], manifests),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      const feed = JSON.stringify(
        autoUpdater.setFeedURL.mock.calls.at(-1)?.[0],
      );
      const version = feed.includes(newestTag)
        ? "2.0.0-staging.2.gabcdef1"
        : "2.0.0-staging.1.gabcdef0";
      autoUpdater.emit("update-available", { version });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().latestVersion).toBe(
      "2.0.0-staging.1.gabcdef0",
    );

    vi.stubGlobal(
      "fetch",
      fetchRouter(
        [
          stagingReleaseFixture(newestTag, true),
          stagingReleaseFixture(firstTag, true),
        ],
        manifests,
      ),
    );
    updater.startUpdateDownload();
    await untilDownloadStarts(autoUpdater);

    expect(autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(autoUpdater.setFeedURL.mock.calls.at(-1)?.[0]),
    ).toContain(newestTag);
    expect(updater.getAppUpdateSnapshot().latestVersion).toBe(
      "2.0.0-staging.2.gabcdef1",
    );
  });

  it("discards the token and reports unavailable without logging token bytes on a 401 check", async () => {
    const token = "staging-token-401";
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = token;
    const { updater, logger } = await loadStagingUpdater();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized", { status: 401 })),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "unavailable",
      errorMessage: "Updates are not available for this build.",
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(token);
  });

  it("discards the token and reports unavailable without logging token bytes on a 403 download", async () => {
    const token = "staging-token-403";
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = token;
    const { autoUpdater, updater, logger } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.2.gabcdef1";
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(tag, true)], {
        [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0-staging.2" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");
    autoUpdater.downloadUpdate.mockImplementation(() => {
      const error = new Error(`HttpError: 403 Forbidden ${token}`);
      autoUpdater.emit("error", error);
      return Promise.reject(error);
    });
    updater.startUpdateDownload();
    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("unavailable");
    });
    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Updates are not available for this build.",
    );

    // A second electron-updater failure can arrive after the first auth event
    // has already cleared the live token. Re-surface the same candidate without
    // another check so this specifically exercises the retained-token path.
    autoUpdater.emit("update-available", { version: "2.0.0-staging.2" });
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
    updater.startUpdateDownload();
    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("unavailable");
    });

    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(token);
  });

  // GitHub masks "credential cannot see this repository" as 404 rather than
  // 403 on the release-listing endpoint. `isStagingAuthFailure` only matches
  // 401/403, so before the repository-visibility probe this masked 404 raised
  // a generic discovery error that never discarded the rejected lease - every
  // later check in the process kept reusing it, even after the user
  // re-authenticated.
  it("treats a masked listing 404 as an authentication failure when the repository is also invisible, and discards the lease", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { updater, logger } = await loadStagingUpdater();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        calls.push(String(input));
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "unavailable",
      errorMessage: "Updates are not available for this build.",
    });
    // Both the listing walk AND the repository-visibility probe ran.
    expect(calls.filter((url) => url.includes("per_page"))).toHaveLength(1);
    expect(
      calls.filter((url) => url.endsWith("/repos/traycerai/traycer-internal")),
    ).toHaveLength(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("first-token");

    // The lease was discarded: a later check picks up a fresh env token
    // instead of replaying the rejected one.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      "token second-token",
    );
  });

  it("leaves the original discovery error and the lease alone when a masked listing 404 probes to a visible repository", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { updater } = await loadStagingUpdater();
    function fetchWithVisibleRepoProbe(): Mock {
      return vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          return new Response("Not Found", { status: 404 });
        }
        if (url.pathname.endsWith("/repos/traycerai/traycer-internal")) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      });
    }
    vi.stubGlobal("fetch", fetchWithVisibleRepoProbe());
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    // The repository IS visible, so the 404 belonged to the listing itself:
    // the original generic discovery error stands rather than being
    // reinterpreted as an authentication failure.
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't reach the update service right now. Please try again in a little while.",
    });

    // The lease was NOT discarded: changing the env token has no effect until
    // something actually rejects the current lease, so the next check still
    // authenticates with the original token.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          return new Response("Not Found", { status: 404 });
        }
        if (url.pathname.endsWith("/repos/traycerai/traycer-internal")) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      "token first-token",
    );
  });

  // The DOWNLOAD-path counterparts of the two masked-listing-404 tests above.
  // `ExactReleaseAssetProvider` hands its token straight to electron-updater's
  // downloader and never passes through `fetchStagingGitHubRelease`, so a
  // masked 404 surfacing from `downloadUpdate()` cannot resolve its own
  // ambiguity the way discovery does - `handleUpdaterError` routes it through
  // the same repository-visibility probe instead. Emit the error event so
  // handleUpdaterError runs just once per attempt.
  it("treats a masked download-time 404 as an authentication failure when the repository is invisible, and discards the lease", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { autoUpdater, updater, logger } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.1.gabcdef0";
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(tag, true)], {
        [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0-staging.1" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    // Discovery keeps answering from the fixture, since the download asks the
    // feed again before it fetches; only the repository-visibility probe is
    // hidden.
    const visibilityProbeCalls: string[] = [];
    const discoveryFetch = fetchRouter([stagingReleaseFixture(tag, true)], {
      [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        if (new URL(String(input)).pathname.endsWith(REPOSITORY_PROBE_PATH)) {
          visibilityProbeCalls.push(String(input));
          return new Response("Not Found", { status: 404 });
        }
        return discoveryFetch(input, init);
      }),
    );
    autoUpdater.downloadUpdate.mockRejectedValue(
      new Error("HttpError: 404 Not Found"),
    );
    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("unavailable");
    });
    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Updates are not available for this build.",
    );
    expect(visibilityProbeCalls).toHaveLength(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("first-token");

    // The lease was discarded: a later check picks up a fresh env token
    // instead of replaying the rejected one.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      "token second-token",
    );
  });

  it("leaves the original download error and the lease alone when a masked download-time 404 probes to a visible repository", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { autoUpdater, updater } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.1.gabcdef0";
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(tag, true)], {
        [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0-staging.1" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    const visibilityProbeCalls: string[] = [];
    const discoveryFetch = fetchRouter([stagingReleaseFixture(tag, true)], {
      [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        if (new URL(String(input)).pathname.endsWith(REPOSITORY_PROBE_PATH)) {
          visibilityProbeCalls.push(String(input));
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return discoveryFetch(input, init);
      }),
    );
    autoUpdater.downloadUpdate.mockRejectedValue(
      new Error("HttpError: 404 Not Found"),
    );
    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("error");
    });
    // The repository IS visible, so the 404 belonged to the download itself:
    // the original generic error stands rather than being reinterpreted as
    // an authentication failure.
    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Traycer couldn't reach the update service right now. Please try again in a little while.",
    );
    expect(visibilityProbeCalls).toHaveLength(1);

    // The lease was NOT discarded (both halves): changing the env token has
    // no effect until something actually rejects the current lease, so the
    // next check still authenticates with the original token rather than the
    // new one.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        const url = new URL(String(input));
        if (url.searchParams.has("per_page")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      "token first-token",
    );
  });

  it("does not probe repository visibility during download when no staging token is configured", async () => {
    const { autoUpdater, updater } = await loadStagingUpdater();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        calls.push(String(input));
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    // Surface a candidate without running a check, so the staging lease is
    // never resolved and `currentPrivateUpdateToken()` stays empty - the
    // guard this test exercises.
    autoUpdater.emit("update-available", { version: "2.0.0-staging.1" });
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    updater.startUpdateDownload();
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    autoUpdater.emit("error", new Error("HttpError: 404 Not Found"));

    expect(updater.getAppUpdateSnapshot().status).toBe("error");
    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Traycer couldn't reach the update service right now. Please try again in a little while.",
    );
    // No token means the masked-404 discriminator never runs - a good-faith
    // absent/public repository 404s the same way with or without one, so no
    // request is worth spending on it.
    expect(calls).toHaveLength(0);
  });

  // The CHANNEL-MANIFEST counterpart of the listing and download pairs above,
  // and the last of the three. `fetchStagingGitHubRelease` has exactly three
  // call sites; this was the only one whose masked 404 was not resolved, and
  // the only one that fails SILENTLY - it returns null, which discovery reads
  // as "unusable release, try the next". Access to the repository and access
  // to a private release asset are separate authorizations, so a credential
  // can pass `/releases` and be refused here.
  it("treats a masked manifest 404 as an authentication failure when the repository is invisible, instead of reporting up to date", async () => {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { updater, logger } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.1.gabcdef0";
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        calls.push(String(input));
        const url = new URL(String(input));
        // The listing SUCCEEDS - this is the case the listing probe cannot
        // see, because the credential still reads the repository index.
        if (url.searchParams.has("per_page")) {
          return new Response(
            JSON.stringify([stagingReleaseFixture(tag, true)]),
            {
              status: 200,
            },
          );
        }
        const exactRelease = exactTagReleaseResponse(url, tag);
        if (exactRelease !== null) return exactRelease;
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "unavailable",
      errorMessage: "Updates are not available for this build.",
    });
    expect(
      calls.filter((url) => url.endsWith("/repos/traycerai/traycer-internal")),
    ).toHaveLength(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("first-token");

    // The lease was discarded rather than kept behind a false "up to date".
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      "token second-token",
    );
  });

  it("leaves a masked manifest 404 as an unusable release when the repository is visible", async () => {
    // The negative control, and the reason the fix is a probe rather than
    // "treat manifest 404s as auth failures": an unpublished or half-uploaded
    // manifest 404s with a perfectly good credential, and that release must
    // stay merely unusable.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { updater } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.1.gabcdef0";
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input));
        requests.push(`${url.origin}${url.pathname}`);
        if (url.searchParams.has("per_page")) {
          return new Response(
            JSON.stringify([stagingReleaseFixture(tag, true)]),
            {
              status: 200,
            },
          );
        }
        const exactRelease = exactTagReleaseResponse(url, tag);
        if (exactRelease !== null) return exactRelease;
        if (url.pathname.endsWith("/repos/traycerai/traycer-internal")) {
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't reach the update service right now. Please try again in a little while.",
    });
    expect(
      requests.filter((url) =>
        url.endsWith("/repos/traycerai/traycer-internal"),
      ),
    ).toHaveLength(1);

    // And the lease survives: nothing rejected it.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      "token first-token",
    );
  });

  it("reports a CDN and exact-tag manifest 404 as a service error after an unreachable probe, preserving the token lease", async () => {
    await expectManifest404ProbeFailure(new TypeError("fetch failed"));
  });

  it("reports a CDN and exact-tag manifest 404 as a service error after a timed-out probe, preserving the token lease", async () => {
    const timeout = new Error("repository probe timed out");
    timeout.name = "TimeoutError";
    await expectManifest404ProbeFailure(timeout);
  });

  async function expectManifest404ProbeFailure(
    probeError: Error,
  ): Promise<void> {
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { updater } = await loadStagingUpdater();
    const trace: StagingFetchTraceEntry[] = [];
    vi.stubGlobal("fetch", stagingManifest404Fetch(probeError, trace));
    await updater.installAutoUpdater(true, makeDeps(true));

    await updater.checkForUpdatesNow(false, "manual");

    const failedCheck = updater.getAppUpdateSnapshot();
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    await updater.checkForUpdatesNow(false, "manual");

    const firstCheckTrace: StagingFetchTraceEntry[] = [
      {
        url: "https://releases.dev.traycer.ai/desktop/staging/index.json",
        authorization: null,
      },
      {
        url: "https://releases.dev.traycer.ai/desktop/2.0.0-staging.2.gabcdef1/latest-mac.yml",
        authorization: null,
      },
      {
        url: "https://api.github.com/repos/traycerai/traycer-internal/releases/tags/desktop-v2.0.0-staging.2.gabcdef1",
        authorization: "token first-token",
      },
      {
        url: "https://api.github.com/repos/traycerai/traycer-internal/releases/assets/desktop-v2.0.0-staging.2.gabcdef1-manifest",
        authorization: "token first-token",
      },
      {
        url: "https://api.github.com/repos/traycerai/traycer-internal",
        authorization: "token first-token",
      },
    ];
    expect(trace).toEqual([...firstCheckTrace, ...firstCheckTrace]);
    expect(failedCheck).toMatchObject({
      status: "error",
      errorMessage:
        "Traycer couldn't reach the update service right now. Please try again in a little while.",
    });
  }

  // GitHub answers 403 for BOTH "your token is no good" and "slow down", and
  // reading the second as the first discards a WORKING credential and puts a
  // re-authentication prompt in front of a user whose only problem was making
  // too many requests. The shared `fetchWithGitHubReleaseAuth` splits them on
  // `retry-after` / `x-ratelimit-remaining: 0`; errors raised by
  // electron-updater's own downloader never pass through it, but
  // `createHttpError` appends the serialized response headers to every message
  // unconditionally, so the same two signals survive as text.
  it.each([
    ['"retry-after": "60"', "a secondary limit"],
    ['"x-ratelimit-remaining": "0"', "a primary limit"],
  ])("keeps the lease when a 403 carries %s (%s)", async (header) => {
    const token = "staging-token-ratelimited";
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = token;
    const { autoUpdater, updater } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.3.gabcdef2";
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(tag, true)], {
        [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0-staging.3" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");

    autoUpdater.downloadUpdate.mockRejectedValue(
      new Error(`403 Forbidden\nHeaders: { ${header} }`),
    );
    updater.startUpdateDownload();

    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("error");
    });

    // A service failure, not a credential verdict.
    expect(updater.getAppUpdateSnapshot().status).toBe("error");
    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Traycer couldn't reach the update service right now. Please try again in a little while.",
    );

    // And the lease survives: changing the env token has no effect, because
    // nothing rejected the one already held.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
    const authorizations: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init: RequestInit | undefined) => {
        authorizations.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );
    await updater.checkForUpdatesNow(false, "manual");
    expect(authorizations.find((value) => value !== null)).toBe(
      `token ${token}`,
    );
  });

  it.each([
    ["a rate-limited 403", 403, { "x-ratelimit-remaining": "0" }],
    ["a 429", 429, {}],
  ])(
    "surfaces %s on the manifest fetch as a check failure, not up to date",
    async (_label, status, headers) => {
      // The listing SUCCEEDS and the manifest is then rate limited - the exact
      // window this covers. Every candidate's manifest returns "not ok", and
      // before the fix each became `null`, which discovery reads as "unusable
      // release". With one candidate that meant a confident UP TO DATE while
      // the real answer was "we could not ask".
      const token = "manifest-ratelimited-token";
      process.env.TRAYCER_STAGING_RELEASE_TOKEN = token;
      const { updater } = await loadStagingUpdater();
      const tag = "desktop-v2.0.0-staging.9.gabcdef9";
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: unknown) => {
          const url = new URL(String(input));
          if (url.searchParams.has("per_page")) {
            return new Response(
              JSON.stringify([stagingReleaseFixture(tag, true)]),
              { status: 200 },
            );
          }
          const exactRelease = exactTagReleaseResponse(url, tag);
          if (exactRelease !== null) return exactRelease;
          return new Response("rate limited", { status, headers });
        }),
      );
      await updater.installAutoUpdater(true, makeDeps(true));
      await updater.checkForUpdatesNow(false, "manual");

      // A service failure, not "unavailable" and not "up to date".
      expect(updater.getAppUpdateSnapshot().status).toBe("error");

      // And the lease survives: a rate limit says nothing about the token, so
      // changing the env value must have no effect on the next check.
      process.env.TRAYCER_STAGING_RELEASE_TOKEN = "second-token";
      const authorizations: Array<string | null> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: unknown, init: RequestInit | undefined) => {
          authorizations.push(new Headers(init?.headers).get("authorization"));
          return new Response(JSON.stringify([]), { status: 200 });
        }),
      );
      await updater.checkForUpdatesNow(false, "manual");
      expect(authorizations.find((value) => value !== null)).toBe(
        `token ${token}`,
      );
    },
  );

  it("still treats a 403 with no rate-limit headers as a credential verdict", async () => {
    // The negative control for the pair above. Without it the fix could have
    // been "never treat 403 as auth" and both rows would still be green.
    const token = "staging-token-forbidden";
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = token;
    const { autoUpdater, updater } = await loadStagingUpdater();
    const tag = "desktop-v2.0.0-staging.4.gabcdef3";
    vi.stubGlobal(
      "fetch",
      fetchRouter([stagingReleaseFixture(tag, true)], {
        [tag]: manifestYamlForTag(tag, macZipAssetName(tag)),
      }),
    );
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0-staging.4" });
      return Promise.resolve(fakeUpdateCheckResult());
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    autoUpdater.downloadUpdate.mockRejectedValue(
      new Error(
        '403 Forbidden\nHeaders: { "content-type": "application/json" }',
      ),
    );
    updater.startUpdateDownload();

    await vi.waitFor(() => {
      expect(updater.getAppUpdateSnapshot().status).toBe("unavailable");
    });

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "unavailable",
      errorMessage: "Updates are not available for this build.",
    });
  });

  it("releases the repository probe's body on the visible-repository arm", async () => {
    // The arm that returns without reading anything. This probe runs once per
    // failed update check in a process that lives for days, so an unread body
    // holds one undici connection per failure until the peer gives up.
    process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
    const { updater } = await loadStagingUpdater();
    //
    // Two of the three unread sites are exercised here: the listing walk, whose
    // every non-2xx arm throws or probes without reading, and the probe itself.
    // The third is the channel-manifest fetch, which takes the same helper at
    // the same position but needs a candidate to reach.
    const probes: Response[] = [];
    const listings: Response[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/repos/traycerai/traycer-internal")) {
          // A real body, so "was it released?" is a question with an answer.
          const probe = new Response(JSON.stringify({ private: true }), {
            status: 200,
          });
          probes.push(probe);
          return probe;
        }
        const listing = new Response("Not Found", { status: 404 });
        listings.push(listing);
        return listing;
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "manual");

    // The listing 404 sent exactly one probe, and it answered "visible".
    expect(probes).toHaveLength(1);
    expect(probes[0].bodyUsed).toBe(true);
    expect(listings).toHaveLength(2);
    expect(listings.every((response) => response.bodyUsed)).toBe(true);
  });

  // Origin checks own their awaited failures and suppress electron-updater's
  // paired error event. These cases cover the independent out-of-band event
  // path without making the event a second owner of a failed check.
  describe("out-of-band masked-404 settlement after a completed check", () => {
    const TAG = "desktop-v2.0.0-staging.1.gabcdef0";

    function deferredProbeFetch(): {
      readonly fetch: Mock;
      readonly probeResponse: () => Response | null;
      readonly probeStarted: Promise<void>;
      readonly releaseProbe: () => void;
    } {
      let release = (): void => {};
      let announceProbe = (): void => {};
      let visibilityProbeResponse: Response | null = null;
      const probeStarted = new Promise<void>((resolve) => {
        announceProbe = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const router = fetchRouter([stagingReleaseFixture(TAG, true)], {
        [TAG]: manifestYamlForTag(TAG, macZipAssetName(TAG)),
      });
      return {
        fetch: vi.fn(async (input: unknown, init: RequestInit | undefined) => {
          const url = new URL(String(input));
          if (url.pathname.endsWith("/repos/traycerai/traycer-internal")) {
            announceProbe();
            await gate;
            visibilityProbeResponse = new Response("Repository is visible", {
              status: 200,
            });
            return visibilityProbeResponse;
          }
          return router(input, init) as Promise<Response>;
        }),
        probeResponse: () => visibilityProbeResponse,
        probeStarted,
        releaseProbe: () => {
          release();
        },
      };
    }

    it("keeps a completed MANUAL check's failure when a later visible-repository 404 settles", async () => {
      process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
      const { autoUpdater, updater } = await loadStagingUpdater();
      const probe = deferredProbeFetch();
      vi.stubGlobal("fetch", probe.fetch);
      await updater.installAutoUpdater(true, makeDeps(true));
      autoUpdater.checkForUpdates.mockRejectedValue(
        new Error("HttpError: 503 Service Unavailable"),
      );

      const statuses: string[] = [];
      const unsubscribe = updater.onAppUpdateChange(
        (snapshot: { readonly status: string }) => {
          statuses.push(snapshot.status);
        },
      );
      await updater.checkForUpdatesNow(false, "manual");
      const afterCheck = [...statuses];
      expect(afterCheck.at(-1)).toBe("error");
      expect(statuses.filter((status) => status === "error")).toHaveLength(1);

      autoUpdater.emit("error", new Error("HttpError: 404 Not Found"));
      await probe.probeStarted;
      expect(updater.getAppUpdateSnapshot().status).toBe("error");
      probe.releaseProbe();
      await vi.waitFor(() =>
        expect(probe.probeResponse()?.bodyUsed).toBe(true),
      );
      unsubscribe();

      expect(statuses.slice(0, afterCheck.length)).toEqual(afterCheck);
      expect(statuses.filter((status) => status === "unavailable")).toEqual([]);
    });

    it("keeps an AUTOMATIC check silent when a later visible-repository 404 settles", async () => {
      process.env.TRAYCER_STAGING_RELEASE_TOKEN = "first-token";
      const { autoUpdater, updater } = await loadStagingUpdater();
      const probe = deferredProbeFetch();
      vi.stubGlobal("fetch", probe.fetch);
      await updater.installAutoUpdater(true, makeDeps(true));

      autoUpdater.checkForUpdates.mockRejectedValue(
        new Error("HttpError: 503 Service Unavailable"),
      );
      await updater.checkForUpdatesNow(false, "manual");
      expect(updater.getAppUpdateSnapshot()).toMatchObject({
        status: "error",
        lastCheckIntent: "manual",
      });

      const statuses: string[] = [];
      const unsubscribe = updater.onAppUpdateChange(
        (snapshot: { readonly status: string }) => {
          statuses.push(snapshot.status);
        },
      );
      await updater.checkForUpdatesNow(false, "automatic");
      const afterAutomaticFailure = [...statuses];
      expect(updater.getAppUpdateSnapshot()).toMatchObject({
        status: "error",
        lastCheckIntent: "manual",
      });

      autoUpdater.emit("error", new Error("HttpError: 404 Not Found"));
      await probe.probeStarted;
      expect(updater.getAppUpdateSnapshot().status).toBe("error");
      probe.releaseProbe();
      await vi.waitFor(() =>
        expect(probe.probeResponse()?.bodyUsed).toBe(true),
      );
      unsubscribe();

      expect(statuses.slice(0, afterAutomaticFailure.length)).toEqual(
        afterAutomaticFailure,
      );
      expect(statuses.filter((status) => status === "unavailable")).toEqual([]);
    });
  });
});

describe("masked 404 in release discovery: no probe without a token", () => {
  it("does not probe repository visibility when no token is configured", async () => {
    setPlatform("darwin");
    const { updater } =
      await loadUpdaterWithoutPrivateToken(NOT_LINUX_GUIDANCE);
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        calls.push(String(input));
        return new Response("Not Found", { status: 404 });
      }),
    );
    await updater.installAutoUpdater(true, makeDeps(true));

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: true,
    });

    expect(plan.route).toBe("manual");
    // The CDN index is tried first, then the GitHub listing. No token means
    // the masked-404 discriminator never runs, since a good-faith absent/public
    // repository 404s the same way with or without one.
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/desktop/rc/index.json");
    expect(calls[1]).toContain("per_page");
  });
});

// The MacUpdater bug this covers: electron-updater's wrapper fires its own
// `update-downloaded` the moment the ZIP is verified, but Squirrel.Mac (the
// NATIVE `electron.autoUpdater`) hasn't validated and staged the app yet -
// that happens afterward, asynchronously, via a native `update-downloaded` of
// its own. Treating the wrapper event alone as "ready" let a user click
// Restart before Squirrel finished, and a native preparation failure arrived
// as an `error` event that the old "already ready" guard silently discarded -
// so `quitAndInstall` then waited forever for a native completion that had
// already failed. Every test here forces `autoForwardNativeSuccess = false`
// to hold that gap open and drive `nativeAutoUpdater` by hand; every other
// test in this file leaves it at its default (`true`), which models native
// preparation succeeding immediately after the wrapper stages the ZIP.
describe("macOS native update preparation", () => {
  async function stageMacDownload(
    updater: UpdaterModule,
    autoUpdater: FakeAutoUpdater,
  ): Promise<void> {
    autoUpdater.autoForwardNativeSuccess = false;
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    updater.startUpdateDownload();
    await untilDownloadStarts(autoUpdater);
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
  }

  it("stays downloading at 100% once the wrapper stages the ZIP, before native preparation finishes", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);

    await stageMacDownload(updater, autoUpdater);

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "downloading",
      downloadProgress: 100,
    });
  });

  it("refuses to install while native preparation is still pending", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    updater.installDownloadedUpdate();

    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage: "No downloaded update is ready to install.",
    });
  });

  it("promotes the staged update to ready once native preparation actually finishes", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    nativeAutoUpdater.emit("update-downloaded");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      latestVersion: "2.0.0",
      downloadProgress: null,
    });
    updater.installDownloadedUpdate();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it("keeps the same native code in a different domain generic", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);

    nativeAutoUpdater.emit(
      "error",
      Object.assign(new Error("Erreur inconnue"), {
        domain: "NSCocoaErrorDomain",
        code: -60006,
      }),
    );

    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "Traycer ran into a problem while updating. Please try again in a little while.",
    );
  });

  it("explains administrator permission when macOS denies authorization", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);

    nativeAutoUpdater.emit(
      "error",
      Object.assign(new Error("Impossible de terminer l’opération."), {
        domain: "NSOSStatusErrorDomain",
        code: -60005,
      }),
    );

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "This update needs administrator permission. Choose Traycer → Check for Updates and enter the administrator password if asked.",
    });
  });

  it("directs the user to an administrator when macOS cannot prompt", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);

    nativeAutoUpdater.emit(
      "error",
      Object.assign(new Error("Interacción no permitida."), {
        domain: "NSOSStatusErrorDomain",
        code: -60007,
      }),
    );

    expect(updater.getAppUpdateSnapshot().errorMessage).toBe(
      "macOS couldn't ask for permission to update Traycer. Ask an administrator to install the update.",
    );
  });

  it("treats a native preparation failure as a download failure and clears the stage so install can't hang", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    // Modeled on the real `MacUpdater`, which re-emits every native `error` as
    // the wrapper's own `error` event (see `FakeAutoUpdater`'s constructor).
    nativeAutoUpdater.emit(
      "error",
      new Error("sha512 checksum mismatch, expected abc got def"),
    );

    // Same classification and transition as an ordinary mid-download failure -
    // no bespoke "native prep" copy or status.
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      downloadProgress: null,
      errorMessage:
        "Traycer couldn't download and install the latest update. Please try again in a little while.",
    });

    // The old bug: clicking Restart here called `quitAndInstall`, which then
    // waited forever for a native completion that had already failed. Nothing
    // is staged anymore, so the readiness guard refuses cleanly instead.
    updater.installDownloadedUpdate();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("ignores a late native success that arrives after preparation already failed", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    nativeAutoUpdater.emit(
      "error",
      new Error("sha512 checksum mismatch, expected abc got def"),
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("error");
    const sequenceAfterFailure = updater.getAppUpdateSnapshot().sequence;

    // Squirrel finishes anyway, after the app already gave up on it.
    nativeAutoUpdater.emit("update-downloaded");

    // No new snapshot at all - the late event found nothing pending and was a
    // pure no-op, not merely one that failed to move `status` off "error".
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      sequence: sequenceAfterFailure,
      status: "error",
    });
    updater.installDownloadedUpdate();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("allows a manual retry after cancelling the macOS password prompt", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    nativeAutoUpdater.emit(
      "error",
      Object.assign(new Error("Åtgärden kunde inte slutföras."), {
        domain: "NSOSStatusErrorDomain",
        code: -60006,
      }),
    );
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      errorMessage:
        "This update needs administrator permission. Choose Traycer → Check for Updates and enter the administrator password if asked.",
    });

    await updater.checkForUpdatesNow(false, "manual");
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
    autoUpdater.downloadUpdate.mockClear();
    updater.startUpdateDownload();
    await untilDownloadStarts(autoUpdater);
    autoUpdater.emit("update-downloaded", { version: "2.0.0" });
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    nativeAutoUpdater.emit("update-downloaded");

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      latestVersion: "2.0.0",
    });
    updater.installDownloadedUpdate();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it("stays ready as soon as the wrapper reports the download on non-macOS platforms", async () => {
    setPlatform("win32");
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    // Disabled on purpose: Windows/Linux never wait on `nativeAutoUpdater`, so
    // readiness must follow the wrapper event directly even with no native
    // completion (real or auto-forwarded) in the picture at all.
    autoUpdater.autoForwardNativeSuccess = false;
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", { version: "2.0.0" });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    updater.startUpdateDownload();

    autoUpdater.emit("update-downloaded", { version: "2.0.0" });

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      downloadProgress: null,
    });
    expect(nativeAutoUpdater.listenerCount("update-downloaded")).toBe(0);
    updater.installDownloadedUpdate();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  // On macOS, wait for native success before setting updateArtifactStaged.
  // Setting it at the wrapper event could block channel changes permanently
  // after native preparation fails.
  it("refuses a channel switch while native preparation is still pending", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    const change = await updater.setAllowPrereleaseUpdates(true);

    expect(change.outcome).toBe("refused-update-pending");
    expect(change.snapshot.allowPrerelease).toBe(false);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");
  });

  it("allows a channel switch once native preparation has failed, since nothing was ever actually staged", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    nativeAutoUpdater.emit(
      "error",
      new Error("sha512 checksum mismatch, expected abc got def"),
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("error");

    const change = await updater.setAllowPrereleaseUpdates(true);

    expect(change.outcome).toBe("changed");
    expect(change.snapshot.allowPrerelease).toBe(true);
  });

  // Companion to the two tests above, from the other caller that reads
  // `updateArtifactStaged` (the compat-recovery dialog): a failed native
  // preparation must not be reported as a build that will apply at the next
  // quit whatever the user does.
  it("stops reporting a native preparation failure as a staged build blocking recovery", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    autoUpdater.autoForwardNativeSuccess = false;
    autoUpdater.checkForUpdates.mockImplementation(() => {
      autoUpdater.emit("update-available", {
        version: "2.0.0",
        compatibilityEpoch: 1,
      });
      return Promise.resolve(null);
    });
    await updater.installAutoUpdater(true, makeDeps(true));
    await updater.checkForUpdatesNow(false, "automatic");
    updater.startUpdateDownload();
    autoUpdater.emit("update-downloaded", {
      version: "2.0.0",
      compatibilityEpoch: 1,
    });
    nativeAutoUpdater.emit(
      "error",
      new Error("sha512 checksum mismatch, expected abc got def"),
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("error");

    const plan = await updater.resolveCompatRecovery({
      minimumEpoch: 2,
      hostAllowsRcRecovery: false,
    });

    // Not "restart-to-clear-staged": nothing is staged to clear.
    expect(plan.route).toBe("manual");
  });

  // PR review finding: electron-updater's wrapper can emit its OWN `error`
  // for something that has nothing to do with native preparation (e.g. a
  // blockmap-caching I/O failure logged after the ZIP HTTP transfer
  // resolves), while Squirrel.Mac is still working in the background.
  // Mistaking that for a native preparation failure would abandon a download
  // that was actually still going to succeed (or would still eventually fail
  // on its own, native, terms). Ownership of a pending download stays with
  // native preparation until a NATIVE terminal event decides it either way;
  // a wrapper-only error while `pendingMacUpdate` is set is a no-op.
  it("ignores a wrapper-only error while native preparation is still pending, keeping the download intact", async () => {
    const { autoUpdater, updater } = await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");
    autoUpdater.checkForUpdates.mockClear();
    autoUpdater.downloadUpdate.mockClear();

    autoUpdater.emit(
      "error",
      new Error(
        "EACCES: permission denied, open '/Users/x/Library/Caches/traycer.ShipIt/pending/current.blockmap'",
      ),
    );

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "downloading",
      downloadProgress: 100,
    });
    // Neither a fresh check nor a fresh download attempt does anything while
    // the download is still pending native preparation - same guards as the
    // ordinary "already downloading" case, undisturbed by the ignored error.
    await updater.checkForUpdatesNow(false, "manual");
    updater.startUpdateDownload();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(autoUpdater.downloadUpdate).not.toHaveBeenCalled();
  });

  it("still reaches ready via native success after a wrapper-only error was ignored", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    autoUpdater.emit(
      "error",
      new Error(
        "EACCES: permission denied, open '/Users/x/Library/Caches/traycer.ShipIt/pending/current.blockmap'",
      ),
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    nativeAutoUpdater.emit("update-downloaded");

    // The candidate native preparation resolves is the one staged before the
    // ignored error, not something re-fetched or re-derived.
    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "ready",
      latestVersion: "2.0.0",
    });
    updater.installDownloadedUpdate();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it("still reaches error via a genuine native failure after a wrapper-only error was ignored, and permits a retry", async () => {
    const { autoUpdater, nativeAutoUpdater, updater } =
      await loadUpdater(NOT_LINUX_GUIDANCE);
    await stageMacDownload(updater, autoUpdater);
    autoUpdater.emit(
      "error",
      new Error(
        "EACCES: permission denied, open '/Users/x/Library/Caches/traycer.ShipIt/pending/current.blockmap'",
      ),
    );
    expect(updater.getAppUpdateSnapshot().status).toBe("downloading");

    nativeAutoUpdater.emit(
      "error",
      new Error("sha512 checksum mismatch, expected abc got def"),
    );

    expect(updater.getAppUpdateSnapshot()).toMatchObject({
      status: "error",
      downloadProgress: null,
      errorMessage:
        "Traycer couldn't download and install the latest update. Please try again in a little while.",
    });

    // The earlier ignored wrapper-only error did not strand ownership of the
    // download: this genuine native failure released it, so a retry actually
    // reaches the feed again rather than silently no-opping.
    autoUpdater.checkForUpdates.mockClear();
    await updater.checkForUpdatesNow(false, "automatic");
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.getAppUpdateSnapshot().status).toBe("available");
  });
});

interface LinuxGuidanceTestConfig {
  readonly packageType: "deb" | "rpm" | null;
  readonly silentInstallSupported: boolean;
  readonly isEscalationError: boolean;
}

// Neutral config for every pre-existing (non-Linux-guidance-focused) test:
// `packageType: null` mirrors macOS/Windows/AppImage, where
// `installAutoUpdater` never touches the Linux guidance module at all.
const NOT_LINUX_GUIDANCE: LinuxGuidanceTestConfig = {
  packageType: null,
  silentInstallSupported: true,
  isEscalationError: false,
};

interface LoadedUpdater {
  readonly autoUpdater: FakeAutoUpdater;
  readonly nativeAutoUpdater: FakeNativeAutoUpdater;
  readonly notify: Mock;
  readonly logger: Record<string, Mock>;
  readonly preferences: { allowPrerelease: boolean };
  readonly updater: UpdaterModule;
}

/**
 * The app version every test that does not care about the channel model runs
 * as, and it is deliberately a STABLE SemVer.
 * Opt into RC behavior explicitly via {@link loadUpdaterForVersion}.
 */
const STABLE_APP_VERSION = "1.0.0";

// The canonical RC build the implicit-following tests run as. Its release line
// is `2.0.0`, so `2.0.0-rc.*` and `2.0.0` are the only implicitly selectable
// candidates and `2.1.0-rc.*` is the near miss that must never be taken.
const RC_APP_VERSION = "2.0.0-rc.1";

// Lets a test park a `hydrateUpdatePreferences()` call and resolve it on
// demand (finding 1's pre-init parking coverage). `resolve` is populated the
// moment the mocked `hydrateUpdatePreferences` is invoked.
interface DeferredHydrationControl {
  resolve: (() => void) | null;
}

// How the mocked `hydrateUpdatePreferences()` should behave for a given test:
// resolve immediately (the default for almost every test), stay pending until
// the test releases it via a `DeferredHydrationControl`, or reject to
// exercise `installAutoUpdater`'s initialization-failure path (finding 1).
type HydrationBehavior =
  | { readonly kind: "immediate" }
  | { readonly kind: "deferred"; readonly control: DeferredHydrationControl }
  | { readonly kind: "rejects"; readonly error: Error };

// Lets a test observe/gate `setPrereleaseUpdatesEnabled` (the persistence
// step `performChannelChange` awaits) without perturbing every other test,
// which relies on it resolving synchronously. `calls` records admission order
// (finding: last-admitted-request semantics for concurrent channel changes);
// `gate`, when set, is awaited before the mock resolves.
interface PersistPrereleaseControl {
  readonly calls: boolean[];
  gate: Promise<void> | null;
}

async function loadUpdater(
  linuxGuidance: LinuxGuidanceTestConfig,
): Promise<LoadedUpdater> {
  return loadUpdaterWithControls(
    linuxGuidance,
    { kind: "immediate" },
    null,
    STABLE_APP_VERSION,
    "dev",
    true,
  );
}

async function loadUpdaterWithoutPrivateToken(
  linuxGuidance: LinuxGuidanceTestConfig,
): Promise<LoadedUpdater> {
  return loadUpdaterWithControls(
    linuxGuidance,
    { kind: "immediate" },
    null,
    STABLE_APP_VERSION,
    "dev",
    false,
  );
}

// Loads the updater as a specific installed build, which is what selects the
// channel mode: a canonical `X.Y.Z-rc.N` follows its own line, anything else
// stays stable-only until an explicit opt-in.
async function loadUpdaterForVersion(
  linuxGuidance: LinuxGuidanceTestConfig,
  appVersion: string,
): Promise<LoadedUpdater> {
  return loadUpdaterWithControls(
    linuxGuidance,
    { kind: "immediate" },
    null,
    appVersion,
    "dev",
    false,
  );
}

async function loadUpdaterWithHydration(
  linuxGuidance: LinuxGuidanceTestConfig,
  hydration: HydrationBehavior,
): Promise<LoadedUpdater> {
  return loadUpdaterWithControls(
    linuxGuidance,
    hydration,
    null,
    STABLE_APP_VERSION,
    "dev",
    true,
  );
}

async function loadUpdaterWithPersistControl(
  linuxGuidance: LinuxGuidanceTestConfig,
  persistControl: PersistPrereleaseControl,
): Promise<LoadedUpdater> {
  return loadUpdaterWithControls(
    linuxGuidance,
    { kind: "immediate" },
    persistControl,
    STABLE_APP_VERSION,
    "dev",
    true,
  );
}

async function loadUpdaterWithControls(
  linuxGuidance: LinuxGuidanceTestConfig,
  hydration: HydrationBehavior,
  persistControl: PersistPrereleaseControl | null,
  appVersion: string,
  releaseChannel: "dev" | "staging",
  baselinePrivateFeed: boolean,
): Promise<LoadedUpdater> {
  vi.resetModules();
  if (
    baselinePrivateFeed &&
    releaseChannel === "dev" &&
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN === undefined
  ) {
    process.env.VITE_TRAYCER_DESKTOP_UPDATE_TOKEN = "test-baseline-token";
    if (process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO === undefined) {
      process.env.VITE_TRAYCER_DESKTOP_UPDATE_REPO = "traycerai/traycer";
    }
  }
  const nativeAutoUpdater = new FakeNativeAutoUpdater();
  const autoUpdater = new FakeAutoUpdater(nativeAutoUpdater);
  const notify = vi.fn();
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const preferences = { allowPrerelease: false };
  const app = Object.assign(new EventEmitter(), {
    getVersion: () => appVersion,
    quit: vi.fn(),
    releaseSingleInstanceLock: vi.fn(),
  });
  vi.doMock("electron", () => ({
    app,
    dialog: { showErrorBox: vi.fn() },
    autoUpdater: nativeAutoUpdater,
  }));
  if (releaseChannel === "staging") {
    vi.doMock("../../../config", () => ({
      config: {
        environment: "staging",
        releaseRepo: "traycerai/traycer-internal",
      },
      configuredDesktopReleaseRepo: () => "traycerai/traycer-internal",
      DESKTOP_RELEASE_CHANNEL: "staging",
    }));
  }
  vi.doMock("electron-updater", () => ({
    autoUpdater,
  }));
  vi.doMock("../../notifications", () => ({
    showSimpleNotification: notify,
  }));
  vi.doMock("node:fs/promises", () => ({
    access: vi.fn((): Promise<void> => Promise.resolve()),
    default: {
      access: vi.fn((): Promise<void> => Promise.resolve()),
    },
  }));
  vi.doMock("../logger", () => ({
    log: logger,
  }));
  vi.doMock("../update-preferences", () => ({
    hydrateUpdatePreferences: vi.fn(
      (): Promise<{ allowPrerelease: boolean }> => {
        if (hydration.kind === "deferred") {
          const control = hydration.control;
          return new Promise((resolve) => {
            control.resolve = () => resolve(preferences);
          });
        }
        if (hydration.kind === "rejects") {
          return Promise.reject(hydration.error);
        }
        return Promise.resolve(preferences);
      },
    ),
    prereleaseUpdatesEnabled: vi.fn(() => preferences.allowPrerelease),
    setPrereleaseUpdatesEnabled: vi.fn(async (allowPrerelease: boolean) => {
      if (persistControl !== null) {
        persistControl.calls.push(allowPrerelease);
        if (persistControl.gate !== null) {
          await persistControl.gate;
        }
      }
      preferences.allowPrerelease = allowPrerelease;
      return allowPrerelease;
    }),
  }));
  vi.doMock("../linux-update-guidance", async (original) => ({
    ...(await original<typeof import("../linux-update-guidance")>()),
    readLinuxPackageType: vi.fn(() => linuxGuidance.packageType),
    resolveLinuxSilentInstallSupported: vi.fn(() =>
      Promise.resolve(linuxGuidance.silentInstallSupported),
    ),
    isLinuxEscalationError: vi.fn(() => linuxGuidance.isEscalationError),
  }));
  return {
    autoUpdater,
    nativeAutoUpdater,
    notify,
    logger,
    preferences,
    updater: await import("../updater"),
  };
}

// A GitHub release payload carrying the macOS channel manifest + installer, so
// it passes the platform-compatibility filter under the default `darwin` test
// platform. `prerelease` must agree with the tag form or discovery rejects it.
function macReleaseFixture(
  tag: string,
  prerelease: boolean,
): {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
} {
  const version = tag.replace(/^desktop-v/, "");
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    assets: [
      {
        name: "latest-mac.yml",
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-manifest`,
      },
      // macOS updates apply from the ZIP; the DMG is install-only. Discovery
      // requires the ZIP, so it must be present for the release to be eligible.
      {
        name: `Traycer-${version}-mac.zip`,
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-zip`,
      },
      {
        name: `Traycer-${version}-mac.dmg`,
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-dmg`,
      },
    ],
  };
}

function stagingReleaseFixture(tag: string, prerelease: boolean) {
  const release = macReleaseFixture(tag, prerelease);
  return {
    ...release,
    assets: release.assets.map((asset) => ({
      ...asset,
      url: asset.url.replace(
        "/repos/traycerai/traycer/",
        "/repos/traycerai/traycer-internal/",
      ),
    })),
  };
}

// A macOS release that ships only the install-only DMG (no updatable ZIP), so
// discovery must treat it as incompatible and fall back to an older release.
function macDmgOnlyReleaseFixture(
  tag: string,
  prerelease: boolean,
): {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
} {
  const version = tag.replace(/^desktop-v/, "");
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    assets: [
      {
        name: "latest-mac.yml",
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-manifest`,
      },
      {
        name: `Traycer-${version}-mac.dmg`,
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-dmg`,
      },
    ],
  };
}

// The GitHub asset name for a mac release's arm64 Squirrel.Mac ZIP.
function macArm64ZipAssetName(tag: string): string {
  const version = tag.replace(/^desktop-v/, "");
  return `Traycer-${version}-arm64-mac.zip`;
}

// A macOS release publishing ONLY the arm64 ZIP (no x64/universal ZIP), so
// `MacUpdater.filterFilesForArch` drops it on an x64 Mac and discovery must fall
// back to an older release. It still carries the channel manifest + a `.zip`
// asset, so it passes the cheap platform-compatibility gate and only fails once
// the manifest is arch-filtered during validation.
function macArm64OnlyReleaseFixture(
  tag: string,
  prerelease: boolean,
): {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
} {
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    assets: [
      {
        name: "latest-mac.yml",
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-manifest`,
      },
      {
        name: macArm64ZipAssetName(tag),
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-arm64-zip`,
      },
    ],
  };
}

// A non-desktop GitHub release (e.g. a sibling `cli-v*` tag) used purely to
// pad a discovery page out to 100 entries. `projectDesktopRelease` always
// rejects it, so its content doesn't matter - only `raw.length` does.
function fillerRelease(index: number): {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: readonly [];
} {
  return {
    tag_name: `cli-v1.0.${index}`,
    draft: false,
    prerelease: false,
    assets: [],
  };
}

// A GitHub release payload carrying the Windows channel manifest + installer
// only - used to exercise platform-fallback discovery under the default
// darwin test platform, where this release must be filtered out.
function windowsReleaseFixture(
  tag: string,
  prerelease: boolean,
): {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
} {
  const version = tag.replace(/^desktop-v/, "");
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    assets: [
      {
        name: "latest.yml",
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-manifest`,
      },
      {
        name: `Traycer-Setup-${version}.exe`,
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-exe`,
      },
    ],
  };
}

// The GitHub asset name electron-updater/`macReleaseFixture` publishes for a
// mac release's Squirrel.Mac ZIP - the installer a valid channel manifest
// must reference for the release to validate.
function macZipAssetName(tag: string): string {
  const version = tag.replace(/^desktop-v/, "");
  return `Traycer-${version}-mac.zip`;
}

// Builds a minimal, fully valid electron-updater channel manifest (the same
// shape `validateDesktopReleaseManifest` parses via `parseUpdateInfo`) for a
// release whose tag is `tag` and whose installer asset is named
// `assetFileName`. `version` is derived from `tag` so it agrees with the
// release by default; tests exercising the version-mismatch rejection pass a
// different `assetFileName`/tag pairing or edit the returned string.
function manifestYamlForTag(tag: string, assetFileName: string): string {
  const version = tag.replace(/^desktop-v/, "");
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${assetFileName}`,
    "    sha512: aGVsbG8=",
    "    size: 1024",
    `path: ${assetFileName}`,
    "sha512: aGVsbG8=",
    "releaseDate: '2026-01-01T00:00:00.000Z'",
  ].join("\n");
}

// Routes the desktop updater's two discovery-time fetch calls: the paginated
// `GET /releases` listing (any URL carrying `per_page`) always serves
// `releasesJson`, and a channel-manifest request (the public
// `releases/download/<tag>/<channelFile>` browser URL or the private
// `releases/assets/<tag>-manifest` asset URL used by `macReleaseFixture`) is
// looked up by tag in `manifestByTag` - a 404 for any tag not present, so a
// release intentionally left out of the map (e.g. one expected to be skipped
// by the cheap platform-compatibility gate before any manifest fetch) still
// fails safely if the production code fetches it unexpectedly.
function fetchRouter(
  releasesJson: readonly unknown[],
  manifestByTag: Readonly<Record<string, string>>,
): Mock {
  return vi.fn((input: unknown) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/releases/tags/")) {
      const tag = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      const release = releasesJson.find(
        (candidate) => isRecord(candidate) && candidate.tag_name === tag,
      );
      return Promise.resolve(
        release === undefined
          ? new Response("Not Found", { status: 404 })
          : new Response(JSON.stringify(release), { status: 200 }),
      );
    }
    if (url.searchParams.has("per_page")) {
      return Promise.resolve(
        new Response(JSON.stringify(releasesJson), { status: 200 }),
      );
    }
    const tag = Object.keys(manifestByTag).find(
      (candidateTag) =>
        url.pathname.includes(`/releases/download/${candidateTag}/`) ||
        url.pathname.endsWith(`/${candidateTag}-manifest`),
    );
    if (tag === undefined) {
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    }
    const raw = manifestByTag[tag];
    const channelFile = platformChannelFile();
    lastChannelManifest = { raw, url: url.href, channelFile };
    return Promise.resolve(new Response(raw, { status: 200 }));
  });
}

interface StagingFetchTraceEntry {
  readonly url: string;
  readonly authorization: string | null;
}

function stagingManifest404Fetch(
  probeError: Error,
  trace: StagingFetchTraceEntry[],
): Mock {
  const version = "2.0.0-staging.2.gabcdef1";
  const tag = `desktop-v${version}`;
  const channelFile = platformChannelFile();
  const installerName = macZipAssetName(tag);
  const cdnVersionBase = `https://releases.dev.traycer.ai/desktop/${encodeURIComponent(version)}/`;
  const index = {
    schemaVersion: 1,
    channel: "staging",
    generatedAt: "2026-01-01T00:00:00.000Z",
    stableHead: null,
    versions: [
      {
        version,
        tag,
        channel: "staging",
        publishedAt: "2026-01-01T00:00:00.000Z",
        draft: false,
        assets: [channelFile, installerName].map((name) => ({
          name,
          url: new URL(encodeURIComponent(name), cdnVersionBase).href,
          size: 1024,
        })),
      },
    ],
  };
  const exactTagPath = `/repos/traycerai/traycer-internal/releases/tags/${encodeURIComponent(tag)}`;
  const apiManifestPath = `/repos/traycerai/traycer-internal/releases/assets/${tag}-manifest`;
  return vi.fn(
    async (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = new URL(String(input));
      const authorization = new Headers(init?.headers).get("authorization");
      trace.push({ url: url.href, authorization });
      if (url.hostname === "api.github.com") {
        if (url.pathname === exactTagPath) {
          return new Response(
            JSON.stringify(stagingReleaseFixture(tag, true)),
            {
              status: 200,
            },
          );
        }
        if (url.pathname === apiManifestPath) {
          return new Response("Not Found", { status: 404 });
        }
        if (url.pathname === "/repos/traycerai/traycer-internal") {
          throw probeError;
        }
        return new Response("Not Found", { status: 404 });
      }
      if (url.pathname === "/desktop/staging/index.json") {
        return new Response(JSON.stringify(index), { status: 200 });
      }
      if (
        url.pathname ===
        new URL(encodeURIComponent(channelFile), cdnVersionBase).pathname
      ) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response("Not Found", { status: 404 });
    },
  );
}

function exactTagReleaseResponse(url: URL, tag: string): Response | null {
  if (!url.pathname.endsWith(`/releases/tags/${encodeURIComponent(tag)}`)) {
    return null;
  }
  return new Response(JSON.stringify(stagingReleaseFixture(tag, true)), {
    status: 200,
  });
}

function stableIndexFetchMock(version: string): Mock {
  const tag = `desktop-v${version}`;
  const channelFile = platformChannelFile();
  const installerName = macZipAssetName(tag);
  const baseUrl = `https://releases.traycer.ai/desktop/${encodeURIComponent(version)}/`;
  const index = {
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2026-01-01T00:00:00.000Z",
    stableHead: version,
    versions: [
      {
        version,
        tag,
        channel: "stable",
        publishedAt: "2026-01-01T00:00:00.000Z",
        draft: false,
        assets: [channelFile, installerName].map((name) => ({
          name,
          url: new URL(encodeURIComponent(name), baseUrl).href,
          size: 1024,
        })),
      },
    ],
  };
  const raw = manifestYamlForTag(tag, installerName);
  return vi.fn((input: unknown) => {
    const url = new URL(String(input));
    if (url.pathname === "/desktop/stable/index.json") {
      return Promise.resolve(
        new Response(JSON.stringify(index), { status: 200 }),
      );
    }
    if (
      url.pathname === `/desktop/${encodeURIComponent(version)}/${channelFile}`
    ) {
      lastChannelManifest = { raw, url: url.href, channelFile };
      return Promise.resolve(new Response(raw, { status: 200 }));
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  });
}

function fakeUpdateCheckResult(): UpdateCheckResult {
  const channelFile = lastChannelManifest?.channelFile ?? platformChannelFile();
  const raw =
    lastChannelManifest?.raw ??
    manifestYamlForTag("desktop-v1.0.0", "Traycer-1.0.0-mac.zip");
  const url = lastChannelManifest?.url ?? `https://example.test/${channelFile}`;
  const updateInfo = parseUpdateInfo(raw, channelFile, new URL(url));
  return { isUpdateAvailable: true, updateInfo, versionInfo: updateInfo };
}

function fakeUpdateNotAvailableResult(): UpdateCheckResult {
  const result = fakeUpdateCheckResult();
  return { ...result, isUpdateAvailable: false };
}

// A GitHub release payload carrying a Linux channel manifest + AppImage under
// an explicit `channelFile`/`installerName` pair, so architecture-specific
// discovery (`latest-linux-arm64.yml` vs `latest-linux.yml`) can be exercised
// without a package-type install (mirrors the AppImage path - no `.deb`/
// `.rpm`).
function linuxReleaseFixture(
  tag: string,
  prerelease: boolean,
  channelFile: string,
  installerName: string,
): {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{
    readonly name: string;
    readonly url: string;
  }>;
} {
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    assets: [
      {
        name: channelFile,
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-manifest`,
      },
      {
        name: installerName,
        url: `https://api.github.com/repos/traycerai/traycer/releases/assets/${tag}-appimage`,
      },
    ],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function expectPublicFeedUrl(autoUpdater: FakeAutoUpdater, url: string): void {
  const feed = autoUpdater.setFeedURL.mock.calls.at(-1)?.[0];
  expect(feed).toMatchObject({
    provider: "custom",
    updateProvider: expect.any(Function),
    origin: { url },
  });
}

// A stable release index whose head is the running build, which a fetch
// answers only once the test releases it: the CDN feed then finds nothing newer
// than the running build, at the moment the test chooses.
function gatedRunningBuildIndex(): { fetch: Mock; release: () => void } {
  const gate: { open: (() => void) | null } = { open: null };
  const opened = new Promise<void>((resolve) => {
    gate.open = resolve;
  });
  const version = STABLE_APP_VERSION;
  const tag = `desktop-v${version}`;
  const index = {
    schemaVersion: 1,
    channel: "stable",
    generatedAt: "2026-01-01T00:00:00.000Z",
    stableHead: version,
    versions: [
      {
        version,
        tag,
        channel: "stable",
        publishedAt: "2026-01-01T00:00:00.000Z",
        draft: false,
        assets: [platformChannelFile(), macZipAssetName(tag)].map((name) => ({
          name,
          url: `https://releases.traycer.ai/desktop/${version}/${encodeURIComponent(name)}`,
          size: 1024,
        })),
      },
    ],
  };
  return {
    fetch: vi.fn(async () => {
      await opened;
      return new Response(JSON.stringify(index), { status: 200 });
    }),
    release: () => gate.open?.(),
  };
}

const REPOSITORY_PROBE_PATH = "/repos/traycerai/traycer-internal";

// A download re-asks the feed before fetching, so `downloadUpdate` starts a few
// turns after `startUpdateDownload` returns.
async function untilDownloadStarts(
  autoUpdater: FakeAutoUpdater,
): Promise<void> {
  await vi.waitFor(() => {
    expect(autoUpdater.downloadUpdate).toHaveBeenCalled();
  });
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function restoreEnvValue(key: string, value: string | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, key);
    return;
  }
  process.env[key] = value;
}
