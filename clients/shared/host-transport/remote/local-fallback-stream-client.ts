import type {
  IncompatibilityUpgradeGuidance,
  SchemaVersion,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "../host-stream-client";
import type { StreamParamsProvider } from "../i-stream-client";
import {
  signalsBackoff,
  type IStreamSession,
  type StreamDialCapture,
  type ServerFrameHandler,
  type StatusChangeHandler,
  type StreamCloseReason,
  type StreamFrameEnvelope,
} from "../i-stream-session";
import {
  WsStreamClient,
  type ParamsOf,
  type StreamDiscoveryObserver,
  type StreamMethodSupport,
} from "../ws-stream-client";
import type { HostInstance } from "../released-sign-on";
import { TEAM_MEMBERSHIP_REQUIRED } from "../local-open-auth";
import { STREAM_CAPABILITY_MUX_V1 } from "@traycer/protocol/framework/stream-ws-protocol";
import type { AvailabilityRecoveryKind } from "../availability-recovery-kind";
import { streamReportsOutboundDebt } from "@traycer/protocol/host-transport/remote/logical-stream";
import {
  acquireRemoteSession,
  remoteSessionCacheKey,
  UnusableRemoteIdentityError,
  type RemoteSessionAcquirePolicy,
  type RemoteSessionIdentity,
} from "./active-remote-sessions";
import { RemoteStreamClient } from "./remote-stream-client";
import type { IRemoteSession } from "./remote-session";

/** Matches `WsStreamClient.goTerminal`'s own admission-recoverable case: a
 * `TEAM_MEMBERSHIP_REQUIRED` fatal error, which it retains the subscription
 * for rather than disposing. */
function isRecoverableAdmissionDenial(
  reason: StreamCloseReason | null,
): boolean {
  return (
    reason !== null &&
    reason.kind === "fatalError" &&
    reason.details.code === TEAM_MEMBERSHIP_REQUIRED
  );
}

/** A subscription whose owner survives an early carrier fallback. */
class FallbackStreamSession implements IStreamSession {
  private current: IStreamSession | null;
  private readonly reopen: () => IStreamSession;
  private readonly onEnd: (session: FallbackStreamSession) => void;
  private frameHandler: ServerFrameHandler | null = null;
  private invalidFrameHandler: (() => void) | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  private closeReason: StreamCloseReason | null = null;
  private closed = false;
  private sent = false;
  declare private firstDial?: StreamDialCapture;
  private readonly backoffListeners = new Set<() => void>();
  private detachBackoff: (() => void) | null = null;

  constructor(
    initial: IStreamSession | null,
    reopen: () => IStreamSession,
    onEnd: (session: FallbackStreamSession) => void,
  ) {
    this.current = initial;
    this.reopen = reopen;
    this.onEnd = onEnd;
    if (initial !== null) this.attach(initial);
  }

  start(session: IStreamSession): void {
    if (this.closed) {
      session.close();
      return;
    }
    this.current = session;
    if (this.firstDial) session.captureFirstSubscribeDial?.(this.firstDial);
    this.attach(session);
  }

  private attach(session: IStreamSession): void {
    session.onServerFrame((envelope, binary) => {
      if (this.current === session && !this.closed)
        this.frameHandler?.(envelope, binary);
    });
    session.onInvalidServerFrame?.(() => {
      if (this.current === session && !this.closed)
        this.invalidFrameHandler?.();
    });
    session.onStatusChange((status, reason, retryCause, continuity) => {
      if (this.current !== session || this.closed) return;
      // A denial WsStreamClient means to recover (it retains the caller's
      // subscription and only reports "closed" until an explicit membership
      // change restarts it - see its own goTerminal) must not be latched as
      // permanent here: that would drop the later frames/statuses its own
      // recovery produces on this same session, which a direct WsStreamClient
      // consumer would still see.
      if (status === "closed" && !isRecoverableAdmissionDenial(reason)) {
        this.closed = true;
        this.closeReason = reason;
        this.detachBackoff?.();
        this.detachBackoff = null;
        this.onEnd(this);
      }
      this.statusHandler?.(status, reason, retryCause, continuity);
    });
    if (!this.closed && signalsBackoff(session))
      this.detachBackoff = session.onBackoffEntered(() => {
        for (const listener of this.backoffListeners) listener();
      });
  }

  isClosed(): boolean {
    return this.closed;
  }

  switchToLegacy(): void {
    if (this.prepareToMove()) this.start(this.reopen());
  }

  /** Detach before rediscovery, which can park until another socket's ACK. */
  prepareToMove(): boolean {
    if (this.closed) return false;
    const previous = this.current;
    if (previous === null) return false;
    this.sent ||= previous.hasSentOpenRequest();
    if (this.sent && this.firstDial) delete this.firstDial;
    this.detachBackoff?.();
    this.detachBackoff = null;
    // Let a side-effecting consumer stop itself before any new open can go out.
    this.statusHandler?.("reconnecting", null, null, null);
    if (this.closed) return false;
    this.current = null;
    previous.onStatusChange(() => undefined);
    previous.onServerFrame(() => undefined);
    previous.close();
    return !this.closed;
  }

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (!this.closed) this.current?.sendClientFrame(envelope, binaryPayload);
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
  }

  onInvalidServerFrame(handler: () => void): void {
    this.invalidFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
    if (this.closed) handler("closed", this.closeReason, null, null);
  }

  onBackoffEntered(listener: () => void): () => void {
    this.backoffListeners.add(listener);
    return () => this.backoffListeners.delete(listener);
  }

  requestReconnect(): void {
    if (!this.closed) this.current?.requestReconnect();
  }

  captureFirstSubscribeDial(capture: StreamDialCapture): void {
    if (this.sent) return;
    this.firstDial = capture;
    this.current?.captureFirstSubscribeDial?.(capture);
  }

  hasSentOpenRequest(): boolean {
    return this.sent || (this.current?.hasSentOpenRequest() ?? false);
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.current?.getNegotiatedSchemaVersion() ?? null;
  }

  getHandshakeMethodSupport(method: string): boolean | null {
    return this.current?.getHandshakeMethodSupport?.(method) ?? null;
  }

  getPoolStreamHandshake(): ReadonlyMap<string, SchemaVersion> | null {
    return this.current?.getPoolStreamHandshake?.() ?? null;
  }

  // The legacy stream has no debt seam. Do not claim it does: tunnel callers
  // must be able to reject a transport that cannot bound its outbound queue.
  get outboundDebtBytes(): (() => number) | undefined {
    const current = this.current;
    if (current === null || !streamReportsOutboundDebt(current))
      return undefined;
    return () => current.outboundDebtBytes();
  }

  get onOutboundProgress(): ((handler: () => void) => void) | undefined {
    const current = this.current;
    if (current === null || !streamReportsOutboundDebt(current))
      return undefined;
    return (handler) => current.onOutboundProgress(handler);
  }

  close(): void {
    if (this.closed) return;
    this.current?.close();
    if (this.closed) return;
    this.closed = true;
    this.closeReason = { kind: "caller" };
    this.detachBackoff?.();
    this.detachBackoff = null;
    this.onEnd(this);
    this.statusHandler?.("closed", this.closeReason, null, null);
  }
}

