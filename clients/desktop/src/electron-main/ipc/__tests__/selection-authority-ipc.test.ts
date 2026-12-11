import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_INITIAL_BACKOFF_MS } from "@traycer-clients/shared/host-transport/transport-config";
import {
  FakeNativeWebSocket,
  openAckFrame,
  sentFramesOfKind,
  sentTokens,
  settle,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  parseRevisionedSelectionChange,
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostLeaseSnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
  SelectionAuthorityChannels,
} from "../../../ipc-contracts/ipc-channels";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import type {
  IpcHostController,
  IpcAuthTokenStore,
  IpcManagedWindow,
  IpcWindowRecord,
  IpcWindowRegistry,
} from "../runner-ipc-bridge";
import type {
  ActivateInstalledOk,
  ApplyStagedOk,
  ApplyStagedTrigger,
  ConvergeReadyOk,
  ConvergeReadyVersionPolicy,
  HostControllerStatus,
  LifecycleAdmissionBlock,
  LocalHostMutationIntent,
  InstallVersionOk,
  MutationOutcome,
  MutationProgress,
  RemoveTraycerOk,
  ServiceDefinitionRefreshOk,
  ServiceRegistrationOk,
  UninstallOk,
} from "../../host/host-controller-types";
import {
  credentialAccountHash,
  type CredentialAccountRetirement,
} from "@traycer/protocol/config/credentials-wal";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
  type BearerSigningKey,
} from "../../auth/__tests__/jws-fixture";
import {
  buildStoredCredentials,
  FakeAuthTokenStore,
} from "./fake-auth-token-store";
import type { DesktopAuthSessionSnapshot } from "../../../ipc-contracts/window-types";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import { PerWindowState } from "../../windows/per-window-state";
import { initRemotePartitionStore } from "../../browser-view/remote-network/remote-partition-store";
import type { WindowSummary } from "../../../ipc-contracts/window-types";

/**
 * Main-process binding tests for the selection authority (P1.1). Harness
 * style copied from `runner-ipc.test.ts`: a plain-JS `ipcMain` double behind
 * the `electron` mock, `ipcMainState`, `sender()`, `FakeWindowRegistry`,
 * `FakeHost`, `FakeHostController`, `buildWindow()`.
 *
 * `fetchRegisteredHostsViaHttp` is hard-wired into `registerSelectionAuthorityIpc`
 * (main composes `DesktopHostFleetSource` with the real HTTP fetcher, not an
 * injected one) so fleet membership is driven here by mocking that module -
 * the only seam available without touching production wiring.
 */

const fetchRegisteredHostsMock = vi.hoisted(() => vi.fn());
const legacyInventoryCallback = vi.hoisted(() => ({
  run: null as ((openedAtGeneration: number) => void) | null,
  generation: null as number | null,
}));
vi.mock(
  "@traycer-clients/shared/host-client/remote-fetcher",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/remote-fetcher")
    >()),
    fetchRegisteredHostsViaHttp: fetchRegisteredHostsMock,
    fetchRegisteredHostsUnpinned: fetchRegisteredHostsMock,
  }),
);
vi.mock(
  "../../selection/local-host-inventory-subscription",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../selection/local-host-inventory-subscription")
      >();
    return {
      ...actual,
      startLocalHostInventorySubscription: (
        deps: Parameters<typeof actual.startLocalHostInventorySubscription>[0],
      ) => {
        legacyInventoryCallback.run = deps.onLegacySnapshot;
        legacyInventoryCallback.generation = deps.identity().generation;
        return actual.startLocalHostInventorySubscription(deps);
      },
    };
  },
);
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const preferredHostPath = vi.hoisted(() => ({
  override: null as string | null,
}));
vi.mock("../../selection/preferred-host-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../selection/preferred-host-store")
    >();
  return {
    ...actual,
    resolvePreferredHostFilePath: () =>
      preferredHostPath.override ?? actual.resolvePreferredHostFilePath(),
  };
});

const featureSettings = vi.hoisted(() => ({ agentRoles: false }));
vi.mock("@traycer/protocol/config/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@traycer/protocol/config/store")>()),
  readFeatureSettings: vi.fn(async () => ({
    agentRoles: featureSettings.agentRoles,
  })),
  setAgentRolesEnabled: vi.fn(async (enabled: boolean) => {
    featureSettings.agentRoles = enabled;
  }),
}));

type InvokeHandler = (
  event: unknown,
  ...args: unknown[]
) => unknown | Promise<unknown>;

type SyncHandler = (
  event: { returnValue: unknown },
  ...args: unknown[]
) => void;

const ipcMainState = {
  handlers: new Map<string, InvokeHandler>(),
  syncListeners: new Map<string, Set<SyncHandler>>(),
};

type AppEventListener = (event: unknown, contents: { id: number }) => void;

/**
 * B1: the `render-process-gone` subscription lives on `app`, not `ipcMain`.
 * Captured here (unlike the inert double in `runner-ipc.test.ts`) so this
 * suite can fire the handler and assert `app.off` on teardown.
 */
const appState = {
  listeners: new Map<string, Set<AppEventListener>>(),
};

function fireRenderProcessGone(webContentsId: number): void {
  const listeners = appState.listeners.get("render-process-gone");
  if (listeners === undefined || listeners.size === 0) {
    throw new Error("no render-process-gone listener registered");
  }
  for (const listener of listeners) {
    listener(undefined, { id: webContentsId });
  }
}

interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

interface CapturingWindow extends IpcManagedWindow {
  readonly sentMessages: SentMessage[];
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
    on: (event: string, listener: AppEventListener): void => {
      let set = appState.listeners.get(event);
      if (set === undefined) {
        set = new Set();
        appState.listeners.set(event, set);
      }
      set.add(listener);
    },
    off: (event: string, listener: AppEventListener): void => {
      appState.listeners.get(event)?.delete(listener);
    },
  },
  safeStorage: {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (_value: string): Buffer => Buffer.from("", "utf8"),
    decryptString: (_buf: Buffer): string => "",
  },
  shell: { openExternal: vi.fn(() => Promise.resolve()) },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
  },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  Notification: { isSupported: (): boolean => false },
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
}));

const electronLogWarnMock = vi.hoisted(() => vi.fn());
vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: electronLogWarnMock,
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

class FakeHost {
  private snapshot: DesktopPublishedHostSnapshot | null = null;
  pidMetadataFile = "/tmp/fake-traycer-host-selection/pid.json";
  identityEnrollmentFile =
    "/tmp/fake-traycer-host-selection/identity/enrollment.json";
  isDisposed = false;
  private readonly listeners = new Set<
    (snapshot: DesktopPublishedHostSnapshot | null) => void
  >();

  setSnapshot(snapshot: DesktopPublishedHostSnapshot | null): void {
    this.snapshot = snapshot;
  }

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return this.snapshot;
  }
  on(
    _event: "change",
    listener: (snapshot: DesktopPublishedHostSnapshot | null) => void,
  ): void {
    this.listeners.add(listener);
  }
  off(
    _event: "change",
    listener: (snapshot: DesktopPublishedHostSnapshot | null) => void,
  ): void {
    this.listeners.delete(listener);
  }
  noteEndpointAnswered(): void {}
  notifyRespawning(): void {}
  async reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null> {
    return this.snapshot;
  }
  ensureWatcherInstalled(): void {}
  async getRecentLogTail(_maxLines: number): Promise<string | null> {
    return null;
  }
}

function buildControllerStatus(): HostControllerStatus {
  return {
    download: null,
    mutation: null,
    installedVersion: "1.0.0",
    latestVersion: "1.0.0",
    stagedVersion: null,
    installedRuntimeVersion: "1.0.0",
    runningRuntimeVersion: "1.0.0",
    updateReady: false,
    activation: "activated",
    reachable: true,
    localAttempt: null,
    removedByUser: false,
    lastEnsureFailure: null,
    updateDeferral: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
  };
}

