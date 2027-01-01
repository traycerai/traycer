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
import { StaleHostBindingAuthorityError } from "@traycer-clients/shared/host-client/host-binding-authority-error";
import type { RemoteRegistration } from "@traycer-clients/shared/host-transport/remote/remote-registration";
import {
  heldHostTokenBearerFor,
  hostTokenBearerFor,
  trackHostTokenMints,
  type HostTokenAccess,
} from "@traycer-clients/shared/auth/host-token-lease";
import {
  localHostDoorObserver,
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
 * Hold terminal errors through the refetch triggered by invalidation.
 * This prevents repeated grant requests and dials at query retry speed
 * while letting a later refetch reach an updated host.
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
  /** Whether the access this was built under still stands. */
  readonly hasAccess: () => boolean;
}

export interface BuildRawHostMessengerForTargetParams<
  Registry extends VersionedRpcRegistry,
> {
  readonly target: HostDirectoryEntry;
  /**
   * The in-memory directory's current row for a host, read on every remote
   * dial: `target` is this binding's snapshot, and the session it builds
   * redials on its own after the row has moved on.
   */
  readonly resolveTarget: (hostId: string) => HostDirectoryEntry | null;
  /** See `HostDirectoryService.registrationOf`. `null` is not dialed. */
  readonly registrationOf: (
    row: HostDirectoryEntry,
  ) => RemoteRegistration | null | undefined;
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
   * A session cached by host and user outlives individual requests.
   * Read the current request's live lease so a rotated bearer reaches
   * the next open frame without rebuilding the session.
   */
  readonly bearer: BearerSourceProvider;
  /**
   * Inject the verdict for visibility and testing. It gates remote
   * attach-grant minting. Both remote and pool sessions report it to
   * the host. Pools skip the mint. Local team admission uses the
   * app-wide verdict and shared member minter.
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
      hasAccess: () => true,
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
    const registration = params.registrationOf(params.target);
    if (registration === null) return null;

    const remoteTransport = createRemoteHostTransport<
      Registry,
      HostStreamRpcRegistry
    >({
      hostId: params.target.hostId,
      userId: params.userId,
      relayAttachUrl: params.target.websocketUrl,
      authnBaseUrl: params.authnBaseUrl,
      hostPublicKey: params.target.publicKey,
      hostPqPublicKey: params.target.pqPublicKey,
      registration,
      bearer: params.bearer,
      hostTokens: params.hostTokens,
      opensReleasedWay: () => {
        const row = params.resolveTarget(params.target.hostId);
        return row !== null && opensReleasedWay(row, params.userId);
      },
      confirmRowBeforeSignIn: params.confirmRowBeforeSignIn,
      door: appHostDoorObserver(params.target.hostId),
      // Match buildHostStreamClient. The first builder sets these flags
      // for all consumers of the shared (hostId, userId) session.
      showsNobodySignedIn: true,
      showsLocalRecordStalled: true,
      takesOwnDeleteVerdict: true,
      readsProfileRefusalCodes: true,
      onState: noteHostTokenRefusal,
      cloudAuthorized: params.cloudAuthorized,
      auth: params.auth,
      // The cache key omits the clock. Match buildHostStreamClient or a
      // null clock here would disable skew protection for later consumers.
      clock: appServerClock,
      rpcRegistry: params.registry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: browserStreamWebSocketFactory,
      requestId: params.requestId,
      evidence: transportEvidenceRelay,
      clientIdentity: getGuiClientIdentity(),
      windowLineageId: getWindowLineageId,
      // The wake sweep must reach messenger-only bindings too. Unary RPCs
      // and shared snapshot streams allow reconnect without double execution.
      proactiveWakeEligible: true,
      ...dialTraceFor(params.target.hostId, "host-messenger"),
    });
    if (remoteTransport === null) return null;
    return {
      messenger: remoteTransport.messenger,
      remoteTransport,
      hasAccess: () => registration?.admission.access() ?? true,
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
      doorFor: localHostDoorObserver,
      showsLocalRecordStalled: true,
      ...localDoorBearers(
        localDoorHostTokens(params.hostTokens),
        params.resolveTarget,
        params.auth,
        params.authnBaseUrl,
      ),
    }),
    remoteTransport: null,
    hasAccess: () => true,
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
   * The request endpoint omits the directory kind and public key.
   * Look them up for relay selection and the Noise-NK handshake.
   */
  readonly resolveTarget: (hostId: string) => HostDirectoryEntry | null;
  /** See `BuildRawHostMessengerForTargetParams.registrationOf`. */
  readonly registrationOf: (
    row: HostDirectoryEntry,
  ) => RemoteRegistration | null | undefined;
  /** See `BuildRawHostMessengerForTargetParams.confirmRowBeforeSignIn`. */
  readonly confirmRowBeforeSignIn: (
    attach: RowConfirmationAttach,
  ) => Promise<unknown>;
  /**
   * The app revalidator lets a shared session redial after an expired
   * bearer causes UNAUTHORIZED on wake.
   * See BuildRawHostMessengerForTargetParams.auth.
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
   * Call HostClient.invalidateHostScopeUnannounced to retry queries stranded
   * during dial. It sends no change event, and this may be the host's only
   * session.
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
 * Retry clears this host's ordinary refusals across messengers for one try.
 * Cache a repeat refusal again. A confirmed frozen sandbox still requires
 * a thaw, removal, transport identity change or ready session.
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
  private readonly registrationOf: (
    row: HostDirectoryEntry,
  ) => RemoteRegistration | null | undefined;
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
   * Keep the server pool separate so alternating History and sandbox
   * requests can share the window without evicting each other's sessions.
   * A different remote replaces the host slot and a local request releases
   * it. Transport key changes rebuild just the affected slot.
   */
  private readonly remoteBindings = new Map<string, RemoteBinding<Registry>>();
  // Cached sessions read this live so the next open sees bearer rotation.
  private currentBearer: OpenFrameBearerSource | null = null;
  // Terminal. `reset()` is a recoverable release; `dispose()` is the end of
  // this messenger's life, after which a request must not silently rebuild a
  // remote binding no caller remains to ever release.
  private disposed = false;
  /**
   * Keep at most one released listener per host. One host invalidation
   * covers queries from earlier bindings, so a new binding can take over
   * without accumulating listeners across visits to the same dialing session.
   */
  private readonly owedOrphanDetachByHost = new Map<string, () => void>();
  /**
   * Cache terminal errors before invalidating queries. Otherwise a query
   * that failed before send can keep seeing retryable dial errors while
   * each refetch mints a grant for another doomed session.
   * Hosts can update, so expire the verdict after TERMINAL_VERDICT_TTL_MS
   * or clear it earlier on readiness or a transport key change.
   *
   * A confirmed SANDBOX_FROZEN reflects billing state. Waiting alone
   * cannot fix it, and repeated grant requests would return 402. Ignore
   * the TTL until thaw or removal, a key change or a ready session.
   */
  private readonly terminalVerdictByHost = new Map<
    string,
    {
      readonly fatal: FatalErrorDetails;
      readonly expiresAt: number;
      readonly key: string;
      /**
       * The list may predate SANDBOX_FROZEN. Require a frozen observation
       * before trusting a thaw, or a stale list could restart grant requests.
       */
      frozenConfirmed: boolean;
    }
  >();

  constructor(params: BuildRuntimeHostMessengerParams<Registry>) {
    this.registry = params.registry;
    this.resolveTarget = params.resolveTarget;
    this.registrationOf = params.registrationOf;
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
      doorFor: localHostDoorObserver,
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
    // Check before resolving any target. An aborted request must neither
    // dispatch locally nor release a live remote binding.
    const abortedRejection = this.rejectIfAborted(authority, method);
    if (abortedRejection !== null) {
      return abortedRejection;
    }
    const hostId = authority.endpoint.hostId;
    if (authority.stillListed?.() === false)
      return Promise.reject(new StaleHostBindingAuthorityError(hostId));
    const target = this.resolveTarget(hostId);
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
    const hostId = authority.endpoint.hostId;
    if (authority.stillListed?.() === false)
      return Promise.reject(new StaleHostBindingAuthorityError(hostId));
    const target = this.resolveTarget(hostId);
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
   * Detach all current and pending listeners so no late event reaches
   * the torn-down provider. Unlike auth reset, disposal also prevents
   * late requests from creating bindings no one could release.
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

  private reusableMessengerFor(
    target: HostDirectoryEntry,
    key: string,
  ): IHostMessenger<Registry> | null {
    const existing = this.remoteBindings.get(target.hostId);
    if (existing === undefined) return null;
    const { messenger, session } = existing.transport;
    const negotiated = session.noiseSuite();
    const suiteMatches =
      !isRemoteHostDirectoryEntry(target) ||
      negotiated === null ||
      negotiated ===
        admittedHostKeySuite(
          target.hostId,
          target.publicKey,
          target.pqPublicKey,
        );
    return existing.key === key &&
      existing.hasAccess() &&
      suiteMatches &&
      !session.isClosed()
      ? messenger
      : null;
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
    const reusable = this.reusableMessengerFor(target, nextKey);
    if (reusable !== null) return reusable;
    // A closed session cannot restart. Acquiring its replacement evicts
    // the closed cache entry.
    this.releaseBinding(target.hostId);
    if (!isPoolHostDirectoryEntry(target)) {
      this.releaseHostBindings(target.hostId);
    }
    // Key the session by host and the request bearer's user. A separate
    // sign-in read can disagree during an identity change.
    const userId = authority.bearer.identity.userId;

    const built = buildRawHostMessengerForTarget({
      target,
      resolveTarget: this.resolveTarget,
      registrationOf: this.registrationOf,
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
    // Releasing the old binding or building this one can change the listing.
    if (authority.stillListed?.() === false) {
      built.remoteTransport.session.close();
      return null;
    }
    // A listener the build's sweep ran can dispatch through this messenger
    // and install this host's binding first. That binding is the current
    // one: this build's view is released unstarted, and the request goes
    // there, unless the computer registered again in between.
    const nested = this.remoteBindings.get(target.hostId);
    if (nested !== undefined) {
      built.remoteTransport.session.close();
      return nested.key === nextKey ? nested.transport.messenger : null;
    }
    built.remoteTransport.session.start();
    // Report the first open too, for queries that failed during the dial.
    const availability = this.subscribeRemoteAvailability(
      built.remoteTransport.session,
      target.hostId,
      nextKey,
    );
    this.remoteBindings.set(target.hostId, {
      target,
      key: nextKey,
      transport: built.remoteTransport,
      hasAccess: built.hasAccess,
      availability,
    });
    return built.messenger;
  }

  /**
   * A released session can stay warm. Detach immediately if it is ready,
   * even if it signalled recovery before this binding adopted it.
   *
   * During a first dial or reconnect, queries may still need one ready
   * event even if the session was ready earlier. Keep the listener until
   * that event, session close (including linger expiry), takeover by a
   * new binding for this host, auth reset or disposal.
   */
  private subscribeRemoteAvailability(
    session: IRemoteSession<Registry, HostStreamRpcRegistry>,
    hostId: string,
    transportKey: string,
  ): AvailabilitySubscription {
    const previousOrphanDetach = this.owedOrphanDetachByHost.get(hostId);
    if (previousOrphanDetach !== undefined) {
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
        detach();
      }
    });
    unsubscribeClosed = session.onClosed(() => {
      const fatal = session.terminalFatal();
      if (fatal !== null) {
        // Routine cache retirement or supersession must leave no verdict.
        // Store a fatal before invalidating. This is the last recovery
        // signal for useHostQuery's cached retryable error.
        //
        // Takeover detaches older listeners, so even a delayed fatal belongs
        // to the latest binding this messenger knows. Other consumers may
        // have a newer identity. A key change or readiness clears the verdict
        // before its ordinary TTL expires.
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
          // A late release must not reinsert a listener whose detach now
          // returns before map cleanup.
          return;
        }
        released = true;
        if (session.isReady()) {
          detach();
          return;
        }
        this.owedOrphanDetachByHost.set(hostId, detach);
      },
      detach,
    };
  }

  /**
   * On replacement, return the session to the warm cache and retain any
   * pending recovery. Auth reset and disposal use teardownRemoteTransport.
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
   * Check here even with a retry wrapper. The cache treats the acquiring
   * identity as newest, so a stale lease could supersede the live session.
   * Report an abort before dispatch. An invalid transport would show an
   * actionable failure for a request its owner abandoned.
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
   * Return the cached fatal without minting or dialing. Both the retry
   * wrapper and the Providers panel treat it as non-retryable. See
   * {@link terminalVerdictByHost} for expiry and the frozen exception.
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
      // A version, key or relay change can fix the failure before expiry.
      // A null key leaves the caller to reject the malformed entry.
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
   * After a top-up, allow retry once the list shows a thaw following a
   * confirmed freeze. Removal clears SANDBOX_FROZEN without confirmation.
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
 * Release preserves any pending recovery on replacement.
 * Detach removes the listener unconditionally on teardown.
 */
interface AvailabilitySubscription {
  readonly release: () => void;
  readonly detach: () => void;
}

interface RemoteBinding<Registry extends VersionedRpcRegistry> {
  readonly target: HostDirectoryEntry;
  readonly key: string;
  readonly transport: RemoteHostTransport<Registry, HostStreamRpcRegistry>;
  /** See `HostBindingAuthority.hasAccess`. */
  readonly hasAccess: () => boolean;
  readonly availability: AvailabilitySubscription;
}

/**
 * Only local and mock entries use this socket. Session binding rejects
 * unsupported kinds before they can receive a local bearer.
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
  // Exclude status so polling alone won't replace a healthy binding.
  // An ownership change replaces the binding, but each dial checks
  // sign-in eligibility against the current row.
  return [
    entry.hostId,
    entry.websocketUrl,
    entry.version ?? "",
    admittedHostKeyIdentity(entry.hostId, entry.publicKey, entry.pqPublicKey),
    entry.registrationRevision ?? "",
    entry.owner === null ? "" : `${entry.owner.kind}:${entry.owner.id}`,
  ].join(TRANSPORT_KEY_SEPARATOR);
}

export const defaultHostRpcRequestId: RequestIdProvider = () => uuidv4();