/**
 * Holds the public client and subscription identities while an unverified
 * local mux switch is replaced with the legacy per-subscription transport.
 */
export class LocalFallbackStreamClient<
  Registry extends VersionedStreamRpcRegistry,
> implements IHostStreamClient<Registry> {
  readonly instanceId: string;
  private readonly primary: IHostStreamClient<Registry>;
  private readonly primaryCurrent: () => boolean;
  private readonly legacy: IHostStreamClient<Registry>;
  private active: IHostStreamClient<Registry>;
  private readonly sessions = new Set<FallbackStreamSession>();
  private readonly closedListeners = new Set<() => void>();
  private readonly supportListeners = new Set<() => void>();
  private readonly recoveryListeners = new Set<
    (kind: AvailabilityRecoveryKind) => void
  >();
  private detachActive: Array<() => void> = [];
  private closed = false;
  private closedReason: string | null = null;

  constructor(
    primary: IHostStreamClient<Registry>,
    legacy: IHostStreamClient<Registry>,
    primaryCurrent: () => boolean,
  ) {
    this.primary = primary;
    this.primaryCurrent = primaryCurrent;
    this.legacy = legacy;
    this.active = primary;
    this.instanceId = primary.instanceId;
    this.attachClient(primary);
    if (primary.isClosed())
      this.close(primary.getClosedReason() ?? "local-carrier-ended");
  }

  isIdentityCurrent(): boolean {
    // Falling back releases the primary view. Its release must not trigger
    // a second replay of the subscriptions already moved to legacy.
    return this.active === this.legacy || this.primaryCurrent();
  }

  private attachClient(client: IHostStreamClient<Registry>): void {
    this.detachActive = [
      client.onClosed(() => {
        if (this.active !== client || this.closed) return;
        this.closed = true;
        this.closedReason = client.getClosedReason();
        for (const detach of this.detachActive) detach();
        for (const session of [...this.sessions]) session.close();
        this.sessions.clear();
        if (client === this.primary) this.legacy.close("local-carrier-ended");
        else this.primary.close("local-carrier-ended");
        for (const listener of this.closedListeners) listener();
        this.closedListeners.clear();
      }),
      client.subscribeMethodSupport(() => {
        for (const listener of this.supportListeners) listener();
      }),
      client.subscribeAvailabilityRecovered((kind) => {
        for (const listener of this.recoveryListeners) listener(kind);
      }),
    ];
  }

  switchToLegacy(): void {
    if (this.closed || this.active === this.legacy) return;
    for (const detach of this.detachActive) detach();
    this.active = this.legacy;
    this.attachClient(this.legacy);
    for (const session of [...this.sessions]) session.switchToLegacy();
    this.primary.close("local-mux-fallback");
    for (const listener of this.supportListeners) listener();
  }

  private subscribeUsing(
    open: (client: IHostStreamClient<Registry>) => IStreamSession,
  ): IStreamSession {
    const session = new FallbackStreamSession(
      open(this.active),
      () => open(this.legacy),
      (ended) => this.sessions.delete(ended),
    );
    if (!this.closed && !session.isClosed()) this.sessions.add(session);
    return session;
  }

  subscribe<Method extends keyof Registry & string>(
    method: Method,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing((client) => client.subscribe(method, params));
  }

  subscribeAtVersion<Method extends keyof Registry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing((client) => {
      if (client.subscribeAtVersion === undefined)
        throw new Error("stream client cannot pin a schema version");
      return client.subscribeAtVersion(method, schemaVersion, params);
    });
  }

  subscribeWithParamsProvider<Method extends keyof Registry & string>(
    method: Method,
    provider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing((client) =>
      client.subscribeWithParamsProvider(method, provider),
    );
  }

  subscribeWithParamsProviderAtVersion<Method extends keyof Registry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    provider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing((client) => {
      if (client.subscribeWithParamsProviderAtVersion === undefined)
        throw new Error("stream client cannot pin a schema version");
      return client.subscribeWithParamsProviderAtVersion(
        method,
        schemaVersion,
        provider,
      );
    });
  }

  close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    for (const detach of this.detachActive) detach();
    // A cache view releases its carrier reference but does not own the
    // logical streams it opened. Close this client's streams before release.
    for (const session of [...this.sessions]) session.close();
    this.sessions.clear();
    this.primary.close(reason);
    this.legacy.close(reason);
    for (const listener of this.closedListeners) listener();
    this.closedListeners.clear();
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
    this.active.notifyBearerRotated();
  }

  notifyCloudVerdictChanged(): void {
    this.active.notifyCloudVerdictChanged();
  }

  reconnectAll(reason: string, options: ReconnectAllOptions): void {
    this.active.reconnectAll(reason, options);
  }

  noteHostMayHaveRestarted(reason: string): void {
    this.active.noteHostMayHaveRestarted?.(reason);
  }

  isReady(): boolean {
    return this.active.isReady();
  }

  isSilentFor(ms: number): boolean {
    return this.active.isSilentFor?.(ms) ?? false;
  }

  getMethodSupport<Method extends keyof Registry & string>(
    method: Method,
  ): StreamMethodSupport {
    return this.active.getMethodSupport(method);
  }

  subscribeMethodSupport(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => this.supportListeners.delete(listener);
  }

  getMethodUpgradeGuidance<Method extends keyof Registry & string>(
    method: Method,
  ): IncompatibilityUpgradeGuidance | null {
    return this.active.getMethodUpgradeGuidance?.(method) ?? null;
  }

  getMethodSchemaVersion<Method extends keyof Registry & string>(
    method: Method,
  ): SchemaVersion | null {
    return this.active.getMethodSchemaVersion(method);
  }

  subscribeAvailabilityRecovered(
    listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    this.recoveryListeners.add(listener);
    return () => this.recoveryListeners.delete(listener);
  }
}

