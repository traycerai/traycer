import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  HOST_RESTARTING_FATAL_CODE,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/index";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import type { ConnectionManifest } from "@traycer/protocol/framework/ws-protocol";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  chatSubscribeV17,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  createResponderHandshake,
  generateStaticKeyPair,
  DEFAULT_REPLAY_WINDOW_SIZE,
  NoiseSession,
  type NoiseKeyPair,
} from "@traycer/protocol/crypto/noise";
import {
  MuxFrameType,
  NOISE_PROLOGUE,
  OPEN_AUTHZ_SESSION_GRANT_VERSION,
  QosClass,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
  SESSION_CONTROL_STREAM_ID,
  decodeMuxFrame,
  encodeMuxFrame,
} from "@traycer/protocol/host-transport/mux";
import {
  ChunkReassembler,
  OutboundChunkSource,
  nextSeqValue,
  type OutboundMessage,
  type ReassembledMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  HOST_STANDING_BOUND_MS,
  CLIENT_REAUTH_INTERVAL_MS,
  CLIENT_REAUTH_JITTER_MS,
} from "@traycer/protocol/host-transport/remote/config";
import type { RemoteSessionEvidence } from "@traycer/protocol/host-transport/remote/session";
import {
  ReceivedMessages,
  credentialUpdateOf,
  subscribeOf,
} from "./fake-relay-host";
import {
  MutableBearerLease,
  type BearerSourceProvider,
} from "@traycer-clients/shared/auth/bearer-source";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  liveBearer,
  newProvider,
  signIn,
  USER_A,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { RESTART_INTENT_EPISODE_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { HostRpcError } from "../../host-messenger";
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
import { RemoteSession } from "../remote-session";
import { PoolSessionPresence } from "../pool-session-presence";
import {
  getNegotiatedStreamMethodVersion,
  resetNegotiatedStreamVersions,
} from "../../negotiated-stream-version-registry";

// The pool is a peer on the same mux as a host. These drive the real client
// `RemoteSession` against a scripted peer. A pool open carries the user bearer
// and no authz; a relay open carries the host-only token in authz v2 and an
// empty bearer.

const EMPTY_AD = new Uint8Array(0);
const WAIT = { timeout: 10_000, interval: 50 } as const;
const POOL_URL = "wss://pool.test/v1/session";

const FLOOR_RPC_MANIFEST = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
).manifest;

type PeerMode = "relay" | "pool";
type DialStep = "accept" | "refuse" | { readonly slowMs: number };

class PeerSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  private readonly onSend: (data: string | Uint8Array) => void;
  private readonly onLocalClose: () => void;

  constructor(
    onSend: (data: string | Uint8Array) => void,
    onLocalClose: () => void,
  ) {
    this.onSend = onSend;
    this.onLocalClose = onLocalClose;
  }

  send(data: string | Uint8Array): void {
    this.onSend(data);
  }

  close(_code: number, _reason: string): void {
    this.onLocalClose();
  }
}

interface PeerConnection {
  readonly socket: PeerSocket;
  noise: NoiseSession | null;
  readonly reassembler: ChunkReassembler;
  readonly seqByStream: Map<number, number>;
  readonly inboundSeqByStream: Map<number, number>;
  queue: Promise<void>;
  closed: boolean;
}

/**
 * The far end of the wire. `pool` is a plain mux behind a direct socket (the
 * socket opening is the attach); `relay` is the host behind the relay, with a
 * real responder-side Noise-NK handshake after an `attach_ack`.
 */
class WirePeer {
  readonly mode: PeerMode;
  readonly dialedUrls: string[] = [];
  /** Every `open` payload the client sent, decoded, in arrival order. */
  readonly opens: Record<string, unknown>[] = [];
  /**
   * The plaintext mux bytes (after Noise on the relay fake) of every client
   * frame on the session control stream up to the first `openAck`: the OPEN,
   * with its qos, streamId, seq and flags.
   */
  readonly openPhaseFrames: string[] = [];
  private acked = false;
  /** Every text frame the client sent (keepalive pings, relay control). */
  readonly textFrames: string[] = [];
  readonly requests: { method: string; requestId: string }[] = [];
  readonly subscribeFrames: Record<string, unknown>[] = [];
  readonly errors: unknown[] = [];
  streamManifest: ConnectionManifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  /** How the next dials go; an exhausted plan accepts. */
  dialPlan: DialStep[] = [];
  /** While set, every dial is refused (the socket closes without opening). */
  refuseAll = false;
  /** What each `openAck` advertises. */
  ackCapabilities: string[] = [];
  /** Runs once an `open` has arrived, before its `openAck` is sent. */
  beforeAck: () => void = () => undefined;
  /** Every credential update and subscribe the client sent, in arrival order. */
  readonly sessionFrames: string[] = [];
  readonly received = new ReceivedMessages();
  unaryError: { readonly code: string; readonly message: string } | null = null;

