import { HostDelivery } from "../host-delivery";
import { DirectoryIssue } from "@traycer-clients/shared/host-client/ordered-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import { directoryLogin } from "../../host/registered-host-list";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileTokenStore } from "../../auth/file-token-store";
import { RECONNECT_MAX_BACKOFF_MS } from "@traycer/protocol/host-transport/remote/config";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
  type HostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import { hostTokenSessionKey } from "@traycer-clients/shared/auth/host-token-store";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { SESSION_CAPABILITY_CREDENTIAL_UPDATE } from "@traycer/protocol/host-transport/mux";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostToken } from "@traycer-clients/shared/auth/host-token-store";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { createRemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { RemoteMuxTestPeer } from "@traycer-clients/shared/host-transport/__tests__/remote-mux-test-peer";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { createDesktopHostTokenSource } from "../../../renderer-shell/desktop-host-tokens";
import {
  NO_ISSUED_HOST_TOKEN_ERA,
  type HostTokenBridgeChange,
  type HostTokensBridgeSurface,
} from "../../../ipc-contracts/host-token-types";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import { startHostTokenRenewals } from "@traycer-clients/shared/auth/host-token-renewals";
import {
  DEFAULT_REFRESH_LEAD_MS,
  DEFAULT_REFRESH_MIN_DELAY_MS,
} from "@traycer-clients/shared/auth/token-refresh-scheduler";
import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import { registerAuthIpc } from "../auth-ipc";
import {
  RunnerIpcBridge,
  type IpcAuthTokenStore,
  type IpcHostLifecycle,
  type IpcManagedWindow,
} from "../runner-ipc-bridge";
import {
  buildStoredCredentials,
  FakeAuthTokenStore,
} from "./fake-auth-token-store";
import { FakeHostController } from "./fake-host-controller";

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

type InvokeHandler = (
  event: unknown,
  ...args: unknown[]
) => unknown | Promise<unknown>;

const handlers = vi.hoisted(() => new Map<string, InvokeHandler>());
const syncListeners = vi.hoisted(
  () =>
    new Map<
      string,
      (event: { returnValue: unknown }, ...args: unknown[]) => void
    >(),
);

const pendingStorePath = vi.hoisted(() => ({ path: "" }));

vi.mock("@traycer/protocol/config/paths", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/paths")>();
  return {
    ...actual,
    cliCredentialsPath: (environment: string): string =>
      environment === "pending-pass-fixture"
        ? pendingStorePath.path
        : actual.cliCredentialsPath(environment),
  };
});

vi.mock("electron", () => ({
  app: { getVersion: (): string => "1.0.0", getPath: (): string => "/tmp" },
  ipcMain: {
    handle: (channel: string, handler: InvokeHandler): void => {
      handlers.set(channel, handler);
    },
    on: (
      channel: string,
      listener: (event: { returnValue: unknown }, ...args: unknown[]) => void,
    ): void => {
      syncListeners.set(channel, listener);
    },
    removeHandler: vi.fn(),
    removeListener: vi.fn(),
  },
  shell: {},
}));

/** The lifecycle `registerAuthIpc` never reads: a bridge needs one to exist. */
class IdleHost extends EventEmitter implements IpcHostLifecycle {
  readonly pidMetadataFile = "/tmp/idle-host/pid.json";
  readonly identityEnrollmentFile = "/tmp/idle-host/enrollment.json";
  readonly isDisposed = false;
  getSnapshot(): null {
    return null;
  }
  notifyRespawning(): void {}
  async reloadSnapshotFromDisk(): Promise<null> {
    return null;
  }
  noteEndpointAnswered(): void {}
  ensureWatcherInstalled(): void {}
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  async getRecentLogTail(): Promise<null> {
    return null;
  }
}

const window: IpcManagedWindow = {
  isDestroyed: () => false,
  isFocused: () => true,
  isVisible: () => true,
  show: (): void => {},
  focus: (): void => {},
  webContents: { send: (): void => {} },
};

/** The single-window shell's one trusted renderer (web contents id 0). */
const RENDERER = {
  sender: Object.assign(new EventEmitter(), { id: 0 }),
  senderFrame: { parent: null },
};

const TOKEN_B1 = { token: "token-of-b", expiresAtMs: 9_000_000_000 };
const TOKEN_A1 = { token: "token-a-host-1", expiresAtMs: 9_000_000_000 };
const TOKEN_A2 = { token: "token-a-host-2", expiresAtMs: 9_000_000_000 };

function bearerForFamily(familyId: string): string {
  const payload = Buffer.from(JSON.stringify({ familyId })).toString(
    "base64url",
  );
  return `header.${payload}.signature`;
}

async function heldTokens(): Promise<HostTokenSource> {
  const tokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => Promise.resolve({ kind: "no-sign-in" }),
    signIn: null,
    now: () => Date.now(),
  });
  await tokens.adopt(
    "user-a",
    "host-1",
    TOKEN_A1,
    tokens.era("user-a"),
    () => true,
  );
  await tokens.adopt(
    "user-a",
    "host-2",
    TOKEN_A2,
    tokens.era("user-a"),
    () => true,
  );
  await tokens.adopt(
    "user-b",
    "host-1",
    TOKEN_B1,
    tokens.era("user-b"),
    () => true,
  );
  return tokens;
}

function registerFor(
  tokens: HostTokenSource,
  signedInUserId: string | null,
): RunnerIpcBridge {
  return registerForWindow(tokens, signedInUserId, window);
}

function registerForWindow(
  tokens: HostTokenSource,
  signedInUserId: string | null,
  target: IpcManagedWindow,
): RunnerIpcBridge {
  return registerWithStore(
    tokens,
    new FakeAuthTokenStore(async () =>
      signedInUserId === null
        ? null
        : buildStoredCredentials(signedInUserId, "sign-in-token"),
    ),
    target,
  );
}

function registerWithStore(
  tokens: HostTokenSource,
  authTokenStore: IpcAuthTokenStore,
  target: IpcManagedWindow,
): RunnerIpcBridge {
  const bridge = new RunnerIpcBridge({
    host: new IdleHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    hostTokens: tokens,
    authTokenStore,
    window: target,
  });
  registerAuthIpc(bridge);
  return bridge;
}

function snapshot(): unknown {
  const handler = handlers.get(RunnerHostInvoke.hostTokensSnapshot);
  if (handler === undefined) throw new Error("snapshot handler not registered");
  return handler(RENDERER);
}

beforeEach(() => {
  handlers.clear();
  syncListeners.clear();
});

afterEach(() => {
  handlers.clear();
  syncListeners.clear();
  clearHostKeyPinStore();
  processReleasedHosts.forgetAll();
});