interface LocalFallbackGroup {
  legacyRequired: boolean;
  references: number;
  readonly listeners: Set<() => void>;
}

const localFallbackGroups = new Map<string, LocalFallbackGroup>();

/** One client's hold on the fallback decision for a shared carrier identity. */
export interface LocalFallbackLease {
  readonly legacyRequired: () => boolean;
  readonly onLegacyRequired: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly release: () => void;
}

/**
 * Every consumer of one cached carrier must see the same switch verdict.
 * The key comes from the session cache and includes its auth-recovery policy.
 */
export function retainLocalFallback(key: string): LocalFallbackLease {
  let group = localFallbackGroups.get(key);
  if (group === undefined) {
    group = { legacyRequired: false, references: 0, listeners: new Set() };
    localFallbackGroups.set(key, group);
  }
  const held = group;
  held.references += 1;
  let released = false;
  const ownListeners = new Set<() => void>();
  return {
    legacyRequired: () => held.legacyRequired,
    onLegacyRequired: () => {
      if (held.legacyRequired) return;
      held.legacyRequired = true;
      for (const listener of [...held.listeners]) {
        try {
          listener();
        } catch {
          // One consumer cannot prevent its siblings from leaving this carrier.
        }
      }
    },
    subscribe: (listener) => {
      if (released) return () => undefined;
      ownListeners.add(listener);
      held.listeners.add(listener);
      if (held.legacyRequired) listener();
      return () => {
        ownListeners.delete(listener);
        held.listeners.delete(listener);
      };
    },
    release: () => {
      if (released) return;
      released = true;
      for (const listener of ownListeners) held.listeners.delete(listener);
      ownListeners.clear();
      held.references -= 1;
      if (held.references === 0 && localFallbackGroups.get(key) === held)
        localFallbackGroups.delete(key);
    },
  };
}

