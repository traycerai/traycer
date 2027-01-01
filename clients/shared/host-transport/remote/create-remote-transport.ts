import type {
  FirstPartyClientIdentity,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type {
  AttachGrant,
  AttachGrantWithheld,
} from "@traycer/protocol/host-transport/remote/grant";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  bearerSourceForUser,
  cloudVerdictForUser,
  type BearerSourceProvider,
  type OpenFrameBearerSource,
} from "@traycer-clients/shared/auth/bearer-source";
import { signedInAccess } from "@traycer-clients/shared/auth/request-context-provider";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { ServerClockSkewSignal } from "@traycer-clients/shared/clock/server-time-offset-tracker";
import type { TransportEvidenceReporter } from "@traycer-clients/shared/host-selection/transport-evidence";
import type { IStreamWebSocketFactory } from "../ws-stream-factory";
import {
  HOST_STATUS_LIVENESS_PROBE,
  RemoteSession,
  type IRemoteSession,
  type SignInBudgetedGrantProvider,
  type DialSequence,
} from "./remote-session";
import { RemoteHostMessenger } from "./remote-host-messenger";
import { RemoteStreamClient } from "./remote-stream-client";
import { PoolStreamClient } from "./pool-stream-client";
import {
  mintRelayPassWithHostTokenViaHttp,
  mintRelayPassWithHostTokenViaHttpWithSignal,
  type RelayPassMintOutcome,
} from "./grant-client";
import type { HostDoorObserver } from "../host-door-state";
import type { RowConfirmationAttach } from "../row-confirmation";
import {
  hostTokenOpenConflict,
  isIssuedHostTokenEra,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  heldSinceAsked,
  hostTokenSessionAuth,
  type HostTokenStateSink,
} from "@traycer-clients/shared/auth/host-token-lease";
import {
  isUsableHostToken,
  type HostToken,
} from "@traycer-clients/shared/auth/host-token-store";
import { decodeHostPublicKey } from "./noise-channel";
import { decodeHostPqPublicKey } from "@traycer/protocol/host-transport/remote/noise-channel";
import {
  acceptHostPqKeyForDial,
  acceptHostPqKeyForPendingDial,
  firstHostPqRead,
} from "../../host-client/host-key-pin";
import { RELAY_DIAL_TIMEOUT_MS } from "./config";
import { processReleasedHosts } from "../released-sign-on";
import {
  acquireRemoteSession,
  readReadyPoolSessionHandshake,
  UnusableRemoteIdentityError,
  type RemoteSessionIdentity,
} from "./active-remote-sessions";
import { TEAM_MEMBER_REMOVED_FATAL_CODE } from "../../host-client/host-connection-reconnect-engine";
import {
  legacyStatus,
  remoteContext,
  type RemoteRegistration,
} from "./remote-registration";
import { hostRegistryUrl } from "../../host-client/remote-fetcher";
import type { PoolHostDirectoryEntry } from "../../host-client/host-directory";
import { poolSessionPresence } from "./pool-session-presence";
import type { RemoteDialInterest } from "./remote-dial-demand";
import { reportTeamMemberRemovedClose } from "../team-member-removed-close";

/**
 * Assembles the client remote transport for one host: one `RemoteSession`,
 * shared across every consumer for the same `(hostId, userId)` via the
 * get-or-create cache (Architecture §4, fix #4 / S1), behind a caller-owned
 * `RemoteHostMessenger` (unary) and `RemoteStreamClient` (streams) - one
 * connection carrying unary + N streams for every consumer that binds to it,
 * exactly as the transport-seam spike proved.
 *
 * The caller supplies the base URLs (relay + authn) and one `BearerSourceProvider`
 * that serves BOTH the in-channel `open{bearer}` identity (A2) and the user
 * bearer used to mint attach grants at CS (the grant HTTP derives its token from
 * the same source). Those two uses are one SOURCE but not one PERMISSION - see
 * {@link CreateRemoteTransportOptions.cloudAuthorized}, which gates the mint
 * alone. Returns `null` when the host's published public key is not a valid
 * X25519 key, so a malformed registry row degrades to "unconnectable" rather
 * than crashing the caller.
 */
