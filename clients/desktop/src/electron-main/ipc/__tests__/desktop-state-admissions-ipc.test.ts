import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { RemovedAccountCredentials } from "@traycer/protocol/config/credentials-mutation";
import {
  EMPTY_RETIREMENT_HISTORY,
  type CredentialRetirementHistory,
} from "@traycer/protocol/config/credentials-wal";
import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";
import type {
  DesktopStateAdmission,
  DesktopStateImportReport,
  DesktopStateLoadAccountResult,
  DesktopStateRecordValue,
  DesktopStateRemoveResult,
  DesktopStateRoute,
} from "../../../ipc-contracts/desktop-state-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import type { DesktopAuthSessionSnapshot } from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DesktopStateService } from "../../desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import { drainQuitState } from "../../desktop-state/quit-state-drain";
import {
  createTrackedFs,
  FakeClock,
  FsControl,
  holdFirstWrite,
  isStoreTemp,
  RecordingLogger,
  type HeldWrite,
  type TrackedFs,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import type {
  IpcManagedWindow,
  IpcWindowRecord,
  IpcWindowRegistryEvent,
} from "../runner-ipc-bridge";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { PerWindowState } from "../../windows/per-window-state";
import { registerDesktopStateIpc } from "../desktop-state-ipc";
import {
  initRemotePartitionStore,
  remotePartitionWriterId,
  removeRemotePartitions,
} from "../../browser-view/remote-network/remote-partition-store";

vi.mock(
  "../../browser-view/remote-network/remote-partition-store",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/remote-network/remote-partition-store")
      >();
    return {
      ...actual,
      removeRemotePartitions: vi.fn(actual.removeRemotePartitions),
    };
  },
);

const START_MS = 1_735_689_600_000;
const OPEN_IMPORT_WAIT_MS = 2_000;
/** Ordinary writes reach disk one batch after the turn that accepted them. */
const BATCH_MS = 100;
const RUN_KEY = "traycer-gui-app:composer-run-settings";
const RUN_FILE = "composer-run-settings";
const PINS_KEY = "traycer-gui-app:surface-host-selection";
const PINS_FILE = "surface-host-selection";
const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const EMAIL_A = "a@example.com";
const EMAIL_B = "b@example.com";
const WINDOW_1 = "window-1";
const WINDOW_2 = "window-2";
const CONTENTS_1 = 11;
const CONTENTS_2 = 22;

const EMPTY_SCAN: DesktopStateImportReport = {
  kind: "complete",
  values: {},
};

const routes: readonly DesktopStateRoute[] = [
  {
    key: RUN_KEY,
    file: RUN_FILE,
    scope: "account",
    record: "persist",
    members: null,
  },
  {
    key: PINS_KEY,
    file: PINS_FILE,
    scope: "account",
    record: "persist",
    members: { kind: "surface-host-selection" },
  },
];

type InvokeHandler = (
  event: IpcMainInvokeEvent,
  ...args: unknown[]
) => unknown | Promise<unknown>;

interface FanOutCall {
  readonly channel: string;
  readonly payload: unknown;
}

interface SentCall {
  readonly windowId: string;
  readonly channel: string;
  readonly payload: unknown;
}

const WINDOW: IpcManagedWindow = {
  isDestroyed: () => false,
  isFocused: () => false,
  isVisible: () => true,
  show: () => undefined,
  focus: () => undefined,
  webContents: {
    send: () => undefined,
  },
};

class RecordingBridge {
  readonly invokes = new Map<string, InvokeHandler>();
  readonly syncs = new Map<string, () => unknown>();
  readonly fanOuts: FanOutCall[] = [];
  readonly sent: SentCall[] = [];
  readonly disposeFns: Array<() => void> = [];
  departedPinHost: string | null = null;
  private selection: SelectionAuthoritySnapshot | null = null;
  private readonly selectionListeners = new Set<() => void>();
  selectionSnapshot(): SelectionAuthoritySnapshot | null {
    return this.selection;
  }
  onSelectionPlacementChanged(listener: () => void): () => void {
    this.selectionListeners.add(listener);
    return () => {
      this.selectionListeners.delete(listener);
    };
  }
  select(snapshot: SelectionAuthoritySnapshot): void {
    this.selection = snapshot;
    for (const listener of this.selectionListeners) listener();
  }
  pinHostAbsentFromCompleteFleet(hostId: string): boolean {
    return hostId === this.departedPinHost;
  }
  private readonly windows = new Map<number, string>();

  readonly authSession: DesktopAuthSession;
  readonly perWindowState?: PerWindowState;

  constructor(authSession: DesktopAuthSession, windows: PerWindowState | null) {
    this.authSession = authSession;
    if (windows !== null) this.perWindowState = windows;
    this.windows.set(CONTENTS_1, WINDOW_1);
    this.windows.set(CONTENTS_2, WINDOW_2);
  }

  private readonly removals = new Set<
    (removed: RemovedAccountCredentials, cancelled: string | null) => void
  >();

  private readonly retirementListeners = new Set<
    (history: CredentialRetirementHistory | null) => void
  >();

  readonly authTokenStore = {
    onAccountRetirements: (
      listener: (history: CredentialRetirementHistory | null) => void,
    ): (() => void) => {
      this.retirementListeners.add(listener);
      return () => {
        this.retirementListeners.delete(listener);
      };
    },
    onCredentialRemoved: (
      listener: (
        removed: RemovedAccountCredentials,
        cancelled: string | null,
      ) => void,
    ): (() => void) => {
      this.removals.add(listener);
      return () => {
        this.removals.delete(listener);
      };
    },
  };

  accountEvidenceFailed(): void {
    for (const listener of this.retirementListeners) listener(null);
  }

  credentialRemoved(removed: RemovedAccountCredentials): void {
    for (const listener of this.removals) listener(removed, null);
  }

  private readonly registryListeners = new Set<() => void>();

  readonly windowRegistry = {
    getRecordByWebContentsId: (
      webContentsId: number,
    ): IpcWindowRecord | null => {
      const windowId = this.windows.get(webContentsId);
      if (windowId === undefined) return null;
      return { windowId, webContentsId, window: WINDOW };
    },
    getRecordById: (windowId: string): IpcWindowRecord | null => {
      for (const [webContentsId, id] of this.windows) {
        if (id === windowId) return { windowId, webContentsId, window: WINDOW };
      }
      return null;
    },
    on: (_event: IpcWindowRegistryEvent, listener: () => void): void => {
      this.registryListeners.add(listener);
    },
    off: (_event: IpcWindowRegistryEvent, listener: () => void): void => {
      this.registryListeners.delete(listener);
    },
  };

  /** Close the window that owns `webContentsId`, as the registry reports it. */
  closeWindow(webContentsId: number): void {
    this.windows.delete(webContentsId);
    for (const listener of [...this.registryListeners]) listener();
  }

  handleInvoke(channel: string, handler: InvokeHandler): void {
    this.invokes.set(channel, handler);
  }

  handleSync(channel: string, compute: () => unknown): void {
    this.syncs.set(channel, compute);
  }

  fanOut(channel: string, payload: unknown): void {
    this.fanOuts.push({ channel, payload });
  }

  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean {
    this.sent.push({ windowId, channel, payload });
    return true;
  }
}

interface Harness {
  readonly directory: string;
  readonly clock: FakeClock;
  readonly fs: TrackedFs;
  readonly session: DesktopAuthSession;
  readonly accounts: DesktopStateAdmissions;
  readonly service: DesktopStateService;
  readonly bridge: RecordingBridge;
}

const NO_WINDOW_FILE = {
  flush: () => Promise.resolve(),
  isDrained: () => true,
  changeCount: () => 0,
};

async function withHarness(
  control: FsControl,
  run: (harness: Harness) => Promise<void>,
): Promise<void> {
  await withHarnessUsingRoutes(control, routes, run, {});
}