/** Acquires a local stream carrier and preserves the legacy fallback per owner. */
export function acquireLocalStreamClient<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
>(
  identity: RemoteSessionIdentity,
  policy: RemoteSessionAcquirePolicy,
  legacy: IHostStreamClient<StreamRegistry>,
  start: boolean,
  create: (
    onLegacyRequired: () => void,
    hasObserver: () => boolean,
    identityCurrent: () => boolean,
    mayFinishLocalWork: () => boolean,
  ) => IRemoteSession<RpcRegistry, StreamRegistry>,
): IHostStreamClient<StreamRegistry> & {
  readonly isIdentityCurrent?: () => boolean;
} {
  if (identity.openAuth !== "local-host")
    throw new Error("local stream carrier needs a local identity");
  const latch = retainLocalFallback(remoteSessionCacheKey(identity));
  if (latch.legacyRequired()) {
    legacy.onClosed(latch.release);
    if (legacy.isClosed()) latch.release();
    return legacy;
  }
  let session;
  try {
    session = acquireRemoteSession(
      identity,
      policy,
      // The local carrier dials interactive and outside dial demand.
      (hasObserver, current, _dialDemand, mayFinishLocalWork) =>
        create(
          latch.onLegacyRequired,
          hasObserver,
          current,
          mayFinishLocalWork,
        ),
    );
  } catch (error) {
    latch.release();
    throw error;
  }
  if (latch.legacyRequired()) {
    session.close();
    legacy.onClosed(latch.release);
    if (legacy.isClosed()) latch.release();
    return legacy;
  }
  const primary = new RemoteStreamClient(session);
  const client = new LocalFallbackStreamClient(
    primary,
    legacy,
    session.isIdentityCurrent,
  );
  const detach = latch.subscribe(() => client.switchToLegacy());
  client.onClosed(() => {
    detach();
    latch.release();
  });
  if (client.isClosed()) {
    detach();
    latch.release();
  } else if (start) {
    session.start();
  }
  return client;
}

type DiscoveryVerdict = "unknown" | "legacy" | "mux";

interface DiscoverySlot {
  readonly version: string | null;
  verdict: DiscoveryVerdict;
  discoverer: object | null;
  socketStarted: boolean;
  readonly waiters: Set<(verdict: "legacy" | "mux") => void>;
}

// The local host observer replaces this object on a process change. A WeakMap
// retains its answer across owners without retaining a departed host process.
// Reassigned, not mutated in place, by `forgetLocalDiscovery` - see there for
// why a process restart alone does not already clear it.
let localDiscoveryByInstance = new WeakMap<HostInstance, DiscoverySlot>();
// Only unresolved slots with live subscribers need an enumerable reference.
const slotsWithWaiters = new Set<DiscoverySlot>();

/**
 * Drops every discovery slot this process has learned. `HostInstance`
 * objects are NOT replaced by a sign-out/sign-in of the same user on a host
 * process that never restarted (`ReleasedHostMemory.forgetAll` resets only
 * the per-person marks, not the per-host-id instance map), so without this a
 * discovery still in flight under the outgoing account - its waiters, its
 * ticket, its socket - would be adopted by the next account's first
 * subscription on the same host id. Called at the same auth boundary as
 * `forgetAll`, AND at every retired-context sweep edge
 * (`createSessionRetirementSweep`'s `retire`) - the latter is the only one
 * that fires for a same-user context replacement, which carries no identity
 * transition for `forgetAll` to ride.
 */