export interface CreateRemoteTransportOptions<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> {
  readonly hostId: string;
  /** The signed-in user this session is minted for; part of the cache key. */
  readonly userId: string;
  /** Relay attach endpoint, e.g. `wss://relay.example/attach`. */
  readonly relayAttachUrl: string;
  /** authn-v3 base URL used to mint `role:"client"` attach grants. */
  readonly authnBaseUrl: string;
  /** The host's registry-published static public key (DTO string form). */
  readonly hostPublicKey: string;
  readonly hostPqPublicKey: string | null;
  readonly registration: RemoteRegistration | undefined;
  /** Serves the in-channel bearer AND (derived) the grant-mint user bearer. */
  readonly bearer: BearerSourceProvider;
  readonly beforeGrant?: (stillAsked: () => boolean) => Promise<boolean>;
  readonly dialDemand?: RemoteDialInterest;
  readonly mintSignal?: AbortSignal;
  readonly sendGrant?: (
    token: string,
    send: (token: string) => Promise<RelayPassMintOutcome>,
    sequence: DialSequence,
    stillAsked: () => boolean,
  ) => Promise<RelayPassMintOutcome>;
  /**
   * The person's table of host-only tokens for live credential updates. Each
   * `OPEN` carries the host token bought for its attach, in `authz` v2 with
   * an empty bearer. The sign-in reaches a host only as
   * {@link opensReleasedWay} allows.
   */
  readonly hostTokens: HostTokenSource;
  /**
   * `opensReleasedWay` of this host's row for `userId` in the in-memory
   * directory, read live: whether a released host's typed refusal of the
   * host-only token may be answered with the sign-in (see
   * `released-sign-on.ts`). Read by the session on every open and credential
   * push (`RemoteReleasedSignOn.opensReleasedWay`). It never reads the cloud.
   */
  readonly opensReleasedWay: () => boolean;
  /** See `RemoteReleasedSignOn.confirmRow`: `null` where {@link opensReleasedWay} reads a row kept current. */
  readonly confirmRowBeforeSignIn:
    | ((attach: RowConfirmationAttach) => Promise<unknown>)
    | null;
  readonly door: HostDoorObserver | null;
  /** `RemoteSessionOptions.showsNobodySignedIn`: `true` only where {@link door} feeds a surface that shows that state. */
  readonly showsNobodySignedIn: boolean;
  readonly showsLocalRecordStalled?: boolean;
  /** `RemoteSessionOptions.takesOwnDeleteVerdict`: absent where the session feeds no task tabs that close on a delete. */
  readonly takesOwnDeleteVerdict?: boolean;
  /** `RemoteSessionOptions.readsProfileRefusalCodes`: absent where no consumer reads a profile refusal by its code. */
  readonly readsProfileRefusalCodes?: boolean;
  readonly onState: HostTokenStateSink;
  /**
   * Whether this client currently holds a CLOUD capability - a session the
   * account's authn has confirmed - read live, per attach.
   *
   * Gates the attach-grant mint ONLY, never the in-channel `open{bearer}`.
   * The two are the same token from the same source, and they are not the same
   * permission:
   *
   *   - Minting an attach grant asks authn to ISSUE a `role:"client"`
   *     credential against this bearer. That is a capability, and a bearer
   *     nothing has confirmed must not buy one.
   *   - The in-channel `open{bearer}` PRESENTS the token to a host that
   *     validates it and `UNAUTHORIZED`s if it is bad - which is precisely the
   *     edge {@link RemoteSessionOptions.auth} revalidation exists to catch.
   *     Refusing it here would duplicate that check while breaking the
   *     recovery it drives.
   *
   * READ PER ATTACH, INSIDE THE MINT CLOSURE, and deliberately not folded into
   * {@link canProvideBearer}: that probe runs ONCE at build time, and the
   * session cache is keyed on `authEpochFor(bearerSource)` - an identity of the
   * SOURCE OBJECT, which a verdict transition does not change. Gating at build
   * time would therefore cache a session whose mint path is permanently dead,
   * with no event that ever rebuilds it. Live inside the closure, the next
   * attach after a verdict lands mints normally.
   *
   * No invalidation is needed on the verdict transition, and that is measured
   * rather than assumed: a refused mint returns `null`, which the grant client
   * already folds into `unavailable`, whose arm calls `scheduleReconnect()` -
   * an unbounded retry ladder capped at `RECONNECT_MAX_BACKOFF_MS`, with no
   * terminal branch. (`noProgressUnauthorizedReconnects`, the one counter that
   * does go terminal, is incremented only on the UNAUTHORIZED-revalidation
   * path and never from the mint arm.) So the session self-heals within one
   * backoff rung of the verdict arriving.
   *
   * THIS GATE HAS A DEPENDENCY OUTSIDE ITSELF, and it is written here because
   * this is the line that would have to change. A refused mint reports
   * `indeterminate` to the selection authority, and
   * `selection-authority-engine.ts` returns on that outcome BEFORE the sole
   * `evidence.refusalStreak += 1`. That is what keeps a refusal from marking the
   * host confirmed-dead in the directory while the session itself is quietly
   * retrying - the UI does not disagree with the transport.
   *
   * That inertness is not incidental to us: it is a pre-existing protection
   * against one authn outage failing an entire remote fleet over to local, and
   * this gate is a NEW producer of `unavailable` riding on it. If anyone ever
   * makes `indeterminate` count toward the death streak, this gate acquires a
   * wedge it does not have today - an unverified session would drive its own
   * hosts to confirmed-dead, and the directory would stay wrong after the
   * verdict lands, because nothing here clears it. No test will produce that
   * sentence and no reviewer will re-derive it, so it lives at the gate rather
   * than in a report.
   */
  readonly cloudAuthorized: () => boolean;
  /**
   * Auth recovery for an `UNAUTHORIZED` session fatal (an expired bearer at a
   * wake-time re-attach; see `RemoteSessionOptions.auth`). `null` keeps such
   * a fatal terminal. Only the FIRST acquirer for a `(hostId, userId)` cache
   * key constructs the shared session, so production callers should all pass
   * the app revalidator - a cache hit reuses whatever the creator wired.
   */
  readonly auth: StreamAuthRevalidator | null;
  /**
   * Clock-skew verdict for the session's `UNAUTHORIZED` park (see
   * `RemoteSessionOptions.clock`).
   *
   * Deliberately NOT part of the cache identity above, for the same reason
   * `clientIdentity` is not: unlike `auth`, this cannot vary between
   * consumers. The wall clock is a property of the machine, so every consumer
   * in the process passes the one app-wide tracker - a cache hit inheriting it
   * is inheriting the only value any consumer could have passed.
   */
  readonly clock: ServerClockSkewSignal | null;
  readonly rpcRegistry: RpcRegistry;
  readonly streamRegistry: StreamRegistry;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly requestId: () => string;
  /**
   * Where the session's dial outcomes and liveness go (redesign P1.3).
   *
   * Part of the CONSUMER wiring, not of the cache identity: on a cache hit the
   * factory below never runs, so a session keeps whatever reporter its first
   * acquirer passed. That is safe only because production passes a RELAY whose
   * scope matches the pool's - see `TransportEvidenceRelay`. Passing a kernel
   * (or a per-mount reporter) here instead would pin warm sessions to a
   * reporter that outlives its consumer.
   */
  readonly evidence: TransportEvidenceReporter;
  /**
   * WHO THIS CLIENT IS - see `RemoteSessionOptions.clientIdentity`.
   *
   * Deliberately NOT part of the cache identity above, unlike `authRecovery` /
   * `authEpoch`. Those two vary per consumer, so inheriting the first
   * acquirer's value is a real hazard; this one cannot vary at all - kind,
   * epoch and build version are process constants and updating the
   * application restarts the process - so a cache hit inheriting it is
   * inheriting the only value any consumer could have passed.
   */
  readonly clientIdentity: FirstPartyClientIdentity;
  /** See {@link RemoteSessionOptions.windowLineageId}. */
  readonly windowLineageId?: () => string;
  /**
   * Whether the process-wide wake sweep may proactively poke or force-drop
   * the session this consumer acquires - the consumer's statement that a
   * reconnect's subscribe replay is safe for the streams it will carry. A
   * one-shot side-effecting transport passes `false`; see
   * `RemoteSessionAcquirePolicy.proactiveWakeEligible` for why this is not
   * inferred from `auth`.
   */
  readonly proactiveWakeEligible: boolean;
  /**
   * Read when a dial failure is logged. Not part of the session cache key:
   * the first acquirer builds the session, and the callback reads the
   * current initiator rather than the one that happened to construct it.
   */
  readonly dialInitiator?: () => string;
  /** See {@link dialInitiator}. Same live-read rule for the directory verdict. */
  readonly directoryVerdict?: () => string;
}

