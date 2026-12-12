import { Buffer } from "node:buffer";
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
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import {
  SOCKET_KEEPALIVE_PING,
  SOCKET_KEEPALIVE_PONG,
} from "@traycer/protocol/framework/ws-protocol";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  ChunkReassembler,
  OutboundChunkSource,
  type OutboundMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  NOISE_PROLOGUE,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type {
  ConnectionManifest,
  FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../ws-stream-factory";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import { readAccessTokenExpiryMs } from "../../auth/jwt-exp";
import { presentedGrant } from "../remote/__tests__/fake-relay-host";
import { stagingKeepsUpdate } from "./released-host-credential-order";

const EMPTY_AD = new Uint8Array(0);
const FLOOR_RPC_MANIFEST = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
).manifest;

interface RelayConnection {
  readonly socket: RelaySocket;
  readonly reassembler: ChunkReassembler;
  readonly outboundSeqByStream: Map<number, number>;
  noise: NoiseSession | null;
  closed: boolean;
  queue: Promise<void>;
}

class RelaySocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  constructor(
    private readonly onSend: (data: string | Uint8Array) => void,
    private readonly onClose: (code: number, reason: string) => void,
  ) {}

  send(data: string | Uint8Array): void {
    this.onSend(data);
  }

  close(code: number, reason: string): void {
    this.onClose(code, reason);
  }

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireMessage(data: string | Uint8Array): void {
    if (typeof data === "string") {
      this.onmessage?.({ type: "text", data });
    } else {
      this.onmessage?.({ type: "binary", data });
    }
  }
}

const SPENT_GRANT: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "the session grant was already used",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

const CREDENTIAL_ENDED: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "the host says the token expired",
  incompatibleMethods: null,
  upgradeGuidance: null,
  doorReason: "token_expired",
};

export class RemoteMuxTestPeer {
  readonly opens: Record<string, unknown>[] = [];
  readonly credentialUpdates: Record<string, unknown>[] = [];
  readonly errors: unknown[] = [];
  readonly closeReasons: Array<{
    readonly code: number;
    readonly reason: string;
  }> = [];
  optionalRpcManifest: ConnectionManifest = {};
  openAckCapabilities: readonly string[] = [];
  refuseSpentGrants = false;
  private readonly spentGrants = new Set<string>();
  private readonly hostKeys: NoiseKeyPair = generateStaticKeyPair();
  private readonly hostPqKeys = generateXWingKeyPair();
  private readonly connections: RelayConnection[] = [];
  private readonly openRefusals: FatalErrorDetails[] = [];
  /** Answers every open the queued refusals leave over; `null` admits them. */
  refuseEveryOpen: FatalErrorDetails | null = null;
  /**
   * The credential this host holds for the session it admitted last: the
   * host-only token its open presented, replaced by an update only when a
   * released host keeps it ({@link stagingKeepsUpdate}).
   */
  heldCredential: string | null = null;
  /** The result a unary request for `method` is answered with; `undefined` answers none. */
  answerUnary: (method: string) => unknown = () => undefined;
  /** The credential held as each unary request was answered. */
  readonly servedOn: Array<string | null> = [];

  /** The host's X-Wing public key `K` in its published wire form. */
  get hostPqPublicKeyWire(): string {
    return Buffer.from(this.hostPqKeys.publicKey).toString("base64");
  }

  get hostPublicKey(): string {
    return Buffer.from(this.hostKeys.publicKey).toString("hex");
  }

  get openCount(): number {
    return this.opens.length;
  }

  refuseFirstOpen(details: FatalErrorDetails): void {
    this.refuseNextOpens([details]);
  }

  refuseNextOpens(details: readonly FatalErrorDetails[]): void {
    this.openRefusals.push(...details);
  }

  private credentialEnded(): boolean {
    const end =
      this.heldCredential === null
        ? null
        : readAccessTokenExpiryMs(this.heldCredential);
    return end !== null && end <= Date.now();
  }

  /** A session fatal on the connection dialed last: a host ending one it had admitted. */
  async sendSessionFatal(details: FatalErrorDetails): Promise<void> {
    const connection = this.connections.at(-1);
    if (connection === undefined) throw new Error("no relay connection");
    await this.sendFatal(connection, details);
  }

  readonly factory: IStreamWebSocketFactory = {
    create: (): StreamWebSocketLike => {
      let connection: RelayConnection;
      const socket = new RelaySocket(
        (data) => this.enqueue(connection, data),
        (code, reason) => {
          connection.closed = true;
          this.closeReasons.push({ code, reason });
        },
      );
      connection = {
        socket,
        reassembler: new ChunkReassembler(undefined),
        outboundSeqByStream: new Map(),
        noise: null,
        closed: false,
        queue: Promise.resolve(),
      };
      this.connections.push(connection);
      queueMicrotask(() => {
        if (connection.closed) return;
        socket.fireOpen();
        socket.fireMessage(
          JSON.stringify({ type: "attach_ack", role: "client", sid: 1 }),
        );
      });
      return socket;
    },
  };

