import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { RemovedAccountCredentials } from "@traycer/protocol/config/credentials-mutation";
import type {
  AccountCredentialDeletion,
  CredentialsMigrationOutcome,
  SignInSaveResult,
  StoredCredentials,
  TokenRotateResult,
} from "@traycer-clients/shared/platform/runner-host";
import {
  chatRecoveryDraftId,
  type LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import { bindDesktopAccountRetirement } from "../../desktop-state/desktop-account-retirement";
import { LandingSendStore } from "../../desktop-state/landing-send-store";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
} from "../../desktop-state/undelivered-sends-store";
import { undeliveredSendRecordKey } from "@traycer-clients/shared/undelivered-sends-operations";
import { DraftImageStore } from "../../draft-images/draft-image-store";
import { buildPerWindowStateBridge } from "../../../electron-preload/per-window-state-bridge";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import {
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
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import type {
  IpcAuthTokenStore,
  IpcManagedWindow,
  IpcWindowRecord,
  IpcWindowRegistry,
  RunnerIpcBridge,
} from "../runner-ipc-bridge";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../windows/per-window-state";
import type {
  JsonValue,
  MarkedDraftMoveRequest,
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
  WindowSummary,
} from "../../../ipc-contracts/window-types";
import { shouldPreserveClosedWindowSnapshot } from "../windows-ipc";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import { FakeClock } from "../../desktop-state/__tests__/desktop-state-test-support";
import { savedLandingSends } from "../../desktop-state/__tests__/saved-landing-sends";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import { parseLandingDrafts } from "../../../ipc-contracts/window-state-parsers";
import { initialRouteForRestoredWindow } from "../../startup/window-initial-route";
import { FakeHostController } from "./fake-host-controller";

describe("shouldPreserveClosedWindowSnapshot", () => {
  it("prunes a deliberate mid-session close (not quitting, other windows remain)", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: false,
        remainingWindowCount: 2,
      }),
    ).toBe(false);
  });

  it("preserves the last-window close (Win/Linux window-all-closed race, macOS red-light close)", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: false,
        remainingWindowCount: 0,
      }),
    ).toBe(true);
  });

  it("preserves every closing window while quitting, even when others remain", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: true,
        remainingWindowCount: 2,
      }),
    ).toBe(true);
  });

  it("preserves a quit that also happens to close the last window", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: true,
        remainingWindowCount: 0,
      }),
    ).toBe(true);
  });
});

/**
 * `openDraftInNewWindow` (`RunnerHostInvoke.windowsRequestOpenDraftInNewWindow`)
 * coverage. Harness style copied verbatim from `runner-ipc.test.ts`'s Epic
 * open-in-new-window suite (`FakeWindowRegistry`, `buildWindow`, `sender`,
 * `FakeHost`/`FakeHostController` doubles, the `electron` module mock) - that
 * is the established pattern for driving `RunnerIpcBridge.install()` handlers
 * without a real Electron runtime, and the draft move is structurally the
 * same handler shape (source snapshot read, `windowRegistry.create` with a
 * `beforeLoad` seed, source patch, rollback-on-throw).
 */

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

interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

interface CapturingWindow extends IpcManagedWindow {
  readonly sentMessages: SentMessage[];
}

const windowRenameFault = vi.hoisted(() => ({
  path: "",
  unreadablePath: "",
  failNext: false,
  beforeFailure: null as (() => Promise<void>) | null,
  afterRetry: null as (() => void) | null,
}));

const remotePartitionStoreMocks = vi.hoisted(() => ({
  removeRemotePartitions: vi.fn(async () => undefined),
  renewRemotePartitionWriterId: vi.fn(async () => undefined),
}));

vi.mock(
  "../../browser-view/remote-network/remote-partition-store",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/remote-network/remote-partition-store")
      >();
    return {
      ...actual,
      removeRemotePartitions: remotePartitionStoreMocks.removeRemotePartitions,
      renewRemotePartitionWriterId:
        remotePartitionStoreMocks.renewRemotePartitionWriterId,
    };
  },
);

// Every case drives real, fsynced state-file writes; under a loaded machine
// that disk work alone can pass the default 5 s. Cases await each write's own
// completion, so this budget bounds disk time and is never a wait.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rename: typeof actual.rename = async (from, to) => {
    if (to !== windowRenameFault.path) return actual.rename(from, to);
    if (windowRenameFault.failNext) {
      windowRenameFault.failNext = false;
      await windowRenameFault.beforeFailure?.();
      throw Object.assign(new Error(`EIO: rollback rename failed at ${to}`), {
        code: "EIO",
      });
    }
    await actual.rename(from, to);
    windowRenameFault.afterRetry?.();
  };
  const readFile = async (
    path: Parameters<typeof actual.readFile>[0],
    options: Parameters<typeof actual.readFile>[1],
  ) => {
    if (path === windowRenameFault.unreadablePath)
      throw Object.assign(
        new Error(`EACCES: permission denied, open '${path}'`),
        { code: "EACCES" },
      );
    return actual.readFile(path, options);
  };
  const mocked = { ...actual, rename, readFile };
  return { ...mocked, default: mocked };
});

vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "1.0.0",
    getPath: (_key: string): string => "/tmp/traycer-desktop-test",
    on: (_event: string, _listener: unknown): void => undefined,
    off: (_event: string, _listener: unknown): void => undefined,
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
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => null),
  },
  webContents: { fromId: () => undefined },
  Notification: {
    isSupported: (): boolean => false,
  },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => true),
  },
  ipcRenderer: {
    invoke: (channel: string, input: unknown): Promise<unknown> =>
      draftWindowInvoke(channel, 101, input),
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

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

class FakeHost {
  private snapshot: DesktopPublishedHostSnapshot | null = null;
  pidMetadataFile = "/tmp/fake-traycer-host-windows-ipc/pid.json";
  identityEnrollmentFile =
    "/tmp/fake-traycer-host-windows-ipc/identity/enrollment.json";
  isDisposed = false;
  private readonly listeners = new Set<
    (snapshot: DesktopPublishedHostSnapshot | null) => void
  >();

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
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  async getRecentLogTail(_maxLines: number): Promise<string | null> {
    return null;
  }
}

function buildWindow(): CapturingWindow {
  const messages: SentMessage[] = [];
  return {
    sentMessages: messages,
    isDestroyed: () => false,
    isFocused: () => false,
    isVisible: () => true,
    show: () => undefined,
    focus: () => undefined,
    webContents: {
      send: (channel: string, payload: unknown): void => {
        messages.push({ channel, payload });
      },
    },
  };
}

/** Mirrors `runner-ipc.test.ts`'s `FakeWindowRegistry`, including the
 * `createFailure` knob the destination-throw test needs: `create()` always
 * runs `beforeLoad` (matching the real registry seeding the destination
 * BEFORE the window finishes loading) and only rejects afterward. */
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
  quitting = false;
  /**
   * Runs inside `create`, after `beforeLoad` - the stand-in for whatever the
   * SOURCE window does while the destination is still loading, which the real
   * `create` awaits.
   */
  duringCreate: (() => void) | null = null;
  duringForceClose: (() => void) | null = null;
  beforeDestinationLoad: (() => Promise<void>) | null = null;
  holdReturnFromCreate: Promise<void> | null = null;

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

  async create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void | Promise<void>) | null;
  }): Promise<string> {
    this.createCount += 1;
    this.initialRoutes.push(options.initialRoute);
    const windowId = `created-${this.createCount}`;
    this.add(windowId, 1000 + this.createCount, buildWindow());
    if (this.beforeDestinationLoad !== null) await this.beforeDestinationLoad();
    await options.beforeLoad?.(windowId);
    this.duringCreate?.();
    if (this.holdReturnFromCreate !== null) await this.holdReturnFromCreate;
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
    this.forceCloseRequests.push(windowId);
    this.duringForceClose?.();
    if (authorizeDestroy?.() === false) return Promise.resolve();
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

  on(_event: "change", listener: () => void): void {
    this.listeners.add(listener);
  }

  off(_event: "change", listener: () => void): void {
    this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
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

function buildDraft(id: string): PerWindowLandingDraft {
  return {
    id,
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    workspace: null,
    closed: null,
  };
}

function buildBridge(registry: FakeWindowRegistry) {
  return buildBridgeWithState(registry, new PerWindowState(null));
}

function setAccountSession(
  session: DesktopAuthSession,
  accountId: string,
  token: string,
  verified: boolean,
): void {
  const snapshot = {
    status: "signed-in" as const,
    token,
    profile: {
      userId: accountId,
      userName: `Account ${accountId}`,
      email: "synthetic test identity",
    },
    credentialVersion: 0,
  };
  if (verified) {
    session.setVerified(snapshot, session.beginSet());
  } else {
    session.set(snapshot);
  }
}

class SignOutTokenStore implements IpcAuthTokenStore {
  private readonly removalListeners = new Set<
    (removed: RemovedAccountCredentials) => void
  >();

  get(): Promise<StoredCredentials | null> {
    return Promise.resolve(null);
  }

  getSignInStorageLow(): boolean {
    return false;
  }

  subscribeSignInStorageLow(): () => void {
    return () => undefined;
  }

  signIn(): Promise<SignInSaveResult> {
    return Promise.resolve("saved");
  }

  rotate(): Promise<TokenRotateResult> {
    return Promise.resolve({
      outcome: "deleted",
      pair: null,
      rejection: null,
      diskPressure: null,
    });
  }

  delete(): Promise<void> {
    return Promise.resolve();
  }

  deleteIfToken(): Promise<"deleted" | "kept"> {
    return Promise.resolve("kept");
  }

  deleteIfAccount(): Promise<AccountCredentialDeletion> {
    return Promise.resolve({ kind: "absent" });
  }

  onCredentialRemoved(
    listener: (removed: RemovedAccountCredentials) => void,
  ): () => void {
    this.removalListeners.add(listener);
    return () => {
      this.removalListeners.delete(listener);
    };
  }

  emitRemoved(removed: RemovedAccountCredentials): void {
    for (const listener of [...this.removalListeners]) listener(removed);
  }

  subscribe(): () => void {
    return () => undefined;
  }

  migrateLegacyCredentials(): Promise<CredentialsMigrationOutcome> {
    return Promise.resolve("identity-unknown");
  }

  dispose(): void {
    this.removalListeners.clear();
  }
}

async function buildBridgeWithTokenStore(
  registry: FakeWindowRegistry,
  perWindowState: PerWindowState,
  authTokenStore: IpcAuthTokenStore | undefined,
) {
  const mod = await import("../register-runner-ipc");
  const session = new DesktopAuthSession();
  const bridge = new mod.RunnerIpcBridge({
    host: new FakeHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore,
    windowRegistry: registry,
    ownership: new EpicWindowOwnership(null),
    perWindowState,
    authSession: session,
    quitState: { isQuitting: () => registry.quitting },
  });
  return { bridge, perWindowState, session };
}

async function buildBridgeWithState(
  registry: FakeWindowRegistry,
  perWindowState: PerWindowState,
) {
  return buildBridgeWithTokenStore(registry, perWindowState, undefined);
}

const RUN_SETTINGS = "traycer-gui-app:composer-run-settings";
const ACCOUNT = "alice";
const PICK = {
  settings: {
    harnessId: "codex",
    model: "terra",
    ultracode: false,
    permissionMode: "supervised",
    reasoningEffort: "low",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  },
  followsDefault: false,
} as const;
const EMPTY_IMPORT = { kind: "complete", values: {} } as const;

function registerDurableDraftWindows(directory: string) {
  return registerDraftWindows(directory, false, true);
}

async function registerDraftWindowsWithTokenStore(
  directory: string,
  followImportIndex: boolean,
  verifiedSession: boolean,
  authTokenStore: IpcAuthTokenStore | undefined,
) {
  const filePath = join(directory, "desktop-windows.json");
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const snapshots = new DesktopStateStore({ filePath, logger });
  await snapshots.load();
  const indexClock = new FakeClock(Date.now());
  const preferences = new DesktopStateService({
    directory: join(directory, "preferences"),
    routes: DESKTOP_STATE_ROUTES,
    logger,
    fs: nodeDesktopStateFs,
    clock: followImportIndex ? indexClock : systemDesktopStateClock,
  });
  if (followImportIndex) {
    await preferences.load();
    snapshots.bindClearFence(preferences);
  }
  const registry = new FakeWindowRegistry();
  const source = buildWindow();
  registry.add("window-a", 101, source);
  const perWindowState = new PerWindowState(snapshots);
  const { bridge, session } = await buildBridgeWithTokenStore(
    registry,
    perWindowState,
    authTokenStore,
  );
  const accounts = new DesktopStateAdmissions(session);
  const stopFollowingLandingAccounts = perWindowState.followAccounts(accounts);
  const refreshVerifiedLanding = (): void => {
    if (session.get().verified) perWindowState.refreshLandingAccounts();
  };
  session.on("change", refreshVerifiedLanding);
  setAccountSession(session, ACCOUNT, "fixture", verifiedSession);
  bridge.install();
  bridge.installDesktopState(preferences, accounts, null);
  return {
    bridge,
    snapshots,
    preferences,
    indexClock,
    accounts,
    registry,
    source,
    perWindowState,
    session,
    stopFollowingLandingAccounts,
    stopRefreshingVerifiedLanding: () =>
      session.off("change", refreshVerifiedLanding),
  };
}

async function registerDraftWindows(
  directory: string,
  followImportIndex: boolean,
  verifiedSession: boolean,
) {
  return registerDraftWindowsWithTokenStore(
    directory,
    followImportIndex,
    verifiedSession,
    undefined,
  );
}

function draftWindowInvoke(
  channel: string,
  senderId: number,
  ...input: unknown[]
) {
  const handler = ipcMainState.handlers.get(channel);
  if (handler === undefined) throw new Error("Handler missing: " + channel);
  return Promise.resolve(handler(sender(senderId), ...input));
}

function landingSync(senderId: number, request: LandingSendsRequest): unknown {
  return syncFromWindow(RunnerHostSync.landingSends, senderId, request);
}

function syncFromWindow(
  channel: string,
  senderId: number,
  request: unknown,
): unknown {
  const handlers = ipcMainState.syncListeners.get(channel);
  if (handlers === undefined || handlers.size !== 1)
    throw new Error("Missing synchronous handler: " + channel);
  const event = {
    ...sender(senderId),
    sender: Object.assign(new EventEmitter(), { id: senderId }),
    returnValue: undefined,
  };
  for (const handler of handlers) handler(event, request);
  return event.returnValue;
}

function saveInitialChatOverIpc(senderId: number, epicId: string): string {
  const channel = RunnerHostSync.undeliveredSends;
  const name = "traycer-gui-app:initial-chat-handoffs";
  const key = undeliveredSendRecordKey(name, `${ACCOUNT}\u001f${epicId}`);
  const value = JSON.stringify({ userId: ACCOUNT, epicId, status: "pending" });
  expect(
    syncFromWindow(channel, senderId, { kind: "get", key: name }),
  ).toMatchObject({ kind: "value", revision: 0 });
  expect(
    syncFromWindow(channel, senderId, {
      kind: "write",
      clearRevision: 0,
      writes: [{ kind: "put", key, value, expected: null }],
    }),
  ).toMatchObject({ kind: "written", outcomes: ["written"] });
  expect(syncFromWindow(channel, senderId, { kind: "get", key })).toMatchObject(
    { kind: "value", value },
  );
  return key;
}

function allocateDraftId(senderId: number): string {
  const answer = landingSync(senderId, { kind: "allocate-draft" });
  if (
    typeof answer !== "object" ||
    answer === null ||
    !("draftId" in answer) ||
    typeof answer.draftId !== "string"
  )
    throw new Error("Expected a main-allocated draft");
  return answer.draftId;
}

function installLandingStore(
  directory: string,
  windows: FullDurableDraftWindows,
): LandingSendStore {
  const store = new LandingSendStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock: systemDesktopStateClock,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ledger: windows.preferences,
  });
  store.setAccountRetirementEvidence(() =>
    windows.preferences.sharedAccountRecordsReady(),
  );
  store.load();
  windows.perWindowState.bindDeliveredLandingDrafts(store);
  windows.bridge.installLandingSends(store, windows.perWindowState);
  return store;
}

async function loadDraftPicks(windows: AwaitedDraftWindows, senderId: number) {
  return draftWindowInvoke(RunnerHostInvoke.desktopStateLoadAccount, senderId, {
    accountId: ACCOUNT,
    admissionId: windows.accounts.current().admissionId,
    appliedClearRevision: windows.preferences.publishedClearRevision(),
    requestId: "load-window-account",
    importReport: EMPTY_IMPORT,
    emailImport: null,
  });
}

async function loadWindowAccount(
  windows: AwaitedDraftWindows,
  senderId: number,
  accountId: string,
  requestId: string,
) {
  const admission = windows.accounts.current();
  return draftWindowInvoke(RunnerHostInvoke.desktopStateLoadAccount, senderId, {
    accountId,
    admissionId: admission.admissionId,
    appliedClearRevision: windows.preferences.publishedClearRevision(),
    requestId,
    importReport: EMPTY_IMPORT,
    emailImport: null,
  });
}

function admittedWindowUpdate(
  windows: AwaitedDraftWindows,
  senderId: number,
  patch: PerWindowStatePatch,
) {
  const admission = windows.accounts.current();
  return draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, senderId, {
    ...patch,
    landingAdmissionId:
      patch.landingAdmissionId ??
      admission.writeAdmissionId ??
      admission.admissionId,
  });
}

function admittedDraftMove(
  windows: AwaitedDraftWindows,
  senderId: number,
  draftId: string,
) {
  const admission = windows.accounts.current();
  return draftWindowInvoke(
    RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
    senderId,
    draftId,
    admission.writeAdmissionId ?? admission.admissionId,
  );
}

interface AwaitedDraftWindows {
  readonly accounts: DesktopStateAdmissions;
  readonly preferences: DesktopStateService;
}

async function writeDraftPicks(
  windows: AwaitedDraftWindows,
  drafts: readonly string[],
): Promise<void> {
  await loadDraftPicks(windows, 101);
  for (const draftKey of drafts) {
    await expect(
      draftWindowInvoke(RunnerHostInvoke.desktopStateSetItem, 101, {
        requestId: "choose-model:" + draftKey,
        admissionId: windows.accounts.current().admissionId,
        clearRevision: 0,
        id: { key: RUN_SETTINGS, accountId: ACCOUNT },
        edit: {
          version: 2,
          fields: [],
          operation: { kind: "run-draft", draftKey, ...PICK },
        },
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
  }
}

async function closeDraftWindows(
  windows: FullDurableDraftWindows,
): Promise<void> {
  windows.bridge.dispose();
  windows.stopRefreshingVerifiedLanding();
  windows.stopFollowingLandingAccounts();
  windows.accounts.dispose();
  await windows.snapshots.flush();
  await windows.preferences.flush();
}

interface ReopenedLandingAccount {
  readonly state: PerWindowState;
  dispose(): void;
}

async function bindReopenedLandingAccount(
  store: DesktopStateStore,
  windowId: string,
  accountId: string,
): Promise<ReopenedLandingAccount> {
  const session = new DesktopAuthSession();
  setAccountSession(session, accountId, `reopened-${windowId}`, true);
  const accounts = new DesktopStateAdmissions(session);
  const state = new PerWindowState(store);
  const stopFollowing = state.followAccounts(accounts);
  const admission = accounts.current();
  if (
    !accounts.bind(
      windowId,
      admission.admissionId,
      accountId,
      admission.clearRevision ?? 0,
    ) ||
    !(await state.bindLandingAccount(
      windowId,
      accountId,
      admission.admissionId,
    ))
  ) {
    stopFollowing();
    accounts.dispose();
    throw new Error("reopened window account binding failed");
  }
  return {
    state,
    dispose: () => {
      stopFollowing();
      accounts.dispose();
    },
  };
}

type FullDurableDraftWindows = AwaitedDraftWindows & {
  readonly bridge: RunnerIpcBridge;
  readonly perWindowState: PerWindowState;
  readonly stopFollowingLandingAccounts: () => void;
  readonly stopRefreshingVerifiedLanding: () => void;
  readonly snapshots: DesktopStateStore;
  readonly session: DesktopAuthSession;
  readonly registry: FakeWindowRegistry;
  readonly indexClock: FakeClock;
};

async function installQuitTestImages(
  directory: string,
  windows: FullDurableDraftWindows,
): Promise<DraftImageStore> {
  const store = new DraftImageStore({
    directory: join(directory, "draft-images"),
    logger: { info: vi.fn(), warn: vi.fn() },
    ledger: windows.preferences,
    clock: systemDesktopStateClock,
  });
  await store.load();
  windows.bridge.installDraftImages(store);
  return store;
}

async function saveQuitTestDraft(
  windows: AwaitedDraftWindows,
  id: string,
  text: string,
  buffered: boolean,
) {
  const bytes = new TextEncoder().encode(text);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const draft: PerWindowLandingDraft = {
    ...buildDraft(id),
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text }] },
        { type: "imageAttachment", attrs: { hash } },
      ],
    },
  };
  expect(
    await draftWindowInvoke(
      RunnerHostInvoke.draftImagesPut,
      101,
      hash,
      bytes,
      0,
    ),
  ).toEqual({ kind: buffered ? "buffered" : "stored" });
  expect(
    await admittedWindowUpdate(windows, 101, {
      landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
      activeLandingDraftId: id,
      activeRoute: "/draft/" + id,
    }),
  ).toHaveProperty("revision");
  return { draft, hash, bytes };
}

async function releaseImportIndex({
  preferences,
  indexClock,
}: {
  readonly preferences: DesktopStateService;
  readonly indexClock: FakeClock;
}): Promise<void> {
  windowRenameFault.unreadablePath = "";
  if (preferences.unreadIndexRevision() === null) return;
  const recovered = Promise.withResolvers<void>();
  const stop = preferences.onChange(({ kind }) => {
    if (kind === "ledger-ready") recovered.resolve();
  });
  try {
    indexClock.advance(1_000);
    await recovered.promise;
  } finally {
    stop();
  }
}

function observedDraftEpoch(
  source: CapturingWindow,
  draftId: string,
): string | null {
  const payload = source.sentMessages.findLast(
    ({ channel }) => channel === RunnerHostEvent.perWindowStateChange,
  )?.payload;
  const rows =
    typeof payload === "object" &&
    payload !== null &&
    "landingDrafts" in payload
      ? parseLandingDrafts(payload.landingDrafts)
      : [];
  return rows.find((row) => row.id === draftId)?.ownershipEpoch ?? null;
}

const moveIntro = {
  kind: "factory",
  accountId: ACCOUNT,
  hostId: "host-a",
  openedAt: 1,
  badgeColor: "blue",
} as const;

