import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
/**
 * End-to-end FileTokenStore tests against a real temp-dir credentials file
 * (lock + WAL via `createCredentialsMutationStore`). Pressure projection also
 * uses a recording mutation-store boundary to deliver background callbacks.
 *
 * Spec: credentials-file token-store tech plan §2 / §3 / §4.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  advanceCredentialWatchRetry,
  trackCredentialWatchRetries,
  waitForCredentialReserve,
} from "./credential-watch-test-support";
import { sandboxHome } from "../../__tests__/sandbox-home";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import {
  deleteCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "@traycer/protocol/config/credentials";
import { acquireCredentialsLock } from "@traycer/protocol/config/credentials-lock";
import {
  credentialAccountHash,
  readSidecar,
  type CredentialRetirementHistory,
} from "@traycer/protocol/config/credentials-wal";
import { credentialsSignOutGenerationPath } from "@traycer/protocol/config/credentials-sign-out";
import {
  credentialsRetirementsPath,
  MAX_ACCOUNT_RETIREMENTS,
} from "@traycer/protocol/config/credentials-retirements";
import {
  quarantinePath,
  type RemovedAccountCredentials,
} from "@traycer/protocol/config/credentials-mutation";
import type { TokenStoreChange } from "@traycer-clients/shared/platform/runner-host";
import { DesktopAuthSession } from "../desktop-auth-session";
import type { WatchImpl } from "../file-token-store";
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
import { bindDesktopAccountRetirement } from "../../desktop-state/desktop-account-retirement";
import {
  UndeliveredSendsStore,
  UNDELIVERED_SENDS_FILE_NAME,
  UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../../desktop-state/undelivered-sends-store";
import {
  LandingSendStore,
  LANDING_SENDS_FILE_NAME,
} from "../../desktop-state/landing-send-store";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { PerWindowState } from "../../windows/per-window-state";
import {
  UNDELIVERED_SEND_STORE_NAMES,
  undeliveredSendRecordKey,
  type UndeliveredSendsRequest,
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
 * so the default is a wall-clock bet on a loaded machine - and it loses. CI
 * observed `external write fires subscribe...` failing at 1017 ms, and 12
 * parallel local copies of this file reproduce it.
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
 * assertions. Sized well above that fixed overhead rather than tuned to the
 * minimum that passes.
 */
const TEST_TIMEOUT_BUFFER_MS = 5_000;
const RESERVE_PIECE_COUNT = 16;
const RESERVE_PIECE_BYTES = 64 * 1024;

const diskWriteFault = vi.hoisted(() => ({
  metaTempPrefix: null as string | null,
  armed: false,
  blockedWalPrefix: null as string | null,
  beforeRead: null as ((path: string) => void) | null,
  beforeRename: null as ((target: string) => void) | null,
  beforeUnlink: null as ((path: string) => void) | null,
  afterUnlink: null as ((path: string) => Promise<void>) | null,
  afterReadError: null as
    | ((path: string, error: unknown) => Promise<void>)
    | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      diskWriteFault.beforeRead?.(String(args[0]));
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
      const target = String(args[0]);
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
      return actual.writeFile(...args);
    }),
  };
});

