import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dialog } from "electron";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import {
  hostSignInKey,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import type { FatalErrorDetails } from "@traycer/protocol/framework/index";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetNegotiatedStreamVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  makeStubSocketFactory,
  type StubStreamWebSocket,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import {
  DesktopStateService,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import { ConnectorReturnInbox } from "../../ipc/connector-return-ipc";
import type { DraftImageLedger } from "../../draft-images/draft-image-store";
import { appIconBadgeWindows } from "../../windows/app-icon-badge-windows";
import { PerWindowState } from "../../windows/per-window-state";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import {
  WindowRegistry,
  type RegistryManagedWindow,
} from "../../windows/window-registry";

// `createMruWindowProxy` is the real, exported production proxy that backs
// both the tray ("Open Traycer") and the global summon shortcut (decision 10
// in the tech plan: the summon action resolves via `focusMru()`, not the
// registry's first-inserted record). Prior review coverage rebuilt an
// identical-looking copy of this proxy rather than importing it, so breaking
// the real wiring or the real proxy wouldn't have failed that test. This
// suite imports the genuine `desktop-startup.ts` module and drives the real
// proxy against a real `WindowRegistry`.
//
// Startup tests stub Electron and the platform services. The host-token cases
// run the real startup wiring and stores against temporary files, stopping
// after main builds its host-token source.
const startupPaths = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
  app: {
    getName: () => "Traycer",
    getPath: () => startupPaths.userData,
    getVersion: () => "0.0.0-test",
    on: () => undefined,
    exit: () => undefined,
    whenReady: () => Promise.resolve(),
    dock: null,
  },
  dialog: {
    showErrorBox: () => undefined,
    showMessageBox: () => Promise.resolve({ response: 0 }),
  },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
}));

vi.mock("../../app/about", () => ({
  configureNativeAboutPanel: () => undefined,
}));
vi.mock("../../app/jumplist-commands", () => ({
  findJumplistCommandInArgv: () => null,
  registerJumplistCommandHandling: () => undefined,
}));
vi.mock("../../auth/deep-link", () => ({
  registerDeepLinkHandling: () => undefined,
}));
vi.mock("../../windows/window-factory", () => ({
  createMainWindow: () => ({
    on: () => undefined,
    webContents: { id: 1 },
  }),
  loadMainWindow: () => Promise.resolve(),
}));
vi.mock("../../tray/tray", () => ({
  DesktopTrayController: class {},
  resolveTrayIconPath: () => "",
  buildTrayAssetContext: () => ({}),
  loadTrayIconImage: () => Promise.resolve({}),
}));
vi.mock("../../host/host-lifecycle", () => ({
  HostLifecycle: class {
    on(): void {}
    bootstrap(): Promise<void> {
      return Promise.resolve();
    }
  },
}));
vi.mock("../../host/host-paths", () => ({
  getHostFsLayout: () => ({}),
  labelForEnvironment: () => "",
}));
vi.mock("../../ipc/host-management-ipc", () => ({
  onHostRegistryUpdateStateChange: () => () => undefined,
  refreshRegistryUpdateState: () => Promise.resolve({}),
  setActiveEnvironment: () => undefined,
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
vi.mock("../update-install-quit", () => ({
  runUpdateInstallQuitSequence: () => undefined,
}));
vi.mock("../../ipc/register-runner-ipc", () => ({
  RunnerIpcBridge: class {
    disposeFns: Array<() => void> = [];
    install(): void {}
    fanOut(): void {}
    refreshBrowserDisplayScale(): void {}
    warmBearerKeys(): void {}
    installDesktopState(): void {}
    installDraftImages(): void {}
    installUndeliveredSends(): void {}
    installPendingLandingReturn(): void {}
    installLandingSends(): void {}
    installHostLifecycle(): void {}
    safeSendToWindow(): void {}
    dispose(): void {}
  },
}));
vi.mock("../../app/updater", () => ({
  checkForUpdatesAfterResume: () => undefined,
  checkForUpdatesNow: () => Promise.resolve(),
  installAutoUpdater: () => Promise.resolve(),
  isInstallingUpdate: () => false,
}));
vi.mock("../../app/relocate-to-applications", () => ({
  isUpdateBlockedByLocation: () => false,
  maybePromptRelocateToApplications: () => Promise.resolve(),
  registerRelocationExitGate: () => () => undefined,
  UPDATE_BLOCKED_LOCATION_REASON: "blocked",
}));
vi.mock("../../windows/desktop-state-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../windows/desktop-state-store")>();
  return {
    ...actual,
    resolveDesktopStateFilePath: () =>
      join(startupPaths.userData, "desktop-windows.json"),
  };
});
// The token tests stop startup before quit wiring can dispose image maintenance.
vi.mock("../../draft-images/draft-image-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../draft-images/draft-image-store")
  >()),
  DraftImageStore: class {
    load(): Promise<void> {
      return Promise.resolve();
    }
    registerPersistedImageRootSource(source: () => Iterable<string>): void {
      startupWiring.persistedImageRootSources.push(source);
    }
  },
}));
const zoomListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("../../windows/window-zoom", () => ({
  createWindowZoomController: () => ({
    getZoomFactor: () => 1,
    onChange: (listener: () => void) => {
      zoomListeners.add(listener);
      return () => zoomListeners.delete(listener);
    },
  }),
  loadInitialZoomPercentSync: () => 100,
  zoomPercentToFactor: () => 1,
}));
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
interface StartupAuthSnapshot {
  readonly status: "signed-in" | "signed-out" | "signing-in" | "unverified";
  readonly token: string | null;
  readonly profile: {
    readonly userId: string;
    readonly userName: string;
    readonly email: string;
  } | null;
}