  private readonly hostKeys: NoiseKeyPair = generateStaticKeyPair();
  private readonly connections: PeerConnection[] = [];

  constructor(mode: PeerMode) {
    this.mode = mode;
  }

  get hostStaticPublicKey(): Uint8Array {
    return this.hostKeys.publicKey;
  }

  get connectionCount(): number {
    return this.connections.length;
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (url: string): StreamWebSocketLike => {
      this.dialedUrls.push(url);
      const connection: PeerConnection = {
        socket: new PeerSocket(
          (data) => this.enqueue(connection, data),
          () => {
            connection.closed = true;
          },
        ),
        noise: null,
        reassembler: new ChunkReassembler(undefined),
        seqByStream: new Map(),
        inboundSeqByStream: new Map(),
        queue: Promise.resolve(),
        closed: false,
      };
      this.connections.push(connection);
      const step: DialStep = this.refuseAll
        ? "refuse"
        : (this.dialPlan.shift() ?? "accept");
      const open = (): void => {
        if (connection.closed) {
          return;
        }
        connection.socket.onopen?.({ type: "open" });
        if (this.mode === "relay") {
          connection.socket.onmessage?.({
            type: "text",
            data: JSON.stringify({
              type: "attach_ack",
              role: "client",
              sid: this.connections.length,
            }),
          });
        }
      };
      if (step === "refuse") {
        queueMicrotask(() => {
          connection.closed = true;
          connection.socket.onclose?.({
            code: 1006,
            reason: "dial-refused",
            wasClean: false,
          });
        });
      } else if (step === "accept") {
        queueMicrotask(open);
      } else {
        setTimeout(open, step.slowMs);
      }
      return connection.socket;
    },
  };

  /** The pool's drain: a session FATAL carrying the tombstone, then the socket. */
  async drain(tombstoneId: string): Promise<void> {
    const connection = this.liveConnection();
    await this.sendDrainFatal(connection, tombstoneId);
    connection.closed = true;
    connection.socket.onclose?.({
      code: 1012,
      reason: "service-restart",
      wasClean: true,
    });
  }

  /** The socket dies with no word, as a network cut does. */
  dropLive(): void {
    const connection = this.liveConnection();
    connection.closed = true;
    connection.socket.onclose?.({
      code: 1006,
      reason: "server-drop",
      wasClean: false,
    });
  }

  private liveConnection(): PeerConnection {
    const connection = [...this.connections]
      .reverse()
      .find((entry) => !entry.closed);
    if (connection === undefined) {
      throw new Error("no live connection");
    }
    return connection;
  }

  private enqueue(connection: PeerConnection, data: string | Uint8Array): void {
    if (typeof data === "string") {
      this.textFrames.push(data);
      if (data === "relay-ping") {
        queueMicrotask(() => {
          if (!connection.closed) {
            connection.socket.onmessage?.({ type: "text", data: "relay-pong" });
          }
        });
      }
      return;
    }
    connection.queue = connection.queue
      .then(() => this.handleBinary(connection, data))
      .catch((error: unknown) => {
        this.errors.push(error);
      });
  }