vi.mock("electron", () => ({
  app: {
    getPath: (): string => join(homedir(), "desktop-userdata"),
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
  let homeDir: string;
  let previousHome: string | undefined;
  let restoreFetch: () => void = () => undefined;
  // Dynamically imported after HOME is redirected so `cliCredentialsPath`
  // resolves under the temp home for this suite.
  let FileTokenStore: typeof import("../file-token-store").FileTokenStore;
  const stores: Array<InstanceType<typeof FileTokenStore>> = [];

  function credentialsPath(): string {
    return cliCredentialsPath(ENVIRONMENT);
  }

  function makeStore(): InstanceType<typeof FileTokenStore> {
    return trackStore(undefined);
  }

  function makeStoreWithoutWatchDelivery(): InstanceType<
    typeof FileTokenStore
  > {
    return trackStore((directory) => watch(directory, () => undefined));
  }

  function trackStore(
    watchImpl: WatchImpl | undefined,
  ): InstanceType<typeof FileTokenStore> {
    const store = new FileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl,
    });
    stores.push(store);
    return store;
  }

  function pauseCompletedWatchObservation(path: string) {
    const watchEvent = new AsyncLocalStorage<boolean>();
    const captured = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const journalPath = credentialsRetirementsPath(path);
    let readJournal = false;
    diskWriteFault.beforeRead = (file) => {
      if (file === journalPath && watchEvent.getStore() === true)
        readJournal = true;
    };
    diskWriteFault.afterUnlink = async (file) => {
      if (
        file !== path + ".lock" ||
        !readJournal ||
        watchEvent.getStore() !== true
      )
        return;
      diskWriteFault.afterUnlink = null;
      diskWriteFault.beforeRead = null;
      captured.resolve();
      await resume.promise;
    };
    return {
      deliver: (notify: () => void) => watchEvent.run(true, notify),
      captured: captured.promise,
      resume() {
        diskWriteFault.afterUnlink = null;
        diskWriteFault.beforeRead = null;
        resume.resolve();
      },
    };
  }

  it("bounds watcher install warnings until a reinstall stays healthy", async () => {
    const { log } = await import("../../app/logger");
    vi.mocked(log.warn).mockClear();
    vi.mocked(log.info).mockClear();
    let attempts = 0;
    let canWatch = true;
    const initialWatch = Promise.withResolvers<FSWatcher>();
    const reserveReady = Promise.withResolvers<void>();
    const path = credentialsPath();
    diskWriteFault.afterUnlink = (removed) => {
      if (removed === path + ".lock" && hasFullReserve(path))
        reserveReady.resolve();
      return Promise.resolve();
    };
    const store = new FileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: (directory) => {
        attempts += 1;
        if (canWatch) {
          const watcher = watch(directory, () => undefined);
          initialWatch.resolve(watcher);
          return watcher;
        }
        throw Object.assign(new Error(`EACCES: watch '${directory}'`), {
          code: "EACCES",
        });
      },
    });
    stores.push(store);
    try {
      await store.get();
      await reserveReady.promise;
    } finally {
      diskWriteFault.afterUnlink = null;
    }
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
    const store = new FileTokenStore({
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
      staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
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
    store: InstanceType<typeof FileTokenStore>,
    adoptedToken: string | null,
    options:
      | {
          readonly fs?: DesktopStateFs;
          readonly seedPicks?: false;
          readonly sharedRecords?: true;
          readonly sharedFs?: UndeliveredSendsFs;
        }
      | undefined,
  ) {
    const fs = options?.fs;
    const state = new DesktopStateService({
      directory: join(homeDir, "desktop-state"),
      routes: DESKTOP_STATE_ROUTES,
      fs: fs ?? nodeDesktopStateFs,
      clock: fs === undefined ? systemDesktopStateClock : new FakeClock(0),
      readAccountRetirements: () => store.readAccountRetirements(),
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
      await state.loadAccountRetirements();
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
    registerDesktopStateIpc(
      {
        authSession: session,
        authTokenStore: store,
        disposeFns,
        windowRegistry: {
          getRecordById: () => window,
          getRecordByWebContentsId: () => window,
          on: () => undefined,
          off: () => undefined,
        },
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
    homeDir = mkdtempSync(join(tmpdir(), "traycer-file-token-store-"));
    previousHome = process.env.HOME;
    sandboxHome(homeDir);
    diskWriteFault.metaTempPrefix = null;
    diskWriteFault.armed = false;
    diskWriteFault.blockedWalPrefix = null;
    diskWriteFault.beforeRead = null;
    diskWriteFault.beforeRename = null;
    diskWriteFault.beforeUnlink = null;
    diskWriteFault.afterUnlink = null;
    diskWriteFault.afterReadError = null;
    vi.resetModules();
    ({ FileTokenStore } = await import("../file-token-store"));
    // Default: any refresh mints a deterministic rotated pair.
    restoreFetch = installFetch((input) => {
      const url = typeof input === "string" ? input : String(input);
      if (url === REFRESH_URL) {
        return okRefresh("rotated-token");
      }
      return status(500);
    });
  });

  afterEach(() => {
    vi.doUnmock("@traycer/protocol/config/credentials-mutation");
    for (const store of stores) {
      store.dispose();
    }
    stores.length = 0;
    vi.useRealTimers();
    restoreFetch();
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    rmSync(homeDir, { recursive: true, force: true });
  });

  it("a held history read cannot reapply the prior receipt after a newer local sign-out", async () => {
    const auth = new FileTokenStore({
      environment: ENVIRONMENT,
      authnBaseUrl: AUTHN_BASE_URL,
      watchImpl: (directory) => watch(directory, () => undefined),
    });
    stores.push(auth);
    expect(await auth.get()).toBeNull();
    const token = "first-sign-in";
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const first = await registerAccountRetirement(auth, token, undefined);
    const historyCaptured =
      Promise.withResolvers<CredentialRetirementHistory>();
    const releaseHistory = Promise.withResolvers<void>();
    let historyRead: Promise<void> | null = null;
    try {
      expect((await auth.deleteIfAccount(IDENTITY.id, token)).kind).toBe(
        "deleted",
      );
      await first.state.flush();
      const oldReceipt = (await auth.readAccountRetirements()).receipts[0];
      expect(first.state.accountRetirementReceipt(IDENTITY.id)).toBe(
        oldReceipt.id,
      );
      const secondToken = "second-sign-in";
      await first.state.loadAccountRetirements();
      await first.state.flush();

      await waitForCredentialReserve(credentialsPath());
      const writer = makeStoreWithoutWatchDelivery();
      const companion = { ...IDENTITY, id: "second-account" };
      await writer.signIn(
        { token: "other-sign-in", refreshToken: "fixture-refresh" },
        companion,
      );
      expect(
        (await writer.deleteIfAccount(companion.id, "other-sign-in")).kind,
      ).toBe("deleted");
      await writer.signIn(
        { token: secondToken, refreshToken: "fixture-refresh" },
        IDENTITY,
      );

      const read = auth.readAccountRetirements.bind(auth);
      vi.spyOn(auth, "readAccountRetirements").mockImplementationOnce(
        async () => {
          const history = await read();
          historyCaptured.resolve(history);
          await releaseHistory.promise;
          return history;
        },
      );
      historyRead = first.state.loadAccountRetirements();
      const captured = await historyCaptured.promise;
      expect(captured.receipts).toContainEqual(oldReceipt);
      const companionReceipt = captured.receipts.find(
        ({ accountHash }) =>
          accountHash === credentialAccountHash(companion.id),
      );
      expect(companionReceipt).toBeDefined();
      expect(first.state.accountRetirementReceipt(companion.id)).toBeNull();

      expect((await auth.deleteIfAccount(IDENTITY.id, secondToken)).kind).toBe(
        "deleted",
      );
      await first.state.flush();
      const newest = first.state.accountRetirementReceipt(IDENTITY.id);
      expect(newest).toEqual(expect.any(String));
      expect(newest).not.toBe(oldReceipt.id);
      const cutoff = first.state.accountChoiceRetirementCutoff(IDENTITY.id);

      releaseHistory.resolve();
      await historyRead;
      await first.state.flush();
      expect({
        notices: first.fanOuts.filter(
          ({ channel }) => channel === RunnerHostEvent.authAccountRetired,
        ).length,
        receipt: first.state.accountRetirementReceipt(IDENTITY.id),
        cutoff: first.state.accountChoiceRetirementCutoff(IDENTITY.id),
        companionReceipt: first.state.accountRetirementReceipt(companion.id),
      }).toEqual({
        notices: 3,
        receipt: newest,
        cutoff,
        companionReceipt: companionReceipt?.id,
      });
    } finally {
      releaseHistory.resolve();
      await historyRead;
      await first.dispose();
    }
  }, 60_000);

  it("checks live and archived parents before marking the first legacy offer after sign-out", async () => {
    const auth = makeStore();
    const token = "before-sign-out";
    const directory = join(homeDir, "desktop-state");
    const active = join(directory, UNDELIVERED_SENDS_FILE_NAME);
    const archive = join(directory, "undelivered-sends.recovery-parent.json");
    const stagedFile = join(directory, "legacy-sends.staged.json");
    let unreadable: string | null = null;
    const options = {
      seedPicks: false,
      sharedRecords: true,
      sharedFs: {
        ...nodeUndeliveredSendsFs,
        readFile(path: string) {
          if (path === unreadable)
            throw Object.assign(new Error("cannot read send copy"), {
              code: "EIO",
            });
          return nodeUndeliveredSendsFs.readFile(path);
        },
      },
    } as const;
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const app = await registerAccountRetirement(auth, token, options);
    const [initial, staged, pending] = UNDELIVERED_SEND_STORE_NAMES;
    const foreignParent = undeliveredSendRecordKey(pending, "B-live");
    const foreignStage = undeliveredSendRecordKey(
      staged,
      "pending-send:B-live",
    );
    const archivedParent = undeliveredSendRecordKey(pending, "B-archived");
    const archivedStage = undeliveredSendRecordKey(
      staged,
      "pending-send:B-archived",
    );
    const orphan = undeliveredSendRecordKey(staged, "pending-send:no-parent");
    const outgoing = undeliveredSendRecordKey(
      initial,
      IDENTITY.id + "\u001fretired",
    );
    const savedParent = JSON.stringify({
      userId: "other-account",
      content: "known B pending send",
    });
    const stage = JSON.stringify({
      target: { kind: "existing", hostId: "recoverable sibling pick" },
    });
    const archivedPick = JSON.stringify({
      target: { kind: "existing", hostId: "pick whose parent is archived" },
    });
    const writer = { windowId: "w1", liveWindowIds: ["w1"] };
    if (app.shared === null) throw new Error("missing shared stores");
    const { undelivered } = app.shared;
    try {
      expect(
        undelivered.call(
          {
            kind: "write",
            clearRevision: 0,
            writes: [
              { kind: "create", key: foreignParent, value: savedParent },
            ],
          },
          writer,
        ).response.kind,
      ).toBe("written");
      writeFileSync(
        archive,
        JSON.stringify({
          formatVersion: 1,
          generation: 0,
          body: { entries: { [archivedParent]: savedParent } },
        }),
      );
      expect(
        await app.invoke(
          RunnerHostInvoke.authTokenStoreDeleteIfAccount,
          IDENTITY.id,
        ),
      ).toMatchObject({ kind: "deleted" });
      await app.state.flush();
      const offer = {
        family: "sends",
        scan: {
          kind: "complete",
          batch: {
            entries: {
              [foreignStage]: stage,
              [archivedStage]: archivedPick,
              [orphan]: JSON.stringify({
                target: { kind: "existing", hostId: "ownerless orphan" },
              }),
              [outgoing]: JSON.stringify({
                userId: IDENTITY.id,
                content: "retired outgoing text",
              }),
            },
          },
        },
      } as const;
      for (const path of [active, archive]) {
        unreadable = path;
        expect(await app.state.importLegacy(offer)).toEqual({
          kind: "kept",
          revision: 0,
        });
        expect(existsSync(stagedFile)).toBe(false);
      }
      unreadable = null;
      vi.spyOn(undelivered, "applyLegacy").mockImplementation(() => {
        throw new Error("destination is temporarily unavailable");
      });
      expect(await app.state.importLegacy(offer)).toEqual({
        kind: "unsettled",
      });
      expect(existsSync(stagedFile)).toBe(true);
    } finally {
      await app.dispose();
    }

    const next = await registerAccountRetirement(makeStore(), null, options);
    try {
      expect(
        await next.state.importLegacy({
          family: "sends",
          scan: { kind: "status" },
        }),
      ).toEqual({ kind: "unsettled" });
      await next.state.recoverLegacy();
      expect(
        await next.state.importLegacy({
          family: "sends",
          scan: { kind: "status" },
        }),
      ).toEqual({ kind: "done" });
      expect(existsSync(stagedFile)).toBe(false);
      if (next.shared === null) throw new Error("missing shared stores");
      const { undelivered } = next.shared;
      expect(
        undelivered.call({ kind: "get", key: foreignParent }, writer).response,
      ).toMatchObject({ kind: "value", value: savedParent });
      expect(
        undelivered.call({ kind: "get", key: orphan }, writer).response,
      ).toMatchObject({ kind: "value", value: null });
      expect(
        undelivered.call({ kind: "get", key: outgoing }, writer).response,
      ).toMatchObject({ kind: "value", value: null });
      expect(
        undelivered.call({ kind: "get", key: foreignStage }, writer).response,
      ).toMatchObject({ kind: "value", value: stage });
      expect(
        undelivered.call({ kind: "get", key: archivedStage }, writer).response,
      ).toMatchObject({ kind: "value", value: archivedPick });
      expect(
        undelivered.call({ kind: "get", key: archivedParent }, writer).response,
      ).toMatchObject({ kind: "value", value: null });
    } finally {
      await next.dispose();
    }
  });

  it("keeps retired text out of a first legacy import after sign-out and restart", async () => {
    const auth = makeStore();
    const token = "before-sign-out";
    const options = { seedPicks: false, sharedRecords: true } as const;
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const first = await registerAccountRetirement(auth, token, options);
    try {
      await expect(
        first.invoke(
          RunnerHostInvoke.authTokenStoreDeleteIfAccount,
          IDENTITY.id,
        ),
      ).resolves.toMatchObject({ kind: "deleted" });
    } finally {
      await first.dispose();
    }

    const nextAuth = makeStore();
    const nextToken = "after-sign-out";
    await nextAuth.signIn(
      { token: nextToken, refreshToken: "new-refresh" },
      IDENTITY,
    );
    const second = await registerAccountRetirement(
      nextAuth,
      nextToken,
      options,
    );
    try {
      if (second.shared === null) throw new Error("missing shared stores");
      const { undelivered } = second.shared;
      const [initial] = UNDELIVERED_SEND_STORE_NAMES;
      const old = undeliveredSendRecordKey(
        initial,
        IDENTITY.id + "\u001flegacy",
      );
      const healthy = undeliveredSendRecordKey(
        initial,
        "other-account\u001flegacy",
      );
      const fresh = undeliveredSendRecordKey(
        initial,
        IDENTITY.id + "\u001fnew",
      );
      const send = (userId: string, content: string): string =>
        JSON.stringify({ userId, status: "pending", content });
      const keep = send("other-account", "healthy legacy text");
      const now = send(IDENTITY.id, "new after sign-in");
      const writer = { windowId: "w1", liveWindowIds: ["w1"] };
      expect(
        await second.state.importLegacy({
          family: "sends",
          scan: {
            kind: "complete",
            batch: {
              entries: {
                [old]: send(IDENTITY.id, "outgoing legacy text"),
                [healthy]: keep,
              },
            },
          },
        }),
      ).toEqual({ kind: "done" });
      expect(
        undelivered.call(
          {
            kind: "write",
            clearRevision: 0,
            writes: [{ kind: "create", key: fresh, value: now }],
          },
          writer,
        ).response.kind,
      ).toBe("written");
      expect(
        undelivered.call({ kind: "list", name: initial }, writer).response,
      ).toMatchObject({
        kind: "list",
        entries: { [healthy]: keep, [fresh]: now },
      });
      expect(
        readFileSync(
          join(homeDir, "desktop-state", UNDELIVERED_SENDS_FILE_NAME),
          "utf8",
        ),
      ).not.toContain("outgoing legacy text");
    } finally {
      await second.dispose();
    }
  });

  it("keeps a sibling archived stage whose known parent awaits legacy replay", async () => {
    const auth = makeStore();
    const token = "before-sign-out";
    const archive = join(
      homeDir,
      "desktop-state",
      "undelivered-sends.unreadable-1.json",
    );
    let archiveUnreadable = false;
    const options = {
      seedPicks: false,
      sharedRecords: true,
      // Use the fixture's fake clock so the retry waits for the explicit flush.
      fs: nodeDesktopStateFs,
      sharedFs: {
        ...nodeUndeliveredSendsFs,
        readFile(path: string) {
          if (path === archive && archiveUnreadable)
            throw Object.assign(new Error("cannot read recovery archive"), {
              code: "EIO",
            });
          return nodeUndeliveredSendsFs.readFile(path);
        },
      },
    } as const;
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const app = await registerAccountRetirement(auth, token, options);
    try {
      if (app.shared === null) throw new Error("missing shared stores");
      const { undelivered } = app.shared;
      const [initial, stagedName, pendingName] = UNDELIVERED_SEND_STORE_NAMES;
      const siblingStage = undeliveredSendRecordKey(
        stagedName,
        "pending-send:incoming",
      );
      const siblingParent = undeliveredSendRecordKey(pendingName, "incoming");
      const archivedParent = undeliveredSendRecordKey(pendingName, "older");
      const stagedSiblingPick = undeliveredSendRecordKey(
        stagedName,
        "pending-send:older",
      );
      const siblingParentValue = JSON.stringify({
        userId: "other-account",
        content: "sibling pending parent",
      });
      const stagedSiblingValue = JSON.stringify({
        target: { kind: "existing", hostId: "sibling-pick-awaiting-replay" },
      });
      const orphanedStagedPick = undeliveredSendRecordKey(
        stagedName,
        "pending-send:outgoing-without-parent",
      );
      writeFileSync(
        archive,
        JSON.stringify({
          formatVersion: 1,
          generation: 0,
          imported: true,
          body: {
            entries: {
              [archivedParent]: JSON.stringify({
                userId: "other-account",
                content: "older sibling parent",
              }),
              [siblingStage]: JSON.stringify({
                target: {
                  kind: "existing",
                  hostId: "recoverable-sibling-pick",
                },
              }),
            },
          },
        }),
      );
      const old = undeliveredSendRecordKey(
        initial,
        IDENTITY.id + "\u001flegacy",
      );
      const healthy = undeliveredSendRecordKey(
        initial,
        "other-account\u001flegacy",
      );
      const outgoing = JSON.stringify({
        userId: IDENTITY.id,
        content: "outgoing staged text",
      });
      const keep = JSON.stringify({
        userId: "other-account",
        content: "healthy staged text",
      });
      const apply = vi
        .spyOn(undelivered, "applyLegacy")
        .mockImplementation(() => {
          throw new Error("destination is temporarily unavailable");
        });
      expect(
        await app.state.importLegacy({
          family: "sends",
          scan: {
            kind: "complete",
            batch: {
              entries: {
                [old]: outgoing,
                [healthy]: keep,
                [siblingParent]: siblingParentValue,
                [stagedSiblingPick]: stagedSiblingValue,
                [orphanedStagedPick]: JSON.stringify({
                  target: {
                    kind: "existing",
                    hostId: "outgoing-orphaned-staged-pick",
                  },
                }),
              },
            },
          },
        }),
      ).toEqual({ kind: "unsettled" });
      const pending = join(
        homeDir,
        "desktop-state",
        "legacy-sends.staged.json",
      );
      const beforeSignOut = readFileSync(pending, "utf8");
      expect(beforeSignOut).toContain("outgoing staged text");
      archiveUnreadable = true;

      await expect(
        app.invoke(RunnerHostInvoke.authTokenStoreDeleteIfAccount, IDENTITY.id),
      ).resolves.toMatchObject({ kind: "deleted" });
      await app.state.flush();
      expect(app.state.sharedAccountRecordsReady()).toBe(false);
      expect(readFileSync(pending, "utf8")).toBe(beforeSignOut);
      expect(readFileSync(archive, "utf8")).toContain(
        "recoverable-sibling-pick",
      );

      archiveUnreadable = false;
      await app.state.observeAccountRetirements(
        await auth.readAccountRetirements(),
      );
      await app.state.flush();
      expect(app.state.sharedAccountRecordsReady()).toBe(true);

      const staged = readFileSync(pending, "utf8");
      expect(staged).not.toContain("outgoing staged text");
      expect(staged).toContain("healthy staged text");
      expect({
        parent: staged.includes("sibling pending parent"),
        pick: readFileSync(archive, "utf8").includes(
          "recoverable-sibling-pick",
        ),
        orphan: staged.includes("outgoing-orphaned-staged-pick"),
      }).toEqual({ parent: true, pick: true, orphan: false });
      expect(staged).toContain("sibling-pick-awaiting-replay");
      apply.mockRestore();
      await app.state.recoverLegacy();
      const writer = { windowId: "w1", liveWindowIds: ["w1"] };
      expect(
        undelivered.call({ kind: "list", name: initial }, writer).response,
      ).toMatchObject({ kind: "list", entries: { [healthy]: keep } });
      expect(
        undelivered.call({ kind: "get", key: siblingParent }, writer).response,
      ).toMatchObject({ kind: "value", value: siblingParentValue });
      expect(
        undelivered.call({ kind: "get", key: stagedSiblingPick }, writer)
          .response,
      ).toMatchObject({ kind: "value", value: stagedSiblingValue });
      expect(
        undelivered.call({ kind: "get", key: siblingStage }, writer).response,
      ).toMatchObject({ kind: "value", value: null });
      expect(readFileSync(archive, "utf8")).toContain(
        "recoverable-sibling-pick",
      );
    } finally {
      await app.dispose();
    }
  });

  it("keeps the legacy source when a sign-out cannot revoke an undecodable stage", async () => {
    const auth = makeStore();
    const options = { seedPicks: false, sharedRecords: true } as const;
    const token = "before-stage-revoke";
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const [initial] = UNDELIVERED_SEND_STORE_NAMES;
    const outgoing = undeliveredSendRecordKey(
      initial,
      IDENTITY.id + "\u001flegacy",
    );
    const healthy = undeliveredSendRecordKey(
      initial,
      "other-account\u001flegacy",
    );
    const healthyRecord = {
      userId: "other-account",
      content: "only copy of B's send",
    };
    const kept = JSON.stringify(healthyRecord);
    const batch = {
      family: "sends",
      scan: {
        kind: "complete",
        batch: {
          entries: {
            [initial]: JSON.stringify({
              state: {
                handoffs: {
                  [IDENTITY.id + "\u001flegacy"]: {
                    userId: IDENTITY.id,
                    content: "outgoing staged text",
                  },
                  ["other-account\u001flegacy"]: healthyRecord,
                },
              },
              version: 1,
            }),
          },
        },
      },
    } as const;
    const app = await registerAccountRetirement(auth, token, options);
    try {
      if (app.shared === null) throw new Error("missing shared stores");
      vi.spyOn(app.shared.undelivered, "applyLegacy").mockImplementation(() => {
        throw new Error("destination unavailable");
      });
      expect(await app.state.importLegacy(batch)).toEqual({
        kind: "unsettled",
      });
    } finally {
      await app.dispose();
    }
    const stage = join(homeDir, "desktop-state", "legacy-sends.staged.json");
    writeFileSync(stage, "{");
    expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
      "deleted",
    );

    const faulted = await registerAccountRetirement(makeStore(), null, {
      ...options,
      fs: {
        ...nodeDesktopStateFs,
        writeFile: (path, data) => {
          if (isStoreTemp(path, "import"))
            throw Object.assign(new Error("ledger revoke refused"), {
              code: "EIO",
            });
          return nodeDesktopStateFs.writeFile(path, data);
        },
      },
    });
    try {
      expect(faulted.state.sharedAccountRecordsReady()).toBe(false);
    } finally {
      await faulted.dispose();
    }
    const restarted = await registerAccountRetirement(
      makeStore(),
      null,
      options,
    );
    try {
      expect(
        await restarted.state.importLegacy({
          family: "sends",
          scan: { kind: "status" },
        }),
      ).toMatchObject({ kind: "kept" });
      expect(await restarted.state.importLegacy(batch)).toEqual({
        kind: "done",
      });
      const writer = { windowId: "w1", liveWindowIds: ["w1"] };
      const listed = restarted.shared?.undelivered.call(
        { kind: "list", name: initial },
        writer,
      ).response;
      expect(listed).toMatchObject({
        kind: "list",
        entries: { [healthy]: kept },
      });
      expect(listed).not.toMatchObject({
        entries: { [outgoing]: expect.anything() },
      });
    } finally {
      await restarted.dispose();
    }
  });

  it("retires outgoing handoff bytes from malformed send envelopes while keeping recoverable sibling records", async () => {
    const auth = makeStore();
    const options = { seedPicks: false, sharedRecords: true } as const;
    const token = "before-quarantine-retirement";
    await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    const [initial] = UNDELIVERED_SEND_STORE_NAMES;
    const outgoing = undeliveredSendRecordKey(
      initial,
      IDENTITY.id + "\u001fprivate",
    );
    const healthy = undeliveredSendRecordKey(
      initial,
      "other-account\u001fprivate",
    );
    const keep = JSON.stringify({
      userId: "other-account",
      content: "recoverable sibling text",
    });
    const writer = { windowId: "w1", liveWindowIds: ["w1"] };
    const app = await registerAccountRetirement(auth, token, options);
    try {
      expect(
        app.shared?.undelivered.call(
          {
            kind: "write",
            clearRevision: 0,
            writes: [
              {
                kind: "create",
                key: outgoing,
                value: JSON.stringify({
                  userId: IDENTITY.id,
                  content: "outgoing private text",
                }),
              },
              { kind: "create", key: healthy, value: keep },
            ],
          },
          writer,
        ).response.kind,
      ).toBe("written");
    } finally {
      await app.dispose();
    }
    const directory = join(homeDir, "desktop-state");
    const path = join(directory, UNDELIVERED_SENDS_FILE_NAME);
    writeFileSync(path, readFileSync(path, "utf8").trimEnd().slice(0, -3));
    expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
      "deleted",
    );

    const restarted = await registerAccountRetirement(
      makeStore(),
      null,
      options,
    );
    try {
      expect(restarted.state.sharedAccountRecordsReady()).toBe(true);
      const archives = readdirSync(directory).filter((name) =>
        name.startsWith("undelivered-sends.unreadable-"),
      );
      expect(archives).toHaveLength(1);
      const archive = readFileSync(join(directory, archives[0] ?? ""), "utf8");
      expect(archive).not.toContain("outgoing private text");
      expect(archive).not.toContain(IDENTITY.id);
      expect(JSON.parse(archive)).toMatchObject({
        body: { entries: { [healthy]: keep } },
      });
    } finally {
      await restarted.dispose();
    }
  });

  it("removes the outgoing account's routed record quarantine before completing sign-out", async () => {
    const auth = makeStore();
    const opts = { sharedRecords: true } as const;
    await auth.signIn(
      { token: "prefs-owner", refreshToken: "refresh" },
      IDENTITY,
    );
    const app = await registerAccountRetirement(auth, "prefs-owner", opts);
    await app.dispose();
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
    expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
      "deleted",
    );
    const restarted = await registerAccountRetirement(makeStore(), null, {
      seedPicks: false,
      sharedRecords: true,
    });
    try {
      expect(restarted.state.sharedAccountRecordsReady()).toBe(true);
      expect(
        restarted.state.accountRetirementReceipt(IDENTITY.id),
      ).not.toBeNull();
      expect(readdirSync(dir).filter((name) => name.startsWith(stem))).toEqual(
        [],
      );
      expect(readFileSync(sibling, "utf8")).toBe("recoverable sibling pick");
    } finally {
      await restarted.dispose();
    }
  });

  it.each(["temp", "quarantine"] as const)(
    "scrubs retired org layout fields in a window file %s",
    async (kind) => {
      const auth = makeStore();
      const opts = { seedPicks: false, sharedRecords: true } as const;
      await auth.signIn(
        { token: "layout-owner", refreshToken: "refresh" },
        IDENTITY,
      );
      const app = await registerAccountRetirement(auth, "layout-owner", opts);
      const path = join(homeDir, "desktop-windows.json");
      try {
        await app.shared?.liveWindows.update("w1", {
          tabStripLayout: {
            version: 2,
            items: [],
            customizations: {
              old: {
                organizationOwnerId: IDENTITY.id,
                color: "outgoing-private-layout",
              },
              other: {
                organizationOwnerId: "other-account",
                color: "retained-layout",
              },
            },
          },
        });
      } finally {
        await app.dispose();
      }
      const saved = readFileSync(path, "utf8");
      if (kind === "temp") writeFileSync(path + ".12345.1.tmp", saved);
      else writeFileSync(path, saved.trimEnd().slice(0, -1));
      expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
        "deleted",
      );
      const restarted = await registerAccountRetirement(
        makeStore(),
        null,
        opts,
      );
      try {
        expect(restarted.state.sharedAccountRecordsReady()).toBe(true);
        const files = readdirSync(homeDir).filter((name) =>
          name.startsWith("desktop-windows"),
        );
        const data = files
          .map((name) => readFileSync(join(homeDir, name), "utf8"))
          .join("\n");
        expect(data).not.toContain("outgoing-private-layout");
        expect(data).toContain("retained-layout");
      } finally {
        await restarted.dispose();
      }
    },
  );

  it("retires outgoing text from an unreadable held sends journal before recording sign-out", async () => {
    const auth = makeStore();
    const opts = { seedPicks: false, sharedRecords: true } as const;
    await auth.signIn(
      { token: "journal-owner", refreshToken: "refresh" },
      IDENTITY,
    );
    const app = await registerAccountRetirement(auth, "journal-owner", opts);
    await app.dispose();
    const [initial] = UNDELIVERED_SEND_STORE_NAMES;
    const outgoing = undeliveredSendRecordKey(
      initial,
      IDENTITY.id + "\u001fprivate",
    );
    const keep = undeliveredSendRecordKey(
      initial,
      "other-account\u001fprivate",
    );
    const dir = join(homeDir, "desktop-state");
    const journal = join(dir, "undelivered-sends.held-torn-review.json");
    writeFileSync(
      journal,
      JSON.stringify({
        formatVersion: 1,
        generation: 0,
        body: {
          seq: 1,
          writes: {
            [outgoing]: JSON.stringify({
              userId: IDENTITY.id,
              content: "outgoing private journal text",
            }),
            [keep]: JSON.stringify({
              userId: "other-account",
              content: "sibling journal text",
            }),
          },
          caps: {},
        },
      }).slice(0, -1),
    );
    writeFileSync(
      `${journal}.prev`,
      JSON.stringify({
        formatVersion: 1,
        generation: 0,
        body: {
          seq: 1,
          writes: {
            [outgoing]: JSON.stringify({
              userId: IDENTITY.id,
              content: "outgoing private backup text",
            }),
            [keep]: JSON.stringify({
              userId: "other-account",
              content: "sibling backup text",
            }),
          },
          caps: {},
        },
      }),
    );
    expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
      "deleted",
    );
    const restarted = await registerAccountRetirement(makeStore(), null, opts);
    try {
      expect(restarted.state.sharedAccountRecordsReady()).toBe(true);
      expect(
        restarted.state.accountRetirementReceipt(IDENTITY.id),
      ).not.toBeNull();
      const data = readdirSync(dir)
        .filter((name) => name.startsWith("undelivered-sends"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
        .join("\n");
      expect(data).not.toContain("outgoing private journal text");
      expect(data).not.toContain("outgoing private backup text");
      expect(data).toContain("sibling journal text");
      expect(data).toContain("sibling backup text");
      expect(
        restarted.shared?.undelivered.call(
          { kind: "get", key: keep },
          { windowId: "w1", liveWindowIds: ["w1"] },
        ).response,
      ).toMatchObject({ kind: "value", value: null });
    } finally {
      await restarted.dispose();
    }
  });

  it("retires old ownerless stages from an archive when their pending send did not survive", async () => {
    const auth = makeStore();
    const opts = { seedPicks: false, sharedRecords: true } as const;
    await auth.signIn(
      { token: "orphan-owner", refreshToken: "refresh" },
      IDENTITY,
    );
    const app = await registerAccountRetirement(auth, "orphan-owner", opts);
    await app.dispose();
    const [initial, staged, pending] = UNDELIVERED_SEND_STORE_NAMES;
    const dir = join(homeDir, "desktop-state");
    const path = join(dir, UNDELIVERED_SENDS_FILE_NAME);
    const orphan = undeliveredSendRecordKey(
      staged,
      "pending-send:lost-owner-parent",
    );
    const otherStage = undeliveredSendRecordKey(
      staged,
      "pending-send:other-parent",
    );
    const otherSend = undeliveredSendRecordKey(pending, "other-parent");
    const outgoingHandoff = undeliveredSendRecordKey(
      initial,
      IDENTITY.id + "\u001fprivate",
    );
    writeFileSync(
      path,
      JSON.stringify({
        formatVersion: 1,
        generation: 0,
        imported: true,
        body: {
          entries: {
            [orphan]: JSON.stringify({
              target: { kind: "existing", hostId: "outgoing-orphan-pick" },
            }),
            [otherStage]: JSON.stringify({
              target: { kind: "existing", hostId: "healthy-other-pick" },
            }),
            [outgoingHandoff]: JSON.stringify({
              userId: IDENTITY.id,
              content: "known outgoing row",
            }),
          },
        },
      }).slice(0, -1),
    );
    writeFileSync(
      join(dir, "undelivered-sends.unreadable-parent.json"),
      JSON.stringify({
        formatVersion: 1,
        body: {
          entries: {
            [otherSend]: JSON.stringify({
              userId: "other-account",
              content: "healthy other send",
            }),
          },
        },
      }),
    );
    expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
      "deleted",
    );
    const restarted = await registerAccountRetirement(makeStore(), null, opts);
    try {
      expect(restarted.state.sharedAccountRecordsReady()).toBe(true);
      const data = readdirSync(dir)
        .filter((name) => name.startsWith("undelivered-sends.unreadable-"))
        .map((name) => readFileSync(join(dir, name), "utf8"))
        .join("\n");
      expect(data).not.toContain("known outgoing row");
      expect(data).toContain("healthy-other-pick");
      expect(data).not.toContain("outgoing-orphan-pick");
    } finally {
      await restarted.dispose();
    }
  });

  describe("a sign-out whose credentials file is gone but whose log writes fail", () => {
    // Every write that publishes the sign-out after the unlink fails: the core
    // log finalize and the receipts-journal promotion.
    function failWritesAfterUnlink(): void {
      const metaPath = `${credentialsPath()}.meta.json`;
      const journalPath = credentialsRetirementsPath(credentialsPath());
      diskWriteFault.beforeRename = (target) => {
        if (
          !existsSync(credentialsPath()) &&
          (target === metaPath || target === journalPath)
        )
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

    it("still resets the account's picks when the desktop starts after the next accepted write", async () => {
      const other = "another-account";
      const outgoing = makeStore();
      const tokens = { token: "outgoing-token", refreshToken: "outgoing-r" };
      await outgoing.signIn(tokens, IDENTITY);
      const quit = await registerAccountRetirement(outgoing, null, undefined);
      await quit.state.setItem({
        requestId: "seed-other-picks",
        id: { key: quit.key, accountId: other },
        value: quit.picks,
      });
      await quit.dispose();
      outgoing.dispose();

      const cli = makeStore();
      failWritesAfterUnlink();
      await expect(
        cli.deleteIfAccount(IDENTITY.id, tokens.token),
      ).resolves.toMatchObject({ kind: "deleted" });
      diskWriteFault.beforeRename = null;
      await makeStore().signIn(
        { token: "next-token", refreshToken: "next-r" },
        { id: "u2", email: "bob@traycer.ai", name: "Bob" },
      );

      const restarted = await registerAccountRetirement(makeStore(), null, {
        seedPicks: false,
      });
      try {
        const retired = await restarted.readAccount();
        expect(retired?.records[restarted.key]?.value).toBeNull();
        expect(retired?.retiredKeys).toContain(restarted.key);
        const kept = await restarted.state.loadAccount({
          requestId: "read-other-picks",
          accountId: other,
          importReport: { kind: "complete", values: {} },
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
        expect(kept?.records[restarted.key]?.value).toEqual(restarted.picks);
      } finally {
        await restarted.dispose();
      }
    });
  });

  it.each(["live", "while quit", "while quit with unread WAL"] as const)(
    "retires shared account records after real sign-out (%s)",
    async (when) => {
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
      const writer = { windowId: "w1", liveWindowIds: ["w1"] };
      const token = "outgoing-token";
      const auth = makeStore();
      expect(await auth.get()).toBeNull();
      await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
      const options = { seedPicks: false, sharedRecords: true } as const;
      const first = await registerAccountRetirement(auth, token, options);
      if (first.shared === null) throw new Error("missing shared stores");
      const { undelivered, landing, liveWindows } = first.shared;
      const sendText = (status: string) =>
        JSON.stringify({
          userId: IDENTITY.id,
          status,
          updatedAt: Date.now(),
          content: dropText,
        });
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
      const stamp = {
        epicId: "created-epic",
        hostId: "owner-host",
        accountId: IDENTITY.id,
        sentAt: 1000,
        fingerprint: "outgoing-fingerprint",
      };
      const copies = { fingerprint: () => stamp.fingerprint };
      expect(
        landing.call(
          { kind: "stamp", draftId: "delivered-draft", stamp },
          "w1",
          copies,
        ).response.kind,
      ).toBe("stamped");
      expect(
        landing.call(
          {
            kind: "settle",
            draftId: "delivered-draft",
            epicId: stamp.epicId,
            sentAt: stamp.sentAt,
            outcome: "landed",
          },
          "w1",
          copies,
        ).response.kind,
      ).toBe("settled");
      expect(
        landing.call(
          {
            kind: "stamp",
            draftId: "active-draft",
            stamp: { ...stamp, epicId: "active-epic" },
          },
          "w1",
          copies,
        ).response.kind,
      ).toBe("stamped");
      const layout = {
        version: 2,
        items: [],
        customizations: {
          outgoing: { organizationOwnerId: IDENTITY.id },
          other: { organizationOwnerId: other },
        },
      };
      await liveWindows.update("w1", { tabStripLayout: layout });
      const beforeSignOut =
        liveWindows.get("w1").organizationLayoutRevision ?? 0;

      let current = first;
      let restoreWal: (() => void) | null = null;
      let coldAuth = auth;
      if (when === "live") {
        await expect(
          first.invoke(
            RunnerHostInvoke.authTokenStoreDeleteIfAccount,
            IDENTITY.id,
          ),
        ).resolves.toMatchObject({ kind: "deleted" });
        await first.state.flush();
      } else {
        await first.dispose();
        expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
          "deleted",
        );
        auth.dispose();
        // Cold recovery must start after the external logout has completed.
        coldAuth = makeStore();
        if (when === "while quit with unread WAL") {
          const failure = vi
            .spyOn(coldAuth, "readAccountRetirements")
            .mockRejectedValue(
              Object.assign(new Error("retirement history unreadable"), {
                code: "EIO",
              }),
            );
          restoreWal = () => failure.mockRestore();
        }
        current = await registerAccountRetirement(coldAuth, null, options);
      }
      try {
        if (current.shared === null) throw new Error("missing shared stores");
        if (restoreWal !== null) {
          const { undelivered, landing, liveWindows } = current.shared;
          expect(
            undelivered.call({ kind: "list", name: initial }, writer).response
              .kind,
          ).toBe("unavailable");
          expect(landing.view()).toBeNull();
          expect(landing.retiredState("delivered-draft")).toBe("retired");
          expect(liveWindows.get("w1").tabStripLayout).toEqual({
            ...layout,
            customizations: {},
          });
          await liveWindows.update("w1", {
            tabStripLayout: { ...layout, customizations: {} },
          });
          restoreWal();
          await current.state.observeAccountRetirements(
            await coldAuth.readAccountRetirements(),
          );
        }
        if (when === "live" && current.shared !== null) {
          await current.shared.liveWindows.update("w1", {
            tabStripLayout: layout,
          });
          expect(
            current.shared.undelivered.call(
              {
                kind: "write",
                clearRevision: 0,
                writes: [
                  { kind: "create", key: active, value: sendText("pending") },
                ],
              },
              writer,
            ).response.kind,
          ).toBe("unavailable");
        }
        const file = readFileSync(
          join(homeDir, "desktop-state", UNDELIVERED_SENDS_FILE_NAME),
          "utf8",
        );
        expect(file).not.toContain(dropText);
        expect(file).not.toContain(encodeURIComponent(IDENTITY.id + "\u001f"));
        expect(file).not.toContain("connected-stage");
        expect(file).not.toContain("legacy-orphan-pick");
        expect(file).not.toContain("owned-orphan-pick");
        expect(file).toContain("healthy-connected-pick");
        expect(file).not.toContain("own-retry");
        expect(file).toContain("keep this");
        expect(current.shared?.liveWindows.get("w1").tabStripLayout).toEqual({
          ...layout,
          customizations: { other: layout.customizations.other },
        });
        expect(
          readFileSync(join(homeDir, "desktop-windows.json"), "utf8"),
        ).not.toContain(`"${IDENTITY.id}"`);
        expect(current.shared?.landing.retiredState("delivered-draft")).toBe(
          "retired",
        );
        expect(current.shared?.landing.view()?.stamps).toEqual({});
        expect(current.shared?.landing.view()?.deliveries).toMatchObject([
          {
            draftId: "delivered-draft",
            deleteTarget: { hostId: stamp.hostId, accountId: IDENTITY.id },
          },
        ]);
        const landingFile = readFileSync(
          join(homeDir, "desktop-state", LANDING_SENDS_FILE_NAME),
          "utf8",
        );
        expect(landingFile).not.toContain("active-epic");
        if (when === "live") {
          const nextToken = "verified-again";
          await auth.signIn(
            { token: nextToken, refreshToken: "next-token" },
            IDENTITY,
          );
          const next = {
            status: "signed-in",
            token: nextToken,
            profile: {
              userId: IDENTITY.id,
              userName: IDENTITY.name,
              email: IDENTITY.email,
            },
            credentialVersion: 1,
          } as const;
          expect(
            current.session.setVerified(
              next,
              current.session.beginCredentialSet(next),
            ),
          ).toBe(true);
          await current.shared.liveWindows.update("w1", {
            tabStripLayout: layout,
            organizationLayoutRevision: beforeSignOut,
          });
          const after = current.shared.liveWindows.get("w1");
          expect(after.tabStripLayout).toEqual({
            ...layout,
            customizations: { other: layout.customizations.other },
          });
          await current.shared.liveWindows.update("w1", {
            tabStripLayout: {
              ...layout,
              customizations: {
                other: layout.customizations.other,
                fresh: { organizationOwnerId: IDENTITY.id },
              },
            },
            organizationLayoutRevision: after.organizationLayoutRevision,
          });
          const newLayout = readFileSync(
            join(homeDir, "desktop-windows.json"),
            "utf8",
          );
          expect(newLayout).toContain('"fresh"');
          expect(newLayout).not.toContain('"outgoing"');
        }
      } finally {
        await current.dispose();
      }
    },
    60_000,
  );

  it.each(["sign-out", "restart"] as const)(
    "ends a real credential removal independently of the preference cutoff (%s)",
    async (check) => {
      const store = makeStore();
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
            retirementId: expect.any(String),
          },
        });
        expect(fixture.fanOuts).toContainEqual({
          channel: RunnerHostEvent.desktopStateAdmission,
          payload: expect.objectContaining({ accountId: null }),
        });
        await fixture.dispose();
        return;
      }
      // Even a quit flush fails. A later sign-in must preserve the owed receipt.
      await fixture.dispose();
      store.dispose();
      const restartedStore = makeStore();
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
          readAccountRetirements: () => restartedStore.readAccountRetirements(),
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
      expect((await read(fresh))?.records[fixture.key]?.value).toBeNull();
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

  describe("when the WAL has dropped sign-out receipts", () => {
    const key = "traycer-gui-app:composer-run-settings";
    const pick = { version: 1, state: { harness: "picked-before" } };
    const others = Array.from(
      { length: MAX_ACCOUNT_RETIREMENTS + 1 },
      (_, index) => ({
        id: `other-${index}`,
        name: "Other",
        email: `other-${index}@example.com`,
      }),
    );

    function openState(
      store: InstanceType<typeof FileTokenStore>,
    ): DesktopStateService {
      return new DesktopStateService({
        directory: join(homeDir, "desktop-state"),
        routes: DESKTOP_STATE_ROUTES,
        fs: nodeDesktopStateFs,
        clock: new FakeClock(0),
        logger: new RecordingLogger(),
        readAccountRetirements: () => store.readAccountRetirements(),
      });
    }

    /** `values` is the account's Local Storage bucket, as its scan reports it. */
    async function savedPick(
      state: DesktopStateService,
      accountId: string,
      values: Readonly<Record<string, string>>,
    ): Promise<unknown> {
      const loaded = await state.loadAccount({
        requestId: `read-${accountId}`,
        accountId,
        importReport: { kind: "complete", values },
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      });
      return loaded?.records[key]?.value;
    }

    async function savePick(
      state: DesktopStateService,
      accountId: string,
    ): Promise<void> {
      await state.load();
      await state.setItem({
        requestId: `pick-${accountId}`,
        id: { key, accountId },
        value: pick,
      });
      await state.flush();
    }

    async function signOtherOut(
      store: InstanceType<typeof FileTokenStore>,
      user: (typeof others)[number],
    ): Promise<void> {
      await store.signIn(
        { token: user.id, refreshToken: "other-refresh" },
        user,
      );
      expect((await store.deleteIfAccount(user.id, undefined)).kind).toBe(
        "deleted",
      );
    }

    /** Fixtures for the cold Desktop cases still evict each actual receipt through a real logout. */
    async function evictClosedDesktopReceipts(
      store: InstanceType<typeof FileTokenStore>,
    ): Promise<void> {
      const history = await store.readAccountRetirements();
      expect(history.receipts.length).toBeGreaterThan(0);
      const spare = MAX_ACCOUNT_RETIREMENTS - history.receipts.length;
      const path = credentialsPath();
      const metaPath = path + ".meta.json";
      const core = await readSidecar(metaPath);
      if (core.kind !== "present" || core.state.pending !== null) {
        throw new Error("Expected a settled credential core before eviction");
      }
      // Earlier unrelated logouts occupy the remaining slots. Advance the
      // core with them so later real logouts have strictly newer epochs.
      const earlier = others.slice(0, spare).map((user, index) => ({
        accountHash: credentialAccountHash(user.id),
        id: randomUUID(),
        epoch: core.state.epoch + (index + 1) * 2,
      }));
      writeFileSync(
        metaPath,
        JSON.stringify({ ...core.state, epoch: core.state.epoch + spare * 2 }),
      );
      writeFileSync(
        credentialsRetirementsPath(path),
        JSON.stringify({
          ...history,
          receipts: [...history.receipts, ...earlier],
          pending: null,
        }),
      );
      for (const user of others.slice(spare, MAX_ACCOUNT_RETIREMENTS)) {
        await signOtherOut(store, user);
      }
    }

    it.each(["live", "after restart"] as const)(
      "suppresses legacy sends %s when retirement replaces a quarantined live file",
      async (when) => {
        const options = { seedPicks: false, sharedRecords: true } as const;
        const app = await registerAccountRetirement(makeStore(), null, options);
        const [initial] = UNDELIVERED_SEND_STORE_NAMES;
        const outgoing = undeliveredSendRecordKey(
          initial,
          IDENTITY.id + "\u001fprivate",
        );
        const legacy = undeliveredSendRecordKey(initial, "ownerless-legacy");
        const writer = { windowId: "w1", liveWindowIds: ["w1"] };
        const path = join(
          homeDir,
          "desktop-state",
          UNDELIVERED_SENDS_FILE_NAME,
        );
        const verifyImport = async (
          state: DesktopStateService,
          sends: UndeliveredSendsStore | undefined,
        ): Promise<void> => {
          expect(
            await state.importLegacy({
              family: "sends",
              scan: {
                kind: "complete",
                batch: {
                  entries: {
                    [legacy]: JSON.stringify({
                      content: "old ownerless legacy text",
                    }),
                  },
                },
              },
            }),
          ).toEqual({ kind: "done" });
          expect(
            sends?.call({ kind: "get", key: legacy }, writer).response,
          ).toMatchObject({ kind: "value", value: null });
        };
        let replacement: string;
        try {
          if (app.shared === null) throw new Error("missing shared stores");
          expect(
            app.shared.undelivered.call(
              {
                kind: "write",
                clearRevision: 0,
                writes: [
                  {
                    kind: "create",
                    key: outgoing,
                    value: JSON.stringify({
                      userId: IDENTITY.id,
                      content: "outgoing",
                      status: "pending",
                    }),
                  },
                ],
              },
              writer,
            ).response.kind,
          ).toBe("written");
          writeFileSync(path, "{");
          await app.state.observeAccountRetirements({
            receipts: [],
            evictedThrough: 5,
          });
          await app.state.flush();
          expect(
            app.shared.undelivered.call({ kind: "get", key: outgoing }, writer)
              .response,
          ).toMatchObject({ kind: "value", value: null });
          replacement = readFileSync(path, "utf8");
          if (when === "live")
            await verifyImport(app.state, app.shared.undelivered);
        } finally {
          await app.dispose();
        }

        if (when === "after restart") {
          const restarted = await registerAccountRetirement(
            makeStore(),
            null,
            options,
          );
          try {
            await verifyImport(restarted.state, restarted.shared?.undelivered);
          } finally {
            await restarted.dispose();
          }
        }
        expect(JSON.parse(replacement)).toMatchObject({ imported: true });
      },
    );

    it.each(["retained", "evicted"] as const)(
      "recovers malformed shared sends with a %s sign-out receipt",
      async (receipt) => {
        const auth = makeStoreWithoutWatchDelivery();
        const options = { seedPicks: false, sharedRecords: true } as const;
        const token = "before-malformed";
        await auth.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
        const first = await registerAccountRetirement(auth, token, options);
        const layout = {
          version: 2,
          items: [],
          customizations: { outgoing: { organizationOwnerId: IDENTITY.id } },
        };
        try {
          await first.shared?.liveWindows.update("w1", {
            tabStripLayout: layout,
          });
        } finally {
          await first.dispose();
        }
        expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
          "deleted",
        );
        if (receipt === "evicted") await evictClosedDesktopReceipts(auth);
        const history = await auth.readAccountRetirements();
        expect(
          history.receipts.some(
            ({ accountHash }) =>
              accountHash === credentialAccountHash(IDENTITY.id),
          ),
        ).toBe(receipt === "retained");

        const directory = join(homeDir, "desktop-state");
        const path = join(directory, UNDELIVERED_SENDS_FILE_NAME);
        const newer = JSON.stringify({ formatVersion: 999 });
        writeFileSync(path, receipt === "evicted" ? newer : "{");
        let denyRename = receipt === "evicted";
        let denySync = false;
        const sharedFs: UndeliveredSendsFs = {
          ...nodeUndeliveredSendsFs,
          rename(from, to) {
            if (denyRename && from === path) {
              throw Object.assign(new Error("cannot move live sends"), {
                code: "EIO",
              });
            }
            nodeUndeliveredSendsFs.rename(from, to);
          },
          syncDirectory(path) {
            if (denySync) {
              throw Object.assign(new Error("cannot prove sends quarantine"), {
                code: "EIO",
              });
            }
            nodeUndeliveredSendsFs.syncDirectory(path);
          },
        };
        const next = await registerAccountRetirement(
          makeStoreWithoutWatchDelivery(),
          null,
          {
            ...options,
            sharedFs,
          },
        );
        try {
          if (next.shared === null) throw new Error("missing shared stores");
          const { landing, liveWindows } = next.shared;
          if (receipt === "evicted") {
            expect(next.state.sharedAccountRecordsReady()).toBe(false);
            expect(readFileSync(path, "utf8")).toBe(newer);
            writeFileSync(path, "{");
            await next.state.observeAccountRetirements(history);
            expect(next.state.sharedAccountRecordsReady()).toBe(false);
            expect(readFileSync(path, "utf8")).toBe("{");

            denyRename = false;
            denySync = true;
            await next.state.observeAccountRetirements(history);
            expect(existsSync(path)).toBe(false);
            await next.state.observeAccountRetirements(history);
            expect(next.state.sharedAccountRecordsReady()).toBe(false);
            expect(landing.view()).toBeNull();
            expect(liveWindows.get("w1").tabStripLayout).toEqual({
              ...layout,
              customizations: {},
            });
            expect(
              readFileSync(join(homeDir, "desktop-windows.json"), "utf8"),
            ).toContain(IDENTITY.id);

            denySync = false;
            await next.state.observeAccountRetirements(history);
          }
          expect(next.state.sharedAccountRecordsReady()).toBe(true);
          expect(landing.view()?.stamps).toEqual({});
          expect(
            readFileSync(join(homeDir, "desktop-windows.json"), "utf8"),
          ).not.toContain(IDENTITY.id);
          expect(existsSync(path)).toBe(false);
          const copies = readdirSync(directory).filter((name) =>
            name.startsWith("undelivered-sends.unreadable-"),
          );
          expect(copies).toHaveLength(1);
          const archive = readFileSync(
            join(directory, copies[0] ?? ""),
            "utf8",
          );
          expect(JSON.parse(archive)).toMatchObject({ body: { entries: {} } });
        } finally {
          await next.dispose();
        }

        const restarted = await registerAccountRetirement(
          makeStoreWithoutWatchDelivery(),
          null,
          options,
        );
        try {
          const [initial] = UNDELIVERED_SEND_STORE_NAMES;
          const legacy = undeliveredSendRecordKey(initial, "old-handoff");
          expect(
            await restarted.state.importLegacy({
              family: "sends",
              scan: {
                kind: "complete",
                batch: {
                  entries: {
                    [legacy]: JSON.stringify({ content: "old legacy text" }),
                  },
                },
              },
            }),
          ).toEqual({ kind: "done" });
          const writer = { windowId: "w1", liveWindowIds: ["w1"] };
          expect(
            restarted.shared?.undelivered.call(
              { kind: "get", key: legacy },
              writer,
            ).response,
          ).toMatchObject({ kind: "value", value: null });
        } finally {
          await restarted.dispose();
        }
      },
      60_000,
    );

    it.each(["staged", "late"] as const)(
      "retires shared-only owners across an evicted WAL receipt (%s legacy sends)",
      async (legacy) => {
        const auth = makeStore();
        const token = "initial-owner-token";
        const options = { seedPicks: false, sharedRecords: true } as const;
        const legacyOwner = {
          id: "legacy-only",
          name: "Legacy",
          email: "legacy@example.com",
        };
        const [initial] = UNDELIVERED_SEND_STORE_NAMES;
        const firstKey = undeliveredSendRecordKey(
          initial,
          IDENTITY.id + "\u001fprivate",
        );
        const legacyKey = undeliveredSendRecordKey(
          initial,
          legacyOwner.id + "\u001fprivate",
        );
        const send = (userId: string, content: string): string =>
          JSON.stringify({ userId, status: "pending", content });
        const outgoing = send(IDENTITY.id, "outgoing shared text");
        const legacyOffer = {
          family: "sends",
          scan: {
            kind: "complete",
            batch: {
              entries: {
                [legacyKey]: send(legacyOwner.id, "outgoing legacy text"),
              },
            },
          },
        } as const;
        const writer = { windowId: "w1", liveWindowIds: ["w1"] };
        const create = (value: string): UndeliveredSendsRequest => ({
          kind: "write",
          clearRevision: 0,
          writes: [{ kind: "create", key: firstKey, value }],
        });
        await auth.signIn({ token, refreshToken: "first-refresh" }, IDENTITY);
        const first = await registerAccountRetirement(auth, token, options);
        try {
          if (first.shared === null) throw new Error("missing shared stores");
          const { landing, liveWindows, undelivered } = first.shared;
          expect(undelivered.call(create(outgoing), writer).response.kind).toBe(
            "written",
          );
          await liveWindows.update("w1", {
            tabStripLayout: {
              version: 2,
              items: [],
              customizations: {
                outgoing: { organizationOwnerId: IDENTITY.id },
                layoutOnly: { organizationOwnerId: "layout-only" },
              },
            },
          });
          const stamp = {
            accountId: IDENTITY.id,
            hostId: "host",
            epicId: "created-epic",
            sentAt: 1000,
            fingerprint: "old-stamp",
          };
          const copies = { fingerprint: () => stamp.fingerprint };
          expect(
            landing.call(
              { kind: "stamp", draftId: "delivered", stamp },
              "w1",
              copies,
            ).response.kind,
          ).toBe("stamped");
          expect(
            landing.call(
              {
                kind: "settle",
                draftId: "delivered",
                epicId: stamp.epicId,
                sentAt: 1000,
                outcome: "landed",
              },
              "w1",
              copies,
            ).response.kind,
          ).toBe("settled");
          const stampOnly = {
            ...stamp,
            accountId: "stamp-only",
            epicId: "active-epic",
          };
          expect(
            landing.call(
              { kind: "stamp", draftId: "active", stamp: stampOnly },
              "w1",
              copies,
            ).response.kind,
          ).toBe("stamped");
          if (legacy === "staged") {
            vi.spyOn(undelivered, "applyLegacy").mockImplementation(() => {
              throw new Error("legacy destination unavailable");
            });
            expect(await first.state.importLegacy(legacyOffer)).toEqual({
              kind: "unsettled",
            });
          }
        } finally {
          await first.dispose();
        }

        expect((await auth.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
          "deleted",
        );
        await auth.signIn(
          { token: "legacy-token", refreshToken: "legacy-refresh" },
          legacyOwner,
        );
        expect(
          (await auth.deleteIfAccount(legacyOwner.id, undefined)).kind,
        ).toBe("deleted");
        await evictClosedDesktopReceipts(auth);
        const history = await auth.readAccountRetirements();
        expect(history.evictedThrough).toBeGreaterThan(0);
        expect(
          history.receipts.map(({ accountHash }) => accountHash),
        ).not.toContain(credentialAccountHash(IDENTITY.id));
        expect(
          history.receipts.map(({ accountHash }) => accountHash),
        ).not.toContain(credentialAccountHash(legacyOwner.id));

        let unread = legacy === "staged";
        const sharedFs: UndeliveredSendsFs = {
          ...nodeUndeliveredSendsFs,
          readFile(path) {
            if (unread && path.endsWith(UNDELIVERED_SENDS_FILE_NAME))
              throw Object.assign(new Error("shared file busy"), {
                code: "EIO",
              });
            return nodeUndeliveredSendsFs.readFile(path);
          },
        };
        const next = await registerAccountRetirement(makeStore(), null, {
          ...options,
          sharedFs,
        });
        try {
          if (next.shared === null) throw new Error("missing restarted stores");
          const { landing, liveWindows, undelivered } = next.shared;
          if (unread) {
            expect(
              undelivered.call({ kind: "get", key: firstKey }, writer).response
                .kind,
            ).toBe("unavailable");
            expect(landing.view()).toBeNull();
            expect(landing.retiredState("delivered")).toBe("retired");
            expect(liveWindows.get("w1").tabStripLayout).not.toMatchObject({
              customizations: {
                outgoing: { organizationOwnerId: IDENTITY.id },
              },
            });
            unread = false;
            await next.state.observeAccountRetirements(history);
          }
          if (legacy === "late") {
            expect(
              next.state.accountRetirementReceipt(legacyOwner.id),
            ).toBeNull();
            expect(await next.state.importLegacy(legacyOffer)).toEqual({
              kind: "done",
            });
          } else {
            expect(
              next.state.accountRetirementReceipt(legacyOwner.id),
            ).not.toBeNull();
            await next.state.recoverLegacy();
          }
          expect(
            undelivered.call({ kind: "get", key: firstKey }, writer).response,
          ).toMatchObject({ kind: "value", value: null });
          expect(
            undelivered.call({ kind: "get", key: legacyKey }, writer).response,
          ).toMatchObject({ kind: "value", value: null });
          expect(liveWindows.get("w1").tabStripLayout).toMatchObject({
            customizations: {},
          });
          expect(landing.view()?.stamps).toEqual({});
          expect(landing.view()?.deliveries).toMatchObject([
            {
              draftId: "delivered",
              deleteTarget: { hostId: "host", accountId: IDENTITY.id },
            },
          ]);
        } finally {
          await next.dispose();
        }

        if (legacy === "late") {
          const token = "new-owner-token";
          await auth.signIn({ token, refreshToken: "new-refresh" }, IDENTITY);
          const signedBackIn = await registerAccountRetirement(
            auth,
            token,
            options,
          );
          const fresh = send(IDENTITY.id, "written after gap retirement");
          try {
            expect(
              signedBackIn.shared?.undelivered.call(create(fresh), writer)
                .response.kind,
            ).toBe("written");
          } finally {
            await signedBackIn.dispose();
          }
          const restarted = await registerAccountRetirement(
            auth,
            token,
            options,
          );
          try {
            expect(
              restarted.shared?.undelivered.call(
                { kind: "get", key: firstKey },
                writer,
              ).response,
            ).toMatchObject({ kind: "value", value: fresh });
          } finally {
            await restarted.dispose();
          }
        }
      },
      60_000,
    );

    it("serves none of an account's records once its unseen sign-out was dropped", async () => {
      const store = makeStore();
      await store.signIn(
        { token: "a-token", refreshToken: "a-refresh" },
        IDENTITY,
      );
      const before = openState(store);
      await savePick(before, IDENTITY.id);
      // Its last view of the WAL; a read still in flight is superseded, so
      // nothing it reads after A signs out is judged.
      await before.observeAccountRetirements(
        await store.readAccountRetirements(),
      );
      await before.flush();

      // Other accounts sign out while the desktop is closed, evicting A’s receipt.
      await store.deleteIfAccount(IDENTITY.id, undefined);
      await evictClosedDesktopReceipts(store);
      const history = await store.readAccountRetirements();
      expect(
        history.receipts.some(
          ({ accountHash }) =>
            accountHash === credentialAccountHash(IDENTITY.id),
        ),
      ).toBe(false);

      await store.signIn(
        { token: "a-token-again", refreshToken: "a-refresh" },
        IDENTITY,
      );
      // The restarted desktop judges the WAL as its watcher delivers it.
      const restarted = openState(store);
      await restarted.load();
      await restarted.observeAccountRetirements(
        await store.readAccountRetirements(),
      );
      await restarted.flush();
      expect(await savedPick(restarted, IDENTITY.id, {})).toBeNull();
    }, 60_000);

    it("serves none of an account's records when an older writer last rewrote the WAL", async () => {
      const store = makeStore();
      await store.signIn(
        { token: "a-token", refreshToken: "a-refresh" },
        IDENTITY,
      );
      const before = openState(store);
      await savePick(before, IDENTITY.id);
      await before.observeAccountRetirements(
        await store.readAccountRetirements(),
      );
      await before.flush();
      await store.deleteIfAccount(IDENTITY.id, undefined);
      await evictClosedDesktopReceipts(store);
      await store.signIn(
        { token: "a-token-again", refreshToken: "a-refresh" },
        IDENTITY,
      );
      // A released writer rebuilds only the core fields.
      const metaPath = `${credentialsPath()}.meta.json`;
      const sidecar: unknown = JSON.parse(readFileSync(metaPath, "utf8"));
      if (sidecar === null || typeof sidecar !== "object")
        throw new Error("no credentials WAL");
      const olderWrite = Object.fromEntries(
        Object.entries(sidecar).filter(([field]) =>
          ["epoch", "lastMutation", "mtimeFloorMs", "pending"].includes(field),
        ),
      );
      writeFileSync(metaPath, JSON.stringify(olderWrite));

      const restarted = openState(store);
      await restarted.load();
      await restarted.observeAccountRetirements(
        await store.readAccountRetirements(),
      );
      await restarted.flush();
      expect(await savedPick(restarted, IDENTITY.id, {})).toBeNull();
    }, 60_000);

    it("imports none of an account's Local Storage once its unseen sign-out was dropped", async () => {
      const store = makeStore();
      await store.signIn(
        { token: "a-token", refreshToken: "a-refresh" },
        IDENTITY,
      );
      // A keeps its picks only in Local Storage; main holds no file for it.
      await store.deleteIfAccount(IDENTITY.id, undefined);
      await evictClosedDesktopReceipts(store);
      await store.signIn(
        { token: "a-token-again", refreshToken: "a-refresh" },
        IDENTITY,
      );

      const restarted = openState(store);
      await restarted.load();
      await restarted.observeAccountRetirements(
        await store.readAccountRetirements(),
      );
      await restarted.flush();
      const bucket = { [key]: JSON.stringify(pick) };
      expect(await savedPick(restarted, IDENTITY.id, bucket)).toBeNull();
      await restarted.flush();
      // Retired, A starts over: its old bucket is never imported.
      expect(await savedPick(restarted, IDENTITY.id, bucket)).toBeNull();
      expect(await savedPick(openState(store), IDENTITY.id, bucket)).toBeNull();
    }, 60_000);

    it("keeps an account's records when every dropped receipt was judged", async () => {
      const store = makeStore();
      await store.signIn(
        { token: "a-token", refreshToken: "a-refresh" },
        IDENTITY,
      );
      const state = openState(store);
      await savePick(state, IDENTITY.id);

      // The desktop is open and judges each sign-out as the WAL records it.
      for (const user of others) {
        await signOtherOut(store, user);
        await state.observeAccountRetirements(
          await store.readAccountRetirements(),
        );
        await state.flush();
      }
      expect(
        (await store.readAccountRetirements()).evictedThrough,
      ).toBeGreaterThan(0);

      expect(await savedPick(state, IDENTITY.id, {})).toEqual(pick);
      expect(await savedPick(openState(store), IDENTITY.id, {})).toEqual(pick);
    }, 60_000);
  });

  it("retires an unimported email bucket for a signed-out account while another account is mounted", async () => {
    const writer = makeStore();
    const token = "legacy-owner";
    await writer.signIn({ token, refreshToken: "fixture-refresh" }, IDENTITY);
    await waitForCredentialReserve(credentialsPath());
    const observer = makeStore();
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
      await writer.delete(undefined);
      await writer.signIn(
        { token: "other-session", refreshToken: "other-refresh" },
        other,
      );
      await observer.reconcileAccountRetirements();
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

  it("declines the legacy email bucket on cold upgrade after an offline desktop sign-out", async () => {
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
        records: { [fixture.key]: { value: null } },
        retiredEmailKeys: expect.arrayContaining([fixture.key]),
      });
    } finally {
      await fixture.dispose();
    }
  });

  it.each([
    "switch and logout",
    "replacement observed",
    "local sign-in save",
    "replacement verified first",
  ] as const)(
    "reconciles a coalesced credential history (%s)",
    async (scenario) => {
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
      const watcher = new FileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory, listener) => {
          captured.resolve(listener);
          return watch(directory, () => undefined);
        },
      });
      stores.push(watcher);
      if (scenario === "switch and logout") {
        await watcher.reconcileAccountRetirements();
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
      } else {
        expect((await watcher.get())?.token).toBe(a1);
      }
      const fixture = await registerAccountRetirement(watcher, a1, undefined);
      try {
        const signingKey = createSigningKey(
          "retirement-verification",
          "bearer",
        );
        const replacementToken = signingKey.sign(
          userBearerClaims(IDENTITY.id, Date.now() + 60_000),
        );
        restoreFetch();
        restoreFetch = installFetch(() =>
          Promise.resolve(jwksResponse([signingKey.publicJwk])),
        );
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
        if (scenario === "switch and logout") {
          await writer.signIn(
            { token: "watch-history-b", refreshToken: "new-refresh" },
            b,
          );
          await writer.delete(undefined);
        } else {
          await writer.delete(undefined);
          const tokens = {
            token: replacementToken,
            refreshToken: "new-refresh",
          };
          if (scenario === "local sign-in save") {
            await expect(
              fixture.invoke(
                RunnerHostInvoke.authTokenStoreSignIn,
                tokens,
                IDENTITY,
              ),
            ).resolves.toBe("saved");
            expect(fixture.admissions.current().admissionId).toBeGreaterThan(
              oldAdmission,
            );
          } else {
            await writer.signIn(tokens, IDENTITY);
          }
        }
        if (
          scenario === "switch and logout" ||
          scenario === "replacement observed"
        ) {
          const next = Promise.withResolvers<TokenStoreChange>();
          const stop = watcher.subscribe(next.resolve);
          try {
            const deliver = await captured.promise;
            const changedPath =
              scenario === "switch and logout"
                ? credentialsRetirementsPath(credentialsPath())
                : credentialsPath();
            deliver("change", basename(changedPath));
            expect((await next.promise).present).toBe(
              scenario !== "switch and logout",
            );
            await fixture.state.flush();
          } finally {
            stop();
          }
        }

        if (scenario === "switch and logout") {
          expect(fixture.session.get().status).toBe("signed-out");
          expect(existsSync(path(IDENTITY.id))).toBe(true);
          expect(existsSync(path(b.id))).toBe(false);
          expect(
            fixture.fanOuts.filter(
              (event) => event.channel === RunnerHostEvent.authAccountRetired,
            ),
          ).toEqual([
            {
              channel: RunnerHostEvent.authAccountRetired,
              payload: {
                accountHash: createHash("sha256")
                  .update(b.id)
                  .digest("hex")
                  .slice(0, 16),
              },
            },
          ]);
          expect(
            (await fixture.readAccount())?.records[fixture.key]?.value,
          ).toEqual(fixture.picks);
          return;
        }
        if (scenario === "replacement observed") {
          expect(existsSync(path(IDENTITY.id))).toBe(false);
        }
        const replacement = {
          status: "signed-in",
          token: replacementToken,
          profile: {
            userId: IDENTITY.id,
            userName: IDENTITY.name,
            email: IDENTITY.email,
          },
          credentialVersion: 0,
        } as const;
        await expect(
          fixture.invoke(RunnerHostInvoke.authSessionSet, replacement),
        ).resolves.toMatchObject({ outcome: "accepted" });
        expect(fixture.admissions.current().admissionId).toBeGreaterThan(
          oldAdmission,
        );
        expect(fixture.session.get().token).toBe(replacementToken);
        expect(
          fixture.fanOuts.filter(
            (event) => event.channel === RunnerHostEvent.authAccountRetired,
          ),
        ).toEqual([
          {
            channel: RunnerHostEvent.authAccountRetired,
            payload: {
              accountHash: createHash("sha256")
                .update(IDENTITY.id)
                .digest("hex")
                .slice(0, 16),
            },
          },
        ]);
        const load = async (): Promise<unknown> =>
          await fixture.invoke(RunnerHostInvoke.desktopStateLoadAccount, {
            requestId: "replacement-load",
            admissionId: fixture.admissions.current().admissionId,
            accountId: IDENTITY.id,
            importReport: { kind: "complete", values: {} },
            emailImport: null,
          });
        const first = await load();
        const current =
          typeof first === "object" &&
          first !== null &&
          "kind" in first &&
          first.kind === "stale"
            ? await load()
            : first;
        expect(current).toMatchObject({
          kind: "loaded",
          records: { [fixture.key]: { value: null } },
        });
        expect(fixture.admissions.current().admissionId).toBeGreaterThan(
          oldAdmission,
        );
        await expect(
          fixture.invoke(RunnerHostInvoke.desktopStateSetItem, {
            requestId: "departed-view-edit",
            admissionId: oldAdmission,
            id: { key: fixture.key, accountId: IDENTITY.id },
            value: fixture.picks,
          }),
        ).rejects.toThrow(/not bound under this admission/);
        const newPick = { version: 1, state: { harness: "replacement-pick" } };
        await fixture.invoke(RunnerHostInvoke.desktopStateSetItem, {
          requestId: "replacement-edit",
          admissionId: fixture.admissions.current().admissionId,
          id: { key: fixture.key, accountId: IDENTITY.id },
          value: newPick,
        });
        await fixture.state.flush();

        const fresh = new DesktopStateService({
          directory: join(homeDir, "desktop-state"),
          routes: DESKTOP_STATE_ROUTES,
          fs: nodeDesktopStateFs,
          clock: new FakeClock(0),
          logger: new RecordingLogger(),
          readAccountRetirements: () => watcher.readAccountRetirements(),
        });
        const read = await fresh.loadAccount({
          requestId: "replacement-after-restart",
          accountId: IDENTITY.id,
          importReport: { kind: "complete", values: {} },
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
        expect(read?.records[fixture.key]?.value).toEqual(newPick);
        expect(existsSync(path(b.id))).toBe(true);
      } finally {
        await fixture.dispose();
      }
    },
    60_000,
  );

  it("resolves the env-scoped cliCredentialsPath (never slot-scoped)", () => {
    const path = credentialsPath();
    expect(path).toBe(
      join(homeDir, ".traycer", "cli", ENVIRONMENT, "credentials"),
    );
    // Smoke: constructing the store does not throw and targets that path.
    const store = makeStore();
    expect(store).toBeDefined();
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
      const store = makeStore();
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

      expect(await makeStore().get()).toBeNull();
      expect((await store.readAccountRetirements()).receipts).toEqual([]);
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
      expect((await store.readAccountRetirements()).receipts).toEqual([]);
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
    expect((await store.readAccountRetirements()).receipts).toEqual([]);
  });

  it("does not return an unavailable replacement from a pending cancellation", async () => {
    const store = makeStore();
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
      expect((await store.readAccountRetirements()).receipts).toEqual([]);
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
    const { FileTokenStore: IsolatedFileTokenStore } =
      await import("../file-token-store");
    const store = new IsolatedFileTokenStore({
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
      const desktopStore = new FileTokenStore({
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
    "a second store observing the undo unlink %s finalization publishes no retirement",
    async (delivery) => {
      const writer = makeStore();
      await writer.signIn(
        { token: "undo-token", refreshToken: "undo-refresh" },
        IDENTITY,
      );
      await waitForCredentialReserve(credentialsPath());
      const deliver = Promise.withResolvers<void>();
      if (delivery === "before") deliver.resolve();
      const watcher = new FileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory, listener) =>
          watch(directory, (event, filename) => {
            void deliver.promise.then(() => listener(event, filename));
          }),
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
        if (delivery === "after") {
          finalize.resolve();
          await expect(undo).resolves.toBe("deleted");
          deliver.resolve();
        }
        await expect(absent.promise).resolves.toMatchObject({ present: false });
        expect(removed).toEqual([]);
      } finally {
        finalize.resolve();
        deliver.resolve();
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
      const writer = new FileTokenStore({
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
      const startObservation = Promise.withResolvers<void>();
      let allowEvent = true;
      const watcher = new FileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory, listener) =>
          watch(directory, (event, filename) => {
            if (allowEvent)
              void startObservation.promise.then(() =>
                listener(event, filename),
              );
          }),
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
          allowEvent = false;
          missingRead.resolve();
          await continueRead.promise;
        };
        startObservation.resolve();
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
        startObservation.resolve();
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
        // the delete. Lock polling and journal retry timers still run.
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
      expect((await store.readAccountRetirements()).receipts).toEqual([]);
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

  // A sign-out marker that cannot be written no longer blocks sign-out, and
  // the account's records are still retired: the receipt is in the WAL.
  it.each([
    "in the app",
    "by the CLI while the app runs",
    "by the CLI while the app is closed",
  ] as const)(
    "retires an account signed out %s past an unwritable sign-out marker",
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
      const removed =
        Promise.withResolvers<RemovedAccountCredentials["accountRetirement"]>();
      const stop = app.onCredentialRemoved(({ accountRetirement }) => {
        removed.resolve(accountRetirement);
      });

      try {
        if (where === "in the app") {
          expect((await app.deleteIfAccount(IDENTITY.id, undefined)).kind).toBe(
            "deleted",
          );
        } else {
          if (where === "by the CLI while the app is closed") app.dispose();
          expect((await cli.signOut(null, undefined)).outcome).toBe("deleted");
        }
        const accountHash = credentialAccountHash(IDENTITY.id);
        if (where !== "by the CLI while the app is closed") {
          expect(await removed.promise).toMatchObject({ accountHash });
        }

        // The next launch reads the same receipt from the WAL.
        const receipts = (await makeStore().readAccountRetirements()).receipts;
        expect(receipts).toEqual([expect.objectContaining({ accountHash })]);
      } finally {
        stop();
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
    expect((await store.readAccountRetirements()).receipts).toEqual([]);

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
   * Replaces a test that asserted `subscribe` "never fires". It does fire:
   * the watcher is installed in the constructor and deliberately notifies on
   * SELF-writes as well as external ones (see the contract note on
   * `FileTokenStore` and on `subscribe` itself), so the old assertion only
   * held while the 50 ms debounce had not yet elapsed - i.e. it was a race
   * that a fast machine won. CI lost it: `expected 1 to be +0`. The suite
   * already knew better one screen down, where a sibling test drains "the
   * self-write emit from signIn" before asserting on a delete.
   *
   * What is actually worth pinning is the unsubscribe contract, and it is
   * pinned without any sleep: a SECOND live listener acts as a positive
   * acknowledgement that a post-unsubscribe write travelled the whole real
   * path (fs.watch delivery -> debounce -> read -> fan-out). Once the probe
   * has observed that event, the unsubscribed listener demonstrably had its
   * chance and did not fire. Sleeping past 50 ms instead would not work:
   * `fs.watch` delivery itself has no upper bound, and the debounce only
   * starts once the watcher callback runs.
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
    // Two sequential WATCHER_DELIVERY_TIMEOUT_MS waits: give the test itself
    // headroom above their sum, or Vitest's 5s default per-test timeout aborts
    // the test before either wait's own (longer) deadline can take effect.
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

    it.each(["warm", "first read", "credential becomes unreadable"] as const)(
      "publishes the named retirement before announcing a successor under contention (%s)",
      async (view) => {
        const notices: Array<(event: string, file: string) => void> = [];
        const writer = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory) => watch(directory, () => undefined),
        });
        stores.push(writer);
        expect(await writer.get()).toBeNull();
        await waitForCredentialReserve(credentialsPath());
        const watcher = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory, listener) => {
            notices.push(listener);
            return watch(directory, () => undefined);
          },
        });
        stores.push(watcher);
        expect(await watcher.get()).toBeNull();
        await writer.signIn(
          { token: "before-logout", refreshToken: "fixture-refresh" },
          IDENTITY,
        );
        if (view !== "first read")
          expect((await watcher.get())?.token).toBe("before-logout");
        await writer.delete(undefined);
        await writer.signIn(
          { token: "after-logout", refreshToken: "fixture-refresh" },
          IDENTITY,
        );
        const lock = await acquireCredentialsLock({
          lockPath: credentialsPath() + ".lock",
          reason: "other writer",
          waitMs: 2_000,
          pollIntervalMs: 50,
          signal: null,
        });
        if (!lock.acquired) throw new Error("Credential lock was not acquired");
        const order: string[] = [];
        const updated = Promise.withResolvers<void>();
        const unavailable = Promise.withResolvers<void>();
        const stopHistory = watcher.onAccountRetirements((history) => {
          if (history?.receipts.length === 1) order.push("retirement");
        });
        const stopChange = watcher.subscribe((change) => {
          if (change.present) {
            order.push("successor");
            updated.resolve();
          } else {
            order.push("unavailable");
            unavailable.resolve();
          }
        });
        let restoreTimer: () => void = () => undefined;
        try {
          if (view === "first read")
            expect((await watcher.get())?.token).toBe("after-logout");
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const retries = trackCredentialWatchRetries();
          restoreTimer = retries.dispose;
          const [deliver] = notices;
          deliver("rename", basename(credentialsPath()));
          await vi.advanceTimersByTimeAsync(50);
          const backoff = await retries.next();
          expect(backoff).toBe(1_000);
          expect(order).toEqual([]);
          if (view === "credential becomes unreadable") {
            const path = credentialsPath();
            const bytes = readFileSync(path, "utf8");
            writeFileSync(path, "{");
            deliver("rename", basename(path));
            await vi.advanceTimersByTimeAsync(50);
            await unavailable.promise;
            await expect(watcher.get()).rejects.toThrow(
              "credentials file is unavailable",
            );
            expect(order).toEqual(["unavailable"]);
            writeFileSync(path, bytes);
          }
          if (view !== "credential becomes unreadable") {
            // Another notification can arrive while the lock is still busy.
            deliver("rename", basename(credentialsPath()));
            await vi.advanceTimersByTimeAsync(50);
            expect((await watcher.getSettledSignIn())?.token).toBe(
              "after-logout",
            );
            expect(order).toEqual([]);
          }
          await lock.handle.release();
          await advanceCredentialWatchRetry(backoff);
          await updated.promise;
          expect(order).toEqual([
            ...(view === "credential becomes unreadable"
              ? ["unavailable"]
              : []),
            "retirement",
            "successor",
          ]);
        } finally {
          restoreTimer();
          vi.useRealTimers();
          stopChange();
          stopHistory();
          await lock.handle.release();
        }
      },
      WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
    );

    it.each(["lock contention", "unreadable journal"] as const)(
      "keeps a completed watch observation publishable across a get with %s",
      async (fault) => {
        const notices: Array<(event: string, file: string) => void> = [];
        const writer = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory) => watch(directory, () => undefined),
        });
        stores.push(writer);
        await waitForCredentialReserve(credentialsPath());
        const watcher = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory, listener) => {
            notices.push(listener);
            return watch(directory, () => undefined);
          },
        });
        stores.push(watcher);
        await writer.signIn(
          { token: "before-logout", refreshToken: "fixture-refresh" },
          IDENTITY,
        );
        expect((await watcher.get())?.token).toBe("before-logout");
        await writer.delete(undefined);
        await writer.signIn(
          { token: "after-logout", refreshToken: "fixture-refresh" },
          IDENTITY,
        );

        const path = credentialsPath();
        const lockPath = path + ".lock";
        const journalPath = credentialsRetirementsPath(path);
        const update = Promise.withResolvers<void>();
        const order: string[] = [];
        const historyPublications = vi.fn();
        watcher.onAccountRetirements(historyPublications);
        watcher.onAccountRetirements((history) => {
          if (history?.receipts.length === 1) order.push("retirement");
        });
        watcher.subscribe((change) => {
          if (change.present) {
            order.push("successor");
            update.resolve();
          }
        });
        const observation = pauseCompletedWatchObservation(path);
        const [deliver] = notices;
        try {
          observation.deliver(() => deliver("rename", basename(path)));
          await observation.captured;
          if (fault === "unreadable journal") {
            diskWriteFault.beforeRead = (file) => {
              if (file === journalPath)
                throw Object.assign(new Error("journal unavailable"), {
                  code: "EIO",
                });
            };
            expect((await watcher.get())?.token).toBe("after-logout");
            expect(order).toEqual([]);
          } else {
            const lock = await acquireCredentialsLock({
              lockPath,
              reason: "other writer",
              waitMs: 2_000,
              pollIntervalMs: 50,
              signal: null,
            });
            if (!lock.acquired)
              throw new Error("Credential lock was not acquired");
            try {
              expect((await watcher.get())?.token).toBe("after-logout");
              expect(historyPublications).not.toHaveBeenCalled();
              expect(order).toEqual([]);
            } finally {
              await lock.handle.release();
            }
          }
        } finally {
          observation.resume();
        }
        await update.promise;
        expect(order).toEqual(["retirement", "successor"]);
      },
      60_000,
    );

    it("keeps a credential first served during contention when an older absence resumes", async () => {
      const notify = Promise.withResolvers<() => void>();
      const writer = new FileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory) => watch(directory, () => undefined),
      });
      stores.push(writer);
      const other = { ...IDENTITY, id: "retired-before-observation" };
      await writer.signIn(
        { token: "outgoing", refreshToken: "fixture-refresh" },
        other,
      );
      await writer.delete(undefined);
      await waitForCredentialReserve(credentialsPath());
      const watcher = new FileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory, listener) => {
          notify.resolve(() => listener("rename", basename(credentialsPath())));
          return watch(directory, () => undefined);
        },
      });
      stores.push(watcher);
      expect(await watcher.get()).toBeNull();
      const state = await registerAccountRetirement(
        watcher,
        "successor",
        undefined,
      );
      await state.state.loadAccountRetirements();
      const removal = vi.fn();
      const change = vi.fn();
      const history = vi.fn();
      const path = credentialsPath();
      const lockPath = path + ".lock";
      const observation = pauseCompletedWatchObservation(path);
      try {
        const deliver = await notify.promise;
        observation.deliver(deliver);
        await observation.captured;
        watcher.onCredentialRemoved(removal);
        watcher.onAccountRetirements(history);
        await writer.signIn(
          { token: "successor", refreshToken: "fixture-refresh" },
          IDENTITY,
        );
        const lock = await acquireCredentialsLock({
          lockPath,
          reason: "defer retirement evidence",
          waitMs: 2_000,
          pollIntervalMs: 50,
          signal: null,
        });
        if (!lock.acquired) throw new Error("Credential lock was not acquired");
        try {
          expect((await watcher.get())?.token).toBe("successor");
          expect(history).not.toHaveBeenCalled();
          // Joining the watch lane under contention leaves it as the only
          // reader able to publish the history it proved before the handoff.
          watcher.subscribe(change);
          observation.resume();
          expect((await watcher.getSettledSignIn())?.token).toBe("successor");
          expect(history).toHaveBeenCalledExactlyOnceWith({
            evictedThrough: 0,
            receipts: [
              expect.objectContaining({
                accountHash: credentialAccountHash(other.id),
              }),
            ],
          });
        } finally {
          await lock.handle.release();
        }
        expect(removal).not.toHaveBeenCalled();
        expect(change).not.toHaveBeenCalledWith(
          expect.objectContaining({ present: false }),
        );
        expect((await state.readAccount())?.records[state.key]?.value).toEqual(
          state.picks,
        );
      } finally {
        observation.resume();
        await state.dispose();
      }
    }, 60_000);

    it.each([
      "undone",
      "signed out during a transient journal read error",
      "signed out during a transient journal rename error",
    ] as const)(
      "does not retire the previous account when an unseen successor is %s",
      async (removal) => {
        const writer = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory) => watch(directory, () => undefined),
        });
        await waitForCredentialReserve(credentialsPath());
        const notify = Promise.withResolvers<() => void>();
        const watcher = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory, listener) => {
            notify.resolve(() =>
              listener("rename", basename(credentialsPath())),
            );
            return watch(directory, () => undefined);
          },
        });
        stores.push(writer, watcher);
        await writer.signIn(
          { token: "previous", refreshToken: "fixture-refresh" },
          IDENTITY,
        );
        expect((await watcher.get())?.token).toBe("previous");
        const state = await registerAccountRetirement(
          watcher,
          "previous",
          undefined,
        );
        try {
          await writer.signIn(
            { token: "successor", refreshToken: "fixture-refresh" },
            { ...IDENTITY, id: "other-user" },
          );
          const lock = await acquireCredentialsLock({
            lockPath: credentialsPath() + ".lock",
            reason: "defer retirement evidence",
            waitMs: 2_000,
            pollIntervalMs: 50,
            signal: null,
          });
          if (!lock.acquired)
            throw new Error("Credential lock was not acquired");
          try {
            expect((await watcher.get())?.token).toBe("successor");
          } finally {
            await lock.handle.release();
          }
          if (removal === "undone") {
            expect(await writer.deleteIfToken("successor")).toBe("deleted");
          } else {
            const path = credentialsRetirementsPath(credentialsPath());
            let journalReads = 0;
            let journalRenames = 0;
            let faultInjected = false;
            const ioError = Object.assign(
              new Error("transient journal error"),
              {
                code: "EIO",
              },
            );
            if (
              removal === "signed out during a transient journal read error"
            ) {
              diskWriteFault.beforeRead = (file) => {
                // Skip the recovery preamble and fault the named prepare's first read.
                if (file === path && ++journalReads === 2) {
                  faultInjected = true;
                  throw ioError;
                }
              };
            } else {
              diskWriteFault.beforeRename = (file) => {
                if (file === path && ++journalRenames === 1) {
                  faultInjected = true;
                  throw ioError;
                }
              };
            }
            const retryScheduled = Promise.withResolvers<void>();
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            const setTimer = globalThis.setTimeout;
            const timer = vi
              .spyOn(globalThis, "setTimeout")
              .mockImplementation((callback, delay, ...args) => {
                if (faultInjected && delay === 20) retryScheduled.resolve();
                return setTimer(callback, delay, ...args);
              });
            try {
              const deletion = writer.deleteIfAccount(
                "other-user",
                "successor",
              );
              // A mutation without the retry may finish without setting a timer.
              await Promise.race([retryScheduled.promise, deletion]);
              await vi.advanceTimersByTimeAsync(20);
              expect(await deletion).toMatchObject({
                kind: "deleted",
                accountId: "other-user",
              });
            } finally {
              diskWriteFault.beforeRead = null;
              diskWriteFault.beforeRename = null;
              timer.mockRestore();
              vi.useRealTimers();
            }
            if (removal === "signed out during a transient journal read error")
              expect(journalReads).toBeGreaterThan(2);
            expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
              receipts: [{ accountHash: credentialAccountHash("other-user") }],
              pending: null,
            });
          }
          const receipts =
            removal === "undone"
              ? []
              : [
                  expect.objectContaining({
                    accountHash: credentialAccountHash("other-user"),
                  }),
                ];
          const changed = Promise.withResolvers<TokenStoreChange>();
          const published =
            Promise.withResolvers<CredentialRetirementHistory>();
          const onHistory = vi.fn(
            (history: CredentialRetirementHistory | null) => {
              if (history !== null) published.resolve(history);
            },
          );
          watcher.onAccountRetirements(onHistory);
          watcher.subscribe(changed.resolve);
          const deliver = await notify.promise;
          if (removal === "undone") {
            const holder = await acquireCredentialsLock({
              lockPath: credentialsPath() + ".lock",
              reason: "defer history after undo",
              waitMs: 2_000,
              pollIntervalMs: 50,
              signal: null,
            });
            if (!holder.acquired)
              throw new Error("Credential lock was not acquired");
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            try {
              deliver();
              await vi.advanceTimersByTimeAsync(50);
              expect((await changed.promise).present).toBe(false);
              expect(onHistory).not.toHaveBeenCalled();
              await holder.handle.release();
              await advanceCredentialWatchRetry(1_000);
              expect((await published.promise).receipts).toEqual(receipts);
            } finally {
              vi.useRealTimers();
              await holder.handle.release();
            }
          } else {
            deliver();
            expect((await changed.promise).present).toBe(false);
            expect(onHistory).toHaveBeenCalledWith(
              expect.objectContaining({ receipts }),
            );
          }
          expect(
            (await state.readAccount())?.records[state.key]?.value,
          ).toEqual(state.picks);
          expect((await watcher.readAccountRetirements()).receipts).toEqual(
            receipts,
          );
        } finally {
          await state.dispose();
        }
      },
      60_000,
    );

    it("reports unavailable retirement evidence when sign-in holds an unresolved intent", async () => {
      const store = new FileTokenStore({
        environment: ENVIRONMENT,
        authnBaseUrl: AUTHN_BASE_URL,
        watchImpl: (directory) => watch(directory, () => undefined),
      });
      stores.push(store);
      await store.signIn(
        { token: "previous", refreshToken: "fixture-refresh" },
        IDENTITY,
      );
      const journalPath = credentialsRetirementsPath(credentialsPath());
      writeFileSync(
        journalPath,
        JSON.stringify({
          receipts: [],
          evictedThrough: 0,
          pending: {
            accountHash: credentialAccountHash(IDENTITY.id),
            epoch: 2 ** 24,
            id: "00000000-0000-4000-8000-000000000001",
          },
        }),
      );
      const histories: Array<CredentialRetirementHistory | null> = [];
      const removed = vi.fn();
      store.onAccountRetirements((history) => histories.push(history));
      store.onCredentialRemoved(removed);
      expect(
        await store.signIn(
          { token: "successor", refreshToken: "fixture-refresh" },
          IDENTITY,
        ),
      ).toBe("saved");
      expect(histories).toEqual([null]);
      expect(removed).not.toHaveBeenCalled();
      await expect(store.readAccountRetirements()).rejects.toThrow(
        "unresolved",
      );
    }, 60_000);

    it.each(["transient", "persistent"] as const)(
      "handles a single real logout notice through a %s post-ENOENT WAL error",
      async (fault) => {
        const writer = new FileTokenStore({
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

        await waitForCredentialReserve(credentialsPath());
        const path = credentialsPath();
        const metaPath = `${path}.meta.json`;
        const notice = Promise.withResolvers<() => void>();
        const initialNotice = Promise.withResolvers<() => void>();
        let captured = false;
        const store = new FileTokenStore({
          environment: ENVIRONMENT,
          authnBaseUrl: AUTHN_BASE_URL,
          watchImpl: (directory, listener) => {
            initialNotice.resolve(() => listener("change", basename(path)));
            return watch(directory, (event, filename) => {
              if (captured || filename !== basename(path) || existsSync(path))
                return;
              captured = true;
              notice.resolve(() => listener(event, filename));
            });
          },
        });
        stores.push(store);
        expect((await store.get())?.token).toBe(token);
        // The first get can return the pair before the retirement lock is available.
        // Wait for an authoritative present observation before exercising the absence.
        const observed = Promise.withResolvers<TokenStoreChange>();
        const stopInitial = store.subscribe((change) =>
          observed.resolve(change),
        );
        (await initialNotice.promise)();
        expect((await observed.promise).present).toBe(true);
        stopInitial();

        const fixture = await registerAccountRetirement(
          store,
          token,
          undefined,
        );
        const changes: TokenStoreChange[] = [];
        const delivered = Promise.withResolvers<TokenStoreChange>();
        const stopWatch = store.subscribe((change) => {
          changes.push(change);
          delivered.resolve(change);
        });
        const readOrder: string[] = [];
        const attempts: number[] = [];
        let sawAbsence = false;
        let restoreTimer: () => void = () => undefined;
        try {
          expect(
            (await fixture.readAccount())?.records[fixture.key]?.value,
          ).toEqual(fixture.picks);
          await writer.delete(undefined);
          expect(existsSync(path)).toBe(false);
          const deliver = await notice.promise;
          vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
          const retries = trackCredentialWatchRetries();
          restoreTimer = retries.dispose;
          diskWriteFault.afterReadError = (file, error) => {
            if (file === path) {
              expect(error).toMatchObject({ code: "ENOENT" });
              readOrder.push("absence");
              sawAbsence = true;
            }
            return Promise.resolve();
          };
          diskWriteFault.beforeRead = (file) => {
            if (file !== metaPath) return;
            readOrder.push("wal");
            if (!sawAbsence) return;
            sawAbsence = false;
            attempts.push(Date.now());
            if (fault === "persistent" || attempts.length === 1) {
              throw Object.assign(new Error("WAL read failure"), {
                code: "EIO",
              });
            }
          };
          deliver();
          await vi.advanceTimersByTimeAsync(50);
          const firstRetry = await retries.next();
          expect(firstRetry).toBe(1_000);
          expect(attempts).toHaveLength(1);
          expect(readOrder.slice(0, 3)).toEqual(["wal", "absence", "wal"]);
          expect(changes).toEqual([]);
          expect(fixture.session.get().token).toBe(token);

          await advanceCredentialWatchRetry(firstRetry);
          if (fault === "persistent") {
            const secondRetry = await retries.next();
            expect(secondRetry).toBe(2_000);
            expect(attempts).toHaveLength(2);
            expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(
              firstRetry,
            );
            await advanceCredentialWatchRetry(secondRetry);
            expect(await retries.next()).toBe(4_000);
            expect(attempts).toHaveLength(3);
            expect(attempts[2] - attempts[1]).toBeGreaterThanOrEqual(
              secondRetry,
            );
            expect(changes).toEqual([]);
            expect(fixture.session.get()).toMatchObject({
              status: "signed-in",
              token,
            });
            // The watcher still can't classify the absence. A separate
            // account admission can read the committed receipt and clear its files.
            // Its real lock may wait for the writer's reserve replenishment.
            restoreTimer();
            restoreTimer = () => undefined;
            vi.useRealTimers();
            const retired = await fixture.readAccount();
            expect(retired?.records[fixture.key]?.value).toBeNull();
            expect(retired?.retiredKeys).toContain(fixture.key);
            expect(fixture.session.get().token).toBe(token);
          } else {
            expect((await delivered.promise).present).toBe(false);
            expect(attempts).toHaveLength(2);
            expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(
              firstRetry,
            );
            expect(fixture.session.get()).toMatchObject({
              status: "signed-out",
              token: null,
            });
            await fixture.state.flush();
            expect(changes).toEqual([
              { present: false, userId: null, revision: expect.any(Number) },
            ]);
            const retired = await fixture.readAccount();
            expect(retired?.records[fixture.key]?.value).toBeNull();
            expect(retired?.retiredKeys).toContain(fixture.key);
          }
        } finally {
          stopWatch();
          store.dispose();
          diskWriteFault.beforeRead = null;
          diskWriteFault.afterReadError = null;
          restoreTimer();
          vi.useRealTimers();
          await fixture.dispose();
        }
      },
      WATCHER_DELIVERY_TIMEOUT_MS + TEST_TIMEOUT_BUFFER_MS,
    );

    it(
      "debounce coalesces a burst of external writes into one emit",
      async () => {
        // The debounce runs on a fake clock and the test delivers the watch
        // events itself, so the whole burst lands inside one debounce window
        // however long each write's real I/O takes. Through a real watcher a
        // slow runner delivered the three writes' events more than a window
        // apart, and each one emitted. Real watcher delivery is covered by the
        // cases above. Only `setTimeout` is faked: the writes stamp real mtimes.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const watchListeners: Array<
          (event: string, filename: string | Buffer | null) => void
        > = [];
        const store = new FileTokenStore({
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

        // A burst of rapid renames through the protocol write primitive, each
        // followed by the event the watcher reports for it.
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
  });
});