async function withHarnessUsingRoutes(
  control: FsControl,
  serviceRoutes: readonly DesktopStateRoute[],
  run: (harness: Harness) => Promise<void>,
  options: {
    readonly readAccountRetirements?: () => Promise<CredentialRetirementHistory>;
    readonly savedWindows?: (
      store: DesktopStateStore,
      directory: string,
    ) => Promise<void>;
  },
): Promise<void> {
  const directory = await mkdtemp(
    join(tmpdir(), "traycer-desktop-state-admissions-"),
  );
  await initRemotePartitionStore(
    join(directory, "browser-remote-partitions.json"),
  );
  const clock = new FakeClock(START_MS);
  const fs = createTrackedFs(control);
  const session = new DesktopAuthSession();
  const accounts = new DesktopStateAdmissions(session);
  const service = new DesktopStateService({
    directory,
    routes: serviceRoutes,
    fs,
    clock,
    logger: new RecordingLogger(),
    ...(options.readAccountRetirements === undefined
      ? {}
      : { readAccountRetirements: options.readAccountRetirements }),
  });
  const disk =
    options.savedWindows === undefined
      ? null
      : new DesktopStateStore({
          filePath: join(directory, "desktop-windows.json"),
          logger: new RecordingLogger(),
        });
  if (disk !== null) {
    await disk.load();
    await options.savedWindows?.(disk, directory);
  }
  const bridge = new RecordingBridge(
    session,
    disk === null ? null : new PerWindowState(disk),
  );
  const endPicksCopy = registerDesktopStateIpc(bridge, service, accounts, {
    retiredState: () => "live",
    retirementReady: () => true,
    onRetirementChange: () => () => undefined,
  });
  try {
    await service.load();
    await run({ directory, clock, fs, session, accounts, service, bridge });
  } finally {
    await drainQuitState({
      endPicksCopy,
      windows: disk ?? NO_WINDOW_FILE,
      service,
    });
    accounts.dispose();
    for (const dispose of bridge.disposeFns) dispose();
    await rm(directory, { recursive: true, force: true });
  }
}

async function withHeldLedger(
  run: (harness: Harness, recover: () => void) => Promise<void>,
): Promise<void> {
  const control = new FsControl();
  let failRead = true;
  control.readFileError = (path) =>
    failRead && basename(path) === "import.json"
      ? Object.assign(new Error("ledger EIO"), { code: "EIO" })
      : null;
  await withHarness(control, (harness) =>
    run(harness, () => {
      failRead = false;
    }),
  );
}

function signedIn(userId: string, email: string): DesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token: `token-${userId}`,
    profile: { userId, userName: userId, email },
    credentialVersion: 0,
  };
}

function signingIn(): DesktopAuthSessionSnapshot {
  return {
    status: "signing-in",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
}

function signedOut(): DesktopAuthSessionSnapshot {
  return {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
}

function signedOutUnclassified(): DesktopAuthSessionSnapshot {
  return {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
}

function attemptFailed(): DesktopAuthSessionSnapshot {
  return {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
}

/** A named retirement of the session main holds. A tokenless snapshot cannot do this. */
function endSession(session: DesktopAuthSession): void {
  const current = session.get();
  const accountId = current.profile?.userId;
  if (accountId === undefined || current.token === null) return;
  session.endRemovedToken(accountId, current.token);
}

function record(label: string): DesktopStateRecordValue {
  return { version: 1, state: { label } };
}

function importing(label: string): DesktopStateImportReport {
  return {
    kind: "complete",
    values: { [RUN_KEY]: JSON.stringify(record(label)) },
  };
}

function accountHash(accountId: string): string {
  return createHash("sha256")
    .update(accountId, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function eventFor(webContentsId: number): IpcMainInvokeEvent {
  const event: IpcMainInvokeEvent = {
    sender: { id: webContentsId },
  } as IpcMainInvokeEvent;
  return event;
}

function invoke(
  bridge: RecordingBridge,
  channel: string,
  webContentsId: number,
  payload: unknown,
): Promise<unknown> {
  const handler = bridge.invokes.get(channel);
  if (handler === undefined) {
    return Promise.reject(new Error(`no handler for ${channel}`));
  }
  // Production `handleInvoke` rejects a sender the window registry no longer
  // has before the desktop-state handler runs. These events have no
  // `senderFrame`, so this is the registry half of that check.
  if (bridge.windowRegistry.getRecordByWebContentsId(webContentsId) === null) {
    return Promise.reject(
      new Error(`IPC sender not trusted for channel ${channel}`),
    );
  }
  // A handler's refusal is thrown synchronously; surface it as a rejection.
  return Promise.resolve().then(() =>
    handler(eventFor(webContentsId), payload),
  );
}

function isAdmission(value: unknown): value is DesktopStateAdmission {
  if (typeof value !== "object" || value === null) return false;
  if (!("admissionId" in value) || !("accountId" in value)) return false;
  const accountId = value.accountId;
  return (
    typeof value.admissionId === "number" &&
    (accountId === null || typeof accountId === "string")
  );
}

function isLoadResult(value: unknown): value is DesktopStateLoadAccountResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value.kind === "loaded" || value.kind === "stale")
  );
}

function isRemoveResult(value: unknown): value is DesktopStateRemoveResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "removeLocalStorage" in value &&
    value.removeLocalStorage === true
  );
}

function loadResult(value: unknown): DesktopStateLoadAccountResult {
  if (!isLoadResult(value)) {
    throw new Error("loadAccount answered an unexpected shape");
  }
  return value;
}

function admissionFans(bridge: RecordingBridge): DesktopStateAdmission[] {
  const fans: DesktopStateAdmission[] = [];
  for (const call of bridge.fanOuts) {
    if (call.channel !== RunnerHostEvent.desktopStateAdmission) continue;
    if (!isAdmission(call.payload)) {
      throw new Error("admission fan-out was not an admission");
    }
    fans.push(call.payload);
  }
  return fans;
}

function recordAccount(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("kind" in payload) || payload.kind !== "record") return null;
  if (!("id" in payload)) return null;
  const id = payload.id;
  if (typeof id !== "object" || id === null || !("accountId" in id))
    return null;
  return typeof id.accountId === "string" ? id.accountId : null;
}

function sentWindows(bridge: RecordingBridge, accountId: string): string[] {
  const windows: string[] = [];
  for (const message of bridge.sent) {
    if (message.channel !== RunnerHostEvent.desktopStateChange) continue;
    if (recordAccount(message.payload) !== accountId) continue;
    windows.push(message.windowId);
  }
  return windows;
}

function changeFanCount(bridge: RecordingBridge): number {
  let count = 0;
  for (const call of bridge.fanOuts) {
    if (call.channel === RunnerHostEvent.desktopStateChange) count += 1;
  }
  return count;
}

async function bindWindow(
  harness: Harness,
  webContentsId: number,
  accountId: string,
  requestId: string,
): Promise<void> {
  const result = loadResult(
    await invoke(
      harness.bridge,
      RunnerHostInvoke.desktopStateLoadAccount,
      webContentsId,
      {
        requestId,
        admissionId: harness.accounts.current().admissionId,
        appliedClearRevision: harness.accounts.current().clearRevision ?? 0,
        accountId,
        importReport: EMPTY_SCAN,
        emailImport: null,
      },
    ),
  );
  expect(result.kind).toBe("loaded");
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string" ? code : null;
}

async function writtenNames(
  directory: string,
  file: string,
  accountId: string,
): Promise<readonly string[]> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const prefix = `${file}.${accountHash(accountId)}.`;
  return names.filter((name) => name.startsWith(prefix));
}

async function arrived(): Promise<void> {
  for (let step = 0; step < 5; step += 1) await Promise.resolve();
}

/** What a new process finds in the account's file. A refused write is absent. */
async function reopenedLabel(
  directory: string,
  accountId: string,
): Promise<string | null> {
  const service = new DesktopStateService({
    directory,
    routes,
    fs: createTrackedFs(new FsControl()),
    clock: new FakeClock(START_MS),
    logger: new RecordingLogger(),
  });
  await service.load();
  const loaded = await service.loadAccount({
    requestId: "reopen",
    accountId,
    importReport: EMPTY_SCAN,
    emailImport: null,
    admit: () => true,
    stillAdmitted: () => true,
  });
  if (loaded === null) return null;
  const found = Object.hasOwn(loaded.records, RUN_KEY)
    ? loaded.records[RUN_KEY]
    : undefined;
  if (found === undefined) return null;
  return runLabel(found.value);
}

function runLabel(value: DesktopStateRecordValue | null): string | null {
  if (value === null) return null;
  const state = value.state;
  if (typeof state !== "object" || state === null || !("label" in state)) {
    return null;
  }
  const label = state.label;
  return typeof label === "string" ? label : null;
}

