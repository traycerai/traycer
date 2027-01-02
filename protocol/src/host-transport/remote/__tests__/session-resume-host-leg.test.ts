import { guardHostDispatch } from "../../dispatch-lifetime";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { z } from "zod";
import {
  createResponderHandshake,
  DEFAULT_REPLAY_WINDOW_SIZE,
  generateStaticKeyPair,
  NoiseSession,
  type NoiseKeyPair,
} from "../../../crypto/noise";
import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  defineFloorAwareVersionedRpcRegistry,
  defineRpcContract,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type VersionedRpcRegistry,
} from "../../../framework/index";
import { SERVES_EVERY_INSTALLED_MAJOR } from "../../../framework/capability-manifest";
import { buildStreamManifest } from "../../../framework/stream-compat";
import { hostStreamRpcRegistry } from "../../../host/registry";
import type {
  ConnectionManifest,
  ManifestMethodEntry,
} from "../../../framework/ws-protocol";
import {
  STATE_STREAM_VERSION_UNAVAILABLE,
  STREAM_DECLARATION_REQUIRES_SELECTION,
} from "../stream-codec";
import { loopbackTunnelOpenForSessionV10 } from "../../../host/loopback-tunnel";
import { pageEgressOpenForSessionV10 } from "../../../host/page-egress";
import { streamMethodIsTunnel } from "../../../host/tunnel-stream";
import {
  defineStreamRpcContract,
  defineVersionedStreamRpcRegistry,
  type SchemaVersion,
  type VersionedStreamRpcRegistry,
} from "../../../framework/versioned-stream-rpc";
import {
  CHUNK_PACE_BURST_BYTES,
  CHUNK_PACE_BURST_FRAMES,
  ChunkReassembler,
  encodeMuxMessageBody,
  OutboundChunkSource,
  type OutboundMessage,
  type ReassembledMessage,
} from "../../chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  NOISE_PROLOGUE,
  QosClass,
  SESSION_CAPABILITY_BODY_COMPRESSION,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
  SESSION_CAPABILITY_RESUME,
  SESSION_CAPABILITY_TUNNEL_STREAMS,
  SESSION_CONTROL_STREAM_ID,
  type EncodeMuxFrameInput,
  type ResumePayload,
} from "../../mux";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../../stream-websocket";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "../../stream-session";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../../websocket";
import type { RemoteSessionAuth } from "../auth";
import {
  NOISE_HANDSHAKE_TIMEOUT_MS,
  RESUME_ACK_MS,
  RESUME_HOLD_MS,
  RESUME_MASK_MS,
  SESSION_LIVENESS_PROBE_TIMEOUT_MS,
  SESSION_SILENCE_TIMEOUT_MS,
} from "../config";
import type { AttachGrantProvider } from "../grant";
import {
  encodeResumeFrame,
  parseResumeFrame,
  RESUME_RING_BYTES,
  ResumeLedger,
  type ResumeGap,
} from "@traycer/protocol/host-transport/resume-ledger";
import {
  HostRequestAbortedError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
} from "../rpc-types";
import { NoiseChannel } from "../noise-channel";
import { countWebCrypto, settleNoise } from "./web-crypto-completion-fixture";
import { PriorityScheduler } from "../scheduler";
import {
  RemoteSession,
  type RemoteSessionEvidence,
  type SessionLivenessProbe,
} from "../session";

/**
 * `RemoteSession` over a host that advertises `session.resume`: the host leg of
 * relay session continuity. The fake relay + host below run a real responder
 * Noise session, so every frame in both directions is really sealed and opened,
 * and keep their own `ResumeLedger`, so a RESUME is answered from real counts.
 * The relay's behaviour is a plain model: while the host leg is away, frames in
 * either direction are lost (they still count in the sender's ledger), and
 * `host_detached` / `host_attached` are the only control frames it sends.
 */

const HOST_ID = "host-resume";
const ATTACH_URL = "wss://relay.test/attach";
const EMPTY_AD = new Uint8Array(0);
const STATUS_METHOD = "host.status";
const STREAM_METHOD = "cursor.subscribe";

const statusContract = defineRpcContract({
  method: STATUS_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ ready: z.boolean() }),
});

const rpcRegistry: VersionedRpcRegistry = defineFloorAwareVersionedRpcRegistry(
  [STATUS_METHOD] as const,
  {
    "host.status": {
      1: {
        latestMinor: 0,
        versions: {
          0: { contract: statusContract, upgradeFromPreviousVersion: null },
        },
        downgradePathsFromLatest: {},
      },
    },
  },
);

const STATE_METHOD = "epic.state.subscribe";

const streamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({
    [STATE_METHOD]: hostStreamRpcRegistry[STATE_METHOD],
    "loopbackTunnel.openForSession": {
      1: {
        latestMinor: 0,
        versions: { 0: { contract: loopbackTunnelOpenForSessionV10 } },
      },
    },
    "pageEgress.openForSession": {
      1: {
        latestMinor: 0,
        versions: { 0: { contract: pageEgressOpenForSessionV10 } },
      },
    },
    "cursor.subscribe": {
      1: {
        latestMinor: 0,
        versions: {
          0: {
            contract: defineStreamRpcContract({
              method: STREAM_METHOD,
              schemaVersion: { major: 1, minor: 0 },
              openRequestSchema: z.object({ cursor: z.number().nullable() }),
              serverFrameSchema: z.object({
                kind: z.literal("tick"),
                n: z.number(),
                hasBinaryPayload: z.literal(false),
              }),
              clientFrameSchema: z.object({
                kind: z.literal("noop"),
                hasBinaryPayload: z.literal(false),
              }),
            }),
          },
        },
      },
    },
  });

// ---- The host's RESUME wire encoding: the one place that knows its shape ---- //

/** The host's RESUME answering `clientResume`, stating the host's own count. */
function encodeHostResume(
  clientResume: ResumePayload,
  hostReceived: number,
): Uint8Array {
  return encodeResumeFrame(hostReceived, clientResume.attempt);
}

/** A RESUME envelope whose payload cannot parse. */
function malformedResumeFrame(): Uint8Array {
  return encodeMuxFrame({
    type: MuxFrameType.RESUME,
    streamId: SESSION_CONTROL_STREAM_ID,
    seq: 0,
    qos: QosClass.INTERACTIVE,
    chunked: false,
    chunkFirst: false,
    chunkLast: false,
    compressed: false,
    json: null,
    binary: encodeMuxMessageBody({ received: "not-a-count" }, null),
  });
}

// ---- Fake relay + host ------------------------------------------------------ //

class FakeSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  closed = false;
  /** Binary frames the client put on this socket, lost or not. */
  binarySends = 0;
  private readonly binarySendWaiters = new Map<number, () => void>();

  private readonly onSend: (data: string | Uint8Array) => void;

  constructor(onSend: (data: string | Uint8Array) => void) {
    this.onSend = onSend;
  }

  send(data: string | Uint8Array): void {
    if (typeof data !== "string") {
      this.binarySends += 1;
      for (const [after, resolve] of this.binarySendWaiters) {
        if (this.binarySends > after) {
          this.binarySendWaiters.delete(after);
          resolve();
        }
      }
    }
    this.onSend(data);
  }

  waitForBinarySendAfter(count: number): Promise<void> {
    if (this.binarySends > count) return Promise.resolve();
    return new Promise((resolve) => this.binarySendWaiters.set(count, resolve));
  }

  close(_code: number, _reason: string): void {
    this.closed = true;
  }
}

interface HostConnection {
  readonly index: number;
  /** The relay session this leg is bound to; a claimed leg keeps its predecessor's. */
  readonly sid: number;
  readonly socket: FakeSocket;
  noise: NoiseSession | null;
  /** The host's own ring and receive count. */
  readonly ledger: ResumeLedger;
  readonly reassembler: ChunkReassembler;
  readonly seqByStream: Map<number, number>;
  readonly streamIds: number[];
  queue: Promise<void>;
  /** Client frames are lost on the way to the host. */
  dropInbound: boolean;
  /** Host frames are lost on the way to the client. */
  dropOutbound: boolean;
}

interface ClientFrameRecord {
  readonly connection: number;
  readonly type: number;
  readonly streamId: number;
  readonly qos: number;
  readonly method: string | null;
}

interface PendingRequest {
  readonly connection: HostConnection;
  readonly streamId: number;
  readonly requestId: string;
}

type ResumeReply = "answer" | "silent" | "fatal" | "overclaim" | "malformed";

type RelayControl = "host_detached" | "host_attached";

class FakeHost {
  private readonly keys: NoiseKeyPair = generateStaticKeyPair();
  readonly connections: HostConnection[] = [];
  readonly urls: string[] = [];
  /** Every opened client frame, in the order the host read it. */
  readonly clientFrames: ClientFrameRecord[] = [];
  /** Every RESUME the client sent, as parsed. */
  readonly resumes: ResumePayload[] = [];
  readonly openCapabilities: unknown[] = [];
  /** The bearer of every OPEN the host read, in order. */
  readonly openBearers: unknown[] = [];
  /** Every credential update the host read, with the seq it arrived under and its bytes. */
  readonly credentialUpdates: {
    readonly connection: number;
    readonly seq: number;
    readonly bearer: unknown;
    readonly plaintext: Uint8Array;
  }[] = [];
  private readonly credentialUpdateWaiters = new Set<() => void>();
  private readonly subscriptionWaiters = new Set<() => void>();
  /** Every credential-update frame the host read, whole or one chunk of it. */
  readonly credentialFrames: {
    readonly connection: number;
    readonly seq: number;
    readonly plaintext: Uint8Array;
  }[] = [];
  /** type and seq of every session-control frame but a RESUME, by connection. */
  readonly controlFrames: {
    readonly connection: number;
    readonly type: number;
    readonly seq: number;
  }[] = [];
  readonly subscribedStreams: number[] = [];
  /** Method, declared version and params of every SUBSCRIBE read, in order. */
  readonly subscribes: {
    readonly streamId: number;
    readonly method: unknown;
    readonly schemaVersion: unknown;
    readonly params: unknown;
  }[] = [];
  /** The stream half of the OPEN_ACK manifest; `null` offers every installed major. */
  streamManifest: ConnectionManifest | null = null;
  /** Method of every REQUEST read, in order. */
  readonly requestMethods: string[] = [];
  /** streamId of every REQUEST read, in order. */
  readonly requestStreamIds: number[] = [];
  readonly pendingRequests: PendingRequest[] = [];
  /** streamId of every client STREAM_FRAME read, in order. */
  readonly clientStreamFrames: number[] = [];
  handshakes = 0;
  opens = 0;
  advertiseResume = true;
  advertiseTunnelStreams = false;
  advertiseCredentialUpdate = false;
  advertiseBodyCompression = false;
  /** The host deduplicates unary idempotency keys. */
  advertiseIdempotencyKey = false;
  /** The relay's attach ack carries a resume key, so a lost client leg is claimed back, not rebuilt. */
  issueResumeKey = false;
  resumeReply: ResumeReply = "answer";
  /** Answer the first frame of each SUBSCRIBE with a snapshot tick (n = 0). */
  autoTick = true;
  holdUnary = false;
  /** Host frames are sealed but kept back until {@link releaseHeld}. */
  holdOutbound = false;
  private held: { readonly connection: HostConnection; bytes: Uint8Array }[] =
    [];

  get publicKey(): Uint8Array {
    return this.keys.publicKey;
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (url: string): StreamWebSocketLike => {
      this.urls.push(url);
      const claimed = this.claimedBy(url);
      const connection: HostConnection = {
        index: this.connections.length,
        sid: claimed?.sid ?? this.connections.length + 1,
        socket: new FakeSocket((data) => this.onClientSend(connection, data)),
        noise: claimed?.noise ?? null,
        ledger: claimed?.ledger ?? new ResumeLedger(() => undefined),
        reassembler: claimed?.reassembler ?? new ChunkReassembler(undefined),
        seqByStream: claimed?.seqByStream ?? new Map(),
        streamIds: claimed?.streamIds ?? [],
        queue: Promise.resolve(),
        dropInbound: false,
        dropOutbound: false,
      };
      this.connections.push(connection);
      queueMicrotask(() => {
        connection.socket.onopen?.({ type: "open" });
        connection.socket.onmessage?.({
          type: "text",
          data: JSON.stringify({
            type: "attach_ack",
            role: "client",
            sid: connection.sid,
            ...(this.issueResumeKey
              ? { resumeKey: `resume-key-${connection.sid}` }
              : {}),
          }),
        });
      });
      return connection.socket;
    },
  };

  live(): HostConnection {
    const connection = [...this.connections]
      .reverse()
      .find((entry) => !entry.socket.closed);
    if (connection === undefined) {
      throw new Error("no live connection");
    }
    return connection;
  }

  // -- Relay behaviour ----------------------------------------------------- //

  /** The host leg goes away; the relay says so. Frames both ways are lost. */
  detach(): void {
    this.loseLeg();
    this.control("host_detached");
  }

  /** The host leg goes away and the relay does not say so (or it was missed). */
  loseLeg(): void {
    const connection = this.live();
    connection.dropInbound = true;
    connection.dropOutbound = true;
  }

  /** The host leg is back; the relay says so. */
  attach(): void {
    const connection = this.live();
    connection.dropInbound = false;
    connection.dropOutbound = false;
    this.control("host_attached");
  }

  control(type: RelayControl): void {
    this.live().socket.onmessage?.({
      type: "text",
      data: JSON.stringify({ type }),
    });
  }