describe("the hostTokensSnapshot handler", () => {
  it("holds saved passes while a watched sign-in can still roll back", async () => {
    const dir = await mkdtemp(join(tmpdir(), "desktop-pending-pass-"));
    pendingStorePath.path = join(dir, "credentials");
    const store = new FileTokenStore({
      environment: "pending-pass-fixture",
      authnBaseUrl: "https://auth.example",
      watchImpl: undefined,
    });
    const userId = "user-a";
    const oldFamily = "departing-family";
    const newFamily = "replacement-family";
    const original = buildStoredCredentials(userId, bearerForFamily(oldFamily));
    const replacement = buildStoredCredentials(
      userId,
      bearerForFamily(newFamily),
    );
    const memory = createMemoryHostTokenPersistence();
    const hostId = "computer";
    const tokens = createHostTokenSource({
      persistence: {
        load: () => memory.load(),
        update: (change) => memory.update(change),
        writeSession: async (_userId, _familyId, change) => ({
          table: await memory.update(change),
          current: true,
        }),
      },
      mint: () => Promise.resolve({ kind: "ok", token: TOKEN_A1 }),
      signIn: () => original.token,
      now: () => 0,
    });
    await store.signIn(original, original.user);
    await store.acceptVerifiedSignIn(original.token, () => 1);
    await tokens.obtain(userId, hostId, false, { signal: null, owner: null });
    const bridge = registerWithStore(tokens, store, window);
    const read = vi.spyOn(store, "get");
    const passExists = async (): Promise<boolean> =>
      (await memory.load())
        .get(hostTokenSessionKey(userId, oldFamily))
        ?.has(hostId) === true;
    const flushCleanup = async (): Promise<void> => {
      await invokeHandler(RunnerHostInvoke.hostTokensForgetUser)(
        RENDERER,
        userId,
      );
    };
    try {
      await flushCleanup();
      expect(await passExists()).toBe(true);
      const readsBeforeSave = read.mock.calls.length;
      await store.signIn(replacement, replacement.user);
      await vi.waitFor(() =>
        expect(read.mock.calls.length).toBeGreaterThan(readsBeforeSave),
      );
      expect((await store.get())?.token === replacement.token).toBe(true);
      await flushCleanup();
      expect(await passExists()).toBe(true);

      const cancelled = await invokeHandler(
        RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
      )(RENDERER, userId, replacement.token);
      expect(cancelled).toMatchObject({ kind: "kept" });
      expect((await store.get())?.token === original.token).toBe(true);
      expect(await passExists()).toBe(true);

      await store.signIn(replacement, replacement.user);
      await flushCleanup();
      expect(await passExists()).toBe(true);
      const snapshot = {
        status: "signed-in" as const,
        token: replacement.token,
        profile: {
          userId,
          userName: replacement.user.name,
          email: replacement.user.email,
        },
        credentialVersion: 0,
      };
      await store.acceptVerifiedSignIn(replacement.token, () => {
        const generation = bridge.authSession.beginCredentialSet(snapshot);
        return bridge.authSession.setVerified(snapshot, generation) ? 1 : null;
      });
      await vi.waitFor(async () => expect(await passExists()).toBe(false));
    } finally {
      bridge.dispose();
      // The directory stays with the run's temp root: a disposed store can still finish a write into it.
    }
  });

  it("retires the captured old family and keeps the returned family's pass after a late sign-out", async () => {
    const userId = "user-a";
    const hostId = "host-1";
    const oldFamilyId = "family-before-return";
    const returnedFamilyId = "family-after-return";
    let activeBearer = bearerForFamily(oldFamilyId);
    const memory = createMemoryHostTokenPersistence();
    const mintedTokens = [
      { token: "old-family-pass", expiresAtMs: 9_000_000_000 },
      { token: "returned-family-pass", expiresAtMs: 9_000_000_000 },
    ];
    const tokens = createHostTokenSource({
      persistence: {
        load: () => memory.load(),
        update: (change) => memory.update(change),
        writeSession: async (_userId, _familyId, change) => ({
          table: await memory.update(change),
          current: true,
        }),
      },
      mint: async () => {
        const token = mintedTokens.shift();
        if (token === undefined) throw new Error("unexpected host-token mint");
        return { kind: "ok", token };
      },
      signIn: () => activeBearer,
      now: () => 0,
    });
    await expect(
      tokens.obtain(userId, hostId, false, { signal: null, owner: null }),
    ).resolves.toEqual({
      kind: "ok",
      token: { token: "old-family-pass", expiresAtMs: 9_000_000_000 },
    });
    const oldPartition = hostTokenSessionKey(userId, oldFamilyId);
    expect((await memory.load()).get(oldPartition)?.get(hostId)?.token).toBe(
      "old-family-pass",
    );

    let activeCredentials = buildStoredCredentials(userId, activeBearer);
    const authTokenStore = new FakeAuthTokenStore(
      async () => activeCredentials,
    );
    const bridge = registerWithStore(tokens, authTokenStore, window);
    try {
      await vi.waitFor(() => expect(authTokenStore.readSettledCount).toBe(1));

      activeBearer = bearerForFamily(returnedFamilyId);
      activeCredentials = buildStoredCredentials(userId, activeBearer);
      await expect(
        tokens.obtain(userId, hostId, false, { signal: null, owner: null }),
      ).resolves.toEqual({
        kind: "ok",
        token: { token: "returned-family-pass", expiresAtMs: 9_000_000_000 },
      });
      expect(tokens.current(userId, hostId)?.token).toBe(
        "returned-family-pass",
      );

      const forgetSession = tokens.forgetSession;
      if (forgetSession === undefined)
        throw new Error("session-scoped source must expose forgetSession");
      let cleanup: Promise<void> | undefined;
      const forgetSpy = vi
        .spyOn(tokens, "forgetSession")
        .mockImplementation((departingUserId, familyId) => {
          cleanup = forgetSession(departingUserId, familyId);
          return cleanup;
        });
      authTokenStore.emit({ present: true, userId, revision: 1 });
      await vi.waitFor(() =>
        expect(forgetSpy).toHaveBeenCalledWith(userId, oldFamilyId),
      );
      const awaitedCleanup = cleanup;
      if (awaitedCleanup === undefined)
        throw new Error("the family watcher did not start cleanup");
      await awaitedCleanup;

      expect((await memory.load()).has(oldPartition)).toBe(false);
      expect(tokens.current(userId, hostId)?.token).toBe(
        "returned-family-pass",
      );
      await expect(snapshot()).resolves.toEqual({
        userId,
        era: tokens.era(userId),
        tokens: [
          {
            hostId,
            token: {
              token: "returned-family-pass",
              expiresAtMs: 9_000_000_000,
            },
          },
        ],
      });

      const readsBeforeLateSignOut = authTokenStore.readSettledCount;
      authTokenStore.emit({ present: false, userId: null, revision: 2 });
      await vi.waitFor(() =>
        expect(authTokenStore.readSettledCount).toBe(
          readsBeforeLateSignOut + 1,
        ),
      );
      expect(forgetSpy).toHaveBeenCalledTimes(1);
      await expect(snapshot()).resolves.toMatchObject({
        userId,
        tokens: [{ hostId, token: { token: "returned-family-pass" } }],
      });

      await expect(
        invokeHandler(RunnerHostInvoke.hostTokensForgetUser)(RENDERER, userId),
      ).resolves.toEqual({ era: tokens.era(userId) });
      await expect(snapshot()).resolves.toMatchObject({
        userId,
        tokens: [{ hostId, token: { token: "returned-family-pass" } }],
      });
    } finally {
      bridge.dispose();
    }
  });

  it("answers the tokens main holds for the person signed in there, and no one else's", async () => {
    const tokens = await heldTokens();
    registerFor(tokens, "user-a");

    const reply = await snapshot();

    expect(reply).toEqual({
      userId: "user-a",
      era: tokens.era("user-a"),
      tokens: [
        { hostId: "host-1", token: TOKEN_A1 },
        { hostId: "host-2", token: TOKEN_A2 },
      ],
    });
  });

  it("answers no token and no person while no one is signed in, though main holds some", async () => {
    const tokens = await heldTokens();
    registerFor(tokens, null);

    await expect(snapshot()).resolves.toEqual({
      userId: null,
      era: NO_ISSUED_HOST_TOKEN_ERA,
      tokens: [],
    });
  });
});