  private async handleBinary(
    connection: PeerConnection,
    data: Uint8Array,
  ): Promise<void> {
    if (connection.closed) {
      return;
    }
    let muxBytes = data;
    if (this.mode === "relay") {
      if (connection.noise === null) {
        const handshake = await createResponderHandshake(
          this.hostKeys,
          NOISE_PROLOGUE,
        );
        await handshake.readMessage(data);
        const msg1 = await handshake.writeMessage(new Uint8Array(0));
        connection.noise = NoiseSession.fromHandshake(
          handshake,
          DEFAULT_REPLAY_WINDOW_SIZE,
        );
        connection.socket.onmessage?.({ type: "binary", data: msg1 });
        return;
      }
      muxBytes = await connection.noise.decrypt(data, EMPTY_AD);
    }
    const frame = decodeMuxFrame(muxBytes);
    if (!this.acked && frame.streamId === SESSION_CONTROL_STREAM_ID) {
      this.openPhaseFrames.push(Buffer.from(muxBytes).toString("hex"));
    }
    const expectedSeq = connection.inboundSeqByStream.get(frame.streamId);
    if (
      !frame.chunked &&
      expectedSeq !== undefined &&
      frame.seq !== expectedSeq
    ) {
      throw new Error(
        `frame ${frame.seq} arrived on stream ${frame.streamId} where ${expectedSeq} was due`,
      );
    }
    const message = connection.reassembler.accept(frame);
    connection.inboundSeqByStream.set(frame.streamId, nextSeqValue(frame.seq));
    if (message !== null) {
      await this.handleMessage(connection, message);
    }
  }

  private async handleMessage(
    connection: PeerConnection,
    message: ReassembledMessage,
  ): Promise<void> {
    this.received.arrived(message);
    if (message.type === MuxFrameType.REQUEST) {
      const json = message.json ?? {};
      const method = typeof json.method === "string" ? json.method : "";
      const requestId =
        typeof json.requestId === "string" ? json.requestId : "";
      this.requests.push({ method, requestId });
      await this.sendMux(connection, {
        type: MuxFrameType.RESPONSE,
        streamId: message.streamId,
        qos: QosClass.INTERACTIVE,
        json: {
          requestId,
          method,
          result: this.unaryError === null ? {} : null,
          error: this.unaryError,
        },
        binary: null,
      });
      return;
    }
    if (message.type === MuxFrameType.CREDENTIAL_UPDATE) {
      const bearer = message.json?.bearer;
      this.sessionFrames.push(
        `credentialUpdate ${typeof bearer === "string" ? bearer : ""}`,
      );
      return;
    }
    if (message.type === MuxFrameType.SUBSCRIBE) {
      this.subscribeFrames.push(message.json ?? {});
      this.sessionFrames.push("subscribe");
      return;
    }
    if (
      message.type !== MuxFrameType.OPEN ||
      message.streamId !== SESSION_CONTROL_STREAM_ID
    ) {
      return;
    }
    this.opens.push(message.json ?? {});
    this.acked = true;
    this.beforeAck();
    await this.sendMux(connection, {
      type: MuxFrameType.OPEN_ACK,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {
        manifest: {
          rpc: FLOOR_RPC_MANIFEST,
          optionalRpc: {},
          stream: this.streamManifest,
        },
        capabilities: this.ackCapabilities,
      },
      binary: null,
    });
  }

  private async sendDrainFatal(
    connection: PeerConnection,
    tombstoneId: string,
  ): Promise<void> {
    const details: FatalErrorDetails = {
      code: HOST_RESTARTING_FATAL_CODE,
      reason: "The service is restarting and expects to be back shortly",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
      restartIntent: { tombstoneId, expiresAt: Date.now() + 30_000 },
    };
    await this.sendMux(connection, {
      type: MuxFrameType.FATAL,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: { details: { ...details } },
      binary: null,
    });
  }

  private async sendMux(
    connection: PeerConnection,
    message: OutboundMessage,
  ): Promise<void> {
    if (connection.closed) {
      return;
    }
    const source = new OutboundChunkSource(
      message,
      () => {
        const current = connection.seqByStream.get(message.streamId) ?? 0;
        connection.seqByStream.set(message.streamId, current + 1);
        return current;
      },
      false,
    );
    while (!source.done) {
      const plain = encodeMuxFrame(source.nextFrame());
      const noise = connection.noise;
      const sealed =
        this.mode === "relay" && noise !== null
          ? await noise.encrypt(plain, EMPTY_AD)
          : plain;
      connection.socket.onmessage?.({ type: "binary", data: sealed });
    }
  }
}

/** What the pool sink saw, in order, with the session ids left out. */
class RecordingPoolEvidence implements RemoteSessionEvidence<"pool-direct"> {
  readonly log: string[] = [];
  private readonly presence: PoolSessionPresence;

