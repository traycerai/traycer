import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import type { StepUpPurpose } from "@traycer-clients/shared/auth/step-up-holder";
import type { AccountCredentialDeletion } from "@traycer-clients/shared/platform/runner-host";
import type { RemovedAccountCredentials } from "@traycer/protocol/config/credentials-mutation";
import { restoreRunnerHostErrors } from "../../../renderer-shell/restore-runner-host-errors";
import { EventEmitter } from "node:events";
import { GUEST_PROMPT_RELAYED_CHANNEL } from "../../../ipc-contracts/guest-prompt-channel";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { join } from "node:path";
import log from "electron-log";
import { dialog, ipcRenderer } from "electron";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import {
  buildAuthBridge,
  buildAuthTokenStoreBridge,
} from "../../../electron-preload/auth-bridge";
import {
  HOST_LOGIN_ITEM_APPROVAL_REQUIRED,
  HOST_MAINTENANCE_TARGET_CHANGED,
  runnerHostRecoveryGuidance,
} from "@traycer-clients/shared/platform/runner-host";
import { buildHostManagementBridge } from "../../../electron-preload/host-management-bridge";
import { FakeAuthTokenStore } from "./fake-auth-token-store";
import { buildPerWindowStateBridge } from "../../../electron-preload/per-window-state-bridge";
import type {
  DesktopPublishedHostSnapshot,
  LocalHostUnresponsive,
  LocalHostUnresponsiveOffer,
} from "../../../ipc-contracts/host-types";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import type { ChatLink } from "@traycer-clients/shared/platform/chat-link";
import type { AddToBotLink } from "@traycer-clients/shared/platform/add-to-bot-link";
import type { UnsyncedEditsSnapshotEntry } from "../../../ipc-contracts/app-lifecycle-types";
import type {
  IpcHostLifecycle,
  IpcManagedWindow,
  RunnerIpcBridge as IpcRunnerBridge,
  IpcWindowRecord,
  IpcWindowRegistry,
} from "../runner-ipc-bridge";
import {
  parseReattachRequired,
  parseRevisionedSelectionChange,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import {
  createEmptyPerWindowSnapshot,
  PerWindowState,
  type PerWindowStateChange,
} from "../../windows/per-window-state";
import type {
  DesktopAuthSessionSnapshot,
  PerWindowLandingDraft,
  PerWindowStateUpdateAcknowledgement,
  WindowSummary,
} from "../../../ipc-contracts/window-types";
import { PURPOSES } from "@traycer-clients/shared/test-fixtures/held-step-up-contract";
import {
  describeStepUpSpendContract,
  type StepUpShell,
} from "@traycer-clients/shared/test-fixtures/step-up-spend-contract";
import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  ENVIRONMENT_PROVIDERS_RESULT,
  ENVIRONMENT_SECRETS_ANSWERS,
  environmentProvidersFetch,
} from "@traycer-clients/shared/test-fixtures/environment-providers-answers";
import type {
  createSandboxViaHttp,
  cancelSandboxWakeViaHttp,
  destroySandboxViaHttp,
  fetchSandboxCatalogueViaHttp,
  fetchTraycerModelsViaHttp,
  fetchSandboxCostsViaHttp,
  fetchSandboxCostViaHttp,
  fetchSandboxViaHttp,
  getSandboxAutomationViaHttp,
  keepSandboxViaHttp,
  listSandboxesViaHttp,
  openSandboxAutomationViaHttp,
  patchSandboxViaHttp,
  runSandboxVerbViaHttp,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  fetchSandboxGrantsViaHttp,
  fetchTeamEnvironmentViaHttp,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import { config } from "../../../config";
import { FakeHostController } from "./fake-host-controller";
import type {
  ActivateInstalledOk,
  GuardedMutationOutcome,
  HostRespawnMode,
  LocalHostMutationIntent,
} from "../../host/host-controller-types";
import { setAppliedLocalHostCapability } from "../../host/local-host-capability";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../auth/__tests__/jws-fixture";

const liveWindows = vi.hoisted(
  (): {
    current: ReadonlyArray<{
      readonly isDestroyed: () => boolean;
      readonly isFocused: () => boolean;
    }>;
  } => ({ current: [] }),
);
const featureSettings = vi.hoisted(() => ({
  agentFeedback: true,
}));
const recordedMainLoggerCalls = vi.hoisted(() => ({
  entries: [] as Array<{ readonly level: string; readonly values: unknown[] }>,
}));
const runSandboxVerbViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof runSandboxVerbViaHttp>(async () => ({
    kind: "ok",
    settled: true,
    state: "awake",
  })),
);
const cancelSandboxWakeViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof cancelSandboxWakeViaHttp>(async () => ({ kind: "ok" })),
);
/** The IAP token the (mocked) provider mints; every sandbox call must carry it. */
const IAP_PROXY_TOKEN = "proxy-token-fixture";
vi.mock("../../auth/iap-proxy-token", () => ({
  createCachedIapTokenProvider: () => async () => IAP_PROXY_TOKEN,
  resolveIapKeyFilePath: () => null,
}));
/** The control-plane calls with no scripted behaviour of their own, observed. */
const NETWORK_ERROR = { kind: "network-error", detail: "unscripted" } as const;
const listSandboxesViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof listSandboxesViaHttp>(async () => NETWORK_ERROR),
);
const fetchSandboxCostsViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchSandboxCostsViaHttp>(async () => NETWORK_ERROR),
);
const fetchSandboxCostViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchSandboxCostViaHttp>(async () => NETWORK_ERROR),
);
const fetchSandboxViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchSandboxViaHttp>(async () => NETWORK_ERROR),
);
const fetchSandboxCatalogueViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchSandboxCatalogueViaHttp>(async () => NETWORK_ERROR),
);
const fetchTraycerModelsViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchTraycerModelsViaHttp>(async () => NETWORK_ERROR),
);
const createSandboxViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof createSandboxViaHttp>(async () => NETWORK_ERROR),
);
const destroySandboxViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof destroySandboxViaHttp>(async () => NETWORK_ERROR),
);
const patchSandboxViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof patchSandboxViaHttp>(async () => NETWORK_ERROR),
);
const keepSandboxViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof keepSandboxViaHttp>(async () => NETWORK_ERROR),
);
const getSandboxAutomationViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof getSandboxAutomationViaHttp>(async () => ({
    kind: "ok",
    automation: { available: true, sandbox: null, pods: [] },
  })),
);
const openSandboxAutomationViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof openSandboxAutomationViaHttp>(async () => ({
    kind: "network-error",
    detail: "unscripted",
  })),
);
const fetchSandboxGrantsViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchSandboxGrantsViaHttp>(async () => ({
    kind: "ok",
    summary: { version: 3, grants: [], github: null },
  })),
);
const fetchTeamEnvironmentViaHttpMock = vi.hoisted(() =>
  vi.fn<typeof fetchTeamEnvironmentViaHttp>(async () => ({
    kind: "ok",
    environmentId: "env-acme",
  })),
);
vi.mock(
  "@traycer-clients/shared/host-client/sandbox-control",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/sandbox-control")
    >()),
    listSandboxesViaHttp: listSandboxesViaHttpMock,
    fetchSandboxCostsViaHttp: fetchSandboxCostsViaHttpMock,
    fetchSandboxCostViaHttp: fetchSandboxCostViaHttpMock,
    fetchSandboxViaHttp: fetchSandboxViaHttpMock,
    fetchSandboxCatalogueViaHttp: fetchSandboxCatalogueViaHttpMock,
    fetchTraycerModelsViaHttp: fetchTraycerModelsViaHttpMock,
    createSandboxViaHttp: createSandboxViaHttpMock,
    destroySandboxViaHttp: destroySandboxViaHttpMock,
    patchSandboxViaHttp: patchSandboxViaHttpMock,
    keepSandboxViaHttp: keepSandboxViaHttpMock,
    runSandboxVerbViaHttp: runSandboxVerbViaHttpMock,
    cancelSandboxWakeViaHttp: cancelSandboxWakeViaHttpMock,
    getSandboxAutomationViaHttp: getSandboxAutomationViaHttpMock,
    openSandboxAutomationViaHttp: openSandboxAutomationViaHttpMock,
  }),
);
vi.mock(
  "@traycer-clients/shared/host-client/sandbox-secrets",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/sandbox-secrets")
    >()),
    fetchSandboxGrantsViaHttp: fetchSandboxGrantsViaHttpMock,
    fetchTeamEnvironmentViaHttp: fetchTeamEnvironmentViaHttpMock,
  }),
);
/**
 * `app`-level event listeners, recorded rather than discarded so a test can
 * drive them. `epic-visibility-ipc.ts` registers a `render-process-gone`
 * listener here to clear a crashed window's visible-Epic row.
 */
const appEventState = vi.hoisted(() => ({
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
}));
const readAgentFeedbackConfigMock = vi.hoisted(() =>
  vi.fn(() => ({ enabled: featureSettings.agentFeedback })),
);
const setAgentFeedbackEnabledMock = vi.hoisted(() =>
  vi.fn(async (enabled: boolean) => {
    featureSettings.agentFeedback = enabled;
  }),
);
vi.mock("@traycer/protocol/config/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@traycer/protocol/config/store")>()),
  readAgentFeedbackConfigSync: readAgentFeedbackConfigMock,
  setAgentFeedbackEnabled: setAgentFeedbackEnabledMock,
}));

/**
 * Runner-IPC bridge tests. We mock `electron` so the bridge can install its
 * handlers against a plain-JS `ipcMain` double, then drive the host and
 * tray dependencies directly to assert the event/invoke surface the preload
 * bridge depends on.
 */

type InvokeHandler = (
  event: unknown,
  ...args: unknown[]
) => unknown | Promise<unknown>;

type SyncHandler = (
  event: { returnValue: unknown },
  ...args: unknown[]
) => void;

/** The OS notifications main constructed; unsupported unless a case says so. */
const nativeNotifications = vi.hoisted(() => ({
  supported: false,
  constructed: [] as Array<{
    readonly title: string;
    readonly body: string;
    readonly icon?: unknown;
  }>,
}));

const INVOKE_FAILURE = { runnerHostFault: { code: null, name: "Error" } };

const ipcMainState = {
  handlers: new Map<string, InvokeHandler>(),
  syncListeners: new Map<string, Set<SyncHandler>>(),
};

interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

interface CapturingWindow extends IpcManagedWindow {
  readonly sentMessages: SentMessage[];
  readonly webContents: IpcManagedWindow["webContents"] &
    Pick<
      EventEmitter,
      "emit" | "on" | "off" | "removeListener" | "listenerCount"
    >;
  setDestroyed(value: boolean): void;
  setFocused(value: boolean): void;
}

const sentMessages: SentMessage[] = [];

vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "1.0.0",
    getPath: (_key: string): string => "/tmp/traycer-desktop-test",
    // The selection-authority binding listens for `render-process-gone` here
    // (a crashed renderer must be reported as a detach, or its announced
    // sessions would suppress the death counter forever).
    on: (event: string, listener: (...args: unknown[]) => void): void => {
      const existing = appEventState.listeners.get(event) ?? new Set();
      existing.add(listener);
      appEventState.listeners.set(event, existing);
    },
    off: (event: string, listener: (...args: unknown[]) => void): void => {
      appEventState.listeners.get(event)?.delete(listener);
    },
  },
  safeStorage: {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (_value: string): Buffer => Buffer.from("", "utf8"),
    decryptString: (_buf: Buffer): string => "",
  },
  shell: {
    openExternal: vi.fn(() => Promise.resolve()),
    openPath: vi.fn(() => Promise.resolve("")),
  },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
    showMessageBox: vi.fn(async () => ({ response: 1 })),
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => null),
    getAllWindows: vi.fn(() => liveWindows.current),
  },
  Notification: class {
    static isSupported(): boolean {
      return nativeNotifications.supported;
    }
    constructor(options: {
      readonly title: string;
      readonly body: string;
      readonly icon?: unknown;
    }) {
      nativeNotifications.constructed.push(options);
    }
    on(): this {
      return this;
    }
    show(): void {}
    close(): void {}
  },
  nativeImage: {
    createFromBuffer: (png: Buffer) => ({ png, isEmpty: () => false }),
    createFromPath: () => ({ isEmpty: () => true }),
  },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => true),
  },
  ipcMain: {
    handle: (channel: string, handler: InvokeHandler): void => {
      ipcMainState.handlers.set(channel, handler);
    },
    removeHandler: (channel: string): void => {
      ipcMainState.handlers.delete(channel);
    },
    on: (channel: string, listener: SyncHandler): void => {
      let set = ipcMainState.syncListeners.get(channel);
      if (set === undefined) {
        set = new Set();
        ipcMainState.syncListeners.set(channel, set);
      }
      set.add(listener);
    },
    removeListener: (channel: string, listener: SyncHandler): void => {
      ipcMainState.syncListeners.get(channel)?.delete(listener);
    },
  },
  ipcRenderer: {
    on: vi.fn(),
    removeListener: vi.fn(),
    invoke: (channel: string, ...args: unknown[]): Promise<unknown> => {
      const handler = ipcMainState.handlers.get(channel);
      if (handler === undefined) {
        return Promise.reject(new Error("IPC handler is not registered"));
      }
      return Promise.resolve(handler(sender(0), ...args));
    },
  },
}));

vi.mock("electron-log", () => {
  const record =
    (level: string) =>
    (...values: unknown[]): void => {
      recordedMainLoggerCalls.entries.push({ level, values });
    };
  return {
    default: {
      transports: {
        file: { level: "info" },
        console: { level: "info" },
      },
      silly: vi.fn(record("silly")),
      verbose: vi.fn(record("verbose")),
      debug: vi.fn(record("debug")),
      info: vi.fn(record("info")),
      warn: vi.fn(record("warn")),
      error: vi.fn(record("error")),
    },
  };
});

class FakeHost extends EventEmitter implements IpcHostLifecycle {
  private snapshot: DesktopPublishedHostSnapshot | null = null;
  noteEndpointAnsweredCalls = 0;
  notifyRespawningCalls = 0;
  reloadSnapshotCalls = 0;
  ensureWatcherCalls = 0;
  // Mutable so the identity-seed suite can point them at real files in a temp
  // dir. Everything else keeps the unwritable defaults, which is what makes a
  // handler that reads them without being asked to fail loudly.
  pidMetadataFile = "/tmp/fake-traycer-host/pid.json";
  identityEnrollmentFile = "/tmp/fake-traycer-host/identity/enrollment.json";
  isDisposed = false;

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return this.snapshot;
  }

  noteEndpointAnswered(): void {
    this.noteEndpointAnsweredCalls += 1;
  }

  setSnapshot(next: DesktopPublishedHostSnapshot | null): void {
    this.snapshot = next;
    this.emit("change", next);
  }

  notifyRespawning(): void {
    this.notifyRespawningCalls += 1;
    this.snapshot = null;
    this.emit("change", null);
  }
  async reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null> {
    this.reloadSnapshotCalls += 1;
    return this.getSnapshot();
  }
  ensureWatcherInstalled(): void {
    this.ensureWatcherCalls += 1;
  }
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  async installService(): Promise<void> {}
  async uninstallService(_purge: boolean): Promise<void> {}
  async startService(): Promise<void> {}
  async stopService(): Promise<void> {}
  async restartService(): Promise<void> {}
  async upgradeService(): Promise<void> {}
  async enableLinger(): Promise<void> {}
  async getRecentLogTail(_maxLines: number): Promise<string | null> {
    return null;
  }
}

function buildWindow(): CapturingWindow {
  return buildWindowWithDestroyed(false);
}

function createSingleWindowBridge(
  RunnerIpcBridge: typeof import("../register-runner-ipc").RunnerIpcBridge,
  window: CapturingWindow,
): IpcRunnerBridge {
  return new RunnerIpcBridge({
    host: new FakeHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore: undefined,
    window,
  });
}

function createMultiWindowBridge(
  RunnerIpcBridge: typeof import("../register-runner-ipc").RunnerIpcBridge,
  windowRegistry: IpcWindowRegistry,
): IpcRunnerBridge {
  return new RunnerIpcBridge({
    host: new FakeHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore: undefined,
    windowRegistry,
    ownership: new EpicWindowOwnership(null),
    perWindowState: new PerWindowState(null),
    authSession: new DesktopAuthSession(),
    quitState: undefined,
  });
}

function buildDestroyedWindow(): CapturingWindow {
  return buildWindowWithDestroyed(true);
}

function buildWindowWithDestroyed(initialDestroyed: boolean): CapturingWindow {
  let destroyed = initialDestroyed;
  let focused = false;
  const messages: SentMessage[] = [];
  const webContentsEvents = new EventEmitter();
  return {
    sentMessages: messages,
    setDestroyed: (value) => {
      destroyed = value;
    },
    setFocused: (value) => {
      focused = value;
    },
    isDestroyed: () => destroyed,
    isFocused: () => focused,
    isVisible: () => true,
    show: () => undefined,
    focus: () => {
      focused = true;
    },
    webContents: {
      emit: webContentsEvents.emit.bind(webContentsEvents),
      on: webContentsEvents.on.bind(webContentsEvents),
      off: webContentsEvents.off.bind(webContentsEvents),
      removeListener: webContentsEvents.removeListener.bind(webContentsEvents),
      listenerCount: webContentsEvents.listenerCount.bind(webContentsEvents),
      send: (channel: string, payload: unknown): void => {
        const message = { channel, payload };
        messages.push(message);
        sentMessages.push(message);
      },
    },
  };
}

class FakeWindowRegistry implements IpcWindowRegistry {
  private readonly recordsByWindowId = new Map<string, IpcWindowRecord>();
  private readonly windowIdByWebContentsId = new Map<number, string>();
  private readonly listeners = new Set<() => void>();
  private mruWindowId: string | null = null;
  createCount = 0;
  closeRequests: string[] = [];
  forceCloseRequests: string[] = [];
  initialRoutes: Array<string | null> = [];
  createFailure: Error | null = null;

  add(windowId: string, webContentsId: number, window: IpcManagedWindow): void {
    this.recordsByWindowId.set(windowId, {
      windowId,
      webContentsId,
      window,
      initialRoute: null,
    });
    this.windowIdByWebContentsId.set(webContentsId, windowId);
    this.mruWindowId = windowId;
    this.emitChange();
  }

  create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    this.createCount += 1;
    this.initialRoutes.push(options.initialRoute);
    const windowId = `created-${this.createCount}`;
    this.add(windowId, 1000 + this.createCount, buildWindow());
    options.beforeLoad?.(windowId);
    if (this.createFailure !== null) {
      return Promise.reject(this.createFailure);
    }
    return Promise.resolve(windowId);
  }

  closeById(windowId: string): Promise<void> {
    this.closeRequests.push(windowId);
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) {
      return Promise.resolve();
    }
    this.recordsByWindowId.delete(windowId);
    this.windowIdByWebContentsId.delete(record.webContentsId);
    if (this.mruWindowId === windowId) {
      this.mruWindowId = this.records().at(-1)?.windowId ?? null;
    }
    this.emitChange();
    return Promise.resolve();
  }

  forceCloseById(
    windowId: string,
    authorizeDestroy: (() => boolean) | undefined,
  ): Promise<void> {
    if (authorizeDestroy?.() === false) return Promise.resolve();
    this.forceCloseRequests.push(windowId);
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) {
      return Promise.resolve();
    }
    this.recordsByWindowId.delete(windowId);
    this.windowIdByWebContentsId.delete(record.webContentsId);
    if (this.mruWindowId === windowId) {
      this.mruWindowId = this.records().at(-1)?.windowId ?? null;
    }
    this.emitChange();
    return Promise.resolve();
  }

  focusMru(): boolean {
    return this.mruWindowId !== null && this.focusById(this.mruWindowId);
  }

  focusById(windowId: string): boolean {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined || record.window.isDestroyed()) {
      return false;
    }
    if (!record.window.isVisible()) {
      record.window.show();
    }
    record.window.focus();
    this.mruWindowId = windowId;
    this.emitChange();
    return true;
  }

  list(): readonly WindowSummary[] {
    return Array.from(this.recordsByWindowId.values()).map((record) => ({
      windowId: record.windowId,
      title: record.windowId,
      isFocused: record.windowId === this.mruWindowId,
      isVisible: record.window.isVisible(),
    }));
  }

  records(): readonly IpcWindowRecord[] {
    return Array.from(this.recordsByWindowId.values());
  }

  getRecordById(windowId: string): IpcWindowRecord | null {
    return this.recordsByWindowId.get(windowId) ?? null;
  }

  getRecordByWebContentsId(webContentsId: number): IpcWindowRecord | null {
    const windowId = this.windowIdByWebContentsId.get(webContentsId);
    return windowId === undefined ? null : this.getRecordById(windowId);
  }

  getMruRecord(): IpcWindowRecord | null {
    return this.mruWindowId === null
      ? null
      : this.getRecordById(this.mruWindowId);
  }

  mostRecentlyFocusedId(): string | null {
    return this.mruWindowId;
  }

  windowIdsByRecency(): readonly string[] {
    const mru = this.mruWindowId;
    const others = [...this.recordsByWindowId.keys()].filter(
      (id) => id !== mru,
    );
    return mru === null ? others : [mru, ...others];
  }

  on(event: "change" | "geometry", listener: () => void): void {
    (event === "geometry" ? this.geometryListeners : this.listeners).add(
      listener,
    );
  }

  off(event: "change" | "geometry", listener: () => void): void {
    (event === "geometry" ? this.geometryListeners : this.listeners).delete(
      listener,
    );
  }

  /** What the real registry emits on a window's minimize/restore. */
  emitGeometry(): void {
    for (const listener of this.geometryListeners) {
      listener();
    }
  }

  private readonly geometryListeners = new Set<() => void>();

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/**
 * Answer ONE window's outstanding `getFreshUnsyncedSnapshot` request.
 *
 * Per-window on purpose: the correlation that matters is requestId -> window,
 * and the response handler verifies the replying sender is the window the
 * waiter was minted for. Finding the request on that window's OWN captured
 * messages is what keeps a test from accidentally answering window A's
 * request as window B - which the bridge would (correctly) drop, leaving a
 * timeout that reads like a product bug.
 */
async function replyFreshSnapshot(
  freshResponseHandler: (event: unknown, payload: unknown) => unknown,
  window: CapturingWindow,
  webContentsId: number,
  snapshot: ReadonlyArray<UnsyncedEditsSnapshotEntry>,
): Promise<void> {
  const request = window.sentMessages.find(
    (m) => m.channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
  );
  if (request === undefined) {
    throw new Error("no getFreshUnsyncedSnapshot was sent to this window");
  }
  const { requestId } = request.payload as { requestId: string };
  await freshResponseHandler(sender(webContentsId), { requestId, snapshot });
}

function sender(webContentsId: number): {
  // A real `WebContents` is an `EventEmitter` - `sandbox-artifact-ipc.ts`
  // attaches `render-process-gone` / `did-start-navigation` / `destroyed`
  // listeners directly to `event.sender` on first mount registration, so
  // this double has to support `.on`/`.removeListener` too, not just carry
  // an `id`.
  readonly sender: EventEmitter & {
    readonly id: number;
    isDestroyed(): boolean;
    destroy(): void;
  };
  readonly senderFrame: { readonly parent: null };
} {
  let destroyed = false;
  const emitter = new EventEmitter();
  const eventSender = Object.assign(emitter, {
    id: webContentsId,
    isDestroyed: () => destroyed,
    destroy: (): void => {
      destroyed = true;
      emitter.emit("destroyed");
    },
  });
  return {
    sender: eventSender,
    // The bridge's IPC trust check rejects requests without a top-frame
    // `senderFrame`. Real Electron events always populate this; tests
    // must too so the same code path runs unmodified across dev / prod
    // / test invocations.
    senderFrame: { parent: null },
  };
}

// Convenience for tests that use `SingleWindowRegistry` (constructed
// via the `window:` constructor variant). That registry permissively
// resolves any `event.sender.id` to its sole record, so passing `0` is
// equivalent to "any sender".
function bareEvent(): {
  readonly sender: { readonly id: number };
  readonly senderFrame: { readonly parent: null };
} {
  return sender(0);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function valueContainsText(value: unknown, text: string): boolean {
  if (typeof value === "string") return value.includes(text);
  if (value instanceof Error) {
    return (
      valueContainsText(value.message, text) ||
      valueContainsText(value.stack, text) ||
      valueContainsText(value.cause, text)
    );
  }
  if (Array.isArray(value)) {
    return value.some((entry) => valueContainsText(entry, text));
  }
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).some((entry) => valueContainsText(entry, text))
  );
}

function valueContainsSerializedBody(value: unknown, body: string): boolean {
  if (typeof value === "string") return value.includes(body);
  if (value instanceof Error) {
    return (
      valueContainsSerializedBody(value.message, body) ||
      valueContainsSerializedBody(value.stack, body) ||
      valueContainsSerializedBody(value.cause, body)
    );
  }
  if (Array.isArray(value)) {
    return value.some((entry) => valueContainsSerializedBody(entry, body));
  }
  if (value === null || typeof value !== "object") return false;
  return (
    JSON.stringify(value) === body ||
    Object.values(value).some((entry) =>
      valueContainsSerializedBody(entry, body),
    )
  );
}

function readQuitRequestId(message: SentMessage | undefined): string {
  if (message === undefined) {
    throw new Error("quitRequested message missing");
  }
  if (message.payload === null || typeof message.payload !== "object") {
    throw new Error("quitRequested payload is not an object");
  }
  const payload = message.payload as Record<string, unknown>;
  if (typeof payload.requestId !== "string") {
    throw new Error("quitRequested payload is missing requestId");
  }
  return payload.requestId;
}

interface SyncEvent {
  returnValue: unknown;
}

function invokeSync(channel: string): unknown {
  const listeners = ipcMainState.syncListeners.get(channel);
  if (listeners === undefined || listeners.size === 0) {
    throw new Error(`no sync listener registered for ${channel}`);
  }
  // Match the trusted-sender shape (`sender.id` registered in the window
  // registry + a top-frame `senderFrame`) so the bridge's
  // `isTrustedIpcSender` guard accepts the sync invocation. `SingleWindowRegistry`
  // resolves `sender.id` permissively, so `0` is equivalent to "any sender".
  const event: SyncEvent & {
    readonly sender: { readonly id: number };
    readonly senderFrame: { readonly parent: null };
  } = {
    returnValue: undefined,
    sender: { id: 0 },
    senderFrame: { parent: null },
  };
  for (const listener of listeners) {
    listener(event);
  }
  return event.returnValue;
}

function invokeSyncWithSender(channel: string, webContentsId: number): unknown {
  return invokeSyncWithSenderAndArgs(channel, webContentsId);
}

function invokeSyncWithSenderAndArgs(
  channel: string,
  webContentsId: number,
  ...args: unknown[]
): unknown {
  const listeners = ipcMainState.syncListeners.get(channel);
  if (listeners === undefined || listeners.size === 0) {
    throw new Error(`no sync listener registered for ${channel}`);
  }
  const event: {
    returnValue: unknown;
    sender: { id: number };
    senderFrame: { parent: null };
  } = {
    returnValue: undefined,
    sender: { id: webContentsId },
    senderFrame: { parent: null },
  };
  for (const listener of listeners) {
    listener(event, ...args);
  }
  return event.returnValue;
}

