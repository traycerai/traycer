import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  landingDraftContentFingerprint,
  type LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import { LandingSendStore } from "../../desktop-state/landing-send-store";
import {
  nodeUndeliveredSendsFs,
  UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
  UndeliveredSendsStore,
} from "../../desktop-state/undelivered-sends-store";
import { undeliveredSendRecordKey } from "@traycer-clients/shared/undelivered-sends-operations";
import { DraftImageStore } from "../../draft-images/draft-image-store";
import { buildPerWindowStateBridge } from "../../../electron-preload/per-window-state-bridge";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import type {
  IpcManagedWindow,
  IpcWindowRecord,
  IpcWindowRegistry,
} from "../runner-ipc-bridge";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import { PerWindowState } from "../../windows/per-window-state";
import type {
  PerWindowLandingDraft,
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
    this.recordsByWindowId.set(windowId, { windowId, webContentsId, window });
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

async function buildBridgeWithState(
  registry: FakeWindowRegistry,
  perWindowState: PerWindowState,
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
    authTokenStore: undefined,
    windowRegistry: registry,
    ownership: new EpicWindowOwnership(null),
    perWindowState,
    authSession: session,
    quitState: { isQuitting: () => registry.quitting },
  });
  return { bridge, perWindowState, session };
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
  return registerDraftWindows(directory, false);
}

async function registerDraftWindows(
  directory: string,
  followImportIndex: boolean,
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
  const { bridge, session } = await buildBridgeWithState(
    registry,
    perWindowState,
  );
  const accounts = new DesktopStateAdmissions(session);
  session.set({
    status: "signed-in",
    token: "fixture",
    profile: { userId: ACCOUNT, userName: ACCOUNT, email: "alice@example.com" },
    credentialVersion: 0,
  });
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
  };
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
      writes: [{ kind: "create", key, value }],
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
  windows: FullDurableDraftWindows & {
    readonly perWindowState: PerWindowState;
    readonly bridge: {
      installLandingSends: (
        store: LandingSendStore,
        windows: PerWindowState,
      ) => void;
    };
  },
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
    requestId: "load-window-account",
    importReport: EMPTY_IMPORT,
    emailImport: null,
  });
}

interface AwaitedDraftWindows {
  readonly accounts: DesktopStateAdmissions;
}

async function writeDraftPicks(
  windows: AwaitedDraftWindows,
  drafts: readonly string[],
): Promise<void> {
  await loadDraftPicks(windows, 101);
  for (const draftKey of drafts) {
    await draftWindowInvoke(RunnerHostInvoke.desktopStateSetItem, 101, {
      requestId: "choose-model:" + draftKey,
      admissionId: windows.accounts.current().admissionId,
      clearRevision: 0,
      id: { key: RUN_SETTINGS, accountId: ACCOUNT },
      edit: {
        version: 2,
        fields: [],
        operation: { kind: "run-draft", draftKey, ...PICK },
      },
    });
  }
}

async function closeDraftWindows(
  windows: FullDurableDraftWindows,
): Promise<void> {
  windows.bridge.dispose();
  windows.accounts.dispose();
  await windows.snapshots.flush();
  await windows.preferences.flush();
}

type FullDurableDraftWindows = AwaitedDraftWindows & {
  readonly bridge: { dispose(): void };
  readonly snapshots: DesktopStateStore;
  readonly preferences: DesktopStateService;
};