export interface RemoteHostTransport<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> {
  /**
   * A per-caller view onto the shared `(hostId, userId)` session. Every
   * method delegates to the same live connection as every other consumer's
   * view; `close()` releases only THIS caller's reference (Architecture §4 /
   * S1) - the underlying connection tears down only after every consumer has
   * released AND the cache's keep-warm linger has expired, never on any
   * single caller's `close()`.
   */
  readonly session: IRemoteSession<RpcRegistry, StreamRegistry>;
  readonly messenger: RemoteHostMessenger<RpcRegistry, StreamRegistry>;
  readonly streamClient: RemoteStreamClient<RpcRegistry, StreamRegistry>;
}

/**
 * The live waiters of each first stored-K read. One reaction per read wakes
 * them all; a waiter that times out or is aborted leaves the set, so a read
 * that stays pending holds no attempt that has given up on it.
 */
const firstReadWaiters = new WeakMap<
  Promise<void>,
  Set<(completed: boolean) => void>
>();

function waitForFirstPqRead(
  pending: Promise<void> | null,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (pending === null) return Promise.resolve(true);
  if (signal?.aborted === true) return Promise.resolve(false);
  let waiters = firstReadWaiters.get(pending);
  if (waiters === undefined) {
    const created = new Set<(completed: boolean) => void>();
    firstReadWaiters.set(pending, created);
    const wake = (completed: boolean): void => {
      firstReadWaiters.delete(pending);
      for (const waiter of [...created]) waiter(completed);
    };
    void pending.then(
      () => wake(true),
      () => wake(false),
    );
    waiters = created;
  }
  const live = waiters;
  return new Promise<boolean>((resolve) => {
    const finish = (result: boolean): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      live.delete(finish);
      resolve(result);
    };
    const aborted = (): void => finish(false);
    const timer = setTimeout(() => finish(false), RELAY_DIAL_TIMEOUT_MS);
    signal?.addEventListener("abort", aborted, { once: true });
    live.add(finish);
  });
}

