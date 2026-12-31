import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { AppLink } from "@traycer-clients/shared/platform/app-link";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { UnsyncedEditsSnapshotEntry } from "../../../ipc-contracts/app-lifecycle-types";
import type { DesktopStateAdmission } from "../../../ipc-contracts/desktop-state-types";
import { FakeRenderer, type BootWindow } from "./boot-fixtures";

// The real boot (`runDesktopStartup`): the real window registry, bridge,
// quit transaction and close handling run; only Electron, the OS and the host
// processes are replaced. Importing this module installs those replacements
// for the importing test file; `useBootHarness()` installs the per-test reset.

// Every path the boot derives from the data root lands in a throwaway folder,
// never in a real profile. Each case boots in a fresh folder of its own, so no
// case reads state another saved, nor one still running after its timeout.
const sandbox = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const base = mkdtempSync(join(tmpdir(), "traycer-boot-"));
  return { base, root: mkdtempSync(join(base, "case-")) };
});

const shell = vi.hoisted(() => ({
  focused: false,
  appListeners: new Map<string, Array<(...args: unknown[]) => void>>(),
  ipcHandlers: new Map<
    string,
    (event: unknown, ...args: unknown[]) => unknown
  >(),
  windows: [] as unknown[],
  nextWebContentsId: 1,
  quitCompleted: 0,
  quitRequests: 0,
  connectorAttemptRegistrations: 0,
  installing: false,
  closeWindowsBeforeUpdateQuit: false,
  relocationMoves: 0,
  quitStayedOpen: 0,
  // Native dialogs: answered at once with `dialogResponse`, or held open until
  // the test settles them when `dialogDeferred` is on.
  dialogResponse: 0,
  dialogDeferred: false,
  dialogCalls: [] as unknown[],
  pendingDialogs: [] as Array<{
    readonly resolve: (value: { response: number }) => void;
  }>,
  // The host's quit policy and whether a local host is running.
  quitMode: "none",
  hostRunning: false,
  // Windows that own embedded browser guests, and how often a close tore a
  // window's guests down.
  nativeTabWindows: new Set<string>(),
  captureStarted: 0,
  captureHeld: null as Promise<void> | null,
  // What a quit that goes ahead does to the world, in the order it does it: a
  // presence verdict written for the host, a stop asked of the host, the
  // "Remember" policy saved, the service definition refreshed, the soundtrack
  // recordings finished, and the browser profiles captured (the window id, or
  // null for the quit's capture of every window).
  verdicts: [] as string[],
  stopRequests: [] as unknown[],
  launchAppLink: null as AppLink | null,
  appLinkHandler: null as ((link: AppLink) => void) | null,
  launchConnectorLink: null as ConnectorLink | null,
  connectorLinkHandler: null as ((link: ConnectorLink) => void) | null,
  // What the main process answers a window's `sendSync` with.
  syncListeners: new Map<string, (event: unknown) => void>(),
  modeWrites: [] as unknown[],
  serviceRefreshes: 0,
  soundtrackFinishes: 0,
  profileCaptures: [] as Array<string | null>,
  // Holds an exit's last captures open, before the exit is final.
  profileCaptureHeld: null as Promise<void> | null,
  // Runs in place of a window's page load, which fails when it rejects.
  pageLoad: null as (() => Promise<void>) | null,
  // Electron's `app.quit()`: `before-quit` runs, and the app is gone unless a
  // listener called `preventDefault()`.
  quit: (): void => {
    shell.quitRequests += 1;
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const listener of shell.appListeners.get("before-quit") ?? []) {
      listener(event);
    }
    if (!event.defaultPrevented) shell.quitCompleted += 1;
  },
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Traycer",
    getPath: () => sandbox.root,
    getVersion: () => "0.0.0-test",
    isPackaged: true,
    isInApplicationsFolder: () => false,
    moveToApplicationsFolder: () => {
      shell.relocationMoves += 1;
      shell.quit();
      return true;
    },
    dock: null,
    once: (event: string, listener: () => void) => {
      const bucket = shell.appListeners.get(event) ?? [];
      bucket.push(vi.fn().mockImplementationOnce(listener));
      shell.appListeners.set(event, bucket);
    },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const bucket = shell.appListeners.get(event) ?? [];
      bucket.push(listener);
      shell.appListeners.set(event, bucket);
    },
    off: () => undefined,
    exit: () => undefined,
    whenReady: () => Promise.resolve(),
    quit: () => shell.quit(),
  },
  dialog: {
    showErrorBox: () => undefined,
    showMessageBox: (...args: unknown[]) => {
      shell.dialogCalls.push(args.at(-1));
      if (!shell.dialogDeferred) {
        return Promise.resolve({ response: shell.dialogResponse });
      }
      return new Promise<{ response: number }>((resolve) => {
        shell.pendingDialogs.push({ resolve });
      });
    },
  },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => unknown,
    ) => {
      shell.ipcHandlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      shell.ipcHandlers.delete(channel);
    },
    on: (channel: string, listener: (event: unknown) => void) => {
      shell.syncListeners.set(channel, listener);
    },
    removeListener: (channel: string) => {
      shell.syncListeners.delete(channel);
    },
  },
  BrowserWindow: {
    fromWebContents: () => null,
    getFocusedWindow: () => (shell.focused ? shell.windows[0] : null),
    getAllWindows: () => shell.windows,
  },
  webContents: { fromId: () => undefined },
  shell: {
    openExternal: () => Promise.resolve(),
    openPath: () => Promise.resolve(""),
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.from(""),
    decryptString: () => "",
  },
  Notification: { isSupported: () => false },
  powerSaveBlocker: {
    start: () => 1,
    stop: () => undefined,
    isStarted: () => false,
  },
}));
vi.mock("@sentry/electron/main", () => ({}));

