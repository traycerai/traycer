import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import type { AvailabilityRecoveryKind } from "./availability-recovery-kind";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "./host-stream-client";
import type { StreamParamsProvider } from "./i-stream-client";
import {
  signalsBackoff,
  type BackoffSignalling,
  type IStreamSession,
  type ServerFrameHandler,
  type StatusChangeHandler,
  type StreamCloseReason,
  type StreamDialCapture,
  type StreamFrameEnvelope,
} from "./i-stream-session";
import type { ParamsOf, StreamMethodSupport } from "./ws-stream-client";

let nextFollowingStreamClientId = 0;

// Every remote client can. Falling back would strip a field an older host drops.
const CANNOT_PIN = "This connection cannot require a stream version";

/**
 * What the last connection opened on a computer is now.
 *  - `current`: it is the one to use.
 *  - `moved`: the computer registered again, or this person's access to it was
 *    granted anew. It is reached on a new connection.
 *  - `waiting`: the directory cannot say. It stays, and nothing else opens.
 *  - `left`: the computer left the list, or the access to it ended.
 *  - `gone`: whoever holds the client replaces it, or has signed out.
 */
export type ConnectionStanding =
  | "current"
  | "moved"
  | "waiting"
  | "left"
  | "gone";

export interface FollowedComputer<Registry extends VersionedStreamRpcRegistry> {
  /** Connects to the computer as it is listed now; `null` when it cannot. */
  open(): IHostStreamClient<Registry> | null;
  standing(): ConnectionStanding;
  /** Told whenever {@link standing} may have changed. */
  subscribe(listener: () => void): () => void;
}

/**
 * Keeps streams open on one computer while its connection is replaced. What is
 * on screen belongs to the person and the computer, so a new registration or
 * another owner costs it a reconnect and nothing else. This is the one place
 * that opens the new connection, so nothing above it compares either.
 *
 * Nothing is sent to a computer that left the list: its connection is given
 * up, and the next one opens only on a row the directory admits.
 */
export class FollowingStreamClient<
  Registry extends VersionedStreamRpcRegistry,