const capturedAuthSessions = vi.hoisted(() => {
  const sessions: Array<{
    set(snapshot: StartupAuthSnapshot): void;
    setVerified(snapshot: StartupAuthSnapshot, generation: number): boolean;
    beginSet(): number;
    get(): { readonly token: string | null };
    endRemovedToken(accountId: string, token: string): boolean;
  }> = [];
  return { sessions };
});

// The sources `runDesktopStartup` built, and whether the next startup builds
// its credentials store (so it runs on to the lifecycle policy store) or
// stops at it, as every other case here wants.
const startupWiring = vi.hoisted(() => ({
  hostTokenSources: [] as Array<
    import("@traycer-clients/shared/auth/host-token-source").HostTokenSource
  >,
  persistedImageRootSources: [] as Array<() => Iterable<string>>,
  constructCredentialsStore: false,
  constructLifecycleStore: false,
}));

function persistedImageRootSource(
  hash: string,
): (() => Iterable<string>) | undefined {
  return startupWiring.persistedImageRootSources.find((source) => {
    try {
      return [...source()].includes(hash);
    } catch {
      return false;
    }
  });
}

vi.mock("../../auth/desktop-auth-session", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../auth/desktop-auth-session")>();
  return {
    ...actual,
    DesktopAuthSession: class extends actual.DesktopAuthSession {
      constructor() {
        super();
        capturedAuthSessions.sessions.push(this);
      }
    },
  };
});
vi.mock("../../app/support", () => ({
  DesktopSupportService: class {},
}));
vi.mock("../../menu/menu-controller", () => ({
  MenuController: class {
    install(): void {}
    dispose(): void {}
  },
}));
vi.mock("../window-initial-route", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../window-initial-route")>();
  return {
    ...actual,
    initialRouteForWindowSnapshot: () => null,
  };
});
vi.mock("../shell-quit-state", () => ({
  ShellQuitState: class {
    markQuitting(): void {}
    resetQuitting(): void {}
  },
}));
vi.mock("../activate-window-plan", () => ({
  planActivateWithoutLiveWindow: () => ({ kind: "blank" }),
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
vi.mock("../../app/spell-check", () => ({
  enableSpellCheck: () => undefined,
}));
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
vi.mock("../../../ipc-contracts/ipc-channels", () => ({
  RunnerHostEvent: {},
}));
vi.mock("../../config/desktop-config", () => ({
  resolveDesktopConfig: () => ({
    environment: "dev",
    isDev: true,
    iconPath: "",
    preloadPath: "",
    authnBaseUrl: "",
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
vi.mock("../../../config", () => ({
  DESKTOP_APP_NAME: "Traycer",
  isDevBuild: true,
}));
vi.mock("../../app/update-preferences", () => ({
  hydrateUpdatePreferences: () => Promise.resolve({}),
}));
vi.mock("@traycer-clients/shared/host-lock/data-migration-admission", () => ({
  admitClientProcess: () => Promise.resolve({ kind: "admitted" }),
}));
vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  return {
    ...actual,
    currentDataRootResolution: () => ({
      kind: "default" as const,
      root: "/tmp/traycer-test-data-root",
    }),
  };
});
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
vi.mock("../../auth/file-token-store", () => ({
  FileTokenStore: class {
    constructor() {
      if (!startupWiring.constructCredentialsStore) {
        throw new Error("stop-after-released-host-listener");
      }
    }
  },
}));
// Real past the lifecycle store, which only the app zoom case gets past.
vi.mock("../../host/host-controller", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/host-controller")>()),
  HostController: class {
    onMutationProgress(): void {}
    quiesce(): void {}
  },
}));
vi.mock("../../host/host-lifecycle-transitions", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../host/host-lifecycle-transitions")
  >()),
  HostLifecycleService: class {
    holdLaneOnLaunchPresence(): Promise<void> {
      return Promise.resolve();
    }
    startObserving(): void {}
    dispose(): void {}
  },
}));
vi.mock("../../ipc/connector-attempt-ipc", () => ({
  registerConnectorAttemptIpc: () => undefined,
}));
vi.mock("../../host/host-lifecycle-policy", () => ({
  HostLifecyclePolicyStore: class {
    constructor() {
      if (!startupWiring.constructLifecycleStore) {
        throw new Error("stop-after-host-token-source");
      }
    }
    readPolicy(): Promise<{ mode: string; rev: number }> {
      return Promise.resolve({ mode: "managed", rev: 0 });
    }
  },
}));
vi.mock(
  "@traycer-clients/shared/auth/host-token-source",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/auth/host-token-source")
      >();
    return {
      ...actual,
      createHostTokenSource: (
        deps: Parameters<typeof actual.createHostTokenSource>[0],
      ) => {
        const source = actual.createHostTokenSource(deps);
        startupWiring.hostTokenSources.push(source);
        return source;
      },
    };
  },
);
// In memory, running any check main hands the file before each change.
vi.mock("@traycer-clients/shared/auth/host-token-file", async () => {
  const { createMemoryHostTokenPersistence } =
    await import("@traycer-clients/shared/auth/host-token-source");
  return {
    createHostTokenFilePersistence: (options: {
      readonly beforeChange: (() => Promise<void>) | undefined;
    }) => {
      const memory = createMemoryHostTokenPersistence();
      const persistence: typeof memory = {
        load: () => memory.load(),
        update: async (change) => {
          if (options.beforeChange !== undefined) await options.beforeChange();
          return memory.update(change);
        },
      };
      return persistence;
    },
  };
});
vi.mock(
  "@traycer-clients/shared/host-transport/remote/grant-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/grant-client")
      >();
    return { ...actual, mintHostTokenViaHttp: vi.fn() };
  },
);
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