describe("desktop state admissions", () => {
  it("keeps the admitted account through an interactive sign-in, then changes ids on retirement", async () => {
    await withHarness(
      new FsControl(),
      async ({ session, accounts, bridge }) => {
        expect(accounts.current()).toEqual({ admissionId: 1, accountId: null });

        session.set(signedIn(ACCOUNT_A, EMAIL_A));
        expect(accounts.current()).toEqual({
          admissionId: 2,
          accountId: ACCOUNT_A,
        });

        session.set(signingIn());
        expect(accounts.current()).toEqual({
          admissionId: 2,
          accountId: ACCOUNT_A,
        });

        session.set(attemptFailed());
        expect(accounts.current()).toEqual({
          admissionId: 2,
          accountId: ACCOUNT_A,
        });

        session.set(signedOutUnclassified());
        expect(accounts.current()).toEqual({
          admissionId: 2,
          accountId: ACCOUNT_A,
        });

        endSession(session);
        expect(accounts.current()).toEqual({ admissionId: 3, accountId: null });

        session.set(signingIn());
        expect(accounts.current()).toEqual({ admissionId: 3, accountId: null });

        session.set(signedIn(ACCOUNT_B, EMAIL_B));
        const admitted = accounts.current().admissionId;
        expect(accounts.current()).toEqual({
          admissionId: 4,
          accountId: ACCOUNT_B,
        });

        session.set({
          status: "signed-in",
          token: `token-${ACCOUNT_B}`,
          profile: { userId: ACCOUNT_B, userName: "renamed", email: EMAIL_B },
          credentialVersion: 0,
        });
        expect(accounts.current()).toEqual({
          admissionId: admitted,
          accountId: ACCOUNT_B,
        });

        endSession(session);
        expect(accounts.current()).toEqual({ admissionId: 5, accountId: null });

        expect(admissionFans(bridge)).toEqual([
          { admissionId: 2, accountId: ACCOUNT_A },
          { admissionId: 3, accountId: null },
          { admissionId: 4, accountId: ACCOUNT_B },
          { admissionId: 5, accountId: null },
        ]);
      },
    );
  });

  it("admits an unverified identity from setLocal without using the network", async () => {
    const calls: string[] = [];
    const previous = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL): Promise<Response> => {
      void input;
      calls.push("fetch");
      return Promise.reject(new Error("offline"));
    }) as typeof fetch;
    try {
      await withHarness(
        new FsControl(),
        async ({ session, accounts, bridge }) => {
          const generation = session.beginSet();
          const restored = session.setLocal(
            {
              status: "unverified",
              token: "local-token",
              profile: {
                userId: ACCOUNT_A,
                userName: ACCOUNT_A,
                email: EMAIL_A,
              },
              credentialVersion: 0,
            },
            generation,
          );

          expect(restored).toBe(true);
          expect(session.get().status).toBe("unverified");
          expect(accounts.current()).toEqual({
            admissionId: 2,
            accountId: ACCOUNT_A,
          });
          expect(calls).toEqual([]);
          const answered = await invoke(
            bridge,
            RunnerHostInvoke.desktopStateAdmission,
            CONTENTS_1,
            undefined,
          );
          expect(answered).toEqual({ admissionId: 2, accountId: ACCOUNT_A });
        },
      );
    } finally {
      globalThis.fetch = previous;
    }
  });
});

describe("surface pin IPC", () => {
  it.each([
    {
      cause: "prune after a sibling repins",
      live: { slot: "replacement" },
      departed: "removed",
      operation: { kind: "pin-prune", hostId: "removed" },
      expected: { slot: "replacement" },
    },
    {
      cause: "prune after membership returns",
      live: { slot: "removed" },
      departed: null,
      operation: { kind: "pin-prune", hostId: "removed" },
      expected: { slot: "removed" },
    },
    {
      cause: "prune after complete removal",
      live: { slot: "removed" },
      departed: "removed",
      operation: { kind: "pin-prune", hostId: "removed" },
      expected: {},
    },
    {
      cause: "latch after a sibling fills the slot",
      live: { slot: "replacement" },
      departed: null,
      operation: { kind: "pin-latch", surfaceKey: "slot", hostId: "removed" },
      expected: { slot: "replacement" },
    },
    {
      cause: "move after a sibling fills the destination",
      live: { slot: "removed", destination: "replacement" },
      departed: null,
      operation: {
        kind: "pin-move",
        fromKey: "slot",
        toKey: "destination",
        hostId: "removed",
      },
      expected: { slot: "removed", destination: "replacement" },
    },
    {
      cause: "move after a sibling changes the source",
      live: { slot: "replacement" },
      departed: null,
      operation: {
        kind: "pin-move",
        fromKey: "slot",
        toKey: "destination",
        hostId: "removed",
      },
      expected: { slot: "replacement" },
    },
  ])(
    "decides $cause against the live records",
    async ({ live, departed, operation, expected }) => {
      await withHarness(new FsControl(), async (harness) => {
        const { bridge, session, accounts, service, directory } = harness;
        session.set(signedIn(ACCOUNT_A, EMAIL_A));
        await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-pruning-window");
        await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "bind-pinning-window");
        const id = { key: PINS_KEY, accountId: ACCOUNT_A };
        const admissionId = accounts.current().admissionId;
        await invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_1, {
          requestId: "seed-pin",
          admissionId,
          id,
          value: { version: 1, state: { selections: { slot: "removed" } } },
        });
        bridge.departedPinHost = "removed";
        const queuedEdit = {
          requestId: "late-pin-edit",
          admissionId,
          id,
          clearRevision: 0,
          value: { version: 1, state: { selections: {} } },
          edit: {
            version: 1,
            fields: [],
            operation,
          },
        };
        await invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_2, {
          requestId: "sibling-pin",
          admissionId,
          id,
          value: { version: 1, state: { selections: live } },
        });
        bridge.departedPinHost = departed;
        await invoke(
          bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_1,
          queuedEdit,
        );
        await service.flush();
        const reopened = new DesktopStateService({
          directory,
          routes,
          fs: createTrackedFs(new FsControl()),
          clock: new FakeClock(START_MS),
          logger: new RecordingLogger(),
        });
        const loaded = await reopened.loadAccount({
          requestId: "reopen",
          accountId: ACCOUNT_A,
          importReport: EMPTY_SCAN,
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
        expect(loaded?.records[PINS_KEY]?.value?.state).toEqual({
          selections: expected,
        });
      });
    },
  );
  it("tells a window admitted while the ledger was unread what the ledger holds, once it reads", async () => {
    await withHeldLedger(async (harness, recover) => {
      const { bridge, session, accounts, service } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-while-unread");
      expect(accounts.current().stagingCutoffs).toBeNull();
      const before = accounts.current().admissionId;

      recover();
      await service.flush();

      const latest = admissionFans(bridge).at(-1);
      expect(latest?.admissionId).toBeGreaterThan(before);
      expect(latest?.accountId).toBe(ACCOUNT_A);
      expect(latest?.stagingCutoffs).not.toBeNull();
    });
  });

  it("rechecks membership when a held prune finally applies", async () => {
    await withHeldLedger(async (harness, recover) => {
      const { bridge, session, accounts, service, directory } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-held-pin");
      const id = { key: PINS_KEY, accountId: ACCOUNT_A };
      const admissionId = accounts.current().admissionId;
      const selections = { slot: "remote" };
      await invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_1, {
        requestId: "held-pin",
        admissionId,
        id,
        value: { version: 1, state: { selections } },
      });
      bridge.departedPinHost = "remote";
      await expect(
        invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_1, {
          requestId: "held-prune",
          admissionId,
          id,
          clearRevision: 0,
          value: { version: 1, state: { selections: {} } },
          edit: {
            version: 1,
            fields: [],
            operation: { kind: "pin-prune", hostId: "remote" },
          },
        }),
      ).resolves.toMatchObject({ outcome: "held" });
      bridge.departedPinHost = null;
      recover();
      await service.flush();

      const reopened = new DesktopStateService({
        directory,
        routes,
        fs: createTrackedFs(new FsControl()),
        clock: new FakeClock(START_MS),
        logger: new RecordingLogger(),
      });
      const loaded = await reopened.loadAccount({
        requestId: "reopen-after-held-prune",
        accountId: ACCOUNT_A,
        importReport: EMPTY_SCAN,
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      });
      expect(loaded?.records[PINS_KEY]?.value?.state).toEqual({ selections });
    });
  });
});