  constructor(presence: PoolSessionPresence) {
    this.presence = presence;
  }

  sessionEstablished(
    hostId: string,
    sessionId: string,
    _transportKind: "pool-direct",
    _hostInstanceId: string | undefined,
  ): void {
    this.log.push("established");
    this.presence.sessionEstablished(hostId, sessionId);
  }

  sessionLost(
    hostId: string,
    sessionId: string,
    _transportKind: "pool-direct",
  ): void {
    this.log.push("lost");
    this.presence.sessionLost(hostId, sessionId);
  }

  reportDialSuccess(
    hostId: string,
    _attemptId: string,
    _transportKind: "pool-direct",
    _hostInstanceId: string | undefined,
  ): void {
    this.log.push("dialSuccess");
    this.presence.reportDialSuccess(hostId);
  }

  reportDialRefusal(
    _hostId: string,
    _attemptId: string,
    _transportKind: "pool-direct",
  ): void {
    this.log.push("dialRefusal");
    this.presence.reportDialRefusal();
  }

  reportDialHostAbsent(
    _hostId: string,
    _attemptId: string,
    _parkId: string,
    _transportKind: "pool-direct",
  ): void {
    this.log.push("dialHostAbsent");
    this.presence.reportDialHostAbsent();
  }

  reportHostAbsenceEnded(
    _hostId: string,
    _parkId: string,
    _transportKind: "pool-direct",
  ): void {
    this.log.push("hostAbsenceEnded");
    this.presence.reportHostAbsenceEnded();
  }

  reportDialIndeterminate(
    _hostId: string,
    _attemptId: string,
    _transportKind: "pool-direct",
  ): void {
    this.log.push("dialIndeterminate");
    this.presence.reportDialIndeterminate();
  }

  reportRestartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void {
    this.log.push(`restartIntent:${tombstoneId}`);
    this.presence.reportRestartIntent(hostId, tombstoneId, expiresAt);
  }

  reportFinalStop(_hostId: string, _hostInstanceId: string): void {}
}

type HostSession = RemoteSession<
  typeof hostRpcRegistry,
  typeof hostStreamRpcRegistry
>;

function userBearer(): BearerSourceProvider {
  return () => new MutableBearerLease("user-token", "user-1");
}

function buildPoolSession(
  peer: WirePeer,
  evidence: RemoteSessionEvidence<"pool-direct">,
  bearer: BearerSourceProvider,
): HostSession {
  let nextRequestId = 0;
  return new RemoteSession({
    hostId: "pool",
    showsNobodySignedIn: false,
    poolUrl: POOL_URL,
    bearer,
    auth: null,
    cloudAuthorized: () => true,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: peer.factory,
    requestId: () => `req-${(nextRequestId += 1)}`,
    evidence,
    door: null,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  });
}

function buildRelaySession(peer: WirePeer): HostSession {
  let nextRequestId = 0;
  return new RemoteSession({
    hostId: "host-1",
    showsNobodySignedIn: false,
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey: peer.hostStaticPublicKey,
    hostStaticPqPublicKey: null,
    grantProvider: () =>
      Promise.resolve({
        kind: "ok" as const,
        grant: { grant: "grant-jws", expiresInSeconds: 300 },
      }),
    releasedSignOn: null,
    hostToken: () => "host-token-1",
    auth: null,
    door: null,
    cloudAuthorized: () => true,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: peer.factory,
    requestId: () => `req-${(nextRequestId += 1)}`,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  });
}

function sendHostStatus(session: HostSession): Promise<unknown> {
  return session.sendUnary(
    "host.status",
    {},
    null,
    null,
    null,
    undefined,
    false,
    null,
  );
}

/** Steps fake time forward until `condition` holds, or fails after `maxMs`. */
async function advanceUntil(
  condition: () => boolean,
  maxMs: number,
): Promise<void> {
  const stepMs = 100;
  for (let elapsed = 0; elapsed <= maxMs; elapsed += stepMs) {
    if (condition()) {
      return;
    }
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  throw new Error(`condition not reached within ${maxMs}ms of fake time`);
}

async function settled<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const tracked = promise.finally(() => {
    done = true;
  });
  tracked.catch(() => undefined);
  await advanceUntil(() => done, 5_000);
  return promise;
}

