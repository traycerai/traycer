import {
  admittedHostKeyIdentity,
  admittedHostKeySuite,
  acceptHostPqKeyForDial,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  markRequestNotSent,
  remoteTerminalRpcErrorCode,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import {
  heldHostTokenBearerFor,
  hostTokenBearerFor,
  trackHostTokenMints,
  type HostTokenAccess,
} from "@traycer-clients/shared/auth/host-token-lease";
import {
  appHostDoorObserver,
  noteHostTokenRefusal,
} from "@/lib/host/host-door-observer";
import { localDoorHostTokens } from "@/lib/host/local-door-host-tokens";
import {
  opensReleasedWay,
  signInForLocalRow,
  heldTokenRefused,
  processReleasedHosts,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { v4 as uuidv4 } from "uuid";
import type {
  BearerSourceProvider,
  OpenFrameBearerSource,
} from "@traycer-clients/shared/auth/bearer-source";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import {
  isPoolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  type HostRequestAuthority,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createPoolHostTransport,
  createRemoteHostTransport,
  type IRemoteSession,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  MESSENGER_DIAL_INTEREST,
  type RemoteDialInterest,
} from "@traycer-clients/shared/host-transport/remote/remote-dial-demand";
import type { RowConfirmationAttach } from "@traycer-clients/shared/host-transport/row-confirmation";
import { DEFAULT_DIAL_TIMEOUT_MS } from "@traycer-clients/shared/host-transport/transport-config";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import { createWhatwgWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-ws-factory";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { dialTraceFor } from "@/lib/host/dial-trace";
import { appServerClock } from "@/lib/clock/app-server-clock";
import { getGuiClientIdentity } from "@/lib/host/client-identity";
import {
  getWindowLineageId,
  nextPoolConnectionLineageId,
} from "@/lib/host/window-lineage";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  HOST_POST_OPEN_ATTESTATION_WINDOW_MS,
  WsRpcClient,
  type CredentialRenewalProbe,
  type RequestIdProvider,
  type WsRpcClientOptions,
} from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type {
  FatalErrorDetails,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  hostStreamRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";

const DEFAULT_HOST_RPC_FRAME_TIMEOUT_MS = 30_000;

/**
 * The app's {@link CredentialRenewal.probe}: a released floor method every
 * host answers, with no effect.
 */
export const HOST_STATUS_CREDENTIAL_RENEWAL_PROBE: CredentialRenewalProbe<
  HostRpcRegistry
> = (send) => send("host.status", {});

const TRANSPORT_KEY_SEPARATOR = "\u0000";

/**
 * How long a host's terminal-fatal verdict keeps the runtime messenger from
 * redialing it (see `RuntimeHostMessenger.terminalVerdictByHost`). Long enough
 * that the invalidation→refetch cycle the verdict itself triggers lands on the
 * verdict rejection (an error card) rather than a fresh dial - and that a
 * fatal that WILL repeat (incompatible protocol) cannot
 * drive a mint+dial loop at the query layer's pace - while short enough that
 * a host the user just updated connects on the next natural refetch.
 */
export const TERMINAL_VERDICT_TTL_MS = 30_000;

const browserWebSocketFactory = createWhatwgWebSocketFactory();
const browserStreamWebSocketFactory = createWhatwgStreamWebSocketFactory();

export interface BuiltHostMessenger<Registry extends VersionedRpcRegistry> {
  readonly messenger: IHostMessenger<Registry>;
  readonly remoteTransport: RemoteHostTransport<
    Registry,
    HostStreamRpcRegistry
  > | null;
}

export interface BuildRawHostMessengerForTargetParams<
  Registry extends VersionedRpcRegistry,
> {
  readonly target: HostDirectoryEntry;
  /** The return watch keeps ordinary ownership so a parked relay can hear host_attached. */
  readonly dialDemand?: RemoteDialInterest;
  /**
   * The in-memory directory's current row for a host, read on every remote
   * dial: `target` is this binding's snapshot, and the session it builds
   * redials on its own after the row has moved on.
   */
  readonly resolveTarget: (hostId: string) => HostDirectoryEntry | null;
  /**
   * Waited on before a remote attach whose open would carry the sign-in
   * (`confirmRowWhenHidden`): `resolveTarget`'s row is current only while the
   * window applies registry changes.
   */
  readonly confirmRowBeforeSignIn: (
    attach: RowConfirmationAttach,
  ) => Promise<unknown>;
  readonly registry: Registry;
  /**
   * Reads the bearer the CURRENT request is authorized under. The remote
   * transport outlives any single request (its Noise session is cached per
   * `(hostId, userId)`), so it must read the live lease rather than capture
   * one request's `authority.bearer` - that is what lets a rotated-in-place
   * bearer reach the next `open` frame without rebuilding the session.
   */
  readonly bearer: BearerSourceProvider;
  /**
   * Gates the remote session's attach-grant MINT only - see
   * `CreateRemoteTransportOptions.cloudAuthorized`. Taken as a parameter rather
   * than read off the auth store in here, because this function is also the
   * seam tests build through: an implicit ambient read would make the
   * permission untestable from the outside and invisible at the call site.
   * A pool session has no mint and only reports it on `open`. Local team
   * admission uses the app-wide cloud verdict and shared member minter.
   */
  readonly cloudAuthorized: () => boolean;
  /**
   * Auth recovery for an `UNAUTHORIZED` remote-session fatal (an expired
   * bearer at a wake-time re-attach; see `RemoteSessionOptions.auth`).
   * `null` keeps such a fatal terminal - acceptable only for short-lived
   * callers; the runtime messenger always passes the app revalidator.
   */
  readonly auth: StreamAuthRevalidator | null;
  readonly authnBaseUrl: string;
  readonly hostTokens: HostTokenSource;
  readonly requestId: RequestIdProvider;
  /** The signed-in user this messenger is built for (S1 cache key). */
  readonly userId: string;
}

export function buildRawHostMessengerForTarget<
  Registry extends VersionedRpcRegistry,
>(
  params: BuildRawHostMessengerForTargetParams<Registry>,
): BuiltHostMessenger<Registry> | null {
  if (hostDirectoryEntryNeedsUpdate(params.target, MINIMUM_HOST_VERSION))
    return null;
  if (isPoolHostDirectoryEntry(params.target)) {
    // The server pool: the same session as a host's, on a direct leg. What
    // `open` presents (the user bearer, `authz: null`)
    // is fixed by the entry's kind here, before any byte is exchanged.
    const poolTransport = createPoolHostTransport<
      Registry,
      HostStreamRpcRegistry
    >({
      entry: params.target,
      userId: params.userId,
      bearer: params.bearer,
      cloudAuthorized: params.cloudAuthorized,
      auth: params.auth,
      // Same value as every other consumer of this session, for the reason
      // the remote branch below gives.
      clock: appServerClock,
      rpcRegistry: params.registry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: browserStreamWebSocketFactory,
      requestId: params.requestId,
      clientIdentity: getGuiClientIdentity(),
      windowLineageId: nextPoolConnectionLineageId,
      proactiveWakeEligible: true,
      // Same as the stream builder: whichever builds the session sets it.
      readsTaskUnavailable: true,
      ...dialTraceFor(params.target.hostId, "pool"),
    });
    if (poolTransport === null) return null;
    return {
      messenger: poolTransport.messenger,
      remoteTransport: poolTransport,
    };
  }
  if (params.target.kind === "remote") {
    if (
      !isRemoteHostDirectoryEntry(params.target) ||
      params.target.websocketUrl === null
    ) {
      // A "remote" entry that isn't fully formed (missing publicKey/remoteStatus,
      // or no dialable websocketUrl) must never fall through to the local
      // WsRpcClient path below - that would skip the Noise transport entirely.
      return null;
    }

    const remoteTransport = createRemoteHostTransport<
      Registry,
      HostStreamRpcRegistry
    >({
      hostId: params.target.hostId,
      userId: params.userId,
      ...(params.dialDemand && { dialDemand: params.dialDemand }),
      relayAttachUrl: params.target.websocketUrl,
      authnBaseUrl: params.authnBaseUrl,
      hostPublicKey: params.target.publicKey,
      hostPqPublicKey: params.target.pqPublicKey,
      bearer: params.bearer,
      hostTokens: params.hostTokens,
      opensReleasedWay: () => {
        const row = params.resolveTarget(params.target.hostId);
        return row !== null && opensReleasedWay(row, params.userId);
      },
      confirmRowBeforeSignIn: params.confirmRowBeforeSignIn,
      door: appHostDoorObserver(params.target.hostId),
      // The same as `buildHostStreamClient`: the first builder of this
      // `(hostId, userId)` session sets these for every consumer.
      showsNobodySignedIn: true,
      showsLocalRecordStalled: true,
      takesOwnDeleteVerdict: true,
      readsProfileRefusalCodes: true,
      onState: noteHostTokenRefusal,
      cloudAuthorized: params.cloudAuthorized,
      auth: params.auth,
      // MUST match what `buildHostStreamClient` passes, and this is not a
      // stylistic point: `clock` is deliberately not part of the session cache
      // identity, so whichever consumer builds the `(hostId, userId)` session
      // FIRST is the one whose value every later consumer inherits. A `null`
      // here would silently disable the clock-skew park for a session a stream
      // consumer later joins.
      clock: appServerClock,
      rpcRegistry: params.registry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: browserStreamWebSocketFactory,
      requestId: params.requestId,
      evidence: transportEvidenceRelay,
      clientIdentity: getGuiClientIdentity(),
      windowLineageId: getWindowLineageId,
      // A messenger binding carries unary RPCs (and, if a stream client is
      // built over the same session, snapshot-shaped streams): nothing a
      // reconnect replay could double-execute. Messenger-only bindings are in
      // fact a case the process-wide sweep exists to reach.
      proactiveWakeEligible: true,
      ...dialTraceFor(params.target.hostId, "host-messenger"),
    });
    if (remoteTransport === null) return null;
    return {
      messenger: remoteTransport.messenger,
      remoteTransport,
    };
  }
  // An allowlist, not a fall-through: the per-request local socket presents
  // the user bearer to whatever endpoint the entry names, so only the kinds
  // that ARE a local socket reach it. A kind this code does not know builds
  // nothing.
  if (!servesOverLocalSocket(params.target)) {
    return null;
  }

  return {
    messenger: new WsRpcClient<Registry>({
      registry: params.registry,
      requestId: params.requestId,
      webSocketFactory: browserWebSocketFactory,
      dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
      frameTimeoutMs: DEFAULT_HOST_RPC_FRAME_TIMEOUT_MS,
      evidence: transportEvidenceRelay,
      // The GUI's response deadline matches the host's post-`openAck`
      // deadline, so which overdue timer runs first is up to scheduling (or a
      // sleep/resume - and a stalled host fires its timer late, well past
      // 30s). This window keeps the socket open long enough for the host's
      // no-dispatch attestation when the client's timer wins that race.
      hostAttestationWindowMs: HOST_POST_OPEN_ATTESTATION_WINDOW_MS,
      clientIdentity: getGuiClientIdentity(),
      doorFor: appHostDoorObserver,
      showsLocalRecordStalled: true,
      ...localDoorBearers(
        localDoorHostTokens(params.hostTokens),
        params.resolveTarget,
        params.auth,
        params.authnBaseUrl,
      ),
    }),
    remoteTransport: null,
  };
}

export interface RuntimeHostMessengerBinding<
  Registry extends VersionedRpcRegistry,
> {
  readonly messenger: IHostMessenger<Registry>;
  readonly reset: () => void;
  readonly dispose: () => void;
  /**
   * Called on every host list change. Drops a `SANDBOX_FROZEN` verdict once
   * the list shows that sandbox thawed or gone. Resumes cancelled reads when
   * a host's reported version reaches the minimum, including this computer.
   */
  readonly hostListChanged: () => void;
}

export interface BuildRuntimeHostMessengerParams<
  Registry extends VersionedRpcRegistry,
> {
  readonly registry: Registry;
  /**
   * Resolves the full directory entry for the host a `HostRequestAuthority`
   * names. The authority only carries `{ hostId, websocketUrl }`, but the
   * remote branch additionally needs `kind`/`publicKey` to decide that this is
   * a relay target at all and to run the Noise-NK handshake - so the entry is
   * looked up here rather than threaded through the transport contract.
   */
  readonly resolveTarget: (hostId: string) => HostDirectoryEntry | null;
  /** See `BuildRawHostMessengerForTargetParams.confirmRowBeforeSignIn`. */
  readonly confirmRowBeforeSignIn: (
    attach: RowConfirmationAttach,
  ) => Promise<unknown>;
  /**
   * Auth recovery the remote transport uses when the host FATALs the shared
   * session `UNAUTHORIZED` (see `BuildRawHostMessengerForTargetParams.auth`).
   * The runtime provider passes the app revalidator so a wake-time expired
   * bearer redials with a fresh one instead of bricking the session.
   */
  readonly auth: StreamAuthRevalidator | null;
  readonly authnBaseUrl: string;
  readonly hostTokens: HostTokenSource;
  /**
   * Moves this computer's open session onto a renewed host-only token before
   * the old one ends. `null`: nothing is sent, and an idle session meets the
   * old token's end.
   */
  readonly credentialRenewal: CredentialRenewal<Registry> | null;
  readonly requestId: RequestIdProvider;
  /**
   * Ready-boundary evidence for the runtime binding's remote session, keyed
   * by the host it serves. The runtime messenger is the ONLY holder of a
   * remote session for a host that is neither the active host (stream-
   * runtime wires that one) nor tab-bound (the durable per-tab transport
   * wires those) - e.g. a Settings host-picker selection. Queries that raced
   * this session's dial have already errored pre-send, so without this
   * callback their host scope is never told the session came up and they
   * strand on an error card until their own retry backoff fires (measured at
   * 15-20s in production). Wire it to
   * `HostClient.notifyHostAvailabilityRecovered`.
   */
  readonly onRemoteAvailabilityRecovered: (hostId: string) => void;
  /**
   * Called once when a host's remote session ends terminally, with the fatal
   * it ended on. The one consumer acts on `SANDBOX_FROZEN` (an attach-grant
   * mint refused for a frozen sandbox): the frozen tile frame and picker row
   * read the host list, so it is refreshed to say so.
   */
  readonly onRemoteSessionTerminal: (
    hostId: string,
    fatal: FatalErrorDetails,
  ) => void;
}

export interface CredentialRenewal<Registry extends VersionedRpcRegistry> {
  readonly probe: CredentialRenewalProbe<Registry>;
  /** The person signed in now, read live at each renewal. */
  readonly signIn: () => OpenFrameBearerSource | null;
}

export function buildRuntimeHostMessenger<
  Registry extends VersionedRpcRegistry,
>(
  params: BuildRuntimeHostMessengerParams<Registry>,
): RuntimeHostMessengerBinding<Registry> {
  const messenger = new RuntimeHostMessenger(params);
  liveRuntimeMessengers.add(messenger);
  return {
    messenger,
    reset: () => messenger.reset(),
    dispose: () => {
      liveRuntimeMessengers.delete(messenger);
      messenger.dispose();
    },
    hostListChanged: () => messenger.hostListChanged(),
  };
}

/**
 * Whether a kept terminal verdict holds past its TTL: a `SANDBOX_FROZEN` fatal
 * the host list has confirmed frozen (see `terminalVerdictByHost`).
 */
function verdictOutlivesTtl(verdict: {
  readonly fatal: FatalErrorDetails;
  readonly frozenConfirmed: boolean;
}): boolean {
  return verdict.fatal.code === "SANDBOX_FROZEN" && verdict.frozenConfirmed;
}

/** Every runtime messenger not yet disposed, for {@link forgetKeptRefusalFor}. */
const liveRuntimeMessengers = new Set<{
  forgetTerminalVerdict(hostId: string): void;
}>();

/**
 * A person's Retry on one computer: each runtime messenger drops the ordinary
 * final refusal it keeps for that computer (the one that expires by itself
 * after {@link TERMINAL_VERDICT_TTL_MS}), so the retried request reaches the
 * wire. A request refused again is kept again, so each press buys one attempt.
 * A verdict kept past that time (a sandbox the list confirms frozen) is not
 * touched: its own release stands (thaw, the sandbox gone, a new transport
 * identity).
 */
export function forgetKeptRefusalFor(hostId: string): void {
  for (const messenger of liveRuntimeMessengers) {
    messenger.forgetTerminalVerdict(hostId);
  }
}

/**
 * What the host list says about a frozen-sandbox verdict's host: `frozen`
 * while the sandbox is listed frozen; `thawed` when it is listed and not
 * frozen; `gone` when the host or its sandbox is no longer listed.
 */
export function sandboxFreezeOf(
  entry: HostDirectoryEntry | null,
): "frozen" | "thawed" | "gone" {
  if (
    entry === null ||
    !isRemoteHostDirectoryEntry(entry) ||
    entry.sandbox === null
  ) {
    return "gone";
  }
  return entry.sandbox.frozen ? "frozen" : "thawed";
}

class RuntimeHostMessenger<
  Registry extends VersionedRpcRegistry,
> implements IHostMessenger<Registry> {
  private readonly registry: Registry;
  private readonly resolveTarget: (hostId: string) => HostDirectoryEntry | null;
  private readonly confirmRowBeforeSignIn: (
    attach: RowConfirmationAttach,
  ) => Promise<unknown>;
  private readonly auth: StreamAuthRevalidator | null;
  private readonly authnBaseUrl: string;
  private readonly hostTokens: HostTokenSource;
  private readonly requestId: RequestIdProvider;
  private readonly onRemoteAvailabilityRecovered: (hostId: string) => void;
  private readonly onRemoteSessionTerminal: (
    hostId: string,
    fatal: FatalErrorDetails,
  ) => void;
  private localMessenger: WsRpcClient<Registry> | null = null;
  private readonly credentialRenewal: CredentialRenewal<Registry> | null;
  private readonly stopRenewalWatch: () => void;
  private readonly belowMinimumHostIds = new Set<string>();
  /**
   * The remote bindings, keyed by the host they serve. Two slots: the server
   * pool's, and ONE host's. A request for a different remote host replaces
   * the host slot, and a request for a local host releases it, exactly as the
   * single binding this map replaced did; neither touches the pool's, and a
   * transport-key change rebuilds only its own entry. So a chat tab on a
   * sandbox and History on the pool hold two sessions side by side instead of
   * evicting each other on every alternating request.
   */
  private readonly remoteBindings = new Map<string, RemoteBinding<Registry>>();
  // The bearer of the request currently being dispatched. The cached remote
  // session outlives a single request, so it reads this through a thunk
  // instead of capturing one authority's bearer - a bearer rotated in place
  // for the same context then reaches the next `open` frame unchanged.
  private currentBearer: OpenFrameBearerSource | null = null;
  // Terminal. `reset()` is a recoverable release; `dispose()` is the end of
  // this messenger's life, after which a request must not silently rebuild a
  // remote binding no caller remains to ever release.
  private disposed = false;
  /**
   * At most ONE released-but-still-owed availability listener per host. A new
   * subscription for the same host takes over the old orphan's debt: the
   * boundary exists to un-strand queries via a host-scope invalidation, and
   * one invalidation serves every generation's stranded queries alike -
   * whereas keeping each generation's orphan would fan out one duplicate
   * invalidation per picker visit that released mid-dial (the exact pile-up
   * the orphan design promises not to build), and would double-deliver when a
   * re-visit adopts the SAME still-dialing session from the keep-warm cache.
   */
  private readonly owedOrphanDetachByHost = new Map<string, () => void>();
  /**
   * Sticky per-host verdicts from sessions that closed on a terminal fatal
   * (incompatible protocol, revoked credential). Without
   * this, the stranded-spinner sequence closes over itself: the panel query
   * cached a retryable "not ready" error from racing the dial, the dial ends
   * terminal, and every refetch transparently rebuilds a FRESH dialing
   * session that errors retryable again before ITS fatal lands - spinner
   * forever, one grant mint per cycle. Recording the verdict (and rejecting
   * with it, `rejectIfTerminalVerdict`) makes the invalidation fired at close
   * time land on an honest non-retryable error instead of a redial. Entries
   * expire after {@link TERMINAL_VERDICT_TTL_MS} - terminal describes the
   * SESSION, not the host, which may be updated any moment. They
   * are dropped early when a later session for the host reaches ready, or
   * when the host's transport identity moves off the recorded `key`: the key
   * folds in version/publicKey/relay URL, so e.g. the host update that
   * resolves an INCOMPATIBLE fatal changes the key and proves the verdict
   * describes a session that can no longer even be built.
   *
   * One exception to the TTL: a `SANDBOX_FROZEN` verdict the host list has
   * confirmed (`frozenConfirmed`) describes the HOST's billing state, which
   * no amount of waiting changes, so it holds until the list shows the
   * sandbox thawed or gone (`dropVerdictIfThawed`), the key moves, or a
   * session reaches ready. Expiring it would let every stream owner's
   * rebuild mint a grant authn refuses with 402, once per backoff, for as
   * long as a frozen tile stays mounted.
   */
  private readonly terminalVerdictByHost = new Map<
    string,
    {
      readonly fatal: FatalErrorDetails;
      readonly expiresAt: number;
      readonly key: string;
      /**
       * `SANDBOX_FROZEN` only: whether the host list has shown the sandbox
       * frozen since the fatal. The list is usually stale when the fatal
       * lands (the meter froze the row after the last poll), so "not frozen"
       * means "thawed" only once the list has been seen to agree with the
       * fatal first; otherwise every refetch before the refresh lands would
       * drop the verdict and mint a doomed grant again.
       */
      frozenConfirmed: boolean;
    }
  >();

  constructor(params: BuildRuntimeHostMessengerParams<Registry>) {
    this.registry = params.registry;
    this.resolveTarget = params.resolveTarget;
    this.confirmRowBeforeSignIn = params.confirmRowBeforeSignIn;
    this.auth = params.auth;
    this.authnBaseUrl = params.authnBaseUrl;
    this.hostTokens = params.hostTokens;
    this.requestId = params.requestId;
    this.onRemoteAvailabilityRecovered = params.onRemoteAvailabilityRecovered;
    this.onRemoteSessionTerminal = params.onRemoteSessionTerminal;
    this.credentialRenewal = params.credentialRenewal;
    // A renewed token, not a first one or a removal: the open session still
    // holds the token it replaced.
    const renewal = params.credentialRenewal;
    this.stopRenewalWatch =
      renewal === null
        ? () => undefined
        : params.hostTokens.subscribe((change) => {
            if (
              change.replaced === null ||
              params.hostTokens.current(change.userId, change.hostId) ===
                null ||
              renewal.signIn()?.identity.userId !== change.userId
            )
              return;
            void this.localMessenger
              ?.renewSessionCredentials(change.hostId, renewal.signIn)
              .catch(() => undefined);
          });
  }

  private localMessengerForRequest(): WsRpcClient<Registry> {
    this.localMessenger ??= new WsRpcClient<Registry>({
      registry: this.registry,
      requestId: this.requestId,
      webSocketFactory: browserWebSocketFactory,
      dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
      frameTimeoutMs: DEFAULT_HOST_RPC_FRAME_TIMEOUT_MS,
      evidence: transportEvidenceRelay,
      // Same post-`openAck` attestation grace as the standalone builder above.
      hostAttestationWindowMs: HOST_POST_OPEN_ATTESTATION_WINDOW_MS,
      clientIdentity: getGuiClientIdentity(),
      doorFor: appHostDoorObserver,
      showsLocalRecordStalled: true,
      ...localDoorBearers(
        localDoorHostTokens(this.hostTokens),
        this.resolveTarget,
        this.auth,
        this.authnBaseUrl,
      ),
      credentialRenewalProbe: this.credentialRenewal?.probe,
    });
    return this.localMessenger;
  }

  request<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    const { authority } = options;
    const disposedRejection = this.rejectIfDisposed(method);
    if (disposedRejection !== null) {
      return disposedRejection;
    }
    // Before target resolution, not just on the remote branch: an aborted
    // authority must be INERT everywhere. Gating only the remote path would
    // still let a stale aborted request dispatch locally - and, worse, release
    // a live remote host binding as a side effect, on behalf of a request
    // whose owner already moved on.
    const abortedRejection = this.rejectIfAborted(authority, method);
    if (abortedRejection !== null) {
      return abortedRejection;
    }
    const target = this.resolveTarget(authority.endpoint.hostId);
    const belowMinimumRejection = this.rejectIfBelowMinimum(target, method);
    if (belowMinimumRejection !== null) return belowMinimumRejection;
    if (target === null || servesOverLocalSocket(target)) {
      this.releaseHostBindings(null);
      return this.localMessengerForRequest().request(method, params, options);
    }

    const verdictRejection = this.rejectIfTerminalVerdict(
      target.hostId,
      remoteTransportKey(target),
      method,
    );
    if (verdictRejection !== null) {
      return verdictRejection;
    }
    if (
      isRemoteHostDirectoryEntry(target) &&
      !acceptHostPqKeyForDial(
        target.hostId,
        target.publicKey,
        target.pqPublicKey,
      )
    ) {
      return Promise.reject(
        markRequestNotSent(
          new HostRpcError({
            code: "RPC_ERROR",
            message: `Remote host '${target.hostId}' has no usable remote transport right now (malformed directory entry, or no presentable credential mid auth transition)`,
            requestId: this.requestId(),
            method,
            fatalDetails: null,
          }),
        ),
      );
    }
    const remoteMessenger = this.remoteMessengerFor(target, authority);
    if (remoteMessenger === null) {
      if (
        isRemoteHostDirectoryEntry(target) &&
        !acceptHostPqKeyForDial(
          target.hostId,
          target.publicKey,
          target.pqPublicKey,
        )
      ) {
        return Promise.reject(
          markRequestNotSent(
            new HostRpcError({
              code: "RPC_ERROR",
              message: `Remote host '${target.hostId}' has no usable remote transport right now (malformed directory entry, or no presentable credential mid auth transition)`,
              requestId: this.requestId(),
              method,
              fatalDetails: null,
            }),
          ),
        );
      }
      return Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: `Remote host '${target.hostId}' has no usable remote transport right now (malformed directory entry, or no presentable credential mid auth transition)`,
          requestId: this.requestId(),
          method,
          fatalDetails: null,
        }),
      );
    }
    return remoteMessenger.request(method, params, options);
  }

  requestWithResponseTimeout<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    responseTimeoutMs: number,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    const { authority } = options;
    const disposedRejection = this.rejectIfDisposed(method);
    if (disposedRejection !== null) {
      return disposedRejection;
    }
    // Same ordering as `request`: the abort gate runs before target
    // resolution so an aborted authority cannot dispatch locally or release
    // the remote binding as a side effect.
    const abortedRejection = this.rejectIfAborted(authority, method);
    if (abortedRejection !== null) {
      return abortedRejection;
    }
    const target = this.resolveTarget(authority.endpoint.hostId);
    const belowMinimumRejection = this.rejectIfBelowMinimum(target, method);
    if (belowMinimumRejection !== null) return belowMinimumRejection;
    if (target === null || servesOverLocalSocket(target)) {
      this.releaseHostBindings(null);
      return this.localMessengerForRequest().requestWithResponseTimeout(
        method,
        params,
        responseTimeoutMs,
        options,
      );
    }

    const verdictRejection = this.rejectIfTerminalVerdict(
      target.hostId,
      remoteTransportKey(target),
      method,
    );
    if (verdictRejection !== null) {
      return verdictRejection;
    }
    if (
      isRemoteHostDirectoryEntry(target) &&
      !acceptHostPqKeyForDial(
        target.hostId,
        target.publicKey,
        target.pqPublicKey,
      )
    ) {
      return Promise.reject(
        markRequestNotSent(
          new HostRpcError({
            code: "RPC_ERROR",
            message: `Remote host '${target.hostId}' has no usable remote transport right now (malformed directory entry, or no presentable credential mid auth transition)`,
            requestId: this.requestId(),
            method,
            fatalDetails: null,
          }),
        ),
      );
    }
    const remoteMessenger = this.remoteMessengerFor(target, authority);
    if (remoteMessenger === null) {
      if (
        isRemoteHostDirectoryEntry(target) &&
        !acceptHostPqKeyForDial(
          target.hostId,
          target.publicKey,
          target.pqPublicKey,
        )
      ) {
        return Promise.reject(
          markRequestNotSent(
            new HostRpcError({
              code: "RPC_ERROR",
              message: `Remote host '${target.hostId}' has no usable remote transport right now (malformed directory entry, or no presentable credential mid auth transition)`,
              requestId: this.requestId(),
              method,
              fatalDetails: null,
            }),
          ),
        );
      }
      return Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: `Remote host '${target.hostId}' has no usable remote transport right now (malformed directory entry, or no presentable credential mid auth transition)`,
          requestId: this.requestId(),
          method,
          fatalDetails: null,
        }),
      );
    }
    return remoteMessenger.requestWithResponseTimeout(
      method,
      params,
      responseTimeoutMs,
      options,
    );
  }

  /**
   * Terminal teardown. Unlike `reset()`, this HARD-detaches the binding's
   * availability listener instead of orphaning it: an orphan exists to carry
   * one owed boundary to a runtime that is still there to receive it, and
   * after dispose there is no such runtime - a late boundary would fire this
   * messenger's callback into a torn-down provider closure. The detach also
   * drops any prior orphan still owed for other hosts, and the `disposed`
   * flag keeps a stray late request from rebuilding a binding that nothing
   * remains to release.
   */
  dispose(): void {
    this.disposed = true;
    this.stopRenewalWatch();
    this.belowMinimumHostIds.clear();
    this.currentBearer = null;
    this.detachOrphanAvailability();
    this.teardownRemoteTransport();
    this.localMessenger?.releaseIdleLocalSessions();
  }

  /** See {@link forgetKeptRefusalFor}. */
  forgetTerminalVerdict(hostId: string): void {
    const verdict = this.terminalVerdictByHost.get(hostId);
    if (verdict === undefined || verdictOutlivesTtl(verdict)) return;
    this.terminalVerdictByHost.delete(hostId);
  }

  reset(): void {
    // `reset` is invoked only for `auth-changed` (runtime-change-scope.ts).
    // Both verdicts AND pending availability callbacks belong to the old
    // credential context. Hard-detach every current/orphan listener before
    // clearing verdicts: an old session closing synchronously or later must
    // not repopulate the map after the new auth epoch starts requesting.
    this.currentBearer = null;
    this.detachOrphanAvailability();
    this.teardownRemoteTransport();
    this.localMessenger?.releaseIdleLocalSessions();
    this.terminalVerdictByHost.clear();
    this.belowMinimumHostIds.clear();
  }

  private detachOrphanAvailability(): void {
    for (const detach of [...this.owedOrphanDetachByHost.values()]) {
      detach();
    }
  }

  private rejectIfBelowMinimum(
    target: HostDirectoryEntry | null,
    method: string,
  ): Promise<never> | null {
    if (
      target === null ||
      !hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)
    )
      return null;
    this.belowMinimumHostIds.add(target.hostId);
    return Promise.reject(
      new HostBelowMinimumError({ requestId: this.requestId(), method }),
    );
  }

  private remoteMessengerFor(
    target: HostDirectoryEntry,
    authority: HostRequestAuthority,
  ): IHostMessenger<Registry> | null {
    const nextKey = remoteTransportKey(target);
    if (nextKey === null) {
      return null;
    }
    // Publish this request's bearer before any dial so both a cache hit and a
    // freshly-built session read the lease this call was authorized under.
    this.currentBearer = authority.bearer;
    const existing = this.remoteBindings.get(target.hostId);
    const negotiated = existing?.transport.session.noiseSuite() ?? null;
    const suiteMatches =
      !isRemoteHostDirectoryEntry(target) ||
      negotiated === null ||
      negotiated ===
        admittedHostKeySuite(
          target.hostId,
          target.publicKey,
          target.pqPublicKey,
        );
    if (
      existing !== undefined &&
      existing.key === nextKey &&
      suiteMatches &&
      !existing.transport.session.isClosed()
    ) {
      return existing.transport.messenger;
    }
    // Absent, re-keyed, or terminally closed underneath (a session-level
    // fatal): a closed session can never carry traffic again (`start()`
    // no-ops once closed), so release this host's binding and rebuild below -
    // the session cache evicts closed entries on acquire, so the rebuild
    // mints a live successor rather than re-pinning the corpse.
    this.releaseBinding(target.hostId);
    if (!isPoolHostDirectoryEntry(target)) {
      // The single host slot: a different host's binding gives way.
      this.releaseHostBindings(target.hostId);
    }
    // The remote session cache is keyed `(hostId, userId)` (S1);
    // the authority's bearer is the authoritative identity for the
    // request being dispatched, so take the user from it rather than a
    // separately-read signed-in user that could disagree mid-transition.
    const userId = authority.bearer.identity.userId;

    const built = buildRawHostMessengerForTarget({
      target,
      dialDemand: MESSENGER_DIAL_INTEREST,
      resolveTarget: this.resolveTarget,
      confirmRowBeforeSignIn: this.confirmRowBeforeSignIn,
      userId,
      registry: this.registry,
      bearer: () => this.currentBearer,
      // Read at mint time, not captured: a session outlives the verdict it was
      // built under, in both directions.
      cloudAuthorized: () =>
        authorizesCloudCapability(useAuthStore.getState().status),
      auth: this.auth,
      authnBaseUrl: this.authnBaseUrl,
      hostTokens: this.hostTokens,
      requestId: this.requestId,
    });
    if (built === null || built.remoteTransport === null) {
      return null;
    }
    // A listener the build's sweep ran can dispatch through this messenger
    // and install this host's binding first. That binding is the current
    // one: this build's view is released unstarted, and the request goes
    // there.
    const nested = this.remoteBindings.get(target.hostId);
    if (nested !== undefined) {
      built.remoteTransport.session.close();
      return nested.transport.messenger;
    }
    built.remoteTransport.session.start();
    // Every ready boundary (the clean first open included) un-strands the
    // queries that raced this session's dial and errored pre-send - this
    // binding is the only session holder for a non-active, non-tab host, so
    // nothing else can deliver that evidence.
    const availability = this.subscribeRemoteAvailability(
      built.remoteTransport.session,
      target.hostId,
      nextKey,
    );
    this.remoteBindings.set(target.hostId, {
      target,
      key: nextKey,
      transport: built.remoteTransport,
      availability,
    });
    return built.messenger;
  }

  /**
   * Forwards `session`'s availability-recovered events for `hostId`, and
   * returns a RELEASE function - deliberately not an unsubscribe.
   *
   * This messenger holds ONE remote binding per slot, and any request for a
   * local or different host replaces the host slot's (see `remoteBindings`). Since the session cache keeps
   * a released session warm rather than closing it, a session that was still
   * dialing when the slot flipped goes on to reach its first ready boundary -
   * and that boundary is the only evidence that un-strands the queries which
   * already errored against it. Detaching at replacement time would drop
   * precisely the event this wiring exists to deliver, in precisely the
   * interleaving (a background active-host request landing mid-dial) that
   * makes it necessary.
   *
   * So a released subscription stays attached, fires at most once more, and
   * then removes itself. It is also removed if the session closes without ever
   * getting ready - a session-level fatal, or the keep-warm linger expiring -
   * so a churning host picker cannot accumulate listeners.
   *
   * Whether anything is owed is decided AT RELEASE TIME from the session's
   * live state: a session that is ready right now owes nothing (its last
   * boundary re-armed the queries - the warm cache-hit adopt included, whose
   * boundary happened before this binding existed), so release detaches on
   * the spot; a session that is NOT ready at release - still on its first
   * dial, or dropped and mid-reconnect after having been ready - owes the
   * queries that errored against it exactly ONE more boundary, so the
   * listener stays as the host's orphan. Deciding from a first-boundary
   * one-shot flag instead would go stale in the reconnect case: delivered
   * once, then released mid-reconnect, the flag would say "nothing owed" and
   * drop precisely the recovery evidence this wiring exists to carry.
   *
   * Per HOST there is at most one orphan at a time: subscribing a new binding
   * for the same host takes over the previous orphan's debt (see
   * `owedOrphanDetachByHost`), because one host-scope invalidation un-strands
   * every generation's queries alike. Otherwise a picker toggling between an
   * UNREACHABLE host and another would pile up one permanent listener per
   * visit on a session that never gets ready but is kept alive (a bound tab,
   * or re-visits landing inside the keep-warm linger), and the host's
   * eventual recovery would fan out that many duplicate invalidations - and a
   * re-visit that warm-adopts the SAME still-dialing session would deliver
   * one boundary twice, once through the orphan and once through the current
   * listener.
   */
  private subscribeRemoteAvailability(
    session: IRemoteSession<Registry, HostStreamRpcRegistry>,
    hostId: string,
    transportKey: string,
  ): AvailabilitySubscription {
    const previousOrphanDetach = this.owedOrphanDetachByHost.get(hostId);
    if (previousOrphanDetach !== undefined) {
      // This subscription carries the host's debt from here on.
      previousOrphanDetach();
    }
    let released = false;
    let detached = false;
    let unsubscribeAvailability: (() => void) | null = null;
    let unsubscribeClosed: (() => void) | null = null;
    const detach = (): void => {
      if (detached) {
        return;
      }
      detached = true;
      if (this.owedOrphanDetachByHost.get(hostId) === detach) {
        this.owedOrphanDetachByHost.delete(hostId);
      }
      unsubscribeAvailability?.();
      unsubscribeClosed?.();
    };
    unsubscribeAvailability = session.subscribeAvailabilityRecovered(() => {
      // Positive evidence beats any recorded verdict: the host is back
      // (updated, re-keyed), so stop rejecting its requests.
      this.terminalVerdictByHost.delete(hostId);
      this.onRemoteAvailabilityRecovered(hostId);
      if (released) {
        // The orphan's single owed boundary, now delivered.
        detach();
      }
    });
    unsubscribeClosed = session.onClosed(() => {
      const fatal = session.terminalFatal();
      if (fatal !== null) {
        // Terminal fatal - a verdict, unlike a routine cache retirement
        // (linger expiry / supersession), which must NOT poison the host's
        // next visit. Record it so refetches land on an honest non-retryable
        // error instead of a fresh doomed dial, then deliver the same
        // host-scope invalidation a ready boundary would have: it is the only
        // signal left that can un-strand a query already parked on the
        // spinner's cached retryable error (`useHostQuery` disables every
        // other recovery route).
        //
        // A stale-generation fatal cannot out-vote a newer live binding: the
        // per-host orphan takeover means the only listener left for a host is
        // either the CURRENT binding's or the single orphan of a host with no
        // newer binding, so a fatal heard here always describes the host's
        // latest session this messenger knows. (An orphan whose IDENTITY was
        // superseded can, at worst, fail-fast the host for one TTL while
        // other consumers hold a working session under the new identity -
        // bounded, and cleared early by the next ready boundary heard.)
        this.terminalVerdictByHost.set(hostId, {
          fatal,
          expiresAt: Date.now() + TERMINAL_VERDICT_TTL_MS,
          key: transportKey,
          frozenConfirmed:
            sandboxFreezeOf(this.resolveTarget(hostId)) === "frozen",
        });
        this.onRemoteAvailabilityRecovered(hostId);
        this.onRemoteSessionTerminal(hostId, fatal);
      }
      detach();
    });
    return {
      release: () => {
        if (detached) {
          // Already hard-detached (the session closed, or dispose ran). A
          // late release must not resurrect the dead listener as the host's
          // owed orphan - the entry would sit in `owedOrphanDetachByHost`
          // pointing at a detach that no-ops before its map cleanup.
          return;
        }
        released = true;
        // Live readiness, not a delivered-once flag - see the method doc: a
        // session that is up right now owes nothing (warm adopt included),
        // while one that is dialing OR mid-reconnect owes one boundary even
        // if it already delivered an earlier one while this binding was
        // current.
        if (session.isReady()) {
          detach();
          return;
        }
        // Now an orphan: record its detach so the host's NEXT subscription
        // (which takes over the debt) or `dispose()` can retire it.
        this.owedOrphanDetachByHost.set(hostId, detach);
      },
      detach,
    };
  }

  /**
   * Release `hostId`'s binding for reuse: the physical session goes back to
   * the keep-warm cache and a still-owed availability listener stays attached
   * as the host's orphan. This is the ordinary target-replacement path; auth
   * reset and terminal teardown use `teardownRemoteTransport` instead.
   */
  private releaseBinding(hostId: string): void {
    const binding = this.remoteBindings.get(hostId);
    if (binding === undefined) {
      return;
    }
    this.remoteBindings.delete(hostId);
    binding.availability.release();
    binding.transport.session.close();
  }

  /** Releases the host slot, keeping `keep`'s binding and the pool's. */
  private releaseHostBindings(keep: string | null): void {
    for (const [hostId, binding] of [...this.remoteBindings]) {
      if (hostId === keep || isPoolHostDirectoryEntry(binding.target)) {
        continue;
      }
      this.releaseBinding(hostId);
    }
  }

  private teardownRemoteTransport(): void {
    const bindings = [...this.remoteBindings.values()];
    this.remoteBindings.clear();
    for (const binding of bindings) {
      binding.availability.detach();
      binding.transport.session.close();
    }
  }

  /**
   * A retired authority must never reach the session cache: the cache's
   * supersession sweep treats the acquiring identity as the NEWEST auth
   * context, so an acquire under a stale lease's epoch would mark the LIVE
   * entry superseded and build a doomed successor. The retrying wrapper
   * already throws pre-dispatch on an aborted authority, but that gate lives
   * three layers up - this seam is where the assumption is load-bearing, so
   * it must not depend on who composed the wrappers. Rejected as the abort
   * class, not the invalid-transport error: downstream surfaces render the
   * latter as an actionable failure card, wrong for a request whose owner
   * already moved on.
   */
  private rejectIfAborted(
    authority: HostRequestAuthority,
    method: string,
  ): Promise<never> | null {
    if (!authority.abortSignal.aborted) {
      return null;
    }
    return Promise.reject(
      new HostRequestAbortedError({
        message: "Request authority was aborted before dispatch",
        requestId: this.requestId(),
        method,
        mayHaveDispatched: false,
      }),
    );
  }

  /**
   * The redial gate behind {@link terminalVerdictByHost}: while a host's
   * terminal verdict is fresh, its requests fail fast with the recorded fatal
   * (non-retryable, so the retrying wrapper and the Providers panel's error
   * classification both read it as "waiting will not help") instead of
   * minting a grant and dialing a session that will end the same way. An
   * expired verdict is dropped here, letting the next request dial fresh; a
   * confirmed `SANDBOX_FROZEN` verdict does not expire (see
   * {@link terminalVerdictByHost}).
   */
  private rejectIfTerminalVerdict(
    hostId: string,
    currentKey: string | null,
    method: string,
  ): Promise<never> | null {
    this.dropVerdictIfThawed(hostId);
    const verdict = this.terminalVerdictByHost.get(hostId);
    if (verdict === undefined) {
      return null;
    }
    if (
      verdict.key !== currentKey ||
      (!verdictOutlivesTtl(verdict) && Date.now() >= verdict.expiresAt)
    ) {
      // Key mismatch: the host's transport identity moved (version bump, key
      // rotation, relay move) since the fatal - the very session the verdict
      // condemned can no longer be built, so waiting out the TTL would
      // fail-fast a host that just fixed itself. (A null current key falls
      // through to the malformed-entry refusal in the caller.)
      this.terminalVerdictByHost.delete(hostId);
      return null;
    }
    return Promise.reject(
      new HostTransportFailureError({
        code: remoteTerminalRpcErrorCode(verdict.fatal.code),
        message: `Remote session for host '${hostId}' closed terminally: ${verdict.fatal.code}: ${verdict.fatal.reason}`,
        requestId: this.requestId(),
        method,
        fatalDetails: verdict.fatal,
      }),
    );
  }

  /** See {@link RuntimeHostMessengerBinding.hostListChanged}. */
  hostListChanged(): void {
    for (const hostId of [...this.remoteBindings.keys()]) {
      const target = this.resolveTarget(hostId);
      if (
        target !== null &&
        hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)
      ) {
        this.releaseBinding(hostId);
      }
    }
    for (const hostId of [...this.terminalVerdictByHost.keys()]) {
      this.dropVerdictIfThawed(hostId);
    }
    for (const hostId of this.belowMinimumHostIds) {
      const target = this.resolveTarget(hostId);
      if (target === null) {
        this.belowMinimumHostIds.delete(hostId);
      } else if (!hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION)) {
        this.belowMinimumHostIds.delete(hostId);
        this.onRemoteAvailabilityRecovered(hostId);
      }
    }
  }

  /**
   * A `SANDBOX_FROZEN` verdict holds only while the sandbox is frozen: a
   * top-up thaws it, and the user's next request must dial rather than wait
   * out the TTL. The verdict is dropped when the list shows the sandbox gone,
   * or shows it not frozen after first showing it frozen (`frozenConfirmed`).
   * Every other fatal keeps its TTL.
   */
  private dropVerdictIfThawed(hostId: string): void {
    const verdict = this.terminalVerdictByHost.get(hostId);
    if (verdict === undefined || verdict.fatal.code !== "SANDBOX_FROZEN") {
      return;
    }
    const freeze = sandboxFreezeOf(this.resolveTarget(hostId));
    if (freeze === "frozen") {
      verdict.frozenConfirmed = true;
      return;
    }
    if (freeze === "gone" || verdict.frozenConfirmed) {
      this.terminalVerdictByHost.delete(hostId);
    }
  }

  private rejectIfDisposed(method: string): Promise<never> | null {
    if (!this.disposed) {
      return null;
    }
    return Promise.reject(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "Host messenger has been disposed",
        requestId: this.requestId(),
        method,
        fatalDetails: null,
      }),
    );
  }
}