/** A source whose table writes can be held, as a slow disk would. */
function sourceWithHoldableWrites(): {
  readonly source: HostTokenSource;
  readonly writes: () => number;
  /** Holds every write from now on, until `release`. */
  readonly hold: () => void;
  /** Holds only the next write; later writes pass, until `release`. */
  readonly holdNextWrite: () => void;
  readonly release: () => void;
} {
  const inner = createMemoryHostTokenPersistence();
  let writes = 0;
  let holding = false;
  let holdingNext = false;
  let release: () => void = () => undefined;
  let gate = Promise.resolve();
  const source = createHostTokenSource({
    persistence: {
      load: () => inner.load(),
      update: async (change) => {
        writes += 1;
        if (holding || holdingNext) {
          holdingNext = false;
          await gate;
        }
        return inner.update(change);
      },
    },
    mint: () => Promise.resolve({ kind: "no-sign-in" }),
    signIn: null,
    now: () => Date.now(),
  });
  const newGate = (): void => {
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  return {
    source,
    writes: () => writes,
    hold: () => {
      holding = true;
      newGate();
    },
    holdNextWrite: () => {
      holdingNext = true;
      newGate();
    },
    release: () => {
      holding = false;
      release();
    },
  };
}

function adoptHandler(): InvokeHandler {
  const handler = handlers.get(RunnerHostInvoke.hostTokensAdopt);
  if (handler === undefined) throw new Error("adopt handler not registered");
  return handler;
}

describe("the hostTokensAdopt handler", () => {
  const HELD = { token: "held-host-token", expiresAtMs: 9_000_000_000 };
  const SENT = { token: "sent-host-token", expiresAtMs: 9_000_000_000 };

  it("keeps the held token and announces nothing when main observes another host process between the window's send and the write", async () => {
    const hostId = "host-adopt-replaced-before-write";
    const rig = sourceWithHoldableWrites();
    const tokens = rig.source;
    await tokens.adopt(
      "user-a",
      hostId,
      HELD,
      tokens.era("user-a"),
      () => true,
    );
    processReleasedHosts.observeInstance(hostId, "100");
    registerFor(tokens, "user-a");
    const announced: string[] = [];
    tokens.subscribe((change) => announced.push(change.hostId));
    const writesBeforeSend = rig.writes();
    rig.hold();

    const adopting = adoptHandler()(
      RENDERER,
      "user-a",
      hostId,
      SENT,
      tokens.era("user-a"),
      { observed: "100" },
    );
    await vi.waitFor(() => expect(rig.writes()).toBe(writesBeforeSend + 1));
    processReleasedHosts.observeInstance(hostId, "200");
    rig.release();
    await adopting;

    expect(tokens.current("user-a", hostId)).toEqual(HELD);
    expect(announced).toEqual([]);
  });

  it("stores the token main was sent for the same host process, and the retired attempt's relay leg dials nothing with it, when the window retires the attempt after the send", async () => {
    const hostId = "host-adopt-attempt-retired-after-send";
    const rig = sourceWithHoldableWrites();
    const main = rig.source;
    processReleasedHosts.observeInstance(hostId, "100");
    const ipc = registerFor(main, "user-a");
    await admitWindow(ipc, hostId, "ab".repeat(32), undefined);
    const bridge: HostTokensBridgeSurface = {
      era: (userId) => main.era(userId),
      signIn: (userId) => main.signInKey(userId),
      signInEndsAt: (userId) => main.signInEndsAt(userId),
      obtain: async () => ({
        outcome: { kind: "no-sign-in" },
        era: 0,
        held: false,
        recorded: false,
        signIn: null,
      }),
      renew: async () => ({ renewal: { kind: "no-sign-in" }, era: 0 }),
      adopt: async (userId, hostId, token, expectedEra, owner) => {
        // Main's real handler, over the same arguments the IPC carries.
        const reply: unknown = await adoptHandler()(
          RENDERER,
          userId,
          hostId,
          token,
          expectedEra,
          owner,
        );
        return {
          era: Reflect.get(Object(reply), "era"),
          kept: Reflect.get(Object(reply), "kept") === true,
        };
      },
      forgetUser: async (userId) => ({ era: main.era(userId) }),
      snapshot: async () => ({
        userId: null,
        era: NO_ISSUED_HOST_TOKEN_ERA,
        tokens: [],
      }),
      subscribe: () => ({ dispose: () => undefined }),
    };
    const windowTokens = createDesktopHostTokenSource(bridge);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grant: "relay-pass",
              role: "client",
              expires_in: 300,
              session_grant: "minted-host-token",
              session_grant_expires_in: 3_600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reports: string[] = [];
    const socketsCreated: string[] = [];
    vi.useFakeTimers();
    rig.hold();
    const built = createRemoteHostTransport({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId: "user-a",
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: ipc.options.authnBaseUrl,
      hostPublicKey: "ab".repeat(32),
      hostPqPublicKey: null,
      bearer: () => ({
        getBearerToken: () => "sign-in-token",
        identity: { userId: "user-a" },
      }),
      hostTokens: windowTokens,
      door: null,
      showsNobodySignedIn: false,
      onState: (_hostId, state) => reports.push(state),
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: defineVersionedRpcRegistry({}),
      streamRegistry: defineVersionedStreamRpcRegistry({}),
      webSocketFactory: {
        create: (url) => {
          socketsCreated.push(url);
          throw new Error("the retired attempt must dial nothing");
        },
      },
      requestId: () => "req-1",
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (built === null) throw new Error("expected a built remote transport");
    try {
      built.session.start();
      await vi.waitFor(() => expect(rig.writes()).toBe(1));

      built.session.close();
      retireAllRemoteSessions();
      rig.release();

      await vi.waitFor(() =>
        expect(main.current("user-a", hostId)?.token).toBe("minted-host-token"),
      );
      // Past the longest redial backoff: no later dial or report either.
      await vi.advanceTimersByTimeAsync(RECONNECT_MAX_BACKOFF_MS);
      expect(socketsCreated).toEqual([]);
      expect(reports).toEqual([]);
    } finally {
      vi.useRealTimers();
      retireAllRemoteSessions();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});

/** What main's registered sync handler answers the trusted window. */
function readSync(channel: string, ...args: unknown[]): unknown {
  const listener = syncListeners.get(channel);
  if (listener === undefined) throw new Error(`${channel} not registered`);
  const event: typeof RENDERER & { returnValue: unknown } = {
    ...RENDERER,
    returnValue: null,
  };
  listener(event, ...args);
  return event.returnValue;
}

function invokeHandler(channel: string): InvokeHandler {
  const handler = handlers.get(channel);
  if (handler === undefined) throw new Error(`${channel} not registered`);
  return handler;
}

/**
 * One window's source over `main`, through main's real handlers: what the
 * window asks and adopts crosses as the IPC carries it, and every change main
 * announces reaches the window as the bridge's change event.
 */
function windowOverMain(main: HostTokenSource): HostTokenSource {
  let onChange: ((change: HostTokenBridgeChange) => void) | null = null;
  main.subscribe(({ userId, hostId, replaced }) => {
    onChange?.({
      userId,
      hostId,
      token: main.current(userId, hostId),
      era: main.era(userId),
      replaced,
    });
  });
  return createDesktopHostTokenSource({
    ...windowBridge(main),
    subscribe: (next) => {
      onChange = next;
      return { dispose: () => undefined };
    },
  });
}

function windowBridge(
  main: HostTokenSource,
): Omit<HostTokensBridgeSurface, "subscribe"> {
  return {
    era: (userId) => main.era(userId),
    signIn: (userId) => main.signInKey(userId),
    signInEndsAt: (userId) => {
      const endsAt = readSync(RunnerHostSync.hostTokensSignInEndsAt, userId);
      return typeof endsAt === "number" ? endsAt : null;
    },
    obtain: async (userId, hostId, fresh, expectedEra, owner) => {
      const reply: unknown = await invokeHandler(
        RunnerHostInvoke.hostTokensObtain,
      )(RENDERER, userId, hostId, fresh, expectedEra, owner);
      return {
        outcome: Reflect.get(Object(reply), "outcome"),
        held: Reflect.get(Object(reply), "held") === true,
        recorded: Reflect.get(Object(reply), "recorded") === true,
        signIn: Reflect.get(Object(reply), "signIn"),
        era: Reflect.get(Object(reply), "era"),
      };
    },
    renew: async (userId) => ({
      renewal: { kind: "already-current" },
      era: main.era(userId),
    }),
    adopt: async (userId, hostId, token, expectedEra, owner) => {
      const reply: unknown = await invokeHandler(
        RunnerHostInvoke.hostTokensAdopt,
      )(RENDERER, userId, hostId, token, expectedEra, owner);
      return {
        kept: Reflect.get(Object(reply), "kept") === true,
        era: Reflect.get(Object(reply), "era"),
      };
    },
    forgetUser: async (userId) => {
      await main.forgetUser(userId);
      return { era: main.era(userId) };
    },
    snapshot: async () => ({
      userId: null,
      era: NO_ISSUED_HOST_TOKEN_ERA,
      tokens: [],
    }),
  };
}

async function admitWindow(
  bridge: RunnerIpcBridge,
  hostId: string,
  publicKey: string,
  revision: string | undefined,
) {
  bridge.authSession.setVerified(
    {
      status: "signed-in",
      token: "sign-in-token",
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
      credentialVersion: 0,
    },
    bridge.authSession.beginSet(),
  );
  const login = directoryLogin(bridge.authSession);
  if (!login) throw new Error("missing login");
  const list = async (registrationRevision: string | undefined) => {
    const read = new DirectoryIssue(
      hostRegistryUrl(bridge.options.authnBaseUrl),
      {
        authority: login.authority,
        current: () => true,
        info: () => undefined,
      },
      false,
    );
    const result = await read.accept([
      {
        hostId,
        publicKey,
        pqPublicKey: null,
        ...(registrationRevision ? { registrationRevision } : {}),
        owner: { kind: "user", id: "user-a" },
        displayName: null,
        platform: null,
        kind: "personal",
        updatePolicy: "manual",
        createdAt: "2026-01-01T00:00:00.000Z",
        status: {
          connectivity: "connectable",
          viewerReachability: "ok",
          clientCloud: "ok",
          updateState: "current",
          appVersion: null,
          lastSeenAt: null,
        },
      },
    ]);
    read.finish();
    expect("lookup" in result && result.lookup(hostId).kind).toBe("present");
  };
  await list(revision);
  return list;
}

describe("a desktop session's token handoff", () => {
  const userId = "user-a";
  const hostId = "session-computer";
  const owner = { kind: "user", id: userId } as const;
  const publicKey = "ab".repeat(32);
  const registry = hostRegistryUrl("http://localhost:5005");

  async function rig(mode: "memory" | "legacy" | "numbered") {
    const inner = createMemoryHostTokenPersistence();
    const entered = Promise.withResolvers<void>();
    const save = Promise.withResolvers<void>();
    const publish = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<void>();
    const mint = vi.fn(() =>
      Promise.resolve({ kind: "ok" as const, token: TOKEN_A1 }),
    );
    const update: HostTokenPersistence["update"] = async (change) => {
      entered.resolve();
      await save.promise;
      const result = await inner.update(change);
      saved.resolve();
      await publish.promise;
      return result;
    };
    let tail = Promise.resolve();
    const main = createHostTokenSource({
      persistence: {
        load: () => inner.load(),
        update,
        writeSession:
          mode === "memory"
            ? undefined
            : async (_user, _family, change) => {
                const transaction = tail.then(() => update(change));
                tail = transaction.then(() => undefined);
                return { current: true, table: await transaction };
              },
      },
      mint,
      signIn: () =>
        mode === "memory" ? "sign-in-token" : bearerForFamily("test-family"),
      now: () => 1_000_000,
    });
    let deliver: (change: HostTokenBridgeChange) => void = () => undefined;
    const messages: HostTokenBridgeChange[] = [];
    const bridge = registerWithStore(
      main,
      new FakeAuthTokenStore(async () =>
        buildStoredCredentials(userId, "sign-in-token"),
      ),
      {
        ...window,
        webContents: {
          mainFrame: RENDERER.senderFrame,
          send(channel, payload) {
            if (
              channel === RunnerHostEvent.hostTokensChange &&
              isBridgeChange(payload)
            ) {
              messages.push(payload);
              deliver(payload);
            }
          },
        },
      },
    );
    const fanOut = vi.spyOn(bridge, "fanOut");
    const revision = mode === "legacy" ? undefined : "7";
    const list = await admitWindow(bridge, hostId, publicKey, revision);
    const remote = {
      registry,
      publicKey,
      pqPublicKey: null,
      ...(revision === undefined
        ? { owner: null }
        : { owner, registrationRevision: revision }),
    };
    let wanted = true;
    const sessionCurrent = Object.assign(() => wanted, { remote });
    const frame = createDesktopHostTokenSource({
      ...windowBridge(main),
      subscribe(next) {
        deliver = next;
        return { dispose: () => undefined };
      },
      snapshot: async () => {
        const reply = await invokeHandler(RunnerHostInvoke.hostTokensSnapshot)(
          RENDERER,
          "session",
        );
        return {
          userId,
          era: main.era(userId),
          tokens: [],
          guarded: Reflect.get(Object(reply), "guarded") === true,
        };
      },
    });
    await frame.whenLoaded();
    const adopt = () =>
      frame.adopt(userId, hostId, TOKEN_A1, frame.era(userId), sessionCurrent);
    const obtain = () =>
      frame.obtain(userId, hostId, true, {
        signal: null,
        owner: { hostId, observed: null },
        observedNow: () => null,
        sessionCurrent,
      });
    return {
      main,
      mint,
      frame,
      messages,
      fanOut,
      remote,
      entered: entered.promise,
      saved: saved.promise,
      save: save.resolve,
      publish: publish.resolve,
      inner,
      list,
      obtain,
      adopt,
      retire: () => {
        wanted = false;
      },
    };
  }

  it.each(["adopt", "obtain"] as const)(
    "keeps a window-only retirement out of the originating document (%s)",
    async (operation) => {
      const r = await rig("memory");
      const result = r[operation]();
      await r.entered;
      r.retire();
      r.save();
      r.publish();
      expect(await result).toEqual(
        operation === "adopt" ? false : { kind: "superseded" },
      );
      expect(r.main.current(userId, hostId)).toEqual(TOKEN_A1);
      expect(r.messages).toEqual([]);
      expect(r.frame.current(userId, hostId)).toBeNull();
      await r.main.adopt(
        userId,
        "other",
        TOKEN_A2,
        r.main.era(userId),
        () => true,
      );
      expect(r.messages).toMatchObject([{ hostId: "other", token: TOKEN_A2 }]);
    },
  );

  it.each(["before save", "before publication"] as const)(
    "checks main's same-key registration again %s",
    async (stage) => {
      const r = await rig("memory");
      const result = r.obtain();
      await r.entered;
      if (stage === "before publication") {
        r.save();
        await r.saved;
      }
      await r.list("19");
      r.save();
      r.publish();
      expect(await result).toEqual({ kind: "superseded" });
      expect(r.main.current(userId, hostId)).toBeNull();
      expect(r.messages).toEqual([]);
      expect(await r.obtain()).toEqual({ kind: "superseded" });
      expect(r.mint).toHaveBeenCalledTimes(1);
      expect((await r.inner.load()).get(userId)?.get(hostId)).toEqual(
        stage === "before save" ? undefined : TOKEN_A1,
      );
    },
  );

  it("checks the owner, registry and keys against main before minting", async () => {
    const r = await rig("memory");
    r.save();
    r.publish();
    for (const change of [
      { owner: { kind: "team" as const, id: "team", name: "Team" } },
      { registry: "https://another.example/api/v3/hosts" },
      { publicKey: "bc".repeat(32) },
      { pqPublicKey: "not-the-current-key" },
    ]) {
      const answer = await r.frame.obtain(userId, hostId, true, {
        signal: null,
        owner: { hostId, observed: null },
        observedNow: () => null,
        sessionCurrent: Object.assign(() => true, {
          remote: { ...r.remote, ...change },
        }),
      });
      expect(answer).toEqual({ kind: "superseded" });
    }
    expect(r.mint).not.toHaveBeenCalled();
  });

  it("keeps another caller's own result when the first session retires", async () => {
    const r = await rig("memory");
    const starter = r.obtain();
    const joining = r.frame.obtain(userId, hostId, true, {
      signal: null,
      owner: { hostId, observed: null },
      observedNow: () => null,
      sessionCurrent: Object.assign(() => true, { remote: r.remote }),
    });
    await r.entered;
    r.retire();
    r.save();
    r.publish();
    expect(await starter).toEqual({ kind: "superseded" });
    expect(await joining).toMatchObject({ kind: "ok", token: TOKEN_A1 });
    expect(r.frame.current(userId, hostId)).toEqual(TOKEN_A1);
    expect(r.mint).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["legacy", false],
    ["numbered", false],
    ["numbered", true],
  ] as const)(
    "keeps a retired joiner from installing a shared mint after the writer reloads (%s, pending navigation=%s)",
    async (mode, navigating) => {
      const r = await rig(mode);
      const writer = {
        sender: Object.assign(new EventEmitter(), { id: 0 }),
        senderFrame: { parent: null },
      };
      if (navigating)
        writer.sender.emit("did-start-navigation", {}, "", false, true);
      const first = invokeHandler(RunnerHostInvoke.hostTokensObtain)(
        writer,
        userId,
        hostId,
        true,
        r.main.era(userId),
        { observed: null, remote: r.remote },
      );
      const joined = r.obtain();
      await r.entered;
      r.save();
      await r.saved;
      writer.sender.emit("did-navigate", {}, "app://index", 200, "OK");
      r.retire();
      r.publish();
      expect(await first).toMatchObject({ outcome: { kind: "superseded" } });
      expect(await joined).toEqual({ kind: "superseded" });
      expect(r.mint).toHaveBeenCalledTimes(1);
      expect(r.main.current(userId, hostId)).toEqual(TOKEN_A1);
      expect(r.messages).toEqual([]);
      expect(r.frame.current(userId, hostId)).toBeNull();
      const delivery = r.fanOut.mock.calls.find(
        ([channel]) => channel === RunnerHostEvent.hostTokensChange,
      )?.[1];
      if (!(delivery instanceof HostDelivery))
        throw new Error("missing sibling delivery");
      expect(delivery.forFrame(writer.senderFrame)).toMatchObject({
        token: TOKEN_A1,
      });
    },
  );

  it("delivers an independently saved matching token even when the adopter retires", async () => {
    const r = await rig("memory");
    const answer = r.adopt();
    await r.entered;
    await r.inner.update(
      () => new Map([[userId, new Map([[hostId, TOKEN_A1]])]]),
    );
    r.save();
    await r.saved;
    r.retire();
    r.publish();
    expect(await answer).toBe(false);
    expect(r.messages).toMatchObject([{ hostId, token: TOKEN_A1 }]);
  });

  it("omits only the original document from the change event", async () => {
    const r = await rig("memory");
    const answer = r.adopt();
    await r.entered;
    RENDERER.sender.emit("did-start-navigation", {}, "", false, true);
    RENDERER.sender.emit("did-fail-load", {}, -3, "ERR_ABORTED");
    r.save();
    r.publish();
    expect(await answer).toBe(true);
    const delivery = r.fanOut.mock.calls.find(
      ([channel]) => channel === RunnerHostEvent.hostTokensChange,
    )?.[1];
    if (!(delivery instanceof HostDelivery))
      throw new Error("missing document delivery");
    const change = {
      hostId,
      userId,
      token: TOKEN_A1,
      era: r.main.era(userId),
      replaced: null,
    };
    expect(delivery.forFrame(RENDERER.senderFrame)).toBeUndefined();
    expect(delivery.forFrame({})).toEqual(change);
    RENDERER.sender.emit("did-navigate", {}, "app://index", 200, "OK");
    expect(delivery.forFrame(RENDERER.senderFrame)).toEqual(change);
  });

  it("lets the live caller take its own reply and sends independent imports to the same frame", async () => {
    const r = await rig("memory");
    const answer = r.adopt();
    await r.entered;
    await r.inner.update(
      () => new Map([[userId, new Map([["other", TOKEN_A2]])]]),
    );
    r.save();
    r.publish();
    expect(await answer).toBe(true);
    expect(r.frame.current(userId, hostId)).toEqual(TOKEN_A1);
    expect(r.messages).toMatchObject([{ hostId: "other", token: TOKEN_A2 }]);
  });
});

/** A host-only token shaped as authn issues it: a JWT whose `iat` says when. */
function issuedAt(label: string, issuedAtSeconds: number): HostToken {
  const payload = Buffer.from(
    JSON.stringify({ iat: issuedAtSeconds, jti: label }),
  ).toString("base64url");
  return { token: `header.${payload}.signature`, expiresAtMs: 9_000_000_000 };
}

describe("a window's renewal of a held token, over main's sign-in", () => {
  it("mints nothing while the sign-in main holds ends with the token, and mints once with the sign-in that replaces it", async () => {
    const hostId = "host-window-renewal";
    // Authn capped the held token at the sign-in's end: both fall due now.
    const endSeconds = Math.floor(
      (Date.now() + DEFAULT_REFRESH_LEAD_MS) / 1000,
    );
    const outgoing = unsignedJwt({ exp: endSeconds });
    const incoming = unsignedJwt({ exp: endSeconds + 4 * 3_600 });
    let signIn = outgoing;
    const sentWith: string[] = [];
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: (_hostId, signInToken) => {
        sentWith.push(signInToken);
        return Promise.resolve({
          kind: "ok",
          token: {
            token: unsignedJwt({ iat: endSeconds, exp: endSeconds + 3_600 }),
            expiresAtMs: Date.now() + 3_600_000,
          },
        });
      },
      signIn: (userId) => (userId === "user-a" ? signIn : null),
      now: () => Date.now(),
    });
    registerFor(main, "user-a");
    const window = windowOverMain(main);
    await window.whenLoaded();
    await main.adopt(
      "user-a",
      hostId,
      {
        token: unsignedJwt({ iat: endSeconds - 3_000, exp: endSeconds }),
        expiresAtMs: endSeconds * 1000,
      },
      main.era("user-a"),
      () => true,
    );
    expect(window.current("user-a", hostId)).not.toBeNull();
    const authListeners = new Set<() => void>();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const stop = startHostTokenRenewals({
      tokens: window,
      userId: () => "user-a",
      localHostId: () => hostId,
      onAuthChanged: (listener) => {
        authListeners.add(listener);
        return () => authListeners.delete(listener);
      },
      onLocalHostChanged: () => () => undefined,
      onSystemResumed: () => () => undefined,
    });

    try {
      // A refresh that has not landed, however long it fails.
      await vi.advanceTimersByTimeAsync(5 * DEFAULT_REFRESH_MIN_DELAY_MS);
      expect(sentWith).toEqual([]);

      signIn = incoming;
      for (const listener of authListeners) listener();
      await vi.advanceTimersByTimeAsync(1);
      expect(sentWith).toEqual([incoming]);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});

describe("a window's copy of what main wrote", () => {
  const OLDER = issuedAt("older", 1_000);
  const NEWER = issuedAt("newer", 2_000);

  it("does not install an adopted token main declined because the host process was replaced before the write", async () => {
    const hostId = "host-window-declined-adopt";
    const rig = sourceWithHoldableWrites();
    processReleasedHosts.observeInstance(hostId, "100");
    registerFor(rig.source, "user-a");
    const window = windowOverMain(rig.source);
    await window.whenLoaded();
    rig.hold();

    const adopting = window.adopt(
      "user-a",
      hostId,
      NEWER,
      window.era("user-a"),
      () => true,
    );
    await vi.waitFor(() => expect(rig.writes()).toBe(1));
    processReleasedHosts.observeInstance(hostId, "200");
    rig.release();

    await expect(adopting).resolves.toBe(false);
    expect(window.current("user-a", hostId)).toBeNull();
    expect(rig.source.current("user-a", hostId)).toBeNull();
  });

  it("does not install a minted token main declined for a host process replaced while its mint ran", async () => {
    const hostId = "host-window-declined-mint";
    const requests: Array<(outcome: HostTokenMintOutcome) => void> = [];
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () =>
        new Promise<HostTokenMintOutcome>((resolve) => {
          requests.push(resolve);
        }),
      signIn: (userId) => (userId === "user-a" ? "sign-in-token" : null),
      now: () => Date.now(),
    });
    processReleasedHosts.observeInstance(hostId, "100");
    registerFor(main, "user-a");
    const window = windowOverMain(main);
    await window.whenLoaded();

    const asking = window.obtain("user-a", hostId, true, {
      signal: null,
      owner: { hostId, observed: "100" },
      observedNow: () => "100",
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    processReleasedHosts.observeInstance(hostId, "200");
    requests[0]({ kind: "ok", token: NEWER });
    await asking;

    expect(main.current("user-a", hostId)).toBeNull();
    expect(window.current("user-a", hostId)).toBeNull();
  });

  it("leaves both windows and main at the later-issued token when the earlier-issued one's adopt reaches main last, for a host only the relay reaches", async () => {
    const hostId = "host-relay-only-two-windows";
    const rig = sourceWithHoldableWrites();
    registerFor(rig.source, "user-a");
    const windowA = windowOverMain(rig.source);
    const windowB = windowOverMain(rig.source);
    await Promise.all([windowA.whenLoaded(), windowB.whenLoaded()]);
    rig.holdNextWrite();

    const earlier = windowA.adopt(
      "user-a",
      hostId,
      OLDER,
      windowA.era("user-a"),
      () => true,
    );
    await vi.waitFor(() => expect(rig.writes()).toBe(1));
    await windowB.adopt(
      "user-a",
      hostId,
      NEWER,
      windowB.era("user-a"),
      () => true,
    );
    rig.release();
    await earlier;

    expect(rig.source.current("user-a", hostId)).toEqual(NEWER);
    expect(windowA.current("user-a", hostId)).toEqual(NEWER);
    expect(windowB.current("user-a", hostId)).toEqual(NEWER);
  });

  it("answers process-replaced and records nothing when the window asks for a host process main no longer observes, and mints for the process the window observes next", async () => {
    const hostId = "host-window-out-of-sync";
    let mints = 0;
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => {
        mints += 1;
        return Promise.resolve({ kind: "ok", token: OLDER });
      },
      signIn: (userId) => (userId === "user-a" ? "sign-in-token" : null),
      now: () => Date.now(),
    });
    // Main observes the replacement before the window does.
    processReleasedHosts.observeInstance(hostId, "process-b");
    registerFor(main, "user-a");
    const window = windowOverMain(main);
    await window.whenLoaded();
    const staleOwner = { hostId, observed: "process-a" };

    await expect(
      window.obtain("user-a", hostId, true, {
        signal: null,
        owner: staleOwner,
        observedNow: () => "process-a",
      }),
    ).resolves.toEqual({ kind: "process-replaced" });
    expect(mints).toBe(0);
    expect(window.lastFailureOf("user-a", staleOwner)).toBeNull();

    const nextOwner = { hostId, observed: "process-b" };
    await expect(
      window.obtain("user-a", hostId, true, {
        signal: null,
        owner: nextOwner,
        observedNow: () => "process-b",
      }),
    ).resolves.toEqual({ kind: "ok", token: OLDER });
    expect(mints).toBe(1);
  });

  it("installs the token main held for a single window's obtain and adopt, as before", async () => {
    const hostId = "host-single-window-guard";
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "ok", token: OLDER }),
      signIn: (userId) => (userId === "user-a" ? "sign-in-token" : null),
      now: () => Date.now(),
    });
    registerFor(main, "user-a");
    const window = windowOverMain(main);
    await window.whenLoaded();

    await expect(
      window.obtain("user-a", hostId, true, { signal: null, owner: null }),
    ).resolves.toEqual({ kind: "ok", token: OLDER });
    expect(window.current("user-a", hostId)).toEqual(OLDER);

    await expect(
      window.adopt("user-a", hostId, NEWER, window.era("user-a"), () => true),
    ).resolves.toBe(true);
    expect(window.current("user-a", hostId)).toEqual(NEWER);
    expect(main.current("user-a", hostId)).toEqual(NEWER);
  });
});

/** An unsigned token with the issue second authn's `iat` carries. */
function tokenIssuedAt(label: string, iatSeconds: number): HostToken {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    token: `${encode({ alg: "none" })}.${encode({ iat: iatSeconds, label })}.`,
    expiresAtMs: 9_000_000_000_000,
  };
}