beforeEach(() => {
  nativeNotifications.supported = false;
  nativeNotifications.constructed.length = 0;
  ipcMainState.handlers.clear();
  ipcMainState.syncListeners.clear();
  sentMessages.length = 0;
  recordedMainLoggerCalls.entries.length = 0;
  liveWindows.current = [];
  vi.unstubAllGlobals();
  featureSettings.agentFeedback = true;
  setAgentFeedbackEnabledMock.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("RunnerIpcBridge", () => {
  // An explicit timeout because the cost here is the dynamic IMPORT, not the
  // assertion: `register-runner-ipc` pulls in the whole main-process IPC
  // surface, which H10 grew by the browser-sessions owner and the jar plane.
  // It settles in ~2.5 s locally and has crossed the 5 s default on both the
  // Linux and macOS runners. This case measures which channels get registered;
  // making it a de-facto import-speed budget only produces cross-OS flakes.
  it(
    "registers the refreshed IRunnerHost invoke channels",
    { timeout: 30_000 },
    async () => {
      const mod = await import("../register-runner-ipc");
      const host = new FakeHost();
      const bridge = new mod.RunnerIpcBridge({
        host,
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();

      const channels = Array.from(ipcMainState.handlers.keys()).sort();
      expect(channels).toEqual(
        [
          RunnerHostInvoke.readSoundtrackSet,
          RunnerHostInvoke.listSandboxSetupBuilds,
          RunnerHostInvoke.readSandboxSetupBuildLog,
          RunnerHostInvoke.rebuildSandboxSetup,
          RunnerHostInvoke.cancelSandboxSetupBuild,
          RunnerHostInvoke.useSandboxSetupBuild,
          RunnerHostInvoke.sandboxArtifactRegister,
          RunnerHostInvoke.sandboxArtifactUnregister,
          RunnerHostInvoke.sandboxArtifactRespond,
          RunnerHostInvoke.workspaceFoldersPick,
          RunnerHostInvoke.validateAuthTokenIdentity,
          RunnerHostInvoke.cancelAuthTokenValidation,
          RunnerHostInvoke.deviceFlowStart,
          RunnerHostInvoke.deviceFlowPollNow,
          RunnerHostInvoke.deviceFlowCancel,
          // FileTokenStore IPC includes atomic conditional delete and
          // one-time legacy migration.
          RunnerHostInvoke.authTokenStoreGet,
          RunnerHostInvoke.authTokenStoreGetSignInStorageLow,
          RunnerHostInvoke.authTokenStoreSignIn,
          RunnerHostInvoke.authTokenStoreRotate,
          RunnerHostInvoke.authTokenStoreDelete,
          RunnerHostInvoke.authTokenStoreDeleteIfToken,
          RunnerHostInvoke.authTokenStoreDeleteIfAccount,
          RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
          RunnerHostInvoke.authTokenStoreMigrateLegacy,
          // Remote Host Support: host-registry read (§7) and version-policy
          // write (§13, T16) run in main for the renderer-origin CORS reason.
          RunnerHostInvoke.deregisterHostFromAccount,
          RunnerHostInvoke.listRegisteredHosts,
          RunnerHostInvoke.verifyHostKey,
          RunnerHostInvoke.hostPqKeySignalsSnapshot,
          RunnerHostInvoke.updateHostVersionPolicy,
          RunnerHostInvoke.updateSandboxVersionPolicy,
          // The sandbox control plane, for traycer-server's CORS reason.
          RunnerHostInvoke.listSandboxes,
          RunnerHostInvoke.prepareSandboxList,
          RunnerHostInvoke.sendSandboxList,
          RunnerHostInvoke.finishSandboxList,
          RunnerHostInvoke.listEnvironments,
          RunnerHostInvoke.saveAutoPolicy,
          RunnerHostInvoke.attachTaskEnvironment,
          RunnerHostInvoke.botConnectorSettings,
          RunnerHostInvoke.taskMove,
          RunnerHostInvoke.skillsRequest,
          RunnerHostInvoke.a2aReviewRequest,
          RunnerHostInvoke.getSandboxCosts,
          RunnerHostInvoke.getSandboxCost,
          RunnerHostInvoke.getSandbox,
          RunnerHostInvoke.getSandboxCatalogue,
          RunnerHostInvoke.getTraycerModels,
          RunnerHostInvoke.createSandbox,
          RunnerHostInvoke.destroySandbox,
          RunnerHostInvoke.patchSandbox,
          RunnerHostInvoke.keepSandbox,
          RunnerHostInvoke.runSandboxVerb,
          RunnerHostInvoke.cancelSandboxWake,
          RunnerHostInvoke.getSandboxAutomation,
          RunnerHostInvoke.openSandboxAutomation,
          // The voice routes, for the same CORS reason.
          RunnerHostInvoke.getVoiceAvailability,
          RunnerHostInvoke.mintVoiceSession,
          RunnerHostInvoke.answerVoiceCard,
          RunnerHostInvoke.endVoiceSession,
          RunnerHostInvoke.setVoiceSessionLive,
          RunnerHostInvoke.setVoiceSessionIndicator,
          RunnerHostInvoke.readHostOwnership,
          RunnerHostInvoke.listTeamComputers,
          RunnerHostInvoke.releaseTeamComputer,
          RunnerHostInvoke.mintTeamComputerInstallToken,
          // The secrets broker, on authn.
          RunnerHostInvoke.getSandboxGrants,
          RunnerHostInvoke.getTeamEnvironment,
          RunnerHostInvoke.getEnvironmentProviders,
          RunnerHostInvoke.replaceEnvironmentApiKey,
          RunnerHostInvoke.listUserSessions,
          RunnerHostInvoke.revokeUserSession,
          RunnerHostInvoke.updateUserEmail,
          RunnerHostInvoke.revokeAllSessions,
          RunnerHostInvoke.claimWhatsNew,
          RunnerHostInvoke.mintHostCredential,
          RunnerHostInvoke.requestStepUpChallenge,
          RunnerHostInvoke.verifyStepUpChallenge,
          RunnerHostInvoke.notificationShow,
          RunnerHostInvoke.notificationClickListening,
          RunnerHostInvoke.openExternalLink,
          RunnerHostInvoke.remoteMcpLogin,
          RunnerHostInvoke.getRegisteredUrlSchemes,
          RunnerHostInvoke.requestMicrophoneAccess,
          RunnerHostInvoke.openMicrophoneSettings,
          RunnerHostInvoke.openFullDiskAccessSettings,
          RunnerHostInvoke.notificationOpenSystemSettings,
          RunnerHostInvoke.requestHostRespawn,
          RunnerHostInvoke.lastKnownLocalHostId,
          RunnerHostInvoke.localHostSnapshot,
          RunnerHostInvoke.localHostUnresponsive,
          RunnerHostInvoke.forceRestartUnresponsiveHost,
          RunnerHostInvoke.traySetIndicator,
          RunnerHostInvoke.traySetEpics,
          RunnerHostInvoke.setUnsyncedEditsSnapshot,
          RunnerHostInvoke.appLifecycleQuit,
          RunnerHostInvoke.acknowledgeQuitRequest,
          RunnerHostInvoke.respondToQuitRequest,
          RunnerHostInvoke.freshUnsyncedSnapshotResponse,
          // Host quit round-trip: the modal's
          // answer, plus the preload-internal readiness and servicing ack.
          RunnerHostInvoke.hostQuitRespond,
          RunnerHostInvoke.hostQuitListening,
          RunnerHostInvoke.hostQuitAcknowledge,
          // Main captures final profiles through BrowserSessionsRegistry
          // on quit, without waiting for a renderer acknowledgement.
          RunnerHostInvoke.unsyncableWorkAcrossWindows,
          RunnerHostInvoke.appUpdateCheck,
          RunnerHostInvoke.appUpdateDownload,
          RunnerHostInvoke.appUpdateGetSnapshot,
          RunnerHostInvoke.appUpdateInstall,
          RunnerHostInvoke.appUpdateResolveCompatRecovery,
          // Compatibility recovery uses this channel to opt into release
          // candidates.
          RunnerHostInvoke.appUpdateSetAllowPrerelease,
          RunnerHostInvoke.globalShortcutsGetSnapshot,
          RunnerHostInvoke.globalShortcutsSet,
          RunnerHostInvoke.windowsList,
          RunnerHostInvoke.windowsRequestNew,
          RunnerHostInvoke.windowsRequestFocus,
          RunnerHostInvoke.windowsRequestClose,
          RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
          RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
          RunnerHostInvoke.ownershipSnapshot,
          RunnerHostInvoke.ownershipClaim,
          RunnerHostInvoke.ownershipRelease,
          RunnerHostInvoke.epicVisibilitySnapshot,
          RunnerHostInvoke.epicVisibilityReport,
          RunnerHostInvoke.windowVisibilitySnapshot,
          RunnerHostInvoke.backgroundRenderingSet,
          RunnerHostInvoke.perWindowStateGet,
          RunnerHostInvoke.perWindowStateCapabilities,
          RunnerHostInvoke.perWindowStateRequestWrite,
          RunnerHostInvoke.perWindowStateUpdate,
          RunnerHostInvoke.perWindowStateClear,
          RunnerHostInvoke.authSessionGet,
          RunnerHostInvoke.authSessionSet,
          RunnerHostInvoke.authSessionRevoke,
          RunnerHostInvoke.authSessionRestoreLocal,
          RunnerHostInvoke.supportSaveDiagnosticBundle,
          RunnerHostInvoke.supportDiscardFrozenEvidence,
          RunnerHostInvoke.supportFreezeEvidence,
          RunnerHostInvoke.supportFreezeOtherHostLogs,
          RunnerHostInvoke.supportReadFrozenLogTail,
          RunnerHostInvoke.supportGetFingerprintOccurrence,
          RunnerHostInvoke.supportRevealLog,
          RunnerHostInvoke.supportTailLog,
          RunnerHostInvoke.supportBuildPublicDraft,
          RunnerHostInvoke.supportSubmitReport,
          RunnerHostInvoke.supportSnapshotGet,
          RunnerHostInvoke.powerSetSleepBlocked,
          RunnerHostInvoke.traycerHostStatus,
          RunnerHostInvoke.traycerConfigShellGet,
          RunnerHostInvoke.traycerConfigShellList,
          RunnerHostInvoke.traycerConfigShellSet,
          RunnerHostInvoke.traycerConfigShellReset,
          RunnerHostInvoke.traycerConfigShellAdd,
          RunnerHostInvoke.traycerConfigShellRemove,
          RunnerHostInvoke.traycerConfigShellProbe,
          RunnerHostInvoke.traycerConfigShellPickProgramFile,
          RunnerHostInvoke.traycerConfigShellRevertArgs,
          RunnerHostInvoke.traycerConfigEnvList,
          RunnerHostInvoke.traycerConfigEnvSet,
          RunnerHostInvoke.traycerConfigEnvDelete,
          RunnerHostInvoke.migrationAnnounceRunning,
          RunnerHostInvoke.migrationGetRunningSnapshot,
          // registerHostManagementIpc runs during bridge installation.
          RunnerHostInvoke.traycerHostControllerStatusGet,
          RunnerHostInvoke.traycerHostReopenForUpdate,
          RunnerHostInvoke.traycerHostConvergeReady,
          RunnerHostInvoke.traycerHostApplyStaged,
          RunnerHostInvoke.traycerHostActivateInstalled,
          RunnerHostInvoke.traycerHostDeferIdleActivation,
          RunnerHostInvoke.traycerHostInstallVersion,
          RunnerHostInvoke.traycerHostUninstall,
          RunnerHostInvoke.traycerRemovalCheck,
          RunnerHostInvoke.traycerAppUninstall,
          RunnerHostInvoke.traycerHostRemovalGet,
          RunnerHostInvoke.traycerHostRemovalClear,
          RunnerHostInvoke.traycerHostRestart,
          RunnerHostInvoke.traycerHostLogs,
          RunnerHostInvoke.traycerHostDoctor,
          RunnerHostInvoke.traycerHostAvailable,
          RunnerHostInvoke.traycerHostInstalled,
          RunnerHostInvoke.traycerHostNameGet,
          RunnerHostInvoke.traycerHostNameSet,
          RunnerHostInvoke.traycerServiceRegister,
          RunnerHostInvoke.traycerServiceDeregister,
          RunnerHostInvoke.traycerRegistryCheck,
          RunnerHostInvoke.traycerFreePortAndRestart,
          RunnerHostInvoke.traycerFreePortAndRestartIfIdle,
          RunnerHostInvoke.traycerCliManifestRead,
          RunnerHostInvoke.traycerHostStartStatus,
          RunnerHostInvoke.traycerHostStartStopped,
          RunnerHostInvoke.traycerHostOpenLoginItems,
          RunnerHostInvoke.traycerHostRestartIfIdle,
          // The lifecycle card's idle-gated SERVICE restart (host-lifecycle-
          // modes), registered by the same call.
          RunnerHostInvoke.traycerHostServiceRestartIfHostIdle,
          RunnerHostInvoke.traycerDoctorRepairQueued,
          RunnerHostInvoke.traycerDoctorRepairIfIdle,
          // RunnerIpcBridge.install calls registerPlatformIpc.
          RunnerHostInvoke.recentDocumentAdd,
          RunnerHostInvoke.windowCaptureRegion,
          RunnerHostInvoke.windowFlashFrame,
          RunnerHostInvoke.windowSetProgressBar,
          RunnerHostInvoke.appSetBadgeCount,
          RunnerHostInvoke.windowSetRepresentedFilename,
          RunnerHostInvoke.windowSetDocumentEdited,
          RunnerHostInvoke.windowSetContentProtection,
          RunnerHostInvoke.diagnosticsGetMetrics,
          RunnerHostInvoke.diagnosticsGetAppMetrics,
          RunnerHostInvoke.diagnosticsTakeHeapSnapshot,
          RunnerHostInvoke.diagnosticsMeasureJsHeaps,
          RunnerHostInvoke.diagnosticsTraceStart,
          RunnerHostInvoke.diagnosticsTraceStop,
          RunnerHostInvoke.rendererCrashPersist,
          RunnerHostInvoke.systemPreferencesAccentColor,
          RunnerHostInvoke.systemPreferencesAppearance,
          RunnerHostInvoke.systemPreferencesAccessibilityTheme,
          RunnerHostInvoke.touchIdAvailable,
          RunnerHostInvoke.touchIdPrompt,
          RunnerHostInvoke.windowSetVibrancy,
          RunnerHostInvoke.windowSetBackgroundMaterial,
          RunnerHostInvoke.windowSetVisibleOnAllWorkspaces,
          RunnerHostInvoke.proxyAuthList,
          RunnerHostInvoke.proxyAuthSave,
          RunnerHostInvoke.proxyAuthClear,
          RunnerHostInvoke.proxySetConfig,
          RunnerHostInvoke.proxyResolve,
          RunnerHostInvoke.certTrustList,
          RunnerHostInvoke.certTrustAdd,
          RunnerHostInvoke.certTrustRemove,
          RunnerHostInvoke.certTrustListPending,
          RunnerHostInvoke.certTrustDismissPending,
          RunnerHostInvoke.certTrustSystemDialog,
          RunnerHostInvoke.windowSetOverlayIcon,
          RunnerHostInvoke.windowSetTitleBarOverlay,
          // Windows frameless menu strip → native submenu popup.
          RunnerHostInvoke.menuOpenTopLevel,
          RunnerHostInvoke.menuGetSnapshot,
          RunnerHostInvoke.menuExecuteItem,
          RunnerHostInvoke.displayList,
          RunnerHostInvoke.fileDropWriteTemporary,
          RunnerHostInvoke.fileDropCopyTemporary,
          RunnerHostInvoke.fileDropReadNativeClipboardPaths,
          RunnerHostInvoke.fileSave,
          RunnerHostInvoke.fileSaveViewerResponse,
          RunnerHostInvoke.fileOpenSaved,
          RunnerHostInvoke.fileDownloadUrl,
          RunnerHostInvoke.clipboardWriteImage,
          RunnerHostInvoke.gpuAccelerationGet,
          RunnerHostInvoke.gpuAccelerationSet,
          RunnerHostInvoke.logLevelsGet,
          RunnerHostInvoke.logLevelsSet,
          RunnerHostInvoke.featureSettingsGet,
          RunnerHostInvoke.agentFeedbackEnabledSet,
          RunnerHostInvoke.fontsList,
          RunnerHostInvoke.zoomGet,
          RunnerHostInvoke.zoomSet,
          RunnerHostInvoke.zoomStepIn,
          RunnerHostInvoke.zoomStepOut,
          RunnerHostInvoke.zoomReset,
          // Main owns the jar and CDP through browser-sessions. Renderers use
          // its stream.
          RunnerHostInvoke.browserViewSessionsOpen,
          RunnerHostInvoke.browserViewSessionsClose,
          RunnerHostInvoke.browserViewSessionsSend,
          RunnerHostInvoke.browserViewDirectRemoval,
          RunnerHostInvoke.browserViewGuestViewportResult,
          RunnerHostInvoke.browserViewGuestDrawHoldApplied,
          RunnerHostInvoke.browserViewGuestFrameRehideResult,
          RunnerHostInvoke.browserViewGuestHeldInputReport,
          RunnerHostInvoke.browserViewGuestPressReport,
          RunnerHostInvoke.browserViewPagePromptAnswer,
          RunnerHostInvoke.browserViewPasskeyPickerAnswer,
          RunnerHostInvoke.browserViewAgentFocusReport,
          RunnerHostInvoke.browserViewAttachSurface,
          RunnerHostInvoke.browserViewDetachSurface,
          RunnerHostInvoke.browserViewControlElectronTab,
          RunnerHostInvoke.browserViewSetReservedChords,
          RunnerHostInvoke.browserViewCapturePage,
          RunnerHostInvoke.browserViewFindInPage,
          RunnerHostInvoke.browserViewStopFindInPage,
          RunnerHostInvoke.browserViewCancelDownload,
          RunnerHostInvoke.browserViewTrustCertificate,
          RunnerHostInvoke.browserViewStartAnnotation,
          RunnerHostInvoke.browserViewCancelAnnotation,
          RunnerHostInvoke.browserViewSetAnnotationTargetChatLabel,
          RunnerHostInvoke.browserViewAnnotationAttachResult,
          // Real tabs: closes one task's real tabs in the calling window.
          RunnerHostInvoke.browserViewCloseRealTabsOfTask,
          RunnerHostInvoke.browserViewClearSite,
          RunnerHostInvoke.browserViewForgetLogins,
          RunnerHostInvoke.browserViewSaveLoginsGet,
          RunnerHostInvoke.browserViewSaveLoginsSet,
          // H10: "Clear" on one Settings > Browser row. Main confirms and sends
          // the `clearSite` frames itself.
          RunnerHostInvoke.browserViewClearSavedLoginSite,
          // Login import: list / pick-file / scan / run. Every one answers a
          // result value; `run` is the one that opens a keystore and, like
          // forget-all, pushes the jar to the hosts from main.
          RunnerHostInvoke.browserViewLoginImportListSources,
          RunnerHostInvoke.browserViewLoginImportPickFile,
          RunnerHostInvoke.browserViewLoginImportScan,
          RunnerHostInvoke.browserViewLoginImportRun,
          RunnerHostInvoke.pipCaptureStart,
          RunnerHostInvoke.pipCaptureStop,
          RunnerHostInvoke.hostTokensObtain,
          RunnerHostInvoke.hostTokensRenew,
          RunnerHostInvoke.hostTokensAdopt,
          RunnerHostInvoke.hostTokensForgetUser,
          RunnerHostInvoke.hostTokensSnapshot,
          RunnerHostInvoke.selectionAttach,
          RunnerHostInvoke.selectionReportEvidence,
          RunnerHostInvoke.selectionRefreshFleet,
        ].sort(),
      );
      bridge.dispose();
    },
  );

  it("device-flow presentation follows the active attempt owner", async () => {
    let authorizationCount = 0;
    let holdAuthorize = false;
    const delayedAuthorization = Promise.withResolvers<Response>();
    let pollAuthorized = false;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL): Promise<Response> => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.endsWith("/api/v3/auth/device/authorize")) {
          authorizationCount += 1;
          const response = jsonResponse(200, {
            device_code: `device-code-${String(authorizationCount)}`,
            user_code: `USER-${String(authorizationCount)}`,
            verification_uri: "https://traycer.test/device",
            verification_uri_complete:
              "https://traycer.test/device?user_code=USER",
            expires_in: 600,
            interval: 60,
          });
          return holdAuthorize ? delayedAuthorization.promise : response;
        }
        if (url.endsWith("/api/v3/auth/device/token")) {
          return pollAuthorized
            ? jsonResponse(200, {
                token: "device-access-token",
                refreshToken: "device-refresh-token",
              })
            : jsonResponse(428, { error: "authorization_pending" });
        }
        throw new Error(`unexpected device-flow request: ${url}`);
      },
    );

    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();

    const start = ipcMainState.handlers.get(RunnerHostInvoke.deviceFlowStart);
    const cancel = ipcMainState.handlers.get(RunnerHostInvoke.deviceFlowCancel);
    const pollNow = ipcMainState.handlers.get(
      RunnerHostInvoke.deviceFlowPollNow,
    );
    if (start === undefined || cancel === undefined || pollNow === undefined) {
      bridge.dispose();
      throw new Error("device-flow handlers were not registered");
    }
    const presentationPayloads = (window: CapturingWindow): unknown[] =>
      window.sentMessages
        .filter(
          (message) => message.channel === RunnerHostEvent.authPresentation,
        )
        .map((message) => message.payload);
    const latestPresentation = (window: CapturingWindow): unknown =>
      presentationPayloads(window).at(-1);
    const field = (value: unknown, key: string): unknown => {
      if (typeof value !== "object" || value === null) return null;
      return Object.getOwnPropertyDescriptor(value, key)?.value ?? null;
    };
    const attemptIdOf = (outcome: unknown): string => {
      const ok = field(outcome, "ok");
      const attemptId = field(outcome, "attemptId");
      if (ok !== true || typeof attemptId !== "string") {
        throw new Error("device-flow start did not return an attempt id");
      }
      return attemptId;
    };
    const attemptIdFromPresentation = (presentation: unknown): string => {
      const attemptId = field(presentation, "attemptId");
      if (typeof attemptId !== "string") {
        throw new Error("main presentation did not name its attempt");
      }
      return attemptId;
    };

    try {
      const eventA = sender(101);
      const startedA = await start(eventA);
      const attemptA = attemptIdOf(startedA);
      expect(latestPresentation(windowA)).toMatchObject({
        kind: "signing-in",
        ownerWindowId: "window-a",
        attemptId: attemptA,
      });
      expect(latestPresentation(windowB)).toMatchObject({
        kind: "signing-in",
        ownerWindowId: "window-a",
        attemptId: attemptA,
      });

      windowB.setDestroyed(true);
      sender(202).sender.destroy();
      expect(latestPresentation(windowA)).toMatchObject({
        kind: "signing-in",
        ownerWindowId: "window-a",
        attemptId: attemptA,
      });
      windowB.setDestroyed(false);

      const eventB = sender(202);
      const startedB = await start(eventB);
      const attemptB = attemptIdOf(startedB);
      expect(latestPresentation(windowA)).toMatchObject({
        kind: "signing-in",
        ownerWindowId: "window-b",
        attemptId: attemptB,
      });
      const beforeStaleEnd = presentationPayloads(windowA).length;

      // A's superseded attempt cannot end B's newer presentation.
      await cancel(eventA, attemptA);
      expect(presentationPayloads(windowA)).toHaveLength(beforeStaleEnd);
      expect(latestPresentation(windowB)).toMatchObject({
        kind: "signing-in",
        ownerWindowId: "window-b",
        attemptId: attemptB,
      });

      const beforeNonOwnerEnd = presentationPayloads(windowA).length;

      // A cannot cancel B's active attempt from A's still-live window.
      await cancel(eventA, attemptB);
      expect(presentationPayloads(windowA)).toHaveLength(beforeNonOwnerEnd);
      expect(latestPresentation(windowB)).toMatchObject({
        kind: "signing-in",
        ownerWindowId: "window-b",
        attemptId: attemptB,
      });

      await cancel(eventB, attemptB);
      await vi.waitFor(() => {
        expect(latestPresentation(windowB)).toMatchObject({
          kind: "idle",
          ownerWindowId: "window-b",
          attemptId: attemptB,
        });
      });

      windowA.setDestroyed(false);
      pollAuthorized = false;
      const eventC = sender(101);
      const startedC = await start(eventC);
      const attemptC = attemptIdOf(startedC);
      pollAuthorized = true;
      await pollNow(eventC, attemptC);
      await vi.waitFor(() => {
        expect(
          windowA.sentMessages.some(
            (message) => message.channel === RunnerHostEvent.deviceFlowResult,
          ),
        ).toBe(true);
        expect(latestPresentation(windowA)).toMatchObject({
          kind: "idle",
          ownerWindowId: "window-a",
          attemptId: attemptC,
        });
      });

      pollAuthorized = false;
      const eventD = sender(101);
      const attemptD = attemptIdOf(await start(eventD));
      windowA.setDestroyed(true);
      eventD.sender.destroy();
      await vi.waitFor(() => {
        expect(latestPresentation(windowB)).toMatchObject({
          kind: "idle",
          ownerWindowId: "window-a",
          attemptId: attemptD,
        });
      });

      windowA.setDestroyed(false);
      holdAuthorize = true;
      const eventE = sender(101);
      const startedDuringAuthorize = start(eventE);
      await vi.waitFor(() => {
        expect(authorizationCount).toBe(5);
        expect(latestPresentation(windowB)).toMatchObject({
          kind: "signing-in",
          ownerWindowId: "window-a",
        });
      });
      const attemptE = attemptIdFromPresentation(latestPresentation(windowB));
      windowA.setDestroyed(true);
      eventE.sender.destroy();
      const outcomeE = await startedDuringAuthorize;
      expect(field(outcomeE, "ok")).toBe(false);
      holdAuthorize = false;
      delayedAuthorization.resolve(
        jsonResponse(200, {
          device_code: "device-code-5",
          user_code: "USER-5",
          verification_uri: "https://traycer.test/device",
          verification_uri_complete:
            "https://traycer.test/device?user_code=USER-5",
          expires_in: 600,
          interval: 60,
        }),
      );
      await vi.waitFor(() => {
        expect(latestPresentation(windowB)).toMatchObject({
          kind: "idle",
          ownerWindowId: "window-a",
          attemptId: attemptE,
        });
      });
    } finally {
      bridge.dispose();
    }
  });

  it("runs sandbox setup build calls through the registered IPC handlers", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    bridge.authSession.setVerified(
      {
        status: "signed-in",
        token: "bearer-1",
        profile: {
          userId: "account-a",
          userName: "test",
          email: "test@example.invalid",
        },
        credentialVersion: 0,
      },
      bridge.authSession.beginSet(),
    );
    const answers = [
      { status: 200, body: { builds: [] } },
      { status: 200, body: { text: "log text", before: null, detail: null } },
      { status: 200, body: { buildId: "build-new" } },
      { status: 200, body: { buildIds: ["build-new"] } },
      {
        status: 200,
        body: {
          os: "linux",
          turnOnCount: 7,
          approvalNumber: 3,
          versionId: "version-4",
        },
      },
      { status: 404, body: { code: "ROUTE_NOT_FOUND" } },
    ];
    const requests: Array<{
      url: string;
      method: string;
      body: string | null;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const answer = answers.shift();
        if (answer === undefined) throw new Error("unexpected request");
        requests.push({
          url: String(input),
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : null,
        });
        return new Response(JSON.stringify(answer.body), {
          status: answer.status,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const invoke = async (
      channel: string,
      ...args: unknown[]
    ): Promise<unknown> => {
      const handler = ipcMainState.handlers.get(channel);
      if (handler === undefined) throw new Error(`Missing handler ${channel}`);
      return handler(bareEvent(), ...args);
    };
    const approval = { os: "linux", turnOnCount: 7, approvalNumber: 3 };
    await expect(
      invoke(RunnerHostInvoke.listSandboxSetupBuilds, "bearer-1", "env-1"),
    ).resolves.toEqual({ kind: "ok", value: { builds: [] } });
    await expect(
      invoke(
        RunnerHostInvoke.readSandboxSetupBuildLog,
        "bearer-1",
        "env-1",
        "build-1",
        "page/older",
      ),
    ).resolves.toEqual({
      kind: "ok",
      value: { text: "log text", before: null, detail: null },
    });
    await expect(
      invoke(
        RunnerHostInvoke.rebuildSandboxSetup,
        "bearer-1",
        "env-1",
        approval,
      ),
    ).resolves.toEqual({ kind: "ok", value: { buildId: "build-new" } });
    await expect(
      invoke(
        RunnerHostInvoke.cancelSandboxSetupBuild,
        "bearer-1",
        "env-1",
        approval,
      ),
    ).resolves.toEqual({ kind: "ok", value: { buildIds: ["build-new"] } });
    await expect(
      invoke(
        RunnerHostInvoke.useSandboxSetupBuild,
        "bearer-1",
        "env-1",
        "build-1",
        7,
      ),
    ).resolves.toEqual({
      kind: "ok",
      value: { ...approval, versionId: "version-4" },
    });
    await expect(
      invoke(RunnerHostInvoke.listSandboxSetupBuilds, "bearer-1", "env-old"),
    ).resolves.toEqual({ kind: "route-missing" });
    expect(
      requests.map(({ url, method, body }) => ({
        path: new URL(url).pathname + new URL(url).search,
        method,
        body,
      })),
    ).toEqual([
      {
        path: "/api/sandboxes/setup/environments/env-1/builds",
        method: "GET",
        body: null,
      },
      {
        path: "/api/sandboxes/setup/environments/env-1/builds/build-1/log?before=page%2Folder",
        method: "GET",
        body: null,
      },
      {
        path: "/api/sandboxes/setup/environments/env-1/rebuild",
        method: "POST",
        body: JSON.stringify(approval),
      },
      {
        path: "/api/sandboxes/setup/environments/env-1/cancel",
        method: "POST",
        body: JSON.stringify(approval),
      },
      {
        path: "/api/sandboxes/setup/environments/env-1/builds/build-1/use",
        method: "POST",
        body: JSON.stringify({ turnOnCount: 7 }),
      },
      {
        path: "/api/sandboxes/setup/environments/env-old/builds",
        method: "GET",
        body: null,
      },
    ]);
    bridge.dispose();
  });

  it("drops an adopt request from a window's prior era", async () => {
    const mod = await import("../register-runner-ipc");
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      authTokenStore: undefined,
      hostTokens,
      tray: null,
      zoomController: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const forget = ipcMainState.handlers.get(
      RunnerHostInvoke.hostTokensForgetUser,
    );
    const adopt = ipcMainState.handlers.get(RunnerHostInvoke.hostTokensAdopt);
    if (forget === undefined || adopt === undefined)
      throw new Error("host-token IPC handlers are missing");

    await expect(forget(bareEvent(), "user-a")).resolves.toEqual({ era: 1 });
    await expect(
      adopt(
        bareEvent(),
        "user-a",
        "computer-a",
        { token: "old-window-token", expiresAtMs: Date.now() + 60_000 },
        0,
        { observed: null },
      ),
    ).resolves.toEqual({ era: 1, kept: false });
    expect(hostTokens.current("user-a", "computer-a")).toBeNull();
    expect(hostTokens.era("user-a")).toBe(1);
    bridge.dispose();
  });

  it("supersedes a waiting renewal after its era is forgotten", async () => {
    const mod = await import("../register-runner-ipc");
    let mintCalls = 0;
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => {
        mintCalls += 1;
        return Promise.resolve({ kind: "no-sign-in" });
      },
      signIn: () => "sign-in-a",
      now: () => Date.now(),
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      authTokenStore: undefined,
      hostTokens,
      tray: null,
      zoomController: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const renew = ipcMainState.handlers.get(RunnerHostInvoke.hostTokensRenew);
    if (renew === undefined)
      throw new Error("host-token renew handler missing");
    const changeRegistered = vi.spyOn(bridge.authSession, "on");
    const initialChangeHandlers = changeRegistered.mock.calls.length;

    const pending = renew(bareEvent(), "user-a", [], 0);
    await vi.waitFor(() =>
      expect(changeRegistered.mock.calls.length).toBe(
        initialChangeHandlers + 1,
      ),
    );
    await hostTokens.forgetUser("user-a");
    bridge.authSession.set({
      status: "signed-in",
      token: "new-sign-in-token",
      profile: {
        userId: "user-a",
        userName: "User A",
        email: "a@example.invalid",
      },
      credentialVersion: 0,
    });

    await expect(pending).resolves.toEqual({
      renewal: { kind: "superseded" },
      era: 1,
    });
    expect(mintCalls).toBe(0);
    bridge.dispose();
  });

  it("withdraws a waiting update only when the save confirms manual policy without a version request", async () => {
    const mod = await import("../register-runner-ipc");
    const withdrawAutomaticApply = vi.fn(async (_hostId: string) => {});
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: Object.assign(new FakeHostController(), {
        withdrawAutomaticApply,
      }),
      authnBaseUrl: "https://authn.example.invalid",
      authRedirectUri: null,
      authTokenStore: undefined,
      tray: null,
      zoomController: undefined,
      window: buildWindow(),
    });
    bridge.install();
    try {
      bridge.authSession.setVerified(
        {
          status: "signed-in",
          token: "session-a",
          profile: { userId: "a", userName: "A", email: "a@example.invalid" },
          credentialVersion: 1,
        },
        bridge.authSession.beginSet(),
      );
      const save = ipcMainState.handlers.get(
        RunnerHostInvoke.updateHostVersionPolicy,
      );
      if (save === undefined) throw new Error("missing version policy handler");
      const response = (desired_version: string | null) =>
        Response.json({
          host_id: "host-1",
          update_policy: "manual",
          desired_version,
        });
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(new Response(null, { status: 404 }))
          .mockResolvedValueOnce(response("latest"))
          .mockResolvedValueOnce(response(null))
          .mockResolvedValueOnce(response(null)),
      );
      const write = (token: string) =>
        save(bareEvent(), token, "host-1", { updatePolicy: "manual" });
      await write("session-a");
      await write("session-a");
      await write("another-session");
      expect(withdrawAutomaticApply).not.toHaveBeenCalled();
      await write("session-a");
      expect(withdrawAutomaticApply).toHaveBeenCalledExactlyOnceWith("host-1");
    } finally {
      bridge.dispose();
    }
  });

  it("answers null when the main era read throws", async () => {
    const mod = await import("../register-runner-ipc");
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      authTokenStore: undefined,
      hostTokens,
      tray: null,
      zoomController: undefined,
      window: buildWindow(),
    });
    bridge.install();
    vi.spyOn(hostTokens, "era").mockImplementation(() => {
      throw new Error("era source unavailable");
    });

    expect(
      invokeSyncWithSenderAndArgs(RunnerHostSync.hostTokensEra, 0, "user-a"),
    ).toBeNull();
    bridge.dispose();
  });

  it("updates agent feedback through the feature-settings IPC channel", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const setHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.agentFeedbackEnabledSet,
    );
    if (setHandler === undefined) {
      throw new Error("agent feedback IPC handler was not registered");
    }

    await expect(setHandler(bareEvent(), false)).resolves.toEqual({
      agentFeedback: false,
    });
    expect(setAgentFeedbackEnabledMock).toHaveBeenCalledWith(false);
    await expect(setHandler(bareEvent(), "no")).resolves.toMatchObject(
      INVOKE_FAILURE,
    );
    expect(setAgentFeedbackEnabledMock).toHaveBeenCalledTimes(1);
    bridge.dispose();
  });

  it("forwards the capacity-wait flag and timeout, and rejects malformed arguments", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(RunnerHostInvoke.runSandboxVerb);
    if (handler === undefined) {
      throw new Error("runSandboxVerb handler missing");
    }

    await expect(
      handler(
        bareEvent(),
        "bearer-1",
        "sbx_1",
        "resume",
        "open-files",
        119_000,
        true,
      ),
    ).resolves.toEqual({ kind: "ok", settled: true, state: "awake" });
    expect(runSandboxVerbViaHttpMock).toHaveBeenCalledTimes(1);
    expect(runSandboxVerbViaHttpMock).toHaveBeenCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      "resume",
      "open-files",
      119_000,
      true,
    );

    await expect(
      handler(bareEvent(), "bearer-1", "sbx_1", "resume", null, 119_000),
    ).resolves.toEqual({ kind: "ok", settled: true, state: "awake" });
    expect(runSandboxVerbViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      "resume",
      null,
      119_000,
    );

    for (const bad of ["119000", null, undefined, {}]) {
      await expect(
        handler(bareEvent(), "bearer-1", "sbx_1", "resume", null, bad),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    for (const bad of ["true", null, 1, {}]) {
      await expect(
        handler(bareEvent(), "bearer-1", "sbx_1", "resume", null, 119_000, bad),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    // The old four-argument call, from a renderer that predates the field.
    await expect(
      handler(bareEvent(), "bearer-1", "sbx_1", "resume"),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    // The previous five-argument call: its timeout lands in the gesture slot.
    await expect(
      handler(bareEvent(), "bearer-1", "sbx_1", "resume", 119_000),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      handler(bareEvent(), "bearer-1", "sbx_1", "resume", "dance", 119_000),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    expect(runSandboxVerbViaHttpMock).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it("passes destroySandbox's once-recorded flag on to the shared call only when it is true, and refuses a non-boolean", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(RunnerHostInvoke.destroySandbox);
    if (handler === undefined) {
      throw new Error("destroySandbox handler missing");
    }
    destroySandboxViaHttpMock.mockClear();
    await handler(bareEvent(), "bearer-1", "sbx_1", true, true);
    expect(destroySandboxViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      true,
      true,
    );
    await handler(bareEvent(), "bearer-1", "sbx_1", true);
    expect(destroySandboxViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      true,
    );
    await handler(bareEvent(), "bearer-1", "sbx_1", "offline", true);
    expect(destroySandboxViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      "offline",
      true,
    );
    for (const badGuard of ["true", "idle", 1, {}]) {
      await expect(
        handler(bareEvent(), "bearer-1", "sbx_1", badGuard, true),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    for (const bad of ["true", null, 1, {}]) {
      await expect(
        handler(bareEvent(), "bearer-1", "sbx_1", true, bad),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    expect(destroySandboxViaHttpMock).toHaveBeenCalledTimes(3);
    bridge.dispose();
  });

  it("forwards the once-recorded and force flags on Suspend and rejects non-booleans", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(RunnerHostInvoke.runSandboxVerb);
    if (handler === undefined) {
      throw new Error("runSandboxVerb handler missing");
    }
    runSandboxVerbViaHttpMock.mockClear();
    await handler(
      bareEvent(),
      "bearer-1",
      "sbx_1",
      "suspend",
      null,
      119_000,
      false,
      true,
    );
    expect(runSandboxVerbViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      "suspend",
      null,
      119_000,
      false,
      true,
    );
    for (const bad of ["true", null, 1, {}]) {
      await expect(
        handler(
          bareEvent(),
          "bearer-1",
          "sbx_1",
          "suspend",
          null,
          119_000,
          false,
          bad,
        ),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    await buildAuthBridge().runSandboxVerb(
      "bearer-1",
      "sbx_1",
      "suspend",
      null,
      119_000,
      false,
      true,
      true,
    );
    expect(runSandboxVerbViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      "suspend",
      null,
      119_000,
      false,
      true,
      true,
    );
    for (const bad of ["true", null, 1, {}]) {
      await expect(
        handler(
          bareEvent(),
          "bearer-1",
          "sbx_1",
          "suspend",
          null,
          119_000,
          false,
          true,
          bad,
        ),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    expect(runSandboxVerbViaHttpMock).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it("forwards force on Stop from the preload to HTTP, and never on Resume", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    runSandboxVerbViaHttpMock.mockClear();
    for (const verb of ["stop", "resume"] as const) {
      await buildAuthBridge().runSandboxVerb(
        "bearer-1",
        "sbx_1",
        verb,
        null,
        119_000,
        false,
        true,
        true,
      );
    }
    expect(runSandboxVerbViaHttpMock.mock.calls).toEqual([
      [
        config.serverBaseUrl,
        "bearer-1",
        IAP_PROXY_TOKEN,
        "sbx_1",
        "stop",
        null,
        119_000,
        false,
        true,
        true,
      ],
      [
        config.serverBaseUrl,
        "bearer-1",
        IAP_PROXY_TOKEN,
        "sbx_1",
        "resume",
        null,
        119_000,
        false,
        true,
      ],
    ]);
    bridge.dispose();
  });

  it("registers and validates cancelSandboxWake arguments before HTTP", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.cancelSandboxWake,
    );
    if (handler === undefined)
      throw new Error("cancelSandboxWake handler missing");

    await expect(
      handler(
        bareEvent(),
        "bearer-1",
        "sbx_1",
        "550e8400-e29b-41d4-a716-446655440000",
      ),
    ).resolves.toEqual({ kind: "ok" });
    expect(cancelSandboxWakeViaHttpMock).toHaveBeenCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "sbx_1",
      "550e8400-e29b-41d4-a716-446655440000",
      null,
    );

    for (const operationId of ["", "not-a-uuid", "../unsafe", 42]) {
      await expect(
        handler(bareEvent(), "bearer-1", "sbx_1", operationId),
      ).resolves.toEqual({
        kind: "network-error",
        detail: "invalid wake operation id",
      });
    }
    for (const sandboxId of ["..", 42]) {
      await expect(
        handler(
          bareEvent(),
          "bearer-1",
          sandboxId,
          "550e8400-e29b-41d4-a716-446655440000",
        ),
      ).resolves.toEqual({
        kind: "network-error",
        detail: "the sandbox id is not one the control plane mints",
      });
    }
    expect(cancelSandboxWakeViaHttpMock).toHaveBeenCalledTimes(1);
    bridge.dispose();
  });

  it("passes the IAP proxy token as the third argument of every sandbox control-plane call", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const readCosts = ipcMainState.handlers.get(
      RunnerHostInvoke.getSandboxCosts,
    );
    if (readCosts === undefined) throw new Error("cost handler missing");
    await expect(readCosts(bareEvent(), "bearer-1")).resolves.toEqual({
      kind: "unauthorized",
    });
    expect(fetchSandboxCostsViaHttpMock).not.toHaveBeenCalled();
    bridge.authSession.setVerified(
      {
        status: "signed-in",
        token: "bearer-1",
        profile: {
          userId: "account-a",
          userName: "test",
          email: "test@example.invalid",
        },
        credentialVersion: 0,
      },
      bridge.authSession.beginSet(),
    );
    const createRequest = {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: null,
      displayName: "build-box",
      idleMinutes: null,
      burst: false,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: null,
      createdByTaskId: null,
      clientRequestId: null,
    };
    const patchRequest = {
      displayName: null,
      idleMinutes: null,
      destroyAfterRestingMinutes: null,
    };
    const calls: ReadonlyArray<readonly [string, Mock, readonly unknown[]]> = [
      [
        RunnerHostInvoke.listSandboxes,
        listSandboxesViaHttpMock,
        ["sandbox-page:user-action"],
      ],
      [RunnerHostInvoke.getSandboxCosts, fetchSandboxCostsViaHttpMock, [null]],
      [
        RunnerHostInvoke.getSandboxCost,
        fetchSandboxCostViaHttpMock,
        ["sbx_1", null],
      ],
      [RunnerHostInvoke.getSandbox, fetchSandboxViaHttpMock, ["sbx_1"]],
      [
        RunnerHostInvoke.getSandboxCatalogue,
        fetchSandboxCatalogueViaHttpMock,
        [],
      ],
      [RunnerHostInvoke.getTraycerModels, fetchTraycerModelsViaHttpMock, []],
      [
        RunnerHostInvoke.createSandbox,
        createSandboxViaHttpMock,
        [createRequest],
      ],
      [
        RunnerHostInvoke.destroySandbox,
        destroySandboxViaHttpMock,
        ["sbx_1", true],
      ],
      [
        RunnerHostInvoke.patchSandbox,
        patchSandboxViaHttpMock,
        ["sbx_1", patchRequest],
      ],
      [RunnerHostInvoke.keepSandbox, keepSandboxViaHttpMock, ["sbx_1"]],
      [
        RunnerHostInvoke.runSandboxVerb,
        runSandboxVerbViaHttpMock,
        ["sbx_1", "resume", null, 60_000],
      ],
      [
        RunnerHostInvoke.getSandboxAutomation,
        getSandboxAutomationViaHttpMock,
        [null],
      ],
      [
        RunnerHostInvoke.openSandboxAutomation,
        openSandboxAutomationViaHttpMock,
        [null],
      ],
    ];
    for (const [channel, mock, args] of calls) {
      const handler = ipcMainState.handlers.get(channel);
      if (handler === undefined) throw new Error(`${channel} handler missing`);
      await handler(bareEvent(), "bearer-1", ...args);
      expect(mock, channel).toHaveBeenCalledTimes(1);
      expect(mock.mock.calls[0].slice(0, 3), channel).toEqual([
        config.serverBaseUrl,
        "bearer-1",
        IAP_PROXY_TOKEN,
      ]);
    }
    expect(listSandboxesViaHttpMock.mock.calls[0]?.[3]).toBe(
      "sandbox-page:user-action",
    );
    bridge.dispose();
  });

  it("forwards the viewer's timezone to both cost reads, and rejects one that is neither a string nor null", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    bridge.authSession.setVerified(
      {
        status: "signed-in",
        token: "bearer-1",
        profile: {
          userId: "account-timezone",
          userName: "test",
          email: "test@example.invalid",
        },
        credentialVersion: 0,
      },
      bridge.authSession.beginSet(),
    );
    const readCosts = ipcMainState.handlers.get(
      RunnerHostInvoke.getSandboxCosts,
    );
    const readCost = ipcMainState.handlers.get(RunnerHostInvoke.getSandboxCost);
    if (readCosts === undefined || readCost === undefined) {
      throw new Error("a cost handler is missing");
    }

    await expect(readCosts(bareEvent(), "bearer-1", 7)).resolves.toMatchObject(
      INVOKE_FAILURE,
    );
    await expect(
      readCost(bareEvent(), "bearer-1", "sbx_1", 7),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    expect(fetchSandboxCostsViaHttpMock).not.toHaveBeenCalled();
    expect(fetchSandboxCostViaHttpMock).not.toHaveBeenCalled();

    await readCosts(bareEvent(), "bearer-1", "America/Los_Angeles");
    await readCost(bareEvent(), "bearer-1", "sbx_1", "America/Los_Angeles");

    expect(fetchSandboxCostsViaHttpMock.mock.calls).toEqual([
      [
        config.serverBaseUrl,
        "bearer-1",
        IAP_PROXY_TOKEN,
        "America/Los_Angeles",
      ],
    ]);
    expect(fetchSandboxCostViaHttpMock.mock.calls).toEqual([
      [
        config.serverBaseUrl,
        "bearer-1",
        IAP_PROXY_TOKEN,
        "sbx_1",
        "America/Los_Angeles",
      ],
    ]);
    bridge.dispose();
  });

  it("routes the Automations read and open to the control plane with the bearer, and rejects a bearer that is not a string before any request", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const read = ipcMainState.handlers.get(
      RunnerHostInvoke.getSandboxAutomation,
    );
    const open = ipcMainState.handlers.get(
      RunnerHostInvoke.openSandboxAutomation,
    );
    if (read === undefined || open === undefined) {
      throw new Error("an Automations handler is missing");
    }

    await expect(read(bareEvent(), "bearer-1", null)).resolves.toEqual({
      kind: "ok",
      automation: { available: true, sandbox: null, pods: [] },
    });
    expect(getSandboxAutomationViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      null,
    );
    expect(openSandboxAutomationViaHttpMock).not.toHaveBeenCalled();

    await read(bareEvent(), "bearer-1", "env-team");
    expect(getSandboxAutomationViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-1",
      IAP_PROXY_TOKEN,
      "env-team",
    );

    await expect(open(bareEvent(), "bearer-2", null)).resolves.toEqual({
      kind: "network-error",
      detail: "unscripted",
    });
    expect(openSandboxAutomationViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-2",
      IAP_PROXY_TOKEN,
      null,
    );

    await open(bareEvent(), "bearer-2", {
      environmentId: "env-team",
      ordinal: 1,
    });
    expect(openSandboxAutomationViaHttpMock).toHaveBeenLastCalledWith(
      config.serverBaseUrl,
      "bearer-2",
      IAP_PROXY_TOKEN,
      { environmentId: "env-team", ordinal: 1 },
    );

    for (const bad of [null, undefined, 7, {}]) {
      await expect(read(bareEvent(), bad, null)).resolves.toMatchObject(
        INVOKE_FAILURE,
      );
      await expect(open(bareEvent(), bad, null)).resolves.toMatchObject(
        INVOKE_FAILURE,
      );
    }
    for (const bad of ["", undefined, 7, {}]) {
      await expect(read(bareEvent(), "bearer-1", bad)).resolves.toMatchObject(
        INVOKE_FAILURE,
      );
    }
    for (const bad of [undefined, 7, "env-team", { ordinal: 1 }]) {
      await expect(open(bareEvent(), "bearer-2", bad)).resolves.toMatchObject(
        INVOKE_FAILURE,
      );
    }
    expect(getSandboxAutomationViaHttpMock).toHaveBeenCalledTimes(2);
    expect(openSandboxAutomationViaHttpMock).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it("routes the grants read to the secrets broker on authn with the bearer, and rejects a malformed argument before any request", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const grants = ipcMainState.handlers.get(RunnerHostInvoke.getSandboxGrants);
    if (grants === undefined) {
      throw new Error("a secrets handler is missing");
    }

    await expect(
      grants(bareEvent(), "bearer-1", "env-1", "host-1"),
    ).resolves.toEqual({
      kind: "ok",
      summary: { version: 3, grants: [], github: null },
    });
    expect(fetchSandboxGrantsViaHttpMock).toHaveBeenLastCalledWith(
      "http://localhost:5005",
      "bearer-1",
      "env-1",
      "host-1",
    );

    // A null environment (a server that predates environments) crosses as null.
    await grants(bareEvent(), "bearer-1", null, "host-1");
    expect(fetchSandboxGrantsViaHttpMock).toHaveBeenLastCalledWith(
      "http://localhost:5005",
      "bearer-1",
      null,
      "host-1",
    );

    for (const bad of [null, undefined, 7, {}]) {
      await expect(
        grants(bareEvent(), bad, "env-1", "host-1"),
      ).resolves.toMatchObject(INVOKE_FAILURE);
      await expect(
        grants(bareEvent(), "bearer-1", "env-1", bad),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    // An environment that is neither a string nor null is refused in the
    // main process, before any request.
    for (const bad of [undefined, 7, {}, true]) {
      await expect(
        grants(bareEvent(), "bearer-1", bad, "host-1"),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    expect(fetchSandboxGrantsViaHttpMock).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it("routes the team environment and provider reads to authn with the bearer, and rejects a malformed argument before any request", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const teamEnvironment = ipcMainState.handlers.get(
      RunnerHostInvoke.getTeamEnvironment,
    );
    const providers = ipcMainState.handlers.get(
      RunnerHostInvoke.getEnvironmentProviders,
    );
    if (teamEnvironment === undefined || providers === undefined) {
      throw new Error("an environment handler is missing");
    }
    fetchTeamEnvironmentViaHttpMock.mockClear();

    await expect(
      teamEnvironment(bareEvent(), "bearer-1", "team-acme"),
    ).resolves.toEqual({ kind: "ok", environmentId: "env-acme" });
    expect(fetchTeamEnvironmentViaHttpMock).toHaveBeenCalledTimes(1);
    expect(fetchTeamEnvironmentViaHttpMock).toHaveBeenLastCalledWith(
      "http://localhost:5005",
      "bearer-1",
      "team-acme",
    );

    for (const { secrets } of ENVIRONMENT_SECRETS_ANSWERS) {
      fetchMock.mockClear();
      fetchMock.mockImplementation(environmentProvidersFetch(secrets));
      await expect(
        providers(bareEvent(), "bearer-2", "env-acme"),
      ).resolves.toEqual(ENVIRONMENT_PROVIDERS_RESULT);
      expect(
        fetchMock.mock.calls.map(([input, init]) => [
          input,
          new Headers(init?.headers).get("authorization"),
        ]),
      ).toEqual([
        [
          "http://localhost:5005/api/v3/environments/env-acme/secrets?omit=holders,removed",
          "Bearer bearer-2",
        ],
        [
          "http://localhost:5005/api/v3/environments/env-acme/secrets/harness-connections",
          "Bearer bearer-2",
        ],
      ]);
    }

    for (const bad of [null, undefined, 7, {}]) {
      await expect(
        teamEnvironment(bareEvent(), bad, "team-acme"),
      ).resolves.toMatchObject(INVOKE_FAILURE);
      await expect(
        providers(bareEvent(), bad, "env-acme"),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    for (const bad of ["", null, undefined, 7, {}]) {
      await expect(
        teamEnvironment(bareEvent(), "bearer-1", bad),
      ).resolves.toMatchObject(INVOKE_FAILURE);
      await expect(
        providers(bareEvent(), "bearer-1", bad),
      ).resolves.toMatchObject(INVOKE_FAILURE);
    }
    expect(fetchTeamEnvironmentViaHttpMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it("keeps a replaced environment API key out of main logs, bridge errors, and renderer results", async () => {
    type ReplaceScenario =
      | {
          readonly kind: "response";
          readonly status: number;
          readonly body: unknown;
        }
      | { readonly kind: "throw-get" }
      | { readonly kind: "reject-post" };

    const apiKey = "TRAYCER_API_KEY_PRIVACY_CANARY_7a56d9";
    const request = {
      environmentId: "environment-1",
      profileId: "profile-1",
      harnessId: "claude",
      key: apiKey,
      expectedHostId: null,
    };
    const httpRequestBody = JSON.stringify({
      kind: "api_key",
      harnessId: request.harnessId,
      key: apiKey,
      expectedBindingVersion: 17,
    });
    const ipcRequestBody = JSON.stringify(request);
    const malformedRequest = {
      environmentId: "environment-1",
      profileId: "profile-1",
      key: apiKey,
    };
    const malformedRequestBody = JSON.stringify(malformedRequest);
    const scenarios: Array<ReplaceScenario> = [
      {
        kind: "response",
        status: 200,
        body: {
          profileId: request.profileId,
          harnessId: request.harnessId,
          kind: "api_key",
          status: "connected",
        },
      },
      { kind: "response", status: 409, body: { code: "binding-changed" } },
      {
        kind: "response",
        status: 422,
        body: { code: "harness_token_shape" },
      },
      { kind: "response", status: 401, body: { code: "unauthorized" } },
      { kind: "response", status: 403, body: { code: "forbidden" } },
      {
        kind: "response",
        status: 409,
        body: { code: "profile_record_account_unproven" },
      },
      {
        kind: "response",
        status: 404,
        body: { code: "profile_record_not_found" },
      },
      {
        kind: "response",
        status: 500,
        body: { code: "request_failed", message: "synthetic server detail" },
      },
      { kind: "throw-get" },
      { kind: "reject-post" },
    ];
    let scenario: ReplaceScenario = { kind: "throw-get" };
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "GET") {
        if (scenario.kind === "throw-get") {
          throw new Error("synthetic transport failure");
        }
        return jsonResponse(200, {
          connections: [{ profileId: request.profileId, bindingVersion: 17 }],
        });
      }
      if (scenario.kind === "reject-post") {
        return Promise.reject(new Error("synthetic transport failure"));
      }
      if (scenario.kind === "response") {
        return jsonResponse(scenario.status, scenario.body);
      }
      throw new Error("unexpected key replacement request");
    });
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const preload = buildAuthBridge();
    const rendererResults: unknown[] = [];
    const escapedErrors: unknown[] = [];
    for (const nextScenario of scenarios) {
      scenario = nextScenario;
      try {
        rendererResults.push(
          await preload.replaceEnvironmentApiKey("bearer-fixture", request),
        );
      } catch (error: unknown) {
        escapedErrors.push(error);
      }
    }

    const callsBeforeMalformed = fetchMock.mock.calls.length;
    try {
      rendererResults.push(
        await ipcRenderer.invoke(
          RunnerHostInvoke.replaceEnvironmentApiKey,
          "bearer-fixture",
          malformedRequest,
        ),
      );
    } catch (error: unknown) {
      escapedErrors.push(error);
    }
    bridge.dispose();

    const resultKinds = rendererResults.map((result) => {
      if (
        result !== null &&
        typeof result === "object" &&
        "kind" in result &&
        typeof result.kind === "string"
      ) {
        return result.kind;
      }
      return "invalid-result";
    });
    const resultsHaveClosedShape = rendererResults.every(
      (result) =>
        result !== null &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        Object.hasOwn(result, "kind") &&
        Object.keys(result).length === 1,
    );
    const observations = [
      recordedMainLoggerCalls.entries,
      escapedErrors,
      rendererResults,
    ];
    const keyIsAbsent = observations.every(
      (value) => !valueContainsText(value, apiKey),
    );
    const requestBodiesAreAbsent = [
      httpRequestBody,
      ipcRequestBody,
      malformedRequestBody,
    ].every((body) =>
      observations.every((value) => !valueContainsSerializedBody(value, body)),
    );

    expect(resultKinds).toEqual([
      "ok",
      "binding-changed",
      "malformed-key",
      "unauthorized",
      "forbidden",
      "account-unproven",
      "removed",
      "failed",
      "failed",
      "failed",
      "failed",
    ]);
    expect(resultsHaveClosedShape).toBe(true);
    expect(escapedErrors.length).toBe(0);
    expect(fetchMock.mock.calls.length - callsBeforeMalformed).toBe(0);
    expect(keyIsAbsent).toBe(true);
    expect(requestBodiesAreAbsent).toBe(true);
  });

  it("releases sleep prevention when the renderer process disappears", async () => {
    const mod = await import("../register-runner-ipc");
    const electron = await import("electron");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.powerSetSleepBlocked,
    );
    if (handler === undefined) {
      throw new Error("power handler missing");
    }
    const webContents = Object.assign(new EventEmitter(), { id: 0 });

    await handler({ sender: webContents, senderFrame: { parent: null } }, true);
    expect(electron.powerSaveBlocker.start).toHaveBeenCalledWith(
      "prevent-app-suspension",
    );

    webContents.emit(
      "render-process-gone",
      {},
      {
        reason: "crashed",
        exitCode: 1,
      },
    );

    expect(electron.powerSaveBlocker.stop).toHaveBeenCalledWith(1);
    bridge.dispose();
  });

  it("opens the native folder picker with multi-select directory support", async () => {
    const mod = await import("../register-runner-ipc");
    const electron = await import("electron");
    // The picked folder is remembered in user data, which the next run would
    // otherwise open the picker at.
    const userData = await mkdtemp(join(tmpdir(), "traycer-folder-picker-"));
    const getPath = vi.spyOn(electron.app, "getPath").mockReturnValue(userData);
    onTestFinished(async () => {
      getPath.mockRestore();
      await rm(userData, { recursive: true, force: true });
    });
    const showOpenDialog = vi.mocked(electron.dialog.showOpenDialog);
    showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["/tmp/project-a", "/tmp/project-b"],
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.workspaceFoldersPick,
    );
    expect(handler).toBeDefined();
    if (handler === undefined) {
      return;
    }

    await expect(handler(bareEvent())).resolves.toEqual([
      "/tmp/project-a",
      "/tmp/project-b",
    ]);
    expect(showOpenDialog).toHaveBeenCalledWith({
      properties: ["openDirectory", "multiSelections", "createDirectory"],
      defaultPath: userData,
    });
    bridge.dispose();
  });

  it("saves renderer-provided bytes through the native save dialog", async () => {
    const mod = await import("../register-runner-ipc");
    const electron = await import("electron");
    const dir = await mkdtemp(join(tmpdir(), "traycer-file-save-"));
    const target = join(dir, "diagram.png");
    const showSaveDialog = vi.mocked(electron.dialog.showSaveDialog);
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: target,
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const handler = ipcMainState.handlers.get(RunnerHostInvoke.fileSave);
    if (handler === undefined) {
      throw new Error("file save handler missing");
    }

    await expect(
      handler(bareEvent(), {
        name: "mermaid-diagram.png",
        type: "image/png",
        bytes: new Uint8Array([1, 2, 3]).buffer,
      }),
    ).resolves.toEqual({ name: "diagram.png", path: target });
    expect(showSaveDialog).toHaveBeenCalledWith({
      defaultPath: "mermaid-diagram.png",
      filters: [{ name: "PNG image", extensions: ["png"] }],
    });
    await expect(readFile(target)).resolves.toEqual(Buffer.from([1, 2, 3]));
    await rm(dir, { recursive: true, force: true });
    bridge.dispose();
  });

  it.each([
    { change: "sign-out", guard: true, writes: false },
    { change: "account switch", guard: true, writes: false },
    { change: "switch back", guard: true, writes: false },
    { change: "renewal", guard: true, writes: true },
    { change: "sign-out", guard: false, writes: true },
    { change: "main switches first", guard: true, writes: false },
    { change: "renderer switches first", guard: true, writes: false },
    { change: "switch during confirmation", guard: true, writes: false },
    { change: "window closes", guard: true, writes: false },
    { change: "no confirmation", guard: true, writes: false },
  ] as const)(
    "handles a native file save during $change (viewer guard: $guard)",
    async ({ change, guard, writes }) => {
      const { RunnerIpcBridge } = await import("../register-runner-ipc");
      const signingKey = createSigningKey("kid-export-viewer", "bearer");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jwksResponse([signingKey.publicJwk])),
      );
      const owner = "export-owner";
      const other = "other-viewer";
      const token = signingKey.sign(
        userBearerClaims(owner, Date.now() + 60_000),
      );
      const otherToken = signingKey.sign(
        userBearerClaims(other, Date.now() + 60_000),
      );
      const credentials = new EventEmitter<{
        removed: [RemovedAccountCredentials];
      }>();
      const verificationHeld = Promise.withResolvers<void>();
      const releaseVerification = Promise.withResolvers<void>();
      const authTokenStore = Object.assign(
        new FakeAuthTokenStore(async () => null),
        {
          onCredentialRemoved(
            listener: (removed: RemovedAccountCredentials) => void,
          ) {
            credentials.on("removed", listener);
            return () => {
              credentials.off("removed", listener);
            };
          },
          async deleteIfAccount(
            accountId: string,
            expectedToken: string | null | undefined,
          ): Promise<AccountCredentialDeletion> {
            if (accountId !== owner || expectedToken !== token)
              return { kind: "kept", credentials: null };
            credentials.emit("removed", {
              accountId,
              token,
              legacyEmail: "viewer@example.com",
            });
            return {
              kind: "deleted",
              accountId,
              token,
              refreshToken: "refresh-token",
            };
          },
          async acceptVerifiedSignIn(
            bearer: string,
            accept: () => number | null,
          ): Promise<number | null> {
            if (change === "renderer switches first" && bearer === otherToken) {
              verificationHeld.resolve();
              await releaseVerification.promise;
            }
            return accept();
          },
        },
      );
      const windowRegistry = new FakeWindowRegistry();
      windowRegistry.add("window-a", 101, buildWindow());
      windowRegistry.add("window-b", 202, buildWindow());
      const authSession = new DesktopAuthSession();
      const bridge = new RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore,
        windowRegistry,
        ownership: new EpicWindowOwnership(null),
        perWindowState: new PerWindowState(null),
        authSession,
        quitState: undefined,
      });
      const dir = await mkdtemp(join(tmpdir(), "traycer-export-save-"));
      const target = join(dir, "Artifacts.zip");
      onTestFinished(async () => {
        vi.useRealTimers();
        releaseVerification.resolve();
        bridge.dispose();
        await rm(dir, { recursive: true, force: true });
      });
      bridge.install();

      const saveFile = ipcMainState.handlers.get(RunnerHostInvoke.fileSave);
      const setSession = ipcMainState.handlers.get(
        RunnerHostInvoke.authSessionSet,
      );
      const deleteAccount = ipcMainState.handlers.get(
        RunnerHostInvoke.authTokenStoreDeleteIfAccount,
      );
      const answer = ipcMainState.handlers.get(
        RunnerHostInvoke.fileSaveViewerResponse,
      );
      if (
        saveFile === undefined ||
        setSession === undefined ||
        deleteAccount === undefined ||
        answer === undefined
      )
        throw new Error("Expected native save and auth IPC handlers");

      const origin = sender(101);
      const sibling = sender(202);
      const asked = Promise.withResolvers<unknown>();
      const send = vi.fn((channel: string, value: unknown) => {
        if (channel === RunnerHostEvent.confirmFileSaveViewer)
          asked.resolve(value);
      });
      Object.assign(origin.sender, { send });
      const signIn = (
        window: typeof origin,
        userId: string,
        bearer: string,
      ) => {
        const snapshot: DesktopAuthSessionSnapshot = {
          status: "signed-in",
          token: bearer,
          profile: { userId, userName: "Viewer", email: "viewer@example.com" },
          credentialVersion: 0,
        };
        return setSession(window, snapshot);
      };
      await expect(signIn(origin, owner, token)).resolves.toMatchObject({
        outcome: "accepted",
      });
      const switchAccount = () => signIn(sibling, other, otherToken);
      const requestId = "save-attempt";
      const input = {
        name: "Artifacts.zip",
        type: "application/zip",
        bytes: new Uint8Array([1, 2, 3]).buffer,
        ...(guard && { viewer: { userId: owner, requestId } }),
      };
      const choosePath = vi.mocked(dialog.showSaveDialog);
      if (change === "main switches first") {
        await expect(switchAccount()).resolves.toMatchObject({
          outcome: "accepted",
        });
        await expect(saveFile(origin, input)).resolves.toBeNull();
        expect(choosePath).not.toHaveBeenCalled();
        await expect(readFile(target)).rejects.toMatchObject({
          code: "ENOENT",
        });
        return;
      }

      const shown = Promise.withResolvers<void>();
      const picker = Promise.withResolvers<{
        canceled: boolean;
        filePath: string;
      }>();
      choosePath.mockImplementationOnce(() => {
        shown.resolve();
        return picker.promise;
      });
      const result = saveFile(origin, input);
      let pendingSwitch: unknown = null;
      await shown.promise;
      try {
        switch (change) {
          case "sign-out": {
            const accounts = new DesktopStateAdmissions(authSession);
            const service = new DesktopStateService({
              directory: join(dir, "desktop-state"),
              routes: [],
              logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
              fs: nodeDesktopStateFs,
              clock: systemDesktopStateClock,
            });
            const retired = Promise.withResolvers<void>();
            const onRetired = (snapshot: DesktopAuthSessionSnapshot): void => {
              if (snapshot.profile === null) retired.resolve();
            };
            authSession.on("change", onRetired);
            onTestFinished(() => {
              authSession.off("change", onRetired);
              accounts.dispose();
            });
            await service.load();
            bridge.installDesktopState(service, accounts, null);
            await expect(
              deleteAccount(sibling, owner, token),
            ).resolves.toMatchObject({ kind: "deleted" });
            await retired.promise;
            await service.flush();
            break;
          }
          case "renderer switches first":
            pendingSwitch = switchAccount();
            await verificationHeld.promise;
            break;
          case "account switch":
          case "switch back":
            await expect(switchAccount()).resolves.toMatchObject({
              outcome: "accepted",
            });
            if (change === "account switch") break;
          // Fall through: sign back in as the export owner.
          case "renewal": {
            const renewed = signingKey.sign(
              userBearerClaims(owner, Date.now() + 120_000),
            );
            await expect(
              signIn(sibling, owner, renewed),
            ).resolves.toMatchObject({ outcome: "accepted" });
            break;
          }
        }
      } finally {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        picker.resolve({ canceled: false, filePath: target });
      }

      if (
        change === "renewal" ||
        change === "renderer switches first" ||
        change === "switch during confirmation" ||
        change === "window closes" ||
        change === "no confirmation"
      ) {
        expect(await asked.promise).toBe(requestId);
        await expect(readFile(target)).rejects.toMatchObject({
          code: "ENOENT",
        });
        if (change === "window closes") origin.sender.destroy();
        else if (change === "no confirmation") {
          const settled = vi.fn();
          void Promise.resolve(result).then(settled);
          await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS - 1);
          expect(settled).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(1);
        } else {
          if (change === "switch during confirmation") {
            await expect(switchAccount()).resolves.toMatchObject({
              outcome: "accepted",
            });
          }
          if (change === "renderer switches first") {
            // A current response from another window cannot admit this export.
            await answer(sibling, requestId, true);
            expect(authSession.get().profile?.userId).toBe(owner);
          }
          await answer(origin, requestId, change !== "renderer switches first");
        }
      } else {
        expect(send).not.toHaveBeenCalled();
      }

      if (writes) {
        await expect(result).resolves.toEqual({
          name: "Artifacts.zip",
          path: target,
        });
        await expect(readFile(target)).resolves.toEqual(Buffer.from([1, 2, 3]));
      } else {
        await expect(result).resolves.toBeNull();
        await expect(readFile(target)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
      if (change === "renderer switches first") {
        releaseVerification.resolve();
        await expect(pendingSwitch).resolves.toMatchObject({
          outcome: "accepted",
        });
      }
    },
  );

  it("returns null when the native save dialog is cancelled", async () => {
    const mod = await import("../register-runner-ipc");
    const electron = await import("electron");
    const showSaveDialog = vi.mocked(electron.dialog.showSaveDialog);
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: "" });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const handler = ipcMainState.handlers.get(RunnerHostInvoke.fileSave);
    if (handler === undefined) {
      throw new Error("file save handler missing");
    }

    await expect(
      handler(bareEvent(), {
        name: "mermaid-diagram.png",
        type: "image/png",
        bytes: new Uint8Array([1, 2, 3]).buffer,
      }),
    ).resolves.toBeNull();
    bridge.dispose();
  });

  it.skipIf(process.platform === "win32")(
    "keeps known CLI config reasons and omits raw child output from failure replies",
    async () => {
      const { RunnerIpcBridge } = await import("../register-runner-ipc");
      const discovery = await import("../../cli/cli-discovery");
      const dir = await mkdtemp(join(tmpdir(), "traycer-env-command-"));
      const command = join(dir, "traycer");
      const value = "synthetic-private-override";
      const discover = vi.spyOn(discovery, "discoverCli").mockResolvedValue({
        kind: "bundled",
        binaryPath: command,
      });
      const bridge = new RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      try {
        await writeFile(
          command,
          `#!/bin/sh
case "$2:$3" in
  env:set)
    [ "$7" = '${value}' ] || exit 24
    if [ "$5" = "INVALID-KEY" ]; then
      printf "error: config env set: invalid key '%s'. Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/ [code=E_CONFIG_INVALID_VALUE]\\n" "$5" >&2
      exit 1
    fi
    printf 'error: Could not store: %s [code=E_CONFIG_INVALID_VALUE]\\n' "$7" >&2
    exit 23
    ;;
  env:delete)
    printf 'error: (no override for %s) [code=E_CONFIG_MISSING_KEY]\\n' "$5" >&2
    ;;
  shell:add)
    case "$5" in
      */missing) reason="does not exist on this machine" ;;
      *) reason="exists but is not executable" ;;
    esac
    printf "error: config shell add: '%s' %s [code=E_CONFIG_INVALID_VALUE]\\n" "$5" "$reason" >&2
    ;;
esac
exit 1
`,
          { mode: 0o700 },
        );
        bridge.install();
        const set = ipcMainState.handlers.get(
          RunnerHostInvoke.traycerConfigEnvSet,
        );
        const deleteOverride = ipcMainState.handlers.get(
          RunnerHostInvoke.traycerConfigEnvDelete,
        );
        const addShell = ipcMainState.handlers.get(
          RunnerHostInvoke.traycerConfigShellAdd,
        );
        if (
          set === undefined ||
          deleteOverride === undefined ||
          addShell === undefined
        )
          throw new Error("CLI config handler missing");
        await expect(
          set(bareEvent(), { key: "FIXTURE_KEY", value }),
        ).resolves.toEqual({
          ...INVOKE_FAILURE,
          displayMessage: "The Traycer CLI exited with status 23.",
        });
        await expect(
          set(bareEvent(), { key: "FIXTURE_KEY", value: `${value}\0` }),
        ).resolves.toEqual({
          runnerHostFault: { code: "ERR_INVALID_ARG_VALUE", name: "TypeError" },
          displayMessage:
            "The Traycer CLI could not complete the command (ERR_INVALID_ARG_VALUE).",
        });
        const invalidValue = {
          code: "E_CONFIG_INVALID_VALUE",
          name: "ConfigCliDisplayError",
        };
        await expect(
          set(bareEvent(), { key: "INVALID-KEY", value }),
        ).resolves.toEqual({
          runnerHostFault: invalidValue,
          displayMessage:
            "config env set: invalid key 'INVALID-KEY'. Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/",
        });
        await expect(
          deleteOverride(bareEvent(), { key: "FIXTURE_KEY" }),
        ).resolves.toEqual({
          runnerHostFault: {
            code: "E_CONFIG_MISSING_KEY",
            name: "ConfigCliDisplayError",
          },
          displayMessage: "(no override for FIXTURE_KEY)",
        });
        for (const [filename, reason] of [
          ["missing", "does not exist on this machine"],
          ["non-executable", "exists but is not executable"],
        ]) {
          await expect(
            addShell(bareEvent(), { path: join(dir, filename) }),
          ).resolves.toEqual({
            runnerHostFault: invalidValue,
            displayMessage: `config shell add: 'the local path' ${reason}`,
          });
        }
      } finally {
        discover.mockRestore();
        bridge.dispose();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "shows a refused config save by its code, whatever team the line names",
    async () => {
      const { RunnerIpcBridge } = await import("../register-runner-ipc");
      const discovery = await import("../../cli/cli-discovery");
      const dir = await mkdtemp(join(tmpdir(), "traycer-save-refusal-"));
      const command = join(dir, "traycer");
      const stderrLine = join(dir, "stderr-line");
      const discover = vi.spyOn(discovery, "discoverCli").mockResolvedValue({
        kind: "bundled",
        binaryPath: command,
      });
      const bridge = new RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      try {
        await writeFile(
          command,
          `#!/bin/sh
cat '${stderrLine}' >&2
exit 1
`,
          { mode: 0o700 },
        );
        bridge.install();
        const saves = [
          {
            channel: RunnerHostInvoke.traycerConfigShellSet,
            payload: { path: "/bin/sh", args: null },
          },
          {
            channel: RunnerHostInvoke.traycerConfigShellAdd,
            payload: { path: "/bin/sh" },
          },
          {
            channel: RunnerHostInvoke.traycerConfigShellRemove,
            payload: { path: "/bin/sh" },
          },
          {
            channel: RunnerHostInvoke.traycerConfigShellReset,
            payload: undefined,
          },
        ].map(({ channel, payload }) => {
          const handler = ipcMainState.handlers.get(channel);
          if (handler === undefined)
            throw new Error("CLI config handler missing");
          return () => handler(bareEvent(), payload);
        });
        const refusals = [
          {
            line: "error: This computer belongs to Acme. Change this in Settings \u25B8 Acme. [code=E_CONFIG_TEAM_HOST]",
            code: "E_CONFIG_TEAM_HOST",
            displayMessage:
              "This computer belongs to a team. Change this in Settings \u25B8 your team.",
          },
          {
            line: "error: Sign in first. [code=E_AUTH_NO_CREDENTIALS]",
            code: "E_AUTH_NO_CREDENTIALS",
            displayMessage: "Sign in to change this.",
          },
        ];
        for (const { line, code, displayMessage } of refusals) {
          await writeFile(stderrLine, `${line}\n`);
          for (const save of saves) {
            await expect(save()).resolves.toEqual({
              runnerHostFault: { code, name: "ConfigCliDisplayError" },
              displayMessage,
            });
          }
          await writeFile(stderrLine, `error: [code=${code}] was not it\n`);
          for (const save of saves) {
            await expect(save()).resolves.toEqual({
              ...INVOKE_FAILURE,
              displayMessage: "The Traycer CLI exited with status 1.",
            });
          }
        }
      } finally {
        discover.mockRestore();
        bridge.dispose();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it("opens only files the native save dialog wrote, and surfaces OS open failures", async () => {
    const mod = await import("../register-runner-ipc");
    const electron = await import("electron");
    const dir = await mkdtemp(join(tmpdir(), "traycer-file-open-"));
    const target = join(dir, "usage.png");
    vi.mocked(electron.dialog.showSaveDialog).mockResolvedValue({
      canceled: false,
      filePath: target,
    });
    const openPath = vi.mocked(electron.shell.openPath);
    openPath.mockClear();
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const save = ipcMainState.handlers.get(RunnerHostInvoke.fileSave);
    const open = ipcMainState.handlers.get(RunnerHostInvoke.fileOpenSaved);
    if (save === undefined || open === undefined) {
      throw new Error("file save/open handlers missing");
    }

    // A path nothing saved is refused without touching the OS - the
    // renderer cannot turn this channel into "open any file".
    await expect(open(bareEvent(), target)).resolves.toMatchObject(
      INVOKE_FAILURE,
    );
    await expect(open(bareEvent(), 42)).resolves.toMatchObject(INVOKE_FAILURE);
    expect(openPath).not.toHaveBeenCalled();

    await save(bareEvent(), {
      name: "usage.png",
      type: "image/png",
      bytes: new Uint8Array([9]).buffer,
    });
    await expect(open(bareEvent(), target)).resolves.toBeUndefined();
    expect(openPath).toHaveBeenCalledWith(target);

    // `shell.openPath` reports failure as a non-empty string, not a throw.
    openPath.mockResolvedValueOnce(
      `No application knows how to open '${target}'`,
    );
    await expect(open(bareEvent(), target)).resolves.toEqual({
      ...INVOKE_FAILURE,
      displayMessage: "No application knows how to open 'the local path'",
    });

    await rm(dir, { recursive: true, force: true });
    bridge.dispose();
  });

  it("claims and releases epic ownership through sender-scoped IPC", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const ownership = new EpicWindowOwnership(null);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    const claimHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.ownershipClaim,
    );
    const releaseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.ownershipRelease,
    );
    if (claimHandler === undefined || releaseHandler === undefined) {
      throw new Error("ownership handlers missing");
    }

    expect(
      await Promise.resolve(claimHandler(sender(101), "tab-a", "epic-a")),
    ).toEqual({ ok: true });
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
    ]);
    expect(windowA.sentMessages).toContainEqual({
      channel: RunnerHostEvent.ownershipChange,
      payload: [{ tabId: "tab-a", epicId: "epic-a", windowId: "window-a" }],
    });
    expect(windowB.sentMessages).toContainEqual({
      channel: RunnerHostEvent.ownershipChange,
      payload: [{ tabId: "tab-a", epicId: "epic-a", windowId: "window-a" }],
    });

    expect(
      await Promise.resolve(claimHandler(sender(202), "tab-a", "epic-a")),
    ).toEqual({ ok: false, currentOwner: "window-a" });
    expect(registry.mostRecentlyFocusedId()).toBe("window-a");

    await releaseHandler(sender(202), "tab-a");
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
    ]);

    await releaseHandler(sender(101), "tab-a");
    expect(ownership.snapshot()).toEqual([]);
    expect(windowA.sentMessages).toContainEqual({
      channel: RunnerHostEvent.ownershipChange,
      payload: [],
    });
    bridge.dispose();
  });

  it("attributes an epic-visibility report to its sender window and fans the map to every window", async () => {
    // The renderer half of this can only be right if main
    // (a) keys the report on the SENDER rather than anything in the payload,
    // and (b) fans the WHOLE per-window map, since the receiving window has to
    // be able to exclude its own row.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    const reportHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilityReport,
    );
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilitySnapshot,
    );
    if (reportHandler === undefined || snapshotHandler === undefined) {
      throw new Error("epic visibility handlers missing");
    }

    await Promise.resolve(reportHandler(sender(101), ["epic-a", "epic-b"]));
    expect(await Promise.resolve(snapshotHandler(sender(101)))).toEqual([
      { windowId: "window-a", epicIds: ["epic-a", "epic-b"] },
    ]);
    for (const target of [windowA, windowB]) {
      expect(target.sentMessages).toContainEqual({
        channel: RunnerHostEvent.epicVisibilityChange,
        payload: [{ windowId: "window-a", epicIds: ["epic-a", "epic-b"] }],
      });
    }

    // An unchanged report is not an event. The renderer sends its whole
    // roll-up on every visibility edge, and most edges do not move the set.
    windowB.sentMessages.length = 0;
    await Promise.resolve(reportHandler(sender(101), ["epic-b", "epic-a"]));
    expect(windowB.sentMessages).toEqual([]);

    // An empty report removes the row rather than parking an empty one, so
    // `retainWindows`' prune-by-key and this agree on what "shows nothing"
    // looks like.
    await Promise.resolve(reportHandler(sender(202), ["epic-a"]));
    await Promise.resolve(reportHandler(sender(101), []));
    expect(await Promise.resolve(snapshotHandler(sender(202)))).toEqual([
      { windowId: "window-b", epicIds: ["epic-a"] },
    ]);
    bridge.dispose();
  });

  it("rejects a malformed epic-visibility report and leaves the sender's previous row standing (fixup 2, item 1)", async () => {
    // `parseEpicIds` used to be a filter that dropped bad entries and stored
    // the rest. It is now a zod schema whose `.parse` throws, so a malformed
    // report rejects the whole invoke instead of quietly becoming an
    // under-report - an empty/partial row reads as "this window shows less
    // than it does" and would let another window park an epic still on
    // screen here.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const reportHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilityReport,
    );
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilitySnapshot,
    );
    if (reportHandler === undefined || snapshotHandler === undefined) {
      throw new Error("epic visibility handlers missing");
    }

    // Establish a well-formed previous row for window-a.
    await Promise.resolve(reportHandler(sender(101), ["epic-a", "epic-b"]));
    expect(await Promise.resolve(snapshotHandler(sender(101)))).toEqual([
      { windowId: "window-a", epicIds: ["epic-a", "epic-b"] },
    ]);

    const malformedReports: readonly unknown[] = [
      // Not an array at all.
      "epic-a",
      // Array containing a non-string.
      ["epic-a", 7],
      // An id one character over the 128-char bound.
      ["a".repeat(129)],
      // 257 ids - one over the 256-id count cap.
      Array.from({ length: 257 }, (_, i) => `epic-${i}`),
    ];

    for (const malformed of malformedReports) {
      await expect(
        reportHandler(sender(101), malformed),
      ).resolves.toMatchObject({
        runnerHostFault: { code: null },
      });
      // The arm that matters: window-a's PREVIOUS row still stands. The old
      // filter-and-keep behaviour would have replaced it with the surviving
      // (possibly empty) subset, which deletes the row and reads as hidden.
      expect(await Promise.resolve(snapshotHandler(sender(101)))).toEqual([
        { windowId: "window-a", epicIds: ["epic-a", "epic-b"] },
      ]);
    }

    bridge.dispose();
  });

  it("tells each window about its OWN on-screen state on minimize/restore and hide/show, and answers the snapshot per sender", async () => {
    // Renderer parking's window-level input. While a WebRTC video
    // plane has turned background throttling off, the renderer cannot observe
    // minimise itself: `document.visibilityState` stays "visible" through
    // minimise and hide. So main derives "on screen" from the BrowserWindow
    // and pushes it to THAT window only - a minimised window A must not make
    // window B think it is hidden.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    let aMinimised = false;
    let aVisible = true;
    const windowAOnScreen: IpcManagedWindow = {
      ...windowA,
      isVisible: () => aVisible,
      isMinimized: () => aMinimised,
    };
    registry.add("window-a", 101, windowAOnScreen);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowVisibilitySnapshot,
    );
    if (snapshotHandler === undefined) {
      throw new Error("window visibility snapshot handler missing");
    }
    const ownVisibilityEvents = (target: CapturingWindow): unknown[] =>
      target.sentMessages
        .filter((m) => m.channel === RunnerHostEvent.windowVisibilityChange)
        .map((m) => m.payload);
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    // Per SENDER: the same invoke answers differently for each window. The
    // answer is also what A was TOLD, so restoring A afterwards is an edge
    // (A hears `true`) while B, told nothing, stays on its default.
    aMinimised = true;
    expect(await Promise.resolve(snapshotHandler(sender(101)))).toBe(false);
    expect(await Promise.resolve(snapshotHandler(sender(202)))).toBe(true);
    aMinimised = false;
    registry.emitGeometry();
    expect(ownVisibilityEvents(windowA)).toEqual([true]);
    expect(ownVisibilityEvents(windowB)).toEqual([]);
    windowA.sentMessages.length = 0;

    // Minimise A: the registry's `geometry` event carries no window id, so
    // main re-derives every window and sends only the ones that MOVED. A
    // gets `false`; B, unchanged, hears nothing about A.
    aMinimised = true;
    registry.emitGeometry();
    expect(ownVisibilityEvents(windowA)).toEqual([false]);
    expect(ownVisibilityEvents(windowB)).toEqual([]);

    // A second geometry event with nothing moved (a maximize, say) is not an
    // event in the renderer.
    registry.emitGeometry();
    expect(ownVisibilityEvents(windowA)).toEqual([false]);

    // Restore.
    aMinimised = false;
    registry.emitGeometry();
    expect(ownVisibilityEvents(windowA)).toEqual([false, true]);

    // Hide/show travel on the registry's `change` event instead; same answer.
    aVisible = false;
    registry.add("window-c", 303, buildWindow()); // any `change` emission
    expect(ownVisibilityEvents(windowA)).toEqual([false, true, false]);
    expect(ownVisibilityEvents(windowB)).toEqual([]);
    // (The handler's "unattributable sender answers visible" arm is not
    // reachable here: `handleInvoke` rejects an unregistered sender as
    // untrusted before any handler runs.)

    bridge.dispose();
  });

  it("sets background throttling on the asking window's own WebContents, and rejects a non-boolean demand", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.backgroundRenderingSet,
    );
    if (handler === undefined) {
      throw new Error("background rendering handler missing");
    }
    // The asking window's own WebContents, with Electron's real state: one
    // throttling boolean (on by default) and a count of the calls that reach it.
    const webContents = { throttling: true, setCalls: 0 };
    const askingEvent = {
      ...sender(101),
      sender: {
        id: 101,
        isDestroyed: (): boolean => false,
        getBackgroundThrottling: (): boolean => webContents.throttling,
        setBackgroundThrottling: (allowed: boolean): void => {
          webContents.setCalls += 1;
          webContents.throttling = allowed;
        },
      },
    };

    // A required demand turns throttling off; releasing it turns it back on.
    await Promise.resolve(handler(askingEvent, true));
    expect(webContents.throttling).toBe(false);
    await Promise.resolve(handler(askingEvent, false));
    expect(webContents.throttling).toBe(true);
    expect(webContents.setCalls).toBe(2);

    // A repeat of the current state never reaches Electron (each call there
    // re-shows a hidden widget).
    await Promise.resolve(handler(askingEvent, false));
    expect(webContents.setCalls).toBe(2);

    // Anything but a boolean is refused without touching the window.
    await expect(handler(askingEvent, "true")).resolves.toMatchObject(
      INVOKE_FAILURE,
    );
    await expect(handler(askingEvent, undefined)).resolves.toMatchObject(
      INVOKE_FAILURE,
    );
    expect(webContents.setCalls).toBe(2);
    expect(webContents.throttling).toBe(true);

    bridge.dispose();
  });

  it("tells a window shown for the first time that it is on screen when its startup snapshot said it was not (Codex re-review of 343f6cc0b9, P1)", async () => {
    // Production registers its `show: false` windows BEFORE `bridge.install`
    // (`desktop-startup.ts`), so no registry event has run for them under
    // this channel when the renderer's startup snapshot asks. The snapshot
    // answers `false`; the window is then shown. An earlier cut memoised
    // only what `publish` had sent and read an absent entry as `true`, so the
    // derived `true` on show matched the default and nothing was sent - the
    // renderer kept `false` and parked the epic on screen. The memo now
    // records what the window was TOLD, by every route.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    let aVisible = false;
    const hiddenAtStartup: IpcManagedWindow = {
      ...windowA,
      isVisible: () => aVisible,
    };
    registry.add("window-a", 101, hiddenAtStartup);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowVisibilitySnapshot,
    );
    if (snapshotHandler === undefined) {
      throw new Error("window visibility snapshot handler missing");
    }
    windowA.sentMessages.length = 0;
    const ownVisibilityEvents = (): unknown[] =>
      windowA.sentMessages
        .filter((m) => m.channel === RunnerHostEvent.windowVisibilityChange)
        .map((m) => m.payload);

    expect(await Promise.resolve(snapshotHandler(sender(101)))).toBe(false);
    expect(ownVisibilityEvents()).toEqual([]);

    // Shown: the registry emits `change`, and the renderer - last told
    // `false` - must hear `true`.
    aVisible = true;
    registry.add("window-b", 202, buildWindow()); // any `change` emission
    expect(ownVisibilityEvents()).toEqual([true]);

    // And not again on the next unrelated change.
    registry.add("window-c", 303, buildWindow());
    expect(ownVisibilityEvents()).toEqual([true]);

    bridge.dispose();
  });

  it("accepts an epic-visibility report at the exact count and id-length boundaries (fixup 2, item 1)", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const reportHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilityReport,
    );
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilitySnapshot,
    );
    if (reportHandler === undefined || snapshotHandler === undefined) {
      throw new Error("epic visibility handlers missing");
    }

    const boundaryIds = [
      "a".repeat(128),
      ...Array.from({ length: 255 }, (_, i) => `epic-${i}`),
    ];
    expect(boundaryIds).toHaveLength(256);

    await expect(
      reportHandler(sender(101), boundaryIds),
    ).resolves.toBeUndefined();
    expect(await Promise.resolve(snapshotHandler(sender(101)))).toEqual([
      { windowId: "window-a", epicIds: boundaryIds },
    ]);

    bridge.dispose();
  });

  it("markRendererUnavailable clears the window's epic-visibility row and fans the reduced map out (fixup 2, item 3)", async () => {
    // A renderer that crashes while its BrowserWindow stays registered would
    // otherwise leave its last visible report standing forever - `retainWindows`
    // prunes by window REGISTRATION, which this window still has, so nothing
    // else clears the row. `markRendererUnavailable` now reports an empty set
    // for the window, which deletes the row the same way a window that
    // genuinely stopped showing anything does.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const reportHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilityReport,
    );
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilitySnapshot,
    );
    if (reportHandler === undefined || snapshotHandler === undefined) {
      throw new Error("epic visibility handlers missing");
    }

    await Promise.resolve(reportHandler(sender(101), ["epic-a"]));
    await Promise.resolve(reportHandler(sender(202), ["epic-b"]));
    expect(await Promise.resolve(snapshotHandler(sender(101)))).toEqual([
      { windowId: "window-a", epicIds: ["epic-a"] },
      { windowId: "window-b", epicIds: ["epic-b"] },
    ]);
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    bridge.markRendererUnavailable("window-a");

    expect(await Promise.resolve(snapshotHandler(sender(202)))).toEqual([
      { windowId: "window-b", epicIds: ["epic-b"] },
    ]);
    // The other window actually depends on the fan-out, not just the snapshot
    // read: it must receive the reduced map so its own parking decision can
    // react.
    expect(windowB.sentMessages).toContainEqual({
      channel: RunnerHostEvent.epicVisibilityChange,
      payload: [{ windowId: "window-b", epicIds: ["epic-b"] }],
    });

    bridge.dispose();
  });

  it("an app-level render-process-gone clears the crashed window's epic-visibility row (fixup 2, class sweep on item 3)", async () => {
    // `markRendererUnavailable` alone does NOT cover this. It is reached
    // through the browser-view attachment's own `render-process-gone`
    // listener, and that listener is attached lazily the first time a browser
    // tile attaches to a window, and detached when the last one goes. A window
    // that never opened a browser tile therefore has no such listener at all,
    // so a renderer crash there would leave its row until the window closed,
    // blocking every other window from parking those epics for that long.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const reportHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilityReport,
    );
    const snapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.epicVisibilitySnapshot,
    );
    if (reportHandler === undefined || snapshotHandler === undefined) {
      throw new Error("epic visibility handlers missing");
    }
    await Promise.resolve(reportHandler(sender(101), ["epic-a"]));
    await Promise.resolve(reportHandler(sender(202), ["epic-b"]));
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    const goneListeners = appEventState.listeners.get("render-process-gone");
    if (goneListeners === undefined || goneListeners.size === 0) {
      throw new Error("no app-level render-process-gone listener registered");
    }
    for (const listener of goneListeners) {
      listener({}, { id: 101 });
    }

    expect(await Promise.resolve(snapshotHandler(sender(202)))).toEqual([
      { windowId: "window-b", epicIds: ["epic-b"] },
    ]);
    expect(windowB.sentMessages).toContainEqual({
      channel: RunnerHostEvent.epicVisibilityChange,
      payload: [{ windowId: "window-b", epicIds: ["epic-b"] }],
    });

    // A crash from webContents this bridge does not know about is ignored
    // rather than mistaken for some window: `getRecordByWebContentsId` answers
    // undefined and nothing is cleared.
    windowB.sentMessages.length = 0;
    for (const listener of goneListeners) {
      listener({}, { id: 999 });
    }
    expect(windowB.sentMessages).toHaveLength(0);

    bridge.dispose();
  });

  it("markRendererUnavailable emits no epic-visibility fan-out for a window with no row (fixup 2, item 3)", async () => {
    // `EpicWindowVisibility.report` already returns early on an empty report
    // for a window it holds no row for (current === undefined path); pin that
    // this stays true when the empty report is driven through
    // `markRendererUnavailable`, so a renderer that crashes with nothing
    // reported does not cause a spurious fan-out to every other window.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    bridge.markRendererUnavailable("window-a");

    expect(windowA.sentMessages).toEqual([]);
    expect(windowB.sentMessages).toEqual([]);

    bridge.dispose();
  });

  it("prunes a closed window's per-window restore state + ownership on a deliberate mid-session close (other windows remain)", async () => {
    // Closing one of several open windows is a deliberate mid-session close, not
    // a quit gesture: the closed window's restore snapshot must be pruned so a
    // relaunch does not resurrect it, while the remaining window's snapshot
    // survives untouched. (Last-window / quit-in-progress closes PRESERVE the
    // snapshot instead - covered by the two tests below.)
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-a", "epic-a", "window-a");
    ownership.claim("tab-b", "epic-b", "window-b");
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    perWindowState.update("window-b", {
      epicTabs: [{ id: "tab-b", epicId: "epic-b", name: "Beta" }],
      activeTabId: "tab-b",
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    const closeHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowsRequestClose,
    );
    if (closeHandler === undefined) {
      throw new Error("windowsRequestClose handler missing");
    }

    await closeHandler(sender(202), "window-b");

    expect(registry.closeRequests).toEqual(["window-b"]);
    expect(perWindowState.get("window-a")).toMatchObject({
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    expect(perWindowState.get("window-b")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
    ]);
    expect(windowA.sentMessages).toContainEqual({
      channel: RunnerHostEvent.windowsChange,
      payload: [
        {
          windowId: "window-a",
          title: "window-a",
          isFocused: true,
          isVisible: true,
        },
      ],
    });
    bridge.dispose();
  });

  it("preserves the per-window restore snapshot when the LAST window closes (quit/leave gesture)", async () => {
    // Win/Linux: last-window `closed` fires this listener BEFORE
    // `window-all-closed` -> `app.quit()`, so `quitState` is not yet set. macOS:
    // a red-light close of the last window keeps the app alive. Either way the
    // snapshot must survive so a later quit -> relaunch (or dock `activate`)
    // restores it.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-a", "epic-a", "window-a");
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const closeHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowsRequestClose,
    );
    if (closeHandler === undefined) {
      throw new Error("windowsRequestClose handler missing");
    }

    await closeHandler(sender(101), "window-a");

    expect(registry.closeRequests).toEqual(["window-a"]);
    expect(registry.records()).toEqual([]);
    // The snapshot is preserved (NOT cleared) for restore.
    expect(perWindowState.get("window-a")).toMatchObject({
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    bridge.dispose();
  });

  it("preserves closing windows while the shell is quitting, even when others remain", async () => {
    // Defense-in-depth for the quit sequence: if a window `closed` event races
    // the registry-change listener while more windows are still open during a
    // quit, the snapshot must NOT be pruned - all windows' state is restored on
    // the next launch.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-b", "epic-b", "window-b");
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    perWindowState.update("window-b", {
      epicTabs: [{ id: "tab-b", epicId: "epic-b", name: "Beta" }],
      activeTabId: "tab-b",
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: { isQuitting: () => true },
    });
    bridge.install();

    const closeHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowsRequestClose,
    );
    if (closeHandler === undefined) {
      throw new Error("windowsRequestClose handler missing");
    }

    // window-a is closed while window-b remains open, but the shell is quitting.
    await closeHandler(sender(101), "window-a");

    expect(perWindowState.get("window-a")).toMatchObject({
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
    });
    expect(perWindowState.get("window-b")).toMatchObject({
      epicTabs: [{ id: "tab-b", epicId: "epic-b", name: "Beta" }],
      activeTabId: "tab-b",
    });
    bridge.dispose();
  });

  it("moves an owned Epic into a prepared new window through the canonical open-in-new-window IPC", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const ownership = new EpicWindowOwnership(null);
    const perWindowState = new PerWindowState(null);
    ownership.claim("tab-a", "epic-a", "window-a");
    perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-b", epicId: "epic-b", name: "Beta" },
      ],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { root: null, activeTileId: null } },
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const openHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
    );
    if (openHandler === undefined) {
      throw new Error("open-in-new-window handler missing");
    }

    await expect(
      Promise.resolve(openHandler(sender(101), "epic-a", "Ignored", "tab-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });

    expect(registry.initialRoutes).toEqual(["/task/epic-a/tab-a"]);
    expect(registry.mostRecentlyFocusedId()).toBe("created-1");
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "created-1" },
    ]);
    expect(perWindowState.get("window-a")).toMatchObject({
      epicTabs: [{ id: "tab-b", epicId: "epic-b", name: "Beta" }],
      activeTabId: "tab-b",
    });
    expect(perWindowState.get("window-a").canvasByTabId).toEqual({});
    expect(perWindowState.get("created-1")).toEqual({
      revision: 1,
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { root: null, activeTileId: null } },
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    bridge.dispose();
  });

  it("rolls back ownership and destination state when the move destination fails to load", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.createFailure = new Error("load failed");
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const ownership = new EpicWindowOwnership(null);
    const perWindowState = new PerWindowState(null);
    ownership.claim("tab-a", "epic-a", "window-a");
    perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-b", epicId: "epic-b", name: "Beta" },
      ],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { root: null, activeTileId: null } },
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const openHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
    );
    if (openHandler === undefined) {
      throw new Error("open-in-new-window handler missing");
    }

    await expect(
      Promise.resolve(openHandler(sender(101), "epic-a", "Ignored", "tab-a")),
    ).resolves.toMatchObject(INVOKE_FAILURE);

    expect(registry.closeRequests).toEqual([]);
    expect(registry.forceCloseRequests).toEqual(["created-1"]);
    expect(registry.getRecordById("created-1")).toBeNull();
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
    ]);
    expect(perWindowState.get("window-a")).toEqual({
      revision: 1,
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-b", epicId: "epic-b", name: "Beta" },
      ],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { root: null, activeTileId: null } },
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    expect(perWindowState.get("created-1")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    bridge.dispose();
  });

  it("focuses the existing owner instead of duplicating an already-open Epic", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-a", "epic-a", "window-b");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const openHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
    );
    if (openHandler === undefined) {
      throw new Error("open-in-new-window handler missing");
    }

    await expect(
      Promise.resolve(openHandler(sender(101), "epic-a", "Alpha", "tab-a")),
    ).resolves.toEqual({ result: "focused", windowId: "window-b" });

    expect(registry.createCount).toBe(0);
    expect(registry.mostRecentlyFocusedId()).toBe("window-b");
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-b" },
    ]);
    bridge.dispose();
  });

  it("delivers the payload-free browser-return signal over the authCallback channel", async () => {
    const mod = await import("../register-runner-ipc");
    const host = new FakeHost();
    const bridge = new mod.RunnerIpcBridge({
      host,
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    bridge.deliverAuthReturnSignal();
    bridge.deliverAuthReturnSignal();

    const callbacks = sentMessages.filter(
      (m) => m.channel === RunnerHostEvent.authCallback,
    );
    // The renderer turns each signal into a poll nudge; the channel carries no
    // token or code, so the payload is undefined.
    expect(callbacks).toEqual([
      { channel: RunnerHostEvent.authCallback, payload: undefined },
      { channel: RunnerHostEvent.authCallback, payload: undefined },
    ]);
    bridge.dispose();
  });

  it("routes auth callbacks to the MRU window when a registry is installed", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    registry.focusById("window-a");
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    bridge.deliverAuthReturnSignal();

    expect(windowA.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.authCallback,
        payload: undefined,
      },
    ]);
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.trayEpicSelected,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("routes tray epic selections to the owning window and falls back to MRU", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-owned", "epic-owned", "window-a");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    registry.focusById("window-b");
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    bridge.deliverTrayEpicSelected("epic-owned");
    expect(registry.mostRecentlyFocusedId()).toBe("window-a");
    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.trayEpicSelected,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.trayEpicSelected,
        payload: "epic-owned",
      },
    ]);
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.trayEpicSelected,
      ),
    ).toEqual([]);

    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    registry.focusById("window-b");
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    bridge.deliverTrayEpicSelected("unowned-epic");
    expect(registry.mostRecentlyFocusedId()).toBe("window-b");
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.trayEpicSelected,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.trayEpicSelected,
        payload: "unowned-epic",
      },
    ]);
    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.trayEpicSelected,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("falls back to MRU only for renderer-hosted dialog menu commands", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    windowA.setFocused(true);
    windowB.setFocused(false);
    expect(bridge.dispatchMenuCommand("app.openLogs")).toBe(true);
    expect(windowA.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: { command: "app.openLogs", windowId: "window-a" },
      },
    ]);
    expect(windowB.sentMessages).toEqual([]);

    windowA.setFocused(false);
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    expect(bridge.dispatchMenuCommand("app.aboutDetails")).toBe(true);
    expect(registry.mostRecentlyFocusedId()).toBe("window-b");
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.menuCommand,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: { command: "app.aboutDetails", windowId: "window-b" },
      },
    ]);
    windowB.setFocused(false);
    windowB.sentMessages.length = 0;
    expect(bridge.dispatchMenuCommand("epic.openInNewWindow")).toBe(true);
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.menuCommand,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: { command: "epic.openInNewWindow", windowId: "window-b" },
      },
    ]);
    windowB.sentMessages.length = 0;
    // Tray "Update available: <ver> - Install" can fire with no focused
    // renderer (tray click while another app is foregrounded). The
    // dispatcher must fall back to the MRU renderer so the in-app install
    // mutation still runs.
    expect(bridge.dispatchMenuCommand("host.installUpdate")).toBe(true);
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.menuCommand,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: {
          command: "host.installUpdate",
          windowId: "window-b",
        },
      },
    ]);
    windowB.sentMessages.length = 0;
    // Tray "Settings…" / "Sign In" fire in the same no-focused-renderer
    // situation and must reach the MRU renderer instead of no-oping.
    expect(bridge.dispatchMenuCommand("app.openSettings")).toBe(true);
    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.menuCommand,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: {
          command: "app.openSettings",
          windowId: "window-b",
        },
      },
    ]);
    bridge.dispose();
  });

  it("does not fall back to MRU for focused-window menu commands", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    expect(bridge.dispatchMenuCommand("epic.closeTab")).toBe(false);
    expect(bridge.dispatchMenuCommand("window.closeWindow")).toBe(false);
    expect(windowA.sentMessages).toEqual([]);
    expect(windowB.sentMessages).toEqual([]);

    windowB.setFocused(true);
    expect(bridge.dispatchMenuCommand("epic.closeTab")).toBe(true);
    expect(windowB.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: { command: "epic.closeTab", windowId: "window-b" },
      },
    ]);
    windowB.sentMessages.length = 0;
    expect(bridge.dispatchMenuCommand("window.closeWindow")).toBe(true);
    expect(windowB.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.menuCommand,
        payload: { command: "window.closeWindow", windowId: "window-b" },
      },
    ]);
    bridge.dispose();
  });

  it("aggregates unsynced snapshots across windows and prompts the MRU dirty window once", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();

    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const respondHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.respondToQuitRequest,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (
      setSnapshotHandler === undefined ||
      respondHandler === undefined ||
      freshResponseHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    await setSnapshotHandler(sender(101), [
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 0,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    await setSnapshotHandler(sender(202), [
      {
        epicId: "epic-b",
        title: "Beta",
        queueSize: 2,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    expect(bridge.hasUnsyncedEdits()).toBe(true);
    expect(bridge.getUnsyncedEditsSnapshot()).toEqual([
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 0,
        isDirty: true,
        unsyncable: false,
      },
      {
        epicId: "epic-b",
        title: "Beta",
        queueSize: 2,
        isDirty: true,
        unsyncable: false,
      },
    ]);

    registry.focusById("window-b");
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    const installFreshReplies = (
      window: CapturingWindow,
      webContentsId: number,
      snapshot: ReadonlyArray<UnsyncedEditsSnapshotEntry>,
    ): void => {
      const send = window.webContents.send;
      window.webContents.send = (channel, payload) => {
        send(channel, payload);
        if (
          channel !== RunnerHostEvent.getFreshUnsyncedSnapshot ||
          payload === null ||
          typeof payload !== "object"
        )
          return;
        const requestId: unknown = Reflect.get(payload, "requestId");
        if (typeof requestId !== "string")
          throw new Error("fresh snapshot request id missing");
        void freshResponseHandler(sender(webContentsId), {
          requestId,
          snapshot,
        });
      };
    };
    bridge.appLifecycleReadyWindowIds.add("window-a");
    bridge.appLifecycleReadyWindowIds.add("window-b");
    installFreshReplies(windowA, 101, [
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 0,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    installFreshReplies(windowB, 202, [
      {
        epicId: "epic-b",
        title: "Beta",
        queueSize: 2,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    const decision = bridge.unsyncedExitGate
      .createAttempt({ kind: "quit", timeoutMs: 250 })
      .check();
    const questionFor = (window: CapturingWindow) =>
      window.sentMessages.find(
        (message) => message.channel === RunnerHostEvent.quitRequested,
      );
    await vi.waitFor(() => {
      expect(questionFor(windowB)?.payload).toEqual({
        requestId: expect.any(String),
        kind: "quit",
        aggregated: true,
        snapshot: [
          {
            epicId: "epic-a",
            title: "Alpha",
            queueSize: 0,
            isDirty: true,
            unsyncable: false,
          },
          {
            epicId: "epic-b",
            title: "Beta",
            queueSize: 2,
            isDirty: true,
            unsyncable: false,
          },
        ],
      });
    });
    expect(questionFor(windowA)).toBeUndefined();

    await respondHandler(sender(202), {
      requestId: readQuitRequestId(questionFor(windowB)),
      decision: "userConfirmedDiscard",
    });
    await expect(decision).resolves.toBe(true);
    bridge.dispose();
  });

  it("answers the cross-window unsyncable question from every window's snapshot", async () => {
    // Main is the only process that can answer this. A renderer holds one
    // window's Epic session registry, while `appUpdateInstall` restarts the
    // whole app - and its quit path deliberately skips the unsynced-edits
    // interception, so the prompt this feeds is the only thing between the
    // restart and a buffer that can never be saved.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const unsyncableHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.unsyncableWorkAcrossWindows,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (
      setSnapshotHandler === undefined ||
      unsyncableHandler === undefined ||
      freshResponseHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    // Window A: dirty, but SYNCABLE - it still holds a transport and drains
    // through the restart. Window B: a retained buffer that cannot.
    await setSnapshotHandler(sender(101), [
      {
        epicId: "epic-syncable",
        title: "Draining",
        queueSize: 4,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    await setSnapshotHandler(sender(202), [
      {
        epicId: "epic-retained",
        title: "Rewrite the onboarding",
        queueSize: 2,
        isDirty: true,
        unsyncable: true,
      },
    ]);

    // Premise: both windows really did report, so the filter below is choosing
    // between two rows rather than passing on an empty map.
    expect(bridge.getUnsyncedEditsSnapshot()).toHaveLength(2);

    // Asked BY window A, answered about window B: the whole point. (A real
    // window sender rather than a bare event, because this channel sits behind
    // the bridge's sender-trust guard like every other invoke.)
    //
    // Both windows answer the fresh fan-out this now issues, so the report is
    // a complete census and says so.
    const answered = unsyncableHandler(sender(101));
    await replyFreshSnapshot(freshResponseHandler, windowA, 101, [
      {
        epicId: "epic-syncable",
        title: "Draining",
        queueSize: 4,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    await replyFreshSnapshot(freshResponseHandler, windowB, 202, [
      {
        epicId: "epic-retained",
        title: "Rewrite the onboarding",
        queueSize: 2,
        isDirty: true,
        unsyncable: true,
      },
    ]);
    await expect(answered).resolves.toEqual({
      epics: [
        {
          epicId: "epic-retained",
          title: "Rewrite the onboarding",
          queueSize: 2,
          isDirty: true,
          unsyncable: true,
        },
      ],
    });
    expect(
      windowA.sentMessages.find(
        (m) => m.channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
      )?.payload,
    ).toMatchObject({ reviewOnly: true });
    bridge.dispose();
  });

  it("asks every window FRESH rather than trusting the debounced ambient push", async () => {
    // Window B's retention reaches main after a 100ms debounce and an IPC
    // hop. An Update click in window A during that gap could skip the prompt
    // and lose B's unsynced buffer on restart.
    //
    // The renderer's fresh-snapshot handler cancels its own pending ambient
    // push and reads its registry synchronously, so this round trip does not
    // wait the debounce out - it bypasses it. Modelled here by a window whose
    // AMBIENT row says nothing is unsyncable while its FRESH reply says
    // otherwise, which is exactly the state the race leaves behind.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const unsyncableHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.unsyncableWorkAcrossWindows,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (
      setSnapshotHandler === undefined ||
      unsyncableHandler === undefined ||
      freshResponseHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    await setSnapshotHandler(sender(101), []);
    await setSnapshotHandler(sender(202), []);

    // Premise, positively: the AMBIENT answer is "nothing to lose". Without
    // this the arm could pass on a bridge that never had a stale state to
    // improve on, and would prove nothing about the race.
    expect(
      bridge.getUnsyncedEditsSnapshot().filter((row) => row.unsyncable),
    ).toEqual([]);

    const answered = unsyncableHandler(sender(101));
    await replyFreshSnapshot(freshResponseHandler, windowA, 101, []);
    await replyFreshSnapshot(freshResponseHandler, windowB, 202, [
      {
        epicId: "epic-just-retained",
        title: "Retained a moment ago",
        queueSize: 3,
        isDirty: true,
        unsyncable: true,
      },
    ]);

    await expect(answered).resolves.toEqual({
      epics: [
        {
          epicId: "epic-just-retained",
          title: "Retained a moment ago",
          queueSize: 3,
          isDirty: true,
          unsyncable: true,
        },
      ],
    });
    bridge.dispose();
  });

  it("falls back to cached ambient rows when a window misses its update-check deadline", async () => {
    vi.useFakeTimers();
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, buildWindow());
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    try {
      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      const unsyncableHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.unsyncableWorkAcrossWindows,
      );
      const freshResponseHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.freshUnsyncedSnapshotResponse,
      );
      if (
        setSnapshotHandler === undefined ||
        unsyncableHandler === undefined ||
        freshResponseHandler === undefined
      ) {
        throw new Error("appLifecycle handlers missing");
      }

      await setSnapshotHandler(sender(101), []);
      await setSnapshotHandler(sender(202), [
        {
          epicId: "epic-cached",
          title: "Cached retained buffer",
          queueSize: 1,
          isDirty: true,
          unsyncable: true,
        },
      ]);

      const answered = unsyncableHandler(sender(101));
      // Only window-a replies; window-b times out and falls back to its ambient cache.
      await replyFreshSnapshot(freshResponseHandler, windowA, 101, []);
      await vi.advanceTimersByTimeAsync(500);

      await expect(answered).resolves.toEqual({
        epics: [
          {
            epicId: "epic-cached",
            title: "Cached retained buffer",
            queueSize: 1,
            isDirty: true,
            unsyncable: true,
          },
        ],
      });
    } finally {
      bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("retains a newer dirty push from window A while window B's poll is still in flight", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    try {
      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      const unsyncableHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.unsyncableWorkAcrossWindows,
      );
      const freshResponseHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.freshUnsyncedSnapshotResponse,
      );
      if (
        setSnapshotHandler === undefined ||
        unsyncableHandler === undefined ||
        freshResponseHandler === undefined
      ) {
        throw new Error("appLifecycle handlers missing");
      }
      await setSnapshotHandler(sender(101), []);
      await setSnapshotHandler(sender(202), []);

      const answered = unsyncableHandler(sender(101));
      // Window A replies clean first, then immediately pushes an active paste while B is still held.
      await replyFreshSnapshot(freshResponseHandler, windowA, 101, []);
      const pasteRow: UnsyncedEditsSnapshotEntry = {
        epicId: "epic-late-paste",
        title: "Pasted while B answered",
        queueSize: 0,
        isDirty: true,
        unsyncable: true,
      };
      await setSnapshotHandler(sender(101), [pasteRow]);
      await replyFreshSnapshot(freshResponseHandler, windowB, 202, []);

      await expect(answered).resolves.toEqual({ epics: [pasteRow] });
    } finally {
      bridge.dispose();
    }
  });

  it("keeps window A's stalled unsyncable row when window A pushes an updated title while window B is still held", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    try {
      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      const unsyncableHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.unsyncableWorkAcrossWindows,
      );
      const freshResponseHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.freshUnsyncedSnapshotResponse,
      );
      if (
        setSnapshotHandler === undefined ||
        unsyncableHandler === undefined ||
        freshResponseHandler === undefined
      ) {
        throw new Error("appLifecycle handlers missing");
      }
      await setSnapshotHandler(sender(101), []);
      await setSnapshotHandler(sender(202), []);

      const answered = unsyncableHandler(sender(101));
      const stalledRow: UnsyncedEditsSnapshotEntry = {
        epicId: "epic-stalled",
        title: "Stalled offline doc",
        queueSize: 0,
        isDirty: true,
        unsyncable: true,
      };
      await replyFreshSnapshot(freshResponseHandler, windowA, 101, [
        stalledRow,
      ]);
      // Window A emits a debounced ambient push with a title update while B is still answering.
      const updatedTitleRow: UnsyncedEditsSnapshotEntry = {
        ...stalledRow,
        title: "Stalled offline doc (renamed)",
      };
      await setSnapshotHandler(sender(101), [updatedTitleRow]);
      await replyFreshSnapshot(freshResponseHandler, windowB, 202, []);

      await expect(answered).resolves.toEqual({ epics: [updatedTitleRow] });
    } finally {
      bridge.dispose();
    }
  });

  it("drops window A's dirty reply if window A resets while window B's poll is still in flight", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    try {
      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      const unsyncableHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.unsyncableWorkAcrossWindows,
      );
      const freshResponseHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.freshUnsyncedSnapshotResponse,
      );
      if (
        setSnapshotHandler === undefined ||
        unsyncableHandler === undefined ||
        freshResponseHandler === undefined
      ) {
        throw new Error("appLifecycle handlers missing");
      }
      await setSnapshotHandler(sender(101), []);
      await setSnapshotHandler(sender(202), []);

      const answered = unsyncableHandler(sender(101));
      await replyFreshSnapshot(freshResponseHandler, windowA, 101, [
        {
          epicId: "epic-reset-mid-poll",
          title: "Lost on crash",
          queueSize: 1,
          isDirty: true,
          unsyncable: true,
        },
      ]);
      // Window A resets before B answers: its old reply must not trigger a phantom prompt.
      bridge.markRendererUnavailable("window-a");
      await replyFreshSnapshot(freshResponseHandler, windowB, 202, []);

      await expect(answered).resolves.toEqual({ epics: [] });
    } finally {
      bridge.dispose();
    }
  });

  it("does not ask a window that never mounted the lifecycle bridge", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    bridge.appLifecycleReadyWindowIds.add("window-a");

    const unsyncableHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.unsyncableWorkAcrossWindows,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (unsyncableHandler === undefined || freshResponseHandler === undefined) {
      throw new Error("appLifecycle handlers missing");
    }

    const answered = unsyncableHandler(sender(101));
    await replyFreshSnapshot(freshResponseHandler, windowA, 101, []);

    await expect(answered).resolves.toEqual({ epics: [] });
    expect(
      windowB.sentMessages.filter(
        ({ channel }) => channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
      ),
    ).toEqual([]);
    bridge.dispose();
  });
  it("fails closed when the requested renderer is not lifecycle-ready", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    registry.add("window-b", 202, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    if (setSnapshotHandler === undefined) {
      throw new Error("setUnsyncedEditsSnapshot handler missing");
    }
    await setSnapshotHandler(sender(101), [
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 1,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    registry.focusById("window-b");

    await expect(
      bridge.requestQuitDecision(
        registry.getRecordById("window-b"),
        "quit",
        bridge.getUnsyncedEditsSnapshot(),
        false,
      ),
    ).rejects.toThrow(/app-lifecycle readiness/);
    bridge.dispose();
  });

  it("scopes outbound events and host subscriptions to each bridge window", async () => {
    const mod = await import("../register-runner-ipc");
    const hostA = new FakeHost();
    const hostB = new FakeHost();
    const windowA = buildWindow();
    const windowB = buildWindow();
    const bridgeA = new mod.RunnerIpcBridge({
      host: hostA,
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: windowA,
    });
    const bridgeB = new mod.RunnerIpcBridge({
      host: hostB,
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: windowB,
    });
    bridgeA.install();
    bridgeB.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    bridgeA.deliverAuthReturnSignal();
    bridgeB.deliverNotificationClick({ epicId: "epic-b" });
    hostA.setSnapshot({
      hostId: "host-a",
      websocketUrl: "ws://127.0.0.1:9001/rpc",
      version: "0.1.0",
      pid: 1001,
      systemHostName: "host-a",
      displayName: "host-a",
      availability: "available",
    });
    hostB.setSnapshot({
      hostId: "host-b",
      websocketUrl: "ws://127.0.0.1:9002/rpc",
      version: "0.1.0",
      pid: 1002,
      systemHostName: "host-b",
      displayName: "host-b",
      availability: "available",
    });
    bridgeA.deliverTrayEpicSelected("epic-a");

    expect(windowA.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.authCallback,
        payload: undefined,
      },
      {
        channel: RunnerHostEvent.localHostChange,
        payload: {
          hostId: "host-a",
          websocketUrl: "ws://127.0.0.1:9001/rpc",
          version: "0.1.0",
          pid: 1001,
          systemHostName: "host-a",
          displayName: "host-a",
          availability: "available",
        },
      },
      {
        channel: RunnerHostEvent.trayEpicSelected,
        payload: "epic-a",
      },
    ]);
    expect(windowB.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload: { epicId: "epic-b" },
      },
      {
        channel: RunnerHostEvent.localHostChange,
        payload: {
          hostId: "host-b",
          websocketUrl: "ws://127.0.0.1:9002/rpc",
          version: "0.1.0",
          pid: 1002,
          systemHostName: "host-b",
          displayName: "host-b",
          availability: "available",
        },
      },
    ]);

    bridgeA.dispose();
    windowA.sentMessages.length = 0;
    hostA.setSnapshot(null);
    expect(windowA.sentMessages).toEqual([]);

    bridgeB.dispose();
  });

  it("emits null on the localHostChange channel when the host disconnects", async () => {
    const mod = await import("../register-runner-ipc");
    const host = new FakeHost();
    host.setSnapshot({
      hostId: "local-1",
      websocketUrl: "ws://127.0.0.1:9000/rpc",
      version: "0.1.0",
      pid: 1234,
      systemHostName: "local-1",
      displayName: "local-1",
      availability: "available",
    });

    const bridge = new mod.RunnerIpcBridge({
      host,
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const initial = sentMessages.find(
      (m) => m.channel === RunnerHostEvent.localHostChange,
    );
    expect(initial?.payload).not.toBeNull();

    sentMessages.length = 0;
    host.setSnapshot(null);

    const afterDisconnect = sentMessages.filter(
      (m) => m.channel === RunnerHostEvent.localHostChange,
    );
    expect(afterDisconnect).toEqual([
      { channel: RunnerHostEvent.localHostChange, payload: null },
    ]);
    bridge.dispose();
  });

  it("serves per-window state by sender and emits changes only to that window", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const dir = await mkdtemp(join(tmpdir(), "traycer-window-restore-"));
    const filePath = join(dir, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const store = new DesktopStateStore({ filePath, logger });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(store),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const getHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateGet,
    );
    const updateHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateUpdate,
    );
    const clearHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateClear,
    );
    if (
      getHandler === undefined ||
      updateHandler === undefined ||
      clearHandler === undefined
    ) {
      throw new Error("perWindowState handlers missing");
    }

    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    await updateHandler(sender(101), {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { layout: "left" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          settings: null,
          workspace: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    const snapshot = {
      revision: 1,
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { layout: "left" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
      tabStripLayout: null,
      activeRoute: null,
    };
    expect(await getHandler(sender(101))).toEqual(snapshot);
    expect(await getHandler(sender(202))).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    // window-a's OWN update is not echoed back to it (it already holds the
    // state it just sent); other windows never see it either.
    expect(windowA.sentMessages).toEqual([]);
    expect(windowB.sentMessages).toEqual([]);

    // Clear local app state leaves both native windows restorable even if the
    // process exits before the initiating renderer reloads.
    await updateHandler(sender(202), { activeRoute: "/sibling" });
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    const empty = {
      revision: 2,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    };
    await clearHandler(sender(101));
    try {
      await store.flush();
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      expect(reopened.getRestorableWindowEntries()).toMatchObject([
        { windowId: "window-a", snapshot: empty },
        { windowId: "window-b", snapshot: { activeRoute: "/sibling" } },
      ]);
    } finally {
      await store.flush();
      await rm(dir, { recursive: true, force: true });
    }
    expect(await getHandler(sender(101))).toEqual(empty);
    expect(windowA.sentMessages).toEqual([]);
    expect(windowB.sentMessages).toEqual([]);
    bridge.dispose();
  });

  // Regression: a window must NOT receive its own `perWindowState.update`
  // echoed back. Per-window state is authored by the window itself; the window
  // already holds what it just sent. A delayed self-echo is pure staleness: if
  // it lands after a newer local edit it clobbers it - e.g. it resurrects a
  // landing draft the window closed a moment ago (a terminal agent "launches
  // empty", so the launch closes the draft while its create-echo is still in
  // flight, leaving a phantom "New" tab). Main still persists the update and
  // still pushes MAIN-initiated changes (restore, move-tab); it just stops
  // bouncing a window's own writes back at it.
  it("does not echo a window's own per-window update back to that window", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const perWindowState = new PerWindowState(null);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();

    const getHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateGet,
    );
    const updateHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateUpdate,
    );
    if (getHandler === undefined || updateHandler === undefined) {
      throw new Error("perWindowState handlers missing");
    }

    windowA.sentMessages.length = 0;
    await updateHandler(sender(101), {
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          settings: null,
          workspace: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    expect(windowA.sentMessages).toEqual([]);
    // Main still records the update (persistence + reads are unaffected).
    expect(await getHandler(sender(101))).toMatchObject({
      landingDrafts: [{ id: "draft-a" }],
      activeLandingDraftId: "draft-a",
    });
    bridge.dispose();
  });

  it("fans out desktop-global auth-session commits to every window", async () => {
    const signingKey = createSigningKey("kid-fanout", "bearer");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jwksResponse([signingKey.publicJwk])),
    );
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const authSession = new DesktopAuthSession();
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession,
      quitState: undefined,
    });
    bridge.install();

    const getHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.authSessionGet,
    );
    const setHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.authSessionSet,
    );
    if (getHandler === undefined || setHandler === undefined) {
      throw new Error("authSession handlers missing");
    }

    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;
    const signedIn: DesktopAuthSessionSnapshot = {
      status: "signed-in",
      token: signingKey.sign(
        userBearerClaims("test-user", Date.now() + 60_000),
      ),
      profile: {
        userId: "test-user",
        userName: "Test User",
        email: "test@example.com",
      },
      credentialVersion: 0,
    };
    await expect(setHandler(sender(101), signedIn)).resolves.toEqual({
      outcome: "accepted",
      credentialVersion: 1,
    });

    // `verified` is main's own finding about the bearer, not a field the
    // renderer sent - it is what a consumer speaking for the account asserts.
    // Main assigns the credential version; the renderer's 0 is not stored.
    const adopted = { ...signedIn, credentialVersion: 1, verified: true };
    expect(await getHandler(sender(202))).toEqual({
      ...adopted,
      established: true,
      attempt: null,
    });
    expect(authSession.get()).toEqual(adopted);
    const expectedFanOut = [
      { channel: RunnerHostEvent.authSessionChange, payload: adopted },
      {
        channel: RunnerHostEvent.selectionChanged,
        payload: {
          revision: expect.any(Number),
          change: {
            cause: "fleet-shift",
            targetHostId: null,
            effectiveHostId: null,
            previousEffectiveHostId: null,
            servingPeer: null,
            previousServingPeer: null,
            noPeerPresentation: null,
            fleetMembership: {
              accountId: signedIn.profile?.userId,
              complete: false,
              hostIds: [],
            },
          },
        },
      },
      {
        channel: RunnerHostEvent.selectionReattachRequired,
        payload: { revision: expect.any(Number) },
      },
    ];
    expect(windowA.sentMessages).toEqual(expectedFanOut);
    expect(windowB.sentMessages).toEqual(windowA.sentMessages);
    const selection = parseRevisionedSelectionChange(
      windowA.sentMessages[1]?.payload,
    );
    const reattach = parseReattachRequired(windowA.sentMessages[2]?.payload);
    if (selection === null || reattach === null) {
      throw new Error("selection transition fan-out is missing");
    }
    expect(reattach.revision).toBeGreaterThan(selection.revision);
    bridge.dispose();
  });

  it("refuses an auth session whose bearer it cannot verify, keeping the one it holds", async () => {
    // The finding this arm exists for: main derives the jar plane's bearer and
    // userId from this session, so a renderer that can overwrite it shape-only
    // can make main speak for an account it never authenticated.
    const signingKey = createSigningKey("kid-refusal", "bearer");
    const attackerKey = createSigningKey("kid-refusal", "bearer");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jwksResponse([signingKey.publicJwk])),
    );
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const window = buildWindow();
    registry.add("window-a", 101, window);
    const authSession = new DesktopAuthSession();
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession,
      quitState: undefined,
    });
    bridge.install();

    const setHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.authSessionSet,
    );
    if (setHandler === undefined) {
      throw new Error("authSession set handler missing");
    }

    const owner: DesktopAuthSessionSnapshot = {
      status: "signed-in",
      token: signingKey.sign(userBearerClaims("owner", Date.now() + 60_000)),
      profile: {
        userId: "owner",
        userName: "Owner",
        email: "owner@example.com",
      },
      credentialVersion: 0,
    };
    await setHandler(sender(101), owner);
    window.sentMessages.length = 0;

    const forged: DesktopAuthSessionSnapshot = {
      status: "signed-in",
      token: attackerKey.sign(
        userBearerClaims("attacker", Date.now() + 60_000),
      ),
      profile: {
        userId: "attacker",
        userName: "Attacker",
        email: "attacker@example.com",
      },
      credentialVersion: 0,
    };
    await expect(setHandler(sender(101), forged)).resolves.toEqual({
      outcome: "refused",
      reason: "bad-signature",
    });

    // An authentic token for ANOTHER account is refused on the same edge.
    const otherAccount: DesktopAuthSessionSnapshot = {
      status: "signed-in",
      token: signingKey.sign(userBearerClaims("owner", Date.now() + 60_000)),
      profile: {
        userId: "attacker",
        userName: "Attacker",
        email: "attacker@example.com",
      },
      credentialVersion: 0,
    };
    await expect(setHandler(sender(101), otherAccount)).resolves.toEqual({
      outcome: "refused",
      reason: "subject-mismatch",
    });

    expect(authSession.get()).toEqual({
      ...owner,
      credentialVersion: 1,
      verified: true,
    });
    expect(window.sentMessages).toEqual([]);
    bridge.dispose();
  });

  describe("authSessionRevoke", () => {
    /**
     * A bridge with two windows and the auth-session handlers registered, the
     * install-time fan-out already drained. The revoke handler needs no signed
     * session: the fan-out it owes the other windows does not depend on main
     * holding the bearer (an unordered revoke is fenced by the receivers).
     */
    async function installRevokeHarness(): Promise<{
      readonly bridge: { dispose(): void };
      readonly windowA: CapturingWindow;
      readonly windowB: CapturingWindow;
      readonly revoke: InvokeHandler;
    }> {
      const mod = await import("../register-runner-ipc");
      const registry = new FakeWindowRegistry();
      const windowA = buildWindow();
      const windowB = buildWindow();
      registry.add("window-a", 101, windowA);
      registry.add("window-b", 202, windowB);
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        windowRegistry: registry,
        ownership: new EpicWindowOwnership(null),
        perWindowState: new PerWindowState(null),
        authSession: new DesktopAuthSession(),
        quitState: undefined,
      });
      bridge.install();
      const revoke = ipcMainState.handlers.get(
        RunnerHostInvoke.authSessionRevoke,
      );
      if (revoke === undefined) {
        throw new Error("authSession revoke handler missing");
      }
      windowA.sentMessages.length = 0;
      windowB.sentMessages.length = 0;
      return { bridge, windowA, windowB, revoke };
    }

    it.each([
      {
        label: "a user-epoch revocation",
        scope: ["user-epoch"],
        revocation: "user-epoch",
      },
      {
        label: "an unrecognised scope",
        scope: ["junk"],
        revocation: null,
      },
      {
        label: "an explicit null scope",
        scope: [null],
        revocation: null,
      },
      {
        label: "no scope at all, as a shell that predates it sends",
        scope: [],
        revocation: null,
      },
    ])(
      "fans the revoked bearer out to every window with $label",
      async ({ scope, revocation }) => {
        const { bridge, windowA, windowB, revoke } =
          await installRevokeHarness();

        await revoke(sender(101), "bearer-a", ...scope);

        // The originating window is told too: its own demotion has already
        // run, and the receivers fence on the bearer they hold.
        const expected = [
          {
            channel: RunnerHostEvent.authVerificationRevoked,
            payload: { token: "bearer-a", revocation },
          },
        ];
        expect(windowA.sentMessages).toEqual(expected);
        expect(windowB.sentMessages).toEqual(expected);
        bridge.dispose();
      },
    );

    it.each([
      { label: "a number", token: 42 },
      { label: "null", token: null },
      { label: "nothing", token: undefined },
      { label: "an object", token: { token: "bearer-a" } },
    ])(
      "drops a revoke whose bearer is $label, fanning out nothing",
      async ({ token }) => {
        const { bridge, windowA, windowB, revoke } =
          await installRevokeHarness();

        await revoke(sender(101), token, "user-epoch");

        expect(windowA.sentMessages).toEqual([]);
        expect(windowB.sentMessages).toEqual([]);
        bridge.dispose();
      },
    );
  });

  describe("a retained step-up credential and the other handlers", () => {
    const CHANGE = { email: "ada@example.com", code: "123456" };
    // A failed cost read is remembered per account, across tests.
    const userIdFor = (purpose: StepUpPurpose) => `account-${purpose.kind}`;
    const heldFor = (purpose: StepUpPurpose) =>
      unsignedJwt({ id: userIdFor(purpose) });

    /**
     * A bridge with a verified session for `user-jwt` that holds a step-up
     * credential confirmed for `purpose`. A second confirm is left open, so
     * that a code has somewhere to go. `bearers` lists the bearers sent since,
     * by `fetch` or to a mocked control-plane call, and `answer` is what the
     * next fetches get.
     */
    async function installHoldingStepUp(purpose: StepUpPurpose) {
      const network = { answer: (): Response => jsonResponse(200, {}) };
      const fetchMock = vi.fn<typeof fetch>((input) =>
        Promise.resolve(
          input.toString().endsWith("/api/v3/user/step-up/verify")
            ? jsonResponse(200, {
                access_token: heldFor(purpose),
                token_type: "Bearer",
                expires_in: 900,
              })
            : network.answer(),
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();
      bridge.authSession.setVerified(
        {
          status: "signed-in",
          token: "user-jwt",
          profile: {
            userId: userIdFor(purpose),
            userName: "Ada",
            email: "ada@example.com",
          },
          credentialVersion: 0,
        },
        bridge.authSession.beginSet(),
      );
      const invoke = async (
        channel: string,
        ...args: unknown[]
      ): Promise<unknown> => {
        const handler = ipcMainState.handlers.get(channel);
        if (handler === undefined)
          throw new Error(`${channel} handler missing`);
        return handler(bareEvent(), ...args);
      };
      const startConfirm = () =>
        invoke(RunnerHostInvoke.requestStepUpChallenge, "user-jwt", purpose);
      await startConfirm();
      // The page learns how long the confirm lasts, never the credential.
      await expect(
        invoke(RunnerHostInvoke.verifyStepUpChallenge, "user-jwt", "123456"),
      ).resolves.toEqual({ kind: "ok", response: { expires_in: 900 } });
      await startConfirm();
      fetchMock.mockClear();
      const bearers = (): Array<string | null> => [
        ...fetchMock.mock.calls.map(
          ([, init]) =>
            new Headers(init?.headers)
              .get("Authorization")
              ?.replace("Bearer ", "") ?? null,
        ),
        ...[
          listSandboxesViaHttpMock,
          fetchSandboxCostsViaHttpMock,
          fetchSandboxCostViaHttpMock,
          fetchSandboxViaHttpMock,
          fetchSandboxCatalogueViaHttpMock,
          fetchTraycerModelsViaHttpMock,
          createSandboxViaHttpMock,
          destroySandboxViaHttpMock,
          patchSandboxViaHttpMock,
          keepSandboxViaHttpMock,
          runSandboxVerbViaHttpMock,
          cancelSandboxWakeViaHttpMock,
          getSandboxAutomationViaHttpMock,
          openSandboxAutomationViaHttpMock,
          fetchSandboxGrantsViaHttpMock,
          fetchTeamEnvironmentViaHttpMock,
        ].flatMap((mock: Mock) => mock.mock.calls.map((call) => call[1])),
      ];
      return { bridge, invoke, fetchMock, network, bearers };
    }

    // The only channels that may send the held credential, with the arguments
    // after the bearer that ask for it and, where one can, that do not.
    const held: ReadonlyArray<{
      readonly channel: string;
      readonly purpose: StepUpPurpose;
      readonly asked: readonly unknown[];
      readonly unasked: readonly unknown[] | null;
    }> = [
      {
        channel: RunnerHostInvoke.revokeUserSession,
        purpose: PURPOSES["session-sign-out"],
        asked: ["family-1", true],
        unasked: ["family-1", false],
      },
      {
        channel: RunnerHostInvoke.updateUserEmail,
        purpose: PURPOSES["email-change"],
        asked: [CHANGE, true],
        unasked: [CHANGE, false],
      },
      {
        channel: RunnerHostInvoke.revokeAllSessions,
        purpose: PURPOSES["session-sign-out"],
        asked: [],
        unasked: null,
      },
    ];

    it.each(held)(
      "sends the held credential on $channel when asked",
      async ({ channel, purpose, asked }) => {
        const { bridge, invoke, bearers } = await installHoldingStepUp(purpose);

        await invoke(channel, "user-jwt", ...asked);

        expect(bearers()).toEqual([heldFor(purpose)]);
        bridge.dispose();
      },
    );

    it.each(
      held.flatMap(({ channel, purpose, unasked }) =>
        unasked === null ? [] : [{ channel, purpose, unasked }],
      ),
    )(
      "sends the caller's bearer on $channel when not asked",
      async ({ channel, purpose, unasked }) => {
        const { bridge, invoke, bearers } = await installHoldingStepUp(purpose);

        await invoke(channel, "user-jwt", ...unasked);

        expect(bearers()).toEqual(["user-jwt"]);
        bridge.dispose();
      },
    );

    it("drops a credential the server answers step_up_required to", async () => {
      const { bridge, invoke, network, bearers } = await installHoldingStepUp(
        PURPOSES["email-change"],
      );
      network.answer = () => jsonResponse(401, { reason: "step_up_required" });

      await invoke(RunnerHostInvoke.updateUserEmail, "user-jwt", CHANGE, true);
      await invoke(RunnerHostInvoke.updateUserEmail, "user-jwt", CHANGE, true);

      expect(bearers()).toEqual([
        heldFor(PURPOSES["email-change"]),
        "user-jwt",
      ]);
      bridge.dispose();
    });

    it.each([
      { label: "without a code", change: { email: "ada@example.com" } },
      { label: "that is null", change: null },
    ])(
      "refuses an email change $label before any request",
      async ({ change }) => {
        const { bridge, invoke, fetchMock } = await installHoldingStepUp(
          PURPOSES["email-change"],
        );

        await expect(
          invoke(RunnerHostInvoke.updateUserEmail, "user-jwt", change, true),
        ).resolves.toMatchObject(INVOKE_FAILURE);

        expect(fetchMock).not.toHaveBeenCalled();
        bridge.dispose();
      },
    );

    const approval = { os: "linux", turnOnCount: 1, approvalNumber: 1 };
    const policy = { updatePolicy: "manual" };
    // Every other channel that takes the caller's bearer first, with its other
    // arguments.
    const calls: ReadonlyArray<readonly [string, readonly unknown[]]> = [
      [RunnerHostInvoke.validateAuthTokenIdentity, ["validation-1"]],
      [RunnerHostInvoke.listRegisteredHosts, [undefined]],
      [RunnerHostInvoke.updateHostVersionPolicy, ["host-1", policy]],
      [RunnerHostInvoke.deregisterHostFromAccount, ["host-1"]],
      [RunnerHostInvoke.releaseTeamComputer, ["host-1", "env-1"]],
      [RunnerHostInvoke.listTeamComputers, ["env-1"]],
      [RunnerHostInvoke.mintTeamComputerInstallToken, ["env-1"]],
      [RunnerHostInvoke.readHostOwnership, ["host-1"]],
      [RunnerHostInvoke.listUserSessions, []],
      [RunnerHostInvoke.claimWhatsNew, ["2.0"]],
      [
        RunnerHostInvoke.mintHostCredential,
        [{ hostId: "host-1", hostLabel: "Mac", platform: null }],
      ],
      [RunnerHostInvoke.requestStepUpChallenge, [PURPOSES["session-sign-out"]]],
      [RunnerHostInvoke.verifyStepUpChallenge, ["123456"]],
      [RunnerHostInvoke.listSandboxSetupBuilds, ["env-1"]],
      [RunnerHostInvoke.readSandboxSetupBuildLog, ["env-1", "build-1", null]],
      [RunnerHostInvoke.rebuildSandboxSetup, ["env-1", approval]],
      [RunnerHostInvoke.cancelSandboxSetupBuild, ["env-1", approval]],
      [RunnerHostInvoke.useSandboxSetupBuild, ["env-1", "build-1", 1]],
      [RunnerHostInvoke.listSandboxes, ["sandbox-page:user-action"]],
      [RunnerHostInvoke.listEnvironments, []],
      [RunnerHostInvoke.saveAutoPolicy, ["{}"]],
      [
        RunnerHostInvoke.attachTaskEnvironment,
        [{ taskId: "task-1", environmentId: "env-1" }],
      ],
      [
        RunnerHostInvoke.botConnectorSettings,
        [
          {
            op: "bindings.list",
            bot: {
              taskId: "task-1",
              botOwnerKey: "owner-1",
              botChatId: "chat-1",
            },
          },
        ],
      ],
      [RunnerHostInvoke.taskMove, [{ op: "get", body: { taskId: "task-1" } }]],
      [RunnerHostInvoke.skillsRequest, ["list", {}]],
      [RunnerHostInvoke.a2aReviewRequest, ["list", {}]],
      [RunnerHostInvoke.getSandboxCosts, [null]],
      [RunnerHostInvoke.getSandboxCost, ["sbx_1", null]],
      [RunnerHostInvoke.getSandbox, ["sbx_1"]],
      [RunnerHostInvoke.getSandboxCatalogue, []],
      [RunnerHostInvoke.getTraycerModels, []],
      [RunnerHostInvoke.getVoiceAvailability, []],
      [
        RunnerHostInvoke.mintVoiceSession,
        [{ offerSdp: "v=0", input: "hello" }],
      ],
      [
        RunnerHostInvoke.answerVoiceCard,
        [
          "voice-1",
          {
            card: {
              kind: "approval",
              title: null,
              fields: [],
              summary: null,
              candidate: null,
            },
            said: "yes",
          },
        ],
      ],
      [RunnerHostInvoke.endVoiceSession, ["voice-1"]],
      [
        RunnerHostInvoke.createSandbox,
        [
          {
            os: "linux",
            cpus: 2,
            memoryMb: 4096,
            diskMb: null,
            region: null,
            displayName: "build-box",
            idleMinutes: null,
            burst: false,
            createdByHostId: null,
            createdByAgentId: null,
            environmentId: null,
            destroyAfterRestingMinutes: null,
            createdByTaskId: null,
            clientRequestId: null,
          },
        ],
      ],
      [RunnerHostInvoke.destroySandbox, ["sbx_1", true]],
      [
        RunnerHostInvoke.patchSandbox,
        [
          "sbx_1",
          {
            displayName: null,
            idleMinutes: null,
            destroyAfterRestingMinutes: null,
          },
        ],
      ],
      [RunnerHostInvoke.updateSandboxVersionPolicy, ["sbx_1", policy]],
      [RunnerHostInvoke.keepSandbox, ["sbx_1"]],
      [RunnerHostInvoke.runSandboxVerb, ["sbx_1", "resume", null, 60_000]],
      [
        RunnerHostInvoke.cancelSandboxWake,
        ["sbx_1", "6f1c2b4e-8a3d-4c55-9b7e-2d1f0a9c8e71"],
      ],
      [RunnerHostInvoke.getSandboxAutomation, [null]],
      [RunnerHostInvoke.openSandboxAutomation, [null]],
      [RunnerHostInvoke.getSandboxGrants, ["env-1", "host-1"]],
      [RunnerHostInvoke.getTeamEnvironment, ["team-1"]],
      [
        RunnerHostInvoke.replaceEnvironmentApiKey,
        [
          {
            environmentId: "env-1",
            profileId: "profile-1",
            harnessId: "claude",
            key: "test-key",
          },
        ],
      ],
      [RunnerHostInvoke.getEnvironmentProviders, ["env-1"]],
    ];

    it.each(
      calls.flatMap(([channel, args]) =>
        Object.values(PURPOSES).map((purpose) => ({ channel, args, purpose })),
      ),
    )(
      "sends $channel with the caller's bearer, holding a $purpose.kind credential",
      async ({ channel, args, purpose }) => {
        const { bridge, invoke, bearers } = await installHoldingStepUp(purpose);

        await invoke(channel, "user-jwt", ...args);

        expect(new Set(bearers())).toEqual(new Set(["user-jwt"]));
        bridge.dispose();
      },
    );

    it.each(Object.values(PURPOSES))(
      "sends the sandbox list with the bearer in its request, holding a $kind credential",
      async (purpose) => {
        const { bridge, bearers } = await installHoldingStepUp(purpose);
        const prepare = ipcMainState.handlers.get(
          RunnerHostInvoke.prepareSandboxList,
        );
        const send = ipcMainState.handlers.get(
          RunnerHostInvoke.sendSandboxList,
        );
        if (prepare === undefined || send === undefined) {
          throw new Error("sandbox list handlers missing");
        }
        // Both must come from one window: the prepared read is kept per sender.
        const event = sender(0);
        const prepared = (await prepare(event)) as { readonly id: number };

        await send(event, prepared.id, {
          bearer: "user-jwt",
          read: "sandbox-page:user-action",
          fallback: false,
          timeoutMs: 5_000,
          body: null,
        });

        expect(bearers()).toEqual(["user-jwt"]);
        bridge.dispose();
      },
    );

    // Channels that send no request with a bearer the page hands over. The
    // token store and the host tokens send their own, and cannot read the held
    // credential.
    const withoutPageBearer: readonly string[] = [
      RunnerHostInvoke.cancelAuthTokenValidation,
      RunnerHostInvoke.verifyHostKey,
      RunnerHostInvoke.authSessionGet,
      RunnerHostInvoke.authSessionSet,
      RunnerHostInvoke.authSessionRevoke,
      RunnerHostInvoke.authSessionRestoreLocal,
      RunnerHostInvoke.authTokenStoreGet,
      RunnerHostInvoke.authTokenStoreGetSignInStorageLow,
      RunnerHostInvoke.authTokenStoreSignIn,
      RunnerHostInvoke.authTokenStoreRotate,
      RunnerHostInvoke.authTokenStoreDelete,
      RunnerHostInvoke.authTokenStoreDeleteIfToken,
      RunnerHostInvoke.authTokenStoreDeleteIfAccount,
      RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
      RunnerHostInvoke.authTokenStoreMigrateLegacy,
      RunnerHostInvoke.hostTokensObtain,
      RunnerHostInvoke.hostTokensRenew,
      RunnerHostInvoke.hostTokensAdopt,
      RunnerHostInvoke.hostTokensForgetUser,
      RunnerHostInvoke.hostTokensSnapshot,
      RunnerHostInvoke.prepareSandboxList,
      RunnerHostInvoke.finishSandboxList,
      RunnerHostInvoke.setVoiceSessionLive,
      RunnerHostInvoke.setVoiceSessionIndicator,
      RunnerHostSync.hostTokensEra,
      RunnerHostSync.hostTokensSignIn,
      RunnerHostSync.hostTokensSignInEndsAt,
    ];

    it("lists every channel registerAuthIpc registers exactly once", async () => {
      const { registerAuthIpc } = await import("../auth-ipc");
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });

      // Without `install`, so that these are this registration's alone.
      registerAuthIpc(bridge);

      const listed = [
        ...calls.map(([channel]) => channel),
        RunnerHostInvoke.sendSandboxList,
        ...held.map(({ channel }) => channel),
        ...withoutPageBearer,
      ];
      expect(listed.sort()).toEqual(
        [
          ...ipcMainState.handlers.keys(),
          ...ipcMainState.syncListeners.keys(),
        ].sort(),
      );
      bridge.dispose();
    });
  });

  it("awaits a terminal quit decision and defaults malformed payloads to userCancelled", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    // The window has mounted the lifecycle bridge; the fresh-snapshot fan-out
    // asks READY windows only.
    bridge.appLifecycleReadyWindowIds.add("primary");

    const respondHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.respondToQuitRequest,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (respondHandler === undefined || freshResponseHandler === undefined) {
      throw new Error("appLifecycle handlers missing");
    }

    const fresh = bridge.requestFreshUnsyncedSnapshot(200);

    const freshRequest = sentMessages.find(
      (m) => m.channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
    );
    if (freshRequest === undefined) {
      throw new Error("getFreshUnsyncedSnapshot was not sent");
    }
    const { requestId } = freshRequest.payload as { requestId: string };
    const snapshot = [
      {
        epicId: "e-1",
        title: "Alpha",
        queueSize: 2,
        isDirty: true,
        unsyncable: false,
      },
    ];
    await freshResponseHandler(bareEvent(), { requestId, snapshot });
    await expect(fresh).resolves.toEqual(snapshot);

    const decision = bridge.requestQuitDecision(
      bridge.windowRegistry.getRecordById("primary"),
      "quit",
      snapshot,
      false,
    );

    expect(sentMessages).toContainEqual({
      channel: RunnerHostEvent.quitRequested,
      payload: {
        requestId: expect.any(String),
        kind: "quit",
        snapshot,
        aggregated: false,
      },
    });

    await respondHandler(bareEvent(), {
      requestId: readQuitRequestId(
        sentMessages.find(
          (message) => message.channel === RunnerHostEvent.quitRequested,
        ),
      ),
      decision: "not-a-quit-decision",
    });

    await expect(decision).resolves.toBe("userCancelled");
    expect(log.warn).toHaveBeenCalledWith(
      "[runner-ipc] invalid quit decision from renderer; defaulting to userCancelled",
      { value: "not-a-quit-decision" },
    );
    bridge.dispose();
  });

  it("fails closed when the managed window cannot receive the quit intercept", async () => {
    vi.useFakeTimers();
    try {
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildDestroyedWindow(),
      });
      bridge.install();

      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      const respondHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.respondToQuitRequest,
      );
      if (setSnapshotHandler === undefined || respondHandler === undefined) {
        throw new Error("appLifecycle handlers missing");
      }

      await setSnapshotHandler(bareEvent(), [
        {
          epicId: "e-1",
          title: "Alpha",
          queueSize: 1,
          isDirty: true,
          unsyncable: false,
        },
      ]);

      expect(sentMessages).toEqual([]);
      await expect(
        bridge.requestQuitDecision(
          bridge.windowRegistry.getRecordById("primary"),
          "quit",
          [
            {
              epicId: "e-1",
              title: "Alpha",
              queueSize: 1,
              isDirty: true,
              unsyncable: false,
            },
          ],
          false,
        ),
      ).rejects.toThrow(/cannot receive quit interception/);
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed when the target renderer receives quitRequested but never services it", async () => {
    vi.useFakeTimers();
    try {
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();

      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      if (setSnapshotHandler === undefined) {
        throw new Error("setUnsyncedEditsSnapshot handler missing");
      }
      const snapshot = [
        {
          epicId: "e-1",
          title: "Alpha",
          queueSize: 1,
          isDirty: true,
          unsyncable: false,
        },
      ];
      await setSnapshotHandler(bareEvent(), snapshot);
      sentMessages.length = 0;

      const decision = bridge.requestQuitDecision(
        bridge.windowRegistry.getRecordById("primary"),
        "quit",
        snapshot,
        false,
      );

      expect(sentMessages).toEqual([
        {
          channel: RunnerHostEvent.quitRequested,
          payload: {
            requestId: expect.any(String),
            kind: "quit",
            snapshot,
            aggregated: false,
          },
        },
      ]);

      const rejection = expect(decision).rejects.toThrow(
        /did not acknowledge servicing/,
      );
      await vi.advanceTimersByTimeAsync(1_000);

      await rejection;
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps acknowledged wait-for-sync requests open and cleans up across retries", async () => {
    vi.useFakeTimers();
    try {
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();

      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      const acknowledgeHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.acknowledgeQuitRequest,
      );
      const respondHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.respondToQuitRequest,
      );
      if (
        setSnapshotHandler === undefined ||
        acknowledgeHandler === undefined ||
        respondHandler === undefined
      ) {
        throw new Error("appLifecycle handlers missing");
      }
      const snapshot = [
        {
          epicId: "e-1",
          title: "Alpha",
          queueSize: 2,
          isDirty: true,
          unsyncable: false,
        },
      ];
      await setSnapshotHandler(bareEvent(), snapshot);
      sentMessages.length = 0;

      const first = bridge.requestQuitDecision(
        bridge.windowRegistry.getRecordById("primary"),
        "quit",
        snapshot,
        false,
      );
      const firstRequestId = readQuitRequestId(sentMessages.at(-1));
      await acknowledgeHandler(bareEvent(), firstRequestId);
      await vi.advanceTimersByTimeAsync(5_000);

      const sentinel = Symbol("still-waiting");
      await expect(
        Promise.race([first, Promise.resolve(sentinel)]),
      ).resolves.toBe(sentinel);

      const firstRejection = expect(first).rejects.toThrow(/superseded/);
      const second = bridge.requestQuitDecision(
        bridge.windowRegistry.getRecordById("primary"),
        "quit",
        snapshot,
        false,
      );
      await firstRejection;
      await respondHandler(bareEvent(), {
        requestId: firstRequestId,
        decision: "userConfirmedDiscard",
      });
      const secondRejection = expect(second).rejects.toThrow(
        /did not acknowledge servicing/,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await secondRejection;

      const third = bridge.requestQuitDecision(
        bridge.windowRegistry.getRecordById("primary"),
        "quit",
        snapshot,
        false,
      );
      const thirdRequestId = readQuitRequestId(sentMessages.at(-1));
      await acknowledgeHandler(bareEvent(), thirdRequestId);
      await respondHandler(bareEvent(), {
        requestId: thirdRequestId,
        decision: "userConfirmedDiscard",
      });
      await expect(third).resolves.toBe("userConfirmedDiscard");
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("correlates freshUnsyncedSnapshotResponse by requestId and ignores ambient pushes", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    // The window has mounted the lifecycle bridge; the fresh-snapshot fan-out
    // asks READY windows only.
    bridge.appLifecycleReadyWindowIds.add("primary");

    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    if (
      freshResponseHandler === undefined ||
      setSnapshotHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    const inFlight = bridge.requestFreshUnsyncedSnapshot(5000);
    const freshRequest = sentMessages.find(
      (m) => m.channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
    );
    if (freshRequest === undefined) {
      throw new Error("getFreshUnsyncedSnapshot was not sent");
    }
    const { requestId } = freshRequest.payload as { requestId: string };

    // An ambient `setUnsyncedEditsSnapshot` push arrives while the request is
    // in flight - it MUST NOT settle the in-flight fresh-snapshot promise.
    await setSnapshotHandler(bareEvent(), [
      {
        epicId: "ambient",
        title: "Ambient",
        queueSize: 1,
        isDirty: true,
        unsyncable: false,
      },
    ]);

    // A reply with a non-matching requestId also MUST NOT resolve the waiter.
    await freshResponseHandler(bareEvent(), {
      requestId: "mismatched-id",
      snapshot: [
        {
          epicId: "wrong",
          title: "Wrong",
          queueSize: 9,
          isDirty: true,
          unsyncable: false,
        },
      ],
    });

    // Race the promise against a microtask - it must still be pending.
    const sentinel = Symbol("pending");
    const raceResult = await Promise.race([
      inFlight,
      Promise.resolve(sentinel),
    ]);
    expect(raceResult).toBe(sentinel);

    // The correct requestId resolves the waiter.
    const authoritative = [
      {
        epicId: "authoritative",
        title: "Auth",
        queueSize: 3,
        isDirty: true,
        unsyncable: false,
      },
    ];
    await freshResponseHandler(bareEvent(), {
      requestId,
      snapshot: authoritative,
    });

    await expect(inFlight).resolves.toEqual(authoritative);
    expect(bridge.getUnsyncedEditsSnapshot()).toEqual(authoritative);
    bridge.dispose();
  });

  it("decouples reviewOnly polling from teardown drain and skips non-ready windows", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const readyWindow = buildWindow();
    const unreadyWindow = buildWindow();
    registry.add("window-ready", 101, readyWindow);
    registry.add("window-unready", 202, unreadyWindow);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    bridge.appLifecycleReadyWindowIds.add("window-ready");

    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (freshResponseHandler === undefined) {
      throw new Error("freshUnsyncedSnapshotResponse handler missing");
    }

    const reviewPromise = bridge.requestFreshUnsyncedSnapshotForReview(200);
    const reviewReq = readyWindow.sentMessages.at(-1);
    expect(reviewReq?.channel).toBe(RunnerHostEvent.getFreshUnsyncedSnapshot);
    expect(reviewReq?.payload).toMatchObject({ reviewOnly: true });
    expect(
      unreadyWindow.sentMessages.filter(
        ({ channel }) => channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
      ),
    ).toEqual([]);
    await replyFreshSnapshot(freshResponseHandler, readyWindow, 101, []);
    await expect(reviewPromise).resolves.toEqual([]);

    readyWindow.sentMessages.length = 0;
    const drainPromise = bridge.requestFreshUnsyncedSnapshot(200);
    const drainReq = readyWindow.sentMessages.at(-1);
    expect(drainReq?.channel).toBe(RunnerHostEvent.getFreshUnsyncedSnapshot);
    expect(drainReq?.payload).toEqual({ requestId: expect.any(String) });
    expect(
      unreadyWindow.sentMessages.filter(
        ({ channel }) => channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
      ),
    ).toEqual([]);
    await replyFreshSnapshot(freshResponseHandler, readyWindow, 101, []);
    await expect(drainPromise).resolves.toEqual([]);

    for (const lastWindow of [false, true]) {
      if (lastWindow) await registry.closeById("window-unready");
      readyWindow.sentMessages.length = 0;
      const close = bridge.requestWindowUnsyncedSnapshots("window-ready", 300, {
        reviewOnly: false,
      });
      expect(readyWindow.sentMessages.at(-1)?.payload).toEqual({
        requestId: expect.any(String),
        ...(lastWindow ? {} : { saveFileEdits: true }),
      });
      await replyFreshSnapshot(freshResponseHandler, readyWindow, 101, []);
      await close;
    }
    bridge.dispose();
  });

  it("clears snapshots on window-lifetime reset events, ignores ERR_ABORTED/subframe failures, and preserves windowClosed/disposed reasons", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();

    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    if (setSnapshotHandler === undefined) {
      throw new Error("setUnsyncedEditsSnapshot handler missing");
    }
    const dirty = [
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 1,
        isDirty: true,
        unsyncable: true,
      },
    ];
    let snapshotChanges = 0;
    const unsubscribe = bridge.onUnsyncedSnapshotsChanged(() => {
      snapshotChanges += 1;
    });

    // Retain the EventEmitter sender instance so emitted webContents events
    // reach lifecycle-ipc's listeners.
    const senderA = sender(101);
    const senderB = sender(202);
    await setSnapshotHandler(senderA, dirty);
    await setSnapshotHandler(senderB, dirty);
    expect(snapshotChanges).toBe(2);

    // ERR_ABORTED (-3) and subframe did-fail-load must NOT clear readiness or snapshots.
    senderA.sender.emit(
      "did-fail-load",
      {},
      -3,
      "ERR_ABORTED",
      "app://x",
      true,
    );
    senderA.sender.emit(
      "did-fail-load",
      {},
      -105,
      "ERR_NAME",
      "app://x",
      false,
    );
    expect(bridge.appLifecycleReadyWindowIds.has("window-a")).toBe(true);
    expect(bridge.unsyncedEditsSnapshots.get("window-a")).toEqual(dirty);
    expect(snapshotChanges).toBe(2);

    // Main-frame non-abort did-fail-load clears snapshot, readiness, and in-flight waiter.
    const inFlight = bridge.requestWindowUnsyncedSnapshots("window-a", 5_000, {
      reviewOnly: true,
    });
    senderA.sender.emit("did-fail-load", {}, -105, "ERR_NAME", "app://x", true);
    await expect(inFlight).resolves.toEqual([]);
    expect(bridge.appLifecycleReadyWindowIds.has("window-a")).toBe(false);
    expect(bridge.unsyncedEditsSnapshots.has("window-a")).toBe(false);
    expect(snapshotChanges).toBe(3);

    // Second markRendererUnavailable on an already-cleared window does not double-emit.
    bridge.markRendererUnavailable("window-a");
    expect(snapshotChanges).toBe(3);

    // Re-register A and verify render-process-gone and did-navigate also clear.
    await setSnapshotHandler(senderA, dirty);
    expect(snapshotChanges).toBe(4);
    senderA.sender.emit("render-process-gone");
    expect(bridge.unsyncedEditsSnapshots.has("window-a")).toBe(false);
    expect(snapshotChanges).toBe(5);

    await setSnapshotHandler(senderA, dirty);
    senderA.sender.emit("did-navigate");
    expect(bridge.unsyncedEditsSnapshots.has("window-a")).toBe(false);

    // Closing a window detaches listeners without rewriting the windowClosed rejection.
    const pendingCloseDecision = bridge.requestQuitDecision(
      registry.getRecordById("window-b"),
      "quit",
      dirty,
      false,
    );
    const closedRejection =
      expect(pendingCloseDecision).rejects.toThrow(/window closed/);
    senderB.sender.destroy();
    await registry.closeById("window-b");
    await closedRejection;
    expect(senderB.sender.listenerCount("render-process-gone")).toBe(0);

    // Disposing the bridge clears snapshots and keeps the disposed rejection reason.
    await setSnapshotHandler(senderA, dirty);
    const pendingDisposeDecision = bridge.requestQuitDecision(
      registry.getRecordById("window-a"),
      "quit",
      dirty,
      false,
    );
    const disposedRejection = expect(pendingDisposeDecision).rejects.toThrow(
      /disposed/,
    );
    unsubscribe();
    bridge.dispose();
    await disposedRejection;
    expect(bridge.isDisposed()).toBe(true);
    expect(bridge.unsyncedEditsSnapshots.size).toBe(0);
    expect(senderA.sender.listenerCount("render-process-gone")).toBe(0);
  });

  it("applies late freshUnsyncedSnapshotResponse when ready with no active waiter, and drops it while a waiter is active or after reset", async () => {
    vi.useFakeTimers();
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (
      setSnapshotHandler === undefined ||
      freshResponseHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    try {
      const senderA = sender(101);
      await setSnapshotHandler(senderA, [
        {
          epicId: "stale-dirty",
          title: "Dirty",
          queueSize: 1,
          isDirty: true,
          unsyncable: false,
        },
      ]);

      // Poll times out and promotes the cached dirty row to unsyncable: true
      // because the non-answering window could not flush pending body edits.
      const poll = bridge.requestFreshUnsyncedSnapshotForReview(200);
      const timedOutRequestId = readQuitRequestId(windowA.sentMessages.at(-1));
      await vi.advanceTimersByTimeAsync(200);
      await expect(poll).resolves.toEqual([
        {
          epicId: "stale-dirty",
          title: "Dirty",
          queueSize: 1,
          isDirty: true,
          unsyncable: true,
        },
      ]);

      // A responsive window answering with a syncable dirty row keeps
      // unsyncable: false so Update/Move does not over-prompt.
      const responsivePoll = bridge.requestFreshUnsyncedSnapshotForReview(200);
      const responsiveRequestId = readQuitRequestId(
        windowA.sentMessages.at(-1),
      );
      await freshResponseHandler(senderA, {
        requestId: responsiveRequestId,
        snapshot: [
          {
            epicId: "stale-dirty",
            title: "Dirty",
            queueSize: 1,
            isDirty: true,
            unsyncable: false,
          },
        ],
      });
      await expect(responsivePoll).resolves.toEqual([
        {
          epicId: "stale-dirty",
          title: "Dirty",
          queueSize: 1,
          isDirty: true,
          unsyncable: false,
        },
      ]);

      let changes = 0;
      const unsubscribe = bridge.onUnsyncedSnapshotsChanged(() => {
        changes += 1;
      });
      await freshResponseHandler(senderA, {
        requestId: timedOutRequestId,
        snapshot: [],
      });
      expect(bridge.getUnsyncedEditsSnapshot()).toEqual([]);
      expect(changes).toBe(1);

      // While a newer waiter IS active, a mismatched requestId is still dropped.
      const secondPoll = bridge.requestFreshUnsyncedSnapshotForReview(200);
      await freshResponseHandler(senderA, {
        requestId: "stale-request-id",
        snapshot: [
          {
            epicId: "wrong",
            title: "Wrong",
            queueSize: 1,
            isDirty: true,
            unsyncable: false,
          },
        ],
      });
      expect(bridge.getUnsyncedEditsSnapshot()).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      await secondPoll;

      // After markRendererUnavailable, a late reply cannot resurrect dirty state.
      bridge.markRendererUnavailable("window-a");
      await freshResponseHandler(senderA, {
        requestId: "late-after-reset",
        snapshot: [
          {
            epicId: "ghost",
            title: "Ghost",
            queueSize: 1,
            isDirty: true,
            unsyncable: true,
          },
        ],
      });
      expect(bridge.getUnsyncedEditsSnapshot()).toEqual([]);
      unsubscribe();
    } finally {
      bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("promotes a new ambient dirty row published on window A after A answered clean while window B is still polling", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (
      setSnapshotHandler === undefined ||
      freshResponseHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    try {
      const senderA = sender(101);
      const senderB = sender(202);
      await setSnapshotHandler(senderA, []);
      await setSnapshotHandler(senderB, []);

      const reviewPromise = bridge.requestFreshUnsyncedSnapshotForReview(500);
      const reqA = readQuitRequestId(windowA.sentMessages.at(-1));
      const reqB = readQuitRequestId(windowB.sentMessages.at(-1));

      // A answers clean first while B is still polling.
      await freshResponseHandler(senderA, { requestId: reqA, snapshot: [] });

      // While B is still polling, A publishes a new unflushed ambient dirty row.
      await setSnapshotHandler(senderA, [
        {
          epicId: "epic-typed-during-fanout",
          title: "Mid-poll typing",
          queueSize: 0,
          isDirty: true,
          unsyncable: false,
        },
      ]);

      // B finishes clean. A's earlier review reply no longer matches A's latest
      // cached snapshot, so the new unflushed dirty row is promoted to unsyncable.
      await freshResponseHandler(senderB, { requestId: reqB, snapshot: [] });
      await expect(reviewPromise).resolves.toEqual([
        {
          epicId: "epic-typed-during-fanout",
          title: "Mid-poll typing",
          queueSize: 0,
          isDirty: true,
          unsyncable: true,
        },
      ]);

      // Conversely, when A answers with two syncable dirty tasks and one drains
      // while B is still polling, the remaining reviewed syncable task must stay
      // unsyncable: false (no false Update/Move discard prompt).
      const drainReviewPromise =
        bridge.requestFreshUnsyncedSnapshotForReview(500);
      const reqA2 = readQuitRequestId(windowA.sentMessages.at(-1));
      const reqB2 = readQuitRequestId(windowB.sentMessages.at(-1));
      await freshResponseHandler(senderA, {
        requestId: reqA2,
        snapshot: [
          {
            epicId: "epic-drained",
            title: "Drained",
            queueSize: 1,
            isDirty: true,
            unsyncable: false,
          },
          {
            epicId: "epic-remaining",
            title: "Remaining",
            queueSize: 2,
            isDirty: true,
            unsyncable: false,
          },
        ],
      });
      await setSnapshotHandler(senderA, [
        {
          epicId: "epic-remaining",
          title: "Remaining",
          queueSize: 2,
          isDirty: true,
          unsyncable: false,
        },
      ]);
      await freshResponseHandler(senderB, { requestId: reqB2, snapshot: [] });
      await expect(drainReviewPromise).resolves.toEqual([
        {
          epicId: "epic-remaining",
          title: "Remaining",
          queueSize: 2,
          isDirty: true,
          unsyncable: false,
        },
      ]);

      // Dirty -> clean -> dirty for the same epicId at the same queueSize during
      // fan-out proves the snapshot listener invalidates evidence on disappearance
      // rather than relying on a queueSize change, while keeping unchanged siblings.
      const cycleReviewPromise =
        bridge.requestFreshUnsyncedSnapshotForReview(500);
      const reqA3 = readQuitRequestId(windowA.sentMessages.at(-1));
      const reqB3 = readQuitRequestId(windowB.sentMessages.at(-1));
      await freshResponseHandler(senderA, {
        requestId: reqA3,
        snapshot: [
          {
            epicId: "epic-cycled",
            title: "Cycled",
            queueSize: 1,
            isDirty: true,
            unsyncable: false,
          },
          {
            epicId: "epic-sibling",
            title: "Sibling",
            queueSize: 2,
            isDirty: true,
            unsyncable: false,
          },
        ],
      });
      await setSnapshotHandler(senderA, [
        {
          epicId: "epic-sibling",
          title: "Sibling",
          queueSize: 2,
          isDirty: true,
          unsyncable: false,
        },
      ]);
      await setSnapshotHandler(senderA, [
        {
          epicId: "epic-cycled",
          title: "Cycled",
          queueSize: 1,
          isDirty: true,
          unsyncable: false,
        },
        {
          epicId: "epic-sibling",
          title: "Sibling",
          queueSize: 2,
          isDirty: true,
          unsyncable: false,
        },
      ]);
      await freshResponseHandler(senderB, { requestId: reqB3, snapshot: [] });
      await expect(cycleReviewPromise).resolves.toEqual([
        {
          epicId: "epic-cycled",
          title: "Cycled",
          queueSize: 1,
          isDirty: true,
          unsyncable: true,
        },
        {
          epicId: "epic-sibling",
          title: "Sibling",
          queueSize: 2,
          isDirty: true,
          unsyncable: false,
        },
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("suppresses quitRequested and quitRequestWithdrawn when resolveWindowAndWithdraw fires synchronously during revealTarget", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    if (
      setSnapshotHandler === undefined ||
      freshResponseHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    const rowA = [
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 1,
        isDirty: true,
        unsyncable: false,
      },
    ];
    const rowB = [
      {
        epicId: "epic-b",
        title: "Beta",
        queueSize: 1,
        isDirty: true,
        unsyncable: false,
      },
    ];
    await setSnapshotHandler(sender(101), rowA);
    await setSnapshotHandler(sender(202), rowB);
    registry.focusById("window-b");

    // Simulate focusById triggering a synchronous window-registry prune that
    // clears all remaining dirty windows right inside revealTarget().
    const originalFocusById = registry.focusById.bind(registry);
    registry.focusById = (windowId: string) => {
      const result = originalFocusById(windowId);
      bridge.unsyncedEditsSnapshots.clear();
      bridge.markRendererUnavailable("window-a");
      bridge.quitDecisions.resolveWindowAndWithdraw("window-b", "proceed");
      return result;
    };

    const replyFresh = (
      win: CapturingWindow,
      wcId: number,
      rows: ReadonlyArray<UnsyncedEditsSnapshotEntry>,
    ) => {
      const send = win.webContents.send;
      win.webContents.send = (channel, payload) => {
        send(channel, payload);
        if (
          channel !== RunnerHostEvent.getFreshUnsyncedSnapshot ||
          payload === null ||
          typeof payload !== "object"
        ) {
          return;
        }
        const requestId: unknown = Reflect.get(payload, "requestId");
        if (typeof requestId === "string") {
          void freshResponseHandler(sender(wcId), {
            requestId,
            snapshot: rows,
          });
        }
      };
    };
    replyFresh(windowA, 101, rowA);
    replyFresh(windowB, 202, rowB);

    const outcome = await bridge.unsyncedExitGate
      .createAttempt({ kind: "quit", timeoutMs: 250 })
      .check();
    expect(outcome).toBe(true);
    expect(
      windowB.sentMessages.filter(
        ({ channel }) =>
          channel === RunnerHostEvent.quitRequested ||
          channel === RunnerHostEvent.quitRequestWithdrawn,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("returns cancelled/false without popping a native box when disposed mid-prompt", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
    bridge.install();
    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    const freshResponseHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.freshUnsyncedSnapshotResponse,
    );
    const ackHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.acknowledgeQuitRequest,
    );
    if (
      setSnapshotHandler === undefined ||
      freshResponseHandler === undefined ||
      ackHandler === undefined
    ) {
      throw new Error("appLifecycle handlers missing");
    }

    const dirty = [
      {
        epicId: "epic-a",
        title: "Alpha",
        queueSize: 1,
        isDirty: true,
        unsyncable: false,
      },
    ];
    await setSnapshotHandler(sender(101), dirty);
    const asked = Promise.withResolvers<void>();
    const send = windowA.webContents.send;
    windowA.webContents.send = (channel, payload) => {
      send(channel, payload);
      if (payload === null || typeof payload !== "object") return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string") return;
      if (channel === RunnerHostEvent.getFreshUnsyncedSnapshot) {
        void freshResponseHandler(sender(101), { requestId, snapshot: dirty });
        return;
      }
      if (channel === RunnerHostEvent.quitRequested) {
        void ackHandler(sender(101), requestId);
        asked.resolve();
      }
    };

    const askNatively = vi.fn(async () => true);
    const closePromise = bridge.unsyncedExitGate
      .createAttempt({
        kind: "close-window",
        windowId: "window-a",
        timeoutMs: 250,
        askNatively,
      })
      .check();
    await asked.promise;
    bridge.dispose();

    await expect(closePromise).resolves.toBe("cancelled");
    expect(askNatively).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("skips a window that never advertised readiness on Quit without showing a native box", async () => {
    const mod = await import("../register-runner-ipc");
    const window = buildWindow();
    const bridge = createSingleWindowBridge(mod.RunnerIpcBridge, window);
    bridge.install();

    try {
      const result = await bridge.unsyncedExitGate
        .createAttempt({ kind: "quit", timeoutMs: 250 })
        .check();
      expect(result).toBe(true);
      expect(
        window.sentMessages.filter(
          ({ channel }) => channel === RunnerHostEvent.getFreshUnsyncedSnapshot,
        ),
      ).toEqual([]);
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
    } finally {
      bridge.dispose();
    }
  });

  it.each([
    { label: "Close anyway", answer: true, expected: "native-close" },
    { label: "Keep open", answer: false, expected: "cancelled" },
  ])(
    "close-window: an unacknowledged dirty window asks only the close box ($label)",
    async ({ answer, expected }) => {
      vi.useFakeTimers();
      const mod = await import("../register-runner-ipc");
      const window = buildWindow();
      const originalSend = window.webContents.send;
      const bridge = createSingleWindowBridge(mod.RunnerIpcBridge, window);
      window.webContents.send = (channel, payload) => {
        originalSend(channel, payload);
        if (
          channel !== RunnerHostEvent.getFreshUnsyncedSnapshot ||
          payload === null ||
          typeof payload !== "object"
        )
          return;
        const requestId: unknown = Reflect.get(payload, "requestId");
        const freshResponseHandler = ipcMainState.handlers.get(
          RunnerHostInvoke.freshUnsyncedSnapshotResponse,
        );
        if (typeof requestId !== "string" || freshResponseHandler === undefined)
          throw new Error("fresh snapshot request or handler missing");
        void freshResponseHandler(bareEvent(), {
          requestId,
          snapshot: [
            {
              epicId: "unacknowledged-task",
              title: "Unacknowledged work",
              queueSize: 1,
              isDirty: true,
              unsyncable: false,
            },
          ],
        });
      };
      bridge.install();
      bridge.appLifecycleReadyWindowIds.add("primary");
      const askNatively = vi.fn(() => Promise.resolve(answer));

      try {
        const close = bridge.unsyncedExitGate
          .createAttempt({
            kind: "close-window",
            windowId: "primary",
            timeoutMs: 250,
            askNatively,
          })
          .check();
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(close).resolves.toBe(expected);
        expect(askNatively).toHaveBeenCalledTimes(1);
        expect(dialog.showMessageBox).not.toHaveBeenCalled();
      } finally {
        bridge.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("uses the single native unsynced box when a dirty window never acknowledges its quit request", async () => {
    vi.useFakeTimers();
    const dialogResult = Promise.withResolvers<{
      readonly response: number;
      readonly checkboxChecked: boolean;
    }>();
    vi.mocked(dialog.showMessageBox).mockReturnValue(dialogResult.promise);
    const mod = await import("../register-runner-ipc");
    const window = buildWindow();
    const originalSend = window.webContents.send;
    const bridge = createSingleWindowBridge(mod.RunnerIpcBridge, window);
    window.webContents.send = (channel, payload) => {
      originalSend(channel, payload);
      if (
        channel !== RunnerHostEvent.getFreshUnsyncedSnapshot ||
        payload === null ||
        typeof payload !== "object"
      )
        return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string")
        throw new Error("fresh snapshot request id missing");
      const freshResponseHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.freshUnsyncedSnapshotResponse,
      );
      if (freshResponseHandler === undefined)
        throw new Error("fresh snapshot IPC handler missing");
      void freshResponseHandler(bareEvent(), {
        requestId,
        snapshot: [
          {
            epicId: "unacknowledged-task",
            title: "Unacknowledged work",
            queueSize: 1,
            isDirty: true,
            unsyncable: false,
          },
        ],
      });
    };
    bridge.install();
    bridge.appLifecycleReadyWindowIds.add("primary");

    try {
      const quit = bridge.unsyncedExitGate
        .createAttempt({ kind: "quit", timeoutMs: 250 })
        .check();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
      const options = vi.mocked(dialog.showMessageBox).mock.calls[0]?.[0];
      expect(options).toMatchObject({
        message: "You have unsynced changes.",
        buttons: ["Quit anyway", "Cancel"],
        defaultId: 1,
        cancelId: 1,
      });
      dialogResult.resolve({ response: 1, checkboxChecked: false });
      await expect(quit).resolves.toBe(false);
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    } finally {
      bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("abandons an acknowledged quit dialog when Electron reports the renderer unresponsive", async () => {
    vi.useFakeTimers();
    const nativeDialogResult = Promise.withResolvers<{
      readonly response: number;
      readonly checkboxChecked: boolean;
    }>();
    const nativeDialogShown = Promise.withResolvers<void>();
    vi.mocked(dialog.showMessageBox).mockImplementation(() => {
      nativeDialogShown.resolve();
      return nativeDialogResult.promise;
    });
    const mod = await import("../register-runner-ipc");
    const window = buildWindow();
    const originalSend = window.webContents.send;
    const quitQuestion = Promise.withResolvers<unknown>();
    let rendererResponsive = true;
    const bridge = createSingleWindowBridge(mod.RunnerIpcBridge, window);
    window.webContents.send = (channel, payload) => {
      originalSend(channel, payload);
      if (payload === null || typeof payload !== "object") return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (channel === RunnerHostEvent.getFreshUnsyncedSnapshot) {
        if (!rendererResponsive) return;
        if (typeof requestId !== "string")
          throw new Error("fresh snapshot request id missing");
        const freshResponseHandler = ipcMainState.handlers.get(
          RunnerHostInvoke.freshUnsyncedSnapshotResponse,
        );
        if (freshResponseHandler === undefined)
          throw new Error("fresh snapshot IPC handler missing");
        void freshResponseHandler(bareEvent(), {
          requestId,
          snapshot: [
            {
              epicId: "unresponsive-task",
              title: "Unresponsive work",
              queueSize: 1,
              isDirty: true,
              unsyncable: false,
            },
          ],
        });
        return;
      }
      if (channel !== RunnerHostEvent.quitRequested) return;
      if (typeof requestId !== "string")
        throw new Error("quit request id missing");
      quitQuestion.resolve(payload);
      const acknowledgeHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.acknowledgeQuitRequest,
      );
      if (acknowledgeHandler === undefined)
        throw new Error("quit acknowledgement IPC handler missing");
      void acknowledgeHandler(bareEvent(), requestId);
    };
    bridge.install();
    bridge.appLifecycleReadyWindowIds.add("primary");
    const respondHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.respondToQuitRequest,
    );
    if (respondHandler === undefined)
      throw new Error("quit decision IPC handler missing");

    try {
      const quit = bridge.unsyncedExitGate
        .createAttempt({ kind: "quit", timeoutMs: 250 })
        .check();
      const question = await quitQuestion.promise;
      if (question === null || typeof question !== "object")
        throw new Error("quit request was malformed");
      const requestId: unknown = Reflect.get(question, "requestId");
      if (typeof requestId !== "string")
        throw new Error("quit request id missing");

      await vi.advanceTimersByTimeAsync(2_000);
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
      expect(bridge.quitDecisions.waiters).toHaveLength(1);

      rendererResponsive = false;
      window.webContents.emit("unresponsive");
      expect(bridge.quitDecisions.waiters).toHaveLength(0);
      await nativeDialogShown.promise;
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
      expect(window.webContents.listenerCount("unresponsive")).toBe(0);

      await respondHandler(bareEvent(), {
        requestId,
        decision: "proceed",
      });
      nativeDialogResult.resolve({ response: 1, checkboxChecked: false });
      await expect(quit).resolves.toBe(false);
    } finally {
      bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("falls back to the cached ambient snapshot after the fresh-query timeout", async () => {
    vi.useFakeTimers();
    try {
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();

      const setSnapshotHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.setUnsyncedEditsSnapshot,
      );
      if (setSnapshotHandler === undefined) {
        throw new Error("setUnsyncedEditsSnapshot handler missing");
      }
      const cached = [
        {
          epicId: "cached",
          title: "Cached",
          queueSize: 0,
          isDirty: true,
          unsyncable: false,
        },
      ];
      await setSnapshotHandler(bareEvent(), cached);

      const inFlight = bridge.requestFreshUnsyncedSnapshot(200);

      await vi.advanceTimersByTimeAsync(200);

      await expect(inFlight).resolves.toEqual(cached);
      expect(bridge.getUnsyncedEditsSnapshot()).toEqual(cached);
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hasUnsyncedEdits is driven by isDirty, not queueSize", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const setSnapshotHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
    );
    if (setSnapshotHandler === undefined) {
      throw new Error("setUnsyncedEditsSnapshot handler missing");
    }

    // queueSize=0 but isDirty=true MUST intercept.
    await setSnapshotHandler(bareEvent(), [
      {
        epicId: "e-1",
        title: "Alpha",
        queueSize: 0,
        isDirty: true,
        unsyncable: false,
      },
    ]);
    expect(bridge.hasUnsyncedEdits()).toBe(true);

    // queueSize>0 but isDirty=false MUST NOT intercept.
    await setSnapshotHandler(bareEvent(), [
      {
        epicId: "e-2",
        title: "Beta",
        queueSize: 5,
        isDirty: false,
        unsyncable: false,
      },
    ]);
    expect(bridge.hasUnsyncedEdits()).toBe(false);

    // Entries missing `isDirty` are rejected by the parser, leaving no dirty
    // entries behind.
    await setSnapshotHandler(bareEvent(), [
      { epicId: "e-3", title: "Gamma", queueSize: 1 },
    ]);
    expect(bridge.hasUnsyncedEdits()).toBe(false);

    bridge.dispose();
  });

  it("validates full auth identities through the main-process HTTP helper", async () => {
    const user = createAuthenticatedUserFixture(undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(user), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      ),
    );

    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const validateHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.validateAuthTokenIdentity,
    );
    if (validateHandler === undefined) {
      throw new Error("validateAuthTokenIdentity handler missing");
    }

    await expect(
      validateHandler(bareEvent(), "jwt-identity", "jwt-identity-refresh"),
    ).resolves.toMatchObject({
      kind: "valid",
      user: {
        user: {
          id: "user-fixture-1",
          providerHandle: "testuser",
        },
      },
    });

    bridge.dispose();
  });

  it("makes no further identity request for a cancelled validation", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const validateHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.validateAuthTokenIdentity,
    );
    const cancelHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.cancelAuthTokenValidation,
    );
    if (validateHandler === undefined || cancelHandler === undefined) {
      throw new Error("identity validation handlers missing");
    }

    const validation = validateHandler(bareEvent(), "jwt-identity", "read-1");
    await cancelHandler(bareEvent(), "read-1");

    await expect(validation).resolves.toEqual({ kind: "network-error" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    bridge.dispose();
  });

  it("routes requestHostRespawn to HostController.respawn()", async () => {
    const mod = await import("../register-runner-ipc");
    const hostController = new FakeHostController();
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController,
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const respawnHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.requestHostRespawn,
    );
    if (respawnHandler === undefined) {
      throw new Error("requestHostRespawn handler missing");
    }
    await expect(respawnHandler(bareEvent())).resolves.toEqual({
      kind: "restarted",
    });
    await respawnHandler(bareEvent());
    expect(hostController.respawnCalls).toBe(2);
    bridge.dispose();
  });

  it("rejects requestHostRespawn when HostController.respawn() resolves a non-ok outcome", async () => {
    const mod = await import("../register-runner-ipc");
    const hostController = new FakeHostController();
    hostController.respawn = async () => ({
      kind: "failed",
      message: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.message,
      errorCode: null,
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController,
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    const respawnHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.requestHostRespawn,
    );
    if (respawnHandler === undefined) {
      throw new Error("requestHostRespawn handler missing");
    }
    await expect(respawnHandler(bareEvent())).resolves.toMatchObject({
      runnerHostFault: {
        code: HOST_LOGIN_ITEM_APPROVAL_REQUIRED.code,
        name: "Error",
      },
    });
    bridge.dispose();
  });

  // The force restart offered for an unresponsive host is about ONE host. The
  // restart can queue behind another mutation, so the question "is it still
  // that host, and still silent?" is the intent's guard, asked by the lane once
  // the job owns it - never by this handler beforehand (traycer#1563 D3a).
  describe("forceRestartUnresponsiveHost", () => {
    const UNRESPONSIVE = {
      pid: 4242,
      offerId: 1,
      unreachableForMs: 12 * 60_000,
    };
    const OFFER = { pid: 4242, offerId: 1 };
    // What the monitor's check answers for the offer: the host it confirmed.
    const OFFERED_HOST = { pid: 4242, startIdentity: "linux:boot-a 4242" };
    const STILL_RUNNING_MESSAGE =
      "The host started responding again or was replaced, so it was not restarted.";

    /**
     * A controller whose `respawn` queues the job instead of running it, as a
     * lane busy with another mutation would. `runQueued` is the lane reaching
     * the head: it asks the intent's guard then, and only a `proceed` acts.
     */
    class QueueingHostController extends FakeHostController {
      readonly queued: Array<{
        readonly intent: LocalHostMutationIntent;
        readonly settle: (
          outcome: GuardedMutationOutcome<ActivateInstalledOk>,
        ) => void;
      }> = [];
      killed = 0;
      /** The host each restart that proceeded was confirmed for, if any. */
      readonly stoppedHosts: Array<RestartTargetHost | null> = [];

      override respawn(
        intent: LocalHostMutationIntent,
        mode: HostRespawnMode,
      ): Promise<GuardedMutationOutcome<ActivateInstalledOk>> {
        this.respawnCalls += 1;
        this.respawnCallArgs.push({ intent, mode });
        return new Promise((resolve) => {
          this.queued.push({ intent, settle: resolve });
        });
      }

      async runQueued(): Promise<void> {
        for (const job of this.queued.splice(0)) {
          if (job.intent.kind === "user-repair") {
            const verdict = await job.intent.guard();
            if (verdict.kind === "abandon") {
              job.settle({ kind: "abandoned", message: verdict.message });
              continue;
            }
            this.stoppedHosts.push(
              verdict.kind === "proceed-for-host" ? verdict.host : null,
            );
          }
          this.killed += 1;
          job.settle({ kind: "ok", value: { activated: true } });
        }
      }
    }

    async function installBridge(
      confirm:
        | ((
            offer: LocalHostUnresponsiveOffer,
          ) => Promise<RestartTargetHost | null>)
        | null,
      verdict: LocalHostUnresponsive | null,
    ) {
      const mod = await import("../register-runner-ipc");
      const unresponsive = await import("../../host/local-host-unresponsive");
      unresponsive.setLocalHostStillUnresponsiveCheck(confirm);
      unresponsive.publishLocalHostUnresponsive(verdict);
      const hostController = new QueueingHostController();
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController,
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();
      const handler = ipcMainState.handlers.get(
        RunnerHostInvoke.forceRestartUnresponsiveHost,
      );
      if (handler === undefined) {
        throw new Error("forceRestartUnresponsiveHost handler missing");
      }
      return {
        hostController,
        invoke: (offer: unknown) => handler(bareEvent(), offer),
        dispose: () => {
          bridge.dispose();
          unresponsive.setLocalHostStillUnresponsiveCheck(null);
          unresponsive.publishLocalHostUnresponsive(null);
        },
      };
    }

    it("hands the lane a forced user-repair intent keyed by the offer, and asks nothing itself", async () => {
      const confirm = vi.fn(async () => OFFERED_HOST);
      const harness = await installBridge(confirm, UNRESPONSIVE);

      const result = harness.invoke(OFFER);
      await vi.waitFor(() => {
        expect(harness.hostController.respawnCalls).toBe(1);
      });

      const call = harness.hostController.respawnCallArgs[0];
      expect(call?.mode).toBe("force");
      expect(call?.intent).toMatchObject({
        kind: "user-repair",
        targetHostId: "unresponsive-offer:1:4242",
      });
      // The handler is not the one who asks: the lane does, at its head.
      expect(confirm).not.toHaveBeenCalled();

      await harness.hostController.runQueued();
      await expect(result).resolves.toEqual({ kind: "restarted" });
      expect(confirm).toHaveBeenCalledWith(OFFER);
      expect(harness.hostController.killed).toBe(1);
      harness.dispose();
    });

    it("carries the host the check confirmed to the step that stops it", async () => {
      const harness = await installBridge(
        async () => OFFERED_HOST,
        UNRESPONSIVE,
      );

      const result = harness.invoke(OFFER);
      await vi.waitFor(() => {
        expect(harness.hostController.queued).toHaveLength(1);
      });
      await harness.hostController.runQueued();

      await expect(result).resolves.toEqual({ kind: "restarted" });
      expect(harness.hostController.stoppedHosts).toEqual([OFFERED_HOST]);
      harness.dispose();
    });

    it("declines, and kills nothing, when the host recovers while the restart waits for the lane", async () => {
      let stillUnresponsive = true;
      const harness = await installBridge(
        async () => (stillUnresponsive ? OFFERED_HOST : null),
        UNRESPONSIVE,
      );

      const result = harness.invoke(OFFER);
      await vi.waitFor(() => {
        expect(harness.hostController.queued).toHaveLength(1);
      });
      // Queued behind another mutation; the host answers again meanwhile.
      stillUnresponsive = false;
      await harness.hostController.runQueued();

      await expect(result).resolves.toEqual({
        kind: "declined",
        message: STILL_RUNNING_MESSAGE,
      });
      expect(harness.hostController.killed).toBe(0);
      harness.dispose();
    });

    it("keys two pids apart, so one restart never joins the other's", async () => {
      const harness = await installBridge(
        async () => OFFERED_HOST,
        UNRESPONSIVE,
      );

      void harness.invoke({ pid: 1, offerId: 1 });
      void harness.invoke({ pid: 2, offerId: 1 });
      await vi.waitFor(() => {
        expect(harness.hostController.respawnCalls).toBe(2);
      });

      expect(
        harness.hostController.respawnCallArgs.map((call) =>
          call.intent.kind === "user-repair" ? call.intent.targetHostId : null,
        ),
      ).toEqual(["unresponsive-offer:1:1", "unresponsive-offer:1:2"]);
      harness.dispose();
    });

    it("keys two offers for the same pid apart, so a restart for a later host never joins the earlier one's", async () => {
      const harness = await installBridge(
        async () => OFFERED_HOST,
        UNRESPONSIVE,
      );

      void harness.invoke({ pid: 7, offerId: 1 });
      void harness.invoke({ pid: 7, offerId: 2 });
      await vi.waitFor(() => {
        expect(harness.hostController.respawnCalls).toBe(2);
      });

      const keys = harness.hostController.respawnCallArgs.map((call) =>
        call.intent.kind === "user-repair" ? call.intent.targetHostId : null,
      );
      expect(keys).toEqual([
        "unresponsive-offer:1:7",
        "unresponsive-offer:2:7",
      ]);
      expect(new Set(keys).size).toBe(2);
      harness.dispose();
    });

    // The review schedule, end to end through the real verdict store: the
    // offer is out for A, the restart waits for the lane, and B replaces A
    // under the same pid and does not answer either. The check mimics the
    // monitor's: it holds the offer to the host recorded when it was made.
    it("abandons the restart, killing nothing, when a host that reuses the pid replaced the offered one while it waited", async () => {
      const offered = { offerId: 1, pid: 4242, websocketUrl: "ws://a/rpc" };
      let published = { pid: 4242, websocketUrl: "ws://a/rpc" };
      const harness = await installBridge(
        async (offer) =>
          offer.offerId === offered.offerId &&
          offer.pid === offered.pid &&
          published.pid === offered.pid &&
          published.websocketUrl === offered.websocketUrl
            ? OFFERED_HOST
            : null,
        UNRESPONSIVE,
      );

      const result = harness.invoke(OFFER);
      await vi.waitFor(() => {
        expect(harness.hostController.queued).toHaveLength(1);
      });
      // B, same pid, another endpoint, published with no tick in between: the
      // verdict store still holds A's offer.
      published = { pid: 4242, websocketUrl: "ws://b/rpc" };
      await harness.hostController.runQueued();

      await expect(result).resolves.toEqual({
        kind: "declined",
        message: STILL_RUNNING_MESSAGE,
      });
      expect(harness.hostController.killed).toBe(0);
      harness.dispose();
    });

    it("abandons an offer id other than the verdict's without asking the monitor's check", async () => {
      const confirm = vi.fn(async () => OFFERED_HOST);
      const harness = await installBridge(confirm, UNRESPONSIVE);

      const result = harness.invoke({ pid: 4242, offerId: 2 });
      await vi.waitFor(() => {
        expect(harness.hostController.queued).toHaveLength(1);
      });
      await harness.hostController.runQueued();

      await expect(result).resolves.toEqual({
        kind: "declined",
        message: STILL_RUNNING_MESSAGE,
      });
      expect(confirm).not.toHaveBeenCalled();
      expect(harness.hostController.killed).toBe(0);
      harness.dispose();
    });

    it.each([
      ["a bare pid, the old form", 4242],
      ["a string", "4242"],
      ["undefined", undefined],
      ["null", null],
      ["an empty object", {}],
      ["a missing offerId", { pid: 4242 }],
      ["a missing pid", { offerId: 1 }],
      ["a zero offerId", { pid: 4242, offerId: 0 }],
      ["a negative offerId", { pid: 4242, offerId: -1 }],
      ["a fractional offerId", { pid: 4242, offerId: 1.5 }],
      ["a string offerId", { pid: 4242, offerId: "1" }],
      ["an unsafe offerId", { pid: 4242, offerId: 2 ** 53 }],
      ["a zero pid", { pid: 0, offerId: 1 }],
      ["a negative pid", { pid: -1, offerId: 1 }],
      ["a fractional pid", { pid: 1.5, offerId: 1 }],
      ["a string pid", { pid: "4242", offerId: 1 }],
    ])("declines %s without calling respawn", async (_name, rawOffer) => {
      const confirm = vi.fn(async () => OFFERED_HOST);
      const harness = await installBridge(confirm, UNRESPONSIVE);

      await expect(harness.invoke(rawOffer)).resolves.toEqual({
        kind: "declined",
        message: STILL_RUNNING_MESSAGE,
      });
      expect(harness.hostController.respawnCalls).toBe(0);
      expect(confirm).not.toHaveBeenCalled();
      harness.dispose();
    });
  });

  // The renderer's host directory seeds "which id is THIS machine" from this
  // handler, and then persists the answer and neutralizes the matching registry
  // row. A wrong answer therefore does not degrade - it neutralizes the wrong
  // twin and leaves the real one remote-kind and relay-dialable, which is the
  // local-provisioning lockout the seed exists to prevent.
  describe("lastKnownLocalHostId identity seed", () => {
    async function seedFrom(files: {
      readonly enrollment: string | null;
      readonly pid: string | null;
    }): Promise<string | null> {
      const dir = await mkdtemp(join(tmpdir(), "traycer-identity-seed-"));
      try {
        const host = new FakeHost();
        host.identityEnrollmentFile = join(dir, "identity", "enrollment.json");
        host.pidMetadataFile = join(dir, "pid.json");
        if (files.enrollment !== null) {
          await mkdir(join(dir, "identity"), { recursive: true });
          await writeFile(host.identityEnrollmentFile, files.enrollment);
        }
        if (files.pid !== null) {
          await writeFile(host.pidMetadataFile, files.pid);
        }

        const mod = await import("../register-runner-ipc");
        const bridge = new mod.RunnerIpcBridge({
          host,
          hostController: new FakeHostController(),
          authnBaseUrl: "http://localhost:5005",
          authRedirectUri: null,
          tray: null,
          zoomController: undefined,
          authTokenStore: undefined,
          window: buildWindow(),
        });
        bridge.install();
        const handler = ipcMainState.handlers.get(
          RunnerHostInvoke.lastKnownLocalHostId,
        );
        if (handler === undefined) {
          throw new Error("lastKnownLocalHostId handler missing");
        }
        const answer: unknown = await handler(bareEvent());
        bridge.dispose();
        return typeof answer === "string" ? answer : null;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }

    function pidFile(hostId: string): string {
      return JSON.stringify({
        hostId,
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "1.2.3",
        pid: 4242,
        startedAt: "2026-01-01T00:00:00.000Z",
      });
    }

    it("prefers the durable enrollment over pid metadata left by an ungraceful stop", async () => {
      // `readPidMetadata` accepts this file structurally - no liveness or
      // reachability check - so a crash leftover names the PREVIOUS id long
      // after a re-enrollment replaced it.
      await expect(
        seedFrom({
          enrollment: JSON.stringify({ hostId: "enrolled-current" }),
          pid: pidFile("stale-after-crash"),
        }),
      ).resolves.toBe("enrolled-current");
    });

    it("falls back to pid metadata for an install with no enrollment record", async () => {
      // The other half. Without this the preference above would answer null on
      // an older install and seed nothing at all.
      await expect(
        seedFrom({ enrollment: null, pid: pidFile("pid-only-host") }),
      ).resolves.toBe("pid-only-host");
    });

    it("answers null - never pid metadata - when the enrollment record exists but is unusable", async () => {
      // CodeRabbit (OSS #913): an unusable record is NOT the same fact as an
      // absent one. The file existing proves this install enrolls, so a
      // corrupt read must not hand the decision to the stale-prone source the
      // enrollment-first ordering exists to outrank. Null lets the renderer
      // keep its persisted value.
      await expect(
        seedFrom({
          enrollment: "{ not json",
          pid: pidFile("stale-after-crash"),
        }),
      ).resolves.toBeNull();
      await expect(
        seedFrom({ enrollment: "{}", pid: pidFile("stale-after-crash") }),
      ).resolves.toBeNull();
    });

    it("answers null when neither file identifies this machine", async () => {
      // A shell with no local host at all. The directory keeps its persisted
      // value rather than being told something wrong.
      await expect(
        seedFrom({ enrollment: null, pid: null }),
      ).resolves.toBeNull();
    });
  });

  // An app booted in `none` lifecycle mode runs no local host, so the two
  // host-bridge answers that name or revive one must not: the seed would
  // rewrite this machine's cloud row into a "booting local" entry, and a
  // respawn would start the host the user switched off. Each pairs with a
  // `managed` control on the SAME files and controller, so a none-mode answer
  // cannot pass merely because the fixture had nothing to report.
  describe("none lifecycle mode", () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "traycer-host-ipc-none-"));
    });

    afterEach(async () => {
      setAppliedLocalHostCapability("managed");
      await rm(dir, { recursive: true, force: true });
    });

    async function installEnrolledBridge(): Promise<{
      readonly hostController: FakeHostController;
      readonly invoke: (channel: string) => Promise<unknown>;
      readonly dispose: () => void;
    }> {
      const host = new FakeHost();
      host.identityEnrollmentFile = join(dir, "identity", "enrollment.json");
      host.pidMetadataFile = join(dir, "pid.json");
      await mkdir(join(dir, "identity"), { recursive: true });
      await writeFile(
        host.identityEnrollmentFile,
        JSON.stringify({ hostId: "enrolled-current" }),
      );
      const hostController = new FakeHostController();
      const mod = await import("../register-runner-ipc");
      const bridge = new mod.RunnerIpcBridge({
        host,
        hostController,
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();
      return {
        hostController,
        invoke: async (channel) => {
          const handler = ipcMainState.handlers.get(channel);
          if (handler === undefined) {
            throw new Error(`${channel} handler missing`);
          }
          return handler(bareEvent());
        },
        dispose: () => bridge.dispose(),
      };
    }

    it("managed: lastKnownLocalHostId answers the enrolled id (control)", async () => {
      setAppliedLocalHostCapability("managed");
      const bridge = await installEnrolledBridge();
      await expect(
        bridge.invoke(RunnerHostInvoke.lastKnownLocalHostId),
      ).resolves.toBe("enrolled-current");
      bridge.dispose();
    });

    it("none: lastKnownLocalHostId answers null despite an enrollment record", async () => {
      setAppliedLocalHostCapability("none");
      const bridge = await installEnrolledBridge();
      await expect(
        bridge.invoke(RunnerHostInvoke.lastKnownLocalHostId),
      ).resolves.toBeNull();
      bridge.dispose();
    });

    it("managed: requestHostRespawn reaches the controller (control)", async () => {
      setAppliedLocalHostCapability("managed");
      const bridge = await installEnrolledBridge();
      await expect(
        bridge.invoke(RunnerHostInvoke.requestHostRespawn),
      ).resolves.toEqual({ kind: "restarted" });
      expect(bridge.hostController.respawnCalls).toBe(1);
      // This channel has no `expectedHostId` to build a lane-head guard from,
      // so it must go through the controller's unguarded FORCE path, not the
      // idle-gated one.
      expect(bridge.hostController.respawnCallArgs).toEqual([
        { intent: { kind: "background" }, mode: "force" },
      ]);
      bridge.dispose();
    });

    it("none: requestHostRespawn is declined with zero respawn calls", async () => {
      setAppliedLocalHostCapability("none");
      const bridge = await installEnrolledBridge();
      await expect(
        bridge.invoke(RunnerHostInvoke.requestHostRespawn),
      ).resolves.toEqual(expect.objectContaining({ kind: "declined" }));
      expect(bridge.hostController.respawnCalls).toBe(0);
      bridge.dispose();
    });
  });

  // Field RCA 2026-07-28: the takeover fallback's host-busy denial resolves
  // `deferred`, and the invoke must RESOLVE it as `declined` rather than
  // reject - a rejected invoke lands on the renderer's reportable error
  // toast, inviting "Report issue" for a self-recovering condition.
  it.each([
    {
      kind: "deferred" as const,
      message: "The host has work in progress, so it was not restarted.",
    },
  ])(
    "resolves requestHostRespawn as declined when respawn() resolves $kind",
    async (outcome) => {
      const mod = await import("../register-runner-ipc");
      const hostController = new FakeHostController();
      hostController.respawn = async () => outcome;
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController,
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        window: buildWindow(),
      });
      bridge.install();

      const respawnHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.requestHostRespawn,
      );
      if (respawnHandler === undefined) {
        throw new Error("requestHostRespawn handler missing");
      }
      await expect(respawnHandler(bareEvent())).resolves.toEqual({
        kind: "declined",
        message: outcome.message,
      });
      bridge.dispose();
    },
  );

  it("serves authnBaseUrl synchronously via ipcMain.on", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.example.invalid",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    expect(invokeSync(RunnerHostSync.authnBaseUrl)).toBe(
      "https://authn.example.invalid",
    );
    bridge.dispose();
    expect(() => invokeSync(RunnerHostSync.authnBaseUrl)).toThrow();
  });

  it("tells a guest without a dialog relay, trusted or not, that its prompts have nowhere to go", async () => {
    const mod = await import("../register-runner-ipc");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.example.invalid",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();

    expect(invokeSync(GUEST_PROMPT_RELAYED_CHANNEL)).toBe(false);
    expect(invokeSyncWithSender(GUEST_PROMPT_RELAYED_CHANNEL, 77)).toBe(false);
    bridge.dispose();
    expect(() => invokeSync(GUEST_PROMPT_RELAYED_CHANNEL)).toThrow();
  });

  it("tells a relayed guest that its prompts have somewhere to go", async () => {
    const mod = await import("../register-runner-ipc");
    const { NativeDialogRelay } =
      await import("../../browser-view/capture/native-dialog-relay");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.example.invalid",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    // A guest's webContents, with Electron's own dialog listener on it.
    const guest = Object.assign(new EventEmitter(), {
      id: 78,
      isDestroyed: () => false,
    });
    guest.on("-run-dialog", () => undefined);
    const relay = new NativeDialogRelay(
      guest,
      {
        opened: () => undefined,
        closed: () => undefined,
        present: () => new Promise(() => undefined),
        inputHeldChanged: () => undefined,
      },
      () => "",
    );
    expect(relay.install()).toBe(true);
    const event = { returnValue: undefined, sender: guest };
    for (const listener of ipcMainState.syncListeners.get(
      GUEST_PROMPT_RELAYED_CHANNEL,
    ) ?? []) {
      listener(event);
    }

    expect(event.returnValue).toBe(true);
    relay.dispose();
    bridge.dispose();
  });

  it("serves windowId synchronously and replays current bridge state to that window", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-a", {
      activeTabId: "tab-a",
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
    });
    const authSession = new DesktopAuthSession();
    authSession.set({
      status: "signed-in",
      token: "jwt",
      profile: {
        userId: "test-user",
        userName: "Test User",
        email: "test@example.com",
      },
      credentialVersion: 0,
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.example.invalid",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession,
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;

    expect(invokeSyncWithSender(RunnerHostSync.windowId, 101)).toBe("window-a");

    expect(windowA.sentMessages).toEqual([
      { channel: RunnerHostEvent.localHostChange, payload: null },
      {
        channel: RunnerHostEvent.localHostUnresponsiveChange,
        payload: null,
      },
      {
        channel: RunnerHostEvent.windowsChange,
        payload: [
          {
            windowId: "window-a",
            title: "window-a",
            isFocused: true,
            isVisible: true,
          },
        ],
      },
      { channel: RunnerHostEvent.ownershipChange, payload: [] },
      // Replayed for the same reason ownership is: a window joining mid-session
      // has to learn what the OTHERS are showing, and the cross-window
      // visibility fan-out only carries changes (plan C, decision C6).
      { channel: RunnerHostEvent.epicVisibilityChange, payload: [] },
      // This window's OWN on-screen answer, replayed because the renderer's
      // Page Visibility API is inert under `backgroundThrottling: false`.
      { channel: RunnerHostEvent.windowVisibilityChange, payload: true },
      {
        channel: RunnerHostEvent.perWindowStateChange,
        payload: {
          revision: 1,
          epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
          activeTabId: "tab-a",
          canvasByTabId: {},
          landingDrafts: [],
          activeLandingDraftId: null,
          tabStripLayout: null,
          activeRoute: null,
        },
      },
      {
        channel: RunnerHostEvent.authSessionChange,
        payload: {
          status: "signed-in",
          token: "jwt",
          profile: {
            userId: "test-user",
            userName: "Test User",
            email: "test@example.com",
          },
          credentialVersion: 1,
          // Seeded through `set`, which assigns the version and stays unverified.
          verified: false,
          established: true,
          attempt: null,
        },
      },
      {
        channel: RunnerHostEvent.appUpdateChange,
        payload: {
          allowPrerelease: false,
          sequence: 0,
          status: "idle",
          currentVersion: "1.0.0",
          latestVersion: null,
          latestCompatibilityEpoch: null,
          downloadProgress: null,
          installBlockedReason: null,
          installGuidance: null,
          installInFlight: false,
          errorMessage: null,
          lastCheckedAt: null,
          lastCheckIntent: null,
        },
      },
      { channel: RunnerHostEvent.zoomChange, payload: 100 },
    ]);
    bridge.dispose();
  });

  it("replays to a window no landing draft while main cannot read its retired drafts", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const perWindowState = new PerWindowState(null);
    perWindowState.bindDeliveredLandingDrafts({
      retiredState: () => "unknown",
      retirementReady: () => false,
      deliveryRevision: () => 0,
      removalsWritten: () => undefined,
      onRetirementChange: () => () => undefined,
    });
    const row = (id: string): PerWindowLandingDraft => ({
      id,
      content: { type: "doc" },
      selection: null,
      lastTouchedAt: 0,
      settings: null,
      workspace: null,
      closed: null,
    });
    await perWindowState.update("window-a", {
      landingDrafts: [row("stash-a"), row("draft-b")],
      activeLandingDraftId: "stash-a",
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.example.invalid",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;

    invokeSyncWithSender(RunnerHostSync.windowId, 101);
    expect(
      windowA.sentMessages.find(
        ({ channel }) => channel === RunnerHostEvent.perWindowStateChange,
      )?.payload,
    ).toMatchObject({ landingDrafts: [], activeLandingDraftId: null });
    bridge.dispose();
  });

  it("relays a background renderer notification to the focused renderer only", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const focusedWindow = buildWindow();
    const backgroundWindow = buildWindow();
    registry.add("window-focused", 101, focusedWindow);
    registry.add("window-background", 202, backgroundWindow);
    focusedWindow.setFocused(true);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    const display = {
      title: "Traycer",
      body: "Background agent failed",
      payload: null,
      replaceKey: "app-local:host.error:failure-1",
      deliveryKey: "user-1:host.error:failure-1:40",
      feedSource: "app-local" as const,
      foregroundAppLocal: {
        userId: "user-1",
        entry: { id: "host.error:failure-1", updatedAt: 40 },
        inboxOnly: false,
      },
    };

    expect(bridge.deliverForegroundNotificationDisplay(202, display)).toBe(
      true,
    );

    expect(focusedWindow.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.notificationForegroundDisplay,
        payload: display,
      },
    ]);
    expect(backgroundWindow.sentMessages).toEqual([]);

    expect(bridge.deliverForegroundNotificationDisplay(101, display)).toBe(
      true,
    );
    expect(focusedWindow.sentMessages).toHaveLength(1);

    focusedWindow.setFocused(false);
    expect(bridge.deliverForegroundNotificationDisplay(202, display)).toBe(
      false,
    );

    const destroyedFocusedWindow = buildWindowWithDestroyed(true);
    destroyedFocusedWindow.setFocused(true);
    registry.add("window-destroyed", 303, destroyedFocusedWindow);

    expect(bridge.deliverForegroundNotificationDisplay(202, display)).toBe(
      false,
    );
    expect(destroyedFocusedWindow.sentMessages).toEqual([]);
    bridge.dispose();
  });

  it("forwards feed occurrences unchanged in a foreground notification relay", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const focusedWindow = buildWindow();
    const backgroundWindow = buildWindow();
    registry.add("window-focused", 101, focusedWindow);
    registry.add("window-background", 202, backgroundWindow);
    focusedWindow.setFocused(true);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    const occurrence = {
      key: "notification:B",
      title: "B",
      body: "body B",
      payload: { epicId: "epic-b" },
      replaceKey: "replace-B",
      feedSource: "cloud" as const,
      originHostId: null,
      epicId: "epic-b",
      chatId: "chat-b",
      chimeEventType: "done" as const,
      userId: null,
      senderMark: null,
    };
    const display = {
      title: "B",
      body: "body B",
      payload: occurrence.payload,
      replaceKey: "replace-B",
      deliveryKey: '["notification:B"]',
      feedSource: "cloud" as const,
      feedOccurrences: [occurrence],
      foregroundAppLocal: null,
    };

    expect(bridge.deliverForegroundNotificationDisplay(202, display)).toBe(
      true,
    );

    expect(focusedWindow.sentMessages).toEqual([
      {
        channel: RunnerHostEvent.notificationForegroundDisplay,
        payload: display,
      },
    ]);

    // Structured feed displays reach the focused renderer even when it is the
    // sender (its structured path awaits the result and never pre-renders).
    expect(bridge.deliverForegroundNotificationDisplay(101, display)).toBe(
      true,
    );
    expect(focusedWindow.sentMessages).toHaveLength(2);
    expect(focusedWindow.sentMessages[1]).toEqual({
      channel: RunnerHostEvent.notificationForegroundDisplay,
      payload: display,
    });
    bridge.dispose();
  });

  it("notificationShow validates and routes the eighth feedOccurrences argument", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.notificationShow,
    );
    if (handler === undefined) throw new Error("notificationShow missing");
    const webContents = Object.assign(new EventEmitter(), { id: 101 });
    const event = { sender: webContents, senderFrame: { parent: null } };
    const occurrence = (key: string) => ({
      key,
      title: `t-${key}`,
      body: `b-${key}`,
      payload: { key },
      replaceKey: `r-${key}`,
      feedSource: "host" as const,
      originHostId: "host-1",
      epicId: `epic-${key}`,
      chatId: null,
      chimeEventType: "done" as const,
      userId: null,
      senderMark: null,
    });
    const show = (feedOccurrences: unknown) =>
      handler(
        event,
        "Traycer",
        "body",
        null,
        null,
        null,
        "host",
        null,
        feedOccurrences,
      );
    // Old preload: only the seven legacy arguments, eighth truly omitted.
    const showLegacy = () =>
      handler(event, "Traycer", "body", null, null, null, "host", null);

    // Valid batch takes the feed path: receipts make a replay a duplicate
    // (notifications are unsupported in this harness, so the first is
    // "undeliverable").
    expect(
      await show([occurrence("ipc-A"), occurrence("ipc-B")]),
    ).toMatchObject({
      kind: "feed",
      outcome: "undeliverable",
      display: {
        feedOccurrences: [occurrence("ipc-A"), occurrence("ipc-B")],
      },
    });
    expect(await show([occurrence("ipc-A")])).toBe("duplicate");
    expect(await show([occurrence("ipc-B")])).toBe("duplicate");
    // A batch with one unseen row is not swallowed.
    const partial = await show([occurrence("ipc-A"), occurrence("ipc-C")]);
    expect(partial).toMatchObject({
      kind: "feed",
      outcome: "undeliverable",
      display: { feedOccurrences: [occurrence("ipc-C")] },
    });

    // Malformed batches are rejected.
    await expect(show([])).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(show("nope")).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), key: "" }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), feedSource: "app-local" }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(show([{ key: "ipc-D" }])).resolves.toMatchObject(
      INVOKE_FAILURE,
    );
    await expect(
      show([{ ...occurrence("ipc-D"), originHostId: 1 }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), chatId: undefined }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), userId: 7 }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), userId: undefined }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), chimeEventType: "loud" }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    await expect(
      show([{ ...occurrence("ipc-D"), chimeEventType: undefined }]),
    ).resolves.toMatchObject(INVOKE_FAILURE);
    // Feed batches cannot be mixed with app-local delivery metadata.
    await expect(
      handler(
        event,
        "Traycer",
        "body",
        null,
        null,
        null,
        "host",
        { userId: "u", entry: { id: "x", updatedAt: 1 } },
        [occurrence("ipc-E")],
      ),
    ).resolves.toMatchObject(INVOKE_FAILURE);

    // Old callers omit the argument (undefined) or pass null: legacy path.
    expect(await showLegacy()).toBe("undeliverable");
    expect(await show(null)).toBe("undeliverable");
    expect(await show(undefined)).toBe("undeliverable");
    bridge.dispose();
  });

  it("notificationShow reads each occurrence's sender mark, and a mark that does not parse costs only its picture", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.notificationShow,
    );
    if (handler === undefined) throw new Error("notificationShow missing");
    const webContents = Object.assign(new EventEmitter(), { id: 101 });
    const event = { sender: webContents, senderFrame: { parent: null } };
    const withMark = (key: string, senderMark: unknown) => ({
      key,
      title: `t-${key}`,
      body: `b-${key}`,
      payload: { key },
      replaceKey: `r-${key}`,
      feedSource: "host" as const,
      originHostId: "host-1",
      epicId: `epic-${key}`,
      chatId: null,
      chimeEventType: "done" as const,
      userId: null,
      ...(senderMark === undefined ? {} : { senderMark }),
    });
    const show = (...occurrences: unknown[]) =>
      handler(
        event,
        "Traycer",
        "body",
        null,
        null,
        null,
        "host",
        null,
        occurrences,
        null,
      );

    const bot = {
      kind: "bot",
      botChatId: "chat-1",
      appearance: {
        mark: { kind: "mascot", shape: "cat" },
        color: "#ff0000",
      },
    };
    const botWithoutAppearance = {
      kind: "bot",
      botChatId: "chat-2",
      appearance: null,
    };
    const longestId = "x".repeat(128);
    const kept = [
      bot,
      botWithoutAppearance,
      { kind: "thread" },
      { kind: "agent" },
      { kind: "bot", botChatId: longestId, appearance: null },
    ];
    for (const [index, senderMark] of kept.entries()) {
      expect(await show(withMark(`mark-${index}`, senderMark))).toMatchObject({
        outcome: "undeliverable",
        display: {
          feedOccurrences: [{ key: `mark-${index}`, senderMark }],
        },
      });
    }
    // An older renderer sends no mark; an explicit null is the same.
    expect(await show(withMark("mark-absent", undefined))).toMatchObject({
      display: { feedOccurrences: [{ senderMark: null }] },
    });
    expect(await show(withMark("mark-null", null))).toMatchObject({
      display: { feedOccurrences: [{ senderMark: null }] },
    });

    const unreadable = [
      { kind: "robot" },
      "thread",
      { botChatId: "chat-1" },
      { kind: "bot", botChatId: "", appearance: null },
      { kind: "bot", appearance: null },
      { kind: "bot", botChatId: "chat-1", appearance: { color: 5 } },
      { kind: "bot", botChatId: "chat-1" },
      { kind: "bot", botChatId: "x".repeat(129), appearance: null },
    ];
    for (const [index, senderMark] of unreadable.entries()) {
      expect(await show(withMark(`bad-${index}`, senderMark))).toMatchObject({
        outcome: "undeliverable",
        display: {
          feedOccurrences: [{ key: `bad-${index}`, senderMark: null }],
        },
      });
    }

    // One unreadable mark does not cost its batch-mate's.
    expect(
      await show(
        withMark("mixed-good", bot),
        withMark("mixed-bad", { kind: "?" }),
      ),
    ).toMatchObject({
      outcome: "undeliverable",
      display: {
        feedOccurrences: [
          { key: "mixed-good", senderMark: bot },
          { key: "mixed-bad", senderMark: null },
        ],
      },
    });

    // A later valid single delivery still shows its picture.
    nativeNotifications.supported = true;
    expect(await show(withMark("shown-bad", { kind: "?" }))).toMatchObject({
      outcome: "presented",
    });
    expect(
      await show(withMark("shown-good", { kind: "thread" })),
    ).toMatchObject({ outcome: "presented" });
    expect(nativeNotifications.constructed).toHaveLength(2);
    expect(nativeNotifications.constructed[0].icon).toBeUndefined();
    expect(nativeNotifications.constructed[1].icon).toMatchObject({
      png: expect.any(Buffer),
    });
    bridge.dispose();
  });

  it("notificationShow gives a legacy (non-feed) notification the picture its ninth argument names", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const handler = ipcMainState.handlers.get(
      RunnerHostInvoke.notificationShow,
    );
    if (handler === undefined) throw new Error("notificationShow missing");
    const webContents = Object.assign(new EventEmitter(), { id: 101 });
    const event = { sender: webContents, senderFrame: { parent: null } };
    nativeNotifications.supported = true;
    const showLegacy = (...rest: unknown[]) =>
      handler(
        event,
        "Legacy title",
        "Legacy body",
        null,
        null,
        null,
        "host",
        ...rest,
      );

    expect(
      await showLegacy(null, null, {
        kind: "bot",
        botChatId: "chat-1",
        appearance: null,
      }),
    ).toBe("presented");
    expect(await showLegacy(null, null, { kind: "agent" })).toBe("presented");
    expect(await showLegacy(null, null, null)).toBe("presented");
    expect(await showLegacy(null, null)).toBe("presented");
    expect(await showLegacy(null, null, { kind: "?" })).toBe("presented");
    expect(
      await showLegacy(null, null, {
        kind: "bot",
        botChatId: "x".repeat(129),
        appearance: null,
      }),
    ).toBe("presented");

    expect(nativeNotifications.constructed).toHaveLength(6);
    for (const options of nativeNotifications.constructed) {
      expect(options).toMatchObject({
        title: "Legacy title",
        body: "Legacy body",
      });
    }
    const [bot, agent, ...plain] = nativeNotifications.constructed;
    expect(bot.icon).toMatchObject({ png: expect.any(Buffer) });
    expect(agent.icon).toMatchObject({ png: expect.any(Buffer) });
    expect(plain.map((options) => options.icon)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    bridge.dispose();
  });

  describe("notificationShow with app-local context", () => {
    const entry = { id: "host.error:failure-1", updatedAt: 40 };

    async function installBridge() {
      const mod = await import("../register-runner-ipc");
      const registry = new FakeWindowRegistry();
      const focusedWindow = buildWindow();
      const senderWindow = buildWindow();
      registry.add("window-focused", 101, focusedWindow);
      registry.add("window-sender", 202, senderWindow);
      focusedWindow.setFocused(true);
      liveWindows.current = [focusedWindow, senderWindow];
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        windowRegistry: registry,
        ownership: new EpicWindowOwnership(null),
        perWindowState: new PerWindowState(null),
        authSession: new DesktopAuthSession(),
        quitState: undefined,
      });
      bridge.install();
      const handler = ipcMainState.handlers.get(
        RunnerHostInvoke.notificationShow,
      );
      if (handler === undefined) throw new Error("notificationShow missing");
      const sender = Object.assign(new EventEmitter(), { id: 202 });
      const event = { sender, senderFrame: { parent: null } };
      const show = (foregroundAppLocal: unknown) =>
        handler(
          event,
          "Traycer",
          "Background agent failed",
          null,
          "app-local:host.error:failure-1",
          "user-1:host.error:failure-1:40",
          "app-local",
          foregroundAppLocal,
          undefined,
        );
      const foregroundDisplays = () =>
        focusedWindow.sentMessages.filter(
          (message) =>
            message.channel === RunnerHostEvent.notificationForegroundDisplay,
        );
      return { bridge, foregroundDisplays, show };
    }

    // Timeout for the dynamic import of the whole IPC surface (see the first
    // case in this file).
    it(
      "relays an inbox-only display to the focused window with its flag, and shows no native notification",
      { timeout: 30_000 },
      async () => {
        const { bridge, foregroundDisplays, show } = await installBridge();

        expect(await show({ userId: "user-1", entry, inboxOnly: true })).toBe(
          "presented",
        );

        expect(foregroundDisplays()).toEqual([
          {
            channel: RunnerHostEvent.notificationForegroundDisplay,
            payload: expect.objectContaining({
              foregroundAppLocal: { userId: "user-1", entry, inboxOnly: true },
            }),
          },
        ]);
        bridge.dispose();
      },
    );

    it.each([
      ["missing", { userId: "user-1", entry }],
      ["a string", { userId: "user-1", entry, inboxOnly: "true" }],
      ["a number", { userId: "user-1", entry, inboxOnly: 1 }],
      ["null", { userId: "user-1", entry, inboxOnly: null }],
    ])(
      "rejects foreground app-local context whose inboxOnly is %s",
      async (_name, context) => {
        const { bridge, foregroundDisplays, show } = await installBridge();

        await expect(show(context)).resolves.toMatchObject(INVOKE_FAILURE);

        expect(foregroundDisplays()).toEqual([]);
        bridge.dispose();
      },
    );
  });

  it("routes a chat notification click to the window that already has the chat open, not MRU", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowMru = buildWindow();
    const windowOpen = buildWindow();
    // First add open, then MRU so mostRecentlyFocusedId is the empty window.
    registry.add("window-open", 101, windowOpen);
    registry.add("window-mru", 202, windowMru);
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-open", {
      epicTabs: [{ id: "tab-open", epicId: "epic-1", name: "Epic 1" }],
      activeTabId: "tab-open",
      canvasByTabId: {
        "tab-open": {
          tilesByInstanceId: {
            "tile-1": {
              id: "chat-1",
              type: "chat",
              hostId: "host-1",
            },
          },
        },
      },
    });
    perWindowState.update("window-mru", {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowMru.sentMessages.length = 0;
    windowOpen.sentMessages.length = 0;

    const payload = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      feed: { source: "host", id: "row-1" },
      originHostId: "host-1",
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-open");
    expect(
      windowOpen.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  describe("chat links", () => {
    const chatLink = (chatId: string): ChatLink => ({
      kind: "chatLink",
      epicId: "epic-1",
      botChatId: "bot-1",
      chatId,
    });

    /** A bridge over two windows, `window-b` being the most recent one. */
    async function installChatLinkBridge(perWindowState: PerWindowState) {
      const mod = await import("../register-runner-ipc");
      const registry = new FakeWindowRegistry();
      const windowA = buildWindow();
      const windowB = buildWindow();
      registry.add("window-a", 101, windowA);
      registry.add("window-b", 202, windowB);
      const ownership = new EpicWindowOwnership(null);
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        windowRegistry: registry,
        ownership,
        perWindowState,
        authSession: new DesktopAuthSession(),
        quitState: undefined,
      });
      bridge.install();
      return { bridge, registry, ownership, windowA, windowB };
    }

    async function reportListening(
      webContentsId: number,
      listening: boolean,
    ): Promise<void> {
      const handler = ipcMainState.handlers.get(
        RunnerHostInvoke.notificationClickListening,
      );
      if (handler === undefined) {
        throw new Error("notificationClickListening handler missing");
      }
      await handler(sender(webContentsId), listening);
    }

    const clicksOf = (window: CapturingWindow): unknown[] =>
      window.sentMessages
        .filter(
          (message) => message.channel === RunnerHostEvent.notificationClick,
        )
        .map((message) => message.payload);

    it("holds a link until the target window listens, then sends it once and focuses", async () => {
      const { bridge, windowA, windowB } = await installChatLinkBridge(
        new PerWindowState(null),
      );

      bridge.deliverAppLink(chatLink("chat-1"));
      // Another window listening does not take it.
      await reportListening(101, true);
      expect(clicksOf(windowA)).toEqual([]);
      expect(clicksOf(windowB)).toEqual([]);
      expect(windowB.isFocused()).toBe(false);

      await reportListening(202, true);
      await reportListening(202, true);

      expect(clicksOf(windowB)).toEqual([chatLink("chat-1")]);
      expect(clicksOf(windowA)).toEqual([]);
      expect(windowB.isFocused()).toBe(true);
      bridge.dispose();
    });

    it("sends a link to a listening window at once", async () => {
      const { bridge, windowB } = await installChatLinkBridge(
        new PerWindowState(null),
      );
      await reportListening(202, true);

      bridge.deliverAppLink(chatLink("chat-1"));

      expect(clicksOf(windowB)).toEqual([chatLink("chat-1")]);
      bridge.dispose();
    });

    it("sends a link to the window that has the chat open, not the most recent one", async () => {
      const perWindowState = new PerWindowState(null);
      perWindowState.update("window-a", {
        epicTabs: [{ id: "tab-open", epicId: "epic-1", name: "Epic 1" }],
        activeTabId: "tab-open",
        canvasByTabId: {
          "tab-open": {
            tilesByInstanceId: {
              "tile-1": { id: "chat-1", type: "chat", hostId: "host-1" },
            },
          },
        },
      });
      const { bridge, registry, windowA, windowB } =
        await installChatLinkBridge(perWindowState);
      registry.focusById("window-b");
      await reportListening(101, true);
      await reportListening(202, true);

      bridge.deliverAppLink(chatLink("chat-1"));

      expect(clicksOf(windowA)).toEqual([chatLink("chat-1")]);
      expect(clicksOf(windowB)).toEqual([]);
      expect(registry.mostRecentlyFocusedId()).toBe("window-a");
      bridge.dispose();
    });

    it("sends only the newest of two held links", async () => {
      const { bridge, windowB } = await installChatLinkBridge(
        new PerWindowState(null),
      );

      bridge.deliverAppLink(chatLink("chat-1"));
      bridge.deliverAppLink(chatLink("chat-2"));
      await reportListening(202, true);

      expect(clicksOf(windowB)).toEqual([chatLink("chat-2")]);
      bridge.dispose();
    });

    it("holds a link while there is no window, for the one that opens and listens", async () => {
      const mod = await import("../register-runner-ipc");
      const registry = new FakeWindowRegistry();
      const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, registry);
      bridge.install();

      bridge.deliverAppLink(chatLink("chat-1"));
      const window = buildWindow();
      registry.add("window-new", 303, window);
      expect(clicksOf(window)).toEqual([]);
      await reportListening(303, true);

      expect(clicksOf(window)).toEqual([chatLink("chat-1")]);
      bridge.dispose();
    });

    it.each([
      [
        "stopped listening",
        async (_bridge: IpcRunnerBridge) => {
          await reportListening(202, false);
        },
      ],
      [
        "lost its renderer",
        async (bridge: IpcRunnerBridge) => {
          bridge.markRendererUnavailable("window-b");
        },
      ],
    ])(
      "does not send a link to a window that %s until it listens again",
      async (_label, silence) => {
        const { bridge, windowB } = await installChatLinkBridge(
          new PerWindowState(null),
        );
        await reportListening(202, true);
        await silence(bridge);

        bridge.deliverAppLink(chatLink("chat-1"));
        expect(clicksOf(windowB)).toEqual([]);

        await reportListening(202, true);
        expect(clicksOf(windowB)).toEqual([chatLink("chat-1")]);
        bridge.dispose();
      },
    );

    const connectorLink = (catalogueId: string): AddToBotLink => ({
      kind: "connectorLink",
      environmentId: "env_01M58F897MYSJ077J7VCBWSRW2",
      catalogueId,
    });

    it("sends a connector link to the window used last, once it listens", async () => {
      const { bridge, registry, windowA, windowB } =
        await installChatLinkBridge(new PerWindowState(null));
      registry.focusById("window-a");

      bridge.deliverAppLink(connectorLink("sentry"));
      await reportListening(202, true);
      expect(clicksOf(windowA)).toEqual([]);
      expect(clicksOf(windowB)).toEqual([]);

      await reportListening(101, true);
      await reportListening(101, true);

      expect(clicksOf(windowA)).toEqual([connectorLink("sentry")]);
      expect(clicksOf(windowB)).toEqual([]);
      expect(windowA.isFocused()).toBe(true);
      bridge.dispose();
    });

    it.each([
      ["connector link", connectorLink("slack")],
      ["chat link", chatLink("chat-1")],
    ])(
      "sends a waiting connector link in place of an older %s",
      async (_label, older) => {
        const { bridge, windowB } = await installChatLinkBridge(
          new PerWindowState(null),
        );

        bridge.deliverAppLink(older);
        bridge.deliverAppLink(connectorLink("sentry"));
        await reportListening(202, true);

        expect(clicksOf(windowB)).toEqual([connectorLink("sentry")]);
        bridge.dispose();
      },
    );

    it("does not send a connector link to the window that owns a task", async () => {
      const { bridge, ownership, windowA, windowB } =
        await installChatLinkBridge(new PerWindowState(null));
      ownership.claim("tab-owned", "epic-1", "window-a");
      await reportListening(101, true);
      await reportListening(202, true);

      bridge.deliverAppLink(connectorLink("sentry"));

      expect(clicksOf(windowA)).toEqual([]);
      expect(clicksOf(windowB)).toEqual([connectorLink("sentry")]);
      bridge.dispose();
    });
  });

  it("falls back to owned-or-MRU when no open chat matches the notification", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowOwner = buildWindow();
    const windowMru = buildWindow();
    registry.add("window-owner", 101, windowOwner);
    registry.add("window-mru", 202, windowMru);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-owned", "epic-owned", "window-owner");
    const perWindowState = new PerWindowState(null);
    // Same epic open, but a different chat - selector must not match.
    perWindowState.update("window-owner", {
      epicTabs: [{ id: "tab-owned", epicId: "epic-owned", name: "Owned" }],
      activeTabId: "tab-owned",
      canvasByTabId: {
        "tab-owned": {
          tilesByInstanceId: {
            "tile-other": { id: "chat-other", type: "chat", hostId: "host-1" },
          },
        },
      },
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowOwner.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;

    const payload = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "chat", epicId: "epic-owned", chatId: "chat-missing" },
      feed: { source: "host", id: "row-1" },
      originHostId: "host-1",
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-owner");
    expect(
      windowOwner.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);

    // Unowned epic with no open chat → pure MRU fallback.
    windowOwner.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;
    registry.focusById("window-mru");
    windowOwner.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;
    const unownedPayload = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "chat", epicId: "unowned-epic", chatId: "chat-x" },
      feed: { source: "host", id: "row-unowned" },
      originHostId: null,
    };
    bridge.deliverNotificationClick(unownedPayload);
    expect(registry.mostRecentlyFocusedId()).toBe("window-mru");
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload: unownedPayload,
      },
    ]);
    expect(
      windowOwner.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("routes epic-only V1 notification clicks via nested route.epicId owned-or-MRU", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowOwner = buildWindow();
    const windowMru = buildWindow();
    registry.add("window-owner", 101, windowOwner);
    registry.add("window-mru", 202, windowMru);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-owned", "epic-owned", "window-owner");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowOwner.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;

    // Top-level epicId is intentionally absent - the V1 envelope nests it
    // under route. Pre-fix readEpicId(payload) would have returned null and
    // always hit MRU; nested-route-aware routing must reach the owner.
    const payload = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "epic", epicId: "epic-owned" },
      feed: { source: "host", id: "row-1" },
      originHostId: "host-1",
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-owner");
    expect(
      windowOwner.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("does not reinterpret unsupported envelope versions as legacy (no epic-owner routing)", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowOwner = buildWindow();
    const windowMru = buildWindow();
    registry.add("window-owner", 101, windowOwner);
    registry.add("window-mru", 202, windowMru);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-owned", "epic-owned", "window-owner");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowOwner.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;

    // Envelope-shaped + top-level epicId must not fall through to legacy
    // parsing and hit the owner window. Fail-closed → MRU with null epicId.
    const payload = {
      kind: "notificationActivation",
      version: 2,
      epicId: "epic-owned",
      chatId: "chat-1",
      route: { kind: "chat", epicId: "epic-owned", chatId: "chat-1" },
      feed: { source: "host", id: "row-1" },
      originHostId: "host-1",
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-mru");
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowOwner.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("does not open-window-route when originHostId is non-string (envelope invalid)", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowOpen = buildWindow();
    const windowMru = buildWindow();
    registry.add("window-open", 101, windowOpen);
    registry.add("window-mru", 202, windowMru);
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-owned", "epic-1", "window-open");
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-open", {
      epicTabs: [{ id: "tab-open", epicId: "epic-1", name: "Epic 1" }],
      activeTabId: "tab-open",
      canvasByTabId: {
        "tab-open": {
          tilesByInstanceId: {
            "tile-1": { id: "chat-1", type: "chat", hostId: "host-1" },
          },
        },
      },
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership,
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowOpen.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;

    // Invalid originHostId invalidates the whole envelope → all-null target.
    // Must not degrade to null-origin and match the open chat window, and must
    // not use nested epicId for ownership either.
    const payload = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      feed: { source: "host", id: "row-1" },
      originHostId: 42,
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-mru");
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowOpen.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("still delivers legacy raw notification payloads end-to-end", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowOpen = buildWindow();
    const windowMru = buildWindow();
    registry.add("window-open", 101, windowOpen);
    registry.add("window-mru", 202, windowMru);
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-open", {
      epicTabs: [{ id: "tab-open", epicId: "epic-legacy", name: "Legacy" }],
      activeTabId: "tab-open",
      canvasByTabId: {
        "tab-open": {
          tilesByInstanceId: {
            "tile-1": { id: "chat-legacy", type: "chat" },
          },
        },
      },
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowOpen.sentMessages.length = 0;
    windowMru.sentMessages.length = 0;

    const legacyPayload = {
      kind: "chat",
      epicId: "epic-legacy",
      chatId: "chat-legacy",
    };
    bridge.deliverNotificationClick(legacyPayload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-open");
    expect(
      windowOpen.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload: legacyPayload,
      },
    ]);
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });

  it("routes terminal notification clicks to the window holding the exact tab", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowMru = buildWindow();
    const windowOpen = buildWindow();
    registry.add("window-open", 101, windowOpen);
    registry.add("window-mru", 202, windowMru);
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-open", {
      epicTabs: [{ id: "tab-1", epicId: "epic-1", name: "Terminal" }],
      activeTabId: "tab-1",
      canvasByTabId: {},
    });
    perWindowState.update("window-mru", {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowMru.sentMessages.length = 0;
    windowOpen.sentMessages.length = 0;

    const payload = {
      kind: "notificationActivation",
      version: 1,
      route: {
        kind: "terminal",
        epicId: "epic-1",
        tabId: "tab-1",
        terminalId: "term-1",
        paneId: "pane-1",
        tileInstanceId: "tile-1",
      },
      feed: { source: "host", id: "row-1" },
      originHostId: "host-1",
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-open");
    expect(
      windowOpen.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });
  it("routes artifact notification clicks to the window holding the exact artifact tile", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowMru = buildWindow();
    const windowOpen = buildWindow();
    registry.add("window-open", 101, windowOpen);
    registry.add("window-mru", 202, windowMru);
    const perWindowState = new PerWindowState(null);
    perWindowState.update("window-open", {
      epicTabs: [{ id: "tab-open", epicId: "epic-1", name: "Epic 1" }],
      activeTabId: "tab-open",
      canvasByTabId: {
        "tab-open": {
          tilesByInstanceId: {
            "tile-1": { id: "artifact-1", type: "spec", hostId: "host-1" },
          },
        },
      },
    });
    perWindowState.update("window-mru", {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
    });
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    registry.focusById("window-mru");
    windowMru.sentMessages.length = 0;
    windowOpen.sentMessages.length = 0;

    const payload = {
      kind: "notificationActivation",
      version: 1,
      route: {
        kind: "artifact",
        epicId: "epic-1",
        artifactId: "artifact-1",
        threadId: "thread-1",
      },
      feed: { source: "host", id: "row-1" },
      originHostId: "host-1",
    };
    bridge.deliverNotificationClick(payload);

    expect(registry.mostRecentlyFocusedId()).toBe("window-open");
    expect(
      windowOpen.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([
      {
        channel: RunnerHostEvent.notificationClick,
        payload,
      },
    ]);
    expect(
      windowMru.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.notificationClick,
      ),
    ).toEqual([]);
    bridge.dispose();
  });
  it("scrubs diagnostics in resolved host convergence and status invokes", async () => {
    const { RunnerIpcBridge } = await import("../register-runner-ipc");
    const hostController = new FakeHostController();
    const base = await hostController.getStatus();
    const failure = {
      code: "EACCES",
      message: "cannot read /projects/private folder/settings.json",
    };
    hostController.getStatus = async () => ({
      ...base,
      lastEnsureFailure: failure,
      download: {
        version: "1.0.0",
        progress: null,
        lastError: failure.message,
      },
    });
    hostController.convergeReady = async () => ({
      kind: "failed",
      message: failure.message,
      errorCode: failure.code,
    });
    const bridge = new RunnerIpcBridge({
      host: new FakeHost(),
      hostController,
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const status = ipcMainState.handlers.get(
      RunnerHostInvoke.traycerHostControllerStatusGet,
    );
    const converge = ipcMainState.handlers.get(
      RunnerHostInvoke.traycerHostConvergeReady,
    );
    if (status === undefined || converge === undefined)
      throw new Error("host handlers missing");
    const safe = { code: "EACCES", message: "cannot read <path-1>" };
    const projected = {
      lastEnsureFailure: safe,
      download: { lastError: safe.message },
    };
    try {
      await expect(status(bareEvent())).resolves.toMatchObject(projected);
      await expect(converge(bareEvent(), {})).resolves.toEqual({
        kind: "failed",
        errorCode: safe.code,
        message: safe.message,
      });
    } finally {
      bridge.dispose();
    }
  });

  it("keeps a replaced host's recovery instruction through main and preload", async () => {
    const { RunnerIpcBridge } = await import("../register-runner-ipc");
    const dir = await mkdtemp(join(tmpdir(), "doctor-identity-"));
    const host = new FakeHost();
    host.identityEnrollmentFile = join(dir, "enrollment.json");
    host.pidMetadataFile = join(dir, "pid.json");
    await writeFile(
      host.identityEnrollmentFile,
      JSON.stringify({ hostId: "replacement" }),
    );
    const bridge = new RunnerIpcBridge({
      host,
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: buildWindow(),
    });
    bridge.install();
    const channel = RunnerHostInvoke.traycerHostLogs;
    const handler = ipcMainState.handlers.get(channel);
    if (handler === undefined) throw new Error("host logs handler missing");
    const request = { tailLines: 200, expectedHostId: "original" };
    const transport = vi
      .spyOn(ipcRenderer, "invoke")
      .mockImplementation((_channel, payload) =>
        Promise.resolve(handler(bareEvent(), payload)),
      );
    try {
      await expect(handler(bareEvent(), request)).resolves.toMatchObject({
        runnerHostFault: {
          code: HOST_MAINTENANCE_TARGET_CHANGED.code,
          name: "Error",
        },
      });
      const guidance = buildHostManagementBridge()
        .getHostLogs(request)
        .catch(runnerHostRecoveryGuidance);
      await expect(guidance).resolves.toBe(
        "This computer's host changed while that was open. Reopen Settings and try again.",
      );
      expect(transport).toHaveBeenCalledWith(channel, request);
    } finally {
      transport.mockRestore();
      bridge.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resolves credentials read faults on the wire and bounds warnings until the store is readable", async () => {
    const { RunnerIpcBridge } = await import("../register-runner-ipc");
    const path = "/home/test-user/.traycer/cli/staging/credentials";
    const fault = Object.assign(
      new Error(`EACCES: permission denied, open '${path}'`),
      {
        code: "EACCES",
        path,
        stack: `Error: at /opt/Traycer/resources/app.asar/main.js`,
      },
    );
    let readable = false;
    const authTokenStore = new FakeAuthTokenStore(async () => {
      if (!readable) throw fault;
      return null;
    });
    const bridge = new RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore,
      window: buildWindow(),
    });
    bridge.install();
    const channel = RunnerHostInvoke.authTokenStoreGet;
    const handler = ipcMainState.handlers.get(channel);
    if (handler === undefined) throw new Error("token store handler missing");

    const transport = vi
      .spyOn(ipcRenderer, "invoke")
      .mockImplementation((_channel) => Promise.resolve(handler(bareEvent())));
    const consumer = restoreRunnerHostErrors(buildAuthTokenStoreBridge());
    const displayMessage = "EACCES: permission denied, open 'the local path'";
    const error = { code: "EACCES", name: "Error" };
    try {
      await expect(handler(bareEvent())).resolves.toEqual({
        runnerHostFault: error,
        displayMessage,
      });
      for (let retry = 1; retry <= 20; retry += 1) {
        await expect(consumer.get()).rejects.toMatchObject({
          message: displayMessage,
          failure: { runnerHostFault: error },
        });
      }
      readable = true;
      await expect(consumer.get()).resolves.toBeNull();
      expect(transport).toHaveBeenCalledWith(channel);
      expect(
        recordedMainLoggerCalls.entries.filter(
          ({ values }) =>
            typeof values[0] === "string" &&
            values[0].startsWith("[runner-ipc] invoke"),
        ),
      ).toEqual([
        {
          level: "warn",
          values: ["[runner-ipc] invoke handler failed", { channel, error }],
        },
        {
          level: "warn",
          values: [
            "[runner-ipc] invoke still failing",
            { channel, error, retries: 10 },
          ],
        },
        {
          level: "warn",
          values: [
            "[runner-ipc] invoke still failing",
            { channel, error, retries: 20 },
          ],
        },
        {
          level: "info",
          values: ["[runner-ipc] invoke available again", { channel }],
        },
      ]);
    } finally {
      transport.mockRestore();
      bridge.dispose();
    }
  });

  it("rejects the preload update with a sanitized durable-write fault and releases echo suppression", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const perWindowState = new DeferredPerWindowState();
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;

    const updateHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateUpdate,
    );
    if (updateHandler === undefined) {
      throw new Error("perWindowStateUpdate handler missing");
    }

    const transport = vi
      .spyOn(ipcRenderer, "invoke")
      .mockImplementationOnce((_channel, patch) =>
        Promise.resolve(updateHandler(sender(101), patch)),
      );
    const invoked = restoreRunnerHostErrors(buildPerWindowStateBridge()).update(
      {
        activeTabId: "tab-a",
      },
    );
    perWindowState.failNext(
      Object.assign(new Error("write failed at /private/account.json"), {
        code: "EIO",
      }),
    );
    try {
      await expect(invoked).rejects.toThrow(
        /^Desktop state fault: Error \(EIO\)$/,
      );
    } finally {
      transport.mockRestore();
    }

    perWindowState.emitChange("window-a");
    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.perWindowStateChange,
      ),
    ).toHaveLength(1);
    bridge.dispose();
  });

  it("keeps a window's echo suppressed until its LAST overlapping update settles", async () => {
    // The renderer can invoke a second update while the first is still in
    // flight. Suppression used to be a Set of window ids, which is idempotent:
    // both updates shared one entry and whichever settled first removed it, so
    // the second update's own echo was pushed back to the window that authored
    // it - the exact clobber the suppression exists to prevent.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const perWindowState = new DeferredPerWindowState();
    const requestWrite = vi.spyOn(perWindowState, "requestWrite");
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    const updateHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateUpdate,
    );
    const requestWriteHandler = ipcMainState.handlers.get(
      RunnerHostInvoke.perWindowStateRequestWrite,
    );
    if (updateHandler === undefined || requestWriteHandler === undefined)
      throw new Error("per-window state IPC handlers missing");

    const first = Promise.resolve(
      updateHandler(sender(101), { activeTabId: "tab-a" }, "projection"),
    );
    const sibling = Promise.resolve(
      updateHandler(sender(202), { activeRoute: "/settings" }),
    );
    requestWriteHandler(sender(101));
    const stillWaiting = requestWrite.mock.calls[0]?.[0];
    if (stillWaiting === undefined)
      throw new Error("requestWrite wait predicate missing");
    expect(stillWaiting()).toBe(true);
    const second = Promise.resolve(
      updateHandler(sender(101), { activeTabId: "tab-b" }),
    );
    perWindowState.settleNext();
    await first;
    expect(stillWaiting()).toBe(false);
    // A delayed hint cannot claim the independent update either.
    requestWriteHandler(sender(101));
    expect(requestWrite).toHaveBeenCalledTimes(1);
    perWindowState.settleNext();
    await sibling;
    perWindowState.settleNext();
    await second;

    expect(
      windowB.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.perWindowStateChange,
      ),
    ).toEqual([]);

    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.perWindowStateChange,
      ),
    ).toEqual([]);

    // Once the last receipt arrives, main can publish changes again.
    perWindowState.emitChange("window-a");
    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.perWindowStateChange,
      ),
    ).toHaveLength(1);
    bridge.dispose();
  });

  it("never forwards a teardown clear to a live window, but still forwards updates", async () => {
    // `clear` wipes the durable snapshot on window teardown. A window that
    // dropped out of the registry snapshot while its BrowserWindow is still
    // alive (a reload / re-registration) would otherwise be handed the empty
    // snapshot and lose a live draft. The trailing `emitChange` is the novelty
    // guard: without it this would pass just as well against a bridge that
    // never subscribed to `change` at all.
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const perWindowState = new DeferredPerWindowState();
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState,
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    windowA.sentMessages.length = 0;

    perWindowState.clear("window-a");
    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.perWindowStateChange,
      ),
    ).toEqual([]);

    perWindowState.emitChange("window-a");
    expect(
      windowA.sentMessages.filter(
        (message) => message.channel === RunnerHostEvent.perWindowStateChange,
      ),
    ).toHaveLength(1);
    bridge.dispose();
  });
});

