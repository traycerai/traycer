import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type { UnsyncedEditsSnapshotEntry } from "../../../ipc-contracts/app-lifecycle-types";
import { FakeRenderer, type BootWindow } from "./boot-fixtures";

// The real boot (`runDesktopStartup`): the real window registry, bridge,
// quit transaction and close handling run; only Electron, the OS and the host
// processes are replaced.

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

// Each case boots the whole app on real disk, which a loaded machine can slow
// past the default 5 s. A wait polls for its condition until the case's own
// budget runs out, never against a shorter clock of its own.
const BOOT_CASE_BUDGET_MS = 30_000;
const UNTIL_SETTLED = { timeout: BOOT_CASE_BUDGET_MS - 5_000 } as const;
vi.setConfig({ testTimeout: BOOT_CASE_BUDGET_MS });

const shell = vi.hoisted(() => ({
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
  // Windows that own embedded browser guests, and the capture that tears them
  // down (held open while `captureHeld` is set).
  nativeTabWindows: new Set<string>(),
  captureStarted: 0,
  captureHeld: null as Promise<void> | null,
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
    on: () => undefined,
    removeListener: () => undefined,
  },
  BrowserWindow: {
    getFocusedWindow: () => null,
    fromWebContents: () => null,
    getAllWindows: () => shell.windows,
  },
  webContents: { fromId: () => undefined },
  powerMonitor: {
    getSystemIdleTime: () => 0,
    getSystemIdleState: () => "active",
  },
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
      window.on("focus", () => {
        for (const other of bootWindows()) {
          if (other !== window) other.blur();
        }
      });
      shell.windows.push(window);
      return window;
    },
    loadMainWindow: () => Promise.resolve(),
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
  registerDeepLinkHandling: () => undefined,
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
    },
  };
});
const recordInstalledDesktopApp = vi.hoisted(() =>
  vi.fn(() => Promise.resolve()),
);
vi.mock("../../host/desktop-app-record", () => ({ recordInstalledDesktopApp }));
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
    writeQuitVerdict(): Promise<string> {
      return Promise.resolve("written");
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
vi.mock("../../host/host-removal-state", () => ({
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
        for (const window of [...(shell.windows as BootWindow[])]) {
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
// A signed-in boot reports desk presence: the real adapter runs, the request
// does not leave the test.
vi.mock("@traycer-clients/shared/host-client/desk-presence", () => ({
  postDeskPresenceViaHttp: () => Promise.resolve("ok"),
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
    sessions: null,
    preparation: null,
    flushRemotePartitions: async () => undefined,
  }),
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

function bootWindows(): readonly BootWindow[] {
  return shell.windows as BootWindow[];
}

function invoke(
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

const WORDS: UnsyncedEditsSnapshotEntry = {
  epicId: "epic-words",
  title: "Words no server has confirmed",
  queueSize: 3,
  isDirty: true,
  unsyncable: false,
};

const OTHER_WORDS: UnsyncedEditsSnapshotEntry = {
  epicId: "epic-other",
  title: "Other unconfirmed words",
  queueSize: 1,
  isDirty: true,
  unsyncable: false,
};

const UNSYNCABLE_WORDS: UnsyncedEditsSnapshotEntry = {
  ...WORDS,
  unsyncable: true,
};

interface Rig {
  readonly a: FakeRenderer;
  readonly b: FakeRenderer;
}

/**
 * The real boot with two windows: A, then B, the most recently used. Both
 * renderers have mounted (pushed their rows), so both can be asked.
 */
async function bootTwoWindows(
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

async function bootOneWindow(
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

/** What the person ends up with once the quit has been decided. */
async function quitOutcome(): Promise<"app quit" | "app stayed open"> {
  await vi.waitFor(() => {
    expect(shell.quitCompleted + shell.quitStayedOpen).toBeGreaterThan(0);
  }, UNTIL_SETTLED);
  return shell.quitCompleted > 0 ? "app quit" : "app stayed open";
}

// The first import of the whole app is the slow part, and no case's to time.
beforeAll(async () => {
  await import("../desktop-startup");
}, 60_000);

beforeEach(() => {
  sandbox.root = mkdtempSync(join(sandbox.base, "case-"));
  vi.resetModules();
  shell.windows.length = 0;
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
});

afterEach(() => {
  for (const listener of shell.appListeners.get("will-quit") ?? []) listener();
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

it("records the installed app beside the host, also with no host to manage", async () => {
  await bootOneWindow([]);
  expect(recordInstalledDesktopApp).toHaveBeenCalledExactlyOnceWith(
    `${sandbox.root}/host`,
  );
});

it("skips a destroyed page when broadcasting a window change", async () => {
  const { a, b } = await bootTwoWindows([], []);
  const send = vi.spyOn(b.window.webContents, "send");
  vi.spyOn(b.window.webContents, "isDestroyed").mockReturnValue(true);
  b.window.emitWebContents("destroyed");

  const before = a.window.messagesOn(RunnerHostEvent.windowsChange).length;
  a.window.hide();
  expect(a.window.messagesOn(RunnerHostEvent.windowsChange)).toHaveLength(
    before + 1,
  );
  expect(send).not.toHaveBeenCalled();
});

describe("quit with several windows", () => {
  it("asks the window that holds the words, and does not quit on a clean window's say-so", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userCancelled";

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("quits once the window that holds the words agrees to discard them", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("a window with none never answers for the window that still holds words", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";

    shell.quit();
    // B is the most recently used window; it is asked and answers `proceed`
    // from its own empty registry. A's question is the only thing that may
    // decide the quit: wait until either A is asked or the quit has gone ahead.
    await vi.waitFor(() => {
      expect(a.quitQuestions.length + shell.quitCompleted).toBeGreaterThan(0);
    }, UNTIL_SETTLED);
    expect(shell.quitCompleted).toBe(0);
    expect(a.quitQuestions).toHaveLength(1);

    await a.answerHeld("userCancelled");
    expect(await quitOutcome()).toBe("app stayed open");
    expect(b.holdsWords()).toBe(false);
  });

  // GUARD: one window holding words that is also the most recently used one
  // already gets the quit question today.
  it("GUARD: a single window holding words, the most recently used, is asked and can cancel the quit", async () => {
    const a = await bootOneWindow([WORDS]);
    a.answer = "userCancelled";

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(a.quitQuestions).toHaveLength(1);
  });

  // GUARD: no window holds words, so nothing is asked.
  it("GUARD: no window holds words, so the app quits without asking", async () => {
    const { a, b } = await bootTwoWindows([], []);

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
  });

  it("shows one aggregated modal in the MRU dirty window when two windows hold words", async () => {
    const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
    b.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(1);
    expect(b.quitAggregated).toEqual([true]);
    expect(b.quitEpicIds[0]).toEqual(["epic-words", "epic-other"]);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("picks the most recently focused dirty window when a third clean window was focused last", async () => {
    const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
    // Open a third clean window C and focus A -> B -> C so B is the MRU dirty window.
    await invoke(RunnerHostInvoke.windowsRequestNew, b.window, null);
    const windowC = bootWindows()[2];
    const c = new FakeRenderer(windowC, invoke);
    await c.push([]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      b.window,
      b.window.windowId,
    );
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      c.window,
      c.window.windowId,
    );
    b.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(c.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(1);
    expect(b.quitAggregated).toEqual([true]);
    expect(b.quitEpicIds[0]).toEqual(["epic-words", "epic-other"]);
  });

  it.each(["clears", "closes", "crashes"] as const)(
    "aggregated quit modal stays open when MRU clears locally, then withdraws and quits once the other dirty window %s",
    async (otherResolution) => {
      const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
      b.answer = "hold";

      shell.quit();
      await vi.waitFor(() => {
        expect(b.heldCount).toBe(1);
      }, UNTIL_SETTLED);
      expect(a.quitQuestions).toHaveLength(0);

      // Clearing MRU window B locally must not auto-proceed while A still holds words.
      await b.push([]);
      expect(shell.quitCompleted).toBe(0);
      expect(b.withdrawnRequestIds).toEqual([]);

      if (otherResolution === "clears") {
        await a.push([]);
      } else if (otherResolution === "closes") {
        a.window.destroy();
      } else {
        a.window.emitWebContents("render-process-gone");
      }

      expect(await quitOutcome()).toBe("app quit");
      expect(b.withdrawnRequestIds).toHaveLength(1);
      expect(shell.dialogCalls).toEqual([]);
    },
  );

  it("refreshes an open Quit modal in place when sibling B later reports a distinct unsyncable task Y and A drains", async () => {
    const siblingTaskY = {
      ...UNSYNCABLE_WORDS,
      epicId: "epic-sibling-y",
      title: "Sibling task Y",
    };
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";

    shell.quit();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    expect(a.quitAggregated).toEqual([true]);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId]]);

    // While A's Quit modal is open, sibling B reports distinct unsyncable task Y.
    await b.push([siblingTaskY]);
    expect(a.quitQuestions).toHaveLength(1);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId, siblingTaskY.epicId]]);

    // Window A drains cleanly: Quit must NOT auto-proceed while B holds Y, and
    // the open modal refreshes in place to name Y rather than stale X.
    await a.push([]);
    expect(shell.quitCompleted).toBe(0);
    expect(a.withdrawnRequestIds).toEqual([]);
    expect(a.quitQuestions).toHaveLength(1);
    expect(a.quitEpicIds).toEqual([[siblingTaskY.epicId]]);

    // Confirming "Quit and discard" after seeing Y proceeds cleanly.
    await a.answerHeld("userConfirmedDiscard");
    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toEqual([]);
  });

  it("cancels Quit when a stale discard click crosses an in-flight refresh introducing unseen sibling task Y", async () => {
    const siblingTaskY = {
      ...UNSYNCABLE_WORDS,
      epicId: "epic-sibling-unseen",
      title: "Unseen sibling task Y",
    };
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";

    shell.quit();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Drop the incoming refresh at A so A still displays only X (revision 0)
    // when sibling B reports unseen task Y.
    a.dropRefreshes = true;
    await b.push([siblingTaskY]);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Submitting discard from the stale X-only prompt must NOT discard Y unseen.
    await a.answerHeld("userConfirmedDiscard");
    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.quitCompleted).toBe(0);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("cancels Quit when task Y drains, refreshes A to [X], then Y re-dirties while the final refresh is dropped", async () => {
    const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
    b.answer = "hold";

    shell.quit();
    await vi.waitFor(() => {
      expect(b.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    expect(b.quitEpicIds).toEqual([[WORDS.epicId, OTHER_WORDS.epicId]]);

    // Task Y (OTHER_WORDS) drains -> refresh revision 1 delivers [WORDS] to B.
    await b.push([]);
    expect(b.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Now drop the final refresh while Y acquires fresh unsaved work (revision 2).
    b.dropRefreshes = true;
    await b.push([OTHER_WORDS]);
    expect(b.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Clicking Discard on the revision-1 [WORDS]-only prompt must NOT discard Y.
    await b.answerHeld("userConfirmedDiscard");
    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.quitCompleted).toBe(0);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("falls back to ambient snapshots on timeout with zero 'could not check' boxes", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.suppressFreshReply = true;
    b.suppressFreshReply = true;
    a.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(1);
    expect(b.quitQuestions).toHaveLength(0);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("skips a window that never mounted the lifecycle bridge and quits without a system box", async () => {
    const { runDesktopStartup } = await import("../desktop-startup");
    await runDesktopStartup();
    expect(bootWindows()).toHaveLength(1);

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toEqual([]);
  });

  it("cancelling Quit restores hidden window visibility and focus, keeps browser guests alive, and later Quit asks afresh", async () => {
    const { a, b } = await bootTwoWindows([], [WORDS]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    b.window.hide();
    shell.nativeTabWindows.add(b.window.windowId);
    b.answer = "userCancelled";

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(b.window.isVisible()).toBe(false);
    expect(b.window.isFocused()).toBe(false);
    expect(a.window.isVisible()).toBe(true);
    expect(a.window.isFocused()).toBe(true);
    expect(shell.captureStarted).toBe(0);

    shell.quitStayedOpen = 0;
    await b.push([WORDS, OTHER_WORDS]);
    b.answer = "userConfirmedDiscard";
    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(b.quitEpicIds.at(-1)).toEqual(["epic-words", "epic-other"]);
  });
});

type CloseTrigger =
  | "the window's own close (red button, window.close())"
  | "Window > Close";

const CLOSE_TRIGGERS: readonly CloseTrigger[] = [
  "the window's own close (red button, window.close())",
  "Window > Close",
];

function closeWindow(
  trigger: CloseTrigger,
  window: BootWindow,
): Promise<unknown> {
  if (trigger === "Window > Close") {
    return invoke(
      RunnerHostInvoke.windowsRequestClose,
      window,
      window.windowId,
    );
  }
  window.close();
  return Promise.resolve();
}

/** Settles when the window actually goes away; subscribe before closing it. */
function closed(window: BootWindow): Promise<void> {
  return new Promise((resolve) => {
    window.once("closed", () => {
      resolve();
    });
  });
}

describe("closing a window", () => {
  it.each(CLOSE_TRIGGERS)(
    "holds the close of a window that holds words, via %s",
    async (trigger) => {
      const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);

      await closeWindow(trigger, a.window);

      expect(a.window.isDestroyed()).toBe(false);
      // Its words are still there for the rest of the app to see.
      expect(
        await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, b.window),
      ).toEqual({ epics: [UNSYNCABLE_WORDS] });
    },
  );

  // GUARD: a window with no unconfirmed words closes as it always did. A
  // correct close may ask the window's renderer first, so this waits for the
  // window to actually go away.
  it.each(CLOSE_TRIGGERS)(
    "GUARD: closes a window that holds no words, via %s",
    async (trigger) => {
      const { b } = await bootTwoWindows([WORDS], []);
      const gone = closed(b.window);

      await closeWindow(trigger, b.window);
      await gone;

      expect(b.window.isDestroyed()).toBe(true);
      expect(b.quitQuestions).toHaveLength(0);
    },
  );

  describe("when the window's renderer never answers the fresh query", () => {
    it("a window whose last push held words stays alive and is asked", async () => {
      const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.suppressFreshReply = true;
      a.answer = "userCancelled";

      a.window.close();

      expect(a.window.isDestroyed()).toBe(false);
      await vi.waitFor(() => {
        expect(a.quitQuestions).toHaveLength(1);
      }, UNTIL_SETTLED);
      expect(a.window.isDestroyed()).toBe(false);
    });

    // GUARD: the same silence from a window whose last push held nothing is
    // not a reason to ask.
    it("GUARD: a window whose last push held nothing reaches closed with no question", async () => {
      const { b } = await bootTwoWindows([WORDS], []);
      b.suppressFreshReply = true;
      const gone = closed(b.window);

      b.window.close();
      await gone;

      expect(b.window.isDestroyed()).toBe(true);
      expect(b.quitQuestions).toHaveLength(0);
    });
  });

  it.each([
    { label: "Close anyway", response: 0, destroyed: true },
    { label: "Keep open", response: 1, destroyed: false },
  ])(
    "wedged dirty window falls back to one native prompt ($label) without touching sibling windows",
    async ({ response, destroyed }) => {
      const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.wedged = true;
      shell.dialogResponse = response;
      const gone = closed(a.window);

      a.window.close();

      await vi.waitFor(() => {
        expect(shell.dialogCalls).toHaveLength(1);
      }, UNTIL_SETTLED);
      if (destroyed) {
        await gone;
      } else {
        await vi.waitFor(() => {
          expect(a.window.isDestroyed()).toBe(false);
        }, UNTIL_SETTLED);
      }
      expect(a.window.isDestroyed()).toBe(destroyed);
      expect(b.window.isDestroyed()).toBe(false);
      expect(shell.dialogCalls).toHaveLength(1);
    },
  );

  it.each(["render-process-gone", "did-navigate"] as const)(
    "closes without a native box when the renderer emits %s while the close prompt is open",
    async (event) => {
      const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.answer = "hold";
      const gone = closed(a.window);

      a.window.close();
      await vi.waitFor(() => {
        expect(a.heldCount).toBe(1);
      }, UNTIL_SETTLED);

      a.window.emitWebContents(event);
      await gone;

      expect(a.window.isDestroyed()).toBe(true);
      expect(shell.dialogCalls).toEqual([]);
    },
  );

  it("cancelling a hidden window's close restores visibility and focus, keeps browser guests alive, and a later close asks afresh", async () => {
    const { a, b } = await bootTwoWindows([], [WORDS]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    b.window.hide();
    shell.nativeTabWindows.add(b.window.windowId);
    b.answer = "userCancelled";

    await invoke(
      RunnerHostInvoke.windowsRequestClose,
      a.window,
      b.window.windowId,
    );
    await vi.waitFor(() => {
      expect(b.answers).toEqual(["userCancelled"]);
      expect(b.window.isVisible()).toBe(false);
      expect(a.window.isFocused()).toBe(true);
    }, UNTIL_SETTLED);

    expect(b.window.isDestroyed()).toBe(false);
    expect(b.window.isVisible()).toBe(false);
    expect(b.window.isFocused()).toBe(false);
    expect(a.window.isVisible()).toBe(true);
    expect(a.window.isFocused()).toBe(true);
    expect(shell.captureStarted).toBe(0);

    await b.push([WORDS, OTHER_WORDS]);
    const gone = closed(b.window);
    b.answer = "userConfirmedDiscard";
    await vi.waitFor(async () => {
      await invoke(
        RunnerHostInvoke.windowsRequestClose,
        a.window,
        b.window.windowId,
      );
      expect(b.quitEpicIds.length).toBeGreaterThanOrEqual(2);
    }, UNTIL_SETTLED);
    await gone;
    expect(b.quitEpicIds.at(-1)).toEqual(["epic-words", "epic-other"]);
  });
});

describe("a relaunch", () => {
  /** What the macOS move-to-Applications prompt does once the person accepts. */
  async function acceptMoveToApplications(): Promise<void> {
    const resourcesPath = `${sandbox.root}/resources`;
    mkdirSync(resourcesPath, { recursive: true });
    writeFileSync(`${resourcesPath}/app-update.yml`, "");
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: resourcesPath,
      writable: true,
    });
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const { maybePromptRelocateToApplications } =
      await import("../../app/relocate-to-applications");
    await maybePromptRelocateToApplications();
  }

  it("Move to Applications relaunches immediately when only syncable/journaled words exist", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);

    await acceptMoveToApplications();

    expect(shell.relocationMoves).toBe(1);
    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
    // Only the initial "Move to Applications Folder" prompt showed.
    expect(shell.dialogCalls).toHaveLength(1);
  });

  it.each([
    { label: "Cancel", response: 0, moved: 0, quit: false },
    { label: "Move and discard", response: 1, moved: 1, quit: true },
  ])(
    "Move to Applications shows a relocation-specific native confirm for unsyncable work ($label)",
    async ({ response, moved, quit }) => {
      const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      shell.dialogDeferred = true;

      const movePromise = acceptMoveToApplications();
      await vi.waitFor(() => {
        expect(shell.pendingDialogs).toHaveLength(1);
      }, UNTIL_SETTLED);
      // Accept the initial "Move to Applications Folder" dialog.
      shell.pendingDialogs[0].resolve({ response: 0 });

      await vi.waitFor(() => {
        expect(shell.pendingDialogs).toHaveLength(2);
      }, UNTIL_SETTLED);
      expect(shell.dialogCalls[1]).toMatchObject({
        type: "warning",
        message: "Move to Applications and discard unsaved work?",
        buttons: ["Cancel", "Move and discard"],
        defaultId: 0,
        cancelId: 0,
      });
      shell.pendingDialogs[1].resolve({ response });
      await movePromise;

      expect(shell.relocationMoves).toBe(moved);
      expect(a.quitQuestions).toHaveLength(0);
      if (quit) {
        expect(await quitOutcome()).toBe("app quit");
      } else {
        expect(shell.quitCompleted).toBe(0);
      }
    },
  );

  it("Move to Applications aborts when a concurrent Quit is already in flight on entry", async () => {
    await bootTwoWindows([], []);
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);

    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);
    // Accept "Move to Applications Folder" while Host Quit is still in flight.
    shell.pendingDialogs[1].resolve({ response: 0 });
    await movePromise;

    expect(shell.relocationMoves).toBe(0);
    // Cancel Host Quit so no background quit leaks after the test.
    shell.pendingDialogs[0].resolve({ response: 2 });
    expect(await quitOutcome()).toBe("app stayed open");
  });

  it("Move to Applications aborts when a concurrent relaunch Quit starts while the clean check is running", async () => {
    const { a } = await bootTwoWindows([], []);
    a.suppressFreshReply = true;
    shell.dialogDeferred = true;

    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    // Accept Move; the relocation gate enters readCrossWindowUnsyncableReport.
    shell.pendingDialogs[0].resolve({ response: 0 });
    await vi.waitFor(() => {
      expect(
        a.window.messagesOn(RunnerHostEvent.getFreshUnsyncedSnapshot),
      ).toHaveLength(1);
    }, UNTIL_SETTLED);

    // A concurrent relaunch Quit raises quitting state before the check completes.
    shell.installing = true;
    shell.quit();
    await movePromise;

    expect(shell.relocationMoves).toBe(0);
    expect(await quitOutcome()).toBe("app quit");
  });

  it("Move to Applications aborts when a concurrent relaunch Quit starts while the unsyncable confirm is open", async () => {
    await bootTwoWindows([UNSYNCABLE_WORDS], []);
    shell.dialogDeferred = true;

    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);

    // Concurrent relaunch Quit starts while the native relocation confirm is open.
    shell.installing = true;
    shell.quit();
    shell.pendingDialogs[1].resolve({ response: 1 });
    await movePromise;

    expect(shell.relocationMoves).toBe(0);
    expect(await quitOutcome()).toBe("app quit");
  });

  it("cancels an update prompt if the requesting window closed during review", async () => {
    const { b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    b.suppressFreshReply = true;
    const install = invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    expect(
      b.window.messagesOn(RunnerHostEvent.getFreshUnsyncedSnapshot),
    ).toHaveLength(1);
    b.window.destroy();
    const readPage = vi.fn(() => {
      throw new TypeError("Object has been destroyed");
    });
    Object.defineProperty(b.window, "webContents", { get: readPage });

    await install;
    expect(readPage).not.toHaveBeenCalled();
    expect(shell.installing).toBe(false);
  });

  it("a direct installUpdate request asks in the window that asked using reviewOnly polling, and installs nothing once the person cancels", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    b.installAnswer = "userCancelled";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    // The update confirmation reaches the initiating window (B), carrying the
    // app-wide rows - A's retained Epic included - and nobody else is asked.
    expect(b.installPrompts).toEqual([{ epics: [UNSYNCABLE_WORDS] }]);
    expect(
      a.window.messagesOn(RunnerHostEvent.appUpdateInstallRequested),
    ).toHaveLength(0);
    expect(a.quitQuestions).toHaveLength(0);
    expect(a.freshReads.every((read) => read.reviewOnly)).toBe(true);
    expect(b.freshReads.every((read) => read.reviewOnly)).toBe(true);
    await vi.waitFor(() => {
      expect(b.answers).toEqual(["userCancelled"]);
    }, UNTIL_SETTLED);
    expect(
      await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, b.window),
    ).toEqual({ epics: [UNSYNCABLE_WORDS] });
    expect(shell.installing).toBe(false);
    expect(shell.quitRequests).toBe(0);
    expect(shell.quitCompleted).toBe(0);
  });

  it("confirming installUpdate proceeds in one click with no re-confirm loop and drains the renderer once on relaunch", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    // Even if window A misses the 500ms review poll, ambient rows still catch
    // its unsyncable work and confirming installs immediately with zero loop.
    a.suppressFreshReply = true;
    b.installAnswer = "userConfirmedDiscard";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(b.installPrompts).toEqual([{ epics: [UNSYNCABLE_WORDS] }]);
    expect(shell.dialogCalls).toEqual([]);
    // Exactly one teardown drain (reviewOnly: false) on relaunch, not two.
    const teardownDrains = b.freshReads.filter((read) => !read.reviewOnly);
    expect(teardownDrains).toHaveLength(1);
  });

  it("drains renderers once before native macOS quitAndInstall closes windows ahead of before-quit", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const { a, b } = await bootTwoWindows([], []);
    shell.closeWindowsBeforeUpdateQuit = true;
    let aDestroyedAtDrain: boolean | null = null;
    let bDestroyedAtDrain: boolean | null = null;
    a.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        aDestroyedAtDrain = a.window.isDestroyed();
      }
    });
    b.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        bDestroyedAtDrain = b.window.isDestroyed();
      }
    });

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(a.window.isDestroyed()).toBe(true);
    expect(b.window.isDestroyed()).toBe(true);
    expect(aDestroyedAtDrain).toBe(false);
    expect(bDestroyedAtDrain).toBe(false);
    expect(a.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
    expect(b.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
  });

  it("on Linux/Windows, defers the single renderer drain to before-quit after installDownloadedUpdate starts", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "linux",
    });
    const { a, b } = await bootTwoWindows([], []);
    let installingAtDrain: boolean | null = null;
    b.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        installingAtDrain = shell.installing;
      }
    });

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(installingAtDrain).toBe(true);
    expect(a.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
    expect(b.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
  });

  it("holds the exit gate across the macOS pre-install drain so an overlapping Restart request cannot start a second review or drain", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const { a, b } = await bootTwoWindows([], []);
    let drainRequestId: string | null = null;
    a.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        const requestId: unknown = Reflect.get(message.payload, "requestId");
        if (typeof requestId === "string") drainRequestId = requestId;
      }
    });
    // Let the initial reviewOnly poll answer, then pause the teardown drain on A.
    const originalPush = a.window.sent.length;
    a.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") === true
      ) {
        a.suppressFreshReply = true;
      }
    });

    const firstInstall = invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    await vi.waitFor(() => {
      expect(drainRequestId).not.toBeNull();
    }, UNTIL_SETTLED);
    expect(shell.installing).toBe(false);
    const reviewPollsBeforeOverlap = b.freshReads.filter(
      (read) => read.reviewOnly,
    ).length;

    // A second overlapping Restart while the pre-drain is held must be rejected
    // by the gate without running a second review or a second teardown drain.
    await invoke(RunnerHostInvoke.appUpdateInstall, a.window);
    expect(b.freshReads.filter((read) => read.reviewOnly).length).toBe(
      reviewPollsBeforeOverlap,
    );
    expect(b.freshReads.filter((read) => !read.reviewOnly).length).toBe(1);
    expect(a.window.sent.length).toBeGreaterThan(originalPush);

    // Finish the first pre-drain; the first install proceeds once.
    await invoke(RunnerHostInvoke.freshUnsyncedSnapshotResponse, a.window, {
      requestId: drainRequestId,
      snapshot: [],
    });
    await firstInstall;

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(b.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
  });

  it("releases the exit gate when the window holding the update prompt becomes unresponsive so Quit can proceed", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    b.installAnswer = "hold";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    await vi.waitFor(() => {
      expect(b.installPrompts).toHaveLength(1);
    }, UNTIL_SETTLED);
    expect(shell.installing).toBe(false);

    b.window.emitWebContents("unresponsive");
    expect(b.withdrawnRequestIds).toHaveLength(1);
    // Work in window A is untouched after the unresponsive update prompt aborts.
    expect(
      await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, a.window),
    ).toEqual({ epics: [UNSYNCABLE_WORDS] });

    // With the update prompt withdrawn and the null-scope gate released, Quit
    // is no longer blocked and reaches window A cleanly.
    a.answer = "userConfirmedDiscard";
    shell.quit();
    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(false);
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("prompts on both Restart and Move when a post-flush review reply surfaces an unstored cut that was non-unsyncable in ambient cache", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);
    // Ambient cache holds only syncable WORDS (as during an in-flight stalled
    // IDB write); the post-flush review reply promotes it to UNSYNCABLE_WORDS.
    a.rows = [UNSYNCABLE_WORDS];
    b.installAnswer = "userCancelled";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    expect(b.installPrompts).toEqual([{ epics: [UNSYNCABLE_WORDS] }]);
    expect(shell.installing).toBe(false);

    // Move to Applications sees the same post-flush unsyncable row and prompts.
    shell.dialogDeferred = true;
    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);
    expect(shell.dialogCalls[1]).toMatchObject({
      message: "Move to Applications and discard unsaved work?",
    });
    shell.pendingDialogs[1].resolve({ response: 0 });
    await movePromise;
    expect(shell.relocationMoves).toBe(0);
  });

  it.each(["render-process-gone", "did-navigate"] as const)(
    "installUpdate ignores a dirty window that emitted %s and installs without prompting",
    async (event) => {
      const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.window.emitWebContents(event);

      await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

      expect(await quitOutcome()).toBe("app quit");
      expect(shell.installing).toBe(true);
      expect(b.installPrompts).toEqual([]);
      expect(shell.dialogCalls).toEqual([]);
    },
  );

  // GUARD: today's rule - the update door asks only for work that can never
  // sync; a dirty session that can still drain installs with no prompt.
  it("GUARD: a direct installUpdate request with only work that can still sync installs without asking", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.installPrompts).toHaveLength(0);
  });

  // GUARD: nothing unconfirmed anywhere, so the move relaunches at once.
  it("GUARD: Move to Applications with no words anywhere relaunches without asking", async () => {
    const { a, b } = await bootTwoWindows([], []);

    await acceptMoveToApplications();

    expect(shell.relocationMoves).toBe(1);
    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
  });
});

