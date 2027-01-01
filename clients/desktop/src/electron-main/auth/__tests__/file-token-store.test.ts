import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
/**
 * End-to-end FileTokenStore tests against a real temp-dir credentials file
 * (lock + WAL via `createCredentialsMutationStore`). Pressure projection also
 * uses a recording mutation-store boundary to deliver background callbacks.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os"; // home-use homedir read Electron data directory fixture
import { basename, dirname, join } from "node:path";
import {
  clearTimeout as clearRealTimeout,
  setTimeout as setRealTimeout,
} from "node:timers";
import type { IpcMainInvokeEvent } from "electron";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  advanceCredentialWatchRetry,
  trackCredentialWatchRetries,
  waitForCredentialReserve,
} from "./credential-watch-test-support";
import { sandboxHome } from "../../__tests__/sandbox-home";
import {
  deleteCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { acquireCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { credentialsSignOutGenerationPath } from "@traycer/protocol/config/credentials-sign-out";
import {
  quarantinePath,
  type RemovedAccountCredentials,
} from "@traycer/protocol/config/credentials-mutation";
import type { TokenStoreChange } from "@traycer-clients/shared/platform/runner-host";
import { DesktopAuthSession } from "../desktop-auth-session";
import type { FileTokenStoreOptions, WatchImpl } from "../file-token-store";
import { registerAuthSessionIpc } from "../../ipc/auth-session-ipc";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "./jws-fixture";
import { registerAuthTokenStoreIpc } from "../../ipc/auth-token-store-ipc";
import { registerDesktopStateIpc } from "../../ipc/desktop-state-ipc";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import { drainQuitState } from "../../desktop-state/quit-state-drain";
import { bindDesktopAccountRetirement } from "../../desktop-state/desktop-account-retirement";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
  type DesktopStateFs,
} from "../../desktop-state/desktop-state-service";
import {
  FakeClock,
  isStoreTemp,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";

import { sendsLegacyApplier } from "../../desktop-state/legacy-appliers";
import {
  UndeliveredSendsStore,
  UNDELIVERED_SENDS_FILE_NAME,
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../../desktop-state/undelivered-sends-store";
import { LandingSendStore } from "../../desktop-state/landing-send-store";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { PerWindowState } from "../../windows/per-window-state";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendRecordKey,
} from "@traycer-clients/shared/undelivered-sends-operations";

const AUTHN_BASE_URL = "http://authn.file-token-store.test";
const ENVIRONMENT = "development";
const REFRESH_URL = `${AUTHN_BASE_URL}/api/v3/auth/refresh`;

const IDENTITY = {
  id: "u1",
  email: "ada@traycer.ai",
  name: "Ada",
} as const;

/**
 * Waits that cross a REAL `fs.watch` need a regression-scale bound, not the
 * implicit 1000 ms `vi.waitFor` default. OS event delivery is unbounded, and
 * the store's own 50 ms debounce only starts once the watcher callback runs,
 * so the default can expire on a loaded machine.
 *
 * A watcher that genuinely never delivers still fails here in seconds, while
 * ordinary scheduler latency no longer does. Only real-delivery waits use
 * this; mock-driven waits elsewhere keep the default deliberately.
 */
const WATCHER_DELIVERY_TIMEOUT_MS = 10_000;

/**
 * Per-test timeouts below are `N * WATCHER_DELIVERY_TIMEOUT_MS +
 * TEST_TIMEOUT_BUFFER_MS`, not a bare sum: the enclosing Vitest timer starts
 * before the `signIn`/`rotate`/write calls that precede each `vi.waitFor`,
 * so a sum-only budget leaves zero room for those calls or their
 * assertions.
 */
const TEST_TIMEOUT_BUFFER_MS = 5_000;
const RESERVE_PIECE_COUNT = 16;
const RESERVE_PIECE_BYTES = 64 * 1024;

const diskWriteFault = vi.hoisted(() => ({
  metaTempPrefix: null as string | null,
  armed: false,
  blockedWalPrefix: null as string | null,
  afterOpen: null as ((path: string) => void) | null,
  beforeRead: null as ((path: string) => void | Promise<void>) | null,
  beforeRename: null as ((target: string) => void) | null,
  beforeUnlink: null as ((path: string) => void) | null,
  afterUnlink: null as ((path: string) => Promise<void>) | null,
  afterReadError: null as
    | ((path: string, error: unknown) => Promise<void>)
    | null,
}));

// These tests check what the store reads, writes and announces, not whether it
// survives a power cut. One of them flushes up to 44 times, and on a busy CI
// disk a flush can take a few hundred milliseconds, so none reaches the disk.
// The protocol package's credentials tests keep the real flushes.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    fsync: (_fd: number, done: (error: Error | null) => void) => {
      setImmediate(done, null);
    },
    fsyncSync: () => undefined,
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      handle.sync = () => Promise.resolve();
      diskWriteFault.afterOpen?.(String(args[0]));
      return handle;
    },
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      const held = diskWriteFault.beforeRead?.(String(args[0]));
      if (held !== undefined) await held;
      try {
        return await actual.readFile(...args);
      } catch (error) {
        await diskWriteFault.afterReadError?.(String(args[0]), error);
        throw error;
      }
    }),
    unlink: vi.fn(async (path: Parameters<typeof actual.unlink>[0]) => {
      diskWriteFault.beforeUnlink?.(String(path));
      await actual.unlink(path);
      await diskWriteFault.afterUnlink?.(String(path));
    }),
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      diskWriteFault.beforeRename?.(String(args[1]));
      return actual.rename(...args);
    }),
    writeFile: vi.fn((...args: Parameters<typeof actual.writeFile>) => {
      const [file, data, options] = args;
      const target = String(file);
      if (
        diskWriteFault.blockedWalPrefix !== null &&
        target.startsWith(diskWriteFault.blockedWalPrefix)
      ) {
        return Promise.reject(
          Object.assign(new Error("controlled WAL write fault"), {
            code: "EACCES",
          }),
        );
      }
      const prefix = diskWriteFault.metaTempPrefix;
      const temporaryName =
        prefix !== null && target.startsWith(prefix)
          ? target.slice(prefix.length)
          : "";
      if (
        diskWriteFault.armed &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/i.test(
          temporaryName,
        )
      ) {
        diskWriteFault.armed = false;
        return Promise.reject(
          Object.assign(new Error("controlled full disk"), {
            code: "ENOSPC",
          }),
        );
      }
      return actual.writeFile(
        file,
        data,
        typeof options === "object" ? { ...options, flush: false } : options,
      );
    }),
  };
});

vi.mock("electron", () => ({
  app: {
    getPath: (): string => join(homedir(), "desktop-userdata"), // home-use homedir read Electron data directory fixture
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

type FetchHandler = (
  input: unknown,
  init:
    | { readonly method?: string; readonly body?: BodyInit | null }
    | undefined,
) => Promise<Response>;

function installFetch(handler: FetchHandler): () => void {
  const original: unknown = (globalThis as { fetch?: unknown }).fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: handler,
  });
  return () => {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: original,
    });
  };
}

