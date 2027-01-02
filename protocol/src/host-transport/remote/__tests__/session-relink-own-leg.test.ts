import { getEventListeners } from "node:events";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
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
  type VersionedRpcRegistry,
} from "../../../framework/index";
import { SERVES_EVERY_INSTALLED_MAJOR } from "../../../framework/capability-manifest";
import { buildStreamManifest } from "../../../framework/stream-compat";
import { loopbackTunnelOpenForSessionV10 } from "../../../host/loopback-tunnel";
import {
  carryHostDispatch,
  guardHostDispatch,
  withHostWithdrawal,
  onHostHandoff,
  awaitHostHandoff,
  hostHandoffPending,
} from "../../dispatch-lifetime";
import { hostRpcRegistry, hostStreamRpcRegistry } from "../../../host/registry";
import { streamMethodIsTunnel } from "../../../host/tunnel-stream";
import {
  defineStreamRpcContract,
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "../../../framework/versioned-stream-rpc";
import {
  ChunkReassembler,
  decodeMuxMessageBody,
  BULK_CHUNK_SIZE_BYTES,
  encodeMuxMessageBody,
  OutboundChunkSource,
  type OutboundMessage,
  type ReassembledMessage,
} from "../../chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  encodedSubscribeStreamId,
  MuxFrameType,
  NOISE_PROLOGUE,
  QosClass,
  SESSION_CAPABILITY_RESUME,
  SESSION_CAPABILITY_BODY_COMPRESSION,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
  SESSION_CAPABILITY_TUNNEL_STREAMS,
  SESSION_CONTROL_STREAM_ID,
  sessionOpenPayloadSchema,
  type ResumePayload,
  type SessionOpenPayload,
} from "../../mux";
import {
  encodeResumeFrame,
  parseResumeFrame,
  ResumeLedger,
} from "../../resume-ledger";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../../stream-websocket";
import {
  signalsBackoff,
  type IStreamSession,
  type StreamConnectionStatus,
  type StreamContinuity,
  type StreamFrameEnvelope,
} from "../../stream-session";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../../websocket";
import type {
  RemoteSessionAuth,
  RemoteSessionAuthRecoveryOutcome,
} from "../auth";
import {
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type FatalErrorDetails,
} from "../../../framework/ws-protocol";
import {
  ATTACH_ACK_TIMEOUT_MS,
  CLIENT_REAUTH_INTERVAL_MS,
  CLIENT_REAUTH_JITTER_MS,
  NOISE_HANDSHAKE_TIMEOUT_MS,
  RELAY_DIAL_TIMEOUT_MS,
  RELAY_PING_INTERVAL_MS,
  RELAY_PING_TICK_MS,
  RESUME_HOLD_MS,
  RESUME_MASK_MS,
  RECONNECT_FIRST_SPREAD_MS,
  RECONNECT_INITIAL_BACKOFF_MS,
  RECONNECT_MAX_BACKOFF_MS,
  RECONNECT_STABLE_RESET_MS,
} from "../config";
import type { RemoteDialInterest } from "../../dial-priority";
import type { AttachGrantProvider, AttachGrantProvision } from "../grant";
import { PriorityScheduler } from "../scheduler";
import { BulkSendWindow } from "../../bulk-send-window";
import { NoiseChannel } from "../noise-channel";
import { WithdrawableWrites } from "../withdrawable-writes";
import * as relaySocketModule from "../relay-socket";
import {
  HostTransportFailureError,
  RetryableTransportError,
  mayHaveReachedHost,
} from "../rpc-types";
import { RemoteSession, type RemoteSessionEvidence } from "../session";
import {
  openHostTunnel,
  type HostTunnel,
  type HostTunnelResetReason,
} from "../tunnel-client";
import { TunnelStreamEndpoint } from "../tunnel-stream";
import { countWebCrypto, settleNoise } from "./web-crypto-completion-fixture";

/**
 * Own-leg loss on a session that negotiated resume: the client keeps its Noise
 * session, re-dials with a claim (`resume=<sid>:<key>`) and either resumes on
 * the same relay session id or, when the relay no longer holds the row, takes
 * the fresh leg into a rebuild.
 *
 * The relay model below owns the client legs; the host model owns the Noise
 * session, ring and stream state, bound to a relay session id that outlives a
 * leg. A leg the client closes with anything but a parkable code ends its
 * session for good, as the real relay does; frames sent to a session while no
 * leg is bound are lost (they still count in the host's ledger).
 */

const HOST_ID = "host-relink";
const ATTACH_URL = "wss://relay.test/attach";
const EMPTY_AD = new Uint8Array(0);
const STATUS_METHOD = "host.status";
const STREAM_METHOD = "cursor.subscribe";
const RELINK_CLOSE_CODE = 4007;

const statusContract = defineRpcContract({
  method: STATUS_METHOD,
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ payload: z.string().optional() }),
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
    "host.fileTransfer.read": hostRpcRegistry["host.fileTransfer.read"],
  },
);

const streamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({
    "chat.subscribe": hostStreamRpcRegistry["chat.subscribe"],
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
    "loopbackTunnel.openForSession": {
      1: {
        latestMinor: 0,
        versions: { 0: { contract: loopbackTunnelOpenForSessionV10 } },
      },
    },
  });

// ---- The host's RESUME wire encoding: the one place that knows its shape ---- //

function encodeHostResume(
  clientResume: ResumePayload,
  hostReceived: number,
): Uint8Array {
  return encodeResumeFrame(hostReceived, clientResume.attempt);
}

// ---- Fake relay + host ------------------------------------------------------ //

type RelayControl = "host_detached" | "host_attached";

/** What the relay does with one dial, consumed in order from the plan. */
type DialBehavior = "ack" | "swallow" | "never-open" | "refuse";

class Leg implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly params: URLSearchParams;
  /** Every close the client asked for, in order. */
  readonly closes: { readonly code: number; readonly reason: string }[] = [];
  closed = false;
  /** Text frames the client sent on this leg, keepalive pings excluded. */
  readonly textSends: string[] = [];
  /** Binary frames the client put on this leg. */
  binarySends = 0;
  failSends = false;
  started = false;
  admission: (() => boolean) | undefined;
  setDialAdmission(read: () => boolean): void {
    this.admission = read;
  }
  session: HostSession | null = null;

  constructor(
    readonly index: number,
    readonly url: string,
    private readonly relay: FakeRelay,
  ) {
    this.params = new URL(url).searchParams;
  }

  get claim(): string | null {
    return this.params.get("resume");
  }

  send(data: string | Uint8Array): void {
    if (typeof data === "string" && data !== "relay-ping") {
      this.textSends.push(data);
    }
    if (typeof data !== "string") {
      if (this.failSends) {
        throw new Error("send failed");
      }
      this.binarySends += 1;
    }
    this.relay.onClientSend(this, data);
  }

  close(code: number, reason: string): void {
    this.closes.push({ code, reason });
    this.closed = true;
    this.relay.onLegClosed(this, code);
  }

  deliverControl(type: RelayControl): void {
    this.onmessage?.({ type: "text", data: JSON.stringify({ type }) });
  }

  deliverKilled(reason: string): void {
    this.deliverLegEnd("killed", reason);
  }

  deliverLegEnd(type: "killed" | "peer_gone", reason: string): void {
    this.onmessage?.({
      type: "text",
      data: JSON.stringify({ type, reason }),
    });
  }
}

interface HostSession {
  readonly sid: number;
  readonly key: string;
  noise: NoiseSession | null;
  /** The host's own ring and receive count. */
  readonly ledger: ResumeLedger;
  readonly reassembler: ChunkReassembler;
  readonly seqByStream: Map<number, number>;
  readonly streamIds: number[];
  leg: Leg | null;
  expired: boolean;
  queue: Promise<void>;
  /** The host leg is away: frames both ways are lost. */
  hostAway: boolean;
}

interface ClientFrameRecord {
  readonly leg: number;
  readonly type: number;
}

interface PendingRequest {
  readonly session: HostSession;
  readonly streamId: number;
  readonly requestId: string;
}

/**
 * The accepting host's end of one tunnel: the real `TunnelStreamEndpoint`, so
 * the window, credits and framing are the protocol's own. Its frames go out
 * through the host's ring like every host frame, so a resume replays them.
 */
class HostTunnelEnd {
  /** Every slice the client sent, in the order the host read it. */
  readonly received: Uint8Array[] = [];
  readonly faults: string[] = [];
  private readonly endpoint: TunnelStreamEndpoint;

  constructor(
    readonly session: HostSession,
    readonly streamId: number,
    send: (envelope: StreamFrameEnvelope, binary: Uint8Array | null) => void,
  ) {
    this.endpoint = new TunnelStreamEndpoint({
      role: "acceptor",
      sendFrame: send,
      // Written at once: nothing waits in a scheduler on this side.
      outboundDebtBytes: () => 0,
      onData: (bytes) => {
        this.received.push(bytes.slice());
        queueMicrotask(() => {
          this.endpoint.ackConsumed(1);
        });
      },
      onEnd: () => undefined,
      onAccept: () => undefined,
      onFinished: () => undefined,
      onDrain: () => undefined,
      onFault: (reason) => {
        this.faults.push(reason);
      },
    });
  }

  accept(): void {
    this.endpoint.accept();
  }

  write(bytes: Uint8Array): void {
    this.endpoint.write(bytes);
  }

  handleFrame(
    json: Record<string, unknown> | null,
    binary: Uint8Array | null,
  ): void {
    if (
      json === null ||
      typeof json.kind !== "string" ||
      typeof json.hasBinaryPayload !== "boolean"
    ) {
      this.faults.push("not a stream envelope");
      return;
    }
    this.endpoint.handleFrame(
      { ...json, kind: json.kind, hasBinaryPayload: json.hasBinaryPayload },
      binary,
    );
  }
}

class FakeRelay {
  private readonly keys: NoiseKeyPair = generateStaticKeyPair();
  readonly legs: Leg[] = [];
  readonly sessions: HostSession[] = [];
  readonly dialTimes: number[] = [];
  readonly resumeTimes: number[] = [];
  readonly clientFrames: ClientFrameRecord[] = [];
  readonly applicationFrames: {
    streamId: number;
    seq: number;
    qos: number;
    type: number;
    chunked: boolean;
    json: Record<string, unknown> | null;
  }[] = [];
  readonly resumes: ResumePayload[] = [];
  readonly openPayloads: SessionOpenPayload[] = [];
  readonly requestStreamIds: number[] = [];
  readonly pendingRequests: PendingRequest[] = [];
  readonly subscribedStreams: number[] = [];
  private nextSid = 1;
  handshakes = 0;
  /** Behaviour of upcoming dials; an empty plan means `ack`. */
  plan: DialBehavior[] = [];
  /** Every dial opens and is then never acknowledged. */
  swallowAcks = false;
  /** An older relay: the ack carries no `resumeKey`. */
  issueKeys = true;
  /** Claims find no row: the relay answers with a fresh session id. */
  expireRows = false;
  answerPings = true;
  holdUnary = false;
  /** The text a session FATAL carries. */
  fatalReason = "the host said so";
  advertiseCredentialUpdate = false;
  advertiseBodyCompression = false;
  advertiseIdempotency = false;
  autoTick = true;
  /** Tunnel streams wait for their end's `accept()` instead of being accepted on SUBSCRIBE. */
  holdTunnelAccept = false;
  /** The host's end of every tunnel stream, in SUBSCRIBE order. */
  readonly tunnels: HostTunnelEnd[] = [];
  /** Runs in the tick right after a fresh (non-claim) ack. */
  onFreshAck: ((leg: Leg) => void) | null = null;

  get publicKey(): Uint8Array {
    return this.keys.publicKey;
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (url: string): StreamWebSocketLike => {
      const leg = new Leg(this.legs.length, url, this);
      this.legs.push(leg);
      this.dialTimes.push(Date.now());
      const behavior = this.plan.shift() ?? "ack";
      queueMicrotask(() => {
        if (leg.admission?.() === false) return;
        leg.started = true;
        this.openLeg(leg, behavior);
      });
      return leg;
    },
  };

  /** The session the newest leg is bound to. */
  host(): HostSession {
    const session = [...this.sessions]
      .reverse()
      .find((entry) => !entry.expired);
    if (session === undefined) {
      throw new Error("no live host session");
    }
    return session;
  }

  currentLeg(): Leg {
    const leg = this.host().leg;
    if (leg === null) {
      throw new Error("the session has no leg");
    }
    return leg;
  }

  // -- Relay behaviour ----------------------------------------------------- //

  /** The relay drops the session's current leg from its side. */
  dropLeg(code: number, reason: string): void {
    const leg = this.currentLeg();
    leg.closed = true;
    this.onLegClosed(leg, code);
    leg.onclose?.({ code, reason, wasClean: false });
  }

  /** The host leg goes away; the relay says so. */
  hostDetach(): void {
    this.host().hostAway = true;
    this.currentLeg().deliverControl("host_detached");
  }

  hostAttach(): void {
    this.host().hostAway = false;
    this.currentLeg().deliverControl("host_attached");
  }

  onLegClosed(leg: Leg, code: number): void {
    const session = leg.session;
    if (session === null || session.leg !== leg) {
      return;
    }
    session.leg = null;
    // Only a parkable close keeps the row; 1000 ends the session.
    if (code === 1000 || leg.params.get("park") !== "1") {
      session.expired = true;
    }
  }

  onClientSend(leg: Leg, data: string | Uint8Array): void {
    if (typeof data === "string") {
      if (data === "relay-ping" && this.answerPings) {
        queueMicrotask(() => {
          leg.onmessage?.({ type: "text", data: "relay-pong" });
        });
      }
      return;
    }
    const session = leg.session;
    if (session === null || session.leg !== leg || session.hostAway) {
      return;
    }
    session.queue = session.queue
      .then(() => this.handleClientData(leg, session, data))
      .catch((error: unknown) => {
        throw error instanceof Error ? error : new Error(String(error));
      });
  }

  // -- Host behaviour ------------------------------------------------------ //

  async tick(n: number): Promise<void> {
    const session = this.host();
    const streamId = session.streamIds[0];
    if (streamId === undefined) {
      throw new Error("no subscription on this session");
    }
    await this.tickStream(streamId, n);
  }

  /** Sends the same host frame to a chosen subscription on the live session. */
  async tickStream(streamId: number, n: number): Promise<void> {
    const session = this.host();
    if (!session.streamIds.includes(streamId)) {
      throw new Error("the requested stream is not subscribed");
    }
    await this.sendMux(session, {
      type: MuxFrameType.STREAM_FRAME,
      streamId,
      qos: QosClass.INTERACTIVE,
      json: { kind: "tick", n, hasBinaryPayload: false },
      binary: null,
    });
  }

  async endStream(
    streamId: number,
    verdict: "close" | "retry" | "fatal",
  ): Promise<void> {
    await this.sendMux(this.host(), {
      type: verdict === "close" ? MuxFrameType.CLOSE : MuxFrameType.FATAL,
      streamId,
      qos: QosClass.INTERACTIVE,
      json:
        verdict === "close"
          ? null
          : {
              details: {
                code: "INTERNAL_ERROR",
                reason: this.fatalReason,
                incompatibleMethods: null,
                upgradeGuidance: null,
                retryable: verdict === "retry",
              },
            },
      binary: null,
    });
  }

