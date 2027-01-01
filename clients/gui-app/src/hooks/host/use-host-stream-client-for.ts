import { canonicalHostStaticKey } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { hostGrantKey } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { useHostCredentialStatusStore } from "@/stores/host/host-credential-status-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import {
  toStreamDialUrl,
  WsStreamClient,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { authEpochFor } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import {
  acquireLocalStreamClient,
  LocalDiscoveryStreamClient,
} from "@traycer-clients/shared/host-transport/remote/local-fallback-stream-client";
import { UnusableRemoteIdentityError } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { LocalStreamAdmission } from "@traycer-clients/shared/host-transport/remote/local-stream-admission";
import { readHostSignIn } from "@traycer-clients/shared/host-transport/host-sign-in";
import { LocalCredentialProvisioner } from "@traycer-clients/shared/host-transport/remote/local-credential-provisioner";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import { DEFAULT_DIAL_TIMEOUT_MS } from "@traycer-clients/shared/host-transport/transport-config";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import {
  isPoolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  terminalFatalCodeOf,
  useFrozenSandboxRebuildPark,
} from "@/lib/host/frozen-sandbox-rebuild-park";
import { sandboxFreezeOf } from "@/lib/host/host-messenger";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createPoolHostTransport,
  createRemoteHostTransport,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { HostStatusDTO } from "@traycer/protocol/host/host-status";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type {
  BearerSourceProvider,
  OpenFrameBearerSource,
} from "@traycer-clients/shared/auth/bearer-source";
import {
  heldHostTokenBearerFor,
  hostTokenBearer,
  hostTokenStreamAuth,
  trackHostTokenMints,
} from "@traycer-clients/shared/auth/host-token-lease";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import {
  appHostDoorObserver,
  appStreamDoorObserver,
  noteHostTokenRefusal,
} from "@/lib/host/host-door-observer";
import { localDoorHostTokens } from "@/lib/host/local-door-host-tokens";
import {
  opensReleasedWay,
  releasedSignOnForLocalRow,
  processReleasedHosts,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import type { HostEndpointProvider } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { RemoteDialInterest } from "@traycer-clients/shared/host-transport/remote/remote-dial-demand";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  appHostCredentialMintFlow,
  noteHostCredentialState,
} from "@/lib/auth/host-credential-provisioning";
import {
  acquireHostStreamClient,
  type HostStreamClientLease,
} from "@/lib/host/host-stream-client-cache";
import { useCloudCapabilityRestored } from "@/hooks/host/use-cloud-capability-restored";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { getHostBindingSnapshot, useHostBinding } from "@/lib/host/runtime";
import { confirmRowWhenHidden } from "@/lib/host/hidden-window-row-confirm";
import { dialTraceFor } from "@/lib/host/dial-trace";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { onHostDoorRetry } from "@/lib/host/host-door-retry";
import { processReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { appServerClock } from "@/lib/clock/app-server-clock";
import { getGuiClientIdentity } from "@/lib/host/client-identity";
import {
  getWindowLineageId,
  nextPoolConnectionLineageId,
} from "@/lib/host/window-lineage";
import { appLogger } from "@/lib/logger";
import {
  recordStreamClientIdentity,
  recordStreamClientViewer,
} from "@/lib/host/stream-runtime-context";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  dialableHostEndpoint,
  hostTransportKey,
  remoteAwareOwnerIdentity,
  remoteRegistrationRevisionOf,
} from "@/lib/host/transport-key";
import {
  DEFAULT_INITIAL_BACKOFF_MS,
  DEFAULT_MAX_BACKOFF_MS,
  DEFAULT_OPEN_ACK_TIMEOUT_MS,
  DEFAULT_PING_INTERVAL_MS,
  DEFAULT_PONG_TIMEOUT_MS,
} from "@traycer-clients/shared/host-transport/transport-config";

const TRANSPORT_KEY_SEPARATOR = "\u0000";

const browserStreamWebSocketFactory = createWhatwgStreamWebSocketFactory();

/** A retired auth lease must not supersede a live cache identity. */
function localStreamMuxSourceUsable(source: OpenFrameBearerSource): boolean {
  try {
    return source.getBearerToken().length > 0;
  } catch {
    return false;
  }
}

/** A renderer-wide escape hatch; absent means the negotiated path is enabled. */
function localStreamMuxDisabled(): boolean {
  try {
    return (
      globalThis.localStorage.getItem("traycer:disable-local-stream-mux") !==
      null
    );
  } catch {
    return false;
  }
}

/**
 * Inert placeholder satisfying `RemoteHostDirectoryEntry.remoteStatus`'s shape
 * requirement where a caller only has the primitive transport identity
 * (hostId/websocketUrl/publicKey) on hand, not a live status DTO. Never read
 * by `buildHostStreamClient` - only `isRemoteHostDirectoryEntry`'s structural
 * check needs it to be present.
 */
const PLACEHOLDER_REMOTE_STATUS: HostStatusDTO = {
  // `unknown`, not `offline`: this value is never rendered, but if it ever
  // leaked to a status surface it must not assert something we did not learn.
  // We are here precisely because the caller had no status DTO to hand.
  connectivity: "unknown",
  viewerReachability: "unknown",
  clientCloud: "ok",
  updateState: "current",
  appVersion: null,
  lastSeenAt: null,
};

function remotePublicKeyOf(target: HostDirectoryEntry | null): string | null {
  return target !== null && isRemoteHostDirectoryEntry(target)
    ? target.publicKey
    : null;
}

function remotePqPublicKeyOf(target: HostDirectoryEntry | null): string | null {
  return target !== null && isRemoteHostDirectoryEntry(target)
    ? target.pqPublicKey
    : null;
}

export interface HostStreamClientBinding {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  /**
   * The remote-aware owner identity (`remoteAwareOwnerIdentity`, R-1) this
   * binding's `client` was built for - hostId + userId, plus, for a remote
   * host, its public key + relay attach URL. NOT the dialability-only
   * `hostTransportKey` - a caller comparing this across renders to decide
   * "is this still the same owned session" must see a remote public-key
   * rotation as a distinct value, or it would silently misuse a stale
   * session.
   */
  readonly transportKey: string;
  /**
   * Opt-in transport lease (image-preview coalescing).
   *
   * A caller that hands `client` to a consumer outliving this hook instance -
   * a stream a sibling instance also reads from - must `pin()` it first and
   * `unpin()` exactly when that consumer's OWN need for it ends. **A pinned
   * transport must outlive every shared subscription opened through it; the
   * underlying close defers until the reference count reaches zero**, whether
   * that happens before or after this hook instance's own unmount.
   *
   * These are `retain`/`release` on the shared cache entry backing `client`
   * (`host-stream-client-cache.ts`), NOT a private count beside it, so the
   * sentence above holds ACROSS surfaces rather than within one instance.
   * `client` is no longer transient-per-instance either: a second surface
   * naming the same host holds this same object.
   *
   * A caller that never pins is unaffected. This hook holds exactly one
   * reference of its own, so its unmount still closes the client immediately -
   * unless another surface on the same host is holding it, which is the case
   * that used to open a duplicate transport instead.
   */
  readonly pin: () => void;
  readonly unpin: () => void;
}