function isBridgeChange(value: unknown): value is HostTokenBridgeChange {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "userId") === "string" &&
    typeof Reflect.get(value, "hostId") === "string" &&
    typeof Reflect.get(value, "era") === "number"
  );
}

describe("main's broadcast of a kept host-token write", () => {
  const USER = "user-a";
  const HOST = "host-refused-token";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Two windows over main's real handlers and main's real broadcast: every
   * change main announces reaches each window as the payload `fanOut` sent,
   * and what a window asks or snapshots crosses as the IPC carries it.
   */
  function twoWindowsOverMain(main: HostTokenSource): {
    readonly windows: readonly [HostTokenSource, HostTokenSource];
  } {
    const subscribers = new Set<(change: HostTokenBridgeChange) => void>();
    const broadcasting: IpcManagedWindow = {
      ...window,
      webContents: {
        send: (channel: string, payload: unknown): void => {
          if (channel !== RunnerHostEvent.hostTokensChange) return;
          if (!isBridgeChange(payload)) throw new Error("malformed change");
          for (const subscriber of Array.from(subscribers)) subscriber(payload);
        },
      },
    };
    registerForWindow(main, USER, broadcasting);
    const windowOver = (): HostTokenSource =>
      createDesktopHostTokenSource({
        era: (userId) => main.era(userId),
        signIn: (userId) => main.signInKey(userId),
        signInEndsAt: (userId) => main.signInEndsAt(userId),
        obtain: async (userId, hostId, fresh, expectedEra, owner) => {
          const reply: unknown = await invokeHandler(
            RunnerHostInvoke.hostTokensObtain,
          )(RENDERER, userId, hostId, fresh, expectedEra, owner);
          return {
            outcome: Reflect.get(Object(reply), "outcome"),
            held: Reflect.get(Object(reply), "held") === true,
            recorded: Reflect.get(Object(reply), "recorded") === true,
            signIn: Reflect.get(Object(reply), "signIn"),
            era: Reflect.get(Object(reply), "era"),
          };
        },
        renew: async (userId) => ({
          renewal: { kind: "already-current" },
          era: main.era(userId),
        }),
        adopt: async () => ({ kept: false, era: NO_ISSUED_HOST_TOKEN_ERA }),
        forgetUser: async (userId) => ({ era: main.era(userId) }),
        snapshot: async () => {
          const reply: unknown = await invokeHandler(
            RunnerHostInvoke.hostTokensSnapshot,
          )(RENDERER);
          return {
            userId: Reflect.get(Object(reply), "userId"),
            era: Reflect.get(Object(reply), "era"),
            tokens: Reflect.get(Object(reply), "tokens"),
          };
        },
        subscribe: (next) => {
          subscribers.add(next);
          return { dispose: () => subscribers.delete(next) };
        },
      });
    return { windows: [windowOver(), windowOver()] };
  }

  it("makes a sibling window drop the refused token for the older-issued one main kept, as the asking window does", async () => {
    const refused = tokenIssuedAt("refused", 2_000);
    const reissued = tokenIssuedAt("reissued", 1_990);
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      // authn issues the replacement with an earlier issue second (skew).
      mint: () => Promise.resolve({ kind: "ok", token: reissued }),
      signIn: () => "sign-in-token",
      now: () => 1_000_000,
    });
    await main.adopt(USER, HOST, refused, main.era(USER), () => true);
    const { windows } = twoWindowsOverMain(main);
    const [asking, sibling] = windows;
    await Promise.all([asking.whenLoaded(), sibling.whenLoaded()]);
    expect(asking.current(USER, HOST)).toEqual(refused);
    expect(sibling.current(USER, HOST)).toEqual(refused);

    // A host refused the token; the asking window asks for a fresh one.
    const outcome = await asking.obtain(USER, HOST, true, {
      signal: null,
      owner: null,
    });

    expect(outcome).toEqual({ kind: "ok", token: reissued });
    expect(main.current(USER, HOST)).toEqual(reissued);
    expect(asking.current(USER, HOST)).toEqual(reissued);
    expect(sibling.current(USER, HOST)).toEqual(reissued);
  });
});