vi.mock("../../windows/window-factory", async () => {
  const { BootWindow: Window } = await import("./boot-fixtures");
  return {
    createMainWindow: (options: { readonly windowId: string }) => {
      const window = new Window(options.windowId, shell.nextWebContentsId);
      shell.nextWebContentsId += 1;
      // One window has the focus at a time, as on the desktop.
      window.on("focus", () => {
        for (const other of shell.windows) {
          if (other !== window && other instanceof Window) other.blur();
        }
      });
      shell.windows.push(window);
      return window;
    },
    loadMainWindow: () => shell.pageLoad?.() ?? Promise.resolve(),
  };
});

// ---- the OS, the host processes and the boot's unrelated services ---------

vi.mock("../../app/about", () => ({
  configureNativeAboutPanel: () => undefined,
}));
vi.mock("../../app/jumplist-commands", () => ({
  findJumplistCommandInArgv: () => null,
  registerJumplistCommandHandling: () => undefined,
}));
vi.mock("../../auth/deep-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth/deep-link")>()),
  // Keeps the link handlers the boot registers, and hands each the link that
  // started the app, as the real registration does.
  registerDeepLinkHandling: (
    _onAuthReturn: unknown,
    _onConnectorReturn: unknown,
    onConnectorLink: (link: ConnectorLink) => void,
    onAppLink: (link: AppLink) => void,
  ) => {
    shell.connectorLinkHandler = onConnectorLink;
    if (shell.launchConnectorLink !== null)
      onConnectorLink(shell.launchConnectorLink);
    shell.appLinkHandler = onAppLink;
    if (shell.launchAppLink !== null) onAppLink(shell.launchAppLink);
  },
}));
vi.mock("../../ipc/connector-attempt-ipc", () => ({
  registerConnectorAttemptIpc: () => {
    shell.connectorAttemptRegistrations += 1;
  },
}));
vi.mock("../../tray/tray", () => ({
  DesktopTrayController: class {},
  resolveTrayIconPath: () => {
    throw new Error("no tray in this test");
  },
  buildTrayAssetContext: () => ({}),
  loadTrayIconImage: () => Promise.resolve({}),
}));
vi.mock("../../host/host-lifecycle", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    canReachHostWebsocketUrl: () => Promise.resolve(false),
    HostLifecycle: class extends EventEmitter {
      pidMetadataFile = "/tmp/pid.json";
      getSnapshot(): null {
        return null;
      }
      disableLocalHostTracking(): void {}
      notifyProvisioningActivity(): void {}
      noteEndpointAnswered(): void {}
      onLifecycleRecordsChanged(): () => void {
        return () => undefined;
      }
      reloadSnapshotFromDisk(): Promise<object | null> {
        return Promise.resolve(shell.hostRunning ? {} : null);
      }
    },
  };
});
vi.mock("../../host/host-paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/host-paths")>()),
  getHostFsLayout: () => ({
    rootDir: `${sandbox.root}/host`,
    pidMetadataFile: `${sandbox.root}/host/pid.json`,
  }),
}));
vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@traycer/protocol/config/data-root")
  >()),
  currentDataRootResolution: () => ({
    kind: "default" as const,
    root: sandbox.root,
  }),
}));
vi.mock("../../host/host-controller", async () => {
  const { FakeHostController } =
    await import("../../ipc/__tests__/fake-host-controller");
  return {
    DESKTOP_LOCK_POLL_INTERVAL_MS: 50,
    DESKTOP_LOCK_WAIT_MS: 50,
    HostController: class extends FakeHostController {
      quiesce(): void {}
      holdAutomaticIntents(): { release(): void } {
        return { release: () => undefined };
      }
      awaitMutationLaneIdle(): Promise<void> {
        return Promise.resolve();
      }
      readonly automaticIntentsSuspended = false;
      readonly lifecycleAdmissionBlock = null;
      stopHost(request: unknown): Promise<{ kind: string; forced: boolean }> {
        shell.stopRequests.push(request);
        return Promise.resolve({ kind: "stopped", forced: false });
      }
      spawnServiceDefinitionRefresh(): Promise<string> {
        shell.serviceRefreshes += 1;
        return Promise.resolve("spawned");
      }
    },
  };
});
vi.mock("../../host/host-lifecycle-policy", () => ({
  HostLifecyclePolicyStore: class {
    readPolicy(): Promise<{ mode: string; rev: number }> {
      return Promise.resolve({ mode: "none", rev: 1 });
    }
  },
}));
vi.mock("../../host/host-lifecycle-transitions", () => ({
  HOST_LIFECYCLE_OBSERVATION_POLL_MS: 1000,
  HostLifecycleService: class {
    holdLaneOnLaunchPresence(): Promise<void> {
      return Promise.resolve();
    }
    startObserving(): void {}
    dispose(): void {}
    localHostLanesActive(): boolean {
      return false;
    }
    currentRunAdmission(): null {
      return null;
    }
    readRunIsTerminal(): Promise<boolean> {
      return Promise.resolve(false);
    }
    readQuitPolicy(): Promise<{ mode: string; rev: number }> {
      return Promise.resolve({ mode: shell.quitMode, rev: 1 });
    }
    writeQuitVerdict(onExit: string): Promise<string> {
      shell.verdicts.push(onExit);
      return Promise.resolve("written");
    }
    setMode(request: unknown): Promise<{ kind: string }> {
      shell.modeWrites.push(request);
      return Promise.resolve({ kind: "applied" });
    }
    releaseQuitVerdict(): Promise<void> {
      return Promise.resolve();
    }
    onChange(): () => void {
      return () => undefined;
    }
  },
}));
vi.mock("../../host/host-state", () => ({
  probeLocalHostActivity: () => Promise.resolve(null),
}));
vi.mock("../../host/host-auto-update", () => ({
  defaultHostAutoUpdateDeps: () => ({}),
  reconcileHostAutoUpdate: () => Promise.resolve("noop"),
  LAUNCH_HOST_UPDATE_TIMEOUT_MS: 1000,
  QUIT_HOST_UPDATE_TIMEOUT_MS: 1000,
}));
vi.mock("../../host/host-removal-state", async (original) => ({
  ...(await original<typeof import("../../host/host-removal-state")>()),
  isHostRemovedByUser: () => Promise.resolve(false),
}));
// `quitAndInstall` is the updater's edge into Electron: it raises the install
// flag, then asks the app to quit, which fires `before-quit`.
vi.mock("../../app/updater", async () => {
  const { app } = await import("electron");
  return {
    checkForUpdatesAfterResume: () => undefined,
    checkForUpdatesNow: () => Promise.resolve(),
    installAutoUpdater: () => Promise.resolve(),
    isInstallingUpdate: () => shell.installing,
    getAppUpdateSnapshot: () => ({}),
    onAppUpdateChange: () => () => undefined,
    startUpdateDownload: () => Promise.resolve({}),
    resolveCompatRecovery: () => Promise.resolve({}),
    setAllowPrereleaseUpdates: () => Promise.resolve({}),
    installDownloadedUpdate: () => {
      shell.installing = true;
      if (shell.closeWindowsBeforeUpdateQuit) {
        for (const window of [...bootWindows()]) {
          if (!window.isDestroyed()) window.close();
        }
      }
      app.quit();
      return {};
    },
  };
});
vi.mock("../../windows/desktop-state-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../windows/desktop-state-store")>();
  return {
    ...actual,
    resolveDesktopStateFilePath: () => `${sandbox.root}/state.json`,
  };
});
vi.mock("../../windows/window-geometry", () => ({
  createWindowGeometryPersistence: () => ({
    flushLatest: () => Promise.resolve(),
  }),
  createWindowGeometryStore: () => ({}),
  installPrimaryWindowGeometryPersistence: () => undefined,
  loadInitialWindowGeometrySync: () => null,
  resolvePrimaryWindowPlacement: () => ({}),
  resolveSecondaryWindowPlacement: () => ({}),
}));
vi.mock("../../app/support", () => ({ DesktopSupportService: class {} }));
vi.mock("../../menu/menu-controller", () => ({
  MenuController: class {
    install(): void {}
    dispose(): void {}
  },
}));
vi.mock("../../windows/resolution-test-env", () => ({
  readResolutionTestDisplay: () => null,
}));
vi.mock("../../notifications", () => ({
  installNotificationActivationHandler: () => undefined,
}));
vi.mock("../../app/crash-reporter", () => ({
  initCrashReporter: vi.fn(),
  installGlobalErrorHandlers: () => undefined,
  installProcessGoneListeners: () => undefined,
  logGpuInfo: () => undefined,
}));
vi.mock("../../app/core-dump-guard", () => ({
  suppressWslKernelCoreDumps: () => undefined,
}));
vi.mock("../../app/crash-dump-prune", () => ({
  pruneStaleCrashDumps: () => Promise.resolve(),
}));
vi.mock("../../app/diagnostics", () => ({
  startRendererMemorySampler: () => undefined,
}));
vi.mock("../../app/lifecycle", () => ({
  configureAppUserModelId: () => undefined,
  configureV8CodeCache: () => undefined,
  configureV8HeapSize: () => undefined,
  installPowerMonitorListeners: () => undefined,
  trimUnusedChromiumFeatures: () => undefined,
}));
vi.mock("../../app/proxy-auth", () => ({
  installProductionProxyAuthHandler: () => undefined,
}));
vi.mock("../../app/cert-trust", () => ({
  installCertificateErrorHandler: () => undefined,
  setPendingCertificateEmitter: () => undefined,
  setBrowserCertificateErrorHandler: () => undefined,
}));
vi.mock("../../app/app-protocol", () => ({
  installAppProtocolHandler: () => undefined,
  registerAppScheme: vi.fn(),
}));
vi.mock("../../app/sandbox-protocol", () => ({
  installSandboxProtocolHandler: () => undefined,
}));
vi.mock("../../app/gpu-acceleration", () => ({
  applyHardwareAccelerationPreference: () => undefined,
}));
vi.mock("../../app/host-resolver", () => ({
  configureHostResolverDoH: () => undefined,
}));
vi.mock("../../app/network", () => ({
  configureUserAgent: () => undefined,
  preconnectTraycerHosts: () => undefined,
}));
vi.mock("../../app/screen-monitor", () => ({
  installScreenMonitor: () => undefined,
  readDisplayTopology: () => ({ displays: [] }),
}));
vi.mock("../../app/security", () => ({
  hardenDefaultSession: () => undefined,
}));
vi.mock("../../app/shortcuts", () => import("./boot-shortcuts"));
vi.mock("../../app/global-shortcuts-preferences", () => ({
  hydrateGlobalShortcutIntents: () => Promise.resolve({}),
}));
vi.mock("../../app/spell-check", () => ({ enableSpellCheck: () => undefined }));
vi.mock("../../app/recent-documents", () => ({
  installWindowsJumplistTasks: () => undefined,
}));
vi.mock("../../app/resilience", () => ({
  installAccessibilityThemeForwarder: () => undefined,
  installDownloadObserver: () => undefined,
}));
vi.mock("../../cli/cli-reconcile", () => ({
  defaultReconcileCliDeps: () => ({}),
  runLaunchTimeCliReconciliation: () => Promise.resolve({ kind: "noop" }),
}));
vi.mock("../../config/desktop-config", () => ({
  resolveDesktopConfig: () => ({
    environment: "dev",
    isDev: true,
    iconPath: "",
    preloadPath: "",
    authnBaseUrl: "http://localhost:5005",
  }),
}));
vi.mock("../host-wake-recovery", () => ({
  installHostWakeRecovery: () => undefined,
}));
vi.mock("../../host/host-health-monitor", () => ({
  startHostHealthMonitor: () => ({ dispose: () => undefined }),
}));
vi.mock("../../host/pending-login-item-revision-monitor", () => ({
  startPendingLoginItemRevisionMonitor: () => ({ dispose: () => undefined }),
}));
vi.mock("../../app/host-login-item", () => ({
  hostManagesHostLoginItem: () => Promise.resolve(false),
}));
vi.mock("../../../config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config")>()),
  DESKTOP_APP_NAME: "Traycer",
}));
vi.mock("../../app/update-preferences", () => ({
  hydrateUpdatePreferences: () => Promise.resolve({}),
}));
vi.mock("@traycer-clients/shared/host-lock/data-migration-admission", () => ({
  admitClientProcess: () => Promise.resolve({ kind: "admitted" }),
}));
vi.mock(
  "@traycer/protocol/config/data-root-default-check",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/config/data-root-default-check")
      >();
    return {
      ...actual,
      inspectDefaultDataRoot: () => ({ kind: "none" as const }),
    };
  },
);
vi.mock("../../auth/file-token-store", async () => {
  const { FakeAuthTokenStore } =
    await import("../../ipc/__tests__/fake-auth-token-store");
  return { FileTokenStore: FakeAuthTokenStore };
});
vi.mock("@traycer-clients/shared/auth/host-token-file", async () => {
  const { createMemoryHostTokenPersistence } =
    await import("@traycer-clients/shared/auth/host-token-source");
  return {
    createHostTokenFilePersistence: () => createMemoryHostTokenPersistence(),
  };
});
// Embedded browser guests are out of scope here: no window owns any.
vi.mock("../../ipc/browser-view-ipc", () => ({
  registerBrowserViewIpc: () => ({
    manager: {
      hasNativeTabsForWindow: (windowId: string) =>
        shell.nativeTabWindows.has(windowId),
      closeNativeSessionsForWindow: () => {
        shell.captureStarted += 1;
        return shell.captureHeld ?? Promise.resolve();
      },
    },
    sessions: {
      captureFinalPrimaryProfiles: (windowId: string | null) => {
        shell.profileCaptures.push(windowId);
        return shell.profileCaptureHeld ?? Promise.resolve();
      },
      retainWindows: () => undefined,
      notifySystemResumed: () => undefined,
    },
    preparation: null,
    flushRemotePartitions: async () => undefined,
  }),
}));
vi.mock("../../ipc/soundtrack-recording-ipc", () => ({
  registerSoundtrackRecordingIpc: () => () => {
    shell.soundtrackFinishes += 1;
    return Promise.resolve();
  },
}));
vi.mock("../../browser-view/storage/browser-saved-logins", () => ({
  browserSavedLoginsFilePath: () => "/tmp/browser-saved-logins.json",
  acceptKeyringlessKeystore: () => undefined,
  initBrowserSavedLogins: () => Promise.resolve(),
}));
vi.mock("../../browser-view/storage/browser-forget-ledger", () => ({
  browserForgetLedgerFilePath: () => "/tmp/browser-forget-ledger.json",
  flushBrowserForgetLedger: () => Promise.resolve(),
  initBrowserForgetLedger: () => Promise.resolve(),
}));
vi.mock(
  "../../browser-view/storage/browser-primary-unanswered-removals",
  () => ({
    browserPrimaryUnansweredRemovalsFilePath: () =>
      "/tmp/browser-primary-unanswered-removals.json",
    initBrowserPrimaryUnansweredRemovals: () => Promise.resolve(),
  }),
);
vi.mock("../../browser-view/storage/browser-legacy-jar", () => ({
  flushLegacyBrowserForgets: () => Promise.resolve(),
  keepLegacyBrowserForgets: () => Promise.resolve(),
  retireLegacyBrowserJar: () => Promise.resolve(false),
}));
vi.mock("../../host/host-key-pins", () => ({
  installDesktopHostKeyPins: () => undefined,
  setHostKeyPinMismatchEmitter: () => undefined,
}));
// A sign-in's bearer is checked against authn's published keys, over the
// network; here every bearer is authentic for the account it names.
vi.mock("../../auth/bearer-verifier", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth/bearer-verifier")>()),
  createDesktopBearerVerifier: () => ({
    verify: () => Promise.resolve(null),
    warm: () => Promise.resolve(),
  }),
}));