class FakeHostController implements IpcHostController {
  readonly lifecycleAdmissionBlock: LifecycleAdmissionBlock | null = null;
  async getStatus(): Promise<HostControllerStatus> {
    return buildControllerStatus();
  }
  async convergeReady(
    _force: boolean,
    _intent: LocalHostMutationIntent,
    _versionPolicy: ConvergeReadyVersionPolicy,
  ): Promise<MutationOutcome<ConvergeReadyOk>> {
    return { kind: "ok", value: { running: true, version: "1.0.0" } };
  }
  async stageLatest(): Promise<void> {}
  async applyStaged(
    _trigger: ApplyStagedTrigger,
    _force: boolean,
  ): Promise<MutationOutcome<ApplyStagedOk>> {
    return {
      kind: "ok",
      value: { appliedVersion: "1.0.0", runningActivated: true, applied: true },
    };
  }
  async activateInstalled(
    _force: boolean,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    return { kind: "ok", value: { activated: true } };
  }
  async installVersion(
    pin: string,
    _force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>> {
    return {
      kind: "ok",
      value: { installedVersion: pin, runningActivated: true },
    };
  }
  async installVersionFromSettingsFallback(
    pin: string,
    _force: boolean,
  ): Promise<MutationOutcome<InstallVersionOk>> {
    return {
      kind: "ok",
      value: { installedVersion: pin, runningActivated: true },
    };
  }
  async registerService(): Promise<MutationOutcome<ServiceRegistrationOk>> {
    return { kind: "ok", value: { registered: true } };
  }
  async deregisterService(): Promise<MutationOutcome<ServiceRegistrationOk>> {
    return { kind: "ok", value: { registered: false } };
  }
  async respawn(): Promise<MutationOutcome<ActivateInstalledOk>> {
    return { kind: "ok", value: { activated: true } };
  }
  async recoverIfDown(): Promise<
    MutationOutcome<ActivateInstalledOk> | { readonly kind: "suppressed" }
  > {
    return { kind: "suppressed" };
  }
  async freePortAndRestart(
    _pid: number | null,
    _port: number | null,
  ): Promise<MutationOutcome<ActivateInstalledOk>> {
    return { kind: "ok", value: { activated: true } };
  }
  async uninstallHost(_all: boolean): Promise<MutationOutcome<UninstallOk>> {
    return {
      kind: "ok",
      value: {
        removedInstallDir: true,
        deregisteredService: true,
        serviceRegistrationRetained: null,
        serviceWarning: null,
      },
    };
  }
  async removeTraycer(): Promise<MutationOutcome<RemoveTraycerOk>> {
    return {
      kind: "ok",
      value: {
        removedHost: true,
        deregisteredService: true,
        serviceRegistrationRetained: null,
        serviceWarning: null,
        removedLoginItem: false,
      },
    };
  }
  isPendingRevisionRefreshQuarantined(): boolean {
    return false;
  }
  async refreshServiceDefinition(): Promise<
    MutationOutcome<ServiceDefinitionRefreshOk>
  > {
    return { kind: "ok", value: { result: "current", appliesAt: null } };
  }
  onMutationProgress(
    _listener: (progress: MutationProgress) => void,
  ): () => void {
    return () => undefined;
  }
}

function buildWindow(): CapturingWindow {
  let destroyed = false;
  const messages: SentMessage[] = [];
  return {
    sentMessages: messages,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    isVisible: () => true,
    show: () => undefined,
    focus: () => undefined,
    webContents: {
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

  add(windowId: string, webContentsId: number, window: IpcManagedWindow): void {
    this.recordsByWindowId.set(windowId, { windowId, webContentsId, window });
    this.windowIdByWebContentsId.set(webContentsId, windowId);
    this.mruWindowId = windowId;
    this.emitChange();
  }

  remove(windowId: string): void {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) return;
    this.recordsByWindowId.delete(windowId);
    this.windowIdByWebContentsId.delete(record.webContentsId);
    if (this.mruWindowId === windowId) {
      this.mruWindowId = this.records().at(-1)?.windowId ?? null;
    }
    this.emitChange();
  }

  create(_options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void) | null;
  }): Promise<string> {
    return Promise.reject(new Error("not used by this suite"));
  }
  closeById(windowId: string): Promise<void> {
    this.remove(windowId);
    return Promise.resolve();
  }
  forceCloseById(windowId: string): Promise<void> {
    this.remove(windowId);
    return Promise.resolve();
  }
  focusMru(): boolean {
    return this.mruWindowId !== null;
  }
  focusById(_windowId: string): boolean {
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
  on(_event: "change", listener: () => void): void {
    this.listeners.add(listener);
  }
  off(_event: "change", listener: () => void): void {
    this.listeners.delete(listener);
  }
  private emitChange(): void {
    for (const listener of this.listeners) listener();
  }
}

function sender(webContentsId: number): {
  readonly sender: { readonly id: number };
  readonly senderFrame: { readonly parent: null };
} {
  return {
    sender: { id: webContentsId },
    senderFrame: { parent: null },
  };
}

function invokeSyncWithSender(channel: string, webContentsId: number): unknown {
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
  for (const listener of listeners) listener(event);
  return event.returnValue;
}

function buildHostListItem(hostId: string): HostListItem {
  return {
    hostId,
    displayName: null,
    platform: null,
    kind: "personal",
    publicKey: "pub-key",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
    updatePolicy: "manual",
  };
}

/**
 * Install a signed-in session the way PRODUCTION does.
 *
 * `set` alone leaves `verified: false` - main marks a bearer verified only
 * after checking it against JWKS (`auth-ipc`'s `authSessionSet` calls
 * `beginSet` then `setVerified`). These fixtures used the bare `set`, so each
 * described a session main does not vouch for. That was invisible until a
 * consumer started reading the flag: `DesktopHostFleetSource` now declines its
 * cloud registry read on exactly `verified`, and every bridge built here goes
 * through that source.
 *
 * Same helper, same reason, as the one in
 * `selection/__tests__/desktop-selection-ports.test.ts` - the fixture pattern
 * is shared, so the correction has to be.
 */
function setVerifiedSession(
  session: DesktopAuthSession,
  snapshot: DesktopAuthSessionSnapshot,
): void {
  session.setVerified(snapshot, session.beginSet());
}

function signedInSnapshot(userId: string, token: string) {
  return {
    status: "signed-in" as const,
    token,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    credentialVersion: 0,
  };
}

/** Flushes both microtasks and the real fs/HTTP-shaped I/O awaits fleet reads go through. */
function flushIo(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

/**
 * The registry-fetch count once the module's OWN seed refresh has actually
 * reached the fetcher.
 *
 * `flushIo()` is a fixed 10ms sleep, and the seed's path to the fetcher runs a
 * real `readLastKnownLocalHostId` fs read first. On a loaded runner that does
 * not finish inside 10ms, so a baseline taken after `flushIo()` read ZERO and
 * the seed's late call then landed inside the window under test - the delta
 * came out one too high and the suite failed in CI while passing everywhere
 * else. Waiting on the observable rather than on a clock is what makes the
 * baseline mean "the seed is done".
 *
 * Deliberately asserts the seed HAPPENED: if registration ever stops seeding,
 * this times out loudly instead of silently handing back a zero that makes the
 * delta assertions look satisfied.
 */
async function settledSeedFetchCount(): Promise<number> {
  await vi.waitFor(() => {
    expect(fetchRegisteredHostsMock.mock.calls.length).toBeGreaterThan(0);
  });
  return fetchRegisteredHostsMock.mock.calls.length;
}

interface Snapshot {
  readonly contractVersion: number;
  readonly revision: number;
  readonly preferredHostId: string | null;
  readonly targetHostId: string | null;
  readonly effectiveHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
}

type AttachResult =
  | {
      readonly ok: true;
      readonly incarnationId: string;
      readonly snapshot: Snapshot;
    }
  | {
      readonly ok: false;
      readonly kind: string;
      readonly [key: string]: unknown;
    };

function isOkAttach(
  result: unknown,
): result is { ok: true; incarnationId: string; snapshot: Snapshot } {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { ok: unknown }).ok === true
  );
}

async function attachOk(
  handler: InvokeHandler,
  webContentsId: number,
  attachSeq: unknown,
  liveSessions: readonly unknown[],
): Promise<{ incarnationId: string; snapshot: Snapshot }> {
  const result = await handler(sender(webContentsId), {
    attachSeq,
    callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    liveSessions,
  });
  if (!isOkAttach(result)) {
    throw new Error(`expected ok attach, got ${JSON.stringify(result)}`);
  }
  return result;
}

beforeEach(() => {
  ipcMainState.handlers.clear();
  ipcMainState.syncListeners.clear();
  appState.listeners.clear();
  legacyInventoryCallback.run = null;
  legacyInventoryCallback.generation = null;
  sentMessages.length = 0;
  fetchRegisteredHostsMock.mockReset();
  fetchRegisteredHostsMock.mockResolvedValue({ kind: "network-error" });
  featureSettings.agentRoles = false;
});

afterEach(() => {
  vi.clearAllMocks();
});

let runnerIpcModule: typeof import("../register-runner-ipc") | null = null;

beforeAll(async () => {
  runnerIpcModule = await import("../register-runner-ipc");
}, 30_000);

function buildBridge(options: {
  readonly signedIn?: { readonly userId: string; readonly token: string };
  readonly authTokenStore?: IpcAuthTokenStore;
  readonly host?: FakeHost;
  readonly desktopState?: DesktopStateService;
}) {
  const mod = runnerIpcModule;
  if (mod === null) throw new Error("runner IPC module was not initialized");
  const registry = new FakeWindowRegistry();
  const authSession = new DesktopAuthSession();
  if (options.signedIn !== undefined) {
    setVerifiedSession(
      authSession,
      signedInSnapshot(options.signedIn.userId, options.signedIn.token),
    );
  }
  const bridge = new mod.RunnerIpcBridge({
    ...options,
    host: options.host ?? new FakeHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore: options.authTokenStore,
    windowRegistry: registry,
    ownership: new EpicWindowOwnership(null),
    perWindowState: new PerWindowState(null),
    authSession,
    quitState: undefined,
  });
  return { bridge, registry, authSession };
}

function restoreLocalHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    RunnerHostInvoke.authSessionRestoreLocal,
  );
  if (handler === undefined)
    throw new Error("local auth restore handler missing");
  return handler;
}

/**
 * The LAST message on `channel` this window has received, waiting for one to
 * exist first.
 *
 * The fan-out crosses a scheduling boundary: an awaited invoke resolves when
 * the ENGINE has applied the change, which is not when the broadcast has
 * reached the other windows. Reading `sentMessages` synchronously right after
 * therefore passes on a fast machine and fails under CI load - three separate
 * tests in this file have failed that way.
 *
 * Waits only for the message to EXIST. Callers assert its payload themselves,
 * unchanged: waiting on the payload would make those assertions true by
 * construction, which is the opposite of what they are for.
 */
async function lastMessageOn(
  window: CapturingWindow,
  channel: string,
): Promise<SentMessage> {
  await vi.waitFor(() => {
    expect(window.sentMessages.some((m) => m.channel === channel)).toBe(true);
  });
  const found = window.sentMessages
    .filter((message) => message.channel === channel)
    .at(-1);
  if (found === undefined) {
    throw new Error(`no ${channel} message after wait`);
  }
  return found;
}

/**
 * Waits until `window` has seen the fleet-membership fan-out naming `hostId`.
 *
 * Fleet membership is published by an async seed pipeline (`void
 * fleet.refresh()` at install: a real fs identity read, then the registry
 * fetch, then the engine publish). Every write the engine directory-validates
 * misbehaves when it runs before that pipeline lands - `activate` refuses
 * with `unknown-host`, and dial evidence is silently DROPPED for hosts
 * outside the fleet - and gating on the fixed `flushIo()` sleep lost exactly
 * that race in CI (`unknown-host` from a fleet that did not hold the host
 * yet). Wait for the observable fact instead: a `selectionLeasesChanged`
 * fan-out carrying the host.
 */
async function awaitFleetMembership(
  window: CapturingWindow,
  hostId: string,
): Promise<void> {
  await vi.waitFor(() => {
    const arrived = window.sentMessages.some((message) => {
      if (message.channel !== RunnerHostEvent.selectionLeasesChanged) {
        return false;
      }
      const payload = message.payload;
      if (typeof payload !== "object" || payload === null) return false;
      const change = (payload as { change: unknown }).change;
      return (
        Array.isArray(change) &&
        change.some(
          (entry) =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as { hostId: unknown }).hostId === hostId,
        )
      );
    });
    expect(arrived).toBe(true);
  });
}

/** Waits for the engine to derive this host as the current selection target. */
async function awaitSelectionTarget(
  window: CapturingWindow,
  hostId: string,
): Promise<void> {
  await vi.waitFor(() => {
    const arrived = window.sentMessages.some((message) => {
      if (message.channel !== RunnerHostEvent.selectionChanged) return false;
      const payload = message.payload;
      if (typeof payload !== "object" || payload === null) return false;
      const change = (payload as { change: unknown }).change;
      return (
        typeof change === "object" &&
        change !== null &&
        (change as { targetHostId: unknown }).targetHostId === hostId
      );
    });
    expect(arrived).toBe(true);
  });
}

function attachHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    SelectionAuthorityChannels.invoke.attach,
  );
  if (handler === undefined) throw new Error("attach handler missing");
  return handler;
}
function evidenceHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    SelectionAuthorityChannels.invoke.reportEvidence,
  );
  if (handler === undefined) throw new Error("reportEvidence handler missing");
  return handler;
}
function activateHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    SelectionAuthorityChannels.invoke.activate,
  );
  if (handler === undefined) throw new Error("activate handler missing");
  return handler;
}
function refreshFleetHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    SelectionAuthorityChannels.invoke.refreshFleet,
  );
  if (handler === undefined) throw new Error("refreshFleet handler missing");
  return handler;
}

/**
 * This machine's own host, running and enrolled: what a cold start finds on
 * disk before any account call is possible.
 */
async function runningLocalHost(): Promise<{
  readonly host: FakeHost;
  readonly directory: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), "traycer-local-auth-"));
  const enrollmentFile = join(directory, "identity", "enrollment.json");
  await mkdir(dirname(enrollmentFile), { recursive: true });
  await writeFile(
    enrollmentFile,
    JSON.stringify({ hostId: "local-host" }),
    "utf8",
  );
  const host = new FakeHost();
  host.identityEnrollmentFile = enrollmentFile;
  host.setSnapshot({
    hostId: "local-host",
    websocketUrl: "ws://127.0.0.1:1",
    version: MINIMUM_HOST_VERSION,
    pid: 123,
    systemHostName: "test-host",
    displayName: "Test Host",
    availability: "available",
  });
  return { host, directory };
}