  private enqueue(
    connection: RelayConnection,
    data: string | Uint8Array,
  ): void {
    if (typeof data === "string") {
      // The relay answers its keepalive, so a session lives across a clock
      // advanced past the pong deadline.
      if (data === SOCKET_KEEPALIVE_PING && !connection.closed)
        connection.socket.fireMessage(SOCKET_KEEPALIVE_PONG);
      return;
    }
    connection.queue = connection.queue
      .then(() => this.handleBinary(connection, data))
      .catch((error: unknown) => {
        this.errors.push(error);
      });
  }

  private async handleBinary(
    connection: RelayConnection,
    data: Uint8Array,
  ): Promise<void> {
    if (connection.closed) return;
    if (connection.noise === null) {
      // Chosen by the exact length of message 0, as the host does.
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
          : await createResponderHandshake(this.hostKeys, NOISE_PROLOGUE);
      await handshake.readMessage(data);
      const response = await handshake.writeMessage(new Uint8Array(0));
      connection.noise = NoiseSession.fromHandshake(
        handshake,
        DEFAULT_REPLAY_WINDOW_SIZE,
      );
      connection.socket.fireMessage(response);
      return;
    }
    const plain = await connection.noise.decrypt(data, EMPTY_AD);
    const frame = decodeMuxFrame(plain);
    const message = connection.reassembler.accept(frame);
    if (message === null) return;
    if (message.type === MuxFrameType.REQUEST) {
      await this.answerRequest(connection, message.streamId, message.json);
      return;
    }
    if (message.streamId !== SESSION_CONTROL_STREAM_ID) return;
    if (message.type === MuxFrameType.CREDENTIAL_UPDATE) {
      const update = message.json ?? {};
      this.credentialUpdates.push(update);
      const bearer = update.bearer;
      if (
        typeof bearer === "string" &&
        (this.heldCredential === null ||
          stagingKeepsUpdate(bearer, this.heldCredential))
      )
        this.heldCredential = bearer;
      return;
    }
    if (message.type !== MuxFrameType.OPEN) return;
    const open = message.json ?? {};
    this.opens.push(open);
    const presented = presentedGrant(open.authz);
    const refusal =
      this.openRefusals.shift() ??
      this.refuseEveryOpen ??
      (this.refuseSpentGrants && this.spentGrants.has(presented)
        ? SPENT_GRANT
        : null);
    if (refusal !== null) {
      await this.sendFatal(connection, refusal);
      return;
    }
    if (this.refuseSpentGrants && presented.length > 0)
      this.spentGrants.add(presented);
    this.heldCredential = presented.length > 0 ? presented : null;
    await this.sendMessage(connection, {
      type: MuxFrameType.OPEN_ACK,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: {
        manifest: {
          rpc: FLOOR_RPC_MANIFEST,
          optionalRpc: { ...this.optionalRpcManifest },
          stream: buildStreamManifest(
            hostStreamRpcRegistry,
            SERVES_EVERY_INSTALLED_MAJOR,
          ),
        },
        capabilities: [...this.openAckCapabilities],
      },
      binary: null,
    });
  }

  // A host serves a request only on a credential it still holds: one past
  // its end ends the session instead.
  private async answerRequest(
    connection: RelayConnection,
    streamId: number,
    json: Record<string, unknown> | null,
  ): Promise<void> {
    const method = typeof json?.method === "string" ? json.method : "";
    const result = this.answerUnary(method);
    if (result === undefined) return;
    if (this.credentialEnded()) {
      await this.sendFatal(connection, CREDENTIAL_ENDED);
      return;
    }
    this.servedOn.push(this.heldCredential);
    await this.sendMessage(connection, {
      type: MuxFrameType.RESPONSE,
      streamId,
      qos: QosClass.INTERACTIVE,
      json: {
        requestId: typeof json?.requestId === "string" ? json.requestId : "",
        method,
        result,
        error: null,
      },
      binary: null,
    });
  }

  private sendFatal(
    connection: RelayConnection,
    details: FatalErrorDetails,
  ): Promise<void> {
    return this.sendMessage(connection, {
      type: MuxFrameType.FATAL,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: { details },
      binary: null,
    });
  }

  private async sendMessage(
    connection: RelayConnection,
    message: OutboundMessage,
  ): Promise<void> {
    const source = new OutboundChunkSource(
      message,
      () => {
        const seq = connection.outboundSeqByStream.get(message.streamId) ?? 0;
        connection.outboundSeqByStream.set(message.streamId, seq + 1);
        return seq;
      },
      false,
    );
    while (!source.done) {
      const muxBytes = encodeMuxFrame(source.nextFrame());
      const noise = connection.noise;
      if (noise === null) throw new Error("relay Noise session is not ready");
      connection.socket.fireMessage(await noise.encrypt(muxBytes, EMPTY_AD));
    }
  }
}