describe("desktop state account ipc", () => {
  it("does not admit legacy landing import through the renderer write endpoint", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { bridge, session, accounts, directory } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "import-draft-pick");
      await expect(
        invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_1, {
          requestId: "renderer-import",
          admissionId: accounts.current().admissionId,
          clearRevision: 0,
          id: { key: RUN_KEY, accountId: ACCOUNT_A },
          value: { version: 1, state: {} },
          edit: {
            version: 1,
            fields: [
              { kind: "set-if-missing", path: ["label"], value: "legacy" },
            ],
          },
        }),
      ).rejects.toThrow();
      expect(await reopenedLabel(directory, ACCOUNT_A)).toBeNull();
    });
  });

  it.each(["cold credential receipt", "saved account-choice cutoff"] as const)(
    "checks the %s before importing a saved landing choice",
    async (evidence) => {
      const removedWhileClosed = {
        accountHash: accountHash(ACCOUNT_A),
        id: randomUUID(),
        epoch: 1,
      };
      const draftId = "upgrade-source";
      await withHarnessUsingRoutes(
        new FsControl(),
        DESKTOP_STATE_ROUTES,
        async (harness) => {
          const { bridge, session } = harness;
          session.set(signedIn(ACCOUNT_A, EMAIL_A));
          await bindWindow(
            harness,
            CONTENTS_1,
            ACCOUNT_A,
            "upgrade-closed-logout",
          );
          const windows = bridge.perWindowState;
          if (windows === undefined)
            throw new Error("Saved window state unavailable");
          await vi.waitFor(() =>
            expect(windows.get(WINDOW_1).landingDrafts).toMatchObject([
              { id: draftId, settings: null, content: { type: "doc" } },
            ]),
          );
          const reopened = new DesktopStateService({
            directory: harness.directory,
            routes: DESKTOP_STATE_ROUTES,
            fs: createTrackedFs(new FsControl()),
            clock: new FakeClock(START_MS),
            logger: new RecordingLogger(),
          });
          const account = await reopened.loadAccount({
            requestId: "reopen-upgraded-account",
            accountId: ACCOUNT_A,
            importReport: EMPTY_SCAN,
            emailImport: null,
            admit: () => true,
            stillAdmitted: () => true,
          });
          expect(account).not.toBeNull();
          expect(account?.records[RUN_KEY].value).toBeNull();
        },
        {
          readAccountRetirements: () =>
            Promise.resolve({
              receipts:
                evidence === "cold credential receipt"
                  ? [removedWhileClosed]
                  : [],
            }),
          savedWindows: async (store, directory) => {
            if (evidence === "saved account-choice cutoff") {
              await writeFile(
                join(directory, "import.json"),
                JSON.stringify({
                  formatVersion: 1,
                  body: [],
                  clearGeneration: 1,
                  clearCutoff: 0,
                  recordCutoffs: {},
                  accountChoiceCutoffs: { [removedWhileClosed.accountHash]: 1 },
                  clearFiles: [],
                }),
              );
            }
            await new PerWindowState(store).update(WINDOW_1, {
              landingDrafts: [
                {
                  id: draftId,
                  content: { type: "doc" },
                  selection: null,
                  lastTouchedAt: 1,
                  settings: { model: "legacy" },
                  workspace: null,
                  closed: false,
                },
              ],
            });
          },
        },
      );
    },
  );

  it.each(["canonical", "email", "departed"] as const)(
    "checks admission when replaying a held account scan (%s)",
    async (source) => {
      await withHeldLedger(
        async ({ bridge, session, accounts, service, directory }, recover) => {
          session.set(signedIn(ACCOUNT_A, EMAIL_A));
          const legacy = record(source);
          const loaded = loadResult(
            await invoke(
              bridge,
              RunnerHostInvoke.desktopStateLoadAccount,
              CONTENTS_2,
              {
                requestId: "held-account-scan",
                admissionId: accounts.current().admissionId,
                accountId: ACCOUNT_A,
                importReport:
                  source === "email" ? EMPTY_SCAN : importing(source),
                emailImport:
                  source === "email"
                    ? {
                        email: EMAIL_A,
                        values: { [RUN_KEY]: JSON.stringify(legacy) },
                      }
                    : null,
              },
            ),
          );
          expect(loaded.kind).toBe("loaded");
          if (loaded.kind === "loaded")
            expect(loaded.records[RUN_KEY]?.value).toBeNull();

          if (source === "departed") bridge.closeWindow(CONTENTS_2);
          recover();
          await service.flush();
          if (source === "departed") {
            expect(await reopenedLabel(directory, ACCOUNT_A)).toBeNull();
            return;
          }
          expect(bridge.sent).toContainEqual({
            windowId: WINDOW_2,
            channel: RunnerHostEvent.desktopStateChange,
            payload: expect.objectContaining({
              id: { key: RUN_KEY, accountId: ACCOUNT_A },
              record: expect.objectContaining({ value: legacy }),
            }),
          });
          expect(await reopenedLabel(directory, ACCOUNT_A)).toBe(source);
        },
      );
    },
  );

  it("does not replay a held edit after its window's binding is gone", async () => {
    await withHeldLedger(async (harness, recover) => {
      const { bridge, session, accounts, service, directory } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "hold-edit-window");
      await invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_2, {
        requestId: "held-departed-edit",
        admissionId: accounts.current().admissionId,
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("departed-edit"),
      });
      bridge.closeWindow(CONTENTS_2);
      recover();
      await service.flush();
      expect(await reopenedLabel(directory, ACCOUNT_A)).toBeNull();
    });
  });

  it("refuses W2's departing admission while the sign-out cutoff waits for retry", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { bridge, session, accounts, service, fs, directory } = harness;
      const signedInA = signedIn(ACCOUNT_A, EMAIL_A);
      session.set(signedInA);
      await bindWindow(
        harness,
        CONTENTS_1,
        ACCOUNT_A,
        "bind-w1-before-sign-out",
      );
      await bindWindow(
        harness,
        CONTENTS_2,
        ACCOUNT_A,
        "bind-w2-before-sign-out",
      );
      const admissionId = accounts.current().admissionId;
      await invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_1, {
        requestId: "pick-before-sign-out",
        admissionId,
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("old-pick"),
      });
      await service.flush();

      const writeFile = fs.writeFile;
      let failCutoff = true;
      fs.writeFile = async (path, data) => {
        if (failCutoff && isStoreTemp(path, "import"))
          throw Object.assign(new Error("cutoff EIO"), { code: "EIO" });
        await writeFile(path, data);
      };
      bridge.credentialRemoved({
        accountId: ACCOUNT_A,
        token: `token-${ACCOUNT_A}`,
        legacyEmail: EMAIL_A,
      });
      await service.flush();
      const lateEdit = invoke(
        bridge,
        RunnerHostInvoke.desktopStateSetItem,
        CONTENTS_2,
        {
          requestId: "late-w2-edit",
          admissionId,
          id: { key: RUN_KEY, accountId: ACCOUNT_A },
          value: record("late-departing-pick"),
        },
      );
      await expect(lateEdit).rejects.toMatchObject({
        name: "DesktopStateAdmissionError",
      });

      failCutoff = false;
      await service.flush();
      expect(await reopenedLabel(directory, ACCOUNT_A)).toBeNull();
    });
  });

  it("resets an installed account and owns a fresh retry despite an older WAL read", async () => {
    const olderRead = Promise.withResolvers<CredentialRetirementHistory>();
    const started = Promise.withResolvers<void>();
    let holdNext = false;
    let recoveryReads = 0;
    const readRetirements = (): Promise<CredentialRetirementHistory> => {
      if (holdNext) {
        holdNext = false;
        started.resolve();
        return olderRead.promise;
      }
      recoveryReads += 1;
      return Promise.resolve(EMPTY_RETIREMENT_HISTORY);
    };
    await withHarnessUsingRoutes(
      new FsControl(),
      DESKTOP_STATE_ROUTES,
      async (harness) => {
        const { bridge, clock, accounts, session, service } = harness;
        try {
          session.set(signedIn(ACCOUNT_A, EMAIL_A));
          await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "before-wal-fault");
          const oldAdmission = accounts.current().admissionId;
          await invoke(
            bridge,
            RunnerHostInvoke.desktopStateSetItem,
            CONTENTS_2,
            {
              id: { key: RUN_KEY, accountId: ACCOUNT_A },
              requestId: "seed-before-fault",
              admissionId: oldAdmission,
              value: record("mounted-picks"),
            },
          );
          await service.flush();

          holdNext = true;
          const supersededLoad = invoke(
            bridge,
            RunnerHostInvoke.desktopStateLoadAccount,
            CONTENTS_2,
            {
              accountId: ACCOUNT_A,
              admissionId: oldAdmission,
              requestId: "superseded-read",
              importReport: EMPTY_SCAN,
              emailImport: null,
            },
          );
          await started.promise;
          bridge.accountEvidenceFailed();
          expect(admissionFans(bridge).at(-1)).toEqual({
            accountId: ACCOUNT_A,
            admissionId: oldAdmission + 1,
            writeAdmissionId: oldAdmission,
          });

          const count = recoveryReads;
          clock.advance(1_000);
          const device = await invoke(
            bridge,
            RunnerHostInvoke.desktopStateOpen,
            CONTENTS_2,
            {
              requestId: "device-during-account-fault",
              importReport: EMPTY_SCAN,
            },
          );
          const deviceKey = "traycer-gui-app:settings";
          expect(device).toMatchObject({
            records: { [deviceKey]: { value: null } },
          });
          await expect(
            invoke(
              bridge,
              RunnerHostInvoke.desktopStateSaveConfirmed,
              CONTENTS_2,
              {
                requestId: "device-confirm",
                admissionId: null,
                id: { key: deviceKey, accountId: null },
                operation: {
                  kind: "list-add",
                  list: "browser-dev-origins",
                  item: "http://localhost:5173",
                },
                version: 1,
                clearRevision: 0,
              },
            ),
          ).resolves.toMatchObject({ saved: true });
          expect(recoveryReads).toBeGreaterThan(count);

          // The retry returns before the first read is released.
          await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "after-owned-retry");
          olderRead.resolve(EMPTY_RETIREMENT_HISTORY);
          await expect(supersededLoad).resolves.toMatchObject({
            kind: "stale",
          });
          expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
            "mounted-picks",
          );
        } finally {
          olderRead.resolve(EMPTY_RETIREMENT_HISTORY);
        }
      },
      { readAccountRetirements: readRetirements },
    );
  });

  it("commits a bound account edit after WAL evidence recovers in the same write lifetime", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { accounts, bridge, service, session } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "before-wal-hold-edit");
      const beforeHold = accounts.current().admissionId;
      bridge.accountEvidenceFailed();
      await invoke(bridge, RunnerHostInvoke.desktopStateSetItem, CONTENTS_1, {
        requestId: "edit-during-wal-hold",
        admissionId: beforeHold,
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("pick-during-wal-hold"),
      });
      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBeNull();
      await service.observeAccountRetirements(EMPTY_RETIREMENT_HISTORY);
      await service.flush();
      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
        "pick-during-wal-hold",
      );
    });
  });

  it("tells a document that begins after a clear the clear it began under", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { bridge, session } = harness;
      const noticeFrom = (): unknown =>
        bridge.syncs.get(RunnerHostSync.desktopStateNoticeFrom)?.();
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "before-clear");
      expect(noticeFrom()).toBe(0);
      const cleared = await invoke(
        bridge,
        RunnerHostInvoke.desktopStateClear,
        CONTENTS_1,
        { requestId: "clear-before-document" },
      );
      expect(noticeFrom()).not.toBe(0);
      expect(cleared).toMatchObject({ revision: noticeFrom() });
    });
  });

  it("deletes real tabs' remote storage only after the clear is accepted, and before it replies", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { bridge, service, session } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "before-clear");
      const removals = vi.mocked(removeRemotePartitions);
      removals.mockClear();

      // A refused clear deletes nothing: the renderer reports that local
      // state was not cleared, and the remote partitions must still be there.
      const refused = vi
        .spyOn(service, "clear")
        .mockRejectedValueOnce(
          new Error("desktop state cannot save retired keys; not cleared"),
        );
      await expect(
        invoke(bridge, RunnerHostInvoke.desktopStateClear, CONTENTS_1, {
          requestId: "refused-clear",
        }),
      ).rejects.toThrow("not cleared");
      expect(removals).not.toHaveBeenCalled();
      refused.mockRestore();

      // An accepted clear removes them before its reply goes out.
      const removal = Promise.withResolvers<void>();
      removals.mockImplementationOnce(() => removal.promise);
      let replied = false;
      const cleared = invoke(
        bridge,
        RunnerHostInvoke.desktopStateClear,
        CONTENTS_1,
        { requestId: "accepted-clear" },
      ).then((reply) => {
        replied = true;
        return reply;
      });
      await vi.waitFor(() => expect(removals).toHaveBeenCalledTimes(1));
      expect(replied).toBe(false);
      removal.resolve();
      expect(await cleared).toMatchObject({ requestId: "accepted-clear" });
    });
  });

  it("names this desktop anew to every home once local app state is cleared", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { bridge, session } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "before-clear");
      const before = remotePartitionWriterId();

      await invoke(bridge, RunnerHostInvoke.desktopStateClear, CONTENTS_1, {
        requestId: "clear-renews-writer",
      });

      expect(remotePartitionWriterId()).not.toBe(before);
    });
  });

  it("preserves the last clear revision when a receipt renews the admission", async () => {
    await withHarness(new FsControl(), async (harness) => {
      const { accounts, bridge, service, session } = harness;
      session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "before-clear");
      const cleared = await invoke(
        bridge,
        RunnerHostInvoke.desktopStateClear,
        CONTENTS_1,
        { requestId: "clear-before-receipt" },
      );
      const afterClear = accounts.current();
      expect(afterClear).toMatchObject({ clearRevision: expect.any(Number) });
      expect(cleared).toMatchObject({ revision: afterClear.clearRevision });

      const receipt = {
        accountHash: createHash("sha256")
          .update(ACCOUNT_A)
          .digest("hex")
          .slice(0, 16),
        id: "8b5fd151-a0a6-4c44-b7f8-fefa61ed8bbb",
        epoch: 1,
      };
      await service.observeAccountRetirements({ receipts: [receipt] });

      expect(admissionFans(bridge).at(-1)).toMatchObject({
        accountId: afterClear.accountId,
        clearRevision: afterClear.clearRevision,
        admissionId: afterClear.admissionId + 1,
        retirementReceipt: receipt.id,
      });
      expect(accounts.current().stagingCutoffs).toMatchObject({
        accounts: { [receipt.accountHash]: expect.any(Number) },
      });
    });
  });

  it("a loadAccount for an admission that is not current writes nothing", async () => {
    await withHarness(
      new FsControl(),
      async ({ directory, session, accounts, bridge }) => {
        session.set(signedIn(ACCOUNT_A, EMAIL_A));
        const result = loadResult(
          await invoke(
            bridge,
            RunnerHostInvoke.desktopStateLoadAccount,
            CONTENTS_1,
            {
              requestId: "load-old-admission",
              admissionId: 1,
              accountId: ACCOUNT_A,
              importReport: importing("stale-at-arrival"),
              emailImport: null,
            },
          ),
        );

        expect(result).toEqual({
          kind: "stale",
          requestId: "load-old-admission",
          admission: accounts.current(),
        });
        expect(await writtenNames(directory, RUN_FILE, ACCOUNT_A)).toEqual([]);
      },
    );
  });

  it("a loadAccount from an unknown window writes nothing", async () => {
    await withHarness(
      new FsControl(),
      async ({ directory, session, accounts, bridge }) => {
        session.set(signedIn(ACCOUNT_A, EMAIL_A));
        // The registry has no window 99, so production `handleInvoke` rejects
        // the sender before the desktop-state handler runs.
        const loading = invoke(
          bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          99,
          {
            requestId: "load-unknown-window",
            admissionId: accounts.current().admissionId,
            accountId: ACCOUNT_A,
            importReport: importing("unknown-window"),
            emailImport: null,
          },
        );

        await expect(loading).rejects.toThrow(/IPC sender not trusted/);
        expect(await writtenNames(directory, RUN_FILE, ACCOUNT_A)).toEqual([]);
      },
    );
  });

  it("a loadAccount whose session leaves during the import answers stale", async () => {
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    await withHarness(control, async ({ clock, session, accounts, bridge }) => {
      let held: HeldWrite | null = null;
      try {
        session.set(signedIn(ACCOUNT_A, EMAIL_A));
        const admissionId = accounts.current().admissionId;
        const pending = invoke(
          bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          CONTENTS_1,
          {
            requestId: "load-during-import",
            admissionId,
            accountId: ACCOUNT_A,
            importReport: importing("during-import"),
            emailImport: null,
          },
        );
        held = await hold.wait();
        session.set(signedIn(ACCOUNT_B, EMAIL_B));
        clock.advance(OPEN_IMPORT_WAIT_MS);
        const result = loadResult(await pending);

        expect(result).toEqual({
          kind: "stale",
          requestId: "load-during-import",
          admission: { admissionId: admissionId + 1, accountId: ACCOUNT_B },
        });
      } finally {
        // Release the held import write before the harness waits for the disk queue.
        held?.finish(null);
      }
    });
  });

  it("refuses a write from a window bound under an older admission", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      const admissionId = harness.accounts.current().admissionId;
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-a-for-write");
      harness.session.set(signedIn(ACCOUNT_B, EMAIL_B));

      await expect(
        invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_1,
          {
            requestId: "write-old-admission",
            admissionId,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("from-old-admission"),
          },
        ),
      ).rejects.toMatchObject({ name: "DesktopStateAdmissionError" });
      expect(
        await writtenNames(harness.directory, RUN_FILE, ACCOUNT_A),
      ).toEqual([]);
    });
  });

  it("refuses a pre-clear account write and accepts an edit from a post-clear window", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      const oldAdmission = harness.accounts.current().admissionId;
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-before-clear");

      const clearAnswer = await invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateClear,
        CONTENTS_1,
        { requestId: "clear-before-old-write" },
      );
      const renewed = admissionFans(harness.bridge).at(-1);
      expect(clearAnswer).toMatchObject({
        requestId: "clear-before-old-write",
        revision: renewed?.clearRevision,
        admission: { admissionId: oldAdmission + 1, accountId: ACCOUNT_A },
      });

      await expect(
        invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_1,
          {
            requestId: "write-before-clear",
            admissionId: oldAdmission,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("must-stay-cleared"),
          },
        ),
      ).rejects.toMatchObject({ name: "DesktopStateAdmissionError" });
      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBeNull();

      const { admissionId, clearRevision } = harness.accounts.current();
      expect(clearRevision).toBeGreaterThan(0);
      await expect(
        invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          CONTENTS_2,
          {
            requestId: "load-before-applying-clear",
            admissionId,
            appliedClearRevision: 0,
            accountId: ACCOUNT_A,
            importReport: EMPTY_SCAN,
            emailImport: null,
          },
        ),
      ).resolves.toMatchObject({ kind: "stale" });
      await expect(
        invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_2,
          {
            requestId: "write-before-applying-clear",
            admissionId,
            clearRevision,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("must-stay-cleared"),
          },
        ),
      ).rejects.toThrow(/not bound/);

      await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "bind-after-clear");
      await invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateSetItem,
        CONTENTS_2,
        {
          requestId: "write-after-clear",
          admissionId,
          clearRevision,
          id: { key: RUN_KEY, accountId: ACCOUNT_A },
          value: record("new-after-clear"),
        },
      );
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();

      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
        "new-after-clear",
      );
    });
  });

  it("refuses an account remove without an admission, so an outside switch keeps the old account's file", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      const admissionId = harness.accounts.current().admissionId;
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-a-for-remove");
      await invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateSetItem,
        CONTENTS_1,
        {
          requestId: "seed-a-before-switch",
          admissionId,
          id: { key: RUN_KEY, accountId: ACCOUNT_A },
          value: record("kept-across-switch"),
        },
      );
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();
      harness.session.set(signedIn(ACCOUNT_B, EMAIL_B));

      await expect(
        invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateRemoveItem,
          CONTENTS_1,
          {
            requestId: "remove-a-after-switch",
            admissionId: null,
            clearRevision: 0,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
          },
        ),
      ).rejects.toMatchObject({ name: "DesktopStateAdmissionError" });
      await harness.fs.settled();

      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
        "kept-across-switch",
      );
    });
  });

  it("sends an account change only to windows bound under the current admission", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-window-1-a");
      await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "bind-window-2-a");
      harness.session.set(signedIn(ACCOUNT_B, EMAIL_B));
      await bindWindow(harness, CONTENTS_1, ACCOUNT_B, "bind-window-1-b");
      harness.bridge.sent.splice(0);
      const fansBefore = changeFanCount(harness.bridge);
      const admissionId = harness.accounts.current().admissionId;

      await invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateSetItem,
        CONTENTS_1,
        {
          requestId: "write-b",
          admissionId,
          id: { key: RUN_KEY, accountId: ACCOUNT_B },
          value: record("for-b"),
        },
      );

      expect(sentWindows(harness.bridge, ACCOUNT_B)).toEqual([WINDOW_1]);
      expect(sentWindows(harness.bridge, ACCOUNT_A)).toEqual([]);
      expect(changeFanCount(harness.bridge)).toBe(fansBefore);

      harness.bridge.sent.splice(0);
      await harness.service.setItem({
        requestId: "write-a-after-switch",
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("for-a"),
      });

      expect(sentWindows(harness.bridge, ACCOUNT_A)).toEqual([]);
      expect(changeFanCount(harness.bridge)).toBe(fansBefore);
    });
  });

  it("refuses a write that arrived while its window was bound, once the session has left before the write's turn", async () => {
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    await withHarness(control, async (harness) => {
      let held: HeldWrite | null = null;
      try {
        harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
        const admissionId = harness.accounts.current().admissionId;
        const loading = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          CONTENTS_1,
          {
            requestId: "load-holds-the-lane",
            admissionId,
            accountId: ACCOUNT_A,
            importReport: importing("imported-while-held"),
            emailImport: null,
          },
        );
        held = await hold.wait();
        harness.bridge.sent.splice(0);

        let settled = false;
        const writing = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_1,
          {
            requestId: "write-behind-held-turn",
            admissionId,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("arrived-while-bound"),
          },
        ).then(
          (value) => {
            settled = true;
            return value;
          },
          (error: unknown) => {
            settled = true;
            throw error;
          },
        );
        await arrived();
        expect(settled).toBe(false);

        endSession(harness.session);
        expect(settled).toBe(false);
        held.finish(null);
        held = null;
        const loaded = loadResult(await loading);
        expect(loaded.kind).toBe("stale");
        await Promise.allSettled([writing]);
        harness.clock.advance(BATCH_MS);
        await harness.fs.settled();

        expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
          "imported-while-held",
        );
        await expect(writing).rejects.toMatchObject({
          name: "DesktopStateAdmissionError",
        });
        expect(sentWindows(harness.bridge, ACCOUNT_A)).toEqual([]);
      } finally {
        held?.finish(null);
      }
    });
  });

  it("a closed window gets no account changes, a remove started while it was open still deletes, and a later invoke is refused", async () => {
    const control = new FsControl();
    await withHarness(control, async (harness) => {
      let held: HeldWrite | null = null;
      try {
        harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
        const admissionId = harness.accounts.current().admissionId;
        await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-window-1-close");
        await bindWindow(harness, CONTENTS_2, ACCOUNT_A, "bind-window-2-close");
        await invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_2,
          {
            requestId: "seed-before-close",
            admissionId,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("seeded"),
          },
        );
        await harness.service.flush();
        expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
          "seeded",
        );

        // The remove passes the sender check while the window is registered.
        // The first write of that turn is held, the window closes, then the
        // turn finishes and deletes the file.
        const hold = holdFirstWrite(control, (path) =>
          isStoreTemp(path, "import"),
        );
        harness.bridge.sent.splice(0);
        const removing = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateRemoveItem,
          CONTENTS_1,
          {
            requestId: "remove-across-close",
            admissionId,
            clearRevision: 0,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
          },
        );
        held = await Promise.race([
          hold.wait(),
          removing.then(() => {
            throw new Error(
              "remove finished without writing the import ledger",
            );
          }),
        ]);
        harness.bridge.closeWindow(CONTENTS_1);
        held.finish(null);
        held = null;
        expect(isRemoveResult(await removing)).toBe(true);
        await harness.service.flush();
        expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBeNull();

        const writing = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_1,
          {
            requestId: "write-from-closed-window",
            admissionId,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("from-closed-window"),
          },
        );
        const removingLate = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateRemoveItem,
          CONTENTS_1,
          {
            requestId: "remove-from-closed-window",
            admissionId,
            clearRevision: 0,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
          },
        );
        await Promise.allSettled([writing, removingLate]);
        await harness.service.flush();
        await expect(writing).rejects.toThrow(/IPC sender not trusted/);
        await expect(removingLate).rejects.toThrow(/IPC sender not trusted/);
        expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBeNull();

        harness.bridge.sent.splice(0);
        await invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_2,
          {
            requestId: "write-after-close",
            admissionId,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("after-close"),
          },
        );
        expect(sentWindows(harness.bridge, ACCOUNT_A)).toEqual([WINDOW_2]);
      } finally {
        held?.finish(null);
      }
    });
  });

  it("refuses an account remove from a window that never bound, and the file stays for the account's retirement to delete", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      await harness.service.setItem({
        requestId: "seed-before-bind",
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("before-bind"),
      });
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();
      endSession(harness.session);

      await expect(
        invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateRemoveItem,
          CONTENTS_1,
          {
            requestId: "remove-before-bind",
            admissionId: null,
            clearRevision: 0,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
          },
        ),
      ).rejects.toMatchObject({ name: "DesktopStateAdmissionError" });
      await harness.fs.settled();

      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe(
        "before-bind",
      );
    });
  });

  it("a write under the previous admission during the next handshake is absent after a reopen", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      const previousAdmission = harness.accounts.current().admissionId;
      await harness.service.setItem({
        requestId: "seed-kept",
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("kept"),
      });
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-previous");
      endSession(harness.session);
      harness.session.set({
        ...signedIn(ACCOUNT_A, EMAIL_A),
        token: "fresh-account-a-token",
      });

      // Queued before the new load, so its turn runs while the window is
      // still bound under the previous admission.
      const writing = invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateSetItem,
        CONTENTS_1,
        {
          requestId: "write-previous-admission",
          admissionId: previousAdmission,
          id: { key: RUN_KEY, accountId: ACCOUNT_A },
          value: record("leaked"),
        },
      );
      const loading = invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateLoadAccount,
        CONTENTS_1,
        {
          requestId: "handshake",
          admissionId: harness.accounts.current().admissionId,
          accountId: ACCOUNT_A,
          importReport: EMPTY_SCAN,
          emailImport: null,
        },
      );
      await Promise.allSettled([writing, loading]);
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();

      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe("kept");
      await expect(writing).rejects.toMatchObject({
        name: "DesktopStateAdmissionError",
      });
      expect(loadResult(await loading).kind).toBe("loaded");
    });
  });

  it("a window bound under an older admission cannot write by naming the current one, and a reopen keeps the record", async () => {
    await withHarness(new FsControl(), async (harness) => {
      harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
      const boundAdmission = harness.accounts.current().admissionId;
      await harness.service.setItem({
        requestId: "seed-kept",
        id: { key: RUN_KEY, accountId: ACCOUNT_A },
        value: record("kept"),
      });
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();
      await bindWindow(harness, CONTENTS_1, ACCOUNT_A, "bind-window-1-older");
      endSession(harness.session);
      harness.session.set({
        ...signedIn(ACCOUNT_A, EMAIL_A),
        token: "fresh-account-a-token",
      });
      const currentAdmission = harness.accounts.current().admissionId;
      expect(currentAdmission).toBe(boundAdmission + 2);
      // A failed scan binds window 2 under the new admission without deciding
      // the account's buckets, so the seeded file stays the record to reopen.
      const bound = loadResult(
        await invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          CONTENTS_2,
          {
            requestId: "bind-window-2-current",
            admissionId: currentAdmission,
            accountId: ACCOUNT_A,
            importReport: { kind: "failed" },
            emailImport: null,
          },
        ),
      );
      expect(bound.kind).toBe("loaded");

      // Window 1 is still bound under the older admission and claims the
      // current id. That id is current, and another window holds it.
      const writing = invoke(
        harness.bridge,
        RunnerHostInvoke.desktopStateSetItem,
        CONTENTS_1,
        {
          requestId: "write-forged-current-admission",
          admissionId: currentAdmission,
          id: { key: RUN_KEY, accountId: ACCOUNT_A },
          value: record("forged"),
        },
      );
      await Promise.allSettled([writing]);
      harness.clock.advance(BATCH_MS);
      await harness.fs.settled();

      expect(await reopenedLabel(harness.directory, ACCOUNT_A)).toBe("kept");
      await expect(writing).rejects.toMatchObject({
        name: "DesktopStateAdmissionError",
      });
    });
  });

  it("a queued load does not bind a window that closed while the load waited", async () => {
    const control = new FsControl();
    const hold = holdFirstWrite(control, (path) => isStoreTemp(path, RUN_FILE));
    await withHarness(control, async (harness) => {
      let held: HeldWrite | null = null;
      try {
        harness.session.set(signedIn(ACCOUNT_A, EMAIL_A));
        const admissionId = harness.accounts.current().admissionId;
        // A failed scan binds the window without deciding its buckets, so the
        // held import below is still the first write.
        const bound = loadResult(
          await invoke(
            harness.bridge,
            RunnerHostInvoke.desktopStateLoadAccount,
            CONTENTS_2,
            {
              requestId: "bind-window-2-queued",
              admissionId,
              accountId: ACCOUNT_A,
              importReport: { kind: "failed" },
              emailImport: null,
            },
          ),
        );
        expect(bound.kind).toBe("loaded");
        const first = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          CONTENTS_1,
          {
            requestId: "load-holds-the-lane",
            admissionId,
            accountId: ACCOUNT_A,
            importReport: importing("held-import"),
            emailImport: null,
          },
        );
        held = await hold.wait();
        const second = invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateLoadAccount,
          CONTENTS_1,
          {
            requestId: "load-queued-behind",
            admissionId,
            accountId: ACCOUNT_A,
            importReport: EMPTY_SCAN,
            emailImport: null,
          },
        );
        await arrived();
        harness.bridge.closeWindow(CONTENTS_1);
        held.finish(null);
        held = null;
        harness.clock.advance(OPEN_IMPORT_WAIT_MS);
        await first;
        const queued = loadResult(await second);
        harness.bridge.sent.splice(0);

        await invoke(
          harness.bridge,
          RunnerHostInvoke.desktopStateSetItem,
          CONTENTS_2,
          {
            requestId: "write-after-queued-load",
            admissionId,
            id: { key: RUN_KEY, accountId: ACCOUNT_A },
            value: record("after-queued-close"),
          },
        );

        expect(sentWindows(harness.bridge, ACCOUNT_A)).toEqual([WINDOW_2]);
        expect(queued.kind).toBe("stale");
      } finally {
        held?.finish(null);
      }
    });
  });
});