export function createRemoteHostTransport<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
>(
  options: CreateRemoteTransportOptions<RpcRegistry, StreamRegistry>,
): RemoteHostTransport<RpcRegistry, StreamRegistry> | null {
  const effectivePqKey = options.hostPqPublicKey;
  let registry: string;
  let hostStaticPublicKey: Uint8Array;
  let hostStaticPqPublicKey: Uint8Array | null;
  try {
    registry = hostRegistryUrl(options.authnBaseUrl);
    hostStaticPublicKey = decodeHostPublicKey(options.hostPublicKey);
    hostStaticPqPublicKey =
      effectivePqKey === null ? null : decodeHostPqPublicKey(effectivePqKey);
  } catch {
    return null;
  }
  const registration = options.registration;
  const keys = {
    hostId: options.hostId,
    userId: options.userId,
    hostPublicKey: options.hostPublicKey,
    hostPqPublicKey: effectivePqKey,
  };

  // Check the floor before a direct dial can pin a key or read a bearer.
  if (
    registration
      ? registration.registry !== registry ||
        registration.admission.status() !== "current"
      : legacyStatus(registry, keys) !== "current" ||
        !acceptHostPqKeyForPendingDial(
          keys.hostId,
          keys.hostPublicKey,
          effectivePqKey,
        )
  )
    return null;

  // Bound to the user this session is keyed by. `options.bearer` and
  // `options.cloudAuthorized` are live reads, so after an account switch they
  // answer for another user while this session is still held; every read
  // below (this build check, the grant mint, the open frame, the credential
  // and verdict pushes) sees no bearer and a `false` verdict instead.
  const bearer = bearerSourceForUser(options.bearer, options.userId);
  const cloudAuthorized = cloudVerdictForUser(
    options.bearer,
    options.userId,
    options.cloudAuthorized,
  );
  const bearerSource = bearer();
  if (bearerSource === null || !canProvideBearer(bearerSource)) {
    // No usable auth context at build time - the same "unconnectable"
    // degradation as a malformed public key, NOT a cacheable state. Two
    // shapes, one verdict:
    //
    //  - a NULL source: the bearer thunk is a live read, so a session built
    //    now could later dial once a context appears - while keyed under an
    //    epoch label divorced from that context.
    //  - a RELEASED source (non-null, but its lease has been retired, so
    //    `getBearerToken()` throws): a stale factory invocation running after
    //    its context was aborted. Its source object still labels the RETIRED
    //    epoch, so letting it into the cache would either re-adopt an entry
    //    supersession already condemned or - worse - present the stale epoch
    //    as newest on a miss and supersede the CURRENT context's live entry,
    //    while the session it builds can never mint a grant.
    //
    // Callers hitting either are in a teardown/transition gap (a sign-out or
    // context handoff landing between capture and build) and will rebuild
    // once a live context exists.
    return null;
  }

  // A live view follows a fresh sign-in by the same user. A real access
  // loss ends this view even if that user later returns.
  const access = signedInAccess(bearerSource);
  let withdrawn = false;
  const signedIn = () => {
    if (withdrawn) return false;
    const live = bearer();
    if (
      live === null ||
      (access !== undefined && signedInAccess(live) !== access)
    ) {
      withdrawn = true;
      return false;
    }
    return canProvideBearer(live);
  };
  const identity: RemoteSessionIdentity = {
    ...keys,
    context: remoteContext(registry, keys, registration, signedIn),
    relayAttachUrl: options.relayAttachUrl,
    // Part of the identity, not a per-consumer option: on a cache hit the
    // factory below never runs, so `auth` would otherwise be silently
    // inherited from whichever consumer happened to build the session first.
    authRecovery: options.auth === null ? "terminal" : "revalidate",
    // Same reasoning applied to WHICH auth context wired those closures, not
    // just which policy they implement. See `RemoteSessionIdentity.authEpoch`.
    authEpoch: authEpochFor(bearerSource),
    // Every host session can present the sign-in: whether a dial does is its
    // live read of the row, so a row that changes after the build changes the
    // next open, never which session serves it.
    openAuth: "session-grant-or-sign-in",
    // This identity is already pinned to the host's public key above; it has
    // no separate process-instance concept to bind to.
    localGeneration: "",
  };
  let session: IRemoteSession<RpcRegistry, StreamRegistry>;
  try {
    session = acquireRemoteSession(
      identity,
      {
        proactiveWakeEligible: options.proactiveWakeEligible,
        ...(options.dialDemand && { dialDemand: options.dialDemand }),
      },
      (
        hasObserver,
        identityCurrent,
        dialDemand,
        _mayFinishLocalWork,
        noteDial,
        permit,
      ) => {
        // The mint's permission check. `null` is a value the grant client
        // already handles (it is the signed-out channel), so this refuses
        // through an existing, tested path rather than inventing a failure
        // mode. See `cloudAuthorized` for why the check lives in here and not
        // at build time.
        // The view can outlive one sign-in. A queued attachment still
        // belongs to the lease that earned its grant.
        let grantSource = bearerSource;
        let login = bearerSource;
        const original = deriveBearerToken(login);
        let family =
          original === null ? null : readAccessTokenFamilyId(original);
        const currentBearer = () => {
          if (!identityCurrent()) return null;
          const source = bearer();
          if (source === null) return null;
          const token = deriveBearerToken(source);
          if (token === null) return null;
          const liveFamily = readAccessTokenFamilyId(token);
          if (login !== source && !canProvideBearer(login)) {
            login = source;
            family = liveFamily;
          }
          return liveFamily === family ? { source, token } : null;
        };
        const signInNow = () => (cloudAuthorized() ? currentBearer() : null);
        // A closed session's mints report nothing: its grant mint and its
        // fresh-mint recovery can answer after the last consumer has left.
        let sessionClosed = false;
        // The host token this session most recently obtained or was told of,
        // assigned in event order: the one a mint returns, as it returns, and
        // the one a store announce for this host carries. A save's outcome
        // assigns nothing. A value from an earlier era of the person's is none.
        type Held = {
          readonly token: HostToken | null;
          readonly era: number;
        };
        let latest: Held | null = null;
        const presentable = (held: Held | null): string | null => {
          // Read first: reading the era can retire it, announced or not, and a
          // value from before is none.
          const era = options.hostTokens.era(options.userId);
          return isIssuedHostTokenEra(era) &&
            currentBearer() !== null &&
            held !== null &&
            held.era === era &&
            isUsableHostToken(held.token, Date.now())
            ? held.token.token
            : null;
        };
        const openingTokens = new WeakMap<
          AttachGrant,
          { readonly own: Held; readonly current: () => boolean }
        >();
        const onState: HostTokenStateSink = (stateHostId, kind) => {
          if (!sessionClosed && identityCurrent())
            options.onState(stateHostId, kind);
        };
        // `null` when the person's era moves before authn answers or before the
        // save settles.
        const mintInEra = async (
          {
            source,
            token,
          }: { readonly source: OpenFrameBearerSource; readonly token: string },
          era: number,
          stillAsked: () => boolean,
          sequence: DialSequence,
        ): Promise<RelayPassMintOutcome | null> => {
          if (!stillAsked()) return null;
          let attemptEra = era;
          const current = (): boolean =>
            options.hostTokens.era(options.userId) === attemptEra &&
            currentBearer() !== null &&
            canProvideBearer(source);
          const canRetryInNewEra = (): boolean => {
            const latest = currentBearer();
            return (
              options.sendGrant !== undefined &&
              family === null &&
              latest !== null &&
              latest.token !== token &&
              isIssuedHostTokenEra(options.hostTokens.era(options.userId)) &&
              canProvideBearer(source)
            );
          };
          const send = (bearer: string): Promise<RelayPassMintOutcome> =>
            options.mintSignal === undefined
              ? mintRelayPassWithHostTokenViaHttp(
                  options.authnBaseUrl,
                  options.hostId,
                  bearer,
                )
              : mintRelayPassWithHostTokenViaHttpWithSignal(
                  options.authnBaseUrl,
                  options.hostId,
                  bearer,
                  options.mintSignal,
                );
          const outcome = await (options.sendGrant === undefined
            ? send(token)
            : options.sendGrant(
                token,
                (bearer) => {
                  if (
                    options.sendGrant !== undefined &&
                    family === null &&
                    currentBearer()?.token === bearer &&
                    stillAsked()
                  )
                    attemptEra = options.hostTokens.era(options.userId);
                  return current() && stillAsked()
                    ? send(bearer)
                    : Promise.resolve({
                        kind: "unreachable",
                        provision: {
                          kind: "unavailable",
                          detail: "the attach was retired",
                          context: "",
                        },
                      });
                },
                sequence,
                () => stillAsked() && (current() || canRetryInNewEra()),
              ));
          if (!current() || !stillAsked()) return null;
          if (outcome.kind !== "ok") return outcome;
          const own: Held = { token: outcome.hostToken, era: attemptEra };
          latest = own;
          openingTokens.set(outcome.grant, {
            own,
            current: () =>
              !sessionClosed &&
              current() &&
              hostTokenOpenConflict(
                outcome.hostToken,
                options.hostTokens.current(options.userId, options.hostId),
              ) === null,
          });
          created.notifyBearerRotated();
          if (!stillAsked()) return null;
          const mayAdopt = () => stillAsked() && current();
          const guard = Object.assign(mayAdopt, { mayPublish: mayAdopt });
          const adoption =
            options.mintSignal === undefined
              ? options.hostTokens.adopt(
                  options.userId,
                  options.hostId,
                  outcome.hostToken,
                  attemptEra,
                  guard,
                )
              : options.hostTokens.adoptWithSignal?.(
                  options.userId,
                  options.hostId,
                  outcome.hostToken,
                  attemptEra,
                  guard,
                  options.mintSignal,
                );
          await adoption?.catch(() => undefined);
          if (!current()) return null;
          // A save that settles with no announce for this host is pushed here,
          // as an announce is: the push at the mint may have carried a sign-in
          // the session no longer sends.
          if (latest === own && stillAsked()) created.notifyBearerRotated();
          if (!stillAsked() || !current()) return null;
          grantSource = source;
          return outcome;
        };
        // authn refused the sign-in: refresh, unless the dial sequence this
        // attach belongs to has spent its one or the attach is past, and mint
        // again. Any other outcome keeps the first provision: the relay's
        // backoff, with no state.
        const mintAfterSignInRefresh = async (
          refused: RelayPassMintOutcome,
          era: number,
          sequence: DialSequence,
          stillAsked: () => boolean,
        ): Promise<RelayPassMintOutcome | null> => {
          const recovery = options.auth;
          if (recovery === null || !stillAsked()) return refused;
          const refreshed = await sequence.spend(
            () => recovery.revalidateForReconnect(),
            stillAsked,
          );
          if (refreshed !== "rotated" && refreshed !== "adopted")
            return refused;
          if (!stillAsked()) return refused;
          const signIn = signInNow();
          return signIn === null
            ? null
            : mintInEra(signIn, era, stillAsked, sequence);
        };
        // The row this session was built for must still be current, and its
        // keys still admitted: a superseded entry lingers only for its holder.
        //
        // A superseded session is neither renewed nor redialed, never: the
        // first refusal on that account at any gate - the grant's, or the
        // session's own before a socket, a relink, an `open` or a re-auth -
        // ends it, so its holder releases it and builds on the identity that
        // replaced it. Its work in flight has drained until then. It ends
        // once the gate that asked has settled its own refusal. A refusal of
        // the keys alone keeps the ordinary retry.
        const identityAdmitted = (): boolean => {
          if (!identityCurrent()) {
            queueMicrotask(() => {
              if (!sessionClosed) created.close();
            });
            return false;
          }
          return (
            registration !== undefined ||
            acceptHostPqKeyForDial(
              identity.hostId,
              identity.hostPublicKey,
              effectivePqKey,
            )
          );
        };
        // A superseded session reads no row: it would otherwise read one on
        // every retry. Only supersession skips the read, because it is final
        // and its attach can never be granted; the key check is not asked
        // here, as it is briefly false during a first stored-K read that can
        // still settle in this attach's favour, sign-in and all.
        const confirmRowBeforeSignIn = options.confirmRowBeforeSignIn;
        const confirmRowWhileCurrent =
          confirmRowBeforeSignIn === null
            ? null
            : (attach: RowConfirmationAttach): Promise<unknown> => {
                const current = (): boolean =>
                  attach.current() && identityCurrent();
                return current()
                  ? confirmRowBeforeSignIn({ current })
                  : Promise.resolve();
              };
        const grantProvider: SignInBudgetedGrantProvider = async (
          sequence,
          attempt,
        ) => {
          if (attempt.leg === "dial" && attempt.current() && identityCurrent())
            noteDial();
          const readCompleted = await waitForFirstPqRead(
            registration
              ? null
              : firstHostPqRead(identity.hostId, identity.hostPublicKey),
            options.mintSignal,
          );
          // Asked after every await and before every effect (spend, mint,
          // adopt, state): an answer for an attach the session has moved past,
          // or for a closed session, spends, mints, stores and reports nothing.
          // The attempt is false once its sequence's owner is no longer current.
          const stillAsked = (): boolean =>
            !sessionClosed && attempt.current() && identityAdmitted();
          // Every refusal by `stillAsked` is the client's own: the host was
          // not dialed, so it is no evidence about the host.
          const withhold = (): AttachGrantWithheld => ({
            kind: "withheld",
            detail: "host identity unavailable",
          });
          // Asked whatever the read's outcome: a session superseded while its
          // first stored-K read stalls ends at this refusal too.
          if (!stillAsked() || !readCompleted) return withhold();
          if (options.beforeGrant !== undefined) {
            const allowed = await options
              .beforeGrant(stillAsked)
              .catch(() => false);
            if (!stillAsked()) return withhold();
            if (!allowed)
              return {
                kind: "unavailable",
                detail: "no user bearer available",
                context: "",
              };
          }
          const signIn = signInNow();
          if (signIn === null)
            return {
              kind: "unavailable",
              detail: "no user bearer available (signed out?)",
              context: "",
            };
          // No era, no mint: the sign-in is never sent for work that cannot
          // keep what it brings.
          const era = options.hostTokens.era(options.userId);
          if (!isIssuedHostTokenEra(era))
            return {
              kind: "unavailable",
              detail: "no host-token era for this person",
              context: "",
            };
          if (!stillAsked()) return withhold();
          const recoverRefusal = (outcome: RelayPassMintOutcome | null) =>
            options.sendGrant === undefined &&
            outcome?.kind === "sign-in-rejected" &&
            stillAsked()
              ? mintAfterSignInRefresh(outcome, era, sequence, stillAsked)
              : outcome;
          const heldWhenAsked = options.hostTokens.current(
            options.userId,
            options.hostId,
          );
          let minted = await mintInEra(signIn, era, stillAsked, sequence).then(
            recoverRefusal,
          );
          if (
            attempt.leg === "dial" &&
            minted?.kind === "ok" &&
            stillAsked() &&
            hostTokenOpenConflict(
              minted.hostToken,
              options.hostTokens.current(options.userId, options.hostId),
            ) === "shorter"
          ) {
            const currentSignIn = signInNow();
            minted =
              currentSignIn === null
                ? null
                : await mintInEra(
                    currentSignIn,
                    era,
                    stillAsked,
                    sequence,
                  ).then(recoverRefusal);
          }
          if (!stillAsked()) return withhold();
          if (minted === null)
            return {
              kind: "unavailable",
              detail: "signed out while the relay pass was minted",
              context: "",
            };
          if (minted.kind === "ok") return { kind: "ok", grant: minted.grant };
          if (minted.kind === "not-admitted" || minted.kind === "not-a-member")
            onState(options.hostId, minted.kind);
          else if (
            minted.kind === "unreachable" &&
            !heldSinceAsked(
              options.hostTokens,
              options.userId,
              options.hostId,
              heldWhenAsked,
              Date.now(),
            )
          )
            onState(options.hostId, "token-unavailable");
          return minted.provision;
        };
        const created = new RemoteSession<RpcRegistry, StreamRegistry>({
          hasObserver,
          dialDemand,
          hostId: options.hostId,
          attachBaseUrl: options.relayAttachUrl,
          hostStaticPublicKey,
          hostStaticPqPublicKey,
          grantProvider,
          identityAdmitted,
          permit: (operation) =>
            permit(operation) &&
            (operation.attached || canProvideBearer(grantSource)),
          takeOpenHostToken: (grant) => {
            const opening = openingTokens.get(grant) ?? null;
            openingTokens.delete(grant);
            if (opening === null) return null;
            const token = presentable(opening.own);
            return token === null ? null : { token, current: opening.current };
          },
          hostToken: () => presentable(latest),
          releasedSignOn: {
            signIn: () => currentBearer()?.source ?? null,
            mayPresentSignIn: options.opensReleasedWay,
            recovery: options.auth,
            hostTokenUnobtainable: () => false,
            ownerSignInEligible: () => false,
            heldTokenRefused: () => false,
            forgetHeldRefusal: () => undefined,
            hosts: processReleasedHosts,
            opensReleasedWay: options.opensReleasedWay,
            confirmRow: confirmRowWhileCurrent,
          },
          // The SAME read the grant provider above uses, now also reported to the
          // host at the far end. The mint gate decides whether this client may
          // reach the relay; this tells the host what the session it reaches may
          // spend, which is a different question with a different consumer - the
          // host's own background workers, which no client-side gate can reach.
          cloudAuthorized: () => currentBearer() !== null && cloudAuthorized(),
          showsNobodySignedIn: options.showsNobodySignedIn,
          showsLocalRecordStalled: options.showsLocalRecordStalled === true,
          takesOwnDeleteVerdict: options.takesOwnDeleteVerdict,
          readsProfileRefusalCodes: options.readsProfileRefusalCodes,
          ...hostTokenSessionAuth(
            {
              tokens: options.hostTokens,
              hosts: processReleasedHosts,
              currentUserId: () =>
                currentBearer()?.source.identity.userId ?? null,
              hostId: options.hostId,
              signInRecovery: options.auth,
              onState,
              now: Date.now,
            },
            options.door,
          ),
          clock: options.clock,
          rpcRegistry: options.rpcRegistry,
          streamRegistry: options.streamRegistry,
          webSocketFactory: options.webSocketFactory,
          requestId: options.requestId,
          evidence: options.evidence,
          clientIdentity: options.clientIdentity,
          windowLineageId: options.windowLineageId,
          // The one production fill. Every client session gets the silence
          // verdict; a composition that should not make silence claims (a
          // host-to-host dialer) passes `null` at its own constructor.
          livenessProbe: HOST_STATUS_LIVENESS_PROBE,
          dialInitiator: options.dialInitiator,
          directoryVerdict: options.directoryVerdict,
        });
        const stopRenewals = options.hostTokens.subscribe((change) => {
          if (
            change.userId === options.userId &&
            change.hostId === options.hostId &&
            identityCurrent()
          ) {
            // The era first: reading it can drop the person's tokens, and a token
            // read before that would be stamped with the era that retired it.
            const era = options.hostTokens.era(options.userId);
            const token = options.hostTokens.current(
              options.userId,
              options.hostId,
            );
            if (
              sessionClosed ||
              !identityCurrent() ||
              options.hostTokens.era(options.userId) !== era
            )
              return;
            latest = {
              token,
              era,
            };
            created.notifyBearerRotated();
          }
        });
        // A team host ends a removed member's session with this fatal; the app
        // turns the first report for a team into its one toast and one close of
        // the team's tiles. Once per session: the session is shared by every
        // consumer of this host, and closes once.
        created.onClosed(() => {
          sessionClosed = true;
          stopRenewals();
          if (
            created.terminalFatal()?.code === TEAM_MEMBER_REMOVED_FATAL_CODE
          ) {
            reportTeamMemberRemovedClose(options.hostId);
          }
        });
        return created;
      },
    );
  } catch (error) {
    if (error instanceof UnusableRemoteIdentityError) return null;
    throw error;
  }

  return {
    session,
    messenger: new RemoteHostMessenger(session),
    streamClient: new RemoteStreamClient(session),
  };
}