/**
 * The two ways a binding's availability forwarding can end. `release` orphans
 * a still-owed listener rather than detaching it - see
 * `subscribeRemoteAvailability` for why it has to outlive the binding on the
 * replacement path. `detach` removes it unconditionally, for terminal
 * teardown where no runtime remains to receive a late boundary.
 */
interface AvailabilitySubscription {
  readonly release: () => void;
  readonly detach: () => void;
}

interface RemoteBinding<Registry extends VersionedRpcRegistry> {
  readonly target: HostDirectoryEntry;
  readonly key: string;
  readonly transport: RemoteHostTransport<Registry, HostStreamRpcRegistry>;
  readonly availability: AvailabilitySubscription;
}

/**
 * Whether `entry` is reached through the per-request local socket. Every
 * other kind - a relay host, the server pool, a kind this code does not know
 * - goes through the session binding, which refuses what it cannot build.
 */
export function servesOverLocalSocket(entry: HostDirectoryEntry): boolean {
  return entry.kind === "local" || entry.kind === "mock";
}

/**
 * The local socket's two bearer sources over ONE token tracker: the sign-in
 * is offered with no host-only token only after that tracker saw the mint fail.
 */
function localDoorBearers(
  tokens: HostTokenAccess,
  resolveRow: (hostId: string) => HostDirectoryEntry | null,
  recovery: StreamAuthRevalidator | null,
  authnBaseUrl: string,
): Pick<
  WsRpcClientOptions<VersionedRpcRegistry>,
  | "hostBearerFor"
  | "previousAccountAuth"
  | "heldHostBearerFor"
  | "releasedSignOnFor"
  | "releasedHosts"
  | "heldTokenRefusedFor"
  | "forgetHeldRefusalFor"