  async respondTo(request: PendingRequest): Promise<void> {
    await this.sendMux(request.session, {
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

  /** A host-sent session FATAL on stream 0, sealed in order like any host frame. */
  async sendSessionFatal(
    code: string,
    retryable: boolean,
    doorReason: string | null,
  ): Promise<void> {
    await this.sendMux(this.host(), {
      type: MuxFrameType.FATAL,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {
        details: {
          code,
          reason: this.fatalReason,
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable,
          ...(doorReason === null ? {} : { doorReason }),
        },
      },
      binary: null,
    });
  }

  /** A frame that passes the AEAD check and that the mux decoder refuses. */
  async sendUndecodable(): Promise<void> {
    await this.sealAndDeliver(this.host(), new Uint8Array([0xff]));
  }

  /** The host's RESUME for `resume`, then the client's gap, resealed. */
  async answerResume(
    session: HostSession,
    resume: ResumePayload,
  ): Promise<void> {
    await this.sealAndDeliver(
      session,
      encodeHostResume(resume, session.ledger.received),
    );
    const gap = session.ledger.gapFrom(resume.received);
    if (gap.kind !== "gap") {
      throw new Error("the fake host cannot recover the client's count");
    }
    for (const plaintext of gap.frames) {
      await this.sealAndDeliver(session, plaintext);
    }
  }

  // -- Plumbing ------------------------------------------------------------ //

  private openLeg(leg: Leg, behavior: DialBehavior): void {
    if (behavior === "never-open" || leg.closed) {
      return;
    }
    if (behavior === "refuse") {
      leg.closed = true;
      leg.onclose?.({ code: 1006, reason: "refused", wasClean: false });
      return;
    }
    leg.onopen?.({ type: "open" });
    const claim = leg.claim;
    let session: HostSession | undefined;
    if (claim !== null && !this.expireRows) {
      session = this.sessions.find(
        (entry) => !entry.expired && `${entry.sid}:${entry.key}` === claim,
      );
    }
    const claimed = session !== undefined;
    if (session === undefined) {
      const sid = this.nextSid;
      this.nextSid += 1;
      session = {
        sid,
        key: `secret-key-${sid}-xyzzy`,
        noise: null,
        ledger: new ResumeLedger(() => undefined),
        reassembler: new ChunkReassembler(undefined),
        seqByStream: new Map(),
        streamIds: [],
        leg: null,
        expired: false,
        queue: Promise.resolve(),
        hostAway: false,
      };
      this.sessions.push(session);
    }
    session.leg = leg;
    leg.session = session;
    if (behavior === "swallow" || this.swallowAcks) {
      return;
    }
    leg.onmessage?.({
      type: "text",
      data: JSON.stringify({
        type: "attach_ack",
        role: "client",
        sid: session.sid,
        ...(this.issueKeys ? { resumeKey: session.key } : {}),
      }),
    });
    if (!claimed) {
      this.onFreshAck?.(leg);
    }
  }

  private async handleClientData(
    leg: Leg,
    session: HostSession,
    data: Uint8Array,
  ): Promise<void> {
    if (session.noise === null) {
      const handshake = await createResponderHandshake(
        this.keys,
        NOISE_PROLOGUE,
      );
      await handshake.readMessage(data);
      const msg1 = await handshake.writeMessage(new Uint8Array(0));
      session.noise = NoiseSession.fromHandshake(
        handshake,
        DEFAULT_REPLAY_WINDOW_SIZE,
      );
      this.handshakes += 1;
      if (session.leg === leg) {
        leg.onmessage?.({ type: "binary", data: msg1 });
      }
      return;
    }
    const plaintext = await session.noise.decrypt(data, EMPTY_AD);
    const frame = decodeMuxFrame(plaintext);
    this.clientFrames.push({ leg: leg.index, type: frame.type });
    session.ledger.receive(plaintext);
    if (frame.type === MuxFrameType.RESUME) {
      const resume = parseResumeFrame(frame);
      if (resume === null) {
        throw new Error("the client sent a malformed RESUME");
      }
      this.resumes.push(resume);
      this.resumeTimes.push(Date.now());
      await this.answerResume(session, resume);
      return;
    }
    const message = session.reassembler.accept(frame);
    if (
      message &&
      (frame.type === MuxFrameType.STREAM_FRAME ||
        frame.type === MuxFrameType.CREDIT)
    ) {
      this.applicationFrames.push({
        streamId: frame.streamId,
        seq: frame.seq,
        qos: frame.qos,
        type: frame.type,
        chunked: frame.chunked,
        json: message.json,
      });
    }
    if (message !== null) {
      await this.handleMessage(session, message);
    }
  }

  private async handleMessage(
    session: HostSession,
    message: ReassembledMessage,
  ): Promise<void> {
    const json = message.json ?? {};
    if (
      message.streamId === SESSION_CONTROL_STREAM_ID &&
      message.type === MuxFrameType.OPEN
    ) {
      this.openPayloads.push(sessionOpenPayloadSchema.parse(json));
      await this.sendMux(session, {
        type: MuxFrameType.OPEN_ACK,
        streamId: SESSION_CONTROL_STREAM_ID,
        qos: QosClass.INTERACTIVE,
        json: {
          manifest: {
            rpc: { [STATUS_METHOD]: { major: 1, minor: 0 } },
            optionalRpc: {},
            stream: buildStreamManifest(
              streamRegistry,
              SERVES_EVERY_INSTALLED_MAJOR,
            ),
          },
          capabilities: [
            SESSION_CAPABILITY_RESUME,
            SESSION_CAPABILITY_TUNNEL_STREAMS,
            ...(this.advertiseIdempotency
              ? [UNARY_CAPABILITY_IDEMPOTENCY_KEY]
              : []),
            ...(this.advertiseCredentialUpdate
              ? [SESSION_CAPABILITY_CREDENTIAL_UPDATE]
              : []),
            ...(this.advertiseBodyCompression
              ? [SESSION_CAPABILITY_BODY_COMPRESSION]
              : []),
          ],
        },
        binary: null,
      });
      return;
    }
    if (message.type === MuxFrameType.SUBSCRIBE) {
      session.streamIds.push(message.streamId);
      this.subscribedStreams.push(message.streamId);
      if (
        typeof json.method === "string" &&
        streamMethodIsTunnel(json.method)
      ) {
        const streamId = message.streamId;
        const tunnel = new HostTunnelEnd(
          session,
          streamId,
          (envelope, binary) => {
            this.sendTunnelFrame(session, streamId, envelope, binary);
          },
        );
        this.tunnels.push(tunnel);
        if (!this.holdTunnelAccept) {
          tunnel.accept();
        }
        return;
      }
      if (this.autoTick) {
        await this.tick(0);
      }
      return;
    }
    if (message.type === MuxFrameType.STREAM_FRAME) {
      this.tunnels
        .find(
          (tunnel) =>
            tunnel.session === session && tunnel.streamId === message.streamId,
        )
        ?.handleFrame(message.json, message.binary);
      return;
    }
    if (message.type === MuxFrameType.REQUEST) {
      this.requestStreamIds.push(message.streamId);
      const request: PendingRequest = {
        session,
        streamId: message.streamId,
        requestId: typeof json.requestId === "string" ? json.requestId : "",
      };
      this.pendingRequests.push(request);
      if (!this.holdUnary) {
        await this.respondTo(request);
      }
    }
  }

  /** A host tunnel frame, sent in order behind everything the host is already doing. */
  private sendTunnelFrame(
    session: HostSession,
    streamId: number,
    envelope: StreamFrameEnvelope,
    binary: Uint8Array | null,
  ): void {
    session.queue = session.queue.then(() =>
      this.sendMux(session, {
        type: MuxFrameType.STREAM_FRAME,
        streamId,
        qos: QosClass.BULK,
        json: { ...envelope },
        binary,
      }),
    );
  }

  private async sendMux(
    session: HostSession,
    message: OutboundMessage,
  ): Promise<void> {
    const source = new OutboundChunkSource(
      message,
      () => {
        const current = session.seqByStream.get(message.streamId) ?? 0;
        session.seqByStream.set(message.streamId, current + 1);
        return current;
      },
      false,
    );
    while (!source.done) {
      const plaintext = encodeMuxFrame(source.nextFrame());
      session.ledger.append(plaintext);
      await this.sealAndDeliver(session, plaintext);
    }
  }

  private async sealAndDeliver(
    session: HostSession,
    plaintext: Uint8Array,
  ): Promise<void> {
    if (session.noise === null) {
      throw new Error("no established noise session");
    }
    const bytes = await session.noise.encrypt(plaintext, EMPTY_AD);
    const leg = session.leg;
    if (session.hostAway || leg === null || leg.closed) {
      return;
    }
    leg.onmessage?.({ type: "binary", data: bytes });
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
  readonly reportDialRefusal: Mock<RemoteSessionEvidence["reportDialRefusal"]>;
  readonly reportDialHostAbsent: Mock<
    RemoteSessionEvidence["reportDialHostAbsent"]
  >;
  readonly reportDialIndeterminate: Mock<
    RemoteSessionEvidence["reportDialIndeterminate"]
  >;
  /** `relay.legs.length` when each refusal was reported. */
  readonly legsAtRefusal: number[];
}

function buildEvidence(relay: FakeRelay): EvidenceSpies {
  const legsAtRefusal: number[] = [];
  const sessionEstablished =
    vi.fn<RemoteSessionEvidence["sessionEstablished"]>();
  const sessionLost = vi.fn<RemoteSessionEvidence["sessionLost"]>();
  const reportDialSuccess = vi.fn<RemoteSessionEvidence["reportDialSuccess"]>();
  const reportDialRefusal = vi.fn<RemoteSessionEvidence["reportDialRefusal"]>();
  const reportDialHostAbsent = vi.fn<
    RemoteSessionEvidence["reportDialHostAbsent"]
  >(() => {
    legsAtRefusal.push(relay.legs.length);
  });
  const reportDialIndeterminate =
    vi.fn<RemoteSessionEvidence["reportDialIndeterminate"]>();
  return {
    evidence: {
      sessionEstablished,
      sessionLost,
      reportDialSuccess,
      reportDialRefusal,
      reportDialHostAbsent,
      reportHostAbsenceEnded:
        vi.fn<RemoteSessionEvidence["reportHostAbsenceEnded"]>(),
      reportDialIndeterminate,
      reportRestartIntent:
        vi.fn<RemoteSessionEvidence["reportRestartIntent"]>(),
      reportFinalStop: vi.fn<RemoteSessionEvidence["reportFinalStop"]>(),
    },
    sessionEstablished,
    sessionLost,
    reportDialSuccess,
    reportDialRefusal,
    reportDialHostAbsent,
    reportDialIndeterminate,
    legsAtRefusal,
  };
}

function hostAuth(
  revalidate: FixtureConfig["revalidate"],
  readBearer: () => string | null,
): RemoteSessionAuth {
  return {
    missingOpenAuthCause: "missing-host-credential",
    readOpenAuth: (attachGrant) => {
      const bearer = readBearer();
      if (bearer === null) return null;
      return {
        bearer,
        authz: { v: 1, grant: attachGrant.grant },
        fingerprint: bearer,
      };
    },
    readCredentialUpdateBearer: readBearer,
    currentFingerprint: readBearer,
    revalidateForReconnect: revalidate,
  };
}

type Session = RemoteSession<VersionedRpcRegistry, VersionedStreamRpcRegistry>;

interface StatusEvent {
  readonly status: StreamConnectionStatus;
  readonly continuity: StreamContinuity;
}

const HELD: StatusEvent = { status: "reconnecting", continuity: "held" };
const CONTINUED: StatusEvent = { status: "open", continuity: "continued" };
const REBUILDING: StatusEvent = { status: "reconnecting", continuity: null };
const OPENED: StatusEvent = { status: "open", continuity: null };

interface Fixture {
  readonly relay: FakeRelay;
  readonly session: Session;
  readonly spies: EvidenceSpies;
  readonly grants: Mock<AttachGrantProvider>;
  readonly stream: IStreamSession;
  /** `n` of every tick the subscription received, in delivery order. */
  readonly ticks: number[];
  /** Every status transition the subscription saw once the session was ready. */
  readonly statuses: StatusEvent[];
  readonly retryCauses: (FatalErrorDetails | null)[];
  readonly readinessLost: Mock<() => void>;
  readonly recovered: Mock<() => void>;
  readonly stopRecoveryObservation: () => void;
  readonly setOpenBearer: (bearer: string | null) => void;
}

const opened: Session[] = [];

function nextAvailabilityRecovery(session: Session): Promise<void> {
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    unsubscribe = session.subscribeAvailabilityRecovered(() => {
      unsubscribe();
      resolve();
    });
  });
}

async function until(condition: () => boolean): Promise<void> {
  await settleNoise();
  if (!condition()) {
    throw new Error("condition was not reached");
  }
}

/** Moves the fake clock, then lets the real async work it started finish. */
async function step(ms: number): Promise<void> {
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

interface FixtureConfig {
  readonly permit?: (operation: {
    readonly kind: string;
    readonly attached: boolean;
    readonly leg: object;
    readonly streamId: number | null;
  }) => boolean;
  readonly probe?: boolean;
  readonly dialDemand?: RemoteDialInterest;
  readonly door?: RemoteSessionAuth["door"];
  readonly issueKeys: boolean;
  readonly advertiseCredentialUpdate?: boolean;
  readonly advertiseBodyCompression?: boolean;
  readonly advertiseIdempotency?: boolean;
  /** The credential revalidation an UNAUTHORIZED session fatal runs, or none. */
  readonly revalidate: (() => Promise<RemoteSessionAuthRecoveryOutcome>) | null;
  readonly identityAdmitted: () => boolean;
}

function observeBackoff(stream: IStreamSession) {
  if (!signalsBackoff(stream)) throw new Error("expected a backoff signal");
  const entered = vi.fn();
  stream.onBackoffEntered(entered);
  return entered;
}

function loseLeg({ relay, session }: Fixture, loss: string) {
  if (loss === "drop") relay.dropLeg(1006, "net");
  else if (loss === "reconnect") session.requestSessionReconnect("reentered");
  else if (loss === "force") session.forceReconnect("reentered");
}

function readyFixture(config: FixtureConfig): Promise<Fixture> {
  return openFixture(config, true);
}

async function openFixture(
  config: FixtureConfig,
  waitForReady: boolean,
): Promise<Fixture> {
  const relay = new FakeRelay();
  relay.issueKeys = config.issueKeys;
  relay.advertiseCredentialUpdate = config.advertiseCredentialUpdate ?? false;
  relay.advertiseBodyCompression = config.advertiseBodyCompression ?? false;
  relay.advertiseIdempotency = config.advertiseIdempotency ?? false;
  const spies = buildEvidence(relay);
  const grants = vi.fn<AttachGrantProvider>(() =>
    Promise.resolve({
      kind: "ok" as const,
      grant: { grant: "grant-jws", expiresInSeconds: 300 },
    }),
  );
  let nextRequestId = 0;
  let openBearer: string | null = "relink-bearer";
  const session: Session = new RemoteSession({
    hostId: HOST_ID,
    showsNobodySignedIn: false,
    attachBaseUrl: ATTACH_URL,
    hostStaticPublicKey: relay.publicKey,
    hostStaticPqPublicKey: null,
    identityAdmitted: config.identityAdmitted,
    permit: config.permit,
    ...(config.dialDemand && { dialDemand: config.dialDemand }),
    grantProvider: grants,
    auth: {
      ...hostAuth(config.revalidate, () => openBearer),
      ...(config.door && { door: config.door }),
    },
    clock: null,
    rpcRegistry,
    streamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `relink-req-${(nextRequestId += 1)}`,
    evidence: spies.evidence,
    onNegotiatedMethods: null,
    servedStreamMajors: {},
    unaryResponseMs: 30_000,
    clientIdentity: {
      kind: "desktop",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: "0.0.0-test",
    },
    livenessProbe: config.probe ? { method: STATUS_METHOD, params: {} } : null,
  });
  opened.push(session);
  const ticks: number[] = [];
  const statuses: StatusEvent[] = [];
  const retryCauses: (FatalErrorDetails | null)[] = [];
  const stream = session.subscribe(STREAM_METHOD, { cursor: null });
  stream.onServerFrame((envelope) => {
    ticks.push(typeof envelope.n === "number" ? envelope.n : -1);
  });
  if (waitForReady) {
    await until(() => session.isReady());
    await until(() => ticks.length === 1);
  }
  stream.onStatusChange((status, _reason, retryCause, continuity) => {
    statuses.push({ status, continuity });
    retryCauses.push(retryCause);
  });
  const readinessLost = vi.fn<() => void>();
  const recovered = vi.fn<() => void>();
  session.subscribeReadinessLost(readinessLost);
  const stopRecoveryObservation =
    session.subscribeAvailabilityRecovered(recovered);
  return {
    relay,
    session,
    spies,
    grants,
    stream,
    ticks,
    statuses,
    retryCauses,
    readinessLost,
    recovered,
    stopRecoveryObservation,
    setOpenBearer: (bearer) => {
      openBearer = bearer;
    },
  };
}

const LIVE: FixtureConfig = {
  issueKeys: true,
  revalidate: null,
  identityAdmitted: () => true,
};

function callStatus(session: Session): Promise<unknown> {
  return session.sendUnary(
    STATUS_METHOD,
    {},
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

/** Every line any console method writes from here on. */
function captureConsole(): string[] {
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
  }
  return logged;
}

/** `sid:key` of the session a fixture's host currently holds. */
function claimOf(session: HostSession): string {
  return `${session.sid}:${session.key}`;
}

/** The resumed session is back: same relay session, one RESUME answered. */
async function untilResumed(fixture: Fixture, resumes: number): Promise<void> {
  await advanceUntil(() => fixture.relay.resumes.length === resumes, 30_000);
  await until(() => fixture.session.isReady());
  await fixture.relay.host().queue;
  await settleNoise();
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Moves the fake clock in five-minute strokes; host traffic keeps the standing watchdog fed. */
async function advanceFeedingHost(
  relay: FakeRelay,
  totalMs: number,
): Promise<void> {
  const stroke = 5 * 60_000;
  for (let elapsed = 0; elapsed < totalMs; elapsed += stroke) {
    await vi.advanceTimersByTimeAsync(Math.min(stroke, totalMs - elapsed));
    await relay.tick(1_000 + elapsed);
    await settleNoise();
  }
}

/** Runs the standing re-auth loop to its mint and holds that mint outstanding. */
async function holdReauthMint(
  fixture: Fixture,
): Promise<Deferred<AttachGrantProvision>> {
  const { relay, grants } = fixture;
  const mint = deferred<AttachGrantProvision>();
  grants.mockImplementationOnce(() => mint.promise);
  await advanceFeedingHost(
    relay,
    CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS,
  );
  expect(grants).toHaveBeenCalledTimes(2);
  return mint;
}

interface HeldDecrypt {
  readonly spy: MockInstance<NoiseChannel["decrypt"]>;
  /** The held frame decodes as it would have. */
  release(): void;
  /** The held frame fails to decode. */
  fail(error: Error): void;
}

/** Holds the client's next inbound decrypt until the test lets it go. */
function holdNextDecrypt(): HeldDecrypt {
  const gate = deferred<void>();
  const spy = vi
    .spyOn(NoiseChannel.prototype, "decrypt")
    .mockImplementationOnce(async function (
      this: NoiseChannel,
      frame: Uint8Array,
    ) {
      await gate.promise;
      return this.decrypt(frame);
    });
  return {
    spy,
    release: () => gate.resolve(undefined),
    fail: (error) => gate.reject(error),
  };
}

const OK_GRANT: AttachGrantProvision = {
  kind: "ok",
  grant: { grant: "late-grant-jws", expiresInSeconds: 300 },
};

/** A real tab's connection as the desktop opens it: a loopback tunnel on the session. */
class ClientTunnel {
  /** Every slice the host sent, in delivery order. */
  readonly received: Uint8Array[] = [];
  readonly resets: HostTunnelResetReason[] = [];
  opens = 0;
  private readonly tunnel: HostTunnel;

  constructor(session: Session) {
    this.tunnel = openHostTunnel(
      session.subscribe("loopbackTunnel.openForSession", {
        port: 5173,
        address: "127.0.0.1",
      }),
      {
        onOpen: () => {
          this.opens += 1;
        },
        onData: (bytes) => {
          this.received.push(bytes.slice());
          queueMicrotask(() => {
            this.tunnel.ackConsumed(1);
          });
        },
        onEnd: () => undefined,
        onDrain: () => undefined,
        onFinished: () => undefined,
        onReset: (reason) => {
          this.resets.push(reason);
        },
      },
    );
  }

  write(bytes: Uint8Array): void {
    this.tunnel.write(bytes);
  }
}

function bytesOf(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 31 + seed) & 0xff);
}

function byteLength(chunks: readonly Uint8Array[]): number {
  return chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(byteLength(chunks));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function onlyTunnel(relay: FakeRelay): HostTunnelEnd {
  const [tunnel, ...others] = relay.tunnels;
  if (tunnel === undefined || others.length > 0) {
    throw new Error(`expected one host tunnel, found ${relay.tunnels.length}`);
  }
  return tunnel;
}

describe("RemoteSession relink on an own-leg loss", () => {
  describe.each([false, true])("release observers (throws=%s)", (throws) => {
    it("reports the host refusal after releasing admission and stays closed", async () => {
      const events: string[] = [];
      const { relay, session } = await readyFixture({
        ...LIVE,
        issueKeys: false,
        door: {
          admitted: () => () => {
            events.push("release");
            if (throws) throw new Error("admission release failed");
          },
          refused: (details) => events.push(details.doorReason ?? "unknown"),
        },
      });

      await relay.sendSessionFatal("UNAUTHORIZED", false, "host_claimed");
      await step(30_000);

      expect(events).toEqual(["release", "host_claimed"]);
      expect(session.terminalFatal()?.doorReason).toBe("host_claimed");
      expect(session.isClosed()).toBe(true);
      expect(relay.openPayloads).toHaveLength(1);
      expect(relay.legs).toHaveLength(1);
    });

    it("retires a suspended leg and reconnects after releasing dial demand", async () => {
      const release = vi.fn<() => void>();
      const { relay, session } = await readyFixture({
        ...LIVE,
        dialDemand: {
          read: () => "interactive",
          subscribe: () => () => {},
          release,
        },
      });
      const suspended = relay.currentLeg();
      let releasedBeforeClose = false;
      release.mockImplementationOnce(() => {
        releasedBeforeClose = !suspended.closed;
        if (throws) throw new Error("dial demand release failed");
      });

      expect(() => suspended.deliverKilled("suspended")).not.toThrow();
      expect(releasedBeforeClose).toBe(true);
      expect(suspended.closed).toBe(true);
      expect(session.isReady()).toBe(false);
      await until(() => session.isReady());
      expect(relay.legs).toHaveLength(2);
      expect(relay.currentLeg()).not.toBe(suspended);
    });
  });

  it("immediately replaces each suspended current leg for a held observer and parks while the host is away", async () => {
    const fixture = await readyFixture(LIVE);
    const { relay, session, spies, statuses } = fixture;
    relay.host().hostAway = true;
    relay.expireRows = true;

    for (let replacement = 1; replacement <= 2; replacement += 1) {
      const absentBefore = spies.reportDialHostAbsent.mock.calls.length;
      relay.onFreshAck = (leg) => {
        relay.host().hostAway = true;
        leg.deliverControl("host_detached");
      };
      const killedAt = Date.now();
      relay.currentLeg().deliverKilled("suspended");

      await until(
        () => spies.reportDialHostAbsent.mock.calls.length === absentBefore + 1,
      );
      expect(relay.dialTimes.at(-1)).toBe(killedAt);
      expect(session.isReady()).toBe(false);
      expect(relay.legs).toHaveLength(replacement + 1);
    }

    const lastParkedLeg = relay.currentLeg();
    await step(RECONNECT_MAX_BACKOFF_MS + 1);
    expect(relay.currentLeg()).toBe(lastParkedLeg);
    relay.onFreshAck = null;
    relay.hostAttach();
    await until(() => session.isReady() && statuses.at(-1)?.status === "open");
    expect(relay.requestStreamIds).toHaveLength(0);
  });

  it("ignores a suspended kill delivered by a retired leg after the replacement is ready", async () => {
    const fixture = await readyFixture(LIVE);
    const { relay, session, grants } = fixture;
    const retiredLeg = relay.currentLeg();
    const retiredMessage = retiredLeg.onmessage;
    if (retiredMessage === null) throw new Error("retired leg has no handler");
    const recovery = nextAvailabilityRecovery(session);

    retiredLeg.deliverKilled("suspended");
    await recovery;
    await until(() => session.isReady());
    const grantsAfterRecovery = grants.mock.calls.length;

    const readinessLosses = fixture.readinessLost.mock.calls.length;
    retiredMessage({
      type: "text",
      data: JSON.stringify({ type: "killed", reason: "suspended" }),
    });
    await settleNoise();

    expect(session.isReady()).toBe(true);
    expect(fixture.readinessLost).toHaveBeenCalledTimes(readinessLosses);
    expect(grants).toHaveBeenCalledTimes(grantsAfterRecovery);
    expect(relay.legs).toHaveLength(2);
  });

  it("does not redial for a zero-reference session after its only sent unkeyed call settles", async () => {
    const fixture = await readyFixture(LIVE);
    const { relay, session, grants, stream, stopRecoveryObservation } = fixture;
    relay.holdUnary = true;
    const request = track(callStatus(session));
    await until(() => relay.pendingRequests.length === 1);
    const retiredLeg = relay.currentLeg();
    const retiredMessage = retiredLeg.onmessage;
    if (retiredMessage === null) throw new Error("retired leg has no handler");
    stream.close();
    stopRecoveryObservation();
    relay.host().hostAway = true;
    retiredLeg.deliverKilled("suspended");
    await until(() => request.settled);

    expect(request.error).toBeInstanceOf(HostTransportFailureError);
    expect(mayHaveReachedHost(request.error)).toBe(true);
    const grantsAtRest = grants.mock.calls.length;
    retiredMessage({
      type: "text",
      data: JSON.stringify({ type: "killed", reason: "suspended" }),
    });
    await settleNoise();
    expect(grants).toHaveBeenCalledTimes(grantsAtRest);
    expect(relay.legs).toHaveLength(1);
  });

  it.each(["start-before-force", "force-before-start"])(
    "%s during suspension loss leaves the next failed grant on its ordinary retry tier",
    async (order) => {
      const { relay, session, grants } = await readyFixture(LIVE);
      // Spend the healthy session's immediate recovery rung before testing the next one.
      relay.currentLeg().deliverKilled("session_reset");
      await advanceUntil(
        () => session.isReady(),
        RECONNECT_INITIAL_BACKOFF_MS * 2,
      );
      const grantsBeforeKill = grants.mock.calls.length;
      const legsBeforeKill = relay.legs.length;
      grants.mockResolvedValueOnce({
        kind: "unavailable",
        detail: "replacement grant unavailable",
        context: "",
      });
      const read = deferred<CallOutcome>();
      session.subscribeReadinessLost(() => {
        if (order === "start-before-force") session.start();
        session.forceReconnect("readiness-lost");
        if (order === "force-before-start") session.start();
        read.resolve(track(callStatus(session)));
      });
      relay.currentLeg().deliverKilled("suspended");
      const outcome = await read.promise;
      await until(() => outcome.settled);
      expect(outcome.error).toBeInstanceOf(RetryableTransportError);
      expect(mayHaveReachedHost(outcome.error)).toBe(false);
      await step(RECONNECT_INITIAL_BACKOFF_MS / 2 - 1);
      expect(grants).toHaveBeenCalledTimes(grantsBeforeKill + 1);
      await advanceUntil(
        () => session.isReady(),
        RECONNECT_INITIAL_BACKOFF_MS * 2,
      );
      expect(grants).toHaveBeenCalledTimes(grantsBeforeKill + 2);
      expect(relay.legs).toHaveLength(legsBeforeKill + 1);
      expect(relay.requestStreamIds).toHaveLength(0);
    },
  );

  it.each(["policy_violation", "future-kill-reason"])(
    "keeps %s behind the full 15-second retry floor",
    async (reason) => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, grants } = fixture;
      const recovery = nextAvailabilityRecovery(session);
      const killedAt = Date.now();
      relay.currentLeg().deliverKilled(reason);
      const grantsBeforeDelay = grants.mock.calls.length;

      await step(RECONNECT_MAX_BACKOFF_MS / 2 - 1);
      expect(relay.legs).toHaveLength(1);
      expect(grants).toHaveBeenCalledTimes(grantsBeforeDelay);

      await advanceUntil(
        () => session.isReady(),
        RECONNECT_MAX_BACKOFF_MS + 1_000,
      );
      await recovery;
      expect(relay.legs).toHaveLength(2);
      expect(grants).toHaveBeenCalledTimes(grantsBeforeDelay + 1);
      expect(
        (relay.dialTimes[1] ?? killedAt) - killedAt,
      ).toBeGreaterThanOrEqual(RECONNECT_MAX_BACKOFF_MS / 2);
    },
  );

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

  it("rejects a batched read before sending a frame to a peer without the method", async () => {
    const { relay, session } = await readyFixture(LIVE);
    const { manifest } = relay.openPayloads[0];
    const method = "host.fileTransfer.read";
    expect(manifest.optionalRpc[method]).toEqual({ major: 1, minor: 0 });
    expect(manifest.rpc[method]).toBeUndefined();
    const leg = relay.currentLeg();
    const sent = leg.binarySends;
    await expect(
      session.sendUnary(
        method,
        {
          epicId: "epic",
          sourcePath: "/source",
          reads: [{ relativePath: "file", offset: 0, length: 1 }],
        },
        null,
        null,
        null,
        undefined,
        false,
        null,
      ),
    ).rejects.toMatchObject({ code: "E_HOST_UNSUPPORTED", method });
    await settleNoise();
    expect(leg.binarySends).toBe(sent);
  });

  describe("entry paths keep the session and claim it back", () => {
    interface EntryPath {
      readonly name: string;
      readonly trigger: (fixture: Fixture) => Promise<void>;
      /** The code the client closed the old leg with, or null if it did not. */
      readonly closedWith: number | null;
      readonly prev: string;
    }

    const paths: EntryPath[] = [
      {
        name: "a socket close",
        trigger: (fixture) => {
          fixture.relay.dropLeg(1006, "net");
          return Promise.resolve();
        },
        closedWith: null,
        prev: "1006:net",
      },
      {
        name: "a relay close whose reason is outside the old mirror",
        trigger: (fixture) => {
          fixture.relay.dropLeg(1012, "Session Superseded!");
          return Promise.resolve();
        },
        closedWith: null,
        prev: "1012:session-superseded",
      },
      {
        name: "a socket error",
        trigger: (fixture) => {
          fixture.relay.currentLeg().onerror?.({ message: "boom" });
          return Promise.resolve();
        },
        closedWith: 4005,
        prev: "4005:relay-socket-error",
      },
      {
        name: "the relay socket failing on missed pongs",
        trigger: async (fixture) => {
          fixture.relay.answerPings = false;
          await advanceUntil(() => fixture.relay.legs.length >= 2, 180_000);
        },
        closedWith: 4004,
        prev: "4004:relay-missed-pongs",
      },
      {
        name: "forceReconnect",
        trigger: (fixture) => {
          fixture.session.forceReconnect("test");
          return Promise.resolve();
        },
        closedWith: RELINK_CLOSE_CODE,
        prev: "4007:relay-relink",
      },
      {
        name: "requestSessionReconnect",
        trigger: (fixture) => {
          fixture.session.requestSessionReconnect("test");
          return Promise.resolve();
        },
        closedWith: RELINK_CLOSE_CODE,
        prev: "4007:relay-relink",
      },
      {
        name: "a failed send",
        trigger: async (fixture) => {
          fixture.relay.currentLeg().failSends = true;
          void callStatus(fixture.session).catch(() => undefined);
          await vi.advanceTimersByTimeAsync(0);
        },
        closedWith: RELINK_CLOSE_CODE,
        prev: "4007:relay-relink",
      },
    ];

    it.each(paths)(
      "$name",
      async ({ trigger, closedWith, prev }) => {
        const fixture = await readyFixture(LIVE);
        const { relay, session } = fixture;
        const first = relay.legs[0];
        const held = relay.host();
        expect(first?.params.get("park")).toBe("1");
        expect(first?.params.has("resume")).toBe(false);
        expect(first?.params.has("prev")).toBe(false);

        await trigger(fixture);
        await advanceUntil(() => relay.legs.length === 2, 30_000);
        await untilResumed(fixture, 1);

        const claim = relay.legs[1];
        expect(claim?.claim).toBe(claimOf(held));
        expect(claim?.params.get("park")).toBe("1");
        expect(claim?.params.get("prev")).toBe(prev);
        const codes = first?.closes.map((close) => close.code) ?? [];
        expect(codes).not.toContain(1000);
        if (closedWith === null) {
          expect(codes).toEqual([]);
        } else {
          expect(codes).toContain(closedWith);
        }
        expect(relay.handshakes).toBe(1);
        expect(relay.sessions).toHaveLength(1);
        expect(relay.subscribedStreams).toHaveLength(1);
        await relay.tick(1);
        await until(() => fixture.ticks.length >= 2);
        expect(fixture.ticks.slice(0, 2)).toEqual([0, 1]);
        expect(session.isReady()).toBe(true);
      },
      240_000,
    );
  });

  describe("a redial request during an attach grant mint", () => {
    it("does not remember a wake for the failure that is still in flight", async () => {
      const fixture = await readyFixture({ ...LIVE, issueKeys: false });
      const { relay, session, grants } = fixture;
      const pendingGrant: {
        resolve: ((provision: AttachGrantProvision) => void) | null;
      } = { resolve: null };
      grants.mockImplementationOnce(
        () =>
          new Promise<AttachGrantProvision>((resolve) => {
            pendingGrant.resolve = resolve;
          }),
      );

      session.forceReconnect("test");
      await step(0);
      expect(grants).toHaveBeenCalledTimes(2);
      const legsBeforeRetry = relay.legs.length;

      session.redialIfWaiting("user-retry");
      expect(relay.legs).toHaveLength(legsBeforeRetry);
      const resolveGrant = pendingGrant.resolve;
      if (resolveGrant === null)
        throw new Error("the grant mint was never asked");
      resolveGrant({
        kind: "unavailable",
        detail: "the in-flight grant request failed",
        context: "",
      });
      await step(0);
      await step(250);

      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.legs).toHaveLength(legsBeforeRetry);
    });
  });

  it("publishes a fresh dial's unavailable grant retry cause to streams", async () => {
    // No key, so the loss rebuilds: the next mint is a fresh dial's, not a claim's.
    const fixture = await readyFixture({ ...LIVE, issueKeys: false });
    const { grants, session } = fixture;
    const retryCause: FatalErrorDetails = {
      code: "TEAM_MEMBERSHIP_UNAVAILABLE",
      reason: "Team membership could not be checked",
      retryable: true,
      incompatibleMethods: null,
      upgradeGuidance: null,
    };
    grants.mockImplementationOnce(() =>
      Promise.resolve({
        kind: "unavailable",
        detail: "team membership lookup temporarily unavailable",
        context: "",
        retryCause,
      }),
    );

    session.forceReconnect("fresh-dial-retry-cause");
    await step(0);

    expect(grants).toHaveBeenCalledTimes(2);
    expect(fixture.statuses).toEqual([REBUILDING, REBUILDING]);
    expect(fixture.retryCauses).toEqual([null, retryCause]);
  });

  describe("the claim is answered with the same session id", () => {
    // Six refused claims reach the capped rung. With jitter pinned halfway,
    // the ordinary delay is 22.5 seconds and the shortened one is 750 ms.
    const capped = { refusedClaims: 6, fixture: null };

    interface CompressedRefusalConfig {
      readonly finalBearer: string | null;
      readonly refusedClaims: number;
      readonly fixture: Fixture | null;
    }

    async function queueCompressedCredentialRefusal(
      config: CompressedRefusalConfig,
    ): Promise<{ readonly fixture: Fixture; readonly held: HostSession }> {
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      const fixture =
        config.fixture ??
        (await readyFixture({
          ...LIVE,
          advertiseCredentialUpdate: true,
          advertiseBodyCompression: true,
        }));
      const { relay, session, grants } = fixture;
      const held = relay.host();
      relay.plan = [
        ...Array.from(
          { length: config.refusedClaims },
          () => "refuse" as const,
        ),
        "ack",
      ];
      let renewals = 0;
      grants.mockImplementation(() => {
        if (renewals <= config.refusedClaims) {
          renewals += 1;
          fixture.setOpenBearer(`${"example".repeat(720)}${renewals}`);
          // Mint and store announcement both queue while the claim holds
          // the scheduler. A later rotation cannot rewrite the compressed seq.
          session.notifyBearerRotated();
          session.notifyBearerRotated();
          if (renewals === config.refusedClaims + 1) {
            fixture.setOpenBearer(config.finalBearer);
          }
        }
        return Promise.resolve(OK_GRANT);
      });
      const nextResumeCount = relay.resumes.length + 1;
      relay.dropLeg(1006, "test outage");
      await advanceUntil(
        () => relay.resumes.length === nextResumeCount,
        120_000,
      );
      await held.queue;
      await settleNoise();
      return { fixture, held };
    }

    it("rebuilds promptly when a compressed credential update changed during a claim", async () => {
      const { fixture, held } = await queueCompressedCredentialRefusal({
        finalBearer: "current-replacement-token",
        ...capped,
      });
      const { relay, session, statuses, grants } = fixture;
      const resumedAt = relay.resumeTimes[0] ?? -1;
      await advanceUntil(
        () => relay.openPayloads.length === 2 && session.isReady(),
        30_000,
      );
      await until(() => fixture.ticks.length === 2);

      const updatesOnWire = relay.clientFrames.filter(
        ({ type }) => type === MuxFrameType.CREDENTIAL_UPDATE,
      );
      expect(statuses).toContainEqual(CONTINUED);
      expect(updatesOnWire).toHaveLength(0);
      expect(relay.legs).toHaveLength(9);
      expect(relay.openPayloads[1]?.bearer).toBe("current-replacement-token");
      expect(relay.legs[7]?.claim).toBe(claimOf(held));
      expect(relay.legs[8]?.claim).toBeNull();
      expect((relay.dialTimes[8] ?? -1) - resumedAt).toBe(750);
      expect(relay.subscribedStreams).toHaveLength(2);
      expect(grants).toHaveBeenCalledTimes(9);
    });

    it("waits while the credential is missing, then collapses a renewal burst to one fresh attach", async () => {
      const { fixture } = await queueCompressedCredentialRefusal({
        finalBearer: null,
        ...capped,
      });
      const { relay, session, grants } = fixture;
      const legsWhileMissing = relay.legs.length;
      const grantsWhileMissing = grants.mock.calls.length;
      session.notifyBearerRotated();
      await step(2_000);
      expect(relay.legs).toHaveLength(legsWhileMissing);
      expect(grants).toHaveBeenCalledTimes(grantsWhileMissing);

      fixture.setOpenBearer("renewed-current-token");
      const announcedAt = Date.now();
      session.notifyBearerRotated();
      session.notifyBearerRotated();
      fixture.setOpenBearer("current-at-dial");
      session.notifyBearerRotated();
      await advanceUntil(
        () => relay.openPayloads.length === 2 && session.isReady(),
        5_000,
      );

      expect(relay.legs).toHaveLength(legsWhileMissing + 1);
      expect(relay.legs.at(-1)?.claim).toBeNull();
      expect((relay.dialTimes[legsWhileMissing] ?? -1) - announcedAt).toBe(750);
      expect(relay.openPayloads[1]?.bearer).toBe("current-at-dial");
      expect(
        relay.clientFrames.filter(
          ({ type }) => type === MuxFrameType.CREDENTIAL_UPDATE,
        ),
      ).toHaveLength(0);
    });

    it("does not revive a closed session during the early retry delay", async () => {
      const { fixture } = await queueCompressedCredentialRefusal({
        ...capped,
        finalBearer: "available",
      });
      const { session, relay, grants } = fixture;
      const legs = relay.legs.length;
      const attempts = grants.mock.calls.length;
      session.close();
      session.notifyBearerRotated();
      await step(RECONNECT_MAX_BACKOFF_MS + 1);
      expect(relay.legs).toHaveLength(legs);
      expect(grants).toHaveBeenCalledTimes(attempts);
    });

    it("keeps missing credentials from sending OPEN on the ordinary fallback", async () => {
      const { fixture } = await queueCompressedCredentialRefusal({
        finalBearer: null,
        ...capped,
      });
      const { relay, session } = fixture;
      const legsBeforeFallback = relay.legs.length;
      const grantsBeforeFallback = fixture.grants.mock.calls.length;
      await step(12_000);
      expect(fixture.grants).toHaveBeenCalledTimes(grantsBeforeFallback);
      await step(18_000);
      session.notifyBearerRotated();

      expect(relay.legs).toHaveLength(legsBeforeFallback + 1);
      expect(relay.openPayloads).toHaveLength(1);
      expect(fixture.grants).toHaveBeenCalledTimes(grantsBeforeFallback + 1);
      expect(session.isClosed()).toBe(false);
    });

    it("withdrawal during the collapsed delay prevents OPEN and close ignores a stale renewal", async () => {
      const { fixture } = await queueCompressedCredentialRefusal({
        finalBearer: null,
        ...capped,
      });
      const { relay, session, grants } = fixture;
      const before = grants.mock.calls.length;
      fixture.setOpenBearer("temporary-replacement-token");
      session.notifyBearerRotated();
      fixture.setOpenBearer(null);
      session.notifyBearerRotated();
      await step(1_000);

      expect(relay.openPayloads).toHaveLength(1);
      expect(grants).toHaveBeenCalledTimes(before + 1);
      const dialsAfterWithdrawal = relay.legs.length;
      const grantsAfterWithdrawal = grants.mock.calls.length;
      session.close();
      fixture.setOpenBearer("stale-after-close");
      session.notifyBearerRotated();
      await step(RECONNECT_MAX_BACKOFF_MS + 1);

      expect(relay.legs).toHaveLength(dialsAfterWithdrawal);
      expect(grants).toHaveBeenCalledTimes(grantsAfterWithdrawal);
      expect(relay.openPayloads).toHaveLength(1);
    });

    it("spends the quick retry once, then restores it only after a stable-ready interval", async () => {
      const { fixture } = await queueCompressedCredentialRefusal({
        finalBearer: "current-replacement-token",
        ...capped,
      });
      const { relay, session, grants } = fixture;
      await advanceUntil(
        () => relay.openPayloads.length === 2 && session.isReady(),
        5_000,
      );

      const secondOutageAt = Date.now();
      const resumesBeforeSecond = relay.resumes.length;
      const legsBeforeSecond = relay.legs.length;
      const grantsBeforeSecondDrop = grants.mock.calls.length;
      await queueCompressedCredentialRefusal({
        finalBearer: "second-current-token",
        refusedClaims: 0,
        fixture,
      });
      expect(relay.resumeTimes[resumesBeforeSecond]).toBeGreaterThanOrEqual(
        secondOutageAt + 20_000,
      );
      expect(relay.legs.length).toBe(legsBeforeSecond + 1);
      await step(12_000);
      const grantsAfterSecondResume = grants.mock.calls.length;
      expect(grantsAfterSecondResume).toBe(grantsBeforeSecondDrop + 1);

      await advanceUntil(
        () => relay.openPayloads.length === 3 && session.isReady(),
        18_000,
      );
      expect(
        (relay.dialTimes[legsBeforeSecond + 1] ?? -1) -
          (relay.resumeTimes[resumesBeforeSecond] ?? -1),
      ).toBe(22_500);
      await step(RECONNECT_STABLE_RESET_MS + 1);

      const thirdOutageAt = Date.now();
      const legsBeforeStableRetry = relay.legs.length;
      const resumesBeforeStableRetry = relay.resumes.length;
      await queueCompressedCredentialRefusal({
        finalBearer: "after-stable-token",
        refusedClaims: 6,
        fixture,
      });
      expect(relay.dialTimes[legsBeforeStableRetry]).toBe(
        thirdOutageAt + RECONNECT_FIRST_SPREAD_MS / 2,
      );
      await advanceUntil(
        () => relay.openPayloads.length === 4 && session.isReady(),
        10_000,
      );

      expect(relay.legs.length).toBe(legsBeforeStableRetry + 8);
      expect(
        (relay.dialTimes[legsBeforeStableRetry + 7] ?? -1) -
          (relay.resumeTimes[resumesBeforeStableRetry] ?? -1),
      ).toBe(750);
    });

    class DialDemand implements RemoteDialInterest {
      private readonly listeners = new Set<() => void>();
      private chat: boolean;
      held = false;

      constructor(chat: boolean) {
        this.chat = chat;
      }

      readonly read = (): "interactive" | "background" | "waiting" =>
        this.chat ? "interactive" : this.held ? "background" : "waiting";

      readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      };

      private notify(): void {
        for (const callback of this.listeners) callback();
      }

      readonly request = vi.fn(() => {
        if (this.held || this.chat) return;
        this.held = true;
        this.notify();
      });

      readonly release = (): void => {
        if (!this.held) return;
        this.held = false;
        this.notify();
      };

      leaveChat(feedClaimed: boolean): void {
        this.chat = false;
        this.held = feedClaimed;
        this.notify();
      }
    }

    it.each(["feed", "chat"])(
      "releases the %s claim within the readiness mask",
      async (owner) => {
        const dialDemand = new DialDemand(owner === "chat");
        const fixture = await readyFixture({ ...LIVE, dialDemand });
        const { relay, session, grants } = fixture;
        relay.dropLeg(1006, "net");
        await untilResumed(fixture, 1);
        dialDemand.request.mockClear();
        expect(dialDemand.held).toBe(false);
        dialDemand.leaveChat(false);
        expect(dialDemand.request).not.toHaveBeenCalled();
        expect(session.isHostAttached()).toBe(true);
        expect(grants).toHaveBeenCalledTimes(2);
        expect(relay.handshakes).toBe(1);
        expect(relay.subscribedStreams).toHaveLength(1);
      },
    );

    it("yields a claimed slot on detach during RESUME and requests again for a new leg", async () => {
      const dialDemand = new DialDemand(false);
      const { relay, grants } = await readyFixture({ ...LIVE, dialDemand });
      const decrypt = holdNextDecrypt();
      relay.dropLeg(1006, "net");
      await advanceUntil(() => decrypt.spy.mock.calls.length > 0, 5_000);
      expect(relay.resumes).toHaveLength(1);
      expect(dialDemand.held).toBe(true);
      relay.hostDetach();
      await until(() => !dialDemand.held);
      decrypt.release();
      await settleNoise();
      expect(grants).toHaveBeenCalledTimes(2);
      dialDemand.request.mockClear();
      relay.dropLeg(1006, "lost while waiting for host");
      await advanceUntil(() => grants.mock.calls.length === 3, 30_000);
      expect(dialDemand.request).toHaveBeenCalledTimes(1);
    });

    it("yields a new feed slot when adopting a detached ordinary leg after mask expiry", async () => {
      const dialDemand = new DialDemand(true);
      const fixture = await readyFixture({ ...LIVE, dialDemand });
      fixture.relay.hostDetach();
      await step(RESUME_MASK_MS);
      expect(fixture.session.isReady()).toBe(false);
      dialDemand.leaveChat(true);
      expect(dialDemand.held).toBe(false);
      fixture.relay.hostAttach();
      await untilResumed(fixture, 1);
      expect(fixture.grants).toHaveBeenCalledTimes(1);
    });

    it("keeps streams held when a claim grant is unavailable inside the resume mask", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const held = relay.host();
      const retryGrant = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() =>
        Promise.resolve({
          kind: "unavailable",
          detail: "authn temporarily unavailable",
          context: "",
        }),
      );
      grants.mockImplementationOnce(() => retryGrant.promise);

      relay.dropLeg(1006, "net");
      await advanceUntil(() => grants.mock.calls.length >= 3, 5_000);
      await step(RESUME_MASK_MS);
      expect(fixture.statuses.at(-1)).toEqual(HELD);
      retryGrant.resolve(OK_GRANT);
      await untilResumed(fixture, 1);

      expect(relay.legs[1]?.claim).toBe(claimOf(held));
      expect(relay.handshakes).toBe(1);
      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      expect(fixture.ticks).toEqual([0]);
    });

    it("keeps streams held when a claim grant with a retry cause fails after the resume mask", async () => {
      // The first redial's spread drawn at zero: it is due at once.
      vi.spyOn(Math, "random").mockReturnValue(0);
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const held = relay.host();
      const pendingGrant = deferred<AttachGrantProvision>();
      const retryCause: FatalErrorDetails = {
        code: "TEAM_MEMBERSHIP_UNAVAILABLE",
        reason: "Team membership could not be checked",
        retryable: true,
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      grants.mockImplementationOnce(() => pendingGrant.promise);

      relay.dropLeg(1006, "net");
      await step(0);
      expect(grants).toHaveBeenCalledTimes(2);
      await step(RESUME_MASK_MS);
      expect(fixture.statuses).toEqual([HELD]);

      pendingGrant.resolve({
        kind: "unavailable",
        detail: "team membership lookup temporarily unavailable",
        context: "",
        retryCause,
      });
      await untilResumed(fixture, 1);

      expect(relay.legs[1]?.claim).toBe(claimOf(held));
      expect(relay.handshakes).toBe(1);
      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      expect(fixture.ticks).toEqual([0]);
    });

    it("publishes a failed claim mint's retry cause to a stream that has not opened, which is still held", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants, session } = fixture;
      relay.autoTick = false;
      const unopened = session.subscribe(STREAM_METHOD, { cursor: null });
      const unopenedEvents: {
        readonly status: StreamConnectionStatus;
        readonly continuity: StreamContinuity;
        readonly retryCause: FatalErrorDetails | null;
      }[] = [];
      unopened.onStatusChange((status, _reason, retryCause, continuity) => {
        unopenedEvents.push({ status, continuity, retryCause });
      });
      await until(() => relay.subscribedStreams.length === 2);
      expect(unopened.hasSentOpenRequest()).toBe(true);
      expect(unopenedEvents).toEqual([]);

      const retryGrant = deferred<AttachGrantProvision>();
      const retryCause: FatalErrorDetails = {
        code: "TEAM_MEMBERSHIP_UNAVAILABLE",
        reason: "Team membership could not be checked",
        retryable: true,
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      grants.mockImplementationOnce(() =>
        Promise.resolve({
          kind: "unavailable",
          detail: "team membership lookup temporarily unavailable",
          context: "",
          retryCause,
        }),
      );
      grants.mockImplementationOnce(() => retryGrant.promise);

      relay.dropLeg(1006, "net");
      await advanceUntil(() => grants.mock.calls.length >= 3, 5_000);
      await step(RESUME_MASK_MS);

      expect(fixture.statuses).toEqual([HELD]);
      expect(unopenedEvents).toContainEqual({
        status: "reconnecting",
        continuity: "held",
        retryCause,
      });
      expect(unopenedEvents.map((event) => event.continuity)).not.toContain(
        null,
      );
      retryGrant.resolve(OK_GRANT);
      await untilResumed(fixture, 1);

      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      expect(fixture.ticks).toEqual([0]);

      const streamId = relay.subscribedStreams[1];
      if (streamId === undefined) {
        throw new Error("the unopened stream was never subscribed");
      }
      const unopenedFrames: number[] = [];
      unopened.onServerFrame((envelope) => {
        unopenedFrames.push(typeof envelope.n === "number" ? envelope.n : -1);
      });
      await relay.tickStream(streamId, 7);
      await until(() => unopenedFrames.length === 1);

      expect(unopenedEvents.at(-1)).toMatchObject({
        status: "open",
        continuity: null,
      });
      expect(unopened.getNegotiatedSchemaVersion()).toEqual({
        major: 1,
        minor: 0,
      });
      expect(unopenedFrames).toEqual([7]);
    });

    it("resolves an in-flight unary and keeps a held-open stream's frame order, numbering attempts per session across legs", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      // A host-leg exchange first: attempt 1.
      relay.hostDetach();
      await step(500);
      relay.hostAttach();
      await untilResumed(fixture, 1);

      relay.holdUnary = true;
      const call = track(callStatus(session));
      await until(() => relay.pendingRequests.length === 1);
      relay.dropLeg(1006, "net");
      await relay.tick(1);
      const [request] = relay.pendingRequests;
      if (request === undefined) {
        throw new Error("the unary never reached the host");
      }
      await relay.respondTo(request);

      await advanceUntil(() => relay.legs.length === 2, 30_000);
      await untilResumed(fixture, 2);
      await until(() => call.settled && fixture.ticks.length === 2);
      await relay.tick(2);
      await until(() => fixture.ticks.length === 3);

      expect(call.value).toEqual({ ready: true });
      expect(fixture.ticks).toEqual([0, 1, 2]);
      expect(relay.resumes.map((resume) => resume.attempt)).toEqual([1, 2]);
      expect(relay.handshakes).toBe(1);
      expect(relay.subscribedStreams).toHaveLength(1);
      expect(fixture.statuses).toEqual([]);
      expect(session.isReady()).toBe(true);
    });
  });

  describe("a stream that has not opened, across a relink", () => {
    function subscribeUnopened(fixture: Fixture): {
      readonly stream: IStreamSession;
      readonly events: StatusEvent[];
    } {
      fixture.relay.autoTick = false;
      const stream = fixture.session.subscribe(STREAM_METHOD, { cursor: null });
      const events: StatusEvent[] = [];
      stream.onStatusChange((status, _reason, _retryCause, continuity) => {
        events.push({ status, continuity });
      });
      return { stream, events };
    }

    it("turns it with a plain reconnecting once the relink outlasts the opening budget, and leaves the open stream held", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const unopened = subscribeUnopened(fixture);
      await until(() => relay.subscribedStreams.length === 2);
      grants.mockImplementation(() =>
        Promise.resolve({
          kind: "unavailable",
          detail: "authn temporarily unavailable",
          context: "",
        }),
      );

      relay.dropLeg(1006, "net");
      await step(RESUME_HOLD_MS - 1_000);
      expect(unopened.events.length).toBeGreaterThan(0);
      expect(
        unopened.events.every((event) => event.continuity === "held"),
      ).toBe(true);

      await step(2_000);
      expect(unopened.events.at(-1)).toEqual(REBUILDING);
      // A later failed mint of the same relink does not hold it again.
      const atBudget = unopened.events.length;
      await advanceUntil(() => unopened.events.length > atBudget, 60_000);
      expect(
        unopened.events.slice(atBudget).map((event) => event.continuity),
      ).not.toContain("held");
      expect(fixture.statuses).toEqual([HELD]);
    });

    it("opens it on its first frame when the relink resumes after the budget turned it", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const unopened = subscribeUnopened(fixture);
      await until(() => relay.subscribedStreams.length === 2);
      grants.mockImplementation(() =>
        Promise.resolve({
          kind: "unavailable",
          detail: "authn temporarily unavailable",
          context: "",
        }),
      );

      relay.dropLeg(1006, "net");
      await step(RESUME_HOLD_MS + 1_000);
      expect(unopened.events.at(-1)).toEqual(REBUILDING);
      grants.mockImplementation(() => Promise.resolve(OK_GRANT));
      await untilResumed(fixture, 1);

      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      const streamId = relay.subscribedStreams[1];
      if (streamId === undefined) {
        throw new Error("the unopened stream was never subscribed");
      }
      const frames: number[] = [];
      unopened.stream.onServerFrame((envelope) => {
        frames.push(typeof envelope.n === "number" ? envelope.n : -1);
      });
      await relay.tickStream(streamId, 7);
      await until(() => frames.length === 1);
      expect(frames).toEqual([7]);
      expect(unopened.events.at(-1)).toEqual(OPENED);
    });

    it("keeps it waiting through a short relink that resumes, past the budget too, until its first frame opens it", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const unopened = subscribeUnopened(fixture);
      await until(() => relay.subscribedStreams.length === 2);
      const retryGrant = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() =>
        Promise.resolve({
          kind: "unavailable",
          detail: "authn temporarily unavailable",
          context: "",
        }),
      );
      grants.mockImplementationOnce(() => retryGrant.promise);

      relay.dropLeg(1006, "net");
      await advanceUntil(() => grants.mock.calls.length >= 3, 5_000);
      retryGrant.resolve(OK_GRANT);
      await untilResumed(fixture, 1);
      await step(RESUME_HOLD_MS + 1_000);

      expect(unopened.events.map((event) => event.continuity)).not.toContain(
        null,
      );
      const streamId = relay.subscribedStreams[1];
      if (streamId === undefined) {
        throw new Error("the unopened stream was never subscribed");
      }
      const frames: number[] = [];
      unopened.stream.onServerFrame((envelope) => {
        frames.push(typeof envelope.n === "number" ? envelope.n : -1);
      });
      await relay.tickStream(streamId, 7);
      await until(() => frames.length === 1);
      expect(frames).toEqual([7]);
      expect(unopened.events.at(-1)).toEqual(OPENED);
    });
  });

  describe("the claim is answered with a different session id", () => {
    it("rebuilds on the leg it just opened: one extra socket, one extra grant, a handshake there, never closed", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, grants } = fixture;
      relay.holdUnary = true;
      const call = track(callStatus(session));
      await until(() => relay.pendingRequests.length === 1);
      expect(grants).toHaveBeenCalledTimes(1);

      relay.expireRows = true;
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);
      await until(() => session.isReady());

      expect(relay.legs).toHaveLength(2);
      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.sessions).toHaveLength(2);
      expect(relay.legs[1]?.session).toBe(relay.host());
      expect(relay.legs[1]?.closes).toEqual([]);
      expect(call.settled).toBe(true);
      expect(call.error).toBeInstanceOf(HostTransportFailureError);
      expect(fixture.statuses).toEqual([REBUILDING, OPENED]);
      expect(relay.subscribedStreams).toHaveLength(2);
      expect(relay.resumes).toEqual([]);
    });

    it("takes control frames that arrive while the Noise channel is begun after the ack, in order", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, spies } = fixture;
      relay.expireRows = true;
      relay.onFreshAck = (leg) => {
        leg.deliverControl("host_detached");
        leg.closed = true;
        relay.onLegClosed(leg, 1006);
        leg.onclose?.({ code: 1006, reason: "gone", wasClean: false });
      };

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length >= 3, 30_000);

      // The detach took effect (a no-host refusal) before the close redialled.
      const refusalIds = spies.reportDialHostAbsent.mock.calls.map(
        ([, attemptId]) => attemptId,
      );
      const noHost = refusalIds.findIndex((id) => /-no-host-\d+$/.test(id));
      expect(noHost).toBeGreaterThanOrEqual(0);
      expect(spies.legsAtRefusal[noHost]).toBe(2);
      // The close took effect too: a full attach, not a claim.
      expect(relay.legs[2]?.params.has("resume")).toBe(false);
      expect(relay.legs[2]?.params.get("park")).toBe("1");
    });

    it("closes the adopted socket and runs nothing when the session is closed while the Noise channel is begun", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      relay.expireRows = true;
      relay.onFreshAck = () => {
        session.close();
      };

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length >= 2, 30_000);
      await until(() => relay.legs[1]?.closed === true);
      await step(60_000);

      expect(relay.legs).toHaveLength(2);
      expect(relay.handshakes).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    // The two ways the identity goes while the rebuild's channel is begun:
    // the cache withdraws a superseded session at once, and a registry refusal
    // closes nothing, so only the check before the leg is installed meets it.
    it.each([
      { how: "its session is superseded", withdrawn: true },
      { how: "the identity is refused", withdrawn: false },
    ])(
      "ends the adopted leg withheld when $how during the begin",
      async ({ withdrawn }) => {
        let admitted = true;
        const fixture = await readyFixture({
          ...LIVE,
          identityAdmitted: () => admitted,
        });
        const { relay, session, spies } = fixture;
        relay.expireRows = true;
        const begun = deferred<void>();
        const release = deferred<void>();
        const begin = NoiseChannel.begin.bind(NoiseChannel);
        vi.spyOn(NoiseChannel, "begin").mockImplementationOnce(async (s, k) => {
          const channel = await begin(s, k);
          begun.resolve();
          await release.promise;
          return channel;
        });

        relay.dropLeg(1006, "net");
        await advanceUntil(() => relay.legs.length === 2, 30_000);
        await begun.promise;
        const adopted = relay.legs[1];
        // Queued behind the rebuild, to be replayed once the leg is installed.
        adopted?.deliverControl("host_detached");
        admitted = false;
        if (withdrawn) {
          session.withdrawUnadmittedLeg();
          expect(adopted?.closes).toHaveLength(1);
        }
        release.resolve();
        // Past one park report interval.
        await step(NOISE_HANDSHAKE_TIMEOUT_MS + 1_000);

        expect(adopted?.closes).toHaveLength(1);
        expect(adopted?.binarySends).toBe(0);
        expect(relay.handshakes).toBe(1);
        expect(relay.openPayloads).toHaveLength(1);
        expect(spies.reportDialHostAbsent).not.toHaveBeenCalled();
        expect(relay.legs).toHaveLength(2);
      },
    );

    it("wipes the channel begun for an adoption the session closed under", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      relay.expireRows = true;
      const begin = NoiseChannel.begin.bind(NoiseChannel);
      const begun: NoiseChannel[] = [];
      vi.spyOn(NoiseChannel, "begin").mockImplementationOnce(async (s, k) => {
        const channel = await begin(s, k);
        begun.push(channel);
        session.close();
        return channel;
      });
      const wipe = vi.spyOn(NoiseChannel.prototype, "wipe");

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs[1]?.closed === true, 30_000);
      await until(() => wipe.mock.contexts.includes(begun[0]));

      expect(relay.handshakes).toBe(1);
    });
  });

  it("resumes a same-sid claim whose identity stops being admitted after its socket opens", async () => {
    let legs = (): number => 0;
    const fixture = await readyFixture({
      ...LIVE,
      // Admitted until the claim leg exists, and never after.
      identityAdmitted: () => legs() < 2,
    });
    const { relay, session, statuses } = fixture;
    legs = () => relay.legs.length;

    relay.dropLeg(1006, "net");
    await untilResumed(fixture, 1);

    // Resumed inside the mask: nothing is announced to the stream.
    expect(session.isReady()).toBe(true);
    expect(statuses).toEqual([]);
    expect(relay.legs).toHaveLength(2);
    expect(relay.legs[1]?.closes).toEqual([]);
    expect(relay.handshakes).toBe(1);
  });

  describe("a claim that is never answered", () => {
    it("claims again with the same key after a lost ack, closing the abandoned leg 4007, and ignores host data on it", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const held = relay.host();
      relay.plan = ["swallow"];

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 5_000);
      // The relay bound the claim leg: host data flows to it before any ack.
      await relay.tick(99);
      await step(500);
      expect(fixture.ticks).toEqual([0]);

      await advanceUntil(
        () => relay.legs.length === 3,
        ATTACH_ACK_TIMEOUT_MS + 5_000,
      );
      await untilResumed(fixture, 1);
      await until(() => fixture.ticks.length === 2);

      expect(relay.legs[1]?.closes.map((close) => close.code)).toEqual([
        RELINK_CLOSE_CODE,
      ]);
      expect(relay.legs[1]?.claim).toBe(claimOf(held));
      expect(relay.legs[2]?.claim).toBe(claimOf(held));
      expect(fixture.ticks).toEqual([0, 99]);
      expect(relay.handshakes).toBe(1);
    });

    it("claims again with the same key after a dial that never opens", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const held = relay.host();
      relay.plan = ["never-open"];

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 5_000);
      await advanceUntil(
        () => relay.legs.length === 3,
        RELAY_DIAL_TIMEOUT_MS + 5_000,
      );
      await untilResumed(fixture, 1);

      expect(relay.legs[1]?.closes.map((close) => close.code)).toEqual([4000]);
      expect(relay.legs[2]?.claim).toBe(claimOf(held));
      expect(relay.handshakes).toBe(1);
    });

    it("walks the ladder on failed dials: the first redial within the spread, the next on the first rung, claiming each time", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const held = relay.host();
      relay.plan = ["refuse", "refuse"];
      vi.spyOn(Math, "random").mockReturnValue(0.5);

      const lostAt = Date.now();
      relay.dropLeg(1006, "net");
      await step(RECONNECT_FIRST_SPREAD_MS / 2);
      expect(relay.legs).toHaveLength(2);
      expect(relay.dialTimes[1]).toBe(lostAt + RECONNECT_FIRST_SPREAD_MS / 2);

      await step(300);
      expect(relay.legs).toHaveLength(2);
      await advanceUntil(() => relay.legs.length === 3, 3_000);
      const firstRung = (relay.dialTimes[2] ?? 0) - (relay.dialTimes[1] ?? 0);
      expect(firstRung).toBeGreaterThanOrEqual(400);
      expect(firstRung).toBeLessThanOrEqual(1_100);
      await advanceUntil(() => relay.legs.length === 4, 5_000);
      const secondGap = (relay.dialTimes[3] ?? 0) - (relay.dialTimes[2] ?? 0);
      expect(secondGap).toBeGreaterThan(firstRung - 500);
      expect(secondGap).toBeLessThanOrEqual(2_100);

      await untilResumed(fixture, 1);
      for (const leg of relay.legs.slice(1)) {
        expect(leg.claim).toBe(claimOf(held));
      }
    });

    it("pulls a failed claim dial's armed wait forward without closing another leg", async () => {
      // The first redial's spread drawn at zero: it is due at once.
      vi.spyOn(Math, "random").mockReturnValue(0);
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const held = relay.host();
      relay.plan = ["refuse", "ack"];

      relay.dropLeg(1006, "net");
      await step(0);
      expect(relay.legs).toHaveLength(2);
      const closesBefore = relay.legs.map((leg) => [...leg.closes]);

      const pressedAt = Date.now();
      session.redialIfWaiting("user-retry");
      await advanceUntil(() => relay.legs.length === 3, 1_000);

      expect(relay.legs[2]?.claim).toBe(claimOf(held));
      expect(
        (relay.dialTimes[2] ?? Number.POSITIVE_INFINITY) - pressedAt,
      ).toBeLessThan(250);
      expect(
        relay.legs.slice(0, closesBefore.length).map((leg) => leg.closes),
      ).toEqual(closesBefore);
      expect(relay.handshakes).toBe(1);
    });
  });

  describe("prev across dials that never attached", () => {
    interface NeverAttached {
      readonly name: string;
      readonly behavior: DialBehavior;
      /** What else ends the dial, when the plan alone does not. */
      readonly end: (relay: FakeRelay) => void;
      readonly settleMs: number;
    }

    const failures: NeverAttached[] = [
      {
        name: "a socket error",
        behavior: "swallow",
        end: (relay) => relay.legs[1]?.onerror?.({ message: "boom" }),
        settleMs: 5_000,
      },
      {
        name: "a refused dial",
        behavior: "refuse",
        end: () => undefined,
        settleMs: 5_000,
      },
      {
        name: "an ack that never arrives",
        behavior: "swallow",
        end: () => undefined,
        settleMs: ATTACH_ACK_TIMEOUT_MS + 5_000,
      },
      {
        name: "a dial that never opens",
        behavior: "never-open",
        end: () => undefined,
        settleMs: RELAY_DIAL_TIMEOUT_MS + 5_000,
      },
    ];

    it.each(failures)(
      "keeps the close that ended the carrying leg for the claim after $name",
      async ({ behavior, end, settleMs }) => {
        const fixture = await readyFixture(LIVE);
        const { relay } = fixture;
        const held = relay.host();
        relay.plan = [behavior];

        relay.dropLeg(1006, "net");
        await advanceUntil(() => relay.legs.length === 2, 5_000);
        end(relay);
        await advanceUntil(() => relay.legs.length === 3, settleMs);
        await untilResumed(fixture, 1);

        expect(relay.legs[2]?.claim).toBe(claimOf(held));
        expect(relay.legs[2]?.params.get("prev")).toBe("1006:net");
        expect(relay.handshakes).toBe(1);
        expect(relay.sessions).toHaveLength(1);
      },
      240_000,
    );

    it("keeps it across any number of failed dials in a row", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const held = relay.host();
      relay.plan = ["refuse", "swallow", "never-open", "refuse"];

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 6, 240_000);
      await untilResumed(fixture, 1);

      for (const leg of relay.legs.slice(1)) {
        expect(leg.claim).toBe(claimOf(held));
        expect(leg.params.get("prev")).toBe("1006:net");
      }
      expect(relay.handshakes).toBe(1);
    });

    // A guard, not a pin: `prev` keeps advancing, even after a dial that never
    // attached, to the close of the next leg that did.
    it("replaces it once a later leg has attached and is then lost", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      relay.plan = ["refuse"];

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 3, 30_000);
      await untilResumed(fixture, 1);
      relay.dropLeg(1012, "session-superseded");
      await advanceUntil(() => relay.legs.length === 4, 30_000);

      expect(relay.legs[3]?.params.get("prev")).toBe("1012:session-superseded");
    });

    // The claim leg reached its ack, so it carried a session and its own close
    // is the next dial's `prev` - not the synthetic one the teardown that KEPT
    // it would have written, and not the leg it replaced.
    it("takes the close of a leg a rebuild adopts when the adoption then fails", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      vi.spyOn(NoiseChannel, "begin").mockRejectedValueOnce(
        new Error("the key could not be imported"),
      );
      relay.expireRows = true;

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 3, 30_000);

      expect(relay.legs[1]?.closes).toEqual([
        { code: 1000, reason: "connect-path-threw" },
      ]);
      expect(relay.legs[2]?.params.has("resume")).toBe(false);
      expect(relay.legs[2]?.params.get("prev")).toBe("1000:connect-path-threw");
    });

    // `leaveLeg` closed this leg 4007 and the claim dial is parked on its mint
    // when the held fatal drops the connection - so the teardown finds a leg
    // already gone, and must report the close it was given over one of its own
    // that the socket could not take.
    it("keeps the close leaveLeg gave a leg when a teardown reaches it before the next dial", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, grants } = fixture;
      const held = holdNextDecrypt();
      await relay.sendSessionFatal("INTERNAL_ERROR", true, null);
      await until(() => held.spy.mock.calls.length === 1);
      const mint = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint.promise);

      session.forceReconnect("test");
      await step(0);
      // Parked: the claim never dials, so the leg stays the one just left.
      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.legs).toHaveLength(1);

      held.release();
      await advanceUntil(() => relay.legs.length === 2, 30_000);

      expect(relay.legs[1]?.params.has("resume")).toBe(false);
      expect(relay.legs[1]?.params.get("prev")).toBe("4007:relay-relink");
    });

    // A leg that ended WHILE the adoption ran delivered its close into the
    // adopting queue, which a failed adoption retires unreplayed - so the
    // teardown's own close of it is a no-op and reports nothing. The leg's
    // real end is still the one it had.
    it("takes the close an adopted leg already had when the adoption then fails", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      vi.spyOn(NoiseChannel, "begin").mockRejectedValueOnce(
        new Error("the key could not be imported"),
      );
      relay.expireRows = true;
      relay.onFreshAck = (leg) => {
        leg.closed = true;
        relay.onLegClosed(leg, 1006);
        leg.onclose?.({ code: 1006, reason: "gone", wasClean: false });
      };

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 3, 30_000);

      expect(relay.legs[2]?.params.has("resume")).toBe(false);
      expect(relay.legs[2]?.params.get("prev")).toBe("1006:gone");
    });

    // The adoption SUCCEEDS, so the leg's queued close replays - but behind a
    // control frame that tears the fresh connection down first, which leaves
    // the close to replay into a connection that has gone. The end has to
    // reach the connection with the leg, not wait in the queue behind it.
    it("carries a close an adopted leg had onto the connection it is installed into", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      relay.expireRows = true;
      // Once: the relay sends `host_attached` for a host's attach, not for
      // every client attach after it.
      relay.onFreshAck = (leg) => {
        relay.onFreshAck = null;
        leg.deliverControl("host_attached");
        leg.closed = true;
        relay.onLegClosed(leg, 1006);
        leg.onclose?.({ code: 1006, reason: "gone", wasClean: false });
      };

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 3, 30_000);

      expect(relay.legs[2]?.params.has("resume")).toBe(false);
      expect(relay.legs[2]?.params.get("prev")).toBe("1006:gone");
    });

    // Past RESUME_HOLD_MS the claim ladder keeps claiming, so a fresh attach is
    // reached through a rebuild instead: a frame that fails to decode ends the
    // relink and the session attaches afresh.
    it("carries it onto the fresh attach a rebuild makes after failed claim dials", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const held = holdNextDecrypt();
      await relay.sendUndecodable();
      await until(() => held.spy.mock.calls.length === 1);
      relay.plan = ["refuse", "refuse"];

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 3, 30_000);
      held.release();
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.session.isReady());

      const fresh = relay.legs[3];
      expect(fresh?.params.has("resume")).toBe(false);
      expect(fresh?.params.get("prev")).toBe("1006:net");
    });
  });

  describe("readiness and streams across the outage", () => {
    it("takes the resumed edge from down: held, then continued, with fresh ids", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, spies } = fixture;
      const [firstSession] = spies.sessionEstablished.mock.calls;
      const [firstAttempt] = spies.reportDialSuccess.mock.calls;
      relay.plan = ["swallow"];

      relay.dropLeg(1006, "net");
      await step(RESUME_MASK_MS);
      expect(session.isReady()).toBe(false);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);
      expect(fixture.statuses).toEqual([HELD]);

      await untilResumed(fixture, 1);

      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      expect(spies.sessionEstablished).toHaveBeenCalledTimes(2);
      expect(spies.sessionEstablished.mock.calls[1]?.[1]).not.toBe(
        firstSession?.[1],
      );
      expect(spies.reportDialSuccess).toHaveBeenCalledTimes(2);
      expect(spies.reportDialSuccess.mock.calls[1]?.[1]).not.toBe(
        firstAttempt?.[1],
      );
      expect(fixture.recovered).toHaveBeenCalledTimes(1);
      expect(relay.handshakes).toBe(1);
    });

    it("keeps the original mask deadline when the own leg goes during the mask", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, spies } = fixture;

      relay.hostDetach();
      await step(2_000);
      relay.plan = ["swallow"];
      relay.dropLeg(1006, "net");
      await step(RESUME_MASK_MS - 2_000 - 1);
      expect(session.isReady()).toBe(true);
      expect(spies.sessionLost).not.toHaveBeenCalled();
      expect(fixture.statuses).toEqual([]);

      await step(1);
      expect(session.isReady()).toBe(false);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);
      expect(fixture.statuses).toEqual([HELD]);
    });

    it("claims after the hold deadline when a live resume exchange kept streams from resetting", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const heldSession = relay.host();

      relay.hostDetach();
      await step(RESUME_HOLD_MS - 2_500);
      expect(fixture.statuses).toEqual([HELD]);
      const heldDecrypt = holdNextDecrypt();
      relay.hostAttach();
      await until(() => heldDecrypt.spy.mock.calls.length === 1);
      await step(3_500);

      relay.dropLeg(1006, "net");
      heldDecrypt.release();
      await advanceUntil(() => relay.legs.length === 2, 30_000);

      expect(relay.legs[1]?.claim).toBe(claimOf(heldSession));
      await untilResumed(fixture, 2);

      expect(relay.handshakes).toBe(1);
      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
    });

    it("keeps streams held past the hold while a claim is outstanding, and continues them on a same-session ack", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      // The host-leg hold runs from this detach, and the own leg then drops.
      relay.hostDetach();
      await step(1_000);
      relay.swallowAcks = true;

      relay.dropLeg(1006, "net");
      for (
        let elapsed = 0;
        elapsed <= RESUME_HOLD_MS + 1_000;
        elapsed += 1_000
      ) {
        await step(1_000);
      }
      expect(fixture.statuses).toEqual([HELD]);

      // The host came back without this client hearing of it.
      relay.host().hostAway = false;
      relay.swallowAcks = false;
      await untilResumed(fixture, 1);

      expect(fixture.statuses).toEqual([HELD, CONTINUED]);
      expect(relay.handshakes).toBe(1);
    });

    it("turns streams reconnecting past the hold only from the rebuild when the claim is answered with a fresh session", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      // The host-leg hold runs from this detach, and the own leg then drops.
      relay.hostDetach();
      await step(1_000);
      relay.swallowAcks = true;

      relay.dropLeg(1006, "net");
      for (
        let elapsed = 0;
        elapsed <= RESUME_HOLD_MS + 1_000;
        elapsed += 1_000
      ) {
        await step(1_000);
      }
      expect(fixture.statuses).toEqual([HELD]);

      // The host came back without this client hearing of it.
      relay.host().hostAway = false;
      relay.swallowAcks = false;
      relay.expireRows = true;
      await advanceUntil(() => relay.handshakes === 2, 60_000);
      await until(() => fixture.ticks.length === 2);

      expect(fixture.statuses).toEqual([HELD, REBUILDING, OPENED]);
    });

    it("rebuilds after an own-leg loss once the host-leg hold has passed", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;

      relay.hostDetach();
      await step(RESUME_HOLD_MS + 1_000);
      expect(fixture.statuses).toEqual([HELD, REBUILDING]);
      // The host is back on the relay without this client hearing of it, then
      // its own leg drops after the hold has told the streams to reset.
      relay.host().hostAway = false;
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);

      expect(relay.legs[1]?.claim).toBeNull();
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);
      expect(relay.subscribedStreams).toHaveLength(2);
      expect(fixture.statuses).toEqual([HELD, REBUILDING, REBUILDING, OPENED]);
      expect(fixture.ticks).toEqual([0, 0]);
    });

    it("rebuilds after the hold reset even when the system clock moves back", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;

      relay.hostDetach();
      await step(RESUME_HOLD_MS + 1_000);
      expect(fixture.statuses).toEqual([HELD, REBUILDING]);

      vi.setSystemTime(Date.now() - RESUME_HOLD_MS - 1_000);
      relay.hostAttach();
      await step(0);

      expect(relay.resumes).toEqual([]);
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);

      expect(relay.subscribedStreams).toHaveLength(2);
      expect(fixture.statuses).toEqual([HELD, REBUILDING, REBUILDING, OPENED]);
      expect(fixture.ticks).toEqual([0, 0]);
    });

    it("keeps the reset latched when a cancelled resume exchange moves the clock back", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;

      relay.hostDetach();
      await step(RESUME_HOLD_MS - 2_500);
      expect(fixture.statuses).toEqual([HELD]);
      const heldDecrypt = holdNextDecrypt();
      relay.hostAttach();
      await until(() => heldDecrypt.spy.mock.calls.length === 1);
      await step(3_500);

      const resumesBeforeSecondDetach = relay.resumes.length;
      relay.hostDetach();
      await step(0);
      expect(fixture.statuses).toEqual([HELD, REBUILDING]);
      heldDecrypt.release();
      await step(0);

      vi.setSystemTime(Date.now() - RESUME_HOLD_MS - 1_000);
      const resumesBeforeAttach = relay.resumes.length;
      relay.hostAttach();
      await step(0);

      expect(resumesBeforeSecondDetach).toBeGreaterThan(0);
      expect(relay.resumes).toHaveLength(resumesBeforeAttach);
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);

      expect(relay.subscribedStreams).toHaveLength(2);
      expect(fixture.statuses).toEqual([HELD, REBUILDING, REBUILDING, OPENED]);
      expect(fixture.ticks).toEqual([0, 0]);
    });

    it("still retracts at the mask expiry for a relay that never answers, and keeps reporting distinct refusals", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, spies } = fixture;
      relay.swallowAcks = true;

      relay.dropLeg(1006, "net");
      await step(RESUME_MASK_MS - 1);
      expect(spies.sessionLost).not.toHaveBeenCalled();
      expect(session.isReady()).toBe(true);
      await step(1);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);
      expect(session.isReady()).toBe(false);

      for (let elapsed = 0; elapsed < 120_000; elapsed += 1_000) {
        await step(1_000);
      }
      const attempts = spies.reportDialRefusal.mock.calls.map(
        ([, attemptId]) => attemptId,
      );
      expect(attempts.length).toBeGreaterThanOrEqual(3);
      expect(new Set(attempts).size).toBe(attempts.length);
      expect(spies.sessionLost).toHaveBeenCalledTimes(1);
    });
  });

  describe("the wake path", () => {
    it("rebuilds as in the different-session case when a long background finds the row expired (asserted through forceReconnect: wakeHeldRemoteSessions is not reachable from protocol/)", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      relay.expireRows = true;

      session.forceReconnect("wake:long-background");
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);

      expect(relay.legs).toHaveLength(2);
      expect(relay.legs[1]?.claim).not.toBeNull();
      expect(fixture.statuses).toEqual([REBUILDING, OPENED]);
      expect(relay.resumes).toEqual([]);
    });
  });

  describe("an older relay that issues no key", () => {
    it("rebuilds as today on an own-leg loss: a full attach, 1000 on the client-closed leg, no claim", async () => {
      const fixture = await readyFixture({ ...LIVE, issueKeys: false });
      const { relay, session } = fixture;
      expect(relay.legs[0]?.params.get("park")).toBe("1");
      expect(relay.legs[0]?.params.has("resume")).toBe(false);

      session.forceReconnect("test");
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);

      expect(relay.legs[0]?.closes.map((close) => close.code)).toContain(1000);
      expect(relay.legs[1]?.params.has("resume")).toBe(false);
      expect(relay.legs[1]?.params.get("park")).toBe("1");
      expect(relay.resumes).toEqual([]);
    });
  });

  describe("leg identity", () => {
    it("ignores every late event from a superseded leg", async () => {
      // A spy on the export, not `vi.mock`: files in this worker share one
      // module cache, and a mock misses a session another file loaded first.
      const OriginalRelaySocket = relaySocketModule.RelaySocket;
      const dials = vi
        .spyOn(relaySocketModule, "RelaySocket")
        .mockImplementation(function (options) {
          return new OriginalRelaySocket(options);
        });
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);
      await untilResumed(fixture, 1);
      const old = dials.mock.calls[0]?.[0].handlers;
      if (old === undefined) {
        throw new Error("the first leg's handlers were not captured");
      }

      old.onClose({ code: 1006, reason: "late" });
      old.onData(new Uint8Array([1, 2, 3, 4]));
      old.onHostDetached();
      old.onPeerGone("killed");
      old.onAttachAck(relay.host().sid, "late-key");
      await step(RESUME_MASK_MS + 1_000);

      expect(relay.legs).toHaveLength(2);
      expect(session.isReady()).toBe(true);
      expect(fixture.statuses).toEqual([]);
      expect(fixture.readinessLost).not.toHaveBeenCalled();
      // The late bytes were not counted: the next exchange states the real count.
      relay.hostAttach();
      await untilResumed(fixture, 2);
      expect(relay.resumes[1]?.received).toBe(relay.host().ledger.sent);
    });
  });

  function holdSeal() {
    const gate = deferred<void>();
    const entered = deferred<void>();
    vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
      async function (this: NoiseChannel, frame: Uint8Array) {
        const sealed = await this.encrypt(frame);
        entered.resolve();
        await gate.promise;
        return sealed;
      },
    );
    return {
      entered: entered.promise,
      release: () => gate.resolve(),
      fail: () => gate.reject(new Error("seal failed")),
    };
  }

  describe("withdrawal before the peer counts a send", () => {
    const send = { kind: "send", hasBinaryPayload: false, messageId: "first" };
    const allow = {
      kind: "requestDecide",
      decision: "allow",
      hasBinaryPayload: false,
    };

    async function chat(fixture: Fixture, chatId: string) {
      const { session, relay } = fixture;
      const count = relay.subscribedStreams.length;
      const stream = session.subscribe("chat.subscribe", {
        epicId: "epic",
        chatId,
        resume: null,
        expected: null,
      });
      const frames: string[] = [];
      stream.onServerFrame((frame) => frames.push(frame.kind));
      await until(() => relay.subscribedStreams.length === count + 1);
      const id = relay.subscribedStreams[count];
      await relay.tickStream(id, 0);
      await until(() => frames.includes("tick"));
      return { stream, id };
    }

    function receivedApplicationBytes(relay: FakeRelay) {
      const receive = vi.spyOn(relay.host().ledger, "receive");
      return () =>
        receive.mock.calls.flatMap(([bytes]) => {
          const { type } = decodeMuxFrame(bytes);
          return type === MuxFrameType.CREDIT ||
            type === MuxFrameType.STREAM_FRAME
            ? [bytes]
            : [];
        });
    }

    it("keeps a second chat and Allow in order when the first send is withdrawn at 31s on a lost leg", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const a = await chat(fixture, "a");
      const b = await chat(fixture, "b");
      const received = receivedApplicationBytes(relay);
      const leg = relay.currentLeg();
      const written = leg.binarySends;
      relay.host().hostAway = true;
      const original = new AbortController();
      a.stream.sendClientFrame(withHostWithdrawal(send, original.signal), null);
      const other = { ...send, messageId: "second" };
      b.stream.sendClientFrame(
        withHostWithdrawal(other, new AbortController().signal),
        null,
      );
      a.stream.sendClientFrame(allow, null);
      await step(10_000);
      expect(leg.binarySends - written).toBe(3);
      relay.plan = Array.from({ length: 20 }, () => "refuse" as const);
      relay.dropLeg(4000, "cut");
      await step(21_000);
      original.abort();
      expect(relay.applicationFrames).toEqual([]);
      relay.host().hostAway = false;
      relay.plan = [];
      session.redialIfWaiting("user-retry");
      await untilResumed(fixture, 1);
      expect(decodeMuxFrame(received()[0])).toMatchObject({
        json: null,
        binary: encodeMuxMessageBody({ credits: 0 }, null),
        chunkFirst: false,
        chunkLast: false,
        compressed: false,
      });
      expect(relay.applicationFrames).toEqual([
        {
          streamId: a.id,
          seq: 1,
          qos: QosClass.INTERACTIVE,
          type: MuxFrameType.CREDIT,
          chunked: false,
          json: { credits: 0 },
        },
        {
          streamId: b.id,
          seq: 1,
          qos: QosClass.INTERACTIVE,
          type: MuxFrameType.STREAM_FRAME,
          chunked: false,
          json: other,
        },
        {
          streamId: a.id,
          seq: 2,
          qos: QosClass.INTERACTIVE,
          type: MuxFrameType.STREAM_FRAME,
          chunked: false,
          json: allow,
        },
      ]);
      relay.dropLeg(1006, "cut again");
      await untilResumed(fixture, 2);
      expect(relay.applicationFrames).toHaveLength(3);
    });

    it("leaves a non-opted sender's fully written body unchanged through resume even if its preflight expires", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, stream } = fixture;
      const received = receivedApplicationBytes(relay);
      let current = true;
      const frame = { ...send, messageId: "unguarded" };
      relay.host().hostAway = true;
      stream.sendClientFrame(
        guardHostDispatch(frame, () => current),
        null,
      );
      await settleNoise();
      relay.dropLeg(1006, "net");
      current = false;
      relay.host().hostAway = false;
      await untilResumed(fixture, 1);
      expect(received()).toEqual([
        encodeMuxFrame({
          streamId: relay.subscribedStreams[0],
          seq: 1,
          qos: QosClass.INTERACTIVE,
          type: MuxFrameType.STREAM_FRAME,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: encodeMuxMessageBody(frame, null),
        }),
      ]);
    });

    it("leaves a counted single send alone and catches withdrawal during the next send's resume seal", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, stream } = fixture;
      const delivered = new AbortController();
      const missing = new AbortController();
      stream.sendClientFrame(
        withHostWithdrawal({ ...send }, delivered.signal),
        null,
      );
      await advanceUntil(() => relay.applicationFrames.length === 1, 5000);
      const leg = relay.currentLeg();
      const written = leg.binarySends;
      relay.host().hostAway = true;
      stream.sendClientFrame(
        withHostWithdrawal({ ...send, messageId: "missing" }, missing.signal),
        null,
      );
      await advanceUntil(() => leg.binarySends > written, 5000);
      relay.dropLeg(1006, "cut");
      delivered.abort();
      relay.host().hostAway = false;
      const encrypt = NoiseChannel.prototype.encrypt;
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
        async function (this: NoiseChannel, bytes) {
          const sealed = await encrypt.call(this, bytes);
          if (bytes[1] === MuxFrameType.STREAM_FRAME) missing.abort();
          return sealed;
        },
      );
      await untilResumed(fixture, 1);
      expect(
        relay.applicationFrames.map(({ seq, type, json }) => ({
          seq,
          type,
          json,
        })),
      ).toEqual([
        { seq: 1, type: MuxFrameType.STREAM_FRAME, json: send },
        { seq: 2, type: MuxFrameType.CREDIT, json: { credits: 0 } },
      ]);
    });

    it.each([true, false])(
      "resolves the whole chunk sequence from whether its first slot was counted (%s)",
      async (counted) => {
        const fixture = await readyFixture(LIVE);
        const { relay, stream } = fixture;
        const controller = new AbortController();
        const frame = { ...send, content: "abcd".repeat(270_000) };
        const leg = relay.currentLeg();
        const before = leg.binarySends;
        relay.host().hostAway = !counted;
        const write = relay.onClientSend.bind(relay);
        vi.spyOn(relay, "onClientSend").mockImplementation((socket, data) => {
          write(socket, data);
          if (socket === leg && socket.binarySends === before + 1)
            relay.host().hostAway = true;
        });
        stream.sendClientFrame(
          withHostWithdrawal(frame, controller.signal),
          null,
        );
        const chunks = Math.ceil(
          encodeMuxMessageBody(frame, null).length / BULK_CHUNK_SIZE_BYTES,
        );
        await advanceUntil(() => leg.binarySends - before === chunks, 5000);
        await relay.host().queue;
        expect(chunks).toBeGreaterThan(1);
        expect(relay.host().reassembler.pendingStreamCount).toBe(
          counted ? 1 : 0,
        );
        controller.abort();
        relay.dropLeg(1006, "net");
        relay.host().hostAway = false;
        await untilResumed(fixture, 1);
        await advanceUntil(
          () => relay.applicationFrames.length === (counted ? 1 : chunks),
          5000,
        );
        expect(relay.host().reassembler.pendingStreamCount).toBe(0);
        if (counted) {
          expect(relay.applicationFrames.map((f) => f.json)).toEqual([frame]);
        } else {
          expect(relay.applicationFrames).toEqual(
            Array.from({ length: chunks }, (_, i) => ({
              streamId: relay.subscribedStreams[0],
              seq: i + 1,
              qos: QosClass.BULK,
              type: MuxFrameType.CREDIT,
              chunked: false,
              json: { credits: 0 },
            })),
          );
        }
        stream.sendClientFrame(allow, null);
        await advanceUntil(
          () => relay.applicationFrames.at(-1)?.json?.kind === allow.kind,
          5000,
        );
        await relay.host().queue;
        expect(relay.applicationFrames.at(-1)).toMatchObject({
          seq: chunks + 1,
          json: allow,
        });
      },
    );

    for (const revoke of [true, false]) {
      it.each(["release", "fail"] as const)(
        "interrupted first chat seal %s (revoke=" + revoke + ")",
        async (outcome) => {
          let allowed = true;
          const fixture = await readyFixture({
            ...LIVE,
            permit: ({ kind }) => kind !== "continuation" || allowed,
          });
          const { relay, session } = fixture;
          const { stream } = await chat(fixture, "a");
          const handed = vi.fn();
          const signal = onHostHandoff(new AbortController().signal, handed);
          awaitHostHandoff(signal);
          const seal = holdSeal();
          stream.sendClientFrame(withHostWithdrawal({ ...send }, signal), null);
          await seal.entered;
          expect(handed).not.toHaveBeenCalled();
          allowed = !revoke;
          relay.dropLeg(1006, "net");
          seal[outcome]();
          await settleNoise();
          await advanceUntil(
            () =>
              (relay.resumes.length === 1 || relay.handshakes === 2) &&
              session.isReady(),
            30_000,
          );
          await relay.host().queue;
          await settleNoise();
          expect({
            messages: relay.applicationFrames.map((frame) => frame.json),
            handoffs: handed.mock.calls.length,
          }).toEqual({
            messages: revoke ? [] : [send],
            handoffs: revoke ? 0 : 1,
          });
          expect(relay.resumes).toHaveLength(revoke ? 0 : 1);
          expect(relay.handshakes).toBe(revoke ? 2 : 1);
        },
      );
    }

    it.each([false, true])(
      "retires a throwing handoff even if sessionLost throws (%s)",
      async (throwing) => {
        let denied = false;
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind }) => kind !== "continuation" || !denied,
        });
        const { session, relay, spies } = fixture;
        const { stream } = await chat(fixture, "a");
        relay.holdUnary = true;
        const pending = track(callStatus(session));
        await until(() => relay.pendingRequests.length === 1);
        const waits = observeBackoff(fixture.stream);
        if (throwing)
          spies.sessionLost.mockImplementationOnce(() => {
            throw new Error("loss observer");
          });
        const signal = onHostHandoff(new AbortController().signal, () => {
          denied = true;
          relay.dropLeg(1006, "net");
          throw new Error("handoff listener");
        });
        awaitHostHandoff(signal);
        stream.sendClientFrame(withHostWithdrawal({ ...send }, signal), null);
        await settleNoise();
        await advanceUntil(
          () => relay.resumes.length > 0 || relay.handshakes > 1,
          30_000,
        );
        await relay.host().queue;
        await settleNoise();
        expect(relay.applicationFrames).toEqual([]);
        await until(() => session.isReady());
        expect(pending.error).toBeInstanceOf(HostTransportFailureError);
        expect(mayHaveReachedHost(pending.error)).toBe(true);
        expect(spies.sessionLost).toHaveBeenCalledOnce();
        expect(relay.resumes).toEqual([]);
        expect(relay.handshakes).toBe(2);
        expect(relay.legs).toHaveLength(2);
        expect(waits).not.toHaveBeenCalled();
      },
    );

    it("keeps the first chat seal behind the counted prefix and ahead of queued starts through another loss", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const { stream } = await chat(fixture, "a");
      const prefix = { ...send, messageId: "prefix" };
      const next = { ...send, messageId: "next" };
      const handoffs: string[] = [];
      const dispatch = (frame: typeof send) => {
        const signal = onHostHandoff(new AbortController().signal, () =>
          handoffs.push(frame.messageId),
        );
        stream.sendClientFrame(withHostWithdrawal({ ...frame }, signal), null);
      };
      relay.host().hostAway = true;
      dispatch(prefix);
      await settleNoise();
      relay.host().hostAway = false;
      const encrypt = NoiseChannel.prototype.encrypt;
      const appends = vi.spyOn(ResumeLedger.prototype, "append");
      const seal = holdSeal();
      dispatch(send);
      await seal.entered;
      const appendedWhileHeld = appends.mock.calls.length;
      dispatch(next);
      const call = track(callStatus(session));
      const extra = session.subscribe(STREAM_METHOD, { cursor: null });
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30000);
      expect(handoffs).toEqual(["prefix"]);
      expect(relay.currentLeg().binarySends).toBe(0);
      seal.release();
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
        async function (this: NoiseChannel, bytes) {
          if (
            relay.legs.length === 2 &&
            bytes[1] === MuxFrameType.STREAM_FRAME &&
            decodeMuxFrame(bytes).seq === 2
          ) {
            await relay.host().queue;
            relay.dropLeg(1006, "lost after prefix");
          }
          return encrypt.call(this, bytes);
        },
      );
      await untilResumed(fixture, 2);
      await until(() => call.settled && relay.subscribedStreams.length === 3);
      expect(
        relay.applicationFrames.map(({ seq, json }) => [seq, json]),
      ).toEqual([
        [1, prefix],
        [2, send],
        [3, next],
      ]);
      expect(handoffs).toEqual(["prefix", "first", "next"]);
      expect(
        relay.clientFrames
          .filter(({ leg }) => leg === 2)
          .map(({ type }) => type),
      ).toEqual([
        MuxFrameType.RESUME,
        MuxFrameType.STREAM_FRAME,
        MuxFrameType.STREAM_FRAME,
        MuxFrameType.REQUEST,
        MuxFrameType.SUBSCRIBE,
      ]);
      expect(call.value).toEqual({ ready: true });
      expect(extra.hasSentOpenRequest()).toBe(true);
      expect(appendedWhileHeld).toBe(0);
    });

    it("retains withdrawal during permission across a lost substitute seal and closes at the next seq", async () => {
      const controller = new AbortController();
      const fixture = await readyFixture({
        ...LIVE,
        permit: ({ kind }) => {
          if (kind === "continuation") controller.abort();
          return true;
        },
      });
      const { relay } = fixture;
      const { stream, id } = await chat(fixture, "a");
      const received = vi.spyOn(relay.host().ledger, "receive");
      const handed = vi.fn();
      const signal = onHostHandoff(controller.signal, handed);
      const encrypt = NoiseChannel.prototype.encrypt;
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
        async function (this: NoiseChannel, bytes) {
          if (bytes[1] === MuxFrameType.CREDIT && relay.legs.length === 1) {
            stream.close();
            relay.dropLeg(1006, "substitute seal");
          }
          return encrypt.call(this, bytes);
        },
      );
      stream.sendClientFrame(withHostWithdrawal({ ...send }, signal), null);
      await settleNoise();
      expect(relay.applicationFrames).toEqual([]);
      await untilResumed(fixture, 1);
      expect(
        received.mock.calls
          .map(([bytes]) => decodeMuxFrame(bytes))
          .filter((frame) => frame.streamId === id)
          .map(({ type, seq }) => [type, seq]),
      ).toEqual([
        [MuxFrameType.CREDIT, 1],
        [MuxFrameType.CLOSE, 2],
      ]);
      expect(relay.applicationFrames.map((f) => f.json)).toEqual([
        { credits: 0 },
      ]);
      expect(handed).not.toHaveBeenCalled();
    });

    it("finishes a bulk chat at the final credit after a lost first seal", async () => {
      const enqueue = vi.spyOn(PriorityScheduler.prototype, "enqueue");
      const fixture = await readyFixture(LIVE);
      const { relay, stream } = fixture;
      const scheduler = enqueue.mock.contexts[0];
      if (!(scheduler instanceof PriorityScheduler))
        throw new Error("Expected the active writer");
      const frame = { ...send, content: "x".repeat(1024 * 1024) };
      const chunks = Math.ceil(
        encodeMuxMessageBody(frame, null).length / BULK_CHUNK_SIZE_BYTES,
      );
      scheduler.adoptNegotiatedCreditWindow(1);
      const seal = holdSeal();
      const handed = vi.fn();
      stream.sendClientFrame(
        withHostWithdrawal(
          frame,
          onHostHandoff(new AbortController().signal, handed),
        ),
        null,
      );
      await seal.entered;
      expect(scheduler.availableCredits()).toBe(0);
      relay.dropLeg(1006, "net");
      seal.fail();
      await untilResumed(fixture, 1);
      expect(scheduler.availableCredits()).toBe(0);
      scheduler.grantCredits(chunks - 1);
      await advanceUntil(() => relay.applicationFrames.length === 1, 5000);
      expect(relay.applicationFrames[0].json).toEqual(frame);
      expect(handed).toHaveBeenCalledOnce();
      expect(scheduler.availableCredits()).toBe(0);
    });

    it.each([
      { loss: "none", revoke: true },
      { loss: "force", revoke: true },
      { loss: "force", revoke: false },
      { loss: "drop", revoke: true },
      { loss: "reconnect", revoke: true },
      { loss: "drop", revoke: false },
      { loss: "reconnect", revoke: false },
    ])(
      "counted chat send at handoff (loss=$loss, revoke=$revoke)",
      async ({ loss, revoke }) => {
        // Draw zero first-redial spread to isolate the handoff from the timer.
        vi.spyOn(Math, "random").mockReturnValue(0);
        let withdrawn = false;
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind }) => kind !== "continuation" || !withdrawn,
        });
        const { relay, session, spies } = fixture;
        const { stream } = await chat(fixture, "a");
        const backoff = observeBackoff(fixture.stream);
        let refusals = 0;
        let indeterminate = 0;
        const handed = vi.fn(() => {
          withdrawn = revoke;
          loseLeg(fixture, loss);
          // The leg loss reports its own outcome before handoff returns.
          refusals = spies.reportDialRefusal.mock.calls.length;
          indeterminate = spies.reportDialIndeterminate.mock.calls.length;
        });
        const signal = onHostHandoff(new AbortController().signal, handed);
        awaitHostHandoff(signal);
        stream.sendClientFrame(withHostWithdrawal({ ...send }, signal), null);
        await settleNoise();
        expect(relay.applicationFrames).toEqual([]);
        await step(0);
        expect({
          legs: relay.legs.length,
          waits: backoff.mock.calls.length,
        }).toEqual({ legs: 2, waits: 0 });
        if (revoke) {
          await advanceUntil(
            () => relay.legs.length >= 2 && session.isReady(),
            30_000,
          );
          await relay.host().queue;
          expect(relay.applicationFrames).toEqual([]);
          expect(relay.handshakes).toBe(2);
          expect(relay.resumes).toEqual([]);
          expect(spies.reportDialIndeterminate).toHaveBeenCalledTimes(
            indeterminate + 1,
          );
        } else {
          await untilResumed(fixture, 1);
          expect(relay.applicationFrames.map((frame) => frame.json)).toEqual([
            send,
          ]);
          expect(relay.handshakes).toBe(1);
        }
        expect(hostHandoffPending(signal)).toBe(false);
        expect(handed).toHaveBeenCalledTimes(1);
        expect(spies.reportDialRefusal).toHaveBeenCalledTimes(refusals);
      },
    );

    it("retains first-write evidence across a replacement that fails before open", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const { stream } = await chat(fixture, "a");
      const handedOff = vi.fn();
      const signal = onHostHandoff(new AbortController().signal, handedOff);
      awaitHostHandoff(signal);
      stream.sendClientFrame(withHostWithdrawal({ ...send }, signal), null);
      await advanceUntil(() => relay.applicationFrames.length === 1, 5000);
      expect(hostHandoffPending(signal)).toBe(false);
      relay.plan = ["refuse", "ack"];
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 3, 5000);
      expect(relay.legs[1].closed).toBe(true);
      await untilResumed(fixture, 1);
      expect(hostHandoffPending(signal)).toBe(false);
      expect(handedOff).toHaveBeenCalledTimes(1);
      expect(relay.applicationFrames.map((frame) => frame.json)).toEqual([
        send,
      ]);
    });

    it("distinguishes a queued send discarded on fatal from the first write to the relay", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const a = await chat(fixture, "a");
      const b = await chat(fixture, "b");
      const gate = deferred<void>();
      const original = NoiseChannel.prototype.encrypt;
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
        async function (this: NoiseChannel, bytes) {
          await gate.promise;
          return original.call(this, bytes);
        },
      );
      const written: number[] = [];
      for (const { stream, id } of [a, b]) {
        const signal = onHostHandoff(new AbortController().signal, () => {
          written.push(id);
        });
        stream.sendClientFrame(withHostWithdrawal({ ...send }, signal), null);
      }
      await until(
        () => vi.mocked(NoiseChannel.prototype.encrypt).mock.calls.length > 0,
      );
      try {
        await relay.endStream(b.id, "fatal");
        await settleNoise();
        expect(written).toEqual([]);
      } finally {
        gate.resolve();
      }
      await advanceUntil(() => relay.applicationFrames.length > 0, 5000);
      await relay.host().queue;
      expect(written).toEqual([a.id]);
      expect(relay.applicationFrames.map((frame) => frame.streamId)).toEqual([
        a.id,
      ]);
    });

    it.each(["close", "retry", "fatal"] as const)(
      "retires an unanswered send on host %s without releasing a sibling's waiter",
      async (verdict) => {
        const fixture = await readyFixture({ ...LIVE, probe: true });
        const { relay, session } = fixture;
        const a = await chat(fixture, "a");
        const b = await chat(fixture, "b");
        const original = new AbortController();
        const sibling = new AbortController();
        a.stream.sendClientFrame(
          withHostWithdrawal({ ...send }, original.signal),
          null,
        );
        b.stream.sendClientFrame(
          withHostWithdrawal({ ...send, messageId: "other" }, sibling.signal),
          null,
        );
        await advanceUntil(() => relay.applicationFrames.length === 2, 5000);
        const waiters = () => ({
          streams: [...session["withdrawableReplies"].keys()],
          timers: [...session["outboundFrameDeadlines"].keys()],
          listeners: [original, sibling].map(
            (c) => getEventListeners(c.signal, "abort").length,
          ),
        });
        expect(waiters()).toEqual({
          streams: [a.id, b.id],
          timers: [a.id, b.id],
          listeners: [1, 1],
        });
        await relay.endStream(a.id, verdict);
        await settleNoise();
        expect(waiters()).toEqual({
          streams: [b.id],
          timers: [b.id],
          listeners: [0, 1],
        });
        await advanceUntil(() => relay.requestStreamIds.length > 0, 21_000);
        expect(relay.requestStreamIds).toHaveLength(1);
      },
    );

    it.each([true, false])(
      "retires the silence probe for the only withdrawn request, preserving an independent waiter (%s)",
      async (other) => {
        const fixture = await readyFixture({ ...LIVE, probe: true });
        const { relay } = fixture;
        const a = await chat(fixture, "a");
        const controller = new AbortController();
        const original = NoiseChannel.prototype.encrypt;
        const gate = deferred<void>();
        const sealing = deferred<void>();
        vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
          async function (this: NoiseChannel, bytes) {
            sealing.resolve();
            await gate.promise;
            return original.call(this, bytes);
          },
        );
        a.stream.sendClientFrame(
          withHostWithdrawal({ ...send }, controller.signal),
          null,
        );
        await until(
          () => vi.mocked(NoiseChannel.prototype.encrypt).mock.calls.length > 0,
        );
        await sealing.promise;
        if (other)
          a.stream.sendClientFrame({ ...allow, actionId: "other" }, null);
        controller.abort();
        gate.resolve();
        await settleNoise();
        await relay.host().queue;
        expect(relay.applicationFrames[0]).toMatchObject({
          streamId: a.id,
          seq: 1,
          type: MuxFrameType.CREDIT,
          json: { credits: 0 },
        });
        await step(21_000);
        expect(relay.requestStreamIds).toHaveLength(other ? 1 : 0);
        a.stream.close();
        await settleNoise();
        await relay.host().queue;
        expect(relay.clientFrames.at(-1)?.type).toBe(MuxFrameType.CLOSE);
      },
    );
  });

  function trackedStatus(
    session: Session,
    params: Record<string, unknown>,
    signal: AbortSignal | null,
  ): CallOutcome {
    return track(
      session.sendUnary(
        STATUS_METHOD,
        params,
        null,
        signal,
        null,
        undefined,
        false,
        null,
      ),
    );
  }

  describe("relay permission", () => {
    for (const kind of ["dial", "claim"] as const) {
      it.each(["permission", "factory", "dequeue", "never"])(
        kind + " socket lifetime when close runs at %s",
        async (at) => {
          let queued = false;
          const { relay, session } = await openFixture(
            {
              ...LIVE,
              permit: (operation) => {
                if (
                  operation.kind === kind &&
                  at === (queued ? "dequeue" : "permission")
                )
                  session.close();
                return true;
              },
            },
            kind === "claim",
          );
          const before = relay.legs.length;
          const create = relay.factory.create;
          vi.spyOn(relay.factory, "create").mockImplementationOnce(
            (url, priority) => {
              const socket = create(url, priority);
              queued = true;
              if (at === "factory") session.close();
              return socket;
            },
          );
          if (kind === "claim") relay.dropLeg(1006, "net");
          await step(kind === "claim" ? RECONNECT_INITIAL_BACKOFF_MS : 0);
          expect(session.isClosed()).toBe(at !== "never");
          expect(
            relay.legs
              .slice(before)
              .map(({ started, closed }) => ({ started, closed })),
          ).toEqual(
            at === "permission"
              ? []
              : [{ started: at === "never", closed: at !== "never" }],
          );
          expect(
            kind === "claim" ? relay.resumes.length : relay.handshakes,
          ).toBe(at === "never" ? 1 : 0);
        },
      );

      it("withholds the " + kind + " factory after mint", async () => {
        const fixture = await openFixture(
          { ...LIVE, permit: (operation) => operation.kind !== kind },
          kind === "claim",
        );
        const { relay, grants } = fixture;
        if (kind === "claim") relay.dropLeg(1006, "net");
        await step(kind === "claim" ? RECONNECT_INITIAL_BACKOFF_MS : 0);
        expect(grants.mock.calls.length).toBeGreaterThanOrEqual(
          kind === "claim" ? 2 : 1,
        );
        expect(relay.legs).toHaveLength(kind === "claim" ? 1 : 0);
      });

      it.each([true, false])(
        "rechecks a queued " + kind + " with permission %s at dequeue",
        async (allowed) => {
          const checks: { kind: string; leg: object; allowed: boolean }[] = [];
          let atFactory = true;
          const fixture = await openFixture(
            {
              ...LIVE,
              permit: (operation) => {
                if (operation.kind !== kind) return true;
                const answer = atFactory || allowed;
                checks.push({
                  kind: operation.kind,
                  leg: operation.leg,
                  allowed: answer,
                });
                return answer;
              },
            },
            kind === "claim",
          );
          const { relay } = fixture;
          const before = relay.legs.length;
          vi.spyOn(Leg.prototype, "setDialAdmission").mockImplementationOnce(
            function (this: Leg, read) {
              this.admission = read;
              atFactory = false;
            },
          );
          if (kind === "claim") relay.dropLeg(1006, "net");
          await step(kind === "claim" ? RECONNECT_INITIAL_BACKOFF_MS : 0);
          expect(checks.map((check) => [check.kind, check.allowed])).toEqual([
            [kind, true],
            [kind, allowed],
          ]);
          expect(checks[1].leg).toBe(checks[0].leg);
          expect(relay.legs[before].started).toBe(allowed);
          if (kind === "claim")
            expect(relay.resumes).toHaveLength(allowed ? 1 : 0);
          else expect(relay.handshakes).toBe(allowed ? 1 : 0);
        },
      );
    }

    it.each(["handshake", "open"])(
      "withholds %s on the opening socket",
      async (kind) => {
        const { relay } = await openFixture(
          { ...LIVE, permit: (operation) => operation.kind !== kind },
          false,
        );
        await step(0);
        expect(relay.legs[0].binarySends).toBe(kind === "handshake" ? 0 : 1);
        expect(relay.openPayloads).toEqual([]);
      },
    );

    it.each([
      "request",
      "subscribe",
      "stream",
      "chunk",
      "credential",
      "resume",
      "replay",
    ] as const)(
      "withholds the %s at the socket after sealing",
      async (operation) => {
        const kind =
          operation === "stream" || operation === "chunk"
            ? "continuation"
            : operation === "credential"
              ? "reauth"
              : operation;
        let blocked = false;
        const denied: (number | null)[] = [];
        const fixture = await readyFixture({
          ...LIVE,
          advertiseCredentialUpdate: true,
          permit: (effect) => {
            if (!blocked || effect.kind !== kind) return true;
            denied.push(effect.streamId);
            return false;
          },
        });
        const { relay, session, stream } = fixture;
        const socket = relay.currentLeg();
        const before = socket.binarySends;
        const send = relaySocketModule.RelaySocket.prototype.sendOperation;
        vi.spyOn(
          relaySocketModule.RelaySocket.prototype,
          "sendOperation",
        ).mockImplementation(function (
          this: relaySocketModule.RelaySocket,
          frame,
          action,
          id,
        ) {
          if (action === kind) blocked = true;
          return send.call(this, frame, action, id);
        });
        switch (operation) {
          case "request":
            track(callStatus(session));
            break;
          case "subscribe":
            session.subscribe(STREAM_METHOD, { cursor: null });
            break;
          case "stream":
            stream.sendClientFrame(
              { kind: "noop", hasBinaryPayload: false },
              null,
            );
            break;
          case "chunk":
            trackedStatus(
              session,
              { padding: "x".repeat(2 * BULK_CHUNK_SIZE_BYTES) },
              null,
            );
            break;
          case "credential":
            fixture.setOpenBearer("rotated");
            session.notifyBearerRotated();
            break;
          case "replay":
            relay.host().hostAway = true;
            track(callStatus(session));
            await settleNoise();
            relay.hostDetach();
            relay.hostAttach();
            break;
          case "resume":
            relay.hostDetach();
            relay.hostAttach();
            break;
        }
        await settleNoise();
        const sentBeforeVeto =
          operation === "replay" ? 2 : operation === "chunk" ? 1 : 0;
        expect(socket.binarySends - before).toBe(sentBeforeVeto);
        expect(denied).toHaveLength(1);
        if (operation === "stream")
          expect(denied[0]).toBe(relay.subscribedStreams[0]);
      },
    );

    it.each(["ping", "pong", "grant"])(
      "withholds the %s control on an attached leg",
      async (operation) => {
        let blocked = false;
        let attachedLeg: object | undefined;
        const denied: object[] = [];
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind, leg, attached }) => {
            if (kind === "open") attachedLeg = leg;
            if (
              blocked &&
              kind === (operation === "grant" ? "reauth" : "maintenance") &&
              attached
            ) {
              denied.push(leg);
              return false;
            }
            return true;
          },
        });
        const socket = fixture.relay.currentLeg();
        const mint =
          operation === "grant" ? await holdReauthMint(fixture) : null;
        const sent = vi.spyOn(socket, "send");
        blocked = true;
        if (mint) mint.resolve(OK_GRANT);
        else if (operation === "pong")
          socket.onmessage?.({ type: "text", data: "relay-ping" });
        else await step(RELAY_PING_INTERVAL_MS + RELAY_PING_TICK_MS);
        await settleNoise();
        expect(sent).not.toHaveBeenCalled();
        expect(denied).toHaveLength(1);
        expect(denied[0]).toBe(attachedLeg);
      },
    );
  });

  describe("pulled starts", () => {
    function request(session: Session, handoff: () => void) {
      const original = onHostHandoff(new AbortController().signal, handoff);
      const signal = carryHostDispatch(new AbortController().signal, original);
      return trackedStatus(session, {}, signal);
    }

    for (const kind of ["request", "subscribe"] as const) {
      for (const outcome of ["release", "fail"] as const) {
        it(
          "withholds an interrupted " +
            kind +
            " on seal " +
            outcome +
            " before resume",
          async () => {
            let allowed = true;
            const fixture = await readyFixture({
              ...LIVE,
              permit: (operation) => operation.kind !== kind || allowed,
            });
            const { session, relay } = fixture;
            const seal = holdSeal();
            const handed = vi.fn();
            const call = kind === "request" ? request(session, handed) : null;
            const stream =
              kind === "subscribe"
                ? session.subscribe(STREAM_METHOD, { cursor: null })
                : null;
            await seal.entered;
            allowed = false;
            relay.dropLeg(1006, "net");
            seal[outcome]();
            await settleNoise();
            // Permission returns before recovery. The veto at settlement must stick.
            allowed = true;
            await untilResumed(fixture, 1);
            expect(
              relay.clientFrames.slice(2).map((frame) => frame.type),
            ).toEqual([MuxFrameType.RESUME]);
            if (call) {
              expect(call.error).toBeInstanceOf(RetryableTransportError);
              expect(mayHaveReachedHost(call.error)).toBe(false);
              expect(handed).not.toHaveBeenCalled();
            } else {
              expect(stream?.hasSentOpenRequest()).toBe(false);
            }
          },
        );

        it.each([
          "before attachment",
          "after attachment",
          "after another loss",
        ])(
          "keeps one " + kind + " on seal " + outcome + " %s",
          async (when) => {
            const fixture = await readyFixture(LIVE);
            const { session, relay } = fixture;
            const seal = holdSeal();
            const handed = vi.fn();
            const call = kind === "request" ? request(session, handed) : null;
            const stream =
              kind === "subscribe"
                ? session.subscribe(STREAM_METHOD, { cursor: null })
                : null;
            await seal.entered;
            relay.dropLeg(1006, "net");
            if (when !== "before attachment") {
              await advanceUntil(() => relay.legs.length === 2, 30_000);
              expect(relay.currentLeg().binarySends).toBe(0);
              if (when === "after another loss")
                relay.dropLeg(1006, "net again");
            }
            seal[outcome]();
            await untilResumed(fixture, 1);
            const leg = when === "after another loss" ? 2 : 1;
            expect(
              relay.clientFrames
                .filter((frame) => frame.leg === leg)
                .map((frame) => frame.type),
            ).toEqual([
              MuxFrameType.RESUME,
              kind === "request"
                ? MuxFrameType.REQUEST
                : MuxFrameType.SUBSCRIBE,
            ]);
            expect(relay.handshakes).toBe(1);
            if (call !== null) {
              expect(relay.requestStreamIds).toHaveLength(1);
              expect(call.value).toEqual({ ready: true });
              expect(handed).toHaveBeenCalledTimes(1);
            } else {
              expect(relay.subscribedStreams).toHaveLength(2);
              expect(stream?.hasSentOpenRequest()).toBe(true);
            }
          },
        );
      }
    }

    it("orders the counted gap, a resealed start and the queued work across another loss", async () => {
      const fixture = await readyFixture(LIVE);
      const { session, relay } = fixture;
      relay.host().hostAway = true;
      const encrypt = NoiseChannel.prototype.encrypt;
      const counted = track(callStatus(session));
      await settleNoise();
      relay.host().hostAway = false;
      const seal = holdSeal();
      const second = session.subscribe(STREAM_METHOD, { cursor: null });
      await seal.entered;
      fixture.stream.sendClientFrame(
        { kind: "noop", hasBinaryPayload: false },
        null,
      );
      relay.dropLeg(1006, "net");
      seal.release();
      // Drop the next leg as the provisional tail itself is being resealed.
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
        async function (this: NoiseChannel, frame: Uint8Array) {
          if (frame[1] === MuxFrameType.SUBSCRIBE && relay.legs.length === 2) {
            await relay.host().queue;
            relay.dropLeg(1006, "lost on replay");
          }
          return encrypt.call(this, frame);
        },
      );
      await untilResumed(fixture, 2);
      expect(
        relay.clientFrames
          .filter((frame) => frame.leg > 0)
          .map((frame) => frame.type),
      ).toEqual([
        MuxFrameType.RESUME,
        MuxFrameType.REQUEST,
        MuxFrameType.RESUME,
        MuxFrameType.SUBSCRIBE,
        MuxFrameType.STREAM_FRAME,
      ]);
      expect(second.hasSentOpenRequest()).toBe(true);
      expect(counted.value).toEqual({ ready: true });
    });

    it.each(["release", "fail"] as const)(
      "vetoes a request on seal %s without handoff, CLOSE or replay",
      async (outcome) => {
        let allowed = true;
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind }) => kind !== "request" || allowed,
        });
        const { session, relay } = fixture;
        const host = relay.host();
        const seal = holdSeal();
        const handed = vi.fn();
        const call = request(session, handed);
        await seal.entered;
        allowed = false;
        seal[outcome]();
        await settleNoise();
        await host.queue;
        expect(relay.requestStreamIds).toEqual([]);
        expect(call.settled).toBe(true);
        expect(call.error).toBeInstanceOf(Error);
        expect(mayHaveReachedHost(call.error)).toBe(false);
        expect(handed).not.toHaveBeenCalled();
        expect(session.isReady()).toBe(true);
        allowed = true;
        relay.dropLeg(1006, "net");
        await untilResumed(fixture, 1);
        expect(relay.clientFrames.map((frame) => frame.type)).toEqual([
          MuxFrameType.OPEN,
          MuxFrameType.SUBSCRIBE,
          MuxFrameType.RESUME,
        ]);
      },
    );

    it("preserves the final bulk credit and window for an existing stream on first K", async () => {
      const enqueue = vi.spyOn(PriorityScheduler.prototype, "enqueue");
      let firstKey = false;
      const fixture = await readyFixture({
        ...LIVE,
        permit: ({ kind, attached }) =>
          !firstKey ||
          (attached &&
            (kind === "continuation" ||
              kind === "maintenance" ||
              kind === "reauth")),
      });
      const { session, relay } = fixture;
      const tunnel = new ClientTunnel(session);
      await until(() => tunnel.opens === 1);
      const scheduler = enqueue.mock.contexts[0];
      if (!(scheduler instanceof PriorityScheduler))
        throw new Error("Expected the active writer");
      scheduler.adoptNegotiatedCreditWindow(1);
      scheduler.paceBulk();
      const charges = vi.spyOn(BulkSendWindow.prototype, "noteSent");
      const seal = holdSeal();
      const second = new ClientTunnel(session);
      await seal.entered;
      firstKey = true;
      seal.release();
      await settleNoise();
      expect(relay.subscribedStreams).toHaveLength(2);
      expect(second.resets).toHaveLength(1);
      expect(scheduler.availableCredits()).toBe(1);
      expect(charges).not.toHaveBeenCalled();
      const payload = bytesOf(24, 5);
      tunnel.write(payload);
      await settleNoise();
      await relay.host().queue;
      expect(onlyTunnel(relay).received).toEqual([payload]);
      expect(charges).toHaveBeenCalledTimes(1);
      expect(
        relay.clientFrames.some((frame) => frame.type === MuxFrameType.CLOSE),
      ).toBe(false);
      const mint = await holdReauthMint(fixture);
      mint.resolve(OK_GRANT);
      await settleNoise();
      expect(relay.currentLeg().textSends).toHaveLength(1);
      relay.dropLeg(1006, "net");
      await step(30_000);
      expect(relay.legs).toHaveLength(1);
    });

    it("reports handoff before a throwing socket reenters and only once across replay", async () => {
      const fixture = await readyFixture(LIVE);
      const { session, relay } = fixture;
      const handed = vi.fn();
      let countAtSend = -1;
      vi.spyOn(relay.currentLeg(), "send").mockImplementationOnce(() => {
        countAtSend = handed.mock.calls.length;
        throw new Error("send failed");
      });
      const call = request(session, handed);
      await untilResumed(fixture, 1);
      expect(countAtSend).toBe(1);
      expect(handed).toHaveBeenCalledTimes(1);
      expect(call.value).toEqual({ ready: true });
      expect(relay.requestStreamIds).toHaveLength(1);
    });

    it.each([
      { loss: "drop", revoke: true },
      { loss: "reconnect", revoke: true },
      { loss: "drop", revoke: false },
      { loss: "reconnect", revoke: false },
    ])(
      "counted SUBSCRIBE at dial capture (loss=$loss, revoke=$revoke)",
      async ({ loss, revoke }) => {
        let withdrawn = false;
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind }) => kind !== "subscribe" || !withdrawn,
        });
        const { session, relay } = fixture;
        const captured = vi.fn(() => {
          withdrawn = revoke;
          loseLeg(fixture, loss);
        });
        const stream = session.subscribe(STREAM_METHOD, { cursor: null });
        stream.captureFirstSubscribeDial?.({
          set dial(_value) {
            captured();
          },
          get dial() {
            return undefined;
          },
        });
        await settleNoise();
        expect(captured).toHaveBeenCalledOnce();
        await advanceUntil(
          () => relay.legs.length >= 2 && session.isReady(),
          30_000,
        );
        await relay.host().queue;
        expect(relay.subscribedStreams).toEqual(revoke ? [1] : [1, 2]);
        expect(relay.resumes).toHaveLength(revoke ? 0 : 1);
        expect(captured).toHaveBeenCalledOnce();
      },
    );

    it.each([true, false])(
      "counted REQUEST at handoff during a drop (revoke=%s)",
      async (revoke) => {
        // Draw zero first-redial spread to isolate the handoff from the timer.
        vi.spyOn(Math, "random").mockReturnValue(0);
        let withdrawn = false;
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind }) => kind !== "request" || !withdrawn,
        });
        const { session, relay } = fixture;
        const backoff = observeBackoff(fixture.stream);
        const handed = vi.fn(() => {
          withdrawn = revoke;
          relay.dropLeg(1006, "net");
        });
        const call = request(session, handed);
        await settleNoise();
        await step(0);
        expect({
          legs: relay.legs.length,
          waits: backoff.mock.calls.length,
        }).toEqual({ legs: 2, waits: 0 });
        await until(() => session.isReady());
        await relay.host().queue;
        expect(handed).toHaveBeenCalledOnce();
        expect(relay.requestStreamIds).toEqual(revoke ? [] : [2]);
        if (revoke) expect(mayHaveReachedHost(call.error)).toBe(true);
        else expect(call.value).toEqual({ ready: true });
      },
    );

    it("never replays a counted request vetoed at the socket", async () => {
      let checks = 0;
      const { session, relay, spies } = await readyFixture({
        ...LIVE,
        permit: ({ kind }) => kind !== "request" || ++checks !== 3,
      });
      const handed = vi.fn();
      const call = request(session, handed);
      await settleNoise();
      expect(checks).toBe(3);
      expect(relay.requestStreamIds).toEqual([]);
      await advanceUntil(
        () => relay.legs.length >= 2 && session.isReady(),
        30_000,
      );
      await relay.host().queue;
      expect(relay.requestStreamIds).toEqual([]);
      expect(relay.handshakes).toBe(2);
      expect(relay.resumes).toEqual([]);
      expect(handed).toHaveBeenCalledTimes(1);
      expect(call.error).toBeInstanceOf(HostTransportFailureError);
      expect(mayHaveReachedHost(call.error)).toBe(true);
      expect(spies.reportDialRefusal).not.toHaveBeenCalled();
      expect(spies.reportDialIndeterminate).toHaveBeenCalledOnce();
    });

    it("checks permission again after handoff reenters before socket send", async () => {
      let allowed = true;
      const { session, relay } = await readyFixture({
        ...LIVE,
        permit: () => allowed,
      });
      const leg = relay.currentLeg();
      const before = leg.binarySends;
      const handed = vi.fn(() => {
        allowed = false;
      });
      const call = request(session, handed);
      await settleNoise();
      expect(handed).toHaveBeenCalledTimes(1);
      expect(leg.binarySends).toBe(before);
      expect(mayHaveReachedHost(call.error)).toBe(true);
    });

    it.each(["release", "fail"] as const)(
      "discards the chunked upload and tail on veto at seal %s",
      async (outcome) => {
        let allowed = true;
        const fixture = await readyFixture({
          ...LIVE,
          permit: ({ kind }) => kind !== "request" || allowed,
        });
        const { session, relay } = fixture;
        const seal = holdSeal();
        const handed = vi.fn();
        const signal = onHostHandoff(new AbortController().signal, handed);
        const call = trackedStatus(
          session,
          { padding: "u".repeat(2 * BULK_CHUNK_SIZE_BYTES) },
          signal,
        );
        await seal.entered;
        allowed = false;
        seal[outcome]();
        await settleNoise();
        expect(handed).not.toHaveBeenCalled();
        expect(call.settled).toBe(true);
        expect(mayHaveReachedHost(call.error)).toBe(false);
        expect(session.isHostAttached()).toBe(true);
        allowed = true;
        relay.hostDetach();
        relay.hostAttach();
        await untilResumed(fixture, 1);
        const survivor = track(callStatus(session));
        await settleNoise();
        expect(survivor.value).toEqual({ ready: true });
        expect(relay.clientFrames.slice(2).map((f) => f.type)).toEqual([
          MuxFrameType.RESUME,
          MuxFrameType.REQUEST,
        ]);
      },
    );

    for (const action of ["abort", "close"] as const) {
      it.each(["seal", "detached", "gap"] as const)(
        "drops a start on " + action + " during %s and preserves later work",
        async (when) => {
          const fixture = await readyFixture(LIVE);
          const { relay, session } = fixture;
          const encrypt = NoiseChannel.prototype.encrypt;
          if (when === "gap") {
            relay.host().hostAway = true;
            fixture.stream.sendClientFrame(
              { kind: "noop", hasBinaryPayload: false },
              null,
            );
            await settleNoise();
            relay.host().hostAway = false;
          }
          const seal = holdSeal();
          const controller = new AbortController();
          const handed = vi.fn();
          const pending =
            action === "abort"
              ? trackedStatus(
                  session,
                  {},
                  onHostHandoff(controller.signal, handed),
                )
              : null;
          const stream =
            action === "close"
              ? session.subscribe(STREAM_METHOD, { cursor: null })
              : null;
          await seal.entered;
          const next = track(callStatus(session));
          const cancel = () => {
            controller.abort();
            stream?.close();
          };
          if (when === "seal") cancel();
          else relay.hostDetach();
          seal.release();
          await settleNoise();
          if (when === "detached") {
            cancel();
            relay.hostAttach();
          }
          if (when === "gap") {
            vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
              encrypt,
            );
            const gap = holdSeal();
            relay.hostAttach();
            await gap.entered;
            cancel();
            gap.release();
          }
          await settleNoise();
          expect(handed).not.toHaveBeenCalled();
          if (pending) expect(pending.error).toBeInstanceOf(Error);
          if (stream) expect(stream.hasSentOpenRequest()).toBe(false);
          expect(relay.clientFrames.slice(2).map((f) => f.type)).toEqual([
            ...(when === "seal" ? [] : [MuxFrameType.RESUME]),
            ...(when === "gap" ? [MuxFrameType.STREAM_FRAME] : []),
            MuxFrameType.REQUEST,
          ]);
          expect(next.value).toEqual({ ready: true });
        },
      );
    }

    it("withdraws a provisional request after detach before its replay seal", async () => {
      let allowed = true;
      const fixture = await readyFixture({
        ...LIVE,
        permit: ({ kind }) => kind !== "request" || allowed,
      });
      const { relay, session } = fixture;
      const seal = holdSeal();
      const handed = vi.fn();
      const call = request(session, handed);
      await seal.entered;
      relay.hostDetach();
      seal.release();
      await settleNoise();
      const seals = vi.mocked(NoiseChannel.prototype.encrypt).mock.calls;
      const attempted = seals.length;
      allowed = false;
      relay.hostAttach();
      await untilResumed(fixture, 1);
      expect(seals.slice(attempted).map(([bytes]) => bytes[1])).toEqual([
        MuxFrameType.RESUME,
      ]);
      expect(call.error).toBeInstanceOf(RetryableTransportError);
      expect(handed).not.toHaveBeenCalled();
      expect(relay.requestStreamIds).toEqual([]);
    });

    it("charges a provisional bulk subscription once across two lost legs", async () => {
      const enqueue = vi.spyOn(PriorityScheduler.prototype, "enqueue");
      const fixture = await readyFixture(LIVE);
      const { session, relay } = fixture;
      const scheduler = enqueue.mock.contexts[0];
      if (!(scheduler instanceof PriorityScheduler))
        throw new Error("Expected the active writer");
      scheduler.adoptNegotiatedCreditWindow(1);
      scheduler.paceBulk();
      const charges = vi.spyOn(BulkSendWindow.prototype, "noteSent");
      const seal = holdSeal();
      const tunnel = new ClientTunnel(session);
      await seal.entered;
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);
      relay.dropLeg(1006, "second loss");
      expect(charges).not.toHaveBeenCalled();
      seal.release();
      await untilResumed(fixture, 1);
      expect(scheduler.availableCredits()).toBe(0);
      expect(charges).toHaveBeenCalledTimes(1);
      expect(tunnel.opens).toBe(1);
    });

    it("retains uncertainty for a held request when a second claim opens a fresh session", async () => {
      const { relay, session } = await readyFixture(LIVE);
      const seal = holdSeal();
      const handed = vi.fn();
      const call = request(session, handed);
      await seal.entered;
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);
      relay.expireRows = true;
      relay.dropLeg(1006, "second loss");
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      seal.release();
      await settleNoise();
      expect(call.error).toBeInstanceOf(HostTransportFailureError);
      expect(mayHaveReachedHost(call.error)).toBe(true);
      expect(handed).not.toHaveBeenCalled();
      expect(relay.requestStreamIds).toEqual([]);
      expect(relay.resumes).toEqual([]);
    });

    it("keeps a live seal failure on the connection failure path", async () => {
      const { session, relay } = await readyFixture(LIVE);
      const seal = holdSeal();
      const handed = vi.fn();
      const call = request(session, handed);
      await seal.entered;
      seal.fail();
      await settleNoise();
      expect(call.error).toBeInstanceOf(HostTransportFailureError);
      expect(mayHaveReachedHost(call.error)).toBe(true);
      expect(handed).not.toHaveBeenCalled();
      expect(relay.legs[0].closed).toBe(true);
    });

    it("keeps timeout uncertainty only for the active seal and never sends either ended request", async () => {
      const { session, relay } = await readyFixture(LIVE);
      const seal = holdSeal();
      const active = track(callStatus(session));
      await seal.entered;
      const queued = track(callStatus(session));
      await step(30_000);
      expect(active.settled && queued.settled).toBe(true);
      expect(mayHaveReachedHost(active.error)).toBe(true);
      expect(mayHaveReachedHost(queued.error)).toBe(false);
      seal.release();
      await settleNoise();
      expect(relay.requestStreamIds).toEqual([]);
      expect(
        relay.clientFrames.some((frame) => frame.type === MuxFrameType.CLOSE),
      ).toBe(false);
    });
  });

  describe("abandoned unary requests", () => {
    const timeoutMs = 3_000;
    const key = "same-operation";
    const send = (
      session: Session,
      payload: string,
      signal: AbortSignal | null,
    ): Promise<unknown> =>
      session.sendUnary(
        STATUS_METHOD,
        { payload },
        key,
        signal,
        null,
        timeoutMs,
        false,
        null,
      );

    it.each(["timeout", "withdrawal", "stale dispatch"] as const)(
      "suppresses a first write still sealing when it ends by %s",
      async (end) => {
        const { relay, session } = await readyFixture(LIVE);
        const records = vi.spyOn(WithdrawableWrites.prototype, "record");
        const gate = deferred<void>();
        const sealing = deferred<void>();
        const encrypt = NoiseChannel.prototype.encrypt;
        const seal = vi
          .spyOn(NoiseChannel.prototype, "encrypt")
          .mockImplementationOnce(async function (this: NoiseChannel, bytes) {
            sealing.resolve();
            await gate.promise;
            return encrypt.call(this, bytes);
          });
        const controller = new AbortController();
        let current = true;
        const handedOff = vi.fn();
        const signal = onHostHandoff(
          guardHostDispatch(controller.signal, () => current),
          handedOff,
        );
        const abandoned = track(send(session, "abandoned", signal));
        await sealing.promise;
        const { streamId } = decodeMuxFrame(seal.mock.calls[0][0]);
        try {
          if (end === "timeout") {
            await step(timeoutMs);
            expect(abandoned.settled).toBe(true);
          } else if (end === "withdrawal") {
            controller.abort();
          } else {
            current = false;
          }
        } finally {
          gate.resolve();
        }
        const wanted = track(callStatus(session));
        await until(() => wanted.settled);
        expect(abandoned.settled).toBe(true);
        expect(wanted.value).toEqual({ ready: true });
        expect(mayHaveReachedHost(abandoned.error)).toBe(end === "timeout");
        expect(handedOff).not.toHaveBeenCalled();
        expect(
          records.mock.calls.map(([, write]) => [
            write.signal,
            write.shouldWithdraw,
          ]),
        ).toEqual([[null, null]]);
        expect(relay.requestStreamIds).toHaveLength(1);
        expect(relay.requestStreamIds).not.toContain(streamId);
        // A start is counted only at the socket write, so nothing takes its
        // place on the wire.
        expect(
          relay.applicationFrames.filter(
            (frame) => frame.streamId === streamId,
          ),
        ).toEqual([]);
      },
    );

    it.each(["before replay", "during replay seal", "after replay"] as const)(
      "handles a missing unary timing out %s and preserves a new attempt with the same key",
      async (order) => {
        const fixture = await readyFixture({
          ...LIVE,
          advertiseIdempotency: true,
        });
        const { relay, session } = fixture;
        const host = relay.host();
        const receive = vi.spyOn(host.ledger, "receive");
        const leg = relay.currentLeg();
        const before = leg.binarySends;
        host.hostAway = true;
        relay.holdUnary = true;
        const first = track(send(session, "first", null));
        await until(() => leg.binarySends === before + 1);
        relay.hostDetach();
        const expiresFirst = order !== "after replay";
        if (order === "before replay") await step(timeoutMs);
        if (order === "during replay seal") {
          const sealing = deferred<void>();
          const gate = deferred<void>();
          const encrypt = NoiseChannel.prototype.encrypt;
          vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementation(
            async function (this: NoiseChannel, bytes) {
              if (bytes[1] === MuxFrameType.REQUEST) {
                sealing.resolve();
                await gate.promise;
              }
              return encrypt.call(this, bytes);
            },
          );
          relay.hostAttach();
          try {
            await sealing.promise;
            expect(first.settled).toBe(false);
            await step(timeoutMs);
          } finally {
            gate.resolve();
          }
        } else {
          relay.hostAttach();
        }
        await untilResumed(fixture, 1);
        expect(relay.requestStreamIds).toHaveLength(expiresFirst ? 0 : 1);
        expect(
          relay.applicationFrames.filter(
            (frame) => frame.type === MuxFrameType.CREDIT,
          ),
        ).toHaveLength(expiresFirst ? 1 : 0);
        if (!expiresFirst) await step(timeoutMs);
        expect(first.error).toBeInstanceOf(RetryableTransportError);
        expect(mayHaveReachedHost(first.error)).toBe(true);

        relay.holdUnary = false;
        const retry = track(send(session, "retry", null));
        await until(() => retry.settled);
        expect(retry.value).toEqual({ ready: true });
        const requests = receive.mock.calls.flatMap(([plaintext]) => {
          const frame = decodeMuxFrame(plaintext);
          return frame.type === MuxFrameType.REQUEST && frame.binary !== null
            ? [
                {
                  id: frame.streamId,
                  payload: decodeMuxMessageBody(frame.binary).json,
                },
              ]
            : [];
        });
        expect(requests.map(({ payload }) => payload?.idempotencyKey)).toEqual(
          expiresFirst ? [key] : [key, key],
        );
        expect(new Set(requests.map(({ id }) => id)).size).toBe(
          requests.length,
        );
        expect(requests.at(-1)?.payload?.params).toEqual({ payload: "retry" });
      },
    );

    it.each([0, 1])(
      "keeps all replayed request chunks consistent when the peer counted %i",
      async (counted) => {
        const fixture = await readyFixture(LIVE);
        const { relay, session } = fixture;
        const host = relay.host();
        // Leave at least two fragments in the gap when the first was counted.
        const payload = "x".repeat(BULK_CHUNK_SIZE_BYTES * 2);
        const leg = relay.currentLeg();
        const before = leg.binarySends;
        host.hostAway = counted === 0;
        const write = relay.onClientSend.bind(relay);
        vi.spyOn(relay, "onClientSend").mockImplementation((socket, data) => {
          write(socket, data);
          if (socket === leg && socket.binarySends === before + 1)
            host.hostAway = true;
        });
        const first = track(send(session, payload, null));
        await until(() => leg.binarySends === before + 3);
        await host.queue;
        expect(host.reassembler.pendingStreamCount).toBe(counted);
        relay.hostDetach();
        await step(timeoutMs);
        expect(mayHaveReachedHost(first.error)).toBe(true);

        relay.hostAttach();
        await untilResumed(fixture, 1);
        expect(host.reassembler.pendingStreamCount).toBe(0);
        expect(relay.requestStreamIds).toHaveLength(counted);
        expect(
          relay.applicationFrames
            .filter((frame) => frame.type === MuxFrameType.CREDIT)
            .map((frame) => frame.seq),
        ).toEqual(counted === 0 ? [0, 1, 2] : []);
        const wanted = track(callStatus(session));
        await until(() => wanted.settled);
        expect(wanted.value).toEqual({ ready: true });
      },
    );
  });

  describe("a frame still sealing when the leg goes", () => {
    it("is not sent by the sealing path on either leg and reaches the host once through the gap", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;

      const call = track(callStatus(session));
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);
      await untilResumed(fixture, 1);
      await until(() => call.settled);

      expect(call.value).toEqual({ ready: true });
      expect(relay.requestStreamIds).toHaveLength(1);
      expect(
        relay.clientFrames
          .filter((frame) => frame.leg === 1)
          .map((frame) => frame.type),
      ).toEqual([MuxFrameType.RESUME, MuxFrameType.REQUEST]);
      expect(relay.handshakes).toBe(1);
    });
  });

  describe("a SUBSCRIBE still sealing when the leg goes", () => {
    it("counts as sent once the gap resend hands it to the next leg", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const sealed = deferred<Uint8Array>();
      const encryptSpy = vi
        .spyOn(NoiseChannel.prototype, "encrypt")
        .mockImplementationOnce(() => sealed.promise);

      const second = session.subscribe(STREAM_METHOD, { cursor: null });
      await until(() => encryptSpy.mock.calls.length === 1);
      const streamId = encodedSubscribeStreamId(encryptSpy.mock.calls[0][0]);
      expect(streamId).not.toBeNull();
      relay.dropLeg(1006, "net");
      await step(0);
      sealed.resolve(new Uint8Array([1, 2, 3]));
      await untilResumed(fixture, 1);
      await until(() => relay.subscribedStreams.includes(streamId ?? -1));

      // Its only SUBSCRIBE is the resend on the next leg: the held seal sent
      // nothing on the leg that went.
      expect(
        relay.clientFrames
          .filter((frame) => frame.leg === 1)
          .map((frame) => frame.type),
      ).toEqual([MuxFrameType.RESUME, MuxFrameType.SUBSCRIBE]);
      expect(
        relay.subscribedStreams.filter((id) => id === streamId),
      ).toHaveLength(1);
      expect(second.hasSentOpenRequest()).toBe(true);
    });
  });

  describe("a claim dial's late completions", () => {
    /**
     * Claim mint #1 is outstanding after `forceReconnect` when an old inbound
     * frame, a retryable host FATAL whose decrypt was held, goes through. That
     * is a failure of the session itself: it ends the relink and rebuilds, and
     * the dial goes with the connection it was made for. (No leg-plane loss can
     * reach a dial whose mint is outstanding: the old leg is closed and its
     * handlers detached, and no claim socket exists until the mint is done.)
     * Returns the controls and the legs dialled by then.
     */
    async function rebuildDuringFirstClaimMint(fixture: Fixture): Promise<{
      readonly mint1: Deferred<AttachGrantProvision>;
      readonly legsAtRebuild: number;
    }> {
      const { relay, session, grants } = fixture;
      const held = holdNextDecrypt();
      await relay.sendSessionFatal("INTERNAL_ERROR", true, null);
      await until(() => held.spy.mock.calls.length === 1);
      const mint1 = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint1.promise);

      session.forceReconnect("test");
      await step(0);
      expect(grants).toHaveBeenCalledTimes(2);

      held.release();
      await step(0);
      expect(relay.resumes).toEqual([]);
      return { mint1, legsAtRebuild: relay.legs.length };
    }

    /** The rebuild finishes: a second handshake, and no leg ever claims again. */
    async function untilRebuilt(fixture: Fixture): Promise<void> {
      const { relay, session } = fixture;
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => session.isReady());
      for (const leg of relay.legs.slice(1)) {
        expect(leg.claim).toBeNull();
      }
      expect(relay.sessions).toHaveLength(2);
    }

    it("ignores a retired mint that completes ok before the rebuild dials: no claim leg, and the session rebuilds", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const { mint1, legsAtRebuild } =
        await rebuildDuringFirstClaimMint(fixture);

      mint1.resolve(OK_GRANT);
      await step(0);
      expect(relay.legs).toHaveLength(legsAtRebuild);

      await untilRebuilt(fixture);
      expect(relay.legs).toHaveLength(2);
    });

    it("ignores a retired mint that completes ok after the rebuild: no extra socket", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const { mint1 } = await rebuildDuringFirstClaimMint(fixture);
      await untilRebuilt(fixture);

      mint1.resolve(OK_GRANT);
      await step(30_000);

      expect(relay.legs).toHaveLength(2);
      expect(fixture.session.isReady()).toBe(true);
    });

    it("ignores a retired mint that completes unavailable: no new backoff, no evidence", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, spies } = fixture;
      const { mint1 } = await rebuildDuringFirstClaimMint(fixture);
      await untilRebuilt(fixture);
      const indeterminate = spies.reportDialIndeterminate.mock.calls.length;

      mint1.resolve({
        kind: "unavailable",
        detail: "authn down",
        context: "x",
      });
      await step(60_000);

      expect(relay.legs).toHaveLength(2);
      expect(relay.handshakes).toBe(2);
      expect(fixture.session.isReady()).toBe(true);
      expect(spies.reportDialIndeterminate.mock.calls).toHaveLength(
        indeterminate,
      );
    });

    it("ignores a retired mint that rejects: the rebuilt session and its leg are untouched", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const { mint1 } = await rebuildDuringFirstClaimMint(fixture);
      await untilRebuilt(fixture);

      mint1.reject(new Error("the mint failed late"));
      await step(60_000);

      expect(relay.legs).toHaveLength(2);
      expect(relay.legs[1]?.closes).toEqual([]);
      expect(relay.handshakes).toBe(2);
      expect(fixture.session.isReady()).toBe(true);
    });

    it("ignores a retired mint that is refused: the session does not go terminal", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const { mint1 } = await rebuildDuringFirstClaimMint(fixture);
      await untilRebuilt(fixture);

      mint1.resolve({
        kind: "refused",
        detail: "frozen",
        context: "x",
        fatal: {
          code: "UNAUTHORIZED",
          reason: "late verdict",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      await step(1_000);

      expect(session.isClosed()).toBe(false);
      expect(session.terminalFatal()).toBeNull();
      expect(session.isReady()).toBe(true);
      expect(relay.legs).toHaveLength(2);
    });

    it("walks the ladder and claims again with the same key when the live claim mint rejects", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants, session } = fixture;
      const held = relay.host();
      const mint = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint.promise);

      session.forceReconnect("test");
      await step(0);
      expect(grants).toHaveBeenCalledTimes(2);
      mint.reject(new Error("authn unreachable"));
      await step(0);
      await advanceUntil(() => grants.mock.calls.length === 3, 5_000);
      await untilResumed(fixture, 1);

      expect(relay.legs).toHaveLength(2);
      expect(relay.legs[1]?.claim).toBe(claimOf(held));
      expect(relay.handshakes).toBe(1);
      expect(relay.sessions).toHaveLength(1);
    });
  });

  describe("completions that land after their leg went", () => {
    it("does not let a frame that finishes sealing after the leg went disturb the claim under way", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, grants, stream } = fixture;
      const sealed = deferred<Uint8Array>();
      const encryptSpy = vi
        .spyOn(NoiseChannel.prototype, "encrypt")
        .mockImplementationOnce(() => sealed.promise);
      const mint1 = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint1.promise);
      stream.sendClientFrame({ kind: "noop", hasBinaryPayload: false }, null);
      await step(0);
      expect(encryptSpy).toHaveBeenCalledTimes(1);

      session.forceReconnect("test");
      await step(0);
      expect(grants).toHaveBeenCalledTimes(2);
      sealed.resolve(new Uint8Array([1, 2, 3]));
      await step(5_000);

      // Mint #1 is still the only claim dial: nothing restarted it.
      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.legs).toHaveLength(1);
      mint1.resolve(OK_GRANT);
      await untilResumed(fixture, 1);
      expect(relay.legs).toHaveLength(2);
    });

    it("does not let a write that fails after the leg went disturb the claim under way", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, grants, stream } = fixture;
      const sealed = deferred<Uint8Array>();
      vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
        () => sealed.promise,
      );
      const mint1 = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint1.promise);
      stream.sendClientFrame({ kind: "noop", hasBinaryPayload: false }, null);
      await step(0);

      session.forceReconnect("test");
      await step(0);
      expect(grants).toHaveBeenCalledTimes(2);
      sealed.reject(new Error("the seal failed"));
      await step(5_000);

      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.legs).toHaveLength(1);
      mint1.resolve(OK_GRANT);
      await untilResumed(fixture, 1);
      expect(session.isReady()).toBe(true);
    });

    it("does not let a RESUME that fails to seal after its exchange was cancelled rebuild the session", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const sealed = deferred<Uint8Array>();
      const encryptSpy = vi
        .spyOn(NoiseChannel.prototype, "encrypt")
        .mockImplementationOnce(() => sealed.promise);

      relay.hostAttach();
      await until(() => encryptSpy.mock.calls.length === 1);
      relay.hostDetach();
      sealed.reject(new Error("the seal failed"));
      await step(RESUME_MASK_MS - 1_000);

      expect(relay.legs).toHaveLength(1);
      expect(relay.handshakes).toBe(1);
      expect(session.isReady()).toBe(true);
    });

    it("does not let a Noise begin that fails after the session closed restart anything", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const begin = deferred<NoiseChannel>();
      vi.spyOn(NoiseChannel, "begin").mockImplementationOnce(
        () => begin.promise,
      );
      relay.expireRows = true;

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);
      await until(() => relay.legs[1]?.session !== null);
      await step(0);
      session.close();
      begin.reject(new Error("the key could not be imported"));
      await step(60_000);

      expect(relay.legs).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("does not re-present a grant on a leg whose ack is still outstanding when a re-auth mint completes", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const reauthMint = await holdReauthMint(fixture);

      relay.swallowAcks = true;
      session.forceReconnect("test");
      await advanceUntil(() => relay.legs.length === 2, 5_000);
      reauthMint.resolve(OK_GRANT);
      await step(1_000);

      expect(relay.legs[1]?.textSends).toEqual([]);
    });
  });

  describe("a held session superseded between its grant and the wire", () => {
    /** Every dial outcome the session has recorded. */
    function dialOutcomes(spies: EvidenceSpies): number[] {
      return [
        spies.reportDialSuccess.mock.calls.length,
        spies.reportDialRefusal.mock.calls.length,
        spies.reportDialHostAbsent.mock.calls.length,
        spies.reportDialIndeterminate.mock.calls.length,
      ];
    }

    /** The next mint succeeds, and the identity is withdrawn as it returns. */
    function supersededOnNextMint(): {
      readonly config: FixtureConfig;
      readonly mint: () => Promise<AttachGrantProvision>;
    } {
      let admitted = true;
      return {
        config: { ...LIVE, identityAdmitted: () => admitted },
        mint: () => {
          admitted = false;
          return Promise.resolve(OK_GRANT);
        },
      };
    }

    it("opens no claim leg and records no dial outcome", async () => {
      const superseded = supersededOnNextMint();
      const { relay, spies, grants } = await readyFixture(superseded.config);
      // Taken as the claim asks for its grant: the drop has its own outcome.
      let outcomes: number[] | null = null;
      grants.mockImplementationOnce(() => {
        outcomes = dialOutcomes(spies);
        return superseded.mint();
      });

      relay.dropLeg(1006, "server-drop");
      await step(RECONNECT_MAX_BACKOFF_MS);

      expect(grants.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(relay.legs).toHaveLength(1);
      expect(dialOutcomes(spies)).toEqual(outcomes);
    });

    it("sends no re-auth grant on its leg and records no dial outcome", async () => {
      const superseded = supersededOnNextMint();
      const { relay, spies, grants } = await readyFixture(superseded.config);
      const outcomes = dialOutcomes(spies);
      grants.mockImplementationOnce(superseded.mint);

      await advanceFeedingHost(
        relay,
        CLIENT_REAUTH_INTERVAL_MS + CLIENT_REAUTH_JITTER_MS,
      );

      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.currentLeg().textSends).toEqual([]);
      expect(dialOutcomes(spies)).toEqual(outcomes);
    });
  });

  describe("completions that land after the new leg's same-session ack", () => {
    it("lets a write on the old leg fail without rebuilding: the frame goes through the gap, once", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, stream } = fixture;
      relay.holdUnary = true;
      const call = track(callStatus(session));
      await until(() => relay.pendingRequests.length === 1);
      const sealed = deferred<Uint8Array>();
      const encryptSpy = vi
        .spyOn(NoiseChannel.prototype, "encrypt")
        .mockImplementationOnce(() => sealed.promise);
      stream.sendClientFrame({ kind: "noop", hasBinaryPayload: false }, null);
      await step(0);
      expect(encryptSpy).toHaveBeenCalledTimes(1);
      const framesBefore = relay.clientFrames.length;

      session.forceReconnect("test");
      await advanceUntil(() => relay.legs.length === 2, 5_000);
      // The ack is in; the exchange waits for the old leg's write to settle.
      await step(0);
      expect(relay.resumes).toHaveLength(0);
      sealed.reject(new Error("the old leg's seal failed"));
      await untilResumed(fixture, 1);

      expect(relay.legs).toHaveLength(2);
      expect(relay.legs[1]?.closes).toEqual([]);
      expect(relay.handshakes).toBe(1);
      expect(relay.sessions).toHaveLength(1);
      expect(session.isReady()).toBe(true);
      expect(
        relay.clientFrames
          .slice(framesBefore)
          .filter((frame) => frame.type === MuxFrameType.STREAM_FRAME),
      ).toEqual([{ leg: 1, type: MuxFrameType.STREAM_FRAME }]);
      const pending = relay.pendingRequests[0];
      if (pending === undefined) {
        throw new Error("the host never saw the call");
      }
      expect(call.settled).toBe(false);
      await relay.respondTo(pending);
      await until(() => call.settled);
      expect(call.value).toEqual({ ready: true });
    });

    it.each<{
      readonly name: string;
      readonly provision: AttachGrantProvision;
      readonly sentOnLate: number;
    }>([
      { name: "ok", provision: OK_GRANT, sentOnLate: 0 },
      {
        name: "unavailable",
        provision: { kind: "unavailable", detail: "authn down", context: "x" },
        sentOnLate: 0,
      },
    ])(
      "leaves the loop the ack installed alone when the old leg's re-auth mint completes $name",
      async ({ provision, sentOnLate }) => {
        const fixture = await readyFixture(LIVE);
        const { relay, session, grants } = fixture;
        const reauthMint = await holdReauthMint(fixture);

        session.forceReconnect("test");
        await untilResumed(fixture, 1);
        const resumedAt = Date.now();
        const claimLeg = relay.legs[1];
        expect(claimLeg?.textSends).toEqual([]);

        // The ack's loop is 45 minutes out (plus or minus five); this
        // completion lands twenty minutes into it.
        await advanceFeedingHost(relay, 20 * 60_000);
        const timers = vi.getTimerCount();
        const mints = grants.mock.calls.length;
        reauthMint.resolve(provision);
        await step(0);

        expect(claimLeg?.textSends).toHaveLength(sentOnLate);
        expect(vi.getTimerCount()).toBe(timers);
        expect(grants).toHaveBeenCalledTimes(mints);

        // The loop fires once, on the schedule the ack gave it.
        await advanceFeedingHost(
          relay,
          resumedAt +
            CLIENT_REAUTH_INTERVAL_MS +
            CLIENT_REAUTH_JITTER_MS +
            60_000 -
            Date.now(),
        );
        expect(grants).toHaveBeenCalledTimes(mints + 1);
        expect(claimLeg?.textSends).toHaveLength(1);
        expect(relay.legs).toHaveLength(2);
      },
    );
  });

  describe("a failure of the session itself ends a relink", () => {
    /** Two ticks reach the client and wait in its decrypt: frames n and n+1. */
    async function holdTwoFrames(
      relay: FakeRelay,
    ): Promise<{ readonly n: HeldDecrypt; readonly next: HeldDecrypt }> {
      const n = holdNextDecrypt();
      const next = holdNextDecrypt();
      await relay.tick(5);
      await relay.tick(6);
      await until(() => n.spy.mock.calls.length === 2);
      return { n, next };
    }

    async function untilRebuilt(fixture: Fixture): Promise<void> {
      const { relay, session } = fixture;
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => session.isReady());
      await until(() => fixture.ticks.length === 2);
    }

    it("rebuilds when frame n fails to decrypt while relinking: no RESUME, and the frame behind it is never dispatched", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const { n, next } = await holdTwoFrames(relay);
      session.forceReconnect("test");
      await step(0);

      n.fail(new Error("frame n did not decode"));
      next.release();
      await untilRebuilt(fixture);

      // The one claim dial forceReconnect made, and then the rebuild's attach.
      expect(relay.resumes).toEqual([]);
      expect(fixture.ticks).toEqual([0, 0]);
      expect(relay.legs).toHaveLength(3);
      expect(relay.legs[2]?.claim).toBeNull();
      expect(relay.sessions).toHaveLength(2);
    });

    it("rebuilds when frame n fails to decrypt after a same-session ack: no frame behind it is dispatched", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const { n, next } = await holdTwoFrames(relay);
      session.forceReconnect("test");
      await advanceUntil(() => relay.legs.length === 2, 5_000);
      await step(0);

      n.fail(new Error("frame n did not decode"));
      next.release();
      await untilRebuilt(fixture);

      expect(relay.legs[1]?.closes.map((close) => close.code)).toEqual([1000]);
      expect(fixture.ticks).toEqual([0, 0]);
      expect(relay.legs[2]?.claim).toBeNull();
      expect(relay.sessions).toHaveLength(2);
    });

    it("rebuilds, not claims again, when a counted frame fails to decode while relinking", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;
      const held = holdNextDecrypt();
      await relay.sendUndecodable();
      await until(() => held.spy.mock.calls.length === 1);
      session.forceReconnect("test");
      await step(0);

      held.release();
      await untilRebuilt(fixture);

      expect(relay.resumes).toEqual([]);
      expect(relay.legs).toHaveLength(3);
      expect(relay.legs[2]?.claim).toBeNull();
      expect(relay.sessions).toHaveLength(2);
    });

    it("rebuilds on a retryable FATAL while relinking: no claim dial follows", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, session, grants } = fixture;
      const held = holdNextDecrypt();
      await relay.sendSessionFatal("INTERNAL_ERROR", true, null);
      await until(() => held.spy.mock.calls.length === 1);
      const mint1 = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint1.promise);
      session.forceReconnect("test");
      await step(0);
      const legsBefore = relay.legs.length;

      held.release();
      await untilRebuilt(fixture);

      expect(relay.legs.length).toBeGreaterThan(legsBefore);
      for (const leg of relay.legs.slice(1)) {
        expect(leg.claim).toBeNull();
        expect(leg.url).not.toContain("resume=");
      }
      expect(relay.resumes).toEqual([]);
    });

    it("lets an UNAUTHORIZED FATAL while relinking cancel the claim dial waiting on its rung: the next dial follows the revalidation", async () => {
      const revalidation = deferred<RemoteSessionAuthRecoveryOutcome>();
      const revalidate = vi.fn(() => revalidation.promise);
      const fixture = await readyFixture({ ...LIVE, revalidate });
      const { relay, session, grants } = fixture;
      const held = holdNextDecrypt();
      await relay.sendSessionFatal("UNAUTHORIZED", false, null);
      await until(() => held.spy.mock.calls.length === 1);
      const mint1 = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => mint1.promise);
      session.forceReconnect("test");
      await step(0);
      mint1.reject(new Error("authn unreachable"));
      await step(0);
      // Dial #2 waits on its rung.
      expect(grants).toHaveBeenCalledTimes(2);

      held.release();
      await until(() => revalidate.mock.calls.length === 1);
      await step(3_000);

      // The rung passed and nothing dialled: the revalidation is still out.
      expect(grants).toHaveBeenCalledTimes(2);
      expect(relay.legs).toHaveLength(1);
      revalidation.resolve("rotated");
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => session.isReady());

      expect(relay.legs).toHaveLength(2);
      expect(relay.legs[1]?.claim).toBeNull();
      expect(relay.sessions).toHaveLength(2);
    });
  });

  describe("a real failure on the current leg", () => {
    it.each<{
      readonly name: string;
      readonly reason: string;
      readonly fail: (fixture: Fixture) => Promise<void>;
    }>([
      {
        name: "a write on it fails",
        reason: "write-failed",
        fail: async ({ relay, stream }) => {
          const sealed = deferred<Uint8Array>();
          vi.spyOn(NoiseChannel.prototype, "encrypt").mockImplementationOnce(
            () => sealed.promise,
          );
          stream.sendClientFrame(
            { kind: "noop", hasBinaryPayload: false },
            null,
          );
          await step(0);
          expect(relay.legs).toHaveLength(1);
          sealed.reject(new Error("the channel failed under the write"));
        },
      },
      {
        name: "an inbound decrypt on it rejects",
        reason: "inbound-decode-failed",
        fail: async ({ relay }) => {
          const held = holdNextDecrypt();
          await relay.tick(5);
          await until(() => held.spy.mock.calls.length === 1);
          held.fail(new Error("the frame did not decode"));
        },
      },
    ])("rebuilds the session when $name", async ({ fail, reason }) => {
      const fixture = await readyFixture(LIVE);
      const { relay, session } = fixture;

      await fail(fixture);
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => session.isReady());

      expect(relay.legs[0]?.closes).toEqual([{ code: 1000, reason }]);
      expect(relay.legs).toHaveLength(2);
      expect(relay.legs[1]?.claim).toBeNull();
      expect(relay.sessions).toHaveLength(2);
    });
  });

  describe("a host closes a session over its owner and the door's reason decides the redial", () => {
    it("not_admitted from a person-owned host (UNAUTHORIZED) then rotated: the same session is ready again and presents the newly read host-only token", async () => {
      const revalidate = vi.fn((): Promise<RemoteSessionAuthRecoveryOutcome> =>
        Promise.resolve("rotated"),
      );
      const fixture = await readyFixture({
        ...LIVE,
        issueKeys: false,
        revalidate,
      });
      const { relay, session } = fixture;
      const onClosed = vi.fn();
      session.onClosed(onClosed);
      fixture.setOpenBearer("reopened-host-only-token");
      fixture.grants.mockImplementationOnce(() =>
        Promise.resolve({
          kind: "ok" as const,
          grant: { grant: "reopened-grant-jws", expiresInSeconds: 300 },
        }),
      );

      await relay.sendSessionFatal("UNAUTHORIZED", false, "not_admitted");
      await advanceUntil(() => relay.openPayloads.length === 2, 30_000);
      await advanceUntil(() => session.isReady(), 30_000);
      await relay.host().queue;
      await settleNoise();

      expect(session.isReady()).toBe(true);
      expect(session.isClosed()).toBe(false);
      expect(onClosed).not.toHaveBeenCalled();
      expect(revalidate).toHaveBeenCalledTimes(1);
      expect(relay.openPayloads.map(({ bearer }) => bearer)).toEqual([
        "relink-bearer",
        "reopened-host-only-token",
      ]);
      expect(relay.openPayloads[0]?.authz).toEqual({
        v: 1,
        grant: "grant-jws",
      });
      expect(relay.openPayloads[1]?.authz).toEqual({
        v: 1,
        grant: "reopened-grant-jws",
      });
      expect(fixture.session).toBe(session);
    });

    it("not_admitted from a team-owned host (TEAM_MEMBERSHIP_REQUIRED) then rejected: one close, no second open", async () => {
      const revalidate = vi.fn((): Promise<RemoteSessionAuthRecoveryOutcome> =>
        Promise.resolve("rejected"),
      );
      const fixture = await readyFixture({
        ...LIVE,
        issueKeys: false,
        revalidate,
      });
      const { relay, session } = fixture;
      const onClosed = vi.fn();
      session.onClosed(onClosed);

      await relay.sendSessionFatal(
        "TEAM_MEMBERSHIP_REQUIRED",
        false,
        "not_admitted",
      );
      await advanceUntil(() => session.isClosed(), 30_000);
      await until(() => onClosed.mock.calls.length === 1);
      await step(60_000);

      expect(revalidate).toHaveBeenCalledTimes(1);
      expect(session.isClosed()).toBe(true);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(session.terminalFatal()?.code).toBe("TEAM_MEMBERSHIP_REQUIRED");
      expect(session.terminalFatal()?.doorReason).toBe("not_admitted");
      expect(relay.openPayloads).toHaveLength(1);
      expect(relay.legs).toHaveLength(1);
    });

    it("host_claimed: a terminal close without a revalidation or a second open", async () => {
      const revalidate = vi.fn((): Promise<RemoteSessionAuthRecoveryOutcome> =>
        Promise.resolve("rotated"),
      );
      const fixture = await readyFixture({
        ...LIVE,
        issueKeys: false,
        revalidate,
      });
      const { relay, session } = fixture;
      const onClosed = vi.fn();
      session.onClosed(onClosed);

      await relay.sendSessionFatal("UNAUTHORIZED", false, "host_claimed");
      await advanceUntil(() => session.isClosed(), 30_000);
      await until(() => onClosed.mock.calls.length === 1);
      await step(60_000);

      expect(revalidate).not.toHaveBeenCalled();
      expect(session.isClosed()).toBe(true);
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(session.terminalFatal()?.code).toBe("UNAUTHORIZED");
      expect(session.terminalFatal()?.doorReason).toBe("host_claimed");
      expect(relay.openPayloads).toHaveLength(1);
      expect(relay.legs).toHaveLength(1);
    });
  });

  describe("a tunnel open when the leg drops", () => {
    const MEMBERSHIP_UNAVAILABLE: FatalErrorDetails = {
      code: "TEAM_MEMBERSHIP_UNAVAILABLE",
      reason: "Team membership could not be checked",
      retryable: true,
      incompatibleMethods: null,
      upgradeGuidance: null,
    };

    /** Appends `bytes` to what one side is owed, and returns them to write. */
    function owe(owed: Uint8Array[], bytes: Uint8Array): Uint8Array {
      owed.push(bytes);
      return bytes;
    }

    /** A tunnel that is open and has carried bytes both ways. */
    async function liveTunnel(fixture: Fixture): Promise<{
      readonly client: ClientTunnel;
      readonly host: HostTunnelEnd;
      readonly toHost: Uint8Array[];
      readonly toClient: Uint8Array[];
    }> {
      const { relay, session } = fixture;
      const client = new ClientTunnel(session);
      await advanceUntil(() => client.opens === 1, 5_000);
      const host = onlyTunnel(relay);
      const toHost: Uint8Array[] = [];
      const toClient: Uint8Array[] = [];
      client.write(owe(toHost, bytesOf(1_000, 1)));
      host.write(owe(toClient, bytesOf(1_000, 2)));
      await advanceUntil(
        () =>
          byteLength(host.received) === 1_000 &&
          byteLength(client.received) === 1_000,
        5_000,
      );
      return { client, host, toHost, toClient };
    }

    it("is held through a drop past the resume mask and continues byte for byte both ways on the claimed session", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const held = relay.host();
      const { client, host, toHost, toClient } = await liveTunnel(fixture);
      const claimGrant = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => claimGrant.promise);

      // One write the scheduler is taking as the leg goes, one queued behind
      // the drop, and host bytes lost on the wire and kept in the host's ring.
      client.write(owe(toHost, bytesOf(2_000, 3)));
      relay.dropLeg(1006, "net");
      await step(0);
      host.write(owe(toClient, bytesOf(1_500, 4)));
      client.write(owe(toHost, bytesOf(700, 5)));
      await held.queue;

      await step(RESUME_MASK_MS);
      expect(fixture.statuses).toEqual([HELD]);
      expect(client.resets).toEqual([]);
      host.write(owe(toClient, bytesOf(900, 6)));
      await step(10_000);
      expect(client.resets).toEqual([]);

      claimGrant.resolve(OK_GRANT);
      await untilResumed(fixture, 1);
      client.write(owe(toHost, bytesOf(1_200, 7)));
      host.write(owe(toClient, bytesOf(800, 8)));
      await advanceUntil(
        () =>
          byteLength(host.received) === byteLength(toHost) &&
          byteLength(client.received) === byteLength(toClient),
        5_000,
      );

      expect(joined(host.received)).toEqual(joined(toHost));
      expect(joined(client.received)).toEqual(joined(toClient));
      expect(client.resets).toEqual([]);
      expect(client.opens).toBe(1);
      expect(host.faults).toEqual([]);
      // The same session, claimed back: no handshake, no second SUBSCRIBE.
      expect(relay.legs[1]?.claim).toBe(claimOf(held));
      expect(relay.handshakes).toBe(1);
      expect(relay.resumes).toHaveLength(1);
      expect(relay.tunnels).toHaveLength(1);
      expect(relay.subscribedStreams).toHaveLength(2);
    });

    it("holds a tunnel still opening through a failed claim mint, and opens it on the resume", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants, session } = fixture;
      relay.holdTunnelAccept = true;
      const client = new ClientTunnel(session);
      await advanceUntil(() => relay.tunnels.length === 1, 5_000);
      const host = onlyTunnel(relay);
      const retryGrant = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() =>
        Promise.resolve({
          kind: "unavailable",
          detail: "team membership lookup temporarily unavailable",
          context: "",
          retryCause: MEMBERSHIP_UNAVAILABLE,
        }),
      );
      grants.mockImplementationOnce(() => retryGrant.promise);

      relay.dropLeg(1006, "net");
      await advanceUntil(() => grants.mock.calls.length >= 3, 5_000);
      await step(RESUME_MASK_MS);
      expect(client.resets).toEqual([]);
      expect(client.opens).toBe(0);

      // The host accepts while the leg is away: the accept and the first
      // bytes wait in its ring for the resume.
      const toClient: Uint8Array[] = [];
      host.accept();
      host.write(owe(toClient, bytesOf(600, 9)));
      retryGrant.resolve(OK_GRANT);
      await untilResumed(fixture, 1);
      await advanceUntil(
        () => client.opens === 1 && byteLength(client.received) === 600,
        5_000,
      );
      const toHost: Uint8Array[] = [];
      client.write(owe(toHost, bytesOf(800, 10)));
      await advanceUntil(() => byteLength(host.received) === 800, 5_000);

      expect(joined(client.received)).toEqual(joined(toClient));
      expect(joined(host.received)).toEqual(joined(toHost));
      expect(client.resets).toEqual([]);
      expect(host.faults).toEqual([]);
      expect(relay.handshakes).toBe(1);
      expect(relay.tunnels).toHaveLength(1);
    });

    it("resets once when the session ends for good while it is held, not at the mask", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants, session } = fixture;
      const { client } = await liveTunnel(fixture);
      const claimGrant = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => claimGrant.promise);

      relay.dropLeg(1006, "net");
      await step(RESUME_MASK_MS + 1_000);
      expect(client.resets).toEqual([]);

      const revoked: FatalErrorDetails = {
        code: "TEAM_MEMBERSHIP_REVOKED",
        reason: "No longer a member of this team",
        retryable: false,
        incompatibleMethods: null,
        upgradeGuidance: null,
      };
      claimGrant.resolve({
        kind: "refused",
        detail: "membership revoked",
        context: "",
        fatal: revoked,
      });
      await step(0);

      expect(session.isClosed()).toBe(true);
      expect(client.resets).toEqual([{ kind: "fatal", details: revoked }]);
    });

    it("resets once when the host no longer has the session to resume, not at the mask, and is never re-subscribed", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay, grants } = fixture;
      const { client } = await liveTunnel(fixture);
      const claimGrant = deferred<AttachGrantProvision>();
      grants.mockImplementationOnce(() => claimGrant.promise);

      relay.dropLeg(1006, "net");
      await step(RESUME_MASK_MS + 1_000);
      expect(client.resets).toEqual([]);

      relay.expireRows = true;
      claimGrant.resolve(OK_GRANT);
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);

      expect(fixture.statuses).toEqual([HELD, REBUILDING, OPENED]);
      expect(client.resets).toEqual([{ kind: "link-dropped" }]);
      expect(relay.resumes).toEqual([]);
      expect(relay.tunnels).toHaveLength(1);
      // The cursor stream is subscribed again on the fresh session; the tunnel is not.
      expect(relay.subscribedStreams).toHaveLength(3);
    });

    it("resets once when the host stays away past the hold, and not before", async () => {
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const { client } = await liveTunnel(fixture);

      relay.hostDetach();
      await step(RESUME_MASK_MS + 1_000);
      expect(fixture.statuses).toEqual([HELD]);
      expect(client.resets).toEqual([]);

      await step(RESUME_HOLD_MS - RESUME_MASK_MS - 2_000);
      expect(client.resets).toEqual([]);
      await step(1_000);

      expect(fixture.statuses).toEqual([HELD, REBUILDING]);
      expect(client.resets).toEqual([{ kind: "link-dropped" }]);
    });
  });

  describe("secrets", () => {
    it("never logs a resume key through a relink and a rebuild", async () => {
      const logged = captureConsole();
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      const firstKey = relay.host().key;

      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.legs.length === 2, 30_000);
      await untilResumed(fixture, 1);
      relay.expireRows = true;
      relay.dropLeg(1006, "net");
      await advanceUntil(() => relay.handshakes === 2, 30_000);
      await until(() => fixture.ticks.length === 2);
      const secondKey = relay.host().key;

      expect(firstKey).not.toBe(secondKey);
      expect(logged.length).toBeGreaterThan(0);
      for (const line of logged) {
        expect(line).not.toContain(firstKey);
        expect(line).not.toContain(secondKey);
      }
    });
  });

  describe("another machine's text stays out of the logs", () => {
    const HOSTILE = "/Users/ann/secret plan\nforged line";

    function expectNoHostileText(lines: readonly string[]): void {
      for (const fragment of ["/Users/ann", "secret plan", "forged line"]) {
        expect(lines.join("\n")).not.toContain(fragment);
      }
    }

    it.each([
      {
        name: "a known code",
        code: "INCOMPATIBLE",
        loggedCode: "INCOMPATIBLE",
      },
      { name: "a code that is prose", code: HOSTILE, loggedCode: "OTHER" },
    ])(
      "logs a terminal session fatal with $name by code and reason length, and still rejects the waiting request with the full text",
      async ({ code, loggedCode }) => {
        const logged = captureConsole();
        const fixture = await readyFixture(LIVE);
        const { relay, session } = fixture;
        relay.holdUnary = true;
        const request = track(callStatus(session));
        await until(() => relay.pendingRequests.length === 1);
        relay.fatalReason = HOSTILE;

        await relay.sendSessionFatal(code, false, null);
        await advanceUntil(() => request.settled, 30_000);

        expect(logged).toContain(
          `[remote-session] remote session (host ${HOST_ID}) closed terminally: code=${loggedCode} reasonChars=${HOSTILE.length}`,
        );
        expectNoHostileText(logged);
        expect(request.error).toMatchObject({ message: HOSTILE });
      },
    );

    it.each([
      { type: "killed", reason: HOSTILE, named: "other" },
      { type: "peer_gone", reason: HOSTILE, named: "other" },
      { type: "killed", reason: "host_gone", named: "host_gone" },
      { type: "peer_gone", reason: "host_gone", named: "host_gone" },
    ] as const)(
      "names a $type leg end as peer-gone:$named in the logs and in its own socket close",
      async ({ type, reason, named }) => {
        const logged = captureConsole();
        const fixture = await readyFixture(LIVE);
        const { relay } = fixture;
        const leg = relay.currentLeg();

        leg.deliverLegEnd(type, reason);
        await advanceUntil(
          () => relay.legs.length === 2,
          RECONNECT_MAX_BACKOFF_MS + 1_000,
        );

        const cause = `peer-gone:${named}`;
        expect(logged.join("\n")).toContain(cause);
        expect(leg.closes.map((close) => close.reason)).toEqual([cause]);
        expectNoHostileText(logged);
        expectNoHostileText(leg.closes.map((close) => close.reason));
      },
    );

    it("logs a socket close reason the other end wrote as its length only", async () => {
      const logged = captureConsole();
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;

      relay.dropLeg(1006, HOSTILE);
      await advanceUntil(() => relay.legs.length === 2, 30_000);

      expect(logged.join("\n")).toContain(
        `the relay socket closed (code=1006 reason=other reasonChars=${HOSTILE.length})`,
      );
      expectNoHostileText(logged);
    });

    it("still names the reason of a close the client made itself", async () => {
      const logged = captureConsole();
      const fixture = await readyFixture(LIVE);
      const { relay } = fixture;
      relay.answerPings = false;

      await advanceUntil(() => relay.legs.length === 2, 180_000);

      expect(logged.join("\n")).toContain(
        "the relay socket closed (code=4004 reason=relay-missed-pongs)",
      );
    });
  });
});