// The quit's stay-open branches all lower the shell's quitting mark, which is
// how a test sees "the app stayed open" without waiting for nothing.
vi.mock("../shell-quit-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shell-quit-state")>();
  return {
    ...actual,
    ShellQuitState: class extends actual.ShellQuitState {
      override resetQuitting(): void {
        shell.quitStayedOpen += 1;
        super.resetQuitting();
      }
    },
  };
});

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalResourcesPath = Object.getOwnPropertyDescriptor(
  process,
  "resourcesPath",
);

// A hoisted variable cannot be exported itself; this is the same object.
export const bootShell = shell;

/** The current case's data root. */
export function bootSandboxRoot(): string {
  return sandbox.root;
}

export function bootWindows(): readonly BootWindow[] {
  return shell.windows as BootWindow[];
}

export function invoke(
  channel: string,
  window: BootWindow,
  ...args: unknown[]
): Promise<unknown> {
  const handler = shell.ipcHandlers.get(channel);
  if (handler === undefined) throw new Error(`no handler for ${channel}`);
  return Promise.resolve(
    handler(
      {
        sender: window.webContents,
        senderFrame: { parent: null },
      },
      ...args,
    ),
  );
}

export const WORDS: UnsyncedEditsSnapshotEntry = {
  epicId: "epic-words",
  title: "Words no server has confirmed",
  queueSize: 3,
  isDirty: true,
  unsyncable: false,
};

