import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { OutboundDebtStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamConnectionStatus,
  StreamFrameEnvelope,
  StreamMethodSupport,
} from "@traycer/protocol/host-transport/stream-session";
import type {
  EgressTarget,
  LoopbackTarget,
  TunnelSessionPort,
} from "../remote-host-link";

export interface RecordedClientFrame {
  readonly envelope: StreamFrameEnvelope;
  readonly binaryPayload: Uint8Array | null;
}

export class FakeTunnelStream<Target = LoopbackTarget>
  implements IStreamSession, OutboundDebtStream
{
  readonly sentFrames: RecordedClientFrame[] = [];
  closed = false;
  closeCalls = 0;
  private frameHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  private outboundProgressHandler: (() => void) | null = null;
  private status: StreamConnectionStatus = "open";
  private held = false;

  constructor(readonly target: Target) {}

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    this.sentFrames.push({ envelope, binaryPayload });
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
  }

  requestReconnect(): void {}

  hasSentOpenRequest(): boolean {
    return true;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return { major: 1, minor: 0 };
  }

  outboundDebtBytes(): number {
    return 0;
  }

  onOutboundProgress(listener: () => void): () => void {
    this.outboundProgressHandler = listener;
    return () => {
      if (this.outboundProgressHandler === listener) {
        this.outboundProgressHandler = null;
      }
    };
  }

  close(): void {
    this.closeCalls += 1;
    if (this.closed) return;
    this.closed = true;
    this.status = "closed";
  }

  emitAccept(): void {
    this.frameHandler?.({ kind: "accept", hasBinaryPayload: false }, null);
  }

  emitData(bytes: Uint8Array): void {
    this.frameHandler?.({ kind: "data", hasBinaryPayload: true }, bytes);
  }

  emitEnd(): void {
    this.frameHandler?.({ kind: "end", hasBinaryPayload: false }, null);
  }

  emitFinished(): void {
    this.frameHandler?.({ kind: "finished", hasBinaryPayload: false }, null);
  }

  emitReconnecting(retryCause: FatalErrorDetails | null): void {
    this.status = "reconnecting";
    this.statusHandler?.(this.status, null, retryCause, null);
  }

  /** The session lost its host and holds this stream for a resume. */
  emitHeld(): void {
    this.held = this.status === "open";
    this.status = "reconnecting";
    this.statusHandler?.(this.status, null, null, "held");
  }

  /** The session resumed: a stream held while open goes on. */
  emitContinued(): void {
    if (!this.held) return;
    this.held = false;
    this.status = "open";
    this.statusHandler?.(this.status, null, null, "continued");
  }

  emitFatal(code: string, message: string): void {
    this.status = "closed";
    this.statusHandler?.(
      "closed",
      {
        kind: "fatalError",
        details: {
          code,
          reason: message,
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
  }

  emitPeerClosed(): void {
    this.status = "closed";
    this.statusHandler?.("closed", null, null, null);
  }
}

export class FakeTunnelSessionPort implements TunnelSessionPort {
  readonly openedStreams: FakeTunnelStream[] = [];
  readonly openedEgressStreams: FakeTunnelStream<EgressTarget>[] = [];
  /** A computer offers no page egress unless a test says it does. */
  egress: StreamMethodSupport = "unsupported";
  closeCalls = 0;
  private ready: boolean;
  private hostAttached: boolean;
  private closed = false;
  private support: StreamMethodSupport;
  private readonly readyListeners = new Set<() => void>();
  private readonly supportListeners = new Set<() => void>();
  private readonly closedListeners = new Set<(terminal: boolean) => void>();

  constructor(ready: boolean, support: StreamMethodSupport) {
    this.ready = ready;
    this.hostAttached = ready;
    this.support = support;
  }

  isReady(): boolean {
    return this.ready;
  }

  isHostAttached(): boolean {
    return this.ready && this.hostAttached;
  }

  isClosed(): boolean {
    return this.closed;
  }

  tunnelSupport(): StreamMethodSupport {
    return this.support;
  }

  egressSupport(): StreamMethodSupport {
    return this.egress;
  }

  openEgressStream(target: EgressTarget): IStreamSession {
    const stream = new FakeTunnelStream(target);
    this.openedEgressStreams.push(stream);
    return stream;
  }

  openTunnelStream(target: LoopbackTarget): IStreamSession {
    const stream = new FakeTunnelStream(target);
    this.openedStreams.push(stream);
    return stream;
  }

  onReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => {
      this.readyListeners.delete(listener);
    };
  }

  onSupportChange(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => {
      this.supportListeners.delete(listener);
    };
  }

  onClosed(listener: (terminal: boolean) => void): () => void {
    this.closedListeners.add(listener);
    return () => {
      this.closedListeners.delete(listener);
    };
  }

  close(): void {
    this.closeCalls += 1;
    this.closed = true;
  }

  setReady(ready: boolean, support: StreamMethodSupport): void {
    const supportChanged = this.support !== support;
    this.ready = ready;
    this.hostAttached = ready;
    this.support = support;
    if (supportChanged) {
      for (const listener of [...this.supportListeners]) listener();
    }
    if (ready) {
      for (const listener of [...this.readyListeners]) listener();
    }
  }

  /**
   * A relay `host_detached` on a session that can resume: the resume mask.
   * Still ready, so `isReady()` holds; the host is away.
   */
  detachHost(): void {
    this.hostAttached = false;
  }

  /**
   * The mask ends before the host is back, as the real session does it:
   * readiness drops, and every stream turns `reconnecting` as `"held"`,
   * because the host keeps it for a resume.
   */
  expireMask(): void {
    this.ready = false;
    for (const stream of this.openedStreams) {
      if (!stream.closed) stream.emitHeld();
    }
  }

  /**
   * The host is back and the resume completed, inside the mask or after it:
   * a stream held while open goes on.
   */
  resumeHost(): void {
    this.ready = true;
    this.hostAttached = true;
    for (const stream of this.openedStreams) {
      if (!stream.closed) stream.emitContinued();
    }
    for (const listener of [...this.readyListeners]) listener();
  }

  /**
   * The session rebuilds instead of resuming (the hold passed, or the host no
   * longer had it): every stream turns a plain `reconnecting`.
   */
  rebuild(): void {
    this.ready = false;
    this.hostAttached = false;
    for (const stream of this.openedStreams) {
      if (!stream.closed) stream.emitReconnecting(null);
    }
  }

  emitClosed(terminal: boolean): void {
    this.closed = true;
    this.ready = false;
    this.hostAttached = false;
    for (const listener of [...this.closedListeners]) listener(terminal);
  }
}
