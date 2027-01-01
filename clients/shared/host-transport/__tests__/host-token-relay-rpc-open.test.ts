import { Buffer } from "node:buffer";
import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import type {
  HostListItem,
  HostOwnerPrincipal,
  HostRegistryKind,
} from "@traycer/protocol/host/host-status";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { OPEN_AUTHZ_SESSION_GRANT_VERSION } from "@traycer/protocol/host-transport/mux";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenPersistence,
  type HostTokenMintOutcome,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  createHostTokenFilePersistence,
  hostTokensPath,
} from "@traycer-clients/shared/auth/host-token-file";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NoiseChannel } from "../remote/noise-channel";
import { createRemoteHostTransport } from "../remote/create-remote-transport";
import { retireAllRemoteSessions } from "../remote/active-remote-sessions";
import { RemoteMuxTestPeer } from "./remote-mux-test-peer";
import { HostRpcError } from "../host-messenger";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
} from "../ws-stream-factory";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const USER_ID = "user-relay-open";
const SIGN_IN_TOKEN = "sign-in-relay-open";
const WAIT = { timeout: 10_000, interval: 50 } as const;
const RELAY_URL = "wss://relay.test/attach";
const TEAM_MEMBERSHIP_FATAL: FatalErrorDetails = {
  code: "TEAM_MEMBERSHIP_REQUIRED",
  reason:
    "This account cannot access this computer. Switch accounts to use it.",
  retryable: false,
  incompatibleMethods: null,
  upgradeGuidance: null,
};

function familyBearer(tag: string, familyId: string): string {
  const part = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  return `${part({ alg: "none" })}.${part({
    exp: nowSec + 3_600,
    iat: nowSec,
    jti: tag,
    familyId,
  })}.`;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: (value) => resolvePromise(value) };
}

interface RelayHostCase {
  readonly name: string;
  readonly hostId: string;
  readonly kind: HostRegistryKind;
  readonly owner: HostOwnerPrincipal;
}

const RELAY_HOST_CASES: readonly RelayHostCase[] = [
  {
    name: "personal computer",
    hostId: "relay-personal-computer",
    kind: "personal",
    owner: { kind: "user", id: USER_ID },
  },
  {
    name: "personal sandbox",
    hostId: "relay-personal-sandbox",
    kind: "sandbox",
    owner: { kind: "user", id: USER_ID },
  },
  {
    name: "team computer",
    hostId: "relay-team-computer",
    kind: "machine",
    owner: { kind: "team", id: "team-a", name: "Alpha" },
  },
  {
    name: "team sandbox",
    hostId: "relay-team-sandbox",
    kind: "sandbox",
    owner: { kind: "team", id: "team-a", name: "Alpha" },
  },
];

function directoryEntryFor(testCase: RelayHostCase, peer: RemoteMuxTestPeer) {
  const item: HostListItem = {
    hostId: testCase.hostId,
    displayName: testCase.name,
    platform: "macOS",
    kind: testCase.kind,
    publicKey: peer.hostPublicKey,
    pqPublicKey: peer.hostPqPublicKeyWire,
    createdAt: "2026-11-14T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: null,
    },
    updatePolicy: "manual",
    owner: testCase.owner,
    ...(testCase.kind === "sandbox"
      ? {
          sandboxState: "awake" as const,
          sandboxFrozen: false,
          profile: "agent" as const,
        }
      : {}),
  };
  return hostListItemToDirectoryEntry(item, RELAY_URL);
}

async function expiryRelayHarness(refusals: readonly FatalErrorDetails[]) {
  const peer = new RemoteMuxTestPeer();
  const entry = directoryEntryFor(
    {
      name: "personal computer",
      hostId: "relay-expiry-bound-host",
      kind: "personal",
      owner: { kind: "user", id: USER_ID },
    },
    peer,
  );
  peer.refuseNextOpens(refusals);
  const mintCalls: string[] = [];
  const states: Array<{ readonly hostId: string; readonly kind: string }> = [];
  const hostTokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: (hostId): Promise<HostTokenMintOutcome> => {
      const mintNumber = mintCalls.push(hostId);
      return Promise.resolve({
        kind: "ok",
        token: {
          token: `fresh-relay-host-token-${mintNumber}`,
          expiresAtMs: Date.now() + 60_000,
        },
      });
    },
    signIn: (userId) => (userId === USER_ID ? SIGN_IN_TOKEN : null),
    now: () => Date.now(),
  });
  await hostTokens.adopt(
    USER_ID,
    entry.hostId,
    {
      token: "held-relay-host-token",
      expiresAtMs: Date.now() + 60_000,
    },
    hostTokens.era(USER_ID),
    () => true,
  );
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            grant: "relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: "relay-session-grant",
            session_grant_expires_in: 300,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ),
  );
  const sockets: StreamWebSocketLike[] = [];
  const webSocketFactory: IStreamWebSocketFactory = {
    create: (url, priority) => {
      const socket = peer.factory.create(url, priority);
      sockets.push(socket);
      return socket;
    },
  };
  const transport = createRemoteHostTransport({
    registration: undefined,
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    hostId: entry.hostId,
    userId: USER_ID,
    relayAttachUrl: entry.websocketUrl ?? "",
    authnBaseUrl: "https://authn.test",
    hostPublicKey: entry.publicKey,
    hostPqPublicKey: entry.pqPublicKey ?? null,
    bearer: () => new MutableBearerLease(SIGN_IN_TOKEN, USER_ID),
    hostTokens,
    door: null,
    showsNobodySignedIn: false,
    onState: (hostId, kind) => states.push({ hostId, kind }),
    cloudAuthorized: () => true,
    auth: { revalidateForReconnect: () => Promise.resolve("rotated") },
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory,
    requestId: () => "request-relay-expiry-bound",
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    proactiveWakeEligible: false,
  });
  if (transport === null) throw new Error("remote transport did not build");

  return { entry, hostTokens, mintCalls, peer, sockets, states, transport };
}