class FakeRegistryWindow implements RegistryManagedWindow {
  readonly webContents: { readonly id: number };
  private readonly listeners = new Map<string, Set<() => void>>();
  private destroyed = false;
  private visible = false;
  private minimized = false;
  focusCalls = 0;
  showCalls = 0;
  restoreCalls = 0;

  constructor(webContentsId: number) {
    this.webContents = { id: webContentsId };
  }

  close(): void {
    this.destroyed = true;
    this.emit("closed");
  }
  destroy(): void {
    this.destroyed = true;
    this.emit("closed");
  }
  focus(): void {
    this.focusCalls += 1;
    this.emit("focus");
  }
  getTitle(): string {
    return "";
  }
  isMaximized(): boolean {
    return false;
  }
  minimize(): void {
    this.minimized = true;
  }
  maximize(): void {}
  unmaximize(): void {}
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isFocused(): boolean {
    return false;
  }
  isVisible(): boolean {
    return this.visible;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  show(): void {
    this.showCalls += 1;
    this.visible = true;
    this.emit("show");
  }
  restore(): void {
    this.restoreCalls += 1;
    this.minimized = false;
  }
  on(event: string, listener: () => void): void {
    const bucket = this.listeners.get(event) ?? new Set<() => void>();
    bucket.add(listener);
    this.listeners.set(event, bucket);
  }
  off(event: string, listener: () => void): void {
    this.listeners.get(event)?.delete(listener);
  }
  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener();
    }
  }
}

// The desktop config keeps call history across tests (`clearMocks: false`), and
// several cases run the real startup: each case counts only its own calls.
beforeEach(async () => {
  startupPaths.userData = await mkdtemp(join(tmpdir(), "traycer-startup-"));
  startupWiring.persistedImageRootSources.splice(0);
  vi.clearAllMocks();
});

afterEach(async () => {
  await rm(startupPaths.userData, { recursive: true, force: true });
});

describe("createMruWindowProxy (decision 10) - real production proxy", () => {
  let createMruWindowProxy: (typeof import("../desktop-startup"))["createMruWindowProxy"];

  // The first import of `desktop-startup` loads its whole sibling module
  // graph, which can outlast the default 5 s test timeout on a loaded machine
  // (about 160 ms unloaded). 30 s is roughly 200x the unloaded load, so only
  // a hung import, not machine load, can reach it.
  beforeAll(async () => {
    ({ createMruWindowProxy } = await import("../desktop-startup"));
  }, 30_000);

  it("focuses the most-recently-used window, not the first- or last-inserted one", async () => {
    let nextWebContentsId = 1;
    const created: FakeRegistryWindow[] = [];
    const registry = new WindowRegistry<FakeRegistryWindow>({
      createWindow: () => {
        const window = new FakeRegistryWindow(nextWebContentsId);
        nextWebContentsId += 1;
        created.push(window);
        return window;
      },
      loadWindow: async () => undefined,
    });

    const windowA = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    const windowC = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    const windowB = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    const [fakeA, fakeC, fakeB] = created;

    // Insertion order is A (first), C, B (last). Focus A, then B, then C
    // last, so the final MRU is C - neither the first-inserted window (A)
    // nor the last-inserted one (B), so only real MRU tracking explains
    // focusing C here.
    registry.focusById(windowA);
    registry.focusById(windowB);
    registry.focusById(windowC);
    expect(registry.mostRecentlyFocusedId()).toBe(windowC);

    const proxy = createMruWindowProxy(registry);

    const focusCallsBefore = {
      a: fakeA.focusCalls,
      b: fakeB.focusCalls,
      c: fakeC.focusCalls,
    };
    proxy.focus();

    expect(fakeC.focusCalls).toBe(focusCallsBefore.c + 1);
    expect(fakeA.focusCalls).toBe(focusCallsBefore.a);
    expect(fakeB.focusCalls).toBe(focusCallsBefore.b);
  });

  it("reflects the current MRU window's live visibility/minimized state and reports destroyed once nothing is registered", async () => {
    let nextWebContentsId = 100;
    const registry = new WindowRegistry<FakeRegistryWindow>({
      createWindow: () => {
        const window = new FakeRegistryWindow(nextWebContentsId);
        nextWebContentsId += 1;
        return window;
      },
      loadWindow: async () => undefined,
    });

    const proxy = createMruWindowProxy(registry);
    expect(proxy.isDestroyed()).toBe(true);

    const windowId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    expect(proxy.isDestroyed()).toBe(false);
    expect(proxy.isVisible()).toBe(false);

    proxy.show();
    expect(proxy.isVisible()).toBe(true);

    await registry.closeById(windowId);
    expect(proxy.isDestroyed()).toBe(true);
  });

  it("counts the window on the app icon again when the tray or the summon shortcut shows it after a close to the tray", async () => {
    let nextWebContentsId = 200;
    const registry = new WindowRegistry<FakeRegistryWindow>({
      createWindow: () => {
        const window = new FakeRegistryWindow(nextWebContentsId);
        nextWebContentsId += 1;
        return window;
      },
      loadWindow: async () => undefined,
    });
    const windowId = await registry.create({
      initialRoute: "/",
      beforeLoad: null,
    });
    // No window events wired: a macOS window shown while covered or with the
    // screen locked gets neither `show` nor `focus`.
    appIconBadgeWindows.track(windowId);
    appIconBadgeWindows.setCount(windowId, 4);
    const proxy = createMruWindowProxy(registry);
    proxy.show();
    expect(appIconBadgeWindows.snapshot().count).toBe(4);
    appIconBadgeWindows.hidden(windowId);
    expect(appIconBadgeWindows.snapshot().count).toBe(0);

    proxy.show();

    expect(appIconBadgeWindows.snapshot().count).toBe(4);
    appIconBadgeWindows.forget(windowId);
  });
});