export const OTHER_WORDS: UnsyncedEditsSnapshotEntry = {
  epicId: "epic-other",
  title: "Other unconfirmed words",
  queueSize: 1,
  isDirty: true,
  unsyncable: false,
};

export const UNSYNCABLE_WORDS: UnsyncedEditsSnapshotEntry = {
  ...WORDS,
  unsyncable: true,
};

export interface Rig {
  readonly a: FakeRenderer;
  readonly b: FakeRenderer;
}

/**
 * The real boot with two windows: A, then B, the most recently used. Both
 * renderers have mounted (pushed their rows), so both can be asked.
 */
export async function bootTwoWindows(
  rowsA: ReadonlyArray<UnsyncedEditsSnapshotEntry>,
  rowsB: ReadonlyArray<UnsyncedEditsSnapshotEntry>,
): Promise<Rig> {
  const { runDesktopStartup } = await import("../desktop-startup");
  await runDesktopStartup();
  expect(shell.connectorAttemptRegistrations).toBe(1);
  const [first] = bootWindows();
  await invoke(RunnerHostInvoke.windowsRequestNew, first, null);
  const [windowA, windowB] = bootWindows();
  const a = new FakeRenderer(windowA, invoke);
  const b = new FakeRenderer(windowB, invoke);
  await a.push(rowsA);
  await b.push(rowsB);
  await invoke(RunnerHostInvoke.windowsRequestFocus, windowB, windowB.windowId);
  return { a, b };
}