function movingDocument() {
  const senderFrame = { parent: null };
  const contents = Object.assign(new EventEmitter(), {
    id: 101,
    mainFrame: senderFrame,
    isDestroyed: () => false,
  });
  return { sender: contents, senderFrame };
}

function forwardWitness(notice: unknown) {
  if (
    typeof notice !== "object" ||
    notice === null ||
    !("landingDraftMove" in notice) ||
    typeof notice.landingDraftMove !== "object" ||
    notice.landingDraftMove === null ||
    !("witnessId" in notice.landingDraftMove) ||
    typeof notice.landingDraftMove.witnessId !== "string"
  )
    throw new Error("Forward move evidence missing");
  return {
    ...notice.landingDraftMove,
    witnessId: notice.landingDraftMove.witnessId,
  };
}

async function checkMoveDisposition(
  windows: FullDurableDraftWindows,
  event: { sender: EventEmitter; senderFrame: object },
  request: MarkedDraftMoveRequest,
  witnessId: string,
  outcome: string,
  releaseCreate: (() => Promise<unknown>) | null,
): Promise<void> {
  const { snapshots } = windows;
  const { recoveryDraftId } = request;
  const handler = ipcMainState.handlers.get(
    RunnerHostInvoke.windowsFinishMarkedDraftMove,
  );
  if (handler === undefined) throw new Error("Move check missing");
  const finish = (value: unknown) => handler(event, request.attemptId, value);
  if (outcome === "no edit") {
    expect(await finish(null)).toBe(false);
    return;
  }
  const freshId =
    outcome === "different draft" ? allocateDraftId(101) : recoveryDraftId;
  const fresh = {
    ...buildDraft(freshId),
    content: null,
    closed: true,
    selection: { from: 2, to: 2 },
    deviceOnly: {
      intro: moveIntro,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "new" }],
          },
        ],
      },
    },
  };
  await admittedWindowUpdate(windows, 101, {
    landingDraftEdits: [{ kind: "create", draft: fresh, clearRevision: 0 }],
  });
  await snapshots.flush();
  expect(
    snapshots.durableWindowSnapshots()?.["window-a"]?.landingDrafts,
  ).toContainEqual(fresh);
  const { preferences } = windows;
  const pickState = (expected: unknown) =>
    preferences.checkPendingLandingRunPick(ACCOUNT, freshId, 0, (selection) =>
      isDeepStrictEqual(selection, expected),
    );
  const inherited = { ...PICK, followsDefault: true };
  const preset = outcome === "move" || outcome === "changed pick";
  if (preset) {
    await writeDraftPicks(windows, [freshId]);
    await preferences.flush();
  }
  expect(pickState(PICK)).toBe(preset ? "match" : "absent");
  const completion = {
    witnessId: outcome === "wrong witness" ? "unrelated" : witnessId,
    draft:
      outcome === "changed caret"
        ? { ...fresh, selection: { from: 1, to: 1 } }
        : fresh,
    runSelection:
      outcome === "rollback"
        ? null
        : outcome === "move"
          ? PICK
          : outcome === "invalid pick"
            ? { settings: {}, followsDefault: true }
            : inherited,
  };

  if (outcome === "reload before finish")
    event.sender.emit("did-start-navigation", {}, "app://index", false, true);
  if (outcome === "lost admission at finish")
    windows.accounts.renewCurrentAccount();

  const initialize = preferences.ensurePendingLandingRunPick.bind(preferences);
  const initializeSpy = vi
    .spyOn(preferences, "ensurePendingLandingRunPick")
    .mockImplementationOnce(async (...args) => {
      // Main observed absence. Let a real update win the serialized turn.
      if (outcome === "competing pick") {
        await writeDraftPicks(windows, [freshId]);
        await preferences.flush();
      }
      if (outcome === "source changed before initialization") {
        await admittedWindowUpdate(windows, 101, {
          landingDraftEdits: [
            {
              kind: "set",
              draftId: freshId,
              ownershipEpoch: null,
              fields: { closed: false },
              clearRevision: 0,
            },
          ],
        });
        await snapshots.flush();
      }
      await initialize(...args);
    });
  const rename = nodeDesktopStateFs.rename;
  const hash = credentialAccountHash(ACCOUNT);
  const settingsFile = `composer-run-settings.${hash}.json`;
  let replyDuringWrite: unknown;
  let secondClaim: unknown;
  let pickRenames = 0;
  let followupWindowSave: Promise<void> | null = null;
  let stopFollowup: (() => void) | null = null;
  const renameSpy = vi
    .spyOn(nodeDesktopStateFs, "rename")
    .mockImplementation(async (from, to) => {
      if (to.endsWith(settingsFile)) {
        pickRenames += 1;
        if (releaseCreate !== null) {
          replyDuringWrite = await releaseCreate();
          secondClaim = await finish(completion);
        }
        if (outcome === "reload during pick write")
          event.sender.emit(
            "did-start-navigation",
            {},
            "app://index",
            false,
            true,
          );
      }
      await rename(from, to);
    });
  try {
    const outstanding =
      outcome === "busy window file settles" ||
      outcome === "busy window file stays busy"
        ? snapshots.setWindowSnapshots({}, [], null)
        : null;
    stopFollowup =
      outcome === "busy window file stays busy"
        ? snapshots.onWindowFileSaved(() => {
            if (followupWindowSave !== null) return;
            followupWindowSave = snapshots.setWindowSnapshots({}, [], null);
          })
        : null;
    const answer = await finish(completion);
    if (outstanding !== null) await outstanding;
    const initialized =
      outcome === "finish before reply" ||
      outcome === "busy window file settles" ||
      // These saves leave the row as it is, so none of them can change the answer.
      outcome === "busy window file stays busy" ||
      outcome === "reload during pick write";
    const competing = outcome === "competing pick";
    if (releaseCreate !== null) {
      expect(replyDuringWrite).toMatchObject({
        result: "moved",
        windowId: "created-1",
      });
      expect(secondClaim).toBe(false);
    }
    expect(answer).toBe(
      outcome === "move" ||
        outcome === "rollback" ||
        outcome === "busy window file settles" ||
        outcome === "busy window file stays busy" ||
        releaseCreate !== null,
    );
    expect(pickRenames).toBe(initialized || competing ? 1 : 0);
    if (initialized) expect(pickState(inherited)).toBe("match");
    else if (preset || competing) expect(pickState(PICK)).toBe("match");
    else expect(pickState(inherited)).toBe("absent");
    if (outcome === "source changed before initialization") {
      expect(
        snapshots.durableWindowSnapshots()?.["window-a"]?.landingDrafts,
      ).toContainEqual({ ...fresh, closed: false });
    }

    // A corrected request cannot reuse a claimed attempt.
    expect(
      await finish({
        witnessId,
        draft: fresh,
        runSelection: outcome === "rollback" ? null : PICK,
      }),
    ).toBe(false);
  } finally {
    stopFollowup?.();
    renameSpy.mockRestore();
    initializeSpy.mockRestore();
    await followupWindowSave;
  }
}

function draftOpenHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
  );
  if (handler === undefined) {
    throw new Error("open-draft-in-new-window handler missing");
  }
  return handler;
}

// `buildBridgeWithState` loads the runner IPC graph on first use. Loading it
// once here keeps that cold load out of whichever case builds a bridge first.
beforeAll(async () => {
  await import("../register-runner-ipc");
}, 60_000);