/**
 * The lease as a `StreamRuntimeBinding.retain`: pin now, hand back a release
 * that is safe to call more than once.
 *
 * The idempotence is the whole point of the wrapper. `unpin` is a decrement,
 * so a consumer whose teardown can run twice - a React cleanup replayed under
 * StrictMode, a run that errors and is then unmounted - would return a
 * reference it never took and close a transport its siblings are still
 * reading from.
 */
export function streamTransportRetain(
  binding: HostStreamClientBinding,
): () => () => void {
  return () => {
    binding.pin();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      binding.unpin();
    };
  };
}

export function hostStreamTransportKeyFor(
  target: HostDirectoryEntry | null,
  userId: string | null,
): string | null {
  // Reuse the canonical transport key so this one stays in lockstep with the
  // app-wide `HostStreamProvider`'s and cannot drift. `null` is "nothing to
  // dial". Token rotation is handled live by the `bearer` closure and
  // intentionally does NOT move the key.
  const transport = hostTransportKey(target);
  if (transport === null || userId === null) {
    return null;
  }
  return ["host-stream", userId, transport].join(TRANSPORT_KEY_SEPARATOR);
}

/**
 * `opensReleasedWay` of `hostId`'s row in the app's in-memory directory, read
 * on every call: a stream session redials on its own, long before a render
 * could rebuild it from a changed row. No row, no sign-in.
 */
function liveOpensReleasedWay(hostId: string, userId: string): () => boolean {
  return () => {
    const row = getHostBindingSnapshot()?.directory.findById(hostId) ?? null;
    return row !== null && opensReleasedWay(row, userId);
  };
}

/**
 * This machine's host's row in the app's in-memory directory, read on every
 * ask; the row the client was built from while the app holds no directory.
 */
function liveLocalRow(
  target: HostDirectoryEntry,
): () => HostDirectoryEntry | null {
  return () => {
    const directory = getHostBindingSnapshot()?.directory;
    return directory === undefined ? target : directory.findById(target.hostId);
  };
}

/** What {@link buildHostStreamClient} builds a host's stream client from. */
export interface HostStreamClientBuildParams {
  readonly dialDemand?: RemoteDialInterest;
  readonly target: HostDirectoryEntry;
  readonly endpoint: HostEndpointProvider;
  readonly bearer: BearerSourceProvider;
  /**
   * The session's cloud verdict, read live. It gates the remote session's
   * attach-grant mint (see `CreateRemoteTransportOptions.cloudAuthorized`) and
   * is asserted to the host on every branch's open frame. A parameter rather
   * than an ambient store read for the same reason as the messenger builder's:
   * this is the seam tests construct through.
   */
  readonly cloudAuthorized: () => boolean;
  readonly authnBaseUrl: string;
  /**
   * Reached only when authn refuses the sign-in token on a mint; a host's refusal never starts it.
   */
  readonly auth: StreamAuthRevalidator | null;
  readonly hostTokens: HostTokenSource;
  /**
   * The signed-in user this transport is built for: part of the shared
   * `(hostId, userId)` remote-session cache key (S1) on the remote and pool
   * branches, and the user the local client answers for
   * (`WsStreamClientOptions.userId`).
   */
  readonly userId: string;
  /**
   * Whether the caller can safely replay a subscription when a local
   * carrier moves or a remote or pool session wakes. Durable streams can
   * re-snapshot. A one-shot operation must never be started twice.
   */
  readonly proactiveWakeEligible: boolean;
  // Whether to eagerly `start()` the remote session (warm-connect). Owned-
  // lifetime callers (`openDurableStreamTransport`, one-shot) pass `true`.
  // Render-path callers (`useHostStreamClientBindingFor`, `HostStreamProvider`)
  // pass `false` and instead build inside a `useEffect` (not a `useMemo` - see
  // those hooks' doc comments: under S1's shared `(hostId, userId)` session
  // cache, a `useMemo` factory that React invokes more than once per commit
  // would leave a discarded run's acquired reference on the shared session
  // permanently un-released, since only an effect's cleanup is guaranteed to
  // pair with exactly the committed acquire). `start()` is idempotent and
  // `subscribe()` lazily starts, so a caller that never eager-starts still
  // connects on first use.
  readonly autoStart: boolean;
  /**
   * Long-lived local surfaces follow their own user's token for their own
   * host on every open session; a local one-shot does not.
   */
  readonly watchHostTokens: boolean;
}

/**
 * The shared `(hostId, userId)` session transport behind a pool or remote
 * target (`"not-shared"` for a local or mock one, which has none), or `null`
 * when it is refused before any dial.
 */