describe("a renderer that acknowledges the close question and then wedges", () => {
  it("does not pop a second native prompt while a responsive user reads past 30s", async () => {
    const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    a.answer = "hold";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    a.window.close();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(shell.dialogCalls).toEqual([]);
    expect(a.heldCount).toBe(1);
    expect(a.window.isDestroyed()).toBe(false);

    await a.answerHeld("userCancelled");
    expect(shell.dialogCalls).toEqual([]);
    expect(a.window.isDestroyed()).toBe(false);
  });

  it("falls back to one native prompt if the window becomes unresponsive after acknowledging Close", async () => {
    const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    a.answer = "hold";
    shell.dialogResponse = 1;

    a.window.close();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);

    a.window.emitWebContents("unresponsive");
    await vi.waitFor(() => {
      expect(shell.dialogCalls).toHaveLength(1);
    }, UNTIL_SETTLED);
    expect(a.window.isDestroyed()).toBe(false);
  });

  it("does not leave the close stuck: a repeat close still reaches the person, and the window is never closed silently", async () => {
    const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    a.answer = "hold";
    // A native question, if main falls back to one, is answered "Keep open".
    shell.dialogResponse = 1;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    a.window.close();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    // The renderer is alive but never answers. Give main five minutes; no
    // unprompted native box fires while waiting.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(shell.dialogCalls).toEqual([]);
    const askedBefore = a.quitQuestions.length + shell.dialogCalls.length;

    a.window.close();

    await vi.waitFor(() => {
      expect(a.quitQuestions.length + shell.dialogCalls.length).toBeGreaterThan(
        askedBefore,
      );
    }, UNTIL_SETTLED);
    expect(shell.dialogCalls).toHaveLength(1);
    expect(a.window.isDestroyed()).toBe(false);
  });
});