afterEach(() => {
  vi.useRealTimers();
  resetNegotiatedStreamVersions();
});

describe("a pool session on the one remote session wire", () => {
  it.each([
    {
      label: "does not advertise chat.subscribe",
      advertised: null,
      expectedNegotiated: null,
      expectedWireSubscribes: 0,
    },
    {
      label: "advertises the pre-windowed 1.7 schema",
      advertised: chatSubscribeV17.schemaVersion,
      expectedNegotiated: null,
      expectedWireSubscribes: 0,
    },
    {
      label: "advertises the windowed 1.8 schema",
      advertised: chatSubscribeV18.schemaVersion,
      expectedNegotiated: chatSubscribeV18.schemaVersion,
      expectedWireSubscribes: 1,
    },
  ])(
    "opens no pool chat wire subscription unless the ack meets 1.8 ($label)",
    async ({ advertised, expectedNegotiated, expectedWireSubscribes }) => {
      const peer = new WirePeer("pool");
      peer.streamManifest =
        advertised === null ? {} : { "chat.subscribe": advertised };
      const pool = buildPoolSession(
        peer,
        new RecordingPoolEvidence(new PoolSessionPresence(() => Date.now())),
        userBearer(),
      );
      const stream = pool.subscribe("chat.subscribe", {
        epicId: "epic-1",
        chatId: "chat-1",
      });
      const statuses: string[] = [];
      stream.onStatusChange((status) => statuses.push(status));

      try {
        pool.start();
        await vi.waitFor(() => expect(pool.isReady()).toBe(true), WAIT);
        if (expectedWireSubscribes === 0) {
          await vi.waitFor(() => {
            expect(
              statuses.includes("closed") || peer.subscribeFrames.length > 0,
            ).toBe(true);
          }, WAIT);
          expect(peer.subscribeFrames).toHaveLength(0);
          expect(statuses).toContain("closed");
        } else {
          await vi.waitFor(
            () => expect(peer.subscribeFrames).toHaveLength(1),
            WAIT,
          );
        }

        expect(peer.subscribeFrames).toHaveLength(expectedWireSubscribes);
        expect(
          getNegotiatedStreamMethodVersion("pool", "chat.subscribe"),
        ).toEqual(expectedNegotiated);
        expect(peer.errors).toEqual([]);
      } finally {
        pool.close();
      }
    },
    20_000,
  );

  it("reaches ready on the floor-only ack with the user bearer, while the relay open carries the host token", async () => {
    const relayPeer = new WirePeer("relay");
    const relay = buildRelaySession(relayPeer);
    const poolPeer = new WirePeer("pool");
    const pool = buildPoolSession(
      poolPeer,
      new RecordingPoolEvidence(new PoolSessionPresence(() => Date.now())),
      userBearer(),
    );
    try {
      relay.start();
      pool.start();
      await vi.waitFor(() => expect(relay.isReady()).toBe(true), WAIT);
      await vi.waitFor(() => expect(pool.isReady()).toBe(true), WAIT);

      expect(poolPeer.dialedUrls).toEqual([POOL_URL]);
      expect(poolPeer.opens).toHaveLength(1);
      expect(poolPeer.opens[0]).toMatchObject({
        bearer: "user-token",
        authz: null,
      });
      expect(relayPeer.opens).toHaveLength(1);
      expect(relayPeer.opens[0]).toMatchObject({
        bearer: "",
        authz: {
          v: OPEN_AUTHZ_SESSION_GRANT_VERSION,
          grant: "host-token-1",
        },
      });
      expect(poolPeer.openPhaseFrames.length).toBeGreaterThan(0);
      expect(poolPeer.errors).toEqual([]);
    } finally {
      relay.close();
      pool.close();
    }
  });

  it("runs no reauth loop and no host-standing watchdog: an hour of quiet keeps the one connection ready", async () => {
    vi.useFakeTimers();
    const peer = new WirePeer("pool");
    const pool = buildPoolSession(
      peer,
      new RecordingPoolEvidence(new PoolSessionPresence(() => Date.now())),
      userBearer(),
    );
    try {
      pool.start();
      await advanceUntil(() => pool.isReady(), 5_000);

      const pastEveryRelayTimer =
        Math.max(
          HOST_STANDING_BOUND_MS,
          CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS,
        ) + 60_000;
      await vi.advanceTimersByTimeAsync(pastEveryRelayTimer);

      expect(pool.isReady()).toBe(true);
      expect(peer.connectionCount).toBe(1);
      // A relay reauth would be a control text frame; only keepalives go out.
      expect(peer.textFrames.length).toBeGreaterThan(0);
      expect(peer.textFrames.every((frame) => frame === "relay-ping")).toBe(
        true,
      );
    } finally {
      pool.close();
    }
  });

  it("redials at once when a ready session drops: the first redial's spread is for relay dials only", async () => {
    vi.useFakeTimers();
    // A spread drawn here would be half a second, which the clock never reaches.
    const jitterPin = vi.spyOn(Math, "random").mockReturnValue(0.5);
    onTestFinished(() => jitterPin.mockRestore());
    const peer = new WirePeer("pool");
    const pool = buildPoolSession(
      peer,
      new RecordingPoolEvidence(new PoolSessionPresence(() => Date.now())),
      userBearer(),
    );
    onTestFinished(() => pool.close());
    pool.start();
    await advanceUntil(() => pool.isReady(), 5_000);

    peer.dropLive();
    await vi.advanceTimersByTimeAsync(0);

    expect(peer.connectionCount).toBe(2);
  });

  it("does not resend a method the peer refused with E_HOST_UNSUPPORTED on the same connection, and sends it again after a redial", async () => {
    vi.useFakeTimers();
    const peer = new WirePeer("pool");
    peer.unaryError = {
      code: "E_HOST_UNSUPPORTED",
      message: "host.status is not served here",
    };
    const pool = buildPoolSession(
      peer,
      new RecordingPoolEvidence(new PoolSessionPresence(() => Date.now())),
      userBearer(),
    );
    try {
      pool.start();
      await advanceUntil(() => pool.isReady(), 5_000);

      const first = await settled(
        sendHostStatus(pool).catch((e: unknown) => e),
      );
      expect(first).toBeInstanceOf(HostRpcError);
      expect(peer.requests).toHaveLength(1);

      const second = await settled(
        sendHostStatus(pool).catch((e: unknown) => e),
      );
      expect(second).toBeInstanceOf(HostRpcError);
      if (
        !(first instanceof HostRpcError) ||
        !(second instanceof HostRpcError)
      ) {
        throw new Error("both calls must reject with the peer's refusal");
      }
      expect(second.code).toBe("E_HOST_UNSUPPORTED");
      expect(second.code).toBe(first.code);
      expect(second.message).toBe(first.message);
      expect(peer.requests).toHaveLength(1);

      peer.dropLive();
      peer.unaryError = null;
      await advanceUntil(() => !pool.isReady(), 1_000);
      await advanceUntil(() => pool.isReady(), 30_000);

      await settled(sendHostStatus(pool));
      expect(peer.requests).toHaveLength(2);
    } finally {
      pool.close();
    }
  });
});