beforeEach(() => {
  ipcMainState.handlers.clear();
  ipcMainState.syncListeners.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("account-bound epic tab moves", () => {
  it("keeps a tab only at its seeded destination when the account changes during create", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-epic-move-race-"));
    const windows = await registerDraftWindows(directory, true, true);
    const moved = { id: "tab-a", epicId: "epic-a", name: "Alpha" };
    const stayed = { id: "tab-b", epicId: "epic-b", name: "Beta" };
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [moved, stayed],
        activeTabId: moved.id,
        canvasByTabId: { [moved.id]: { layout: "split" } },
      });
      const seeded = vi.fn();
      windows.registry.duringCreate = () => {
        seeded(windows.snapshots.getWindowSnapshots());
        setAccountSession(windows.session, "account-b", "fixture-b", true);
      };
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
          101,
          moved.epicId,
          moved.name,
          moved.id,
        ),
      ).resolves.toEqual({ result: "queued-discard", windowId: "" });
      expect(seeded).toHaveBeenCalledWith(
        expect.objectContaining({
          "window-a": expect.objectContaining({
            epicTabs: [stayed],
            canvasByTabId: {},
          }),
          "created-1": expect.objectContaining({
            epicTabs: [moved],
            canvasByTabId: { [moved.id]: { layout: "split" } },
          }),
        }),
      );
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([]);
      expect(windows.perWindowState.get("created-1").epicTabs).toEqual([]);
      await loadWindowAccount(windows, 101, "account-b", "rebind-source-b");
      await loadWindowAccount(windows, 1001, "account-b", "rebind-dest-b");
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([]);
      expect(windows.perWindowState.get("created-1").epicTabs).toEqual([]);

      setAccountSession(windows.session, ACCOUNT, "fixture-a-return", true);
      await loadDraftPicks(windows, 101);
      await loadWindowAccount(windows, 1001, ACCOUNT, "return-destination-a");
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([stayed]);
      expect(windows.perWindowState.get("created-1").epicTabs).toEqual([moved]);
      expect(
        windows.perWindowState.get("created-1").canvasByTabId[moved.id],
      ).toEqual({ layout: "split" });
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("force-closes an unseeded destination window when the account changes before beforeLoad", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-epic-move-unseeded-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const moved = { id: "tab-a", epicId: "epic-a", name: "Alpha" };
    const stayed = { id: "tab-b", epicId: "epic-b", name: "Beta" };
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [moved, stayed],
        activeTabId: moved.id,
        canvasByTabId: { [moved.id]: { layout: "split" } },
      });
      windows.registry.beforeDestinationLoad = () => {
        setAccountSession(windows.session, "account-b", "fixture-b", true);
        return Promise.resolve();
      };
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
          101,
          moved.epicId,
          moved.name,
          moved.id,
        ),
      ).resolves.toEqual({ result: "queued-discard", windowId: "" });

      expect(windows.registry.forceCloseRequests).toEqual(["created-1"]);
      expect(windows.registry.getRecordById("created-1")).toBeNull();
      expect(windows.perWindowState.get("created-1").epicTabs).toEqual([]);
      expect(windows.bridge.ownership.getOwner(moved.id)).toBeNull();

      setAccountSession(windows.session, ACCOUNT, "fixture-a-return", true);
      await loadDraftPicks(windows, 101);
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([
        moved,
        stayed,
      ]);
      expect(windows.perWindowState.get("window-a").canvasByTabId).toEqual({
        [moved.id]: { layout: "split" },
      });
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rolls a seeded tab back to its source when destination creation fails", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-epic-move-rollback-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const moved = { id: "tab-a", epicId: "epic-a", name: "Alpha" };
    const stayed = { id: "tab-b", epicId: "epic-b", name: "Beta" };
    windows.registry.createFailure = new Error("destination load failed");
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [moved, stayed],
        activeTabId: moved.id,
        canvasByTabId: { [moved.id]: { layout: "split" } },
      });

      const move = draftWindowInvoke(
        RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
        101,
        moved.epicId,
        moved.name,
        moved.id,
      );
      await expect(move).resolves.toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      await windows.snapshots.flush();

      expect(windows.registry.forceCloseRequests).toEqual(["created-1"]);
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([
        moved,
        stayed,
      ]);
      expect(windows.perWindowState.get("window-a").canvasByTabId).toEqual({
        [moved.id]: { layout: "split" },
      });
      expect(windows.perWindowState.get("created-1").epicTabs).toEqual([]);
      expect(windows.perWindowState.get("created-1").canvasByTabId).toEqual({});
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("restores a still-admitted source when a closed destination rejects without its force-close callback", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-epic-close-during-load-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const moved = { id: "tab-a", epicId: "epic-a", name: "Alpha" };
    const stayed = { id: "tab-b", epicId: "epic-b", name: "Beta" };
    windows.registry.createFailure = new Error("destination load failed");
    const realForceClose = windows.registry.forceCloseById.bind(
      windows.registry,
    );
    vi.spyOn(windows.registry, "forceCloseById").mockImplementation(
      async (windowId, authorizeDestroy) => {
        windows.registry.forceCloseRequests.push(windowId);
        // Electron may report the native close while load is still pending.
        // Its later force-close then has no live record and skips authorization.
        if (windows.registry.getRecordById(windowId) === null) return;
        await realForceClose(windowId, authorizeDestroy);
      },
    );
    let ownerAfterNativeClose: string | null | undefined;
    windows.registry.duringCreate = () => {
      void windows.registry.closeById("created-1").then(() => {
        ownerAfterNativeClose = windows.bridge.ownership.getOwner(moved.id);
      });
    };
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [moved, stayed],
        activeTabId: moved.id,
        canvasByTabId: { [moved.id]: { layout: "split" } },
      });
      expect(
        windows.bridge.ownership.claim(moved.id, moved.epicId, "window-a"),
      ).toEqual({ ok: true });

      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
          101,
          moved.epicId,
          moved.name,
          moved.id,
        ),
      ).resolves.toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      await windows.snapshots.flush();

      expect(windows.registry.forceCloseRequests).toEqual(["created-1"]);
      expect(ownerAfterNativeClose).toBeNull();
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([
        moved,
        stayed,
      ]);
      expect(windows.perWindowState.get("window-a").canvasByTabId).toEqual({
        [moved.id]: { layout: "split" },
      });
      expect(windows.bridge.ownership.getOwner(moved.id)).toBe("window-a");
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("clears a failed destination snapshot when a native close during quit skips close-time deletion before rollback", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-epic-close-during-quit-load-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const moved = { id: "tab-a", epicId: "epic-a", name: "Alpha" };
    const stayed = { id: "tab-b", epicId: "epic-b", name: "Beta" };
    windows.registry.createFailure = new Error("destination load failed");
    const realForceClose = windows.registry.forceCloseById.bind(
      windows.registry,
    );
    vi.spyOn(windows.registry, "forceCloseById").mockImplementation(
      async (windowId, authorizeDestroy) => {
        windows.registry.forceCloseRequests.push(windowId);
        if (windows.registry.getRecordById(windowId) === null) return;
        await realForceClose(windowId, authorizeDestroy);
      },
    );
    let destinationTabsAfterQuitClose:
      | PerWindowSnapshot["epicTabs"]
      | undefined;
    let ownerAfterQuitClose: string | null | undefined;
    windows.registry.duringCreate = () => {
      // Simulate quit beginning before the native close so onWindowRegistryChange
      // releases ownership without deleting the seeded destination snapshot.
      windows.registry.quitting = true;
      void windows.registry.closeById("created-1");
      destinationTabsAfterQuitClose =
        windows.snapshots.getWindowSnapshots()["created-1"]?.epicTabs;
      ownerAfterQuitClose = windows.bridge.ownership.getOwner(moved.id);
    };
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [moved, stayed],
        activeTabId: moved.id,
        canvasByTabId: { [moved.id]: { layout: "split" } },
      });
      expect(
        windows.bridge.ownership.claim(moved.id, moved.epicId, "window-a"),
      ).toEqual({ ok: true });

      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.windowsRequestOpenEpicInNewWindow,
          101,
          moved.epicId,
          moved.name,
          moved.id,
        ),
      ).resolves.toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      await windows.snapshots.flush();

      expect(windows.registry.forceCloseRequests).toEqual(["created-1"]);
      expect(destinationTabsAfterQuitClose).toEqual([moved]);
      expect(ownerAfterQuitClose).toBeNull();
      expect(windows.perWindowState.get("window-a").epicTabs).toEqual([
        moved,
        stayed,
      ]);
      expect(windows.perWindowState.get("window-a").canvasByTabId).toEqual({
        [moved.id]: { layout: "split" },
      });
      expect(windows.bridge.ownership.getOwner(moved.id)).toBe("window-a");
      expect(windows.perWindowState.get("created-1").epicTabs).toEqual([]);
      expect(windows.perWindowState.get("created-1").canvasByTabId).toEqual({});
      expect(
        windows.snapshots.getWindowSnapshots()["created-1"],
      ).toBeUndefined();
      expect(
        windows.snapshots
          .getRestorableWindowEntries()
          .map(({ windowId }) => windowId),
      ).toEqual(["window-a"]);

      const windowsPath = join(directory, "desktop-windows.json");
      const saved = JSON.parse(await readFile(windowsPath, "utf8"));
      expect(Object.hasOwn(saved.windows, "created-1")).toBe(false);
      expect(
        Object.hasOwn(
          saved.landingByAccount[credentialAccountHash(ACCOUNT)].windows,
          "created-1",
        ),
      ).toBe(false);
      expect(
        saved.landingByAccount[credentialAccountHash(ACCOUNT)].windows[
          "window-a"
        ].tasks,
      ).toMatchObject({
        epicTabs: [moved, stayed],
        canvasByTabId: { [moved.id]: { layout: "split" } },
      });

      const reopenedStore = new DesktopStateStore({
        filePath: windowsPath,
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await reopenedStore.load();
      const reopened = await bindReopenedLandingAccount(
        reopenedStore,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(
          reopenedStore
            .getRestorableWindowEntries()
            .map(({ windowId }) => windowId),
        ).toEqual(["window-a"]);
        expect(reopened.state.get("window-a").epicTabs).toEqual([
          moved,
          stayed,
        ]);
        expect(reopenedStore.getWindowSnapshots()["created-1"]).toBeUndefined();
      } finally {
        reopened.dispose();
        await reopenedStore.flush();
      }
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("ownership IPC window admission", () => {
  it("hides mounted ownership from an unbound window and scopes its writes to admission", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-ownership-window-admission-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const windowB = buildWindow();
    try {
      await loadDraftPicks(windows, 101);
      windows.registry.add("window-b", 202, windowB);
      const admissionId = windows.accounts.current().admissionId;

      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipClaim,
          101,
          "tab-a",
          "epic-a",
          admissionId,
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(windows.bridge.ownership.getOwner("tab-a")).toBe("window-a");

      expect(
        await draftWindowInvoke(
          RunnerHostInvoke.ownershipSnapshot,
          202,
          admissionId,
        ),
      ).toBeNull();
      windowB.sentMessages.length = 0;
      windows.bridge.replayCurrentStateToWindow("window-b");
      expect(
        windowB.sentMessages.filter(
          ({ channel }) => channel === RunnerHostEvent.ownershipChange,
        ),
      ).toEqual([{ channel: RunnerHostEvent.ownershipChange, payload: [] }]);

      const focus = vi.spyOn(windows.registry, "focusById");
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipClaim,
          202,
          "unowned-tab",
          "unowned-epic",
          admissionId,
        ),
      ).resolves.toEqual({ ok: false, unadmitted: true });
      await draftWindowInvoke(
        RunnerHostInvoke.ownershipClaim,
        202,
        "tab-a",
        "epic-a",
        admissionId,
      );
      await draftWindowInvoke(
        RunnerHostInvoke.ownershipRelease,
        202,
        "tab-a",
        admissionId,
      );
      expect(windows.bridge.ownership.getOwner("unowned-tab")).toBeNull();
      expect(windows.bridge.ownership.getOwner("tab-a")).toBe("window-a");
      expect(focus).not.toHaveBeenCalled();

      windowB.sentMessages.length = 0;
      await draftWindowInvoke(
        RunnerHostInvoke.ownershipClaim,
        101,
        "tab-b",
        "epic-b",
        admissionId,
      );
      expect(
        windowB.sentMessages.filter(
          ({ channel }) => channel === RunnerHostEvent.ownershipChange,
        ),
      ).toEqual([{ channel: RunnerHostEvent.ownershipChange, payload: [] }]);
      expect(
        await draftWindowInvoke(
          RunnerHostInvoke.ownershipSnapshot,
          101,
          admissionId,
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tabId: "tab-a", epicId: "epic-a" }),
          expect.objectContaining({ tabId: "tab-b", epicId: "epic-b" }),
        ]),
      );

      await loadDraftPicks(windows, 202);
      expect(
        await draftWindowInvoke(
          RunnerHostInvoke.ownershipSnapshot,
          202,
          admissionId,
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tabId: "tab-a", epicId: "epic-a" }),
          expect.objectContaining({ tabId: "tab-b", epicId: "epic-b" }),
        ]),
      );
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("answers a release refused for a stale admission, and a release sent again under the current one frees the tab for another window", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-ownership-stale-release-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    windows.registry.add("window-b", 202, buildWindow());
    try {
      await loadDraftPicks(windows, 101);
      const claimedUnder = windows.accounts.current().admissionId;
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipClaim,
          101,
          "tab-a",
          "epic-a",
          claimedUnder,
        ),
      ).resolves.toEqual({ ok: true });

      windows.accounts.renewCurrentAccount();
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipRelease,
          101,
          "tab-a",
          claimedUnder,
        ),
      ).resolves.toEqual({ released: false });
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipSnapshot,
          101,
          claimedUnder,
        ),
      ).resolves.toBeNull();
      await loadDraftPicks(windows, 202);
      const current = windows.accounts.current().admissionId;
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipClaim,
          202,
          "tab-a",
          "epic-a",
          current,
        ),
      ).resolves.toEqual({ ok: false, currentOwner: "window-a" });

      await loadWindowAccount(windows, 101, ACCOUNT, "rebind-after-renewal");
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipRelease,
          101,
          "tab-a",
          current,
        ),
      ).resolves.toEqual({ released: true });
      await expect(
        draftWindowInvoke(
          RunnerHostInvoke.ownershipClaim,
          202,
          "tab-a",
          "epic-a",
          current,
        ),
      ).resolves.toEqual({ ok: true });
      expect(windows.bridge.ownership.getOwner("tab-a")).toBe("window-b");
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("openDraftInNewWindow (windowsRequestOpenDraftInNewWindow)", () => {
  it.each([
    "move",
    "rollback",
    "rollback after failed write",
    "rollback after finish",
    "rollback then edit",
    "rollback then reload",
    "reload",
    "revoked admission",
    "stale epoch",
    "different Clear revision",
    "occupied recovery ID",
    "throw after acceptance",
    "no edit",
    "different draft",
    "busy window file settles",
    "busy window file stays busy",
    "changed caret",
    "changed pick",
    "finish before reply",
    "competing pick",
    "source changed before initialization",
    "reload during pick write",
    "invalid pick",
    "wrong witness",
    "lost admission at finish",
    "reload before finish",
  ] as const)(
    "limits the accepted marked draft to the moving document (%s)",
    async (outcome) => {
      const directory = await mkdtemp(join(tmpdir(), "traycer-marked-move-"));
      const windows = await registerDraftWindows(directory, true, true);
      const landing = installLandingStore(directory, windows);
      const { registry, source, snapshots, perWindowState } = windows;
      const { sender: contents, senderFrame } = movingDocument();
      let draftId: string;
      const runSettingsKey = "existing-pick";
      const intro = moveIntro;
      const accepted = {
        deviceOnly: {
          intro,
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "later" }] },
            ],
          },
        },
        selection: { from: 4, to: 4 },
      };
      const ownershipMessages = () =>
        source.sentMessages.flatMap(({ channel, payload }) =>
          channel === RunnerHostEvent.perWindowStateChange &&
          typeof payload === "object" &&
          payload !== null &&
          "landingDraftOwnershipChange" in payload &&
          payload.landingDraftOwnershipChange === draftId
            ? [payload]
            : [],
        );
      const destination: PerWindowSnapshot[] = [];
      const onTransfer = ({
        windowId,
        snapshot,
      }: PerWindowStateChange): void => {
        if (
          windowId === "created-1" &&
          snapshot.landingDraftOwnershipChange === draftId
        )
          destination.push(snapshot);
      };
      perWindowState.on("change", onTransfer);
      let beforeReply: readonly unknown[] = [];
      let movedOnDisk = false;
      let firstAfterSave = 0;
      const stop = snapshots.onWindowFileSaved(() => {
        if (
          movedOnDisk ||
          !snapshots
            .getWindowSnapshots()
            ["created-1"]?.landingDrafts.some(({ id }) => id === draftId)
        )
          return;
        movedOnDisk = true;
        firstAfterSave = source.sentMessages.length;
        if (outcome === "revoked admission") {
          windows.accounts.renewCurrentAccount();
          return;
        }
        // The next window-file write is the rollback's first write.
        if (outcome === "rollback after failed write") {
          windowRenameFault.path = join(directory, "desktop-windows.json");
          windowRenameFault.failNext = true;
        }
        // Reload can reuse the frame. In-page navigation keeps the document.
        contents.emit(
          "did-start-navigation",
          {},
          "app://index",
          outcome !== "reload",
          true,
        );
      });
      try {
        await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
          kind: "loaded",
        });
        draftId = allocateDraftId(101);
        const recoveryDraftId = allocateDraftId(101);
        const request = {
          attemptId: "marked-attempt",
          recoveryDraftId,
          ownershipEpoch: outcome === "stale epoch" ? "previous" : null,
          clearRevision: outcome === "different Clear revision" ? 1 : 0,
        };
        await admittedWindowUpdate(windows, 101, {
          landingDrafts: [
            {
              ...buildDraft(draftId),
              content: null,
              deviceOnly: { intro, content: { type: "doc" } },
              runSettingsKey,
            },
            ...(outcome === "occupied recovery ID"
              ? [buildDraft(recoveryDraftId)]
              : []),
          ],
        });
        registry.beforeDestinationLoad = async () => {
          await loadDraftPicks(windows, 1001);
          // This edit reaches main after the request but before acceptance.
          await admittedWindowUpdate(windows, 101, {
            landingDraftEdits: [
              {
                kind: "set",
                draftId,
                ownershipEpoch: null,
                clearRevision: 0,
                fields: accepted,
              },
            ],
          });
        };
        registry.duringCreate = () => {
          beforeReply = ownershipMessages();
        };
        if (outcome.startsWith("rollback"))
          registry.createFailure = new Error("destination load failed");
        const admission = windows.accounts.current();
        const changed: Promise<unknown>[] = [];
        if (
          outcome === "rollback then edit" ||
          outcome === "rollback then reload"
        ) {
          registry.duringForceClose = () => {
            if (outcome === "rollback then reload") {
              contents.emit(
                "did-start-navigation",
                {},
                "app://index",
                false,
                true,
              );
              return;
            }
            const restored = perWindowState.get("window-a").landingDrafts[0];
            if (restored?.ownershipEpoch === undefined)
              throw new Error("Missing rollback owner");
            const edit = perWindowState.update("window-a", {
              landingAdmissionId:
                admission.writeAdmissionId ?? admission.admissionId,
              landingDraftEdits: [
                {
                  kind: "set",
                  draftId,
                  ownershipEpoch: restored.ownershipEpoch,
                  fields: { selection: { from: 1, to: 1 } },
                  clearRevision: 0,
                },
              ],
            });
            void edit.catch(() => undefined);
            changed.push(edit);
          };
        }
        const invoke = () =>
          draftOpenHandler()(
            { sender: contents, senderFrame },
            draftId,
            admission.writeAdmissionId ?? admission.admissionId,
            request,
          );
        if (outcome === "rollback after finish") {
          const published = Promise.withResolvers<void>();
          const release = Promise.withResolvers<void>();
          registry.holdReturnFromCreate = release.promise;
          registry.duringCreate = published.resolve;
          const reply = Promise.resolve(invoke());
          try {
            await Promise.race([published.promise, reply]);
            const evidence = forwardWitness(ownershipMessages()[0]);
            await checkMoveDisposition(
              windows,
              { sender: contents, senderFrame },
              request,
              evidence.witnessId,
              "move",
              null,
            );
            release.resolve();
            const result = await reply;
            const restored = perWindowState
              .get("window-a")
              .landingDrafts.find((row) => row.id === draftId);
            expect(restored?.ownershipEpoch).toEqual(expect.any(String));
            expect(result).toEqual({
              result: "rolled-back",
              windowId: "window-a",
              landingDraftMove: evidence,
              ownershipEpoch: restored?.ownershipEpoch,
            });
            expect(contents.eventNames()).toEqual([]);
          } finally {
            release.resolve();
            await reply;
          }
          return;
        }
        if (outcome === "finish before reply") {
          const published = Promise.withResolvers<void>();
          const release = Promise.withResolvers<void>();
          registry.holdReturnFromCreate = release.promise;
          registry.duringCreate = published.resolve;
          const reply = Promise.resolve(invoke());
          try {
            await Promise.race([published.promise, reply]);
            const evidence = forwardWitness(ownershipMessages()[0]);
            await checkMoveDisposition(
              windows,
              { sender: contents, senderFrame },
              request,
              evidence.witnessId,
              outcome,
              () => {
                release.resolve();
                return reply;
              },
            );
            expect(contents.eventNames()).toEqual([]);
          } finally {
            release.resolve();
            await reply;
          }
          return;
        }
        if (outcome === "throw after acceptance") {
          const move = perWindowState.moveLandingDraft.bind(perWindowState);
          const fault = vi
            .spyOn(perWindowState, "moveLandingDraft")
            .mockImplementationOnce((...args) => {
              move(...args);
              throw new Error("lost transfer result");
            });
          try {
            const answer = await invoke();
            await snapshots.flush();
            expect(
              snapshots.durableWindowSnapshots()?.["created-1"]?.landingDrafts,
            ).toMatchObject([{ id: draftId, ...accepted }]);
            expect(answer).toMatchObject({
              runnerHostFault: { name: "Error" },
            });
            expect(answer).not.toHaveProperty("notTransferredAttemptId");
            expect(contents.eventNames()).toEqual([]);
          } finally {
            fault.mockRestore();
          }
          return;
        }
        const result = await invoke();
        await Promise.all(changed);
        if (outcome === "different Clear revision") {
          // Refused before any transfer: main attests it, so the source
          // releases what the move held.
          expect(result).toEqual({
            result: "not-found",
            windowId: "",
            notTransferredAttemptId: request.attemptId,
          });
          expect(registry.createCount).toBe(0);
          expect(perWindowState.get("window-a").landingDrafts).toMatchObject([
            { id: draftId, deviceOnly: { intro, content: { type: "doc" } } },
          ]);
          expect(contents.eventNames()).toEqual([]);
          return;
        }
        if (outcome === "stale epoch" || outcome === "occupied recovery ID") {
          expect(result).toEqual({
            result: "not-found",
            windowId: "",
            notTransferredAttemptId: request.attemptId,
          });
          expect(ownershipMessages()).toEqual([]);
          expect(perWindowState.get("window-a").landingDrafts).toMatchObject([
            { id: draftId, ...accepted },
            ...(outcome === "occupied recovery ID"
              ? [{ id: recoveryDraftId }]
              : []),
          ]);
          expect(contents.eventNames()).toEqual([]);
          return;
        }

        expect(movedOnDisk).toBe(true);
        if (outcome === "revoked admission") {
          expect(result).toEqual({ result: "not-found", windowId: "" });
          const notice = source.sentMessages
            .slice(firstAfterSave)
            .find(
              ({ channel }) => channel === RunnerHostEvent.perWindowStateChange,
            );
          expect(notice?.payload).toMatchObject({
            landingAccountChanged: true,
            landingDrafts: [],
            landingRoutePending: true,
          });
          expect(notice?.payload).not.toHaveProperty("landingDraftMove");
          expect(ownershipMessages()).toEqual([]);
          expect(contents.eventNames()).toEqual([]);
          return;
        }
        expect(destination[0]).toMatchObject({
          landingDrafts: [{ id: draftId, ...accepted, runSettingsKey }],
        });
        for (const snapshot of destination)
          expect(snapshot).not.toHaveProperty("landingDraftMove");
        expect(beforeReply).toMatchObject([{ landingDrafts: [] }]);
        if (outcome === "reload") {
          expect(beforeReply[0]).not.toHaveProperty("landingDraftMove");
          expect(result).toEqual({ result: "not-found", windowId: "" });
        } else {
          const evidence = forwardWitness(beforeReply[0]);
          const { witnessId } = evidence;
          const witness = {
            attemptId: request.attemptId,
            witnessId,
            ...accepted,
            runSettingsKey,
          };
          expect(evidence).toEqual(witness);
          expect(witnessId).not.toEqual(request.attemptId);
          if (outcome.startsWith("rollback")) {
            const restored = perWindowState.get("window-a").landingDrafts[0];
            const epoch = restored?.ownershipEpoch;
            expect(epoch).toEqual(expect.any(String));
            expect(epoch).not.toBe(
              destination[0]?.landingDrafts[0]?.ownershipEpoch,
            );
            if (outcome === "rollback after failed write") {
              expect(result).toEqual({
                result: "rolled-back",
                windowId: "window-a",
                landingDraftMove: witness,
                ownershipEpoch: epoch,
              });
              return;
            }
            const rollback = ownershipMessages()[1];
            expect(rollback).toMatchObject({
              landingDrafts: [
                { id: draftId, ...accepted, ownershipEpoch: epoch },
              ],
            });
            expect(rollback).not.toHaveProperty("landingDraftMove");
            if (outcome === "rollback then reload") {
              expect(registry.forceCloseRequests).toContain("created-1");
              expect(result).toMatchObject({
                runnerHostFault: { name: "Error" },
              });
              expect(result).not.toHaveProperty("landingDraftMove");
              expect(result).not.toHaveProperty("ownershipEpoch");
              expect(contents.eventNames()).toEqual([]);
              return;
            }
            // The edit while the destination closes rewrites the restored
            // row; it is still the restored incarnation, so the answer stands.
            if (outcome === "rollback then edit") {
              expect(registry.forceCloseRequests).toContain("created-1");
              expect(restored?.selection).toEqual({ from: 1, to: 1 });
            }
            expect(result).toEqual({
              result: "rolled-back",
              windowId: "window-a",
              landingDraftMove: witness,
              ownershipEpoch: epoch,
            });
          } else {
            expect(result).toEqual({
              result: "moved",
              windowId: "created-1",
              landingDraftMove: witness,
            });
          }

          await checkMoveDisposition(
            windows,
            { sender: contents, senderFrame },
            request,
            witnessId,
            outcome === "rollback then edit" ? "rollback" : outcome,
            null,
          );
        }
        expect(contents.eventNames()).toEqual([]);
        const later = await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          101,
        );
        expect(later).toMatchObject({ landingDrafts: expect.any(Array) });
        expect(later).not.toHaveProperty("landingDraftMove");
        await snapshots.flush();
        const file = await readFile(
          join(directory, "desktop-windows.json"),
          "utf8",
        );
        expect(file).not.toContain(request.attemptId);
        expect(file).not.toContain("landingDraftMove");
      } finally {
        windowRenameFault.path = "";
        windowRenameFault.failNext = false;
        stop();
        perWindowState.off("change", onTransfer);
        landing.dispose();
        await closeDraftWindows(windows);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("revokes live send ownership on navigation before the same window can dispatch again", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-live-document-"));
    const windows = await registerDraftWindows(directory, true, true);
    const landing = installLandingStore(directory, windows);
    windows.registry.add("window-b", 202, buildWindow());
    const document = movingDocument();
    const scope = {
      accountId: ACCOUNT,
      hostId: "host",
      epicId: "task",
      chatId: "chat",
    };
    const request = {
      kind: "track-chat-draft-send" as const,
      send: {
        ...scope,
        messageId: "a",
        clientActionId: "send-a",
        drafts: [],
        submissionFingerprint: "a".repeat(64),
        live: {
          payload: "captured",
          journal: null,
          deadlineAt: Date.now() + 2000,
        },
      },
    };
    try {
      const handlers = ipcMainState.syncListeners.get(
        RunnerHostSync.landingSends,
      );
      if (!handlers || handlers.size !== 1)
        throw Error("missing synchronous send handler");
      const event = { ...document, returnValue: undefined };
      for (const handler of handlers) handler(event, request);
      expect(event.returnValue).toMatchObject({
        kind: "chat-draft-send-tracked",
        version: 0,
      });
      expect(
        landingSync(202, { kind: "read-live-chat-sends", scope }),
      ).toMatchObject({ sends: [] });
      document.sender.emit("did-navigate");
      expect(landingSync(101, request)).toMatchObject({
        kind: "chat-send-taken",
      });
      expect(
        landingSync(202, { kind: "read-live-chat-sends", scope }),
      ).toMatchObject({ sends: [{ messageId: "a", payload: "captured" }] });
      expect(
        landingSync(202, {
          ...request,
          send: { ...request.send, messageId: "b", clientActionId: "send-b" },
        }),
      ).toMatchObject({ kind: "chat-send-blocked" });
    } finally {
      landing.dispose();
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("attests a marked move refused for a stale admission, and the next request moves", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-stale-move-"));
    const windows = await registerDraftWindows(directory, true, true);
    const landing = installLandingStore(directory, windows);
    const event = movingDocument();
    try {
      await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
        kind: "loaded",
      });
      const draftId = allocateDraftId(101);
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: [
          {
            ...buildDraft(draftId),
            content: null,
            deviceOnly: { intro: moveIntro, content: { type: "doc" } },
          },
        ],
      });
      const admission = windows.accounts.current();
      const admissionId = admission.writeAdmissionId ?? admission.admissionId;
      const marked = (attemptId: string) => ({
        attemptId,
        recoveryDraftId: allocateDraftId(101),
        ownershipEpoch: null,
        clearRevision: 0,
      });
      expect(
        await draftOpenHandler()(
          event,
          draftId,
          admissionId + 1,
          marked("stale"),
        ),
      ).toEqual({
        result: "not-found",
        windowId: "",
        notTransferredAttemptId: "stale",
      });
      expect(windows.registry.createCount).toBe(0);
      expect(
        windows.perWindowState.get("window-a").landingDrafts,
      ).toMatchObject([{ id: draftId }]);
      // The refused attempt holds nothing: the admitted request moves.
      expect(
        await draftOpenHandler()(
          event,
          draftId,
          admissionId,
          marked("admitted"),
        ),
      ).toMatchObject({
        result: "moved",
        landingDraftMove: { attemptId: "admitted" },
      });
    } finally {
      event.sender.emit("render-process-gone");
      landing.dispose();
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("bounds lost move dispositions without evicting an active attempt", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-lost-move-"));
    const windows = await registerDraftWindows(directory, true, true);
    const landing = installLandingStore(directory, windows);
    const event = movingDocument();
    try {
      await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
        kind: "loaded",
      });
      const requests = Array.from({ length: 9 }, (_, index) => ({
        draftId: allocateDraftId(101),
        marked: {
          attemptId: "missed-" + index,
          recoveryDraftId: allocateDraftId(101),
          ownershipEpoch: null,
          clearRevision: 0,
        },
      }));
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: requests.map(({ draftId }) => ({
          ...buildDraft(draftId),
          content: null,
          deviceOnly: { intro: moveIntro, content: { type: "doc" } },
        })),
      });
      const admission = windows.accounts.current();
      const move = (index: number) => {
        const request = requests[index];
        if (request === undefined) throw new Error("Missing move");
        return draftOpenHandler()(
          event,
          request.draftId,
          admission.writeAdmissionId ?? admission.admissionId,
          request.marked,
        );
      };
      for (let i = 0; i < 8; i += 1) {
        expect(await move(i)).toMatchObject({
          result: "moved",
          landingDraftMove: { attemptId: "missed-" + i },
        });
      }
      // Repeating an outstanding attempt cannot attest a refusal, even
      // though the original row has already left the source.
      expect(await move(0)).toEqual({ result: "not-found", windowId: "" });
      expect(await move(8)).toEqual({
        result: "not-found",
        windowId: "",
        notTransferredAttemptId: "missed-8",
      });
      expect(windows.registry.createCount).toBe(8);
      const finish = ipcMainState.handlers.get(
        RunnerHostInvoke.windowsFinishMarkedDraftMove,
      );
      if (finish === undefined) throw new Error("Move check missing");
      await finish(event, "missed-0", null);
      expect(await move(8)).toMatchObject({
        result: "moved",
        landingDraftMove: { attemptId: "missed-8" },
      });
      event.sender.emit("render-process-gone");
      expect(event.sender.eventNames()).toEqual([]);
    } finally {
      landing.dispose();
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    "before notice",
    "after rollback",
    "pending retirement",
    "unrelated hold",
    "new admission",
    "after Clear",
  ] as const)(
    "retires only the submitted desktop incarnation (%s)",
    async (phase) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-confirmed-move-"),
      );
      const windows = await registerDraftWindows(directory, true, true);
      const {
        perWindowState: state,
        accounts,
        snapshots,
        preferences,
      } = windows;
      const landing = installLandingStore(directory, windows);
      landing.bindDraftAccountSession(windows.session);
      state.followAcceptedClear(() => preferences.publishedClearRevision());
      let notices = 0;
      const observe = ({ windowId, snapshot }: PerWindowStateChange): void => {
        if (
          windowId === "window-a" &&
          snapshot.landingDraftOwnershipChange !== undefined
        )
          notices++;
      };
      state.on("change", observe);
      try {
        windows.registry.add("window-b", 202, buildWindow());
        for (const senderId of [101, 202])
          await expect(
            loadDraftPicks(windows, senderId),
          ).resolves.toMatchObject({
            kind: "loaded",
          });
        const draftId = allocateDraftId(101);
        const row = {
          ...buildDraft(draftId),
          content: null,
          deviceOnly: { intro: moveIntro, content: { type: "doc" } },
        };
        await admittedWindowUpdate(windows, 101, { landingDrafts: [row] });
        await snapshots.flush();
        expect(state.get("window-a").landingDrafts).toMatchObject([row]);
        const admission = accounts.current();
        const original = {
          kind: "row",
          ownershipEpoch: null,
          writeAdmissionId: admission.writeAdmissionId ?? admission.admissionId,
          clearRevision: preferences.publishedClearRevision(),
        } as const;
        const receipt = {
          kind: "retire-draft",
          draftId,
          clearRevision: original.clearRevision,
          confirmedAccountId: ACCOUNT,
          deleteTarget: null,
          hostDeleted: false,
          hostDelivered: true,
        } as const;
        const submitted = { ...receipt, confirmedSource: original };
        if (phase === "after Clear") {
          expect(
            landingSync(101, {
              ...receipt,
              confirmedSource: { ...original, kind: "after-clear" },
            }),
          ).toMatchObject({ kind: "unavailable" });
          await preferences.clear({ requestId: "clear-while-submitting" });
          expect(preferences.publishedClearRevision()).toBeGreaterThan(
            original.clearRevision,
          );
          expect(state.get("window-a").landingDrafts).toEqual([]);
          expect(landingSync(101, submitted)).toMatchObject({
            kind: "unavailable",
          });
          expect(
            landingSync(101, {
              ...receipt,
              confirmedSource: { ...original, kind: "after-clear" },
            }),
          ).toMatchObject({ kind: "draft-retired" });
          return;
        }
        if (phase === "new admission") {
          accounts.renewCurrentAccount();
          await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
            kind: "loaded",
          });
          expect(state.get("window-a").landingDrafts).toMatchObject([row]);
          expect(landingSync(101, submitted)).toMatchObject({
            kind: "unavailable",
          });
          expect(landing.retiredState(draftId)).toBe("live");
          return;
        }

        const transfer = state.moveLandingDraft("window-a", "window-b", {
          draftId,
          current: state.landingMoveLifetime(
            "window-a",
            original.writeAdmissionId,
          ),
          marked: {
            attemptId: "move-during-create",
            recoveryDraftId: allocateDraftId(101),
            ownershipEpoch: null,
            clearRevision: original.clearRevision,
            witness: () => null,
          },
        });
        if (transfer === null) throw new Error("Move was refused");
        const epoch = transfer.draft.ownershipEpoch;
        if (epoch === undefined) throw new Error("Moved owner missing");
        const moved = {
          ...receipt,
          confirmedSource: { ...original, ownershipEpoch: epoch },
        };
        if (phase === "before notice") {
          expect(notices).toBe(0);
          expect(state.get("window-b").landingDrafts).toContainEqual(
            transfer.draft,
          );
          expect(landingSync(101, submitted)).toMatchObject({
            kind: "unavailable",
          });
          expect(landingSync(101, moved)).toMatchObject({
            kind: "unavailable",
          });
          expect(landingSync(202, receipt)).toMatchObject({
            kind: "unavailable",
          });
          expect(landing.retiredState(draftId)).toBe("live");
        }
        await transfer.accepted;
        expect(notices).toBeGreaterThan(0);
        if (phase === "before notice") {
          expect(state.get("window-b").landingDrafts).toContainEqual(
            transfer.draft,
          );
          expect(landingSync(202, moved)).toMatchObject({
            kind: "draft-retired",
          });
        } else if (phase === "pending retirement") {
          const fail = vi
            .spyOn(nodeUndeliveredSendsFs, "writeFile")
            .mockImplementationOnce(() => {
              throw new Error("held retirement");
            });
          try {
            expect(landingSync(202, moved)).toMatchObject({
              kind: "unavailable",
            });
          } finally {
            fail.mockRestore();
          }
          expect(landing.retiredState(draftId)).toBe("unknown");
          expect(state.rollbackLandingDraftMove(transfer)).toBeNull();
          await landing.flushLandingRetirementsAtQuit();
        } else {
          const unread =
            phase === "unrelated hold"
              ? vi.spyOn(landing, "retiredState").mockReturnValueOnce("unknown")
              : null;
          let rollback: Promise<void> | null;
          try {
            rollback = state.rollbackLandingDraftMove(transfer);
          } finally {
            unread?.mockRestore();
          }
          if (rollback === null) throw new Error("Rollback refused");
          await rollback;
          const restored = state
            .get("window-a")
            .landingDrafts.find((draft) => draft.id === draftId);
          const current = restored?.ownershipEpoch;
          if (current === undefined) throw new Error("Rollback owner missing");
          expect(current).not.toBe(epoch);
          if (phase === "unrelated hold") return;
          expect(landingSync(101, submitted)).toMatchObject({
            kind: "unavailable",
          });
          expect(landingSync(202, moved)).toMatchObject({
            kind: "unavailable",
          });
          expect(landing.retiredState(draftId)).toBe("live");
          expect(
            landingSync(101, {
              ...receipt,
              confirmedSource: { ...original, ownershipEpoch: current },
            }),
          ).toMatchObject({ kind: "draft-retired" });
        }
        await snapshots.flush();
        expect(landing.retiredState(draftId)).toBe("retired");
        for (const windowId of ["window-a", "window-b"])
          expect(state.get(windowId).landingDrafts).toEqual([]);
      } finally {
        state.off("change", observe);
        landing.dispose();
        await closeDraftWindows(windows);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("moves the draft into a freshly created window with a new owner incarnation", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    await perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();

    const handler = draftOpenHandler();

    await expect(
      Promise.resolve(handler(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });

    expect(registry.initialRoutes).toEqual(["/draft/draft-a"]);
    expect(
      perWindowState.get("created-1").landingDrafts[0].ownershipEpoch,
    ).toEqual(expect.any(String));
    expect(registry.mostRecentlyFocusedId()).toBe("created-1");

    // Source: the moved draft is pruned and the active pointer (which named
    // it) is nulled; the other draft is untouched.
    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [draftB],
      activeLandingDraftId: null,
    });

    // Destination: seeded exactly per the epic-move sibling shape, minus
    // ownership - epicTabs/canvasByTabId/activeTabId are the empty defaults,
    // and the moved draft is the sole landing draft, active.
    expect(perWindowState.get("created-1")).toMatchObject({
      revision: 1,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [draftA],
      activeLandingDraftId: "draft-a",
      tabStripLayout: null,
      activeRoute: "/draft/draft-a",
    });
    bridge.dispose();
  });

  it.each(["live", "retired"] as const)(
    "keeps the target on the held draft route until movement is %s",
    async (resolution) => {
      const registry = new FakeWindowRegistry();
      registry.add("window-a", 101, buildWindow());
      const { bridge, perWindowState } = await buildBridge(registry);
      const draft = buildDraft("draft-a");
      await perWindowState.update("window-a", {
        landingDrafts: [draft],
        activeLandingDraftId: draft.id,
        activeRoute: "/draft/draft-a",
      });
      let verdict: "unknown" | "live" | "retired" = "unknown";
      const changes = new Set<() => void>();
      perWindowState.bindDeliveredLandingDrafts({
        retiredState: () => verdict,
        retirementReady: () => verdict !== "unknown",
        deliveryRevision: () => 0,
        removalsWritten: () => undefined,
        onRetirementChange(listener) {
          changes.add(listener);
          return () => changes.delete(listener);
        },
      });
      bridge.install();
      const loaded = Promise.withResolvers<void>();
      registry.duringCreate = loaded.resolve;
      const move = draftWindowInvoke(
        RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
        101,
        draft.id,
      );
      try {
        await loaded.promise;
        expect(registry.initialRoutes).toEqual(["/draft/draft-a"]);
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.perWindowStateGet,
            1001,
            undefined,
          ),
        ).toMatchObject({ pendingLandingDraftId: draft.id, landingDrafts: [] });
        expect(
          perWindowState
            .allSnapshots()
            .flatMap(({ landingDrafts }) => landingDrafts),
        ).toEqual([draft]);
        verdict = resolution;
        for (const listener of [...changes]) listener();
        if (resolution === "retired") {
          expect(await move).toEqual({ result: "not-found", windowId: "" });
          expect(registry.forceCloseRequests).toEqual(["created-1"]);
        } else {
          expect(await move).toEqual({
            result: "moved",
            windowId: "created-1",
          });
          expect(
            await draftWindowInvoke(
              RunnerHostInvoke.perWindowStateGet,
              1001,
              undefined,
            ),
          ).toMatchObject({
            landingDrafts: [{ id: draft.id }],
            activeLandingDraftId: draft.id,
            activeRoute: "/draft/draft-a",
          });
        }
        expect(perWindowState.get("window-a").landingDrafts).toEqual([]);
      } finally {
        await registry.closeById("created-1");
        await move;
        bridge.dispose();
      }
    },
  );

  it("keeps a refused move's window when main is withholding a draft saved there", async () => {
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const { bridge, perWindowState } = await buildBridge(registry);
    const moved = buildDraft("draft-a");
    await perWindowState.update("window-a", { landingDrafts: [moved] });
    let movedState: "unknown" | "retired" = "unknown";
    const changes = new Set<() => void>();
    perWindowState.bindDeliveredLandingDrafts({
      retiredState: (id) => (id === moved.id ? movedState : "unknown"),
      retirementReady: () => false,
      deliveryRevision: () => 0,
      removalsWritten: () => undefined,
      onRetirementChange(listener) {
        changes.add(listener);
        return () => changes.delete(listener);
      },
    });
    bridge.install();
    const loaded = Promise.withResolvers<void>();
    registry.duringCreate = loaded.resolve;
    // The draft reaches main while the close is being let through.
    registry.duringForceClose = () => {
      void perWindowState.update("created-1", {
        landingDrafts: [buildDraft("draft-withheld")],
      });
    };
    const move = draftWindowInvoke(
      RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
      101,
      moved.id,
    );
    await loaded.promise;
    movedState = "retired";
    for (const listener of [...changes]) listener();

    expect(await move).toEqual({ result: "not-found", windowId: "" });
    expect(registry.forceCloseRequests).toEqual(["created-1"]);
    expect(perWindowState.get("created-1").landingDrafts).toEqual([]);
    expect(registry.getRecordById("created-1")).not.toBeNull();
    expect(
      perWindowState
        .allSnapshots()
        .flatMap(({ landingDrafts }) => landingDrafts.map(({ id }) => id)),
    ).toContain("draft-withheld");
    bridge.dispose();
  });

  it("opens a moved draft from its durable route after main restarts", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-draft-move-route-"),
    );
    try {
      const original = await registerDurableDraftWindows(directory);
      try {
        await loadDraftPicks(original, 101);
        await admittedWindowUpdate(original, 101, {
          landingDrafts: [{ ...buildDraft("moved"), closed: true }],
          activeLandingDraftId: "moved",
        });
        expect(await admittedDraftMove(original, 101, "moved")).toEqual({
          result: "moved",
          windowId: "created-1",
        });
      } finally {
        await closeDraftWindows(original);
      }
      const restored = await registerDurableDraftWindows(directory);
      try {
        restored.registry.add("created-1", 1001, buildWindow());
        expect(
          initialRouteForRestoredWindow(restored.perWindowState, "created-1"),
        ).toBe("/");
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.perWindowStateGet,
            1001,
            undefined,
          ),
        ).toMatchObject({ landingDrafts: [], landingRoutePending: true });
        await loadDraftPicks(restored, 1001);
        expect(
          initialRouteForRestoredWindow(restored.perWindowState, "created-1"),
        ).toBe("/draft/moved");
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.perWindowStateGet,
            1001,
            undefined,
          ),
        ).toMatchObject({
          landingDrafts: [{ id: "moved", closed: false }],
          activeLandingDraftId: "moved",
          activeRoute: "/draft/moved",
        });
        expect(restored.perWindowState.get("window-a").landingDrafts).toEqual(
          [],
        );
      } finally {
        await closeDraftWindows(restored);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["readable", "unreadable"] as const)(
    "checks handoff and retires the moved draft with an initially %s import index",
    async (index) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-draft-move-index-"),
      );
      if (index === "unreadable") {
        const indexPath = join(directory, "preferences", "import.json");
        const fixture = await registerDurableDraftWindows(directory);
        const windowPath = join(directory, "desktop-windows.json");
        let preClearWindows: string;
        try {
          await fixture.preferences.load();
          await expect(loadDraftPicks(fixture, 101)).resolves.toMatchObject({
            kind: "loaded",
            accountId: ACCOUNT,
          });
          await admittedWindowUpdate(fixture, 101, {
            landingDrafts: [buildDraft("old-draft")],
            activeLandingDraftId: "old-draft",
            activeRoute: "/draft/old-draft",
          });
          preClearWindows = await readFile(windowPath, "utf8");
          const saved: unknown = JSON.parse(preClearWindows);
          expect(saved).toMatchObject({
            landingByAccount: {
              [credentialAccountHash(ACCOUNT)]: {
                windows: {
                  "window-a": {
                    landingDrafts: [{ id: "old-draft" }],
                    activeLandingDraftId: "old-draft",
                    activeRoute: "/draft/old-draft",
                  },
                },
              },
            },
          });
          const landing = installLandingStore(directory, fixture);
          try {
            expect(
              landingSync(101, {
                kind: "retire-draft",
                draftId: "previously-delivered",
                clearRevision: 0,
                deleteTarget: null,
                hostDeleted: true,
                legacy: { confirmedAt: Date.now() },
              }),
            ).toMatchObject({ kind: "draft-retired" });
            await fixture.preferences.clear({ requestId: "previous clear" });
          } finally {
            landing.dispose();
          }
        } finally {
          await closeDraftWindows(fixture);
        }
        // The earlier Clear reached disk before its window cleanup did.
        await writeFile(windowPath, preClearWindows);
        windowRenameFault.unreadablePath = indexPath;
      }
      const windows = await registerDraftWindows(directory, true, true);
      const store = installLandingStore(directory, windows);
      const imageDirectory = join(directory, "draft-images");
      const images = new DraftImageStore({
        directory: imageDirectory,
        logger: { info: vi.fn(), warn: vi.fn() },
        ledger: windows.preferences,
        clock: systemDesktopStateClock,
      });
      windows.bridge.installDraftImages(images);
      const handoffs = new UndeliveredSendsStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock: systemDesktopStateClock,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        ledger: windows.preferences,
      });
      handoffs.load();
      windows.bridge.installUndeliveredSends(handoffs);
      try {
        await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
          kind: "loaded",
          accountId: ACCOUNT,
        });
        if (index === "unreadable") {
          expect(
            initialRouteForRestoredWindow(windows.perWindowState, "window-a"),
          ).toBe("/");
          expect(
            await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
          ).toMatchObject({
            landingDrafts: [],
            landingRoutePending: true,
            activeLandingDraftId: null,
          });
          expect(
            landingSync(101, { kind: "check-draft", draftId: "old-draft" }),
          ).toMatchObject({ kind: "unavailable" });
          expect(
            landingSync(101, {
              kind: "check-draft",
              draftId: "previously-delivered",
            }),
          ).toMatchObject({ kind: "draft-checked", delivered: true });
        }
        const bytes = new TextEncoder().encode("pasted bytes");
        const hash = createHash("sha256").update(bytes).digest("hex");
        const draft: PerWindowLandingDraft = {
          ...buildDraft(allocateDraftId(101)),
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Typed during startup" }],
              },
              ...(index === "unreadable"
                ? [{ type: "imageAttachment", attrs: { hash } }]
                : []),
            ],
          },
        };
        const local = await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateUpdate,
          101,
          {
            landingAdmissionId:
              windows.accounts.current().writeAdmissionId ??
              windows.accounts.current().admissionId,
            landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
            activeLandingDraftId: draft.id,
            activeRoute: "/draft/" + draft.id,
          },
        );
        expect(local).toMatchObject({ revision: expect.any(Number) });
        if (index === "unreadable") {
          expect(
            await draftWindowInvoke(
              RunnerHostInvoke.draftImagesPut,
              101,
              hash,
              bytes,
              0,
            ),
          ).toEqual({ kind: "buffered" });
          const buffered = await draftWindowInvoke(
            RunnerHostInvoke.draftImagesGet,
            101,
            hash,
          );
          expect(buffered).toMatchObject({ revision: 0 });
          expect(buffered).toHaveProperty("bytes");
          if (
            typeof buffered !== "object" ||
            buffered === null ||
            !("bytes" in buffered) ||
            !ArrayBuffer.isView(buffered.bytes)
          )
            throw new Error("IPC did not return the buffered image");
          expect([
            ...new Uint8Array(
              buffered.bytes.buffer,
              buffered.bytes.byteOffset,
              buffered.bytes.byteLength,
            ),
          ]).toEqual([...bytes]);
        }
        let keptOnSourceId: string | undefined;
        if (index === "unreadable") {
          const originalDraft = {
            ...buildDraft(allocateDraftId(101)),
            content: draft.content,
          };
          keptOnSourceId = originalDraft.id;
          await admittedWindowUpdate(windows, 101, {
            landingDraftEdits: [
              { kind: "create", draft: originalDraft, clearRevision: 0 },
            ],
          });
          const admission = windows.accounts.current();
          const sourceCopy = {
            landingAdmissionId:
              admission.writeAdmissionId ?? admission.admissionId,
            landingDrafts: expect.arrayContaining([
              expect.objectContaining<Record<string, unknown>>({
                id: originalDraft.id,
                content: originalDraft.content,
              }),
            ]),
          };
          expect(
            windows.perWindowState.landingProjection("window-a"),
          ).toMatchObject(sourceCopy);
          expect(
            landingSync(101, {
              kind: "retire-draft",
              draftId: originalDraft.id,
              clearRevision: 0,
              deleteTarget: { hostId: "host-a", accountId: ACCOUNT },
              hostDeleted: false,
            }),
          ).toEqual({
            kind: "unavailable",
            reason: "account retirements are unread",
          });
          expect(
            windows.perWindowState.landingProjection("window-a"),
          ).toMatchObject(sourceCopy);
          expect(
            landingSync(101, {
              kind: "check-draft",
              draftId: originalDraft.id,
            }),
          ).toMatchObject({ kind: "draft-checked", delivered: false });
          expect(savedLandingSends(directory)).not.toContain(originalDraft.id);
        }
        let sourceRelinquishedAtLoad = false;
        let destinationVisibleBeforeAdmission = false;
        windows.registry.duringCreate = () => {
          sourceRelinquishedAtLoad = windows.source.sentMessages.some(
            ({ channel, payload }) =>
              channel === RunnerHostEvent.perWindowStateChange &&
              typeof payload === "object" &&
              payload !== null &&
              "landingDraftOwnershipChange" in payload &&
              payload.landingDraftOwnershipChange === draft.id &&
              "landingDrafts" in payload &&
              parseLandingDrafts(payload.landingDrafts).every(
                ({ id }) => id !== draft.id,
              ),
          );
          destinationVisibleBeforeAdmission = windows.perWindowState
            .landingProjection("created-1")
            .landingDrafts.some(({ id }) => id === draft.id);
        };
        expect(await admittedDraftMove(windows, 101, draft.id)).toEqual({
          result: "moved",
          windowId: "created-1",
        });
        expect({
          sourceRelinquishedAtLoad,
          destinationVisibleBeforeAdmission,
        }).toEqual({
          sourceRelinquishedAtLoad: true,
          destinationVisibleBeforeAdmission: false,
        });
        expect(windows.registry.initialRoutes).toEqual(["/"]);
        await expect(
          loadWindowAccount(
            windows,
            1001,
            ACCOUNT,
            `load-destination-${draft.id}`,
          ),
        ).resolves.toMatchObject({ kind: "loaded", accountId: ACCOUNT });
        expect(windows.perWindowState.get("created-1")).toMatchObject({
          activeLandingDraftId: draft.id,
          activeRoute: "/draft/" + draft.id,
          landingDrafts: [{ id: draft.id, content: draft.content }],
        });
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 1001),
        ).toMatchObject({
          activeLandingDraftId: draft.id,
          activeRoute: "/draft/" + draft.id,
          landingDrafts: [{ id: draft.id, content: draft.content }],
        });
        const check = { kind: "check-draft", draftId: draft.id } as const;
        for (const senderId of [101, 1001])
          expect(landingSync(senderId, check)).toMatchObject({
            kind: "draft-checked",
            delivered: false,
          });
        if (index === "unreadable") {
          expect(landingSync(1001, { kind: "retirement-view" })).toMatchObject({
            snapshot: {
              retiredIds: null,
              freshIds: expect.arrayContaining([draft.id]),
            },
          });
          const key = undeliveredSendRecordKey(
            "traycer-gui-app:initial-chat-handoffs",
            `${ACCOUNT}\u001fepic-target`,
          );
          expect(
            syncFromWindow(RunnerHostSync.undeliveredSends, 1001, {
              kind: "write",
              clearRevision: 0,
              writes: [
                {
                  kind: "put",
                  key,
                  value: JSON.stringify({
                    userId: ACCOUNT,
                    epicId: "epic-target",
                    status: "pending",
                  }),
                  expected: null,
                },
              ],
            }),
          ).toMatchObject({ kind: "unavailable" });
          await releaseImportIndex(windows);
          await windows.snapshots.flush();
          expect(
            syncFromWindow(RunnerHostSync.undeliveredSends, 1001, {
              kind: "get",
              key,
            }),
          ).toMatchObject({
            kind: "value",
            value: null,
            revision: expect.any(Number),
          });
          expect(
            await draftWindowInvoke(RunnerHostInvoke.draftImagesList, 1001),
          ).toMatchObject({ images: [{ hash, size: bytes.byteLength }] });
          expect([...(await readFile(join(imageDirectory, hash)))]).toEqual([
            ...bytes,
          ]);
          expect(
            windows.snapshots.getWindowSnapshots()["created-1"],
          ).toMatchObject({
            landingDrafts: [{ id: draft.id, content: draft.content }],
          });
          expect(
            windows.perWindowState
              .get("window-a")
              .landingDrafts.map(({ id }) => id),
          ).toEqual([keptOnSourceId]);
          expect(store.retiredState(draft.id)).toBe("live");
        } else {
          saveInitialChatOverIpc(1001, "epic-target");
        }
        expect(
          landingSync(1001, {
            kind: "retire-draft",
            draftId: draft.id,
            clearRevision: windows.preferences.publishedClearRevision(),
            deleteTarget: { hostId: "host-a", accountId: ACCOUNT },
            hostDeleted: false,
          }),
        ).toMatchObject({ kind: "draft-retired" });
        expect(store.retiredState(draft.id)).toBe("retired");
      } finally {
        await releaseImportIndex(windows);
        store.dispose();
        handoffs.dispose();
        await images.clearCompleted();
        images.dispose();
        await closeDraftWindows(windows);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("publishes rollback ownership before the index reads and persists it on recovery", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-index-move-rollback-"),
    );
    windowRenameFault.unreadablePath = join(
      directory,
      "preferences",
      "import.json",
    );
    const windows = await registerDraftWindows(directory, true, true);
    const store = installLandingStore(directory, windows);
    const draft = buildDraft(allocateDraftId(101));
    const ownershipNotices: { windowId: string; ownsDraft: boolean }[] = [];
    windows.perWindowState.on("change", ({ windowId, snapshot }) => {
      if (snapshot.landingDraftOwnershipChange === draft.id)
        ownershipNotices.push({
          windowId,
          ownsDraft: snapshot.landingDrafts.some(({ id }) => id === draft.id),
        });
    });
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
        activeLandingDraftId: draft.id,
        activeRoute: "/draft/" + draft.id,
      });
      windows.registry.createFailure = new Error("destination load failed");
      expect(await admittedDraftMove(windows, 101, draft.id)).toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      expect(windows.registry.forceCloseRequests).toEqual(["created-1"]);
      const restoredEpoch = observedDraftEpoch(windows.source, draft.id);
      expect(restoredEpoch).toEqual(expect.any(String));
      const expectedNotices = [
        { windowId: "window-a", ownsDraft: false },
        { windowId: "window-a", ownsDraft: true },
      ];
      expect(ownershipNotices).toEqual(expectedNotices);

      await releaseImportIndex(windows);
      await windows.snapshots.flush();
      const reopened = new DesktopStateStore({
        filePath: join(directory, "desktop-windows.json"),
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await reopened.load();
      const admitted = await bindReopenedLandingAccount(
        reopened,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(admitted.state.get("window-a")).toMatchObject({
          landingDrafts: [{ id: draft.id, ownershipEpoch: restoredEpoch }],
          activeRoute: "/draft/" + draft.id,
        });
      } finally {
        admitted.dispose();
      }
      // No destination file survives, so no durable copy of the draft does.
      expect(reopened.getWindowSnapshots()).not.toHaveProperty("created-1");
      expect(ownershipNotices).toEqual(expectedNotices);
    } finally {
      await releaseImportIndex(windows);
      store.dispose();
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("recovers an accepted failed write on restart and retains a refused recovery source", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-displaced-recovery-write-"),
    );
    const sourceSnapshotDirectory = await mkdtemp(
      join(tmpdir(), "traycer-displaced-source-snapshot-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const landing = installLandingStore(directory, windows);
    const scope = {
      hostId: "host",
      accountId: ACCOUNT,
      epicId: "epic",
      chatId: "chat",
    };
    const draftId = allocateDraftId(101);
    const actionId = "refused-recovery-action";
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Only copy" }] },
      ],
    };
    const submitted = JSON.stringify({ draftId, content });
    let windowsOpen = true;
    let sourceSnapshotWindows: FullDurableDraftWindows | null = null;
    let sourceSnapshotLanding: LandingSendStore | null = null;
    let reopenedWindows: FullDurableDraftWindows | null = null;
    let reopenedLanding: LandingSendStore | null = null;
    try {
      await loadDraftPicks(windows, 101);
      await windows.snapshots.flush();
      expect(
        landingSync(101, {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: actionId,
            drafts: [
              {
                draftId,
                target: { hostId: scope.hostId, accountId: scope.accountId },
                source: {
                  address: { kind: "new-chat", key: scope.epicId },
                  draftId,
                  row: JSON.stringify({ draftId, content }),
                  clearRevision: 0,
                  observedEditId: null,
                },
              },
            ],
          },
        }),
      ).toMatchObject({ kind: "chat-draft-send-tracked" });
      expect(
        landingSync(101, {
          kind: "refuse-chat-draft-send",
          scope,
          messageId: actionId,
        }),
      ).toMatchObject({
        kind: "chat-draft-send-settled",
        returned: "displaced",
      });
      expect(
        landingSync(101, { kind: "read-displaced-chat-drafts", scope }),
      ).toMatchObject({ drafts: [{ actionId, submitted }] });
      const custodyImage = savedLandingSends(directory);

      windowRenameFault.path = join(directory, "desktop-windows.json");
      windowRenameFault.failNext = true;
      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingAdmissionId: windows.accounts.current().admissionId,
          landingDraftEdits: [
            {
              kind: "create",
              draft: { ...buildDraft(chatRecoveryDraftId(actionId)), content },
              clearRevision: 0,
              recovery: { scope, actionId, complete: true },
            },
          ],
          activeLandingDraftId: chatRecoveryDraftId(actionId),
          activeRoute: `/draft/${chatRecoveryDraftId(actionId)}`,
        }),
      ).resolves.toMatchObject({ runnerHostFault: { code: "EIO" } });
      const failedWindowImage = await readFile(
        join(directory, "desktop-windows.json"),
        "utf8",
      );

      windowRenameFault.path = "";
      await windows.snapshots.flush();
      await closeDraftWindows(windows);
      windowsOpen = false;
      landing.dispose();

      await writeFile(
        join(sourceSnapshotDirectory, "desktop-windows.json"),
        failedWindowImage,
      );
      await writeFile(
        join(sourceSnapshotDirectory, "landing-sends.json"),
        custodyImage,
      );
      sourceSnapshotWindows = await registerDraftWindows(
        sourceSnapshotDirectory,
        true,
        true,
      );
      sourceSnapshotLanding = installLandingStore(
        sourceSnapshotDirectory,
        sourceSnapshotWindows,
      );
      expect(
        landingSync(101, { kind: "read-displaced-chat-drafts", scope }),
      ).toMatchObject({ drafts: [{ actionId, submitted }] });
      sourceSnapshotLanding.dispose();
      sourceSnapshotLanding = null;
      await closeDraftWindows(sourceSnapshotWindows);
      sourceSnapshotWindows = null;

      reopenedWindows = await registerDraftWindows(directory, true, true);
      reopenedLanding = installLandingStore(directory, reopenedWindows);
      await loadDraftPicks(reopenedWindows, 101);
      expect(reopenedWindows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [{ id: chatRecoveryDraftId(actionId), content }],
        activeLandingDraftId: chatRecoveryDraftId(actionId),
        activeRoute: `/draft/${chatRecoveryDraftId(actionId)}`,
      });

      const refusedDraftId = allocateDraftId(101);
      const refusedActionId = "refused-admission-recovery-action";
      const refusedScope = {
        ...scope,
        epicId: "refused-epic",
        chatId: "refused-chat",
      };
      const refusedContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Retained source" }],
          },
        ],
      };
      const refusedSubmitted = JSON.stringify({
        draftId: refusedDraftId,
        content: refusedContent,
      });
      expect(
        landingSync(101, {
          kind: "track-chat-draft-send",
          send: {
            ...refusedScope,
            messageId: refusedActionId,
            drafts: [
              {
                draftId: refusedDraftId,
                target: { hostId: scope.hostId, accountId: scope.accountId },
                source: {
                  address: {
                    kind: "new-chat",
                    key: refusedScope.epicId,
                  },
                  draftId: refusedDraftId,
                  row: refusedSubmitted,
                  clearRevision: 0,
                  observedEditId: null,
                },
              },
            ],
          },
        }),
      ).toMatchObject({ kind: "chat-draft-send-tracked" });
      expect(
        landingSync(101, {
          kind: "refuse-chat-draft-send",
          scope: refusedScope,
          messageId: refusedActionId,
        }),
      ).toMatchObject({
        kind: "chat-draft-send-settled",
        returned: "displaced",
      });
      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingAdmissionId: "stale-synthetic-admission",
          landingDraftEdits: [
            {
              kind: "create",
              draft: {
                ...buildDraft(chatRecoveryDraftId(refusedActionId)),
                content: refusedContent,
              },
              clearRevision: 0,
              recovery: {
                scope: refusedScope,
                actionId: refusedActionId,
                complete: true,
              },
            },
          ],
          activeLandingDraftId: chatRecoveryDraftId(refusedActionId),
          activeRoute: `/draft/${chatRecoveryDraftId(refusedActionId)}`,
        }),
      ).resolves.toMatchObject({ landingRejected: true });
      expect(
        reopenedWindows.perWindowState.get("window-a").landingDrafts,
      ).not.toContainEqual(
        expect.objectContaining({ id: chatRecoveryDraftId(refusedActionId) }),
      );
      expect(
        landingSync(101, {
          kind: "read-displaced-chat-drafts",
          scope: refusedScope,
        }),
      ).toMatchObject({
        drafts: [{ actionId: refusedActionId, submitted: refusedSubmitted }],
      });
    } finally {
      windowRenameFault.path = "";
      windowRenameFault.failNext = false;
      landing.dispose();
      if (windowsOpen) await closeDraftWindows(windows);
      sourceSnapshotLanding?.dispose();
      if (sourceSnapshotWindows !== null)
        await closeDraftWindows(sourceSnapshotWindows);
      reopenedLanding?.dispose();
      if (reopenedWindows !== null) await closeDraftWindows(reopenedWindows);
      await rm(directory, { recursive: true, force: true });
      await rm(sourceSnapshotDirectory, { recursive: true, force: true });
    }
  });

  it("keeps a delayed A route and layout out of B after the window rebinds", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-account-route-"));
    const windows = await registerDraftWindows(directory, true, true);
    const initialAdmission = windows.accounts.current();
    const accountAWriteAdmission =
      initialAdmission.writeAdmissionId ?? initialAdmission.admissionId;
    const draftId = "account-a-delayed-draft";
    const layout = {
      version: 2,
      activeItemId: `tab:draft:${draftId}`,
      items: [
        {
          kind: "tab",
          id: `tab:draft:${draftId}`,
          ref: { kind: "draft", id: draftId },
        },
      ],
      activationHistory: [{ kind: "draft", id: draftId }],
    };
    const draft = {
      ...buildDraft(draftId),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Account A synthetic text" }],
          },
        ],
      },
    };
    const accountBDraft = {
      ...draft,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Account B synthetic text" }],
          },
        ],
      },
    };
    const accountBLayout = {
      version: 2,
      activeItemId: "tab:epic:account-b-tab",
      items: [
        {
          kind: "tab",
          id: "tab:epic:account-b-tab",
          ref: { kind: "epic", id: "account-b-tab" },
        },
      ],
      activationHistory: [{ kind: "epic", id: "account-b-tab" }],
    };
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: [draft],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
        tabStripLayout: layout,
      });
      setAccountSession(windows.session, "account-b", "fixture-b", true);
      await loadWindowAccount(windows, 101, "account-b", "load-account-b");
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [
          {
            id: "account-b-tab",
            epicId: "account-b-epic",
            name: "Account B tab",
          },
        ],
        activeTabId: "account-b-tab",
        landingDrafts: [accountBDraft],
        activeLandingDraftId: null,
        activeRoute: "/epics/account-b-epic/account-b-tab",
        tabStripLayout: accountBLayout,
      });

      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingAdmissionId: accountAWriteAdmission,
          landingDraftEdits: [
            {
              kind: "create",
              draft: {
                ...buildDraft("account-a-late-create"),
                content: draft.content,
              },
              clearRevision: 0,
            },
          ],
        }),
      ).resolves.toMatchObject({ landingRejected: true });
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).toMatchObject({
        landingDrafts: [{ id: draftId, content: accountBDraft.content }],
      });

      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingAdmissionId: accountAWriteAdmission,
          landingDrafts: [draft],
          activeLandingDraftId: draftId,
          activeRoute: `/draft/${draftId}`,
          tabStripLayout: layout,
        }),
      ).resolves.toMatchObject({ landingRejected: true });

      const projection = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        101,
      );
      expect(projection).toMatchObject({
        epicTabs: [
          {
            id: "account-b-tab",
            epicId: "account-b-epic",
            name: "Account B tab",
          },
        ],
        landingDrafts: [{ id: draftId, content: accountBDraft.content }],
        activeTabId: "account-b-tab",
        activeLandingDraftId: null,
        activeRoute: "/epics/account-b-epic/account-b-tab",
        tabStripLayout: accountBLayout,
      });
      expect(JSON.stringify(projection)).not.toContain(`tab:draft:${draftId}`);
      expect(JSON.stringify(projection)).not.toContain(
        "Account A synthetic text",
      );
      expect(JSON.stringify(projection)).toContain("tab:epic:account-b-tab");
      expect(JSON.stringify(projection)).toContain("Account B synthetic text");
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses A's admitted move after B binds during destination loading, even for the same draft ID", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-account-move-race-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    const draftId = "same-id-across-account-move";
    const accountA = {
      ...buildDraft(draftId),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "A move source" }],
          },
        ],
      },
    };
    const accountB = {
      ...accountA,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "B's same-ID draft" }],
          },
        ],
      },
    };
    const destinationLoading = Promise.withResolvers<void>();
    const continueLoading = Promise.withResolvers<void>();
    let move: Promise<unknown> | null = null;
    try {
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: [accountA],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      setAccountSession(windows.session, "account-b", "fixture-b", true);
      await loadWindowAccount(windows, 101, "account-b", "move-seed-b");
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: [accountB],
        activeLandingDraftId: null,
        activeRoute: "/settings/general",
      });
      setAccountSession(windows.session, ACCOUNT, "fixture-a-return", true);
      await loadDraftPicks(windows, 101);
      const accountAAdmission = windows.accounts.current();
      expect(
        windows.perWindowState.get("window-a").landingDrafts,
      ).toMatchObject([{ id: draftId, content: accountA.content }]);

      windows.registry.beforeDestinationLoad = async () => {
        destinationLoading.resolve();
        await continueLoading.promise;
      };
      const pendingMove = admittedDraftMove(windows, 101, draftId);
      move = pendingMove;
      const beforeRelease = await Promise.race([
        destinationLoading.promise.then(() => "destination-loading" as const),
        pendingMove.then(() => "move-finished" as const),
      ]);
      expect(beforeRelease).toBe("destination-loading");

      setAccountSession(windows.session, "account-b", "fixture-b-return", true);
      await loadWindowAccount(windows, 101, "account-b", "move-rebind-b");
      expect(
        windows.perWindowState.get("window-a").landingDrafts,
      ).toMatchObject([{ id: draftId, content: accountB.content }]);
      windows.registry.quitting = true;
      await windows.registry.closeById("window-a");
      windows.registry.add("window-a", 303, buildWindow());
      await loadWindowAccount(
        windows,
        303,
        "account-b",
        "move-rebind-window-b",
      );
      expect(windows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [{ id: draftId, content: accountB.content }],
        activeLandingDraftId: null,
        activeRoute: "/settings/general",
      });
      continueLoading.resolve();

      await expect(pendingMove).resolves.toEqual({
        result: "not-found",
        windowId: "",
      });
      expect(windows.registry.initialRoutes).toEqual(["/"]);
      expect(windows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [{ id: draftId, content: accountB.content }],
        activeLandingDraftId: null,
        activeRoute: "/settings/general",
      });
      expect(windows.perWindowState.get("created-1").landingDrafts).toEqual([]);
      expect(
        accountAAdmission.writeAdmissionId ?? accountAAdmission.admissionId,
      ).not.toBe(
        windows.accounts.current().writeAdmissionId ??
          windows.accounts.current().admissionId,
      );
    } finally {
      continueLoading.resolve();
      if (move !== null) await move.catch(() => undefined);
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each([
    { scenario: "a neutral page", route: "/settings/general", held: false },
    { scenario: "a held draft URL with no active id", route: null, held: true },
  ])(
    "rejects an unbound layout for $scenario and preserves the saved draft across restart",
    async ({ route, held }) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-unclaimed-neutral-update-"),
      );
      const filePath = join(directory, "desktop-windows.json");
      const indexPath = join(directory, "preferences", "import.json");
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const draftId = "unclaimed-active-draft";
      const draft = {
        ...buildDraft(draftId),
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Saved before admission" }],
            },
          ],
        },
      };
      const oldLayout = {
        version: 2,
        activeItemId: `tab:draft:${draftId}`,
        items: [
          {
            kind: "tab",
            id: `tab:draft:${draftId}`,
            ref: { kind: "draft", id: draftId },
          },
        ],
        activationHistory: [{ kind: "draft", id: draftId }],
      };
      const neutralLayout = {
        version: 2,
        activeItemId: "tab:epic:neutral-epic",
        items: [
          {
            kind: "tab",
            id: "tab:epic:neutral-epic",
            ref: { kind: "epic", id: "neutral-epic" },
          },
        ],
        activationHistory: [{ kind: "epic", id: "neutral-epic" }],
      };
      const writer = new DesktopStateStore({ filePath, logger });
      await writer.load();
      await new PerWindowState(writer).update("window-a", {
        landingDrafts: [draft],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
        tabStripLayout: oldLayout,
      });
      await writer.flush();
      windowRenameFault.unreadablePath = held ? indexPath : "";
      let windows = await registerDraftWindows(directory, true, false);
      try {
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
        ).toMatchObject({
          landingDrafts: [],
          landingRoutePending: true,
          activeLandingDraftId: null,
        });
        const taskUpdate = {
          epicTabs: [
            { id: "neutral-epic", epicId: "neutral-epic", name: "Neutral" },
          ],
          activeTabId: null,
          activeRoute: route,
          tabStripLayout: neutralLayout,
        };
        await expect(
          draftWindowInvoke(
            RunnerHostInvoke.perWindowStateUpdate,
            101,
            taskUpdate,
          ),
        ).resolves.toMatchObject({ landingRejected: true });
        await closeDraftWindows(windows);

        windows = await registerDraftWindows(directory, true, false);
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
        ).toMatchObject({
          landingDrafts: [],
          landingRoutePending: true,
          epicTabs: [],
          activeRoute: null,
          tabStripLayout: null,
          activeLandingDraftId: null,
        });
        setAccountSession(
          windows.session,
          ACCOUNT,
          "verified-after-restart",
          true,
        );
        if (held) await releaseImportIndex(windows);
        await loadDraftPicks(windows, 101);
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
        ).toMatchObject({
          landingDrafts: [{ id: draftId, content: draft.content }],
          activeLandingDraftId: draftId,
          activeRoute: `/draft/${draftId}`,
          epicTabs: [],
          tabStripLayout: null,
          landingPlacements: [
            expect.objectContaining({
              ref: { kind: "draft", id: draftId },
            }),
          ],
        });
        await admittedWindowUpdate(windows, 101, taskUpdate);
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
        ).toMatchObject({
          ...taskUpdate,
          landingDrafts: [{ id: draftId, content: draft.content }],
        });
      } finally {
        windowRenameFault.unreadablePath = "";
        await closeDraftWindows(windows);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("does not claim a legacy draft until main verifies the signed-in account", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-unverified-landing-claim-"),
    );
    const filePath = join(directory, "desktop-windows.json");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const draftId = "unverified-legacy-draft";
    const draft = {
      ...buildDraft(draftId),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Wait for verification" }],
          },
        ],
      },
    };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    await new PerWindowState(writer).update("window-a", {
      landingDrafts: [draft],
      activeLandingDraftId: draftId,
      activeRoute: `/draft/${draftId}`,
    });
    await writer.flush();
    const windows = await registerDraftWindows(directory, true, false);
    try {
      await loadDraftPicks(windows, 101);
      expect(windows.accounts.isVerified(ACCOUNT)).toBe(false);
      expect(windows.perWindowState.get("window-a").landingDrafts).toEqual([]);
      expect(await readFile(filePath, "utf8")).toContain(
        "Wait for verification",
      );

      setAccountSession(windows.session, ACCOUNT, "verified-fixture", true);
      await loadDraftPicks(windows, 101);
      expect(windows.accounts.isVerified(ACCOUNT)).toBe(true);
      expect(windows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [{ id: draftId, content: draft.content }],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("normalizes a locally closed ownerless query route while the index is unread, then permits manual reopen after claim", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-closed-legacy-route-held-index-"),
    );
    const filePath = join(directory, "desktop-windows.json");
    const indexPath = join(directory, "preferences", "import.json");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const draftId = "closed-legacy-query-route";
    const draft = {
      ...buildDraft(draftId),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Retained closed legacy text" }],
          },
        ],
      },
      closedOnThisDevice: true as const,
    };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    await writer.setWindowSnapshot("window-a", {
      ...new PerWindowState(writer).get("window-a"),
      landingDrafts: [draft],
      activeLandingDraftId: draftId,
      activeRoute: `/draft/${draftId}?view=preview#section`,
    });
    await writer.flush();
    const persistedSeed: unknown = JSON.parse(await readFile(filePath, "utf8"));
    expect(persistedSeed).toMatchObject({
      windows: {
        "window-a": {
          landingDrafts: [
            expect.objectContaining({
              id: draftId,
              closedOnThisDevice: true,
            }),
          ],
          activeRoute: `/draft/${draftId}?view=preview#section`,
        },
      },
    });

    windowRenameFault.unreadablePath = indexPath;
    let windows: FullDurableDraftWindows | null = null;
    try {
      windows = await registerDraftWindows(directory, true, false);
      expect(windows.preferences.unreadIndexRevision()).not.toBeNull();
      await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
        kind: "loaded",
        accountId: ACCOUNT,
      });
      expect(windows.preferences.unreadIndexRevision()).not.toBeNull();
      const held = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        101,
        undefined,
      );
      expect(
        initialRouteForRestoredWindow(windows.perWindowState, "window-a"),
      ).toBe("/");
      expect(held).toMatchObject({
        landingDrafts: [],
        activeLandingDraftId: null,
      });
      expect(held).toMatchObject({
        landingAdmissionId:
          windows.accounts.current().writeAdmissionId ??
          windows.accounts.current().admissionId,
      });
      expect(held).not.toMatchObject({ landingRoutePending: true });
      expect(
        windows.perWindowState.landingProjection("window-a").activeRoute ?? "",
      ).not.toMatch(/^\/draft\//);

      setAccountSession(windows.session, ACCOUNT, "verified-closed-row", true);
      await releaseImportIndex(windows);
      expect(windows.preferences.unreadIndexRevision()).toBeNull();
      await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
        kind: "loaded",
        accountId: ACCOUNT,
      });
      expect(windows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({
            id: draftId,
            content: draft.content,
            closedOnThisDevice: true,
          }),
        ],
        activeLandingDraftId: null,
      });
      expect(
        initialRouteForRestoredWindow(windows.perWindowState, "window-a"),
      ).toBe("/");
      expect(
        windows.perWindowState.get("window-a").activeRoute ?? "",
      ).not.toMatch(/^\/draft\//);

      const claimedRow = windows.perWindowState
        .get("window-a")
        .landingDrafts.find((row) => row.id === draftId);
      expect(claimedRow).toBeDefined();
      const reopenAcknowledgement = await admittedWindowUpdate(windows, 101, {
        landingDraftEdits: [
          {
            kind: "set",
            draftId,
            ownershipEpoch: claimedRow?.ownershipEpoch ?? null,
            fields: { closedOnThisDevice: null },
            clearRevision: windows.preferences.publishedClearRevision(),
          },
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      expect(reopenAcknowledgement).toMatchObject({
        revision: expect.any(Number),
      });
      expect(reopenAcknowledgement).not.toHaveProperty("landingRejected");
      expect(
        await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          101,
          undefined,
        ),
      ).toMatchObject({
        landingDrafts: [expect.objectContaining({ id: draftId })],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      expect(
        initialRouteForRestoredWindow(windows.perWindowState, "window-a"),
      ).toBe(`/draft/${draftId}`);
      expect(
        windows.perWindowState.get("window-a").landingDrafts[0],
      ).not.toHaveProperty("closedOnThisDevice");
    } finally {
      windowRenameFault.unreadablePath = "";
      if (windows !== null) await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("holds a second window's legacy claim until the shared snapshot rename succeeds", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-shared-landing-claim-"),
    );
    const filePath = join(directory, "desktop-windows.json");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    const initial = new PerWindowState(writer);
    const secondId = "second-window-legacy-draft";
    const secondDraft = {
      ...buildDraft(secondId),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Second window legacy text" }],
          },
        ],
      },
    };
    const thirdId = "third-window-legacy-draft";
    const thirdDraft = {
      ...buildDraft(thirdId),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Another row in the same window" }],
          },
        ],
      },
    };
    await initial.update("window-a", {
      landingDrafts: [buildDraft("first-window-legacy-draft")],
      activeLandingDraftId: "first-window-legacy-draft",
      activeRoute: "/draft/first-window-legacy-draft",
    });
    await initial.update("window-b", {
      landingDrafts: [secondDraft, thirdDraft],
      activeLandingDraftId: secondId,
      activeRoute: `/draft/${secondId}`,
    });
    await writer.flush();
    const windows = await registerDraftWindows(directory, true, false);
    windows.registry.add("window-b", 202, buildWindow());
    const renameEntered = Promise.withResolvers<void>();
    const releaseRename = Promise.withResolvers<void>();
    const retryEntered = Promise.withResolvers<void>();
    const releaseRetry = Promise.withResolvers<void>();
    const retryRenamed = Promise.withResolvers<void>();
    let blockedRenames = 0;
    windowRenameFault.path = filePath;
    windowRenameFault.failNext = true;
    windowRenameFault.beforeFailure = async () => {
      blockedRenames += 1;
      if (blockedRenames === 1) {
        renameEntered.resolve();
        await releaseRename.promise;
        windowRenameFault.failNext = true;
      } else {
        retryEntered.resolve();
        await releaseRetry.promise;
      }
    };
    windowRenameFault.afterRetry = retryRenamed.resolve;
    try {
      expect(windows.accounts.isVerified(ACCOUNT)).toBe(false);
      setAccountSession(windows.session, ACCOUNT, "verified-fixture", true);
      await renameEntered.promise;
      expect(windows.accounts.isVerified(ACCOUNT)).toBe(true);
      const firstLoad = loadDraftPicks(windows, 101);
      const secondLoad = loadDraftPicks(windows, 202);
      expect(windows.perWindowState.get("window-b").landingDrafts).toEqual([]);

      releaseRename.resolve();
      const failedRetry = windows.snapshots.flush();
      await retryEntered.promise;
      expect(windows.perWindowState.get("window-b").landingDrafts).toEqual([]);

      releaseRetry.resolve();
      await Promise.allSettled([firstLoad, secondLoad, failedRetry]);
      await windows.snapshots.flush();
      await retryRenamed.promise;
      await loadDraftPicks(windows, 202);
      expect(windows.perWindowState.get("window-b")).toMatchObject({
        landingDrafts: expect.arrayContaining([
          expect.objectContaining({
            id: secondId,
            content: secondDraft.content,
          }),
          expect.objectContaining({
            id: thirdId,
            content: thirdDraft.content,
          }),
        ]),
        activeLandingDraftId: secondId,
        activeRoute: `/draft/${secondId}`,
      });
    } finally {
      releaseRename.resolve();
      releaseRetry.resolve();
      windowRenameFault.path = "";
      windowRenameFault.failNext = false;
      windowRenameFault.beforeFailure = null;
      windowRenameFault.afterRetry = null;
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a legacy claim with verified A when B replaces A before any window binds", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-unbound-landing-claim-owner-"),
    );
    const filePath = join(directory, "desktop-windows.json");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    const legacy = {
      ...buildDraft("unbound-legacy-draft"),
      content: { type: "doc", text: "Claimed before a window binds" },
    };
    await new PerWindowState(writer).update("window-a", {
      landingDrafts: [legacy],
      activeLandingDraftId: legacy.id,
      activeRoute: `/draft/${legacy.id}`,
    });
    await writer.flush();

    const windows = await registerDraftWindows(directory, true, false);
    const renameEntered = Promise.withResolvers<void>();
    const retryRenamed = Promise.withResolvers<void>();
    const releaseRename = Promise.withResolvers<void>();
    windowRenameFault.path = filePath;
    windowRenameFault.failNext = true;
    windowRenameFault.beforeFailure = async () => {
      renameEntered.resolve();
      await releaseRename.promise;
    };
    windowRenameFault.afterRetry = retryRenamed.resolve;
    try {
      setAccountSession(windows.session, ACCOUNT, "verified-a", true);
      await renameEntered.promise;
      expect(windows.accounts.isVerified(ACCOUNT)).toBe(true);

      setAccountSession(windows.session, "account-b", "verified-b", true);
      expect(windows.accounts.current().accountId).toBe("account-b");
      expect(
        windows.perWindowState.landingProjection("window-a").landingAdmissionId,
      ).toBeUndefined();

      releaseRename.resolve();
      await retryRenamed.promise;

      await loadWindowAccount(windows, 101, "account-b", "load-claim-owner-b");
      expect(windows.perWindowState.get("window-a").landingDrafts).toEqual([]);

      setAccountSession(windows.session, ACCOUNT, "verified-a-again", true);
      await loadWindowAccount(windows, 101, ACCOUNT, "load-claim-owner-a");
      expect(windows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [{ id: legacy.id, content: legacy.content }],
        activeLandingDraftId: legacy.id,
        activeRoute: `/draft/${legacy.id}`,
      });
    } finally {
      releaseRename.resolve();
      windowRenameFault.path = "";
      windowRenameFault.failNext = false;
      windowRenameFault.beforeFailure = null;
      windowRenameFault.afterRetry = null;
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("restores A's pending legacy claim after its window closes beside B and the app reopens", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-pending-claim-reopen-"),
    );
    const filePath = join(directory, "desktop-windows.json");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    const draft = {
      ...buildDraft("pending-claim-reopen-draft"),
      content: { type: "doc", text: "The claimed draft survives restart" },
    };
    await new PerWindowState(writer).update("window-a", {
      landingDrafts: [draft],
      activeLandingDraftId: draft.id,
      activeRoute: `/draft/${draft.id}`,
    });
    await writer.flush();

    const windows = await registerDraftWindows(directory, true, false);
    windows.registry.add("window-b", 202, buildWindow());
    const renameEntered = Promise.withResolvers<void>();
    const releaseRename = Promise.withResolvers<void>();
    const retryRenamed = Promise.withResolvers<void>();
    windowRenameFault.path = filePath;
    windowRenameFault.failNext = true;
    windowRenameFault.beforeFailure = async () => {
      renameEntered.resolve();
      await releaseRename.promise;
    };
    windowRenameFault.afterRetry = retryRenamed.resolve;
    let originalClosed = false;
    try {
      setAccountSession(windows.session, ACCOUNT, "verified-a", true);
      await renameEntered.promise;
      setAccountSession(windows.session, "account-b", "verified-b", true);
      const bindOtherWindowToB = loadWindowAccount(
        windows,
        202,
        "account-b",
        "bind-other-window-to-b",
      );
      await windows.registry.closeById("window-a");

      releaseRename.resolve();
      await retryRenamed.promise;
      await bindOtherWindowToB;
      expect(windows.perWindowState.get("window-b").landingDrafts).toEqual([]);
      await windows.snapshots.flush();
      await closeDraftWindows(windows);
      originalClosed = true;

      const reopened = await registerDraftWindows(directory, true, true);
      try {
        expect(
          initialRouteForRestoredWindow(reopened.perWindowState, "window-a"),
        ).toBe("/");
        await loadDraftPicks(reopened, 101);
        expect(reopened.perWindowState.get("window-a")).toMatchObject({
          landingDrafts: [{ id: draft.id, content: draft.content }],
          activeLandingDraftId: draft.id,
          activeRoute: `/draft/${draft.id}`,
        });
      } finally {
        await closeDraftWindows(reopened);
      }
    } finally {
      releaseRename.resolve();
      windowRenameFault.path = "";
      windowRenameFault.failNext = false;
      windowRenameFault.beforeFailure = null;
      windowRenameFault.afterRetry = null;
      if (!originalClosed) await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("assigns a late-read legacy claim to the verified account current when rows become readable", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-late-read-landing-claim-owner-"),
    );
    const filePath = join(directory, "desktop-windows.json");
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    const legacy = {
      ...buildDraft("late-read-legacy-draft"),
      content: { type: "doc", text: "Claimed at late read" },
    };
    await new PerWindowState(writer).update("window-a", {
      landingDrafts: [legacy],
      activeLandingDraftId: legacy.id,
      activeRoute: `/draft/${legacy.id}`,
    });
    await writer.flush();

    windowRenameFault.unreadablePath = filePath;
    const windows = await registerDraftWindows(directory, true, false);
    const renameEntered = Promise.withResolvers<void>();
    const retryRenamed = Promise.withResolvers<void>();
    const releaseRename = Promise.withResolvers<void>();
    windowRenameFault.path = filePath;
    windowRenameFault.failNext = true;
    windowRenameFault.beforeFailure = async () => {
      renameEntered.resolve();
      await releaseRename.promise;
    };
    windowRenameFault.afterRetry = retryRenamed.resolve;
    try {
      setAccountSession(windows.session, ACCOUNT, "verified-a", true);
      windowRenameFault.unreadablePath = "";
      const lateRead = loadDraftPicks(windows, 101);
      await renameEntered.promise;

      setAccountSession(windows.session, "account-b", "verified-b", true);
      releaseRename.resolve();
      await retryRenamed.promise;
      await expect(lateRead).resolves.toMatchObject({
        runnerHostFault: { code: "EIO" },
      });

      await loadWindowAccount(
        windows,
        101,
        "account-b",
        "late-read-load-claim-owner-b",
      );
      expect(windows.perWindowState.get("window-a").landingDrafts).toEqual([]);

      setAccountSession(windows.session, ACCOUNT, "verified-a-again", true);
      await loadWindowAccount(
        windows,
        101,
        ACCOUNT,
        "late-read-load-claim-owner-a",
      );
      expect(windows.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [{ id: legacy.id, content: legacy.content }],
        activeLandingDraftId: legacy.id,
        activeRoute: `/draft/${legacy.id}`,
      });
    } finally {
      releaseRename.resolve();
      windowRenameFault.path = "";
      windowRenameFault.unreadablePath = "";
      windowRenameFault.failNext = false;
      windowRenameFault.beforeFailure = null;
      windowRenameFault.afterRetry = null;
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a closed draft unselected when a stale route arrives after its close is saved", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-closed-draft-route-"),
    );
    try {
      const original = await registerDurableDraftWindows(directory);
      const draft = buildDraft("closed");
      try {
        await loadDraftPicks(original, 101);
        await admittedWindowUpdate(original, 101, {
          landingDrafts: [draft],
          activeLandingDraftId: draft.id,
          activeRoute: "/draft/closed",
        });
        expect(original.perWindowState.get("window-a")).toMatchObject({
          landingDrafts: [{ id: draft.id, content: draft.content }],
          activeLandingDraftId: draft.id,
          activeRoute: "/draft/closed",
        });
        await admittedWindowUpdate(original, 101, {
          landingDrafts: [{ ...draft, closed: true }],
          activeLandingDraftId: null,
        });
        expect(original.perWindowState.get("window-a")).toMatchObject({
          landingDrafts: [
            { id: draft.id, content: draft.content, closed: true },
          ],
          activeLandingDraftId: null,
          activeRoute: null,
        });
        await original.snapshots.flush();
        const staleRouteAcknowledgement = await admittedWindowUpdate(
          original,
          101,
          { activeRoute: "/draft/closed?view=preview" },
        );
        expect(staleRouteAcknowledgement).toMatchObject({
          revision: expect.any(Number),
        });
        expect(staleRouteAcknowledgement).not.toHaveProperty("landingRejected");
        expect(original.perWindowState.get("window-a")).toMatchObject({
          landingDrafts: [
            { id: draft.id, content: draft.content, closed: true },
          ],
          activeLandingDraftId: null,
          activeRoute: null,
        });
        await original.snapshots.flush();
      } finally {
        await closeDraftWindows(original);
      }
      const restored = await registerDurableDraftWindows(directory);
      try {
        expect(
          initialRouteForRestoredWindow(restored.perWindowState, "window-a"),
        ).toBe("/");
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
        ).toMatchObject({ landingDrafts: [], landingRoutePending: true });
        await expect(loadDraftPicks(restored, 101)).resolves.toMatchObject({
          kind: "loaded",
          accountId: ACCOUNT,
        });
        const projection = await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          101,
        );
        expect(projection).toMatchObject({
          landingDrafts: [
            { id: draft.id, content: draft.content, closed: true },
          ],
          activeLandingDraftId: null,
          activeRoute: null,
        });
        expect(projection).not.toHaveProperty("landingRoutePending");
        expect(projection).not.toHaveProperty("pendingLandingDraftId");
        expect(
          initialRouteForRestoredWindow(restored.perWindowState, "window-a"),
        ).toBe("/");
      } finally {
        await closeDraftWindows(restored);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not null the source's active-draft pointer when a DIFFERENT draft stayed active", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    await perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-b",
    });
    bridge.install();

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });

    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [draftB],
      activeLandingDraftId: "draft-b",
    });
    bridge.dispose();
  });

  it("prunes from the source's CURRENT snapshot, not the one read before the destination loaded", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    const draftC = buildDraft("draft-c");
    await perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();
    // The source keeps working while the destination loads: a third draft is
    // started and becomes active. Writing the pre-await array back wholesale
    // would erase it.
    let sourceUpdate: Promise<PerWindowStateUpdateAcknowledgement> | null =
      null;
    registry.duringCreate = () => {
      sourceUpdate = perWindowState.update("window-a", {
        landingDrafts: [draftA, draftB, draftC],
        activeLandingDraftId: "draft-c",
      });
    };

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });
    // The update is deliberately started while the destination is loading;
    // await its completion before checking the post-move snapshot.
    await sourceUpdate;

    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [draftB, draftC],
      // Read from the current snapshot too: the moved draft is no longer the
      // active one, so the pointer is left alone rather than nulled.
      activeLandingDraftId: "draft-c",
    });
    bridge.dispose();
  });

  it("moves the latest source edit accepted before the destination starts loading", async () => {
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const { bridge, perWindowState } = await buildBridge(registry);
    bridge.install();
    try {
      const update = ipcMainState.handlers.get(
        RunnerHostInvoke.perWindowStateUpdate,
      );
      if (update === undefined) throw new Error("update handler missing");
      const original = buildDraft("draft-a");
      const edited = {
        ...original,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Edited before transfer" }],
            },
          ],
        },
      };
      await update(sender(101), {
        landingDrafts: [original],
        activeLandingDraftId: original.id,
      });
      registry.beforeDestinationLoad = async () => {
        await update(sender(101), { landingDrafts: [edited] });
      };
      const move = await draftOpenHandler()(sender(101), original.id);
      expect(move).toEqual({ result: "moved", windowId: "created-1" });
      expect(perWindowState.get("created-1").landingDrafts).toMatchObject([
        edited,
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("keeps an acknowledged move exclusive when the source retries an older draft projection", async () => {
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const { bridge, perWindowState } = await buildBridge(registry);
    bridge.install();
    try {
      const update = ipcMainState.handlers.get(
        RunnerHostInvoke.perWindowStateUpdate,
      );
      if (update === undefined) throw new Error("update handler missing");
      const moved = buildDraft("draft-a");
      const stayed = buildDraft("draft-b");
      const earlier = {
        landingDrafts: [moved, stayed],
        activeLandingDraftId: moved.id,
      };
      await update(sender(101), earlier);
      expect(await draftOpenHandler()(sender(101), moved.id)).toEqual({
        result: "moved",
        windowId: "created-1",
      });

      await update(sender(101), earlier);

      expect(perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [stayed],
        activeLandingDraftId: null,
      });
      expect(perWindowState.get("created-1").landingDrafts).toMatchObject([
        moved,
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("answers a window's change while the state file cannot be read, without throwing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-unreadable-"));
    const filePath = join(directory, "desktop-windows.json");
    windowRenameFault.unreadablePath = filePath;
    const logger = { warn: vi.fn(), error: vi.fn() };
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const perWindowState = new PerWindowState(store);
    const { bridge } = await buildBridgeWithState(registry, perWindowState);
    bridge.install();
    try {
      const update = ipcMainState.handlers.get(
        RunnerHostInvoke.perWindowStateUpdate,
      );
      if (update === undefined) throw new Error("update handler missing");
      const reason =
        "Desktop state fault: DesktopStateFileUnreadableError (EACCES)";
      await expect(
        Promise.resolve(
          update(sender(101), { landingDrafts: [buildDraft("draft-a")] }),
        ),
      ).resolves.toEqual({ unwritten: true, reason });
      const { update: write } = buildPerWindowStateBridge();
      await expect(
        write({ landingDrafts: [buildDraft("draft-b")] }),
      ).rejects.toThrow(reason);
      // Kept for when the file reads.
      expect(perWindowState.get("window-a").landingDrafts).toMatchObject([
        { id: "draft-b" },
      ]);
    } finally {
      bridge.dispose();
      windowRenameFault.unreadablePath = "";
      await store.flush();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("persists the source removal and destination copy in the same window snapshot", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-move-draft-"));
    const filePath = join(directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const perWindowState = new PerWindowState(store);
    const { bridge } = await buildBridgeWithState(registry, perWindowState);
    const allowCreateToReturn = Promise.withResolvers<void>();
    registry.holdReturnFromCreate = allowCreateToReturn.promise;
    const destinationPublished = Promise.withResolvers<void>();
    perWindowState.on("change", ({ windowId }) => {
      if (windowId === "created-1") destinationPublished.resolve();
    });
    const draft = buildDraft("draft-a");
    await perWindowState.update("window-a", { landingDrafts: [draft] });
    bridge.install();
    const move = Promise.resolve(draftOpenHandler()(sender(101), draft.id));
    try {
      await destinationPublished.promise;
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      const saved = new PerWindowState(reopened);
      expect(saved.get("created-1").landingDrafts).toMatchObject([draft]);
      expect(saved.get("window-a").landingDrafts).toEqual([]);
    } finally {
      allowCreateToReturn.resolve();
      await move;
      await store.flush();
      bridge.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves destination edits and unrelated drafts if a stale rollback follows the transfer", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-move-rollback-"));
    const filePath = join(directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const perWindowState = new PerWindowState(store);
    const { bridge } = await buildBridgeWithState(registry, perWindowState);
    const original = buildDraft("draft-a");
    const local = buildDraft("draft-b");
    await perWindowState.update("window-a", {
      landingDrafts: [original, local],
    });
    registry.createFailure = new Error("destination load failed after edit");
    registry.duringCreate = () => {
      const destination = perWindowState.get("created-1");
      const row = destination.landingDrafts.find(
        (draft) => draft.id === original.id,
      );
      if (row === undefined) throw new Error("missing transferred draft");
      void perWindowState.update("created-1", {
        landingDrafts: [
          { ...row, content: { type: "doc", text: "saved edit" } },
          buildDraft("another-draft"),
        ],
      });
    };
    bridge.install();
    try {
      await expect(
        Promise.resolve(draftOpenHandler()(sender(101), original.id)),
      ).resolves.toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      await store.flush();
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      const saved = new PerWindowState(reopened);
      expect(saved.get("created-1").landingDrafts).toMatchObject([
        { id: original.id, content: { type: "doc", text: "saved edit" } },
        { id: "another-draft" },
      ]);
      expect(saved.get("window-a").landingDrafts).toEqual([local]);
      expect(registry.forceCloseRequests).toEqual([]);
    } finally {
      bridge.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the moved draft pick after a stale source delete and reopen", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-stale-source-delete-"),
    );
    const original = await registerDurableDraftWindows(directory);
    const moved = buildDraft("moved");
    await writeDraftPicks(original, [moved.id]);
    await admittedWindowUpdate(original, 101, {
      landingDrafts: [moved],
    });
    const accepted = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<void>();
    const persist = original.snapshots.setWindowSnapshots.bind(
      original.snapshots,
    );
    vi.spyOn(original.snapshots, "setWindowSnapshots").mockImplementation(
      (entries, lineage, publication) => {
        const written = persist(entries, lineage, publication);
        if (entries["created-1"] === undefined) return written;
        accepted.resolve();
        return written.then(() => delivered.promise);
      },
    );
    const move = admittedDraftMove(original, 101, moved.id);
    try {
      await accepted.promise;
      await admittedWindowUpdate(original, 101, {
        landingDraftEdits: [
          { kind: "remove", draftId: moved.id, ownershipEpoch: null },
        ],
        landingLineageEdits: [{ kind: "retire", draftId: moved.id }],
      });
      delivered.resolve();
      expect(await move).toMatchObject({ result: "moved" });
      await closeDraftWindows(original);
      const reopened = await registerDurableDraftWindows(directory);
      try {
        reopened.registry.add("created-1", 1001, buildWindow());
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.perWindowStateGet,
            1001,
            undefined,
          ),
        ).toMatchObject({ landingDrafts: [], landingRoutePending: true });
        await loadDraftPicks(reopened, 1001);
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.perWindowStateGet,
            1001,
            undefined,
          ),
        ).toMatchObject({
          landingDrafts: [{ id: moved.id }],
        });
        expect(await loadDraftPicks(reopened, 1001)).toMatchObject({
          records: {
            [RUN_SETTINGS]: {
              value: {
                state: { landingRunSettingsByDraftId: { [moved.id]: PICK } },
              },
            },
          },
        });
      } finally {
        await closeDraftWindows(reopened);
      }
    } finally {
      delivered.resolve();
      await closeDraftWindows(original);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retires only the abandoned removal after restart and keeps a live Undo's choice", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-abandoned-undo-"));
    const original = await registerDurableDraftWindows(directory);
    const live = buildDraft("live-undo");
    const dead = buildDraft("dead-undo");
    const stillPresent = buildDraft("undo-without-removal");
    const restored = { ...buildDraft("restored"), runSettingsKey: live.id };
    try {
      await writeDraftPicks(original, [live.id, dead.id, stillPresent.id]);
      await admittedWindowUpdate(original, 101, {
        landingDrafts: [live, dead, stillPresent],
      });
      await admittedWindowUpdate(original, 101, {
        landingDraftEdits: [live, dead].map((row) => ({
          kind: "remove",
          draftId: row.id,
          ownershipEpoch: null,
        })),
        landingLineageEdits: [live, dead, stillPresent].map((row) => ({
          kind: "offer-undo",
          draftId: row.id,
          undoOfferId: row.id,
        })),
      });
      await admittedWindowUpdate(original, 101, {
        landingDraftEdits: [
          { kind: "create", draft: restored, clearRevision: 0 },
        ],
        landingLineageEdits: [
          {
            kind: "link",
            predecessor: live.id,
            draftId: restored.id,
            undoOfferId: live.id,
          },
        ],
      });
      await closeDraftWindows(original);
      const reopened = await registerDurableDraftWindows(directory);
      try {
        await loadDraftPicks(reopened, 101);
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.perWindowStateGet,
            101,
            undefined,
          ),
        ).toMatchObject({
          landingDrafts: [
            { id: stillPresent.id },
            { id: restored.id, runSettingsKey: live.id },
          ],
        });
        expect(await loadDraftPicks(reopened, 101)).toHaveProperty(
          [
            "records",
            RUN_SETTINGS,
            "value",
            "state",
            "landingRunSettingsByDraftId",
          ],
          { [live.id]: PICK, [stillPresent.id]: PICK },
        );
      } finally {
        await closeDraftWindows(reopened);
      }
    } finally {
      await closeDraftWindows(original);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("lets the source type after rollback while another projection awaits its reply", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-rollback-publish-"),
    );
    const original = await registerDurableDraftWindows(directory);
    const draft = buildDraft("restored-after-load-error");
    await loadDraftPicks(original, 101);
    await admittedWindowUpdate(original, 101, {
      landingDrafts: [draft],
    });
    const rollbackAccepted = Promise.withResolvers<void>();
    const allowRollback = Promise.withResolvers<void>();
    const allowUnrelated = Promise.withResolvers<void>();
    const persist = original.snapshots.setWindowSnapshots.bind(
      original.snapshots,
    );
    vi.spyOn(original.snapshots, "setWindowSnapshots").mockImplementation(
      (entries, lineage, publication) => {
        const written = persist(entries, lineage, publication);
        const source = entries["window-a"];
        if (source?.activeRoute === "/settings/general")
          return written.then(() => allowUnrelated.promise);
        if (
          source?.landingDrafts.length === 1 &&
          entries["created-1"]?.landingDrafts.length === 0
        ) {
          rollbackAccepted.resolve();
          return written.then(() => allowRollback.promise);
        }
        return written;
      },
    );
    original.registry.createFailure = new Error("destination load failed");
    const move = expect(
      admittedDraftMove(original, 101, draft.id),
    ).resolves.toMatchObject({
      runnerHostFault: { code: null, name: "Error" },
    });
    let unrelated: Promise<unknown> | undefined;
    try {
      await rollbackAccepted.promise;
      unrelated = admittedWindowUpdate(original, 101, {
        activeRoute: "/settings/general",
      });
      allowRollback.resolve();
      await move;
      const renderedEpoch = observedDraftEpoch(original.source, draft.id);
      allowUnrelated.resolve();
      await unrelated;

      const content = { type: "doc", text: "typed after rollback" };
      await admittedWindowUpdate(original, 101, {
        landingDraftEdits: [
          {
            kind: "set",
            draftId: draft.id,
            ownershipEpoch: renderedEpoch,
            fields: { content },
            clearRevision: 0,
          },
        ],
      });
      const reopened = new DesktopStateStore({
        filePath: join(directory, "desktop-windows.json"),
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await reopened.load();
      const admitted = await bindReopenedLandingAccount(
        reopened,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(admitted.state.get("window-a")).toMatchObject({
          activeRoute: "/settings/general",
          landingDrafts: [{ id: draft.id, content }],
        });
      } finally {
        admitted.dispose();
      }
    } finally {
      allowRollback.resolve();
      allowUnrelated.resolve();
      await unrelated;
      await closeDraftWindows(original);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["empty", "with work"] as const)(
    "recovers the source and handles a destination that is %s when the rollback write fails",
    async (destination) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-rollback-retry-"),
      );
      const original = await registerDurableDraftWindows(directory);
      const draft = buildDraft("restored-after-eio");
      const unrelated = buildDraft("started-in-destination");
      const filePath = join(directory, "desktop-windows.json");
      const rollbackWriting = Promise.withResolvers<void>();
      const failRollback = Promise.withResolvers<void>();
      const retryRenamed = Promise.withResolvers<void>();
      const destinationCreated = Promise.withResolvers<void>();
      const allowCreateFailure = Promise.withResolvers<void>();
      original.registry.createFailure = new Error("destination load failed");
      original.registry.duringCreate = destinationCreated.resolve;
      original.registry.holdReturnFromCreate = allowCreateFailure.promise;
      try {
        await loadDraftPicks(original, 101);
        await admittedWindowUpdate(original, 101, {
          landingDrafts: [draft],
        });
        const failed = expect(
          admittedDraftMove(original, 101, draft.id),
        ).resolves.toMatchObject({
          runnerHostFault: { code: "EIO", name: "Error" },
        });
        await destinationCreated.promise;
        if (destination === "with work") {
          const loaded = await loadDraftPicks(original, 1001);
          expect(loaded).toMatchObject({ kind: "loaded", accountId: ACCOUNT });
          expect(original.registry.getRecordById("created-1")).not.toBeNull();
          expect(
            original.accounts.canWrite(
              "created-1",
              ACCOUNT,
              original.accounts.current().writeAdmissionId ??
                original.accounts.current().admissionId,
            ),
          ).toBe(true);
          expect(original.perWindowState.get("created-1")).toMatchObject({
            landingDrafts: [
              expect.objectContaining<Record<string, unknown>>({
                id: draft.id,
                content: draft.content,
              }),
            ],
          });
        }

        original.registry.quitting = true;
        windowRenameFault.path = filePath;
        windowRenameFault.failNext = true;
        windowRenameFault.beforeFailure = () => {
          rollbackWriting.resolve();
          return failRollback.promise;
        };
        windowRenameFault.afterRetry = retryRenamed.resolve;
        allowCreateFailure.resolve();
        await rollbackWriting.promise;
        let destinationWork: Promise<unknown> | null = null;
        if (destination === "with work") {
          destinationWork = admittedWindowUpdate(original, 1001, {
            landingDraftEdits: [
              { kind: "create", draft: unrelated, clearRevision: 0 },
            ],
          });
          expect(
            original.perWindowState
              .get("created-1")
              .landingDrafts.map(({ id }) => id),
          ).toContain(unrelated.id);
        }
        failRollback.resolve();
        await failed;
        if (destinationWork !== null) await destinationWork;
        await retryRenamed.promise;
        await original.snapshots.flush();

        const reopened = new DesktopStateStore({
          filePath,
          logger: { warn: vi.fn(), error: vi.fn() },
        });
        await reopened.load();
        const restoredSource = await bindReopenedLandingAccount(
          reopened,
          "window-a",
          ACCOUNT,
        );
        let restoredDestination: ReopenedLandingAccount | null = null;
        try {
          if (destination === "empty") {
            expect(original.registry.getRecordById("created-1")).toBeNull();
            expect(reopened.getWindowSnapshots()).not.toHaveProperty(
              "created-1",
            );
          } else {
            expect(original.registry.getRecordById("created-1")).not.toBeNull();
            restoredDestination = await bindReopenedLandingAccount(
              reopened,
              "created-1",
              ACCOUNT,
            );
            expect(
              restoredDestination.state.get("created-1").landingDrafts,
            ).toMatchObject([unrelated]);
          }
          const content = {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "typed after the disk recovered" },
                ],
              },
            ],
          };
          await admittedWindowUpdate(original, 101, {
            landingDraftEdits: [
              {
                kind: "set",
                draftId: draft.id,
                ownershipEpoch: observedDraftEpoch(original.source, draft.id),
                fields: { content },
                clearRevision: 0,
              },
            ],
          });
          await original.snapshots.flush();
          const latest = new DesktopStateStore({
            filePath,
            logger: { warn: vi.fn(), error: vi.fn() },
          });
          await latest.load();
          const latestSource = await bindReopenedLandingAccount(
            latest,
            "window-a",
            ACCOUNT,
          );
          let latestDestination: ReopenedLandingAccount | null = null;
          try {
            expect(
              latestSource.state.get("window-a").landingDrafts,
            ).toMatchObject([{ id: draft.id, content }]);
            if (destination === "with work") {
              latestDestination = await bindReopenedLandingAccount(
                latest,
                "created-1",
                ACCOUNT,
              );
              expect(
                latestDestination.state.get("created-1").landingDrafts,
              ).toMatchObject([unrelated]);
            }
          } finally {
            latestDestination?.dispose();
            latestSource.dispose();
          }
        } finally {
          restoredDestination?.dispose();
          restoredSource.dispose();
        }
      } finally {
        failRollback.resolve();
        allowCreateFailure.resolve();
        original.registry.holdReturnFromCreate = null;
        original.registry.duringCreate = null;
        windowRenameFault.path = "";
        windowRenameFault.failNext = false;
        windowRenameFault.beforeFailure = null;
        windowRenameFault.afterRetry = null;
        await closeDraftWindows(original);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("returns not-found and creates no window when the draft is absent from the source snapshot", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    await perWindowState.update("window-a", {
      landingDrafts: [buildDraft("draft-a")],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();

    await expect(
      Promise.resolve(
        draftOpenHandler()(sender(101), "draft-that-does-not-exist"),
      ),
    ).resolves.toEqual({ result: "not-found", windowId: "" });

    expect(registry.createCount).toBe(0);
    // Source is untouched - a refused move never mutates anything.
    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [{ id: "draft-a" }],
      activeLandingDraftId: "draft-a",
    });
    bridge.dispose();
  });

  it("clears and force-closes the seeded destination and rethrows when window creation fails", async () => {
    const registry = new FakeWindowRegistry();
    registry.createFailure = new Error("load failed");
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    await perWindowState.update("window-a", {
      landingDrafts: [draftA],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).resolves.toMatchObject({
      runnerHostFault: { code: null, name: "Error" },
    });

    // The destination was seeded during `beforeLoad` (before the create
    // promise rejected), so it must be explicitly unwound: cleared and
    // force-closed, never left as an orphaned window record or a leftover
    // per-window snapshot.
    expect(registry.closeRequests).toEqual([]);
    expect(registry.forceCloseRequests).toEqual(["created-1"]);
    expect(registry.getRecordById("created-1")).toBeNull();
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

    expect(perWindowState.get("window-a")).toMatchObject({
      activeLandingDraftId: "draft-a",
      landingDrafts: [{ ...draftA, ownershipEpoch: expect.any(String) }],
    });
    bridge.dispose();
  });
});