/**
 * `IpcPerWindowState` double whose `update` resolves only when the test says
 * so, letting two updates from one window genuinely overlap. It emits `change`
 * before resolving, mirroring the real store: the durable write lands, the
 * change is announced, then the acknowledgement returns.
 */
class DeferredPerWindowState extends PerWindowState {
  private readonly signals = new EventEmitter();
  private readonly pending: Array<{
    readonly settle: () => void;
    readonly fail: (error: Error) => void;
  }> = [];

  constructor() {
    super(null);
  }

  override update(
    windowId: string,
  ): Promise<PerWindowStateUpdateAcknowledgement> {
    return new Promise((resolve, reject) => {
      this.pending.push({
        settle: () => {
          this.emitChange(windowId);
          resolve({ capabilities: this.capabilities(), revision: 1 });
        },
        fail: reject,
      });
    });
  }

  settleNext(): void {
    const next = this.pending.shift();
    if (next === undefined) throw new Error("no update in flight");
    next.settle();
  }

  /** Fails the oldest in-flight durable write, as a rejected disk write does. */
  failNext(error: Error): void {
    const next = this.pending.shift();
    if (next === undefined) throw new Error("no update in flight");
    next.fail(error);
  }

  emitChange(windowId: string): void {
    this.announce(windowId, "update");
  }