  /** A host-sent terminal session FATAL on stream 0. */
  async sendSessionFatal(code: string): Promise<void> {
    await this.sendMux(this.live(), {
      type: MuxFrameType.FATAL,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {
        details: {
          code,
          reason: "the host refused this session",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      binary: null,
    });
  }

  /** A host-sent retryable FATAL ending one stream; the host tombstones that id. */
  async sendRetryableStreamFatal(streamId: number): Promise<void> {
    await this.sendMux(this.live(), {
      type: MuxFrameType.FATAL,
      streamId,
      qos: QosClass.INTERACTIVE,
      json: {
        details: {
          code: "RESOLVER_INIT_FAILED",
          reason: "the resolver failed to open; ask again",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        },
      },
      binary: null,
    });
  }

  /** The leg a dial's `resume=<sid>:<key>` claim names, when it names one. */
  private claimedBy(url: string): HostConnection | undefined {
    const claim = new URL(url).searchParams.get("resume");
    if (claim === null) return undefined;
    return this.connections.find(
      (entry) => `${entry.sid}:resume-key-${entry.sid}` === claim,
    );
  }

  /** The relay socket drops from the server side. */
  dropSocket(code: number, reason: string): void {
    this.live().socket.onclose?.({ code, reason, wasClean: false });
  }

  // -- Host behaviour ------------------------------------------------------ //

  /** Seals one stream frame for the client's first subscription. */
  async tick(n: number): Promise<void> {
    await this.tickOn(this.live(), n);
  }

  private async tickOn(connection: HostConnection, n: number): Promise<void> {
    const streamId = connection.streamIds[0];
    if (streamId === undefined) {
      throw new Error("no subscription on this connection");
    }
    await this.sendMux(connection, {
      type: MuxFrameType.STREAM_FRAME,
      streamId,
      qos: QosClass.INTERACTIVE,
      json: { kind: "tick", n, hasBinaryPayload: false },
      binary: null,
    });
  }

  /** Answers a held (or lost) unary with a normal RESPONSE. */
  async respondTo(request: PendingRequest): Promise<void> {
    await this.sendMux(request.connection, {
      type: MuxFrameType.RESPONSE,
      streamId: request.streamId,
      qos: QosClass.INTERACTIVE,
      json: {
        requestId: request.requestId,
        method: STATUS_METHOD,
        result: { ready: true },
        error: null,
      },
      binary: null,
    });
  }

  /** The host's RESUME for `resume`, then the client's gap, resealed. */
  async answerResume(
    connection: HostConnection,
    resume: ResumePayload,
  ): Promise<void> {
    await this.sealAndDeliver(
      connection,
      encodeHostResume(resume, connection.ledger.received),
    );
    const gap = connection.ledger.gapFrom(resume.received);
    if (gap.kind !== "gap") {
      throw new Error("the fake host cannot recover the client's count");
    }
    for (const plaintext of gap.frames) {
      await this.sealAndDeliver(connection, plaintext);
    }
  }

  /** Delivers everything held, in order. */
  releaseHeld(): void {
    for (const frame of this.held.splice(0)) {
      frame.connection.socket.onmessage?.({
        type: "binary",
        data: frame.bytes,
      });
    }
  }

  /** Delivers everything held, then a relay control frame, in one tick. */
  releaseHeldThen(type: RelayControl): void {
    const frames = this.held.splice(0);
    for (const frame of frames) {
      frame.connection.socket.onmessage?.({
        type: "binary",
        data: frame.bytes,
      });
    }
    this.control(type);
  }

  /** Returns once every connection's work is done, and the Noise work it started with it. */
  async settle(): Promise<void> {
    await Promise.all(this.connections.map((entry) => entry.queue));
    await settleNoise();
    await Promise.all(this.connections.map((entry) => entry.queue));
  }

  async waitForCredentialUpdate(count: number): Promise<void> {
    if (this.credentialUpdates.length < count) {
      await new Promise<void>((resolve) => {
        const waiter = (): void => {
          if (this.credentialUpdates.length >= count) {
            this.credentialUpdateWaiters.delete(waiter);
            resolve();
          }
        };
        this.credentialUpdateWaiters.add(waiter);
      });
    }
    await settleNoise();
  }

  waitForSubscription(count: number): Promise<void> {
    if (this.subscribedStreams.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      const waiter = (): void => {
        if (this.subscribedStreams.length >= count) {
          this.subscriptionWaiters.delete(waiter);
          resolve();
        }
      };
      this.subscriptionWaiters.add(waiter);
    });
  }

  // -- Plumbing ------------------------------------------------------------ //

  private onClientSend(
    connection: HostConnection,
    data: string | Uint8Array,
  ): void {
    if (typeof data === "string") {
      if (data === "relay-ping") {
        queueMicrotask(() => {
          connection.socket.onmessage?.({ type: "text", data: "relay-pong" });
        });
      }
      return;
    }
    connection.queue = connection.queue
      .then(() => this.handleClientData(connection, data))
      .catch((error: unknown) => {
        throw error instanceof Error ? error : new Error(String(error));
      });
  }

  private async handleClientData(
    connection: HostConnection,
    data: Uint8Array,
  ): Promise<void> {
    if (connection.dropInbound) {
      return;
    }
    if (connection.noise === null) {
      const handshake = await createResponderHandshake(
        this.keys,
        NOISE_PROLOGUE,
      );
      await handshake.readMessage(data);
      const msg1 = await handshake.writeMessage(new Uint8Array(0));
      connection.noise = NoiseSession.fromHandshake(
        handshake,
        DEFAULT_REPLAY_WINDOW_SIZE,
      );
      this.handshakes += 1;
      connection.socket.onmessage?.({ type: "binary", data: msg1 });
      return;
    }
    const plaintext = await connection.noise.decrypt(data, EMPTY_AD);
    const frame = decodeMuxFrame(plaintext);
    this.clientFrames.push({
      connection: connection.index,
      type: frame.type,
      streamId: frame.streamId,
      qos: frame.qos,
      method:
        frame.json !== null && typeof frame.json.method === "string"
          ? frame.json.method
          : null,
    });
    connection.ledger.receive(plaintext);
    if (
      frame.streamId === SESSION_CONTROL_STREAM_ID &&
      frame.type !== MuxFrameType.RESUME
    ) {
      this.controlFrames.push({
        connection: connection.index,
        type: frame.type,
        seq: frame.seq,
      });
    }
    if (frame.type === MuxFrameType.RESUME) {
      const resume = parseResumeFrame(frame);
      if (resume === null) {
        throw new Error("the client sent a malformed RESUME");
      }
      this.resumes.push(resume);
      await this.replyToResume(connection, resume);
      return;
    }
    const message = connection.reassembler.accept(frame);
    if (frame.type === MuxFrameType.CREDENTIAL_UPDATE) {
      this.credentialFrames.push({
        connection: connection.index,
        seq: frame.seq,
        plaintext,
      });
    }
    if (frame.type === MuxFrameType.CREDENTIAL_UPDATE && message !== null) {
      this.credentialUpdates.push({
        connection: connection.index,
        seq: frame.seq,
        bearer: message.json?.bearer,
        plaintext,
      });
      for (const resolve of this.credentialUpdateWaiters) resolve();
    }
    if (message !== null) {
      await this.handleMessage(connection, message);
    }
  }

  private async replyToResume(
    connection: HostConnection,
    resume: ResumePayload,
  ): Promise<void> {
    switch (this.resumeReply) {
      case "silent":
        return;
      case "answer":
        await this.answerResume(connection, resume);
        return;
      case "overclaim":
        await this.sealAndDeliver(
          connection,
          encodeHostResume(resume, 1_000_000),
        );
        return;
      case "malformed":
        await this.sealAndDeliver(connection, malformedResumeFrame());
        return;
      case "fatal":
        await this.sendMux(connection, {
          type: MuxFrameType.FATAL,
          streamId: SESSION_CONTROL_STREAM_ID,
          qos: QosClass.INTERACTIVE,
          json: {
            details: {
              code: "RESUME_REFUSED",
              reason: "the host cannot resume this session",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          binary: null,
        });
        return;
    }
  }

  private async handleMessage(
    connection: HostConnection,
    message: ReassembledMessage,
  ): Promise<void> {
    const json = message.json ?? {};
    if (
      message.streamId === SESSION_CONTROL_STREAM_ID &&
      message.type === MuxFrameType.OPEN
    ) {
      this.opens += 1;
      this.openCapabilities.push(json.capabilities);
      this.openBearers.push(json.bearer);
      await this.sendMux(connection, {
        type: MuxFrameType.OPEN_ACK,
        streamId: SESSION_CONTROL_STREAM_ID,
        qos: QosClass.INTERACTIVE,
        json: {
          manifest: {
            rpc: { [STATUS_METHOD]: { major: 1, minor: 0 } },
            optionalRpc: {},
            stream:
              this.streamManifest ??
              buildStreamManifest(streamRegistry, SERVES_EVERY_INSTALLED_MAJOR),
          },
          capabilities: [
            ...(this.advertiseResume ? [SESSION_CAPABILITY_RESUME] : []),
            ...(this.advertiseCredentialUpdate
              ? [SESSION_CAPABILITY_CREDENTIAL_UPDATE]
              : []),
            ...(this.advertiseBodyCompression
              ? [SESSION_CAPABILITY_BODY_COMPRESSION]
              : []),
            ...(this.advertiseIdempotencyKey
              ? [UNARY_CAPABILITY_IDEMPOTENCY_KEY]
              : []),
            ...(this.advertiseTunnelStreams
              ? [SESSION_CAPABILITY_TUNNEL_STREAMS]
              : []),
          ],
        },
        binary: null,
      });
      return;
    }
    if (message.type === MuxFrameType.SUBSCRIBE) {
      const subscribeRecordIndex = this.clientFrames.findIndex(
        (frame) =>
          frame.connection === connection.index &&
          frame.streamId === message.streamId &&
          frame.type === MuxFrameType.SUBSCRIBE,
      );
      const subscribeRecord = this.clientFrames[subscribeRecordIndex];
      if (subscribeRecord !== undefined) {
        this.clientFrames[subscribeRecordIndex] = {
          ...subscribeRecord,
          method: typeof json.method === "string" ? json.method : null,
        };
      }
      connection.streamIds.push(message.streamId);
      this.subscribedStreams.push(message.streamId);
      this.subscribes.push({
        streamId: message.streamId,
        method: json.method,
        schemaVersion: json.schemaVersion,
        params: json.params,
      });
      for (const resolve of this.subscriptionWaiters) resolve();
      if (
        this.autoTick &&
        !(typeof json.method === "string" && streamMethodIsTunnel(json.method))
      ) {
        await this.tickOn(connection, 0);
      }
      return;
    }
    if (message.type === MuxFrameType.STREAM_FRAME) {
      this.clientStreamFrames.push(message.streamId);
      return;
    }
    if (message.type === MuxFrameType.REQUEST) {
      this.requestMethods.push(
        typeof json.method === "string" ? json.method : "",
      );
      this.requestStreamIds.push(message.streamId);
      const request: PendingRequest = {
        connection,
        streamId: message.streamId,
        requestId: typeof json.requestId === "string" ? json.requestId : "",
      };
      this.pendingRequests.push(request);
      if (!this.holdUnary) {
        await this.respondTo(request);
      }
    }
  }

  private async sendMux(
    connection: HostConnection,
    message: OutboundMessage,
  ): Promise<void> {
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
      const frame: EncodeMuxFrameInput = source.nextFrame();
      const plaintext = encodeMuxFrame(frame);
      connection.ledger.append(plaintext);
      await this.sealAndDeliver(connection, plaintext);
    }
  }

  async sendServerStreamFrame(
    streamId: number,
    json: Record<string, unknown>,
  ): Promise<void> {
    const connection = this.connections.at(-1);
    if (connection === undefined) throw new Error("no host connection");
    await this.sendMux(connection, {
      type: MuxFrameType.STREAM_FRAME,
      streamId,
      qos: QosClass.BULK,
      json,
      binary: null,
    });
  }

  async sendRawServerFrame(frame: EncodeMuxFrameInput): Promise<void> {
    const connection = this.connections.at(-1);
    if (connection === undefined) throw new Error("no host connection");
    await this.sealAndDeliver(connection, encodeMuxFrame(frame));
  }

  private async sealAndDeliver(
    connection: HostConnection,
    plaintext: Uint8Array,
  ): Promise<void> {
    if (connection.noise === null) {
      throw new Error("no established noise session");
    }
    const bytes = await connection.noise.encrypt(plaintext, EMPTY_AD);
    if (connection.dropOutbound || connection.socket.closed) {
      return;
    }
    if (this.holdOutbound) {
      this.held.push({ connection, bytes });
      return;
    }
    connection.socket.onmessage?.({ type: "binary", data: bytes });
  }
}

// ---- Session fixture ---------------------------------------------------------- //

interface EvidenceSpies {
  readonly evidence: RemoteSessionEvidence;
  readonly sessionEstablished: Mock<
    RemoteSessionEvidence["sessionEstablished"]
  >;
  readonly sessionLost: Mock<RemoteSessionEvidence["sessionLost"]>;
  readonly reportDialSuccess: Mock<RemoteSessionEvidence["reportDialSuccess"]>;
}

function buildEvidence(): EvidenceSpies {
  const sessionEstablished =
    vi.fn<RemoteSessionEvidence["sessionEstablished"]>();
  const sessionLost = vi.fn<RemoteSessionEvidence["sessionLost"]>();
  const reportDialSuccess = vi.fn<RemoteSessionEvidence["reportDialSuccess"]>();
  return {
    evidence: {
      sessionEstablished,
      sessionLost,
      reportDialSuccess,
      reportDialRefusal: vi.fn<RemoteSessionEvidence["reportDialRefusal"]>(),
      reportDialHostAbsent:
        vi.fn<RemoteSessionEvidence["reportDialHostAbsent"]>(),
      reportHostAbsenceEnded:
        vi.fn<RemoteSessionEvidence["reportHostAbsenceEnded"]>(),
      reportDialIndeterminate:
        vi.fn<RemoteSessionEvidence["reportDialIndeterminate"]>(),
      reportRestartIntent:
        vi.fn<RemoteSessionEvidence["reportRestartIntent"]>(),
      reportFinalStop: vi.fn<RemoteSessionEvidence["reportFinalStop"]>(),
    },
    sessionEstablished,
    sessionLost,
    reportDialSuccess,
  };
}

function hostAuth(): RemoteSessionAuth {
  return {
    missingOpenAuthCause: "missing-host-credential",
    readOpenAuth: () => ({
      bearer: "resume-bearer",
      authz: null,
      fingerprint: "resume-bearer",
    }),
    readCredentialUpdateBearer: () => "resume-bearer",
    currentFingerprint: () => "resume-bearer",
    revalidateForReconnect: null,
  };
}

interface FixtureConfig {
  readonly unaryResponseMs?: number;
  readonly advertiseResume: boolean;
  readonly advertiseCredentialUpdate: boolean;
  readonly advertiseBodyCompression: boolean;
  readonly auth: RemoteSessionAuth;
  readonly advertiseIdempotencyKey: boolean;
  readonly advertiseTunnelStreams?: boolean;
  readonly issueResumeKey: boolean;
  readonly autoTick: boolean;
  readonly livenessProbe: SessionLivenessProbe | null;
  readonly servedStreamMajors?: Readonly<Record<string, readonly number[]>>;
  readonly hostStreamManifest?: ConnectionManifest;
}

const LIVE: FixtureConfig = {
  advertiseResume: true,
  advertiseCredentialUpdate: false,
  advertiseBodyCompression: false,
  auth: hostAuth(),
  advertiseIdempotencyKey: false,
  advertiseTunnelStreams: false,
  issueResumeKey: false,
  autoTick: true,
  livenessProbe: null,
};

interface StatusEvent {
  readonly status: StreamConnectionStatus;
  readonly continuity: StreamContinuity;
}

const HELD: StatusEvent = { status: "reconnecting", continuity: "held" };
const CONTINUED: StatusEvent = { status: "open", continuity: "continued" };
const REBUILDING: StatusEvent = { status: "reconnecting", continuity: null };

type Session = RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>;

interface Fixture {
  readonly host: FakeHost;
  readonly session: Session;
  readonly spies: EvidenceSpies;
  /** `n` of every tick the subscription received, in delivery order. */
  readonly ticks: number[];
  readonly stream: IStreamSession;
  /** Every status transition the subscription saw once the session was ready. */
  readonly statuses: StatusEvent[];
  readonly readinessLost: Mock<() => void>;
  readonly recovered: Mock<() => void>;
  readonly publishedStreamVersions: ReadonlyMap<
    string,
    { major: number; minor: number }
  >;
}

const opened: Session[] = [];

const UNTIL_TURN_LIMIT = 2_500;

/**
 * Each turn lets the Noise work in flight finish and fires what is due at the
 * current fake time. The bound is a count of turns, never a duration.
 */
async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < UNTIL_TURN_LIMIT; turn += 1) {
    if (condition()) {
      return;
    }
    await settleNoise();
    await vi.advanceTimersByTimeAsync(0);
  }
  throw new Error("condition was not reached");
}

/** Lets the Noise work in flight finish, moves the fake clock, then lets the work the move started finish. */
async function step(ms: number): Promise<void> {
  await settleNoise();
  await vi.advanceTimersByTimeAsync(ms);
  await settleNoise();
}

/** Moves the fake clock in quarter-second steps until `condition` holds. */
async function advanceUntil(
  condition: () => boolean,
  maxMs: number,
): Promise<void> {
  for (let elapsed = 0; elapsed < maxMs; elapsed += 250) {
    if (condition()) {
      return;
    }
    await step(250);
  }
  if (!condition()) {
    throw new Error("condition was not reached in time");
  }
}

async function readyFixture(config: FixtureConfig): Promise<Fixture> {
  return openFixture(config, true);
}

/** The session started; with `awaitReady`, returned once it is ready and its first tick has arrived. */
async function openFixture(
  config: FixtureConfig,
  awaitReady: boolean,
): Promise<Fixture> {
  const host = new FakeHost();
  host.advertiseResume = config.advertiseResume;
  host.advertiseTunnelStreams = config.advertiseTunnelStreams ?? false;
  host.advertiseCredentialUpdate = config.advertiseCredentialUpdate;
  host.advertiseBodyCompression = config.advertiseBodyCompression;
  host.advertiseIdempotencyKey = config.advertiseIdempotencyKey;
  host.issueResumeKey = config.issueResumeKey;
  host.autoTick = config.autoTick;
  host.streamManifest = config.hostStreamManifest ?? null;
  const spies = buildEvidence();
  const grants = vi.fn<AttachGrantProvider>(() =>
    Promise.resolve({
      kind: "ok" as const,
      grant: { grant: "grant-jws", expiresInSeconds: 300 },
    }),
  );
  let nextRequestId = 0;
  const publishedStreamVersions = new Map<
    string,
    { major: number; minor: number }
  >();
  const session: Session = new RemoteSession({
    hostId: HOST_ID,
    showsNobodySignedIn: false,
    attachBaseUrl: ATTACH_URL,
    hostStaticPublicKey: host.publicKey,
    hostStaticPqPublicKey: null,
    grantProvider: grants,
    auth: config.auth,
    clock: null,
    rpcRegistry,
    streamRegistry,
    webSocketFactory: host.factory,
    requestId: () => `resume-req-${(nextRequestId += 1)}`,
    evidence: spies.evidence,
    onNegotiatedMethods: null,
    onNegotiatedStreamMethodVersions: (_hostId, versions) => {
      publishedStreamVersions.clear();
      for (const [method, version] of versions) {
        publishedStreamVersions.set(method, version);
      }
    },
    servedStreamMajors: config.servedStreamMajors ?? {},
    unaryResponseMs: config.unaryResponseMs ?? 30_000,
    clientIdentity: {
      kind: "desktop",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: "0.0.0-test",
    },
    livenessProbe: config.livenessProbe,
  });
  opened.push(session);
  const ticks: number[] = [];
  const statuses: StatusEvent[] = [];
  const stream = session.subscribe(STREAM_METHOD, { cursor: null });
  stream.onServerFrame((envelope) => {
    ticks.push(typeof envelope.n === "number" ? envelope.n : -1);
  });
  if (awaitReady) {
    await until(() => session.isReady());
    if (config.autoTick) {
      await until(() => ticks.length === 1);
    }
  }
  stream.onStatusChange((status, _reason, _retryCause, continuity) => {
    statuses.push({ status, continuity });
  });
  const readinessLost = vi.fn<() => void>();
  const recovered = vi.fn<() => void>();
  session.subscribeReadinessLost(readinessLost);
  session.subscribeAvailabilityRecovered(recovered);
  return {
    host,
    session,
    spies,
    stream,
    ticks,
    statuses,
    readinessLost,
    recovered,
    publishedStreamVersions,
  };
}

function callStatus(session: Session): Promise<unknown> {
  return callWithKey(session, null);
}

function callWithKey(
  session: Session,
  idempotencyKey: string | null,
): Promise<unknown> {
  return session.sendUnary(
    STATUS_METHOD,
    {},
    idempotencyKey,
    null,
    null,
    undefined,
    false,
    null,
  );
}

/**
 * A status call carrying `bytes` of padding. The registry does not project a
 * request whose version both sides share, so the padding goes on the wire and
 * chunks into 64 KiB frames; the fake host reads only the method.
 */
function callPadded(session: Session, bytes: number): Promise<unknown> {
  const padded = { padding: "x".repeat(bytes) };
  return session.sendUnary(
    STATUS_METHOD,
    padded,
    null,
    null,
    null,
    undefined,
    false,
    null,
  );
}

interface CallOutcome {
  settled: boolean;
  value: unknown;
  error: unknown;
}

function track(call: Promise<unknown>): CallOutcome {
  const outcome: CallOutcome = { settled: false, value: null, error: null };
  void call.then(
    (value) => {
      outcome.settled = true;
      outcome.value = value;
    },
    (error: unknown) => {
      outcome.settled = true;
      outcome.error = error;
    },
  );
  return outcome;
}

/** `n` for 0..last, the order a subscription that lost nothing would read. */
function range(last: number): number[] {
  return Array.from({ length: last + 1 }, (_, n) => n);
}

const LOST_CALLS = 100;

/**
 * Seals `count` calls the relay then loses, and returns once every one is on
 * the socket and the pacer's bucket is full again. Sealing is real async work
 * and the pacer's timer is fake, so the clock must be walked until the
 * outcome is seen: a single jump leaves a share of the calls queued unsealed,
 * and the gap is then not the size the test means.
 */
async function loseCalls(
  fixture: Fixture,
  count: number,
): Promise<CallOutcome[]> {
  const socket = fixture.host.live().socket;
  const before = socket.binarySends;
  fixture.host.live().dropInbound = true;
  const calls: CallOutcome[] = [];
  for (let index = 0; index < count; index += 1) {
    calls.push(track(callStatus(fixture.session)));
  }
  await advanceUntil(() => socket.binarySends - before >= count, 20_000);
  await step(1_000);
  return calls;
}

/**
 * Attaches the host and waits for the CLIENT's replay to stall on the pacer:
 * the RESUME and one burst of gap frames sealed on the socket. Fake time is
 * frozen, so nothing more can be sealed until it moves. The host's count
 * follows the client's and is only waited for, never read as proof.
 */
async function attachIntoReplay(fixture: Fixture): Promise<void> {
  const { host } = fixture;
  const socket = host.live().socket;
  const before = socket.binarySends;
  host.attach();
  await until(() => socket.binarySends - before >= 1 + CHUNK_PACE_BURST_FRAMES);
  expect(socket.binarySends - before).toBe(1 + CHUNK_PACE_BURST_FRAMES);
  await until(() => host.requestStreamIds.length === CHUNK_PACE_BURST_FRAMES);
}