/**
 * What a session to the server pool needs from its caller. A subset of
 * {@link CreateRemoteTransportOptions}: no relay, no authn mint, no host key,
 * and no evidence choice (see `createPoolHostTransport`).
 */
export interface CreatePoolTransportOptions<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> {
  readonly entry: PoolHostDirectoryEntry;
  /** The signed-in user this session is opened for; part of the cache key. */
  readonly userId: string;
  /** Serves the bearer the pool's `open` presents. */
  readonly bearer: BearerSourceProvider;
  /** See {@link CreateRemoteTransportOptions.cloudAuthorized}. */
  readonly cloudAuthorized: () => boolean;
  /** See {@link CreateRemoteTransportOptions.auth}. */
  readonly auth: StreamAuthRevalidator | null;
  /** See {@link CreateRemoteTransportOptions.clock}. */
  readonly clock: ServerClockSkewSignal | null;
  readonly rpcRegistry: RpcRegistry;
  readonly streamRegistry: StreamRegistry;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly requestId: () => string;
  /** See {@link CreateRemoteTransportOptions.clientIdentity}. */
  readonly clientIdentity: FirstPartyClientIdentity;
  /**
   * See {@link RemoteSessionOptions.windowLineageId}. The server pool refuses
   * a save from a connection whose number a newer connection has passed, so
   * each call must return a higher number than the one before.
   */
  readonly windowLineageId?: () => string;
  /** See {@link CreateRemoteTransportOptions.proactiveWakeEligible}. */
  readonly proactiveWakeEligible: boolean;
  /**
   * `RemoteSessionOptions.readsTaskUnavailable`. Required: the pool's answer
   * to a task it cannot open depends on it, and the first builder of the
   * shared session sets it for every consumer.
   */
  readonly readsTaskUnavailable: boolean;
  /** See {@link CreateRemoteTransportOptions.dialInitiator}. */
  readonly dialInitiator?: () => string;
  /** See {@link CreateRemoteTransportOptions.directoryVerdict}. */
  readonly directoryVerdict?: () => string;
}