  /**
   * Mirrors the real store, which announces a teardown wipe as
   * `origin: "clear"` - the one origin the IPC forwarder drops before it can
   * reach a renderer. Delegating to `emitChange` would make a clear look like
   * an ordinary update here, so a future test asserting "a clear is never
   * forwarded" would pass against a double that cannot express a clear.
   */
  override clear(windowId: string): void {
    this.announce(windowId, "clear");
  }

  private announce(
    windowId: string,
    origin: PerWindowStateChange["origin"],
  ): void {
    const change: PerWindowStateChange = {
      windowId,
      snapshot: createEmptyPerWindowSnapshot(),
      origin,
    };
    this.signals.emit("change", change);
  }

  override on(
    event: "change",
    listener: (change: PerWindowStateChange) => void,
  ): void {
    this.signals.on(event, listener);
  }

  override off(
    event: "change",
    listener: (change: PerWindowStateChange) => void,
  ): void {
    this.signals.off(event, listener);
  }
}

/**
 * Finds the sandbox artifact IPC handlers `registerSandboxArtifactIpc`
 * installed via `bridge.install()`, reusing the same real `RunnerIpcBridge`
 * and mocked `ipcMain` this whole suite already builds - no second set of
 * fixtures, so the sender-trust check in `handleInvoke` is the REAL one, not
 * a double that skips it.
 */
