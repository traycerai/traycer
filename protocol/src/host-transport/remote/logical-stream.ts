import type { SubscribeWriteObserver } from "./stream-codec";
import { HOST_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import type { StreamWebSocketLike } from "../stream-websocket";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type {
  IStreamSession,
  StreamDialCapture,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "../stream-session";
import type { QosClassValue } from "@traycer/protocol/host-transport/mux";

/**
 * A single logical subscribe stream multiplexed over the shared session — the
 * mux-backed counterpart to a local `WsStreamClient` `StreamSession`, exposing
 * the identical `IStreamSession` surface so the typed wrappers
 * (`TerminalStreamClient`, …) run byte-for-byte unchanged (transport-seam spike).
 *
 * Unlike the local session it owns NO socket, timers, or reconnect loop — those
 * live once at the `RemoteSession` and fan out to every stream (shared fate: one
 * drop reconnects ALL streams). This object is only the per-stream frame surface
 * plus its status projection.
 *
 * Fire-and-forget parity: `sendClientFrame` while the session is not ready drops
 * the frame on the floor (Y.js CRDT / the terminal action protocol reconcile
 * above the transport), exactly like the local `IStreamSession` contract.
 */

/** The session-side operations a logical stream needs (implemented by `RemoteSession`). */
export interface LogicalStreamPort {
  /** Enqueues a stream frame (envelope + optional binary) for this stream. */
  sendStreamFrame(
    streamId: number,
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void;
  /** Sends a logical close intent for this stream, then forgets it. */
  closeStream(streamId: number, reason: string): void;
  /** A remote session can retire one failed delivery and replay its subscription. */
  reopenAfterHandlerFailure?(streamId: number): void;
  /**
   * Asks the SHARED session to drop its socket and re-dial through its own
   * backoff state machine. Per-stream by API (`IStreamSession.requestReconnect`)
   * but session-wide in effect - shared fate means one stream's request
   * reconnects every stream on this host, which is exactly what the caller
   * (a post-sleep/wake liveness nudge) wants.
   */
  requestSessionReconnect(reason: string): void;
  /** Remaining body bytes this stream has queued or mid-transfer on the session's scheduler. */
  streamOutboundDebtBytes(streamId: number): number;
}

/**
 * A stream that can say how much of what it sent is still waiting to reach
 * the wire, and when that changes. Deliberately NOT part of `IStreamSession`:
 * only a tunnel needs it, and the narrow shape keeps every other
 * `IStreamSession` implementation out of it.
 */
export interface OutboundDebtStream {
  outboundDebtBytes(): number;
  /** Installs the single listener told after each of this stream's frames is written. */
  onOutboundProgress(handler: () => void): void;
}

export function streamReportsOutboundDebt<Stream extends object>(
  stream: Stream,
): stream is Stream & OutboundDebtStream {
  return (
    "outboundDebtBytes" in stream &&
    typeof stream.outboundDebtBytes === "function" &&
    "onOutboundProgress" in stream &&
    typeof stream.onOutboundProgress === "function"
  );
}

export interface LogicalStreamInit {
  readonly streamId: number;
  readonly method: string;
  /**
   * Read once per wire subscribe, and handed the version the params are about
   * to be declared at. The mux knows it by then - `openSubscription` derives it
   * from the two manifests before it reads the params - so this transport, like
   * the local one, never passes `null`.
   */
  readonly paramsProvider: (onWireVersion: SchemaVersion) => unknown;
  readonly onSubscribeWritten?: SubscribeWriteObserver | undefined;
  readonly claimDeclaration?: (() => boolean) | undefined;
  readonly declarationStillAuthorized?: (() => boolean) | undefined;
  /** On-wire negotiated subscribe version (recomputed at open against the host). */
  readonly schemaVersion: SchemaVersion;
  /** Exact client version that must be served, or null for normal negotiation. */
  readonly requiredSchemaVersion: SchemaVersion | null;
  readonly qos: QosClassValue;
  readonly port: LogicalStreamPort;
}

export class LogicalStream implements IStreamSession, OutboundDebtStream {
  /**
   * Mutable via {@link adoptStreamIdForReopen} only: a retryable per-stream
   * FATAL tombstones the current id on BOTH peers (R-2), so the session
   * re-keys the stream to a fresh id before re-opening it.
   */
  private currentStreamId: number;
  private readChatVisibility: (() => boolean) | undefined;
  readonly method: string;
  readonly qos: QosClassValue;
  private readonly paramsProvider: (onWireVersion: SchemaVersion) => unknown;
  readonly onSubscribeWritten: SubscribeWriteObserver | undefined;
  private readonly claimDeclaration: (() => boolean) | undefined;
  readonly declarationStillAuthorized: (() => boolean) | undefined;
  private schemaVersion: SchemaVersion;
  readonly requiredSchemaVersion: SchemaVersion | null;
  /**
   * Whether `schemaVersion` has survived a real negotiation against the host
   * manifest, as opposed to the PROVISIONAL client-canonical value the
   * constructor is seeded with (`RemoteSession.subscribe` opens the stream
   * before the host's manifest can be consulted).
   *
   * `getNegotiatedSchemaVersion` is gated on this: reporting the provisional
   * value would claim a version the host never agreed to, which is precisely
   * the "guessed high" failure the consumers of that value parse against.
   */
  private negotiated = false;
  private handshakeMethodSupport: ((method: string) => boolean) | null = null;
  private poolStreamHandshake: ReadonlyMap<string, SchemaVersion> | null = null;
  private readonly port: LogicalStreamPort;

  private serverFrameHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  private readonly backoffListeners = new Set<() => void>();
  private outboundProgressHandler: (() => void) | null = null;
  private status: StreamConnectionStatus = "connecting";
  private statusReason: StreamCloseReason | null = null;
  private disposed = false;
  /**
   * An `open` stream the session has marked `"held"`. Only those are owed
   * `"continued"`: a stream still waiting on its first frame will get the
   * snapshot that frame carries, so its `open` is a real cycle.
   */
  private held = false;
  /** {@link IStreamSession.hasSentOpenRequest}. */
  private openRequestSent = false;
  declare private firstDial?: StreamDialCapture;
  /** The connection {@link openRequestSent} went out on first. */
  private firstRequestDial: StreamDialCapture["dial"];

  constructor(init: LogicalStreamInit) {
    this.currentStreamId = init.streamId;
    this.method = init.method;
    this.paramsProvider = init.paramsProvider;
    this.onSubscribeWritten = init.onSubscribeWritten;
    this.claimDeclaration = init.claimDeclaration;
    this.declarationStillAuthorized = init.declarationStillAuthorized;
    this.schemaVersion = init.schemaVersion;
    this.requiredSchemaVersion = init.requiredSchemaVersion;
    this.qos = init.qos;
    this.port = init.port;
  }

  /** Reads the latest params at the wire subscribe boundary. */
  readParams(onWireVersion: SchemaVersion): unknown {
    return this.paramsProvider(onWireVersion);
  }

  mayDeclare(): boolean {
    return this.claimDeclaration?.() ?? true;
  }

  get streamId(): number {
    return this.currentStreamId;
  }

  setChatVisibilityReader(read: (() => boolean) | undefined): void {
    this.readChatVisibility = read;
  }

  isVisibleChat(): boolean {
    if (this.method !== "chat.subscribe" || this.disposed) return false;
    try {
      return this.readChatVisibility?.() === true;
    } catch {
      // A stale view must never block recovery of this or any other stream.
      return false;
    }
  }

  captureFirstSubscribeDial(capture: StreamDialCapture): void {
    if (this.openRequestSent) capture.dial = this.firstRequestDial;
    else this.firstDial = capture;
  }

  recordPoolStreamHandshake(
    handshake: ReadonlyMap<string, SchemaVersion>,
  ): void {
    this.poolStreamHandshake = handshake;
  }

  getPoolStreamHandshake(): ReadonlyMap<string, SchemaVersion> | null {
    return this.poolStreamHandshake;
  }

  // ---- IStreamSession ---------------------------------------------------- //

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (this.disposed || (this.status !== "open" && !this.held)) {
      return;
    }
    this.port.sendStreamFrame(this.streamId, envelope, binaryPayload);
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
    // `RemoteSession` may synchronously reject a new optional stream while a
    // ready session checks its manifest. The subscription returns only after
    // that check, so consumers necessarily install their handler after the
    // terminal transition. Replay it once so they can fail over instead of
    // remaining permanently pending.
    if (this.status === "closed") {
      // `null`s: a retry cause and a continuity belong to the transitions
      // that carry them, and this replays only a close.
      handler(this.status, this.statusReason, null, null);
    }
  }

  /**
   * `IStreamSession.requestReconnect`. This object owns no socket or backoff
   * loop, so it forwards to the shared `RemoteSession` (see
   * `LogicalStreamPort.requestSessionReconnect`). No-op once disposed, matching
   * the local session's "already closed" contract.
   */
  requestReconnect(): void {
    if (this.disposed) {
      return;
    }
    this.port.requestSessionReconnect("caller-requested-reconnect");
  }

  requestFreshSubscription(): void {
    if (this.disposed) return;
    if (this.port.reopenAfterHandlerFailure)
      this.port.reopenAfterHandlerFailure(this.streamId);
    else this.requestReconnect();
  }

  close(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.port.closeStream(this.streamId, "closed-by-caller");
    this.transition("closed", { kind: "caller" }, null, null);
  }

  // ---- OutboundDebtStream ------------------------------------------------ //

  outboundDebtBytes(): number {
    return this.port.streamOutboundDebtBytes(this.streamId);
  }

  onOutboundProgress(handler: () => void): void {
    this.outboundProgressHandler = handler;
  }

  // ---- Session-driven hooks --------------------------------------------- //

  /** One of this stream's frames finished writing. */
  notifyOutboundProgress(): void {
    if (this.disposed) {
      return;
    }
    this.outboundProgressHandler?.();
  }

  /**
   * Adopts a fresh wire id for a retryable re-open. The FATAL that made the
   * re-open necessary tombstoned the old id on BOTH sides (R-2 /
   * `r2-host-stream-tombstone`): the host drops every later frame for a
   * terminal id at ingest - a SUBSCRIBE included - so a re-open under the old
   * id can never be answered on the connection that carried the verdict. The
   * session owns allocation and its own map re-keying; this hook only moves
   * the stream's outbound addressing with it.
   */
  adoptStreamIdForReopen(streamId: number): void {
    this.currentStreamId = streamId;
  }

  /** The negotiated on-wire subscribe version for the current connection. */
  currentSchemaVersion(): SchemaVersion {
    return this.schemaVersion;
  }

  /** Updated by the session when a resume renegotiates the version. */
  updateSchemaVersion(version: SchemaVersion): void {
    this.schemaVersion = version;
    this.negotiated = true;
  }

  /**
   * `IStreamSession.getNegotiatedSchemaVersion`. `null` until the session has
   * actually opened this stream against the host manifest, and `null` again
   * from the moment the connection drops - mirroring the local
   * `StreamSession`, which clears its own value in `resetForReconnect`.
   */
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.negotiated ? this.schemaVersion : null;
  }

  recordHandshakeMethodSupport(supports: (method: string) => boolean): void {
    this.handshakeMethodSupport = supports;
  }

  getHandshakeMethodSupport(method: string): boolean | null {
    return this.negotiated
      ? (this.handshakeMethodSupport?.(method) ?? null)
      : null;
  }

  hasSentOpenRequest(): boolean {
    return this.openRequestSent;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * A frame of this stream's SUBSCRIBE was handed to the socket. Not when it
   * was queued or while it sealed: a SUBSCRIBE that never reached the socket
   * never reached the host, and its replay is the request the person made.
   */
  noteOpenRequestSent(socket: Pick<StreamWebSocketLike, "dialTiming">): void {
    if (this.firstDial) {
      this.firstDial.dial = socket.dialTiming;
      delete this.firstDial;
    }
    if (!this.openRequestSent) this.firstRequestDial = socket.dialTiming;
    this.openRequestSent = true;
  }

  /**
   * Delivers an inbound application stream frame to the consumer.
   *
   * A frame is also what OPENS the stream: this transport has no subscribe
   * ack, so the host's first frame is its answer to the SUBSCRIBE. `open` is
   * reported BEFORE that frame is handed on, the order the local session
   * keeps. A consumer starts its cycle on `open` and reads the cycle's answer
   * from the frame; told `open` afterwards, it resets what the frame had just
   * established, and an open stream owes nothing further to restore it.
   */
  deliverServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): boolean {
    if (this.disposed) {
      return false;
    }
    const handler = this.serverFrameHandler;
    if (handler === null) {
      return false;
    }
    const wireId = this.streamId;
    // A straggler the host sent before it left says nothing about the host
    // being back, so a held stream stays held.
    if (!this.held) {
      this.transition("open", null, null, null);
    }
    // An open callback can close the stream or retire just this wire id.
    if (this.isDisposed() || wireId !== this.streamId) {
      return false;
    }
    try {
      handler(envelope, binaryPayload);
      // The handler itself can request a new baseline on a different wire id.
      return wireId === this.streamId;
    } catch (error) {
      this.logHandlerFailure(error);
      if (!this.disposed) this.port.reopenAfterHandlerFailure?.(wireId);
      return false;
    }
  }

  /**
   * Called each time the session puts this stream on a wait: a delayed
   * redial or re-open, or a park that only something outside can end. Never
   * for an attach that follows at once, nor for a recovery's own timed redial.
   * Internal: no status changes with it.
   */
  onBackoffEntered(listener: () => void): () => void {
    this.backoffListeners.add(listener);
    return () => {
      this.backoffListeners.delete(listener);
    };
  }

  /** The session's side of {@link onBackoffEntered}. */
  notifyBackoffEntered(): void {
    if (this.disposed) {
      return;
    }
    // Each listener alone: a throw reaches neither the others nor the
    // session's caller, where it would end the whole session.
    for (const listener of [...this.backoffListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[remote-session] backoff listener threw", error);
      }
    }
  }

  /**
   * Projects the session-wide connection status onto this stream.
   * `retryCause` is the retryable close behind a `reconnecting` projection, or
   * `null` (see `StatusChangeHandler`).
   */
  notifyStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    retryCause: FatalErrorDetails | null,
  ): void {
    if (this.disposed) {
      return;
    }
    if (status === "closed") {
      this.disposed = true;
    }
    if (status !== "open") {
      // The negotiated version belongs to the connection that negotiated it. A
      // re-attach re-runs `openSubscription`, which re-establishes it; until
      // then this stream has no agreed version, exactly as before its first
      // open.
      this.negotiated = false;
    }
    this.held = false;
    this.transition(status, reason, retryCause, null);
  }

  /**
   * The session lost its host but the host holds this subscription (see
   * {@link StreamContinuity}). The negotiated version survives: nothing about
   * the connection that agreed it has been discarded.
   */
  notifyHeld(): void {
    if (this.disposed || this.held) {
      return;
    }
    this.held = this.status === "open";
    this.transition("reconnecting", null, null, "held");
  }

  /**
   * A claim mint for the held session produced no grant (the session's
   * `onGrantNotIssued` while relinking), or the relink outlasted its opening
   * budget. A claim dial that fails after its mint succeeded does not come
   * here. A stream that is open or held keeps its subscription, and a reset
   * would leave it waiting on a snapshot that a resume never sends, so only a
   * stream that has not opened hears it.
   *
   * Within the budget it hears `"held"`, with the mint's cause, because that is
   * what it still is: the session, and any SUBSCRIBE it carries, outlives the
   * attempt, so the version agreed for that SUBSCRIBE stands and the stream
   * opens or turns on the session's outcome like any other. Only a rebuild,
   * the hold passing or a refused resume says otherwise, and each of those
   * turns every stream itself ({@link notifyStatus}).
   *
   * Past the budget it hears `null`: whatever waits on its first frame (a
   * tunnel's `accept`) stops waiting, while open and held streams stay as
   * they are.
   */
  notifyRetrying(
    retryCause: FatalErrorDetails | null,
    continuity: "held" | null,
  ): void {
    if (this.disposed || this.held || this.status === "open") {
      return;
    }
    this.transition("reconnecting", null, retryCause, continuity);
  }

  /** The session resumed. A stream never held has nothing to go back to. */
  notifyContinued(): void {
    if (this.disposed || !this.held) {
      return;
    }
    this.held = false;
    this.transition("open", null, null, "continued");
  }

  /** Terminal close driven by a host/stream fatal error. */
  goFatal(details: FatalErrorDetails): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.transition(
      "closed",
      { kind: "fatalError", details, signInVerdict: null },
      null,
      null,
    );
  }

  private transition(
    next: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    retryCause: FatalErrorDetails | null,
    continuity: StreamContinuity,
  ): void {
    if (this.status === next && next !== "reconnecting") {
      return;
    }
    this.status = next;
    this.statusReason = reason;
    const handler = this.statusHandler;
    if (handler !== null) {
      try {
        handler(next, reason, retryCause, continuity);
      } catch (error) {
        this.logHandlerFailure(error);
        // A failing reconnecting callback must not recurse into another reopen.
        if (next === "open" && !this.disposed) {
          this.port.reopenAfterHandlerFailure?.(this.streamId);
        }
      }
    }
  }

  private logHandlerFailure(error: unknown): void {
    // Host-to-host tunnels retain their transport's failure handling.
    if (this.method === HOST_TUNNEL_OPEN_METHOD) throw error;
    // Messages, computed function names and URL paths can all contain private data.
    const frames: string[] = [];
    try {
      if (error instanceof Error) {
        const stack = (error.stack ?? "").replace(error.message, "");
        for (const line of stack.split("\n")) {
          const frame =
            /^\s+at (?:.* \()?(.+):(\d+):(\d+)\)?$/.exec(line) ??
            /^[^@]*@(.+):(\d+):(\d+)$/.exec(line);
          if (!frame) continue;
          const [, source, lineNumber, column] = frame;
          const [path] = source.split(/[?#]/, 1);
          const file = /(?:^|[/\\])([\w.-]+\.[cm]?[jt]sx?)$/.exec(path);
          if (file) frames.push([file[1], lineNumber, column].join(":"));
        }
      }
    } catch {
      // Even a thrown object's stack accessor can throw.
    }
    console.error(
      `[remote-session] stream handler threw method=${this.method} streamId=${this.streamId}\n${frames.join("\n")}`,
    );
  }
}