/** What a released host says when it refuses the host-only token, and the sign-in, bare. */
const RELEASED_BARE_REFUSAL: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "released-host-token-refusal",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

const RELAY_GRANT_BODY = JSON.stringify({
  grant: "relay-pass",
  role: "client",
  expires_in: 300,
  session_grant: "relay-session-grant",
  session_grant_expires_in: 300,
});

/** `answer` is by 1-based mint call; without `recovers` there is no sign-in refresh, as on desktop main's relay. */
function signInRelayHarness(
  answer: (call: number) => Response | Promise<Response>,
  recovers: boolean,
  opensReleasedWay: () => boolean,
) {
  const peer = new RemoteMuxTestPeer();
  const entry = directoryEntryFor(
    {
      name: "personal computer",
      hostId: "relay-sign-in-refresh-host",
      kind: "personal",
      owner: { kind: "user", id: USER_ID },
    },
    peer,
  );
  const lease = new MutableBearerLease(SIGN_IN_TOKEN, USER_ID);
  let currentLease = lease;
  const sentSignIns: Array<string | null> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (_url, init) => {
      sentSignIns.push(new Headers(init?.headers).get("Authorization"));
      return answer(sentSignIns.length);
    }),
  );
  let refreshes = 0;
  const states: Array<{ readonly hostId: string; readonly kind: string }> = [];
  const hostTokens = createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: () => Promise.resolve({ kind: "no-sign-in" }),
    signIn: null,
    now: () => Date.now(),
  });
  const transport = createRemoteHostTransport({
    registration: undefined,
    opensReleasedWay,
    confirmRowBeforeSignIn: null,
    hostId: entry.hostId,
    userId: USER_ID,
    relayAttachUrl: entry.websocketUrl ?? "",
    authnBaseUrl: "https://authn.test",
    hostPublicKey: entry.publicKey,
    hostPqPublicKey: entry.pqPublicKey ?? null,
    bearer: () => currentLease,
    hostTokens,
    door: null,
    showsNobodySignedIn: false,
    onState: (hostId, kind) => states.push({ hostId, kind }),
    cloudAuthorized: () => true,
    auth: recovers
      ? {
          revalidateForReconnect: () => {
            refreshes += 1;
            lease.rotate(`sign-in-refreshed-${refreshes}`);
            return Promise.resolve("rotated");
          },
        }
      : null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: peer.factory,
    requestId: () => "request-relay-sign-in-refresh",
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    proactiveWakeEligible: false,
  });
  if (transport === null) throw new Error("remote transport did not build");

  return {
    entry,
    peer,
    hostTokens,
    switchAccount: () => {
      currentLease = new MutableBearerLease("other-sign-in", "other-user");
    },
    sentSignIns,
    states,
    transport,
    refreshes: () => refreshes,
  };
}