function sandboxArtifactHandlers(): {
  readonly register: InvokeHandler;
  readonly unregister: InvokeHandler;
  readonly respond: InvokeHandler;
} {
  const register = ipcMainState.handlers.get(
    RunnerHostInvoke.sandboxArtifactRegister,
  );
  const unregister = ipcMainState.handlers.get(
    RunnerHostInvoke.sandboxArtifactUnregister,
  );
  const respond = ipcMainState.handlers.get(
    RunnerHostInvoke.sandboxArtifactRespond,
  );
  if (
    register === undefined ||
    unregister === undefined ||
    respond === undefined
  ) {
    throw new Error("sandbox artifact IPC handlers missing");
  }
  return { register, unregister, respond };
}

function sandboxArtifactRequestIdSentTo(window: CapturingWindow): string {
  const sent = window.sentMessages.find(
    (m) => m.channel === RunnerHostEvent.sandboxArtifactRequest,
  );
  if (sent === undefined) {
    throw new Error("no sandboxArtifactRequest was sent to this window");
  }
  return (sent.payload as { readonly requestId: string }).requestId;
}

describe("RunnerIpcBridge: sandbox artifact IPC", () => {
  it("register/respond: a trusted sender registers a mount and its reply settles the pending fetch", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { register, respond } = sandboxArtifactHandlers();

    await Promise.resolve(register(sender(101), "mount1"));
    expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(true);

    const pending = bridge.sandboxArtifacts.fetch(
      new Request("traycer-sandbox://artifact-report--mount1/index.html"),
    );
    const requestId = sandboxArtifactRequestIdSentTo(windowA);

    await Promise.resolve(
      respond(sender(101), {
        requestId,
        kind: "bytes",
        bytes: new Uint8Array(10),
        offset: 0,
        totalBytes: 10,
        mediaType: "text/html",
        representationId: "a".repeat(64),
      }),
    );

    const response = await pending;
    expect(response.status).toBe(200);
    bridge.dispose();
  });

  it.each([
    ["a negative offset", { offset: -1 }],
    ["bytes that are not binary", { bytes: "not bytes" }],
    ["a total that is not an integer", { totalBytes: 1.5 }],
  ])(
    "respond: a continuation answered with no identity and %s settles the body at once, without waiting out the request timeout",
    async (_label, malformed) => {
      vi.useFakeTimers();
      try {
        const mod = await import("../register-runner-ipc");
        const registry = new FakeWindowRegistry();
        const windowA = buildWindow();
        registry.add("window-a", 101, windowA);
        const bridge = new mod.RunnerIpcBridge({
          host: new FakeHost(),
          hostController: new FakeHostController(),
          authnBaseUrl: "http://localhost:5005",
          authRedirectUri: null,
          tray: null,
          zoomController: undefined,
          authTokenStore: undefined,
          windowRegistry: registry,
          ownership: new EpicWindowOwnership(null),
          perWindowState: new PerWindowState(null),
          authSession: new DesktopAuthSession(),
          quitState: undefined,
        });
        bridge.install();
        const { register, respond } = sandboxArtifactHandlers();
        await Promise.resolve(register(sender(101), "mount1"));
        const spanBytes = 512 * 1024;
        const totalBytes = spanBytes + 100;
        // The continuation's request is awaited where it is sent, not by
        // draining timer ticks; the timeout clock stays held throughout.
        let continuationId: (requestId: string) => void = () => undefined;
        const continuationSent = new Promise<string>((resolve) => {
          continuationId = resolve;
        });
        const sendToWindow = windowA.webContents.send.bind(windowA.webContents);
        let requestsSent = 0;
        vi.spyOn(windowA.webContents, "send").mockImplementation(
          (channel, ...args) => {
            sendToWindow(channel, ...args);
            const [payload] = args;
            if (
              channel === RunnerHostEvent.sandboxArtifactRequest &&
              typeof payload === "object" &&
              payload !== null &&
              "requestId" in payload &&
              typeof payload.requestId === "string"
            ) {
              requestsSent += 1;
              if (requestsSent === 2) continuationId(payload.requestId);
            }
          },
        );

        const pending = bridge.sandboxArtifacts.fetch(
          new Request("traycer-sandbox://artifact-report--mount1/report.html"),
        );
        await Promise.resolve(
          respond(sender(101), {
            requestId: sandboxArtifactRequestIdSentTo(windowA),
            kind: "bytes",
            bytes: new Uint8Array(spanBytes),
            offset: 0,
            totalBytes,
            mediaType: "text/html",
            representationId: "a".repeat(64),
          }),
        );
        const response = await pending;
        expect(response.status).toBe(200);
        const reader = response.body?.getReader();
        if (reader === undefined) throw new Error("no body reader");
        await reader.read();
        const continuation = reader.read();
        const continuationRequestId = await continuationSent;

        await Promise.resolve(
          respond(sender(101), {
            requestId: continuationRequestId,
            kind: "bytes",
            bytes: new Uint8Array(100),
            offset: spanBytes,
            totalBytes,
            mediaType: "text/html",
            ...malformed,
          }),
        );

        // No timer was advanced: the owner's reply alone settled the span.
        await expect(continuation).rejects.toThrow(
          "Artifact stream unavailable",
        );
        bridge.dispose();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("unregister no-ops for a sender that does not own the mount, removes it for the owner", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { register, unregister } = sandboxArtifactHandlers();
    await Promise.resolve(register(sender(101), "mount1"));

    await Promise.resolve(unregister(sender(202), "mount1"));
    expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(true);

    await Promise.resolve(unregister(sender(101), "mount1"));
    expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(false);
    bridge.dispose();
  });

  it("respond: a reply attributed to the wrong window is dropped; the owning window's reply settles the fetch", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { register, respond } = sandboxArtifactHandlers();
    await Promise.resolve(register(sender(101), "mount1"));

    const pending = bridge.sandboxArtifacts.fetch(
      new Request("traycer-sandbox://artifact-report--mount1/index.html"),
    );
    const requestId = sandboxArtifactRequestIdSentTo(windowA);

    // A registered window still cannot answer another window's request.
    registry.add("window-b", 202, buildWindow());
    await Promise.resolve(
      respond(sender(202), {
        requestId,
        kind: "bytes",
        bytes: new Uint8Array(999),
        offset: 0,
        totalBytes: 999,
        mediaType: "text/html",
        representationId: "a".repeat(64),
      }),
    );

    await Promise.resolve(
      respond(sender(101), {
        requestId,
        kind: "bytes",
        bytes: new Uint8Array(10),
        offset: 0,
        totalBytes: 10,
        mediaType: "text/html",
        representationId: "a".repeat(64),
      }),
    );

    const response = await pending;
    expect(response.status).toBe(200);
    // Proves the wrong-window reply (totalBytes 999) never took effect.
    expect(response.headers.get("Content-Length")).toBe("10");
    bridge.dispose();
  });

  it("respond: a malformed payload is ignored rather than thrown", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { respond } = sandboxArtifactHandlers();

    await expect(
      Promise.resolve(respond(sender(101), { nonsense: true })),
    ).resolves.toBeUndefined();
    bridge.dispose();
  });

  it("refuses a reply from an untrusted (subframe) sender", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { register, respond } = sandboxArtifactHandlers();

    const subframeEvent = {
      sender: { id: 101 },
      // A non-null frame parent means the call came from a subframe, never
      // the top frame `isTrustedIpcSender` requires.
      senderFrame: { parent: {} },
    };
    const runnerHostFault = { code: null, name: "IpcSenderNotTrustedError" };
    await expect(register(subframeEvent, "mount1")).resolves.toEqual({
      runnerHostFault,
      displayMessage: `IPC sender not trusted for channel ${RunnerHostInvoke.sandboxArtifactRegister}`,
    });
    await expect(respond(subframeEvent, { requestId: "x" })).resolves.toEqual({
      runnerHostFault,
      displayMessage: `IPC sender not trusted for channel ${RunnerHostInvoke.sandboxArtifactRespond}`,
    });
    bridge.dispose();
  });

  it("markRendererUnavailable fails that window's pending sandbox artifact request", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { register } = sandboxArtifactHandlers();
    await Promise.resolve(register(sender(101), "mount1"));

    const pending = bridge.sandboxArtifacts.fetch(
      new Request("traycer-sandbox://artifact-report--mount1/index.html"),
    );

    bridge.markRendererUnavailable("window-a");

    const response = await pending;
    expect(response.status).toBe(503);
    bridge.dispose();
  });

  it("closing a window prunes its sandbox artifact mounts and fails its pending request, leaving another window's untouched", async () => {
    const mod = await import("../register-runner-ipc");
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    const bridge = new mod.RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "http://localhost:5005",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession: new DesktopAuthSession(),
      quitState: undefined,
    });
    bridge.install();
    const { register } = sandboxArtifactHandlers();
    await Promise.resolve(register(sender(101), "mounta"));
    await Promise.resolve(register(sender(202), "mountb"));

    const pendingA = bridge.sandboxArtifacts.fetch(
      new Request("traycer-sandbox://artifact-report--mounta/index.html"),
    );

    // The real registry-change wiring (`windows-ipc.ts`), not a direct call -
    // this is what proves `pruneClosedWindowState` is actually reached when a
    // window closes, not only that the method does the right thing in
    // isolation.
    await registry.closeById("window-a");

    const response = await pendingA;
    expect(response.status).toBe(503);
    expect(bridge.sandboxArtifacts.ownsMount("mountb", "window-b")).toBe(true);
    bridge.dispose();
  });

  /**
   * The artifact-only-window lifecycle: on the FIRST mount registration for a
   * window, `registerSandboxArtifactIpc` attaches `render-process-gone` /
   * `did-start-navigation` / `destroyed` listeners directly to that window's
   * `event.sender` (a real `WebContents` is an `EventEmitter`), because an
   * artifact-only window may hold no browser session and so has no other
   * lifecycle observer that would otherwise clean up its mounts. These tests
   * drive that `EventEmitter` directly - no browser-sessions machinery
   * involved - matching "artifact-only window, no browser sessions".
   */
  describe("direct window-lifecycle observation (artifact-only window)", () => {
    async function setUp() {
      const mod = await import("../register-runner-ipc");
      const registry = new FakeWindowRegistry();
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      const bridge = new mod.RunnerIpcBridge({
        host: new FakeHost(),
        hostController: new FakeHostController(),
        authnBaseUrl: "http://localhost:5005",
        authRedirectUri: null,
        tray: null,
        zoomController: undefined,
        authTokenStore: undefined,
        windowRegistry: registry,
        ownership: new EpicWindowOwnership(null),
        perWindowState: new PerWindowState(null),
        authSession: new DesktopAuthSession(),
        quitState: undefined,
      });
      bridge.install();
      const { register } = sandboxArtifactHandlers();
      const event = sender(101);
      await Promise.resolve(register(event, "mount1"));
      return { bridge, registry, windowA, event };
    }

    it("a crashed renderer (render-process-gone) drops its pending request", async () => {
      const { bridge, event } = await setUp();
      const pending = bridge.sandboxArtifacts.fetch(
        new Request("traycer-sandbox://artifact-report--mount1/index.html"),
      );
      event.sender.emit("render-process-gone");
      const response = await pending;
      expect(response.status).toBe(503);
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        false,
      );
      bridge.dispose();
    });

    it("a real top-level navigation (did-start-navigation, not in-place) drops the pending request", async () => {
      const { bridge, event } = await setUp();
      const pending = bridge.sandboxArtifacts.fetch(
        new Request("traycer-sandbox://artifact-report--mount1/index.html"),
      );
      // (_event, url, isInPlace, isMainFrame)
      event.sender.emit(
        "did-start-navigation",
        {},
        "https://example.com/",
        false,
        true,
      );
      const response = await pending;
      expect(response.status).toBe(503);
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        false,
      );
      bridge.dispose();
    });

    it("ignores a subframe navigation - the mount and pending request survive", async () => {
      const { bridge, windowA, event } = await setUp();
      const pending = bridge.sandboxArtifacts.fetch(
        new Request("traycer-sandbox://artifact-report--mount1/index.html"),
      );
      event.sender.emit(
        "did-start-navigation",
        {},
        "https://example.com/",
        false,
        false, // isMainFrame: false
      );
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        true,
      );
      const requestId = sandboxArtifactRequestIdSentTo(windowA);
      await Promise.resolve(
        bridge.sandboxArtifacts.respond(
          {
            requestId,
            kind: "bytes",
            bytes: new Uint8Array(10),
            offset: 0,
            totalBytes: 10,
            mediaType: "text/html",
            representationId: "a".repeat(64),
          },
          "window-a",
        ),
      );
      const response = await pending;
      expect(response.status).toBe(200);
      bridge.dispose();
    });

    it("ignores an in-page (same-document) navigation - the mount and pending request survive", async () => {
      const { bridge, windowA, event } = await setUp();
      const pending = bridge.sandboxArtifacts.fetch(
        new Request("traycer-sandbox://artifact-report--mount1/index.html"),
      );
      event.sender.emit(
        "did-start-navigation",
        {},
        "https://example.com/#anchor",
        true, // isInPlace: true
        true,
      );
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        true,
      );
      const requestId = sandboxArtifactRequestIdSentTo(windowA);
      await Promise.resolve(
        bridge.sandboxArtifacts.respond(
          {
            requestId,
            kind: "bytes",
            bytes: new Uint8Array(10),
            offset: 0,
            totalBytes: 10,
            mediaType: "text/html",
            representationId: "a".repeat(64),
          },
          "window-a",
        ),
      );
      const response = await pending;
      expect(response.status).toBe(200);
      bridge.dispose();
    });

    it("destroyed drops the pending request and detaches the listeners", async () => {
      const { bridge, event } = await setUp();
      const pending = bridge.sandboxArtifacts.fetch(
        new Request("traycer-sandbox://artifact-report--mount1/index.html"),
      );
      event.sender.emit("destroyed");
      const response = await pending;
      expect(response.status).toBe(503);
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        false,
      );

      // The listeners were removed on "destroyed" - a later crash emit on
      // the SAME sender must not reach a mount re-registered after it, since
      // nothing is listening on it any more.
      bridge.sandboxArtifacts.register("mount1", "window-a");
      event.sender.emit("render-process-gone");
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        true,
      );
      bridge.dispose();
    });

    it("bridge.dispose() detaches the listeners - a later crash emit does not reach a mount registered after dispose", async () => {
      const { bridge, event } = await setUp();
      bridge.dispose();

      // Started fresh after dispose, as `registerSandboxArtifactIpc`'s own
      // teardown left it: the same `SandboxArtifactServer` is reused here
      // only to prove the OLD listeners are gone, not to exercise a second
      // `install()`.
      bridge.sandboxArtifacts.register("mount1", "window-a");
      event.sender.emit("render-process-gone");
      expect(bridge.sandboxArtifacts.ownsMount("mount1", "window-a")).toBe(
        true,
      );
    });
  });
});