describe("single-pass Host Quit commit", () => {
  it("approving Host Quit exits immediately with no post-approval system box", async () => {
    const { a, b } = await bootTwoWindows([], []);
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    await b.push([WORDS]);
    // Approve the Host Quit prompt: keep the host running and quit.
    shell.pendingDialogs[0].resolve({ response: 0 });

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toHaveLength(1);
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
  });
});

import { mountCanvasQuitEditor } from "@/components/canvas-artifact/__tests__/canvas-quit-editor-support";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  FreshUnsyncedSnapshotRequest,
  FreshUnsyncedSnapshotResponse,
} from "../../../ipc-contracts/app-lifecycle-types";

describe("words that change while the host question is open", () => {
  /** Quits, discards the words there are, and stops at the host question. */
  async function quitUpToHostQuestion(
    rows: readonly UnsyncedEditsSnapshotEntry[],
  ): Promise<FakeRenderer> {
    const a = await bootOneWindow(rows);
    a.answer = "userConfirmedDiscard";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;
    shell.quit();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    return a;
  }

  /** The app stayed open, and the next quit asks about these tasks. */
  async function expectNextQuitAsks(
    asked: FakeRenderer,
    epicIds: readonly string[],
  ): Promise<void> {
    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.quitCompleted).toBe(0);
    asked.answer = "userCancelled";
    shell.quitStayedOpen = 0;
    shell.quit();
    expect(await quitOutcome()).toBe("app stayed open");
    expect(asked.quitEpicIds.at(-1)).toEqual(epicIds);
    expect(asked.answers.at(-1)).toBe("userCancelled");
  }

  it.each([
    {
      change: "fewer edits wait",
      rows: [{ ...UNSYNCABLE_WORDS, queueSize: 2 }],
    },
    {
      change: "more edits wait",
      rows: [{ ...UNSYNCABLE_WORDS, queueSize: 4 }],
    },
    {
      change: "the title changes",
      rows: [{ ...UNSYNCABLE_WORDS, title: "Renamed" }],
    },
    {
      change: "another task has unsaved words",
      rows: [UNSYNCABLE_WORDS, { ...OTHER_WORDS, unsyncable: true }],
    },
  ])(
    '"Quit anyway" still quits when $change in an open window',
    async ({ rows }) => {
      const a = await quitUpToHostQuestion([UNSYNCABLE_WORDS]);
      expect(a.answers).toEqual(["userConfirmedDiscard"]);
      await a.push(rows);
      shell.pendingDialogs[0].resolve({ response: 0 });
      expect(await quitOutcome()).toBe("app quit");
      expect(a.quitQuestions).toHaveLength(1);
    },
  );

  it('"Quit anyway" does not cover the words of a window opened since', async () => {
    const a = await quitUpToHostQuestion([UNSYNCABLE_WORDS]);
    expect(a.answers).toEqual(["userConfirmedDiscard"]);
    await invoke(RunnerHostInvoke.windowsRequestNew, a.window, null);
    const opened = new FakeRenderer(bootWindows()[1], invoke);
    await opened.push([{ ...OTHER_WORDS, unsyncable: true }]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    shell.pendingDialogs[0].resolve({ response: 0 });
    await expectNextQuitAsks(a, [WORDS.epicId, OTHER_WORDS.epicId]);
  });

  it("does not quit over the first words, typed when there was nothing to ask about", async () => {
    const a = await quitUpToHostQuestion([]);
    expect(a.quitQuestions).toHaveLength(0);
    await a.push([UNSYNCABLE_WORDS]);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await expectNextQuitAsks(a, [WORDS.epicId]);
  });

  it("does not quit over words typed after the question closed because all was saved", async () => {
    const a = await bootOneWindow([UNSYNCABLE_WORDS]);
    a.answer = "hold";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;
    shell.quit();
    await vi.waitFor(() => {
      expect(a.quitQuestions).toHaveLength(1);
    }, UNTIL_SETTLED);
    await a.push([]);
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    await a.push([UNSYNCABLE_WORDS]);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await expectNextQuitAsks(a, [WORDS.epicId]);
  });
});