function buildSharedSessionTransport(
  params: HostStreamClientBuildParams,
):
  | RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>
  | "not-shared"
  | null {
  if (isPoolHostDirectoryEntry(params.target)) {
    // The server pool: the remote session on a direct leg, never the plain
    // per-socket client below. Its credentials are fixed by the entry's kind.
    const poolTransport = createPoolHostTransport<
      HostRpcRegistry,
      HostStreamRpcRegistry
    >({
      entry: params.target,
      userId: params.userId,
      bearer: params.bearer,
      cloudAuthorized: params.cloudAuthorized,
      auth: params.auth,
      clock: appServerClock,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: browserStreamWebSocketFactory,
      requestId: uuidv4,
      clientIdentity: getGuiClientIdentity(),
      windowLineageId: nextPoolConnectionLineageId,
      proactiveWakeEligible: params.proactiveWakeEligible,
      // The task card names what opens a task the cloud cannot.
      readsTaskUnavailable: true,
      ...dialTraceFor(params.target.hostId, "pool"),
    });
    if (poolTransport === null) return null;
    if (params.autoStart) {
      poolTransport.session.start();
    }
    return poolTransport;
  }
  if (params.target.kind === "remote") {
    // Fail closed: an incomplete remote row (no public key / no relay url)
    // must never fall through to the plain-WS branch below - that would dial
    // a relay attach URL without the Noise-NK transport.
    if (
      !isRemoteHostDirectoryEntry(params.target) ||
      params.target.websocketUrl === null
    ) {
      return null;
    }
    const registration = getHostBindingSnapshot()?.directory.registrationOf(
      params.target,
    );
    if (registration === null) return null;

    const remoteTransport = createRemoteHostTransport<
      HostRpcRegistry,
      HostStreamRpcRegistry
    >({
      ...(params.dialDemand && { dialDemand: params.dialDemand }),
      hostId: params.target.hostId,
      userId: params.userId,
      relayAttachUrl: params.target.websocketUrl,
      authnBaseUrl: params.authnBaseUrl,
      hostPublicKey: params.target.publicKey,
      hostPqPublicKey: params.target.pqPublicKey,
      registration,
      bearer: params.bearer,
      hostTokens: params.hostTokens,
      opensReleasedWay: liveOpensReleasedWay(
        params.target.hostId,
        params.userId,
      ),
      // The same confirmation the runtime messenger passes: whichever consumer
      // builds this `(hostId, userId)` session first sets it for all.
      confirmRowBeforeSignIn: confirmRowWhenHidden(
        () => getHostBindingSnapshot()?.directory ?? null,
      ),
      door: appHostDoorObserver(params.target.hostId),
      // The same as the runtime messenger: the first builder of this session sets these.
      showsNobodySignedIn: true,
      showsLocalRecordStalled: true,
      takesOwnDeleteVerdict: true,
      readsProfileRefusalCodes: true,
      onState: noteHostTokenRefusal,
      cloudAuthorized: params.cloudAuthorized,
      auth: params.auth,
      // The same app-wide verdict the local branch passes below. A wrong wall
      // clock wedges a remote session identically - it is the machine's clock,
      // not the host's - and a user connected across a relay is the one least
      // placed to guess why nothing works.
      clock: appServerClock,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: browserStreamWebSocketFactory,
      requestId: uuidv4,
      evidence: transportEvidenceRelay,
      clientIdentity: getGuiClientIdentity(),
      windowLineageId: getWindowLineageId,
      proactiveWakeEligible: params.proactiveWakeEligible,
      ...dialTraceFor(params.target.hostId, "host-stream"),
    });
    if (remoteTransport === null) return null;
    if (params.autoStart) {
      remoteTransport.session.start();
    }
    return remoteTransport;
  }
  return "not-shared";
}

/**
 * Constructs a per-host stream client with the standard dial/heartbeat
 * timings - the single place those timings live, shared by the app-wide
 * `HostStreamProvider`, the transient per-tab binding hook below, and the
 * session-owned durable transport (`openDurableStreamTransport`). Non-hook so
 * it can be called wherever a stream transport must be OWNED for a non-React
 * lifetime.
 *
 * Remote hosts share a Noise-NK mux session with RPC. Incomplete relay
 * rows or invalid public keys yield null. Pool hosts use a direct session.
 * Only local and mock targets can use the plain socket client, which reads
 * the endpoint on each dial to follow respawns. A null sign-in recovery
 * handler disables that route for one-shot streams.
 *
 * `bearer` is read live on each (re)dial for both branches so a credential
 * rotation is reflected.
 */