/** An installed bridge with nobody signed in, for the confirm credential. */
async function installStepUpBridge() {
  const mod = await import("../register-runner-ipc");
  const bridge = new mod.RunnerIpcBridge({
    host: new FakeHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore: undefined,
    window: buildWindow(),
  });
  bridge.install();
  onTestFinished(() => bridge.dispose());
  return {
    signIn: async (userId: string, bearer: string): Promise<void> => {
      bridge.authSession.setVerified(
        {
          status: "signed-in",
          token: bearer,
          profile: {
            userId,
            userName: userId,
            email: `${userId}@example.com`,
          },
          credentialVersion: 0,
        },
        bridge.authSession.beginSet(),
      );
    },
    signOut: (): void =>
      bridge.authSession.set({
        status: "signed-out",
        token: null,
        profile: null,
        credentialVersion: 0,
      }),
    invokeFrom: async (
      windowId: number,
      channel: string,
      ...args: unknown[]
    ): Promise<unknown> => {
      const handler = ipcMainState.handlers.get(channel);
      if (handler === undefined) throw new Error(`${channel} handler missing`);
      return handler(sender(windowId), ...args);
    },
  };
}

describeStepUpSpendContract({
  name: "desktop main process",
  createShell: async (): Promise<StepUpShell> => {
    const { signIn } = await installStepUpBridge();
    return { ...buildAuthBridge(), signIn };
  },
  logged: () => recordedMainLoggerCalls.entries,
});