/**
 * Assembles the client transport for the server pool: one direct `wss:`
 * session per signed-in user, shared through the same session cache a host's
 * is (keyed `openAuth: "pool-bearer"`, so it never shares a connection with a
 * host), behind the same messenger and stream client.
 *
 * What the session presents is decided here, from the entry's kind, before
 * any byte is exchanged: the user bearer on `open`, `authz: null`, no member
 * credential. Nothing the peer says can change that, so a host advertising a
 * pool-like manifest cannot obtain what a pool is given, and a pool cannot
 * obtain what a sandbox is given.
 *
 * Its evidence, and its refusal of this app's version, go to
 * {@link poolSessionPresence} and never to the selection authority or the host
 * door store: the pool is not a host the app may choose.
 *
 * Returns `null` in the same build-time gaps `createRemoteHostTransport`
 * does: an entry with no URL, or no usable auth context.
 */
export function createPoolHostTransport<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
>(
  options: CreatePoolTransportOptions<RpcRegistry, StreamRegistry>,
): RemoteHostTransport<RpcRegistry, StreamRegistry> | null {
  const poolUrl = options.entry.websocketUrl;
  if (poolUrl === null) {
    return null;
  }
  // Bound to the session user, as in `createRemoteHostTransport`.
  const bearer = bearerSourceForUser(options.bearer, options.userId);
  const cloudAuthorized = cloudVerdictForUser(
    options.bearer,
    options.userId,
    options.cloudAuthorized,
  );
  const bearerSource = bearer();
  if (bearerSource === null || !canProvideBearer(bearerSource)) {
    return null;
  }
  const identity = poolSessionIdentity({
    hostId: options.entry.hostId,
    userId: options.userId,
    poolUrl,
    authRecovery: options.auth === null ? "terminal" : "revalidate",
    authEpoch: authEpochFor(bearerSource),
  });
  const session = acquireRemoteSession(
    identity,
    { proactiveWakeEligible: options.proactiveWakeEligible },
    () =>
      new RemoteSession<RpcRegistry, StreamRegistry>({
        hostId: options.entry.hostId,
        poolUrl,
        bearer,
        cloudAuthorized,
        // A pool host is a sandbox, never a personal computer nobody is signed in on.
        showsNobodySignedIn: false,
        readsTaskUnavailable: options.readsTaskUnavailable,
        auth: options.auth,
        clock: options.clock,
        rpcRegistry: options.rpcRegistry,
        streamRegistry: options.streamRegistry,
        webSocketFactory: options.webSocketFactory,
        requestId: options.requestId,
        evidence: poolSessionPresence,
        door: poolSessionPresence.versionDoor(
          options.entry.hostId,
          options.userId,
        ),
        clientIdentity: options.clientIdentity,
        windowLineageId: options.windowLineageId,
        // `host.status` is one of the two floor methods the pool serves
        // genuinely, so the silence verdict works exactly as on a host.
        livenessProbe: HOST_STATUS_LIVENESS_PROBE,
        dialInitiator: options.dialInitiator,
        directoryVerdict: options.directoryVerdict,
      }),
  );
  return {
    session,
    messenger: new RemoteHostMessenger(session),
    streamClient: new PoolStreamClient(session),
  };
}