export function buildHostStreamClient(
  params: HostStreamClientBuildParams,
): IHostStreamClient<HostStreamRpcRegistry> | null {
  if (hostDirectoryEntryNeedsUpdate(params.target, MINIMUM_HOST_VERSION))
    return null;
  const shared = buildSharedSessionTransport(params);
  if (shared !== "not-shared") {
    const client = shared?.streamClient ?? null;
    if (client !== null) {
      recordStreamClientViewer(client, params.userId);
      recordStreamClientIdentity(
        client,
        remoteAwareOwnerIdentity(params.target, params.userId),
      );
    }
    return client;
  }
  // An allowlist, not a fall-through: the plain per-socket client presents
  // the host-only token to its named endpoint. Only local socket kinds reach
  // it.
  if (params.target.kind !== "local" && params.target.kind !== "mock") {
    return null;
  }

  const hostId = params.target.hostId;
  const localTokens = trackHostTokenMints(
    localDoorHostTokens(params.hostTokens),
    processReleasedHosts,
  );
  const heldBearer = heldHostTokenBearerFor(localTokens);
  const hostBearer = hostTokenBearer(
    localTokens,
    params.bearer,
    hostId,
    noteHostTokenRefusal,
  );
  const released = releasedSignOnForLocalRow(
    liveLocalRow(params.target),
    hostId,
    params.userId,
    params.bearer,
    params.auth,
    localTokens,
    processReleasedHosts,
  );
  const streamAuth = hostTokenStreamAuth(
    {
      tokens: localTokens,
      hosts: processReleasedHosts,
      currentUserId: () => params.bearer()?.identity.userId ?? null,
      hostId,
      signInRecovery: params.auth,
      onState: noteHostTokenRefusal,
      now: Date.now,
    },
    appStreamDoorObserver,
  );
  // A mint reports only while a session that asked for it is open (the client
  // passes each session as the caller): a longer-lived surface's own next dial
  // asks again.
  const makeLegacy = (): WsStreamClient<HostStreamRpcRegistry> =>
    new WsStreamClient<HostStreamRpcRegistry>({
      registry: hostStreamRpcRegistry,
      onEarlyExit: (fields) => appLogger.info("[stream] early exit", fields),
      // THE SAME READ THE REMOTE BRANCH ABOVE IS GIVEN, now honoured on the local
      // leg too. It was previously consulted only for the remote attach-grant
      // mint, which made "local, and therefore indifferent to cloud
      // authorization" true of the transport and false of the host behind it: the
      // host registers this connection's context as live, and its background
      // workers spend on that context for work no client asked for. So the local
      // socket asserts the verdict on its open frame and pushes changes through
      // `cloudVerdictUpdate`, exactly as the remote session does.
      cloudAuthorized: params.cloudAuthorized,
      // Named, so this client can seed its stream-method support from what an
      // earlier handshake with the SAME host already computed instead of probing
      // for it again. The Epic's client is minted per session, so before this the
      // answer was re-derived - and paid for with a serial lane probe - on every
      // Epic open. See `stream-method-support-registry.ts`.
      hostId,
      endpoint: params.endpoint,
      bearer: hostBearer,
      ...(params.watchHostTokens && params.target.kind === "local"
        ? {
            probeToken: {
              heldRefused: () => localTokens.heldRefused(params.userId, hostId),
              ready: (signIn) => heldBearer(hostId, signIn) !== null,
            },
          }
        : {}),
      releasedSignOn: released,
      // The user every owner builds this client for: the tile cache key, the
      // app-wide stream's effect dependency, the transport key at open.
      userId: params.userId,
      // A refused open ran nothing, so a one-shot recovers too; `params.auth === null`
      // keeps it from starting the sign-in's recovery.
      ...streamAuth,
      // App-wide for the same reason the mint flow below is: the wall clock is a
      // property of the machine, so every stream in the renderer parks and
      // resumes on ONE verdict. Without it, a bearer that reads "expired" only
      // because the clock is hours off walks this session to `goTerminal` with a
      // diagnosis that blames the credential.
      clock: appServerClock,
      // Always the app-wide flow, never a per-caller one: the renderer holds
      // several clients against one host, and the shared module is what keeps
      // that from becoming several concurrent mints revoking each other. It
      // resolves `unavailable` until the provisioning provider is mounted, so
      // dev shells and tests are unaffected.
      hostCredentialMint: appHostCredentialMintFlow,
      // Status informs Overview only. A report has no credential provenance,
      // so the app-wide adoption claim still expires only on its TTL.
      onHostCredentialState: (hostId, state) => {
        noteHostCredentialState(hostId, state);
        useHostCredentialStatusStore
          .getState()
          .report(hostId, state, params.userId, null);
      },
      // The LOCAL host's long-lived connection, so this is the leg that hears a
      // restart tombstone from a local host restarted by somebody other than
      // this app - a `traycer host restart` on the box, an update install. The
      // remote branch above reports through the same relay via its mux session.
      evidence: transportEvidenceRelay,
      webSocketFactory: browserStreamWebSocketFactory,
      dialTimeoutMs: DEFAULT_DIAL_TIMEOUT_MS,
      openAckTimeoutMs: DEFAULT_OPEN_ACK_TIMEOUT_MS,
      pingIntervalMs: DEFAULT_PING_INTERVAL_MS,
      pongTimeoutMs: DEFAULT_PONG_TIMEOUT_MS,
      initialBackoffMs: DEFAULT_INITIAL_BACKOFF_MS,
      maxBackoffMs: DEFAULT_MAX_BACKOFF_MS,
      clientIdentity: getGuiClientIdentity(),
      showsLocalRecordStalled: true,
      // Its task tabs close on their own delete's answer: see `EpicAccessCoordinator`.
      takesOwnDeleteVerdict: true,
    });
  const legacy = makeLegacy();
  const source = params.bearer();
  let client: IHostStreamClient<HostStreamRpcRegistry> = legacy;
  if (
    params.target.kind === "local" &&
    source !== null &&
    source.identity.userId === params.userId &&
    localStreamMuxSourceUsable(source) &&
    !localStreamMuxDisabled()
  ) {
    const row = liveLocalRow(params.target);
    const currentLocalGeneration = (): string =>
      [
        processReleasedHosts.currentInstance(hostId).observed ?? "unobserved",
        params.endpoint()?.websocketUrl ?? "",
      ].join(TRANSPORT_KEY_SEPARATOR);
    client = new LocalDiscoveryStreamClient({
      legacy,
      replaySafe: params.proactiveWakeEligible,
      subscribeInstanceChange: (listener) =>
        processReleasedHosts.subscribeInstanceChange(hostId, listener),
      currentInstance: () => processReleasedHosts.currentInstance(hostId),
      isCurrentInstance: (instance) => processReleasedHosts.isCurrent(instance),
      currentVersion: () => row()?.version ?? null,
      createMux: () => {
        // Read fresh at `createMux` call time, not `source` above: a pinned
        // discovery client (cached across a sign-out/sign-in of the same
        // user) can make its first mux acquire long after `source` was
        // current, and acquiring with a stale epoch can supersede the
        // carrier a later, live epoch already opened. The SAME read also
        // seeds `live()` below: keying the cache on one bearer while a
        // carrier's own liveness is pinned to a different, already-stale
        // one would install a carrier that is dead from the moment every
        // future owner of that cache key borrows it.
        // No fallback to `source` here: `live()` below compares against a
        // FRESH `params.bearer()` read, so an acquire keyed to the stale
        // build-time `source` would never equal it again and the carrier
        // would be dead on arrival for every owner of its cache key.
        const bearerAtAcquire = params.bearer();
        // The bearer and the user id it belongs to, from that SAME read:
        // a client whose closures survived long enough to read another
        // user's live bearer - or no live bearer at all - must acquire
        // nothing with it, whatever the epoch says - `muxClient()` catches
        // this and falls back to legacy for this one attempt, with no latch
        // and no retry of its own.
        if (
          bearerAtAcquire === null ||
          bearerAtAcquire.identity.userId !== params.userId
        )
          throw new UnusableRemoteIdentityError(
            "local mux acquire found no live bearer for the user this client was bound to",
          );
        // The live process instance and dial address, read now: a restart
        // or an address move must mint a new cache key - and supersede the
        // old entry, see `RemoteSessionIdentity.localGeneration` - so a new
        // owner cannot adopt a carrier whose closures still answer for the
        // departed instance.
        const localGeneration = currentLocalGeneration();
        const instance = processReleasedHosts.currentInstance(hostId);
        const sameGeneration = (): boolean =>
          processReleasedHosts.isCurrent(instance) &&
          currentLocalGeneration() === localGeneration;
        const client = acquireLocalStreamClient<
          HostRpcRegistry,
          HostStreamRpcRegistry
        >(
          {
            context: null,
            hostId,
            userId: params.userId,
            hostPublicKey: "",
            hostPqPublicKey: null,
            relayAttachUrl: "local-stream",
            authRecovery: params.auth === null ? "terminal" : "revalidate",
            authEpoch: authEpochFor(bearerAtAcquire),
            openAuth: "local-host",
            localGeneration,
          },
          { proactiveWakeEligible: params.proactiveWakeEligible },
          makeLegacy(),
          false,
          (
            onLegacyRequired,
            _hasObserver,
            identityCurrent,
            mayFinishLocalWork,
          ) => {
            let closed = false;
            let session: RemoteSession<
              HostRpcRegistry,
              HostStreamRpcRegistry
            > | null = null;
            const sameAccount = (): boolean =>
              !closed &&
              params.bearer() === bearerAtAcquire &&
              bearerAtAcquire.identity.userId === params.userId;
            const live = (): boolean =>
              sameAccount() && identityCurrent() && sameGeneration();
            let currentOpening: (() => boolean) | null = null;
            const evidence = transportEvidenceRelay.localSessionEvidence(
              () => currentOpening?.() === true,
            );
            const endOpening = () => {
              if (currentOpening === null) return;
              useHostCredentialStatusStore
                .getState()
                .clear(hostId, currentOpening);
              currentOpening = null;
              evidence.endOpening();
            };
            const admission = new LocalStreamAdmission({
              hostId,
              userId: params.userId,
              endpoint: params.endpoint,
              bearer: hostBearer,
              currentUserId: () => params.bearer()?.identity.userId ?? null,
              released,
              auth: streamAuth.auth(live),
              allowAdmittedRecovery: params.auth !== null,
              door: streamAuth.door,
              isCurrent: live,
              mayFinishLocalWork: () =>
                sameAccount() &&
                mayFinishLocalWork() &&
                localStreamMuxSourceUsable(bearerAtAcquire),
            });
            const provisioner = new LocalCredentialProvisioner({
              hostId,
              liveMint: () => (live() ? appHostCredentialMintFlow : null),
              isCurrent: live,
              schedule: (callback, delayMs) => {
                const timer = setTimeout(callback, delayMs);
                return () => clearTimeout(timer);
              },
              send: (credential, mayWrite) =>
                session?.pushHostCredentialProvision(credential, mayWrite) ??
                Promise.resolve(false),
            });
            session = new RemoteSession({
              hostId,
              localUrl: () => {
                const endpoint = params.endpoint();
                return endpoint?.hostId === hostId &&
                  endpoint.websocketUrl !== null
                  ? toStreamDialUrl(endpoint.websocketUrl)
                  : null;
              },
              onLocalEarlyExit: (fields) => {
                // The generation already contains this carrier's original
                // address. Compare only that part, even if the PID changed.
                const endpoint = params.endpoint();
                const original = localGeneration.slice(
                  localGeneration.indexOf(TRANSPORT_KEY_SEPARATOR) + 1,
                );
                appLogger.info("[stream] local carrier early exit", {
                  ...fields,
                  lane: "local-mux",
                  endpointSame:
                    endpoint?.hostId === hostId &&
                    endpoint.websocketUrl === original,
                });
              },
              auth: admission.auth,
              prepareOpen: async (...args) => {
                const open = await admission.prepareOpen(...args);
                if (!open) return null;
                currentOpening = open.mayContinue;
                return {
                  ...open,
                  onEnded: () => {
                    if (currentOpening === open.mayContinue) endOpening();
                    open.onEnded();
                  },
                };
              },
              onLegacyRequired,
              onHostCredentialState: (
                state,
                canProvision,
                sessionId,
                signInState,
              ) => {
                admission.noteCredentialState(state);
                noteHostCredentialState(hostId, state);
                if (currentOpening !== null)
                  useHostCredentialStatusStore
                    .getState()
                    .report(hostId, state, params.userId, {
                      opening: currentOpening,
                      canProvision,
                    });
                provisioner.observe(state, canProvision);
                const signedIn = readHostSignIn(
                  signInState ?? state,
                  canProvision,
                );
                if (signedIn !== null)
                  evidence.reportHostSignIn(hostId, sessionId, {
                    userId: params.userId,
                    signedIn,
                  });
              },
              cloudAuthorized: () => live() && params.cloudAuthorized(),
              showsNobodySignedIn: false,
              showsLocalRecordStalled: true,
              takesOwnDeleteVerdict: true,
              clock: appServerClock,
              rpcRegistry: hostRpcRegistry,
              streamRegistry: hostStreamRpcRegistry,
              webSocketFactory: browserStreamWebSocketFactory,
              requestId: uuidv4,
              evidence,
              clientIdentity: getGuiClientIdentity(),
              livenessProbe: null,
              ...dialTraceFor(hostId, "host-stream"),
            });
            session.onClosed(() => {
              closed = true;
              endOpening();
              provisioner.close();
            });
            return session;
          },
        );
        return {
          client,
          isCurrent: () =>
            (client.isIdentityCurrent?.() ?? true) &&
            params.bearer() === bearerAtAcquire &&
            sameGeneration(),
        };
      },
    });
  }
  if (params.watchHostTokens) {
    const stopWatching = params.hostTokens.subscribe((change) => {
      if (change.userId === params.userId && change.hostId === hostId)
        client.notifyBearerRotated();
    });
    client.onClosed(stopWatching);
  }
  recordStreamClientViewer(client, params.userId);
  recordStreamClientIdentity(
    client,
    remoteAwareOwnerIdentity(params.target, params.userId),
  );
  return client;
}