describe("a window's one announce for a token main wrote and handed it back", () => {
  const USER = "user-a";
  const HOST = "host-one-announce";
  const INITIAL = tokenIssuedAt("initial", 1_000);
  const BEFORE = tokenIssuedAt("before", 1_500);
  const MINTED = tokenIssuedAt("minted", 2_000);
  const AFTER = tokenIssuedAt("after", 3_000);

  afterEach(() => {
    retireAllRemoteSessions();
    vi.unstubAllGlobals();
  });

  /**
   * One window over main's real handlers and real broadcast, holding a relay
   * session to the host. `holdChanges` keeps main's change events from
   * reaching the window until `deliverHeld`, so the reply to the window's own
   * ask can arrive first.
   */
  async function windowWithRelaySession(main: HostTokenSource): Promise<{
    readonly tokens: HostTokenSource;
    readonly peer: RemoteMuxTestPeer;
    readonly holdChanges: () => void;
    readonly deliverHeld: () => void;
    readonly close: () => void;
  }> {
    let holding = false;
    const held: HostTokenBridgeChange[] = [];
    const subscribers = new Set<(change: HostTokenBridgeChange) => void>();
    const deliver = (change: HostTokenBridgeChange): void => {
      for (const subscriber of Array.from(subscribers)) subscriber(change);
    };
    const ipc = registerForWindow(main, USER, {
      ...window,
      webContents: {
        send: (channel: string, payload: unknown): void => {
          if (channel !== RunnerHostEvent.hostTokensChange) return;
          if (!isBridgeChange(payload)) throw new Error("malformed change");
          if (holding) held.push(payload);
          else deliver(payload);
        },
      },
    });
    const tokens = createDesktopHostTokenSource({
      era: (userId) => main.era(userId),
      signIn: (userId) => main.signInKey(userId),
      signInEndsAt: (userId) => main.signInEndsAt(userId),
      obtain: async (userId, hostId, fresh, expectedEra, owner) => {
        const reply: unknown = await invokeHandler(
          RunnerHostInvoke.hostTokensObtain,
        )(RENDERER, userId, hostId, fresh, expectedEra, owner);
        return {
          outcome: Reflect.get(Object(reply), "outcome"),
          held: Reflect.get(Object(reply), "held") === true,
          recorded: Reflect.get(Object(reply), "recorded") === true,
          signIn: Reflect.get(Object(reply), "signIn"),
          era: Reflect.get(Object(reply), "era"),
        };
      },
      renew: async (userId) => ({
        renewal: { kind: "already-current" },
        era: main.era(userId),
      }),
      adopt: async (userId, hostId, token, expectedEra, owner) => {
        const reply: unknown = await invokeHandler(
          RunnerHostInvoke.hostTokensAdopt,
        )(RENDERER, userId, hostId, token, expectedEra, owner);
        return {
          kept: Reflect.get(Object(reply), "kept") === true,
          era: Reflect.get(Object(reply), "era"),
        };
      },
      forgetUser: async (userId) => ({ era: main.era(userId) }),
      snapshot: async () => {
        const reply: unknown = await invokeHandler(
          RunnerHostInvoke.hostTokensSnapshot,
        )(RENDERER);
        return {
          userId: Reflect.get(Object(reply), "userId"),
          era: Reflect.get(Object(reply), "era"),
          tokens: Reflect.get(Object(reply), "tokens"),
        };
      },
      subscribe: (next) => {
        subscribers.add(next);
        return { dispose: () => subscribers.delete(next) };
      },
    });
    await tokens.whenLoaded();

    const peer = new RemoteMuxTestPeer();
    await admitWindow(ipc, HOST, peer.hostPublicKey, undefined);
    peer.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grant: "relay-pass",
              role: "client",
              expires_in: 300,
              session_grant: INITIAL.token,
              session_grant_expires_in: 3_600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    const built = createRemoteHostTransport({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId: HOST,
      userId: USER,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: ipc.options.authnBaseUrl,
      hostPublicKey: peer.hostPublicKey,
      hostPqPublicKey: null,
      bearer: () => ({
        getBearerToken: () => "sign-in-token",
        identity: { userId: USER },
      }),
      hostTokens: tokens,
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: peer.factory,
      requestId: () => "req-one-announce",
      proactiveWakeEligible: false,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (built === null) throw new Error("expected a built remote transport");
    built.session.start();
    await vi.waitFor(() => expect(built.session.isReady()).toBe(true));
    return {
      tokens,
      peer,
      holdChanges: () => {
        holding = true;
      },
      deliverHeld: () => {
        holding = false;
        for (const change of held.splice(0)) deliver(change);
      },
      close: () => built.session.close(),
    };
  }

  it.each([
    { name: "main's change event, then the reply", replyFirst: false },
    { name: "the reply, then main's change event", replyFirst: true },
  ])(
    "announces the token once, and sends the relay session one credential update, for $name",
    async ({ replyFirst }) => {
      const main = createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: () => Promise.resolve({ kind: "ok", token: MINTED }),
        signIn: () => "sign-in-token",
        now: () => 1_000_000,
      });
      const window = await windowWithRelaySession(main);
      try {
        const lastUpdateIs = (token: HostToken) => () =>
          expect(window.peer.credentialUpdates.at(-1)).toEqual({
            bearer: token.token,
          });
        // Whatever the session's own opening sent has landed: a later token
        // is the last update the peer sees, and the peer reads them in order.
        await main.adopt(USER, HOST, BEFORE, main.era(USER), () => true);
        await vi.waitFor(lastUpdateIs(BEFORE));
        const updatesBefore = window.peer.credentialUpdates.length;
        const announced: Array<string | null> = [];
        window.tokens.subscribe(({ userId, hostId }) => {
          if (userId === USER && hostId === HOST)
            announced.push(window.tokens.current(USER, HOST)?.token ?? null);
        });

        if (replyFirst) window.holdChanges();
        const outcome = await window.tokens.obtain(USER, HOST, true, {
          signal: null,
          owner: null,
        });
        window.deliverHeld();

        expect(outcome).toEqual({ kind: "ok", token: MINTED });
        expect(announced).toEqual([MINTED.token]);
        // The update for a later token follows every update the first one
        // caused, so its arrival means no more can come for the first.
        await main.adopt(USER, HOST, AFTER, main.era(USER), () => true);
        await vi.waitFor(lastUpdateIs(AFTER));
        expect(window.peer.credentialUpdates).toHaveLength(updatesBefore + 2);
      } finally {
        window.close();
      }
    },
  );
});