it(
  "protects a sibling canvas edit during the host quit decision",
  async () => {
    // The second window is MRU and therefore A, the host prompt recipient.
    const windows = await bootTwoWindows([], []);
    const a = windows.b;
    const b = windows.a;
    b.wedged = true; // Disable only FakeRenderer. The live bridge answers below.
    const epicId = "epic-1";
    const registry = getOpenEpicRegistry();
    const handle = openStoreForTest({
      epicId,
      userId: "editor-one",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    registry.acquireMounted(epicId, () => handle);
    await handle.flush();
    const reviews: FreshUnsyncedSnapshotResponse[] = [];
    const drains: FreshUnsyncedSnapshotResponse[] = [];
    const outstanding = new Map<string, boolean>();
    const bridge: {
      fresh: ((req: FreshUnsyncedSnapshotRequest) => void) | null;
      question: ((request: unknown) => void) | null;
    } = { fresh: null, question: null };
    const answers: unknown[] = [];
    const replies: Promise<unknown>[] = [];
    vi.stubGlobal("runnerHost", {
      appLifecycle: {
        setUnsyncedEditsSnapshot: (
          rows: readonly UnsyncedEditsSnapshotEntry[],
        ) => b.push(rows),
        onQuitRequested: (callback: (request: unknown) => void) => {
          bridge.question = callback;
          return {
            dispose: () => {
              bridge.question = null;
            },
          };
        },
        acknowledgeQuitRequest: (id: string) =>
          invoke(RunnerHostInvoke.acknowledgeQuitRequest, b.window, id),
        respondToQuitRequest: (answer: unknown) => {
          answers.push(answer);
          return invoke(
            RunnerHostInvoke.respondToQuitRequest,
            b.window,
            answer,
          );
        },
        onGetFreshUnsyncedSnapshot: (
          callback: (req: FreshUnsyncedSnapshotRequest) => void,
        ) => {
          bridge.fresh = callback;
          return {
            dispose: () => {
              bridge.fresh = null;
            },
          };
        },
        respondFreshUnsyncedSnapshot: (
          reply: FreshUnsyncedSnapshotResponse,
        ) => {
          const review = outstanding.get(reply.requestId);
          if (review === undefined) throw new Error("Unmatched exit reply");
          outstanding.delete(reply.requestId);
          (review ? reviews : drains).push(reply);
          const result = invoke(
            RunnerHostInvoke.freshUnsyncedSnapshotResponse,
            b.window,
            reply,
          );
          replies.push(result);
          return result;
        },
      },
    });
    b.window.onSend(({ channel, payload }) => {
      if (channel === RunnerHostEvent.quitRequested) bridge.question?.(payload);
      if (
        channel !== RunnerHostEvent.getFreshUnsyncedSnapshot ||
        !payload ||
        typeof payload !== "object"
      )
        return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string" || !bridge.fresh)
        throw new Error("No B responder");
      const reviewOnly = Reflect.get(payload, "reviewOnly") === true;
      outstanding.set(requestId, reviewOnly);
      bridge.fresh({ requestId, reviewOnly });
    });
    const asks: string[] = [];
    let prompt: PromiseWithResolvers<string>;
    a.window.onSend(({ channel, payload }) => {
      if (
        channel !== RunnerHostEvent.hostQuitRequest ||
        !payload ||
        typeof payload !== "object"
      )
        return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string") throw new Error("No host request id");
      asks.push(requestId);
      replies.push(
        invoke(RunnerHostInvoke.hostQuitAcknowledge, a.window, requestId),
      );
      prompt.resolve(requestId);
    });
    const canvas = mountCanvasQuitEditor(epicId);
    const draft = "Canvas words typed in B during Ask";
    try {
      expect(registry.getUnsyncedEdits()).toHaveLength(0);
      await invoke(RunnerHostInvoke.hostQuitListening, a.window, true);
      shell.quitMode = "ask";
      shell.hostRunning = true;
      shell.dialogDeferred = true;
      prompt = Promise.withResolvers<string>();
      shell.quit();
      const firstRequestId = await prompt.promise;
      expect(asks).toHaveLength(1);
      expect(shell.pendingDialogs).toHaveLength(0);
      expect(shell.quitCompleted).toBe(0);
      expect(
        a.freshReads.some((r) => r.reviewOnly && r.epicIds.length === 0),
      ).toBe(true);
      expect(reviews).toMatchObject([{ snapshot: [] }]);
      expect(canvas.readOnly()).toBe(false);
      canvas.editAndDrop(draft);
      expect(canvas.visibleNote(draft)).toBeTruthy();
      expect(canvas.text()).toBe(draft);
      expect(canvas.sent).toHaveLength(0);
      expect(b.holdsWords()).toBe(true);
      const keepHost = (requestId: string) =>
        invoke(RunnerHostInvoke.hostQuitRespond, a.window, {
          requestId,
          decision: { kind: "keep", remember: false },
        });
      await keepHost(firstRequestId);
      expect(await quitOutcome()).toBe("app stayed open");
      await Promise.all(replies);
      expect(drains).toMatchObject([
        {
          snapshot: [{ epicId, isDirty: true, unsyncable: true, queueSize: 0 }],
        },
      ]);
      expect(outstanding.size).toBe(0);
      expect(shell.quitCompleted).toBe(0);
      expect(a.quitQuestions).toHaveLength(0);
      expect(b.window.messagesOn(RunnerHostEvent.quitRequested)).toHaveLength(
        0,
      );
      expect(answers).toHaveLength(0);
      expect(shell.dialogCalls).toHaveLength(0);
      expect(b.window.isDestroyed()).toBe(false);
      expect(canvas.visibleNote(draft)).toBeTruthy();
      expect(canvas.text()).toBe(draft);
      expect(canvas.closed).toBe(false);
      expect(canvas.sent).toHaveLength(0);

      // The editor can still finish its write.
      canvas.reconnect();
      expect(canvas.sent).toMatchObject([
        { kind: "updateNote", noteId: "n1", patch: { text: draft } },
      ]);
      canvas.answer(draft);
      expect(canvas.text()).toBe(draft);
      expect(registry.getUnsyncedEdits()).toHaveLength(0);

      // A new quit, this time with explicit discard. A's row only becomes
      // unsyncable after consent, which covers it.
      const peer = {
        epicId,
        title: "Same task",
        isDirty: true,
        queueSize: 0,
        unsyncable: false,
      };
      await a.push([peer]);
      a.answer = "userConfirmedDiscard";
      shell.quitStayedOpen = 0;
      prompt = Promise.withResolvers<string>();
      shell.quit();
      const secondRequestId = await prompt.promise;
      expect(asks).toEqual([firstRequestId, secondRequestId]);
      expect(secondRequestId).not.toBe(firstRequestId);
      expect(a.answers).toEqual(["userConfirmedDiscard"]);
      await a.push([{ ...peer, unsyncable: true }]);
      await keepHost(secondRequestId);
      expect(await quitOutcome()).toBe("app quit");
      expect(a.quitQuestions).toHaveLength(1);
      expect(shell.quitCompleted).toBe(1);
      expect(shell.dialogCalls).toHaveLength(0);
      expect(reviews).toHaveLength(2);
      expect(drains).toHaveLength(2);
      expect(canvas.sent).toHaveLength(1);
    } finally {
      canvas.dispose();
      registry.disposeAll();
      vi.unstubAllGlobals();
    }
  },
  BOOT_CASE_BUDGET_MS,
);