> {
  const tracked = trackHostTokenMints(tokens, processReleasedHosts);
  return {
    previousAccountAuth: ({ endpoint, bearer }) => {
      const row = resolveRow(endpoint.hostId);
      return row?.kind === "local" &&
        endpoint.websocketUrl !== null &&
        row.websocketUrl === endpoint.websocketUrl
        ? { authnBaseUrl, bearer }
        : null;
    },
    hostBearerFor: hostTokenBearerFor(tracked, noteHostTokenRefusal),
    heldHostBearerFor: heldHostTokenBearerFor(tracked),
    releasedSignOnFor: signInForLocalRow(resolveRow, recovery, tracked),
    releasedHosts: processReleasedHosts,
    heldTokenRefusedFor: (authority, presented, instance) =>
      heldTokenRefused(
        tracked,
        authority.bearer.identity.userId,
        instance,
        presented,
      ),
    forgetHeldRefusalFor: (authority) =>
      tracked.forgetHeldRefused(
        authority.bearer.identity.userId,
        authority.endpoint.hostId,
      ),
  };
}

function remoteTransportKey(entry: HostDirectoryEntry): string | null {
  if (isPoolHostDirectoryEntry(entry)) {
    return entry.websocketUrl === null
      ? null
      : [entry.hostId, entry.websocketUrl, "pool-bearer"].join(
          TRANSPORT_KEY_SEPARATOR,
        );
  }
  if (
    entry.kind !== "remote" ||
    !isRemoteHostDirectoryEntry(entry) ||
    entry.websocketUrl === null
  ) {
    return null;
  }
  // `status` is deliberately excluded: it doesn't feed `createRemoteHostTransport`,
  // so folding it into the identity key would rotate the session (tearing down a
  // healthy Noise/relay transport) on every availability/busy poll update.
  // The owner is part of it: the session's cache key says whether it may ever
  // present the sign-in (`opensReleasedWay` at build), so an owner change
  // rebuilds it, as the stream key does. Each dial reads the row again.
  return [
    entry.hostId,
    entry.websocketUrl,
    entry.version ?? "",
    admittedHostKeyIdentity(entry.hostId, entry.publicKey, entry.pqPublicKey),
    entry.owner === null ? "" : `${entry.owner.kind}:${entry.owner.id}`,
  ].join(TRANSPORT_KEY_SEPARATOR);
}

export const defaultHostRpcRequestId: RequestIdProvider = () => uuidv4();