export async function bootOneWindow(
  rows: ReadonlyArray<UnsyncedEditsSnapshotEntry>,
): Promise<FakeRenderer> {
  const { runDesktopStartup } = await import("../desktop-startup");
  await runDesktopStartup();
  expect(shell.connectorAttemptRegistrations).toBe(1);
  const [window] = bootWindows();
  const renderer = new FakeRenderer(window, invoke);
  await renderer.push(rows);
  return renderer;
}

/**
 * A window whose renderer never reports ready: nothing in it answers a quit's
 * fresh read, as with a workspace that is not up.
 */
export async function bootUnreadyWindow(): Promise<FakeRenderer> {
  const { runDesktopStartup } = await import("../desktop-startup");
  await runDesktopStartup();
  expect(shell.connectorAttemptRegistrations).toBe(1);
  const [window] = bootWindows();
  return new FakeRenderer(window, invoke);
}

const ACCOUNT_ID = "synthetic-account";

async function admissionOf(window: BootWindow): Promise<DesktopStateAdmission> {
  return (await invoke(
    RunnerHostInvoke.desktopStateAdmission,
    window,
  )) as DesktopStateAdmission;
}

/** The admission a window's account writes are made under, as its renderer reads it. */
export async function writeAdmission(window: BootWindow): Promise<number> {
  const admission = await admissionOf(window);
  return admission.writeAdmissionId ?? admission.admissionId;
}