export function forgetLocalDiscovery(): void {
  localDiscoveryByInstance = new WeakMap<HostInstance, DiscoverySlot>();
  for (const slot of [...slotsWithWaiters]) {
    slot.discoverer = null;
    releaseDiscoveryWaiters(slot, "legacy");
  }
}

function releaseDiscoveryWaiters(
  slot: DiscoverySlot,
  verdict: "legacy" | "mux",
): void {
  slotsWithWaiters.delete(slot);
  const waiters = [...slot.waiters];
  slot.waiters.clear();
  for (const waiter of waiters) {
    try {
      waiter(verdict);
    } catch {
      // One owner's failed open must not strand the other waiting streams.
    }
  }
}

function localDiscoverySlot(
  instance: HostInstance,
  version: string | null,
): DiscoverySlot {
  const previous = localDiscoveryByInstance.get(instance);
  if (previous !== undefined && previous.version === version) return previous;
  if (previous !== undefined) {
    previous.discoverer = null;
    releaseDiscoveryWaiters(previous, "legacy");
  }
  const slot: DiscoverySlot = {
    version,
    verdict: "unknown",
    discoverer: null,
    socketStarted: false,
    waiters: new Set(),
  };
  localDiscoveryByInstance.set(instance, slot);
  return slot;
}

interface LocalSubscription<Registry extends VersionedStreamRpcRegistry> {
  readonly open: (client: IHostStreamClient<Registry>) => IStreamSession;
  readonly discover: (observer: StreamDiscoveryObserver) => IStreamSession;
}

interface LocalMuxLease<Registry extends VersionedStreamRpcRegistry> {
  readonly client: IHostStreamClient<Registry>;
  readonly isCurrent: () => boolean;
}

/** Keeps the first local stream legacy while its ACK discovers mux support. */
export class LocalDiscoveryStreamClient<
  Registry extends VersionedStreamRpcRegistry,
