import type {
  IncompatibilityUpgradeGuidance,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "../host-stream-client";
import type { IStreamSession } from "../i-stream-session";
import type { StreamParamsProvider } from "../i-stream-client";
import type { ParamsOf, StreamMethodSupport } from "../ws-stream-client";
import type { IRemoteSession } from "./remote-session";
import type { NoiseSuite } from "@traycer/protocol/crypto/noise";
import type { AvailabilityRecoveryKind } from "../availability-recovery-kind";

/** Monotonic source for `RemoteStreamClient.instanceId` (log correlation). */
let nextRemoteStreamClientId = 0;

/**
 * Providers select the transport by host kind. The mux implements
 * `IHostStreamClient`, so wrappers can use it through that interface or
 * the narrower `IStreamClient`.
 */
export class RemoteStreamClient<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> implements IHostStreamClient<StreamRegistry> {
  private readonly session: IRemoteSession<RpcRegistry, StreamRegistry>;
  readonly sharesRemoteConnection = true;
  readonly instanceId = `remote-stream-client-${nextRemoteStreamClientId++}`;

  constructor(session: IRemoteSession<RpcRegistry, StreamRegistry>) {
    this.session = session;
  }

  noiseSuite(): NoiseSuite | null {
    return this.session.noiseSuite();
  }

  getReadyPoolStreamHandshake(): ReadonlyMap<string, SchemaVersion> | null {
    return this.session.getReadyPoolStreamHandshake?.() ?? null;
  }

  subscribe<Method extends keyof StreamRegistry & string>(
    method: Method,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProvider(method, () => params);
  }

  subscribeAtVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession {
    return this.session.subscribeAtVersion(method, schemaVersion, params);
  }

  subscribeWithParamsProvider<Method extends keyof StreamRegistry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    return this.session.subscribeWithParamsProvider(method, paramsProvider);
  }

  subscribeWithParamsProviderAtVersion<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    return this.session.subscribeWithParamsProviderAtVersion(
      method,
      schemaVersion,
      paramsProvider,
    );
  }

  /** Pushes a rotated bearer in place (no reconnect) if the host supports it. */
  notifyBearerRotated(): void {
    this.session.notifyBearerRotated();
  }

  /** Pushes the current cloud verdict in place if the host supports it. */
  notifyCloudVerdictChanged(): void {
    this.session.notifyCloudVerdictChanged();
  }

  isClosed(): boolean {
    return this.session.isClosed();
  }

  /** Always `null`: the mux session exposes no closed-reason to report. */
  getClosedReason(): string | null {
    return null;
  }

  /**
   * The session's terminal fatal code (e.g. `SANDBOX_FROZEN`), or `null`
   * while it has none. Its own accessor, apart from `getClosedReason`, which
   * stays `null`: the code is what lets a stream owner tell a refusal no
   * rebuild can change from a close worth rebuilding after.
   */
  getTerminalFatalCode(): string | null {
    return this.session.terminalFatal()?.code ?? null;
  }

  /**
   * Fires when the shared session reaches terminal close - a session-level
   * fatal (e.g. `INCOMPATIBLE`, or a bounded/rejected `UNAUTHORIZED`
   * recovery), or the keep-warm linger expiring after the last consumer's
   * release closing it for real. This is
   * what lets the owner-side liveness guard rebuild the transport instead of
   * serving a permanently-dead client (`start()` no-ops once the session is
   * closed). NOT retro-fired for an already-closed session - callers pair
   * this with `isClosed()`, exactly as with `WsStreamClient.onClosed`.
   */
  onClosed(listener: () => void): () => void {
    return this.session.onClosed(listener);
  }

  close(_reason: string): void {
    this.session.close();
  }

  /**
   * Reconnects THIS client's session and no other (see
   * {@link IRemoteSession.wake} / {@link IRemoteSession.forceReconnect}).
   *
   * The relay URL survives host restarts. Wake probes a ready socket, keeps
   * it on success and can shorten pending backoff. A forced retry can drop
   * even a healthy socket and redial without backoff.
   * Retry targets the session that reported trouble. Process resume uses
   * `wakeHeldRemoteSessions` across the cache. Released views ignore both
   * wake and forceReconnect calls.
   */
  reconnectAll(reason: string, options: ReconnectAllOptions): void {
    if (options.probeFirst) {
      this.session.wake(reason, options.wakeProbe);
    } else {
      this.session.forceReconnect(reason);
    }
  }

  /**
   * See {@link IHostStreamClient.noteHostMayHaveRestarted}. The session keeps
   * its connection with no stream on it, so it learns what the host serves
   * again by itself.
   */
  noteHostMayHaveRestarted(reason: string): void {
    this.session.redialIfWaiting(reason);
  }

  /**
   * The host's `openAck` and attachment establish readiness. A brief detach
   * can stay masked during resume. Neither stream silence nor another
   * session for this host determines this session's readiness.
   */
  isReady(): boolean {
    return this.session.isReady();
  }

  /**
   * Only ready sessions can report silence. Detached hosts and released
   * views return false, so silence alone cannot force a redial for them.
   */
  isSilentFor(ms: number): boolean {
    return this.session.isSilentFor(ms);
  }

  /**
   * Report session recovery as `reconnect` so callers can invalidate old
   * reads. Queries can race the first open, a later attach may reach a
   * restarted host, and a socket surviving sleep can still need fresh reads.
   */
  subscribeAvailabilityRecovered(
    listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    return this.session.subscribeAvailabilityRecovered(() => {
      listener("reconnect");
    });
  }

  getMethodSupport<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): StreamMethodSupport {
    return this.session.getMethodSupport(method);
  }

  subscribeMethodSupport(listener: () => void): () => void {
    return this.session.subscribeMethodSupport(listener);
  }

  getMethodUpgradeGuidance<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): IncompatibilityUpgradeGuidance | null {
    return this.session.getMethodUpgradeGuidance?.(method) ?? null;
  }

  getMethodSchemaVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): SchemaVersion | null {
    return this.session.getMethodSchemaVersion(method);
  }
}