/** The window loads the signed-in account's records, as its renderer does once mounted. */
export async function loadAccount(renderer: FakeRenderer): Promise<void> {
  const admission = await admissionOf(renderer.window);
  expect(
    await invoke(RunnerHostInvoke.desktopStateLoadAccount, renderer.window, {
      accountId: ACCOUNT_ID,
      admissionId: admission.admissionId,
      appliedClearRevision: admission.clearRevision ?? 0,
      requestId: `load-${renderer.window.windowId}`,
      importReport: { kind: "complete", values: {} },
      emailImport: null,
    }),
  ).toMatchObject({ kind: "loaded", accountId: ACCOUNT_ID });
}

/**
 * The person signs in from the window, which then loads their records: a
 * window's landing drafts are its account's, so only a window bound to the
 * signed-in account keeps any.
 */
export async function signIn(renderer: FakeRenderer): Promise<void> {
  expect(
    await invoke(RunnerHostInvoke.authSessionSet, renderer.window, {
      status: "signed-in",
      token: "synthetic-bearer",
      profile: {
        userId: ACCOUNT_ID,
        userName: "Synthetic account",
        email: "synthetic test identity",
      },
      credentialVersion: 0,
    }),
  ).toMatchObject({ outcome: "accepted" });
  await loadAccount(renderer);
}