describe("landing staging placement", () => {
  it.each(["following host", "deposed pin"])(
    "releases the old pick after changing the %s and refuses late writes there",
    async (placement) => {
      await withHarnessUsingRoutes(
        new FsControl(),
        DESKTOP_STATE_ROUTES,
        async ({ bridge, service, directory }) => {
          const windows = bridge.perWindowState;
          if (windows === undefined)
            throw new Error("window state is required");
          const draftId = "staged";
          const key = "traycer-gui-app:worktree-intent-staging";
          const slot = `landing:old-host:${draftId}`;
          const snapshot = (
            effectiveHostId: string,
            revision: number,
          ): SelectionAuthoritySnapshot => ({
            contractVersion: 1,
            revision,
            effectiveHostId,
            preferredHostId: effectiveHostId,
            targetHostId: effectiveHostId,
            // A build with no pool serves from the effective computer.
            servingPeer: { kind: "computer", hostId: effectiveHostId },
            noPeerPresentation: null,
            leases:
              effectiveHostId === "old-host"
                ? []
                : [
                    {
                      hostId: "old-host",
                      status: "dead",
                      dead: { reason: "offline" },
                    },
                  ],
          });
          bridge.select({
            ...snapshot("old-host", 1),
            ...(placement === "deposed pin"
              ? {
                  effectiveHostId: "new-host",
                  servingPeer: { kind: "computer", hostId: "new-host" },
                }
              : {}),
          });
          if (placement === "deposed pin") {
            await service.setPins({
              requestId: "pin-old",
              id: { key: PINS_KEY, accountId: ACCOUNT_A },
              clearRevision: 0,
              version: 1,
              changes: [
                { surfaceKey: `composer\u001f${WINDOW_1}`, hostId: "old-host" },
              ],
            });
          }
          await windows.update(WINDOW_1, {
            landingDrafts: [
              {
                id: draftId,
                content: { type: "doc" },
                selection: null,
                lastTouchedAt: 0,
                settings: null,
                workspace: null,
                closed: false,
              },
            ],
          });
          const write = {
            requestId: "stage-old",
            id: { key, accountId: ACCOUNT_A },
            value: {
              version: 2,
              state: {
                intentByKey: {
                  [slot]: {
                    entries: [
                      {
                        kind: "local",
                        workspacePath: "/old",
                        repoIdentifier: null,
                        isPrimary: true,
                      },
                    ],
                  },
                },
                consumeIdBySlot: {},
              },
            },
          };
          await service.setItem(write);
          await service.flush();
          const path = join(
            directory,
            `worktree-intent-staging.${accountHash(ACCOUNT_A)}.json`,
          );
          expect(await readFile(path, "utf8")).toContain(slot);
          bridge.select(snapshot("new-host", 2));
          await vi.waitFor(async () =>
            expect(await readFile(path, "utf8")).not.toContain(slot),
          );
          const delayed = {
            id: write.id,
            clearRevision: 0,
          };
          await expect(
            service.setItem({
              ...delayed,
              requestId: "delayed-merge",
              edit: {
                version: 2,
                fields: [],
                operation: {
                  kind: "staging-merge",
                  slot,
                  onlyMissing: false,
                  entries: [
                    {
                      kind: "local",
                      workspacePath: "/late-writer",
                      repoIdentifier: null,
                      isPrimary: true,
                    },
                  ],
                },
              },
            }),
          ).resolves.toMatchObject({ outcome: "refused" });
          await expect(
            service.setItem({
              ...write,
              requestId: "delayed-record",
            }),
          ).resolves.toMatchObject({ outcome: "refused" });
          await expect(
            service.setItem({
              ...delayed,
              requestId: "delayed-consume",
              edit: {
                version: 2,
                fields: [
                  {
                    kind: "set",
                    path: ["consumeIdBySlot", slot],
                    value: "old-dispatch",
                  },
                ],
              },
            }),
          ).resolves.toMatchObject({ outcome: "refused" });
          await service.flush();
          expect(await readFile(path, "utf8")).not.toContain(slot);

          bridge.select({ ...snapshot("old-host", 3), leases: [] });
          await expect(
            service.setItem({
              ...write,
              requestId: "picked-after-return",
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
        },
        { savedWindows: () => Promise.resolve() },
      );
    },
  );

  const STAGING_KEY = "traycer-gui-app:worktree-intent-staging";
  const stagedDraft = {
    id: "staged",
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    workspace: null,
    closed: false,
  };
  const stagingEntries = (workspacePath: string) => [
    {
      kind: "local" as const,
      workspacePath,
      repoIdentifier: null,
      isPrimary: true,
    },
  ];
  const stagingRecord = (slot: string) => ({
    version: 2,
    state: {
      intentByKey: { [slot]: { entries: stagingEntries("/staged") } },
      consumeIdBySlot: {},
    },
  });
  const mergeInto = (slot: string, requestId: string) => ({
    requestId,
    id: { key: STAGING_KEY, accountId: ACCOUNT_A },
    clearRevision: 0,
    edit: {
      version: 2 as const,
      fields: [],
      operation: {
        kind: "staging-merge" as const,
        slot,
        onlyMissing: false,
        entries: stagingEntries("/merged"),
      },
    },
  });
  const selection = (
    effectiveHostId: string | null,
    servingHostId: string,
    revision: number,
  ): SelectionAuthoritySnapshot => ({
    contractVersion: 1,
    revision,
    effectiveHostId,
    preferredHostId: effectiveHostId,
    targetHostId: effectiveHostId,
    servingPeer: { kind: "computer", hostId: servingHostId },
    noPeerPresentation: null,
    leases: [],
  });

  it("keeps the pick's slot through a failover to the person's own computer", async () => {
    await withHarnessUsingRoutes(
      new FsControl(),
      DESKTOP_STATE_ROUTES,
      async ({ bridge, service, directory }) => {
        const windows = bridge.perWindowState;
        if (windows === undefined) throw new Error("window state is required");
        const slot = "landing:pick-host:staged";
        const path = join(
          directory,
          `worktree-intent-staging.${accountHash(ACCOUNT_A)}.json`,
        );
        bridge.select(selection("pick-host", "pick-host", 1));
        await windows.update(WINDOW_1, { landingDrafts: [stagedDraft] });
        await service.setItem({
          requestId: "stage-pick",
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          value: stagingRecord(slot),
        });

        // The pick's session dropped; the person's own computer serves.
        bridge.select(selection("pick-host", "stand-in", 2));
        await expect(
          service.setItem(mergeInto(slot, "merge-during-failover")),
        ).resolves.toMatchObject({ outcome: "applied" });
        await service.flush();
        expect(await readFile(path, "utf8")).toContain(slot);

        bridge.select(selection("pick-host", "pick-host", 3));
        await service.flush();
        expect(await readFile(path, "utf8")).toContain(slot);
      },
      { savedWindows: () => Promise.resolve() },
    );
  });

  it("keeps a slot staged on the serving computer while the pick connects, and releases it once the pick serves", async () => {
    await withHarnessUsingRoutes(
      new FsControl(),
      DESKTOP_STATE_ROUTES,
      async ({ bridge, service, directory }) => {
        const windows = bridge.perWindowState;
        if (windows === undefined) throw new Error("window state is required");
        const slot = "landing:old-host:staged";
        const path = join(
          directory,
          `worktree-intent-staging.${accountHash(ACCOUNT_A)}.json`,
        );
        // The new pick is still connecting; the old computer serves.
        bridge.select(selection("new-pick", "old-host", 1));
        await windows.update(WINDOW_1, { landingDrafts: [stagedDraft] });
        await service.setItem({
          requestId: "stage-old",
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          value: stagingRecord(slot),
        });
        await service.flush();
        expect(await readFile(path, "utf8")).toContain(slot);

        bridge.select(selection("new-pick", "new-pick", 2));
        await vi.waitFor(async () =>
          expect(await readFile(path, "utf8")).not.toContain(slot),
        );
        await expect(
          service.setItem(mergeInto(slot, "late-merge")),
        ).resolves.toMatchObject({ outcome: "refused" });
      },
      { savedWindows: () => Promise.resolve() },
    );
  });

  it("releases another host's slot when a computer serves with no pick", async () => {
    await withHarnessUsingRoutes(
      new FsControl(),
      DESKTOP_STATE_ROUTES,
      async ({ bridge, service, directory }) => {
        const windows = bridge.perWindowState;
        if (windows === undefined) throw new Error("window state is required");
        const slot = "landing:third-host:staged";
        const path = join(
          directory,
          `worktree-intent-staging.${accountHash(ACCOUNT_A)}.json`,
        );
        bridge.select(selection("third-host", "third-host", 1));
        await windows.update(WINDOW_1, { landingDrafts: [stagedDraft] });
        await service.setItem({
          requestId: "stage-third",
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          value: stagingRecord(slot),
        });
        await service.flush();
        expect(await readFile(path, "utf8")).toContain(slot);

        bridge.select(selection(null, "stand-in", 2));
        await vi.waitFor(async () =>
          expect(await readFile(path, "utf8")).not.toContain(slot),
        );
        await expect(
          service.setItem(mergeInto(slot, "late-merge")),
        ).resolves.toMatchObject({ outcome: "refused" });
      },
      { savedWindows: () => Promise.resolve() },
    );
  });

  it("keeps the serving computer's slot when there is no pick", async () => {
    await withHarnessUsingRoutes(
      new FsControl(),
      DESKTOP_STATE_ROUTES,
      async ({ bridge, service, directory }) => {
        const windows = bridge.perWindowState;
        if (windows === undefined) throw new Error("window state is required");
        const slot = "landing:stand-in:staged";
        const path = join(
          directory,
          `worktree-intent-staging.${accountHash(ACCOUNT_A)}.json`,
        );
        bridge.select(selection(null, "stand-in", 1));
        await windows.update(WINDOW_1, { landingDrafts: [stagedDraft] });
        await service.setItem({
          requestId: "stage-serving",
          id: { key: STAGING_KEY, accountId: ACCOUNT_A },
          value: stagingRecord(slot),
        });
        bridge.select(selection(null, "stand-in", 2));
        await expect(
          service.setItem(mergeInto(slot, "serving-merge")),
        ).resolves.toMatchObject({ outcome: "applied" });
        await service.flush();
        expect(await readFile(path, "utf8")).toContain(slot);
      },
      { savedWindows: () => Promise.resolve() },
    );
  });
});
