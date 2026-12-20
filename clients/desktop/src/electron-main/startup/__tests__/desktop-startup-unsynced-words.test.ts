import { EventEmitter } from "node:events";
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
    fromWebContents: () => null,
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
vi.mock("../../app/shortcuts", () => ({
  getRegisteredAccelerator: () => null,
  initGlobalShortcutsRegistry: () => undefined,
  onGlobalShortcutsChange: () => () => undefined,
  reconcileGlobalShortcuts: () =>
    Promise.resolve({ sequence: 0, statuses: {} }),
}));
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
        sender: Object.assign(new EventEmitter(), {
          id: window.webContents.id,
        }),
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
  workRevision: "words-1",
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
      ).toEqual({ epics: [UNSYNCABLE_WORDS], otherWindowsUnknown: false });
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

  it("Move to Applications is vetoed before the move when a window holds words", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userCancelled";

    await acceptMoveToApplications();
    // The veto comes before Electron's move: no move has been started.
    expect(shell.relocationMoves).toBe(0);
    await vi.waitFor(() => {
      expect(a.answers).toEqual(["userCancelled"]);
    }, UNTIL_SETTLED);

    expect(shell.relocationMoves).toBe(0);
    expect(shell.quitCompleted).toBe(0);
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("a direct installUpdate request asks in the window that asked, and installs nothing once the person cancels", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    b.installAnswer = "userCancelled";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    // The update confirmation reaches the initiating window (B), carrying the
    // app-wide rows - A's retained Epic included - and nobody else is asked.
    expect(b.installPrompts).toEqual([
      { epics: [UNSYNCABLE_WORDS], otherWindowsUnknown: false },
    ]);
    expect(
      a.window.messagesOn(RunnerHostEvent.appUpdateInstallRequested),
    ).toHaveLength(0);
    expect(a.quitQuestions).toHaveLength(0);
    // Cancelled: nothing was handed to the updater and the app is still open.
    // The app-wide check below is a round trip through every window, so by the
    // time it answers the cancelled install has had its say.
    await vi.waitFor(() => {
      expect(b.answers).toEqual(["userCancelled"]);
    }, UNTIL_SETTLED);
    expect(
      await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, b.window),
    ).toEqual({ epics: [UNSYNCABLE_WORDS], otherWindowsUnknown: false });
    expect(shell.installing).toBe(false);
    expect(shell.quitRequests).toBe(0);
    expect(shell.quitCompleted).toBe(0);
  });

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
    // The renderer is alive but never answers. Give main five minutes.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const askedBefore = a.quitQuestions.length + shell.dialogCalls.length;

    a.window.close();

    await vi.waitFor(() => {
      expect(a.quitQuestions.length + shell.dialogCalls.length).toBeGreaterThan(
        askedBefore,
      );
    }, UNTIL_SETTLED);
    expect(a.window.isDestroyed()).toBe(false);
  });
});

describe("words that appear after the last unsynced check", () => {
  it("a quit is not decided on a stale answer when a window acquires words while the host question is open: the one system box shows and Cancel keeps the app open", async () => {
    const { a, b } = await bootTwoWindows([], []);
    b.answer = "userCancelled";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    // Both windows were clean, so the gate passed, and the host question (main
    // asks it natively here: no window listens for the modal) is now open.
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    await b.push([WORDS]);
    // The person approves the host question: keep the host running and quit.
    shell.pendingDialogs[0].resolve({ response: 0 });

    // The last check finds words nobody was asked about, so the attempt shows
    // the one system box instead of quitting on the earlier clean answer.
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);
    expect(shell.dialogCalls.at(-1)).toMatchObject({
      type: "warning",
      message: "Traycer could not check for unsaved changes.",
      buttons: ["Quit anyway", "Cancel"],
    });
    expect(shell.quitCompleted).toBe(0);
    shell.pendingDialogs[1].resolve({ response: 1 });

    expect(await quitOutcome()).toBe("app stayed open");
    expect(a.quitQuestions).toHaveLength(0);
  });

  it("a window that acquires words after the last read is asked, or stays open, before its browser sessions are torn down", async () => {
    const { b } = await bootTwoWindows([], []);
    b.answer = "hold";
    shell.nativeTabWindows.add(b.window.windowId);
    // The window reads as clean, and the person types the instant after.
    b.typeAfterFreshReply = [WORDS];

    b.window.close();
    await vi.waitFor(() => {
      expect(b.quitQuestions.length > 0 || b.window.isDestroyed()).toBe(true);
    }, UNTIL_SETTLED);
    // Teardown may only follow the last answer.
    expect(shell.captureStarted).toBe(0);
    expect(b.window.isDestroyed()).toBe(false);
    await vi.waitFor(() => {
      expect(b.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    await b.answerHeld("userCancelled");
    // A close made while the refused one is still finishing only joins it, so
    // the person's question reaching them again is the settle point.
    await vi.waitFor(() => {
      b.window.close();
      expect(b.heldCount).toBe(1);
    }, UNTIL_SETTLED);

    expect(shell.captureStarted).toBe(0);
    expect(b.window.isDestroyed()).toBe(false);
  });
});