describe("local auth-session restore", () => {
  it("restores a matching file identity into an empty main and selects its available local host without cloud access", async () => {
    const webSocketConstructor = vi.fn(function WebSocketConstructor() {
      throw new Error("unexpected local inventory connection");
    });
    vi.stubGlobal("WebSocket", webSocketConstructor);
    const { host, directory } = await runningLocalHost();
    const stored = buildStoredCredentials("user-a", "stored-token");
    const tokenStore = new FakeAuthTokenStore(async () => stored);
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
      host,
    });
    const window = buildWindow();
    registry.add("window-a", 101, window);
    bridge.install();

    try {
      expect(authSession.get()).toMatchObject({
        status: "signed-out",
        token: null,
        verified: false,
      });

      await expect(
        restoreLocalHandler()(sender(101), {
          userId: "user-a",
          token: "stored-token",
        }),
      ).resolves.toBe("restored");

      expect(authSession.get()).toEqual({
        status: "unverified",
        token: "stored-token",
        // Main assigns the version. The restore supplies 0, which names no
        // committed credential, so the first local restore is version 1.
        credentialVersion: 1,
        profile: {
          userId: "user-a",
          userName: "Local User",
          email: "user-a@example.com",
        },
        verified: false,
      });
      await awaitSelectionTarget(window, "local-host");
      expect(fetchRegisteredHostsMock).not.toHaveBeenCalled();

      const attachSeq = invokeSyncWithSender(
        RunnerHostSync.selectionAttachSeq,
        101,
      );
      const attached = await attachOk(attachHandler(), 101, attachSeq, [
        {
          hostId: "local-host",
          sessionId: "already-running-local-host",
          transportKind: "local-ws",
        },
      ]);
      expect(attached.snapshot.effectiveHostId).toBe("local-host");
      expect(authSession.get().verified).toBe(false);
      expect(fetchRegisteredHostsMock).not.toHaveBeenCalled();
      expect(webSocketConstructor).not.toHaveBeenCalled();
    } finally {
      bridge.dispose();
      await rm(directory, { recursive: true, force: true });
      vi.unstubAllGlobals();
    }
  });

  it("keeps the saved computer pending and routes through the live local computer during a cached-session restart", async () => {
    const { host, directory } = await runningLocalHost();
    const remote = "preferred-remote";
    const stored = buildStoredCredentials("user-a", "stored-token");
    const tokenStore = new FakeAuthTokenStore(async () => stored);
    preferredHostPath.override = join(directory, "desktop-preferred-host.json");
    fetchRegisteredHostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: [buildHostListItem(remote)] },
    });
    const first = buildBridge({
      signedIn: { userId: "user-a", token: stored.token },
      host,
    });
    const second = buildBridge({ authTokenStore: tokenStore, host });
    const windowBefore = buildWindow();
    const windowAfter = buildWindow();
    const newWindow = buildWindow();
    first.registry.add("before", 101, windowBefore);
    second.registry.add("after", 202, windowAfter);
    const attachWindow = (
      contentsId: number,
      liveSessions: readonly unknown[],
    ) =>
      attachOk(
        attachHandler(),
        contentsId,
        invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, contentsId),
        liveSessions,
      );
    const selectedRemote = {
      preferredHostId: remote,
      targetHostId: remote,
      effectiveHostId: remote,
    };
    try {
      first.bridge.install();
      try {
        await awaitFleetMembership(windowBefore, remote);
        const attached = await attachWindow(101, []);
        await expect(
          activateHandler()(sender(101), attached.incarnationId, remote),
        ).resolves.toEqual({ ok: true });
      } finally {
        first.bridge.dispose();
      }

      second.bridge.install();
      await expect(
        restoreLocalHandler()(sender(202), {
          userId: "user-a",
          token: stored.token,
          provisionalAvatar: { userName: "Local User", avatarUrl: null },
        }),
      ).resolves.toBe("restored");
      await awaitFleetMembership(windowAfter, "local-host");
      second.registry.add("new-window", 303, newWindow);
      for (const contentsId of [202, 303]) {
        expect((await attachWindow(contentsId, [])).snapshot).toMatchObject({
          preferredHostId: remote,
          targetHostId: remote,
          effectiveHostId: "local-host",
          fleetMembership: { complete: false, hostIds: ["local-host"] },
          leases: expect.arrayContaining([
            { hostId: "local-host", status: "connecting", dead: null },
          ]),
        });
      }
      const restoredSelection = windowAfter.sentMessages
        .filter(
          (message) => message.channel === RunnerHostEvent.selectionChanged,
        )
        .map((message) => parseRevisionedSelectionChange(message.payload))
        .find((event) => event?.change.preferredHostId === remote);
      expect(restoredSelection?.change.effectiveHostId).toBeNull();

      setVerifiedSession(
        second.authSession,
        signedInSnapshot("user-a", stored.token),
      );
      await expect(refreshFleetHandler()(sender(202))).resolves.toEqual({
        kind: "published",
      });
      const resumed = await attachWindow(202, [
        {
          hostId: remote,
          sessionId: "remote-session",
          transportKind: "remote-relay",
        },
      ]);
      expect(resumed.snapshot).toMatchObject({
        ...selectedRemote,
        leases: expect.arrayContaining([
          { hostId: remote, status: "ready", dead: null },
        ]),
      });
      expect((await attachWindow(303, [])).snapshot).toMatchObject(
        selectedRemote,
      );

      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      await refreshFleetHandler()(sender(202));
      const afterRemoval = await attachWindow(202, []);
      expect(afterRemoval.snapshot).toMatchObject({
        preferredHostId: null,
        targetHostId: "local-host",
        effectiveHostId: "local-host",
        fleetMembership: { complete: true, hostIds: ["local-host"] },
      });
    } finally {
      second.bridge.dispose();
      preferredHostPath.override = null;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    "fences legacy host choices after a cold receipt and preserves a fresh pick over Clear (%s)",
    async (saveFresh) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-preferred-host-"),
      );
      await initRemotePartitionStore(
        join(directory, "browser-remote-partitions.json"),
      );
      const preferredPath = join(directory, "desktop-preferred-host.json");
      preferredHostPath.override = preferredPath;
      let receipts = [
        {
          accountHash: credentialAccountHash("user-a"),
          id: "signed-out-a",
          epoch: 1,
        },
      ];
      const remote = "remote-host";
      const newService = () =>
        new DesktopStateService({
          directory: join(directory, "preferences"),
          routes: [],
          fs: nodeDesktopStateFs,
          clock: systemDesktopStateClock,
          logger: {
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined,
          },
          readAccountRetirements: () => Promise.resolve({ receipts }),
        });
      const open = async () => {
        const desktopState = newService();
        await desktopState.load();
        const { bridge, registry, authSession } = buildBridge({
          signedIn: { userId: "user-a", token: "stored-token" },
          desktopState,
        });
        const window = buildWindow();
        registry.add("window-a", 101, window);
        const admissions = new DesktopStateAdmissions(authSession);
        bridge.install();
        bridge.installDesktopState(desktopState, admissions, null);
        bridge.disposeFns.push(() => admissions.dispose());
        await awaitFleetMembership(window, remote);
        return { bridge, desktopState };
      };
      const attach = () =>
        attachOk(
          attachHandler(),
          101,
          invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101),
          [],
        );
      try {
        await writeFile(
          preferredPath,
          JSON.stringify({ version: 1, byIdentity: { "user-a": remote } }),
        );
        fetchRegisteredHostsMock.mockResolvedValue({
          kind: "ok",
          response: { hosts: [buildHostListItem(remote)] },
        });
        const first = await open();
        try {
          await first.desktopState.observeAccountRetirements({ receipts });
          const restored = await attach();
          expect(restored.snapshot.preferredHostId).toBeNull();
          if (saveFresh) {
            receipts = [
              {
                accountHash: credentialAccountHash("user-a"),
                id: "signed-out-again",
                epoch: 2,
              },
            ];
            await first.desktopState.observeAccountRetirements({ receipts });
            await expect(
              activateHandler()(sender(101), restored.incarnationId, remote),
            ).resolves.toEqual({ ok: false, reason: "persist-failed" });
            const fresh = await attach();
            await expect(
              activateHandler()(sender(101), fresh.incarnationId, remote),
            ).resolves.toEqual({ ok: true });
          }
          const clear = ipcMainState.handlers.get(
            RunnerHostInvoke.desktopStateClear,
          );
          if (clear === undefined) throw new Error("clear handler missing");
          await expect(
            clear(sender(101), { requestId: "clear" }),
          ).resolves.toStrictEqual({
            requestId: "clear",
            revision: expect.any(Number),
            admission: expect.any(Object),
          });
        } finally {
          first.bridge.dispose();
        }
        const reopened = await open();
        try {
          expect((await attach()).snapshot.preferredHostId).toBe(
            saveFresh ? remote : null,
          );
        } finally {
          reopened.bridge.dispose();
        }
      } finally {
        preferredHostPath.override = null;
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("deletes a signed-out account's host choice from the file, and keeps the choice it makes after", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-preferred-host-"));
    await initRemotePartitionStore(
      join(directory, "browser-remote-partitions.json"),
    );
    const preferredPath = join(directory, "desktop-preferred-host.json");
    preferredHostPath.override = preferredPath;
    const receipts: CredentialAccountRetirement[] = [];
    const remote = "remote-host";
    const open = async () => {
      const desktopState = new DesktopStateService({
        directory: join(directory, "preferences"),
        routes: [],
        fs: nodeDesktopStateFs,
        clock: systemDesktopStateClock,
        logger: {
          info: () => undefined,
          warn: () => undefined,
          error: () => undefined,
        },
        readAccountRetirements: () =>
          Promise.resolve({ receipts: [...receipts] }),
      });
      await desktopState.load();
      const { bridge, registry, authSession } = buildBridge({
        signedIn: { userId: "user-a", token: "stored-token" },
        desktopState,
      });
      const window = buildWindow();
      registry.add("window-a", 101, window);
      const admissions = new DesktopStateAdmissions(authSession);
      bridge.install();
      bridge.installDesktopState(desktopState, admissions, null);
      bridge.disposeFns.push(() => admissions.dispose());
      await awaitFleetMembership(window, remote);
      return { bridge, desktopState };
    };
    const attach = () =>
      attachOk(
        attachHandler(),
        101,
        invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101),
        [],
      );
    const savedIdentities = async () =>
      Object.keys(JSON.parse(await readFile(preferredPath, "utf8")).byIdentity);
    try {
      await writeFile(
        preferredPath,
        JSON.stringify({
          version: 1,
          byIdentity: { "user-a": remote, "user-b": "host-of-b" },
        }),
      );
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [buildHostListItem(remote)] },
      });
      const first = await open();
      try {
        receipts.push({
          accountHash: credentialAccountHash("user-a"),
          id: "signed-out-a",
          epoch: 1,
        });
        // The file cannot be replaced during the sign-out; the deletion waits.
        const blocked = `${preferredPath}.tmp`;
        await mkdir(blocked);
        await first.desktopState.observeAccountRetirements({ receipts });
        expect(await savedIdentities()).toEqual(["user-a", "user-b"]);
        await rm(blocked, { recursive: true });
        // The first retry is a second out.
        await vi.waitFor(
          async () => expect(await savedIdentities()).toEqual(["user-b"]),
          { timeout: 3_000 },
        );
      } finally {
        first.bridge.dispose();
      }

      const second = await open();
      try {
        expect(await savedIdentities()).toEqual(["user-b"]);
        const signedInAgain = await attach();
        expect(signedInAgain.snapshot.preferredHostId).toBeNull();
        await expect(
          activateHandler()(sender(101), signedInAgain.incarnationId, remote),
        ).resolves.toEqual({ ok: true });
        const clear = ipcMainState.handlers.get(
          RunnerHostInvoke.desktopStateClear,
        );
        if (clear === undefined) throw new Error("clear handler missing");
        await expect(
          clear(sender(101), { requestId: "clear" }),
        ).resolves.toStrictEqual({
          requestId: "clear",
          revision: expect.any(Number),
          admission: expect.any(Object),
        });
        expect(await savedIdentities()).toEqual(["user-b", "user-a"]);
      } finally {
        second.bridge.dispose();
      }

      const third = await open();
      try {
        expect((await attach()).snapshot.preferredHostId).toBe(remote);
        expect(await savedIdentities()).toEqual(["user-b", "user-a"]);
      } finally {
        third.bridge.dispose();
      }
    } finally {
      preferredHostPath.override = null;
      await rm(directory, { recursive: true, force: true });
    }
  }, 15_000);

  it("restores a saved preferred host after an outside A to B to A switch", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-preferred-host-"));
    const remote = "remote-host";
    preferredHostPath.override = join(directory, "desktop-preferred-host.json");
    fetchRegisteredHostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: [buildHostListItem(remote)] },
    });
    const { bridge, registry, authSession } = buildBridge({
      signedIn: { userId: "user-a", token: "stored-token" },
    });
    const window = buildWindow();
    registry.add("window-a", 101, window);
    bridge.install();
    const attach = () =>
      attachOk(
        attachHandler(),
        101,
        invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101),
        [],
      );
    try {
      await awaitFleetMembership(window, remote);
      const before = await attach();
      await expect(
        activateHandler()(sender(101), before.incarnationId, remote),
      ).resolves.toEqual({ ok: true });
      setVerifiedSession(authSession, signedInSnapshot("user-b", "token-b"));
      expect((await attach()).snapshot.preferredHostId).toBeNull();
      setVerifiedSession(authSession, signedInSnapshot("user-a", "token-a"));
      await refreshFleetHandler()(sender(101));
      expect((await attach()).snapshot.preferredHostId).toBe(remote);
    } finally {
      bridge.dispose();
      preferredHostPath.override = null;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("clears the preferred computer when its removal leaves the verified fleet empty", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-preferred-host-"));
    preferredHostPath.override = join(directory, "desktop-preferred-host.json");
    const remote = "only-remote";
    fetchRegisteredHostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: [buildHostListItem(remote)] },
    });
    const { bridge, registry } = buildBridge({
      signedIn: { userId: "user-a", token: "stored-token" },
    });
    const window = buildWindow();
    registry.add("window-a", 101, window);
    bridge.install();
    const attachWindow = () =>
      attachOk(
        attachHandler(),
        101,
        invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101),
        [],
      );
    try {
      await awaitFleetMembership(window, remote);
      const first = await attachWindow();
      await expect(
        activateHandler()(sender(101), first.incarnationId, remote),
      ).resolves.toEqual({ ok: true });
      expect((await attachWindow()).snapshot.preferredHostId).toBe(remote);

      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      await expect(refreshFleetHandler()(sender(101))).resolves.toEqual({
        kind: "published",
      });
      expect((await attachWindow()).snapshot).toMatchObject({
        preferredHostId: null,
        targetHostId: null,
      });
    } finally {
      bridge.dispose();
      preferredHostPath.override = null;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("carries the PID snapshot version through the installed inventory endpoint and refuses a below-floor reconnect", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;

    const host = new FakeHost();
    const floorSnapshot: DesktopPublishedHostSnapshot = {
      hostId: "local-host",
      websocketUrl: "ws://127.0.0.1:4455/ws",
      version: MINIMUM_HOST_VERSION,
      pid: 123,
      systemHostName: "test-host",
      displayName: "Test Host",
      availability: "available",
    };
    host.setSnapshot(floorSnapshot);
    const { bridge } = await buildBridge({
      signedIn: { userId: "user-a", token: "user-sign-in-token" },
      host,
    });
    await bridge.hostTokens.adopt(
      "user-a",
      floorSnapshot.hostId,
      {
        token: "host-only-token",
        expiresAtMs: Date.now() + 60_000,
      },
      bridge.hostTokens.era("user-a"),
      () => true,
    );

    const observedSnapshotVersions: Array<string | null> = [];
    const readSnapshot = host.getSnapshot.bind(host);
    const snapshotReader = vi
      .spyOn(host, "getSnapshot")
      .mockImplementation(() => {
        const snapshot = readSnapshot();
        observedSnapshotVersions.push(snapshot?.version ?? null);
        return snapshot;
      });

    try {
      bridge.install();
      await vi.waitFor(() =>
        expect(FakeNativeWebSocket.instances).toHaveLength(2),
      );
      const initialSockets = [...FakeNativeWebSocket.instances];
      for (const socket of initialSockets) socket.fireOpen();
      await settle();
      for (const socket of initialSockets) {
        expect(sentFramesOfKind(socket, "open")).toHaveLength(1);
        socket.fireMessage(openAckFrame([], null));
      }
      expect(sentTokens()).toContain("host-only-token");

      const subscriptionMethodsFor = (socket: FakeNativeWebSocket): string[] =>
        sentFramesOfKind(socket, "subscribe").flatMap((frame) =>
          typeof frame.method === "string" ? [frame.method] : [],
        );
      await vi.waitFor(() => {
        const methods = initialSockets.flatMap(subscriptionMethodsFor);
        expect(methods).toContain("host.hostInventory.subscribe");
        expect(methods).toContain("host.browserPreparation.subscribe");
      });
      const inventorySockets = initialSockets.filter((socket) =>
        subscriptionMethodsFor(socket).includes("host.hostInventory.subscribe"),
      );
      const browserPreparationSockets = initialSockets.filter((socket) =>
        subscriptionMethodsFor(socket).includes(
          "host.browserPreparation.subscribe",
        ),
      );
      expect(inventorySockets).toHaveLength(1);
      expect(browserPreparationSockets).toHaveLength(1);
      const initialSocket = inventorySockets[0];
      if (initialSocket === undefined) {
        throw new Error("at-floor local inventory subscription was not opened");
      }
      const browserPreparationSocket = browserPreparationSockets.at(0);
      if (browserPreparationSocket === undefined) {
        throw new Error("browser preparation subscription was not opened");
      }
      expect(browserPreparationSocket).not.toBe(initialSocket);

      const readsBeforeReconnect = observedSnapshotVersions.length;
      const belowFloorSnapshot = { ...floorSnapshot, version: "1.5.4" };
      expect({ ...belowFloorSnapshot, version: floorSnapshot.version }).toEqual(
        floorSnapshot,
      );
      host.setSnapshot(belowFloorSnapshot);
      initialSocket.fireClose(1006, "inventory socket interrupted");
      await vi.advanceTimersByTimeAsync(DEFAULT_INITIAL_BACKOFF_MS);
      await settle();

      expect(observedSnapshotVersions.slice(readsBeforeReconnect)).toContain(
        "1.5.4",
      );
      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      const inventorySocketsAfterReconnect =
        FakeNativeWebSocket.instances.filter((socket) =>
          subscriptionMethodsFor(socket).includes(
            "host.hostInventory.subscribe",
          ),
        );
      expect(inventorySocketsAfterReconnect).toHaveLength(1);
      expect(inventorySocketsAfterReconnect.at(0)).toBe(initialSocket);
    } finally {
      bridge.dispose();
      snapshotReader.mockRestore();
      await settle();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      FakeNativeWebSocket.instances.length = 0;
    }
  });

  it("refuses a renderer's expected user or token when it does not match the credentials file", async () => {
    const stored = buildStoredCredentials("user-a", "stored-token");
    const tokenStore = new FakeAuthTokenStore(async () => stored);
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
    });
    registry.add("window-a", 101, buildWindow());
    bridge.install();

    try {
      const restore = restoreLocalHandler();
      await expect(
        restore(sender(101), { userId: "user-b", token: "stored-token" }),
      ).resolves.toBe("superseded");
      await expect(
        restore(sender(101), { userId: "user-a", token: "different-token" }),
      ).resolves.toBe("superseded");
      expect(authSession.get().status).toBe("signed-out");
    } finally {
      bridge.dispose();
    }
  });

  it("does not accept a renderer-supplied unverified identity through authSessionSet", async () => {
    const stored = buildStoredCredentials("user-a", "stored-token");
    const tokenStore = new FakeAuthTokenStore(async () => stored);
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
    });
    registry.add("window-a", 101, buildWindow());
    bridge.install();

    try {
      const setHandler = ipcMainState.handlers.get(
        RunnerHostInvoke.authSessionSet,
      );
      if (setHandler === undefined) {
        throw new Error("auth session set handler missing");
      }
      await expect(
        setHandler(sender(101), {
          status: "unverified",
          token: "stored-token",
          profile: {
            userId: "user-a",
            userName: "Renderer Claim",
            email: "renderer@example.com",
          },
        }),
      ).resolves.toEqual({
        // Status "unverified" is not a credential write. The parser folds it
        // to a tokenless snapshot, which is accepted and moves nothing.
        outcome: "accepted",
        credentialVersion: 0,
      });
      expect(authSession.get()).toEqual({
        status: "signed-out",
        token: null,
        profile: null,
        credentialVersion: 0,
        verified: false,
      });
    } finally {
      bridge.dispose();
    }
  });

  it("does not let a pending file read restore over a newer sign-out", async () => {
    const { promise: pendingRead, resolve: resolveRead } =
      Promise.withResolvers<StoredCredentials | null>();
    const tokenStore = new FakeAuthTokenStore(() => pendingRead);
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
    });
    registry.add("window-a", 101, buildWindow());
    bridge.install();

    try {
      const restorePending = restoreLocalHandler()(sender(101), {
        userId: "user-a",
        token: "stored-token",
      });
      // A tokenless snapshot no longer moves the restore fence. The named
      // retirement of the pending credential does.
      authSession.fenceRemovedToken("stored-token");

      resolveRead(buildStoredCredentials("user-a", "stored-token"));
      await expect(restorePending).resolves.toBe("superseded");
      expect(authSession.get().status).toBe("signed-out");
    } finally {
      bridge.dispose();
    }
  });

  it("keeps a same-user verified session when local restoration is requested", async () => {
    const stored = buildStoredCredentials("user-a", "stored-token");
    const tokenStore = new FakeAuthTokenStore(async () => stored);
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
      signedIn: { userId: "user-a", token: "verified-token" },
    });
    registry.add("window-a", 101, buildWindow());
    bridge.install();

    try {
      const verifiedSnapshot = authSession.get();
      await expect(
        restoreLocalHandler()(sender(101), {
          userId: "user-a",
          token: "stored-token",
        }),
      ).resolves.toBe("superseded");
      expect(authSession.get()).toEqual(verifiedSnapshot);
      expect(authSession.get().verified).toBe(true);
    } finally {
      bridge.dispose();
    }
  });

  it("re-reads the same pair after a duplicate credentials watcher hint", async () => {
    const { promise: pendingFirstRead, resolve: resolveRead } =
      Promise.withResolvers<StoredCredentials | null>();
    const installRead = Promise.resolve<StoredCredentials | null>(null);
    const stored = buildStoredCredentials("user-a", "stored-token");
    const readResults = [pendingFirstRead, Promise.resolve(stored)];
    let servingInstallRead = true;
    const tokenStore = new FakeAuthTokenStore(() => {
      if (servingInstallRead) {
        servingInstallRead = false;
        return installRead;
      }
      return readResults.shift() ?? Promise.resolve(null);
    });
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
    });
    registry.add("window-a", 101, buildWindow());
    bridge.install();

    try {
      expect(servingInstallRead).toBe(false);
      await installRead;
      tokenStore.readCount = 0;

      const restorePending = restoreLocalHandler()(sender(101), {
        userId: "user-a",
        token: "stored-token",
      });
      tokenStore.emit({ present: false, userId: null, revision: 1 });
      resolveRead(stored);
      await expect(restorePending).resolves.toBe("restored");
      expect(tokenStore.readCount).toBe(2);
      expect(authSession.get()).toMatchObject({
        status: "unverified",
        token: "stored-token",
        verified: false,
      });
    } finally {
      bridge.dispose();
    }
  });

  it("discards a stale first read when a credentials watcher hint reveals deletion", async () => {
    const { promise: pendingFirstRead, resolve: resolveRead } =
      Promise.withResolvers<StoredCredentials | null>();
    const installRead = Promise.resolve<StoredCredentials | null>(null);
    const readResults = [
      pendingFirstRead,
      Promise.resolve<StoredCredentials | null>(null),
    ];
    let servingInstallRead = true;
    const tokenStore = new FakeAuthTokenStore(() => {
      if (servingInstallRead) {
        servingInstallRead = false;
        return installRead;
      }
      return readResults.shift() ?? Promise.resolve(null);
    });
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
    });
    registry.add("window-a", 101, buildWindow());
    bridge.install();

    try {
      expect(servingInstallRead).toBe(false);
      await installRead;
      tokenStore.readCount = 0;

      const restorePending = restoreLocalHandler()(sender(101), {
        userId: "user-a",
        token: "stored-token",
      });
      tokenStore.emit({ present: false, userId: null, revision: 1 });
      resolveRead(buildStoredCredentials("user-a", "stored-token"));
      await expect(restorePending).resolves.toBe("superseded");
      expect(tokenStore.readCount).toBe(2);
      expect(authSession.get().status).toBe("signed-out");
    } finally {
      bridge.dispose();
    }
  });
});