describe("runPreReady - scheme/crash-reporter ordering", () => {
  it("registers the crash reporter before the app scheme, so Sentry's raw protocol.registerSchemesAsPrivileged call cannot discard app's privileges", async () => {
    const { runPreReady } = await import("../desktop-startup");
    const { initCrashReporter } = await import("../../app/crash-reporter");
    const { registerAppScheme } = await import("../../app/app-protocol");
    const { SandboxArtifactServer } =
      await import("../../app/sandbox-artifact-server");

    runPreReady({
      sandboxArtifacts: new SandboxArtifactServer(() => false),
      config: {
        environment: "dev",
        isDev: true,
        iconPath: "",
        dockIconPath: "",
        preloadPath: "",
        authnBaseUrl: "",
      },
      pendingAuthReturnSignal: false,
      connectorReturns: new ConnectorReturnInbox(),
      bridge: null,
    });

    expect(initCrashReporter).toHaveBeenCalledTimes(1);
    expect(registerAppScheme).toHaveBeenCalledTimes(1);
    const crashReporterOrder =
      vi.mocked(initCrashReporter).mock.invocationCallOrder[0];
    const appSchemeOrder =
      vi.mocked(registerAppScheme).mock.invocationCallOrder[0];
    expect(crashReporterOrder).toBeLessThan(appSchemeOrder);
  });
});

const RELEASED_HOST_ID = "desktop-startup-released-host";
const PROBE_DECLINE_HOST_ID = "desktop-startup-probe-decline-host";
const RELEASED_USER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const RELEASED_HOST_TOKEN = "desktop-host-token";
const RELEASED_SIGN_IN = "desktop-person-sign-in";
const RELEASED_WAIT = { interval: 10 };
const startupClients: WsStreamClient<typeof hostStreamRpcRegistry>[] = [];

function startupReleasedRefusal(): {
  readonly kind: "fatalError";
  readonly details: FatalErrorDetails;
} {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason: "released-host-token-refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function startupProbeDeclined(): {
  readonly kind: "fatalError";
  readonly details: FatalErrorDetails;
} {
  return {
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason: "the host has not admitted this sign-in",
      doorReason: "not_admitted",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function readStartupFrame(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("frame was not an object");
  }
  const frame: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    frame[key] = entry;
  }
  return frame;
}

function openStartupStream(
  hostToken: string | null,
  hostId: string,
): {
  readonly sockets: StubStreamWebSocket[];
  readonly client: WsStreamClient<typeof hostStreamRpcRegistry>;
} {
  const { factory, sockets } = makeStubSocketFactory();
  const client = new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => ({
      hostId,
      websocketUrl: "ws://127.0.0.1:9/rpc",
    }),
    hostId,
    bearer: () =>
      hostToken === null
        ? null
        : new MutableBearerLease(hostToken, RELEASED_USER_ID),
    userId: RELEASED_USER_ID,
    releasedSignOn: {
      signIn: () => new MutableBearerLease(RELEASED_SIGN_IN, RELEASED_USER_ID),
      recovery: null,
      hostTokenUnobtainable: () => hostToken === null,
      ownerSignInEligible: () => hostToken === null,
      heldTokenRefused: () => false,
      forgetHeldRefusal: () => undefined,
      mayPresentSignIn: () => true,
      hosts: processReleasedHosts,
    },
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
  startupClients.push(client);
  client.subscribe("git.subscribeStatus", {
    hostId,
    runningDir: "/repo",
    ignoreWhitespace: false,
    freshNonce: null,
  });
  return { sockets, client };
}