> implements IHostStreamClient<Registry> {
  readonly instanceId: string;
  private readonly legacy: WsStreamClient<Registry>;
  private readonly replaySafe: boolean;
  private readonly createMux: () => LocalMuxLease<Registry>;
  private readonly subscribeInstanceChange: (
    listener: () => void,
  ) => () => void;
  private stopObserving: (() => void) | null = null;
  private readonly currentInstance: () => HostInstance;
  private readonly isCurrentInstance: (instance: HostInstance) => boolean;
  private readonly currentVersion: () => string | null;
  private readonly sessions = new Set<FallbackStreamSession>();
  /** Which of `sessions` is routed to which lane right now, for `isReady`:
   * a session present in neither is still parked on a discovery verdict. */
  private readonly legacySessions = new Set<FallbackStreamSession>();
  // Preserve the original version and live params provider across a move.
  private readonly muxSessions = new Map<
    FallbackStreamSession,
    LocalSubscription<Registry>
  >();
  private readonly waiting = new Map<
    FallbackStreamSession,
    {
      readonly instance: HostInstance;
      readonly request: LocalSubscription<Registry>;
      readonly cancel: () => void;
    }
  >();
  private readonly closedListeners = new Set<() => void>();
  private readonly supportListeners = new Set<() => void>();
  private readonly recoveryListeners = new Set<
    (kind: AvailabilityRecoveryKind) => void
  >();
  private readonly detach: Array<() => void> = [];
  /** Unsubscribes the current {@link mux}'s listeners; replaced, not
   * accumulated, since a new mux client replaces rather than joins the old
   * one. */
  private detachMux: (() => void) | null = null;
  private lease: LocalMuxLease<Registry> | null = null;

  private get mux(): IHostStreamClient<Registry> | null {
    return this.lease?.client ?? null;
  }

  // A sent one-shot belongs to its original carrier until the operation ends.
  private readonly retiringMux = new Map<
    IHostStreamClient<Registry>,
    Set<FallbackStreamSession>
  >();
  private closed = false;
  private closedReason: string | null = null;

  constructor(options: {
    readonly legacy: WsStreamClient<Registry>;
    readonly replaySafe: boolean;
    readonly createMux: () => LocalMuxLease<Registry>;
    readonly subscribeInstanceChange: (listener: () => void) => () => void;
    readonly currentInstance: () => HostInstance;
    readonly isCurrentInstance: (instance: HostInstance) => boolean;
    readonly currentVersion: () => string | null;
  }) {
    this.legacy = options.legacy;
    this.replaySafe = options.replaySafe;
    this.createMux = options.createMux;
    this.subscribeInstanceChange = options.subscribeInstanceChange;
    this.currentInstance = options.currentInstance;
    this.isCurrentInstance = options.isCurrentInstance;
    this.currentVersion = options.currentVersion;
    this.instanceId = this.legacy.instanceId;
    this.watchClient(this.legacy, false);
  }

  private watchClient(
    client: IHostStreamClient<Registry>,
    isMux: boolean,
  ): void {
    const detachBoth = (): void => {
      unsubscribeSupport();
      unsubscribeRecovery();
    };
    const unsubscribeSupport = client.subscribeMethodSupport(() => {
      for (const listener of this.supportListeners) listener();
    });
    const unsubscribeRecovery = client.subscribeAvailabilityRecovered(
      (kind) => {
        for (const listener of this.recoveryListeners) listener(kind);
      },
    );
    if (isMux) {
      this.detachMux?.();
      this.detachMux = detachBoth;
    } else {
      this.detach.push(detachBoth);
    }
  }

  private refreshGeneration(): void {
    if (this.closed) return;
    const previous = this.lease;
    if (
      previous !== null &&
      (previous.client.isClosed() || !previous.isCurrent())
    ) {
      this.lease = null;
      this.detachMux?.();
      this.detachMux = null;
      const moving = [...this.muxSessions];
      this.muxSessions.clear();
      // Register all outstanding one-shots before any reconnect callback can
      // close a sibling and release its last reference to the old carrier.
      const left = new Set<FallbackStreamSession>();
      if (!this.replaySafe)
        for (const [wrapped] of moving)
          if (wrapped.hasSentOpenRequest()) left.add(wrapped);
      const retiring = left.size > 0;
      if (retiring) this.retiringMux.set(previous.client, left);
      for (const [wrapped, request] of moving) {
        if (left.has(wrapped)) continue;
        try {
          if (wrapped.prepareToMove()) this.route(wrapped, request);
        } catch {
          wrapped.close();
        }
      }
      if (!retiring) previous.client.close("local-mux-superseded");
      // muxClient announces a new lease. A pending or legacy replacement
      // has no mux lease, but also invalidates the previous verdict.
      if (this.lease === null)
        for (const listener of this.supportListeners) listener();
    }
    // An old discovery socket might never answer after a restart.
    for (const [wrapped, waiting] of [...this.waiting]) {
      if (this.isCurrentInstance(waiting.instance)) continue;
      waiting.cancel();
      try {
        this.route(wrapped, waiting.request);
      } catch {
        wrapped.close();
      }
    }
  }

  private muxClient(): IHostStreamClient<Registry> {
    this.refreshGeneration();
    if (this.closed) return this.legacy;
    if (this.lease !== null) return this.lease.client;
    try {
      this.lease = this.createMux();
    } catch (error) {
      if (error instanceof UnusableRemoteIdentityError) return this.legacy;
      throw error;
    }
    const client = this.lease.client;
    this.watchClient(client, true);
    for (const listener of this.supportListeners) listener();
    return client;
  }

  private releaseFromRetiringMux(ended: FallbackStreamSession): void {
    for (const [client, left] of this.retiringMux) {
      if (!left.delete(ended)) continue;
      if (left.size === 0) {
        this.retiringMux.delete(client);
        client.close("local-mux-superseded-drained");
      }
      return;
    }
  }

  private subscribeUsing<Method extends keyof Registry & string>(
    method: Method,
    provider: StreamParamsProvider<Registry, Method>,
    requiredVersion: SchemaVersion | null,
    open: (client: IHostStreamClient<Registry>) => IStreamSession,
  ): IStreamSession {
    const wrapped = new FallbackStreamSession(
      null,
      () => open(this.legacy),
      (ended) => {
        this.waiting.get(ended)?.cancel();
        this.sessions.delete(ended);
        if (this.sessions.size === 0) {
          this.stopObserving?.();
          this.stopObserving = null;
        }
        this.legacySessions.delete(ended);
        this.muxSessions.delete(ended);
        this.releaseFromRetiringMux(ended);
      },
    );
    if (this.closed) {
      wrapped.close();
      return wrapped;
    }
    this.sessions.add(wrapped);
    try {
      if (this.stopObserving === null) {
        this.stopObserving = this.subscribeInstanceChange(() =>
          this.refreshGeneration(),
        );
        // A retained owner misses PID changes while idle. Reconcile before
        // discovery or a known legacy verdict can bypass muxClient entirely.
        this.refreshGeneration();
      }
      this.route(wrapped, {
        open,
        discover: (observer) =>
          this.legacy.subscribeForCapabilityDiscovery(
            method,
            provider,
            requiredVersion,
            observer,
          ),
      });
    } catch (error) {
      wrapped.close();
      throw error;
    }
    return wrapped;
  }

  private route(
    wrapped: FallbackStreamSession,
    request: LocalSubscription<Registry>,
  ): void {
    if (wrapped.isClosed()) return;
    const instance = this.currentInstance();
    const slot = localDiscoverySlot(instance, this.currentVersion());
    const start = (verdict: "legacy" | "mux"): void => {
      if (wrapped.isClosed()) return;
      // Lane bookkeeping follows the client `open` actually receives, not
      // the requested verdict: `muxClient()` can itself fail closed to
      // `this.legacy` (a user-mismatched acquire), and a session tracked
      // under the wrong lane would corrupt `isReady`'s per-lane readiness.
      const client = verdict === "mux" ? this.muxClient() : this.legacy;
      if (wrapped.isClosed()) return;
      if (client === this.legacy) this.legacySessions.add(wrapped);
      else this.muxSessions.set(wrapped, request);
      wrapped.start(request.open(client));
    };
    if (slot.verdict !== "unknown") {
      start(slot.verdict);
      return;
    }
    if (slot.discoverer !== null) {
      if (!slot.socketStarted) {
        start("legacy");
        return;
      }
      const waiting = (verdict: "legacy" | "mux"): void => {
        this.waiting.delete(wrapped);
        try {
          start(verdict);
        } catch {
          wrapped.close();
        }
      };
      slot.waiters.add(waiting);
      slotsWithWaiters.add(slot);
      this.waiting.set(wrapped, {
        instance,
        request,
        cancel: () => {
          this.waiting.delete(wrapped);
          slot.waiters.delete(waiting);
          if (slot.waiters.size === 0) slotsWithWaiters.delete(slot);
        },
      });
      return;
    }

    const ticket = {};
    slot.discoverer = ticket;
    const current = (): boolean =>
      slot.discoverer === ticket &&
      localDiscoveryByInstance.get(instance) === slot &&
      this.isCurrentInstance(instance) &&
      this.currentVersion() === slot.version;
    // Whether this slot - the instance+version pairing, not this ticket's own
    // bookkeeping - is still the live one. An ACK answers for the SLOT: the
    // admission gate's own early `end()` (below, via `socketStarted`) can have
    // already cleared `slot.discoverer` while this ticket's dial was still
    // only queued, and a late ACK arriving after that is still the first real
    // answer this instance+version has ever gotten. Discarding it on
    // `slot.discoverer` alone - as `current()` does - would make every future
    // stream on this slot rediscover from scratch, and a window that keeps
    // losing that race never reaches mux.
    const slotCurrent = (): boolean =>
      localDiscoveryByInstance.get(instance) === slot &&
      this.isCurrentInstance(instance) &&
      this.currentVersion() === slot.version;
    const end = (): void => {
      if (slot.discoverer !== ticket) return;
      slot.discoverer = null;
      slot.socketStarted = false;
      releaseDiscoveryWaiters(slot, "legacy");
    };
    const observer: StreamDiscoveryObserver = {
      socketStarted: (hasDialStarted) => {
        if (!current()) return;
        slot.socketStarted = true;
        // The gate runs its admission pump before this microtask. If it could
        // not grant this dial, do not park sibling streams in its unbounded
        // queue; their own legacy dials can enter the gate independently.
        // `end()` re-checks `slot.discoverer === ticket` itself, so this must
        // not also require `current()`: a version change before the gate's
        // pump is exactly when this stale slot's waiters most need releasing.
        queueMicrotask(() => {
          if (!hasDialStarted()) end();
        });
      },
      acknowledged: (capabilities) => {
        if (!slotCurrent()) {
          end();
          return;
        }
        // Latches for every future `subscribeUsing` on this slot, whichever
        // verdict this is: a negative one ends rediscovery exactly as a
        // positive one does, and both must survive `end()` having already
        // released this ticket's own waiters.
        const verdict = capabilities.includes(STREAM_CAPABILITY_MUX_V1)
          ? "mux"
          : "legacy";
        slot.verdict = verdict;
        slot.discoverer = null;
        slot.socketStarted = false;
        // Let the legacy ACK handler send this stream's own SUBSCRIBE first.
        queueMicrotask(() =>
          releaseDiscoveryWaiters(slot, slotCurrent() ? verdict : "legacy"),
        );
      },
      socketEnded: end,
    };
    try {
      // The discovery dial itself is a legacy-lane socket.
      this.legacySessions.add(wrapped);
      wrapped.start(request.discover(observer));
    } catch (error) {
      end();
      throw error;
    }
    // Token preparation can park before a socket exists. It must not park
    // unrelated streams behind a discovery that has not begun dialing.
    if (slot.discoverer === ticket && !slot.socketStarted) end();
  }

  subscribe<Method extends keyof Registry & string>(
    method: Method,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing(
      method,
      () => params,
      null,
      (client) => client.subscribe(method, params),
    );
  }

  subscribeAtVersion<Method extends keyof Registry & string>(
    method: Method,
    version: SchemaVersion,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing(
      method,
      () => params,
      version,
      (client) => {
        if (client.subscribeAtVersion === undefined)
          throw new Error("stream client cannot pin a schema version");
        return client.subscribeAtVersion(method, version, params);
      },
    );
  }

  subscribeWithParamsProvider<Method extends keyof Registry & string>(
    method: Method,
    provider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing(method, provider, null, (client) =>
      client.subscribeWithParamsProvider(method, provider),
    );
  }

  subscribeWithParamsProviderAtVersion<Method extends keyof Registry & string>(
    method: Method,
    version: SchemaVersion,
    provider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.subscribeUsing(method, provider, version, (client) => {
      if (client.subscribeWithParamsProviderAtVersion === undefined)
        throw new Error("stream client cannot pin a schema version");
      return client.subscribeWithParamsProviderAtVersion(
        method,
        version,
        provider,
      );
    });
  }

  close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    for (const session of [...this.sessions]) session.close();
    this.sessions.clear();
    for (const detach of this.detach) detach();
    this.detachMux?.();
    this.legacy.close(reason);
    this.mux?.close(reason);
    for (const client of this.retiringMux.keys()) client.close(reason);
    this.retiringMux.clear();
    for (const listener of this.closedListeners) listener();
    this.closedListeners.clear();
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
    this.legacy.notifyBearerRotated();
    this.mux?.notifyBearerRotated();
  }
  notifyCloudVerdictChanged(): void {
    this.legacy.notifyCloudVerdictChanged();
    this.mux?.notifyCloudVerdictChanged();
    for (const client of this.retiringMux.keys())
      client.notifyCloudVerdictChanged();
  }
  reconnectAll(reason: string, options: ReconnectAllOptions): void {
    if (this.closed) return;
    if (this.replaySafe) this.legacy.reconnectAll(reason, options);
    const previous = this.mux;
    // No speculative acquire before discovery. Reopening on a replacement
    // already dials it or joins a live sibling's carrier. Forcing it again
    // would disconnect that sibling.
    this.refreshGeneration();
    if (previous !== null && previous === this.mux && this.replaySafe)
      previous.reconnectAll(reason, options);
  }
  noteHostMayHaveRestarted(reason: string): void {
    this.legacy.noteHostMayHaveRestarted?.(reason);
    this.refreshGeneration();
    this.mux?.noteHostMayHaveRestarted?.(reason);
  }
  isReady(): boolean {
    // Vacuous for a client nothing has subscribed through yet.
    if (this.sessions.size === 0) return true;
    // A subscription still parked on a discovery verdict (in neither lane
    // set) has no transport of its own yet, so its presence alone means this
    // client is not ready to serve it.
    let routed = this.legacySessions.size + this.muxSessions.size;
    for (const [client, left] of this.retiringMux) {
      if (!client.isReady()) return false;
      routed += left.size;
    }
    if (routed < this.sessions.size) return false;
    // Every lane an occupying subscription actually sits on must itself be
    // ready - an `||` here would let one healthy lane mask the other's loss
    // for whichever subscriptions never moved off it.
    if (this.legacySessions.size > 0 && !this.legacy.isReady()) return false;
    if (this.muxSessions.size > 0 && !(this.mux?.isReady() ?? false))
      return false;
    return true;
  }
  // `legacy` is concretely `WsStreamClient`, which deliberately never answers
  // silence or upgrade guidance (see `IHostStreamClient.isSilentFor`); only
  // `mux` can.
  isSilentFor(ms: number): boolean {
    return this.mux?.isSilentFor?.(ms) ?? false;
  }
  getMethodSupport<Method extends keyof Registry & string>(
    method: Method,
  ): StreamMethodSupport {
    return (this.mux ?? this.legacy).getMethodSupport(method);
  }
  getMethodUpgradeGuidance<Method extends keyof Registry & string>(
    method: Method,
  ): IncompatibilityUpgradeGuidance | null {
    return this.mux?.getMethodUpgradeGuidance?.(method) ?? null;
  }
  getMethodSchemaVersion<Method extends keyof Registry & string>(
    method: Method,
  ): SchemaVersion | null {
    return (this.mux ?? this.legacy).getMethodSchemaVersion(method);
  }
  subscribeMethodSupport(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => this.supportListeners.delete(listener);
  }
  subscribeAvailabilityRecovered(
    listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    this.recoveryListeners.add(listener);
    return () => this.recoveryListeners.delete(listener);
  }
}
