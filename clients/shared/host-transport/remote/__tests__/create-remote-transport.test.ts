import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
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
  DEFAULT_REPLAY_WINDOW_SIZE,
  generateStaticKeyPair,
  NoiseSession,
  type NoiseKeyPair,
} from "@traycer/protocol/crypto/noise";
import {
  ChunkReassembler,
  OutboundChunkSource,
} from "@traycer/protocol/host-transport/chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  OPEN_AUTHZ_SESSION_GRANT_VERSION,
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
import type {
  HostToken,
  HostTokenChange,
  HostTokenTable,
} from "../../../auth/host-token-store";
import {
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "../create-remote-transport";
import { remoteOpenAuthFor } from "../open-auth";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "../../../host-client/remote-fetcher";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import { subscribeTeamMemberRemovedClose } from "../../team-member-removed-close";
import { TEAM_MEMBER_REMOVED_FATAL_CODE } from "../../../host-client/host-connection-reconnect-engine";
import { credentialUpdateOf, FakeRelayHost } from "./fake-relay-host";
import {
  CLIENT_REAUTH_INTERVAL_MS,
  CLIENT_REAUTH_JITTER_MS,
  RECONNECT_MAX_BACKOFF_MS,
} from "@traycer/protocol/host-transport/remote/config";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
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
    clientIdentity: TEST_CLIENT_IDENTITY,
    opensReleasedWay: () => false,
    confirmRowBeforeSignIn: null,
    hostId: "host-null-bearer-test",
    userId: "user-null-bearer-test",
    relayAttachUrl: "wss://relay.invalid/attach",
    authnBaseUrl: "https://authn.invalid",
    hostPublicKey: VALID_PUBLIC_KEY,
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
const HOST_SIGN_OF_LIFE_INTERVAL_MS = 5 * 60_000;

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
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId: "host-gate-b-test",
        userId: "user-gate-b-test",
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: VALID_PUBLIC_KEY,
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
        clientIdentity: TEST_CLIENT_IDENTITY,
        opensReleasedWay: () => false,
        confirmRowBeforeSignIn: null,
        hostId: "host-gate-c-test",
        userId: "user-gate-c-test",
        relayAttachUrl: "wss://relay.invalid/attach",
        authnBaseUrl: "https://authn.invalid",
        hostPublicKey: VALID_PUBLIC_KEY,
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

function grantOnOpen(frame: Record<string, unknown> | null): string | null {
  const authz = frame?.authz;
  return typeof authz === "object" && authz !== null && "grant" in authz
    ? typeof authz.grant === "string"
      ? authz.grant
      : null
    : null;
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
 * then answers the session's first `OPEN` with either a session-level FATAL or
 * an `OPEN_ACK`. Records the client's authenticated control frames.
 */
class E17RelayHost {
  readonly hostKeys: NoiseKeyPair = generateStaticKeyPair();
  /** Unexpected harness-side failures; asserted empty by the tests. */
  readonly errors: unknown[] = [];
  openFramesSeen = 0;
  readonly openFrames: (Record<string, unknown> | null)[] = [];
  readonly credentialUpdates: unknown[] = [];

  private readonly fatal: FatalErrorDetails | null;

  constructor(fatal: FatalErrorDetails | null) {
    this.fatal = fatal;
  }

  get hostPublicKeyHex(): string {
    return e17Hex(this.hostKeys.publicKey);
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (): StreamWebSocketLike => {
      let noise: NoiseSession | null = null;
      let nextSeq = 0;
      let queue: Promise<void> = Promise.resolve();
      const reassembler = new ChunkReassembler(undefined);
      const socket = new E17RelaySocket((data) => {
        if (typeof data === "string") {
          // Keepalive pings and reauth control frames need no answer here.
          return;
        }
        queue = queue
          .then(async () => {
            if (noise === null) {
              const handshake = await createResponderHandshake(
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
              message.streamId !== SESSION_CONTROL_STREAM_ID
            )
              return;
            if (message.type === MuxFrameType.CREDENTIAL_UPDATE) {
              this.credentialUpdates.push(message.json?.bearer ?? null);
              return;
            }
            if (message.type !== MuxFrameType.OPEN) return;
            this.openFramesSeen += 1;
            this.openFrames.push(message.json);
            const source = new OutboundChunkSource(
              this.fatal === null
                ? {
                    type: MuxFrameType.OPEN_ACK,
                    streamId: SESSION_CONTROL_STREAM_ID,
                    qos: QosClass.INTERACTIVE,
                    json: {
                      manifest: message.json?.manifest,
                      capabilities: [SESSION_CAPABILITY_CREDENTIAL_UPDATE],
                    },
                    binary: null,
                  }
                : {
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
    // its listeners) into the next case or suite.
    retireAllRemoteSessions();
    unsubscribe?.();
    unsubscribe = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function transportOnRelay(
    relay: E17RelayHost,
    hostId: string,
    bearerSource: OpenFrameBearerSource,
  ) {
    return createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId: bearerSource.identity.userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: relay.hostPublicKeyHex,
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
    "reports the host exactly once when its session closes on a TEAM_MEMBER_REMOVED fatal, however many consumers share the session",
    async () => {
      const relay = new E17RelayHost(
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
      try {
        first.session.start();
        await vi.waitFor(() => {
          expect(first.session.isClosed()).toBe(true);
        }, WAIT);

        // Positive controls: it was a TERMINAL close, with the removal code,
        // of the one session both consumers share - so the report below is
        // about the right event and not about nothing having run.
        expect(first.session.terminalFatal()?.code).toBe(
          TEAM_MEMBER_REMOVED_FATAL_CODE,
        );
        expect(second.session.isClosed()).toBe(true);
        expect(relay.openFramesSeen).toBe(1);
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
      const relay = new E17RelayHost(e17FatalDetails("INCOMPATIBLE"));
      const built = transportOnRelay(
        relay,
        "host-e17-incompatible",
        bearerFor("user-e17-incompatible"),
      );
      if (built === null) {
        throw new Error("expected a built transport");
      }
      try {
        built.session.start();
        await vi.waitFor(() => {
          expect(built.session.isClosed()).toBe(true);
        }, WAIT);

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
    const relay = new E17RelayHost(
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

  interface PendingGrantResponse {
    readonly answer: (response: Response) => void;
  }

  interface PendingRelayHost {
    readonly hostPublicKeyHex: string;
    readonly factory: IStreamWebSocketFactory;
  }

  type PendingTokenSource =
    | {
        readonly kind: "created";
        readonly mayStore: ((userId: string) => boolean) | null;
        readonly opensReleasedWay?: () => boolean;
      }
    | {
        readonly kind: "provided";
        readonly source: HostTokenSource;
        readonly opensReleasedWay?: () => boolean;
      };

  const DEFAULT_PENDING_TOKEN_SOURCE: PendingTokenSource = {
    kind: "created",
    mayStore: null,
  };
  const REFUSING_PENDING_TOKEN_SOURCE: PendingTokenSource = {
    kind: "created",
    mayStore: () => false,
  };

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
      persistence,
      tokens,
      olderWriteStarted: olderWriteStarted.promise,
      releaseOlderWrite: () => releaseOlderWrite.resolve(undefined),
      laterWriteStarted: laterWriteStarted.promise,
      releaseLaterWrite: () => releaseLaterWrite.resolve(undefined),
      laterAdoptionSettled: laterAdoptionSettled.promise,
    };
  }

  function pendingRelayHost(relay: FakeRelayHost): PendingRelayHost {
    return {
      hostPublicKeyHex: e17Hex(relay.hostStaticPublicKey),
      factory: relay.factory,
    };
  }

  async function waitForReauthRequest(
    sendSignOfLife: () => Promise<void>,
    request: Promise<PendingGrantResponse>,
  ): Promise<PendingGrantResponse> {
    let requestArrived = false;
    const arrived = request.then((pending) => {
      requestArrived = true;
      return pending;
    });
    let elapsedMs = 0;
    const earliestReauthMs =
      CLIENT_REAUTH_INTERVAL_MS - CLIENT_REAUTH_JITTER_MS;
    const latestReauthMs = CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS;
    while (
      !requestArrived &&
      elapsedMs + HOST_SIGN_OF_LIFE_INTERVAL_MS < earliestReauthMs
    ) {
      await vi.advanceTimersByTimeAsync(HOST_SIGN_OF_LIFE_INTERVAL_MS);
      elapsedMs += HOST_SIGN_OF_LIFE_INTERVAL_MS;
      await sendSignOfLife();
      await settleNoise();
    }
    let sinceHostSpokeMs = 0;
    while (!requestArrived && elapsedMs < latestReauthMs) {
      await vi.advanceTimersByTimeAsync(1_000);
      elapsedMs += 1_000;
      sinceHostSpokeMs += 1_000;
      if (sinceHostSpokeMs >= HOST_SIGN_OF_LIFE_INTERVAL_MS) {
        sinceHostSpokeMs = 0;
        await sendSignOfLife();
      }
      await settleNoise();
    }
    if (!requestArrived) {
      throw new Error(
        "relay reauth did not request a new grant in its interval",
      );
    }
    return arrived;
  }

  /** A relay transport whose first grant mint is held at authn until the test answers it. */
  async function startPendingRelayMint(
    hostId: string,
    persistence: HostTokenPersistence,
    relay: PendingRelayHost | null,
    tokenSource: PendingTokenSource,
  ): Promise<{
    readonly built: RemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >;
    readonly tokens: HostTokenSource;
    readonly userId: string;
    readonly states: string[];
    readonly warnings: string[];
    readonly socketUrls: string[];
    readonly request: (index: number) => Promise<PendingGrantResponse>;
  }> {
    const answers: PendingGrantResponse[] = [];
    const requestWaiters = new Map<number, Deferred<PendingGrantResponse>>();
    const request = (index: number): Promise<PendingGrantResponse> => {
      const existing = answers[index];
      if (existing !== undefined) return Promise.resolve(existing);
      const waiting = requestWaiters.get(index);
      if (waiting !== undefined) return waiting.promise;
      const created = deferred<PendingGrantResponse>();
      requestWaiters.set(index, created);
      return created.promise;
    };
    const warnings: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(() => {
      const response = deferred<Response>();
      const requestIndex = answers.length;
      const pendingRequest: PendingGrantResponse = {
        answer: response.resolve,
      };
      answers.push(pendingRequest);
      const waiter = requestWaiters.get(requestIndex);
      if (waiter !== undefined) {
        requestWaiters.delete(requestIndex);
        waiter.resolve(pendingRequest);
      }
      return response.promise;
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });

    const userId = `user-${hostId}`;
    const socketUrls: string[] = [];
    const bearerSource: OpenFrameBearerSource = {
      getBearerToken: () => "sign-in-token",
      identity: { userId },
    };
    const states: string[] = [];
    const tokens =
      tokenSource.kind === "provided"
        ? tokenSource.source
        : createHostTokenSource({
            persistence,
            mint: (): Promise<HostTokenMintOutcome> =>
              Promise.resolve({ kind: "no-sign-in" }),
            signIn: null,
            now: () => Date.now(),
            ...(tokenSource.mayStore === null
              ? {}
              : { mayStore: tokenSource.mayStore }),
          });
    const built = createRemoteHostTransport<
      VersionedRpcRegistry,
      VersionedStreamRpcRegistry
    >({
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: tokenSource.opensReleasedWay ?? (() => false),
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: relay?.hostPublicKeyHex ?? VALID_PUBLIC_KEY,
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
      webSocketFactory: {
        create: (url, priority) => {
          socketUrls.push(url);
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
    await request(0);
    return {
      built,
      tokens,
      userId,
      states,
      warnings,
      socketUrls,
      request,
    };
  }

  function relayGrantResponse(
    grant: string,
    hostToken: string,
    hostTokenExpiresInSeconds: number,
  ): Response {
    return relayGrantResponseForLifetime(
      grant,
      hostToken,
      hostTokenExpiresInSeconds,
      300,
    );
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
      (await pending.request(0)).answer(response);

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
      (await pending.request(0)).answer(new Response("", { status: 404 }));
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
      (await pending.request(0)).answer(new Response("", { status: 404 }));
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

      (await pending.request(0)).answer(
        new Response(
          JSON.stringify({
            grant: "late-relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: "late-host-token",
            session_grant_expires_in: 3_600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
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
      new Response(
        JSON.stringify({
          grant: "late-relay-pass",
          role: "client",
          expires_in: 300,
          session_grant: "late-host-token",
          session_grant_expires_in: 3_600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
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
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            grant: "new-window-relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: "new-window-host-token",
            session_grant_expires_in: 3_600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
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
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: VALID_PUBLIC_KEY,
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
    const relay = new E17RelayHost(null);
    const pending = await startPendingRelayMint(
      hostId,
      failingPersistence,
      relay,
      DEFAULT_PENDING_TOKEN_SOURCE,
    );

    try {
      (await pending.request(0)).answer(
        relayGrantResponse(
          "unreadable-adopt-relay-pass",
          "unreadable-adopt-host-token",
          3_600,
        ),
      );

      await vi.waitFor(() => {
        expect(pending.built.session.isReady()).toBe(true);
      }, WAIT);

      expect(relay.openFramesSeen).toBe(1);
      expect(relay.openFrames[0]).toMatchObject({
        bearer: "",
        authz: {
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: "unreadable-adopt-host-token",
        },
      });
      expect(pending.socketUrls).toHaveLength(1);
      expect(pending.built.session.terminalFatal()).toBeNull();
      expect(await failingPersistence.load()).toEqual(new Map());
      expect(pending.tokens.current(pending.userId, hostId)).toBeNull();
      expect(pending.states).toEqual([]);
      expect(pending.warnings).toEqual([]);
      expect(relay.errors).toEqual([]);
    } finally {
      closeAndRetire(pending.built.session);
    }
  });

  it(
    "opens with the minted host token when mayStore refuses its save",
    async () => {
      const hostId = "era-unreadable-adopt-refused-write";
      const userId = `user-${hostId}`;
      const persistence = createMemoryHostTokenPersistence();
      const storedToken: HostToken = {
        token: "other-process-stored-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      await persistence.update(
        () => new Map([[userId, new Map([[hostId, storedToken]])]]),
      );
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        REFUSING_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponse(
            "refused-write-pass",
            "refused-write-minted-token",
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );

        expect(relay.openFrames.map(grantOnOpen)).toEqual([
          "refused-write-minted-token",
        ]);
        expect(pending.tokens.current(userId, hostId)).toEqual(storedToken);
        expect(await persistence.load()).toEqual(
          new Map([[userId, new Map([[hostId, storedToken]])]]),
        );
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps a newer reauth token when an older renewal announces after it",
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
      const pending = await startPendingRelayMint(
        hostId,
        writes.persistence,
        pendingRelayHost(relay),
        { kind: "provided", source: writes.tokens },
      );
      let renewal: Promise<unknown> | null = null;

      try {
        (await pending.request(0)).answer(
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
        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const mintedUpdate = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "reauth-pass",
            laterToken.token,
            3_600,
            3_600,
          ),
        );
        await writes.laterWriteStarted;
        await mintedUpdate;

        const afterOlderAnnouncement = relay.received.next(
          (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
        );
        writes.releaseOlderWrite();
        await renewal;
        await afterOlderAnnouncement;
        expect(
          (await writes.persistence.load()).get(userId)?.get(hostId),
        ).toEqual(olderToken);

        writes.releaseLaterWrite();
        await writes.laterAdoptionSettled;
        await settleNoise();

        expect(
          (await writes.persistence.load()).get(userId)?.get(hostId),
        ).toEqual(olderToken);
        expect(relay.credentialUpdates).toEqual(
          relay.credentialUpdates.map(() => ({ bearer: laterToken.token })),
        );
        expect(relay.errors).toEqual([]);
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
    "opens with a newer mint when an older renewal announces before the attach",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-older-renewal-announced-before-open";
      const userId = `user-${hostId}`;
      const olderToken = tokenAt(
        "independent-renewal-A",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const laterToken = tokenAt(
        "session-attach-B",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const writes = olderRenewalHeldAheadOfFailedMint(
        userId,
        hostId,
        olderToken,
        laterToken,
      );
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        writes.persistence,
        relay,
        { kind: "provided", source: writes.tokens },
      );
      let renewal: Promise<unknown> | null = null;

      try {
        renewal = writes.tokens.renew(userId, [hostId]);
        await writes.olderWriteStarted;
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "attach-pass",
            laterToken.token,
            3_600,
            3_600,
          ),
        );
        await writes.laterWriteStarted;

        writes.releaseOlderWrite();
        await renewal;
        expect(
          (await writes.persistence.load()).get(userId)?.get(hostId),
        ).toEqual(olderToken);
        writes.releaseLaterWrite();
        await writes.laterAdoptionSettled;
        expect(
          (await writes.persistence.load()).get(userId)?.get(hostId),
        ).toEqual(olderToken);

        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openFrames.map(grantOnOpen)).toEqual([laterToken.token]);
        expect(relay.errors).toEqual([]);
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

  it.each([
    { name: "a failed save", result: "throws" },
    { name: "an adoption refusal", result: "refuses" },
  ] as const)(
    "pushes a reauth token after released-way permission is withdrawn for $name",
    async ({ result }) => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = `released-way-permission-withdrawn-during-token-save-${result}`;
      const firstToken = tokenAt(
        "released-initial-token",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const laterToken = tokenAt(
        "released-reauth-token",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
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
          if (result === "throws") {
            throw new Error("The credentials lock stayed busy; nothing saved");
          }
          return backing.update(() => next);
        },
      };
      const baseTokens = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const tokens: HostTokenSource = {
        ...baseTokens,
        adopt: async (
          adoptingUserId,
          adoptingHostId,
          token,
          era,
          stillWanted,
        ) => {
          if (token.token === laterToken.token && result === "refuses") {
            adoptStarted.resolve(undefined);
            await releaseAdopt.promise;
            return false;
          }
          return baseTokens.adopt(
            adoptingUserId,
            adoptingHostId,
            token,
            era,
            stillWanted,
          );
        },
      };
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
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        {
          kind: "provided",
          source: tokens,
          opensReleasedWay: () => opensReleasedWay,
        },
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "released-initial-pass",
            firstToken.token,
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(1), WAIT);
        await vi.waitFor(
          () => expect(pending.warnings.length).toBeGreaterThan(0),
          WAIT,
        );
        const releasedRedial = pending.request(1);
        await vi.advanceTimersByTimeAsync(1_000);
        await settleNoise();
        (await releasedRedial).answer(
          relayGrantResponseForLifetime(
            "released-redial-pass",
            firstToken.token,
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(() => expect(relay.openBearers).toHaveLength(2), WAIT);
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openBearers).toEqual(["", "sign-in-token"]);

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(2),
        );
        const signInUpdate = relay.received.next(
          credentialUpdateOf("sign-in-token"),
        );
        const pushedAfterSave = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        reauthRequest.answer(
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
        await settleNoise();

        expect(relay.credentialUpdates).toContainEqual({
          bearer: laterToken.token,
        });
        expect(
          (await persistence.load()).get(pending.userId)?.get(hostId)?.token,
        ).toBe(firstToken.token);
        expect(relay.errors).toEqual([]);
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

  it.each([
    { name: "an announced replacement", mode: "announced" },
    { name: "a silent merge from another host write", mode: "silent" },
  ] as const)(
    "keeps the session's newer token after a lower-issued token arrives by $name",
    async ({ mode }) => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = `era-unreadable-lower-token-${mode}`;
      const userId = `user-${hostId}`;
      const otherHostId = `${hostId}-other`;
      const initialToken = tokenAt(
        "initial-token-C",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const olderToken = tokenAt(
        "lower-token-A",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const laterToken = tokenAt(
        "saved-token-B",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const otherHostToken = tokenAt(
        "other-host-token",
        1_900_000_003,
        Date.now() + 3_600_000,
      );
      const backing = createMemoryHostTokenPersistence();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: (change) =>
          backing.update((current) => {
            const next = new Map(change(current));
            if (
              mode === "silent" &&
              next.get(userId)?.get(otherHostId)?.token === otherHostToken.token
            ) {
              const userTokens = new Map(next.get(userId) ?? []);
              userTokens.set(hostId, olderToken);
              next.set(userId, userTokens);
            }
            return next;
          }),
      };
      const baseTokens = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const announcedListeners = new Set<(change: HostTokenChange) => void>();
      let announcedToken: HostToken | null = null;
      const reauthAdoptionSettled = deferred<void>();
      const tokens: HostTokenSource = {
        ...baseTokens,
        current: (readUserId, readHostId) =>
          readUserId === userId &&
          readHostId === hostId &&
          announcedToken !== null
            ? announcedToken
            : baseTokens.current(readUserId, readHostId),
        subscribe: (listener) => {
          announcedListeners.add(listener);
          const unsubscribe = baseTokens.subscribe(listener);
          return () => {
            announcedListeners.delete(listener);
            unsubscribe();
          };
        },
        adopt: async (
          adoptingUserId,
          adoptingHostId,
          token,
          era,
          stillWanted,
        ) => {
          const kept = await baseTokens.adopt(
            adoptingUserId,
            adoptingHostId,
            token,
            era,
            stillWanted,
          );
          if (token.token === laterToken.token)
            reauthAdoptionSettled.resolve(undefined);
          return kept;
        },
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        { kind: "provided", source: tokens },
      );

      try {
        (await pending.request(0)).answer(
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

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const reauthUpdate = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "reauth-pass",
            laterToken.token,
            3_600,
            3_600,
          ),
        );
        await reauthUpdate;
        await reauthAdoptionSettled.promise;
        expect((await backing.load()).get(userId)?.get(hostId)?.token).toBe(
          laterToken.token,
        );
        await vi.waitFor(
          () =>
            expect(relay.credentialUpdates).toEqual([
              { bearer: laterToken.token },
              { bearer: laterToken.token },
            ]),
          WAIT,
        );

        const lowerArrivalUpdate = relay.received.next(
          (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
        );
        if (mode === "announced") {
          await backing.update((current) => {
            const next = new Map(current);
            const userTokens = new Map(next.get(userId) ?? []);
            userTokens.set(hostId, olderToken);
            next.set(userId, userTokens);
            return next;
          });
          announcedToken = olderToken;
          const change: HostTokenChange = {
            userId,
            hostId,
            replaced: laterToken.token,
          };
          for (const listener of Array.from(announcedListeners))
            listener(change);
        } else {
          await tokens.adopt(
            userId,
            otherHostId,
            otherHostToken,
            tokens.era(userId),
            () => true,
          );
          pending.built.session.notifyBearerRotated();
        }
        await lowerArrivalUpdate;

        const stored = (await backing.load()).get(userId);
        expect(stored?.get(hostId)).toEqual(olderToken);
        if (mode === "silent")
          expect(stored?.get(otherHostId)).toEqual(otherHostToken);
        expect(relay.credentialUpdates).toEqual(
          relay.credentialUpdates.map(() => ({ bearer: laterToken.token })),
        );
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "keeps using a fresh mint when adopt refuses it without a store announce",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-refused-by-authoritative-later-token";
      const userId = `user-${hostId}`;
      const persistence = createMemoryHostTokenPersistence();
      const firstToken = tokenAt(
        "renderer-token-A",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const freshToken = tokenAt(
        "renderer-token-B",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const baseSource = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const reauthAdoptionSettled = deferred<void>();
      const source: HostTokenSource = {
        ...baseSource,
        adopt: async (
          adoptingUserId,
          adoptingHostId,
          token,
          era,
          stillWanted,
        ) => {
          if (token.token === freshToken.token) {
            reauthAdoptionSettled.resolve(undefined);
            return false;
          }
          const kept = await baseSource.adopt(
            adoptingUserId,
            adoptingHostId,
            token,
            era,
            stillWanted,
          );
          return kept;
        },
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        { kind: "provided", source },
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "renderer-pass-A",
            firstToken.token,
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openGrants).toEqual([firstToken.token]);

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const credentialUpdate = relay.received.next(
          (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "renderer-pass-B",
            freshToken.token,
            3_600,
            3_600,
          ),
        );
        await credentialUpdate;
        await reauthAdoptionSettled.promise;

        const postAdoptionUpdate = relay.received.next(
          credentialUpdateOf(freshToken.token),
        );
        pending.built.session.notifyBearerRotated();
        await postAdoptionUpdate;

        expect(relay.credentialUpdates).toEqual([
          { bearer: freshToken.token },
          { bearer: freshToken.token },
        ]);
        expect(pending.tokens.current(userId, hostId)?.token).toBe(
          firstToken.token,
        );
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "uses the session's usable token over a later expired token merged at save",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-expired-later-token-merge";
      const userId = `user-${hostId}`;
      const firstToken = tokenAt(
        "session-token-A",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const freshToken = tokenAt(
        "session-token-B",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const expiredLaterToken = tokenAt(
        "other-process-expired-C",
        1_900_000_002,
        Date.now() - 3_600_000,
      );
      const backing = createMemoryHostTokenPersistence();
      let updates = 0;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: (change) =>
          backing.update((current) => {
            updates += 1;
            const latest = new Map(current);
            if (updates === 2) {
              const userTokens = new Map(latest.get(userId) ?? []);
              userTokens.set(hostId, expiredLaterToken);
              latest.set(userId, userTokens);
            }
            return change(latest);
          }),
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "session-pass-A",
            firstToken.token,
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openGrants).toEqual([firstToken.token]);

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const credentialUpdate = relay.received.next(
          (message) => message.type === MuxFrameType.CREDENTIAL_UPDATE,
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "session-pass-B",
            freshToken.token,
            3_600,
            3_600,
          ),
        );
        await credentialUpdate;

        expect(relay.credentialUpdates).toEqual([{ bearer: freshToken.token }]);
        expect((await persistence.load()).get(userId)?.get(hostId)).toEqual(
          expiredLaterToken,
        );
        expect(relay.errors).toEqual([]);
      } finally {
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
      let firstUpdateStarted = false;
      const rejectFirstUpdate = deferred<void>();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          if (!firstUpdateStarted) {
            firstUpdateStarted = true;
            await rejectFirstUpdate.promise;
            throw new Error(
              "The credentials lock stayed busy; nothing was saved",
            );
          }
          return backing.update(change);
        },
      };
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );
      const newerToken: HostToken = {
        token: "newer-saved-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };

      try {
        (await pending.request(0)).answer(
          relayGrantResponse("older-pass", "older-unsaved-host-token", 3_600),
        );
        await vi.waitFor(() => expect(firstUpdateStarted).toBe(true), WAIT);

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

        rejectFirstUpdate.resolve();
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openFramesSeen).toBe(1);
        expect(grantOnOpen(relay.openFrames[0])).toBe(newerToken.token);
        expect(await persistence.load()).toEqual(
          new Map([[pending.userId, new Map([[hostId, newerToken]])]]),
        );
        expect(relay.errors).toEqual([]);
      } finally {
        rejectFirstUpdate.resolve();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "uses a later token merged by a write for another host",
    async () => {
      const hostId = "era-unreadable-adopt-unannounced-change";
      const otherHostId = `${hostId}-other`;
      const userId = `user-${hostId}`;
      const ownToken = tokenAt(
        "session-minted",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const newerToken = tokenAt(
        "other-process",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const otherHostToken: HostToken = {
        token: "other-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };
      let table: HostTokenTable = new Map();
      let firstUpdateStarted = false;
      const rejectFirstUpdate = deferred<void>();
      let updates = 0;
      const persistence: HostTokenPersistence = {
        load: async () => table,
        update: async (change) => {
          updates += 1;
          if (updates === 1) {
            firstUpdateStarted = true;
            await rejectFirstUpdate.promise;
            throw new Error(
              "The credentials lock stayed busy; nothing was saved",
            );
          }
          const latest = new Map(table);
          const userTokens = new Map(latest.get(userId) ?? []);
          userTokens.set(hostId, newerToken);
          latest.set(userId, userTokens);
          table = change(latest);
          return table;
        },
      };
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponse("older-pass", ownToken.token, 3_600),
        );
        await vi.waitFor(() => expect(firstUpdateStarted).toBe(true), WAIT);

        await expect(
          pending.tokens.adopt(
            userId,
            otherHostId,
            otherHostToken,
            pending.tokens.era(userId),
            () => true,
          ),
        ).resolves.toBe(true);
        expect(pending.tokens.current(userId, hostId)).toEqual(newerToken);

        rejectFirstUpdate.resolve();
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );

        expect(grantOnOpen(relay.openFrames[0])).toBe(newerToken.token);
        const persisted = await persistence.load();
        expect(persisted.get(userId)?.get(hostId)).toEqual(newerToken);
        expect(persisted.get(userId)?.get(otherHostId)).toEqual(otherHostToken);
        expect(relay.errors).toEqual([]);
      } finally {
        rejectFirstUpdate.resolve();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "pushes a reauth token before its held save fails",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-reauth-push-before-held-save";
      const backing = createMemoryHostTokenPersistence();
      let updates = 0;
      const secondUpdateStarted = deferred<void>();
      const releaseSecondUpdate = deferred<void>();
      const secondUpdateFinished = deferred<void>();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          updates += 1;
          if (updates === 2) {
            secondUpdateStarted.resolve(undefined);
            await releaseSecondUpdate.promise;
            secondUpdateFinished.resolve(undefined);
            throw new Error("The credentials lock stayed busy; nothing saved");
          }
          return backing.update(change);
        },
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "first-pass",
            "first-saved-host-token",
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const shortToken = "reauth-short-lived-host-token";
        const credentialUpdate = relay.received.next(
          credentialUpdateOf(shortToken),
        );
        const shortTtlMs = 60_000;
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "reauth-pass",
            shortToken,
            shortTtlMs / 1_000,
            3_600,
          ),
        );

        await secondUpdateStarted.promise;
        await credentialUpdate;

        releaseSecondUpdate.resolve(undefined);
        await secondUpdateFinished.promise;

        expect(
          (await persistence.load()).get(pending.userId)?.get(hostId)?.token,
        ).toBe("first-saved-host-token");
        expect(relay.errors).toEqual([]);
      } finally {
        releaseSecondUpdate.resolve(undefined);
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "sends only the new token when the reauth save succeeds",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-reauth-success-single-update";
      const persistence = createMemoryHostTokenPersistence();
      const baseTokens = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const reauthAdoptionSettled = deferred<void>();
      let watchReauthAdoption = false;
      const tokens: HostTokenSource = {
        ...baseTokens,
        adopt: async (userId, hostId, token, era, stillWanted) => {
          const kept = await baseTokens.adopt(
            userId,
            hostId,
            token,
            era,
            stillWanted,
          );
          if (watchReauthAdoption) {
            watchReauthAdoption = false;
            queueMicrotask(() => reauthAdoptionSettled.resolve(undefined));
          }
          return kept;
        },
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        { kind: "provided", source: tokens },
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "first-pass",
            "first-saved-host-token",
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        watchReauthAdoption = true;

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const newToken = "reauth-successful-host-token";
        const credentialUpdate = relay.received.next(
          credentialUpdateOf(newToken),
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime("reauth-pass", newToken, 3_600, 3_600),
        );
        await Promise.all([credentialUpdate, reauthAdoptionSettled.promise]);
        await settleNoise();

        expect(relay.credentialUpdates).toEqual([
          { bearer: newToken },
          { bearer: newToken },
        ]);
        expect(
          (await persistence.load()).get(pending.userId)?.get(hostId)?.token,
        ).toBe(newToken);
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not fall back to an older stored token after an unsaved reauth token expires",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-expired-unsaved-token";
      const userId = `user-${hostId}`;
      const storedToken = tokenAt(
        "older-stored-token",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const backing = createMemoryHostTokenPersistence();
      let updates = 0;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          updates += 1;
          if (updates === 2) {
            throw new Error(
              "The credentials lock stayed busy; nothing was saved",
            );
          }
          return backing.update(change);
        },
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "first-pass",
            storedToken.token,
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openGrants).toEqual([storedToken.token]);

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const expiredToken = tokenAt(
          "newer-unsaved-token",
          1_900_000_001,
          Date.now() + 1_000,
        );
        const credentialUpdate = relay.received.next(
          credentialUpdateOf(expiredToken.token),
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "reauth-pass",
            expiredToken.token,
            1,
            3_600,
          ),
        );
        await credentialUpdate;
        expect(pending.tokens.current(userId, hostId)?.token).toBe(
          storedToken.token,
        );

        await vi.advanceTimersByTimeAsync(2_000);
        pending.built.session.notifyBearerRotated();
        await settleNoise();

        // Pushed at the mint and again after the failed save; nothing after.
        expect(relay.credentialUpdates).toEqual([
          { bearer: expiredToken.token },
          { bearer: expiredToken.token },
        ]);
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not return a minted token after a later stored token expires",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-reverse-expiry-after-later-save";
      const userId = `user-${hostId}`;
      const initialToken = tokenAt(
        "initial-session-token",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const mintedToken = tokenAt(
        "reauth-session-token-A",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      let mergedToken: HostToken | null = null;
      const backing = createMemoryHostTokenPersistence();
      let updates = 0;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: (change) =>
          backing.update((current) => {
            updates += 1;
            const latest = new Map(current);
            if (updates === 2) {
              if (mergedToken === null)
                throw new Error("expected the later token before reauth save");
              const userTokens = new Map(latest.get(userId) ?? []);
              userTokens.set(hostId, mergedToken);
              latest.set(userId, userTokens);
            }
            return change(latest);
          }),
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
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
        expect(relay.openGrants).toEqual([initialToken.token]);

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const mintedAt = Date.now();
        mergedToken = tokenAt(
          "later-stored-token-B",
          1_900_000_002,
          Date.now() + 1_000,
        );
        const laterUpdate = relay.received.next(
          credentialUpdateOf(mergedToken.token),
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "reauth-pass",
            mintedToken.token,
            3_600,
            3_600,
          ),
        );
        await laterUpdate;
        const updatesBeforeExpiry = [...relay.credentialUpdates];

        await vi.advanceTimersByTimeAsync(2_000);
        expect(Date.now()).toBeLessThan(mintedAt + 3_600_000);
        pending.built.session.notifyBearerRotated();
        await settleNoise();

        expect(relay.credentialUpdates).toEqual(updatesBeforeExpiry);
        expect((await persistence.load()).get(userId)?.get(hostId)).toEqual(
          mergedToken,
        );
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "announces a reauth token already held without a store change",
    async () => {
      vi.useFakeTimers();
      countWebCrypto();
      const hostId = "era-unreadable-reauth-later-process-token";
      const userId = `user-${hostId}`;
      const firstToken = tokenAt(
        "first-process",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const laterToken = tokenAt(
        "other-process",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const backing = createMemoryHostTokenPersistence();
      let updates = 0;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: (change) =>
          backing.update((current) => {
            updates += 1;
            const latest = new Map(current);
            if (updates === 2) {
              const userTokens = new Map(latest.get(userId) ?? []);
              userTokens.set(hostId, laterToken);
              latest.set(userId, userTokens);
            }
            return change(latest);
          }),
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponseForLifetime(
            "first-pass",
            firstToken.token,
            3_600,
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openGrants).toEqual([firstToken.token]);

        const reauthRequest = await waitForReauthRequest(
          () => relay.sendSignOfLife(),
          pending.request(1),
        );
        const credentialUpdate = relay.received.next(
          credentialUpdateOf(laterToken.token),
        );
        reauthRequest.answer(
          relayGrantResponseForLifetime(
            "reauth-pass",
            laterToken.token,
            3_600,
            3_600,
          ),
        );
        await credentialUpdate;

        expect(relay.credentialUpdates).toEqual([{ bearer: laterToken.token }]);
        expect(pending.tokens.current(userId, hostId)).toEqual(laterToken);
        expect(await persistence.load()).toEqual(
          new Map([[userId, new Map([[hostId, laterToken]])]]),
        );
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "reads credentials safely when an era read synchronously drops the person",
    async () => {
      const hostId = "era-unreadable-sync-drop-on-read";
      const userId = `user-${hostId}`;
      const otherHostId = `${hostId}-other`;
      const backing = createMemoryHostTokenPersistence();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async () => {
          throw new Error(
            "The credentials lock stayed busy; nothing was saved",
          );
        },
      };
      const baseTokens = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const listeners = new Set<(change: HostTokenChange) => void>();
      const cachedRows = new Map<string, HostToken>();
      let dropOnEraRead = false;
      let eraPublished = false;
      const tokens: HostTokenSource = {
        ...baseTokens,
        current: (readUserId, readHostId) =>
          readUserId === userId
            ? (cachedRows.get(readHostId) ??
              baseTokens.current(readUserId, readHostId))
            : baseTokens.current(readUserId, readHostId),
        era: (readUserId) => {
          if (dropOnEraRead && readUserId === userId) {
            dropOnEraRead = false;
            for (const [cachedHostId, cachedToken] of Array.from(
              cachedRows.entries(),
            )) {
              cachedRows.delete(cachedHostId);
              const change: HostTokenChange = {
                userId,
                hostId: cachedHostId,
                replaced: cachedToken.token,
              };
              for (const listener of Array.from(listeners)) listener(change);
            }
            eraPublished = true;
          }
          return (
            baseTokens.era(readUserId) +
            (eraPublished && readUserId === userId ? 1 : 0)
          );
        },
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(hostId, persistence, relay, {
        kind: "provided",
        source: tokens,
      });

      try {
        (await pending.request(0)).answer(
          relayGrantResponse("old-era-pass", "old-era-host-token", 3_600),
        );
        await vi.waitFor(() => expect(relay.openFrames).toHaveLength(1), WAIT);
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(grantOnOpen(relay.openFrames[0])).toBe("old-era-host-token");

        const cachedOldToken = tokenAt(
          "cached-old-era-token",
          1_899_999_999,
          Date.now() + 3_600_000,
        );
        cachedRows.set(
          otherHostId,
          tokenAt(
            "cached-other-host-token",
            1_899_999_998,
            Date.now() + 3_600_000,
          ),
        );
        cachedRows.set(hostId, cachedOldToken);
        expect(pending.tokens.current(userId, hostId)).toEqual(cachedOldToken);

        countWebCrypto();
        dropOnEraRead = true;
        expect(() => pending.built.session.notifyBearerRotated()).not.toThrow();
        await settleNoise();

        expect(eraPublished).toBe(true);
        expect(pending.tokens.current(userId, hostId)).toBeNull();
        expect(pending.tokens.current(userId, otherHostId)).toBeNull();
        expect(relay.openFrames.map(grantOnOpen)).toEqual([
          "old-era-host-token",
        ]);
        expect(relay.credentialUpdates).toEqual([]);
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not push a saved copy token when the synchronous era read is unissued",
    async () => {
      const hostId = "era-unreadable-sync-read-unissued-era";
      const userId = `user-${hostId}`;
      const otherHostId = `${hostId}-other`;
      const initialToken = tokenAt(
        "open-token-A",
        1_900_000_000,
        Date.now() + 3_600_000,
      );
      const savedCopyToken = tokenAt(
        "saved-copy-token-B",
        1_900_000_001,
        Date.now() + 3_600_000,
      );
      const otherHostToken = tokenAt(
        "other-host-token",
        1_900_000_002,
        Date.now() + 3_600_000,
      );
      const backing = createMemoryHostTokenPersistence();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: (change) =>
          backing.update((current) => {
            const next = new Map(change(current));
            if (
              next.get(userId)?.get(otherHostId)?.token === otherHostToken.token
            ) {
              const userTokens = new Map(next.get(userId) ?? []);
              userTokens.set(hostId, savedCopyToken);
              next.set(userId, userTokens);
            }
            return next;
          }),
      };
      const baseTokens = createHostTokenSource({
        persistence,
        mint: (): Promise<HostTokenMintOutcome> =>
          Promise.resolve({ kind: "no-sign-in" }),
        signIn: null,
        now: () => Date.now(),
      });
      const desktopNoIssuedEra = -1;
      let useUnissuedEra = false;
      const tokens: HostTokenSource = {
        ...baseTokens,
        era: (readUserId) =>
          useUnissuedEra && readUserId === userId
            ? desktopNoIssuedEra
            : baseTokens.era(readUserId),
      };
      const relay = new FakeRelayHost();
      relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        pendingRelayHost(relay),
        { kind: "provided", source: tokens },
      );

      try {
        (await pending.request(0)).answer(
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
        await expect(
          tokens.adopt(
            userId,
            otherHostId,
            otherHostToken,
            baseTokens.era(userId),
            () => true,
          ),
        ).resolves.toBe(true);
        expect(tokens.current(userId, hostId)).toEqual(savedCopyToken);
        expect((await persistence.load()).get(userId)?.get(hostId)).toEqual(
          savedCopyToken,
        );

        countWebCrypto();
        useUnissuedEra = true;
        pending.built.session.notifyBearerRotated();
        await settleNoise();

        expect(tokens.current(userId, hostId)).toEqual(savedCopyToken);
        expect(relay.credentialUpdates).toEqual([]);
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not present an unsaved host token after its era moves during adopt",
    async () => {
      const hostId = "era-unreadable-adopt-era-move";
      const backing = createMemoryHostTokenPersistence();
      let failNextUpdate = true;
      let holdNextUpdate = false;
      let updateIsHeld = false;
      const releaseUpdate = deferred<void>();
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          if (failNextUpdate) {
            failNextUpdate = false;
            throw new Error(
              "The credentials lock stayed busy; nothing was saved",
            );
          }
          if (holdNextUpdate) {
            holdNextUpdate = false;
            updateIsHeld = true;
            await releaseUpdate.promise;
          }
          return backing.update(change);
        },
      };
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponse("era-one-pass", "unsaved-era-one-token", 3_600),
        );
        await vi.waitFor(() => expect(relay.openFrames).toHaveLength(1), WAIT);
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openFrames[0]).toMatchObject({
          authz: { grant: "unsaved-era-one-token" },
        });

        holdNextUpdate = true;
        pending.built.session.forceReconnect("credentials-era-moved");
        const secondGrant = pending.request(1);
        (await secondGrant).answer(
          relayGrantResponse("era-two-pass", "unsaved-era-two-token", 3_600),
        );
        await vi.waitFor(() => expect(updateIsHeld).toBe(true), WAIT);

        await pending.tokens.forgetUser(pending.userId);
        const nextGrantAfterMissingOpen = pending.request(2);
        releaseUpdate.resolve();

        await nextGrantAfterMissingOpen;

        expect(pending.socketUrls).toHaveLength(2);
        expect(relay.openFrames.map(grantOnOpen)).toEqual([
          "unsaved-era-one-token",
        ]);
        expect(pending.tokens.current(pending.userId, hostId)).toBeNull();
        expect(await persistence.load()).toEqual(new Map());
        expect(relay.errors).toEqual([]);
      } finally {
        releaseUpdate.resolve();
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "uses a later saved token for the next credential read after an unsaved mint",
    async () => {
      const hostId = "era-unreadable-adopt-later-save";
      const backing = createMemoryHostTokenPersistence();
      let failUpdate = true;
      const persistence: HostTokenPersistence = {
        load: () => backing.load(),
        update: async (change) => {
          if (failUpdate)
            throw new Error(
              "The credentials lock stayed busy; nothing was saved",
            );
          return backing.update(change);
        },
      };
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );
      const laterToken: HostToken = {
        token: "later-saved-host-token",
        expiresAtMs: Date.now() + 3_600_000,
      };

      try {
        (await pending.request(0)).answer(
          relayGrantResponse(
            "initial-pass",
            "initial-unsaved-host-token",
            3_600,
          ),
        );
        await vi.waitFor(
          () => expect(pending.built.session.isReady()).toBe(true),
          WAIT,
        );
        expect(relay.openFrames[0]).toMatchObject({
          authz: { grant: "initial-unsaved-host-token" },
        });

        failUpdate = false;
        await expect(
          pending.tokens.adopt(
            pending.userId,
            hostId,
            laterToken,
            pending.tokens.era(pending.userId),
            () => true,
          ),
        ).resolves.toBe(true);
        await vi.waitFor(
          () => expect(relay.credentialUpdates).toHaveLength(1),
          WAIT,
        );

        expect(relay.credentialUpdates).toEqual([laterToken.token]);
        expect(pending.tokens.current(pending.userId, hostId)).toEqual(
          laterToken,
        );
        expect(relay.errors).toEqual([]);
      } finally {
        closeAndRetire(pending.built.session);
      }
    },
    TEST_BUDGET_MS,
  );

  it(
    "does not present an expired unsaved host token in OPEN",
    async () => {
      const hostId = "era-unreadable-adopt-expired";
      let now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now);
      let writeStartedFlag = false;
      const failWrite = deferred<void>();
      const persistence: HostTokenPersistence = {
        load: async () => new Map(),
        update: async (_change) => {
          writeStartedFlag = true;
          await failWrite.promise;
          throw new Error(
            "The credentials lock stayed busy; nothing was saved",
          );
        },
      };
      const relay = new E17RelayHost(null);
      const pending = await startPendingRelayMint(
        hostId,
        persistence,
        relay,
        DEFAULT_PENDING_TOKEN_SOURCE,
      );

      try {
        (await pending.request(0)).answer(
          relayGrantResponse("expired-pass", "expired-unsaved-host-token", 1),
        );
        await vi.waitFor(() => expect(writeStartedFlag).toBe(true), WAIT);
        const nextGrantAfterMissingOpen = pending.request(1);
        now += 2_000;
        failWrite.resolve();
        await nextGrantAfterMissingOpen;

        expect(relay.openFrames).toEqual([]);
        expect(pending.tokens.current(pending.userId, hostId)).toBeNull();
        expect(await persistence.load()).toEqual(new Map());
        expect(relay.errors).toEqual([]);
      } finally {
        failWrite.resolve();
        closeAndRetire(pending.built.session);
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
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            grant: "unissued-era-relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: "unissued-era-host-token",
            session_grant_expires_in: 3_600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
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
      clientIdentity: TEST_CLIENT_IDENTITY,
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      hostId,
      userId,
      relayAttachUrl: "wss://relay.invalid/attach",
      authnBaseUrl: "https://authn.invalid",
      hostPublicKey: VALID_PUBLIC_KEY,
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