describe("RemoteSession host-leg resume", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    countWebCrypto();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const session of opened.splice(0)) {
      session.close();
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("refuses loopback tunnel before SUBSCRIBE when the host omits tunnel.streams", async () => {
    const fixture = await readyFixture({
      ...LIVE,
      advertiseTunnelStreams: false,
    });
    const subscribedBefore = fixture.host.subscribedStreams.length;
    const denied = fixture.session.subscribe("loopbackTunnel.openForSession", {
      port: 3000,
      address: "localhost",
    });
    const transitions: Array<{
      status: StreamConnectionStatus;
      reason: unknown;
    }> = [];
    denied.onStatusChange((status, reason) =>
      transitions.push({ status, reason }),
    );
    expect(
      fixture.session.getMethodSupport("loopbackTunnel.openForSession"),
    ).toBe("unsupported");
    expect(
      fixture.session.getMethodSchemaVersion("loopbackTunnel.openForSession"),
    ).toBeNull();
    expect(
      fixture.publishedStreamVersions.has("loopbackTunnel.openForSession"),
    ).toBe(false);
    expect(fixture.host.subscribedStreams).toHaveLength(subscribedBefore);
    expect(transitions).toContainEqual(
      expect.objectContaining({
        status: "closed",
        reason: expect.objectContaining({
          kind: "fatalError",
          details: expect.objectContaining({ code: "INCOMPATIBLE" }),
        }),
      }),
    );
  });

  it("negotiates loopbackTunnel.openForSession with tunnel.streams and sends its SUBSCRIBE at BULK QoS", async () => {
    const fixture = await readyFixture({
      ...LIVE,
      advertiseTunnelStreams: true,
    });
    const subscribedBefore = fixture.host.subscribedStreams.length;
    fixture.session.subscribe("loopbackTunnel.openForSession", {
      port: 3000,
      address: "127.0.0.1",
    });
    await until(
      () => fixture.host.subscribedStreams.length === subscribedBefore + 1,
    );
    expect(
      fixture.session.getMethodSupport("loopbackTunnel.openForSession"),
    ).toBe("supported");
    expect(
      fixture.session.getMethodSchemaVersion("loopbackTunnel.openForSession"),
    ).toEqual({ major: 1, minor: 0 });
    expect(
      fixture.publishedStreamVersions.get("loopbackTunnel.openForSession"),
    ).toEqual({ major: 1, minor: 0 });
    const subscribe = fixture.host.clientFrames.findLast(
      (frame) =>
        frame.type === MuxFrameType.SUBSCRIBE &&
        frame.method === "loopbackTunnel.openForSession",
    );
    expect(subscribe?.qos).toBe(QosClass.BULK);
  });

  it.each([
    {
      method: "loopbackTunnel.openForSession",
      open: (session: Fixture["session"]) =>
        session.subscribe("loopbackTunnel.openForSession", {
          port: 3000,
          address: "127.0.0.1",
        }),
    },
    {
      method: "pageEgress.openForSession",
      open: (session: Fixture["session"]) =>
        session.subscribe("pageEgress.openForSession", {
          host: "example.com",
          port: 443,
        }),
    },
  ])(
    "sends $method frames at BULK QoS and refuses chunked server frames on it",
    async ({ open }) => {
      const fixture = await readyFixture({
        ...LIVE,
        advertiseTunnelStreams: true,
      });
      const subscribedBefore = fixture.host.subscribedStreams.length;
      const stream = open(fixture.session);
      const transitions: Array<{
        status: StreamConnectionStatus;
        reason: unknown;
      }> = [];
      const receivedKinds: string[] = [];
      stream.onStatusChange((status, reason) =>
        transitions.push({ status, reason }),
      );
      stream.onServerFrame((envelope) => {
        if (typeof envelope.kind === "string")
          receivedKinds.push(envelope.kind);
      });
      await until(
        () => fixture.host.subscribedStreams.length === subscribedBefore + 1,
      );
      const streamId = fixture.host.subscribedStreams.at(-1);
      if (streamId === undefined)
        throw new Error("expected subscribed streamId");

      await fixture.host.sendServerStreamFrame(streamId, {
        kind: "accept",
        hasBinaryPayload: false,
      });
      await until(() => receivedKinds.includes("accept"));

      stream.sendClientFrame(
        { kind: "data", hasBinaryPayload: true },
        new Uint8Array([9]),
      );
      await until(() =>
        fixture.host.clientFrames.some(
          (frame) =>
            frame.type === MuxFrameType.STREAM_FRAME &&
            frame.streamId === streamId,
        ),
      );
      const clientData = fixture.host.clientFrames.findLast(
        (frame) =>
          frame.type === MuxFrameType.STREAM_FRAME &&
          frame.streamId === streamId,
      );
      expect(clientData?.qos).toBe(QosClass.BULK);

      await fixture.host.sendRawServerFrame({
        type: MuxFrameType.STREAM_FRAME,
        streamId,
        seq: 1,
        qos: QosClass.BULK,
        chunked: true,
        chunkFirst: true,
        chunkLast: false,
        compressed: false,
        json: null,
        binary: new Uint8Array([1, 2, 3]),
      });
      await until(() => transitions.some((entry) => entry.status === "closed"));
      expect(transitions).toContainEqual(
        expect.objectContaining({
          status: "closed",
          reason: expect.objectContaining({
            kind: "fatalError",
            details: expect.objectContaining({
              code: "STREAM_FRAME_NOT_ALLOWED",
            }),
          }),
        }),
      );
    },
  );

  describe("resume on host_attached", () => {
    it("host_detached then host_attached resolves an in-flight unary and keeps a subscription's frame order, on the same socket and Noise session", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      expect(host.openCapabilities[0]).toContain(SESSION_CAPABILITY_RESUME);
      host.holdUnary = true;
      const call = track(callStatus(session));
      await until(() => host.pendingRequests.length === 1);
      const readiness: boolean[] = [];

      host.detach();
      readiness.push(session.isReady());
      await host.tick(1);
      const [request] = host.pendingRequests;
      if (request === undefined) {
        throw new Error("the unary never reached the host");
      }
      await host.respondTo(request);
      await step(1_000);
      readiness.push(session.isReady());

      host.attach();
      await until(() => host.resumes.length === 1);
      readiness.push(session.isReady());
      await until(() => call.settled && fixture.ticks.length === 2);
      await host.tick(2);
      await until(() => fixture.ticks.length === 3);
      readiness.push(session.isReady());

      expect(call.value).toEqual({ ready: true });
      expect(fixture.ticks).toEqual(range(2));
      expect(readiness).toEqual([true, true, true, true]);
      expect(fixture.readinessLost).not.toHaveBeenCalled();
      expect(host.connections).toHaveLength(1);
      expect(host.handshakes).toBe(1);
      expect(host.opens).toBe(1);
      expect(host.subscribedStreams).toHaveLength(1);
      expect(fixture.statuses).toEqual([]);
    });

    it("host_attached alone does the same", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.holdUnary = true;
      const call = track(callStatus(session));
      await until(() => host.pendingRequests.length === 1);

      // The detach was missed: the host leg dropped and came back unannounced.
      host.loseLeg();
      await host.tick(1);
      const [request] = host.pendingRequests;
      if (request === undefined) {
        throw new Error("the unary never reached the host");
      }
      await host.respondTo(request);
      host.attach();
      await until(() => call.settled && fixture.ticks.length === 2);
      await host.tick(2);
      await until(() => fixture.ticks.length === 3);

      expect(call.value).toEqual({ ready: true });
      expect(fixture.ticks).toEqual(range(2));
      expect(session.isReady()).toBe(true);
      expect(fixture.readinessLost).not.toHaveBeenCalled();
      expect(host.connections).toHaveLength(1);
      expect(host.handshakes).toBe(1);
      expect(host.opens).toBe(1);
      expect(host.subscribedStreams).toHaveLength(1);
      expect(fixture.statuses).toEqual([]);
    });
  });

  describe("inbound counting across the exchange", () => {
    it("dispatches a frame still decrypting at host_attached once, and counts it in the RESUME", async () => {
      const fixture = await readyFixture(LIVE);
      const { host } = fixture;
      const connection = host.live();
      // A burst, so the inbound decrypt chain is still working when the
      // control frame lands in the same tick.
      host.holdOutbound = true;
      for (let n = 1; n <= 20; n += 1) {
        await host.tick(n);
      }
      host.holdOutbound = false;

      host.releaseHeldThen("host_attached");
      await until(() => host.resumes.length === 1);
      await until(() => fixture.ticks.length === 21);
      await host.settle();

      expect(host.resumes[0]?.received).toBe(connection.ledger.sent);
      expect(fixture.ticks).toEqual(range(20));
      expect(host.connections).toHaveLength(1);
    });

    it("discards frames arriving between host_attached and the host's RESUME without counting them, so a resend is delivered once", async () => {
      const fixture = await readyFixture(LIVE);
      const { host } = fixture;
      const connection = host.live();
      host.resumeReply = "silent";

      host.control("host_attached");
      await until(() => host.resumes.length === 1);
      await host.tick(5);
      await host.settle();
      expect(fixture.ticks).toEqual([0]);

      host.resumeReply = "answer";
      const firstResume = host.resumes[0];
      if (firstResume === undefined) {
        throw new Error("no RESUME reached the host");
      }
      await host.answerResume(connection, firstResume);
      await until(() => fixture.ticks.length === 2);

      // A second exchange states the count the client now holds. A frame
      // counted when it was discarded would be one too many.
      host.control("host_attached");
      await until(() => host.resumes.length === 2);
      await host.settle();

      expect(fixture.ticks).toEqual([0, 5]);
      expect(host.resumes[1]?.received).toBe(connection.ledger.sent);
      expect(host.connections).toHaveLength(1);
      expect(fixture.session.isReady()).toBe(true);
    });
  });

  it("forwards a RemoteSessionAuth sign-in verdict to its real LogicalStream", async () => {
    const signInVerdict = { signIn: "sign-in-key" } as const;
    const auth: RemoteSessionAuth = {
      ...hostAuth(),
      revalidateForReconnect: () => Promise.resolve(signInVerdict),
    };
    const fixture = await readyFixture({ ...LIVE, auth });
    let closeReason: StreamCloseReason | null = null;
    fixture.stream.onStatusChange((status, reason) => {
      if (status === "closed") closeReason = reason;
    });

    await fixture.host.sendSessionFatal("UNAUTHORIZED");
    await until(() => closeReason !== null);

    expect(closeReason).toMatchObject({
      kind: "fatalError",
      details: { code: "UNAUTHORIZED" },
      signInVerdict,
    });
  });

  describe("mask, down and hold", () => {
    it("holds streams at mask expiry, announcing nothing inside the mask, and a host_attached within the hold continues them on the resumed edge", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session, spies } = fixture;
      const [firstSession] = spies.sessionEstablished.mock.calls;
      const [firstAttempt] = spies.reportDialSuccess.mock.calls;

      host.detach();
      await host.tick(1);
      const negotiated = fixture.stream.getNegotiatedSchemaVersion();
      expect(negotiated).not.toBeNull();
      await step(RESUME_MASK_MS - 1);
      expect(session.isReady()).toBe(true);
      expect(spies.sessionLost).not.toHaveBeenCalled();
      // Inside the mask nothing is announced, to the strip or to a stream.
      expect(fixture.statuses).toEqual([]);

      await step(1);
      expect(session.isReady()).toBe(false);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);
      expect(spies.sessionLost.mock.calls[0]?.[1]).toBe(firstSession?.[1]);
      expect(fixture.readinessLost).toHaveBeenCalledTimes(1);
      expect(fixture.statuses).toEqual([HELD]);
      expect(fixture.stream.getNegotiatedSchemaVersion()).toEqual(negotiated);

      const heldSocket = host.live().socket;
      const heldDialCount = host.connections.length;
      const heldStatuses = [...fixture.statuses];
      session.redialIfWaiting("user-retry");
      expect(heldSocket.closed).toBe(false);
      expect(host.connections).toHaveLength(heldDialCount);
      expect(fixture.statuses).toEqual(heldStatuses);

      await step(15_000);
      host.attach();
      await until(() => session.isReady());
      await until(() => fixture.ticks.length === 2);
      await host.tick(2);
      await until(() => fixture.ticks.length === 3);

      expect(fixture.ticks).toEqual(range(2));
      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      expect(fixture.stream.getNegotiatedSchemaVersion()).toEqual(negotiated);
      expect(spies.sessionEstablished).toHaveBeenCalledTimes(2);
      expect(spies.sessionEstablished.mock.calls[1]?.[1]).not.toBe(
        firstSession?.[1],
      );
      expect(spies.reportDialSuccess).toHaveBeenCalledTimes(2);
      expect(spies.reportDialSuccess.mock.calls[1]?.[1]).not.toBe(
        firstAttempt?.[1],
      );
      expect(fixture.recovered).toHaveBeenCalledTimes(1);
      expect(host.connections).toHaveLength(1);
      expect(host.handshakes).toBe(1);
      expect(host.subscribedStreams).toHaveLength(1);
    });

    it("answers isHostAttached false inside the mask while isReady holds, and reports the host back on a resume inside it with no availability edge", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const attached = vi.fn<() => void>();
      session.subscribeHostAttached(attached);
      expect(session.isHostAttached()).toBe(true);

      host.detach();
      await step(1_000);
      expect(session.isReady()).toBe(true);
      expect(session.isHostAttached()).toBe(false);
      expect(attached).not.toHaveBeenCalled();

      host.attach();
      await until(() => session.isHostAttached());
      expect(attached).toHaveBeenCalledTimes(1);
      expect(fixture.recovered).not.toHaveBeenCalled();
      expect(fixture.readinessLost).not.toHaveBeenCalled();
    });

    it("keeps a pending stream reopen through a hold on the same connection", async () => {
      const { host, session, stream } = await readyFixture(LIVE);
      const log = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      stream.onServerFrame(() => {
        throw new Error("bad tick");
      });
      await host.tick(1);
      await until(() => log.mock.calls.length === 1);
      expect(session.streamReopenStateForTests().timers).toBe(1);
      const received = vi.fn();
      stream.onServerFrame(received);
      host.detach();
      await step(RESUME_MASK_MS);
      expect(session.isReady()).toBe(false);
      host.attach();
      await until(() => session.isHostAttached());
      await until(() => host.subscribedStreams.length === 2);
      await host.sendServerStreamFrame(host.subscribedStreams[1], {
        kind: "tick",
        n: 2,
        hasBinaryPayload: false,
      });
      await until(() => received.mock.calls.length === 1);
      expect(session.streamReopenStateForTests().attempts).toBe(0);
      expect(host.handshakes).toBe(1);
      expect(new Set(host.subscribedStreams).size).toBe(2);
    });

    it("reports the host back once on a resume from down, with the availability edge", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const attached = vi.fn<() => void>();
      session.subscribeHostAttached(attached);

      host.detach();
      await step(RESUME_MASK_MS);
      expect(session.isReady()).toBe(false);
      expect(session.isHostAttached()).toBe(false);

      host.attach();
      await until(() => session.isHostAttached());
      expect(attached).toHaveBeenCalledTimes(1);
      expect(fixture.recovered).toHaveBeenCalledTimes(1);
    });

    it("fires host-attached once at the first ready boundary, right after the availability edge", async () => {
      const fixture = await openFixture(LIVE, false);
      const { session } = fixture;
      expect(session.isHostAttached()).toBe(false);
      const recoveredAtEdge: number[] = [];
      session.subscribeHostAttached(() => {
        recoveredAtEdge.push(fixture.recovered.mock.calls.length);
      });

      await until(() => session.isReady());
      expect(session.isHostAttached()).toBe(true);
      expect(recoveredAtEdge).toEqual([1]);
      expect(fixture.recovered).toHaveBeenCalledTimes(1);
    });

    it("fires host-attached once at the ready boundary of a rebuild, right after the availability edge", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const recoveredAtEdge: number[] = [];
      session.subscribeHostAttached(() => {
        recoveredAtEdge.push(fixture.recovered.mock.calls.length);
      });

      // Past the hold the host has discarded its side: the way back is a
      // rebuild, a fresh connection that reaches its own ready boundary.
      host.detach();
      await step(RESUME_HOLD_MS);
      expect(session.isReady()).toBe(false);
      host.attach();
      await advanceUntil(() => host.connections.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);

      expect(host.resumes).toEqual([]);
      expect(session.isHostAttached()).toBe(true);
      expect(recoveredAtEdge).toEqual([1]);
      expect(fixture.recovered).toHaveBeenCalledTimes(1);
    });

    it("turns streams reconnecting exactly when the hold passes, with no host_attached, and a later host_attached rebuilds without a RESUME", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;

      host.detach();
      await step(RESUME_HOLD_MS - 1);
      expect(fixture.statuses).toEqual([HELD]);

      await step(1);
      expect(fixture.statuses).toEqual([HELD, REBUILDING]);
      expect(fixture.stream.getNegotiatedSchemaVersion()).toBeNull();
      expect(session.isReady()).toBe(false);
      expect(host.connections).toHaveLength(1);

      host.attach();
      await advanceUntil(() => host.connections.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);

      expect(host.handshakes).toBe(2);
      expect(host.opens).toBe(2);
      await until(() => host.subscribedStreams.length === 2);
      await host.settle();
      expect(host.subscribedStreams).toHaveLength(2);
      expect(host.resumes).toEqual([]);
      expect(host.connections[0]?.socket.closed).toBe(true);
    });

    it("still resumes when host_attached lands one millisecond inside the hold", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;

      host.detach();
      await step(RESUME_HOLD_MS - 1);
      expect(fixture.statuses).toEqual([HELD]);
      host.attach();
      await until(() => session.isReady());

      expect(host.resumes).toHaveLength(1);
      expect(host.connections).toHaveLength(1);
      expect(host.handshakes).toBe(1);
      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
    });

    it("leaves a held detached leg alone while the resume exchange is in flight", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.resumeReply = "silent";

      host.detach();
      await step(1_000);
      host.attach();
      await until(() => host.resumes.length === 1);
      const socket = host.live().socket;
      const resumeCount = host.resumes.length;
      const statuses = [...fixture.statuses];
      const connectionCount = host.connections.length;

      session.redialIfWaiting("user-retry");

      expect(socket.closed).toBe(false);
      expect(host.connections).toHaveLength(connectionCount);
      expect(host.resumes).toHaveLength(resumeCount);
      expect(fixture.statuses).toEqual(statuses);
      expect(session.isReady()).toBe(true);

      session.close();
    });

    it("delivers a client frame sent while a stream is held exactly once, after the gap, on resume", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const connection = host.live();

      // A client frame the relay lost, so the gap is not empty.
      connection.dropInbound = true;
      const lost = track(callStatus(session));
      await step(100);
      host.control("host_detached");
      await step(RESUME_MASK_MS);
      expect(fixture.statuses).toEqual([HELD]);
      const sentWhileHeld = connection.socket.binarySends;
      fixture.stream.sendClientFrame(
        { kind: "noop", hasBinaryPayload: false },
        null,
      );
      await step(1_000);
      expect(connection.socket.binarySends).toBe(sentWhileHeld);
      expect(host.clientStreamFrames).toEqual([]);

      const resumed = host.clientFrames.length;
      connection.dropInbound = false;
      connection.dropOutbound = false;
      host.control("host_attached");
      await until(() => host.clientStreamFrames.length === 1);
      await until(() => lost.settled);
      await host.settle();

      expect(host.clientStreamFrames).toHaveLength(1);
      expect(
        host.clientFrames.slice(resumed).map((frame) => frame.type),
      ).toEqual([
        MuxFrameType.RESUME,
        MuxFrameType.REQUEST,
        MuxFrameType.STREAM_FRAME,
      ]);
      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
    });

    it("discards a client frame sent while a stream is held when the resume is refused and the session rebuilds", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.resumeReply = "fatal";

      host.detach();
      await step(RESUME_MASK_MS);
      expect(fixture.statuses).toEqual([HELD]);
      fixture.stream.sendClientFrame(
        { kind: "noop", hasBinaryPayload: false },
        null,
      );

      host.attach();
      await advanceUntil(() => host.connections.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);
      await until(() => fixture.statuses.length >= 3);
      await host.settle();

      expect(fixture.statuses).toEqual([
        HELD,
        REBUILDING,
        { status: "open", continuity: null },
      ]);
      await until(() => host.subscribedStreams.length === 2);
      await host.settle();
      expect(host.subscribedStreams).toHaveLength(2);
      expect(host.clientStreamFrames).toEqual([]);
    });

    it.each([
      { label: "accepted resume", refuse: false },
      { label: "refused resume and rebuild", refuse: true },
    ])("delivers a delayed first frame before $label", async ({ refuse }) => {
      const fixture = await openFixture({ ...LIVE, autoTick: false }, false);
      const { host, session, ticks, statuses } = fixture;
      await until(
        () => session.isReady() && host.subscribedStreams.length === 1,
      );
      if (refuse) host.resumeReply = "fatal";

      host.holdOutbound = true;
      await host.tick(0);
      expect(ticks).toEqual([]);

      host.detach();
      await step(RESUME_MASK_MS);
      expect(statuses).toEqual([HELD]);
      expect(session.isHostAttached()).toBe(false);

      host.holdOutbound = false;
      host.releaseHeld();
      await until(() => ticks.length === 1);

      expect(ticks).toEqual([0]);
      expect(statuses).toEqual([HELD, { status: "open", continuity: null }]);
      expect(session.isHostAttached()).toBe(false);

      host.attach();
      if (refuse) {
        await advanceUntil(() => host.connections.length === 2, 10_000);
        await advanceUntil(() => session.isReady(), 10_000);
        await until(() => host.subscribedStreams.length === 2);
        expect(statuses).toEqual([
          HELD,
          { status: "open", continuity: null },
          REBUILDING,
        ]);
        expect(session.isHostAttached()).toBe(true);
        await host.tick(1);
        await until(() => ticks.length === 2);
        expect(ticks).toEqual([0, 1]);
        expect(statuses).toEqual([
          HELD,
          { status: "open", continuity: null },
          REBUILDING,
          { status: "open", continuity: null },
        ]);
      } else {
        await until(() => session.isHostAttached());
        expect(session.isHostAttached()).toBe(true);
        expect(statuses).toEqual([HELD, { status: "open", continuity: null }]);
      }
    });

    it("keeps a stream whose subscribe was never answered reconnecting through the resumed edge until its first frame", async () => {
      const fixture = await readyFixture({ ...LIVE, autoTick: false });
      const { host, session } = fixture;
      await until(() => host.subscribedStreams.length === 1);

      host.detach();
      await step(RESUME_MASK_MS);
      expect(fixture.statuses).toEqual([HELD]);

      host.attach();
      await until(() => session.isReady());
      await host.settle();
      expect(fixture.statuses).toEqual([HELD]);

      await host.tick(0);
      await until(() => fixture.ticks.length === 1);
      expect(fixture.statuses).toEqual([
        HELD,
        { status: "open", continuity: null },
      ]);
      expect(host.subscribedStreams).toHaveLength(1);
    });

    it("never retracts later than the mask for a host that does not return, and never re-announces", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session, spies } = fixture;

      host.detach();
      await step(RESUME_MASK_MS - 1);
      expect(spies.sessionLost).not.toHaveBeenCalled();
      await step(1);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);

      await step(RESUME_HOLD_MS);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);
      expect(spies.sessionEstablished).toHaveBeenCalledTimes(1);
      expect(session.isReady()).toBe(false);
    });

    it("starts the parkedRefusal cadence at mask expiry (5 s) and reaches 3 refusals in 35 s while keeping the socket parked", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session, spies } = fixture;

      host.detach();
      await step(RESUME_MASK_MS - 1);
      expect(spies.evidence.reportDialHostAbsent).not.toHaveBeenCalled();

      await step(1);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(1);
      const [hostId1, attempt1, parkId1] = vi.mocked(
        spies.evidence.reportDialHostAbsent,
      ).mock.calls[0]!;
      expect(hostId1).toBe("host-resume");
      expect(attempt1).toMatch(/-no-host-1$/);

      await step(NOISE_HANDSHAKE_TIMEOUT_MS);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(2);
      expect(
        vi.mocked(spies.evidence.reportDialHostAbsent).mock.calls[1]![1],
      ).toMatch(/-no-host-2$/);
      expect(
        vi.mocked(spies.evidence.reportDialHostAbsent).mock.calls[1]![2],
      ).toBe(parkId1);

      await step(NOISE_HANDSHAKE_TIMEOUT_MS);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(3);
      expect(
        vi.mocked(spies.evidence.reportDialHostAbsent).mock.calls[2]![1],
      ).toMatch(/-no-host-3$/);
      // Socket stays parked on the same connection for fast resume.
      expect(host.connections).toHaveLength(1);
      expect(session.isReady()).toBe(false);
    });

    it("stops the parkedRefusal cadence and ends the park when host_attached resumes within RESUME_HOLD_MS", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session, spies } = fixture;

      host.detach();
      await step(RESUME_MASK_MS);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(1);
      const parkId = vi.mocked(spies.evidence.reportDialHostAbsent).mock
        .calls[0]![2];

      await step(NOISE_HANDSHAKE_TIMEOUT_MS);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(2);

      // Host returns within RESUME_HOLD_MS and resumes on the parked socket.
      host.attach();
      await until(() => session.isReady());
      expect(spies.evidence.reportHostAbsenceEnded).toHaveBeenCalledTimes(1);
      expect(spies.evidence.reportHostAbsenceEnded).toHaveBeenCalledWith(
        "host-resume",
        parkId,
        "remote-relay",
      );
      expect(host.connections).toHaveLength(1);

      await step(NOISE_HANDSHAKE_TIMEOUT_MS * 2);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(2);
    });

    it("resumes the parkedRefusal cadence if a second host_detached cancels a resume exchange begun from down", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session, spies } = fixture;

      host.detach();
      await step(RESUME_MASK_MS);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(1);

      host.resumeReply = "silent";
      await step(5_000);
      host.attach();
      await until(() => host.resumes.length === 1);

      // Second detach cancels the resume exchange while already down.
      host.control("host_detached");
      expect(session.isReady()).toBe(false);

      await step(NOISE_HANDSHAKE_TIMEOUT_MS);
      expect(spies.evidence.reportDialHostAbsent).toHaveBeenCalledTimes(2);
      expect(host.connections).toHaveLength(1);
    });
  });

  describe("calls", () => {
    it("rejects a call queued during the mask pre-send retryable, and a sealed call as it always was, when the resume fails", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.holdUnary = true;
      const sealed = track(callStatus(session));
      await until(() => host.pendingRequests.length === 1);

      host.detach();
      const queued = track(callStatus(session));
      await step(1_000);
      host.resumeReply = "silent";
      host.attach();
      await until(() => host.resumes.length === 1);
      await step(RESUME_ACK_MS);

      expect(queued.settled).toBe(true);
      expect(queued.error).toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(queued.error)).toBe(false);
      expect(sealed.settled).toBe(true);
      expect(sealed.error).toBeInstanceOf(HostTransportFailureError);
      expect(sealed.error).not.toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(sealed.error)).toBe(true);
      // The queued call was never sealed, so the host never read it.
      expect(host.requestMethods).toEqual([STATUS_METHOD]);
    });
  });

  describe("calls that never left", () => {
    const UNARY_RESPONSE_MS = 30_000;

    /** Waits until the resumed edge has reached the subscription. */
    async function untilContinued(fixture: Fixture): Promise<void> {
      const { statuses } = fixture;
      await until(
        () => statuses[statuses.length - 1]?.continuity === "continued",
      );
      await fixture.host.settle();
    }

    function closesFor(host: FakeHost, streamId: number): number {
      return host.clientFrames.filter(
        (frame) =>
          frame.type === MuxFrameType.CLOSE && frame.streamId === streamId,
      ).length;
    }

    it.each([
      { name: "an unkeyed", key: null, advertiseIdempotencyKey: false },
      { name: "a keyed", key: "idem-1", advertiseIdempotencyKey: true },
    ])(
      "rejects $name call queued in the mask pre-send at its budget, holds the session, and the host never reads it",
      async ({ key, advertiseIdempotencyKey }) => {
        const fixture = await readyFixture({
          ...LIVE,
          advertiseIdempotencyKey,
        });
        const { host, session, statuses } = fixture;

        host.detach();
        const call = track(callWithKey(session, key));
        await step(0);
        await step(UNARY_RESPONSE_MS - 1);
        expect(call.settled).toBe(false);
        await step(1);
        await until(() => call.settled);

        expect(call.error).toBeInstanceOf(RetryableTransportError);
        expect(call.error).toMatchObject({
          message: `Remote unary '${STATUS_METHOD}' timed out before it was sent`,
          replaySafetyFromKey: false,
        });
        expect(mayHaveReachedHost(call.error)).toBe(false);
        // Still held on the same connection: nothing rebuilt.
        expect(host.connections).toHaveLength(1);
        expect(statuses[statuses.length - 1]).toEqual(HELD);

        host.attach();
        await until(() => host.resumes.length === 1);
        await untilContinued(fixture);

        expect(host.handshakes).toBe(1);
        expect(host.requestMethods).toEqual([]);
        expect(
          host.clientFrames.filter(
            (frame) => frame.type === MuxFrameType.CLOSE,
          ),
        ).toEqual([]);
      },
    );

    it.each(["signal abort", "dispatch authority change"])(
      "drops a unary queued in the relay mask on %s",
      async (when) => {
        const fixture = await readyFixture(LIVE);
        const { host, session } = fixture;
        const controller = new AbortController();
        let authorized = true;
        guardHostDispatch(controller.signal, () => authorized);
        host.detach();
        const queued = track(
          session.sendUnary(
            STATUS_METHOD,
            {},
            null,
            controller.signal,
            null,
            undefined,
            false,
            null,
          ),
        );
        await step(0);
        expect(queued.settled).toBe(false);
        if (when === "signal abort") controller.abort();
        else authorized = false;

        host.attach();
        await until(() => host.resumes.length === 1);
        const fresh = track(callStatus(session));
        await until(() => queued.settled && fresh.settled);

        expect(queued.error).toBeInstanceOf(HostRequestAbortedError);
        expect(mayHaveReachedHost(queued.error)).toBe(false);
        expect(fresh.value).toEqual({ ready: true });
        expect(host.requestMethods).toEqual([STATUS_METHOD]);
      },
    );

    function callOn(session: Session, signal: AbortSignal): Promise<unknown> {
      return session.sendUnary(
        STATUS_METHOD,
        {},
        null,
        signal,
        null,
        undefined,
        false,
        null,
      );
    }

    it("redelivers a call already handed over after its dispatch check has been withdrawn, and refuses one still queued", async () => {
      const { host, session } = await readyFixture(LIVE);
      const { signal } = new AbortController();
      let authorized = true;
      guardHostDispatch(signal, () => authorized);

      const socket = host.live().socket;
      const sent = socket.waitForBinarySendAfter(socket.binarySends);
      host.live().dropInbound = true;
      const handedOver = track(callOn(session, signal));
      await sent;
      await host.settle();

      host.detach();
      const queued = track(callOn(session, signal));
      await step(0);
      expect(queued.settled).toBe(false);
      expect(handedOver.settled).toBe(false);
      expect(host.requestMethods).toEqual([]);
      authorized = false;

      host.attach();
      await until(() => host.resumes.length === 1);
      await until(() => handedOver.settled && queued.settled);

      expect(handedOver.error).toBeNull();
      expect(handedOver.value).toEqual({ ready: true });
      expect(queued.error).toBeInstanceOf(HostRequestAbortedError);
      expect(mayHaveReachedHost(queued.error)).toBe(false);
      expect(host.requestMethods).toEqual([STATUS_METHOD]);
      expect(host.handshakes).toBe(1);
      expect(host.connections).toHaveLength(1);
    });

    it("keeps a sealed call's budget expiry ambiguous inside the hold, and its CLOSE reaches the host after the resume", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.holdUnary = true;
      const sealed = track(callStatus(session));
      await until(() => host.pendingRequests.length === 1);
      const sealedStream = host.requestStreamIds[0] ?? -1;

      host.detach();
      await step(UNARY_RESPONSE_MS);
      await until(() => sealed.settled);

      expect(sealed.error).toBeInstanceOf(HostTransportFailureError);
      expect(sealed.error).not.toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(sealed.error)).toBe(true);
      expect(host.connections).toHaveLength(1);

      host.attach();
      await until(() => host.resumes.length === 1);
      await untilContinued(fixture);
      await until(() => closesFor(host, sealedStream) > 0);

      expect(closesFor(host, sealedStream)).toBe(1);
    });

    it("sends no liveness probe and rebuilds nothing when that budget expires inside the hold", async () => {
      const fixture = await readyFixture({
        ...LIVE,
        livenessProbe: { method: STATUS_METHOD, params: {} },
      });
      const { host, session } = fixture;

      host.detach();
      const call = track(callStatus(session));
      await step(UNARY_RESPONSE_MS);
      await until(() => call.settled);
      // Past the verdict a probe would have asked for.
      await step(SESSION_LIVENESS_PROBE_TIMEOUT_MS + 1_000);
      expect(host.connections).toHaveLength(1);

      host.attach();
      await until(() => host.resumes.length === 1);
      await untilContinued(fixture);

      // A probe would have queued behind the hold and gone out with the resume.
      expect(host.requestMethods).toEqual([]);
      expect(host.connections).toHaveLength(1);
    });

    it("sends no liveness probe when that budget expires inside a resume exchange, where the host is ready but its RESUME is still out", async () => {
      const fixture = await readyFixture({
        ...LIVE,
        livenessProbe: { method: STATUS_METHOD, params: {} },
      });
      const { host, session } = fixture;
      // The window of in-channel silence a probe needs has passed.
      await step(SESSION_SILENCE_TIMEOUT_MS + 1_000);
      host.holdOutbound = true;
      host.attach();
      await until(() => host.resumes.length === 1);

      const budgetMs = 2_000;
      const call = track(
        session.sendUnary(
          STATUS_METHOD,
          {},
          null,
          null,
          null,
          budgetMs,
          false,
          null,
        ),
      );
      await step(budgetMs);
      await until(() => call.settled);
      expect(call.error).toBeInstanceOf(RetryableTransportError);

      // A call made now queues behind the exchange, and its answer says the
      // exchange is over and the queue has drained.
      const marker = track(callStatus(session));
      host.holdOutbound = false;
      host.releaseHeld();
      await until(() => marker.settled);

      // A probe would have queued ahead of the marker and gone out with it.
      expect(marker.value).toEqual({ ready: true });
      expect(host.requestMethods).toEqual([STATUS_METHOD]);
      expect(host.connections).toHaveLength(1);
    });

    it("tells a sealed and a never-sealed call apart when the session closes", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.holdUnary = true;
      const sealed = track(callStatus(session));
      await until(() => host.pendingRequests.length === 1);
      host.detach();
      const queued = track(callStatus(session));
      await step(0);

      session.close();
      await until(() => sealed.settled && queued.settled);

      for (const outcome of [sealed, queued]) {
        expect(outcome.error).toMatchObject({
          message: "Remote session closed",
        });
        expect(outcome.error).not.toBeInstanceOf(RetryableTransportError);
      }
      expect(mayHaveReachedHost(sealed.error)).toBe(true);
      expect(mayHaveReachedHost(queued.error)).toBe(false);
    });

    /** Holds the next seal open until `release`, through the real cipher. */
    function holdNextSeal(): { reached: () => boolean; release: () => void } {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const encryptSpy = vi
        .spyOn(NoiseChannel.prototype, "encrypt")
        .mockImplementationOnce(async function (
          this: NoiseChannel,
          frame: Uint8Array,
        ) {
          await gate;
          return this.encrypt(frame);
        });
      return {
        reached: () => encryptSpy.mock.calls.length === 1,
        release: () => release(),
      };
    }

    /**
     * Holds the next seal, so the scheduler (one write at a time) has pulled
     * and is still sealing the first call's frame while the rest of the calls
     * wait in its queue unsealed. Resolves the held seal on the returned
     * `release`, which the caller reaches only after its assertions.
     */
    async function strandBehindSeal(
      fixture: Fixture,
      count: number,
    ): Promise<{ calls: CallOutcome[]; release: () => void }> {
      const { host, session } = fixture;
      host.holdUnary = true;
      const seal = holdNextSeal();
      const calls: CallOutcome[] = [];
      for (let index = 0; index < count; index += 1) {
        calls.push(track(callStatus(session)));
      }
      await until(() => seal.reached());
      await step(0);
      expect(host.requestStreamIds).toEqual([]);
      return { calls, release: seal.release };
    }

    it("refuses a call whose dispatch check is withdrawn while its frame is being sealed", async () => {
      const { host, session } = await readyFixture(LIVE);
      const { signal } = new AbortController();
      let authorized = true;
      guardHostDispatch(signal, () => authorized);
      const seal = holdNextSeal();
      const call = track(callOn(session, signal));
      await until(() => seal.reached());
      expect(host.requestMethods).toEqual([]);

      authorized = false;
      seal.release();
      await until(() => call.settled);

      expect(call.error).toBeInstanceOf(HostRequestAbortedError);
      expect(mayHaveReachedHost(call.error)).toBe(false);
      expect(host.requestMethods).toEqual([]);
    });

    it("rejects the calls queued behind a seal pre-send on a connection without resume, and the call being sealed as ever, when it drops", async () => {
      const fixture = await readyFixture({ ...LIVE, advertiseResume: false });
      const { host } = fixture;
      const { calls, release } = await strandBehindSeal(fixture, 4);

      host.dropSocket(1006, "server-drop");
      await until(() => calls.every((call) => call.settled));
      release();

      const [sealing, ...queued] = calls;
      expect(sealing?.error).toBeInstanceOf(HostTransportFailureError);
      expect(sealing?.error).not.toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(sealing?.error)).toBe(true);
      for (const call of queued) {
        expect(call.error).toBeInstanceOf(RetryableTransportError);
        expect(call.error).toMatchObject({
          message: "Remote session dropped before the request was sent",
          replaySafetyFromKey: false,
        });
        expect(mayHaveReachedHost(call.error)).toBe(false);
      }
    });

    it("keeps a terminal fatal's verdict on a call that never left, unmarked and not retryable", async () => {
      const fixture = await readyFixture(LIVE);
      const { host } = fixture;
      const { calls, release } = await strandBehindSeal(fixture, 3);

      await host.sendSessionFatal("HOST_REFUSED");
      await until(() => calls.every((call) => call.settled));
      release();

      const [sealing, queued] = calls;
      for (const call of [sealing, queued]) {
        expect(call?.error).toMatchObject({
          fatalDetails: { code: "HOST_REFUSED" },
        });
        expect(call?.error).not.toBeInstanceOf(RetryableTransportError);
      }
      expect(mayHaveReachedHost(sealing?.error)).toBe(true);
      expect(mayHaveReachedHost(queued?.error)).toBe(false);
    });

    it("preserves the compatibility verdict on a later call to a terminal session", async () => {
      const { host, session } = await readyFixture(LIVE);
      await host.sendSessionFatal("INCOMPATIBLE");
      await until(() => session.isClosed());

      await expect(callStatus(session)).rejects.toMatchObject({
        code: "INCOMPATIBLE",
        fatalDetails: { code: "INCOMPATIBLE" },
      });
    });

    it("reads a half-sent upload as sealed when its budget expires inside the hold: ambiguous, and it gets a CLOSE", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const socket = host.live().socket;
      const before = socket.binarySends;
      // 1.5 MiB rides bulk frames; the pacer's 1 MiB burst seals the first
      // dozen or so of 24 and, with time frozen, holds the rest back.
      const upload = track(callPadded(session, 1.5 * 1024 * 1024));
      await until(() => socket.binarySends - before >= 10);
      await step(0);
      host.detach();
      await step(UNARY_RESPONSE_MS);
      await until(() => upload.settled);

      expect(upload.error).toBeInstanceOf(HostTransportFailureError);
      expect(upload.error).not.toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(upload.error)).toBe(true);

      const streamId =
        host.clientFrames.find((frame) => frame.type === MuxFrameType.REQUEST)
          ?.streamId ?? -1;
      host.attach();
      await until(() => host.resumes.length === 1);
      await untilContinued(fixture);
      await until(() => closesFor(host, streamId) > 0);

      expect(closesFor(host, streamId)).toBe(1);
      // The host never read the whole request.
      expect(host.requestMethods).toEqual([]);
    });

    it("retains keyed retry safety only for the active seal at timeout", async () => {
      const { host, session } = await readyFixture({
        ...LIVE,
        advertiseIdempotencyKey: true,
      });
      const seal = holdNextSeal();
      const active = track(callWithKey(session, "active"));
      await until(() => seal.reached());
      const queued = track(callWithKey(session, "queued"));
      await step(UNARY_RESPONSE_MS);
      seal.release();
      await step(0);
      expect(active.error).toMatchObject({ replaySafetyFromKey: true });
      expect(queued.error).toMatchObject({ replaySafetyFromKey: false });
      expect(
        host.clientFrames.filter(
          (f) =>
            f.type === MuxFrameType.REQUEST || f.type === MuxFrameType.CLOSE,
        ),
      ).toEqual([]);
    });

    it("reads a frame that is still being sealed as sealed when the budget expires", async () => {
      const fixture = await readyFixture(LIVE);
      const { session } = fixture;
      const seal = holdNextSeal();
      const call = track(callStatus(session));
      await until(() => seal.reached());

      await step(UNARY_RESPONSE_MS);
      await until(() => call.settled);
      seal.release();

      expect(call.error).toBeInstanceOf(HostTransportFailureError);
      expect(call.error).not.toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(call.error)).toBe(true);
    });
  });

  describe("failure rebuilds", () => {
    it("rebuilds when the host does not answer in 5 000 ms, not before", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.resumeReply = "silent";

      host.attach();
      await until(() => host.resumes.length === 1);
      await step(RESUME_ACK_MS - 1);
      expect(host.connections).toHaveLength(1);
      expect(session.isReady()).toBe(true);

      await step(1);
      expect(session.isReady()).toBe(false);
      await advanceUntil(() => host.connections.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);
      expect(host.handshakes).toBe(2);
      await until(() => host.subscribedStreams.length === 2);
      await host.settle();
      expect(host.subscribedStreams).toHaveLength(2);
      expect(host.resumes).toHaveLength(1);
    });

    it.each<{ readonly name: string; readonly reply: ResumeReply }>([
      { name: "a sealed FATAL on stream 0", reply: "fatal" },
      { name: "a host RESUME above what the client sent", reply: "overclaim" },
      { name: "a malformed RESUME", reply: "malformed" },
    ])("rebuilds on $name before the host's RESUME", async ({ reply }) => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.resumeReply = reply;

      host.attach();
      await until(() => host.resumes.length === 1);
      await until(() => !session.isReady());
      await advanceUntil(() => host.connections.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);

      expect(host.handshakes).toBe(2);
      await until(() => host.subscribedStreams.length === 2);
      await host.settle();
      expect(host.subscribedStreams).toHaveLength(2);
      expect(host.resumes).toHaveLength(1);
      expect(host.connections[0]?.socket.closed).toBe(true);
    });
  });

  describe("restarts", () => {
    it("restarts the exchange on a second host_attached and ignores the first answer", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const connection = host.live();
      host.resumeReply = "silent";

      host.detach();
      await host.tick(1);
      host.attach();
      await until(() => host.resumes.length === 1);
      const firstResume = host.resumes[0];
      if (firstResume === undefined) {
        throw new Error("no RESUME reached the host");
      }
      // The first answer is on the wire as the second host_attached lands.
      host.holdOutbound = true;
      await host.answerResume(connection, firstResume);
      host.holdOutbound = false;
      host.resumeReply = "answer";
      host.releaseHeldThen("host_attached");
      await until(() => host.resumes.length === 2);
      await until(() => fixture.ticks.length === 2);
      await host.tick(2);
      await until(() => fixture.ticks.length === 3);
      await host.settle();

      expect(fixture.ticks).toEqual(range(2));
      expect(session.isReady()).toBe(true);
      expect(host.connections).toHaveLength(1);
    });

    it("keeps every host frame dispatched once and the session live when two RESUMEs are in flight and the host answers both", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const connection = host.live();
      host.resumeReply = "silent";

      host.detach();
      await host.tick(1);
      host.attach();
      await until(() => host.resumes.length === 1);
      host.control("host_attached");
      await until(() => host.resumes.length === 2);
      const [first, second] = host.resumes;
      if (first === undefined || second === undefined) {
        throw new Error("the client did not send two RESUMEs");
      }

      await host.answerResume(connection, first);
      await host.answerResume(connection, second);
      await host.settle();
      await host.tick(2);
      await until(() => fixture.ticks.length >= 3);
      await host.settle();

      expect(fixture.ticks).toEqual(range(2));
      expect(session.isReady()).toBe(true);
      expect(host.connections).toHaveLength(1);
    });

    it("returns to masked on a second host_detached during an exchange, with the original deadline", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.resumeReply = "silent";

      host.detach();
      await step(1_000);
      host.attach();
      await until(() => host.resumes.length === 1);
      await step(1_000);
      host.control("host_detached");
      expect(session.isReady()).toBe(true);

      await step(RESUME_MASK_MS - 2_000 - 2);
      expect(session.isReady()).toBe(true);
      await step(3);
      expect(session.isReady()).toBe(false);
      expect(fixture.readinessLost).toHaveBeenCalledTimes(1);

      // The cancelled exchange's ack timer is gone with it.
      await step(RESUME_ACK_MS);
      expect(host.connections).toHaveLength(1);
      expect(fixture.spies.sessionLost).toHaveBeenCalledTimes(1);
    });

    it("goes straight down on a second host_detached when the mask ended during the exchange", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      host.resumeReply = "silent";

      host.detach();
      await step(1_000);
      host.attach();
      await until(() => host.resumes.length === 1);
      // The mask's deadline passes while the exchange holds readiness.
      await step(RESUME_MASK_MS - 1_000 + 500);
      expect(session.isReady()).toBe(true);

      host.control("host_detached");
      expect(session.isReady()).toBe(false);
      expect(fixture.spies.sessionLost).toHaveBeenCalledTimes(1);
      await step(RESUME_ACK_MS);
      expect(host.connections).toHaveLength(1);
    });

    it("stays down on a second host_detached during an exchange begun from down", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;

      host.detach();
      await step(RESUME_MASK_MS + 1);
      expect(session.isReady()).toBe(false);
      host.resumeReply = "silent";
      await step(5_000);
      host.attach();
      await until(() => host.resumes.length === 1);
      expect(session.isReady()).toBe(false);

      host.control("host_detached");
      expect(session.isReady()).toBe(false);
      await step(RESUME_ACK_MS + 1_000);
      expect(session.isReady()).toBe(false);
      expect(fixture.readinessLost).toHaveBeenCalledTimes(1);
      expect(fixture.spies.sessionLost).toHaveBeenCalledTimes(1);
      expect(host.connections).toHaveLength(1);
    });
  });

  describe("gap resend", () => {
    it("resends the client's lost frames in ring order ahead of frames queued during the mask, paced and not as one burst", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;
      const lostCalls = LOST_CALLS;

      // Frames the relay lost in transit: sealed and in the client's ring.
      const calls = await loseCalls(fixture, lostCalls);
      host.control("host_detached");
      calls.push(track(callStatus(session)), track(callStatus(session)));
      await step(1_000);
      expect(host.requestMethods).toEqual([]);

      await attachIntoReplay(fixture);
      expect(host.requestStreamIds.length).toBeLessThan(lostCalls + 2);

      await advanceUntil(
        () => host.requestStreamIds.length === lostCalls + 2,
        5_000,
      );
      await until(() => calls.every((call) => call.settled));

      const ids = host.requestStreamIds;
      expect(ids).toEqual([...ids].sort((a, b) => a - b));
      expect(new Set(ids).size).toBe(lostCalls + 2);
      expect(calls.every((call) => call.error === null)).toBe(true);
      expect(session.isReady()).toBe(true);
    });

    describe("the outage ends when the replay has gone out", () => {
      /** A detach during the replay stops it: no further frame is sealed. */
      async function detachAndExpectReplayStopped(
        fixture: Fixture,
      ): Promise<void> {
        const { host } = fixture;
        const socket = host.live().socket;
        // The replay is stalled on the pacer, so no write is in flight and
        // this count is final unless the replay goes on.
        const sealed = socket.binarySends;
        host.detach();
        await step(500);
        expect(socket.binarySends).toBe(sealed);
      }

      it("holds readiness, the resumed edge and every announcement until the last resent frame is out", async () => {
        const fixture = await readyFixture(LIVE);
        const { host, session, spies } = fixture;
        const calls = await loseCalls(fixture, LOST_CALLS);
        host.detach();
        await step(RESUME_MASK_MS);
        expect(fixture.statuses).toEqual([HELD]);

        await attachIntoReplay(fixture);
        expect(session.isReady()).toBe(false);
        expect(fixture.statuses).toEqual([HELD]);
        expect(spies.sessionEstablished).toHaveBeenCalledTimes(1);
        expect(fixture.recovered).not.toHaveBeenCalled();

        await advanceUntil(
          () => host.requestStreamIds.length === LOST_CALLS,
          5_000,
        );
        await until(() => session.isReady());
        await until(() => calls.every((call) => call.settled));

        expect(fixture.statuses).toEqual([HELD, CONTINUED]);
        expect(spies.sessionEstablished).toHaveBeenCalledTimes(2);
        expect(fixture.recovered).toHaveBeenCalledTimes(1);
        expect(new Set(host.requestStreamIds).size).toBe(LOST_CALLS);
      });

      it("stops the replay on a detach from down, stays down, and a later host_attached finishes it exactly once", async () => {
        const fixture = await readyFixture(LIVE);
        const { host, session, spies } = fixture;
        const calls = await loseCalls(fixture, LOST_CALLS);
        host.detach();
        await step(RESUME_MASK_MS);
        await attachIntoReplay(fixture);

        await detachAndExpectReplayStopped(fixture);
        expect(session.isReady()).toBe(false);
        expect(fixture.readinessLost).toHaveBeenCalledTimes(1);
        expect(spies.sessionLost).toHaveBeenCalledTimes(1);
        expect(fixture.statuses).toEqual([HELD]);
        expect(fixture.recovered).not.toHaveBeenCalled();

        await step(2_000);
        host.attach();
        await advanceUntil(
          () => host.requestStreamIds.length === LOST_CALLS,
          5_000,
        );
        await until(() => session.isReady());
        await until(() => calls.every((call) => call.settled));
        await host.settle();

        expect(host.requestStreamIds).toHaveLength(LOST_CALLS);
        expect(new Set(host.requestStreamIds).size).toBe(LOST_CALLS);
        expect(fixture.statuses).toEqual([HELD, CONTINUED]);
        expect(host.handshakes).toBe(1);
        expect(host.connections).toHaveLength(1);
      });

      it("measures the hold from the original detach when the replay is interrupted near its end", async () => {
        const fixture = await readyFixture({
          ...LIVE,
          unaryResponseMs: RESUME_HOLD_MS + 20_000,
        });
        const { host, session } = fixture;
        await loseCalls(fixture, LOST_CALLS);
        host.detach();
        await step(RESUME_HOLD_MS - 2_000);
        expect(fixture.statuses).toEqual([HELD]);
        await attachIntoReplay(fixture);

        await detachAndExpectReplayStopped(fixture);
        // 58 000 + the 500 ms spent proving the replay stopped.
        await step(RESUME_HOLD_MS - 58_500 - 1);
        expect(fixture.statuses).toEqual([HELD]);
        await step(1);
        expect(fixture.statuses).toEqual([HELD, REBUILDING]);
        expect(session.isReady()).toBe(false);

        host.attach();
        await advanceUntil(() => host.connections.length === 2, 10_000);
        await advanceUntil(() => session.isReady(), 10_000);

        expect(host.resumes).toHaveLength(1);
        expect(host.handshakes).toBe(2);
        await until(() => host.subscribedStreams.length === 2);
        await host.settle();
        expect(host.subscribedStreams).toHaveLength(2);
      });

      it("returns to masked with the original deadline on a detach during a replay begun inside the mask", async () => {
        const fixture = await readyFixture(LIVE);
        const { host, session, spies } = fixture;
        await loseCalls(fixture, LOST_CALLS);
        host.detach();
        await step(1_000);
        await attachIntoReplay(fixture);
        expect(session.isReady()).toBe(true);

        await detachAndExpectReplayStopped(fixture);
        expect(session.isReady()).toBe(true);
        await step(RESUME_MASK_MS - 1_000 - 500 - 1);
        expect(session.isReady()).toBe(true);
        expect(fixture.statuses).toEqual([]);
        expect(spies.sessionLost).not.toHaveBeenCalled();

        await step(1);
        expect(session.isReady()).toBe(false);
        expect(spies.sessionLost).toHaveBeenCalledTimes(1);
        expect(fixture.statuses).toEqual([HELD]);
        await step(1_000);
        expect(fixture.readinessLost).toHaveBeenCalledTimes(1);
      });
    });

    it("spends no bulk credit on a resent frame", async () => {
      const writes: Uint8Array[] = [];
      const scheduler = new PriorityScheduler({
        write: () => Promise.resolve(),
        onWriteError: () => undefined,
        initialBulkCredits: 7,
        now: undefined,
      });
      scheduler.pause();

      scheduler.resumeAfterResend(
        [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])],
        (frame) => {
          writes.push(frame);
          return Promise.resolve();
        },
        () => undefined,
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(writes).toHaveLength(3);
      expect(scheduler.availableCredits()).toBe(7);
    });
  });

  describe("silence", () => {
    const probe: SessionLivenessProbe = { method: STATUS_METHOD, params: {} };
    const SILENT: FixtureConfig = {
      advertiseResume: true,
      advertiseCredentialUpdate: false,
      advertiseBodyCompression: false,
      auth: hostAuth(),
      advertiseIdempotencyKey: false,
      issueResumeKey: false,
      autoTick: false,
      livenessProbe: probe,
    };

    it("probes an undisturbed silent subscription once the silence window passes", async () => {
      const fixture = await readyFixture(SILENT);

      await step(20_000 + 500);

      expect(fixture.host.requestMethods).toContain(STATUS_METHOD);
    });

    it("sends no liveness probe while masked or resuming", async () => {
      const fixture = await readyFixture(SILENT);
      const { host } = fixture;
      host.resumeReply = "silent";

      // The subscription's first-frame deadline falls inside the mask...
      await step(17_000);
      host.detach();
      await step(3_500);
      expect(host.requestMethods).toEqual([]);

      // ...and again, re-armed, inside a resume exchange from down.
      await step(12_500);
      host.attach();
      await until(() => host.resumes.length === 1);
      await step(4_500);
      expect(host.requestMethods).toEqual([]);
    });
  });

  describe("negotiation and dial", () => {
    it("rebuilds on host_attached as today when the host does not advertise resume", async () => {
      const fixture = await readyFixture({ ...LIVE, advertiseResume: false });
      const { host, session, spies } = fixture;

      host.detach();
      expect(session.isReady()).toBe(false);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);

      host.attach();
      await advanceUntil(() => host.connections.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);

      expect(host.resumes).toEqual([]);
      expect(host.handshakes).toBe(2);
      await until(() => host.subscribedStreams.length === 2);
      await host.settle();
      expect(host.subscribedStreams).toHaveLength(2);
    });

    it("carries the replaced leg's close as prev on the next dial, and none on the first", async () => {
      const fixture = await readyFixture(LIVE);
      const { host, session } = fixture;

      host.dropSocket(1006, "server-drop");
      await advanceUntil(() => host.urls.length === 2, 10_000);
      await advanceUntil(() => session.isReady(), 10_000);

      expect(new URL(host.urls[0] ?? "").searchParams.has("prev")).toBe(false);
      expect(new URL(host.urls[1] ?? "").searchParams.get("prev")).toBe(
        "1006:server-drop",
      );
    });
  });
  describe("a credential update is written under its drawn seq with the bearer read at the write", () => {
    const SIGN_IN_BEARER = "sign-in-bearer";
    const HOST_ONLY_BEARER = "host-only-bearer";

    /**
     * A credential plane whose reads are scripted: `answers[n]` is the n-th
     * read of the bearer a credential update carries, and the last answer
     * stands for every read after it. The first read is the enqueue's, the
     * second the write's, the third a resend's.
     */
    function scriptedCredentialPlane(answers: readonly (string | null)[]): {
      readonly auth: RemoteSessionAuth;
      readonly reads: () => number;
    } {
      let reads = 0;
      return {
        auth: {
          ...hostAuth(),
          readCredentialUpdateBearer: () => {
            const answer = answers[Math.min(reads, answers.length - 1)];
            reads += 1;
            return answer ?? null;
          },
        },
        reads: () => reads,
      };
    }

    /** The seqs of the session-control frames the host read on `connection`, in order. */
    function controlSeqs(host: FakeHost, connection: number): number[] {
      return host.controlFrames
        .filter((frame) => frame.connection === connection)
        .map((frame) => frame.seq);
    }

    it("writes the host-only token under the enqueued update's seq when the row stops allowing the sign-in before the write, and keeps the leg up", async () => {
      const plane = scriptedCredentialPlane([SIGN_IN_BEARER, HOST_ONLY_BEARER]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await until(() => host.credentialUpdates.length === 1);

      const [update] = host.credentialUpdates;
      expect(update?.bearer).toBe(HOST_ONLY_BEARER);
      expect(plane.reads()).toBe(2);
      // No seq is skipped or repeated: the update took the next one.
      const seqs = controlSeqs(host, 0);
      expect(seqs).toEqual(range(seqs.length - 1));
      expect(update?.seq).toBe(seqs[seqs.length - 1]);
      expect(session.isReady()).toBe(true);
      expect(fixture.readinessLost).not.toHaveBeenCalled();
      expect(host.connections).toHaveLength(1);
      expect(host.handshakes).toBe(1);
      expect(host.opens).toBe(1);
    });

    it("replays the host-only token under the lost update's seq across a resume when the row stopped allowing the sign-in meanwhile, and keeps the leg up", async () => {
      // The enqueue and the write that the relay loses read the sign-in; the resend reads the host-only token.
      const plane = scriptedCredentialPlane([
        SIGN_IN_BEARER,
        SIGN_IN_BEARER,
        HOST_ONLY_BEARER,
      ]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;
      const socket = host.live().socket;
      const before = socket.binarySends;

      host.loseLeg();
      session.notifyBearerRotated();
      await until(() => socket.binarySends > before);
      expect(host.credentialUpdates).toEqual([]);

      host.attach();
      await until(() => host.credentialUpdates.length === 1);

      const [update] = host.credentialUpdates;
      expect(update?.bearer).toBe(HOST_ONLY_BEARER);
      expect(plane.reads()).toBe(3);
      // The resend took the seq the lost write drew: nothing between it and the OPEN.
      const seqs = controlSeqs(host, 0);
      expect(seqs).toEqual(range(seqs.length - 1));
      expect(update?.seq).toBe(seqs[seqs.length - 1]);
      expect(host.resumes).toHaveLength(1);
      expect(session.isReady()).toBe(true);
      expect(fixture.readinessLost).not.toHaveBeenCalled();
      expect(host.connections).toHaveLength(1);
      expect(host.handshakes).toBe(1);
      expect(host.opens).toBe(1);
    });

    it("ends the connection and redials on a fresh ledger when the bearer to write is gone, writing no update", async () => {
      const plane = scriptedCredentialPlane([SIGN_IN_BEARER, null]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );

      expect(host.credentialUpdates).toEqual([]);
      // A new connection on a fresh ledger: it opens as a first connection and sends no RESUME.
      expect(host.opens).toBe(2);
      expect(host.resumes).toEqual([]);
      const second = host.controlFrames.filter(
        (frame) => frame.connection === 1,
      );
      expect(second[0]?.type).toBe(MuxFrameType.OPEN);
    });

    it("ends the connection and redials without writing a sealed open that is no longer writable, so the next open presents the host-only token", async () => {
      let opensRead = 0;
      let sendsAsked = 0;
      const auth: RemoteSessionAuth = {
        ...hostAuth(),
        readOpenAuth: () => {
          opensRead += 1;
          const bearer = opensRead === 1 ? SIGN_IN_BEARER : HOST_ONLY_BEARER;
          return { bearer, authz: null, fingerprint: bearer };
        },
        // The credential the next open presents.
        currentFingerprint: () =>
          opensRead === 0 ? SIGN_IN_BEARER : HOST_ONLY_BEARER,
        // The row stops allowing the sign-in after the first open is sealed.
        sealedStillWritable: () => {
          sendsAsked += 1;
          return sendsAsked > 1;
        },
      };
      const fixture = await openFixture(
        { ...LIVE, autoTick: false, auth },
        false,
      );
      const { host, session } = fixture;

      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );

      expect(host.openBearers).toEqual([HOST_ONLY_BEARER]);
      expect(host.opens).toBe(1);
      expect(host.handshakes).toBe(2);
      expect(opensRead).toBe(2);
    });

    it("writes and replays an update byte for byte as it was enqueued when its bearer is unchanged", async () => {
      const plane = scriptedCredentialPlane([SIGN_IN_BEARER]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;
      const encodedAt = (seq: number): Uint8Array => {
        const source = new OutboundChunkSource(
          {
            type: MuxFrameType.CREDENTIAL_UPDATE,
            streamId: SESSION_CONTROL_STREAM_ID,
            qos: QosClass.INTERACTIVE,
            json: { bearer: SIGN_IN_BEARER },
            binary: null,
          },
          () => seq,
          false,
        );
        return encodeMuxFrame(source.nextFrame());
      };

      session.notifyBearerRotated();
      await until(() => host.credentialUpdates.length === 1);
      const [written] = host.credentialUpdates;
      if (written === undefined) throw new Error("the update never arrived");
      expect(written.bearer).toBe(SIGN_IN_BEARER);
      expect(Array.from(written.plaintext)).toEqual(
        Array.from(encodedAt(written.seq)),
      );

      const socket = host.live().socket;
      const before = socket.binarySends;
      host.loseLeg();
      session.notifyBearerRotated();
      await until(() => socket.binarySends > before);
      host.attach();
      await until(() => host.credentialUpdates.length === 2);
      const replayed = host.credentialUpdates[1];
      if (replayed === undefined) throw new Error("the replay never arrived");
      expect(replayed.seq).toBe(written.seq + 1);
      expect(Array.from(replayed.plaintext)).toEqual(
        Array.from(encodedAt(replayed.seq)),
      );
      expect(host.connections).toHaveLength(1);
    });
    /** The credential plane `rs` gives a released host: the sign-in goes only while the row allows it. */
    function sealCheckedPlane(
      read: () => string,
      rowAllows: () => boolean,
    ): { readonly auth: RemoteSessionAuth; readonly opensRead: () => number } {
      let opensRead = 0;
      return {
        auth: {
          ...hostAuth(),
          readOpenAuth: () => {
            opensRead += 1;
            return {
              bearer: HOST_ONLY_BEARER,
              authz: null,
              fingerprint: HOST_ONLY_BEARER,
            };
          },
          currentFingerprint: () => HOST_ONLY_BEARER,
          readCredentialUpdateBearer: read,
          sealedStillWritable: (bearer) =>
            bearer !== SIGN_IN_BEARER || rowAllows(),
        },
        opensRead: () => opensRead,
      };
    }

    /** The frames `enqueueMessage` would build for an update of `bearer`, from `firstSeq`, as the host reads them. */
    function enqueuedFrames(
      bearer: string,
      firstSeq: number,
      compress: boolean,
    ): Uint8Array[] {
      let seq = firstSeq;
      const source = new OutboundChunkSource(
        {
          type: MuxFrameType.CREDENTIAL_UPDATE,
          streamId: SESSION_CONTROL_STREAM_ID,
          qos: QosClass.INTERACTIVE,
          json: { bearer },
          binary: null,
        },
        () => {
          const drawn = seq;
          seq += 1;
          return drawn;
        },
        compress,
      );
      const frames: Uint8Array[] = [];
      while (!source.done) frames.push(encodeMuxFrame(source.nextFrame()));
      return frames;
    }

    const bytesOf = (frames: readonly { readonly plaintext: Uint8Array }[]) =>
      frames.map((frame) => Array.from(frame.plaintext));

    /** The leg is lost, `notifyBearerRotated` writes an update the relay loses, and the host attaches again. */
    async function updateLostThenReplayed(
      fixture: Fixture,
      beforeAttach: () => void,
    ): Promise<void> {
      const { host, session } = fixture;
      const socket = host.live().socket;
      const sentBefore = socket.binarySends;
      host.loseLeg();
      session.notifyBearerRotated();
      await advanceUntil(() => socket.binarySends > sentBefore, 20_000);
      beforeAttach();
      host.attach();
    }

    it("sends no update carrying the sign-in when the row stops allowing it while the update is sealed, and ends the connection so the next open reads afresh", async () => {
      let row = true;
      const seals = holdCredentialSeals();
      const plane = sealCheckedPlane(
        () => SIGN_IN_BEARER,
        () => row,
      );
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      seals.arm();
      session.notifyBearerRotated();
      await until(() => seals.held() === 1);
      row = false;
      seals.release();
      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );

      expect(host.credentialFrames).toEqual([]);
      expect(host.openBearers).toEqual([HOST_ONLY_BEARER, HOST_ONLY_BEARER]);
      expect(plane.opensRead()).toBe(2);
      expect(host.resumes).toEqual([]);
    });

    it("sends no replayed update carrying the sign-in when the row stops allowing it while the update is sealed again, and ends the connection", async () => {
      let row = true;
      const seals = holdCredentialSeals();
      const plane = sealCheckedPlane(
        () => SIGN_IN_BEARER,
        () => row,
      );
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      await updateLostThenReplayed(fixture, () => seals.arm());
      await until(() => seals.held() === 1);
      row = false;
      seals.release();
      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );

      expect(host.credentialFrames).toEqual([]);
      expect(host.openBearers).toEqual([HOST_ONLY_BEARER, HOST_ONLY_BEARER]);
      expect(plane.opensRead()).toBe(2);
    });

    it.each([
      {
        name: "a host-only token that rotated while it was sealed",
        sealed: HOST_ONLY_BEARER,
        rotatedTo: "host-only-bearer-rotated",
      },
      {
        name: "a sign-in that rotated while it was sealed, with the row still allowing it",
        sealed: SIGN_IN_BEARER,
        rotatedTo: "sign-in-bearer-rotated",
      },
    ])(
      "sends $name as sealed, with the leg up and no new connection",
      async ({ sealed, rotatedTo }) => {
        let current = sealed;
        const seals = holdCredentialSeals();
        const plane = sealCheckedPlane(
          () => current,
          () => true,
        );
        const fixture = await readyFixture({
          ...LIVE,
          advertiseCredentialUpdate: true,
          auth: plane.auth,
        });
        const { host, session } = fixture;

        seals.arm();
        session.notifyBearerRotated();
        await until(() => seals.held() === 1);
        current = rotatedTo;
        seals.release();
        await until(() => host.credentialUpdates.length === 1);

        expect(host.credentialUpdates[0]?.bearer).toBe(sealed);
        expect(session.isReady()).toBe(true);
        expect(host.connections).toHaveLength(1);
        expect(host.opens).toBe(1);
      },
    );

    it("writes and replays an unchanged 4,096-byte bearer byte for byte as enqueued, compressed where the enqueue compressed it", async () => {
      const bearer = "a".repeat(4_096);
      const plane = scriptedCredentialPlane([bearer]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        advertiseBodyCompression: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await until(() => host.credentialFrames.length === 1);
      const [written] = host.credentialFrames;
      if (written === undefined) throw new Error("the update never arrived");
      expect(decodeMuxFrame(written.plaintext).compressed).toBe(true);
      expect(bytesOf(host.credentialFrames)).toEqual(
        enqueuedFrames(bearer, written.seq, true).map((frame) =>
          Array.from(frame),
        ),
      );
      expect(host.credentialUpdates[0]?.bearer).toBe(bearer);

      await updateLostThenReplayed(fixture, () => undefined);
      await until(() => host.credentialFrames.length === 2);
      const replayed = host.credentialFrames[1];
      if (replayed === undefined) throw new Error("the replay never arrived");
      expect(Array.from(replayed.plaintext)).toEqual(
        Array.from(enqueuedFrames(bearer, replayed.seq, true)[0] ?? []),
      );
      expect(host.credentialUpdates[1]?.bearer).toBe(bearer);
      expect(host.connections).toHaveLength(1);
    });

    it("writes and replays an unchanged bearer over the chunk size byte for byte as enqueued, and the host reassembles it", async () => {
      const bearer = "b".repeat(70_000);
      const plane = scriptedCredentialPlane([bearer]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await advanceUntil(() => host.credentialUpdates.length === 1, 20_000);
      const firstSeq = host.credentialFrames[0]?.seq;
      if (firstSeq === undefined) throw new Error("the update never arrived");
      const expectedLive = enqueuedFrames(bearer, firstSeq, false);
      expect(expectedLive.length).toBeGreaterThan(1);
      expect(bytesOf(host.credentialFrames)).toEqual(
        expectedLive.map((frame) => Array.from(frame)),
      );
      expect(host.credentialUpdates[0]?.bearer).toBe(bearer);

      const framesBefore = host.credentialFrames.length;
      await updateLostThenReplayed(fixture, () => undefined);
      await advanceUntil(() => host.credentialUpdates.length === 2, 20_000);
      const replayedSeq = host.credentialFrames[framesBefore]?.seq;
      if (replayedSeq === undefined)
        throw new Error("the replay never arrived");
      expect(bytesOf(host.credentialFrames.slice(framesBefore))).toEqual(
        enqueuedFrames(bearer, replayedSeq, false).map((frame) =>
          Array.from(frame),
        ),
      );
      expect(host.credentialUpdates[1]?.bearer).toBe(bearer);
      expect(host.connections).toHaveLength(1);
    });

    it.each([
      {
        name: "a compressed single frame",
        enqueued: "a".repeat(4_096),
        changed: "c".repeat(4_096),
        advertiseBodyCompression: true,
      },
      {
        name: "a multi-frame update",
        enqueued: "b".repeat(70_000),
        changed: "d".repeat(70_000),
        advertiseBodyCompression: false,
      },
    ])(
      "ends the connection and writes nothing when the bearer changed before the write of $name",
      async ({ enqueued, changed, advertiseBodyCompression }) => {
        const plane = scriptedCredentialPlane([enqueued, changed]);
        const fixture = await readyFixture({
          ...LIVE,
          advertiseCredentialUpdate: true,
          advertiseBodyCompression,
          auth: plane.auth,
        });
        const { host, session } = fixture;

        session.notifyBearerRotated();
        await advanceUntil(
          () => host.connections.length === 2 && session.isReady(),
          30_000,
        );

        expect(host.credentialFrames).toEqual([]);
        expect(host.opens).toBe(2);
        expect(host.resumes).toEqual([]);
      },
    );

    // Without negotiated body compression no frame is compressed, so the 4 KiB
    // size at which a frame is compressed does not bound a rewrite: a changed
    // bearer is rewritten whenever its new body fits one chunk.
    it.each([
      { name: "4,096 bytes", size: 4_096 },
      { name: "most of one 64 KiB chunk", size: 60_000 },
    ])(
      "rewrites an uncompressed update of $name for the bearer read at its first write, and keeps the leg up",
      async ({ size }) => {
        const changed = "c".repeat(size);
        const plane = scriptedCredentialPlane([SIGN_IN_BEARER, changed]);
        const fixture = await readyFixture({
          ...LIVE,
          advertiseCredentialUpdate: true,
          auth: plane.auth,
        });
        const { host, session } = fixture;

        session.notifyBearerRotated();
        await advanceUntil(
          () =>
            host.credentialUpdates.length === 1 || host.connections.length > 1,
          20_000,
        );

        expect(host.credentialUpdates.map((update) => update.bearer)).toEqual([
          changed,
        ]);
        const [written] = host.credentialFrames;
        if (written === undefined) throw new Error("the update never arrived");
        const frame = decodeMuxFrame(written.plaintext);
        expect(frame.compressed).toBe(false);
        expect(frame.chunked).toBe(false);
        expect(session.isReady()).toBe(true);
        expect(fixture.readinessLost).not.toHaveBeenCalled();
        expect(host.connections).toHaveLength(1);
        expect(host.opens).toBe(1);
      },
    );

    it("rewrites an uncompressed update of 4,096 bytes for the bearer read at its replay across a resume, under the lost update's seq, with no teardown", async () => {
      const changed = "c".repeat(4_096);
      // The enqueue and the write the relay loses read the small bearer; the resend reads the large one.
      const plane = scriptedCredentialPlane([
        SIGN_IN_BEARER,
        SIGN_IN_BEARER,
        changed,
      ]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      await updateLostThenReplayed(fixture, () => undefined);
      await advanceUntil(
        () =>
          host.credentialUpdates.length === 1 || host.connections.length > 1,
        20_000,
      );

      expect(host.credentialUpdates.map((update) => update.bearer)).toEqual([
        changed,
      ]);
      const seqs = controlSeqs(host, 0);
      expect(seqs).toEqual(range(seqs.length - 1));
      expect(host.credentialUpdates[0]?.seq).toBe(seqs[seqs.length - 1]);
      expect(host.resumes).toHaveLength(1);
      expect(session.isReady()).toBe(true);
      expect(fixture.readinessLost).not.toHaveBeenCalled();
      expect(host.connections).toHaveLength(1);
      expect(host.opens).toBe(1);
    });

    // Guards: the rewrite stays refused where the frame as enqueued would be
    // framed differently from the new body.
    it("ends the connection and writes nothing when body compression is negotiated and the changed bearer's body is 4,096 bytes, which would be compressed", async () => {
      const plane = scriptedCredentialPlane([
        SIGN_IN_BEARER,
        "c".repeat(4_096),
      ]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        advertiseBodyCompression: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );

      expect(host.credentialFrames).toEqual([]);
      expect(host.opens).toBe(2);
      expect(host.resumes).toEqual([]);
    });

    it("still rewrites an update whose new body is under 4 KiB when body compression is negotiated, with no teardown", async () => {
      const changed = "c".repeat(100);
      const plane = scriptedCredentialPlane([SIGN_IN_BEARER, changed]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        advertiseBodyCompression: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await until(() => host.credentialUpdates.length === 1);

      expect(host.credentialUpdates[0]?.bearer).toBe(changed);
      expect(session.isReady()).toBe(true);
      expect(host.connections).toHaveLength(1);
    });

    it("ends the connection and writes nothing when no compression is negotiated but the changed bearer's body needs more than one chunk", async () => {
      const plane = scriptedCredentialPlane([
        SIGN_IN_BEARER,
        "d".repeat(70_000),
      ]);
      const fixture = await readyFixture({
        ...LIVE,
        advertiseCredentialUpdate: true,
        auth: plane.auth,
      });
      const { host, session } = fixture;

      session.notifyBearerRotated();
      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );

      expect(host.credentialFrames).toEqual([]);
      expect(host.opens).toBe(2);
      expect(host.resumes).toEqual([]);
    });
  });

  /** Holds the seal of each credential update from `arm` until `release`; `held` counts the seals waiting. */
  function holdCredentialSeals(): {
    readonly arm: () => void;
    readonly held: () => number;
    readonly release: () => void;
  } {
    const original = NoiseChannel.prototype.encrypt;
    let gate: Promise<void> | null = null;
    let open: () => void = () => undefined;
    let held = 0;
    vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
      async function (this: NoiseChannel, muxFrame: Uint8Array) {
        const waiting = gate;
        if (
          waiting !== null &&
          muxFrame[1] === MuxFrameType.CREDENTIAL_UPDATE
        ) {
          held += 1;
          await waiting;
        }
        return original.call(this, muxFrame);
      },
    );
    return {
      arm: () => {
        gate = new Promise<void>((resolve) => {
          open = resolve;
        });
      },
      held: () => held,
      release: () => {
        gate = null;
        open();
      },
    };
  }

  /** Holds the seal of each frame of `type` from `arm` until `release`; `held` counts the seals waiting. */
  function holdSealsOf(type: number): {
    readonly arm: () => void;
    readonly held: () => number;
    readonly release: () => void;
  } {
    const original = NoiseChannel.prototype.encrypt;
    let gate: Promise<void> | null = null;
    let open: () => void = () => undefined;
    let held = 0;
    vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
      async function (this: NoiseChannel, muxFrame: Uint8Array) {
        const waiting = gate;
        if (waiting !== null && muxFrame[1] === type) {
          held += 1;
          await waiting;
        }
        return original.call(this, muxFrame);
      },
    );
    return {
      arm: () => {
        gate = new Promise<void>((resolve) => {
          open = resolve;
        });
      },
      held: () => held,
      release: () => {
        gate = null;
        open();
      },
    };
  }

  describe("the pacer is charged the bytes a credential update is actually written with", () => {
    const SHORT = "short-bearer";
    const LARGE = "g".repeat(60_000);

    /**
     * A credential plane whose reads are queued: each read takes the next
     * queued answer, and the last one taken stands once the queue is empty.
     * One update reads twice (enqueue, then write); a replay reads once more.
     */
    interface QueuedPlane {
      readonly auth: RemoteSessionAuth;
      readonly queue: string[];
    }

    function queuedPlane(): QueuedPlane {
      const queue: string[] = [];
      let standing = SHORT;
      return {
        auth: {
          ...hostAuth(),
          readCredentialUpdateBearer: () => {
            standing = queue.shift() ?? standing;
            return standing;
          },
        },
        queue,
      };
    }

    /**
     * Sends unchanged large updates until the pacer's byte bucket holds at
     * least one large frame and less than two, on a clock that never moves.
     * Returns the size of one large frame.
     */
    async function drainToBetweenOneAndTwoLargeFrames(
      fixture: Fixture,
      plane: QueuedPlane,
    ): Promise<number> {
      const { host, session } = fixture;
      plane.queue.push(LARGE, LARGE);
      session.notifyBearerRotated();
      await host.waitForCredentialUpdate(1);
      const largeFrameBytes = host.credentialFrames[0]?.plaintext.length ?? 0;
      const drains = Math.floor(CHUNK_PACE_BURST_BYTES / largeFrameBytes) - 1;
      for (let sent = 1; sent < drains; sent += 1) {
        plane.queue.push(LARGE, LARGE);
        session.notifyBearerRotated();
        await host.waitForCredentialUpdate(sent + 1);
      }
      const left = CHUNK_PACE_BURST_BYTES - drains * largeFrameBytes;
      expect(left).toBeGreaterThan(largeFrameBytes + 1_024);
      expect(left).toBeLessThan(2 * largeFrameBytes - 16_384);
      return largeFrameBytes;
    }

    async function pacedFixture(issueResumeKey: boolean): Promise<{
      readonly fixture: Fixture;
      readonly plane: QueuedPlane;
    }> {
      const plane = queuedPlane();
      const fixture = await readyFixture({
        ...LIVE,
        autoTick: false,
        advertiseCredentialUpdate: true,
        issueResumeKey,
        auth: plane.auth,
      });
      return { fixture, plane };
    }

    async function advancePacer(ms: number): Promise<void> {
      await vi.advanceTimersByTimeAsync(ms);
      await settleNoise();
    }

    async function advancePacerUntil(
      condition: () => boolean,
      maxMs: number,
    ): Promise<void> {
      for (let elapsed = 0; elapsed < maxMs; elapsed += 250) {
        if (condition()) return;
        await advancePacer(250);
      }
      if (!condition()) throw new Error("pacing condition was not reached");
    }

    /** Asks for one more unchanged large update and reports whether it went out before the clock moved a millisecond. */
    async function probeGoesOutAtOnce(
      fixture: Fixture,
      plane: QueuedPlane,
    ): Promise<boolean> {
      const { host, session } = fixture;
      const before = host.credentialUpdates.length;
      const socket = host.live().socket;
      const binarySendsBefore = socket.binarySends;
      plane.queue.push(LARGE, LARGE);
      session.notifyBearerRotated();
      await advancePacer(1);
      const wentOut = socket.binarySends > binarySendsBefore;
      // Whatever the pacing, the update goes out once the bucket refills.
      await advancePacerUntil(
        () => host.credentialUpdates.length === before + 1,
        5_000,
      );
      return wentOut;
    }

    it("makes the next update wait for the bytes of a larger bearer written in place of a short one on its first write", async () => {
      const { fixture, plane } = await pacedFixture(false);
      const { host, session } = fixture;
      await drainToBetweenOneAndTwoLargeFrames(fixture, plane);
      const sent = host.credentialUpdates.length;

      plane.queue.push(SHORT, LARGE);
      session.notifyBearerRotated();
      await host.waitForCredentialUpdate(sent + 1);
      expect(host.credentialUpdates[sent]?.bearer).toBe(LARGE);

      expect(await probeGoesOutAtOnce(fixture, plane)).toBe(false);
    });

    it("makes the next update wait for the bytes of a larger bearer written in place of a short one on its replay", async () => {
      const { fixture, plane } = await pacedFixture(false);
      const { host, session } = fixture;
      await drainToBetweenOneAndTwoLargeFrames(fixture, plane);
      const sent = host.credentialUpdates.length;

      // The short update is written into a lost leg, so the ledger holds it short.
      const socket = host.live().socket;
      const binarySend = socket.waitForBinarySendAfter(socket.binarySends);
      host.loseLeg();
      plane.queue.push(SHORT, SHORT);
      session.notifyBearerRotated();
      await binarySend;
      await settleNoise();
      // The bearer has grown by the time the gap is resent.
      plane.queue.push(LARGE);
      host.attach();
      await host.waitForCredentialUpdate(sent + 1);
      expect(host.credentialUpdates[sent]?.bearer).toBe(LARGE);

      expect(await probeGoesOutAtOnce(fixture, plane)).toBe(false);
    });

    it("gives no credit when a large update is rewritten to a short bearer: the next update still waits for the bytes it was charged", async () => {
      const { fixture, plane } = await pacedFixture(false);
      const { host, session } = fixture;
      await drainToBetweenOneAndTwoLargeFrames(fixture, plane);
      const sent = host.credentialUpdates.length;

      plane.queue.push(LARGE, SHORT);
      session.notifyBearerRotated();
      await host.waitForCredentialUpdate(sent + 1);
      expect(host.credentialUpdates[sent]?.bearer).toBe(SHORT);

      expect(await probeGoesOutAtOnce(fixture, plane)).toBe(false);
    });

    it("holds in the resume ledger the grown frame as written, so the replay of a grown update is byte for byte what was sent", async () => {
      const { fixture, plane } = await pacedFixture(false);
      const { host, session } = fixture;

      await host.waitForSubscription(1);
      await settleNoise();
      const socket = host.live().socket;
      const binarySend = socket.waitForBinarySendAfter(socket.binarySends);
      host.loseLeg();
      plane.queue.push(SHORT, LARGE);
      session.notifyBearerRotated();
      await binarySend;
      await settleNoise();
      let resolveGapSnapshot = (_gap: ResumeGap): void => undefined;
      const gapSnapshot = new Promise<ResumeGap>((resolve) => {
        resolveGapSnapshot = resolve;
      });
      const originalGapFrom = ResumeLedger.prototype.gapFrom;
      const gapFrom = vi.spyOn(ResumeLedger.prototype, "gapFrom");
      gapFrom.mockImplementation(function (
        this: ResumeLedger,
        received: number,
      ) {
        const result = originalGapFrom.call(this, received);
        if (result.kind === "gap" && result.frames.length > 0) {
          resolveGapSnapshot(result);
        }
        return result;
      });
      host.attach();
      const lostCredentialGap = await gapSnapshot;
      expect(lostCredentialGap.kind).toBe("gap");
      if (lostCredentialGap.kind !== "gap")
        throw new Error("expected a recoverable resume gap");
      expect(lostCredentialGap.frames).toHaveLength(1);
      expect(lostCredentialGap.frames[0]?.byteLength).toBe(
        updateFrameBytes(LARGE),
      );
      await host.waitForCredentialUpdate(1);

      const [replayed] = host.credentialUpdates;
      if (replayed === undefined) throw new Error("the replay never arrived");
      expect(replayed.bearer).toBe(LARGE);
      const grown = new OutboundChunkSource(
        {
          type: MuxFrameType.CREDENTIAL_UPDATE,
          streamId: SESSION_CONTROL_STREAM_ID,
          qos: QosClass.INTERACTIVE,
          json: { bearer: LARGE },
          binary: null,
        },
        () => replayed.seq,
        false,
      );
      expect(Array.from(replayed.plaintext)).toEqual(
        Array.from(encodeMuxFrame(grown.nextFrame())),
      );
    });

    /** The encoded size of a credential update frame that carries `bearer` in one frame. */
    function updateFrameBytes(bearer: string): number {
      const source = new OutboundChunkSource(
        {
          type: MuxFrameType.CREDENTIAL_UPDATE,
          streamId: SESSION_CONTROL_STREAM_ID,
          qos: QosClass.INTERACTIVE,
          json: { bearer },
          binary: null,
        },
        () => 0,
        false,
      );
      return encodeMuxFrame(source.nextFrame()).length;
    }

    /**
     * Writes into a lost leg: first one short update, then unchanged ones
     * until the ring holds everything but 2,000 bytes of its bound, all of it
     * unread by the host. A resume before them has acknowledged what came
     * earlier, so the short update is the ring's oldest frame. Returns the
     * bearers of the unchanged updates, in order.
     */
    async function writeIntoLostLegUntilRingNearlyFull(
      fixture: Fixture,
      plane: QueuedPlane,
    ): Promise<readonly string[]> {
      const { host, session } = fixture;
      host.loseLeg();
      host.attach();
      await advanceUntil(() => host.resumes.length === 1, 5_000);
      host.loseLeg();
      const socket = host.live().socket;
      const writeOne = async (bearer: string): Promise<void> => {
        const before = socket.binarySends;
        plane.queue.push(bearer, bearer);
        session.notifyBearerRotated();
        await advanceUntil(() => socket.binarySends > before, 5_000);
      };
      await writeOne(SHORT);
      const room = RESUME_RING_BYTES - 2_000 - updateFrameBytes(SHORT);
      const framing = updateFrameBytes("x") - 1;
      const count = Math.ceil(room / 64_000);
      const each = Math.floor(room / count);
      const bearers: string[] = [];
      for (let index = 0; index < count; index += 1) {
        const bytes = index === count - 1 ? room - each * (count - 1) : each;
        bearers.push("f".repeat(bytes - framing));
      }
      for (const bearer of bearers) await writeOne(bearer);
      return bearers;
    }

    it("replays the whole gap on the next resume when the leg dies while a larger credential replay is sealed", async () => {
      const { fixture, plane } = await pacedFixture(true);
      const { host } = fixture;
      const bearers = await writeIntoLostLegUntilRingNearlyFull(fixture, plane);
      const seals = holdCredentialSeals();
      seals.arm();
      plane.queue.push(LARGE);
      host.attach();
      await until(() => seals.held() === 1);
      // The relay closes the client's leg while the frame seals; the session
      // claims itself back and the resend after that reads the short bearer.
      host.dropSocket(1006, "relay-closed");
      plane.queue.push(SHORT, ...bearers);
      seals.release();
      const total = 1 + bearers.length;
      await advanceUntil(
        () => host.credentialUpdates.length === total || host.opens > 1,
        30_000,
      );

      expect(host.opens).toBe(1);
      expect(host.handshakes).toBe(1);
      expect(host.credentialUpdates).toHaveLength(total);
      expect(host.credentialUpdates[0]?.bearer).toBe(SHORT);
    });

    it("ends the connection instead of rewriting a replayed credential larger when the new bytes would evict an unacknowledged frame", async () => {
      const { fixture, plane } = await pacedFixture(false);
      const { host, session } = fixture;
      const bearers = await writeIntoLostLegUntilRingNearlyFull(fixture, plane);
      plane.queue.push(LARGE, ...bearers);
      host.attach();
      await advanceUntil(
        () => host.credentialUpdates.length > 0 || host.connections.length > 1,
        10_000,
      );

      expect(host.credentialUpdates.filter((u) => u.bearer === LARGE)).toEqual(
        [],
      );
      await advanceUntil(
        () => host.connections.length === 2 && session.isReady(),
        30_000,
      );
      expect(host.opens).toBe(2);
    });

    it("neither drops the connection nor rewrites its ledger for a larger credential replay whose exchange the host's detach cancelled while it was sealed", async () => {
      const { fixture, plane } = await pacedFixture(true);
      const { host } = fixture;
      const bearers = await writeIntoLostLegUntilRingNearlyFull(fixture, plane);
      const seals = holdCredentialSeals();
      seals.arm();
      plane.queue.push(LARGE);
      host.attach();
      await until(() => seals.held() === 1);
      // The host detaches again on the same relay socket while the replay
      // seals: the exchange is cancelled and the connection is the same.
      host.detach();
      seals.release();
      // The cancelled write's rewrite has no room in the ring: it must not end
      // the connection that the next attach could resume. The released seal
      // settles inside this step, and the clock then passes the redial delay.
      await step(5_000);

      expect(host.connections).toHaveLength(1);
      expect(host.opens).toBe(1);

      // The next attach resumes on that same connection and Noise session,
      // and replays the whole gap: the resend reads the short bearer.
      plane.queue.push(SHORT, ...bearers);
      host.attach();
      const total = 1 + bearers.length;
      await advanceUntil(
        () => host.credentialUpdates.length === total || host.opens > 1,
        30_000,
      );
      expect(host.connections).toHaveLength(1);
      expect(host.opens).toBe(1);
      expect(host.handshakes).toBe(1);
      expect(host.credentialUpdates).toHaveLength(total);
      expect(host.credentialUpdates[0]?.bearer).toBe(SHORT);
    });

    it("charges the pacer for a rewritten credential when it reaches the socket: a leg that dies while it is sealed leaves no charge", async () => {
      // The first redial's spread drawn at zero: it is due at once.
      vi.spyOn(Math, "random").mockReturnValue(0);
      const { fixture, plane } = await pacedFixture(true);
      const { host, session } = fixture;
      await drainToBetweenOneAndTwoLargeFrames(fixture, plane);
      const sent = host.credentialUpdates.length;
      const seals = holdCredentialSeals();
      seals.arm();

      plane.queue.push(SHORT, LARGE);
      session.notifyBearerRotated();
      await until(() => seals.held() === 1);
      host.dropSocket(1006, "relay-closed");
      plane.queue.push(LARGE);
      seals.release();
      // The first redial is due at once: no time passes, so the bucket does not refill.
      await step(0);
      // The replay is the only charge.
      await until(() => host.credentialUpdates.length === sent + 1);

      expect(host.credentialUpdates[sent]?.bearer).toBe(LARGE);
    });

    it("appends to the ledger the short bytes a queued large credential update is rewritten to, so the append evicts nothing and a later resume replays the whole gap", async () => {
      const { fixture, plane } = await pacedFixture(false);
      const { host, session } = fixture;
      const bearers = await writeIntoLostLegUntilRingNearlyFull(fixture, plane);
      const socket = host.live().socket;
      const before = socket.binarySends;

      // Queued large, rewritten to short at its first write: the ring has room
      // for what is sealed, not for what was enqueued.
      plane.queue.push(LARGE, SHORT);
      session.notifyBearerRotated();
      await advanceUntil(() => socket.binarySends > before, 5_000);

      plane.queue.push(SHORT, ...bearers, SHORT);
      host.attach();
      const total = bearers.length + 2;
      await advanceUntil(
        () => host.credentialUpdates.length === total || host.opens > 1,
        30_000,
      );

      expect(host.opens).toBe(1);
      expect(host.handshakes).toBe(1);
      expect(host.credentialUpdates).toHaveLength(total);
      expect(host.credentialUpdates[total - 1]?.bearer).toBe(SHORT);
    });
  });

  describe("epic.state.subscribe on one connection serving two lines", () => {
    const STATE_LATEST_V1 = hostStreamRpcRegistry[STATE_METHOD][1].latestMinor;
    const STATE_LATEST_V2 = hostStreamRpcRegistry[STATE_METHOD][2].latestMinor;
    const DUAL_OFFER: ManifestMethodEntry = buildStreamManifest(
      streamRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    )[STATE_METHOD];

    function hostOffering(
      entry: ManifestMethodEntry | undefined,
    ): ConnectionManifest {
      const manifest: Record<string, ManifestMethodEntry> = {
        ...buildStreamManifest(streamRegistry, SERVES_EVERY_INSTALLED_MAJOR),
      };
      if (entry === undefined) delete manifest[STATE_METHOD];
      else manifest[STATE_METHOD] = entry;
      return manifest;
    }

    function stateFixture(
      hostEntry: ManifestMethodEntry | undefined,
      servedStreamMajors: Readonly<Record<string, readonly number[]>>,
    ): Promise<Fixture> {
      return readyFixture({
        ...LIVE,
        autoTick: false,
        servedStreamMajors,
        hostStreamManifest: hostOffering(hostEntry),
      });
    }

    /** SUBSCRIBEs for the state method only; the fixture's starter stream is another method. */
    function stateSubscribes(
      fixture: Fixture,
    ): (typeof fixture.host.subscribes)[number][] {
      return fixture.host.subscribes.filter(
        (entry) => entry.method === STATE_METHOD,
      );
    }

    interface StateOpen {
      readonly stream: IStreamSession;
      readonly provided: (SchemaVersion | null)[];
      readonly fatalCode: () => string | null;
      /** The v1 resume cursor the provider reads at every declare. */
      readonly resume: {
        value: { authorityEpoch: string; position: number } | null;
      };
    }

    function openState(
      fixture: Fixture,
      epicId: string,
      minimum: SchemaVersion,
    ): StateOpen {
      const provided: (SchemaVersion | null)[] = [];
      const resume: StateOpen["resume"] = { value: null };
      const stream = fixture.session.subscribeWithParamsProviderAtVersion(
        STATE_METHOD,
        minimum,
        (version) => {
          provided.push(version);
          return { epicId, resume: resume.value };
        },
      );
      const fatal: { code: string | null } = { code: null };
      stream.onStatusChange((status, reason) => {
        if (status === "closed" && reason?.kind === "fatalError") {
          fatal.code = reason.details.code;
        }
      });
      return { stream, provided, fatalCode: () => fatal.code, resume };
    }

    it("declares each task's open at the line its own minimum asks for, with that line's params and version given to the provider", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      expect(DUAL_OFFER.supportedMajors).toEqual([1, 2]);
      expect(DUAL_OFFER.nonCanonicalVersions).toEqual([
        { major: 1, minor: STATE_LATEST_V1 },
      ]);
      const one = openState(fixture, "task-a", { major: 1, minor: 0 });
      const two = openState(fixture, "task-b", { major: 2, minor: 0 });
      await until(() => stateSubscribes(fixture).length === 2);

      expect(stateSubscribes(fixture)).toEqual([
        {
          streamId: expect.any(Number),
          method: STATE_METHOD,
          schemaVersion: { major: 1, minor: STATE_LATEST_V1 },
          params: { epicId: "task-a", resume: null },
        },
        {
          streamId: expect.any(Number),
          method: STATE_METHOD,
          schemaVersion: { major: 2, minor: STATE_LATEST_V2 },
          params: { epicId: "task-b", resume: null },
        },
      ]);
      expect(one.provided).toEqual([{ major: 1, minor: STATE_LATEST_V1 }]);
      expect(two.provided).toEqual([{ major: 2, minor: STATE_LATEST_V2 }]);

      // Frames the peers emit reach each session under its own negotiated
      // version, read inside the frame callback.
      const seenByFrame: (SchemaVersion | null)[][] = [[], []];
      one.stream.onServerFrame(() => {
        seenByFrame[0].push(one.stream.getNegotiatedSchemaVersion());
      });
      two.stream.onServerFrame(() => {
        seenByFrame[1].push(two.stream.getNegotiatedSchemaVersion());
      });
      for (const { streamId } of stateSubscribes(fixture)) {
        await fixture.host.sendServerStreamFrame(streamId, {
          kind: "pong",
          hasBinaryPayload: false,
        });
      }
      await until(
        () => seenByFrame[0].length === 1 && seenByFrame[1].length === 1,
      );
      expect(seenByFrame).toEqual([
        [{ major: 1, minor: STATE_LATEST_V1 }],
        [{ major: 2, minor: STATE_LATEST_V2 }],
      ]);
      expect(fixture.host.handshakes).toBe(1);
      expect(fixture.host.opens).toBe(1);
      expect(fixture.host.connections).toHaveLength(1);
    });

    it("declares the lesser of the two maxima on the lower line", async () => {
      const fixture = await stateFixture(
        { ...DUAL_OFFER, nonCanonicalVersions: [{ major: 1, minor: 3 }] },
        {},
      );
      const open = openState(fixture, "task-a", { major: 1, minor: 2 });
      await until(() => stateSubscribes(fixture).length === 1);

      expect(stateSubscribes(fixture)[0]?.schemaVersion).toEqual({
        major: 1,
        minor: 3,
      });
      expect(open.provided).toEqual([{ major: 1, minor: 3 }]);
    });

    it("re-declares one task on a retryable stream FATAL: its provider is asked again on a fresh id and the sibling keeps its id with no extra SUBSCRIBE", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const sibling = openState(fixture, "task-b", { major: 2, minor: 0 });
      const redeclared = openState(fixture, "task-a", { major: 1, minor: 0 });
      await until(() => stateSubscribes(fixture).length === 2);
      const siblingId = stateSubscribes(fixture)[0]?.streamId;
      const redeclaredId = stateSubscribes(fixture)[1]?.streamId;
      if (siblingId === undefined || redeclaredId === undefined) {
        throw new Error("expected both subscribes");
      }
      const siblingFrames: (SchemaVersion | null)[] = [];
      sibling.stream.onServerFrame(() => {
        siblingFrames.push(sibling.stream.getNegotiatedSchemaVersion());
      });

      redeclared.resume.value = { authorityEpoch: "epoch-1", position: 42 };
      await fixture.host.sendRetryableStreamFatal(redeclaredId);
      await advanceUntil(() => stateSubscribes(fixture).length === 3, 30_000);

      const reopened = stateSubscribes(fixture)[2];
      expect(reopened).toMatchObject({
        method: STATE_METHOD,
        schemaVersion: { major: 1, minor: STATE_LATEST_V1 },
        params: {
          epicId: "task-a",
          resume: { authorityEpoch: "epoch-1", position: 42 },
        },
      });
      expect(reopened?.streamId).not.toBe(redeclaredId);
      expect(reopened?.streamId).not.toBe(siblingId);
      expect(redeclared.provided).toEqual([
        { major: 1, minor: STATE_LATEST_V1 },
        { major: 1, minor: STATE_LATEST_V1 },
      ]);
      expect(redeclared.fatalCode()).toBeNull();
      const redeclaredFrames: (SchemaVersion | null)[] = [];
      redeclared.stream.onServerFrame(() => {
        redeclaredFrames.push(redeclared.stream.getNegotiatedSchemaVersion());
      });
      await fixture.host.sendServerStreamFrame(reopened?.streamId ?? -1, {
        kind: "pong",
        hasBinaryPayload: false,
      });
      await until(() => redeclaredFrames.length === 1);
      expect(redeclaredFrames).toEqual([{ major: 1, minor: STATE_LATEST_V1 }]);

      expect(
        stateSubscribes(fixture).filter(
          (entry) => entry.streamId === siblingId,
        ),
      ).toHaveLength(1);
      expect(sibling.provided).toEqual([{ major: 2, minor: STATE_LATEST_V2 }]);
      await fixture.host.sendServerStreamFrame(siblingId, {
        kind: "pong",
        hasBinaryPayload: false,
      });
      await until(() => siblingFrames.length === 1);
      expect(siblingFrames).toEqual([{ major: 2, minor: STATE_LATEST_V2 }]);
      expect(sibling.fatalCode()).toBeNull();
      expect(fixture.host.handshakes).toBe(1);
    });

    it("does not re-declare a stream the connection merely held and continued: the original id keeps receiving frames at the same version", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const open = openState(fixture, "task-a", { major: 1, minor: 0 });
      await until(() => stateSubscribes(fixture).length === 1);
      const streamId = stateSubscribes(fixture)[0]?.streamId ?? -1;
      const version = { major: 1, minor: STATE_LATEST_V1 };
      const seen: (SchemaVersion | null)[] = [];
      const statuses: StatusEvent[] = [];
      open.stream.onServerFrame(() => {
        seen.push(open.stream.getNegotiatedSchemaVersion());
      });
      open.stream.onStatusChange((status, _reason, _retryCause, continuity) => {
        statuses.push({ status, continuity });
      });
      const pong = { kind: "pong", hasBinaryPayload: false };
      await fixture.host.sendServerStreamFrame(streamId, pong);
      await until(() => seen.length === 1);
      statuses.length = 0;

      fixture.host.detach();
      await step(RESUME_MASK_MS);
      expect(statuses).toEqual([HELD]);
      fixture.host.attach();
      await until(() => fixture.session.isReady());
      await fixture.host.sendServerStreamFrame(streamId, pong);
      await until(() => seen.length === 2);

      expect(statuses).toEqual([HELD, CONTINUED]);
      expect(seen).toEqual([version, version]);
      expect(stateSubscribes(fixture)).toHaveLength(1);
      expect(open.provided).toEqual([version]);
      expect(fixture.host.handshakes).toBe(1);
    });

    /** A task-state open whose authorization the test can revoke after it is queued. */
    function openGuarded(fixture: Fixture, epicId: string) {
      const authorized = { value: true };
      const fatal: { code: string | null } = { code: null };
      const stream = fixture.session.subscribeWithParamsProviderAtVersion(
        STATE_METHOD,
        { major: 1, minor: 0 },
        Object.assign(() => ({ epicId, resume: null }), {
          claimDeclaration: () => true,
          declarationStillAuthorized: () => authorized.value,
        }),
      );
      stream.onStatusChange((status, reason) => {
        if (status === "closed" && reason?.kind === "fatalError") {
          fatal.code = reason.details.code;
        }
      });
      return { stream, authorized, fatal };
    }

    it("ends a queued state open with the selection refusal when its authorization is revoked before an unrelated held write drains, on the same ready carrier, and the live sibling's SUBSCRIBE is the first state frame the host reads", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const { host, session } = fixture;
      const carrier = host.live();
      const seals = holdSealsOf(MuxFrameType.REQUEST);
      seals.arm();
      void callStatus(session).catch(() => undefined);
      await until(() => seals.held() === 1);

      const queued = openGuarded(fixture, "task-a");
      queued.authorized.value = false;
      // The sibling queues behind the revoked open on the same writer.
      const sibling = openState(fixture, "task-b", { major: 2, minor: 0 });
      seals.release();
      await until(() => stateSubscribes(fixture).length >= 1);

      // The sibling's wire event is the boundary: the revoked open was queued
      // first, so had it been sent it would have been read before this.
      expect(stateSubscribes(fixture)).toHaveLength(1);
      expect(stateSubscribes(fixture)[0]?.params).toEqual({
        epicId: "task-b",
        resume: null,
      });
      expect(queued.fatal.code).toBe(STREAM_DECLARATION_REQUIRES_SELECTION);
      expect(sibling.fatalCode()).toBeNull();
      expect(host.handshakes).toBe(1);
      expect(host.opens).toBe(1);
      expect(host.connections).toHaveLength(1);
      expect(host.live()).toBe(carrier);
      expect(carrier.socket.closed).toBe(false);
      expect(session.isReady()).toBe(true);
    });

    it("never delivers a state SUBSCRIBE whose authorization is revoked while its own frame waits in seal, and rebuilds the carrier without resuming its ledger", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const { host, session } = fixture;
      const seals = holdSealsOf(MuxFrameType.SUBSCRIBE);
      seals.arm();
      const guarded = openGuarded(fixture, "task-a");
      await until(() => seals.held() === 1);

      guarded.authorized.value = false;
      seals.release();
      await advanceUntil(
        () => host.handshakes === 2 && host.opens === 2 && session.isReady(),
        30_000,
      );

      expect(guarded.fatal.code).toBe(STREAM_DECLARATION_REQUIRES_SELECTION);
      expect(stateSubscribes(fixture)).toEqual([]);
      expect(
        host.clientFrames.filter(
          (frame) =>
            frame.type === MuxFrameType.SUBSCRIBE &&
            frame.method === STATE_METHOD,
        ),
      ).toEqual([]);
      expect(host.resumes).toEqual([]);
    });

    it("never replays a state SUBSCRIBE that was lost in a gap when its authorization is revoked after the resume attempt has started", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const { host, session } = fixture;
      // The starter stream is subscribed and open before the gap, so the write
      // measured below is the guarded SUBSCRIBE and HELD is observable on it.
      await host.waitForSubscription(1);
      await host.tick(0);
      await until(() => fixture.ticks.length === 1);
      const socket = host.live().socket;
      const before = socket.binarySends;
      host.loseLeg();
      const guarded = openGuarded(fixture, "task-a");
      // The SUBSCRIBE is written into the gap and the host never reads it.
      await advanceUntil(() => socket.binarySends > before, 20_000);
      expect(stateSubscribes(fixture)).toEqual([]);

      const seals = holdSealsOf(MuxFrameType.SUBSCRIBE);
      seals.arm();
      host.attach();
      await until(() => host.resumes.length === 1 && seals.held() === 1);

      guarded.authorized.value = false;
      seals.release();
      await advanceUntil(
        () => host.opens === 2 && host.handshakes === 2 && session.isReady(),
        30_000,
      );

      expect(host.resumes).toHaveLength(1);
      expect(guarded.fatal.code).toBe(STREAM_DECLARATION_REQUIRES_SELECTION);
      expect(stateSubscribes(fixture)).toEqual([]);
      expect(
        host.clientFrames.filter(
          (frame) =>
            frame.type === MuxFrameType.SUBSCRIBE &&
            frame.method === STATE_METHOD,
        ),
      ).toEqual([]);
    });

    it("ends a still-owned declaration lost in a gap when its proof stays unavailable through HELD and the resume, sending no state SUBSCRIBE, and lets a freshly authorized stream declare on the fresh connection", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const { host, session } = fixture;
      // The starter stream is subscribed and open before the gap, so the write
      // measured below is the guarded SUBSCRIBE and HELD is observable on it.
      await host.waitForSubscription(1);
      await host.tick(0);
      await until(() => fixture.ticks.length === 1);
      const socket = host.live().socket;
      const before = socket.binarySends;
      host.loseLeg();
      const old = openGuarded(fixture, "task-a");
      await advanceUntil(() => socket.binarySends > before, 20_000);
      expect(stateSubscribes(fixture)).toEqual([]);

      // The proof is unavailable while the connection goes HELD, which the
      // fixture's already-open starter stream reports, and stays so through
      // the resume attempt: it cannot return before a continuation.
      old.authorized.value = false;
      host.control("host_detached");
      await step(RESUME_MASK_MS);
      expect(fixture.statuses).toContainEqual(HELD);

      host.attach();
      await advanceUntil(
        () => host.opens === 2 && host.handshakes === 2 && session.isReady(),
        30_000,
      );

      expect(host.resumes).toHaveLength(1);
      expect(old.fatal.code).toBe(STREAM_DECLARATION_REQUIRES_SELECTION);
      expect(stateSubscribes(fixture)).toEqual([]);
      expect(
        host.clientFrames.filter(
          (frame) =>
            frame.type === MuxFrameType.SUBSCRIBE &&
            frame.method === STATE_METHOD,
        ),
      ).toEqual([]);

      // Fresh authorization is a new logical stream on the fresh connection.
      const fresh = openGuarded(fixture, "task-a");
      await until(() => stateSubscribes(fixture).length === 1);
      expect(fresh.fatal.code).toBeNull();
      expect(stateSubscribes(fixture)[0]).toMatchObject({
        schemaVersion: { major: 1, minor: STATE_LATEST_V1 },
        params: { epicId: "task-a", resume: null },
      });
      expect(
        host.clientFrames
          .filter(
            (frame) =>
              frame.type === MuxFrameType.SUBSCRIBE &&
              frame.method === STATE_METHOD,
          )
          .map((frame) => frame.connection),
      ).toEqual([1]);
    });

    const refusals: readonly {
      readonly name: string;
      readonly host: ManifestMethodEntry | undefined;
      readonly served: Readonly<Record<string, readonly number[]>>;
      readonly minimum: SchemaVersion;
    }[] = [
      {
        name: "the host's lower line has no minor evidence",
        host: { ...DUAL_OFFER, nonCanonicalVersions: undefined },
        served: {},
        minimum: { major: 1, minor: 0 },
      },
      {
        name: "the host's evidence names the canonical major again",
        host: {
          ...DUAL_OFFER,
          nonCanonicalVersions: [{ major: 2, minor: 0 }],
        },
        served: {},
        minimum: { major: 1, minor: 0 },
      },
      {
        name: "the host's evidence is two lines",
        host: {
          ...DUAL_OFFER,
          nonCanonicalVersions: [
            { major: 1, minor: 1 },
            { major: 3, minor: 0 },
          ],
        },
        served: {},
        minimum: { major: 1, minor: 0 },
      },
      {
        name: "the host's maximum on the line is below the minimum asked",
        host: {
          ...DUAL_OFFER,
          nonCanonicalVersions: [{ major: 1, minor: 2 }],
        },
        served: {},
        minimum: { major: 1, minor: 3 },
      },
      {
        name: "the line is absent from the host's offer",
        host: { major: 2, minor: 0, supportedMajors: [2] },
        served: {},
        minimum: { major: 1, minor: 0 },
      },
      {
        name: "the line is absent from the client's offer",
        host: DUAL_OFFER,
        served: { [STATE_METHOD]: [2] },
        minimum: { major: 1, minor: 0 },
      },
      {
        name: "the host does not offer the method",
        host: undefined,
        served: {},
        minimum: { major: 1, minor: 0 },
      },
    ];

    it.each(refusals)(
      "refuses with no SUBSCRIBE when $name",
      async ({ host, served, minimum }) => {
        const fixture = await stateFixture(host, served);
        const open = openState(fixture, "task-a", minimum);
        await step(0);

        expect(open.fatalCode()).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
        expect(stateSubscribes(fixture)).toHaveLength(0);
        expect(open.provided).toEqual([]);
        expect(fixture.session.isReady()).toBe(true);
      },
    );

    it("refuses a lower-line task whose evidence is malformed at parse time while a canonical sibling opens and receives a frame on the same handshake", async () => {
      const fixture = await stateFixture(
        { ...DUAL_OFFER, nonCanonicalVersions: [{ major: 1, minor: -1 }] },
        {},
      );
      const lower = openState(fixture, "task-a", { major: 1, minor: 0 });
      const canonical = openState(fixture, "task-b", { major: 2, minor: 0 });
      await until(() => stateSubscribes(fixture).length === 1);

      expect(lower.fatalCode()).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
      expect(lower.provided).toEqual([]);
      expect(stateSubscribes(fixture)[0]).toMatchObject({
        schemaVersion: { major: 2, minor: STATE_LATEST_V2 },
        params: { epicId: "task-b", resume: null },
      });
      const seen: (SchemaVersion | null)[] = [];
      canonical.stream.onServerFrame(() => {
        seen.push(canonical.stream.getNegotiatedSchemaVersion());
      });
      await fixture.host.sendServerStreamFrame(
        stateSubscribes(fixture)[0]?.streamId ?? -1,
        { kind: "pong", hasBinaryPayload: false },
      );
      await until(() => seen.length === 1);
      expect(seen).toEqual([{ major: 2, minor: STATE_LATEST_V2 }]);
      expect(canonical.fatalCode()).toBeNull();
      expect(fixture.host.handshakes).toBe(1);
      expect(fixture.host.opens).toBe(1);
    });

    it("keeps a sibling at a satisfiable minimum open when another task is refused", async () => {
      const fixture = await stateFixture(DUAL_OFFER, {});
      const refused = openState(fixture, "task-a", {
        major: 1,
        minor: STATE_LATEST_V1 + 1,
      });
      const served = openState(fixture, "task-b", { major: 2, minor: 0 });
      await until(() => stateSubscribes(fixture).length === 1);

      expect(refused.fatalCode()).toBe(STATE_STREAM_VERSION_UNAVAILABLE);
      expect(stateSubscribes(fixture)[0]?.params).toEqual({
        epicId: "task-b",
        resume: null,
      });
      expect(served.fatalCode()).toBeNull();
    });
  });
});