/** Saves a new landing draft in the window, as its renderer does. */
export async function writeDraft(
  renderer: FakeRenderer,
  id: string,
): Promise<void> {
  const answer = await invoke(
    RunnerHostInvoke.perWindowStateUpdate,
    renderer.window,
    {
      landingAdmissionId: await writeAdmission(renderer.window),
      landingDraftEdits: [
        {
          kind: "create",
          clearRevision: 0,
          draft: {
            id,
            content: { type: "doc" },
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: false,
          },
        },
      ],
    },
  );
  expect(answer).not.toHaveProperty("landingRejected");
}

/**
 * Each case boots the whole app on real disk, which a loaded machine can slow
 * past the default 5 s. A wait polls for its condition until the case's own
 * budget runs out, never against a shorter clock of its own.
 */
export const BOOT_CASE_BUDGET_MS = 30_000;
export const UNTIL_SETTLED = { timeout: BOOT_CASE_BUDGET_MS - 5_000 } as const;

/** What the person ends up with once the quit has been decided. */
export async function quitOutcome(): Promise<"app quit" | "app stayed open"> {
  await vi.waitFor(() => {
    expect(shell.quitCompleted + shell.quitStayedOpen).toBeGreaterThan(0);
  }, UNTIL_SETTLED);
  return shell.quitCompleted > 0 ? "app quit" : "app stayed open";
}