/**
 * Brings the shared `(hostId, userId)` session a pool or remote target's
 * streams ride on to the end of one attach attempt, without subscribing to
 * anything: one `host.status` is parked on it until the attempt ends. Its
 * `openAck` records the host's stream versions before the parked request is
 * released, so once this settles the negotiated-stream-version registry says
 * what a subscribe on that host would negotiate, or still says nothing.
 *
 * The attempt's own ends settle it: the session's ready boundary, the attempt
 * dropping, a terminal fatal, a close, the host detaching, or `signal`
 * aborting (the caller reads its own signal to tell that end apart). The
 * parked request is cancelled once the attempt has ended: its answer is never
 * waited for. A session already
 * terminal is not asked. `"not-shared"` for a local or mock target, whose
 * per-socket client handshakes only on a subscribe; nothing is opened for it.
 * The session is acquired as the tile would acquire it and released at once,
 * so it lingers warm for the tile that follows.
 */
export async function settleSharedSessionAttempt(
  params: HostStreamClientBuildParams,
  signal: AbortSignal,
): Promise<"settled" | "not-shared"> {
  if (hostDirectoryEntryNeedsUpdate(params.target, MINIMUM_HOST_VERSION)) {
    return "settled";
  }
  const shared = buildSharedSessionTransport({ ...params, autoStart: true });
  if (shared === "not-shared") return "not-shared";
  if (shared === null) return "settled";
  const { session } = shared;
  // Carries the parked request: aborted with the caller's signal, and once
  // the attempt has ended, so a request still in flight is not waited on.
  const request = new AbortController();
  const abortRequest = (): void => {
    request.abort();
  };
  signal.addEventListener("abort", abortRequest);
  try {
    if (
      signal.aborted ||
      session.isClosed() ||
      session.terminalFatal() !== null ||
      session.isReady()
    ) {
      return "settled";
    }
    await new Promise<void>((resolve) => {
      // The ready boundary is the attempt's success: `openAck` has recorded
      // the stream versions by then. The parked request's settling is every
      // other end (the attempt dropping, a terminal fatal, a close, the host
      // detaching, the caller aborting); its answer is not waited for.
      const stopWatchingReady = session.subscribeAvailabilityRecovered(() => {
        resolve();
      });
      void session
        .sendUnary(
          "host.status",
          {},
          null,
          request.signal,
          null,
          undefined,
          false,
          null,
        )
        .catch(() => undefined)
        .finally(() => {
          resolve();
        });
      request.signal.addEventListener("abort", stopWatchingReady);
    });
    return "settled";
  } finally {
    signal.removeEventListener("abort", abortRequest);
    request.abort();
    shared.streamClient.close("shared-session-attempt-settled");
  }
}