describe("relay door sign-in refusal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    retireAllRemoteSessions();
  });

  it("refreshes the sign-in once after a 401 and opens on the next mint", async () => {
    const test = signInRelayHarness(
      (call) =>
        call === 1
          ? new Response("", { status: 401 })
          : new Response(RELAY_GRANT_BODY, {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
      true,
      () => false,
    );

    try {
      test.transport.session.start();
      await vi.waitFor(
        () => expect(test.transport.session.isReady()).toBe(true),
        WAIT,
      );

      expect(test.sentSignIns).toEqual([
        `Bearer ${SIGN_IN_TOKEN}`,
        "Bearer sign-in-refreshed-1",
      ]);
      expect(test.refreshes()).toBe(1);
      expect(test.peer.opens[0]?.authz).toEqual({
        v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
        grant: "relay-session-grant",
      });
      expect(test.states).toEqual([]);
      expect(test.peer.errors).toEqual([]);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  // Measured 2.0 s under parallel load (load average 5).
  it("refreshes the sign-in once across a dial sequence, then backs off through every later 401 with no refresh, no state and no end", async () => {
    const test = signInRelayHarness(
      () => new Response("", { status: 401 }),
      true,
      () => false,
    );

    try {
      test.transport.session.start();
      // The later dials come only if the first dial's second 401 left the session retrying.
      await vi.waitFor(() => expect(test.sentSignIns).toHaveLength(4), WAIT);

      expect(test.sentSignIns).toEqual([
        `Bearer ${SIGN_IN_TOKEN}`,
        "Bearer sign-in-refreshed-1",
        "Bearer sign-in-refreshed-1",
        "Bearer sign-in-refreshed-1",
      ]);
      expect(test.refreshes()).toBe(1);
      expect(test.transport.session.terminalFatal()).toBeNull();
      expect(test.transport.session.isClosed()).toBe(false);
      expect(test.states).toEqual([]);
      expect(test.peer.openCount).toBe(0);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  }, 10_000);

  // Measured 4.6-6.4 s under parallel load (load average 5): waits out the relay's own backoff.
  it("never refreshes the sign-in a second time when the attach grant is refused after a released sign-in open's recovery rotated it", async () => {
    // The host refuses the host-token open, then the sign-in open, both bare.
    // The sign-in's refusal rotates the sign-in; the attach that follows asks
    // authn for its grant with the rotated sign-in, and authn refuses that too.
    const test = signInRelayHarness(
      (call) =>
        call <= 2
          ? new Response(RELAY_GRANT_BODY, {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : new Response("", { status: 401 }),
      true,
      () => true,
    );
    test.peer.refuseNextOpens([RELEASED_BARE_REFUSAL, RELEASED_BARE_REFUSAL]);

    try {
      test.transport.session.start();
      await vi.waitFor(() => expect(test.sentSignIns).toHaveLength(4), WAIT);

      // One refresh covers the open's recovery and the grant mint together.
      expect(test.sentSignIns).toEqual([
        `Bearer ${SIGN_IN_TOKEN}`,
        `Bearer ${SIGN_IN_TOKEN}`,
        "Bearer sign-in-refreshed-1",
        "Bearer sign-in-refreshed-1",
      ]);
      expect(test.peer.opens.map((open) => open.bearer)).toEqual([
        "",
        SIGN_IN_TOKEN,
      ]);
      expect(test.transport.session.terminalFatal()).toBeNull();
      expect(test.states).toEqual([]);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  }, 20_000);

  it("presents the sign-in once the row allows it, though the row did not when the session was built", async () => {
    let rowAllows = false;
    const test = signInRelayHarness(
      () =>
        new Response(RELAY_GRANT_BODY, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      false,
      () => rowAllows,
    );
    test.peer.refuseNextOpens([RELEASED_BARE_REFUSAL]);
    rowAllows = true;

    try {
      test.transport.session.start();
      await vi.waitFor(
        () => expect(test.transport.session.isReady()).toBe(true),
        WAIT,
      );

      expect(test.peer.opens.map((open) => open.bearer)).toEqual([
        "",
        SIGN_IN_TOKEN,
      ]);
      expect(test.peer.opens[1]?.authz).toBeNull();
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("keeps a 401 as today where there is no sign-in recovery (desktop main): one mint per dial, backoff", async () => {
    const test = signInRelayHarness(
      () => new Response("", { status: 401 }),
      false,
      () => false,
    );

    try {
      test.transport.session.start();
      // A call parked before ready settles when a dial ends without a grant.
      const firstDialEnded = await test.transport.messenger
        .request(
          "host.status",
          {},
          {
            idempotencyKey: null,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            authority: {
              endpoint: {
                hostId: test.entry.hostId,
                websocketUrl: test.entry.websocketUrl,
              },
              bearer: new MutableBearerLease(SIGN_IN_TOKEN, USER_ID),
              abortSignal: new AbortController().signal,
            },
          },
        )
        .then(
          () => "answered",
          () => "refused",
        );
      expect(firstDialEnded).toBe("refused");
      expect(test.sentSignIns).toEqual([`Bearer ${SIGN_IN_TOKEN}`]);
      await vi.waitFor(() => expect(test.sentSignIns).toHaveLength(2), WAIT);

      expect(test.sentSignIns).toEqual([
        `Bearer ${SIGN_IN_TOKEN}`,
        `Bearer ${SIGN_IN_TOKEN}`,
      ]);
      expect(test.transport.session.terminalFatal()).toBeNull();
      expect(test.states).toEqual([]);
      expect(test.peer.openCount).toBe(0);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("raises nothing when an attach mint fails after another ask has stored a pass", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const test = signInRelayHarness(
      (call) => (call === 1 ? first.promise : second.promise),
      true,
      () => false,
    );

    try {
      test.transport.session.start();
      await vi.waitFor(() => expect(test.sentSignIns).toHaveLength(1), WAIT);
      await test.hostTokens.adopt(
        USER_ID,
        test.entry.hostId,
        { token: "another-pass", expiresAtMs: Date.now() + 600_000 },
        test.hostTokens.era(USER_ID),
        () => true,
      );
      first.resolve(new Response("", { status: 503 }));
      // The next dial's mint: the failed one has been acted on by then.
      await vi.waitFor(() => expect(test.sentSignIns).toHaveLength(2), WAIT);

      expect(test.states).toEqual([]);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("keeps an unreachable authn as today: no refresh, token-unavailable, backoff", async () => {
    const test = signInRelayHarness(
      () => new Response("", { status: 503 }),
      true,
      () => false,
    );

    try {
      test.transport.session.start();
      await vi.waitFor(
        () =>
          expect(test.states).toEqual([
            { hostId: "relay-sign-in-refresh-host", kind: "token-unavailable" },
            { hostId: "relay-sign-in-refresh-host", kind: "token-unavailable" },
          ]),
        WAIT,
      );

      expect(test.refreshes()).toBe(0);
      expect(test.sentSignIns.slice(0, 2)).toEqual([
        `Bearer ${SIGN_IN_TOKEN}`,
        `Bearer ${SIGN_IN_TOKEN}`,
      ]);
      expect(test.transport.session.terminalFatal()).toBeNull();
      expect(test.peer.openCount).toBe(0);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });
});

/**
 * Two relay passes for one host: the first transport's socket holds its
 * events until released, and saving the second pass fails.
 */
async function relayOpenPassHarness(environment: string) {
  const credentialsPath = cliCredentialsPath(environment);
  onTestFinished(async () => {
    await rm(hostTokensPath(environment), { force: true });
    await rm(credentialsPath, { force: true });
    await rm(`${credentialsPath}.meta.json`, { force: true });
  });
  await rm(hostTokensPath(environment), { force: true });
  await rm(credentialsPath, { force: true });
  await rm(`${credentialsPath}.meta.json`, { force: true });
  const family = "relay-open-family";
  const signIn = familyBearer("relay-open-sign-in", family);
  const file = createHostTokenFilePersistence({
    environment,
    lockWaitMs: 1_000,
    lockPollIntervalMs: 25,
  });
  const fileWriteSession = file.writeSession;
  if (fileWriteSession === undefined)
    throw new Error("file persistence has no session writer");
  let sessionWrites = 0;
  const persistence: HostTokenPersistence = {
    load: () => file.load(),
    update: (change) => file.update(change),
    writeSession: async (userId, familyId, change) => {
      sessionWrites += 1;
      if (sessionWrites === 2)
        throw new Error("simulated second pass save failure");
      return fileWriteSession(userId, familyId, change);
    },
  };
  await writeCredentialsFile(
    credentialsPath,
    {
      token: signIn,
      refreshToken: "refresh-fixture",
      savedAt: new Date().toISOString(),
      user: { id: USER_ID, email: "relay@example.test", name: "Relay" },
    },
    0,
  );

  const peer = new RemoteMuxTestPeer();
  const firstSocketCreated = deferred<void>();
  const releaseFirstSocket = deferred<void>();
  let responseNumber = 0;
  const fetchMock = vi.fn<typeof fetch>(async () => {
    responseNumber += 1;
    const suffix = responseNumber === 1 ? "first" : "second";
    return new Response(
      JSON.stringify({
        grant: `relay-${suffix}`,
        role: "client",
        expires_in: 300,
        session_grant: `pass-${suffix}`,
        session_grant_expires_in: 300,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  const hostTokens = createHostTokenSource({
    persistence,
    mint: () => Promise.resolve({ kind: "no-sign-in" }),
    signIn: (userId) => (userId === USER_ID ? signIn : null),
    now: () => Date.now(),
  });
  await hostTokens.whenLoaded();

  const gatedFirstSocket: IStreamWebSocketFactory = {
    create: (url, priority) => {
      const socket = peer.factory.create(url, priority);
      let onopen: StreamWebSocketLike["onopen"] = null;
      let onmessage: StreamWebSocketLike["onmessage"] = null;
      let onerror: StreamWebSocketLike["onerror"] = null;
      let onclose: StreamWebSocketLike["onclose"] = null;
      let released = false;
      const queued: Array<() => void> = [];
      const dispatch = (deliver: () => void): void => {
        if (released) deliver();
        else queued.push(deliver);
      };
      socket.onopen = (event) => dispatch(() => onopen?.(event));
      socket.onmessage = (event) => dispatch(() => onmessage?.(event));
      socket.onerror = (event) => dispatch(() => onerror?.(event));
      socket.onclose = (event) => dispatch(() => onclose?.(event));
      void releaseFirstSocket.promise.then(() => {
        released = true;
        for (const deliver of queued.splice(0)) deliver();
      });
      firstSocketCreated.resolve();
      return {
        get onopen() {
          return onopen;
        },
        set onopen(listener) {
          onopen = listener;
        },
        get onmessage() {
          return onmessage;
        },
        set onmessage(listener) {
          onmessage = listener;
        },
        get onerror() {
          return onerror;
        },
        set onerror(listener) {
          onerror = listener;
        },
        get onclose() {
          return onclose;
        },
        set onclose(listener) {
          onclose = listener;
        },
        send: (data) => socket.send(data),
        close: (code, reason) => socket.close(code, reason),
      } satisfies StreamWebSocketLike;
    },
  };
  const makeTransport = (
    lease: MutableBearerLease,
    webSocketFactory: IStreamWebSocketFactory,
    requestId: string,
    auth: StreamAuthRevalidator | null,
  ) =>
    createRemoteHostTransport({
      registration: undefined,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId: "relay-open-save-failure-host",
      userId: USER_ID,
      relayAttachUrl: RELAY_URL,
      authnBaseUrl: "https://authn.test",
      hostPublicKey: peer.hostPublicKey,
      hostPqPublicKey: peer.hostPqPublicKeyWire,
      bearer: () => lease,
      hostTokens,
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: () => true,
      auth,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory,
      requestId: () => requestId,
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      proactiveWakeEligible: false,
    });
  return {
    peer,
    hostTokens,
    signIn,
    firstSocketCreated,
    releaseFirstSocket,
    gatedFirstSocket,
    makeTransport,
    sessionWrites: () => sessionWrites,
  };
}

describe("remote RPC relay OPEN host-token frame", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    retireAllRemoteSessions();
  });

  it("ends an attach-grant 403 team_membership_required as not-a-member", async () => {
    const test = signInRelayHarness(
      () =>
        new Response(JSON.stringify({ code: "team_membership_required" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      false,
      () => false,
    );

    try {
      test.transport.session.start();
      await vi.waitFor(
        () =>
          expect(test.transport.session.terminalFatal()).toEqual(
            TEAM_MEMBERSHIP_FATAL,
          ),
        WAIT,
      );

      expect(test.states).toEqual([
        { hostId: test.entry.hostId, kind: "not-a-member" },
      ]);
      expect(test.sentSignIns).toEqual([`Bearer ${SIGN_IN_TOKEN}`]);
      expect(test.peer.openCount).toBe(0);
      expect(test.transport.session.isClosed()).toBe(true);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("keeps a bare attach-grant 404 as the existing not-admitted refusal", async () => {
    const test = signInRelayHarness(
      () => new Response("", { status: 404 }),
      false,
      () => false,
    );

    try {
      test.transport.session.start();
      await vi.waitFor(
        () =>
          expect(test.transport.session.terminalFatal()).toEqual(
            TEAM_MEMBERSHIP_FATAL,
          ),
        WAIT,
      );

      expect(test.states).toEqual([
        { hostId: test.entry.hostId, kind: "not-admitted" },
      ]);
      expect(test.sentSignIns).toEqual([`Bearer ${SIGN_IN_TOKEN}`]);
      expect(test.peer.openCount).toBe(0);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("keeps an unrelated attach-grant 403 on unavailable backoff", async () => {
    const test = signInRelayHarness(
      () =>
        new Response(JSON.stringify({ code: "attach_denied" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      false,
      () => false,
    );

    try {
      test.transport.session.start();
      await vi.waitFor(() => expect(test.sentSignIns).toHaveLength(2), WAIT);

      expect(test.transport.session.terminalFatal()).toBeNull();
      expect(test.transport.session.isClosed()).toBe(false);
      expect(test.states).toEqual([]);
      expect(test.peer.openCount).toBe(0);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it.each(RELAY_HOST_CASES)(
    "opens a $name with authz v2 and no sign-in token",
    async (testCase) => {
      const peer = new RemoteMuxTestPeer();
      const entry = directoryEntryFor(testCase, peer);
      const hostToken = `host-token-${entry.hostId}`;
      const fetchMock = vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grant: "relay-pass",
              role: "client",
              expires_in: 300,
              session_grant: hostToken,
              session_grant_expires_in: 300,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const hostTokens = createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: () => Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const bearer = () => new MutableBearerLease(SIGN_IN_TOKEN, USER_ID);
      const transport = createRemoteHostTransport({
        registration: undefined,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId: entry.hostId,
        userId: USER_ID,
        relayAttachUrl: entry.websocketUrl ?? "",
        authnBaseUrl: "https://authn.test",
        hostPublicKey: entry.publicKey,
        hostPqPublicKey: entry.pqPublicKey ?? null,
        bearer,
        hostTokens,
        door: null,
        showsNobodySignedIn: false,
        onState: () => undefined,
        cloudAuthorized: () => true,
        auth: null,
        clock: null,
        rpcRegistry: hostRpcRegistry,
        streamRegistry: hostStreamRpcRegistry,
        webSocketFactory: peer.factory,
        requestId: () => "request-relay-open",
        evidence: NO_TRANSPORT_EVIDENCE,
        clientIdentity: TEST_CLIENT_IDENTITY,
        proactiveWakeEligible: false,
      });
      if (transport === null) throw new Error("remote transport did not build");

      try {
        transport.session.start();
        await vi.waitFor(() => expect(peer.opens).toHaveLength(1), WAIT);
        await vi.waitFor(
          () => expect(transport.session.isReady()).toBe(true),
          WAIT,
        );

        expect(entry.owner).toEqual(testCase.owner);
        expect(entry.sandbox !== null).toBe(testCase.kind === "sandbox");
        expect(peer.opens[0]?.bearer).toBe("");
        expect(peer.opens[0]?.authz).toEqual({
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: hostToken,
        });
        expect(JSON.stringify(peer.opens[0])).not.toContain(SIGN_IN_TOKEN);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(peer.errors).toEqual([]);
      } finally {
        transport.session.close();
        retireAllRemoteSessions();
      }
    },
  );

  it("rejects a stale family-bound attach before the returned family opens", async () => {
    const peer = new RemoteMuxTestPeer();
    const entry = directoryEntryFor(
      {
        name: "personal computer",
        hostId: "relay-family-boundary-host",
        kind: "personal",
        owner: { kind: "user", id: USER_ID },
      },
      peer,
    );
    const formerBearer = familyBearer("former-sign-in", "family-former");
    const returnedBearer = familyBearer("returned-sign-in", "family-returned");
    const lease = new MutableBearerLease(formerBearer, USER_ID);
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: (userId) => (userId === USER_ID ? lease.getBearerToken() : null),
      now: () => Date.now(),
    });
    const firstMintStarted = deferred<void>();
    const firstMintResponse = deferred<Response>();
    const authorizations: string[] = [];
    let returnedTransportStarted = false;
    const attachResponse = (
      relayGrant: string,
      sessionGrant: string,
    ): Response =>
      new Response(
        JSON.stringify({
          grant: relayGrant,
          role: "client",
          expires_in: 300,
          session_grant: sessionGrant,
          session_grant_expires_in: 300,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      authorizations.push(
        new Headers(init?.headers).get("Authorization") ?? "",
      );
      if (authorizations.length === 1) {
        firstMintStarted.resolve(undefined);
        return firstMintResponse.promise;
      }
      if (authorizations.length === 2 && returnedTransportStarted)
        return attachResponse(
          "returned-family-relay-grant",
          "returned-family-session-grant",
        );
      throw new Error("unexpected extra attach-grant mint");
    });
    vi.stubGlobal("fetch", fetchMock);
    const socketStarted = deferred<void>();
    const attachedGrants: string[] = [];
    const webSocketFactory: IStreamWebSocketFactory = {
      create: (url, priority) => {
        attachedGrants.push(new URL(url).searchParams.get("grant") ?? "");
        socketStarted.resolve(undefined);
        return peer.factory.create(url, priority);
      },
    };
    const states: Array<{ readonly hostId: string; readonly kind: string }> =
      [];
    const createTransport = (requestId: string) =>
      createRemoteHostTransport({
        registration: undefined,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId: entry.hostId,
        userId: USER_ID,
        relayAttachUrl: entry.websocketUrl ?? "",
        authnBaseUrl: "https://authn.test",
        hostPublicKey: entry.publicKey,
        hostPqPublicKey: entry.pqPublicKey ?? null,
        bearer: () => lease,
        hostTokens,
        door: null,
        showsNobodySignedIn: false,
        onState: (hostId, kind) => states.push({ hostId, kind }),
        cloudAuthorized: () => true,
        auth: null,
        clock: null,
        rpcRegistry: hostRpcRegistry,
        streamRegistry: hostStreamRpcRegistry,
        webSocketFactory,
        requestId: () => requestId,
        evidence: NO_TRANSPORT_EVIDENCE,
        clientIdentity: TEST_CLIENT_IDENTITY,
        proactiveWakeEligible: false,
      });
    const oldTransport = createTransport("request-relay-former-family");
    if (oldTransport === null)
      throw new Error("former-family transport did not build");

    try {
      oldTransport.session.start();
      const oldRequest = oldTransport.messenger
        .request(
          "host.status",
          {},
          {
            idempotencyKey: null,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            authority: {
              endpoint: {
                hostId: entry.hostId,
                websocketUrl: entry.websocketUrl,
              },
              bearer: lease,
              abortSignal: new AbortController().signal,
            },
          },
        )
        .then(
          () => ({ kind: "resolved" as const }),
          (cause: unknown) => ({ kind: "rejected" as const, cause }),
        );
      const entered = await Promise.race([
        firstMintStarted.promise.then(() => "mint"),
        oldRequest.then(({ kind }) => kind),
      ]);
      expect(entered).toBe("mint");
      expect(authorizations).toEqual([`Bearer ${formerBearer}`]);

      lease.rotate(returnedBearer);
      firstMintResponse.resolve(
        attachResponse(
          "former-family-relay-grant",
          "former-family-session-grant",
        ),
      );

      // The real parked request settles when the old attach finishes without
      // a grant. If its stale grant escaped, socket creation wins the race.
      const disposition = await Promise.race([
        oldRequest,
        socketStarted.promise.then(() => ({
          kind: "socket" as const,
          grant: attachedGrants.at(-1) ?? "missing-grant",
        })),
      ]);
      if (disposition.kind !== "rejected")
        throw new Error("the former-family attach escaped to a relay socket");
      expect(disposition.cause).toBeInstanceOf(Error);
      expect(disposition.cause).toMatchObject({
        message: "Remote session is not ready",
      });
      expect(authorizations).toEqual([`Bearer ${formerBearer}`]);
      expect(attachedGrants).toEqual([]);
      expect(peer.opens).toEqual([]);
      expect(states).toEqual([]);
      expect(hostTokens.current(USER_ID, entry.hostId)).toBeNull();

      oldTransport.session.close();
      retireAllRemoteSessions();

      returnedTransportStarted = true;
      const returnedTransport = createTransport(
        "request-relay-returned-family",
      );
      if (returnedTransport === null)
        throw new Error("returned-family transport did not build");
      try {
        returnedTransport.session.start();
        await vi.waitFor(() => expect(peer.opens).toHaveLength(1), WAIT);
        await vi.waitFor(
          () => expect(returnedTransport.session.isReady()).toBe(true),
          WAIT,
        );

        expect(authorizations).toEqual([
          `Bearer ${formerBearer}`,
          `Bearer ${returnedBearer}`,
        ]);
        expect(attachedGrants).toEqual(["returned-family-relay-grant"]);
        expect(peer.opens[0]?.bearer).toBe("");
        expect(peer.opens[0]?.authz).toEqual({
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: "returned-family-session-grant",
        });
        expect(returnedTransport.session.terminalFatal()).toBeNull();
        expect(peer.errors).toEqual([]);
      } finally {
        returnedTransport.session.close();
      }
    } finally {
      firstMintResponse.resolve(
        attachResponse(
          "former-family-relay-grant",
          "former-family-session-grant",
        ),
      );
      oldTransport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("keeps each relay OPEN on its own pass when a later pass cannot be adopted", async () => {
    const {
      peer,
      hostTokens,
      signIn,
      firstSocketCreated,
      releaseFirstSocket,
      gatedFirstSocket,
      makeTransport,
      sessionWrites,
    } = await relayOpenPassHarness("relay-open-failed-pass-adopt");
    // One lease, so one auth context: two current sessions that differ only
    // in how they recover, not a signed-out one a newer context superseded.
    const lease = new MutableBearerLease(signIn, USER_ID);
    const firstTransport = makeTransport(
      lease,
      gatedFirstSocket,
      "request-relay-first-pass",
      null,
    );
    const secondTransport = makeTransport(
      lease,
      peer.factory,
      "request-relay-second-pass",
      { revalidateForReconnect: () => Promise.resolve("rotated") },
    );
    if (firstTransport === null || secondTransport === null)
      throw new Error("relay transport did not build");
    try {
      firstTransport.session.start();
      await firstSocketCreated.promise;
      expect(
        hostTokens.current(USER_ID, "relay-open-save-failure-host"),
      ).toEqual(expect.objectContaining({ token: "pass-first" }));

      secondTransport.session.start();
      await vi.waitFor(() => expect(peer.opens).toHaveLength(1), WAIT);

      expect(peer.opens[0]?.authz).toEqual({
        v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
        grant: "pass-second",
      });
      expect(
        hostTokens.current(USER_ID, "relay-open-save-failure-host"),
      ).toEqual(expect.objectContaining({ token: "pass-first" }));
      expect(sessionWrites()).toBe(2);

      releaseFirstSocket.resolve();
      await vi.waitFor(() => expect(peer.opens).toHaveLength(2), WAIT);

      expect(peer.opens[1]?.authz).toEqual({
        v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
        grant: "pass-first",
      });
      expect(peer.errors).toEqual([]);
    } finally {
      releaseFirstSocket.resolve();
      firstTransport.session.close();
      secondTransport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("ends a held session a newer auth context superseded before admission: it sends no OPEN, and only the newer pass goes out", async () => {
    const {
      peer,
      signIn,
      firstSocketCreated,
      releaseFirstSocket,
      gatedFirstSocket,
      makeTransport,
    } = await relayOpenPassHarness("relay-open-superseded-context");
    const firstTransport = makeTransport(
      new MutableBearerLease(signIn, USER_ID),
      gatedFirstSocket,
      "request-relay-first-pass",
      null,
    );
    if (firstTransport === null)
      throw new Error("relay transport did not build");
    const firstClosed = deferred<void>();
    firstTransport.session.onClosed(() => firstClosed.resolve());
    const closeAtEnd = [firstTransport.session];
    try {
      firstTransport.session.start();
      await firstSocketCreated.promise;
      // A second lease is a newer auth context: its acquire supersedes the
      // first session, whose leg has a socket but is not admitted.
      const secondTransport = makeTransport(
        new MutableBearerLease(signIn, USER_ID),
        peer.factory,
        "request-relay-second-pass",
        null,
      );
      if (secondTransport === null)
        throw new Error("relay transport did not build");
      closeAtEnd.push(secondTransport.session);
      secondTransport.session.start();
      releaseFirstSocket.resolve();

      await firstClosed.promise;
      await vi.waitFor(() => expect(peer.opens).toHaveLength(1), WAIT);
      expect(peer.opens.map((open) => open.authz)).toEqual([
        { v: OPEN_AUTHZ_SESSION_GRANT_VERSION, grant: "pass-second" },
      ]);
      expect(peer.errors).toEqual([]);
    } finally {
      releaseFirstSocket.resolve();
      for (const session of closeAtEnd) session.close();
      retireAllRemoteSessions();
    }
  });

  it.each(["a second window", "a reconnect"])(
    "uses the sandbox grant minted for %s when both grants were issued in the same second",
    async (nextOpen) => {
      const peer = new RemoteMuxTestPeer();
      peer.refuseSpentGrants = true;
      const hostId = "relay-sandbox-single-use";
      const issuedAt = Math.floor(Date.now() / 1000);
      const grants = [300, 600].map((lifetime) =>
        unsignedJwt({
          iat: issuedAt,
          exp: issuedAt + lifetime,
          jti: String(lifetime),
        }),
      );
      const mints: Array<string | null> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (_url, init) => {
          const grant = grants[mints.length];
          mints.push(new Headers(init?.headers).get("Authorization"));
          if (grant === undefined) throw new Error("unexpected attach mint");
          return new Response(
            JSON.stringify({
              grant: `relay-pass-${mints.length}`,
              role: "client",
              expires_in: 300,
              session_grant: grant,
              session_grant_expires_in: 600,
            }),
            { headers: { "Content-Type": "application/json" } },
          );
        }),
      );
      const hostTokens = createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: () => Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: Date.now,
      });
      const lease = new MutableBearerLease(SIGN_IN_TOKEN, USER_ID);
      const sockets: StreamWebSocketLike[] = [];
      const openWindow = () => {
        const remote = createRemoteHostTransport({
          registration: undefined,
          opensReleasedWay: () => false,
          confirmRowBeforeSignIn: null,
          hostId,
          userId: USER_ID,
          relayAttachUrl: RELAY_URL,
          authnBaseUrl: "https://authn.test",
          hostPublicKey: peer.hostPublicKey,
          hostPqPublicKey: peer.hostPqPublicKeyWire,
          bearer: () => lease,
          hostTokens,
          door: null,
          showsNobodySignedIn: false,
          onState: () => undefined,
          cloudAuthorized: () => true,
          auth: null,
          clock: null,
          rpcRegistry: hostRpcRegistry,
          streamRegistry: hostStreamRpcRegistry,
          webSocketFactory: {
            create: (url, priority) => {
              const socket = peer.factory.create(url, priority);
              sockets.push(socket);
              return socket;
            },
          },
          requestId: () => "request-relay-open",
          evidence: NO_TRANSPORT_EVIDENCE,
          clientIdentity: TEST_CLIENT_IDENTITY,
          proactiveWakeEligible: false,
        });
        if (remote === null) throw new Error("remote transport did not build");
        remote.session.start();
        return remote.session;
      };

      const first = openWindow();
      await vi.waitFor(() => expect(first.isReady()).toBe(true), WAIT);
      lease.rotate("rotated-sign-in");
      let second = first;
      if (nextOpen === "a second window") {
        first.close();
        retireAllRemoteSessions();
        second = openWindow();
      } else {
        sockets[0]?.onclose?.({ code: 1006, reason: "", wasClean: false });
      }

      await vi.waitFor(() => expect(peer.openCount).toBe(2), WAIT);
      expect(peer.opens.map((open) => open.authz)).toEqual(
        grants.map((grant) => ({ v: OPEN_AUTHZ_SESSION_GRANT_VERSION, grant })),
      );
      await vi.waitFor(() => expect(second.isReady()).toBe(true), WAIT);
      expect(mints).toEqual([
        `Bearer ${SIGN_IN_TOKEN}`,
        "Bearer rotated-sign-in",
      ]);
      expect(hostTokens.current(USER_ID, hostId)?.token).toBe(grants[0]);
      expect(peer.errors).toEqual([]);
      second.close();
    },
  );

  it.each(["retired token era", "changed account"])(
    "drops a host-token OPEN sealed before a %s",
    async (transition) => {
      const test = signInRelayHarness(
        (call) =>
          call === 1
            ? new Response(RELAY_GRANT_BODY, {
                headers: { "Content-Type": "application/json" },
              })
            : new Response("", { status: 503 }),
        false,
        () => false,
      );
      const encrypt = NoiseChannel.prototype.encrypt;
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
        async function (this: NoiseChannel, frame) {
          const sealed = await encrypt.call(this, frame);
          if (transition === "retired token era")
            await test.hostTokens.forgetUser(USER_ID);
          else test.switchAccount();
          return sealed;
        },
      );
      test.transport.session.start();
      await vi.waitFor(() => {
        if (test.peer.openCount === 0)
          expect(test.peer.closeReasons).not.toHaveLength(0);
      }, WAIT);
      expect(test.peer.openCount).toBe(0);
      expect(test.peer.errors).toEqual([]);
      test.transport.session.close();
    },
  );

  it("ends after a second contract-level not_admitted OPEN refusal before admission", async () => {
    const peer = new RemoteMuxTestPeer();
    const entry = directoryEntryFor(
      {
        name: "personal computer",
        hostId: "relay-double-refusal-host",
        kind: "personal",
        owner: { kind: "user", id: USER_ID },
      },
      peer,
    );
    const refusal: FatalErrorDetails = {
      code: "UNAUTHORIZED",
      reason: "the host did not admit this token",
      incompatibleMethods: null,
      upgradeGuidance: null,
      doorReason: "not_admitted",
    };
    peer.refuseNextOpens([refusal, refusal]);
    const mintCalls: string[] = [];
    const states: Array<{ readonly hostId: string; readonly kind: string }> =
      [];
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: (hostId, _signInToken): Promise<HostTokenMintOutcome> => {
        mintCalls.push(hostId);
        const outcome: HostTokenMintOutcome = {
          kind: "ok",
          token: {
            token: "fresh-relay-host-token",
            expiresAtMs: Date.now() + 60_000,
          },
        };
        return Promise.resolve(outcome);
      },
      signIn: (userId) => (userId === USER_ID ? SIGN_IN_TOKEN : null),
      now: () => Date.now(),
    });
    await hostTokens.adopt(
      USER_ID,
      entry.hostId,
      {
        token: "held-relay-host-token",
        expiresAtMs: Date.now() + 60_000,
      },
      hostTokens.era(USER_ID),
      () => true,
    );
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            grant: "relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: "relay-session-grant",
            session_grant_expires_in: 300,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const transport = createRemoteHostTransport({
      registration: undefined,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId: entry.hostId,
      userId: USER_ID,
      relayAttachUrl: entry.websocketUrl ?? "",
      authnBaseUrl: "https://authn.test",
      hostPublicKey: entry.publicKey,
      hostPqPublicKey: entry.pqPublicKey ?? null,
      bearer: () => new MutableBearerLease(SIGN_IN_TOKEN, USER_ID),
      hostTokens,
      door: null,
      showsNobodySignedIn: false,
      onState: (hostId, kind) => states.push({ hostId, kind }),
      cloudAuthorized: () => true,
      auth: { revalidateForReconnect: () => Promise.resolve("rotated") },
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: peer.factory,
      requestId: () => "request-relay-double-refusal",
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity: TEST_CLIENT_IDENTITY,
      proactiveWakeEligible: false,
    });
    if (transport === null) throw new Error("remote transport did not build");

    try {
      transport.session.start();
      await vi.waitFor(() => expect(peer.openCount).toBe(2), WAIT);
      await vi.waitFor(
        () => expect(transport.session.terminalFatal()).not.toBeNull(),
        WAIT,
      );
      const pending = transport.messenger
        .request(
          "host.status",
          {},
          {
            idempotencyKey: null,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            authority: {
              endpoint: {
                hostId: entry.hostId,
                websocketUrl: entry.websocketUrl,
              },
              bearer: new MutableBearerLease(SIGN_IN_TOKEN, USER_ID),
              abortSignal: new AbortController().signal,
            },
          },
        )
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      const error = await pending;
      expect(error).toBeInstanceOf(HostRpcError);
      if (!(error instanceof HostRpcError))
        throw new Error("expected the relay unary refusal");
      expect(error.fatalDetails?.doorReason).toBe("not_admitted");

      expect(peer.opens.map((open) => open.bearer)).toEqual(["", ""]);
      expect(peer.opens.map((open) => open.authz)).toEqual([
        {
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: "relay-session-grant",
        },
        {
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: "relay-session-grant",
        },
      ]);
      expect(mintCalls).toEqual([entry.hostId]);
      expect(states).toEqual([{ hostId: entry.hostId, kind: "not-admitted" }]);
      expect(peer.openCount).toBe(2);
      expect(peer.errors).toEqual([]);
    } finally {
      transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("ends after a repeated token_expired OPEN refusal before admission", async () => {
    const expired: FatalErrorDetails = {
      code: "UNAUTHORIZED",
      reason: "the host says the token expired",
      incompatibleMethods: null,
      upgradeGuidance: null,
      doorReason: "token_expired",
    };
    const test = await expiryRelayHarness([expired, expired]);

    try {
      test.transport.session.start();

      await vi.waitFor(() => expect(test.peer.openCount).toBe(2), WAIT);
      await vi.waitFor(
        () => expect(test.transport.session.terminalFatal()).not.toBeNull(),
        WAIT,
      );
      const pending = test.transport.messenger
        .request(
          "host.status",
          {},
          {
            idempotencyKey: null,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            authority: {
              endpoint: {
                hostId: test.entry.hostId,
                websocketUrl: test.entry.websocketUrl,
              },
              bearer: new MutableBearerLease(SIGN_IN_TOKEN, USER_ID),
              abortSignal: new AbortController().signal,
            },
          },
        )
        .then(
          () => null,
          (cause: unknown) => cause,
        );
      const error = await pending;
      expect(error).toBeInstanceOf(HostRpcError);
      if (!(error instanceof HostRpcError))
        throw new Error("expected the relay unary refusal");
      expect(error.fatalDetails?.doorReason).toBe("token_expired");

      expect(test.peer.opens[1]?.authz).toEqual({
        v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
        grant: "relay-session-grant",
      });
      const held = test.hostTokens.current(USER_ID, test.entry.hostId);
      if (held === null) throw new Error("expected the held relay token");
      expect(held.expiresAtMs).toBeGreaterThan(Date.now());
      expect(test.mintCalls).toEqual([test.entry.hostId]);
      expect(test.states).toEqual([]);
      expect(test.transport.session.isClosed()).toBe(true);
      expect(test.transport.session.terminalFatal()?.doorReason).toBe(
        "token_expired",
      );
      expect(test.peer.openCount).toBe(2);
      expect(test.peer.errors).toEqual([]);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });

  it("mints again for token_expired after an admitted relay open", async () => {
    const expired: FatalErrorDetails = {
      code: "UNAUTHORIZED",
      reason: "the host says the token expired",
      incompatibleMethods: null,
      upgradeGuidance: null,
      doorReason: "token_expired",
    };
    const test = await expiryRelayHarness([expired]);

    try {
      test.transport.session.start();
      await vi.waitFor(() => expect(test.peer.openCount).toBe(2), WAIT);
      await vi.waitFor(
        () => expect(test.transport.session.isReady()).toBe(true),
        WAIT,
      );
      expect(test.mintCalls).toEqual([test.entry.hostId]);

      test.peer.refuseFirstOpen(expired);
      const admittedSocket = test.sockets[1];
      if (admittedSocket === undefined)
        throw new Error("expected the admitted relay socket");
      const onClose = admittedSocket.onclose;
      if (onClose === null)
        throw new Error("expected the socket close handler");
      onClose({
        code: 1006,
        reason: "test relay disconnect",
        wasClean: false,
      });

      await vi.waitFor(() => expect(test.peer.openCount).toBe(4), WAIT);
      await vi.waitFor(
        () => expect(test.transport.session.isReady()).toBe(true),
        WAIT,
      );

      expect(test.mintCalls).toEqual([test.entry.hostId, test.entry.hostId]);
      expect(test.transport.session.terminalFatal()).toBeNull();
      expect(test.states).toEqual([]);
      expect(test.peer.openCount).toBe(4);
      expect(test.peer.errors).toEqual([]);
    } finally {
      test.transport.session.close();
      retireAllRemoteSessions();
    }
  });
});