function poolSessionIdentity(input: {
  readonly hostId: string;
  readonly userId: string;
  readonly poolUrl: string;
  readonly authRecovery: RemoteSessionIdentity["authRecovery"];
  readonly authEpoch: string;
}): RemoteSessionIdentity {
  return {
    hostId: input.hostId,
    userId: input.userId,
    hostPublicKey: "",
    hostPqPublicKey: null,
    relayAttachUrl: input.poolUrl,
    authRecovery: input.authRecovery,
    authEpoch: input.authEpoch,
    openAuth: "pool-bearer",
    context: null,
    // The pool is one shared endpoint, not a per-machine process instance.
    localGeneration: "",
  };
}

/** The ready handshake a durable pool transport would acquire now. */
export function readReadyDurablePoolHandshake(
  entry: PoolHostDirectoryEntry,
  userId: string,
  bearerSource: OpenFrameBearerSource,
) {
  const authEpoch = authEpochLabels.get(bearerSource);
  if (
    entry.websocketUrl === null ||
    bearerSource.identity.userId !== userId ||
    authEpoch === undefined ||
    !canProvideBearer(bearerSource)
  ) {
    return null;
  }
  return readReadyPoolSessionHandshake(
    poolSessionIdentity({
      hostId: entry.hostId,
      userId,
      poolUrl: entry.websocketUrl,
      authRecovery: "revalidate",
      authEpoch,
    }),
  );
}