async function installQuitTestImages(
  directory: string,
  windows: FullDurableDraftWindows & {
    readonly bridge: { installDraftImages(store: DraftImageStore): void };
  },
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

async function saveQuitTestDraft(id: string, text: string, buffered: boolean) {
  const bytes = new TextEncoder().encode(text);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const draft = {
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
    await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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

function draftOpenHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
  );
  if (handler === undefined) {
    throw new Error("open-draft-in-new-window handler missing");
  }
  return handler;
}

beforeEach(() => {
  ipcMainState.handlers.clear();
  ipcMainState.syncListeners.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("openDraftInNewWindow (windowsRequestOpenDraftInNewWindow)", () => {
  it("moves the draft into a freshly created window with a new owner incarnation", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    perWindowState.update("window-a", {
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
        sentFingerprints: () => new Set(),
        latestSendSequence: () => null,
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
      sentFingerprints: () => new Set(),
      latestSendSequence: () => null,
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
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingDrafts: [{ ...buildDraft("moved"), closed: true }],
          activeLandingDraftId: "moved",
        });
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
            101,
            "moved",
          ),
        ).toEqual({ result: "moved", windowId: "created-1" });
      } finally {
        await closeDraftWindows(original);
      }
      const restored = await registerDurableDraftWindows(directory);
      try {
        restored.registry.add("created-1", 1001, buildWindow());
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
    "sends from the destination window with an initially %s import index",
    async (index) => {
      const directory = await mkdtemp(
        join(tmpdir(), "traycer-draft-move-index-"),
      );
      const indexPath = join(directory, "preferences", "import.json");
      const fixture = await registerDurableDraftWindows(directory);
      const windowPath = join(directory, "desktop-windows.json");
      let preClearWindows: string | null = null;
      try {
        await fixture.preferences.load();
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingDrafts: [buildDraft("old-draft")],
          activeLandingDraftId: "old-draft",
          activeRoute: "/draft/old-draft",
        });
        if (index === "unreadable") {
          preClearWindows = await readFile(windowPath, "utf8");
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
        }
      } finally {
        await closeDraftWindows(fixture);
      }
      if (preClearWindows !== null) {
        // The earlier Clear reached disk before its window cleanup did.
        await writeFile(windowPath, preClearWindows);
        windowRenameFault.unreadablePath = indexPath;
      }
      const windows = await registerDraftWindows(directory, true);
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
        staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
      });
      handoffs.setAccountRetirementEvidence(
        () => windows.preferences.sharedAccountRecordsReady(),
        (entries) => windows.preferences.legacySendAccountsToRetire(entries),
      );
      handoffs.load();
      windows.bridge.installUndeliveredSends(handoffs);
      try {
        if (index === "unreadable") {
          expect(
            initialRouteForRestoredWindow(windows.perWindowState, "window-a"),
          ).toBe("/draft/old-draft");
          expect(
            await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
          ).toMatchObject({
            pendingLandingDraftId: "old-draft",
            landingDrafts: [],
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
        const draft = {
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
        if (index === "unreadable") {
          const originalDraft = {
            ...buildDraft(allocateDraftId(101)),
            content: draft.content,
          };
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
            landingDraftEdits: [
              { kind: "create", draft: originalDraft, clearRevision: 0 },
            ],
          });
          const stamp = {
            epicId: "epic-original",
            hostId: "host-a",
            accountId: ACCOUNT,
            sentAt: 1,
            fingerprint: landingDraftContentFingerprint(originalDraft.content),
          };
          expect(
            landingSync(101, {
              kind: "stamp",
              draftId: originalDraft.id,
              stamp,
            }),
          ).toMatchObject({ kind: "stamped" });
          saveInitialChatOverIpc(101, stamp.epicId);
          expect(
            landingSync(101, {
              kind: "settle",
              draftId: originalDraft.id,
              epicId: stamp.epicId,
              sentAt: stamp.sentAt,
              outcome: "landed",
            }),
          ).toMatchObject({ kind: "settled" });
          expect(
            landingSync(101, {
              kind: "check-draft",
              draftId: originalDraft.id,
            }),
          ).toMatchObject({ kind: "draft-checked", delivered: true });
          expect(
            await readFile(join(directory, "landing-sends.json"), "utf8"),
          ).toContain("epic-original");
        }
        let sourceRelinquishedAtLoad = false;
        let destinationOwnedAtLoad = false;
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
          destinationOwnedAtLoad = windows.perWindowState
            .landingProjection("created-1")
            .landingDrafts.some(({ id }) => id === draft.id);
        };
        expect(
          await draftWindowInvoke(
            RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
            101,
            draft.id,
          ),
        ).toEqual({ result: "moved", windowId: "created-1" });
        expect({ sourceRelinquishedAtLoad, destinationOwnedAtLoad }).toEqual({
          sourceRelinquishedAtLoad: true,
          destinationOwnedAtLoad: true,
        });
        expect(windows.registry.initialRoutes).toEqual(["/draft/" + draft.id]);
        expect(
          await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 1001),
        ).toMatchObject({
          activeLandingDraftId: draft.id,
          activeRoute: "/draft/" + draft.id,
          landingDrafts: [{ id: draft.id, content: draft.content }],
        });
        if (index === "unreadable") {
          expect(landingSync(1001, { kind: "retirement-view" })).toMatchObject({
            snapshot: {
              retiredIds: null,
              freshIds: expect.arrayContaining([draft.id]),
            },
          });
        }
        const stamp = {
          epicId: "epic-target",
          hostId: "host-a",
          accountId: ACCOUNT,
          sentAt: 1,
          fingerprint: landingDraftContentFingerprint(draft.content),
        };
        // A target has the same send admission as its origin, including while
        // the preferences index cannot tell us about an earlier Clear.
        expect(
          landingSync(1001, { kind: "stamp", draftId: draft.id, stamp }),
        ).toMatchObject({ kind: "stamped" });
        const targetHandoff = saveInitialChatOverIpc(1001, stamp.epicId);

        if (index === "unreadable") {
          await releaseImportIndex(windows);
          await windows.snapshots.flush();
          expect(
            syncFromWindow(RunnerHostSync.undeliveredSends, 1001, {
              kind: "get",
              key: targetHandoff,
            }),
          ).toMatchObject({
            kind: "value",
            value: expect.stringContaining(stamp.epicId),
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
          expect(windows.perWindowState.get("window-a").landingDrafts).toEqual(
            [],
          );
        }
        expect(
          landingSync(1001, {
            kind: "settle",
            draftId: draft.id,
            epicId: stamp.epicId,
            sentAt: stamp.sentAt,
            outcome: "landed",
          }),
        ).toMatchObject({ kind: "settled" });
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
    const windows = await registerDraftWindows(directory, true);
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
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
        landingDraftEdits: [{ kind: "create", draft, clearRevision: 0 }],
        activeLandingDraftId: draft.id,
        activeRoute: "/draft/" + draft.id,
      });
      windows.registry.createFailure = new Error("destination load failed");
      expect(
        await draftWindowInvoke(
          RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
          101,
          draft.id,
        ),
      ).toMatchObject({ runnerHostFault: { code: null, name: "Error" } });
      expect(windows.registry.forceCloseRequests).toEqual(["created-1"]);
      const restoredEpoch = observedDraftEpoch(windows.source, draft.id);
      expect(restoredEpoch).toEqual(expect.any(String));
      const expectedNotices = [
        { windowId: "window-a", ownsDraft: false },
        { windowId: "created-1", ownsDraft: true },
        { windowId: "created-1", ownsDraft: false },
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
      expect(reopened.getWindowSnapshots()).toMatchObject({
        "window-a": {
          landingDrafts: [{ id: draft.id, ownershipEpoch: restoredEpoch }],
          activeRoute: "/draft/" + draft.id,
        },
      });
      expect(reopened.getWindowSnapshots()).not.toHaveProperty("created-1");
      expect(ownershipNotices).toEqual(expectedNotices);
    } finally {
      await releaseImportIndex(windows);
      store.dispose();
      await closeDraftWindows(windows);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the dirty draft for the hidden account when its window closes", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-hidden-draft-close-"),
    );
    const fixture = await registerDurableDraftWindows(directory);
    try {
      const { perWindowState, registry } = fixture;
      const accountB = "account-b";
      const clean = buildDraft("b-landing-draft");
      const dirty: PerWindowLandingDraft = {
        ...clean,
        content: {
          type: "doc",
          content: [{ type: "text", text: "unsent edit" }],
        },
        localContentEdit: true,
      };
      registry.add("window-b", 102, buildWindow());
      await perWindowState.setLandingAccount(accountB);
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
        landingDrafts: [dirty],
      });
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 102, {
        landingDrafts: [clean],
      });
      await perWindowState.setLandingAccount(ACCOUNT);
      const current = buildDraft("closing-account-draft");
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
        landingDraftEdits: [
          { kind: "create", draft: current, clearRevision: 0 },
        ],
      });

      await registry.closeById("window-a");
      await fixture.snapshots.flush();
      expect(fixture.snapshots.getWindowSnapshots()).not.toHaveProperty(
        "window-a",
      );
      expect(
        perWindowState.landingProjection("window-b").landingDrafts,
      ).toEqual([]);

      const reopened = new DesktopStateStore({
        filePath: join(directory, "desktop-windows.json"),
        logger: { warn: vi.fn(), error: vi.fn() },
      });
      await reopened.load();
      expect(reopened.getWindowSnapshots()).toMatchObject({
        "window-b": { landingDrafts: [{ ...dirty, draftAccountId: accountB }] },
      });
      expect(reopened.getWindowSnapshots()).not.toHaveProperty("window-a");

      await perWindowState.setLandingAccount(accountB);
      expect(
        await draftWindowInvoke(
          RunnerHostInvoke.perWindowStateGet,
          102,
          undefined,
        ),
      ).toMatchObject({
        landingDrafts: [{ ...dirty, draftAccountId: accountB }],
      });
    } finally {
      await closeDraftWindows(fixture);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not reopen a closed draft after its close reaches disk before the tab route write", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "traycer-closed-draft-route-"),
    );
    try {
      const original = await registerDurableDraftWindows(directory);
      const draft = buildDraft("closed");
      try {
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingDrafts: [draft],
          activeLandingDraftId: draft.id,
          activeRoute: "/draft/closed",
        });
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingDrafts: [{ ...draft, closed: true }],
          activeLandingDraftId: null,
        });
        expect(original.perWindowState.get("window-a")).toMatchObject({
          landingDrafts: [{ id: draft.id, closed: true }],
          activeLandingDraftId: null,
          activeRoute: "/draft/closed",
        });
      } finally {
        await closeDraftWindows(original);
      }
      const restored = await registerDurableDraftWindows(directory);
      try {
        expect(
          initialRouteForRestoredWindow(restored.perWindowState, "window-a"),
        ).toBe("/");
        expect(restored.perWindowState.get("window-a")).toMatchObject({
          landingDrafts: [{ id: draft.id, closed: true }],
          activeLandingDraftId: null,
        });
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
    perWindowState.update("window-a", {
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
    perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();
    // The source keeps working while the destination loads: a third draft is
    // started and becomes active. Writing the pre-await array back wholesale
    // would erase it.
    registry.duringCreate = () => {
      perWindowState.update("window-a", {
        landingDrafts: [draftA, draftB, draftC],
        activeLandingDraftId: "draft-c",
      });
    };

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });
    // The prune is deferred by a microtask so a throwing `update` cannot fail
    // the move.
    await Promise.resolve();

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
    await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
    const move = draftWindowInvoke(
      RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
      101,
      moved.id,
    );
    try {
      await accepted.promise;
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
        landingDrafts: [live, dead, stillPresent],
      });
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
    await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
      draftWindowInvoke(
        RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
        101,
        draft.id,
      ),
    ).resolves.toMatchObject({
      runnerHostFault: { code: null, name: "Error" },
    });
    let unrelated: Promise<unknown> | undefined;
    try {
      await rollbackAccepted.promise;
      unrelated = draftWindowInvoke(
        RunnerHostInvoke.perWindowStateUpdate,
        101,
        { activeRoute: "/settings/general" },
      );
      allowRollback.resolve();
      await move;
      const renderedEpoch = observedDraftEpoch(original.source, draft.id);
      allowUnrelated.resolve();
      await unrelated;

      const content = { type: "doc", text: "typed after rollback" };
      await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
      expect(reopened.getWindowSnapshots()["window-a"]).toMatchObject({
        activeRoute: "/settings/general",
        landingDrafts: [{ id: draft.id, content }],
      });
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
      original.registry.createFailure = new Error("destination load failed");
      original.registry.duringCreate = () => {
        windowRenameFault.path = filePath;
        windowRenameFault.failNext = true;
        windowRenameFault.beforeFailure = () => {
          rollbackWriting.resolve();
          return failRollback.promise;
        };
        windowRenameFault.afterRetry = retryRenamed.resolve;
      };
      try {
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
          landingDrafts: [draft],
        });
        const failed = expect(
          draftWindowInvoke(
            RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
            101,
            draft.id,
          ),
        ).resolves.toMatchObject({
          runnerHostFault: { code: "EIO", name: "Error" },
        });
        await rollbackWriting.promise;
        original.registry.quitting = true;
        const addedWork =
          destination === "empty"
            ? null
            : draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 1001, {
                landingDraftEdits: [
                  { kind: "create", draft: unrelated, clearRevision: 0 },
                ],
              });
        failRollback.resolve();
        await failed;
        // No renderer write or flush starts the recovery of an empty window.
        await retryRenamed.promise;
        await addedWork;
        await original.snapshots.flush();

        const reopened = new DesktopStateStore({
          filePath,
          logger: { warn: vi.fn(), error: vi.fn() },
        });
        await reopened.load();
        const restored = reopened.getWindowSnapshots();
        if (destination === "empty") {
          expect(original.registry.getRecordById("created-1")).toBeNull();
          expect(restored).not.toHaveProperty("created-1");
        } else {
          expect(original.registry.getRecordById("created-1")).not.toBeNull();
          expect(restored["created-1"]?.landingDrafts).toMatchObject([
            unrelated,
          ]);
        }
        const content = { type: "doc", text: "typed after the disk recovered" };
        await draftWindowInvoke(RunnerHostInvoke.perWindowStateUpdate, 101, {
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
        await reopened.load();
        expect(
          reopened.getWindowSnapshots()["window-a"]?.landingDrafts,
        ).toMatchObject([{ id: draft.id, content }]);
      } finally {
        failRollback.resolve();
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
    perWindowState.update("window-a", {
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
    perWindowState.update("window-a", {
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
            await saveQuitTestDraft("old-draft", "Bytes before Clear", false);
          } finally {
            oldImages.dispose();
          }
          // The cutoff landed before either the window or image cleanup.
          await before.preferences.clear({ requestId: "earlier-clear" });
          await closeDraftWindows(before);
        }

        windowRenameFault.unreadablePath = indexPath;
        const first = await registerDraftWindows(directory, true);
        const sends = installLandingStore(directory, first);
        const images = await installQuitTestImages(directory, first);
        const id = allocateDraftId(101);
        const text = "Typed and pasted while the index was unreadable";
        const { draft, hash, bytes } = await saveQuitTestDraft(id, text, true);
        sends.dispose();
        images.dispose();
        // The actual shell quit barrier flushes this store even if the index
        // is still unreadable. No recovery is allowed before the relaunch.
        await closeDraftWindows(first);

        if (restart !== "held on relaunch")
          windowRenameFault.unreadablePath = "";
        const relaunched = await registerDraftWindows(directory, true);
        const relaunchedSends = installLandingStore(directory, relaunched);
        const relaunchedImages = await installQuitTestImages(
          directory,
          relaunched,
        );
        try {
          if (restart === "held on relaunch") {
            expect(
              await draftWindowInvoke(RunnerHostInvoke.perWindowStateGet, 101),
            ).toMatchObject({ landingDrafts: [], pendingLandingDraftId: id });
            await releaseImportIndex(relaunched);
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
      const first = await registerDraftWindows(directory, true);
      const sends = installLandingStore(directory, first);
      const images = await installQuitTestImages(directory, first);
      await saveQuitTestDraft(allocateDraftId(101), "Clear this draft", true);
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

      const relaunched = await registerDraftWindows(directory, true);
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
    await perWindowState.setLandingAccount(ACCOUNT);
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
            ).map(({ id, draftAccountId }) => ({ id, draftAccountId })),
          ),
      ).toEqual([
        [
          { id: "fresh", draftAccountId: ACCOUNT },
          { id: "held", draftAccountId: ACCOUNT },
        ],
      ]);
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
          ["window-a"]?.landingDrafts.map(({ id, draftAccountId }) => ({
            id,
            draftAccountId,
          })),
      ).toEqual([
        { id: "fresh", draftAccountId: ACCOUNT },
        { id: "held", draftAccountId: ACCOUNT },
      ]);
    } finally {
      bridge.dispose();
      await store.flush();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