> implements IHostStreamClient<Registry> {
  readonly instanceId = `following-stream-client-${nextFollowingStreamClientId++}`;
  private inner: IHostStreamClient<Registry> | null = null;
  private detachInner: () => void = () => undefined;
  private readonly unsubscribe: () => void;
  private readonly streams = new Set<FollowedStream<Registry>>();
  private readonly closedListeners = new Set<() => void>();
  private readonly supportListeners = new Set<() => void>();
  private readonly recoveryListeners = new Set<
    (kind: AvailabilityRecoveryKind) => void
  >();
  private closedReason: string | null = null;
  private closed = false;
  private following = false;
  private followAgain = false;

  constructor(
    private readonly computer: FollowedComputer<Registry>,
    first: IHostStreamClient<Registry> | null,
  ) {
    if (first !== null) this.attach(first);
    this.unsubscribe = computer.subscribe(() => this.follow());
  }

  /** Whether a connection that ended is only being replaced. */
  awaitsConnection(): boolean {
    if (this.closed) return false;
    const standing = this.computer.standing();
    return standing !== "current" && standing !== "gone";
  }

  forget(stream: FollowedStream<Registry>): void {
    this.streams.delete(stream);
  }

  private attach(client: IHostStreamClient<Registry>): void {
    this.inner = client;
    const disposers = [
      client.onClosed(() => {
        if (!this.awaitsConnection()) this.end(client.getClosedReason());
        // Not here: this runs inside the directory's own change.
        else queueMicrotask(() => this.follow());
      }),
      client.subscribeMethodSupport(() => this.notifySupport()),
      client.subscribeAvailabilityRecovered((kind) => {
        for (const listener of [...this.recoveryListeners]) listener(kind);
      }),
    ];
    this.detachInner = () => disposers.forEach((dispose) => dispose());
  }

  private follow(): void {
    if (this.following) {
      this.followAgain = true;
      return;
    }
    this.following = true;
    try {
      do {
        this.followAgain = false;
        this.followOnce();
      } while (this.followAgain && !this.closed);
    } finally {
      this.following = false;
    }
  }

  private followOnce(): void {
    if (this.closed) return;
    const standing = this.computer.standing();
    const ended = this.inner === null || this.inner.isClosed();
    if (standing === "gone" && ended) this.end(null);
    else if (standing === "left") this.replaceInner(null);
    else if (standing === "moved" || (standing === "current" && ended))
      this.replaceInner(this.computer.open());
  }

  private replaceInner(next: IHostStreamClient<Registry> | null): void {
    const previous = this.inner;
    if (previous === null && next === null) return;
    this.detachInner();
    this.detachInner = () => undefined;
    this.inner = null;
    if (next !== null) this.attach(next);
    for (const stream of [...this.streams]) stream.declareOn(next);
    previous?.close("computer-connection-replaced");
    this.notifySupport();
  }

  private notifySupport(): void {
    for (const listener of [...this.supportListeners]) listener();
  }

  private end(reason: string | null): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    this.unsubscribe();
    this.detachInner();
    for (const stream of [...this.streams]) stream.close();
    for (const listener of [...this.closedListeners]) listener();
  }

  private stream(
    declare: (client: IHostStreamClient<Registry>) => IStreamSession,
  ): IStreamSession {
    const stream = new FollowedStream(this, declare);
    this.streams.add(stream);
    if (this.closed) stream.close();
    else if (this.inner !== null) stream.declareOn(this.inner);
    return stream;
  }

  subscribe<Method extends keyof Registry & string>(
    method: Method,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.stream((client) => client.subscribe(method, params));
  }

  subscribeAtVersion<Method extends keyof Registry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.stream((client) => {
      if (!client.subscribeAtVersion) throw new Error(CANNOT_PIN);
      return client.subscribeAtVersion(method, schemaVersion, params);
    });
  }

  subscribeWithParamsProvider<Method extends keyof Registry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.stream((client) =>
      client.subscribeWithParamsProvider(method, paramsProvider),
    );
  }

  subscribeWithParamsProviderAtVersion<Method extends keyof Registry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.stream((client) => {
      if (!client.subscribeWithParamsProviderAtVersion)
        throw new Error(CANNOT_PIN);
      return client.subscribeWithParamsProviderAtVersion(
        method,
        schemaVersion,
        paramsProvider,
      );
    });
  }

  close(reason: string): void {
    this.end(reason);
    this.inner?.close(reason);
  }

  isClosed(): boolean {
    return this.closed;
  }

  getClosedReason(): string | null {
    return this.closedReason;
  }

  onClosed(listener: () => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  notifyBearerRotated(): void {
    this.inner?.notifyBearerRotated();
  }

  notifyCloudVerdictChanged(): void {
    this.inner?.notifyCloudVerdictChanged();
  }

  reconnectAll(reason: string, options: ReconnectAllOptions): void {
    this.inner?.reconnectAll(reason, options);
  }

  noteHostMayHaveRestarted(reason: string): void {
    this.inner?.noteHostMayHaveRestarted?.(reason);
  }

  isReady(): boolean {
    return this.inner?.isReady() ?? false;
  }

  isSilentFor(ms: number): boolean {
    return this.inner?.isSilentFor?.(ms) ?? false;
  }

  getMethodSupport<Method extends keyof Registry & string>(
    method: Method,
  ): StreamMethodSupport {
    return this.inner?.getMethodSupport(method) ?? "unknown";
  }

  subscribeMethodSupport(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => this.supportListeners.delete(listener);
  }

  getMethodUpgradeGuidance<Method extends keyof Registry & string>(
    method: Method,
  ) {
    return this.inner?.getMethodUpgradeGuidance?.(method) ?? null;
  }

  getMethodSchemaVersion<Method extends keyof Registry & string>(
    method: Method,
  ): SchemaVersion | null {
    return this.inner?.getMethodSchemaVersion(method) ?? null;
  }

  subscribeAvailabilityRecovered(
    listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    this.recoveryListeners.add(listener);
    return () => this.recoveryListeners.delete(listener);
  }
}