/**
 * Stable per-auth-context label for the session cache key.
 *
 * Identity is taken from the bearer SOURCE OBJECT rather than the token it
 * currently holds, because the two change on different events: a same-user
 * refresh rotates the token inside the existing lease (so the object, and
 * therefore this label, is unchanged and the connection keeps being shared),
 * while a real context transition - sign-out/sign-in, a rebuilt host runtime -
 * hands over a different lease and so a different label.
 *
 * A `WeakMap` both keeps the label stable for repeat acquires by the same
 * context and lets a retired lease be collected; the counter only ever needs
 * to be distinct, never meaningful. A `null` source never reaches here -
 * `createRemoteHostTransport` refuses to build (let alone cache) a session
 * with no auth context - so every label names a real lease.
 */
const authEpochLabels = new WeakMap<OpenFrameBearerSource, string>();
let nextAuthEpoch = 0;

export function authEpochFor(source: OpenFrameBearerSource): string {
  const existing = authEpochLabels.get(source);
  if (existing !== undefined) {
    return existing;
  }
  nextAuthEpoch += 1;
  const label = `lease-${nextAuthEpoch}`;
  authEpochLabels.set(source, label);
  return label;
}

/**
 * Whether the source can provide a bearer RIGHT NOW - the same read the mint
 * path performs per attach (`deriveBearerToken`), probed once at build time.
 * A released credential lease keeps its object identity (and so its epoch
 * label) but throws on read; an empty token cannot authorize a mint either.
 */
function canProvideBearer(source: OpenFrameBearerSource): boolean {
  try {
    return source.getBearerToken().length > 0;
  } catch {
    return false;
  }
}

function deriveBearerToken(source: OpenFrameBearerSource): string | null {
  try {
    const token = source.getBearerToken();
    return token.length === 0 ? null : token;
  } catch (error) {
    console.error("createRemoteHostTransport: bearer read failed", error);
    return null;
  }
}