/**
 * The per-test lifecycle of the boot: a fresh module graph and a reset
 * `shell` before each case, the original process fields restored after.
 */
export function useBootHarness(): void {
  vi.setConfig({ testTimeout: BOOT_CASE_BUDGET_MS });
  // The first import of the whole app is the slow part, and no case's to time.
  beforeAll(async () => {
    await import("../desktop-startup");
  }, 60_000);

  beforeEach(() => {
    sandbox.root = mkdtempSync(join(sandbox.base, "case-"));
    vi.resetModules();
    shell.windows.length = 0;
    shell.focused = false;
    shell.appListeners.clear();
    shell.ipcHandlers.clear();
    shell.nextWebContentsId = 1;
    shell.quitCompleted = 0;
    shell.quitRequests = 0;
    shell.connectorAttemptRegistrations = 0;
    shell.quitStayedOpen = 0;
    shell.installing = false;
    shell.closeWindowsBeforeUpdateQuit = false;
    shell.relocationMoves = 0;
    shell.dialogResponse = 0;
    shell.dialogDeferred = false;
    shell.dialogCalls.length = 0;
    shell.pendingDialogs.length = 0;
    shell.quitMode = "none";
    shell.hostRunning = false;
    shell.nativeTabWindows.clear();
    shell.captureStarted = 0;
    shell.captureHeld = null;
    shell.verdicts.length = 0;
    shell.stopRequests.length = 0;
    shell.modeWrites.length = 0;
    shell.serviceRefreshes = 0;
    shell.soundtrackFinishes = 0;
    shell.profileCaptures.length = 0;
    shell.profileCaptureHeld = null;
    shell.pageLoad = null;
    shell.launchAppLink = null;
    shell.appLinkHandler = null;
    shell.launchConnectorLink = null;
    shell.connectorLinkHandler = null;
    shell.syncListeners.clear();
  });

  afterEach(() => {
    for (const listener of shell.appListeners.get("will-quit") ?? [])
      listener();
    vi.useRealTimers();
    vi.clearAllMocks();
    if (originalPlatform !== undefined) {
      Object.defineProperty(process, "platform", originalPlatform);
    }
    if (originalResourcesPath === undefined) {
      Reflect.deleteProperty(process, "resourcesPath");
    } else {
      Object.defineProperty(process, "resourcesPath", originalResourcesPath);
    }
  });

  afterAll(() => {
    rmSync(sandbox.base, { recursive: true, force: true });
  });
}

/** Settles when the window actually goes away; subscribe before closing it. */
export function closed(window: BootWindow): Promise<void> {
  return new Promise((resolve) => {
    window.once("closed", () => {
      resolve();
    });
  });
}