function okRefresh(token: string): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify({ token, refreshToken: `${token}-refresh` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function status(code: number): Promise<Response> {
  return Promise.resolve(new Response(null, { status: code }));
}

function hasFullReserve(credentialsPath: string): boolean {
  return Array.from({ length: RESERVE_PIECE_COUNT }, (_, index) => {
    try {
      const piece = statSync(`${credentialsPath}.reserve.${index}`);
      return piece.isFile() && piece.size === RESERVE_PIECE_BYTES;
    } catch {
      return false;
    }
  }).every(Boolean);
}

function armMetadataWriteFault(credentialsPath: string): void {
  diskWriteFault.metaTempPrefix = `${credentialsPath}.meta.json.`;
  diskWriteFault.armed = true;
}

describe("FileTokenStore (real fs + lock/WAL)", () => {
  type TestPathGraph = {
    readonly dataRoot: typeof import("@traycer/protocol/config/data-root");
    readonly paths: typeof import("@traycer/protocol/config/paths");
    readonly FileTokenStore: typeof import("../file-token-store").FileTokenStore;
    readonly dataRootPath: string;
  };
  type FileTokenStoreInstance = InstanceType<TestPathGraph["FileTokenStore"]>;

  let homeDir: string;
  let testDataRoot: string;
  let restoreHome: (() => void) | undefined;
  let restoreFetch: () => void = () => undefined;
  let testPathGraph: TestPathGraph | null = null;
  let testPathGraphReloadIdentity: object | null = null;
  const stores: FileTokenStoreInstance[] = [];

  function invalidateTestPathGraph(): void {
    testPathGraphReloadIdentity = null;
    testPathGraph = null;
  }

  async function reloadTestPathModules(): Promise<void> {
    const reloadIdentity = {};
    testPathGraphReloadIdentity = reloadIdentity;
    testPathGraph = null;
    const dataRootPath = testDataRoot;
    const dataRoot = await import("@traycer/protocol/config/data-root");
    const paths = await import("@traycer/protocol/config/paths");
    const { FileTokenStore } = await import("../file-token-store");
    if (testPathGraphReloadIdentity !== reloadIdentity)
      throw new Error("test path module reload was superseded");
    testPathGraph = { dataRoot, paths, FileTokenStore, dataRootPath };
  }

  function credentialsPath(): string {
    const modules = testPathGraph;
    if (modules === null)
      throw new Error("test path modules were not initialized");
    return modules.dataRoot.withDataRootPaths(modules.dataRootPath, () =>
      modules.paths.cliCredentialsPath(ENVIRONMENT),
    );
  }

  function createFileTokenStore(
    options: FileTokenStoreOptions,
  ): FileTokenStoreInstance {
    const modules = testPathGraph;
    if (modules === null)
      throw new Error("test path modules were not initialized");
    return modules.dataRoot.withDataRootPaths(modules.dataRootPath, () => {
      const Store = modules.FileTokenStore;
      return new Store(options);
    });
  }

  function makeStore(): FileTokenStoreInstance {
    return trackStore(undefined);
  }

  function makeStoreWithoutWatchDelivery(): FileTokenStoreInstance {
    return trackStore((directory) => watch(directory, () => undefined));
  }

  /**
   * A store that does not deliver its own watch events, once its start-up
   * recovery has finished: a later credential write no longer waits behind it
   * for the lock.
   */
  async function recoveredStore(): Promise<FileTokenStoreInstance> {
    const store = makeStoreWithoutWatchDelivery();
    await store.get();
    return store;
  }

  function trackStore(
    watchImpl: WatchImpl | undefined,
  ): FileTokenStoreInstance {
    const store = createFileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl,
    });
    stores.push(store);
    return store;
  }

  // get() waits for recovery. The initial reserve fill independently holds
  // the credentials lock until it has synced and closed all the pieces.
  async function makeStoreWithFullReserve(
    watchImpl: WatchImpl | undefined,
  ): Promise<FileTokenStoreInstance> {
    const reserveReady = Promise.withResolvers<void>();
    const path = credentialsPath();
    diskWriteFault.afterUnlink = (removed) => {
      if (removed === path + ".lock" && hasFullReserve(path))
        reserveReady.resolve();
      return Promise.resolve();
    };
    try {
      const store = trackStore(watchImpl);
      await store.get();
      await reserveReady.promise;
      return store;
    } finally {
      diskWriteFault.afterUnlink = null;
    }
  }

  it("bounds watcher install warnings until a reinstall stays healthy", async () => {
    const { log } = await import("../../app/logger");
    vi.mocked(log.warn).mockClear();
    vi.mocked(log.info).mockClear();
    let attempts = 0;
    let canWatch = true;
    const initialWatch = Promise.withResolvers<FSWatcher>();
    const store = await makeStoreWithFullReserve((directory) => {
      attempts += 1;
      if (canWatch) {
        const watcher = watch(directory, () => undefined);
        initialWatch.resolve(watcher);
        return watcher;
      }
      throw Object.assign(new Error(`EACCES: watch '${directory}'`), {
        code: "EACCES",
      });
    });
    await writeCredentialsFile(
      credentialsPath(),
      {
        token: "watch-test-token",
        refreshToken: "watch-test-refresh",
        savedAt: new Date().toISOString(),
        user: IDENTITY,
      },
      0,
    );
    const caughtUp = Promise.withResolvers<void>();
    const stop = store.subscribe((change) => {
      if (change.present) caughtUp.resolve();
    });
    const warning = "[file-token-store] credentials watcher error";
    const stillHeld =
      "[file-token-store] credentials watcher still unavailable";
    const recovered = "[file-token-store] credentials watcher reinstalled";
    try {
      const watcher = await initialWatch.promise;
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      canWatch = false;
      watcher.emit(
        "error",
        Object.assign(new Error("credentials watcher failed"), {
          code: "EACCES",
        }),
      );
      let delay = 1_000;
      for (let retry = 1; retry <= 20; retry += 1) {
        await vi.advanceTimersByTimeAsync(delay);
        delay = Math.min(delay * 2, 30_000);
      }
      expect(attempts).toBe(21);
      const error = { code: "EACCES", name: "Error" };
      expect(
        vi
          .mocked(log.warn)
          .mock.calls.filter(
            ([message]) => message === warning || message === stillHeld,
          ),
      ).toEqual([
        [warning, { error }],
        [stillHeld, { error, retries: 10 }],
        [stillHeld, { error, retries: 20 }],
      ]);

      canWatch = true;
      await vi.advanceTimersByTimeAsync(delay);
      expect(attempts).toBe(22);
      expect(log.info).not.toHaveBeenCalledWith(recovered);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(log.info).toHaveBeenCalledWith(recovered);
      await caughtUp.promise;
    } finally {
      stop();
      store.dispose();
      vi.useRealTimers();
    }
  });

  it("logs only the watcher read fault transitions and every tenth retry", async () => {
    const { log } = await import("../../app/logger");
    const path = credentialsPath();
    const notice = Promise.withResolvers<() => void>();
    const store = createFileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: (directory, listener) => {
        notice.resolve(() => listener("change", basename(path)));
        return watch(directory, () => undefined);
      },
    });
    stores.push(store);
    await store.get();
    await waitForCredentialReserve(path);
    const stop = store.subscribe(() => undefined);
    const deliver = await notice.promise;
    vi.mocked(log.warn).mockClear();
    vi.mocked(log.info).mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const retries = trackCredentialWatchRetries();
    let reads = 0;
    diskWriteFault.beforeRead = (target) => {
      if (target !== path) return;
      reads += 1;
      throw Object.assign(new Error(`EACCES: open '${path}'`), {
        code: "EACCES",
      });
    };
    try {
      deliver();
      await vi.advanceTimersByTimeAsync(50);
      let delay = await retries.next();
      expect(delay).toBe(1_000);
      expect(reads).toBe(1);
      for (let retry = 1; retry <= 20; retry += 1) {
        await advanceCredentialWatchRetry(delay);
        const nextDelay = await retries.next();
        expect(nextDelay).toBe(Math.min(delay * 2, 30_000));
        delay = nextDelay;
        expect(reads).toBe(retry + 1);
      }
      const error = { code: "EACCES", name: "Error" };
      expect(vi.mocked(log.warn).mock.calls).toEqual([
        [
          "[file-token-store] credentials read after watch event failed",
          { error },
        ],
        [
          "[file-token-store] credentials read after watch event still failing",
          { error, retries: 10 },
        ],
        [
          "[file-token-store] credentials read after watch event still failing",
          { error, retries: 20 },
        ],
      ]);

      diskWriteFault.beforeRead = null;
      await advanceCredentialWatchRetry(delay);
      await store.getSettledSignIn();
      expect(log.info).toHaveBeenCalledWith(
        "[file-token-store] credentials readable after watch event",
      );
    } finally {
      stop();
      diskWriteFault.beforeRead = null;
      retries.dispose();
      vi.useRealTimers();
    }
  });

  async function sharedRetirementRecords(
    state: DesktopStateService,
    session: DesktopAuthSession,
    fs: UndeliveredSendsFs,
  ) {
    const options = {
      directory: join(homeDir, "desktop-state"),
      fs,
      clock: systemDesktopStateClock,
      logger: new RecordingLogger(),
      ledger: state,
    };
    const undelivered = new UndeliveredSendsStore({
      ...options,
    });
    state.registerLegacyFamily("sends", sendsLegacyApplier(undelivered));
    const landing = new LandingSendStore(options);
    const windows = new DesktopStateStore({
      filePath: join(homeDir, "desktop-windows.json"),
      logger: options.logger,
    });
    await windows.load();
    const liveWindows = new PerWindowState(windows);
    const stop = bindDesktopAccountRetirement(state, session, {
      undelivered,
      landing,
      windows,
      liveWindows: () => liveWindows,
    });
    return {
      undelivered,
      landing,
      windows,
      liveWindows,
      load() {
        undelivered.load();
        landing.load();
      },
      dispose() {
        stop();
        landing.dispose();
        undelivered.dispose();
      },
    };
  }

  async function registerAccountRetirement(
    store: FileTokenStoreInstance,
    adoptedToken: string | null,
    options:
      | {
          readonly fs?: DesktopStateFs;
          readonly seedPicks?: false;
          readonly sharedRecords?: true;
          readonly sharedFs?: UndeliveredSendsFs;
          readonly windowless?: true;
        }
      | undefined,
  ) {
    const fs = options?.fs;
    const state = new DesktopStateService({
      directory: join(homeDir, "desktop-state"),
      routes: DESKTOP_STATE_ROUTES,
      fs: fs ?? nodeDesktopStateFs,
      clock: fs === undefined ? systemDesktopStateClock : new FakeClock(0),
      logger: new RecordingLogger(),
    });
    const session = new DesktopAuthSession();
    const shared =
      options?.sharedRecords === true
        ? await sharedRetirementRecords(
            state,
            session,
            options.sharedFs ?? nodeUndeliveredSendsFs,
          )
        : null;
    await state.load();
    if (shared !== null) {
      shared.load();
    }
    const key = "traycer-gui-app:composer-run-settings";
    const picks = { version: 1, state: { harness: "saved-a-pick" } };
    if (options?.seedPicks !== false) {
      await state.setItem({
        requestId: "seed-a-picks",
        id: { key, accountId: IDENTITY.id },
        value: picks,
      });
    }
    await state.flush();

    if (adoptedToken !== null) {
      const adopted = {
        status: "signed-in",
        token: adoptedToken,
        profile: {
          userId: IDENTITY.id,
          userName: IDENTITY.name,
          email: IDENTITY.email,
        },
        credentialVersion: 0,
      } as const;
      expect(
        session.setVerified(adopted, session.beginCredentialSet(adopted)),
      ).toBe(true);
    }
    const admissions = new DesktopStateAdmissions(session);
    const disposeFns: Array<() => void> = [];
    const fanOuts: Array<{ channel: string; payload: unknown }> = [];
    const invokes = new Map<
      string,
      (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
    >();
    const window = { windowId: "watch-window" };
    const windowRegistry = {
      getRecordById: (_windowId: string) =>
        options?.windowless === true ? null : window,
      getRecordByWebContentsId: (_webContentsId: number) =>
        options?.windowless === true ? null : window,
      on: () => undefined,
      off: () => undefined,
    };
    registerDesktopStateIpc(
      {
        authSession: session,
        authTokenStore: store,
        disposeFns,
        windowRegistry,
        handleInvoke: (channel, handler) => invokes.set(channel, handler),
        handleSync: () => undefined,
        fanOut: (channel, payload) => fanOuts.push({ channel, payload }),
        safeSendToWindow: () => false,
      },
      state,
      admissions,
      null,
    );

    const authBridge = {
      options: { authnBaseUrl: AUTHN_BASE_URL },
      authSession: session,
      authTokenStore: store,
      disposeFns,
      handleInvoke: (
        channel: string,
        handler: (event: unknown, ...args: unknown[]) => unknown,
      ) => invokes.set(channel, handler),
      fanOut: (channel: string, payload: unknown) =>
        fanOuts.push({ channel, payload }),
    };
    registerAuthSessionIpc(authBridge, () => undefined);
    registerAuthTokenStoreIpc(authBridge);

    return {
      key,
      picks,
      session,
      state,
      fanOuts,
      admissions,
      windowRegistry,
      shared,
      invoke(channel: string, ...payload: unknown[]) {
        const handle = invokes.get(channel);
        if (handle === undefined) throw new Error(`missing handler ${channel}`);
        const event = { sender: { id: 1 } } as IpcMainInvokeEvent;
        return handle(event, ...payload);
      },
      readAccount() {
        return state.loadAccount({
          requestId: "read-a-picks",
          accountId: IDENTITY.id,
          importReport: { kind: "complete", values: {} },
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
      },
      async dispose() {
        for (const dispose of disposeFns) dispose();
        admissions.dispose();
        if (shared === null) await state.flush();
        else
          await drainQuitState({
            endPicksCopy: () => Promise.resolve(),
            windows: shared.windows,
            service: state,
          });
        shared?.dispose();
      },
    };
  }

  beforeEach(async () => {
    invalidateTestPathGraph();
    // Long form: a Windows temp directory can be an 8.3 short path, and libuv
    // aborts the process on a watch event under one.
    homeDir = realpathSync.native(
      mkdtempSync(join(tmpdir(), "traycer-file-token-store-")),
    );
    testDataRoot = join(homeDir, "credential-data-root");

    restoreHome = sandboxHome(homeDir);
    diskWriteFault.metaTempPrefix = null;
    diskWriteFault.armed = false;
    diskWriteFault.blockedWalPrefix = null;
    diskWriteFault.beforeRead = null;
    diskWriteFault.beforeRename = null;
    diskWriteFault.beforeUnlink = null;
    diskWriteFault.afterUnlink = null;
    diskWriteFault.afterReadError = null;
    vi.resetModules();
    await reloadTestPathModules();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        return okRefresh("rotated-token");
      }
      return status(500);
    });
  });

  afterEach(() => {
    invalidateTestPathGraph();
    vi.doUnmock("@traycer/protocol/config/credentials-mutation");
    for (const store of stores) {
      store.dispose();
    }
    stores.length = 0;
    vi.useRealTimers();
    restoreFetch();
    restoreHome?.();
    // homeDir stays with the run's temp root: a disposed store can still finish a write into it.
  });

  it("removes the outgoing account's routed record quarantine before completing sign-out", async () => {
    const auth = await recoveredStore();
    const opts = { sharedRecords: true } as const;
    await auth.signIn(
      { token: "prefs-owner", refreshToken: "refresh" },
      IDENTITY,
    );
    const app = await registerAccountRetirement(auth, "prefs-owner", opts);
    const dir = join(homeDir, "desktop-state");
    const hash = credentialAccountHash(IDENTITY.id);
    const stem = "composer-run-settings." + hash;
    const path = join(dir, stem + ".json");
    expect(readFileSync(path, "utf8")).toContain("saved-a-pick");
    writeFileSync(path, readFileSync(path, "utf8").trimEnd().slice(0, -1));
    const sibling = join(
      dir,
      `composer-run-settings.${credentialAccountHash("other-account")}.unreadable-1.json`,
    );
    writeFileSync(sibling, "recoverable sibling pick");
    await expect(
      app.invoke(RunnerHostInvoke.authTokenStoreDeleteIfAccount, IDENTITY.id),
    ).resolves.toMatchObject({ kind: "deleted" });
    try {
      await app.state.flush();
      expect(app.state.sharedAccountRecordsReady()).toBe(true);
      expect(readdirSync(dir).filter((name) => name.startsWith(stem))).toEqual(
        [],
      );
      expect(readFileSync(sibling, "utf8")).toBe("recoverable sibling pick");
    } finally {
      await app.dispose();
    }
  });

  describe("a sign-out whose credentials file is gone but whose metadata write fails", () => {
    function failWritesAfterUnlink(): void {
      const metaPath = `${credentialsPath()}.meta.json`;
      diskWriteFault.beforeRename = (target) => {
        if (!existsSync(credentialsPath()) && target === metaPath)
          throw Object.assign(new Error("controlled full disk"), {
            code: "ENOSPC",
          });
      };
    }

    it("resolves as deleted and announces the removal", async () => {
      const store = makeStore();
      const tokens = { token: "outgoing-token", refreshToken: "outgoing-r" };
      await store.signIn(tokens, IDENTITY);
      const removed = vi.fn();
      store.onCredentialRemoved(removed);
      failWritesAfterUnlink();

      await expect(
        store.deleteIfAccount(IDENTITY.id, tokens.token),
      ).resolves.toMatchObject({ kind: "deleted", token: tokens.token });

      expect(removed).toHaveBeenCalledTimes(1);
      expect(existsSync(credentialsPath())).toBe(false);
    });

    it("resolves a retried sign-out whose recovery delete lands but whose finalize fails", async () => {
      const store = makeStore();
      const tokens = { token: "outgoing-token", refreshToken: "outgoing-r" };
      await store.signIn(tokens, IDENTITY);
      const credentials = credentialsPath();
      diskWriteFault.beforeUnlink = (path) => {
        if (path === credentials)
          throw Object.assign(new Error("controlled unlink fault"), {
            code: "EACCES",
          });
      };
      await expect(
        store.deleteIfAccount(IDENTITY.id, tokens.token),
      ).rejects.toThrow("did not land");
      expect(existsSync(credentials)).toBe(true);

      diskWriteFault.beforeUnlink = null;
      const metaPath = `${credentials}.meta.json`;
      diskWriteFault.beforeRename = (target) => {
        if (target === metaPath)
          throw Object.assign(new Error("controlled full disk"), {
            code: "ENOSPC",
          });
      };
      await expect(
        store.deleteIfAccount(IDENTITY.id, tokens.token),
      ).resolves.toMatchObject({ kind: "kept", credentials: null });
      expect(existsSync(credentials)).toBe(false);
      expect(JSON.parse(readFileSync(metaPath, "utf8"))).toMatchObject({
        pending: { op: "signOut" },
      });
    });
  });

  it("preserves each account's pending sends after a live sign-out", async () => {
    const [initial, staged, pending] = UNDELIVERED_SEND_STORE_NAMES;
    const other = "another-account";
    const dropText = "outgoing-account-only-text";
    const failed = undeliveredSendRecordKey(
      initial,
      `${IDENTITY.id}\u001fepic-failed`,
    );
    const active = undeliveredSendRecordKey(
      initial,
      `${IDENTITY.id}\u001fepic-pending`,
    );
    const send = undeliveredSendRecordKey(pending, "owned-send");
    const recoveredSend = undeliveredSendRecordKey(
      pending,
      "recovered-owned-send",
    );
    const stage = undeliveredSendRecordKey(staged, "pending-send:owned-send");
    const oldOrphan = undeliveredSendRecordKey(
      staged,
      "pending-send:orphan-on-upgrade",
    );
    const ownedOrphan = undeliveredSendRecordKey(
      staged,
      "pending-send:orphan-now",
    );
    const otherSend = undeliveredSendRecordKey(pending, "other-pending");
    const otherStage = undeliveredSendRecordKey(
      staged,
      "pending-send:other-pending",
    );
    const retry = undeliveredSendRecordKey(
      staged,
      "retry-request:pending-send:owned-send",
    );
    const keep = undeliveredSendRecordKey(initial, `${other}\u001fepic-keep`);
    const writer = { windowId: "w1" };
    const token = "outgoing-token";
    const auth = makeStore();
    expect(await auth.get()).toBeNull();
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const options = { seedPicks: false, sharedRecords: true } as const;
    const first = await registerAccountRetirement(auth, token, options);
    if (first.shared === null) throw new Error("missing shared stores");
    const { undelivered, landing } = first.shared;
    const sendText = (status: string) =>
      JSON.stringify({
        userId: IDENTITY.id,
        status,
        updatedAt: Date.now(),
        content: dropText,
      });
    const recoveryCopyPath = join(
      homeDir,
      "desktop-state",
      "undelivered-sends.unreadable-recovery.json",
    );
    const recoveryCopy = JSON.stringify({
      formatVersion: 1,
      generation: 0,
      imported: true,
      body: { entries: { [recoveredSend]: sendText("pending") } },
    });
    writeFileSync(recoveryCopyPath, recoveryCopy);
    expect(
      await first.state.importLegacy({
        family: "sends",
        scan: {
          kind: "complete",
          batch: {
            entries: {
              [failed]: sendText("failed"),
              [active]: sendText("pending"),
              [send]: sendText("sending"),
              [stage]: JSON.stringify({ target: "connected-stage" }),
              [oldOrphan]: JSON.stringify({ target: "legacy-orphan-pick" }),
              [ownedOrphan]: JSON.stringify({
                target: "owned-orphan-pick",
                userId: IDENTITY.id,
              }),
              [otherSend]: JSON.stringify({ userId: other }),
              [otherStage]: JSON.stringify({
                target: "healthy-connected-pick",
              }),
              [retry]: JSON.stringify({ id: "own-retry" }),
              [keep]: JSON.stringify({ userId: other, content: "keep this" }),
            },
          },
        },
      }),
    ).toEqual({ kind: "done" });
    // A delivered landing Send leaves main one delivery owed to the
    // account's host; sign-out must keep it.
    const deleteTarget = { hostId: "owner-host", accountId: IDENTITY.id };
    expect(
      landing.call(
        {
          kind: "retire-draft",
          draftId: "delivered-draft",
          clearRevision: 0,
          deleteTarget,
          hostDeleted: false,
          hostDelivered: true,
        },
        "w1",
        {},
      ).response.kind,
    ).toBe("draft-retired");
    await expect(
      first.invoke(RunnerHostInvoke.authTokenStoreDeleteIfAccount, IDENTITY.id),
    ).resolves.toMatchObject({ kind: "deleted" });
    await first.state.flush();
    const current = first;
    try {
      if (current.shared === null) throw new Error("missing shared stores");
      expect(
        current.shared.undelivered.call({ kind: "get", key: active }, writer)
          .response,
      ).toMatchObject({
        kind: "value",
        value: expect.stringContaining(dropText),
      });
      const file = readFileSync(
        join(homeDir, "desktop-state", UNDELIVERED_SENDS_FILE_NAME),
        "utf8",
      );
      expect(file).toContain(dropText);
      expect(file).toContain(encodeURIComponent(IDENTITY.id + "\u001f"));
      expect(file).toContain("connected-stage");
      expect(file).toContain("legacy-orphan-pick");
      expect(file).toContain("owned-orphan-pick");
      expect(file).toContain("healthy-connected-pick");
      expect(file).toContain("own-retry");
      expect(file).toContain("keep this");
      expect(readFileSync(recoveryCopyPath, "utf8")).toBe(recoveryCopy);
      expect(current.shared?.landing.view()?.deliveries).toMatchObject([
        { draftId: "delivered-draft", deleteTarget },
      ]);
    } finally {
      await current.dispose();
    }
  }, 60_000);

  it(
    "removes only delivered A sends after CLI logout with no renderer windows",
    async () => {
      const [initial, staged, pending] = UNDELIVERED_SEND_STORE_NAMES;
      const token = "windowless-cli-signout";
      const app = await makeStoreWithFullReserve(undefined);
      await app.signIn({ token, refreshToken: "windowless-refresh" }, IDENTITY);
      const fixture = await registerAccountRetirement(app, token, {
        seedPicks: false,
        sharedRecords: true,
        windowless: true,
      });
      if (fixture.shared === null) throw new Error("missing shared stores");
      expect(fixture.windowRegistry.getRecordById("watch-window")).toBeNull();
      expect(fixture.windowRegistry.getRecordByWebContentsId(1)).toBeNull();

      const keys = {
        aDelivered: undeliveredSendRecordKey(pending, "a-delivered"),
        aPending: undeliveredSendRecordKey(pending, "a-pending"),
        aStage: undeliveredSendRecordKey(staged, "pending-send:a-pending"),
        aHandoff: undeliveredSendRecordKey(
          initial,
          `${IDENTITY.id}\u001fepic-a`,
        ),
        bDelivered: undeliveredSendRecordKey(pending, "b-delivered"),
        bPending: undeliveredSendRecordKey(pending, "b-pending"),
        bStage: undeliveredSendRecordKey(staged, "pending-send:b-pending"),
        bHandoff: undeliveredSendRecordKey(initial, "account-b\u001fepic-b"),
      };
      const recoveryKeys = {
        aDelivered: undeliveredSendRecordKey(pending, "recovery-a-delivered"),
        aPending: undeliveredSendRecordKey(pending, "recovery-a-pending"),
        bPending: undeliveredSendRecordKey(pending, "recovery-b-pending"),
      };
      const entries = [
        [
          keys.aDelivered,
          JSON.stringify({
            userId: IDENTITY.id,
            status: "sending",
            delivery: { chatId: "a-delivered-chat" },
            content: "delivered A",
          }),
        ],
        [
          keys.aPending,
          JSON.stringify({
            userId: IDENTITY.id,
            status: "pending",
            content: "pending A",
          }),
        ],
        [
          keys.aStage,
          JSON.stringify({ userId: IDENTITY.id, target: "A staged run" }),
        ],
        [
          keys.aHandoff,
          JSON.stringify({
            userId: IDENTITY.id,
            status: "pending",
            content: "A first-message handoff",
          }),
        ],
        [
          keys.bDelivered,
          JSON.stringify({
            userId: "account-b",
            status: "sending",
            delivery: { chatId: "b-delivered-chat" },
            content: "delivered B",
          }),
        ],
        [
          keys.bPending,
          JSON.stringify({
            userId: "account-b",
            status: "pending",
            content: "pending B",
          }),
        ],
        [
          keys.bStage,
          JSON.stringify({ userId: "account-b", target: "B staged run" }),
        ],
        [
          keys.bHandoff,
          JSON.stringify({
            userId: "account-b",
            status: "pending",
            content: "B first-message handoff",
          }),
        ],
      ] as const;
      const caller = { windowId: null };
      const revision = fixture.shared.undelivered.call(
        { kind: "get", key: pending },
        caller,
      ).response;
      if (revision.kind !== "value")
        throw new Error("undelivered store was unavailable");
      expect(
        fixture.shared.undelivered.call(
          {
            kind: "write",
            clearRevision: revision.revision,
            writes: entries.map(([key, value]) => ({
              kind: "put" as const,
              key,
              value,
              expected: null,
            })),
          },
          caller,
        ).response.kind,
      ).toBe("written");

      const recoveryCopyPath = join(
        homeDir,
        "desktop-state",
        "undelivered-sends.unreadable-recovery.json",
      );
      const recoveryPendingA = JSON.stringify({
        userId: IDENTITY.id,
        status: "pending",
        content: "pending A recovery copy",
      });
      const recoveryPendingB = JSON.stringify({
        userId: "account-b",
        status: "pending",
        content: "pending B recovery copy",
      });
      writeFileSync(
        recoveryCopyPath,
        JSON.stringify({
          formatVersion: 1,
          generation: 0,
          imported: true,
          body: {
            entries: {
              [recoveryKeys.aDelivered]: JSON.stringify({
                userId: IDENTITY.id,
                status: "sending",
                delivery: { chatId: "recovery-a-delivered-chat" },
                content: "delivered A recovery copy",
              }),
              [recoveryKeys.aPending]: recoveryPendingA,
              [recoveryKeys.bPending]: recoveryPendingB,
            },
          },
        }),
      );

      const removed = Promise.withResolvers<RemovedAccountCredentials>();
      const absent = Promise.withResolvers<TokenStoreChange>();
      const stopRemoved = app.onCredentialRemoved(removed.resolve);
      const stopWatch = app.subscribe((change) => {
        if (!change.present) absent.resolve(change);
      });
      const { createCredentialsMutationStore } =
        await import("@traycer/protocol/config/credentials-mutation");
      const path = credentialsPath();
      const cli = createCredentialsMutationStore({
        paths: {
          credentialsPath: path,
          metaPath: `${path}.meta.json`,
          lockPath: `${path}.lock`,
        },
        refresh: () =>
          Promise.reject(new Error("CLI sign-out does not refresh")),
        onDiskPressure: null,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 10,
        continuationRetryMs: 1_000,
      });
      try {
        await expect(cli.signOut(null, undefined)).resolves.toMatchObject({
          outcome: "deleted",
        });
        await expect(absent.promise).resolves.toMatchObject({
          present: false,
        });
        await expect(removed.promise).resolves.toMatchObject({
          accountId: IDENTITY.id,
          token,
        });
        await vi.waitFor(
          () => {
            const result = fixture.shared?.undelivered.call(
              { kind: "get", key: keys.aDelivered },
              caller,
            ).response;
            expect(result).toMatchObject({ kind: "value", value: null });
          },
          { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
        );

        const retained = Object.fromEntries(
          [initial, staged, pending].flatMap((name) => {
            const response = fixture.shared?.undelivered.call(
              { kind: "list", name },
              caller,
            ).response;
            if (response?.kind !== "list")
              throw new Error(`undelivered ${name} list was unavailable`);
            return Object.entries(response.entries);
          }),
        );
        expect(retained).toEqual(
          Object.fromEntries(
            entries.filter(([key]) => key !== keys.aDelivered),
          ),
        );
        const recoveredEntries = JSON.parse(
          readFileSync(recoveryCopyPath, "utf8"),
        ).body.entries;
        expect(recoveredEntries).not.toHaveProperty(recoveryKeys.aDelivered);
        expect(recoveredEntries).toMatchObject({
          [recoveryKeys.aPending]: recoveryPendingA,
          [recoveryKeys.bPending]: recoveryPendingB,
        });
        expect(fixture.session.get().status).toBe("signed-out");
      } finally {
        stopRemoved();
        stopWatch();
        cli.dispose();
        await fixture.dispose();
      }
    },
    WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it.each(["sign-out", "restart"] as const)(
    "ends a real credential removal independently of the preference cutoff (%s)",
    async (check) => {
      const store = await recoveredStore();
      const token = "before-sign-out";
      await store.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);

      let failCutoff = false;
      const fixture = await registerAccountRetirement(store, token, {
        fs: {
          ...nodeDesktopStateFs,
          writeFile: (path, data) => {
            if (failCutoff && isStoreTemp(path, "import")) {
              return Promise.reject(
                Object.assign(new Error("cutoff EIO"), { code: "EIO" }),
              );
            }
            return nodeDesktopStateFs.writeFile(path, data);
          },
        },
      });
      failCutoff = true;
      await expect(
        fixture.invoke(
          RunnerHostInvoke.authTokenStoreDeleteIfAccount,
          IDENTITY.id,
        ),
      ).resolves.toMatchObject({
        kind: "deleted",
      });
      expect(existsSync(credentialsPath())).toBe(false);
      if (check === "sign-out") {
        expect(fixture.session.get().status).toBe("signed-out");
        expect(fixture.fanOuts).toContainEqual({
          channel: RunnerHostEvent.authAccountRetired,
          payload: {
            accountId: IDENTITY.id,
            legacyEmail: IDENTITY.email,
          },
        });
        expect(fixture.fanOuts).toContainEqual({
          channel: RunnerHostEvent.desktopStateAdmission,
          payload: expect.objectContaining({ accountId: null }),
        });
        await fixture.dispose();
        return;
      }
      // A failed quit cleanup leaves the account's saved choice for the next launch.
      await fixture.dispose();
      store.dispose();
      const restartedStore = await recoveredStore();
      await restartedStore.signIn(
        { token: "after-sign-out", refreshToken: "new-refresh" },
        IDENTITY,
      );
      const directory = join(homeDir, "desktop-state");
      const reopened = () =>
        new DesktopStateService({
          directory,
          routes: DESKTOP_STATE_ROUTES,
          fs: nodeDesktopStateFs,
          clock: new FakeClock(0),
          logger: new RecordingLogger(),
        });
      const read = (service: DesktopStateService) =>
        service.loadAccount({
          requestId: "read-after-sign-in",
          accountId: IDENTITY.id,
          importReport: {
            kind: "complete",
            values: { [fixture.key]: JSON.stringify(fixture.picks) },
          },
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
      const fresh = reopened();
      expect((await read(fresh))?.records[fixture.key]?.value).toEqual(
        fixture.picks,
      );
      const nextPick = { version: 1, state: { harness: "new-pick" } };
      await fresh.setItem({
        requestId: "edit-after-sign-in",
        id: { key: fixture.key, accountId: IDENTITY.id },
        value: nextPick,
      });
      await fresh.flush();
      expect((await read(reopened()))?.records[fixture.key]?.value).toEqual(
        nextPick,
      );
    },
  );

  it("retires an unimported email bucket for a signed-out account while another account is mounted", async () => {
    const writer = makeStore();
    const token = "legacy-owner";
    await writer.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    await waitForCredentialReserve(credentialsPath());
    let notifyObserver: () => void = () => {
      throw new Error("observer watcher was not installed");
    };
    const observer = trackStore((directory, listener) => {
      notifyObserver = () => listener("rename", basename(credentialsPath()));
      return watch(directory, () => undefined);
    });
    expect((await observer.get())?.token).toBe(token);
    const fixture = await registerAccountRetirement(observer, token, {
      seedPicks: false,
    });
    const key = fixture.key;
    const other = {
      id: "new-email-owner",
      name: "Other",
      email: IDENTITY.email,
    };
    const load = (
      accountId: string,
      emailImport: { email: string; values: Record<string, string> } | null,
    ) =>
      fixture.invoke(RunnerHostInvoke.desktopStateLoadAccount, {
        requestId: `admit-${accountId}`,
        accountId,
        admissionId: fixture.admissions.current().admissionId,
        importReport:
          emailImport === null
            ? { kind: "failed" }
            : { kind: "complete", values: {} },
        emailImport,
      });
    try {
      expect(await load(IDENTITY.id, null)).toMatchObject({
        kind: "loaded",
        records: { [key]: { value: null } },
      });
      await fixture.state.flush();
      fixture.session.set({
        status: "signed-in",
        token: "other-session",
        profile: { userId: other.id, userName: other.name, email: other.email },
        credentialVersion: 0,
      });
      expect(await load(other.id, null)).toMatchObject({ kind: "loaded" });
      const removed = Promise.withResolvers<RemovedAccountCredentials>();
      const stopRemoved = observer.onCredentialRemoved(removed.resolve);
      await writer.delete(undefined);
      notifyObserver();
      expect((await removed.promise).accountId).toBe(IDENTITY.id);
      stopRemoved();
      await writer.signIn(
        { token: "other-session", refreshToken: "other-refresh" },
        other,
      );
      await fixture.state.flush();
      expect(fixture.session.get().profile?.userId).toBe(other.id);
      expect(
        await load(other.id, {
          email: other.email,
          values: {
            [key]: JSON.stringify({
              version: 1,
              state: { label: "A's abandoned bucket" },
            }),
          },
        }),
      ).toMatchObject({
        kind: "loaded",
        records: { [key]: { value: null } },
        retiredEmailKeys: expect.arrayContaining([key]),
      });
      const ledger = readFileSync(
        join(homeDir, "desktop-state", "import.json"),
        "utf8",
      );
      expect(ledger).not.toContain(IDENTITY.email);
    } finally {
      await fixture.dispose();
    }
  });

  it("imports the legacy email bucket for a distinct account on cold upgrade after offline sign-out", async () => {
    const { createCredentialsMutationStore } =
      await import("@traycer/protocol/config/credentials-mutation");
    const path = credentialsPath();
    const cli = createCredentialsMutationStore({
      paths: {
        credentialsPath: path,
        metaPath: `${path}.meta.json`,
        lockPath: `${path}.lock`,
      },
      refresh: () =>
        Promise.reject(new Error("sign-in and sign-out do not refresh")),
      onDiskPressure: null,
      lockWaitMs: 1_000,
      lockPollIntervalMs: 10,
      continuationRetryMs: 1_000,
    });
    const replacement = {
      id: "new-owner",
      email: IDENTITY.email,
      name: "New owner",
    };
    const signIn = (token: string, user: typeof replacement) =>
      cli.signIn(
        {
          token,
          refreshToken: `${token}-refresh`,
          savedAt: new Date().toISOString(),
          user,
        },
        false,
        null,
      );
    try {
      expect((await signIn("legacy-a", IDENTITY)).outcome).toBe("applied");
      expect((await cli.signOut(null, undefined)).outcome).toBe("deleted");
      expect((await signIn("new-owner-token", replacement)).outcome).toBe(
        "applied",
      );
    } finally {
      cli.dispose();
    }

    expect(existsSync(join(homeDir, "desktop-state", "import.json"))).toBe(
      false,
    );
    const fixture = await registerAccountRetirement(makeStore(), null, {
      seedPicks: false,
    });
    try {
      fixture.session.set({
        status: "signed-in",
        token: "new-owner-token",
        profile: {
          userId: replacement.id,
          userName: replacement.name,
          email: replacement.email,
        },
        credentialVersion: 0,
      });
      const loaded = await fixture.invoke(
        RunnerHostInvoke.desktopStateLoadAccount,
        {
          requestId: "first-desktop-admission",
          admissionId: fixture.admissions.current().admissionId,
          accountId: replacement.id,
          importReport: { kind: "complete", values: {} },
          emailImport: {
            email: replacement.email,
            values: {
              [fixture.key]: JSON.stringify({
                version: 1,
                state: { harness: "legacy A's settings" },
              }),
            },
          },
        },
      );
      expect(loaded).toMatchObject({
        kind: "loaded",
        records: {
          [fixture.key]: {
            value: {
              version: 1,
              state: { harness: "legacy A's settings" },
            },
          },
        },
      });
    } finally {
      await fixture.dispose();
    }
  });

  it("clears A's picks when an unseen CLI switch to B is followed by B sign-out", async () => {
    const writer = makeStore();
    const a1 = "watch-history-original";
    const b = {
      id: "other-user",
      email: "other@example.test",
      name: "Other",
    };
    await writer.signIn(
      { token: a1, refreshToken: "fixture-refresh" },
      IDENTITY,
    );
    await waitForCredentialReserve(credentialsPath());
    const captured =
      Promise.withResolvers<(event: string, filename: string) => void>();
    const watcher = createFileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: (directory, listener) => {
        captured.resolve(listener);
        return watch(directory, () => undefined);
      },
    });
    stores.push(watcher);
    const lock = await acquireCredentialsLock({
      lockPath: credentialsPath() + ".lock",
      reason: "contend the first credential read",
      waitMs: 2_000,
      pollIntervalMs: 50,
      signal: null,
    });
    if (!lock.acquired) throw new Error("Credential lock was not acquired");
    try {
      expect((await watcher.get())?.token).toBe(a1);
    } finally {
      await lock.handle.release();
    }
    const fixture = await registerAccountRetirement(watcher, a1, {});
    try {
      const oldAdmission = fixture.admissions.current().admissionId;
      const initialLoad = await fixture.invoke(
        RunnerHostInvoke.desktopStateLoadAccount,
        {
          requestId: "old-view",
          admissionId: oldAdmission,
          accountId: IDENTITY.id,
          importReport: { kind: "complete", values: {} },
          emailImport: null,
        },
      );
      expect(initialLoad).toMatchObject({
        kind: "loaded",
        records: { [fixture.key]: { value: fixture.picks } },
      });
      const path = (id: string) =>
        join(
          homeDir,
          "desktop-state",
          `composer-run-settings.${createHash("sha256").update(id).digest("hex").slice(0, 16)}.json`,
        );
      const bPick = { version: 1, state: { harness: "saved-b-pick" } };
      await fixture.state.setItem({
        requestId: "seed-other-account",
        id: { key: fixture.key, accountId: b.id },
        value: bPick,
      });
      await fixture.state.flush();
      expect(existsSync(path(b.id))).toBe(true);
      await writer.signIn(
        { token: "watch-history-b", refreshToken: "new-refresh" },
        b,
      );
      await writer.delete(undefined);

      const next = Promise.withResolvers<TokenStoreChange>();
      const stop = watcher.subscribe(next.resolve);
      try {
        const deliver = await captured.promise;
        deliver("change", basename(credentialsPath()));
        expect((await next.promise).present).toBe(false);
        await fixture.state.flush();
      } finally {
        stop();
      }

      expect(fixture.session.get().status).toBe("signed-out");
      expect(existsSync(path(IDENTITY.id))).toBe(false);
      expect(existsSync(path(b.id))).toBe(true);
      expect(
        fixture.fanOuts.filter(
          (event) => event.channel === RunnerHostEvent.authAccountRetired,
        ),
      ).toEqual([
        {
          channel: RunnerHostEvent.authAccountRetired,
          payload: {
            accountId: IDENTITY.id,
            legacyEmail: IDENTITY.email,
          },
        },
      ]);
      expect(
        (await fixture.readAccount())?.records[fixture.key]?.value,
      ).toBeNull();
      const bAccount = await fixture.state.loadAccount({
        requestId: "read-kept-b-picks",
        accountId: b.id,
        importReport: { kind: "complete", values: {} },
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      });
      expect(bAccount?.records[fixture.key]?.value).toEqual(bPick);
    } finally {
      await fixture.dispose();
    }
  }, 60_000);

  it("clears picks on an observed sign-out before a local successor sign-in", async () => {
    const writer = makeStore();
    await writer.signIn(
      { token: "watch-successor-original", refreshToken: "fixture-refresh" },
      IDENTITY,
    );
    await waitForCredentialReserve(credentialsPath());
    const captured =
      Promise.withResolvers<(event: string, filename: string) => void>();
    const watcher = createFileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: (directory, listener) => {
        captured.resolve(listener);
        return watch(directory, () => undefined);
      },
    });
    stores.push(watcher);
    expect((await watcher.get())?.token).toBe("watch-successor-original");
    const fixture = await registerAccountRetirement(
      watcher,
      "watch-successor-original",
      undefined,
    );
    try {
      const oldAdmission = fixture.admissions.current().admissionId;
      const departingLoad = await fixture.invoke(
        RunnerHostInvoke.desktopStateLoadAccount,
        {
          requestId: "departing-account-load",
          admissionId: oldAdmission,
          accountId: IDENTITY.id,
          importReport: { kind: "complete", values: {} },
          emailImport: null,
        },
      );
      expect(departingLoad).toMatchObject({
        kind: "loaded",
        records: { [fixture.key]: { value: fixture.picks } },
      });
      await writer.delete(undefined);

      const next = Promise.withResolvers<TokenStoreChange>();
      const stop = watcher.subscribe(next.resolve);
      try {
        const deliver = await captured.promise;
        deliver("change", basename(credentialsPath()));
        expect((await next.promise).present).toBe(false);
        await fixture.state.flush();
      } finally {
        stop();
      }

      expect(fixture.session.get().status).toBe("signed-out");
      expect((await fixture.readAccount())?.records[fixture.key]?.value).toBe(
        null,
      );
      expect(
        fixture.fanOuts.filter(
          (event) => event.channel === RunnerHostEvent.authAccountRetired,
        ),
      ).toEqual([
        {
          channel: RunnerHostEvent.authAccountRetired,
          payload: {
            accountId: IDENTITY.id,
            legacyEmail: IDENTITY.email,
          },
        },
      ]);

      const signingKey = createSigningKey("live-successor", "bearer");
      const token = signingKey.sign(
        userBearerClaims(IDENTITY.id, Date.now() + 60_000),
      );
      restoreFetch();
      restoreFetch = installFetch(() =>
        Promise.resolve(jwksResponse([signingKey.publicJwk])),
      );
      const tokens = { token, refreshToken: "successor-refresh" };
      await expect(
        fixture.invoke(RunnerHostInvoke.authTokenStoreSignIn, tokens, IDENTITY),
      ).resolves.toBe("saved");
      await expect(
        fixture.invoke(RunnerHostInvoke.authSessionSet, {
          status: "signed-in",
          token,
          profile: {
            userId: IDENTITY.id,
            userName: IDENTITY.name,
            email: IDENTITY.email,
          },
          credentialVersion: 0,
        }),
      ).resolves.toMatchObject({ outcome: "accepted" });
      expect(fixture.session.get().token).toBe(token);
      expect(fixture.admissions.current().admissionId).toBeGreaterThan(
        oldAdmission,
      );

      const newAdmission = fixture.admissions.current().admissionId;
      const load = await fixture.invoke(
        RunnerHostInvoke.desktopStateLoadAccount,
        {
          requestId: "successor-account-load",
          admissionId: newAdmission,
          accountId: IDENTITY.id,
          importReport: { kind: "complete", values: {} },
          emailImport: null,
        },
      );
      expect(load).toMatchObject({
        kind: "loaded",
        records: { [fixture.key]: { value: null } },
      });
      await expect(
        fixture.invoke(RunnerHostInvoke.desktopStateSetItem, {
          requestId: "departed-view-edit",
          admissionId: oldAdmission,
          id: { key: fixture.key, accountId: IDENTITY.id },
          value: fixture.picks,
        }),
      ).rejects.toThrow(/not bound under this admission/);

      const newPick = {
        version: 1,
        state: { harness: "successor-pick" },
      };
      await fixture.invoke(RunnerHostInvoke.desktopStateSetItem, {
        requestId: "successor-edit",
        admissionId: newAdmission,
        id: { key: fixture.key, accountId: IDENTITY.id },
        value: newPick,
      });
      await fixture.state.flush();

      const reopened = new DesktopStateService({
        directory: join(homeDir, "desktop-state"),
        routes: DESKTOP_STATE_ROUTES,
        fs: nodeDesktopStateFs,
        clock: new FakeClock(0),
        logger: new RecordingLogger(),
      });
      const read = await reopened.loadAccount({
        requestId: "successor-after-restart",
        accountId: IDENTITY.id,
        importReport: { kind: "complete", values: {} },
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      });
      expect(read?.records[fixture.key]?.value).toEqual(newPick);
    } finally {
      await fixture.dispose();
    }
  }, 60_000);

  it("resolves credential I/O from the explicit test data root", () => {
    const path = credentialsPath();
    expect(path).toBe(join(testDataRoot, "cli", ENVIRONMENT, "credentials"));

    let watchedDirectory: string | null = null;
    const store = createFileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: (directory) => {
        watchedDirectory = directory;
        return watch(directory, () => undefined);
      },
    });
    stores.push(store);
    expect(watchedDirectory).toBe(dirname(path));
  });

  it("signIn stamps savedAt, get round-trips the full identity", async () => {
    const store = makeStore();
    const firstListener: TokenStoreChange[] = [];
    const secondListener: TokenStoreChange[] = [];
    store.subscribe((change) => firstListener.push(change));
    store.subscribe((change) => secondListener.push(change));
    expect(store.getSignInStorageLow()).toBe(false);
    await expect(
      store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY),
    ).resolves.toBe("saved");

    const got = await store.get();
    expect(got).toEqual({
      token: "tok-1",
      refreshToken: "rt-1",
      savedAt: expect.any(String),
      user: { ...IDENTITY },
    });
    expect(existsSync(credentialsPath())).toBe(true);
    const onDisk = JSON.parse(
      readFileSync(credentialsPath(), "utf8"),
    ) as StoredCredentials;
    expect(onDisk.user).toEqual(IDENTITY);
    await vi.waitFor(() => {
      expect(firstListener).not.toHaveLength(0);
      expect(secondListener).not.toHaveLength(0);
    });
    expect(firstListener.at(-1)).toEqual({
      present: true,
      userId: IDENTITY.id,
      revision: expect.any(Number),
    });
    expect(secondListener.at(-1)).toEqual({
      present: true,
      userId: IDENTITY.id,
      revision: expect.any(Number),
    });
    expect(store.getSignInStorageLow()).toBe(false);
  });

  it.each(["cancel", "undo"] as const)(
    "does not restore a discarded attempt after a stale %s",
    async (discard) => {
      // Keep startup reserve fills off the lock used by the sign-in mutations.
      const path = credentialsPath();
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const piece = Buffer.alloc(RESERVE_PIECE_BYTES, 0x5a);
      for (let index = 0; index < RESERVE_PIECE_COUNT; index += 1) {
        writeFileSync(`${path}.reserve.${index}`, piece, { mode: 0o600 });
      }
      const store = await recoveredStore();
      const replacementUser = {
        id: "u2",
        email: "bob@traycer.ai",
        name: "Bob",
      };
      const first = { token: "attempt-a", refreshToken: "refresh-a" };
      const second = { token: "attempt-b", refreshToken: "refresh-b" };
      const removed = vi.fn();
      store.onCredentialRemoved(removed);
      await store.signIn(first, IDENTITY);
      await store.signIn(second, replacementUser);

      if (discard === "cancel") {
        await expect(
          store.cancelPendingSignIn(IDENTITY.id, first.token),
        ).resolves.toMatchObject({ kind: "kept", credentials: second });
      } else {
        await expect(store.deleteIfToken(first.token)).resolves.toBe("kept");
      }
      await expect(
        store.cancelPendingSignIn(replacementUser.id, second.token),
      ).resolves.toMatchObject({ kind: "deleted", token: second.token });

      expect(await makeStoreWithoutWatchDelivery().get()).toBeNull();
      expect(removed).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "restores the prior session for a cancelled same-account sign-in (re-saved: %s)",
    async (resaved) => {
      const store = makeStore();
      const prior = { token: "prior-session", refreshToken: "prior-refresh" };
      const pending = {
        token: "pending-session",
        refreshToken: "pending-refresh",
      };
      await store.signIn(prior, IDENTITY);
      await store.signIn(pending, IDENTITY);
      if (resaved) await store.signIn(pending, IDENTITY);

      await expect(
        store.cancelPendingSignIn(IDENTITY.id, pending.token),
      ).resolves.toMatchObject({ kind: "kept", credentials: prior });
      expect(await makeStore().get()).toMatchObject(prior);
    },
  );

  it("does not restore a previous save of the cancelled bearer", async () => {
    const store = makeStore();
    const pending = {
      token: "pending-session",
      refreshToken: "pending-refresh",
    };
    await store.signIn(pending, IDENTITY);
    await store.signIn(pending, IDENTITY);

    await expect(
      store.cancelPendingSignIn(IDENTITY.id, pending.token),
    ).resolves.toMatchObject({ kind: "deleted", token: pending.token });
    expect(await makeStore().get()).toBeNull();
  });

  it("does not return an unavailable replacement from a pending cancellation", async () => {
    const store = await recoveredStore();
    const replacementUser = { id: "u2", email: "bob@traycer.ai", name: "Bob" };
    await store.signIn(
      { token: "pending-b", refreshToken: "b-refresh" },
      replacementUser,
    );
    await store.signIn(
      { token: "replacement-a", refreshToken: "a-refresh" },
      IDENTITY,
    );
    diskWriteFault.blockedWalPrefix = `${credentialsPath()}.meta.json.`;
    try {
      await expect(store.deleteIfToken("replacement-a")).rejects.toThrow();
      expect(existsSync(credentialsPath())).toBe(true);
      await expect(store.get()).rejects.toThrow(
        "credentials file is unavailable",
      );

      await expect(
        store.cancelPendingSignIn(replacementUser.id, "pending-b"),
      ).rejects.toThrow();
      expect(existsSync(credentialsPath())).toBe(true);
    } finally {
      diskWriteFault.blockedWalPrefix = null;
    }
  });

  it("saves the sign-in once another writer lets go of the credentials lock", async () => {
    const store = makeStore();
    // Waits its turn as the desktop does (12 s, 50 ms poll): the store's start-up work
    // can hold the lock for a moment.
    const otherWriter = await acquireCredentialsLock({
      lockPath: `${credentialsPath()}.lock`,
      reason: "other writer",
      waitMs: 12_000,
      pollIntervalMs: 50,
      signal: null,
    });
    if (!otherWriter.acquired) {
      throw new Error("the other writer's lock was not acquired");
    }
    let letGo = false;
    setTimeout(() => {
      letGo = true;
      void otherWriter.handle.release();
    }, 200);

    await expect(
      store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY),
    ).resolves.toBe("saved");

    expect(letGo).toBe(true);
    expect(await store.get()).toEqual({
      token: "tok-1",
      refreshToken: "rt-1",
      savedAt: expect.any(String),
      user: { ...IDENTITY },
    });
  });

  it("keeps the FileTokenStore pressure snapshot in sync with save results and continuation callbacks", async () => {
    invalidateTestPathGraph();
    vi.resetModules();
    const reporter: { current: ((pressure: "low" | "clear") => void) | null } =
      { current: null };
    const outcomes: Array<"disk-full" | "reserve-save" | "clean-save"> = [
      "disk-full",
      "reserve-save",
      "clean-save",
    ];
    let failRead = false;
    const mutationStore = {
      observe: async () => {
        if (failRead) throw new Error("credential read unavailable");
        return { kind: "absent", file: null, served: null } as const;
      },
      signInObserved: async (credentials: StoredCredentials) => {
        const next = outcomes.shift();
        if (next === "disk-full") {
          return {
            outcome: "disk-full",
            credentials: null,
            rejection: null,
            diskPressure: null,
          };
        }
        if (next === "reserve-save") {
          reporter.current?.("low");
          return {
            outcome: "applied",
            credentials,
            rejection: null,
            diskPressure: "low",
          };
        }
        return {
          outcome: "applied",
          credentials,
          rejection: null,
          diskPressure: "clear",
        };
      },
      drainQuarantine: async () => true,
      dispose: () => undefined,
    };
    vi.doMock("@traycer/protocol/config/credentials-mutation", () => ({
      createCredentialsMutationStore: (options: {
        readonly onDiskPressure: ((pressure: "low" | "clear") => void) | null;
      }) => {
        reporter.current = options.onDiskPressure;
        return mutationStore;
      },
    }));
    await reloadTestPathModules();
    const store = createFileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: undefined,
    });
    stores.push(store);
    const firstStatusListener: boolean[] = [];
    const secondStatusListener: boolean[] = [];
    store.subscribeSignInStorageLow((low) => firstStatusListener.push(low));
    store.subscribeSignInStorageLow((low) => secondStatusListener.push(low));

    expect(
      await store.signIn({ token: "blocked", refreshToken: "rt" }, IDENTITY),
    ).toBe("disk-full");
    expect(store.getSignInStorageLow()).toBe(true);
    expect(firstStatusListener).toEqual([true]);
    expect(secondStatusListener).toEqual([true]);

    expect(
      await store.signIn({ token: "reserve", refreshToken: "rt" }, IDENTITY),
    ).toBe("saved");
    expect(store.getSignInStorageLow()).toBe(true);
    expect(
      await store.signIn({ token: "clean", refreshToken: "rt" }, IDENTITY),
    ).toBe("saved");
    expect(store.getSignInStorageLow()).toBe(false);
    expect(firstStatusListener).toEqual([true, false]);
    expect(secondStatusListener).toEqual([true, false]);

    failRead = true;
    await expect(store.get()).rejects.toThrow("credential read unavailable");
    reporter.current?.("low");
    expect(store.getSignInStorageLow()).toBe(true);
    reporter.current?.("clear");
    expect(store.getSignInStorageLow()).toBe(false);
    expect(firstStatusListener).toEqual([true, false, true, false]);
    expect(secondStatusListener).toEqual([true, false, true, false]);
  });

  it(
    "clears disk pressure when another store cleanly saves and refills the reserve",
    async () => {
      const desktopStore = makeStore();
      const hostLikeStore = makeStore();
      await desktopStore.signIn(
        { token: "seed", refreshToken: "seed-rt" },
        IDENTITY,
      );
      await vi.waitFor(
        () => {
          expect(hasFullReserve(credentialsPath())).toBe(true);
          expect(existsSync(`${credentialsPath()}.lock`)).toBe(false);
        },
        { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
      );

      armMetadataWriteFault(credentialsPath());

      const firstStatusListener: boolean[] = [];
      const secondStatusListener: boolean[] = [];
      desktopStore.subscribeSignInStorageLow((low) =>
        firstStatusListener.push(low),
      );
      desktopStore.subscribeSignInStorageLow((low) =>
        secondStatusListener.push(low),
      );
      expect(
        await desktopStore.signIn(
          { token: "desktop-reserve", refreshToken: "desktop-rt" },
          IDENTITY,
        ),
      ).toBe("saved");
      expect(diskWriteFault.armed).toBe(false);
      expect(desktopStore.getSignInStorageLow()).toBe(true);
      expect(firstStatusListener).toEqual([true]);
      expect(secondStatusListener).toEqual([true]);

      expect(
        await hostLikeStore.signIn(
          { token: "host-clean", refreshToken: "host-rt" },
          IDENTITY,
        ),
      ).toBe("saved");
      await vi.waitFor(
        () => {
          expect(hasFullReserve(credentialsPath())).toBe(true);
          expect(desktopStore.getSignInStorageLow()).toBe(false);
        },
        { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
      );
      expect(firstStatusListener).toEqual([true, false]);
      expect(secondStatusListener).toEqual([true, false]);
    },
    2 * WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it(
    "keeps disk pressure set when another store also needs reserve help",
    async () => {
      const hostLikeStore = makeStore();
      await hostLikeStore.signIn(
        { token: "seed", refreshToken: "seed-rt" },
        IDENTITY,
      );
      await vi.waitFor(
        () => {
          expect(hasFullReserve(credentialsPath())).toBe(true);
          expect(existsSync(`${credentialsPath()}.lock`)).toBe(false);
        },
        { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
      );

      const desktopWatchEvents: Array<
        (event: string, filename: string | Buffer | null) => void
      > = [];
      const desktopStore = createFileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (dir, listener) => {
          desktopWatchEvents.push(listener);
          return watch(dir, () => undefined);
        },
      });
      stores.push(desktopStore);
      await desktopStore.get();

      armMetadataWriteFault(credentialsPath());
      expect(
        await desktopStore.signIn(
          { token: "desktop-reserve", refreshToken: "desktop-rt" },
          IDENTITY,
        ),
      ).toBe("saved");
      expect(diskWriteFault.armed).toBe(false);
      expect(desktopStore.getSignInStorageLow()).toBe(true);

      const desktopChanges: TokenStoreChange[] = [];
      const desktopChange = Promise.withResolvers<void>();
      desktopStore.subscribe((change) => {
        desktopChanges.push(change);
        desktopChange.resolve();
      });
      armMetadataWriteFault(credentialsPath());
      expect(
        await hostLikeStore.signIn(
          { token: "host-reserve", refreshToken: "host-rt" },
          IDENTITY,
        ),
      ).toBe("saved");
      expect(diskWriteFault.armed).toBe(false);
      const deliverWatchEvent = desktopWatchEvents[0];
      if (deliverWatchEvent === undefined) {
        throw new Error("desktop watcher was not installed");
      }
      deliverWatchEvent("change", basename(credentialsPath()));
      await desktopChange.promise;
      expect(desktopChanges).toHaveLength(1);
      expect(hasFullReserve(credentialsPath())).toBe(false);
      expect(desktopStore.getSignInStorageLow()).toBe(true);
    },
    2 * WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it.each(["before", "after"] as const)(
    "a second store observing the undo unlink %s finalization does not report account removal",
    async (delivery) => {
      const writer = makeStore();
      await writer.signIn(
        { token: "undo-token", refreshToken: "undo-refresh" },
        IDENTITY,
      );
      await waitForCredentialReserve(credentialsPath());
      let notifyWatcher: () => void = () => {
        throw new Error("watcher was not installed");
      };
      const watcher = createFileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory, listener) => {
          notifyWatcher = () => listener("rename", basename(credentialsPath()));
          return watch(directory, () => undefined);
        },
      });
      stores.push(watcher);
      expect((await watcher.get())?.token).toBe("undo-token");

      const applied = Promise.withResolvers<void>();
      const finalize = Promise.withResolvers<void>();
      const absent = Promise.withResolvers<TokenStoreChange>();
      const removed: string[] = [];
      const stopRemoval = watcher.onCredentialRemoved(({ token }) =>
        removed.push(token),
      );
      const stopWatch = watcher.subscribe((change) => {
        if (!change.present) absent.resolve(change);
      });
      diskWriteFault.afterUnlink = async (path) => {
        if (path !== credentialsPath()) return;
        applied.resolve();
        await finalize.promise;
      };

      const undo = writer.deleteIfToken("undo-token");
      try {
        await applied.promise;
        expect(existsSync(credentialsPath())).toBe(false);
        if (delivery === "before") {
          notifyWatcher();
        } else {
          finalize.resolve();
          await expect(undo).resolves.toBe("deleted");
          notifyWatcher();
        }
        await expect(absent.promise).resolves.toMatchObject({ present: false });
        expect(removed).toEqual([]);
      } finally {
        finalize.resolve();
        await undo;
        stopWatch();
        stopRemoval();
      }
    },
    WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it.each([
    { token: "next-b", userId: "u2" },
    { token: "next-a", userId: IDENTITY.id },
  ])(
    "a newer credential $token overtakes a held undo observation without retiring A",
    async ({ token, userId }) => {
      const writer = createFileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory) => watch(directory, () => undefined),
      });
      stores.push(writer);
      await writer.signIn(
        { token: "undo-a", refreshToken: "undo-a-refresh" },
        IDENTITY,
      );
      await waitForCredentialReserve(credentialsPath());
      let notifyWatcher: () => void = () => {
        throw new Error("watcher was not installed");
      };
      const watcher = createFileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory, listener) => {
          notifyWatcher = () => listener("rename", basename(credentialsPath()));
          return watch(directory, () => undefined);
        },
      });
      stores.push(watcher);
      expect((await watcher.get())?.token).toBe("undo-a");

      const fixture = await registerAccountRetirement(watcher, null, undefined);
      const missingRead = Promise.withResolvers<void>();
      const continueRead = Promise.withResolvers<void>();
      const nextChange = Promise.withResolvers<TokenStoreChange>();
      const stopWatch = watcher.subscribe(nextChange.resolve);
      try {
        await expect(writer.deleteIfToken("undo-a")).resolves.toBe("deleted");
        diskWriteFault.afterReadError = async (file, error) => {
          if (file !== credentialsPath()) return;
          expect(error).toMatchObject({ code: "ENOENT" });
          diskWriteFault.afterReadError = null;
          missingRead.resolve();
          await continueRead.promise;
        };
        notifyWatcher();
        await missingRead.promise;
        await expect(
          writer.signIn(
            { token, refreshToken: "next-refresh" },
            { ...IDENTITY, id: userId },
          ),
        ).resolves.toBe("saved");

        continueRead.resolve();
        const observed = await nextChange.promise;
        await fixture.state.flush();
        const saved = await fixture.readAccount();
        expect(saved?.records[fixture.key]?.value).toEqual(fixture.picks);
        expect(observed).toMatchObject({ present: true, userId });
        expect((await watcher.get())?.token).toBe(token);
      } finally {
        diskWriteFault.afterReadError = null;
        continueRead.resolve();
        stopWatch();
        await fixture.dispose();
      }
    },
    WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it("an undo through auth IPC prevents late adoption of a pending credential", async () => {
    const store = makeStore();
    await store.signIn(
      { token: "undo-token", refreshToken: "undo-refresh" },
      IDENTITY,
    );
    const session = new DesktopAuthSession();
    const adopted = {
      status: "signed-in",
      token: "undo-token",
      profile: {
        userId: IDENTITY.id,
        userName: IDENTITY.name,
        email: IDENTITY.email,
      },
      credentialVersion: 0,
    } as const;
    const handlers = new Map<
      string,
      (event: unknown, ...args: unknown[]) => unknown
    >();
    const bridge = {
      authSession: session,
      authTokenStore: store,
      handleInvoke: (
        channel: string,
        handler: (event: unknown, ...args: unknown[]) => unknown,
      ): void => {
        handlers.set(channel, handler);
      },
      fanOut: () => undefined,
      disposeFns: new Array<() => void>(),
    };
    registerAuthTokenStoreIpc(bridge);
    const undo = handlers.get(RunnerHostInvoke.authTokenStoreDeleteIfToken);
    if (undo === undefined)
      throw new Error("Credential undo was not registered.");
    try {
      const lateSet = session.beginCredentialSet(adopted);
      expect(await undo(null, "undo-token")).toBe("deleted");
      expect(session.setVerified(adopted, lateSet)).toBe(false);
      expect(session.get()).toMatchObject({
        status: "signed-out",
        token: null,
        verified: false,
      });
      expect(session.getProjection().credentialEnd).toEqual({
        accountId: IDENTITY.id,
        token: "undo-token",
        committedToken: null,
        retired: false,
      });
    } finally {
      for (const dispose of bridge.disposeFns) dispose();
    }
  });

  it("completes an authorized undo retry after releasing pending ownership", async () => {
    const store = makeStoreWithoutWatchDelivery();
    await store.signIn(
      { token: "pending-undo", refreshToken: "pending-refresh" },
      IDENTITY,
    );
    await store.get();
    await waitForCredentialReserve(credentialsPath());
    const discards = vi.fn();
    store.onCredentialDiscarded(discards);
    const setTimer = globalThis.setTimeout;
    const timer = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((callback, delay, ...args) => {
        // Park only background quarantine recovery so the explicit retry owns
        // the delete. Lock polling and credential retry timers still run.
        return delay === 1_000
          ? setTimer(() => undefined, delay)
          : setTimer(callback, delay, ...args);
      });
    diskWriteFault.blockedWalPrefix = `${credentialsPath()}.meta.json.`;
    try {
      await expect(store.deleteIfToken("pending-undo")).rejects.toThrow();
      expect(existsSync(credentialsPath())).toBe(true);
      expect(discards).toHaveBeenCalledWith(
        expect.objectContaining({ token: "pending-undo" }),
      );
      expect(timer).toHaveBeenCalledWith(expect.any(Function), 1_000);
      diskWriteFault.blockedWalPrefix = null;
      await expect(store.deleteIfToken("pending-undo")).resolves.toBe(
        "deleted",
      );
      expect(existsSync(credentialsPath())).toBe(false);
    } finally {
      diskWriteFault.blockedWalPrefix = null;
      store.dispose();
      timer.mockRestore();
    }
  }, 60_000);

  it("startup drains a quarantined credential before any read is served", async () => {
    // A previous launch requested this pair's conditional delete but died
    // before it landed: the pair is durable and its digest is quarantined.
    const seed = makeStore();
    await seed.signIn({ token: "tok-zombie", refreshToken: "rt-z" }, IDENTITY);
    seed.dispose();
    writeFileSync(
      `${credentialsPath()}.quarantine.json`,
      JSON.stringify({
        tokenDigests: [
          createHash("sha256").update("tok-zombie", "utf8").digest("hex"),
        ],
      }),
    );
    // The "relaunch": a fresh store over the same files. Its first read
    // waits on the recovery gate, whose drain completes the delete — the
    // zombie is never served and does not survive the launch.
    const relaunched = makeStore();
    expect(await relaunched.get()).toBeNull();
    // BOTH files inside the wait: the drain removes the pair and clears its
    // sidecar as one recovery, and the sidecar is not guaranteed gone at the
    // instant the pair is. Asserting it outside passes on timing rather than
    // on the invariant.
    await vi.waitFor(() => {
      expect(existsSync(credentialsPath())).toBe(false);
      expect(existsSync(`${credentialsPath()}.quarantine.json`)).toBe(false);
    });
    expect(await relaunched.get()).toBeNull();
  });

  it.each(["in the app", "by the CLI while the app runs"] as const)(
    "publishes a live removal for an account signed out %s past an unwritable marker",
    async (where) => {
      const { createCredentialsMutationStore } =
        await import("@traycer/protocol/config/credentials-mutation");
      const path = credentialsPath();
      const cli = createCredentialsMutationStore({
        paths: {
          credentialsPath: path,
          metaPath: `${path}.meta.json`,
          lockPath: `${path}.lock`,
        },
        refresh: () => Promise.reject(new Error("sign-out does not refresh")),
        onDiskPressure: null,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 10,
        continuationRetryMs: 1_000,
      });
      const app = makeStore();
      await app.signIn(
        { token: "marker-tok", refreshToken: "marker-rt" },
        IDENTITY,
      );
      expect((await app.get())?.token).toBe("marker-tok");
      mkdirSync(credentialsSignOutGenerationPath(path));
      const removed = Promise.withResolvers<RemovedAccountCredentials>();
      const stop = app.onCredentialRemoved(removed.resolve);

      try {
        if (where === "in the app") {
          expect((await app.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
            "deleted",
          );
        } else {
          expect((await cli.signOut(null, undefined)).outcome).toBe("deleted");
        }
        expect(await removed.promise).toMatchObject({
          accountId: IDENTITY.id,
          legacyEmail: IDENTITY.email,
        });
      } finally {
        stop();
        cli.dispose();
      }
    },
    WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it("rotate with a matching expected token spends once and returns applied", async () => {
    const store = makeStore();
    await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);

    let refreshCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okRefresh("tok-1-r");
      }
      return status(500);
    });

    const result = await store.rotate({
      userId: IDENTITY.id,
      token: "tok-1",
    });
    expect(result.outcome).toBe("applied");
    expect(result.pair?.token).toBe("tok-1-r");
    expect(result.pair?.refreshToken).toBe("tok-1-r-refresh");
    expect(refreshCalls).toBe(1);
    expect((await store.get())?.token).toBe("tok-1-r");
  });

  it("rotate with a mismatched expected.token returns superseded without spending", async () => {
    const store = makeStore();
    await store.signIn(
      { token: "file-tok", refreshToken: "file-rt" },
      IDENTITY,
    );

    let refreshCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okRefresh("should-not-land");
      }
      return status(500);
    });

    const result = await store.rotate({
      userId: IDENTITY.id,
      token: "stale-expected",
    });
    expect(result.outcome).toBe("superseded");
    expect(result.pair?.token).toBe("file-tok");
    expect(refreshCalls).toBe(0);
  });

  it("rotate against an absent file returns deleted without spending", async () => {
    const store = makeStore();
    let refreshCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okRefresh("x");
      }
      return status(500);
    });

    const result = await store.rotate({
      userId: IDENTITY.id,
      token: "any",
    });
    expect(result.outcome).toBe("deleted");
    expect(result.pair).toBeNull();
    expect(refreshCalls).toBe(0);
  });

  it("rotate against a different user returns user-mismatch without spending", async () => {
    const store = makeStore();
    await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);

    let refreshCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okRefresh("x");
      }
      return status(500);
    });

    const result = await store.rotate({
      userId: "other-user",
      token: "tok-1",
    });
    expect(result.outcome).toBe("user-mismatch");
    expect(result.pair?.user.id).toBe(IDENTITY.id);
    expect(refreshCalls).toBe(0);
  });

  it("a 401 refresh rejection is credential-scoped and keeps the credentials file", async () => {
    const store = makeStore();
    await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);

    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        return status(401);
      }
      return status(500);
    });

    const result = await store.rotate({
      userId: IDENTITY.id,
      token: "tok-1",
    });
    // 401 is a verdict about the TOKEN, so it classifies credential-scoped -
    // which is exactly why the file survives it.
    expect(result.outcome).toBe("refresh-rejected-credential");
    expect(await store.get()).toEqual({
      token: "tok-1",
      refreshToken: "rt-1",
      savedAt: expect.any(String),
      user: { ...IDENTITY },
    });
    expect(existsSync(credentialsPath())).toBe(true);
  });

  it("retires an account only when the scoped sign-out still matches its sign-in", async () => {
    const store = makeStore();
    const previous = {
      token: "fixture-previous-bearer",
      refreshToken: "fixture-previous-refresh",
    };
    const replacement = {
      token: "fixture-replacement-bearer",
      refreshToken: "fixture-replacement-refresh",
    };
    await store.signIn(previous, IDENTITY);
    await store.signIn(replacement, IDENTITY);
    const removed = vi.fn();
    const stop = store.onCredentialRemoved(removed);
    try {
      const stale = await store.deleteIfAccount(IDENTITY.id, previous.token);
      expect(stale.kind).toBe("kept");
      expect(removed).not.toHaveBeenCalled();
      expect((await store.get())?.token === replacement.token).toBe(true);
      expect(existsSync(quarantinePath(credentialsPath()))).toBe(false);

      const current = await store.deleteIfAccount(
        IDENTITY.id,
        replacement.token,
      );
      expect(current.kind).toBe("deleted");
      expect(removed).toHaveBeenCalledTimes(1);
      expect(await store.get()).toBeNull();
    } finally {
      stop();
    }
  });

  it("keeps the winning sign-in when two confirmations cross", async () => {
    const { createCredentialsMutationStore } =
      await import("@traycer/protocol/config/credentials-mutation");
    const {
      personalTakeoverFor,
      confirmPersonalTakeover,
      signInPairFingerprint,
    } = await import("@traycer-clients/shared/auth/personal-takeover");
    const path = credentialsPath();
    const make = () =>
      createCredentialsMutationStore({
        paths: {
          credentialsPath: path,
          metaPath: path + ".meta.json",
          lockPath: path + ".lock",
        },
        refresh: async () => {
          throw new Error("unexpected refresh");
        },
        onDiskPressure: null,
        lockWaitMs: 1000,
        lockPollIntervalMs: 10,
        continuationRetryMs: 1000,
      });
    const a = make(),
      b = make();
    onTestFinished(() => {
      a.dispose();
      b.dispose();
    });
    const dir = pausedComputer();
    const first = await personalTakeoverFor(join(dir, "enrollment.json"));
    const second = await personalTakeoverFor(join(dir, "enrollment.json"));
    if (!first || !second) throw new Error("missing pause");
    const pair = () => ({
      user: IDENTITY,
      token: randomUUID(),
      refreshToken: randomUUID(),
      savedAt: new Date().toISOString(),
    });
    const one = pair(),
      two = pair();
    expect((await a.signIn(one, false, null)).outcome).toBe("applied");
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const read = a.withCommittedLogin;
    vi.spyOn(a, "withCommittedLogin").mockImplementation(async (...args) => {
      const result = await read(...args);
      entered.resolve();
      await release.promise;
      return result;
    });
    const finishing = confirmPersonalTakeover(
      first,
      randomUUID(),
      one.token,
      signInPairFingerprint(one),
      a,
      () => true,
    );
    try {
      await Promise.race([
        entered.promise,
        finishing.then(() => {
          throw new Error("missing committed read");
        }),
      ]);
      expect((await b.signIn(two, false, null)).outcome).toBe("applied");
      await confirmPersonalTakeover(
        second,
        randomUUID(),
        two.token,
        signInPairFingerprint(two),
        b,
        () => true,
      );
    } finally {
      release.resolve();
      await finishing;
    }
    expect(
      JSON.parse(readFileSync(join(dir, "host-takeover.json"), "utf8"))
        .attemptId,
    ).toBe(second.request.attemptId);
  });

  function pausedComputer() {
    const dir = join(homeDir, "identity");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "needs-reauth.json"),
      JSON.stringify({
        version: 1,
        reason: "refresh-rejected",
        since: "now",
        superseded: {
          hostId: randomUUID(),
          ownerId: IDENTITY.id,
          revision: "4",
        },
      }),
      { mode: 0o600 },
    );
    return dir;
  }

  it.each(["directory", "oversize"])(
    "refuses a %s at the personal pause path",
    async (kind) => {
      const { personalTakeoverFor } =
        await import("@traycer-clients/shared/auth/personal-takeover");
      const dir = pausedComputer();
      const path = join(dir, "needs-reauth.json");
      if (kind === "directory") {
        rmSync(path);
        mkdirSync(path);
      } else {
        writeFileSync(path, readFileSync(path, "utf8").padEnd(65537));
      }
      expect(
        await personalTakeoverFor(join(dir, "enrollment.json")),
      ).toBeNull();
    },
  );

  it.skipIf(process.platform === "win32").each(["link", "pipe", "shared"])(
    "refuses a personal pause with a %s entry",
    async (kind) => {
      const { personalTakeoverFor } =
        await import("@traycer-clients/shared/auth/personal-takeover");
      const dir = pausedComputer();
      const path = join(dir, "needs-reauth.json");
      if (kind === "shared") chmodSync(path, 0o644);
      else {
        renameSync(path, path + ".original");
        if (kind === "link") symlinkSync(path + ".original", path);
        else execFileSync("mkfifo", [path]);
      }
      expect(
        await personalTakeoverFor(join(dir, "enrollment.json")),
      ).toBeNull();
    },
  );

  it("refuses an identical pause installed after the client opened the original", async () => {
    const { personalTakeoverFor } =
      await import("@traycer-clients/shared/auth/personal-takeover");
    const dir = pausedComputer();
    const path = join(dir, "needs-reauth.json");
    const replacement = path + ".next";
    writeFileSync(replacement, readFileSync(path), { mode: 0o600 });
    diskWriteFault.afterOpen = (opened) => {
      if (opened === path) renameSync(replacement, path);
    };
    try {
      expect(
        await personalTakeoverFor(join(dir, "enrollment.json")),
      ).toBeNull();
      expect(existsSync(replacement)).toBe(false);
    } finally {
      diskWriteFault.afterOpen = null;
    }
  });

  it.each([
    { scope: { kind: "replaced", revision: null }, allowed: true },
    { scope: { kind: "replaced" }, allowed: false },
    { scope: { revision: null }, allowed: false },
    { scope: { kind: "damaged", revision: null }, allowed: false },
  ])(
    "checks the explicit unknown registration marker $scope",
    async ({ scope, allowed }) => {
      const { personalTakeoverFor } =
        await import("@traycer-clients/shared/auth/personal-takeover");
      const dir = pausedComputer();
      const marker = join(dir, "needs-reauth.json");
      const hostId = randomUUID();
      writeFileSync(
        marker,
        JSON.stringify({
          version: 1,
          reason: "refresh-rejected",
          since: "now",
          superseded: { hostId, ownerId: IDENTITY.id, ...scope },
        }),
      );
      const approval = await personalTakeoverFor(join(dir, "enrollment.json"));
      if (allowed) expect(approval?.request.hostId).toBe(hostId);
      else expect(approval).toBeNull();
    },
  );

  it.each([
    "renderer replaced",
    "ordinary restore",
    "other refresh token",
    "sibling accepted first",
    "lost during verification",
    "cancelled after delivery",
    "sibling verified during origin verification",
    "undo before verification",
    "undo after acceptance",
  ] as const)("scopes interactive approval when %s", async (mode) => {
    const { EventEmitter } = await import("node:events");
    const { DeviceFlowController } = await import("../device-flow-controller");
    const { registerDeviceFlowIpc } = await import("../../ipc/device-flow-ipc");
    const { registerAuthSessionIpc: registerSameMain } =
      await import("../../ipc/auth-session-ipc");
    const dir = pausedComputer();
    const session = new DesktopAuthSession();
    const store = await recoveredStore();
    const owner = Object.assign(new EventEmitter(), {
      id: 1,
      isDestroyed: () => false,
    });
    const sibling = Object.assign(new EventEmitter(), {
      id: 2,
      isDestroyed: () => false,
    });
    const key = createSigningKey("device-approval", "bearer");
    const token = key.sign(userBearerClaims(IDENTITY.id, Date.now() + 60_000));
    const tokens = { token, refreshToken: "approval-refresh" };
    const snapshot = {
      status: "signed-in",
      token,
      profile: {
        userId: IDENTITY.id,
        userName: IDENTITY.name,
        email: IDENTITY.email,
      },
      credentialVersion: 0,
    } as const;
    const origin = Promise.withResolvers<void>(),
      resume = Promise.withResolvers<void>();
    restoreFetch();
    restoreFetch = installFetch(async () => {
      origin.resolve();
      await resume.promise;
      return jwksResponse([key.publicJwk]);
    });
    const handlers = new Map<
      string,
      (event: { sender: typeof owner }, ...args: unknown[]) => unknown
    >();
    const disposeFns: Array<() => void> = [];
    const bridge = {
      options: {
        authnBaseUrl: AUTHN_BASE_URL,
        host: { identityEnrollmentFile: join(dir, "enrollment.json") },
      },
      authSession: session,
      authTokenStore: store,
      disposeFns,
      handleInvoke: (
        channel: string,
        handler: (
          event: { sender: typeof owner },
          ...args: unknown[]
        ) => unknown,
      ) => {
        handlers.set(channel, handler);
      },
      resolveSenderWindowId: () => "origin",
      fanOut: () => {},
      safeSendToWindow: () => true,
    };
    registerDeviceFlowIpc(bridge);
    registerSameMain(bridge, () => {});
    let attemptId = "";
    let nextPair = tokens;
    let recoveryAttempt: string | undefined;
    let intentId = randomUUID();
    const start = vi
      .spyOn(DeviceFlowController.prototype, "start")
      .mockImplementation(async (handlers) => {
        if (!handlers.attemptId || !handlers.onApproval)
          throw new Error("missing scoped approval");
        attemptId = handlers.attemptId;
        recoveryAttempt = handlers.takeover?.attemptId;
        handlers.onApproval(nextPair.token, intentId, nextPair.refreshToken);
        handlers.onResult(attemptId, { kind: "authorized", ...nextPair });
        return {
          ok: true,
          attemptId,
          authorization: {
            userCode: "example",
            verificationUri: "https://example.invalid",
            verificationUriComplete: "https://example.invalid",
            expiresInSeconds: 60,
            intervalSeconds: 5,
          },
        };
      });
    onTestFinished(() => {
      resume.resolve();
      start.mockRestore();
      for (const dispose of disposeFns) dispose();
    });
    const invoke = (
      sender: typeof owner,
      channel: string,
      ...args: unknown[]
    ) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error("missing channel " + channel);
      return handler({ sender }, ...args);
    };
    await invoke(owner, RunnerHostInvoke.deviceFlowStart);
    expect(await store.signIn(tokens, IDENTITY)).toBe("saved");
    const confirmed = () => existsSync(join(dir, "host-takeover.json"));
    const verify = (sender: typeof owner) =>
      invoke(sender, RunnerHostInvoke.authSessionSet, snapshot);
    if (mode === "renderer replaced") {
      owner.emit("render-process-gone");
      owner.emit("did-navigate");
    }
    if (mode === "cancelled after delivery")
      await invoke(owner, RunnerHostInvoke.deviceFlowCancel, attemptId);
    if (mode === "sibling accepted first") {
      resume.resolve();
      expect(await verify(sibling)).toMatchObject({ outcome: "accepted" });
      expect(confirmed()).toBe(false);
    }
    const { log } = await import("../../app/logger");
    vi.mocked(log.warn).mockClear();
    const published = Promise.withResolvers<void>();
    const confirm = store.confirmTakeover.bind(store);
    vi.spyOn(store, "confirmTakeover").mockImplementation(async (...args) => {
      try {
        await confirm(...args);
      } finally {
        published.resolve();
      }
    });
    if (mode === "other refresh token") {
      await store.signIn({ ...tokens, refreshToken: "different" }, IDENTITY);
    }
    if (mode !== "ordinary restore" && mode !== "undo after acceptance")
      await invoke(owner, RunnerHostInvoke.deviceFlowAccepted, attemptId);
    const finish = verify(owner);
    await origin.promise;
    const saveAndCancelSibling = async () => {
      const attemptA = attemptId;
      nextPair = { token: randomUUID(), refreshToken: randomUUID() };
      await invoke(sibling, RunnerHostInvoke.deviceFlowStart);
      expect(await store.signIn(nextPair, IDENTITY)).toBe("saved");
      if (mode === "undo after acceptance") {
        await invoke(owner, RunnerHostInvoke.deviceFlowAccepted, attemptA);
        await published.promise;
      }
      await invoke(sibling, RunnerHostInvoke.deviceFlowCancel, attemptId);
      expect(
        await store.cancelPendingSignIn(IDENTITY.id, nextPair.token),
      ).toMatchObject({ kind: "kept", credentials: tokens });
    };
    if (mode === "undo before verification") await saveAndCancelSibling();
    if (mode === "lost during verification") owner.emit("did-navigate");
    if (mode === "sibling verified during origin verification") {
      const generation = session.beginCredentialSet(snapshot);
      expect(session.setVerified(snapshot, generation)).toBe(true);
    }
    resume.resolve();
    await finish;
    if (mode === "undo after acceptance") await saveAndCancelSibling();
    if (mode.startsWith("undo ")) {
      await published.promise;
      expect(session.get()).toMatchObject({ verified: true, token });
      expect(confirmed()).toBe(false);
      expect(log.warn).toHaveBeenCalledWith(
        "[file-token-store] personal host recovery confirmation was not saved",
      );
      nextPair = {
        token: key.sign(userBearerClaims(IDENTITY.id, Date.now() + 120_000)),
        refreshToken: randomUUID(),
      };
      intentId = randomUUID();
      await invoke(owner, RunnerHostInvoke.deviceFlowStart);
      expect(await store.signIn(nextPair, IDENTITY)).toBe("saved");
      expect(
        await invoke(owner, RunnerHostInvoke.authSessionSet, {
          ...snapshot,
          token: nextPair.token,
        }),
      ).toMatchObject({ outcome: "accepted" });
      await invoke(owner, RunnerHostInvoke.deviceFlowAccepted, attemptId);
      expect(recoveryAttempt).toBeDefined();
      expect(
        JSON.parse(readFileSync(join(dir, "host-takeover.json"), "utf8")),
      ).toMatchObject({ attemptId: recoveryAttempt, intentId });
      return;
    }
    if (mode.startsWith("sibling") || mode === "other refresh token")
      await published.promise;
    else expect(store.confirmTakeover).not.toHaveBeenCalled();
    expect(confirmed()).toBe(mode.startsWith("sibling"));
  });
  it.each([
    "accepted",
    "cancelled",
    "failed finalize",
    "different pause",
  ] as const)(
    "confirms only this window's applied sign-in after acceptance (%s)",
    async (mode) => {
      const store = await recoveredStore();
      const { personalTakeoverFor } =
        await import("@traycer-clients/shared/auth/personal-takeover");
      const { signInPairFingerprint } =
        await import("@traycer-clients/shared/auth/personal-takeover");
      const dir = join(homeDir, "identity");
      mkdirSync(dir, { recursive: true });
      const marker = join(dir, "needs-reauth.json");
      const confirmation = join(dir, "host-takeover.json");
      const hostId = randomUUID();
      const record = {
        version: 1,
        reason: "refresh-rejected",
        since: "now",
        superseded: { hostId, ownerId: IDENTITY.id, revision: "4" },
      };
      writeFileSync(marker, JSON.stringify(record), { mode: 0o600 });
      writeFileSync(
        join(dir, "enrollment.json"),
        JSON.stringify({ hostId, ownerKind: "user" }),
      );
      const scope = await personalTakeoverFor(join(dir, "enrollment.json"));
      if (!scope) throw new Error("Missing scoped sign-in");
      const intentId = randomUUID();
      const token = unsignedJwt({ jti: intentId, familyId: "family" });
      const tokens = { token, refreshToken: "poll-refresh" };
      if (mode === "failed finalize") {
        const path = credentialsPath();
        diskWriteFault.beforeRename = (target) => {
          if (target === path + ".meta.json" && existsSync(path))
            throw Object.assign(new Error("meta rename failed"), {
              code: "EACCES",
            });
        };
        try {
          await expect(store.signIn(tokens, IDENTITY)).rejects.toThrow();
        } finally {
          diskWriteFault.beforeRename = null;
        }
      } else expect(await store.signIn(tokens, IDENTITY)).toBe("saved");
      const observer = await recoveredStore();
      expect((await observer.get())?.token === token).toBe(true);
      expect(existsSync(confirmation)).toBe(false);
      if (mode === "cancelled")
        await store.cancelPendingSignIn(IDENTITY.id, token);
      if (mode === "different pause")
        writeFileSync(marker, JSON.stringify({ ...record, since: "later" }));
      await store.acceptVerifiedSignIn(token, () => 1);
      await store.confirmTakeover(
        { scope, intentId, pair: signInPairFingerprint(tokens) },
        token,
        () => true,
      );
      if (mode !== "accepted") {
        expect(existsSync(confirmation)).toBe(false);
        return;
      }
      const raw = readFileSync(confirmation, "utf8");
      expect(JSON.parse(raw)).toMatchObject({
        attemptId: scope.request.attemptId,
        intentId,
        pause: scope.pause,
        login: createHash("sha256").update(token).digest("hex"),
      });
      expect(raw.includes(token) || raw.includes(tokens.refreshToken)).toBe(
        false,
      );
    },
  );

  it("keeps sign-out retryable when cancellation can restore a refreshed pair", async () => {
    const store = makeStore();
    const otherWriter = makeStore();
    const familyId = "captured-family";
    const original = unsignedJwt({ familyId, iat: 1 });
    const refreshed = unsignedJwt({ familyId, iat: 2 });
    const replacement = unsignedJwt({ familyId: "replacement-family" });
    const replacementUser = { ...IDENTITY, id: "replacement-account" };
    await store.signIn(
      { token: original, refreshToken: "prior-refresh" },
      IDENTITY,
    );
    await store.acceptVerifiedSignIn(original, () => 1);
    restoreFetch();
    restoreFetch = installFetch((input) =>
      input === REFRESH_URL ? okRefresh(refreshed) : status(500),
    );
    const rotation = await otherWriter.rotate({
      userId: IDENTITY.id,
      token: original,
    });
    expect(rotation.pair?.token === refreshed).toBe(true);
    await store.signIn(
      { token: replacement, refreshToken: "pending-refresh" },
      replacementUser,
    );

    const stale = await store.deleteIfAccount(IDENTITY.id, original);
    expect(stale).toMatchObject({ kind: "kept", blockedByPendingSignIn: true });
    expect((await store.get())?.token === replacement).toBe(true);

    await store.cancelPendingSignIn(replacementUser.id, replacement);
    expect((await store.get())?.token === refreshed).toBe(true);
  });

  it("delete removes only the matching credentials without quarantining a bearer", async () => {
    const store = makeStore();
    await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);

    await expect(store.delete("tok-departed")).resolves.toBe("kept");
    expect(await store.get()).toMatchObject({ token: "tok-1" });
    expect(existsSync(quarantinePath(credentialsPath()))).toBe(false);

    await store.delete("tok-1");
    expect(await store.get()).toBeNull();
    expect(existsSync(credentialsPath())).toBe(false);
    expect(existsSync(quarantinePath(credentialsPath()))).toBe(false);
  });

  it("delete rejects when the file cannot be removed", async () => {
    // Freeze the credentials parent so the WAL prepare/apply cannot land a
    // sign-out delete. FileTokenStore must surface the failure (throw) rather
    // than claim signed-out.
    const isWindows = process.platform === "win32";
    const isRoot =
      typeof process.getuid === "function" && process.getuid() === 0;
    if (isWindows || isRoot) {
      // chmod bits are ignored on Windows / as root — skip the negative path.
      return;
    }

    const store = makeStore();
    await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);
    const parent = dirname(credentialsPath());
    chmodSync(parent, 0o500);
    try {
      // Freezing the parent blocks lock acquisition / WAL writes. The surface
      // contract is "delete rejects" (so AuthService stays signed in) — the
      // failure may surface as a typed non-deleted outcome or as an EACCES
      // throw from the lock/WAL path; either way the file must remain.
      await expect(store.delete(undefined)).rejects.toThrow();
      expect(existsSync(credentialsPath())).toBe(true);
    } finally {
      chmodSync(parent, 0o700);
    }
  });

  it("two store instances racing rotate: exactly one spends, the other is superseded", async () => {
    const a = makeStore();
    const b = makeStore();
    await a.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);

    let refreshCalls = 0;
    restoreFetch();
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        refreshCalls += 1;
        return okRefresh(`rotated-${refreshCalls}`);
      }
      return status(500);
    });

    const [ra, rb] = await Promise.all([
      a.rotate({ userId: IDENTITY.id, token: "tok-1" }),
      b.rotate({ userId: IDENTITY.id, token: "tok-1" }),
    ]);

    expect(refreshCalls).toBe(1);
    const outcomes = [ra.outcome, rb.outcome].slice().sort();
    expect(outcomes).toEqual(["applied", "superseded"]);
    // Both callers end up looking at a live pair (the winner's write).
    const live = await a.get();
    expect(live?.token.startsWith("rotated-")).toBe(true);
    expect((await b.get())?.token).toBe(live?.token);
  });

  /**
   * The watcher emits for self-writes too. A second listener confirms the
   * post-unsubscribe write went through delivery, debounce, read and fan-out.
   * Sleeping past the debounce cannot prove this because `fs.watch` delivery
   * has no upper bound.
   */
  it(
    "unsubscribing stops delivery while the watcher keeps notifying others",
    async () => {
      const store = makeStore();

      let firstCount = 0;
      const unsubscribeFirst = store.subscribe(() => {
        firstCount += 1;
      });

      // Establish that the registration is genuinely live, rather than
      // inferring it from the absence of a call.
      await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);
      await vi.waitFor(
        () => {
          expect(firstCount).toBeGreaterThanOrEqual(1);
        },
        { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
      );

      unsubscribeFirst();
      const countAtUnsubscribe = firstCount;

      // The second mutation is a delete, not another rotate: its
      // `present: false` payload cannot be satisfied by a notification the
      // first (still in-flight) signIn write already queued, which the probe
      // subscribing after unsubscribeFirst could otherwise observe and
      // mistake for acknowledgement of this mutation.
      const probeChanges: TokenStoreChange[] = [];
      const unsubscribeProbe = store.subscribe((change) => {
        probeChanges.push(change);
      });

      await store.delete(undefined);
      await vi.waitFor(
        () => {
          expect(probeChanges.some((c) => c.present === false)).toBe(true);
        },
        { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
      );

      // The probe proves an event completed the full path after the first
      // listener unsubscribed, so an unchanged count is a real guarantee.
      expect(firstCount).toBe(countAtUnsubscribe);
      unsubscribeProbe();
    },
    2 * WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
  );

  it("signIn on a second instance supersedes a prior sign-out tombstone", async ({
    signal,
  }) => {
    const a = makeStoreWithoutWatchDelivery();
    const path = credentialsPath();
    expect(await a.get()).toBeNull();
    await waitForCredentialReserve(path);
    signal.throwIfAborted();
    await a.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);
    await a.delete("tok-1");
    expect(await a.get()).toBeNull();

    // A timed-out fixture must never construct a store in the next test's home.
    signal.throwIfAborted();
    const b = makeStoreWithoutWatchDelivery();
    expect(await b.get()).toBeNull();
    signal.throwIfAborted();
    await b.signIn({ token: "tok-2", refreshToken: "rt-2" }, IDENTITY);
    expect((await b.get())?.token).toBe("tok-2");
  }, 60_000);

  it("get awaits recovery: mid-sign-out pending does not ghost-sign-in", async () => {
    // Crash mid-sign-out: F is still present + sidecar pending signOut.
    // Without gating get() on the recovery gate, cold-start rehydration would
    // see F and project a signed-in session that recovery is about to delete.
    const path = credentialsPath();
    const metaPath = `${path}.meta.json`;
    const parent = dirname(path);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(parent, { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        token: "ghost-token",
        refreshToken: "ghost-refresh",
        authnBaseUrl: AUTHN_BASE_URL,
        savedAt: "2026-01-01T00:00:00.000Z",
        user: { ...IDENTITY },
      }),
      { mode: 0o600 },
    );
    writeFileSync(
      metaPath,
      JSON.stringify({
        epoch: 0,
        lastMutation: null,
        mtimeFloorMs: 0,
        pending: {
          op: "signOut",
          nextEpoch: 1,
          targetDigest: null,
          floorCandidate: 0,
        },
      }),
      { mode: 0o600 },
    );
    expect(existsSync(path)).toBe(true);

    const store = makeStore();
    // get() must await the recovery gate, which completes the pending delete.
    expect(await store.get()).toBeNull();
    expect(existsSync(path)).toBe(false);
  });

  describe("owned watcher (§4)", () => {
    const EXTERNAL: StoredCredentials = {
      token: "ext-token",
      refreshToken: "ext-refresh",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: { ...IDENTITY },
    };

    it(
      "external write fires subscribe with present:true, userId, higher revision",
      async () => {
        const store = makeStore();
        const changes: TokenStoreChange[] = [];
        const dispose = store.subscribe((change) => {
          changes.push(change);
        });

        await writeCredentialsFile(credentialsPath(), EXTERNAL, 0);

        await vi.waitFor(
          () => {
            expect(changes.length).toBeGreaterThanOrEqual(1);
          },
          { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
        );
        const last = changes[changes.length - 1];
        expect(last).toEqual({
          present: true,
          userId: IDENTITY.id,
          revision: expect.any(Number),
        });
        expect(last.revision).toBeGreaterThanOrEqual(1);
        dispose();
      },
      WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
    );

    it(
      "recovers the watch after a failed install and emits a catch-up change",
      async () => {
        // Plant a FILE where the credentials DIRECTORY must go: the
        // constructor's watcher install fails (mkdir ENOTDIR) and schedules
        // the backoff reinstall instead of leaving the store blind forever.
        const credsDir = dirname(credentialsPath());
        mkdirSync(dirname(credsDir), { recursive: true, mode: 0o700 });
        writeFileSync(credsDir, "not a directory", { mode: 0o600 });
        const store = makeStore();
        const changes: TokenStoreChange[] = [];
        const dispose = store.subscribe((change) => {
          changes.push(change);
        });

        // Unblock and land a write BEFORE the reinstall fires - the catch-up
        // emit after the reinstall must surface it even though the watch was
        // down when it happened.
        rmSync(credsDir);
        await writeCredentialsFile(credentialsPath(), EXTERNAL, 0);

        await vi.waitFor(
          () => {
            expect(changes.some((change) => change.present)).toBe(true);
          },
          { timeout: WATCHER_DELIVERY_TIMEOUT_MS + 2_000 },
        );
        dispose();
      },
      WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS + 3_000,
    );

    it(
      "external delete fires present:false",
      async () => {
        const store = makeStore();
        await store.signIn({ token: "tok-1", refreshToken: "rt-1" }, IDENTITY);
        // Drain the self-write emit from signIn before asserting on the delete.
        await vi.waitFor(
          async () => {
            expect(await store.get()).not.toBeNull();
          },
          { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
        );

        const changes: TokenStoreChange[] = [];
        const dispose = store.subscribe((change) => {
          changes.push(change);
        });

        await deleteCredentialsFile(credentialsPath());

        await vi.waitFor(
          () => {
            expect(changes.some((c) => c.present === false)).toBe(true);
          },
          { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
        );
        const lastDelete = changes.filter((c) => c.present === false).at(-1);
        expect(lastDelete).toEqual({
          present: false,
          userId: null,
          revision: expect.any(Number),
        });
        dispose();
      },
      2 * WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
    );

    it(
      "applies a live CLI sign-out despite malformed retirement leftovers and a transient WAL read fault",
      async () => {
        const writer = createFileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory) => watch(directory, () => undefined),
        });
        stores.push(writer);
        const token = "cli-logout-token";
        await writer.signIn(
          { token, refreshToken: "cli-logout-refresh" },
          IDENTITY,
        );

        const path = credentialsPath();
        await waitForCredentialReserve(path);
        const metaPath = `${path}.meta.json`;
        const retirementPath = `${path}.retirements.json`;
        const retirementContents = "{";
        const stagePath = `${metaPath}.retirement-${randomUUID()}`;
        const stageContents = "orphaned retirement stage";
        writeFileSync(retirementPath, retirementContents, { mode: 0o600 });
        writeFileSync(stagePath, stageContents, { mode: 0o600 });

        let deliver: () => void = () => {
          throw new Error("watcher was not installed");
        };
        const store = createFileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory, listener) => {
            deliver = () => listener("rename", basename(path));
            return watch(directory, () => undefined);
          },
        });
        stores.push(store);
        expect((await store.get())?.token).toBe(token);
        const fixture = await registerAccountRetirement(
          store,
          token,
          undefined,
        );
        try {
          expect(
            (await fixture.readAccount())?.records[fixture.key]?.value,
          ).toEqual(fixture.picks);
          const changes: TokenStoreChange[] = [];
          const change = Promise.withResolvers<TokenStoreChange>();
          const removal = Promise.withResolvers<RemovedAccountCredentials>();
          const stop = store.subscribe((next) => {
            changes.push(next);
            if (!next.present) change.resolve(next);
          });
          const stopRemoval = store.onCredentialRemoved(removal.resolve);
          const cli = (
            await import("@traycer/protocol/config/credentials-mutation")
          ).createCredentialsMutationStore({
            paths: {
              credentialsPath: path,
              metaPath,
              lockPath: `${path}.lock`,
            },
            refresh: () =>
              Promise.reject(new Error("sign-out does not refresh")),
            onDiskPressure: null,
            lockWaitMs: 1_000,
            lockPollIntervalMs: 10,
            continuationRetryMs: 1_000,
          });
          let restoreTimer: () => void = () => undefined;
          try {
            expect((await cli.signOut(null, undefined)).outcome).toBe(
              "deleted",
            );
            expect(existsSync(path)).toBe(false);
            vi.useFakeTimers({
              toFake: ["Date", "setTimeout", "clearTimeout"],
            });
            const retries = trackCredentialWatchRetries();
            restoreTimer = retries.dispose;
            let sawAbsence = false;
            let walReadsAfterAbsence = 0;
            diskWriteFault.afterReadError = (file, error) => {
              if (file === path) {
                expect(error).toMatchObject({ code: "ENOENT" });
                sawAbsence = true;
              }
              return Promise.resolve();
            };
            diskWriteFault.beforeRead = (file) => {
              if (file !== metaPath || !sawAbsence) return;
              sawAbsence = false;
              walReadsAfterAbsence += 1;
              if (walReadsAfterAbsence === 1) {
                throw Object.assign(new Error("WAL read failure"), {
                  code: "EIO",
                });
              }
            };
            deliver();
            await vi.advanceTimersByTimeAsync(50);
            expect(await retries.next()).toBe(1_000);
            expect(walReadsAfterAbsence).toBe(1);
            expect(changes).toEqual([]);
            expect(fixture.session.get()).toMatchObject({
              status: "signed-in",
              token,
            });

            await advanceCredentialWatchRetry(1_000);
            expect(await change.promise).toMatchObject({ present: false });
            expect(walReadsAfterAbsence).toBe(2);
            await fixture.state.flush();
            await expect(removal.promise).resolves.toMatchObject({
              accountId: IDENTITY.id,
              token,
              legacyEmail: IDENTITY.email,
            });
            expect(changes).toEqual([
              { present: false, userId: null, revision: expect.any(Number) },
            ]);
          } finally {
            diskWriteFault.beforeRead = null;
            diskWriteFault.afterReadError = null;
            restoreTimer();
            vi.useRealTimers();
            stop();
            stopRemoval();
            cli.dispose();
          }
          expect(fixture.session.get().status).toBe("signed-out");
          expect(
            (await fixture.readAccount())?.records[fixture.key]?.value,
          ).toBeNull();
          expect(readFileSync(retirementPath, "utf8")).toBe(retirementContents);
          expect(readFileSync(stagePath, "utf8")).toBe(stageContents);
        } finally {
          await fixture.dispose();
        }
      },
      WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
    );

    it(
      "debounce coalesces a burst of external writes into one emit",
      async () => {
        // Deliver events manually and fake setTimeout and clearTimeout so
        // slow I/O cannot split the burst. File timestamps stay real.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const watchListeners: Array<
          (event: string, filename: string | Buffer | null) => void
        > = [];
        const store = createFileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (dir, listener) => {
            watchListeners.push(listener);
            return watch(dir, () => undefined);
          },
        });
        stores.push(store);
        expect(watchListeners).toHaveLength(1);
        const [deliverWatchEvent] = watchListeners;
        const changes: TokenStoreChange[] = [];
        const dispose = store.subscribe((change) => {
          changes.push(change);
        });

        for (const token of ["burst-1", "burst-2", "burst-3"]) {
          await writeCredentialsFile(
            credentialsPath(),
            { ...EXTERNAL, token },
            0,
          );
          deliverWatchEvent("rename", basename(credentialsPath()));
        }
        expect(changes).toHaveLength(0);

        // Well past one debounce window: the coalesced emit's read is real I/O,
        // so wait for it rather than for the clock.
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.waitFor(
          () => {
            expect(changes.length).toBeGreaterThanOrEqual(1);
          },
          { timeout: WATCHER_DELIVERY_TIMEOUT_MS },
        );
        expect(changes).toEqual([
          { present: true, userId: IDENTITY.id, revision: 1 },
        ]);
        dispose();
      },
      WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
    );

    async function signOutFromCli(path: string): Promise<void> {
      const { createCredentialsMutationStore } =
        await import("@traycer/protocol/config/credentials-mutation");
      const cli = createCredentialsMutationStore({
        paths: {
          credentialsPath: path,
          metaPath: `${path}.meta.json`,
          lockPath: `${path}.lock`,
        },
        refresh: () => Promise.reject(new Error("sign-out does not refresh")),
        onDiskPressure: null,
        lockWaitMs: 1_000,
        lockPollIntervalMs: 10,
        continuationRetryMs: 1_000,
      });
      try {
        expect((await cli.signOut(null, undefined)).outcome).toBe("deleted");
      } finally {
        cli.dispose();
      }
    }

    async function openSilentWatchStore(initialToken: string | null) {
      const path = credentialsPath();
      if (initialToken !== null) {
        const writer = makeStoreWithoutWatchDelivery();
        await writer.signIn(
          { token: initialToken, refreshToken: `${initialToken}-refresh` },
          IDENTITY,
        );
        await waitForCredentialReserve(path);
        writer.dispose();
      }

      vi.useFakeTimers({
        toFake: ["setInterval", "clearInterval"],
      });
      const store = makeStoreWithoutWatchDelivery();
      const changes: TokenStoreChange[] = [];
      const removals: RemovedAccountCredentials[] = [];
      const stopChange = store.subscribe((change) => {
        changes.push(change);
      });
      const stopRemoval = store.onCredentialRemoved((removed) => {
        removals.push(removed);
      });
      onTestFinished(() => {
        stopChange();
        stopRemoval();
        store.dispose();
        vi.useRealTimers();
      });
      if (initialToken === null) {
        expect(await store.get()).toBeNull();
      } else {
        expect((await store.get())?.token).toBe(initialToken);
      }
      const tick = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        await store.getSettledSignIn();
        return store.get();
      };
      if (initialToken === null) {
        expect(await tick(15_000)).toBeNull();
        expect(changes).toEqual([
          { present: false, userId: null, revision: 1 },
        ]);
      } else {
        expect((await tick(15_000))?.token).toBe(initialToken);
        expect(changes).toEqual([
          { present: true, userId: IDENTITY.id, revision: 1 },
        ]);
      }
      changes.length = 0;
      return { store, path, changes, removals, tick };
    }

    it("publishes removal and present:false on the slow re-read when the watcher misses an outside sign-out", async () => {
      const token = "missed-signout-token";
      const { path, changes, removals, tick } =
        await openSilentWatchStore(token);
      await signOutFromCli(path);

      expect(await tick(14_900)).toBeNull();
      expect(changes).toEqual([]);
      expect(removals).toEqual([]);

      expect(await tick(200)).toBeNull();
      expect(changes).toEqual([{ present: false, userId: null, revision: 2 }]);
      expect(removals).toEqual([
        {
          accountId: IDENTITY.id,
          token,
          legacyEmail: IDENTITY.email,
        },
      ]);
    });

    it("notifies nobody on the slow re-read when credentials on disk have not changed", async () => {
      const token = "steady-token";
      const { changes, removals, tick } = await openSilentWatchStore(token);

      expect((await tick(15_000))?.token).toBe(token);
      expect(changes).toEqual([]);
      expect((await tick(15_000))?.token).toBe(token);
      expect(changes).toEqual([]);
      expect(removals).toEqual([]);
    });

    it("announces an outside token rotation on the slow re-read when the watcher misses the write", async () => {
      const { path, changes, removals, tick } =
        await openSilentWatchStore("before-rotate");
      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "after-rotate" },
        0,
      );

      expect((await tick(15_000))?.token).toBe("after-rotate");
      expect(changes).toEqual([
        { present: true, userId: IDENTITY.id, revision: 2 },
      ]);
      expect(removals).toEqual([]);

      expect((await tick(15_000))?.token).toBe("after-rotate");
      expect(changes).toHaveLength(1);

      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "second-rotate" },
        0,
      );
      expect((await tick(15_000))?.token).toBe("second-rotate");
      expect(changes).toEqual([
        { present: true, userId: IDENTITY.id, revision: 2 },
        { present: true, userId: IDENTITY.id, revision: 3 },
      ]);
    });

    it.each(["signIn", "rotate"] as const)(
      "announces an in-app %s once on the slow re-read when its watch event is lost",
      async (mutation) => {
        const { store, changes, removals, tick } =
          await openSilentWatchStore("before-in-app");
        if (mutation === "signIn") {
          await expect(
            store.signIn(
              { token: "in-app-next", refreshToken: "in-app-next-refresh" },
              IDENTITY,
            ),
          ).resolves.toBe("saved");
        } else {
          restoreFetch();
          restoreFetch = installFetch((input) =>
            String(input) === REFRESH_URL
              ? okRefresh("in-app-next")
              : status(500),
          );
          await expect(
            store.rotate({ userId: IDENTITY.id, token: "before-in-app" }),
          ).resolves.toMatchObject({ outcome: "applied" });
        }
        expect(changes).toEqual([]);

        expect((await tick(15_000))?.token).toBe("in-app-next");
        expect(changes).toEqual([
          { present: true, userId: IDENTITY.id, revision: 2 },
        ]);
        expect(removals).toEqual([]);

        expect((await tick(15_000))?.token).toBe("in-app-next");
        expect(changes).toHaveLength(1);
      },
    );

    it("announces an outside rotation on the slow re-read even after get() already read it", async () => {
      const { store, path, changes, removals, tick } =
        await openSilentWatchStore("before-get-race");
      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "seen-by-get" },
        0,
      );
      expect((await store.get())?.token).toBe("seen-by-get");
      expect(changes).toEqual([]);

      expect((await tick(15_000))?.token).toBe("seen-by-get");
      expect(changes).toEqual([
        { present: true, userId: IDENTITY.id, revision: 2 },
      ]);
      expect(removals).toEqual([]);
    });

    it("announces present:false once without a second removal when an in-app sign-out loses its watch event", async () => {
      const token = "in-app-signout";
      const { store, changes, removals, tick } =
        await openSilentWatchStore(token);
      await store.delete(undefined);
      expect(changes).toEqual([]);
      expect(removals).toEqual([
        {
          accountId: IDENTITY.id,
          token,
          legacyEmail: IDENTITY.email,
        },
      ]);

      expect(await tick(15_000)).toBeNull();
      expect(changes).toEqual([{ present: false, userId: null, revision: 2 }]);
      expect(removals).toHaveLength(1);

      expect(await tick(15_000)).toBeNull();
      expect(changes).toHaveLength(1);
      expect(removals).toHaveLength(1);
    });

    it("publishes removal once when an in-app sign-in and CLI sign-out both lose events after an empty tick", async () => {
      const { store, path, changes, removals, tick } =
        await openSilentWatchStore(null);
      await expect(
        store.signIn(
          { token: "ephemeral-token", refreshToken: "ephemeral-refresh" },
          IDENTITY,
        ),
      ).resolves.toBe("saved");
      await signOutFromCli(path);

      expect(await tick(15_000)).toBeNull();
      expect(changes).toEqual([{ present: false, userId: null, revision: 2 }]);
      expect(removals).toEqual([
        {
          accountId: IDENTITY.id,
          token: "ephemeral-token",
          legacyEmail: IDENTITY.email,
        },
      ]);

      expect(await tick(15_000)).toBeNull();
      expect(changes).toHaveLength(1);
      expect(removals).toHaveLength(1);
    });

    it("announces a CLI sign-in with the same account and token after an in-app sign-out loses both events", async () => {
      const token = "same-pair-token";
      const { store, path, changes, removals, tick } =
        await openSilentWatchStore(token);
      await store.delete(undefined);
      expect(removals).toHaveLength(1);
      await writeCredentialsFile(path, { ...EXTERNAL, token }, 0);

      expect((await tick(15_000))?.token).toBe(token);
      expect(changes).toEqual([
        { present: true, userId: IDENTITY.id, revision: 2 },
      ]);
      expect(removals).toHaveLength(1);

      await signOutFromCli(path);
      expect(await tick(15_000)).toBeNull();
      expect(removals).toHaveLength(2);
    });

    it("announces a CLI replacement with another account after an in-app sign-in loses both events", async () => {
      const other = {
        id: "other-account",
        email: "other@traycer.ai",
        name: "Other",
      };
      const { store, path, changes, removals, tick } =
        await openSilentWatchStore("initial-token");
      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "other-token", user: other },
        0,
      );
      expect((await tick(15_000))?.user.id).toBe(other.id);
      changes.length = 0;

      await expect(
        store.signIn(
          { token: "in-app-a", refreshToken: "in-app-a-refresh" },
          IDENTITY,
        ),
      ).resolves.toBe("saved");
      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "other-token", user: other },
        0,
      );

      expect((await tick(15_000))?.user.id).toBe(other.id);
      expect(changes).toEqual([
        { present: true, userId: other.id, revision: 3 },
      ]);
      expect(removals).toEqual([]);

      await signOutFromCli(path);
      expect(await tick(15_000)).toBeNull();
      expect(removals).toEqual([
        {
          accountId: other.id,
          token: "other-token",
          legacyEmail: other.email,
        },
      ]);
    });

    it("queues at most one slow re-read in the enqueue lane, recovers after a listener throws, and stops on dispose", async () => {
      const { store, path, changes, tick } =
        await openSilentWatchStore("lane-token");
      const started = Promise.withResolvers<void>();
      const hold = Promise.withResolvers<void>();
      let reads = 0;
      diskWriteFault.beforeRead = (target) => {
        if (target !== path) return;
        reads += 1;
        if (reads === 1) {
          started.resolve();
          return hold.promise;
        }
      };
      onTestFinished(() => {
        diskWriteFault.beforeRead = null;
        hold.resolve();
      });

      await vi.advanceTimersByTimeAsync(15_000);
      await started.promise;
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).toBe(1);

      let signOutSettled = false;
      let readsAtRemoval = 0;
      const stopRemoval = store.onCredentialRemoved(() => {
        readsAtRemoval = reads;
      });
      onTestFinished(stopRemoval);
      const signOut = store.delete(undefined).then(() => {
        signOutSettled = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(signOutSettled).toBe(false);

      hold.resolve();
      await signOut;
      expect(readsAtRemoval).toBe(2);
      await store.getSettledSignIn();
      expect(reads).toBe(3);

      diskWriteFault.beforeRead = null;
      let throwOnce = true;
      const stopThrower = store.subscribe(() => {
        if (throwOnce) {
          throwOnce = false;
          throw new Error("listener boom");
        }
      });
      onTestFinished(stopThrower);
      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "after-throw-1" },
        0,
      );
      expect((await tick(15_000))?.token).toBe("after-throw-1");
      await writeCredentialsFile(
        path,
        { ...EXTERNAL, token: "after-throw-2" },
        0,
      );
      expect((await tick(15_000))?.token).toBe("after-throw-2");
      expect(changes.at(-1)).toMatchObject({
        present: true,
        userId: IDENTITY.id,
      });

      reads = 0;
      diskWriteFault.beforeRead = (target) => {
        if (target === path || target === `${path}.meta.json`) reads += 1;
      };
      store.dispose();
      await vi.advanceTimersByTimeAsync(45_000);
      expect(reads).toBe(0);
    });

    it("ignores an unavailable credentials read on the slow re-read without notifying listeners", async () => {
      const { store, path, changes, removals } =
        await openSilentWatchStore("before-fault");
      writeFileSync(path, "{");

      await vi.advanceTimersByTimeAsync(15_000);
      await expect(store.getSettledSignIn()).rejects.toThrow(
        "credentials file is unavailable",
      );
      expect(changes).toEqual([]);
      expect(removals).toEqual([]);
    });
  });
});