/** A pool peer that takes credential updates, and a session on `bearer`. */
function credentialUpdatePool(bearer: BearerSourceProvider): {
  readonly peer: WirePeer;
  readonly pool: HostSession;
} {
  const peer = new WirePeer("pool");
  peer.ackCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
  const pool = buildPoolSession(
    peer,
    new RecordingPoolEvidence(new PoolSessionPresence(() => Date.now())),
    bearer,
  );
  return { peer, pool };
}

describe("a pool session's credential around its open", () => {
  it("sends a sign-in refreshed between the open and its ack once, ahead of the first reopened subscription", async () => {
    vi.useFakeTimers();
    const lease = new MutableBearerLease("sign-in-1", "user-1");
    const { peer, pool } = credentialUpdatePool(() => lease);
    // The app forwards the refresh while the session is still opening.
    peer.beforeAck = () => {
      lease.rotate("sign-in-2");
      pool.notifyBearerRotated();
    };
    // Registered with the runner, so a wait that never ends still releases
    // what this case opened before the next test runs.
    onTestFinished(() => {
      pool.close();
    });
    const epic = pool.subscribe("epic.subscribe", { epicId: "epic-1" });
    await peer.received.next(subscribeOf(epic));
    // A later refresh bounds the wait: a second copy of the first would be
    // on the wire ahead of it.
    lease.rotate("sign-in-3");
    const thirdReceived = peer.received.next(credentialUpdateOf("sign-in-3"));
    pool.notifyBearerRotated();
    await thirdReceived;

    expect(peer.opens).toMatchObject([{ bearer: "sign-in-1" }]);
    expect(peer.sessionFrames).toEqual([
      "credentialUpdate sign-in-2",
      "subscribe",
      "credentialUpdate sign-in-3",
    ]);
    expect(peer.errors).toEqual([]);
  });

  it("sends no credential update for a sign-in unchanged through the ack", async () => {
    vi.useFakeTimers();
    const lease = new MutableBearerLease("sign-in-1", "user-1");
    const { peer, pool } = credentialUpdatePool(() => lease);
    onTestFinished(() => {
      pool.close();
    });
    const epic = pool.subscribe("epic.subscribe", { epicId: "epic-1" });
    await peer.received.next(subscribeOf(epic));
    lease.rotate("sign-in-2");
    const secondReceived = peer.received.next(credentialUpdateOf("sign-in-2"));
    pool.notifyBearerRotated();
    await secondReceived;

    expect(peer.sessionFrames).toEqual([
      "subscribe",
      "credentialUpdate sign-in-2",
    ]);
    expect(peer.errors).toEqual([]);
  });

  it("omits a repeated sign-in bearer and sends its changed replacement once", async () => {
    vi.useFakeTimers();
    const provider = newProvider();
    signIn(provider, USER_A, "sign-in-1");
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://auth.traycer.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const runtime = new HostRuntime<typeof hostRpcRegistry>({
      runnerHost,
      onHostTokenRenewal: () => undefined,
      registry: hostRpcRegistry,
      messenger: new MockHostMessenger<typeof hostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "runtime-request",
        handlers: {},
      }),
      singleAttemptMessenger: null,
      requestContextProvider: provider,
      directory: {
        list: () => Promise.resolve([]),
        findById: () => null,
        refresh: () => Promise.resolve([]),
        refreshForEra: () => Promise.resolve([]),
        invalidateInFlightRefresh: () => undefined,
      },
      invalidator: { invalidateHostScope: () => undefined },
      schedulingPolicy: {
        modeFor: () => "latest",
        joinResponseTimeoutMs: () => null,
      },
      requestCoordinator: null,
      selectedHostId: () => null,
      servingDecision: () => NO_SERVING_PEER_DECISION,
      connectionRegistry: null,
    });
    runtime.start();
    const { peer, pool } = credentialUpdatePool(liveBearer(provider));
    // The forward the app gives each open stream client.
    const stopForwarding = runtime.hostClient.onBearerRotated(() => {
      pool.notifyBearerRotated();
    });
    onTestFinished(() => {
      stopForwarding();
      pool.close();
      runtime.dispose();
    });
    const ready = new Promise<void>((resolve) => {
      pool.subscribeAvailabilityRecovered(() => resolve());
    });
    pool.start();
    await ready;

    // A same-user session projection may announce a rotation whose bytes did not change.
    // The open pool already holds these bytes and needs no credentialUpdate frame.
    provider.rotateCurrentBearer({
      userId: USER_A,
      bearerToken: "sign-in-1",
    });

    const stored = await runnerHost.hostTokens.adopt(
      USER_A,
      "another-computer",
      {
        token: "other-computer-token",
        expiresAtMs: Date.now() + 3_600_000,
      },
      runnerHost.hostTokens.era(USER_A),
      () => true,
    );
    expect(stored).toBe(true);
    // The changed bearer bounds the observation: any duplicate frame above it
    // would already be in the peer's ordered session-frame log.
    const refreshReceived = peer.received.next(credentialUpdateOf("sign-in-2"));
    provider.rotateCurrentBearer({
      userId: USER_A,
      bearerToken: "sign-in-2",
    });
    await refreshReceived;

    expect(peer.sessionFrames).toEqual(["credentialUpdate sign-in-2"]);
    expect(peer.errors).toEqual([]);
  });
});