async function openStartupFrame(
  socket: StubStreamWebSocket,
): Promise<Record<string, unknown>> {
  socket.fireOpen();
  await vi.waitFor(
    () => expect(socket.textSent.length).toBeGreaterThan(0),
    RELEASED_WAIT,
  );
  return readStartupFrame(socket.textSent[0]);
}

async function admitStartupSignIn(): Promise<void> {
  const { sockets } = openStartupStream(RELEASED_HOST_TOKEN, RELEASED_HOST_ID);
  await vi.waitFor(
    () => expect(sockets.length).toBeGreaterThanOrEqual(1),
    RELEASED_WAIT,
  );
  const first = sockets[0];
  if (first === undefined) throw new Error("host-token dial missing");
  const refused = await openStartupFrame(first);
  expect(refused.token).toBe(RELEASED_HOST_TOKEN);
  first.fireText(startupReleasedRefusal());
  await vi.waitFor(
    () => expect(sockets.length).toBeGreaterThanOrEqual(2),
    RELEASED_WAIT,
  );
  const second = sockets[1];
  if (second === undefined) throw new Error("sign-in dial missing");
  const admitted = await openStartupFrame(second);
  expect(admitted.token).toBe(RELEASED_SIGN_IN);
  second.fireText({
    kind: "openAck",
    manifest: admitted.manifest,
    capabilities: ["credentialUpdate"],
  });
}

async function firstStartupOpenToken(): Promise<unknown> {
  const { sockets } = openStartupStream(RELEASED_HOST_TOKEN, RELEASED_HOST_ID);
  await vi.waitFor(
    () => expect(sockets.length).toBeGreaterThanOrEqual(1),
    RELEASED_WAIT,
  );
  const socket = sockets[0];
  if (socket === undefined) throw new Error("dial missing");
  const opened = await openStartupFrame(socket);
  return opened.token;
}

describe("released host memory across a desktop sign-out", () => {
  afterEach(() => {
    for (const client of startupClients.splice(0)) client.close("test-done");
    processReleasedHosts.forgetAll();
    capturedAuthSessions.sessions.splice(0);
    resetNegotiatedStreamVersions();
    resetNegotiatedManifests();
    vi.useRealTimers();
  });

  it("starts the next dial with the host-only token after the auth session signs out", async () => {
    await admitStartupSignIn();
    const startup = import("../desktop-startup").then((mod) =>
      mod.runDesktopStartup(),
    );
    await expect(startup).rejects.toThrow("stop-after-released-host-listener");
    const session = capturedAuthSessions.sessions[0];
    if (session === undefined) throw new Error("auth session missing");
    session.set({
      status: "signed-in",
      token: RELEASED_SIGN_IN,
      profile: {
        userId: RELEASED_USER_ID,
        userName: "person",
        email: "person@example.com",
      },
    });
    const token = session.get().token;
    if (token === null) throw new Error("missing committed bearer");
    session.endRemovedToken(RELEASED_USER_ID, token);
    expect(await firstStartupOpenToken()).toBe(RELEASED_HOST_TOKEN);
  });

  it("probes again after auth-session sign-out clears a declined probe", async () => {
    const first = openStartupStream(null, PROBE_DECLINE_HOST_ID);
    await vi.waitFor(
      () => expect(first.sockets).toHaveLength(1),
      RELEASED_WAIT,
    );
    const initialProbe = first.sockets[0];
    if (initialProbe === undefined) throw new Error("probe dial missing");
    const initialOpen = await openStartupFrame(initialProbe);
    expect(initialOpen.token).toBe(NO_HOST_TOKEN_PROBE);
    initialProbe.fireText(startupProbeDeclined());
    await vi.waitFor(() =>
      expect(
        processReleasedHosts.probeDeclined(
          RELEASED_USER_ID,
          PROBE_DECLINE_HOST_ID,
        ),
      ).toBe(true),
    );
    first.client.close("probe declined");

    const startup = import("../desktop-startup").then((mod) =>
      mod.runDesktopStartup(),
    );
    await expect(startup).rejects.toThrow("stop-after-released-host-listener");
    const session = capturedAuthSessions.sessions[0];
    if (session === undefined) throw new Error("auth session missing");
    session.set({
      status: "signed-in",
      token: RELEASED_SIGN_IN,
      profile: {
        userId: RELEASED_USER_ID,
        userName: "person",
        email: "person@example.com",
      },
    });
    const token = session.get().token;
    if (token === null) throw new Error("missing committed bearer");
    session.endRemovedToken(RELEASED_USER_ID, token);
    expect(
      processReleasedHosts.probeDeclined(
        RELEASED_USER_ID,
        PROBE_DECLINE_HOST_ID,
      ),
    ).toBe(false);
    const next = openStartupStream(null, PROBE_DECLINE_HOST_ID);
    await vi.waitFor(() => expect(next.sockets).toHaveLength(1), RELEASED_WAIT);
    const nextSocket = next.sockets[0];
    if (nextSocket === undefined) throw new Error("post-sign-out dial missing");
    expect((await openStartupFrame(nextSocket)).token).toBe(
      NO_HOST_TOKEN_PROBE,
    );
  });
});

