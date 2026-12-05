import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "../host-stream-client";
import type { IStreamSession, StatusChangeHandler } from "../i-stream-session";
import type { StreamParamsProvider } from "../i-stream-client";
import type { ParamsOf, StreamMethodSupport } from "../ws-stream-client";
import type { IRemoteSession } from "./remote-session";
import type { AvailabilityRecoveryKind } from "../availability-recovery-kind";
import type { NoiseSuite } from "@traycer/protocol/crypto/noise";

function connectionFailureSession(session: IStreamSession): IStreamSession {
  return new Proxy(session, {
    get(target, property) {
      if (property === "onStatusChange") {
        return (handler: StatusChangeHandler): void => {
          target.onStatusChange((status, reason, retryCause, continuity) => {
            if (
              reason?.kind === "fatalError" &&
              reason.details.code === "HOST_HAS_PQ_KEY"
            ) {
              handler(
                status,
                {
                  kind: "fatalError",
                  details: {
                    code: "RPC_ERROR",
                    reason: "Remote session is closed",
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                  },
                  signInVerdict: null,
                },
                retryCause,
                continuity,
              );
              return;
            }
            handler(status, reason, retryCause, continuity);
          });
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Monotonic source for `RemoteStreamClient.instanceId` (log correlation). */
let nextRemoteStreamClientId = 0;

/**
 * `IHostStreamClient` over the persistent remote session — the streaming
 * sibling of `WsStreamClient`. Because the typed wrappers depend only on
 * `IStreamClient` (transport-seam spike extraction), this is a drop-in for the
 * local client: `TerminalStreamClient`, `ChatStreamClient`, … run unchanged
 * over the mux. The lifecycle superset (`close`/`isClosed`/
 * `notifyBearerRotated`/`reconnectAll`) is what lets the app-wide/durable
 * stream provider tree select this transport by `kind` with no wrapper change
 * (T14).
 */
export class RemoteStreamClient<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> implements IHostStreamClient<StreamRegistry> {
  private readonly session: IRemoteSession<RpcRegistry, StreamRegistry>;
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
    return connectionFailureSession(
      this.session.subscribeAtVersion(method, schemaVersion, params),
    );
  }

  subscribeWithParamsProvider<Method extends keyof StreamRegistry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    return connectionFailureSession(
      this.session.subscribeWithParamsProvider(method, paramsProvider),
    );
  }

  subscribeWithParamsProviderAtVersion<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    return connectionFailureSession(
      this.session.subscribeWithParamsProviderAtVersion(
        method,
        schemaVersion,
        paramsProvider,
      ),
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
   * There is no endpoint to re-resolve - a remote session's attach address is
   * the relay's fixed WS URL, never a per-host one that moves on respawn - but
   * `probeFirst` still names two genuinely different demands. Probe-first
   * forwards to the session's own wake: poke the socket, re-dial only on a
   * failed verdict, pull a stale backoff wait forward. Forced
   * (`probeFirst: false`) is a caller declaring the current socket not worth
   * probing - a person tapping Retry now, an endpoint-change sweep - and it
   * drops the socket and re-dials with no backoff delay. It used to be
   * flattened into `wake`, which made Retry-now a spectator to the very 10s
   * probe window the person was trying to cut short.
   *
   * Scope is the whole point, and it is why this is NOT the cache-wide sweep.
   * The caller here is asking about a connection it can name - a user tapping
   * Retry on a banner that told them about ONE session - and a verdict and its
   * remedy must share scope. A button that reports session A and then dials A,
   * B and C is lying about at least two of them. Runtime resume is a different
   * question with a different answer (`wakeHeldRemoteSessions`): there the
   * evidence is about the whole process, so the whole cache is in scope.
   *
   * Production builds this over an ACQUIRED view, so a client whose consumer
   * has released inherits that view's ownership guard and this becomes a no-op
   * rather than hurrying a session nobody holds.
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
   * Whether the session backing THIS client is carrying traffic right now
   * (see {@link IRemoteSession.isReady}) - full attach through the host's own
   * `openAck`, with the host still attached at the relay. What any one stream
   * has delivered stays that stream's own status: a subscription with nothing
   * to say is not an unready connection.
   *
   * Exact by construction: one client, one shared session, no lookup by host.
   * A ready one-shot session or a lingering keep-warm one for the same host
   * cannot answer here, which is the whole reason a surface speaking for one
   * connection must ask its client rather than scan the cache.
   */
  isReady(): boolean {
    return this.session.isReady();
  }

  /**
   * The session's own silence verdict (see {@link IRemoteSession.isSilentFor}),
   * forwarded unchanged - including its `isReady()` term, so a client whose
   * host is merely DETACHED at the relay answers false and a person's Retry
   * stays a re-subscribe.
   *
   * Production builds this over an ACQUIRED view, so a client whose consumer
   * has released inherits that view's ownership guard and answers false too.
   */
  isSilentFor(ms: number): boolean {
    return this.session.isSilentFor(ms);
  }

  /**
   * Bridges the session's ready-boundary transition (full attach through the
   * host's `openAck`; see `RemoteSession.subscribeAvailabilityRecovered`) to
   * availability-recovered listeners - the same "endpoint recovered" evidence
   * `WsStreamClient`
   * surfaces when a session re-opens after a drop, PLUS the clean first open
   * (a remote session's first dial races the queries that created it; see
   * the session contract for why). This is what un-strands errored
   * host-scoped queries for a tab bound to a NON-active remote host, whose
   * only recovery evidence is its own transport (the registry-liveness +
   * relay-resume path only covers the active host).
   *
   * Every emission is reported as a `"reconnect"`. The session has one
   * recovery edge, its ready boundary, and each one follows a new attach:
   * the host may have restarted since the last one, so no read that settled
   * before it can be vouched for. The session contract in `protocol/` stays
   * kind-free, because with one edge a kind there would always read the
   * same.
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

  getMethodSchemaVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): SchemaVersion | null {
    return this.session.getMethodSchemaVersion(method);
  }
}