/** One subscription, declared again on each connection of its client. */
class FollowedStream<Registry extends VersionedStreamRpcRegistry>
  implements IStreamSession, BackoffSignalling
{
  private session: IStreamSession | null = null;
  private frameHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  private readonly backoffListeners = new Set<() => void>();
  private visibility: (() => boolean) | undefined;
  private firstDial: StreamDialCapture | null = null;
  private sent = false;
  private endedWith: StreamCloseReason | null = null;

  constructor(
    private readonly client: FollowingStreamClient<Registry>,
    private readonly declare: (
      client: IHostStreamClient<Registry>,
    ) => IStreamSession,
  ) {}

  /** `null` leaves the stream waiting for the next connection. */
  declareOn(client: IHostStreamClient<Registry> | null): void {
    if (this.session !== null) this.leaveSession(this.session).close();
    // Its handler can close this stream.
    if (client === null || this.endedWith !== null) return;
    const session = this.declare(client);
    this.session = session;
    if (this.visibility) session.setChatVisibilityReader?.(this.visibility);
    if (this.firstDial !== null && !this.sent)
      session.captureFirstSubscribeDial?.(this.firstDial);
    if (signalsBackoff(session))
      session.onBackoffEntered(() => {
        if (this.session !== session) return;
        for (const listener of [...this.backoffListeners]) listener();
      });
    if (this.frameHandler !== null) this.hearFrames(session, this.frameHandler);
    session.onStatusChange((status, reason, retryCause, continuity) => {
      if (this.session !== session) return;
      if (status === "closed") {
        if (reason?.kind === "caller" && this.client.awaitsConnection()) {
          this.leaveSession(session);
          return;
        }
        this.endedWith = reason ?? { kind: "caller" };
        this.client.forget(this);
      }
      this.statusHandler?.(status, reason, retryCause, continuity);
    });
  }

  private leaveSession(session: IStreamSession): IStreamSession {
    this.sent ||= session.hasSentOpenRequest();
    this.session = null;
    this.statusHandler?.("reconnecting", null, null, null);
    return session;
  }

  private hearFrames(
    session: IStreamSession,
    handler: ServerFrameHandler,
  ): void {
    session.onServerFrame((envelope, payload) => {
      if (this.session === session) handler(envelope, payload);
    });
  }

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    this.session?.sendClientFrame(envelope, binaryPayload);
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
    if (this.session !== null) this.hearFrames(this.session, handler);
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
    // It can be refused before whoever asked for it can listen.
    if (this.endedWith !== null) handler("closed", this.endedWith, null, null);
  }

  onBackoffEntered(listener: () => void): () => void {
    this.backoffListeners.add(listener);
    return () => this.backoffListeners.delete(listener);
  }

  setChatVisibilityReader(read: (() => boolean) | undefined): void {
    this.visibility = read;
    this.session?.setChatVisibilityReader?.(read);
  }

  captureFirstSubscribeDial(capture: StreamDialCapture): void {
    this.firstDial = capture;
    this.session?.captureFirstSubscribeDial?.(capture);
  }

  getHandshakeMethodSupport(method: string): boolean | null {
    return this.session?.getHandshakeMethodSupport?.(method) ?? null;
  }

  requestReconnect(): void {
    this.session?.requestReconnect();
  }

  requestFreshSubscription(): void {
    const { session } = this;
    if (session?.requestFreshSubscription) session.requestFreshSubscription();
    else session?.requestReconnect();
  }

  hasSentOpenRequest(): boolean {
    return this.sent || (this.session?.hasSentOpenRequest() ?? false);
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.session?.getNegotiatedSchemaVersion() ?? null;
  }

  close(): void {
    if (this.endedWith !== null) return;
    this.endedWith = { kind: "caller" };
    this.client.forget(this);
    const { session } = this;
    this.session = null;
    session?.close();
    this.statusHandler?.("closed", this.endedWith, null, null);
  }
}