describe("a pool replica draining under a session", () => {
  it("reports restart intent before loss on every drain, never a dial indeterminate, and holds the announced restart through a refused and a slow redial until it lapses", async () => {
    vi.useFakeTimers();
    const presence = new PoolSessionPresence(() => Date.now());
    const evidence = new RecordingPoolEvidence(presence);
    const peer = new WirePeer("pool");
    const pool = buildPoolSession(peer, evidence, userBearer());
    let notifications = 0;
    presence.subscribe(() => {
      notifications += 1;
    });
    try {
      pool.start();
      await advanceUntil(() => pool.isReady(), 5_000);

      // Drain 1: the next redial is refused, the one after is slow. The hold
      // survives both and ends only when the session is established.
      const countOf = (call: string): number =>
        evidence.log.filter((entry) => entry === call).length;
      peer.dialPlan = ["refuse", { slowMs: 5_000 }];
      await peer.drain("t1");
      expect(presence.isRestartExpected("pool")).toBe(true);
      const refusalsAfterDrain = countOf("dialRefusal");
      await advanceUntil(
        () => countOf("dialRefusal") > refusalsAfterDrain,
        5_000,
      );
      expect(pool.isReady()).toBe(false);
      expect(presence.isRestartExpected("pool")).toBe(true);
      // The slow dial is in flight: dialed, not yet open.
      await advanceUntil(() => peer.connectionCount >= 3, 10_000);
      expect(countOf("established")).toBe(1);
      expect(pool.isReady()).toBe(false);
      expect(presence.isRestartExpected("pool")).toBe(true);
      await advanceUntil(() => pool.isReady(), 60_000);
      expect(countOf("established")).toBe(2);
      expect(presence.isRestartExpected("pool")).toBe(false);

      // Drain 2 straight after, with the pool then refusing every redial: the
      // hold lapses one episode after its first receipt and notifies.
      peer.refuseAll = true;
      const drainedAt = Date.now();
      await peer.drain("t2");
      expect(presence.isRestartExpected("pool")).toBe(true);
      const beforeLapse = notifications;
      await vi.advanceTimersByTimeAsync(RESTART_INTENT_EPISODE_MS - 1_000);
      expect(presence.isRestartExpected("pool")).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(Date.now() - drainedAt).toBeGreaterThan(RESTART_INTENT_EPISODE_MS);
      expect(presence.isRestartExpected("pool")).toBe(false);
      expect(notifications).toBeGreaterThan(beforeLapse);
      expect(pool.isReady()).toBe(false);

      peer.refuseAll = false;
      await advanceUntil(() => pool.isReady(), 60_000);

      const decisive = evidence.log.filter(
        (call) =>
          call === "established" ||
          call === "lost" ||
          call.startsWith("restartIntent:"),
      );
      expect(decisive).toEqual([
        "established",
        "restartIntent:t1",
        "lost",
        "established",
        "restartIntent:t2",
        "lost",
        "established",
      ]);
      expect(evidence.log).not.toContain("dialIndeterminate");
      expect(peer.errors).toEqual([]);
    } finally {
      pool.close();
    }
  });
});