describe("an offline start", () => {
  const USER_ID = "user-a";
  const PROFILE = {
    userId: USER_ID,
    userName: USER_ID,
    email: `${USER_ID}@example.com`,
  };
  const START = new Date("2026-11-16T00:00:00.000Z");
  const COOLDOWN_MS = 61_000;

  function handOver(token: string): DesktopAuthSessionSnapshot {
    return {
      status: "signed-in",
      token,
      profile: PROFILE,
      credentialVersion: 0,
    };
  }

  function invokeHandler(channel: string): InvokeHandler {
    const handler = ipcMainState.handlers.get(channel);
    if (handler === undefined) throw new Error(`${channel} handler missing`);
    return handler;
  }

  /** The key source: down until `answer()`, then authn's published keys. */
  function recordedKeySource(publicJwk: Record<string, unknown>): {
    readonly answer: () => void;
    readonly attempts: () => number;
  } {
    let up = false;
    const fetchMock = vi.fn(() =>
      up
        ? Promise.resolve(jwksResponse([publicJwk]))
        : Promise.reject(new TypeError("fetch failed")),
    );
    vi.stubGlobal("fetch", fetchMock);
    return {
      answer: () => {
        up = true;
      },
      attempts: () => fetchMock.mock.calls.length,
    };
  }

  async function listedHostIds(webContentsId: number): Promise<string[]> {
    const seq = invokeSyncWithSender(
      RunnerHostSync.selectionAttachSeq,
      webContentsId,
    );
    const attached = await attachOk(attachHandler(), webContentsId, seq, []);
    return attached.snapshot.leases.map((lease) => lease.hostId);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lists the local computer with the keys unreachable, keeps the hold, and verifies once the keys answer, for every window", async () => {
    const { host, directory } = await runningLocalHost();
    const key = createSigningKey("kid-1", "bearer");
    const keys = recordedKeySource(key.publicJwk);
    const token = key.sign(userBearerClaims(USER_ID, Date.now() + 3_600_000));
    const stored = buildStoredCredentials(USER_ID, token);
    const tokenStore = new FakeAuthTokenStore(() => Promise.resolve(stored));
    const { bridge, registry, authSession } = await buildBridge({
      authTokenStore: tokenStore,
      host,
    });
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, buildWindow());
    bridge.install();
    await flushIo();
    const registryReadsAtStart = fetchRegisteredHostsMock.mock.calls.length;

    try {
      await expect(
        invokeHandler(RunnerHostInvoke.authSessionSet)(
          sender(101),
          handOver(token),
        ),
      ).resolves.toEqual({
        outcome: "refused",
        reason: "key-source-unavailable",
      });
      expect(authSession.get().status).toBe("signed-out");
      expect(await listedHostIds(101)).toEqual([]);
      expect(
        fetchRegisteredHostsMock.mock.calls.length,
        "registry reads after the refusal",
      ).toBe(registryReadsAtStart);

      await expect(
        restoreLocalHandler()(sender(101), { userId: USER_ID, token }),
      ).resolves.toBe("restored");
      expect(authSession.get()).toEqual({
        status: "unverified",
        token,
        profile: {
          userId: USER_ID,
          userName: stored.user.name,
          email: stored.user.email,
        },
        credentialVersion: 2,
        verified: false,
      });
      await awaitSelectionTarget(windowA, "local-host");
      expect(await listedHostIds(101)).toEqual(["local-host"]);
      expect(
        fetchRegisteredHostsMock.mock.calls.length,
        "registry reads after the local restore",
      ).toBe(registryReadsAtStart);
      await expect(
        invokeHandler(RunnerHostInvoke.authSessionGet)(sender(202)),
      ).resolves.toMatchObject({ status: "unverified", token });
      expect(await listedHostIds(202)).toEqual(["local-host"]);

      const attemptsBefore = keys.attempts();
      await expect(
        invokeHandler(RunnerHostInvoke.authSessionSet)(
          sender(101),
          handOver(token),
        ),
      ).resolves.toEqual({
        outcome: "refused",
        reason: "key-source-unavailable",
      });
      expect(keys.attempts()).toBe(attemptsBefore);
      expect(authSession.get()).toMatchObject({
        status: "unverified",
        verified: false,
      });

      keys.answer();
      vi.setSystemTime(Date.now() + COOLDOWN_MS);
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: {
          hosts: [
            buildHostListItem("local-host"),
            buildHostListItem("team-host"),
          ],
        },
      });
      await expect(
        invokeHandler(RunnerHostInvoke.authSessionSet)(
          sender(101),
          handOver(token),
        ),
      ).resolves.toEqual({ outcome: "accepted", credentialVersion: 2 });
      expect(authSession.get()).toEqual({
        ...handOver(token),
        credentialVersion: 2,
        verified: true,
      });
      await refreshFleetHandler()(sender(101));
      await flushIo();
      expect(await listedHostIds(101)).toEqual(
        expect.arrayContaining(["local-host", "team-host"]),
      );
    } finally {
      bridge.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    {
      label: "a wrong signature",
      reason: "bad-signature" as const,
      tokenFor: (_key: BearerSigningKey) =>
        createSigningKey("kid-1", "bearer").sign(
          userBearerClaims(USER_ID, Date.now() + 3_600_000),
        ),
    },
    {
      label: "an unknown signing key",
      reason: "unknown-signing-key" as const,
      tokenFor: (_key: BearerSigningKey) =>
        createSigningKey("kid-unpublished", "bearer").sign(
          userBearerClaims(USER_ID, Date.now() + 3_600_000),
        ),
    },
    {
      label: "an expired token",
      reason: "expired" as const,
      tokenFor: (key: BearerSigningKey) =>
        key.sign(userBearerClaims(USER_ID, Date.now() - 120_000)),
    },
  ])(
    "adopts nothing and lists no computer for $label, with the keys reachable",
    async ({ reason, tokenFor }) => {
      const { host, directory } = await runningLocalHost();
      const key = createSigningKey("kid-1", "bearer");
      const keys = recordedKeySource(key.publicJwk);
      keys.answer();
      const token = tokenFor(key);
      const tokenStore = new FakeAuthTokenStore(() =>
        Promise.resolve(buildStoredCredentials(USER_ID, token)),
      );
      const { bridge, registry, authSession } = await buildBridge({
        authTokenStore: tokenStore,
        host,
      });
      registry.add("window-a", 101, buildWindow());
      bridge.install();

      try {
        await expect(
          invokeHandler(RunnerHostInvoke.authSessionSet)(
            sender(101),
            handOver(token),
          ),
        ).resolves.toEqual({ outcome: "refused", reason });

        expect(authSession.get()).toEqual({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 0,
          verified: false,
        });
        expect(await listedHostIds(101)).toEqual([]);
        expect(fetchRegisteredHostsMock).not.toHaveBeenCalled();
      } finally {
        bridge.dispose();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});

describe("selection authority IPC binding", () => {
  it("serves the attach-seq sync channel: known sender gets a number, unknown gets null, repeats increase", async () => {
    const { bridge, registry } = await buildBridge({});
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    bridge.install();

    const first = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
    expect(typeof first).toBe("number");

    const unknown = invokeSyncWithSender(
      RunnerHostSync.selectionAttachSeq,
      999,
    );
    expect(unknown).toBeNull();

    const second = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
    expect(typeof second).toBe("number");
    expect(second as number).toBeGreaterThan(first as number);

    bridge.dispose();
  });

  describe("attach choreography", () => {
    it("(a) an unparseable seq is state-neutral - zero engine calls, then the real seq still attaches", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const handler = attachHandler();

      // Issue the real seq FIRST: an unparseable-seq attempt that (wrongly)
      // consumed an already-issued generation would show up here as the
      // later real attach coming back `superseded` instead of `ok: true`.
      const seq = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);

      await expect(handler(sender(101), {})).resolves.toEqual({
        ok: false,
        kind: "malformed-request",
        claimed: false,
      });
      await expect(handler(sender(101), { attachSeq: 1.5 })).resolves.toEqual({
        ok: false,
        kind: "malformed-request",
        claimed: false,
      });

      const result = await handler(sender(101), {
        attachSeq: seq,
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [],
      });
      expect(isOkAttach(result)).toBe(true);

      bridge.dispose();
    });

    it("(b) a malformed envelope for the latest seq claims it; a same-seq replay is claimed:false and superseded thereafter", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const handler = attachHandler();

      const seq = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);

      await expect(
        handler(sender(101), {
          attachSeq: seq,
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        }),
      ).resolves.toEqual({
        ok: false,
        kind: "malformed-request",
        claimed: true,
      });

      // Replay with the SAME (now-consumed) seq, still malformed.
      await expect(
        handler(sender(101), {
          attachSeq: seq,
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        }),
      ).resolves.toEqual({
        ok: false,
        kind: "malformed-request",
        claimed: false,
      });

      // No corrected-envelope replay either: the same seq, now with a
      // well-formed envelope, is refused as superseded (the generation is
      // terminated).
      await expect(
        handler(sender(101), {
          attachSeq: seq,
          callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
          liveSessions: [],
        }),
      ).resolves.toEqual({ ok: false, kind: "superseded" });

      bridge.dispose();
    });

    it("(c) the happy path resolves ok:true with contractVersion, a numeric revision and a leases array", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const handler = attachHandler();

      const seq = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const result = await attachOk(handler, 101, seq, []);

      expect(typeof result.incarnationId).toBe("string");
      expect(result.snapshot.contractVersion).toBe(
        SELECTION_AUTHORITY_CONTRACT_VERSION,
      );
      expect(typeof result.snapshot.revision).toBe("number");
      expect(Array.isArray(result.snapshot.leases)).toBe(true);

      bridge.dispose();
    });

    it("(d) a wrong callerContractVersion resolves version-mismatch naming both versions", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const handler = attachHandler();

      const seq = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      await expect(
        handler(sender(101), {
          attachSeq: seq,
          callerContractVersion: 99,
          liveSessions: [],
        }),
      ).resolves.toEqual({
        ok: false,
        kind: "version-mismatch",
        authorityVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        callerVersion: 99,
      });

      bridge.dispose();
    });
  });

  describe("reportEvidence", () => {
    it("drops an unparseable report without throwing", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const attach = attachHandler();
      const seq = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const { incarnationId } = await attachOk(attach, 101, seq, []);

      const evidence = evidenceHandler();
      await expect(
        evidence(sender(101), incarnationId, { kind: "bogus" }),
      ).resolves.toBeUndefined();

      bridge.dispose();
    });

    it("drops a well-formed report stamped with a stale incarnation", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const attach = attachHandler();

      const seq1 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const first = await attachOk(attach, 101, seq1, []);
      const staleIncarnationId = first.incarnationId;

      // A second attach for the same window retires the first incarnation.
      const seq2 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const second = await attachOk(attach, 101, seq2, []);
      expect(second.incarnationId).not.toBe(staleIncarnationId);

      const evidence = evidenceHandler();
      await expect(
        evidence(sender(101), staleIncarnationId, {
          kind: "dial",
          hostId: "stale-host",
          attemptId: "attempt-1",
          outcome: "confirmed-refusal",
          transportKind: "local-ws",
          at: 0,
        }),
      ).resolves.toBeUndefined();

      bridge.dispose();
    });

    it("ingests a well-formed report on the live incarnation, observed through the leasesChanged fan-out", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [buildHostListItem("evidence-host")] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      await flushIo();

      // Membership landed: a leasesChanged fan-out carrying evidence-host in
      // "connecting" state should already have reached the window.
      const membershipMessage = await lastMessageOn(
        windowA,
        RunnerHostEvent.selectionLeasesChanged,
      );
      expect(membershipMessage).toBeDefined();
      windowA.sentMessages.length = 0;

      const attach = attachHandler();
      const seq = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const { incarnationId } = await attachOk(attach, 101, seq, []);
      windowA.sentMessages.length = 0;

      const evidence = evidenceHandler();
      for (let i = 0; i < 3; i += 1) {
        await evidence(sender(101), incarnationId, {
          kind: "dial",
          hostId: "evidence-host",
          attemptId: `attempt-${i}`,
          outcome: "confirmed-refusal",
          transportKind: "local-ws",
          at: i,
        });
      }

      const deadMessage = await lastMessageOn(
        windowA,
        RunnerHostEvent.selectionLeasesChanged,
      );
      expect(deadMessage).toBeDefined();
      expect(deadMessage?.payload).toMatchObject({
        change: [
          {
            hostId: "evidence-host",
            status: "dead",
            dead: { reason: "offline" },
          },
        ],
      });

      bridge.dispose();
    });
  });

  describe("activate", () => {
    it("resolves not-attached for a stale incarnation and unknown-host for a live one naming a host outside the fleet (F14)", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const attach = attachHandler();

      const seq1 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const first = await attachOk(attach, 101, seq1, []);
      const staleIncarnationId = first.incarnationId;

      const seq2 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const second = await attachOk(attach, 101, seq2, []);

      const activate = activateHandler();
      await expect(
        activate(sender(101), staleIncarnationId, "some-host"),
      ).resolves.toEqual({ ok: false, reason: "not-attached" });

      // P1.2: the write is directory-validated at the engine, so a live
      // incarnation naming a host the fleet does not hold is refused with
      // `unknown-host` - the arm that stops a stale id being re-asserted.
      await expect(
        activate(sender(101), second.incarnationId, "some-host"),
      ).resolves.toEqual({ ok: false, reason: "unknown-host" });

      bridge.dispose();
    });

    it("P1.2 acceptance seam: ONE Activate from window A re-derives BOTH attached windows to the same effective host", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [buildHostListItem("shared-host")] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      const windowB = buildWindow();
      registry.add("window-a", 101, windowA);
      registry.add("window-b", 202, windowB);
      bridge.install();
      await awaitFleetMembership(windowA, "shared-host");
      await awaitFleetMembership(windowB, "shared-host");

      const attach = attachHandler();
      const seqA = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const attachA = await attachOk(attach, 101, seqA, []);
      const seqB = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 202);
      await attachOk(attach, 202, seqB, []);

      windowA.sentMessages.length = 0;
      windowB.sentMessages.length = 0;

      const activate = activateHandler();
      await expect(
        activate(sender(101), attachA.incarnationId, "shared-host"),
      ).resolves.toEqual({ ok: true });

      // Both windows - not just the one that called Activate - see the SAME
      // re-derived effective host over their own selectionChanged fan-out.
      // There is exactly one authority; a second window's view is never a
      // separately-derived answer.
      for (const window of [windowA, windowB]) {
        const selectionMessage = await lastMessageOn(
          window,
          RunnerHostEvent.selectionChanged,
        );
        expect(selectionMessage).toBeDefined();
        expect(selectionMessage?.payload).toMatchObject({
          change: {
            preferredHostId: "shared-host",
            targetHostId: "shared-host",
            effectiveHostId: "shared-host",
            cause: "activate",
          },
        });
      }

      bridge.dispose();
    });
  });

  it("fans selectionChanged, leasesChanged and reattachRequired out to every window", async () => {
    fetchRegisteredHostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: [] },
    });
    const { bridge, registry, authSession } = await buildBridge({
      signedIn: { userId: "user-a", token: "token-1" },
    });
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    bridge.install();
    await flushIo();

    windowA.sentMessages.length = 0;
    windowB.sentMessages.length = 0;

    // An identity change is the simplest trigger for reattachRequired (it
    // rides the mandatory post-transition transaction).
    setVerifiedSession(authSession, signedInSnapshot("user-b", "token-2"));

    for (const window of [windowA, windowB]) {
      await lastMessageOn(window, RunnerHostEvent.selectionReattachRequired);
      const channels = new Set(window.sentMessages.map((m) => m.channel));
      expect(channels.has(RunnerHostEvent.selectionReattachRequired)).toBe(
        true,
      );
    }

    bridge.dispose();
  });

  it("delivers the FULL aggregated snapshot to a late-attaching window, at the revision the fan-out last used", async () => {
    fetchRegisteredHostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: [buildHostListItem("seam-host")] },
    });
    const { bridge, registry } = await buildBridge({
      signedIn: { userId: "user-a", token: "token-1" },
    });
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    bridge.install();
    await flushIo();

    const attach = attachHandler();
    const seqA = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
    await attachOk(attach, 101, seqA, []);

    const revisionedChannels = new Set<string>([
      RunnerHostEvent.selectionChanged,
      RunnerHostEvent.selectionLeasesChanged,
      RunnerHostEvent.selectionReattachRequired,
    ]);
    const revisionsSeenBy = (window: CapturingWindow): readonly number[] =>
      window.sentMessages
        .filter((message) => revisionedChannels.has(message.channel))
        .map((message) => (message.payload as { revision: number }).revision);

    // The registry fetch that puts seam-host in the fleet settles on its own
    // schedule, and until it does there is nothing to fan out: window A holds
    // ZERO revisioned messages and `Math.max()` over that empty list is
    // -Infinity, which is what this compared against under CI load. Wait for
    // the FACT that the fleet publish reached A before attaching late; the
    // assertion below is unchanged and still reads both sides for real.
    await vi.waitFor(() => {
      expect(revisionsSeenBy(windowA).length).toBeGreaterThan(0);
    });

    // Window B attaches LATE, carrying a live session for seam-host - this
    // itself may move the lease and produce one more event.
    const seqB = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 202);
    const late = await attachOk(attach, 202, seqB, [
      { hostId: "seam-host", sessionId: "sess-b", transportKind: "local-ws" },
    ]);

    // ...and when it does, that event reaches A across a scheduling boundary
    // too, so the snapshot would otherwise be compared against a fan-out that
    // has not finished. Wait on the MONOTONIC fact (A caught up to at least
    // the snapshot's revision) rather than on the equality itself - waiting on
    // the equality would make the assertion below true by construction, and an
    // overshooting fan-out would stop being observable.
    await vi.waitFor(() => {
      expect(Math.max(...revisionsSeenBy(windowA))).toBeGreaterThanOrEqual(
        late.snapshot.revision,
      );
    });

    const lastFannedOutRevision = Math.max(...revisionsSeenBy(windowA));

    expect(late.snapshot.revision).toBe(lastFannedOutRevision);

    bridge.dispose();
  });

  it("takes reporter identity from the SENDER: two windows get independent generations, neither affecting the other", async () => {
    const { bridge, registry } = await buildBridge({});
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    bridge.install();
    const attach = attachHandler();

    // Allocation is a PER-REPORTER counter (module header rules 1/4), so both
    // windows' first seq is independently 1 - not a shared global sequence.
    const seqA1 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
    const seqB1 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 202);
    expect(seqA1).toBe(1);
    expect(seqB1).toBe(1);

    const resultA = await attachOk(attach, 101, seqA1, []);
    const resultB = await attachOk(attach, 202, seqB1, []);
    expect(resultA.incarnationId).not.toBe(resultB.incarnationId);

    // A new allocation for A must not touch B's still-live attachment.
    invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);

    const evidence = evidenceHandler();
    // B's incarnation is unaffected by A's fresh allocation - a report on it
    // is still accepted (does not throw, and is not treated as stale).
    await expect(
      evidence(sender(202), resultB.incarnationId, {
        kind: "dial",
        hostId: "irrelevant-host",
        attemptId: "b-attempt-1",
        outcome: "success",
        transportKind: "local-ws",
        at: 0,
      }),
    ).resolves.toBeUndefined();

    bridge.dispose();
  });

  it("detaches a reporter on window close: its sessions stop suppressing the death counter for the other window's refusals", async () => {
    fetchRegisteredHostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: [buildHostListItem("close-host")] },
    });
    const { bridge, registry } = await buildBridge({
      signedIn: { userId: "user-a", token: "token-1" },
    });
    const windowA = buildWindow();
    const windowB = buildWindow();
    registry.add("window-a", 101, windowA);
    registry.add("window-b", 202, windowB);
    bridge.install();
    // Dial evidence for a host outside the fleet is DROPPED by the engine,
    // so the refusal counting below silently no-ops when it outruns the
    // async membership seed - wait for the fan-out fact, not a clock.
    await awaitFleetMembership(windowA, "close-host");
    await awaitFleetMembership(windowB, "close-host");

    const attach = attachHandler();
    const seqA = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
    await attachOk(attach, 101, seqA, [
      { hostId: "close-host", sessionId: "sess-a", transportKind: "local-ws" },
    ]);

    const seqB = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 202);
    const { incarnationId: incarnationB } = await attachOk(
      attach,
      202,
      seqB,
      [],
    );

    const evidence = evidenceHandler();
    // While A's live session exists, B's refusals are suppressed - never
    // accumulated toward death.
    for (let i = 0; i < 2; i += 1) {
      await evidence(sender(202), incarnationB, {
        kind: "dial",
        hostId: "close-host",
        attemptId: `suppressed-${i}`,
        outcome: "confirmed-refusal",
        transportKind: "local-ws",
        at: i,
      });
    }
    windowB.sentMessages.length = 0;

    // Close window A - a hard teardown; the registry drops it.
    registry.remove("window-a");

    for (let i = 0; i < 3; i += 1) {
      await evidence(sender(202), incarnationB, {
        kind: "dial",
        hostId: "close-host",
        attemptId: `after-close-${i}`,
        outcome: "confirmed-refusal",
        transportKind: "local-ws",
        at: i,
      });
    }

    // Several leasesChanged events fire across the close + refusal sequence;
    // the final one is the one that must show `dead`. The fan-out crosses a
    // scheduling boundary the awaited ingest does not cover, so wait for the
    // FACT (a lease message arrived) with a bounded poll rather than assuming
    // delivery landed by the time the awaits return - under CI load it has
    // not (this went red on the darwin job while green in every local run).
    await vi.waitFor(() => {
      expect(
        windowB.sentMessages.some(
          (message) =>
            message.channel === RunnerHostEvent.selectionLeasesChanged,
        ),
      ).toBe(true);
    });
    const leaseMessages = windowB.sentMessages.filter(
      (message) => message.channel === RunnerHostEvent.selectionLeasesChanged,
    );
    const deadMessage = leaseMessages.at(-1);
    expect(deadMessage).toBeDefined();
    expect(deadMessage?.payload).toMatchObject({
      change: [{ hostId: "close-host", status: "dead" }],
    });

    bridge.dispose();
  });

  it("bridge.dispose() tears the binding down: no more fan-out, sync/invoke handlers removed", async () => {
    const { bridge, registry, authSession } = await buildBridge({
      signedIn: { userId: "user-a", token: "token-1" },
    });
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    bridge.install();
    await flushIo();

    expect(
      ipcMainState.handlers.has(SelectionAuthorityChannels.invoke.attach),
    ).toBe(true);
    expect(
      ipcMainState.syncListeners.get(RunnerHostSync.selectionAttachSeq)?.size,
    ).toBeGreaterThan(0);

    bridge.dispose();

    expect(
      ipcMainState.handlers.has(SelectionAuthorityChannels.invoke.attach),
    ).toBe(false);
    expect(
      ipcMainState.handlers.has(
        SelectionAuthorityChannels.invoke.reportEvidence,
      ),
    ).toBe(false);
    expect(
      ipcMainState.handlers.has(SelectionAuthorityChannels.invoke.activate),
    ).toBe(false);
    expect(
      ipcMainState.syncListeners.get(RunnerHostSync.selectionAttachSeq)?.size ??
        0,
    ).toBe(0);

    windowA.sentMessages.length = 0;
    setVerifiedSession(authSession, signedInSnapshot("user-b", "token-2"));
    await flushIo();
    expect(windowA.sentMessages).toEqual([]);
  });

  // ---------------------------------------------------------------------
  // P1.1 fixup round: reviewer-named coverage gaps (B1-B3).
  // ---------------------------------------------------------------------

  describe("render-process-gone detachment (B1)", () => {
    it("detaches the reporter on render-process-gone: its announced session no longer suppresses the other window's death counter", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [buildHostListItem("crash-host")] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      const windowB = buildWindow();
      registry.add("window-a", 101, windowA);
      registry.add("window-b", 202, windowB);
      bridge.install();
      // Dial evidence for a host outside the fleet is DROPPED by the engine,
      // so the refusal counting below silently no-ops when it outruns the
      // async membership seed - wait for the fan-out fact, not a clock.
      await awaitFleetMembership(windowA, "crash-host");
      await awaitFleetMembership(windowB, "crash-host");

      const attach = attachHandler();
      const seqA = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      await attachOk(attach, 101, seqA, [
        {
          hostId: "crash-host",
          sessionId: "sess-a",
          transportKind: "local-ws",
        },
      ]);

      const seqB = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 202);
      const { incarnationId: incarnationB } = await attachOk(
        attach,
        202,
        seqB,
        [],
      );

      const evidence = evidenceHandler();
      // Window A's live session suppresses B's refusals while it is announced.
      for (let i = 0; i < 2; i += 1) {
        await evidence(sender(202), incarnationB, {
          kind: "dial",
          hostId: "crash-host",
          attemptId: `suppressed-${i}`,
          outcome: "confirmed-refusal",
          transportKind: "local-ws",
          at: i,
        });
      }
      windowB.sentMessages.length = 0;

      // Window A's renderer crashes but the WINDOW survives (stays in the
      // registry) - only `render-process-gone` reports the detach.
      fireRenderProcessGone(101);
      expect(registry.getRecordById("window-a")).not.toBeNull();

      for (let i = 0; i < 3; i += 1) {
        await evidence(sender(202), incarnationB, {
          kind: "dial",
          hostId: "crash-host",
          attemptId: `after-crash-${i}`,
          outcome: "confirmed-refusal",
          transportKind: "local-ws",
          at: i,
        });
      }

      const deadMessage = await lastMessageOn(
        windowB,
        RunnerHostEvent.selectionLeasesChanged,
      );
      expect(deadMessage).toBeDefined();
      expect(deadMessage?.payload).toMatchObject({
        change: [{ hostId: "crash-host", status: "dead" }],
      });

      bridge.dispose();
    });

    it("subscribes exactly once to app's render-process-gone and calls app.off on bridge.dispose()", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();

      // TWO app-level subscribers now, and both are the bridge's: the
      // selection-authority detachment this suite is about, and the
      // epic-visibility row clear in `epic-visibility-ipc.ts` (a crashed
      // renderer must stop claiming to show its Epics, and the browser-view
      // listener that would otherwise cover it is attached only for windows
      // that have opened a browser tile).
      //
      // The count is the weaker half of this pin. The invariant that matters
      // is the one below - `dispose()` removes EVERY listener the bridge
      // registered - because a subscription surviving dispose is what leaks a
      // dead bridge into the next one.
      expect(appState.listeners.get("render-process-gone")?.size).toBe(2);

      bridge.dispose();

      expect(appState.listeners.get("render-process-gone")?.size ?? 0).toBe(0);
    });
  });

  describe("selectionAttachSeq sync allocator (B2)", () => {
    it("a dying sender (unknown webContents id) answers null and does not disturb a known window's generation", async () => {
      const { bridge, registry } = await buildBridge({});
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      const attach = attachHandler();

      // An unknown sender BEFORE any known-window allocation.
      expect(
        invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 999),
      ).toBeNull();

      const seq1 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      expect(seq1).toBe(1);

      // Another unknown-sender call interleaved between two known
      // allocations must not consume a slot of window-a's counter.
      expect(
        invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 999),
      ).toBeNull();

      const seq2 = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      expect(seq2).toBe(2);

      // The known window's fresh seq still attaches successfully.
      const result = await attachOk(attach, 101, seq2, []);
      expect(typeof result.incarnationId).toBe("string");

      bridge.dispose();
    });
  });

  describe("detach during/after attach (B3)", () => {
    it("a reportEvidence call stamped with a since-closed window's incarnation is dropped, not adopted as live suppression", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [buildHostListItem("detach-host")] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      const windowB = buildWindow();
      registry.add("window-a", 101, windowA);
      registry.add("window-b", 202, windowB);
      bridge.install();
      // Dial evidence for a host outside the fleet is DROPPED by the engine,
      // so the refusal counting below silently no-ops when it outruns the
      // async membership seed - wait for the fan-out fact, not a clock.
      await awaitFleetMembership(windowA, "detach-host");
      await awaitFleetMembership(windowB, "detach-host");

      const attach = attachHandler();
      const seqA = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 101);
      const { incarnationId: incarnationA } = await attachOk(
        attach,
        101,
        seqA,
        [
          {
            hostId: "detach-host",
            sessionId: "sess-a",
            transportKind: "local-ws",
          },
        ],
      );

      const seqB = invokeSyncWithSender(RunnerHostSync.selectionAttachSeq, 202);
      const { incarnationId: incarnationB } = await attachOk(
        attach,
        202,
        seqB,
        [],
      );

      // Close window A: drop it from the registry and fire the registry
      // change - the engine retires A's incarnation via reporterDetached.
      registry.remove("window-a");

      // A report stamped with A's now-void incarnation is dropped: it never
      // reaches the engine at all, because the same registry removal that
      // triggers `reporterDetached` also makes window-a's webContents id
      // untrusted for every subsequent invoke (defense-in-depth check
      // shared by all IPC invokes, `isTrustedIpcSender`). Main returns the
      // fault that the preload rejects for the closed window.
      const evidence = evidenceHandler();
      await expect(
        evidence(sender(101), incarnationA, {
          kind: "dial",
          hostId: "detach-host",
          attemptId: "post-close-a",
          outcome: "success",
          transportKind: "local-ws",
          at: 0,
        }),
      ).resolves.toEqual({
        runnerHostFault: { code: null, name: "IpcSenderNotTrustedError" },
        displayMessage: `IPC sender not trusted for channel ${SelectionAuthorityChannels.invoke.reportEvidence}`,
      });

      windowB.sentMessages.length = 0;

      for (let i = 0; i < 3; i += 1) {
        await evidence(sender(202), incarnationB, {
          kind: "dial",
          hostId: "detach-host",
          attemptId: `b-refusal-${i}`,
          outcome: "confirmed-refusal",
          transportKind: "local-ws",
          at: i,
        });
      }

      const deadMessage = await lastMessageOn(
        windowB,
        RunnerHostEvent.selectionLeasesChanged,
      );
      expect(deadMessage).toBeDefined();
      expect(deadMessage?.payload).toMatchObject({
        change: [{ hostId: "detach-host", status: "dead" }],
      });

      bridge.dispose();
    });
  });

  // ---------------------------------------------------------------------
  // F6 main-side fleet-refresh edge (Suite G). The renderer's own caller
  // for this channel does not exist yet, so only the main-side contract is
  // testable here: invoking `refreshFleet` calls `DesktopHostFleetSource
  // .refresh()`, and calling it never turns a transient registry blip into
  // a rejected invoke. `fetchRegisteredHostsMock` is the only observable
  // proxy for "refresh() ran" available to this suite (per the file header,
  // `fetchRegisteredHostsViaHttp` is main's hard-wired registry fetcher),
  // so call counts on it stand in for refresh() call counts.
  // ---------------------------------------------------------------------

  describe("refreshFleet invoke (F6 main-side fleet-refresh edge)", () => {
    it("coalesces same-generation legacy inventory refresh callbacks", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({ kind: "network-error" });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      registry.add("window-a", 101, buildWindow());
      bridge.install();
      const refreshFleet = refreshFleetHandler();
      await refreshFleet(sender(101));
      const baselineCalls = fetchRegisteredHostsMock.mock.calls.length;

      let noteRefreshEntered = (): void => undefined;
      const refreshEntered = new Promise<void>((resolve) => {
        noteRefreshEntered = resolve;
      });
      let releaseRefresh = (_result: HostListFetchResult): void => undefined;
      fetchRegisteredHostsMock.mockImplementationOnce(() => {
        noteRefreshEntered();
        return new Promise<HostListFetchResult>((resolve) => {
          releaseRefresh = resolve;
        });
      });
      const callback = legacyInventoryCallback.run;
      const generation = legacyInventoryCallback.generation;
      if (callback === null || generation === null) {
        throw new Error("legacy inventory callback was not installed");
      }

      callback(generation);
      callback(generation);
      await refreshEntered;

      expect(fetchRegisteredHostsMock.mock.calls.length).toBe(
        baselineCalls + 1,
      );
      const settledRefresh = refreshFleet(sender(101));
      releaseRefresh({ kind: "network-error" });
      await settledRefresh;
      bridge.dispose();
    });

    it("G1: invoking the channel calls refresh() on the fleet source exactly once", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();

      // Baseline absorbs the seed refresh() the module already fires on
      // registration (module header: "Seed real membership") - and it WAITS
      // for it rather than sleeping past it.
      const baselineCalls = await settledSeedFetchCount();

      const refreshFleet = refreshFleetHandler();
      await refreshFleet(sender(101));

      expect(fetchRegisteredHostsMock.mock.calls.length).toBe(
        baselineCalls + 1,
      );

      bridge.dispose();
    });

    it("G2: invoking the channel twice produces exactly two refresh() calls (idempotent, unscoped - no membership assertion)", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();

      const baselineCalls = await settledSeedFetchCount();

      const refreshFleet = refreshFleetHandler();
      await refreshFleet(sender(101));
      await refreshFleet(sender(101));

      // Exactly two calls - nothing here asserts fleet membership; the
      // renderer only says "your copy is stale", main re-reads on its own
      // terms.
      expect(fetchRegisteredHostsMock.mock.calls.length).toBe(
        baselineCalls + 2,
      );

      bridge.dispose();
    });

    it("G3: a rejecting registry read resolves the invoke as unavailable, and a warn is logged", async () => {
      // `DesktopHostFleetSource.refresh()` contains the registry rejection
      // and answers `unavailable`, so callers need no rejection handler.
      electronLogWarnMock.mockClear();

      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      const windowA = buildWindow();
      registry.add("window-a", 101, windowA);
      bridge.install();
      // The one-shot rejection below is meant for the EXPLICIT refresh; a
      // clock gate here let a slow seed refresh land late and swallow it,
      // handing the explicit refresh the resolved value instead. Wait for
      // the seed's fetch to have actually happened before arming it.
      await settledSeedFetchCount();

      fetchRegisteredHostsMock.mockRejectedValueOnce(
        new Error("registry blip"),
      );

      const refreshFleet = refreshFleetHandler();
      // Contained: the invoke resolves rather than rejecting on a caller
      // that already completed a real operation (e.g. a deregistration).
      await expect(refreshFleet(sender(101))).resolves.toEqual({
        kind: "unavailable",
      });
      // Not silently swallowed into nothing: the warn path ran.
      expect(electronLogWarnMock).toHaveBeenCalledTimes(1);

      bridge.dispose();
    });

    it("G4: the invoke resolves published when the explicit refresh was adopted", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      registry.add("window-a", 101, buildWindow());
      bridge.install();
      await settledSeedFetchCount();

      await expect(refreshFleetHandler()(sender(101))).resolves.toEqual({
        kind: "published",
      });

      bridge.dispose();
    });

    it("G5: the invoke resolves unavailable, not rejected, when the registry refuses the read", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      const { bridge, registry } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      registry.add("window-a", 101, buildWindow());
      bridge.install();
      await settledSeedFetchCount();

      fetchRegisteredHostsMock.mockResolvedValueOnce({ kind: "network-error" });

      await expect(refreshFleetHandler()(sender(101))).resolves.toEqual({
        kind: "unavailable",
      });

      bridge.dispose();
    });

    it("G6: the invoke resolves superseded when the account signs out while the read is in flight", async () => {
      fetchRegisteredHostsMock.mockResolvedValue({
        kind: "ok",
        response: { hosts: [] },
      });
      const { bridge, registry, authSession } = await buildBridge({
        signedIn: { userId: "user-a", token: "token-1" },
      });
      registry.add("window-a", 101, buildWindow());
      bridge.install();
      await settledSeedFetchCount();

      let releaseRead: (result: HostListFetchResult) => void = () => undefined;
      const readStarted = fetchRegisteredHostsMock.mock.calls.length;
      fetchRegisteredHostsMock.mockImplementationOnce(
        () =>
          new Promise<HostListFetchResult>((resolve) => {
            releaseRead = resolve;
          }),
      );

      const refreshing = refreshFleetHandler()(sender(101));
      await vi.waitFor(() => {
        expect(fetchRegisteredHostsMock.mock.calls.length).toBe(
          readStarted + 1,
        );
      });
      // A tokenless snapshot does not end the session, so the fleet identity
      // generation would stay put and this read would publish. Retiring the
      // committed bearer is what signs the account out.
      const committedToken = authSession.get().token;
      if (committedToken === null) throw new Error("missing committed bearer");
      expect(authSession.endRemovedToken("user-a", committedToken)).toBe(true);
      releaseRead({ kind: "ok", response: { hosts: [] } });

      await expect(refreshing).resolves.toEqual({ kind: "superseded" });

      bridge.dispose();
    });
  });
});