/**
 * Builds a `WsStreamClient` that opens streams against a CHOSEN host (the
 * per-tab host binding) WITHOUT touching the app-wide active-host stream
 * transport (`HostStreamProvider`). Powers the durable per-tab chat and
 * terminal streams as well as the transient Settings ▸ Worktrees
 * `worktree.deleteBatchByPath` stream.
 *
 * `auth` is the stream-side recovery that durable consumers MUST pass (via
 * `useStreamAuthRevalidator`): on an `UNAUTHORIZED` open-frame rejection the
 * client revalidates the credential and reconnects instead of going terminal -
 * the same recovery the app-wide epic stream uses. Pass `null` ONLY for
 * genuinely short-lived one-shot streams (worktree delete), where a terminal
 * auth rejection is the desired outcome. Callers must pass a referentially
 * stable `auth` (the hook returns one) so it does not churn the client memo.
 *
 * The bearer reads live from the binding's client's `RequestContext` (auth is
 * per-user, valid across hosts) so a credential-lease rotation is reflected.
 * The BINDING's client, not `useHostClient()`, deliberately: everything this
 * hook needs is the transport identity (request context, user id, bearer
 * rotation), which every requester binds to the same underlying client - and
 * `useHostClient()` returns a requester re-minted whenever the effective host
 * moves. Including it in the build effect would re-dial every stream client
 * on failover, even for unrelated hosts. The notifications provider would
 * treat the local host's new instance as a respawn and wipe its replica.
 * Returns `null` when there is no target, no authenticated request context, or
 * no bound user - including transiently on first mount and right after a
 * dependency change, until the acquire effect below commits (see that
 * effect's doc comment for why the build lives there, not in a memo).
 * Callers should treat the authenticated transport identity (+ auth
 * revalidator) as what identifies "the same stream", not the `target` object
 * identity, so a directory refresh that allocates a fresh but equivalent
 * entry does not tear down an active stream session.
 */
export function useHostStreamClientBindingFor(
  observedTarget: HostDirectoryEntry | null,
  auth: StreamAuthRevalidator | null,
): HostStreamClientBinding | null {
  return useHostStreamClientBindingWithDemand(observedTarget, auth, undefined);
}

interface LeasedBinding extends HostStreamClientBinding {
  readonly grant: string | null;
}

function isWithheld(row: HostDirectoryEntry | null): boolean {
  return row?.withheld === true;
}

/** A row's owner and access as plain values, which an effect can compare. */
function grantPartsOf(row: HostDirectoryEntry | null): {
  readonly ownerKind: HostOwnerPrincipal["kind"] | null;
  readonly ownerId: string | null;
  readonly access: number | undefined;
} {
  const owner = row?.owner ?? null;
  return {
    ownerKind: owner?.kind ?? null,
    ownerId: owner?.id ?? null,
    access: row?.access,
  };
}

/** Whether the directory admits this very row now. Where none is kept, yes. */
function isAdmittedNow(row: HostDirectoryEntry): boolean {
  return getHostBindingSnapshot()?.directory.registrationOf(row) !== null;
}

/** A client belongs to the grant it was leased under, from the first render. */
function bindingUnder(
  held: LeasedBinding | null,
  grant: string | null,
): HostStreamClientBinding | null {
  return held !== null && held.grant === grant ? held : null;
}

/** The principal a dialed row names. Its display name plays no part in it. */
function dialOwner(
  kind: HostOwnerPrincipal["kind"] | null,
  id: string | null,
): HostOwnerPrincipal | null {
  if (kind === null || id === null) return null;
  return kind === "user" ? { kind, id } : { kind, id, name: "" };
}

/** The remote row a lease dials, from the plain values its effect compares. */
function fabricatedRemoteRow(parts: {
  readonly hostId: string;
  readonly websocketUrl: string;
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly revision: string | null;
  readonly owner: HostOwnerPrincipal | null;
  readonly access: number | undefined;
}): RemoteHostDirectoryEntry {
  return {
    hostId: parts.hostId,
    label: parts.hostId,
    kind: "remote",
    websocketUrl: parts.websocketUrl,
    version: null,
    transportDialability: "dialable",
    publicKey: parts.publicKey,
    pqPublicKey: parts.pqPublicKey,
    ...(parts.revision !== null && { registrationRevision: parts.revision }),
    remoteStatus: PLACEHOLDER_REMOTE_STATUS,
    // Fabricated endpoint, not a directory verdict: never in fuse grace.
    relayFuseGrace: false,
    owner: parts.owner,
    ...(parts.access !== undefined && { access: parts.access }),
    sandbox: null,
  };
}