describe("a window's record of a refused mint belongs to the sign-in the mint was sent with", () => {
  const USER = "user-a";
  const HOST = "host-refusal-belongs-to-sign-in";
  const jwtExpiring = (exp: number): string =>
    `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;

  it("is seen by an ask on the same sign-in and by none once main's stored sign-in moved", async () => {
    let stored = jwtExpiring(2_000_000);
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "sign-in-rejected" }),
      signIn: (userId) => (userId === USER ? stored : null),
      now: () => 1_000_000,
    });
    registerFor(main, USER);
    processReleasedHosts.observeInstance(HOST, "process-a");
    const window = windowOverMain(main);
    const owner = { hostId: HOST, observed: "process-a" };

    await expect(
      window.obtain(USER, HOST, true, {
        signal: null,
        owner,
        observedNow: () => "process-a",
      }),
    ).resolves.toEqual({ kind: "sign-in-rejected" });
    expect(window.lastFailureOf(USER, owner)).toBe("sign-in-rejected");

    stored = jwtExpiring(2_100_000);
    expect(window.lastFailureOf(USER, owner)).toBeNull();
  });

  it("shows no refusal of one sign-in once main holds another with the same end", async () => {
    const withEnd = (claim: string): string =>
      `header.${Buffer.from(JSON.stringify({ exp: 2_000_000, iat: claim })).toString("base64url")}.signature`;
    let stored = withEnd("issued-a");
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "sign-in-rejected" }),
      signIn: (userId) => (userId === USER ? stored : null),
      now: () => 1_000_000,
    });
    registerFor(main, USER);
    processReleasedHosts.observeInstance(HOST, "process-a");
    const window = windowOverMain(main);
    const owner = { hostId: HOST, observed: "process-a" };
    await window.obtain(USER, HOST, true, {
      signal: null,
      owner,
      observedNow: () => "process-a",
    });
    expect(window.lastFailureOf(USER, owner)).toBe("sign-in-rejected");

    stored = withEnd("issued-b");

    expect(window.lastFailureOf(USER, owner)).toBeNull();
  });

  it("shows no refusal once an account switch moved main's era before the read", async () => {
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "sign-in-rejected" }),
      signIn: (userId) => (userId === USER ? jwtExpiring(2_000_000) : null),
      now: () => 1_000_000,
    });
    registerFor(main, USER);
    processReleasedHosts.observeInstance(HOST, "process-a");
    const window = windowOverMain(main);
    const owner = { hostId: HOST, observed: "process-a" };
    await window.obtain(USER, HOST, true, {
      signal: null,
      owner,
      observedNow: () => "process-a",
    });
    expect(window.lastFailureOf(USER, owner)).toBe("sign-in-rejected");

    // Another window signs the person out: main's era moves, and this window
    // has not been told when it reads.
    await main.forgetUser(USER);

    expect(window.lastFailureOf(USER, owner)).toBeNull();
  });
});

describe("main's obtain reply says whether main kept the refusal it answers with", () => {
  const USER = "user-a";
  const HOST = "host-reply-records-refusal";
  const jwtExpiring = (exp: number): string =>
    `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;

  it.each([
    {
      name: "the sign-in the mint was sent with is still stored",
      moves: false,
      recorded: true,
    },
    {
      name: "the stored sign-in moved before the refusal came back",
      moves: true,
      recorded: false,
    },
  ])("replies recorded=$recorded when $name", async ({ moves, recorded }) => {
    let stored = jwtExpiring(2_000_000);
    const answers: Array<(outcome: HostTokenMintOutcome) => void> = [];
    const main = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () =>
        new Promise<HostTokenMintOutcome>((resolve) => {
          answers.push(resolve);
        }),
      signIn: (userId) => (userId === USER ? stored : null),
      now: () => 1_000_000,
    });
    registerFor(main, USER);
    processReleasedHosts.observeInstance(HOST, "process-a");

    const replying = invokeHandler(RunnerHostInvoke.hostTokensObtain)(
      RENDERER,
      USER,
      HOST,
      true,
      main.era(USER),
      { observed: "process-a" },
    );
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    if (moves) stored = jwtExpiring(2_100_000);
    answers[0]({ kind: "sign-in-rejected" });
    const reply = await replying;

    expect(Reflect.get(Object(reply), "outcome")).toEqual({
      kind: "sign-in-rejected",
    });
    expect(Reflect.get(Object(reply), "recorded")).toBe(recorded);
  });
});

