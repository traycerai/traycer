import {
  NO_TRANSPORT_EVIDENCE,
  type TransportEvidenceReporter,
} from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  defineVersionedRpcRegistry,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/index";
import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  createResponderHandshake,
  createResponderHandshakeV2,
  DEFAULT_REPLAY_WINDOW_SIZE,
  generateStaticKeyPair,
  NOISE_V2_MESSAGE0_BYTES,
  NoiseSession,
  type NoiseKeyPair,
} from "@traycer/protocol/crypto/noise";
import {
  generateXWingKeyPair,
  xwingDecapsulate,
} from "@traycer/protocol/crypto/pq";
import {
  ChunkReassembler,
  OutboundChunkSource,
} from "@traycer/protocol/host-transport/chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  NOISE_PROLOGUE,
  QosClass,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import type { OpenFrameBearerSource } from "../../../auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenPersistence,
  type HostTokenMintOutcome,
  type HostTokenSource,
} from "../../../auth/host-token-source";
import type { HostToken, HostTokenTable } from "../../../auth/host-token-store";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "../create-remote-transport";
import { remoteOpenAuthFor } from "../open-auth";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "../../../host-client/remote-fetcher";
import {
  acceptHostPqKeyForDial,
  applyHostKeyPins,
  clearHostKeyPinStore,
  installHostKeyPinStore,
} from "../../../host-client/host-key-pin";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import { subscribeTeamMemberRemovedClose } from "../../team-member-removed-close";
import { TEAM_MEMBER_REMOVED_FATAL_CODE } from "../../../host-client/host-connection-reconnect-engine";
import { credentialUpdateOf, FakeRelayHost } from "./fake-relay-host";
import { advanceFeedingHost } from "./reauth-test-support";
import { RECONNECT_MAX_BACKOFF_MS } from "@traycer/protocol/host-transport/remote/config";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  MALFORMED_PQ_KEYS,
  pqKeyWire,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  countWebCrypto,
  settleNoise,
} from "@traycer/protocol/host-transport/remote/__tests__/web-crypto-completion-fixture";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../../ws-stream-factory";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../../ws-factory";

const emptyRpcRegistry: VersionedRpcRegistry = defineVersionedRpcRegistry({});
const emptyStreamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({});

// 32 bytes of hex - a well-formed host static key, so the bearer gate under
// test is what decides the outcome, not key parsing.
const VALID_PUBLIC_KEY = "ab".repeat(32);
const VALID_PQ_KEY = pqKeyWire("create-remote-transport");

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function doorOptions() {
  return {
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: (): Promise<HostTokenMintOutcome> =>
        Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
    door: null,
    showsNobodySignedIn: false,
    onState: () => undefined,
  };
}

function transportFor(bearerSource: OpenFrameBearerSource | null) {
  return createRemoteHostTransport<
    VersionedRpcRegistry,
    VersionedStreamRpcRegistry
  >({
    registration: undefined,
    clientIdentity: TEST_CLIENT_IDENTITY,
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    hostId: "host-null-bearer-test",
    userId: "user-null-bearer-test",
    relayAttachUrl: "wss://relay.invalid/attach",
    authnBaseUrl: "https://authn.invalid",
    hostPublicKey: VALID_PUBLIC_KEY,
    hostPqPublicKey: VALID_PQ_KEY,
    bearer: () => bearerSource,
    ...doorOptions(),
    // This suite is about the BUILD-TIME bearer gate, which runs before any
    // mint closure is constructed, so `cloudAuthorized` is not consulted by
    // anything here. `true` keeps it out of the way: were it `false`, a later
    // reader could mistake a build refusal for a permission refusal, and the
    // two are deliberately different mechanisms.
    cloudAuthorized: () => true,
    auth: null,
    clock: null,
    rpcRegistry: emptyRpcRegistry,
    streamRegistry: emptyStreamRegistry,
    webSocketFactory: {
      create: () => {
        throw new Error("never dialed by this test");
      },
    },
    requestId: () => "req-1",
    proactiveWakeEligible: true,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
}

describe("createRemoteHostTransport bearer gate", () => {
  it("refuses to build - and so to cache - a session with no auth context", () => {
    // The bearer thunk is a live read, so a session built while it is null
    // could later dial once a context appears, while keyed under an epoch
    // label divorced from that context. Building must degrade to the same
    // `null` as an unconnectable target, not mint a cache entry.
    expect(transportFor(null)).toBeNull();

    // A RELEASED lease is the same verdict through a different shape: the
    // source object survives (still labelling the retired epoch) but its
    // bearer read throws. Letting it into the cache would present the stale
    // epoch as newest and supersede the live context's entry, while the
    // session it builds could never mint.
    const releasedSource: OpenFrameBearerSource = {
      getBearerToken: () => {
        throw new Error("credential lease released");
      },
      identity: { userId: "user-null-bearer-test" },
    };
    expect(transportFor(releasedSource)).toBeNull();

    // The third enumerated refusal: a source that reads fine but holds an
    // EMPTY token. It cannot authorize a grant mint any more than a released
    // lease can - only the failure would come later, from authn, after the
    // session was already cached under that epoch.
    const emptyTokenSource: OpenFrameBearerSource = {
      getBearerToken: () => "",
      identity: { userId: "user-null-bearer-test" },
    };
    expect(transportFor(emptyTokenSource)).toBeNull();

    // Non-vacuity contrast: the identical options WITH a live auth context
    // build fine - the null verdicts above came from the bearer gate, not
    // from some other option being malformed.
    const bearerSource: OpenFrameBearerSource = {
      getBearerToken: () => "bearer-token",
      identity: { userId: "user-null-bearer-test" },
    };
    const built = transportFor(bearerSource);
    expect(built).not.toBeNull();
    built?.session.close();
  });
});

describe("createRemoteHostTransport unusable host key K", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ...MALFORMED_PQ_KEYS.map((key, index) => ({ key, index, held: null })),
    { key: null, index: 100, held: VALID_PQ_KEY },
    { key: pqKeyWire("changed-key"), index: 101, held: VALID_PQ_KEY },
  ])(
    "refuses an unusable, missing or changed K (case $index) before bearer, grant or socket",
    ({ key, index, held }) => {
      const hostId = `host-unusable-k-${index}`;
      if (held !== null)
        expect(acceptHostPqKeyForDial(hostId, VALID_PUBLIC_KEY, held)).toBe(
          true,
        );
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);
      const socketsCreated: string[] = [];
      const bearerReads: number[] = [];
      const built = createRemoteHostTransport<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      >({
        registration: undefined,
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId,
        userId: "user-unusable-k",
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: VALID_PUBLIC_KEY,
        hostPqPublicKey: key,
        bearer: () => {
          bearerReads.push(1);
          return {
            getBearerToken: () => "bearer-token",
            identity: { userId: "user-unusable-k" },
          };
        },
        ...doorOptions(),
        cloudAuthorized: () => true,
        auth: null,
        clock: null,
        rpcRegistry: emptyRpcRegistry,
        streamRegistry: emptyStreamRegistry,
        webSocketFactory: {
          create: (url) => {
            socketsCreated.push(url);
            return new InertFakeSocket();
          },
        },
        requestId: () => "req-unusable-k",
        proactiveWakeEligible: true,
        evidence: NO_TRANSPORT_EVIDENCE,
      });

      expect(built).toBeNull();
      expect(bearerReads).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(socketsCreated).toEqual([]);
    },
  );
});

// ── Option D: `cloudAuthorized` gates ONLY the attach-grant mint closure ──
//
// Distinct from the build-time bearer gate above (`transportFor`/`null`),
// which runs once, before any mint closure exists, and degrades to an
// unbuildable ("unconnectable") transport. `cloudAuthorized` instead gates a
// closure that is read on EVERY attach attempt, from inside an already-built,
// already-cached session - so the session it produces must stay alive and
// keep retrying while refused, and must be able to mint the moment the flag
// flips, with no rebuild. Both properties are asserted through the REAL
// `RemoteSession` connect loop (`session.start()`), not by re-deriving the
// mint closure's logic in the test.
//
// `WAIT`/`TEST_BUDGET_MS` mirror `remote-session.test.ts`'s own timing note:
// the reconnect ladder starts at `RECONNECT_INITIAL_BACKOFF_MS` (1s, see
// `../config`), so assertions that need a SECOND attempt wait with a
// generous explicit budget rather than vitest's 1s/5s defaults.
const WAIT = { timeout: 10_000, interval: 50 } as const;
const TEST_BUDGET_MS = 15_000;

/**
 * A `StreamWebSocketLike` that never fires anything back. These tests only
 * need to observe whether the relay socket was CREATED AT ALL - the proof
 * that the mint closure produced `kind: "ok"` and the session moved past the
 * grant gate - not whether a full attach/handshake completes.
 */
class InertFakeSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  send(_data: string | Uint8Array): void {
    // Never exercised - see the class doc.
  }

  close(_code: number, _reason: string): void {
    // Never exercised - see the class doc.
  }
}

/**
 * Releases this test's one consumer reference AND forces the underlying
 * cached `RemoteSession` closed for real.
 *
 * `session.close()` alone is not enough: the object `createRemoteHostTransport`
 * hands back is a per-consumer VIEW onto a ref-counted, keep-warm-cached
 * session (`active-remote-sessions.ts`), so releasing the last reference only
 * SCHEDULES a teardown after `REMOTE_SESSION_LINGER_MS` (60s) - during which
 * the real session keeps its reconnect backoff timer alive. Calling
 * `retireAllRemoteSessions()` right after immediately force-closes any entry
 * whose refCount just dropped to zero, which is exactly what a test that
 * called `session.start()` needs so no background timer outlives it.
 */
function closeAndRetire(session: { readonly close: () => void }): void {
  session.close();
  retireAllRemoteSessions();
}

describe("createRemoteHostTransport cloudAuthorized gate (Option D — mint-only)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it(
    "cloudAuthorized() => false yields an unavailable grant; the session schedules a retry and never goes terminal",
    async () => {
      const cloudAuthorizedCalls: number[] = [];
      const cloudAuthorized = (): boolean => {
        cloudAuthorizedCalls.push(cloudAuthorizedCalls.length);
        return false;
      };
      const warnMessages: string[] = [];
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation((message: unknown) => {
          warnMessages.push(String(message));
        });
      const createCalls: string[] = [];
      const webSocketFactory: IStreamWebSocketFactory = {
        create: (url: string): StreamWebSocketLike => {
          createCalls.push(url);
          return new InertFakeSocket();
        },
      };
      const bearerSource: OpenFrameBearerSource = {
        getBearerToken: () => "user-bearer-token",
        identity: { userId: "user-gate-b-test" },
      };

      const built = createRemoteHostTransport<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      >({
        registration: undefined,
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId: "host-gate-b-test",
        userId: "user-gate-b-test",
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: VALID_PUBLIC_KEY,
        hostPqPublicKey: VALID_PQ_KEY,
        bearer: () => bearerSource,
        ...doorOptions(),
        cloudAuthorized,
        auth: null,
        clock: null,
        rpcRegistry: emptyRpcRegistry,
        streamRegistry: emptyStreamRegistry,
        webSocketFactory,
        requestId: () => "req-1",
        proactiveWakeEligible: true,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      expect(built).not.toBeNull();
      if (built === null) {
        throw new Error("expected a built transport");
      }
      const session = built.session;
      let closedFired = false;
      session.onClosed(() => {
        closedFired = true;
      });

      try {
        session.start();

        // The grant provider resolved to `unavailable` FOR THE RIGHT REASON:
        // this is grant-client.ts's own "no user bearer available" wording,
        // which fires ONLY when the mint closure's `getBearerToken()` returned
        // null - i.e. only when `cloudAuthorized()` refused. A network fault or
        // a bad host key would read completely differently here, so this pins
        // the MECHANISM rather than an effect that could be absent for an
        // unrelated reason.
        await vi.waitFor(() => {
          expect(warnMessages.length).toBeGreaterThan(0);
        }, WAIT);
        expect(warnMessages[0]).toContain("no user bearer available");

        // NOT terminal: the session stays alive rather than closing.
        expect(session.isClosed()).toBe(false);
        expect(session.terminalFatal()).toBeNull();
        expect(closedFired).toBe(false);
        // The mint never succeeded, so the relay was never even dialed.
        expect(createCalls).toEqual([]);

        // A retry IS scheduled on its own: the gate re-probes without any
        // external nudge, proving this is backoff and not a stall.
        await vi.waitFor(() => {
          expect(cloudAuthorizedCalls.length).toBeGreaterThanOrEqual(2);
        }, WAIT);
        expect(session.isClosed()).toBe(false);
        expect(session.terminalFatal()).toBeNull();
      } finally {
        closeAndRetire(session);
        warnSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "the gate lives INSIDE the mint closure: a session built while cloudAuthorized() is false mints successfully once the flag flips true, with NO rebuild of the transport",
    async () => {
      // `canProvideBearer` is probed ONCE at build time and the session is
      // cached on `authEpochFor(bearerSource)` - an identity of the SOURCE
      // OBJECT that a verdict transition does not change (see
      // `create-remote-transport.ts`'s `cloudAuthorized` doc). A build-time
      // gate would therefore leave a session permanently unable to mint; this
      // test flips a mutable boolean the closure reads LIVE, on the SAME
      // session `createRemoteHostTransport` is called exactly once to build.
      let authorized = false;
      const cloudAuthorized = (): boolean => authorized;

      const fetchMock = vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grant: "jws-flip-test",
              role: "client",
              expires_in: 120,
              session_grant: "host-token-flip-test",
              session_grant_expires_in: 120,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );
      vi.stubGlobal("fetch", fetchMock);

      const warnMessages: string[] = [];
      const warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation((message: unknown) => {
          warnMessages.push(String(message));
        });
      const createCalls: string[] = [];
      const webSocketFactory: IStreamWebSocketFactory = {
        create: (url: string): StreamWebSocketLike => {
          createCalls.push(url);
          return new InertFakeSocket();
        },
      };
      const bearerSource: OpenFrameBearerSource = {
        getBearerToken: () => "user-bearer-token",
        identity: { userId: "user-gate-c-test" },
      };

      const built = createRemoteHostTransport<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      >({
        registration: undefined,
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId: "host-gate-c-test",
        userId: "user-gate-c-test",
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: VALID_PUBLIC_KEY,
        hostPqPublicKey: VALID_PQ_KEY,
        bearer: () => bearerSource,
        ...doorOptions(),
        cloudAuthorized,
        auth: null,
        clock: null,
        rpcRegistry: emptyRpcRegistry,
        streamRegistry: emptyStreamRegistry,
        webSocketFactory,
        requestId: () => "req-1",
        proactiveWakeEligible: true,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      expect(built).not.toBeNull();
      if (built === null) {
        throw new Error("expected a built transport");
      }
      // The ONE session/transport this test ever builds - nothing below
      // rebuilds it; `authorized` toggles the same closure the session already
      // holds a reference to.
      const session = built.session;

      try {
        session.start();

        // First attempt, flag still false: the mint refuses before it ever
        // reaches the network - the discriminating, not merely absent, signal.
        await vi.waitFor(() => {
          expect(warnMessages.length).toBeGreaterThan(0);
        }, WAIT);
        expect(warnMessages[0]).toContain("no user bearer available");
        expect(fetchMock).not.toHaveBeenCalled();
        expect(createCalls).toEqual([]);

        // Flip the SAME closure's read.
        authorized = true;

        // The next retry (already scheduled by the first failure) now mints
        // successfully and the session proceeds to dial the relay - reaching
        // the socket factory is only possible once the grant resolves
        // `kind: "ok"`, which only a successful mint produces.
        await vi.waitFor(() => {
          expect(createCalls.length).toBeGreaterThan(0);
        }, WAIT);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(String(url)).toBe(
          "https://authn.invalid/api/v3/hosts/host-gate-c-test/attach-grant",
        );
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer user-bearer-token",
        );
        expect(JSON.parse(String(init?.body))).toEqual({
          role: "client",
          session_grant_version: 2,
        });
      } finally {
        closeAndRetire(session);
        warnSpy.mockRestore();
      }
    },
    TEST_BUDGET_MS,
  );
});

describe("remoteOpenAuthFor", () => {
  function row(overrides: Partial<HostListItem>): HostListItem {
    return {
      hostId: "host-1",
      displayName: null,
      platform: null,
      kind: "personal",
      publicKey: VALID_PUBLIC_KEY,
      createdAt: "2026-01-01T00:00:00.000Z",
      status: {
        connectivity: "connectable",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.5.0",
        lastSeenAt: null,
      },
      updatePolicy: "manual",
      ...overrides,
    };
  }

  it("presents the user bearer to a personal host", () => {
    expect(
      remoteOpenAuthFor(
        hostListItemToDirectoryEntry(
          row({ owner: { kind: "user", id: "user-a" } }),
          "wss://relay.invalid",
        ),
      ),
    ).toBe("user-bearer");
  });

  it("presents a session grant to a known team-owned physical host", () => {
    const entry = hostListItemToDirectoryEntry(
      row({ owner: { kind: "team", id: "team-a", name: "Alpha" } }),
      "wss://relay.invalid",
    );
    expect(entry.sandbox).toBeNull();
    expect(remoteOpenAuthFor(entry)).toBe("session-grant");
  });

  it("keeps an ownerless physical host on the user bearer", () => {
    expect(
      remoteOpenAuthFor(
        hostListItemToDirectoryEntry(row({}), "wss://relay.invalid"),
      ),
    ).toBe("user-bearer");
  });

  it("presents a session grant, never the user bearer, to a sandbox host in any lifecycle state", () => {
    for (const sandboxState of ["awake", "suspended", null] as const) {
      expect(
        remoteOpenAuthFor(
          hostListItemToDirectoryEntry(
            row({ kind: "sandbox", sandboxState, sandboxFrozen: false }),
            "wss://relay.invalid",
          ),
        ),
      ).toBe("session-grant");
    }
  });
});

// ── Removal close ──
//
// A team host ends a removed member's sessions with a terminal SESSION fatal
// whose code is `TEAM_MEMBER_REMOVED`. Team hosts are reached over the relay,
// so the session that dies is the cached `RemoteSession` this factory builds -
// and the factory is the one place that knows the host it was built for. The
// app learns of the removal through `reportTeamMemberRemovedClose(hostId)`.
//
// DRIVEN FOR REAL, not by poking the session: no part of `RemoteSession` is
// mocked. `E17RemovalRelayHost` below is the minimum of the wire the session's
// own connect path needs - a relay `attach_ack`, a real responder-side Noise
// handshake (the host key in the options is its real public key) and one
// session-level FATAL sent in-channel in answer to the session's `OPEN`, the
// same frame a team host sends. `remote-session.test.ts` carries the full
// `FakeRelayHost` this is cut down from; it is not exported from that suite
// (importing a test file would re-register its describes here).

const E17_EMPTY_AD = new Uint8Array(0);

function e17Hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function e17FatalDetails(code: string): FatalErrorDetails {
  return {
    code,
    reason: `host ended the session with ${code}`,
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

class E17RelaySocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  private readonly onSendData: (data: string | Uint8Array) => void;

  constructor(onSendData: (data: string | Uint8Array) => void) {
    this.onSendData = onSendData;
  }

  send(data: string | Uint8Array): void {
    this.onSendData(data);
  }

  close(_code: number, _reason: string): void {
    // The session's own close; nothing to model on the host side.
  }
}

/**
 * The relay and host end of one wire: attaches, completes the Noise handshake,
 * and answers the session's first `OPEN` with a session-level FATAL carrying
 * `fatal`. Counts the `OPEN`s it saw, so a test can tell one session from two.
 */
class E17RemovalRelayHost {
  readonly hostKeys: NoiseKeyPair = generateStaticKeyPair();
  readonly hostPqKeys = generateXWingKeyPair();
  /** Unexpected harness-side failures; asserted empty by the tests. */
  readonly errors: unknown[] = [];
  readonly firstMessageLengths: number[] = [];
  openFramesSeen = 0;

  private readonly fatal: FatalErrorDetails;
  /** Every frame received, handled in order, its crypto included. */
  private work: Promise<void> = Promise.resolve();

  constructor(fatal: FatalErrorDetails) {
    this.fatal = fatal;
  }

  get hostPublicKeyHex(): string {
    return e17Hex(this.hostKeys.publicKey);
  }

  /**
   * Settles once every frame received so far has been handled, so a case can
   * end with none of its crypto still running.
   */
  async drained(): Promise<void> {
    for (;;) {
      const tail = this.work;
      await tail;
      if (tail === this.work) return;
    }
  }

  get hostPqPublicKeyWire(): string {
    return btoa(String.fromCharCode(...this.hostPqKeys.publicKey));
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (): StreamWebSocketLike => {
      let noise: NoiseSession | null = null;
      let nextSeq = 0;
      const reassembler = new ChunkReassembler(undefined);
      const socket = new E17RelaySocket((data) => {
        if (typeof data === "string") {
          // Keepalive pings and reauth control frames need no answer here.
          return;
        }
        this.work = this.work
          .then(async () => {
            if (noise === null) {
              this.firstMessageLengths.push(data.byteLength);
              const handshake =
                data.byteLength === NOISE_V2_MESSAGE0_BYTES
                  ? await createResponderHandshakeV2(
                      this.hostKeys,
                      {
                        publicKey: this.hostPqKeys.publicKey,
                        decapsulate: (ciphertext) =>
                          Promise.resolve(
                            xwingDecapsulate(this.hostPqKeys.seed, ciphertext),
                          ),
                      },
                      NOISE_PROLOGUE,
                    )
                  : await createResponderHandshake(
                      this.hostKeys,
                      NOISE_PROLOGUE,
                    );
              await handshake.readMessage(data);
              const msg1 = await handshake.writeMessage(new Uint8Array(0));
              noise = NoiseSession.fromHandshake(
                handshake,
                DEFAULT_REPLAY_WINDOW_SIZE,
              );
              socket.onmessage?.({ type: "binary", data: msg1 });
              return;
            }
            const frame = decodeMuxFrame(
              await noise.decrypt(data, E17_EMPTY_AD),
            );
            const message = reassembler.accept(frame);
            if (
              message === null ||
              message.type !== MuxFrameType.OPEN ||
              message.streamId !== SESSION_CONTROL_STREAM_ID
            ) {
              return;
            }
            this.openFramesSeen += 1;
            const source = new OutboundChunkSource(
              {
                type: MuxFrameType.FATAL,
                streamId: SESSION_CONTROL_STREAM_ID,
                qos: QosClass.INTERACTIVE,
                json: { details: { ...this.fatal } },
                binary: null,
              },
              () => {
                const current = nextSeq;
                nextSeq += 1;
                return current;
              },
              false,
            );
            while (!source.done) {
              const sealed = await noise.encrypt(
                encodeMuxFrame(source.nextFrame()),
                E17_EMPTY_AD,
              );
              socket.onmessage?.({ type: "binary", data: sealed });
            }
          })
          .catch((error: unknown) => {
            this.errors.push(error);
          });
      });
      queueMicrotask(() => {
        socket.onopen?.({ type: "open" });
        socket.onmessage?.({
          type: "text",
          data: JSON.stringify({ type: "attach_ack", role: "client", sid: 1 }),
        });
      });
      return socket;
    },
  };
}

describe("createRemoteHostTransport reports a TEAM_MEMBER_REMOVED session close", () => {
  let reported: Mock<(hostId: string) => void>;
  let unsubscribe: (() => void) | null = null;

  beforeEach(() => {
    reported = vi.fn<(hostId: string) => void>();
    unsubscribe = subscribeTeamMemberRemovedClose(reported);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              grant: "jws-e17-removal",
              role: "client",
              expires_in: 120,
              session_grant: "host-token-e17-removal",
              session_grant_expires_in: 120,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
  });

  afterEach(() => {
    // Every case closes its sessions in `finally`; this is the backstop that
    // keeps the process-wide session cache from leaking a keep-warm entry (and
    // its listeners) into the next case or suite. The process-wide pin state
    // is reset here too, never from a case, whose late `finally` could reach
    // into the case after it.
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    unsubscribe?.();
    unsubscribe = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function transportOnRelay(
    relay: E17RemovalRelayHost,
    hostId: string,
    bearerSource: OpenFrameBearerSource,
  ) {
    return createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId: bearerSource.identity.userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: relay.hostPublicKeyHex,
      hostPqPublicKey: relay.hostPqPublicKeyWire,
      bearer: () => bearerSource,
      ...doorOptions(),
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => "req-e17",
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
  }

  function bearerFor(userId: string): OpenFrameBearerSource {
    return {
      getBearerToken: () => "e17-bearer-token",
      identity: { userId },
    };
  }

  it(
    "waits for the first stored-key read before minting a grant and dials afterwards",
    async () => {
      const relay = new E17RemovalRelayHost(
        e17FatalDetails(TEAM_MEMBER_REMOVED_FATAL_CODE),
      );
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<string | null>();
      const classicalRead = Promise.withResolvers<void>();
      const classicalEntered = Promise.withResolvers<void>();
      const readPq = vi.fn(() => {
        entered.resolve();
        return release.promise;
      });
      installHostKeyPinStore({
        store: {
          read: async () => {
            classicalEntered.resolve();
            await classicalRead.promise;
            return relay.hostPublicKeyHex;
          },
          pin: async () => relay.hostPublicKeyHex,
          readPq,
          readAllPq: () => Promise.reject(new Error("no shared reading")),
          pinPq: async (_hostId, _publicKey, key) => key,
          describeLocation: () => "test",
        },
        onMismatch: () => undefined,
        onPinWriteFailed: () => undefined,
      });
      const hostId = "host-first-read-race";
      const row: HostListItem = {
        hostId,
        publicKey: relay.hostPublicKeyHex,
        pqPublicKey: relay.hostPqPublicKeyWire,
        displayName: null,
        platform: null,
        kind: "personal",
        createdAt: "2026-01-01T00:00:00Z",
        updatePolicy: "manual",
        status: {
          connectivity: "connectable",
          viewerReachability: "unknown",
          clientCloud: "ok",
          updateState: "current",
          appVersion: "2.0.0",
          lastSeenAt: null,
        },
      };
      const admission = applyHostKeyPins([row]);
      await classicalEntered.promise;
      const bearer = bearerFor("user-first-read-race");
      const first = transportOnRelay(relay, hostId, bearer);
      const second = transportOnRelay(relay, hostId, bearer);
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      const closed = Promise.withResolvers<void>();
      first?.session.onClosed(() => closed.resolve());
      try {
        first?.session.start();
        second?.session.start();
        await Promise.resolve();
        expect(vi.mocked(fetch)).not.toHaveBeenCalled();
        expect(relay.firstMessageLengths).toEqual([]);
        classicalRead.resolve();
        await entered.promise;
        expect(readPq).toHaveBeenCalledTimes(1);
        expect(vi.mocked(fetch)).not.toHaveBeenCalled();
        release.resolve(relay.hostPqPublicKeyWire);
        expect(await admission).toHaveLength(1);
        // The dial ends at the host's FATAL, after its whole handshake.
        await closed.promise;
        await relay.drained();
        expect(relay.firstMessageLengths).toEqual([NOISE_V2_MESSAGE0_BYTES]);
        expect(relay.errors).toEqual([]);
      } finally {
        first?.session.close();
        second?.session.close();
        // No crypto of this case may run on into the next.
        await relay.drained();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "reports the host exactly once when its session closes on a TEAM_MEMBER_REMOVED fatal, however many consumers share the session",
    async () => {
      const relay = new E17RemovalRelayHost(
        e17FatalDetails(TEAM_MEMBER_REMOVED_FATAL_CODE),
      );
      const bearerSource = bearerFor("user-e17-removed");
      // Two consumers of one host: the same bearer source and host key land on
      // one cached session, so one close must be one report, not one each.
      const first = transportOnRelay(relay, "host-e17-removed", bearerSource);
      const second = transportOnRelay(relay, "host-e17-removed", bearerSource);
      if (first === null || second === null) {
        throw new Error("expected both transports to build");
      }
      const closed = Promise.withResolvers<void>();
      first.session.onClosed(() => closed.resolve());
      try {
        first.session.start();
        await closed.promise;
        await relay.drained();

        // Positive controls: it was a TERMINAL close, with the removal code,
        // of the one session both consumers share - so the report below is
        // about the right event and not about nothing having run.
        expect(first.session.terminalFatal()?.code).toBe(
          TEAM_MEMBER_REMOVED_FATAL_CODE,
        );
        expect(second.session.isClosed()).toBe(true);
        expect(relay.openFramesSeen).toBe(1);
        expect(relay.firstMessageLengths).toEqual([NOISE_V2_MESSAGE0_BYTES]);
        expect(relay.errors).toEqual([]);

        expect(reported.mock.calls).toEqual([["host-e17-removed"]]);

        // Releasing the closed session afterwards is not a second close.
        closeAndRetire(first.session);
        closeAndRetire(second.session);
        expect(reported.mock.calls).toEqual([["host-e17-removed"]]);
      } finally {
        closeAndRetire(first.session);
        closeAndRetire(second.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "reports nothing when the session closes terminally on a fatal with another code",
    async () => {
      const relay = new E17RemovalRelayHost(e17FatalDetails("INCOMPATIBLE"));
      const built = transportOnRelay(
        relay,
        "host-e17-incompatible",
        bearerFor("user-e17-incompatible"),
      );
      if (built === null) {
        throw new Error("expected a built transport");
      }
      const closed = Promise.withResolvers<void>();
      built.session.onClosed(() => closed.resolve());
      try {
        built.session.start();
        await closed.promise;
        await relay.drained();

        // Positive control: the same wire, the same terminal close - only the
        // code differs - so the empty report list is the code's doing.
        expect(built.session.terminalFatal()?.code).toBe("INCOMPATIBLE");
        expect(relay.openFramesSeen).toBe(1);
        expect(relay.errors).toEqual([]);

        expect(reported).not.toHaveBeenCalled();
      } finally {
        closeAndRetire(built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it("reports nothing when the caller closes the session", () => {
    const relay = new E17RemovalRelayHost(
      e17FatalDetails(TEAM_MEMBER_REMOVED_FATAL_CODE),
    );
    const built = transportOnRelay(
      relay,
      "host-e17-caller-close",
      bearerFor("user-e17-caller-close"),
    );
    if (built === null) {
      throw new Error("expected a built transport");
    }
    let closedEvents = 0;
    built.session.onClosed(() => {
      closedEvents += 1;
    });
    built.session.start();

    closeAndRetire(built.session);

    // Positive control: the session did close, and as a CALLER close - no
    // fatal on it. The host never got the chance to send its removal fatal.
    expect(closedEvents).toBe(1);
    expect(built.session.terminalFatal()).toBeNull();
    expect(reported).not.toHaveBeenCalled();
  });
});

describe("createRemoteHostTransport grant mint across a user-era change", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function startGrantCallbackHarness(
    hostId: string,
    beforeGrant: (stillAsked: () => boolean) => Promise<boolean>,
  ) {
    const userId = `user-${hostId}`;
    let currentToken = "sign-in-A";
    const requests: { readonly authorization: string | null }[] = [];
    const responses: ((response: Response) => void)[] = [];
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      requests.push({
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const pending = deferred<Response>();
      responses.push(pending.resolve);
      return pending.promise;
    });
    vi.stubGlobal("fetch", fetchMock);
    const tokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: (): Promise<HostTokenMintOutcome> =>
        Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    const preflightStarted = deferred<void>();
    const preflightSettled = deferred<void>();
    const built = createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: VALID_PUBLIC_KEY,
      hostPqPublicKey: VALID_PQ_KEY,
      bearer: () => ({
        getBearerToken: () => currentToken,
        identity: { userId },
      }),
      hostTokens: tokens,
      beforeGrant: async (stillAsked) => {
        preflightStarted.resolve();
        try {
          return await beforeGrant(stillAsked);
        } finally {
          preflightSettled.resolve();
        }
      },
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: { create: () => new InertFakeSocket() },
      requestId: () => `req-${hostId}`,
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (built === null) throw new Error("expected a built remote transport");
    built.session.start();
    return {
      built,
      tokens,
      userId,
      fetchMock,
      preflightStarted: preflightStarted.promise,
      preflightSettled: preflightSettled.promise,
      requests,
      answerAt: (index: number, response: Response): void => {
        const answer = responses[index];
        if (answer === undefined) throw new Error(`no request ${index}`);
        answer(response);
      },
      rotateTo: (token: string): void => {
        currentToken = token;
      },
    };
  }

  it("aborts a held attach-grant HTTP request when the transport lifetime ends", async () => {
    const lifetime = new AbortController();
    const pending = await startPendingRelayMintImpl(
      "grant-http-abort-on-close",
      { mintSignal: lifetime.signal },
      null,
    );
    try {
      await pending.requestStarted(0);
      const requestSignal = pending.requestSignal(0);
      if (requestSignal === null)
        throw new Error("attach-grant request did not receive a signal");
      expect(requestSignal.aborted).toBe(false);

      lifetime.abort();

      expect(requestSignal.aborted).toBe(true);
    } finally {
      closeAndRetire(pending.built.session);
    }
  });

  it("waits for pre-grant sign-in sync and mints with the same-user replacement", async () => {
    const preflight = deferred<boolean>();
    const pending = startGrantCallbackHarness(
      "pre-grant-same-user-replacement",
      () => preflight.promise,
    );
    try {
      await pending.preflightStarted;
      expect(pending.fetchMock).not.toHaveBeenCalled();
      pending.rotateTo("sign-in-B");
      preflight.resolve(true);
      await vi.waitFor(() => expect(pending.requests).toHaveLength(1));
      expect(pending.requests[0]?.authorization).toBe("Bearer sign-in-B");
      pending.answerAt(
        0,
        new Response(
          JSON.stringify({
            grant: "preflight-grant",
            role: "client",
            expires_in: 300,
            session_grant: "preflight-host-token",
            session_grant_expires_in: 3_600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    } finally {
      closeAndRetire(pending.built.session);
    }
  });

  it("adopts a successful grant when the same user's sign-in rotates in flight", async () => {
    const pending = startGrantCallbackHarness(
      "same-user-rotation-during-successful-mint",
      async () => true,
    );
    try {
      await vi.waitFor(() => expect(pending.requests).toHaveLength(1));
      expect(pending.requests[0]?.authorization).toBe("Bearer sign-in-A");
      pending.rotateTo("sign-in-B");
      pending.answerAt(
        0,
        new Response(
          JSON.stringify({
            grant: "same-account-grant",
            role: "client",
            expires_in: 300,
            session_grant: "same-account-host-token",
            session_grant_expires_in: 3_600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      await vi.waitFor(() =>
        expect(
          pending.tokens.current(
            pending.userId,
            "same-user-rotation-during-successful-mint",
          )?.token,
        ).toBe("same-account-host-token"),
      );
    } finally {
      closeAndRetire(pending.built.session);
    }
  });

  type PendingTokenSource = {
    readonly source?: HostTokenSource;
    readonly persistence?: HostTokenPersistence;
    readonly opensReleasedWay?: () => boolean;
    readonly mintSignal?: AbortSignal;
  };

  type PendingRelayMint = {
    readonly built: RemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >;
    readonly tokens: HostTokenSource;
    readonly userId: string;
    readonly states: string[];
    readonly warnings: string[];
    readonly request: (index: number) => Deferred<Response>;
    readonly requestStarted: (index: number) => Promise<void>;
    readonly requestSignal: (index: number) => AbortSignal | null;
  };

  const DEFAULT_PENDING_TOKEN_SOURCE: PendingTokenSource = {};

  function tokenAt(label: string, iat: number, expiresAtMs: number): HostToken {
    return {
      token: `${label}.${Buffer.from(
        JSON.stringify({ exp: 2_000_000_000, iat }),
      ).toString("base64url")}.signature`,
      expiresAtMs,
    };
  }

  function olderRenewalHeldAheadOfFailedMint(
    userId: string,
    hostId: string,
    older: HostToken,
    later: HostToken,
  ) {
    let table: HostTokenTable = new Map();
    const olderWriteStarted = deferred<void>();
    const releaseOlderWrite = deferred<void>();
    const laterWriteStarted = deferred<void>();
    const releaseLaterWrite = deferred<void>();
    const laterAdoptionSettled = deferred<void>();
    const persistence: HostTokenPersistence = {
      load: () => Promise.resolve(table),
      update: async (change) => {
        const next = change(table);
        const written = next.get(userId)?.get(hostId) ?? null;
        if (written?.token === older.token) {
          table = next;
          olderWriteStarted.resolve(undefined);
          await releaseOlderWrite.promise;
          return table;
        }
        if (written?.token === later.token) {
          laterWriteStarted.resolve(undefined);
          await releaseLaterWrite.promise;
          throw new Error("The credentials write failed after its store check");
        }
        table = next;
        return table;
      },
    };
    const source = createHostTokenSource({
      persistence,
      mint: (): Promise<HostTokenMintOutcome> =>
        Promise.resolve({ kind: "ok", token: older }),
      signIn: () => "sign-in-token",
      now: () => Date.now(),
    });
    const tokens: HostTokenSource = {
      ...source,
      adopt: async (
        adoptingUserId,
        adoptingHostId,
        token,
        era,
        stillWanted,
      ) => {
        try {
          return await source.adopt(
            adoptingUserId,
            adoptingHostId,
            token,
            era,
            stillWanted,
          );
        } finally {
          if (token.token === later.token)
            laterAdoptionSettled.resolve(undefined);
        }
      },
    };
    return {
      tokens,
      olderWriteStarted: olderWriteStarted.promise,
      releaseOlderWrite: () => releaseOlderWrite.resolve(undefined),
      laterWriteStarted: laterWriteStarted.promise,
      releaseLaterWrite: () => releaseLaterWrite.resolve(undefined),
      laterAdoptionSettled: laterAdoptionSettled.promise,
    };
  }

  async function waitForReauthRequest(
    sendSignOfLife: () => Promise<void>,
    requestStarted: Promise<void>,
  ): Promise<void> {
    let requestArrived = false;
    const started = requestStarted.then(() => {
      requestArrived = true;
    });
    await advanceFeedingHost(() => requestArrived, sendSignOfLife);
    await started;
  }

  function holdFirstWriteThenFail(backing: HostTokenPersistence) {
    let firstWrite = true;
    const started = deferred<void>();
    const release = deferred<void>();
    const persistence: HostTokenPersistence = {
      load: () => backing.load(),
      update: async (change) => {
        if (firstWrite) {
          firstWrite = false;
          started.resolve(undefined);
          await release.promise;
          throw new Error("The credentials lock stayed busy; nothing saved");
        }
        return backing.update(change);
      },
    };
    return {
      persistence,
      started: started.promise,
      release: () => release.resolve(undefined),
    };
  }

  /** A relay transport whose first grant mint is held at authn until the test answers it. */
  async function startPendingRelayMint(
    hostId: string,
    persistence: HostTokenPersistence,
    relay: FakeRelayHost | null,
    tokenSource: PendingTokenSource,
  ): Promise<PendingRelayMint> {
    return startPendingRelayMintImpl(
      hostId,
      { ...tokenSource, persistence },
      relay,
    );
  }

  function startPendingRelayMintFromSource(
    hostId: string,
    relay: FakeRelayHost | null,
    tokenSource: PendingTokenSource & { readonly source: HostTokenSource },
  ): Promise<PendingRelayMint> {
    return startPendingRelayMintImpl(hostId, tokenSource, relay);
  }

  async function startPendingRelayMintImpl(
    hostId: string,
    tokenSource: PendingTokenSource,
    relay: FakeRelayHost | null,
  ): Promise<PendingRelayMint> {
    type MintRequest = {
      readonly answer: Deferred<Response>;
      readonly started: Deferred<void>;
      signal: AbortSignal | null;
    };
    const requests = new Map<number, MintRequest>();
    let fetchIndex = 0;
    const requestAt = (index: number): MintRequest => {
      const existing = requests.get(index);
      if (existing !== undefined) return existing;
      const created = {
        answer: deferred<Response>(),
        started: deferred<void>(),
        signal: null,
      };
      requests.set(index, created);
      return created;
    };
    const request = (index: number): Deferred<Response> =>
      requestAt(index).answer;
    const requestStarted = (index: number): Promise<void> =>
      requestAt(index).started.promise;
    const warnings: string[] = [];
    const fetchMock: typeof fetch = (_input, init) => {
      const current = requestAt(fetchIndex);
      current.signal = init?.signal ?? null;
      current.started.resolve(undefined);
      fetchIndex += 1;
      return current.answer.promise;
    };
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });

    const userId = `user-${hostId}`;
    const bearerSource: OpenFrameBearerSource = {
      getBearerToken: () => "sign-in-token",
      identity: { userId },
    };
    const states: string[] = [];
    const tokens =
      tokenSource.source ??
      createHostTokenSource({
        persistence:
          tokenSource.persistence ?? createMemoryHostTokenPersistence(),
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
    const built = createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: tokenSource.opensReleasedWay ?? (() => false),
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey:
        relay === null ? VALID_PUBLIC_KEY : e17Hex(relay.hostStaticPublicKey),
      hostPqPublicKey:
        relay === null ? VALID_PQ_KEY : relay.hostPqPublicKeyWire,
      bearer: () => bearerSource,
      hostTokens: tokens,
      ...(tokenSource.mintSignal === undefined
        ? {}
        : { mintSignal: tokenSource.mintSignal }),
      door: null,
      showsNobodySignedIn: false,
      onState: (_refusedHostId, state) => states.push(state),
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: {
        create: (url, priority) => {
          return relay === null
            ? new InertFakeSocket()
            : relay.factory.create(url, priority);
        },
      },
      requestId: () => `req-${hostId}`,
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (built === null) throw new Error("expected a built remote transport");
    built.session.start();
    await requestStarted(0);
    return {
      built,
      tokens,
      userId,
      states,
      warnings,
      request,
      requestStarted,
      requestSignal: (index) => requestAt(index).signal,
    };
  }

  function relayGrantResponseForLifetime(
    grant: string,
    hostToken: string,
    hostTokenExpiresInSeconds: number,
    relayGrantExpiresInSeconds: number,
  ): Response {
    return new Response(
      JSON.stringify({
        grant,
        role: "client",
        expires_in: relayGrantExpiresInSeconds,
        session_grant: hostToken,
        session_grant_expires_in: hostTokenExpiresInSeconds,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  async function assertLateGrantAnswerIsDropped(
    hostId: string,
    response: Response,
  ): Promise<void> {
    const pending = await startPendingRelayMint(
      hostId,
      createMemoryHostTokenPersistence(),
      null,
      DEFAULT_PENDING_TOKEN_SOURCE,
    );
    const { built, tokens, userId, states, warnings } = pending;
    const adopt = vi.spyOn(tokens, "adopt");
    try {
      await tokens.forgetUser(userId);
      pending.request(0).resolve(response);

      await vi.waitFor(() => {
        expect(
          warnings.some((message) =>
            message.includes("signed out while the relay pass was minted"),
          ),
        ).toBe(true);
      }, WAIT);
      expect(built.session.isClosed()).toBe(false);
      expect(built.session.terminalFatal()).toBeNull();
      expect(adopt).not.toHaveBeenCalled();
      expect(tokens.current(userId, hostId)).toBeNull();
      expect(states).toEqual([]);
    } finally {
      closeAndRetire(built.session);
    }
  }

  it("reports a not-admitted relay-pass answer to the door while its session is open (guard)", async () => {
    const pending = await startPendingRelayMint(
      "late-answer-open",
      createMemoryHostTokenPersistence(),
      null,
      DEFAULT_PENDING_TOKEN_SOURCE,
    );
    try {
      pending.request(0).resolve(new Response("", { status: 404 }));
      await vi.waitFor(() => {
        expect(pending.states).toEqual(["not-admitted"]);
      }, WAIT);
    } finally {
      closeAndRetire(pending.built.session);
    }
  });

  it("reports nothing when a not-admitted relay-pass answer arrives after its session closed", async () => {
    vi.useFakeTimers();
    try {
      const pending = await startPendingRelayMint(
        "late-answer-closed",
        createMemoryHostTokenPersistence(),
        null,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );
      const eraReads = vi.spyOn(pending.tokens, "era");
      closeAndRetire(pending.built.session);
      const readsBeforeAnswer = eraReads.mock.calls.length;
      pending.request(0).resolve(new Response("", { status: 404 }));
      // The mint re-reads the era once authn answers: the answer has been taken.
      await vi.waitFor(() => {
        expect(eraReads.mock.calls.length).toBeGreaterThan(readsBeforeAnswer);
      }, WAIT);
      // Past the longest redial backoff: no later report either.
      await vi.advanceTimersByTimeAsync(RECONNECT_MAX_BACKOFF_MS);
      expect(pending.states).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the held host-only token when a successful relay-pass answer arrives after its session closed and the sessions were retired", async () => {
    vi.useFakeTimers();
    try {
      const hostId = "late-ok-after-close";
      const pending = await startPendingRelayMint(
        hostId,
        createMemoryHostTokenPersistence(),
        null,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );
      const { tokens, userId } = pending;
      await tokens.adopt(
        userId,
        hostId,
        { token: "held-host-token", expiresAtMs: Date.now() + 3_600_000 },
        tokens.era(userId),
        () => true,
      );
      const adopt = vi.spyOn(tokens, "adopt");
      const eraReads = vi.spyOn(tokens, "era");
      closeAndRetire(pending.built.session);
      const readsBeforeAnswer = eraReads.mock.calls.length;

      pending
        .request(0)
        .resolve(
          relayGrantResponseForLifetime(
            "late-relay-pass",
            "late-host-token",
            3_600,
            300,
          ),
        );
      // The mint re-reads the era once authn answers: the answer has been taken.
      await vi.waitFor(() => {
        expect(eraReads.mock.calls.length).toBeGreaterThan(readsBeforeAnswer);
      }, WAIT);
      // Past the longest redial backoff: no later write or report either.
      await vi.advanceTimersByTimeAsync(RECONNECT_MAX_BACKOFF_MS);

      expect(adopt).not.toHaveBeenCalled();
      expect(tokens.current(userId, hostId)?.token).toBe("held-host-token");
      expect(pending.states).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a successful relay-pass answer that arrives after forgetUser", async () => {
    await assertLateGrantAnswerIsDropped(
      "era-late-ok",
      relayGrantResponseForLifetime(
        "late-relay-pass",
        "late-host-token",
        3_600,
        300,
      ),
    );
  });

  it("drops a not-admitted relay-pass answer that arrives after forgetUser", async () => {
    await assertLateGrantAnswerIsDropped(
      "era-late-not-admitted",
      new Response("", { status: 404 }),
    );
  });

  it("adopts a relay grant at the current era in a newly opened window", async () => {
    const hostId = "era-new-window-relay";
    const userId = "user-new-window";
    const tokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    await tokens.forgetUser(userId);
    const fetchMock = vi.fn<typeof fetch>(async () =>
      relayGrantResponseForLifetime(
        "new-window-relay-pass",
        "new-window-host-token",
        3_600,
        300,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const bearerSource: OpenFrameBearerSource = {
      getBearerToken: () => "new-sign-in-token",
      identity: { userId },
    };
    const built = createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: VALID_PUBLIC_KEY,
      hostPqPublicKey: VALID_PQ_KEY,
      bearer: () => bearerSource,
      hostTokens: tokens,
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: { create: () => new InertFakeSocket() },
      requestId: () => `req-${hostId}`,
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (built === null) throw new Error("expected a built remote transport");

    try {
      expect(tokens.era(userId)).toBe(1);
      built.session.start();
      await vi.waitFor(() =>
        expect(tokens.current(userId, hostId)?.token).toBe(
          "new-window-host-token",
        ),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(tokens.era(userId)).toBe(1);
    } finally {
      closeAndRetire(built.session);
    }
  });

  it("uses the unsaved host token in OPEN when saving it throws", async () => {
    const hostId = "era-unreadable-adopt-write";
    const persistence = createMemoryHostTokenPersistence();
    const failingPersistence: HostTokenPersistence = {
      load: () => persistence.load(),
      update: async (_change) => {
        throw new Error("The credentials lock stayed busy; nothing was saved");
      },
    };
    const relay = new FakeRelayHost();
    const pending = await startPendingRelayMint(
      hostId,
      failingPersistence,
      relay,
      DEFAULT_PENDING_TOKEN_SOURCE,
    );

    try {
      (await pending.request(0)).resolve(
        relayGrantResponseForLifetime(
          "unreadable-adopt-relay-pass",
          "unreadable-adopt-host-token",
          3_600,
          300,
        ),
      );

      await vi.waitFor(
        () => expect(relay.openGrants).toEqual(["unreadable-adopt-host-token"]),
        WAIT,
      );

      expect(relay.openBearers).toEqual([""]);
      expect(await failingPersistence.load()).toEqual(new Map());
    } finally {
      closeAndRetire(pending.built.session);
    }
  });

  it(
    "opens with the minted host token when a later stored token refuses adopt",
    async () => {
      const hostId = "era-unreadable-adopt-refused-write";
      const userId = `user-${hostId}`;
      const persistence = createMemoryHostTokenPersistence();
      const storedToken = tokenAt(
        "other-process-stored-host-token",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const mintedToken = tokenAt(
        "refused-write-minted-token",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      await persistence.update(
        () => new Map([[userId, new Map([[hostId, storedToken]])]]),
      );
      const relay = new FakeRelayHost();
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );
      const openReceived = relay.received.next(
        (message) => message.type === MuxFrameType.OPEN,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "refused-write-pass",
              mintedToken.token,
              3_600,
              300,
            ),
          );
        await openReceived;
        expect(relay.openGrants).toEqual([mintedToken.token]);
        expect(pending.tokens.current(userId, hostId)).toEqual(storedToken);
      } finally {
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not fall back to an older usable row when a failed-save mint expires before OPEN",
    async () => {
      let now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const hostId = "era-failed-save-expired-before-open";
      const userId = `user-${hostId}`;
      const olderToken: HostToken = {
        token: "older-usable-stored-token",
        expiresAtMs: now + 3_600_000,
      };
      const backing = createMemoryHostTokenPersistence();
      await backing.update(
        () => new Map([[userId, new Map([[hostId, olderToken]])]]),
      );
      const writeStarted = deferred<void>();
      const releaseWrite = deferred<void>();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async () => {
          writeStarted.resolve(undefined);
          await releaseWrite.promise;
          throw new Error("The credentials lock stayed busy; nothing saved");
        },
      };
      const relay = new FakeRelayHost();
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "failed-save-expired-pass",
              "expired-failed-save-token",
              1,
              300,
            ),
          );
        await writeStarted.promise;
        const nextMintStarted = pending.requestStarted(1);
        now += 2_000;
        releaseWrite.resolve(undefined);
        await nextMintStarted;

        expect(relay.openGrants).toEqual([]);
      } finally {
        releaseWrite.resolve(undefined);
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "uses an older renewal token announced while a newer reauth save fails",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-older-renewal-announced-after-reauth";
      const userId = `user-${hostId}`;
      const initialToken = tokenAt(
        "initial-session-token",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const olderToken = tokenAt(
        "independent-renewal-A",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const laterToken = tokenAt(
        "session-reauth-B",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const writes = olderRenewalHeldAheadOfFailedMint(
        userId,
        hostId,
        olderToken,
        laterToken,
      );
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMintFromSource(hostId, relay, {
        source: writes.tokens,
      });
      let renewal: Promise<unknown> | null = null;

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "initial-pass",
              initialToken.token,
              3_600,
              3_600,
            ),
          );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );

        renewal = writes.tokens.renew(userId, [hostId]);
        await writes.olderWriteStarted;
        const reauthRequest = pending.request(1);
        await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.requestStarted(1),
        );
        const mintedUpdate = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        reauthRequest.resolve(
          relayGrantResponseForLifetime(
            "reauth-pass",
            laterToken.token,
            3_600,
            3_600,
          ),
        );
        await writes.laterWriteStarted;
        await mintedUpdate;

        const olderAnnounceUpdate = relay.received.next(
          (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
        );
        writes.releaseOlderWrite();
        await renewal;
        await olderAnnounceUpdate;

        writes.releaseLaterWrite();
        await writes.laterAdoptionSettled;
        const afterFailedSave = relay.received.next(
          (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
        );
        pending.built.session.notifyBearerRotated();
        await afterFailedSave;
        await settleNoise();

        expect(relay.credentialUpdates).toEqual([
          { bearer: laterToken.token },
          { bearer: olderToken.token },
          { bearer: olderToken.token },
        ]);
      } finally {
        writes.releaseOlderWrite();
        writes.releaseLaterWrite();
        if (renewal !== null) await Promise.allSettled([renewal]);
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps a newer saved token when an older adoption fails late",
    async () => {
      const hostId = "era-unreadable-adopt-late-failure";
      const backing = createMemoryHostTokenPersistence();
      const heldWrite = holdFirstWriteThenFail(backing);
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        heldWrite.persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );
      const newerToken: HostToken = {
        token: "newer-saved-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };

      try {
        (await pending.request(0)).resolve(
          relayGrantResponseForLifetime(
            "older-pass",
            "older-unsaved-host-token",
            3_600,
            300,
          ),
        );
        await heldWrite.started;

        await expect(
          pending.tokens.adopt(
            pending.userId,
            hostId,
            newerToken,
            pending.tokens.era(pending.userId),
            () => true,
          ),
        ).resolves.toBe(true);
        expect(pending.tokens.current(pending.userId, hostId)).toEqual(
          newerToken,
        );

        const savedUpdate = relay.received.next(
          credentialUpdateOf(newerToken.token),
        );
        heldWrite.release();
        await savedUpdate;
        expect(relay.openGrants).toEqual(["older-unsaved-host-token"]);
        expect(relay.errors).toEqual([]);
      } finally {
        heldWrite.release();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "pushes a reauth token after released-way permission is withdrawn during a failed save",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "released-way-permission-withdrawn-during-token-save";
      const firstToken: HostToken = {
        token: "released-initial-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const laterToken: HostToken = {
        token: "released-reauth-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const userId = `user-${hostId}`;
      const backing = createMemoryHostTokenPersistence();
      const adoptStarted = deferred<void>();
      const releaseAdopt = deferred<void>();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          const next = change(await backing.load());
          if (next.get(userId)?.get(hostId)?.token !== laterToken.token)
            return backing.update(() => next);
          adoptStarted.resolve(undefined);
          await releaseAdopt.promise;
          throw new Error("The credentials lock stayed busy; nothing saved");
        },
      };
      const baseTokens = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      let opensReleasedWay = true;
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      relay.decideOpen = (_grant, openIndex) =>
        openIndex === 0
          ? {
              kind: "fatal",
              details: {
                code: "UNAUTHORIZED",
                reason: "released-host-token-refusal",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            }
          : { kind: "ack" };
      const pending = await startPendingRelayMintFromSource(hostId, relay, {
        source: baseTokens,
        opensReleasedWay: () => opensReleasedWay,
      });

      try {
        const firstOpen = relay.received.next(
          (message) => message.type === MuxFrameType.OPEN,
        );
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "released-initial-pass",
              firstToken.token,
              3_600,
              3_600,
            ),
          );
        await firstOpen;
        const releasedRedial = pending.request(1);
        let redialArrived = false;
        const redialStarted = pending.requestStarted(1).then(() => {
          redialArrived = true;
        });
        // The refusal lands before the clock moves: past the open's own timeout
        // it would be an ordinary loss, and the redial would present the token.
        await settleNoise();
        while (!redialArrived) await vi.advanceTimersToNextTimerAsync();
        await redialStarted;
        const secondOpen = relay.received.next(
          (message) => message.type === MuxFrameType.OPEN,
        );
        releasedRedial.resolve(
          relayGrantResponseForLifetime(
            "released-redial-pass",
            firstToken.token,
            3_600,
            3_600,
          ),
        );
        await secondOpen;
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );

        const reauthRequest = pending.request(2);
        await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.requestStarted(2),
        );
        const signInUpdate = relay.received.next(
          credentialUpdateOf("sign-in-token"),
        );
        const pushedAfterSave = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        reauthRequest.resolve(
          relayGrantResponseForLifetime(
            "released-reauth-pass",
            laterToken.token,
            3_600,
            3_600,
          ),
        );
        await adoptStarted.promise;
        await signInUpdate;
        opensReleasedWay = false;
        releaseAdopt.resolve(undefined);
        await pushedAfterSave;

        expect(pending.tokens.current(pending.userId, hostId)?.token).toBe(
          firstToken.token,
        );
      } finally {
        releaseAdopt.resolve(undefined);
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "opens with its mint and pushes the token announced by another-host persistence after admission",
    async () => {
      const hostId = "era-unreadable-adopt-unannounced-change";
      const otherHostId = `${hostId}-other`;
      const userId = `user-${hostId}`;
      const ownToken: HostToken = {
        token: "session-minted",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const laterToken: HostToken = {
        token: "other-process",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const otherHostToken: HostToken = {
        token: "other-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      let table: HostTokenTable = new Map();
      const backing: HostTokenPersistence = {
        load: async () => table,
        update: async (change) => {
          const merged = new Map(table);
          const userTokens = new Map(merged.get(userId) ?? []);
          userTokens.set(hostId, laterToken);
          merged.set(userId, userTokens);
          table = change(merged);
          return table;
        },
      };
      const heldWrite = holdFirstWriteThenFail(backing);
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        heldWrite.persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "session-pass",
              ownToken.token,
              3_600,
              300,
            ),
          );
        await heldWrite.started;

        await pending.tokens.adopt(
          userId,
          otherHostId,
          otherHostToken,
          pending.tokens.era(userId),
          () => true,
        );
        const openReceived = relay.received.next(
          (message) => message.type === MuxFrameType.OPEN,
        );
        const announcedUpdate = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        heldWrite.release();
        await Promise.all([openReceived, announcedUpdate]);

        expect(relay.openGrants).toEqual([ownToken.token]);
      } finally {
        heldWrite.release();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "sends a later token in CREDENTIAL_UPDATE when a renewal loses to another process's file token",
    async () => {
      const hostId = "era-unreadable-ready-renewal-merges-later-token";
      const userId = `user-${hostId}`;
      const initialToken = tokenAt(
        "ready-session-token",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const renewalToken = tokenAt(
        "renewal-token-loses",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const laterFileToken = tokenAt(
        "other-process-later-token",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const backing = createMemoryHostTokenPersistence();
      let mergeLaterToken = false;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          if (mergeLaterToken) {
            mergeLaterToken = false;
            await backing.update((table) => {
              const next = new Map(table);
              const userTokens = new Map(next.get(userId) ?? []);
              userTokens.set(hostId, laterFileToken);
              next.set(userId, userTokens);
              return next;
            });
          }
          return backing.update(change);
        },
      };
      const tokens = createHostTokenSource({
        persistence,
        mint: () => Promise.resolve({ kind: "ok", token: renewalToken }),
        signIn: (readUserId) =>
          readUserId === userId ? "sign-in-token" : null,
        now: () => Date.now(),
      });
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMintFromSource(hostId, relay, {
        source: tokens,
      });
      const ready = deferred<void>();
      const unsubscribeReady =
        pending.built.session.subscribeAvailabilityRecovered(() =>
          ready.resolve(undefined),
        );
      const openReceived = relay.received.next(
        (message) => message.type === MuxFrameType.OPEN,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "ready-session-pass",
              initialToken.token,
              3_600,
              300,
            ),
          );
        await Promise.all([openReceived, ready.promise]);

        mergeLaterToken = true;
        const laterTokenUpdate = relay.received.next(
          credentialUpdateOf(laterFileToken.token),
        );
        await tokens.renew(userId, [hostId]);
        await laterTokenUpdate;

        expect(relay.credentialUpdates).toEqual([
          { bearer: laterFileToken.token },
        ]);
      } finally {
        unsubscribeReady();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not send a token merged after an era move with no host-row announce",
    async () => {
      const hostId = "era-unreadable-silent-merge-after-move";
      const otherHostId = `${hostId}-other`;
      const userId = `user-${hostId}`;
      const ownToken: HostToken = {
        token: "old-era-session-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const silentToken: HostToken = {
        token: "new-era-silent-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const otherHostToken: HostToken = {
        token: "new-era-other-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      let table: HostTokenTable = new Map();
      const backing: HostTokenPersistence = {
        load: async () => table,
        update: async (change) => {
          const merged = new Map(table);
          const userTokens = new Map(merged.get(userId) ?? []);
          userTokens.set(hostId, silentToken);
          merged.set(userId, userTokens);
          table = change(merged);
          return table;
        },
      };
      const heldWrite = holdFirstWriteThenFail(backing);
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        heldWrite.persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "old-era-pass",
              ownToken.token,
              3_600,
              300,
            ),
          );
        await heldWrite.started;
        const firstOpen = relay.received.next(
          (message) => message.type === MuxFrameType.OPEN,
        );
        heldWrite.release();
        await firstOpen;
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openGrants).toEqual([ownToken.token]);

        await pending.tokens.forgetUser(userId);
        const newEra = pending.tokens.era(userId);
        await pending.tokens.adopt(
          userId,
          otherHostId,
          otherHostToken,
          newEra,
          () => true,
        );
        expect(
          (await heldWrite.persistence.load()).get(userId)?.get(hostId),
        ).toEqual(silentToken);

        countWebCrypto();
        pending.built.session.notifyBearerRotated();
        await settleNoise();

        expect(relay.credentialUpdates).toEqual([]);
      } finally {
        heldWrite.release();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not present a token retired by the era read during a host-token announce",
    async () => {
      const hostId = "era-unreadable-retire-during-announce-read";
      const userId = `user-${hostId}`;
      const source = createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: () => Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const retirementFinished = deferred<void>();
      let retireOnEraRead = false;
      const tokens: HostTokenSource = {
        ...source,
        era: (readUserId) => {
          if (retireOnEraRead && readUserId === userId) {
            retireOnEraRead = false;
            void source
              .forgetUser(readUserId)
              .then(() => retirementFinished.resolve(undefined));
          }
          return source.era(readUserId);
        },
      };
      const initialToken: HostToken = {
        token: "era-read-initial-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const retiredToken: HostToken = {
        token: "era-read-retired-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMintFromSource(hostId, relay, {
        source: tokens,
      });
      const ready = deferred<void>();
      const unsubscribeReady =
        pending.built.session.subscribeAvailabilityRecovered(() =>
          ready.resolve(undefined),
        );
      const openReceived = relay.received.next(
        (message) => message.type === MuxFrameType.OPEN,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              "era-read-ready-pass",
              initialToken.token,
              3_600,
              300,
            ),
          );
        await Promise.all([openReceived, ready.promise]);

        countWebCrypto();
        const era = tokens.era(userId);
        retireOnEraRead = true;
        await tokens.adopt(userId, hostId, retiredToken, era, () => true);
        await retirementFinished.promise;
        await settleNoise();

        expect(tokens.current(userId, hostId)).toBeNull();
        expect(relay.credentialUpdates).toEqual([]);
      } finally {
        unsubscribeReady();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not reauth with a grant whose save completes after its era moves",
    async () => {
      vi.useFakeTimers();
      const hostId = "era-unreadable-reauth-era-move";
      const userId = `user-${hostId}`;
      const initialPass = "current-relay-pass";
      const retiredPass = "retired-era-relay-pass";
      const initialToken = "current-era-host-token";
      const retiredToken = "retired-era-host-token";
      const backing = createMemoryHostTokenPersistence();
      const writeStarted = deferred<void>();
      const releaseWrite = deferred<void>();
      let holdNextWrite = false;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          if (holdNextWrite) {
            holdNextWrite = false;
            writeStarted.resolve(undefined);
            await releaseWrite.promise;
          }
          return backing.update(change);
        },
      };
      const relay = new FakeRelayHost();
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        pending
          .request(0)
          .resolve(
            relayGrantResponseForLifetime(
              initialPass,
              initialToken,
              3_600,
              3_600,
            ),
          );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.attachGrants).toEqual([initialPass]);

        holdNextWrite = true;
        const reauthRequest = pending.request(1);
        await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.requestStarted(1),
        );
        reauthRequest.resolve(
          relayGrantResponseForLifetime(
            retiredPass,
            retiredToken,
            3_600,
            3_600,
          ),
        );
        await writeStarted.promise;

        await pending.tokens.forgetUser(userId);
        releaseWrite.resolve(undefined);
        await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.requestStarted(2),
        );

        expect(pending.built.session.isReady()).toBe(true);
        expect(relay.attachGrants).toEqual([initialPass]);
        expect(relay.openGrants).toEqual([initialToken]);
        expect(relay.relayControlFrames).not.toContain(
          JSON.stringify({ type: "reauth", grant: retiredPass }),
        );
      } finally {
        releaseWrite.resolve(undefined);
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it("does not mint a relay pass when the host-token era is unissued", async () => {
    const hostId = "era-unissued-relay";
    const userId = "user-unissued-era";
    const tokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    const era = vi.spyOn(tokens, "era").mockReturnValue(-1);
    const adopt = vi.spyOn(tokens, "adopt");
    const fetchMock = vi.fn<typeof fetch>(async () =>
      relayGrantResponseForLifetime(
        "unissued-era-relay-pass",
        "unissued-era-host-token",
        3_600,
        300,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const bearerSource: OpenFrameBearerSource = {
      getBearerToken: () => "sign-in-token",
      identity: { userId },
    };
    const states: string[] = [];
    const createSocket = vi.fn(() => new InertFakeSocket());
    const warnMessages: string[] = [];
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation((message: unknown) => {
        warnMessages.push(String(message));
      });
    const built = createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      registration: undefined,
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: VALID_PUBLIC_KEY,
      hostPqPublicKey: VALID_PQ_KEY,
      bearer: () => bearerSource,
      hostTokens: tokens,
      door: null,
      showsNobodySignedIn: false,
      onState: (_refusedHostId, state) => states.push(state),
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: emptyRpcRegistry,
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: { create: createSocket },
      requestId: () => `req-${hostId}`,
      proactiveWakeEligible: true,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    if (built === null) throw new Error("expected a built remote transport");

    try {
      built.session.start();
      await vi.waitFor(
        () =>
          expect(
            warnMessages.some((message) =>
              message.includes("no host-token era for this person"),
            ),
          ).toBe(true),
        WAIT,
      );

      expect(era).toHaveBeenCalledWith(userId);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(adopt).not.toHaveBeenCalled();
      expect(tokens.current(userId, hostId)).toBeNull();
      expect(states).toEqual([]);
      expect(createSocket).not.toHaveBeenCalled();
    } finally {
      closeAndRetire(built.session);
      warnSpy.mockRestore();
    }
  });
});

describe("createRemoteHostTransport session superseded while held", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ends a held session whose attach is withheld once another relay route supersedes it, and the route that replaced it dials", async () => {
    const hostId = "host-superseded-while-held";
    const userId = `user-${hostId}`;
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            grant: "jws-successor",
            role: "client",
            expires_in: 120,
            session_grant: "host-token-successor",
            session_grant_expires_in: 120,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    const dialed: string[] = [];
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const outcomes: string[] = [];
    const evidence: TransportEvidenceReporter = {
      ...NO_TRANSPORT_EVIDENCE,
      reportDialSuccess: () => outcomes.push("success"),
      reportDialRefusal: () => outcomes.push("refusal"),
      reportDialHostAbsent: () => outcomes.push("host-absent"),
      reportDialTimeout: () => outcomes.push("timeout"),
      reportDialIndeterminate: () => outcomes.push("indeterminate"),
    };
    const source: OpenFrameBearerSource = {
      getBearerToken: () => "sign-in",
      identity: { userId },
    };
    const door = doorOptions();
    const preflightStarted = deferred<void>();
    const preflight = deferred<boolean>();
    const build = (relayAttachUrl: string) =>
      createRemoteHostTransport<
        VersionedRpcRegistry,
        VersionedStreamRpcRegistry
      >({
        registration: undefined,
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId,
        userId,
        relayAttachUrl,
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: VALID_PUBLIC_KEY,
        hostPqPublicKey: VALID_PQ_KEY,
        bearer: () => source,
        ...door,
        beforeGrant: () => {
          preflightStarted.resolve();
          return preflight.promise;
        },
        cloudAuthorized: () => true,
        auth: null,
        clock: null,
        rpcRegistry: emptyRpcRegistry,
        streamRegistry: emptyStreamRegistry,
        webSocketFactory: {
          create: (url) => {
            dialed.push(url);
            return new InertFakeSocket();
          },
        },
        requestId: () => `req-${hostId}`,
        proactiveWakeEligible: true,
        evidence,
      });
    const held = build("wss://relay-a.invalid/attach");
    if (held === null) throw new Error("expected a built remote transport");
    const closed = Promise.withResolvers<void>();
    held.session.onClosed(() => closed.resolve());
    let successor: RemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    > | null = null;
    try {
      held.session.start();
      await preflightStarted.promise;
      successor = build("wss://relay-b.invalid/attach");
      expect(successor).not.toBeNull();
      preflight.resolve(true);

      await closed.promise;
      expect(held.session.terminalFatal()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(outcomes).toEqual([]);

      successor?.session.start();
      await vi.waitFor(() => expect(dialed).toHaveLength(1), WAIT);
      // The successor's own grant was minted and used for its own route.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(dialed[0]).toContain("wss://relay-b.invalid/attach");
      expect(dialed[0]).toContain("jws-successor");
      expect(outcomes).toEqual([]);
    } finally {
      closeAndRetire(held.session);
      if (successor !== null) closeAndRetire(successor.session);
    }
  });
});