export function useHostStreamClientBindingWithDemand(
  observedTarget: HostDirectoryEntry | null,
  auth: StreamAuthRevalidator | null,
  dialDemand: RemoteDialInterest | undefined,
): HostStreamClientBinding | null {
  const runtimeBinding = useHostBinding();
  if (runtimeBinding === null) {
    throw new Error(
      "useHostStreamClientBindingFor requires a HostRuntimeProvider",
    );
  }
  const globalClient = runtimeBinding.hostClient;
  const { authnBaseUrl, hostTokens } = useRunnerHost();
  // `null` when signed out or the credential lease was released - the
  // "no bound user" / "no auth" gate.
  const userId = useRequestContextUserId(globalClient);
  const target = useHeldHostEntry(observedTarget, userId);
  // A client that closed meanwhile is built again once the row is admitted.
  const withheld = isWithheld(observedTarget);
  const endpointHostId = target?.hostId ?? null;
  const endpointWebsocketUrl = target?.websocketUrl ?? null;
  const endpointKind = target?.kind ?? null;
  const endpointVersion = target?.version ?? null;
  const offeredPublicKey = remotePublicKeyOf(target);
  const endpointPublicKey =
    offeredPublicKey === null ? null : canonicalHostStaticKey(offeredPublicKey);
  const endpointPqPublicKey = remotePqPublicKeyOf(target);
  const endpointRevision = remoteRegistrationRevisionOf(target);
  const {
    ownerKind: endpointOwnerKind,
    ownerId: endpointOwnerId,
    access: endpointAccess,
  } = grantPartsOf(target);
  const grant = hostGrantKey(target);
  // Null while nothing can be dialed; otherwise the user, the host, its
  // address, its owner and its registration.
  const dialKey = hostStreamTransportKeyFor(target, userId);

  const [leased, setBinding] = useState<LeasedBinding | null>(null);
  const binding = bindingUnder(leased, grant);
  const [rebuildNonce, setRebuildNonce] = useState(0);
  // A frozen sandbox refuses every fresh session's grant, so its close parks
  // the rebuild until the list shows the sandbox thawed or gone.
  const { parkIfFrozen, releases: frozenParkReleases } =
    useFrozenSandboxRebuildPark(sandboxFreezeOf(target));
  const teardownInProgressRef = useRef(false);
  // This hook instance's ONE reference on the shared client.
  const heldLeaseRef = useRef<HostStreamClientLease | null>(null);
  // The client closes here only if nothing else still holds it: neither a
  // sibling surface on the same host nor an outstanding `pin()`, which closes
  // it at its `unpin()` instead.
  const releaseHeldLease = useCallback((): void => {
    const held = heldLeaseRef.current;
    if (held === null) return;
    heldLeaseRef.current = null;
    teardownInProgressRef.current = true;
    held.release();
    teardownInProgressRef.current = false;
  }, []);
  // Same rebuild pacing the app-wide `HostStreamProvider` runs, and needed here
  // MORE than there: that provider follows the active host, while this hook
  // dials whichever machine its caller names - a per-tab binding, or a host
  // somebody picked out of a list and whose selection PERSISTS. An older host
  // or an incompatible protocol closes every fresh dial the
  // same way, and without backoff that is a mint/dial/handshake loop running
  // for as long as the selection stands, with nothing on screen to explain it.
  // Same engine, same reason as the app-wide provider: the policy is the
  // registry's, the pacer is this hook instance's (its client retargets
  // whenever its caller names another host, and `markBuilt` clears the streak
  // on that identity change).
  const [rebuildBackoff] = useState(() =>
    processReconnectEngine().createRebuildPacer(),
  );

  // The only release on a change of props, and the unmount's: it lists exactly
  // what makes a DIFFERENT client - the transport's identity, its owner, and
  // the objects the client closed over. A row that moved in any other field
  // (its version, the owner's name, the sandbox facts) keeps the lease, so no
  // metadata refresh can close a live stream: the client captured none of them,
  // and what an `OPEN` presents is a live read of the row. Declared
  // before the build effect; React runs its cleanup before either body, so a
  // changed identity is released and then acquired in one commit.
  useEffect(
    () => releaseHeldLease,
    [
      auth,
      authnBaseUrl,
      dialDemand,
      dialKey,
      endpointPublicKey,
      endpointPqPublicKey,
      globalClient,
      hostTokens,
      releaseHeldLease,
    ],
  );

  // Acquire in a committed effect. A discarded render could leak a reference
  // to the shared session because its cleanup would never run.
  useEffect(() => {
    if (
      dialKey === null ||
      endpointHostId === null ||
      endpointWebsocketUrl === null ||
      endpointKind === null ||
      userId === null
    ) {
      setBinding(null);
      return;
    }
    // Still the client for this identity: a new version or a rebuild request
    // replaces a client that has CLOSED, and only hurries one that is waiting
    // to redial.
    const held = heldLeaseRef.current;
    if (held !== null && !held.client.isClosed()) {
      held.client.noteHostMayHaveRestarted?.("host-row-or-capability-change");
      return;
    }
    releaseHeldLease();
    const endpoint = {
      hostId: endpointHostId,
      websocketUrl: endpointWebsocketUrl,
    };
    // Rebuilt from the primitive dependency values (not the live `target`
    // object identity) so a same-content directory re-emit does not rebuild
    // the client. Transport setup needs the remote entry shape but does not
    // use the contents of remoteStatus, so a placeholder suffices.
    //
    // `transportDialability` is written coarsely here for the same reason: this
    // is a FABRICATED entry describing an endpoint this effect has already
    // decided to dial, not a directory row carrying a verdict about a machine.
    // The gate that decides whether to dial at all ran above this, against the
    // real entry.
    const memoizedTarget =
      endpointKind === "remote" && endpointPublicKey !== null
        ? fabricatedRemoteRow({
            hostId: endpointHostId,
            websocketUrl: endpointWebsocketUrl,
            publicKey: endpointPublicKey,
            pqPublicKey: endpointPqPublicKey,
            revision: endpointRevision,
            owner: dialOwner(endpointOwnerKind, endpointOwnerId),
            access: endpointAccess,
          })
        : ({
            hostId: endpointHostId,
            label: endpointHostId,
            kind: endpointKind,
            websocketUrl: endpointWebsocketUrl,
            version: null,
            transportDialability: "dialable",
          } satisfies HostDirectoryEntry);

    // Asked for every lease, not only for a client built here: a sibling or a
    // pin can hold one whose computer is not admitted any more.
    if (!isAdmittedNow(memoizedTarget)) {
      setBinding(null);
      return;
    }
    // A pin can outlive the hook's lease after an address change. A retained
    // local client must acquire and dial against the directory's live row.
    const localRow = liveLocalRow(memoizedTarget);
    // ONE reference on the SHARED client for this hook instance, taken here
    // and returned by `releaseHeldLease`. `buildHostStreamClient` runs only on
    // a cache miss: a second surface naming the same host adopts this exact
    // object, and that shared object identity is what makes the two share a
    // `git.subscribeStatus` instead of opening one each (the subscription
    // registries key on `client.instanceId`). See `host-stream-client-cache.ts`
    // for the identity, the eviction policy and how `pin`/`unpin` compose with
    // the reference count.
    const lease = acquireHostStreamClient(
      {
        ...(dialDemand && { dialDemand }),
        kind: endpointKind,
        hostId: endpointHostId,
        userId,
        websocketUrl: endpointWebsocketUrl,
        publicKey: endpointPublicKey ?? "",
        pqPublicKey: endpointPqPublicKey,
        registrationRevision: endpointRevision,
        grant,
        authnBaseUrl,
        authRecovery: auth === null ? "terminal" : "revalidate",
      },
      (demand) =>
        buildHostStreamClient({
          dialDemand: demand,
          target: memoizedTarget,
          endpoint:
            endpointKind === "local"
              ? () => {
                  const row = localRow();
                  return row?.kind === "local"
                    ? dialableHostEndpoint(row)
                    : null;
                }
              : () => endpoint,
          bearer: () => globalClient.getRequestContext()?.credentials ?? null,
          // Read at mint time, not captured: a session outlives the verdict it
          // was built under, in both directions.
          cloudAuthorized: () =>
            authorizesCloudCapability(useAuthStore.getState().status),
          authnBaseUrl,
          auth,
          hostTokens,
          userId,
          // A render-path durable client (chat/terminal/epic tiles): its
          // streams are snapshot-shaped, so a swept reconnect only
          // re-snapshots.
          proactiveWakeEligible: true,
          // Start on first subscription. `start()` is idempotent.
          autoStart: false,
          watchHostTokens: true,
        }),
    );
    if (lease === null) {
      setBinding(null);
      return;
    }
    heldLeaseRef.current = lease;
    const client = lease.client;
    // The SAME identity the binding is filed under, so the streak follows the
    // transport rather than this hook instance: a caller that retargets is
    // dialing a different machine, and the previous one's failures are not
    // evidence about it.
    const builtTransportKey = remoteAwareOwnerIdentity(memoizedTarget, userId);
    rebuildBackoff.markBuilt(Date.now(), builtTransportKey);
    setBinding({
      grant,
      transportKey: builtTransportKey,
      client,
      // `pin`/`unpin` ARE this lease's retain/release. Deliberately not a
      // second count beside the cache's: two lifecycles over one object is
      // how the same code yields premature disposal in one race and a leak in
      // another.
      pin: lease.retain,
      unpin: lease.release,
    });
  }, [
    auth,
    authnBaseUrl,
    dialDemand,
    dialKey,
    endpointHostId,
    endpointKind,
    endpointPublicKey,
    endpointPqPublicKey,
    endpointRevision,
    endpointOwnerKind,
    endpointOwnerId,
    endpointAccess,
    grant,
    endpointVersion,
    endpointWebsocketUrl,
    globalClient,
    hostTokens,
    rebuildBackoff,
    rebuildNonce,
    releaseHeldLease,
    frozenParkReleases,
    userId,
    withheld,
  ]);

  // Push the rotated bearer onto this client's open sessions whenever a token
  // refresh rotates the credential lease in place, so the host updates each
  // connection's credential without a reconnect (`credentialUpdate`). Same-user
  // rotation is silent on `onChange`, so we subscribe to the dedicated
  // `onBearerRotated` signal.
  const client = binding?.client ?? null;
  useEffect(() => {
    if (client === null) {
      return;
    }
    return globalClient.onBearerRotated(() => {
      client.notifyBearerRotated();
    });
  }, [client, globalClient]);

  // The same push for an in-place CLOUD-VERDICT change, on its own signal. A
  // per-surface client is exactly where the gap shows: a demotion neither
  // rebuilds it (the transport key does not move - same user, same host, same
  // endpoint) nor rotates anything the host reads as a verdict, so without this
  // its open sessions keep the authorization they handshook with.
  useEffect(() => {
    if (client === null) {
      return;
    }
    return globalClient.onCloudVerdictChanged(() => {
      client.notifyCloudVerdictChanged();
    });
  }, [client, globalClient]);

  useEffect(() => {
    if (client === null) return;
    let backoffTimer: number | null = null;
    const clearBackoffTimer = (): void => {
      if (backoffTimer === null) return;
      window.clearTimeout(backoffTimer);
      backoffTimer = null;
    };
    const rebuild = (): void => {
      if (teardownInProgressRef.current) return;
      if (parkIfFrozen(terminalFatalCodeOf(client))) {
        appLogger.info(
          "[stream] host stream client closed on a frozen sandbox - rebuild held until it thaws",
          { client: client.instanceId },
        );
        return;
      }
      const delayMs = rebuildBackoff.nextRebuildDelayMs(Date.now());
      appLogger.warn(
        "[stream] transient host stream client closed underneath its binding - rebuilding",
        {
          client: client.instanceId,
          closedReason: client.getClosedReason(),
          rebuildDelayMs: delayMs,
        },
      );
      if (delayMs === 0) {
        setRebuildNonce((nonce) => nonce + 1);
        return;
      }
      backoffTimer = window.setTimeout(() => {
        backoffTimer = null;
        setRebuildNonce((nonce) => nonce + 1);
      }, delayMs);
    };
    // The streak a rebuild earned stays, so one refused again waits as long as it would have.
    const stopRetry =
      endpointHostId === null
        ? () => undefined
        : onHostDoorRetry(endpointHostId, () => {
            if (backoffTimer === null) return;
            clearBackoffTimer();
            setRebuildNonce((nonce) => nonce + 1);
          });
    if (client.isClosed()) {
      rebuild();
      return () => {
        stopRetry();
        clearBackoffTimer();
      };
    }
    const unsubscribe = client.onClosed(rebuild);
    return () => {
      unsubscribe();
      stopRetry();
      clearBackoffTimer();
    };
  }, [client, endpointHostId, rebuildBackoff, parkIfFrozen]);

  // Wake a binding whose backoff was earned entirely under a cloud capability
  // that has since come back. Both halves are needed and neither is sufficient:
  // `clearStreak()` alone leaves nothing to trigger a re-acquire (the transport
  // key never moved, so the build effect above has no changed dependency), and
  // the nonce bump alone would be paced by a streak of up to 30s that the
  // restored capability has already invalidated.
  //
  // An open client ignores the bump: the build effect keeps a live lease.
  //
  // REMOTE bindings only. Cloud authorization is consulted by the remote
  // attach-grant path alone, so a local binding's backoff was never earned
  // under the capability.
  useCloudCapabilityRestored(
    useCallback(() => {
      if (endpointKind !== "remote") return;
      rebuildBackoff.clearStreak();
      setRebuildNonce((nonce) => nonce + 1);
    }, [endpointKind, rebuildBackoff, setRebuildNonce]),
  );

  return dialKey === null || binding?.client.isClosed() === true
    ? null
    : binding;
}

export function useHostStreamClientFor(
  target: HostDirectoryEntry | null,
  auth: StreamAuthRevalidator | null,
): IHostStreamClient<HostStreamRpcRegistry> | null {
  return useHostStreamClientBindingFor(target, auth)?.client ?? null;
}