describe("the sign-in main's host token source mints with", () => {
  const SIGN_IN = "desktop-main-verified-sign-in";
  const HOST_ID = "desktop-main-sign-in-host";
  const profile = {
    userId: RELEASED_USER_ID,
    userName: "person",
    email: "person@example.com",
  };
  const signedIn: StartupAuthSnapshot = {
    status: "signed-in",
    token: SIGN_IN,
    profile,
  };

  // Startup stops with desktop-windows.json still owed a write; it lands
  // before the case's folder is removed.
  const startedStores: DesktopStateStore[] = [];

  afterEach(async () => {
    for (const store of startedStores.splice(0)) await store.flush();
    startupWiring.constructCredentialsStore = false;
    startupWiring.hostTokenSources.splice(0);
    capturedAuthSessions.sessions.splice(0);
    vi.mocked(mintHostTokenViaHttp).mockReset();
  });

  async function startMain(): Promise<{
    readonly session: (typeof capturedAuthSessions.sessions)[number];
    readonly source: HostTokenSource;
  }> {
    startupWiring.constructCredentialsStore = true;
    vi.mocked(mintHostTokenViaHttp).mockResolvedValue({
      kind: "ok",
      token: { token: "minted-host-token", expiresAtMs: Date.now() + 600_000 },
    });
    const { runDesktopStartup } = await import("../desktop-startup");
    const load = vi.spyOn(DesktopStateStore.prototype, "load");
    try {
      await expect(runDesktopStartup()).rejects.toThrow(
        "stop-after-host-token-source",
      );
    } finally {
      for (const store of load.mock.contexts)
        if (store instanceof DesktopStateStore) startedStores.push(store);
      load.mockRestore();
    }
    const session = capturedAuthSessions.sessions[0];
    const source = startupWiring.hostTokenSources[0];
    if (session === undefined || source === undefined) {
      throw new Error("startup did not build the auth session and the source");
    }
    return { session, source };
  }

  const ask = { signal: null, owner: null } as const;

  it.each([
    { reason: "unreadable", says: "can't read your saved drafts and settings" },
    { reason: "newer", says: "A newer version of Traycer saved your drafts" },
  ] as const)(
    "tells the person that saved drafts stay hidden when the index is $reason",
    async ({ reason, says }) => {
      const onIndexFault = vi.spyOn(
        DesktopStateService.prototype,
        "onIndexFault",
      );
      const showMessageBox = vi.spyOn(dialog, "showMessageBox");
      try {
        await startMain();
        const listener = onIndexFault.mock.calls[0]?.[0];
        if (listener === undefined)
          throw new Error("startup does not hear of an unusable index");
        listener(reason);
        expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ message: expect.stringContaining(says) }),
        );
      } finally {
        onIndexFault.mockRestore();
        showMessageBox.mockRestore();
      }
    },
  );

  it.each([
    { found: "no file, as on a first start", file: null, copy: null, told: 0 },
    { found: "a damaged file", file: "half a file", copy: "whole", told: 0 },
    { found: "two damaged files", file: "half", copy: "half", told: 1 },
    { found: "only a damaged copy", file: null, copy: "half", told: 1 },
  ])(
    "tells the person about lost tabs $told times when it finds $found",
    async ({ file, copy, told }) => {
      const whole = JSON.stringify({ version: 2, windows: {}, ownership: [] });
      const files = [
        ["desktop-windows.json", file],
        ["desktop-windows-copy.json", copy === "whole" ? whole : copy],
      ] as const;
      for (const [name, text] of files)
        if (text !== null)
          await writeFile(join(startupPaths.userData, name), text);
      const showMessageBox = vi.spyOn(dialog, "showMessageBox");
      try {
        await startMain();
        expect(showMessageBox).toHaveBeenCalledTimes(told);
        for (const call of showMessageBox.mock.calls)
          expect(call).toEqual([
            expect.objectContaining({
              message: expect.stringContaining("couldn't read your open tabs"),
            }),
          ]);
      } finally {
        showMessageBox.mockRestore();
      }
    },
  );

  it("wires startup's real per-window state to verified account admissions", async () => {
    const followAccounts = vi.spyOn(PerWindowState.prototype, "followAccounts");
    try {
      const { session } = await startMain();
      const followCall = followAccounts.mock.calls[0];
      const perWindowState = followAccounts.mock.contexts[0];
      if (
        followCall === undefined ||
        !(perWindowState instanceof PerWindowState)
      ) {
        throw new Error("startup did not bind its per-window state");
      }
      const admissions = followCall[0];
      expect(admissions).toBeInstanceOf(DesktopStateAdmissions);
      expect(perWindowState.requiresLandingAdmission()).toBe(true);

      session.setVerified(signedIn, session.beginSet());
      expect(admissions.current().accountId).toBe(RELEASED_USER_ID);

      session.setVerified(
        {
          ...signedIn,
          profile: { ...profile, userId: "synthetic-account-b" },
        },
        session.beginSet(),
      );
      expect(admissions.current().accountId).toBe("synthetic-account-b");
    } finally {
      followAccounts.mockRestore();
    }
  });

  it("keeps an unclaimed and then A-owned hidden draft image through startup collection while B is mounted", async () => {
    const hash = createHash("sha256")
      .update("synthetic hidden draft image", "utf8")
      .digest("hex");
    const bytes = new TextEncoder().encode("synthetic hidden draft image");
    const windowId = "synthetic-window-a";
    const draftId = "synthetic-draft-a";
    const row = {
      id: draftId,
      content: {
        type: "doc",
        content: [{ type: "imageAttachment", attrs: { hash } }],
      },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: false,
    };
    await writeFile(
      join(startupPaths.userData, "desktop-windows.json"),
      JSON.stringify({
        version: 2,
        windows: {
          [windowId]: {
            revision: 1,
            epicTabs: [],
            activeTabId: null,
            canvasByTabId: {},
            landingDrafts: [row],
            activeLandingDraftId: draftId,
            tabStripLayout: null,
            activeRoute: `/draft/${draftId}`,
          },
        },
      }),
    );

    const followAccounts = vi.spyOn(PerWindowState.prototype, "followAccounts");
    const { session } = await startMain();
    const followCall = followAccounts.mock.calls[0];
    const perWindowState = followAccounts.mock.contexts[0];
    if (followCall === undefined || !(perWindowState instanceof PerWindowState))
      throw new Error("startup did not bind its per-window state");
    const admissions = followCall[0];
    const stopFollowing = followAccounts.mock.results[0]?.value;
    const actual = await vi.importActual<
      typeof import("../../draft-images/draft-image-store")
    >("../../draft-images/draft-image-store");
    let collector: InstanceType<typeof actual.DraftImageStore> | null = null;
    try {
      const rootSource = persistedImageRootSource(hash);
      expect(rootSource).toBeDefined();
      if (rootSource === undefined)
        throw new Error("startup image roots missing");

      const ledger: DraftImageLedger = {
        clearFence: () => ({
          revision: 0,
          generation: 0,
          cutoff: 0,
          imagesFrom: 0,
        }),
        legacyImageCollection: () => ({ held: false, pinLegacy: false }),
        indexSaved: () => true,
        onChange: () => () => undefined,
      };
      collector = new actual.DraftImageStore({
        directory: join(startupPaths.userData, "collector-images"),
        logger: { info: () => undefined, warn: () => undefined },
        ledger,
        clock: systemDesktopStateClock,
      });
      collector.registerPersistedImageRootSource(rootSource);
      await collector.load();
      await collector.put(hash, bytes, 0);

      expect(
        await collector.collect(async () => ({
          rooted: new Set<string>(),
          current: () => true,
        })),
      ).toEqual({ kind: "collected", hashes: [] });
      expect((await collector.get(hash)).bytes).toEqual(Buffer.from(bytes));

      session.setVerified(signedIn, session.beginSet());
      let admission = admissions.current();
      expect(
        admissions.bind(
          windowId,
          admission.admissionId,
          RELEASED_USER_ID,
          admission.clearRevision ?? 0,
        ),
      ).toBe(true);
      expect(
        await perWindowState.bindLandingAccount(
          windowId,
          RELEASED_USER_ID,
          admission.admissionId,
        ),
      ).toBe(true);
      expect(perWindowState.get(windowId).landingDrafts).toMatchObject([
        { id: draftId },
      ]);

      session.setVerified(
        {
          ...signedIn,
          profile: { ...profile, userId: "synthetic-account-b" },
        },
        session.beginSet(),
      );
      admission = admissions.current();
      expect(
        admissions.bind(
          windowId,
          admission.admissionId,
          "synthetic-account-b",
          admission.clearRevision ?? 0,
        ),
      ).toBe(true);
      expect(
        await perWindowState.bindLandingAccount(
          windowId,
          "synthetic-account-b",
          admission.admissionId,
        ),
      ).toBe(true);
      expect(perWindowState.get(windowId).landingDrafts).toEqual([]);
      expect(
        await collector.collect(async () => ({
          rooted: new Set<string>(),
          current: () => true,
        })),
      ).toEqual({ kind: "collected", hashes: [] });
      expect((await collector.get(hash)).bytes).toEqual(Buffer.from(bytes));
    } finally {
      collector?.dispose();
      if (typeof stopFollowing === "function") stopFollowing();
      admissions.dispose();
      followAccounts.mockRestore();
    }
  });

  it("keeps a held window draft image through startup collection while the desktop ledger is unread", async () => {
    const hash = createHash("sha256")
      .update("synthetic held draft image", "utf8")
      .digest("hex");
    const bytes = new TextEncoder().encode("synthetic held draft image");
    const draftId = "synthetic-held-draft";
    await mkdir(join(startupPaths.userData, "desktop-state"), {
      recursive: true,
    });
    await writeFile(
      join(startupPaths.userData, "desktop-state", "import.json"),
      "{ unread ledger",
    );
    await writeFile(
      join(startupPaths.userData, "desktop-windows.json"),
      JSON.stringify({
        version: 2,
        windows: {
          "synthetic-held-window": {
            revision: 1,
            epicTabs: [],
            activeTabId: null,
            canvasByTabId: {},
            landingDrafts: [
              {
                id: draftId,
                content: {
                  type: "doc",
                  content: [{ type: "imageAttachment", attrs: { hash } }],
                },
                selection: null,
                lastTouchedAt: 1,
                settings: null,
                workspace: null,
                closed: false,
              },
            ],
            activeLandingDraftId: draftId,
            tabStripLayout: null,
            activeRoute: `/draft/${draftId}`,
          },
        },
      }),
    );

    await startMain();
    const rootSource = persistedImageRootSource(hash);
    expect(rootSource).toBeDefined();
    if (rootSource === undefined)
      throw new Error("startup image roots missing");

    const actual = await vi.importActual<
      typeof import("../../draft-images/draft-image-store")
    >("../../draft-images/draft-image-store");
    const ledger: DraftImageLedger = {
      clearFence: () => ({
        revision: 0,
        generation: 0,
        cutoff: 0,
        imagesFrom: 0,
      }),
      legacyImageCollection: () => ({ held: false, pinLegacy: false }),
      indexSaved: () => true,
      onChange: () => () => undefined,
    };
    const collector = new actual.DraftImageStore({
      directory: join(startupPaths.userData, "collector-images"),
      logger: { info: () => undefined, warn: () => undefined },
      ledger,
      clock: systemDesktopStateClock,
    });
    try {
      collector.registerPersistedImageRootSource(rootSource);
      await collector.load();
      await collector.put(hash, bytes, 0);
      expect(
        await collector.collect(async () => ({
          rooted: new Set<string>(),
          current: () => true,
        })),
      ).toEqual({ kind: "collected", hashes: [] });
      expect((await collector.get(hash)).bytes).toEqual(Buffer.from(bytes));

      const allRootsCollector = new actual.DraftImageStore({
        directory: join(startupPaths.userData, "collector-all-roots"),
        logger: { info: () => undefined, warn: () => undefined },
        ledger,
        clock: systemDesktopStateClock,
      });
      try {
        for (const source of startupWiring.persistedImageRootSources)
          allRootsCollector.registerPersistedImageRootSource(source);
        await allRootsCollector.load();
        await allRootsCollector.put(hash, bytes, 0);
        expect(
          await allRootsCollector.collect(async () => ({
            rooted: new Set<string>(),
            current: () => true,
          })),
        ).toEqual({ kind: "held", reason: "roots unreadable" });
        expect((await allRootsCollector.get(hash)).bytes).toEqual(
          Buffer.from(bytes),
        );
      } finally {
        allRootsCollector.dispose();
      }
    } finally {
      collector.dispose();
    }
  });

  it("is the sign-in main verified for that person, and the mint sends it", async () => {
    const { session, source } = await startMain();
    session.setVerified(signedIn, session.beginSet());

    expect(source.signInKey(RELEASED_USER_ID)).toBe(hostSignInKey(SIGN_IN));
    await source.obtain(RELEASED_USER_ID, HOST_ID, true, ask);
    expect(vi.mocked(mintHostTokenViaHttp).mock.calls).toEqual([
      ["", HOST_ID, SIGN_IN, null],
    ]);
  });

  it("buys a token main stores with no credentials file present", async () => {
    const { session, source } = await startMain();
    session.setVerified(signedIn, session.beginSet());

    await expect(
      source.obtain(RELEASED_USER_ID, HOST_ID, true, ask),
    ).resolves.toMatchObject({ kind: "ok" });
    expect(source.current(RELEASED_USER_ID, HOST_ID)?.token).toBe(
      "minted-host-token",
    );
  });

  it("is none for a sign-in main has not verified, and no mint is sent", async () => {
    const { session, source } = await startMain();
    session.set(signedIn);

    expect(source.signInKey(RELEASED_USER_ID)).toBeNull();
    await expect(
      source.obtain(RELEASED_USER_ID, HOST_ID, true, ask),
    ).resolves.toEqual({ kind: "no-sign-in" });
    expect(mintHostTokenViaHttp).not.toHaveBeenCalled();
  });

  it("is none for another person than the one main verified", async () => {
    const { session, source } = await startMain();
    session.setVerified(signedIn, session.beginSet());

    expect(source.signInKey("another-user")).toBeNull();
    await expect(
      source.obtain("another-user", HOST_ID, true, ask),
    ).resolves.toEqual({ kind: "no-sign-in" });
    expect(mintHostTokenViaHttp).not.toHaveBeenCalled();
  });

  // Last: this one start runs on into the window phase.
  it("has the browser tabs look at their scale again when the app's zoom changes", async () => {
    const { RunnerIpcBridge } = await import("../../ipc/register-runner-ipc");
    const refresh = vi.spyOn(
      RunnerIpcBridge.prototype,
      "refreshBrowserDisplayScale",
    );
    startupWiring.constructCredentialsStore = true;
    startupWiring.constructLifecycleStore = true;
    zoomListeners.clear();
    const { runDesktopStartup } = await import("../desktop-startup");
    const load = vi.spyOn(DesktopStateStore.prototype, "load");
    try {
      // It stops further on, at something this file's stubs leave out.
      await runDesktopStartup().catch(() => undefined);
      refresh.mockClear();

      for (const listener of zoomListeners) listener();

      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      for (const store of load.mock.contexts)
        if (store instanceof DesktopStateStore) startedStores.push(store);
      load.mockRestore();
      startupWiring.constructLifecycleStore = false;
      refresh.mockRestore();
    }
  });
});