describe("desktop step-up credential between windows and against a page", () => {
  const ADDRESS = "private-address@example.com";
  const EMAIL: StepUpPurpose = {
    kind: "email-change",
    email: "a@example.com",
  };
  const SESSIONS = PURPOSES["session-sign-out"];
  const CHANGE = { email: "a@example.com", code: "654321" };
  const HELD = unsignedJwt({ id: "ada" });

  /** Signed in, with authn accepting everything; `sent` is what reached it. */
  async function signedIn() {
    const sent: Array<{
      readonly path: string;
      readonly authorization: string | null;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        const path = new URL(url).pathname;
        sent.push({
          path,
          authorization: new Headers(init?.headers).get("Authorization"),
        });
        return Promise.resolve(
          path.endsWith("/step-up/verify")
            ? jsonResponse(200, {
                access_token: HELD,
                token_type: "Bearer",
                expires_in: 900,
              })
            : jsonResponse(200, {}),
        );
      }),
    );
    const bridge = await installStepUpBridge();
    await bridge.signIn("ada", "ada-bearer");
    const confirmFrom = (windowId: number, purpose: StepUpPurpose) =>
      bridge.invokeFrom(
        windowId,
        RunnerHostInvoke.requestStepUpChallenge,
        "ada-bearer",
        purpose,
      );
    const codeFrom = (windowId: number) =>
      bridge.invokeFrom(
        windowId,
        RunnerHostInvoke.verifyStepUpChallenge,
        "ada-bearer",
        "123456",
      );
    const signOutFrom = (windowId: number) =>
      bridge.invokeFrom(
        windowId,
        RunnerHostInvoke.revokeUserSession,
        "ada-bearer",
        "family-1",
        true,
      );
    const changeFrom = (windowId: number, email: string) =>
      bridge.invokeFrom(
        windowId,
        RunnerHostInvoke.updateUserEmail,
        "ada-bearer",
        { ...CHANGE, email },
        true,
      );
    return {
      ...bridge,
      sent,
      confirmFrom,
      codeFrom,
      signOutFrom,
      changeFrom,
    };
  }

  it("takes a code only from the window whose confirm is the newest", async () => {
    const page = await signedIn();
    await page.confirmFrom(1, SESSIONS);
    await page.confirmFrom(2, EMAIL);
    page.sent.length = 0;

    await expect(page.codeFrom(1)).resolves.toEqual({ kind: "invalid" });
    expect(page.sent).toEqual([]);

    await expect(page.codeFrom(2)).resolves.toMatchObject({ kind: "ok" });
    page.sent.length = 0;
    await page.signOutFrom(2);
    await page.changeFrom(2, "b@example.com");
    await page.changeFrom(2, "a@example.com");

    expect(page.sent.map((request) => request.authorization)).toEqual([
      "Bearer ada-bearer",
      "Bearer ada-bearer",
      `Bearer ${HELD}`,
    ]);
  });

  it("drops a confirm that waits for its code when the person signs out", async () => {
    const page = await signedIn();
    await page.confirmFrom(1, SESSIONS);

    page.signOut();
    await page.signIn("ada", "ada-bearer-2");
    page.sent.length = 0;

    await expect(page.codeFrom(1)).resolves.toEqual({ kind: "invalid" });
    await page.signOutFrom(1);
    expect(page.sent.map((request) => request.authorization)).toEqual([
      "Bearer ada-bearer",
    ]);
  });

  it("keeps a confirm that waits for its code when the sign-in is renewed", async () => {
    const page = await signedIn();
    await page.confirmFrom(1, SESSIONS);

    await page.signIn("ada", "ada-bearer-2");

    await expect(page.codeFrom(1)).resolves.toMatchObject({ kind: "ok" });
  });

  it("lets no window spend another's email confirm on anything else", async () => {
    const page = await signedIn();
    await page.confirmFrom(1, EMAIL);
    await page.codeFrom(1);
    page.sent.length = 0;

    await page.signOutFrom(2);
    await page.changeFrom(2, "b@example.com");

    expect(page.sent.map((request) => request.authorization)).toEqual([
      "Bearer ada-bearer",
      "Bearer ada-bearer",
    ]);
  });

  it("lets no window spend another's session confirm on an email change", async () => {
    const page = await signedIn();
    await page.confirmFrom(2, SESSIONS);
    await page.codeFrom(2);
    page.sent.length = 0;

    await page.changeFrom(1, "a@example.com");

    expect(page.sent.map((request) => request.authorization)).toEqual([
      "Bearer ada-bearer",
    ]);
  });

  it.each([
    { label: "no purpose", purpose: [] },
    { label: "an unknown kind", purpose: [{ kind: "delete-account" }] },
    {
      label: "an email change with no address",
      purpose: [{ kind: "email-change" }],
    },
    { label: "a null purpose", purpose: [null] },
  ])(
    "refuses a confirm with $label before any request",
    async ({ purpose }) => {
      const page = await signedIn();

      await expect(
        page.invokeFrom(
          1,
          RunnerHostInvoke.requestStepUpChallenge,
          "ada-bearer",
          ...purpose,
        ),
      ).resolves.toMatchObject(INVOKE_FAILURE);

      expect(page.sent).toEqual([]);
    },
  );

  it.each([
    {
      label: "an email change whose code is not text",
      channel: RunnerHostInvoke.updateUserEmail,
      args: [{ email: ADDRESS, code: ["918273"] }, true],
    },
    {
      label: "a purpose of an unknown kind that holds an address",
      channel: RunnerHostInvoke.requestStepUpChallenge,
      args: [{ kind: "email", email: ADDRESS }],
    },
    {
      label: "a purpose whose address is not text",
      channel: RunnerHostInvoke.requestStepUpChallenge,
      args: [{ kind: "email-change", email: [ADDRESS] }],
    },
  ])(
    "refuses $label without repeating it to the page or the log",
    async ({ channel, args }) => {
      const page = await signedIn();

      const answer = await page.invokeFrom(1, channel, "ada-bearer", ...args);

      expect(answer).toMatchObject(INVOKE_FAILURE);
      expect(recordedMainLoggerCalls.entries.length).toBeGreaterThan(0);
      for (const secret of [ADDRESS, "918273"]) {
        expect(valueContainsText(answer, secret)).toBe(false);
        expect(valueContainsText(recordedMainLoggerCalls.entries, secret)).toBe(
          false,
        );
      }
      expect(page.sent).toEqual([]);
    },
  );

  it.each([
    {
      // As a browser tile and a webview guest are: no window registers them.
      label: "another web contents",
      foreign: () => sender(2),
    },
    {
      label: "a frame inside the app's page",
      foreign: () => ({ ...sender(1), senderFrame: { parent: {} } }),
    },
    {
      label: "a sender with no frame",
      foreign: () => ({ ...sender(1), senderFrame: null }),
    },
  ])(
    "refuses $label on every channel of the confirm credential",
    async ({ foreign }) => {
      const sent: Array<string | null> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>((input, init) => {
          sent.push(new Headers(init?.headers).get("Authorization"));
          return Promise.resolve(
            input.toString().endsWith("/step-up/verify")
              ? jsonResponse(200, {
                  access_token: HELD,
                  token_type: "Bearer",
                  expires_in: 900,
                })
              : jsonResponse(200, {}),
          );
        }),
      );
      // Unlike the one-window registry, this one knows only the app's window.
      const windows = new FakeWindowRegistry();
      windows.add("app", 1, buildWindow());
      const mod = await import("../register-runner-ipc");
      const bridge = createMultiWindowBridge(mod.RunnerIpcBridge, windows);
      bridge.install();
      onTestFinished(() => bridge.dispose());
      bridge.authSession.setVerified(
        {
          status: "signed-in",
          token: "ada-bearer",
          profile: {
            userId: "ada",
            userName: "Ada",
            email: "ada@example.com",
          },
          credentialVersion: 0,
        },
        bridge.authSession.beginSet(),
      );
      const invoke = async (
        event: unknown,
        channel: string,
        ...args: unknown[]
      ): Promise<unknown> => {
        const handler = ipcMainState.handlers.get(channel);
        if (handler === undefined)
          throw new Error(`${channel} handler missing`);
        return handler(event, "ada-bearer", ...args);
      };
      const app = (channel: string, ...args: unknown[]) =>
        invoke(sender(1), channel, ...args);
      const expectEveryChannelRefused = async (): Promise<void> => {
        const calls: ReadonlyArray<readonly [string, readonly unknown[]]> = [
          [RunnerHostInvoke.requestStepUpChallenge, [EMAIL]],
          [RunnerHostInvoke.verifyStepUpChallenge, ["123456"]],
          [RunnerHostInvoke.revokeUserSession, ["family-1", true]],
          [RunnerHostInvoke.revokeAllSessions, []],
          [RunnerHostInvoke.updateUserEmail, [CHANGE, true]],
        ];
        for (const [channel, args] of calls) {
          await expect(invoke(foreign(), channel, ...args)).resolves.toEqual({
            runnerHostFault: { code: null, name: "IpcSenderNotTrustedError" },
            displayMessage: `IPC sender not trusted for channel ${channel}`,
          });
        }
      };

      await expectEveryChannelRefused();
      await expect(
        app(RunnerHostInvoke.verifyStepUpChallenge, "123456"),
      ).resolves.toEqual({ kind: "invalid" });
      expect(sent).toEqual([]);

      await app(RunnerHostInvoke.requestStepUpChallenge, SESSIONS);
      sent.length = 0;
      await expectEveryChannelRefused();
      expect(sent).toEqual([]);
      await expect(
        app(RunnerHostInvoke.verifyStepUpChallenge, "123456"),
      ).resolves.toMatchObject({ kind: "ok" });
      await app(RunnerHostInvoke.revokeUserSession, "family-1", true);
      expect(sent).toEqual(["Bearer ada-bearer", `Bearer ${HELD}`]);
    },
  );
});