describe("PoolSessionPresence", () => {
  it("opens one fixed hold on the first tombstone, ignores its repeat, and lapses at the end of the episode", () => {
    vi.useFakeTimers();
    const presence = new PoolSessionPresence(() => Date.now());
    let notifications = 0;
    presence.subscribe(() => {
      notifications += 1;
    });

    presence.reportRestartIntent("pool", "t1", null);
    expect(presence.isRestartExpected("pool")).toBe(true);
    expect(notifications).toBe(1);

    vi.advanceTimersByTime(RESTART_INTENT_EPISODE_MS / 2);
    presence.reportRestartIntent("pool", "t1", null);
    expect(notifications).toBe(1);

    vi.advanceTimersByTime(RESTART_INTENT_EPISODE_MS / 2 - 1);
    expect(presence.isRestartExpected("pool")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(presence.isRestartExpected("pool")).toBe(false);
    expect(notifications).toBe(2);
  });

  it("ends the hold when a session is established, and neither a refused nor an indeterminate dial ends it", () => {
    vi.useFakeTimers();
    const presence = new PoolSessionPresence(() => Date.now());
    presence.reportRestartIntent("pool", "t1", null);

    presence.reportDialRefusal();
    presence.reportDialIndeterminate();
    expect(presence.isRestartExpected("pool")).toBe(true);

    presence.sessionEstablished("pool", "s1");
    expect(presence.isRestartExpected("pool")).toBe(false);
  });
});