describe("quit while the import index is unreadable", () => {
  it.each([
    "readable on relaunch",
    "held on relaunch",
    "after an earlier Clear",
  ] as const)(
    "keeps the draft and image when the index is %s",
    async (restart) => {
      const directory = await mkdtemp(join(tmpdir(), "traycer-index-quit-"));
      const indexPath = join(directory, "preferences", "import.json");
      try {
        if (restart === "after an earlier Clear") {
          const before = await registerDurableDraftWindows(directory);
          await before.preferences.load();
          const oldImages = await installQuitTestImages(directory, before);
          try {
            await loadDraftPicks(before, 101);
            await saveQuitTestDraft(
              before,
              "old-draft",
              "Bytes before Clear",
              false,
            );
          } finally {
            oldImages.dispose();
          }
          // The cutoff landed before either the window or image cleanup.
          await before.preferences.clear({ requestId: "earlier-clear" });
          await closeDraftWindows(before);
        }

        windowRenameFault.unreadablePath = indexPath;
        const first = await registerDraftWindows(directory, true, true);
        const sends = installLandingStore(directory, first);
        const images = await installQuitTestImages(directory, first);
        await loadDraftPicks(first, 101);
        const id = allocateDraftId(101);
        const text = "Typed and pasted while the index was unreadable";
        const { draft, hash, bytes } = await saveQuitTestDraft(
          first,
          id,
          text,
          true,
        );
        sends.dispose();
        images.dispose();
        // The actual shell quit barrier flushes this store even if the index
        // is still unreadable. No recovery is allowed before the relaunch.
        await closeDraftWindows(first);

        if (restart !== "held on relaunch")
          windowRenameFault.unreadablePath = "";
        const relaunched = await registerDraftWindows(directory, true, true);
        const relaunchedSends = installLandingStore(directory, relaunched);
        const relaunchedImages = await installQuitTestImages(
          directory,
          relaunched,
        );
        try {
          expect(
            initialRouteForRestoredWindow(
              relaunched.perWindowState,
              "window-a",
            ),
          ).toBe("/");
          expect(
            await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
          ).toMatchObject({
            landingDrafts: [],
            landingRoutePending: true,
            activeLandingDraftId: null,
          });
          await loadDraftPicks(relaunched, 101);
          if (restart === "held on relaunch") {
            expect(
              await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
            ).toMatchObject({
              landingDrafts: [],
              landingRoutePending: true,
              activeLandingDraftId: null,
            });
            await releaseImportIndex(relaunched);
            await loadDraftPicks(relaunched, 101);
          }
          expect(
            initialRouteForRestoredWindow(
              relaunched.perWindowState,
              "window-a",
            ),
          ).toBe("/draft/" + id);
          expect(
            await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
          ).toMatchObject({ landingDrafts: [{ id, content: draft.content }] });
          if (restart === "held on relaunch") {
            expect(
              await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
            ).toMatchObject({
              activeLandingDraftId: id,
              activeRoute: "/draft/" + id,
            });
            expect(
              await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
            ).not.toHaveProperty("landingRoutePending");
          }
          expect(
            await draftWindowInvoke(RunnerHostInvoke.draftImagesList, 101),
          ).toMatchObject({ images: [{ hash, size: bytes.byteLength }] });
          expect([
            ...(await readFile(join(directory, "draft-images", hash))),
          ]).toEqual([...bytes]);
        } finally {
          await releaseImportIndex(relaunched);
          await relaunchedImages.clearCompleted();
          relaunchedImages.dispose();
          relaunchedSends.dispose();
          await closeDraftWindows(relaunched);
        }
      } finally {
        windowRenameFault.unreadablePath = "";
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("drops pending rows and images after a Clear that could not reach their files", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-index-quit-clear-"),
    );
    const preferencesDirectory = join(directory, "preferences");
    windowRenameFault.unreadablePath = join(
      preferencesDirectory,
      "import.json",
    );
    try {
      const first = await registerDraftWindows(directory, true, true);
      const sends = installLandingStore(directory, first);
      const images = await installQuitTestImages(directory, first);
      await loadDraftPicks(first, 101);
      await saveQuitTestDraft(
        first,
        allocateDraftId(101),
        "Clear this draft",
        true,
      );
      sends.dispose();
      images.dispose();
      await closeDraftWindows(first);

      // This launch can read the index and its markers. It stops after the
      // Clear commit, before the separate window and image stores clean up.
      windowRenameFault.unreadablePath = "";
      const clearing = new DesktopStateService({
        directory: preferencesDirectory,
        routes: DESKTOP_STATE_ROUTES,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        fs: nodeDesktopStateFs,
        clock: systemDesktopStateClock,
      });
      await clearing.load();
      await clearing.clear({ requestId: "clear-after-pending-write" });
      await clearing.flush();

      const relaunched = await registerDraftWindows(directory, true, true);
      const relaunchedImages = await installQuitTestImages(
        directory,
        relaunched,
      );
      try {
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
        ).toMatchObject({ landingDrafts: [] });
        expect(
          await draftWindowInvoke(RunnerHostInvoke.draftImagesList, 101),
        ).toMatchObject({ images: [] });
        expect(await readdir(join(directory, "draft-images"))).toEqual([
          "cleared.json",
        ]);
      } finally {
        relaunchedImages.dispose();
        await closeDraftWindows(relaunched);
      }
    } finally {
      windowRenameFault.unreadablePath = "";
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("landing drafts held while the import ledger cannot be read", () => {
  it("sends the drafts main lets back to their window while its own write is still out, and answers that write as unsaved", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-held-draft-ipc-"));
    const filePath = join(directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const writer = new DesktopStateStore({ filePath, logger });
    await writer.load();
    await new PerWindowState(writer).update("window-a", {
      landingDrafts: [buildDraft("held")],
    });
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    let fence: { generation: number; cutoff: number } | null = null;
    const listeners = new Set<(change: { kind: string }) => void>();
    store.bindClearFence({
      clearFence: () => fence,
      onChange: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    });
    const perWindowState = new PerWindowState(store);
    const registry = new FakeWindowRegistry();
    const source = buildWindow();
    registry.add("window-a", 101, source);
    const { bridge } = await buildBridgeWithState(registry, perWindowState);
    bridge.install();
    try {
      expect(perWindowState.get("window-a").landingDrafts).toEqual([]);
      const fresh = draftWindowInvoke(
        RunnerHostInvoke.perWindowStateUpdate,
        101,
        {
          landingDraftEdits: [
            { kind: "create", draft: buildDraft("fresh"), clearRevision: 0 },
          ],
        },
      );
      // The ledger can be read again while the window's write is still out.
      fence = { generation: 1, cutoff: 0 };
      for (const listener of listeners) listener({ kind: "ledger-ready" });
      expect(
        source.sentMessages
          .filter(
            ({ channel }) => channel === RunnerHostEvent.perWindowStateChange,
          )
          .map(({ payload }) =>
            parseLandingDrafts(
              (payload as { landingDrafts: unknown }).landingDrafts,
            ).map(({ id }) => id),
          ),
      ).toEqual([["fresh", "held"]]);
      // Written before the ledger could say whether a clear came after it.
      await expect(fresh).resolves.toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      await store.flush();
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      expect(
        reopened
          .getWindowSnapshots()
          ["window-a"]?.landingDrafts.map(({ id }) => id),
      ).toEqual(["fresh", "held"]);
    } finally {
      bridge.dispose();
      await store.flush();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("drafts of a window closed while another stays open", () => {
  const typed = (text: string) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

  async function listedInWindowA(
    windows: FullDurableDraftWindows,
    draftId: string,
    content: unknown,
  ): Promise<void> {
    await windows.snapshots.flush();
    const listed = {
      landingDrafts: expect.arrayContaining([
        expect.objectContaining({
          id: draftId,
          content,
          closedOnThisDevice: true,
        }),
      ]),
    };
    await expect(
      draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101, undefined),
    ).resolves.toMatchObject(listed);
    expect(
      windows.snapshots.durableWindowSnapshots()?.["window-a"],
    ).toMatchObject(listed);
  }

  it.each(["orderly close", "renderer loss"] as const)(
    "keeps a moved draft in Drafts after its new window's %s",
    async (ending) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-moved-draft-close-"),
      );
      const windows = await registerDraftWindows(directory, true, true);
      try {
        await loadDraftPicks(windows, 101);
        const draftId = "moved-then-closed";
        const content = typed("Typed in a fresh New task");
        await admittedWindowUpdate(windows, 101, {
          landingDrafts: [{ ...buildDraft(draftId), content }],
          activeLandingDraftId: draftId,
          activeRoute: "/draft/" + draftId,
        });
        windows.registry.beforeDestinationLoad = async () => {
          await loadDraftPicks(windows, 1001);
        };
        await expect(
          admittedDraftMove(windows, 101, draftId),
        ).resolves.toMatchObject({
          result: "moved",
          windowId: "created-1",
        });
        expect(windows.perWindowState.get("window-a").landingDrafts).toEqual(
          [],
        );
        await windows.snapshots.flush();

        const movedEpoch = windows.perWindowState
          .get("created-1")
          .landingDrafts.find(({ id }) => id === draftId)?.ownershipEpoch;
        expect(movedEpoch).toEqual(expect.any(String));

        if (ending === "orderly close")
          await windows.registry.closeById("created-1");
        else await windows.registry.forceCloseById("created-1", undefined);

        await listedInWindowA(windows, draftId, content);
        // The surviving window holds the moved incarnation, so it can edit it.
        const edited = typed("Edited where it was handed");
        await admittedWindowUpdate(windows, 101, {
          landingDraftEdits: [
            {
              kind: "set",
              draftId,
              ownershipEpoch: movedEpoch ?? null,
              fields: { content: edited },
              clearRevision: 0,
            },
          ],
        });
        expect(
          windows.perWindowState
            .get("window-a")
            .landingDrafts.find(({ id }) => id === draftId),
        ).toMatchObject({ content: edited, ownershipEpoch: movedEpoch });
      } finally {
        await closeDraftWindows(windows);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("keeps a second window's typed draft in Drafts after that window closes", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-second-window-close-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    try {
      windows.registry.add("window-b", 102, buildWindow());
      await loadDraftPicks(windows, 101);
      await loadDraftPicks(windows, 102);
      const draftId = "typed-in-window-b";
      const content = typed("Typed in the second window");
      await admittedWindowUpdate(windows, 102, {
        landingDrafts: [{ ...buildDraft(draftId), content }],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      await windows.snapshots.flush();

      await windows.registry.closeById("window-b");

      await listedInWindowA(windows, draftId, content);
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function closeWithUnreadableLedger(
    closeSource: (
      held: FullDurableDraftWindows,
      draftId: string,
    ) => Promise<void>,
  ): Promise<void> {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-close-ledger-held-"),
    );
    const draftId = "restored-before-ledger";
    const content = typed("Typed before the restart");
    const ledgerPath = join(directory, "landing-sends.json");
    let windows: FullDurableDraftWindows | null = null;
    let landing: LandingSendStore | null = null;
    const shutDown = async (): Promise<void> => {
      landing?.dispose();
      landing = null;
      if (windows !== null) await closeDraftWindows(windows);
      windows = null;
    };
    try {
      windows = await registerDraftWindows(directory, true, true);
      landing = installLandingStore(directory, windows);
      await loadDraftPicks(windows, 101);
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: [{ ...buildDraft(draftId), content }],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      await windows.snapshots.flush();
      await shutDown();

      await writeFile(ledgerPath, "not json");
      const held = await registerDraftWindows(directory, true, true);
      windows = held;
      const heldLanding = installLandingStore(directory, held);
      landing = heldLanding;
      held.registry.add("window-b", 102, buildWindow());
      await loadDraftPicks(held, 101);
      await loadDraftPicks(held, 102);
      expect(heldLanding.retiredState(draftId)).toBe("unknown");

      await closeSource(held, draftId);
      await held.snapshots.flush();
      const saved = await readFile(
        join(directory, "desktop-windows.json"),
        "utf8",
      );
      expect(saved).toContain(draftId);
      await shutDown();

      await rm(ledgerPath);
      const reopened = await registerDraftWindows(directory, true, true);
      windows = reopened;
      landing = installLandingStore(directory, reopened);
      await loadDraftPicks(reopened, 101);
      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).resolves.toMatchObject({ landingDrafts: [{ id: draftId, content }] });
      expect(
        Object.values(reopened.snapshots.getWindowSnapshots()).flatMap(
          ({ landingDrafts }) => landingDrafts,
        ),
      ).toEqual([expect.objectContaining({ id: draftId, content })]);
    } finally {
      await shutDown();
      await rm(directory, { recursive: true, force: true });
    }
  }

  it("keeps a closed window's restored draft while the delivery ledger is unreadable", () =>
    closeWithUnreadableLedger((held) => held.registry.closeById("window-a")));

  it("keeps the source draft when its window closes during an unmarked move awaiting admission", () =>
    closeWithUnreadableLedger(async (held, draftId) => {
      const waiting = Promise.withResolvers<void>();
      held.registry.duringCreate = waiting.resolve;
      const move = admittedDraftMove(held, 101, draftId);
      let destination: unknown;
      try {
        await Promise.race([waiting.promise, move]);
        await loadDraftPicks(held, 1001);
        destination = await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          1001,
        );
      } finally {
        await held.registry.closeById("window-a");
      }
      await expect(move).resolves.toEqual({
        result: "not-found",
        windowId: "",
      });
      expect(destination).toMatchObject({
        pendingLandingDraftId: draftId,
        landingDrafts: [],
      });
      expect(held.registry.getRecordById("created-1")).toBeNull();
      expect(
        held.snapshots.getWindowSnapshots()["window-b"]?.landingDrafts ?? [],
      ).toEqual([]);
    }));

  it("keeps a closed window's drafts with its account when only another account's window survives", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-close-other-account-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    try {
      await loadDraftPicks(windows, 101);
      const draftId = "account-a-draft";
      const content = typed("Typed under account A");
      await admittedWindowUpdate(windows, 101, {
        landingDrafts: [{ ...buildDraft(draftId), content }],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      await windows.snapshots.flush();
      setAccountSession(
        windows.session,
        "account-b",
        "synthetic-bearer-b",
        true,
      );
      windows.registry.add("window-b", 102, buildWindow());
      await expect(
        loadWindowAccount(windows, 102, "account-b", "load-window-b"),
      ).resolves.toMatchObject({ kind: "loaded", accountId: "account-b" });

      await windows.registry.closeById("window-a");
      await windows.snapshots.flush();

      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 102, undefined),
      ).resolves.toMatchObject({ landingDrafts: [] });
      const saved = JSON.parse(
        await readFile(join(directory, "desktop-windows.json"), "utf8"),
      );
      expect(JSON.stringify(saved.landingByAccount)).toContain(draftId);
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("locally closed account draft moves", () => {
  it("keeps A's locally closed draft owned but unselected through cold B and return to A", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-closed-account-return-"),
    );
    let initial: FullDurableDraftWindows | null = null;
    try {
      initial = await registerDraftWindows(directory, true, true);
      await loadDraftPicks(initial, 101);
      const draftId = "locally-closed-account-draft";
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Retained locally closed draft" }],
          },
        ],
      };
      const saved = await admittedWindowUpdate(initial, 101, {
        landingDrafts: [
          { ...buildDraft(draftId), content, closedOnThisDevice: true },
        ],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      expect(saved).toMatchObject({ revision: expect.any(Number) });
      await initial.snapshots.flush();
      expect(initial.perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [
          expect.objectContaining({
            id: draftId,
            content,
            closedOnThisDevice: true,
          }),
        ],
        activeLandingDraftId: null,
      });
      expect(
        initial.perWindowState.get("window-a").activeRoute ?? "",
      ).not.toMatch(/^\/draft\//);
      const firstRun = initial;
      initial = null;
      await closeDraftWindows(firstRun);

      const reopened = await registerDraftWindows(directory, true, false);
      try {
        setAccountSession(
          reopened.session,
          "account-b",
          "synthetic-bearer-b",
          true,
        );
        await expect(
          loadWindowAccount(reopened, 101, "account-b", "closed-draft-load-b"),
        ).resolves.toMatchObject({ kind: "loaded", accountId: "account-b" });
        const underB = await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          101,
          undefined,
        );
        expect(underB).toMatchObject({
          landingDrafts: [],
          activeLandingDraftId: null,
        });
        expect(underB).not.toMatchObject({ landingRoutePending: true });
        expect(
          reopened.perWindowState.get("window-a").activeRoute ?? "",
        ).not.toMatch(/^\/draft\//);
        expect(
          initialRouteForRestoredWindow(reopened.perWindowState, "window-a"),
        ).toBe("/");

        setAccountSession(
          reopened.session,
          ACCOUNT,
          "synthetic-a-return",
          true,
        );
        await expect(
          loadWindowAccount(reopened, 101, ACCOUNT, "closed-draft-return-a"),
        ).resolves.toMatchObject({ kind: "loaded", accountId: ACCOUNT });
        const returnedA = await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          101,
          undefined,
        );
        expect(returnedA).toMatchObject({
          landingDrafts: [
            expect.objectContaining({
              id: draftId,
              content,
              closedOnThisDevice: true,
            }),
          ],
          activeLandingDraftId: null,
        });
        expect(returnedA).not.toMatchObject({ landingRoutePending: true });
        expect(
          reopened.perWindowState.get("window-a").activeRoute ?? "",
        ).not.toMatch(/^\/draft\//);
        expect(
          initialRouteForRestoredWindow(reopened.perWindowState, "window-a"),
        ).toBe("/");
      } finally {
        await closeDraftWindows(reopened);
      }
    } finally {
      try {
        if (initial !== null) {
          const firstRun = initial;
          initial = null;
          await closeDraftWindows(firstRun);
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it("moves a locally closed A draft after destination loading and restores its open route", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-closed-draft-move-"),
    );
    let fixture: FullDurableDraftWindows | null = null;
    let moveInvocation: Promise<unknown> | null = null;
    const destinationLoading = Promise.withResolvers<void>();
    const continueLoading = Promise.withResolvers<void>();
    try {
      fixture = await registerDraftWindows(directory, true, true);
      const windows = fixture;
      await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
        kind: "loaded",
        accountId: ACCOUNT,
      });
      const draftId = "closed-draft-move-source";
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Moved from a locally closed row" },
            ],
          },
        ],
      };
      await expect(
        admittedWindowUpdate(windows, 101, {
          landingDrafts: [{ ...buildDraft(draftId), content }],
          activeLandingDraftId: draftId,
          activeRoute: "/draft/" + draftId,
        }),
      ).resolves.toMatchObject({ revision: expect.any(Number) });
      windows.registry.beforeDestinationLoad = async () => {
        destinationLoading.resolve();
        await continueLoading.promise;
      };
      moveInvocation = admittedDraftMove(windows, 101, draftId);
      const beforeRelease = await Promise.race([
        destinationLoading.promise.then(() => "destination-loading" as const),
        moveInvocation.then(() => "move-finished" as const),
      ]);
      expect(beforeRelease).toBe("destination-loading");
      const sourceDraft = windows.perWindowState
        .get("window-a")
        .landingDrafts.find((row) => row.id === draftId);
      if (sourceDraft === undefined) throw new Error("source draft missing");
      const closeAcknowledgement = await admittedWindowUpdate(windows, 101, {
        landingDrafts: [{ ...sourceDraft, closedOnThisDevice: true }],
        activeLandingDraftId: null,
        activeRoute: null,
      });
      expect(closeAcknowledgement).toMatchObject({
        revision: expect.any(Number),
      });
      const sourceBeforeRelease = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        101,
        undefined,
      );
      expect(sourceBeforeRelease).toMatchObject({
        landingDrafts: [
          expect.objectContaining({
            id: draftId,
            content,
            selection: null,
            closedOnThisDevice: true,
          }),
        ],
        activeLandingDraftId: null,
        activeRoute: null,
      });
      const sourceEpoch = windows.perWindowState
        .get("window-a")
        .landingDrafts.find((row) => row.id === draftId)?.ownershipEpoch;
      expect(sourceEpoch).toBeUndefined();
      expect(windows.registry.initialRoutes).toEqual(["/"]);
      await expect(loadDraftPicks(windows, 1001)).resolves.toMatchObject({
        kind: "loaded",
        accountId: ACCOUNT,
      });
      continueLoading.resolve();
      await expect(moveInvocation).resolves.toMatchObject({
        result: "moved",
        windowId: "created-1",
      });
      expect(windows.registry.closeRequests).not.toContain("window-a");
      expect(windows.registry.forceCloseRequests).not.toContain("window-a");
      const destination = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        1001,
        undefined,
      );
      expect(destination).toMatchObject({
        landingDrafts: [expect.objectContaining({ id: draftId, content })],
        activeLandingDraftId: draftId,
        activeRoute: "/draft/" + draftId,
      });
      const destinationDraft = windows.perWindowState
        .get("created-1")
        .landingDrafts.find((row) => row.id === draftId);
      expect(destinationDraft).toBeDefined();
      expect(destinationDraft).not.toHaveProperty("closedOnThisDevice");
      expect(destinationDraft?.ownershipEpoch).toEqual(expect.any(String));
      expect(destinationDraft?.ownershipEpoch).not.toBe(sourceEpoch);
      expect(
        initialRouteForRestoredWindow(windows.perWindowState, "created-1"),
      ).toBe("/draft/" + draftId);
      expect(windows.perWindowState.get("window-a").landingDrafts).toEqual([]);
    } finally {
      continueLoading.resolve();
      if (moveInvocation !== null) await moveInvocation.catch(() => undefined);
      try {
        if (fixture !== null) await closeDraftWindows(fixture);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it("restores a failed move's locally closed source row with a new ownership epoch", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-closed-draft-rollback-"),
    );
    let fixture: FullDurableDraftWindows | null = null;
    let moveInvocation: Promise<unknown> | null = null;
    const destinationLoading = Promise.withResolvers<void>();
    const continueLoading = Promise.withResolvers<void>();
    try {
      fixture = await registerDraftWindows(directory, true, true);
      const windows = fixture;
      await expect(loadDraftPicks(windows, 101)).resolves.toMatchObject({
        kind: "loaded",
        accountId: ACCOUNT,
      });
      const draftId = "closed-draft-rollback-source";
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Restored after a refused move" }],
          },
        ],
      };
      windows.registry.createFailure = new Error(
        "synthetic destination failure",
      );
      windows.registry.beforeDestinationLoad = async () => {
        destinationLoading.resolve();
        await continueLoading.promise;
      };
      await expect(
        admittedWindowUpdate(windows, 101, {
          landingDrafts: [{ ...buildDraft(draftId), content }],
          activeLandingDraftId: draftId,
          activeRoute: "/draft/" + draftId,
        }),
      ).resolves.toMatchObject({ revision: expect.any(Number) });
      moveInvocation = admittedDraftMove(windows, 101, draftId);
      const beforeRelease = await Promise.race([
        destinationLoading.promise.then(() => "destination-loading" as const),
        moveInvocation.then(() => "move-finished" as const),
      ]);
      expect(beforeRelease).toBe("destination-loading");
      const sourceDraft = windows.perWindowState
        .get("window-a")
        .landingDrafts.find((row) => row.id === draftId);
      if (sourceDraft === undefined) throw new Error("source draft missing");
      const closeAcknowledgement = await admittedWindowUpdate(windows, 101, {
        landingDrafts: [{ ...sourceDraft, closedOnThisDevice: true }],
        activeLandingDraftId: null,
        activeRoute: null,
      });
      expect(closeAcknowledgement).toMatchObject({
        revision: expect.any(Number),
      });
      const sourceBeforeRelease = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        101,
        undefined,
      );
      expect(sourceBeforeRelease).toMatchObject({
        landingDrafts: [
          expect.objectContaining({
            id: draftId,
            content,
            selection: null,
            closedOnThisDevice: true,
          }),
        ],
        activeLandingDraftId: null,
        activeRoute: null,
      });
      const sourceEpoch = windows.perWindowState
        .get("window-a")
        .landingDrafts.find((row) => row.id === draftId)?.ownershipEpoch;
      expect(sourceEpoch).toBeUndefined();
      continueLoading.resolve();
      await expect(moveInvocation).resolves.toMatchObject({
        runnerHostFault: { code: null, name: "Error" },
      });
      const rolledBack = windows.perWindowState
        .get("window-a")
        .landingDrafts.find((row) => row.id === draftId);
      expect(rolledBack).toMatchObject({
        id: draftId,
        content,
        closedOnThisDevice: true,
      });
      expect(rolledBack?.ownershipEpoch).toEqual(expect.any(String));
      expect(rolledBack?.ownershipEpoch).not.toBe(sourceEpoch);
      expect(windows.perWindowState.get("window-a").activeLandingDraftId).toBe(
        null,
      );
      expect(
        windows.perWindowState.get("window-a").activeRoute ?? "",
      ).not.toMatch(/^\/draft\//);
      await windows.snapshots.flush();
      expect(windows.registry.forceCloseRequests).toContain("created-1");
      expect(windows.registry.getRecordById("created-1")).toBeNull();
      expect(windows.registry.closeRequests).not.toContain("window-a");
    } finally {
      continueLoading.resolve();
      if (moveInvocation !== null) await moveInvocation.catch(() => undefined);
      try {
        if (fixture !== null) await closeDraftWindows(fixture);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });
});

describe("account-aware per-window reset", () => {
  it("ignores a delayed per-window clear after account Clear and rebind", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-account-window-clear-"),
    );
    const windows = await registerDraftWindows(directory, true, true);
    windows.perWindowState.followAcceptedClear(() =>
      windows.preferences.publishedClearRevision(),
    );
    try {
      await loadWindowAccount(windows, 101, ACCOUNT, "bind-before-clear");
      const acceptedClear = await draftWindowInvoke(
        RunnerHostInvoke.desktopStateClear,
        101,
        {
          requestId: "accepted-clear-before-window-reset",
        },
      );
      expect(acceptedClear).toMatchObject({ revision: expect.any(Number) });
      expect(
        remotePartitionStoreMocks.removeRemotePartitions,
      ).toHaveBeenCalledOnce();
      expect(
        remotePartitionStoreMocks.renewRemotePartitionWriterId,
      ).toHaveBeenCalledOnce();

      const appliedClearRevision = windows.preferences.publishedClearRevision();
      const rebound = await loadWindowAccount(
        windows,
        101,
        ACCOUNT,
        "rebind-after-clear",
      );
      expect(rebound).toMatchObject({ kind: "loaded", accountId: ACCOUNT });
      const draft = {
        ...buildDraft("post-clear-admitted-draft"),
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Synthetic post-clear content" }],
            },
          ],
        },
      };
      const neutralLayout = {
        version: 2,
        items: [
          {
            kind: "tab",
            id: "tab:epic:neutral-tab",
            ref: { kind: "epic", id: "neutral-tab" },
          },
        ],
      };
      await admittedWindowUpdate(windows, 101, {
        epicTabs: [
          { id: "neutral-tab", epicId: "epic-after-clear", name: "Work" },
        ],
        activeTabId: "neutral-tab",
        canvasByTabId: { "neutral-tab": { layout: "split" } },
        tabStripLayout: neutralLayout,
        activeRoute: "/epic/epic-after-clear",
        landingDraftEdits: [
          { kind: "create", draft, clearRevision: appliedClearRevision },
        ],
        activeLandingDraftId: draft.id,
      });

      const beforeReset = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        101,
      );
      expect(beforeReset).toMatchObject({
        epicTabs: [{ id: "neutral-tab", epicId: "epic-after-clear" }],
        activeTabId: "neutral-tab",
        canvasByTabId: { "neutral-tab": { layout: "split" } },
        tabStripLayout: neutralLayout,
        activeRoute: "/epic/epic-after-clear",
        landingDrafts: [draft],
        activeLandingDraftId: draft.id,
      });

      await expect(
        draftWindowInvoke(RunnerHostInvoke.perWindowStateClear, 101),
      ).resolves.toBeUndefined();
      const cleared = await draftWindowInvoke(
        RunnerHostInvoke.perWindowStateGet,
        101,
      );
      expect(cleared).toMatchObject({
        epicTabs: [{ id: "neutral-tab", epicId: "epic-after-clear" }],
        activeTabId: "neutral-tab",
        canvasByTabId: { "neutral-tab": { layout: "split" } },
        tabStripLayout: neutralLayout,
        activeRoute: "/epic/epic-after-clear",
        landingDrafts: [draft],
        activeLandingDraftId: draft.id,
      });
      expect(cleared).toHaveProperty("canvasByTabId", {
        "neutral-tab": { layout: "split" },
      });

      await windows.snapshots.flush();
      const reopenedStore = new DesktopStateStore({
        filePath: join(directory, "desktop-windows.json"),
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await reopenedStore.load();
      const reopened = await bindReopenedLandingAccount(
        reopenedStore,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(reopened.state.get("window-a")).toMatchObject({
          epicTabs: [{ id: "neutral-tab", epicId: "epic-after-clear" }],
          activeTabId: "neutral-tab",
          tabStripLayout: neutralLayout,
          activeRoute: "/epic/epic-after-clear",
          landingDrafts: [draft],
          activeLandingDraftId: draft.id,
        });
        expect(reopened.state.get("window-a").canvasByTabId).toEqual({
          "neutral-tab": { layout: "split" },
        });
      } finally {
        reopened.dispose();
        await reopenedStore.flush();
      }
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("empties the window that pressed an accepted Clear, and leaves another window of the account its tabs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-pressed-clear-"));
    const windows = await registerDraftWindows(directory, true, true);
    windows.registry.add("window-b", 202, buildWindow());
    windows.perWindowState.followAcceptedClear(() =>
      windows.preferences.publishedClearRevision(),
    );
    const opened = (name: string) => ({
      epicTabs: [{ id: `tab-${name}`, epicId: `epic-${name}`, name }],
      activeTabId: `tab-${name}`,
      canvasByTabId: { [`tab-${name}`]: { layout: "split" } },
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "tab",
            id: `tab:epic:tab-${name}`,
            ref: { kind: "epic", id: `tab-${name}` },
          },
        ],
      },
      activeRoute: `/epics/epic-${name}/tab-${name}`,
      landingDraftEdits: [
        {
          kind: "create" as const,
          draft: buildDraft(`draft-${name}`),
          clearRevision: windows.preferences.publishedClearRevision(),
        },
      ],
    });
    try {
      for (const senderId of [101, 202])
        await loadWindowAccount(windows, senderId, ACCOUNT, `bind-${senderId}`);
      await admittedWindowUpdate(windows, 101, opened("a"));
      await admittedWindowUpdate(windows, 202, opened("b"));

      expect(
        await draftWindowInvoke(RunnerHostInvoke.desktopStateClear, 101, {
          requestId: "clear-pressed-in-window-a",
        }),
      ).toMatchObject({ revision: expect.any(Number) });
      for (const senderId of [101, 202])
        await loadWindowAccount(
          windows,
          senderId,
          ACCOUNT,
          `rebind-${senderId}`,
        );

      const emptied = {
        epicTabs: [],
        activeTabId: null,
        canvasByTabId: {},
        tabStripLayout: null,
        activeRoute: null,
        landingDrafts: [],
      };
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).toMatchObject(emptied);
      const kept = {
        epicTabs: opened("b").epicTabs,
        canvasByTabId: opened("b").canvasByTabId,
        activeRoute: opened("b").activeRoute,
        landingDrafts: [],
      };
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 202),
      ).toMatchObject(kept);

      await windows.snapshots.flush();
      const reopenedStore = new DesktopStateStore({
        filePath: join(directory, "desktop-windows.json"),
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await reopenedStore.load();
      const reopened = await bindReopenedLandingAccount(
        reopenedStore,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(reopened.state.get("window-a")).toMatchObject(emptied);
        expect(reopenedStore.getWindowSnapshots()["window-b"]).toMatchObject(
          kept,
        );
      } finally {
        reopened.dispose();
        await reopenedStore.flush();
      }
    } finally {
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps task tabs, strip layout, canvases, route and start-page drafts through a removed credential for the returning account, hides them from another account, and clears them on Clear", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-signout-tabs-"));
    const tokenStore = new SignOutTokenStore();
    const windows = await registerDraftWindowsWithTokenStore(
      directory,
      true,
      true,
      tokenStore,
    );
    windows.perWindowState.followAcceptedClear(() =>
      windows.preferences.publishedClearRevision(),
    );
    const undelivered = new UndeliveredSendsStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock: systemDesktopStateClock,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      ledger: windows.preferences,
    });
    undelivered.load();
    const landing = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock: systemDesktopStateClock,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      ledger: windows.preferences,
    });
    landing.load();
    const stopRetirement = bindDesktopAccountRetirement(
      windows.preferences,
      windows.session,
      {
        undelivered,
        landing,
        windows: windows.snapshots,
        liveWindows: () => windows.perWindowState,
      },
    );
    const epicItem = {
      kind: "tab",
      id: "tab:epic:tab-a",
      ref: { kind: "epic", id: "tab-a" },
    } satisfies JsonValue;
    const draftItem = {
      kind: "tab",
      id: "tab:draft:draft-a",
      ref: { kind: "draft", id: "draft-a" },
    } satisfies JsonValue;
    const mixedLayout = {
      version: 2,
      items: [epicItem, draftItem],
      activeItemId: "tab:epic:tab-a",
      systemTabs: { history: null, settings: null },
      activationHistory: [
        { kind: "epic", id: "tab-a" },
        { kind: "draft", id: "draft-a" },
      ],
    } satisfies JsonValue;
    const neutralLayout = {
      version: 2,
      items: [epicItem],
      activeItemId: "tab:epic:tab-a",
      systemTabs: { history: null, settings: null },
      activationHistory: [{ kind: "epic", id: "tab-a" }],
    } satisfies JsonValue;
    const expectedTasks = {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { layout: "split" } },
      tabStripLayout: neutralLayout,
      activeRoute: "/epics/epic-a/tab-a",
    };
    const emptied = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      tabStripLayout: null,
      activeRoute: null,
      landingDrafts: [],
      activeLandingDraftId: null,
    };
    try {
      await loadWindowAccount(windows, 101, ACCOUNT, "bind-alice-signout");
      await admittedWindowUpdate(windows, 101, {
        ...expectedTasks,
        tabStripLayout: mixedLayout,
        activeLandingDraftId: "draft-a",
        landingDraftEdits: [
          {
            kind: "create",
            draft: buildDraft("draft-a"),
            clearRevision: windows.preferences.publishedClearRevision(),
          },
        ],
      });
      await windows.snapshots.flush();
      const windowsPath = join(directory, "desktop-windows.json");
      expect(
        JSON.parse(await readFile(windowsPath, "utf8")).landingByAccount[
          credentialAccountHash(ACCOUNT)
        ].windows["window-a"],
      ).toMatchObject({
        landingDrafts: [{ id: "draft-a" }],
        activeLandingDraftId: "draft-a",
        placements: [{ ref: { kind: "draft", id: "draft-a" } }],
      });

      tokenStore.emitRemoved({
        accountId: ACCOUNT,
        token: "fixture",
        legacyEmail: "",
      });
      await windows.preferences.flush();
      expect(windows.preferences.sharedAccountRecordsReady()).toBe(true);
      expect(windows.session.get().status).toBe("signed-out");
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).toMatchObject(emptied);

      expect(JSON.parse(await readFile(windowsPath, "utf8"))).toMatchObject({
        windows: { "window-a": emptied },
        landingByAccount: {
          [credentialAccountHash(ACCOUNT)]: {
            windows: {
              "window-a": {
                tasks: expectedTasks,
                landingDrafts: [{ id: "draft-a" }],
                activeLandingDraftId: "draft-a",
                placements: [{ ref: { kind: "draft", id: "draft-a" } }],
              },
            },
          },
        },
      });

      // Another account signing in while Alice is signed out does not see
      // Alice's kept tabs, drafts, strip layout, canvases or route (in-session
      // or cold).
      setAccountSession(windows.session, "bob", "fixture-bob", true);
      await loadWindowAccount(windows, 101, "bob", "bind-bob-after-signout");
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).toMatchObject(emptied);

      const coldBobStore = new DesktopStateStore({
        filePath: windowsPath,
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await coldBobStore.load();
      const coldBob = await bindReopenedLandingAccount(
        coldBobStore,
        "window-a",
        "bob",
      );
      try {
        expect(coldBob.state.get("window-a")).toMatchObject(emptied);
        expect(coldBobStore.getRestorableWindowEntries()).toEqual([]);
      } finally {
        coldBob.dispose();
        await coldBobStore.flush();
      }

      // Alice returning gets her tabs, strip layout, canvases, route and
      // draft with its placement back (in-session and on a cold start).
      const returned = {
        ...expectedTasks,
        landingDrafts: [{ id: "draft-a" }],
        activeLandingDraftId: "draft-a",
        landingPlacements: [{ ref: { kind: "draft", id: "draft-a" } }],
      };
      setAccountSession(windows.session, ACCOUNT, "fixture-alice-return", true);
      await loadWindowAccount(windows, 101, ACCOUNT, "bind-alice-return");
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).toMatchObject(returned);

      const coldAliceStore = new DesktopStateStore({
        filePath: windowsPath,
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await coldAliceStore.load();
      const coldAlice = await bindReopenedLandingAccount(
        coldAliceStore,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(
          coldAliceStore
            .getRestorableWindowEntries()
            .map(({ windowId }) => windowId),
        ).toEqual(["window-a"]);
        expect(coldAlice.state.get("window-a")).toMatchObject(returned);
      } finally {
        coldAlice.dispose();
        await coldAliceStore.flush();
      }

      // Pressing Clear local data in Alice's window after she returns removes
      // her kept tabs, drafts, strip layout, canvases and route (in-session
      // and cold).
      expect(
        await draftWindowInvoke(RunnerHostInvoke.desktopStateClear, 101, {
          requestId: "clear-alice-after-signout-return",
        }),
      ).toMatchObject({ revision: expect.any(Number) });
      await loadWindowAccount(
        windows,
        101,
        ACCOUNT,
        "rebind-alice-after-clear",
      );
      expect(
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
      ).toMatchObject(emptied);

      await windows.snapshots.flush();
      const coldClearedStore = new DesktopStateStore({
        filePath: windowsPath,
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await coldClearedStore.load();
      const coldCleared = await bindReopenedLandingAccount(
        coldClearedStore,
        "window-a",
        ACCOUNT,
      );
      try {
        expect(coldCleared.state.get("window-a")).toMatchObject(emptied);
      } finally {
        coldCleared.dispose();
        await coldClearedStore.flush();
      }
    } finally {
      stopRetirement();
      landing.dispose();
      undelivered.dispose();
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });
});
