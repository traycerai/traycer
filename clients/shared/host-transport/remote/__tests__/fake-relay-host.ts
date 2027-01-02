import {
  defineVersionedStreamRpcRegistry,
  type VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import type { FatalErrorDetails } from "@traycer/protocol/framework/index";
import {
  createResponderHandshake,
  createResponderHandshakeV2,
  generateStaticKeyPair,
  DEFAULT_REPLAY_WINDOW_SIZE,
  NOISE_V2_MESSAGE0_BYTES,
  NoiseSession,
  type NoiseKeyPair,
} from "@traycer/protocol/crypto/noise";
import {
  generateXWingKeyPair,
  xwingDecapsulate,
} from "@traycer/protocol/crypto/pq";
import {
  MuxFrameType,
  NOISE_PROLOGUE,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
  decodeMuxFrame,
  encodeMuxFrame,
  type EncodeMuxFrameInput,
  type MuxFrame,
  type QosClassValue,
} from "@traycer/protocol/host-transport/mux";
import {
  ChunkReassembler,
  nextSeqValue,
  OutboundChunkSource,
  type OutboundMessage,
  type ReassembledMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  encodeResumeFrame,
  parseResumeFrame,
} from "@traycer/protocol/host-transport/resume-ledger";
import { LogicalStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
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

const EMPTY_AD = new Uint8Array(0);

export const emptyStreamRegistry: VersionedStreamRpcRegistry =
  defineVersionedStreamRpcRegistry({});

export type OpenDecision =
  | { readonly kind: "ack" }
  | {
      readonly kind: "fatal";
      readonly details: FatalErrorDetails;
      /** The host admitted the session and served it before this verdict. */
      readonly ranRequests?: true;
    };
export class FakeSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  private readonly onSendData: (data: string | Uint8Array) => void;
  private readonly onLocalClose: () => void;

  constructor(
    onSendData: (data: string | Uint8Array) => void,
    onLocalClose: () => void,
  ) {
    this.onSendData = onSendData;
    this.onLocalClose = onLocalClose;
  }

  send(data: string | Uint8Array): void {
    this.onSendData(data);
  }

  close(_code: number, _reason: string): void {
    this.onLocalClose();
  }
}

interface FakeConnection {
  readonly socket: FakeSocket;
  readonly sid: number;
  noise: NoiseSession | null;
  receivedFrames: number;
  readonly reassembler: ChunkReassembler;
  readonly seqByStream: Map<number, number>;
  /**
   * As the host's `inboundSeqByStream`: a skipped or repeated seq closes the session
   * (`SESSION_FRAME_SEQUENCE_MISMATCH`), so the fake fails into `errors` too.
   */
  readonly inboundSeqByStream: Map<number, number>;
  /** As the host's `terminalStreamIds`: after a FATAL every later client frame for the id is dropped. */
  readonly terminalStreamIds: Set<number>;
  /** Serializes async frame handling so mux ordering matches the wire. */
  queue: Promise<void>;
  closed: boolean;
}

/** The host-only token an open's `authz` presents, or `""`. */
export function presentedGrant(authz: unknown): string {
  if (authz === null || typeof authz !== "object") return "";
  const grant: unknown = Reflect.get(authz, "grant");
  return typeof grant === "string" ? grant : "";
}

type FakeUnaryError = {
  readonly code: string;
  readonly message: string;
  readonly holders?: unknown;
  readonly retryable?: boolean;
  readonly doorReason?: string;
};

export interface ObservedRemoteOpen {
  readonly bearer: string;
  readonly authz: unknown;
  readonly clientIdentity: unknown;
  readonly windowLineageId?: string;
}

/** Barriers on what a fake host receives from its client. */
export class ReceivedMessages {
  private readonly waiters = new Set<(message: ReassembledMessage) => void>();

  /** Resolves on the next message that `matches`; ask before causing it. */
  next(matches: (message: ReassembledMessage) => boolean): Promise<void> {
    return new Promise((resolve) => {
      const waiter = (message: ReassembledMessage): void => {
        if (!matches(message)) return;
        this.waiters.delete(waiter);
        resolve();
      };
      this.waiters.add(waiter);
    });
  }

  arrived(message: ReassembledMessage): void {
    for (const waiter of Array.from(this.waiters)) waiter(message);
  }
}

/** Matches the SUBSCRIBE of this subscription, by its own stream id. */
export function subscribeOf(
  subscription: IStreamSession,
): (message: ReassembledMessage) => boolean {
  if (!(subscription instanceof LogicalStream)) {
    throw new Error("the subscription is not a remote session's stream");
  }
  const streamId = subscription.streamId;
  return (message) =>
    message.type === MuxFrameType.SUBSCRIBE && message.streamId === streamId;
}

/** Matches the CREDENTIAL_UPDATE that carries exactly `bearer`. */
export function credentialUpdateOf(
  bearer: string,
): (message: ReassembledMessage) => boolean {
  return (message) =>
    message.type === MuxFrameType.CREDENTIAL_UPDATE &&
    message.json?.bearer === bearer;
}

export class FakeRelayHost {
  readonly received = new ReceivedMessages();
  private readonly hostKeys: NoiseKeyPair = generateStaticKeyPair();
  private readonly hostPqKeys = generateXWingKeyPair();
  /**
   * True answers as a released host: NK only, whatever message 0 it is sent,
   * dropping the socket when it cannot open it.
   */
  releasedResponder = false;
  /** Length of each Noise message 0 a client sent, in arrival order. */
  readonly firstMessageLengths: number[] = [];
  private readonly connections: FakeConnection[] = [];
  /** Opt into claim dials with no missing frames on the host side. */
  claimReply: "same" | "fresh" | null = null;
  readonly claims: string[] = [];
  readonly attachGrants: string[] = [];
  readonly relayControlFrames: string[] = [];
  readonly openBearers: string[] = [];
  /** A client open's bearer is empty; this is the credential. */
  readonly openGrants: string[] = [];
  /** Raw: an absent field must read as a missing key, not a shape mismatch. */
  readonly openIdentities: unknown[] = [];
  readonly openLineageIds: Array<string | undefined> = [];
  readonly openAuthz: unknown[] = [];
  readonly openDecisions: OpenDecision[] = [];
  /** Raw, as `openIdentities` is: each open's `capabilities` field. */
  readonly openCapabilities: unknown[] = [];
  private readonly openCountWaiters = new Map<number, Array<() => void>>();
  readonly subscribeParams: unknown[] = [];
  readonly subscribeSchemaVersions: unknown[] = [];
  readonly subscribeStreamIds: number[] = [];
  /** The frame the host answers each SUBSCRIBE with, on the leg it came by. */
  subscribeAnswer: Record<string, unknown> | null = null;
  readonly creditGrants: number[] = [];
  onCreditGrant: (() => void) | null = null;
  streamManifest = buildStreamManifest(
    emptyStreamRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  /** Optional methods must publish to the negotiated registry and never fatal the session. */
  optionalRpcManifest: Record<string, { major: number; minor: number }> = {};
  floorRpcManifest: Record<string, { major: number; minor: number }> = {};
  /**
   * False omits `optionalRpc`, as a peer before the floor/optional split sends; the
   * schema requires it, so this exercises the parse rejection.
   */
  sendOptionalRpc = true;
  openAckCapabilities: string[] = [];
  openAckHostInstanceId: string | null = null;
  readonly clientFrames: MuxFrame[] = [];
  readonly unaryRequests: {
    requestId: string;
    method: string;
    schemaVersion: unknown;
    params: unknown;
    idempotencyKey: string | null;
    callerAgentId: string | null;
    streamId: number;
  }[] = [];
  readonly unaryRequestConnectionIds: number[] = [];
  unaryResult: unknown = { ready: true };
  unaryError: FakeUnaryError | null = null;
  readonly unaryResponseQueue: Array<{
    readonly error: FakeUnaryError | null;
    readonly result: unknown;
  }> = [];
  unaryResponseFor:
    | ((request: { readonly method: string; readonly params: unknown }) => {
        readonly result: unknown;
        readonly error: {
          readonly code: string;
          readonly message: string;
          readonly holders: unknown | undefined;
        } | null;
      })
    | null = null;
  skipUnaryAutoRespond = false;
  /** Read at each connection's open-ack: a later attach answers normally unless still set. */
  silentAfterReady = false;
  private readonly silentConnections = new Set<FakeConnection>();
  silentMethods = new Set<string>();
  unaryResponseDelayMs: number | null = null;
  stallNoiseReply = false;
  stallOpenIndex: number | null = null;
  noiseInitiatorMessages = 0;
  readonly unaryResponses: {
    method: string;
    error: FakeUnaryError | null;
  }[] = [];
  readonly closesSent: number[] = [];
  readonly droppedTombstonedFrames: { streamId: number; type: number }[] = [];
  /** Post-reassembly: `clientFrames` carries `json: null` for a chunked body. */
  readonly cloudVerdictUpdates: boolean[] = [];
  readonly credentialUpdates: unknown[] = [];
  readonly errors: unknown[] = [];
  decideOpen: (bearer: string, openIndex: number) => OpenDecision = () => ({
    kind: "ack",
  });
  admitOpen:
    | ((open: ObservedRemoteOpen, openIndex: number) => OpenDecision)
    | null = null;
  pingCount = 0;
  /** Whether the relay currently has a host leg to attach to. */
  hostAvailable = true;
  /** False: the half-open socket an OS suspend leaves, for the wake-probe tests. */
  answerPings = true;

  get hostStaticPublicKey(): Uint8Array {
    return this.hostKeys.publicKey;
  }

  get hostPqPublicKeyBytes(): Uint8Array {
    return this.hostPqKeys.publicKey;
  }

  /** The host's X-Wing public key `K` in its published wire form. */
  get hostPqPublicKeyWire(): string {
    return btoa(String.fromCharCode(...this.hostPqKeys.publicKey));
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (url): StreamWebSocketLike => {
      const params = new URL(url).searchParams;
      this.attachGrants.push(params.get("grant") ?? "");
      const claim = params.get("resume");
      if (claim !== null) this.claims.push(claim);
      const resumed =
        claim !== null && this.claimReply === "same"
          ? this.connections.at(-1)
          : undefined;
      const connection: FakeConnection = {
        sid: resumed?.sid ?? this.connections.length + 1,
        socket: new FakeSocket(
          (data) => this.enqueue(connection, data),
          () => {
            connection.closed = true;
          },
        ),
        noise: resumed?.noise ?? null,
        receivedFrames: resumed?.receivedFrames ?? 0,
        reassembler: resumed?.reassembler ?? new ChunkReassembler(undefined),
        seqByStream: resumed?.seqByStream ?? new Map(),
        inboundSeqByStream: resumed?.inboundSeqByStream ?? new Map(),
        terminalStreamIds: resumed?.terminalStreamIds ?? new Set(),
        queue: Promise.resolve(),
        closed: false,
      };
      this.connections.push(connection);
      queueMicrotask(() => {
        if (connection.closed) {
          return;
        }
        connection.socket.onopen?.({ type: "open" });
        connection.socket.onmessage?.({
          type: "text",
          data: JSON.stringify({
            type: "attach_ack",
            role: "client",
            sid: connection.sid,
            resumeKey: this.claimReply === null ? undefined : "test-key",
          }),
        });
        if (!this.hostAvailable) {
          connection.socket.onmessage?.({
            type: "text",
            data: JSON.stringify({ type: "host_detached" }),
          });
        }
      });
      return connection.socket;
    },
  };

  sendHostAttachment(state: "host_detached" | "host_attached"): void {
    const connection = [...this.connections]
      .reverse()
      .find((entry) => !entry.closed);
    if (connection === undefined) {
      throw new Error("no live connection to signal on");
    }
    connection.socket.onmessage?.({
      type: "text",
      data: JSON.stringify({ type: state }),
    });
  }

  sendRelayKill(type: "peer_gone" | "killed", reason: string): void {
    const connection = this.liveConnection();
    connection.socket.onmessage?.({
      type: "text",
      data: JSON.stringify({ type, reason }),
    });
  }

  /** The host's own leg ends: every client leg hears it, and a new one finds no host. */
  hostLeaves(reason: string): void {
    this.hostAvailable = false;
    this.tellEveryLiveConnection({ type: "peer_gone", reason });
  }

  hostReturns(): void {
    this.hostAvailable = true;
    this.tellEveryLiveConnection({ type: "host_attached" });
  }

  private tellEveryLiveConnection(control: Record<string, string>): void {
    for (const connection of [...this.connections]) {
      if (connection.closed) continue;
      connection.socket.onmessage?.({
        type: "text",
        data: JSON.stringify(control),
      });
    }
  }

  dropCurrentConnection(): void {
    const connection = [...this.connections]
      .reverse()
      .find((entry) => !entry.closed);
    if (connection === undefined) {
      throw new Error("no live connection to drop");
    }
    this.dropConnection(connection);
  }

  private dropConnection(connection: FakeConnection): void {
    connection.closed = true;
    connection.socket.onclose?.({
      code: 1006,
      reason: "server-drop",
      wasClean: false,
    });
  }

  private liveConnection(): FakeConnection {
    const connection = [...this.connections]
      .reverse()
      .find((entry) => !entry.closed);
    if (connection === undefined) {
      throw new Error("no live connection");
    }
    return connection;
  }

  /** Through the real chunker, so a large body spans many frames and crosses the credit batch. */
  async sendStreamFrame(
    streamId: number,
    envelope: Record<string, unknown>,
    binary: Uint8Array | null,
    qos: QosClassValue,
  ): Promise<void> {
    const connection = this.liveConnection();
    if (connection.terminalStreamIds.has(streamId)) {
      // The real host tears its resolver down with the FATAL: no server frame for a terminal id exists.
      throw new Error(
        `test sent a server frame for tombstoned stream ${streamId}`,
      );
    }
    await this.sendMux(connection, {
      type: MuxFrameType.STREAM_FRAME,
      streamId,
      qos,
      json: envelope,
      binary,
    });
  }

  async sendStreamFatal(
    streamId: number,
    details: FatalErrorDetails,
  ): Promise<void> {
    const connection = this.liveConnection();
    // The host tombstones a stream on any FATAL, so a re-open must use a fresh id.
    connection.terminalStreamIds.add(streamId);
    connection.inboundSeqByStream.delete(streamId);
    await this.sendMux(connection, {
      type: MuxFrameType.FATAL,
      streamId,
      qos: QosClass.INTERACTIVE,
      json: { details: { ...details } },
      binary: null,
    });
  }

  async sendSessionFatal(details: FatalErrorDetails): Promise<void> {
    await this.sendMux(this.liveConnection(), {
      type: MuxFrameType.FATAL,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: { details: { ...details } },
      binary: null,
    });
  }

  waitForOpenCount(count: number): Promise<void> {
    if (this.openBearers.length >= count) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters = this.openCountWaiters.get(count) ?? [];
      waiters.push(resolve);
      this.openCountWaiters.set(count, waiters);
    });
  }

  /**
   * A `REAUTH_NOTICE` on the session control stream: the host speaking in the
   * channel with nothing to say, which keeps a long-lived session's standing
   * watchdog fed.
   */
  async sendSignOfLife(): Promise<void> {
    await this.sendMux(this.liveConnection(), {
      type: MuxFrameType.REAUTH_NOTICE,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {},
      binary: null,
    });
  }

  /** A host-side CLOSE tombstones the id as a FATAL does. */
  async sendStreamClose(streamId: number, reason: string): Promise<void> {
    const connection = this.liveConnection();
    connection.terminalStreamIds.add(streamId);
    connection.inboundSeqByStream.delete(streamId);
    await this.sendMux(connection, {
      type: MuxFrameType.CLOSE,
      streamId,
      qos: QosClass.INTERACTIVE,
      json: { reason },
      binary: null,
    });
  }

  /**
   * The Noise counter is reserved synchronously per call, so frames encrypted in any
   * order still decrypt when delivered interleaved.
   */
  async encryptFrame(input: EncodeMuxFrameInput): Promise<Uint8Array> {
    const connection = this.liveConnection();
    const noise = connection.noise;
    if (noise === null) {
      throw new Error("no established noise session");
    }
    return noise.encrypt(encodeMuxFrame(input), EMPTY_AD);
  }

  /** No await between calls, as production `onData` fires per message. */
  deliverToClient(bytes: Uint8Array): void {
    this.deliverBinary(this.liveConnection(), bytes);
  }

  private enqueue(connection: FakeConnection, data: string | Uint8Array): void {
    // Pings skip the mux queue: behind WebCrypto decrypts a ping can miss the 12s pong
    // deadline; a real relay answers at its edge. A microtask, not inline: the wake
    // probe arms after the ping is sent.
    if (typeof data === "string" && data === "relay-ping") {
      queueMicrotask(() => {
        this.answerKeepalivePing(connection);
      });
      return;
    }
    if (typeof data === "string") this.relayControlFrames.push(data);
    connection.queue = connection.queue
      .then(() => this.handleClientSend(connection, data))
      .catch((error: unknown) => {
        this.errors.push(error);
      });
  }

  private answerKeepalivePing(connection: FakeConnection): void {
    if (connection.closed) {
      return;
    }
    this.pingCount += 1;
    if (this.answerPings) {
      connection.socket.onmessage?.({ type: "text", data: "relay-pong" });
    }
  }

  private async handleClientSend(
    connection: FakeConnection,
    data: string | Uint8Array,
  ): Promise<void> {
    if (connection.closed) {
      return;
    }
    if (typeof data === "string") {
      return;
    }
    if (connection.noise === null) {
      this.firstMessageLengths.push(data.byteLength);
      // The responder is chosen by the exact length of message 0, as the host does.
      const handshake =
        data.byteLength === NOISE_V2_MESSAGE0_BYTES && !this.releasedResponder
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
          : await createResponderHandshake(this.hostKeys, NOISE_PROLOGUE);
      try {
        await handshake.readMessage(data);
      } catch (error) {
        if (!this.releasedResponder) throw error;
        this.dropConnection(connection);
        return;
      }
      const msg1 = await handshake.writeMessage(new Uint8Array(0));
      connection.noise = NoiseSession.fromHandshake(
        handshake,
        DEFAULT_REPLAY_WINDOW_SIZE,
      );
      this.noiseInitiatorMessages += 1;
      if (this.stallNoiseReply) {
        return;
      }
      this.deliverBinary(connection, msg1);
      return;
    }
    const muxBytes = await connection.noise.decrypt(data, EMPTY_AD);
    const frame = decodeMuxFrame(muxBytes);
    // Recorded before the tombstone drop: a frame the host drops was still sent.
    this.clientFrames.push(frame);
    if (frame.type === MuxFrameType.RESUME && this.claimReply === "same") {
      const resume = parseResumeFrame(frame);
      if (resume === null) throw new Error("invalid resume");
      this.deliverBinary(
        connection,
        await connection.noise.encrypt(
          encodeResumeFrame(connection.receivedFrames, resume.attempt),
          EMPTY_AD,
        ),
      );
      return;
    }
    connection.receivedFrames += 1;
    // Before `accept()`, as the host's `feedInbound`: a tombstoned id must not seed a
    // reassembler or pass a SUBSCRIBE.
    if (connection.terminalStreamIds.has(frame.streamId)) {
      this.droppedTombstonedFrames.push({
        streamId: frame.streamId,
        type: frame.type,
      });
      return;
    }
    // As the host's `feedInbound`: unchunked frames only; the reassembler orders chunks.
    const expectedSeq = connection.inboundSeqByStream.get(frame.streamId);
    if (
      !frame.chunked &&
      expectedSeq !== undefined &&
      frame.seq !== expectedSeq
    ) {
      throw new Error(
        `SESSION_FRAME_SEQUENCE_MISMATCH: frame ${frame.seq} (type ${frame.type}) arrived on stream ${frame.streamId} where ${expectedSeq} was due`,
      );
    }
    const message = connection.reassembler.accept(frame);
    // Advanced only once the reassembler accepted the frame, as on the host.
    connection.inboundSeqByStream.set(frame.streamId, nextSeqValue(frame.seq));
    if (message === null) {
      return;
    }
    await this.handleMuxMessage(connection, message);
  }

  private async handleMuxMessage(
    connection: FakeConnection,
    message: ReassembledMessage,
  ): Promise<void> {
    this.received.arrived(message);
    if (message.type === MuxFrameType.SUBSCRIBE) {
      this.subscribeParams.push(message.json?.params);
      this.subscribeSchemaVersions.push(message.json?.schemaVersion);
      this.subscribeStreamIds.push(message.streamId);
      if (this.subscribeAnswer !== null) {
        await this.sendMux(connection, {
          type: MuxFrameType.STREAM_FRAME,
          streamId: message.streamId,
          qos: QosClass.INTERACTIVE,
          json: this.subscribeAnswer,
          binary: null,
        });
      }
      return;
    }
    if (message.type === MuxFrameType.CLOUD_VERDICT_UPDATE) {
      const json = message.json;
      if (json !== null && typeof json.cloudAuthorized === "boolean") {
        this.cloudVerdictUpdates.push(json.cloudAuthorized);
      }
      return;
    }
    if (message.type === MuxFrameType.CREDENTIAL_UPDATE) {
      this.credentialUpdates.push(message.json);
      return;
    }
    if (message.type === MuxFrameType.CREDIT) {
      const json = message.json;
      const credits =
        json !== null && typeof json.credits === "number" ? json.credits : null;
      if (credits !== null) {
        this.creditGrants.push(credits);
        this.onCreditGrant?.();
      }
      return;
    }
    if (message.type === MuxFrameType.REQUEST) {
      const json = message.json ?? {};
      const requestId =
        typeof json.requestId === "string" ? json.requestId : "";
      const method = typeof json.method === "string" ? json.method : "";
      this.unaryRequests.push({
        requestId,
        method,
        schemaVersion: json.schemaVersion,
        params: json.params,
        idempotencyKey:
          typeof json.idempotencyKey === "string" ? json.idempotencyKey : null,
        callerAgentId:
          typeof json.callerAgentId === "string" ? json.callerAgentId : null,
        streamId: message.streamId,
      });
      this.unaryRequestConnectionIds.push(this.connections.indexOf(connection));
      const queuedResponse = this.unaryResponseQueue.shift();
      if (
        this.skipUnaryAutoRespond ||
        this.silentConnections.has(connection) ||
        this.silentMethods.has(method)
      ) {
        return;
      }
      const responseOverride =
        this.unaryResponseFor?.({
          method,
          params: json.params,
        }) ?? null;
      const sendResponse = async (): Promise<void> => {
        const error =
          queuedResponse === undefined ? this.unaryError : queuedResponse.error;
        const result =
          queuedResponse === undefined
            ? this.unaryResult
            : queuedResponse.result;
        const response = responseOverride ?? {
          result: error === null ? result : null,
          error,
        };
        await this.sendMux(connection, {
          type: MuxFrameType.RESPONSE,
          streamId: message.streamId,
          qos: QosClass.INTERACTIVE,
          json: {
            requestId,
            method,
            result: response.result,
            error: response.error,
          },
          binary: null,
        });
        // Record after encryption so tests can safely advance virtual time.
        this.unaryResponses.push({ method, error: response.error });
      };
      const responseDelayMs = this.unaryResponseDelayMs;
      if (responseDelayMs === null) {
        await sendResponse();
      } else {
        await new Promise<void>((resolve, reject) => {
          setTimeout(() => {
            sendResponse().then(resolve, reject);
          }, responseDelayMs);
        });
      }
      return;
    }
    if (message.type === MuxFrameType.CLOSE) {
      this.closesSent.push(message.streamId);
      return;
    }
    if (
      message.streamId !== SESSION_CONTROL_STREAM_ID ||
      message.type !== MuxFrameType.OPEN
    ) {
      return;
    }
    const bearer =
      message.json !== null && typeof message.json.bearer === "string"
        ? message.json.bearer
        : "";
    const grant = presentedGrant(message.json?.authz);
    const openIndex = this.openBearers.length;
    const open: ObservedRemoteOpen = {
      bearer,
      authz: message.json?.authz,
      clientIdentity: message.json?.clientIdentity,
      ...(typeof message.json?.windowLineageId === "string"
        ? { windowLineageId: message.json.windowLineageId }
        : {}),
    };
    this.openBearers.push(bearer);
    this.openGrants.push(grant);
    this.openIdentities.push(open.clientIdentity);
    this.openLineageIds.push(open.windowLineageId);
    this.openAuthz.push(open.authz);
    this.openCapabilities.push(message.json?.capabilities);
    for (const [count, waiters] of this.openCountWaiters) {
      if (this.openBearers.length < count) continue;
      this.openCountWaiters.delete(count);
      for (const resolve of waiters) resolve();
    }
    if (this.stallOpens || this.stallOpenIndex === openIndex) {
      // The host decides on the token in `authz`.
      this.stalledOpens.push({ connection, open, openIndex });
      return;
    }
    await this.respondToOpen(connection, open, openIndex);
  }

  stallOpens = false;
  private readonly stalledOpens: Array<{
    connection: FakeConnection;
    open: ObservedRemoteOpen;
    openIndex: number;
  }> = [];

  async releaseStalledOpens(): Promise<void> {
    const stalled = this.stalledOpens.splice(0);
    for (const open of stalled) {
      await this.respondToOpen(open.connection, open.open, open.openIndex);
    }
  }

  private async respondToOpen(
    connection: FakeConnection,
    open: ObservedRemoteOpen,
    openIndex: number,
  ): Promise<void> {
    const decision =
      this.admitOpen?.(open, openIndex) ??
      this.decideOpen(presentedGrant(open.authz), openIndex);
    this.openDecisions.push(decision);
    if (decision.kind === "ack") {
      await this.sendMux(connection, {
        type: MuxFrameType.OPEN_ACK,
        streamId: SESSION_CONTROL_STREAM_ID,
        qos: QosClass.INTERACTIVE,
        json: {
          manifest: this.sendOptionalRpc
            ? {
                rpc: this.floorRpcManifest,
                optionalRpc: this.optionalRpcManifest,
                stream: this.streamManifest,
              }
            : { rpc: this.floorRpcManifest, stream: this.streamManifest },
          capabilities: this.openAckCapabilities,
          ...(this.openAckHostInstanceId === null
            ? {}
            : { hostInstanceId: this.openAckHostInstanceId }),
        },
        binary: null,
      });
      if (this.silentAfterReady) {
        this.silentConnections.add(connection);
      }
      return;
    }
    await this.sendMux(connection, {
      type: MuxFrameType.FATAL,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {
        details: { ...decision.details },
        ranRequests: decision.ranRequests,
      },
      binary: null,
    });
  }

  private async sendMux(
    connection: FakeConnection,
    message: OutboundMessage,
  ): Promise<void> {
    const noise = connection.noise;
    if (noise === null || connection.closed) {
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
      const sealed = await noise.encrypt(
        encodeMuxFrame(source.nextFrame()),
        EMPTY_AD,
      );
      this.deliverBinary(connection, sealed);
    }
  }

  private deliverBinary(connection: FakeConnection, bytes: Uint8Array): void {
    if (connection.closed) {
      return;
    }
    connection.socket.onmessage?.({ type: "binary", data: bytes });
  }
}