describe("main's obtain handler answers a mint whose token it could not save", () => {
  const USER = "user-a";
  const jwtExpiring = (exp: number): string =>
    `header.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.signature`;
  const SAVED_TOKEN: HostToken = {
    token: "token-main-could-not-save",
    expiresAtMs: 9_000_000_000,
  };

  /** A main whose first mint answers not-a-member and whose second answers a token it cannot save. */
  function mainWhoseSecondSaveFails(host: string): HostTokenSource {
    const answers: HostTokenMintOutcome[] = [
      { kind: "not-a-member" },
      { kind: "ok", token: SAVED_TOKEN },
    ];
    let mints = 0;
    const persistence = createMemoryHostTokenPersistence();
    const main = createHostTokenSource({
      persistence: {
        load: () => persistence.load(),
        update: (change) =>
          mints >= 2
            ? Promise.reject(new Error("the token could not be saved"))
            : persistence.update(change),
      },
      mint: () => {
        const answer = answers[mints];
        mints += 1;
        return Promise.resolve(answer);
      },
      signIn: (userId) => (userId === USER ? jwtExpiring(2_000_000) : null),
      now: () => 1_000_000,
    });
    registerFor(main, USER);
    processReleasedHosts.observeInstance(host, "process-a");
    return main;
  }

  it("replies unavailable, recorded and not held, instead of rejecting, on the ask after an earlier not-a-member", async () => {
    const host = "host-save-fails-reply";
    const main = mainWhoseSecondSaveFails(host);
    const ask = (): Promise<unknown> =>
      Promise.resolve(
        invokeHandler(RunnerHostInvoke.hostTokensObtain)(
          RENDERER,
          USER,
          host,
          true,
          main.era(USER),
          { observed: "process-a" },
        ),
      );
    const first = await ask();
    expect(Reflect.get(Object(first), "outcome")).toEqual({
      kind: "not-a-member",
    });

    const reply = await ask();

    expect(Reflect.get(Object(reply), "outcome")).toMatchObject({
      kind: "unavailable",
    });
    expect(Reflect.get(Object(reply), "recorded")).toBe(true);
    expect(Reflect.get(Object(reply), "held")).toBe(false);
  });

  it("leaves the window over that handler holding unavailable, not its earlier not-a-member", async () => {
    const host = "host-save-fails-window";
    const main = mainWhoseSecondSaveFails(host);
    const window = windowOverMain(main);
    const owner = { hostId: host, observed: "process-a" };
    const ask = (): Promise<HostTokenMintOutcome> =>
      window.obtain(USER, host, true, {
        signal: null,
        owner,
        observedNow: () => "process-a",
      });

    await expect(ask()).resolves.toEqual({ kind: "not-a-member" });
    expect(window.lastFailureOf(USER, owner)).toBe("not-a-member");

    await expect(ask()).resolves.toMatchObject({ kind: "unavailable" });

    expect(window.lastFailureOf(USER, owner)).toBe("unavailable");
  });
});
