import {
  hostDispatchIsCurrent,
  hostWithdrawal,
  noteHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { HostTransportEndpoint } from "./host-messenger";
import {
  LocalOpenAuth,
  SESSION_GRANT_REQUIRED,
  TEAM_MEMBERSHIP_REQUIRED,
  isLocalAdmissionFatal,
  teamMembershipUnavailable,
} from "./local-open-auth";
import type {
  SchemaVersion,
  StreamMethodVersionRegistry,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import { selectConnectionManifestForPeer } from "@traycer/protocol/framework/capability-manifest";
import { remoteCodeForLog } from "@traycer/protocol/framework/remote-code-for-log";
import {
  NO_HOST_TOKEN_PROBE,
  readDoorReason,
  type HostDoorReasonReading,
} from "@traycer/protocol/framework/door-reason";
import { CLIENT_SERVED_STREAM_MAJORS } from "./served-stream-majors";
import {
  getMemoizedStreamMethodSupport,
  recordNegotiatedStreamMethodSupport,
} from "./stream-method-support-registry";
import { recordNegotiatedStreamMethodVersions } from "./negotiated-stream-version-registry";
import {
  extractBearerForOpenFrame,
  MissingBearerTokenForOpenFrameError,
  type HostEndpointProvider,
} from "./ws-rpc-client";
import {
  bearerSourceForUser,
  cloudVerdictForUser,
  type OpenFrameBearerSource,
} from "@traycer-clients/shared/auth/bearer-source";
import {
  revalidateStream,
  type RevalidateOutcome,
  type StreamAuthRevalidator,
} from "@traycer-clients/shared/auth/bearer-revalidator";
import {
  clockSkewStreamReason,
  type ServerClockSkewSignal,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import {
  CLIENT_CAPABILITY_FINAL_STOP,
  CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1,
  CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1,
  HOST_RESTARTING_FATAL_CODE,
  isFinalStopForHostInstance,
  schemaVersionSchema,
  type ConnectionManifest,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import {
  toClientHandshakeIdentity,
  type ClientHandshakeIdentity,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/client-identity";
import {
  hostStreamOpenAckFrameSchema,
  hostStreamFatalErrorFrameSchema,
  streamMethodFrameEnvelopeSchema,
  STREAM_CAPABILITY_CREDENTIAL_UPDATE,
  STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE,
  STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION,
  STREAM_SUBSCRIBE_TIMEOUT_FATAL_CODE,
  type ClientStreamOpenFrame,
  type ClientStreamCloudVerdictUpdateFrame,
  type ClientStreamSubscribeFrame,
  type ClientStreamFatalErrorFrame,
  type ClientStreamCredentialUpdateFrame,
  type ClientStreamHostCredentialProvisionFrame,
  type HostCredentialState,
} from "@traycer/protocol/framework/stream-ws-protocol";
import type {
  HostCredentialMintFlow,
  HostCredentialMintOutcome,
} from "./host-credential-mint-flow";
import type {
  BackoffSignalling,
  IStreamSession,
  StreamDialCapture,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "./i-stream-session";
import { isRetryableSessionLifecycleFatal } from "./i-stream-session";
import type { TransportEvidenceReporter } from "@traycer-clients/shared/host-selection/transport-evidence";
import type { IStreamClient, StreamParamsProvider } from "./i-stream-client";
import { dialPriorityForMethod } from "./dial-priority";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "./ws-stream-factory";
import type { WebSocketCloseEvent, WebSocketErrorEvent } from "./ws-factory";
import { whenDialStarted } from "@traycer/protocol/host-transport/websocket";
import type { IntervalHandle, TimerHandle } from "./timer-handle";
import type { ReconnectAllOptions } from "./host-stream-client";
import type { AvailabilityRecoveryKind } from "./availability-recovery-kind";
import { backoffFor } from "./backoff";
import {
  instanceDoor,
  type DoorAdmissionRelease,
  type InstanceDoor,
  type StreamDoorObserver,
} from "./host-door-state";
import { isCredentialRefusal } from "@traycer/protocol/host-transport/door-refusal";
import { readHostRefusal } from "@traycer/protocol/host/older-host-refusal";
import {
  isReleasedHostTokenRefusal,
  markReleasedSignInRefusal,
  processReleasedHosts,
  signInMayBeWritten,
  type HostInstance,
  type ReleasedHostMemory,
  type ReleasedSignOn,
  type SignInAuthority,
  type SignInRecovery,
  type SignInVerdict,
  type SignInWriteCheck,
} from "./released-sign-on";
import { NO_MINT_CALLER, type MintCaller } from "../auth/host-token-lease";
import { hostSignInKey } from "../auth/host-token-source";

/** The credential a socket selected for `hostId` presents, or `null` for none. A mint the read starts reports only while `caller` is live. */
export type HostBearerSourceProvider = (
  hostId: string,
  caller: MintCaller,
) => OpenFrameBearerSource | null;

/**
 * Options for constructing the shared `/stream` transport.
 *
 * The timing knobs are explicit - no defaults on the constructor - so every
 * caller (production renderer, dev mock, test harness) is forced to think
 * about the values it wants. The ping loop is gated to ~25s per the tech
 * plan's decision #14; `pongTimeoutMs` is the "N missed pongs" cutoff.
 */
export interface WsStreamClientOptions<
  Registry extends VersionedStreamRpcRegistry,
> {
  /** Only for replayable local subscriptions outside the shared carrier. */
  readonly localVersion?: () => string | null;
  readonly watchLocalReplacement?: (listener: () => void) => () => void;
  readonly showsLocalRecordStalled?: boolean;
  readonly registry: Registry;
  /**
   * The host this client talks to, or `null` for a client with no host
   * identity (the CLI's, a test double's).
   *
   * Known at construction and NOT derived from the endpoint: an address can be
   * reused by a different host across restarts, and the one thing this id is
   * used for - seeding stream-method support from a previous handshake with the
   * SAME host (`stream-method-support-registry.ts`) - is exactly where
   * confusing two hosts would matter. `null` simply declines the seed.
   */
  readonly hostId: string | null;
  /**
   * The user this client speaks for, for its whole life. Every read it makes
   * of the live account answers only for this user: a bearer of any other
   * identity reads as none at each dial, open, credential push and openAck
   * reconcile; the cloud verdict reads `false` while the live bearer is not
   * this user's; and no host-credential mint starts while it is not.
   *
   * Required, not taken from the first bearer the client reads: every owner
   * builds a client for a user it already knows, and the first read can come
   * after a switch (a lazy client's first subscribe) or find no bearer.
   */
  readonly userId: string;
  readonly endpoint: HostEndpointProvider;
  /**
   * Asked with the host id the socket it writes to was selected for, never
   * with what `endpoint` reads now: a dial can wait while the endpoint moves
   * to another host, and that host's credential must not reach this one.
   */
  readonly bearer: HostBearerSourceProvider;
  /** Watched local streams only. Neither read may start a mint. */
  readonly probeToken?: {
    readonly heldRefused: () => boolean;
    readonly ready: (signIn: OpenFrameBearerSource) => boolean;
  };
  readonly localOpenAuth?: LocalOpenAuth;
  readonly door?: StreamDoorObserver;
  /** Told the refused socket's host instance when a bare refusal of the host-only token plans the person's sign-in (the released way). */
  readonly releasedWayTaken?: (instance: HostInstance) => void;
  /**
   * Set only where the sign-in may go (`opensReleasedWay`, or on this machine
   * `opensReleasedWayOnThisMachine`): the sign-in a released host takes in
   * place of the host-only token `bearer` serves. It is presented on the dial
   * after that host's typed refusal of the token, or when no token can be
   * presented.
   */
  readonly releasedSignOn?: ReleasedSignOn | null;
  /**
   * Reads whether the session behind `bearer` may spend a CLOUD CAPABILITY,
   * asserted to the host on every `open` frame and updated in place through
   * `cloudVerdictUpdate`.
   *
   * A LIVE READ rather than a captured boolean, for the same reason `bearer` is
   * a provider: this client outlives any one verdict, and every redial must
   * carry the verdict as it stands at that moment, not as it stood when the
   * client was built.
   *
   * OMITTED means this client does not speak verdicts - it leaves the
   * open-frame field absent and never sends the control frame, which is exactly
   * how a released client behaves and is the right answer for the CLI, the
   * desktop browser-session transport and any dev shell with no
   * admission/authorization split to report. Absence is a complete and
   * permanently-supported state here, not a default standing in for one, which
   * is why this is an optional property rather than a required nullable.
   */
  readonly cloudAuthorized?: () => boolean;
  /**
   * Auth recovery hook invoked when the host rejects an open frame with
   * `UNAUTHORIZED` (the overnight-wake case: the bearer expired during sleep).
   * The session revalidates the credential (single-flight, shared with unary
   * RPC) and acts on the outcome — re-dial on a fresh bearer, stay in backoff
   * on a transient failure, or go terminal on a rejected credential. `null`
   * keeps the legacy behaviour (an `UNAUTHORIZED` fatalError is terminal),
   * which is correct for short-lived/dev clients that have no revalidator and
   * cannot recover an auth rejection by retrying the same bearer. One recovery
   * for every session, or one built per session with that session as the
   * caller of any mint it starts.
   */
  readonly auth:
    | StreamAuthRevalidator
    | ((caller: MintCaller) => StreamAuthRevalidator)
    | null;
  /**
   * Verdict on whether this machine's WALL CLOCK is trustworthy, from the
   * shared server-time offset tracker.
   *
   * Read where an auth failure could be a lie: the no-progress `UNAUTHORIZED`
   * bound. When the tracker says `skewed`, it is no evidence about the
   * credential — a 15-minute bearer reads as hours expired on a clock that is
   * hours off, and the host rejects it for the same reason — so the session
   * PARKS on the tracker's recovery edge instead of counting toward
   * `goTerminal`.
   *
   * Required, not defaulted, for the same reason `evidence` and
   * `clientIdentity` are: a new construction site has to answer the question.
   * `null` means "no tracker wired" and restores the pre-existing behaviour
   * exactly — correct for dev mocks, tests, and any client that has no
   * server-time reference to key on.
   */
  readonly clock: ServerClockSkewSignal | null;
  /**
   * Mints a device credential when a connected host reports it has none, so the
   * host can act on the user's behalf after the client disconnects. `null` opts
   * the client out entirely - correct for dev mocks and tests. An opted-out
   * client never sends the provision frame; the host stays on this connection's
   * credential lease, exactly as before the capability existed.
   *
   * See `HostCredentialMintFlow` for the obligation the implementor owns:
   * app-wide single-flight per hostId, so concurrent mints cannot supersede one
   * another and leave the host with nothing.
   */
  readonly hostCredentialMint: HostCredentialMintFlow | null;
  /**
   * Observation tap for the `openAck.hostCredentialState` a connected host
   * reports. Fired on every ack that carries a state (the host must advertise
   * the provision capability), BEFORE the client acts on it - so an observer
   * sees `"active"` acks the mint machinery ignores. This is the only
   * client-visible signal for "did the host adopt the credential": the
   * provision frame has no receipt by design, and adoption is reported by the
   * NEXT connection's ack (see `stream-ws-protocol.ts`). `null` for callers
   * that don't verify provisioning - which is every long-lived surface; a
   * short-lived provisioning probe (CLI `host install`) is who needs it.
   */
  readonly onHostCredentialState:
    | ((hostId: string, state: HostCredentialState) => void)
    | null;
  /**
   * Where this transport's observations reach the selection authority.
   *
   * `/stream` is the LOCAL host's long-lived connection - a remote host's
   * streams ride the relay mux instead - so this is the leg that hears a
   * restart tombstone from a local host somebody else restarted: a
   * `traycer host restart` on the box, an update install, a second app
   * window. The desktop's own mutation lane covers restarts IT issued and is
   * structurally blind to those.
   *
   * Required, not defaulted, for the same reason the unary transport's is:
   * a new construction site has to say whether it feeds an authority or
   * `NO_TRANSPORT_EVIDENCE`.
   */
  readonly evidence: TransportEvidenceReporter;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly dialTimeoutMs: number;
  readonly openAckTimeoutMs: number;
  readonly pingIntervalMs: number;
  readonly pongTimeoutMs: number;
  readonly initialBackoffMs: number;
  readonly maxBackoffMs: number;
  /**
   * WHO THIS CLIENT IS, sent on every `open` frame this transport writes -
   * including every reconnect, since each redial re-authenticates and is
   * therefore re-gated by the host.
   *
   * Required, not defaulted, for the same reason `evidence` is: a new
   * construction site has to answer the question rather than inherit a silent
   * answer. An absent identity reads to the host as legacy epoch 1, which a
   * floored host terminally refuses - so a defaulted value here would let a
   * composition root ship a build that cannot connect, with nothing at
   * compile time to say so.
   */
  readonly clientIdentity: FirstPartyClientIdentity;
  /**
   * Whether every open lists {@link CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1}:
   * `true` only for a client that closes a task it deletes from the delete's
   * answer and ignores a deleted verdict while that delete is pending. Absent
   * is not listed, as a released client never lists it.
   */
  readonly takesOwnDeleteVerdict?: boolean;
  /** CLI diagnostics use its log level; renderer clients retain console output. */
  readonly onClientClosed?: (message: string) => void;
}

/**
 * Shared-state transport for `/stream`. Constructed once; each call to
 * `subscribe(...)` returns an independent `IStreamSession` that owns its
 * own socket lifetime.
 *
 * Per-session lifecycle (mirrors the tech plan's decision #3 handshake):
 *   dial → send `open { token, manifest }` → await `openAck { manifest }`
 *        → run client-side subscribed-method compatibility mirror
 *        → send `subscribe { method, schemaVersion, params }`
 *        → enter the bidirectional frame loop
 *        → ping/pong heartbeat every `pingIntervalMs`
 *        → on drop: exponential-backoff reconnect, re-declare the same
 *          method with its current params; never closed until `close()` is
 *          called or a fatal error frame arrives
 *
 * Frame pairing: a binary WS frame is the payload of the immediately
 * preceding text envelope whose `hasBinaryPayload` flag is `true`. WS
 * in-order delivery is the correlation; no sequence id is added.
 */

/**
 * Builds the inert `IStreamSession` returned when `subscribe()` is called on a
 * closed client. "No live transport": it drops outbound frames and its
 * `close()` only suppresses the pending status emission - so a stale late
 * subscribe degrades without throwing. Unlike the earlier fully-silent
 * variant, it emits a single terminal `onStatusChange("closed", fatalError)`
 * on a microtask (deferred so a wrapper constructor finishes wiring its
 * handlers first), because a consumer that never learns its session is dead
 * renders a pending state forever - the "stuck git-diff skeleton" incident.
 */
export function createInertStreamSession(closedReason: string): IStreamSession {
  let closed = false;
  let statusHandler: StatusChangeHandler | null = null;
  let emissionScheduled = false;
  return {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    // Never handshook, so it has no negotiated version - consumers take the
    // same conservative default they use before any session settles.
    getNegotiatedSchemaVersion: () => null,
    hasSentOpenRequest: () => false,
    onStatusChange: (handler) => {
      statusHandler = handler;
      if (emissionScheduled) {
        return;
      }
      emissionScheduled = true;
      queueMicrotask(() => {
        if (closed) {
          return;
        }
        statusHandler?.(
          "closed",
          {
            kind: "fatalError",
            details: {
              code: "CLIENT_CLOSED",
              reason: `stream client was already closed (${closedReason})`,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
            signInVerdict: null,
          },
          null,
          null,
        );
      });
    },
    requestReconnect: () => undefined,
    close: () => {
      closed = true;
    },
  };
}

/** Monotonic source for `WsStreamClient.instanceId` (log correlation only). */
let nextStreamClientId = 1;

/**
 * Monotonic source for announced stream SESSION ids. Module-scoped rather than
 * per-connection so the id names one connectivity episode uniquely across
 * every stream in the process - the authority keys live sessions by id, and
 * two connections reusing `s1` would let one's retraction clear the other's.
 */
let streamSessionSeq = 0;

/**
 * A stream dial timeout is reachability evidence, counted once per ROUND: every
 * stream dial to a host granted before the last timeout counted for that host.
 * One stall catches every stream dialing through it, and counting each would
 * let a single stall reach the death streak by itself. A host that never
 * answers still counts again, once its redials are granted after the counted
 * timeout. Per process, so each window counts its own rounds.
 */
let streamDialGrantSeq = 0;
const countedStreamDialTimeoutThrough = new Map<string, number>();

function reportStreamDialTimeout(
  evidence: TransportEvidenceReporter,
  hostId: string,
  grantSeq: number,
): void {
  const attemptId = `local-stream:d${grantSeq}`;
  const countedThrough = countedStreamDialTimeoutThrough.get(hostId);
  if (countedThrough !== undefined && grantSeq <= countedThrough) {
    // Still one outcome per attempt, as the unary dial reports; this one says
    // nothing the counted timeout of its round did not.
    evidence.reportDialIndeterminate(hostId, attemptId, "local-ws");
    return;
  }
  countedStreamDialTimeoutThrough.set(hostId, streamDialGrantSeq);
  evidence.reportDialTimeout(hostId, attemptId, "local-ws");
}

/** The lifetime of the socket used for one capability discovery. */
export interface StreamDiscoveryObserver {
  readonly socketStarted: (hasDialStarted: () => boolean) => void;
  readonly acknowledged: (capabilities: readonly string[]) => void;
  readonly socketEnded: () => void;
}

export class WsStreamClient<
  Registry extends VersionedStreamRpcRegistry,
> implements IStreamClient<Registry> {
  /**
   * Stable per-instance tag (`stream-client-<n>`) carried in every lifecycle
   * log line so a "subscribe on a closed client" warning can be correlated
   * with the close that preceded it. Also the identity key consumers use to
   * scope per-client caches (e.g. the git status shared-subscription map).
   */
  readonly instanceId: string;

  private readonly options: WsStreamClientOptions<Registry>;
  /**
   * `options.bearer`, bound to `options.userId`. Every session this client
   * owns reads through it at each dial, open, credential push and openAck
   * reconcile. The provider is usually a live read of the current context, so
   * after an account switch it can return the new user lease while this
   * client is still held; such a bearer reads as none and takes the existing
   * missing-bearer paths, which report no host evidence.
   */
  private readonly bearer: HostBearerSourceProvider;
  /** `options.releasedSignOn`, its sign-in bound to `options.userId`. */
  private readonly releasedSignOn: ReleasedSignOn | null;
  /**
   * The memory that names each host's process instance: the released sign-on's,
   * or this process's when there is none. Every socket carries the instance it
   * opened to.
   */
  private readonly hosts: ReleasedHostMemory;
  /** `options.door`, fenced once: an earlier instance's answer reaches it never. */
  private readonly door: InstanceDoor | undefined;
  /**
   * `options.cloudAuthorized`, bound to `options.userId`: `false` while the
   * live bearer is not this client's user. Every session reads it at its open
   * frame, at both openAck reconciles and at every verdict push.
   */
  private readonly cloudAuthorized: ((hostId: string) => boolean) | undefined;
  /**
   * Serialized once here rather than per session: every member is a process
   * constant, and this client hands the same value to every session it owns
   * and to every one of their redials.
   */
  private readonly clientIdentity: ClientHandshakeIdentity;
  /** What every open of this client's lists, the same for each session and redial. */
  private readonly openCapabilities: readonly string[];
  private readonly ownedSessions = new Set<StreamSession<Registry>>();
  private readonly detachAdmissionInvalidation: (() => void) | undefined;
  private readonly methodSupport = new Map<string, StreamMethodSupport>();
  private manifestSource: {
    readonly owner: HostInstance;
    readonly observed: string;
    readonly endpointUrl: string;
  } | null = null;
  /**
   * Whether any handshake of this client's has settled. Latched on, never off:
   * a reconnect CLEARS `methodSupport` but does not restore this client's
   * innocence - the point of that clearing is to re-probe, and a client that
   * fell back to the memo afterwards would re-probe nothing.
   */
  private hasCompletedHandshake = false;
  private readonly methodSchemaVersions = new Map<string, SchemaVersion>();
  /**
   * What a subscribe on each method WOULD negotiate, derived from the peer's
   * process manifest at any session's handshake - the version half of the
   * cacheable pre-check {@link getMethodSupport} already provides, and the
   * only evidence available for a method no session has opened yet.
   *
   * `methodSchemaVersions` above cannot answer that: it is rebuilt purely from
   * LIVE sessions, so it stays empty for every method this client has not
   * subscribed to. Two documented pre-checks read through it and were dead in
   * exactly that state - `useGlobalResourcesPreCheckUnsupported`, whose whole
   * premise is "the verdict available BEFORE any global stream is opened", and
   * the notification feed mode, which gated OPENING the cloud feed on a
   * version only that feed's own open session could have published. The second
   * was a deadlock: the mode could never leave `local`, so the cloud stream
   * never opened, so the version never arrived.
   */
  private readonly manifestSchemaVersions = new Map<string, SchemaVersion>();
  private readonly methodSupportListeners = new Set<() => void>();
  private readonly closedListeners = new Set<() => void>();
  /**
   * Hosts this client has already run the mint flow for, successfully or not.
   * ONE attempt per host per client, for the life of the client.
   *
   * The bound is deliberately blunt, because the failure it prevents is worse
   * than the one it causes. A host that stays un-provisioned reports `missing`
   * on EVERY reconnect, so an unbounded policy turns a reconnect loop (an
   * expired sign-in, a flapping network) into a stream of mint requests, each
   * superseding the last. Giving up instead costs only the delegated credential,
   * and the host keeps running on the connection's client lease until the app is
   * restarted.
   *
   * RE-ARMED on a fresh edge, though - see {@link lastHostCredentialState}.
   * "One attempt per host per client" was written when a host that reported
   * `missing` kept reporting `missing`: repeating the attempt could only
   * repeat the same failure. A host that has since gone `active` and come back
   * `needs-reauth` is not that host. It held a credential, the cloud refused
   * it, and the host burned it precisely so that a client would mint another -
   * so refusing on the strength of an attempt that already succeeded leaves it
   * on the client lease until the app restarts.
   */
  private readonly provisionAttemptedHostIds = new Set<string>();
  /**
   * The last `hostCredentialState` each host reported, so a repeat can be told
   * from a TRANSITION.
   *
   * The distinction is the entire re-arm rule, and it is what keeps the
   * unbounded-mint failure above closed: a host stuck reporting `missing`
   * reports the same value every reconnect, matches its last observation, and
   * re-arms nothing however long the reconnect loop runs. Only a host that
   * reported something else in between - `active`, most of all - can arm a
   * second mint, and it can arm at most one per round trip through a working
   * credential.
   */
  private readonly lastHostCredentialState = new Map<
    string,
    HostCredentialState
  >();
  /**
   * Per host: the timer that re-asks after a `pending-elsewhere` wait. Cleared
   * on close so a retry can never outlive the transport that would carry the
   * credential it asks for.
   */
  private readonly provisionRetryTimers = new Map<string, TimerHandle>();
  private readonly provisionGenerations = new Map<string, number>();
  private openedCredentialSocketSequence = 0;
  private readonly teamCredentialSocketBarriers = new Map<string, number>();
  /**
   * Hosts THIS client handed a credential to.
   *
   * The only provenance-bearing evidence of recovery available here, and the
   * reason it must exist separately from {@link lastHostCredentialState}: a
   * handoff writes `active` into that map itself, so by the time a retry
   * fires, "we delivered" and "some other transport's pre-burn ack arrived
   * late" are the same value. A reported `active` carries nothing to tell
   * them apart - which is precisely why `noteHostCredentialState` refuses to
   * act on one - so a retry that trusted the map could be consumed by an
   * acknowledgment formed BEFORE the burn it is meant to repair, leaving the
   * host unprovisioned with no edge left to wake anybody.
   *
   * Cleared on the same edge that re-arms an attempt: a host reporting
   * `missing`/`needs-reauth` again no longer holds what we gave it.
   */
  private readonly handedOffHostIds = new Set<string>();
  /**
   * Minted credentials waiting for a live connection to carry them, keyed by
   * host. The socket that triggered the mint can be gone by the time it
   * resolves - dropping the credential there would waste a mint that has
   * ALREADY superseded whatever the host was using.
   *
   * Keyed rather than a single slot because one client can hold sessions against
   * several hosts at once: two mints resolving close together would otherwise
   * overwrite each other, silently losing one credential and stranding its
   * session row as a host row nobody holds.
   */
  private readonly pendingProvisions = new Map<
    string,
    PendingHostCredentialProvision
  >();
  private readonly availabilityRecoveredListeners = new Set<
    (kind: AvailabilityRecoveryKind) => void
  >();
  private closed = false;
  private closedReason: string | null = null;

  constructor(options: WsStreamClientOptions<Registry>) {
    this.options = options;
    this.bearer = (hostId, caller) =>
      bearerSourceForUser(
        () =>
          this.hosts.currentInstance(hostId).registrationFor?.(options.userId)
            ?.pending === true
            ? null
            : options.bearer(hostId, caller),
        options.userId,
      )();
    const releasedSignOn = options.releasedSignOn;
    this.releasedSignOn =
      releasedSignOn === undefined || releasedSignOn === null
        ? null
        : {
            ...(releasedSignOn.ownerInvitation !== undefined
              ? { ownerInvitation: releasedSignOn.ownerInvitation }
              : {}),
            signIn: bearerSourceForUser(releasedSignOn.signIn, options.userId),
            mayPresentSignIn: releasedSignOn.mayPresentSignIn,
            recovery: releasedSignOn.recovery,
            hostTokenUnobtainable: releasedSignOn.hostTokenUnobtainable,
            ownerSignInEligible: releasedSignOn.ownerSignInEligible,
            heldTokenRefused: releasedSignOn.heldTokenRefused,
            forgetHeldRefusal: releasedSignOn.forgetHeldRefusal,
            hosts: releasedSignOn.hosts,
          };
    this.hosts = this.releasedSignOn?.hosts ?? processReleasedHosts;
    this.door =
      options.door === undefined
        ? undefined
        : instanceDoor(options.door, this.hosts);
    const cloudAuthorized = options.cloudAuthorized;
    this.cloudAuthorized =
      cloudAuthorized === undefined
        ? undefined
        : (hostId) =>
            cloudVerdictForUser(
              () => this.bearer(hostId, NO_MINT_CALLER),
              options.userId,
              cloudAuthorized,
            )();
    this.detachAdmissionInvalidation = options.localOpenAuth?.onHostInvalidated(
      (hostId) => {
        if (this.closed || this.options.endpoint()?.hostId !== hostId) return;
        for (const session of Array.from(this.ownedSessions))
          session.reconnectAfterAdmissionInvalidation();
      },
    );
    this.clientIdentity = toClientHandshakeIdentity(options.clientIdentity);
    this.openCapabilities = [
      CLIENT_CAPABILITY_FINAL_STOP,
      ...(options.takesOwnDeleteVerdict === true
        ? [CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1]
        : []),
      ...(options.showsLocalRecordStalled === true
        ? [CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1]
        : []),
    ];
    this.instanceId = `stream-client-${nextStreamClientId}`;
    nextStreamClientId += 1;
  }

  /**
   * Opens a long-lived session bound to a single streaming method. The
   * session connects lazily on construction, re-subscribes on every
   * reconnect using the exact method + params passed here, and tears down
   * only when the caller invokes `close()` or a fatal error arrives
   * from the host.
   */
  subscribe<Method extends keyof Registry & string>(
    method: Method,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      () => params,
      null,
      null,
    );
  }

  subscribeAtVersion<Method extends keyof Registry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<Registry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      () => params,
      schemaVersion,
      null,
    );
  }

  /**
   * Opens a stream whose parameters are read immediately before every wire
   * subscribe, including physical reconnects. The provider must be a pure,
   * synchronous read: it may expose an applied resume cursor, but must not
   * create transport or application state as a side effect.
   */
  subscribeWithParamsProvider<Method extends keyof Registry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      paramsProvider,
      null,
      null,
    );
  }

  /** Subscribe at the negotiated version, which must be at least the given line. */
  subscribeWithParamsProviderAtVersion<Method extends keyof Registry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<Registry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      paramsProvider,
      schemaVersion,
      null,
    );
  }

  /** Opens the ordinary legacy session while observing its first handshake. */
  subscribeForCapabilityDiscovery<Method extends keyof Registry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<Registry, Method>,
    requiredSchemaVersion: SchemaVersion | null,
    observer: StreamDiscoveryObserver,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      paramsProvider,
      requiredSchemaVersion,
      observer,
    );
  }

  private subscribeWithParamsProviderInternal<
    Method extends keyof Registry & string,
  >(
    method: Method,
    paramsProvider: StreamParamsProvider<Registry, Method>,
    requiredSchemaVersion: SchemaVersion | null,
    discoveryObserver: StreamDiscoveryObserver | null,
  ): IStreamSession {
    if (this.closed) {
      // Defense-in-depth (tech-plan D4): a subscribe on an already-closed
      // client is a stale call from a torn-down consumer. Degrading to an
      // inert "no live transport" session, rather than throwing, keeps a
      // stray late subscribe from tearing the renderer down through its error
      // boundary (the crash class this rework removed). Production showed
      // this path IS reachable (a closed client left in the provider context
      // after a host respawn), so the inert session emits a terminal status
      // instead of staying silent, and the warning carries the close reason
      // so the closer can be identified from the log alone. The companion
      // `isClosed()` accessor lets callers detect this up front.
      const closedReason = this.closedReason ?? "unknown";
      console.warn(
        `[stream] subscribe on a closed WsStreamClient ignored (method=${String(
          method,
        )}, client=${this.instanceId}, closedReason=${closedReason})`,
      );
      return createInertStreamSession(closedReason);
    }
    let removeSession = (): void => undefined;
    // The session is the caller of every mint its reads and recovery start
    // while this client owns it; a closed, ended or unowned one is not.
    let owned: StreamSession<Registry> | null = null;
    const caller: MintCaller = () =>
      owned !== null && this.ownedSessions.has(owned);
    const auth = this.options.auth;
    const session = new StreamSession<Registry>({
      method,
      paramsProvider,
      claimDeclaration: paramsProvider.claimDeclaration,
      declarationStillAuthorized: paramsProvider.declarationStillAuthorized,
      requiredSchemaVersion,
      discoveryObserver,
      registry: this.options.registry,
      endpoint: this.options.endpoint,
      boundHostId: this.options.hostId,
      localVersion: this.options.localVersion,
      watchLocalReplacement: this.options.watchLocalReplacement,
      bearer: (hostId) => this.bearer(hostId, caller),
      probeToken: this.options.probeToken,
      localOpenAuth: this.options.localOpenAuth,
      door: this.door,
      hosts: this.hosts,
      releasedWayTaken: this.options.releasedWayTaken,
      releasedSignOn: this.releasedSignOn,
      cloudAuthorized: this.cloudAuthorized,
      auth: typeof auth === "function" ? auth(caller) : auth,
      clock: this.options.clock,
      evidence: this.options.evidence,
      webSocketFactory: this.options.webSocketFactory,
      dialTimeoutMs: this.options.dialTimeoutMs,
      openAckTimeoutMs: this.options.openAckTimeoutMs,
      pingIntervalMs: this.options.pingIntervalMs,
      pongTimeoutMs: this.options.pongTimeoutMs,
      initialBackoffMs: this.options.initialBackoffMs,
      maxBackoffMs: this.options.maxBackoffMs,
      clientIdentity: this.clientIdentity,
      capabilities: this.openCapabilities,
      onDispose: () => removeSession(),
      onManifest: (
        manifest,
        subscribedMethod,
        support,
        handshakeHostId,
        owner,
        endpointUrl,
      ) =>
        this.applyHostManifest(
          manifest,
          subscribedMethod,
          support,
          handshakeHostId,
          owner,
          endpointUrl,
        ),
      mayPreserveManifest: (owner, endpointUrl) => {
        const source = this.manifestSource;
        if (
          source === null ||
          owner !== source.owner ||
          owner.observed !== source.observed ||
          !this.hosts.isCurrent(owner) ||
          endpointUrl !== source.endpointUrl
        )
          return false;
        const endpoint = this.options.endpoint();
        return (
          endpoint !== null &&
          endpoint.hostId === owner.hostId &&
          endpoint.websocketUrl === endpointUrl
        );
      },
      onTransportReconnect: (reconnectingMethod) =>
        this.resetMethodSupport(reconnectingMethod),
      nextCredentialSocketSequence: () => ++this.openedCredentialSocketSequence,
      onHostCredentialAck: (hostId, state, canProvision, socketSequence) => {
        this.handleHostCredentialAck(
          hostId,
          state,
          canProvision,
          socketSequence,
        );
      },
      // The passive tap is delivered by the session itself, ahead of the
      // compatibility abort, so it fires on EVERY state-carrying ack rather
      // than only the ones whose method version also happened to negotiate.
      onHostCredentialState: (hostId, state, socketSequence, invitedOwner) => {
        if (!this.acceptsCredentialSocket(hostId, socketSequence)) return;
        // Ownership can change even when this method's version cannot open.
        if (state === "team-unavailable") {
          this.handleHostCredentialAck(hostId, state, false, socketSequence);
        }
        this.options.onHostCredentialState?.(hostId, state);
        this.releasedSignOn?.ownerInvitation?.onCredentialState(
          hostId,
          state,
          invitedOwner,
        );
      },
      onAvailabilityRecovered: (kind) => {
        this.emitAvailabilityRecovered(kind);
      },
    });
    owned = session;
    removeSession = () => {
      this.ownedSessions.delete(session);
      if (this.reconcileMethodSchemaVersion(method)) {
        this.notifyMethodSupportListeners();
      }
    };
    this.ownedSessions.add(session);
    return session;
  }

  /**
   * Tears the client down. `reason` is a short caller-authored tag recorded on
   * the instance and logged, so a later "subscribe on a closed client"
   * warning identifies WHO closed the transport - the instrumentation that
   * pins down any repeat of the closed-client-left-in-context wedge.
   */
  close(reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.detachAdmissionInvalidation?.();
    this.closedReason = reason;
    // Never outlive the transport with a live credential in memory: there is no
    // socket left to deliver it on, and the next client mints its own.
    this.discardAllPendingProvisions();
    this.clearAllProvisionRetries();
    const closeErrors: unknown[] = [];
    const closeMessage = `[stream] WsStreamClient closed (client=${this.instanceId}, reason=${reason}, sessions=${this.ownedSessions.size})`;
    if (this.options.onClientClosed === undefined) {
      console.info(closeMessage);
    } else {
      try {
        this.options.onClientClosed(closeMessage);
      } catch (error) {
        closeErrors.push(error);
      }
    }
    for (const session of Array.from(this.ownedSessions)) {
      session.close();
    }
    this.ownedSessions.clear();
    // Every owned session is closed above, and `applyHostManifest` - the only
    // publisher - is a session callback, so no further notification is owed.
    // Dropping the set here keeps a retired client from retaining consumer
    // closures for as long as something holds the client itself, matching how
    // `closedListeners` is released just below.
    this.methodSupportListeners.clear();
    const listeners = Array.from(this.closedListeners);
    this.closedListeners.clear();
    listeners.forEach((listener) => {
      try {
        listener();
      } catch (error) {
        closeErrors.push(error);
      }
    });
    if (closeErrors.length > 0) {
      console.error(
        `[stream] ${closeErrors.length} close callback(s) threw during close (client=${this.instanceId}, reason=${reason})`,
        closeErrors,
      );
    }
  }

  /**
   * True once `close()` has run. Lets a long-lived consumer that may outlive
   * the client - mirroring the codebase's `isReleased` / `isDisposed` guards -
   * detect a torn-down transport and degrade up front, rather than leaning on
   * the inert-session fallback inside `subscribe()`.
   */
  isClosed(): boolean {
    return this.closed;
  }

  /** The `close()` reason tag, or `null` while the client is still open. */
  getClosedReason(): string | null {
    return this.closedReason;
  }

  /**
   * Whether nothing this client owns is currently disconnected
   * (see {@link IHostStreamClient.isReady}).
   *
   * This client is not one connection: it owns N independent per-method
   * sockets, each with its own status and its own reconnect loop, so "ready"
   * can only mean "none of mine is down". A client that owns NO sessions
   * answers `true` - it has not subscribed to anything, which is not evidence
   * of an outage, and answering `false` there would make a client flip to
   * not-ready every time its last stream is legitimately unsubscribed.
   *
   * Deliberately scoped to owned sessions and nothing else: the point of this
   * method is that a surface can ask the client it actually speaks for.
   */
  isReady(): boolean {
    if (this.closed) {
      return false;
    }
    for (const session of this.ownedSessions) {
      if (!session.isOpen()) {
        return false;
      }
    }
    return true;
  }

  /**
   * Subscribes to the client's terminal `close()`. Fires once, synchronously
   * inside `close()`, after every owned session has been torn down. NOT
   * retro-fired for an already-closed client - callers that may attach late
   * must check `isClosed()` first (the owner-side liveness guard does both).
   */
  onClosed(listener: () => void): () => void {
    if (this.closed) {
      return () => undefined;
    }
    this.closedListeners.add(listener);
    return () => {
      this.closedListeners.delete(listener);
    };
  }

  getMethodSupport<Method extends keyof Registry & string>(
    method: Method,
  ): StreamMethodSupport {
    const own = this.methodSupport.get(method);
    if (own !== undefined) return own;
    return this.seededMethodSupport(method);
  }

  /**
   * What a PREVIOUS handshake with this same host computed for `method`, for a
   * client that has not handshaken yet.
   *
   * The Epic's stream client is minted per session, so without this every Epic
   * open re-derived a fact ~50 boot subscriptions had already established about
   * this host, and paid for it with a serial probe: dial the status lane, wait
   * for its first frame, only then open the records lane.
   *
   * Gated on `hasCompletedHandshake`, which is the whole of the safety
   * argument. Once this client has contacted the host, its own map is the
   * authority INCLUDING when that map is empty: `resetMethodSupport` clears it
   * on reconnect precisely because "a reconnect may be a new host incarnation,
   * so capability evidence must be re-probed", and `epic-adapter-selection.ts`
   * HOLDS its installed arm through the resulting `unknown` window rather than
   * re-deciding. Answering from the memo there would overturn both. So the seed
   * speaks once, before first contact, and then never again for this client.
   *
   * POSITIVE EVIDENCE ONLY, and the two directions are not symmetric. A stale
   * `supported` is self-correcting at a cost the registry header already
   * budgets for: the subscribe is rejected and `onRequiredLaneUnsupported`
   * falls back to legacy. A stale `unsupported` is what a host UPGRADED IN
   * PLACE leaves behind - `hostId` survives an upgrade, so the entry outlives
   * the fact - and `readEpicAdapterVerdict` treats an explicit `unsupported`
   * as a DECISION (`legacy`) rather than as the `undecided` that runs the
   * probe. So every newly minted client on the upgraded host installs and
   * subscribes the legacy arm, and only that unnecessary handshake can replace
   * the verdict, at the price of a replica replacement onto the lanes
   * mid-session. That reinstates the speculative legacy open and the extra
   * round trip this memo exists to remove, exactly after the auto-update that
   * makes the lanes available.
   *
   * Withholding a negative degrades to `unknown`, which is the pre-memo
   * behaviour and the probe path - correct by construction, and the whole win
   * this lever was measured for is on the positive side anyway.
   */
  private seededMethodSupport(method: string): StreamMethodSupport {
    if (this.hasCompletedHandshake) return "unknown";
    if (this.options.hostId === null) return "unknown";
    const memoized = getMemoizedStreamMethodSupport(
      this.options.hostId,
      method,
    );
    return memoized === "supported" ? "supported" : "unknown";
  }

  /**
   * A LIVE session's negotiated version wins; otherwise the version the
   * peer's manifest says a subscribe would settle on. The order matters and
   * is not a preference: an open session has already declared a version on
   * the wire, and the manifest cache is a prediction of that same value - so
   * only where there is nothing live to report does the prediction speak.
   */
  getMethodSchemaVersion<Method extends keyof Registry & string>(
    method: Method,
  ): SchemaVersion | null {
    return (
      this.methodSchemaVersions.get(method) ??
      this.manifestSchemaVersions.get(method) ??
      null
    );
  }

  subscribeMethodSupport(listener: () => void): () => void {
    // A closed client's method support can no longer change - every session is
    // gone and the cached versions above are frozen - so nothing is ever owed
    // to a listener registered now. Without this the `close()` clear is only
    // half a fix: `useSyncExternalStore` re-subscribes on client identity, so
    // a consumer re-rendering after retirement would re-populate a set that is
    // never cleared or notified again.
    if (this.closed) {
      return () => undefined;
    }
    this.methodSupportListeners.add(listener);
    return () => {
      this.methodSupportListeners.delete(listener);
    };
  }

  /**
   * Subscribes to positive evidence that the host endpoint just RECOVERED
   * availability after a period of being unreachable or unresponsive. Fired by
   * any owned session when (a) it re-opens after a drop (its status was
   * `"reconnecting"` when the handshake completed), reported as
   * `"reconnect"`, or (b) a heartbeat pong lands after a stall-length gap
   * WITHOUT the socket ever dropping - the host-event-loop-stall case, where
   * an established stream survives the 60s pong cutoff while fresh unary
   * dials time out and strand their queries in a permanent error state - or
   * answers a wake probe, both reported as `"stall"`: the socket survived,
   * so the process answering is the one that answered before. Consumers use
   * this to drive `HostClient.notifyHostAvailabilityRecovered(hostId, kind)`
   * so those stranded queries refetch; multiple sessions recovering at once
   * each fire, so consumers should coalesce.
   */
  subscribeAvailabilityRecovered(
    listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    this.availabilityRecoveredListeners.add(listener);
    return () => {
      this.availabilityRecoveredListeners.delete(listener);
    };
  }

  /**
   * Proactively drops and re-dials every open session immediately. Driven by a
   * device-wake / network-online signal: after an OS sleep the sockets can be
   * half-open (frozen by the OS) while the client still believes it is
   * subscribed, and it would otherwise wait out the full pong timeout (~60s)
   * before noticing and re-subscribing. Forcing the reconnect now makes the
   * host re-run its subscribe handler (re-registering the live request
   * context) within seconds of wake. No-op on a closed client.
   */
  /**
   * Pushes the freshly-rotated bearer onto every open session so each host
   * connection updates its credential lease IN PLACE, with no reconnect. Called
   * by the owner right after a proactive (or reactive) token refresh rotates the
   * lease. Sessions that are mid-reconnect - or whose host did not advertise
   * `credentialUpdate` support - simply skip; their next open frame already
   * carries the fresh bearer. No-op on a closed client.
   */
  notifyBearerRotated(): void {
    if (this.closed) {
      return;
    }
    for (const session of Array.from(this.ownedSessions)) {
      session.pushCredentialUpdate();
    }
  }

  /**
   * Pushes the current cloud verdict onto every open session so each host
   * connection updates what its credential may BUY, in place, with no
   * reconnect. Called by the owner on a verdict transition in EITHER direction.
   *
   * Both directions, deliberately. A demotion is the urgent one - it is what
   * stops host-side background work spending on a refused account - but the
   * regain matters too: without it a session demoted and then verified again
   * stays refused on the host until something unrelated forces a redial.
   *
   * Sessions mid-reconnect, and hosts that did not advertise the capability,
   * simply skip; their next open frame carries the verdict. No-op on a closed
   * client.
   */
  notifyCloudVerdictChanged(): void {
    if (this.closed) {
      return;
    }
    for (const session of Array.from(this.ownedSessions)) {
      session.pushCloudVerdictUpdate();
    }
  }

  reconnectAll(reason: string, options: ReconnectAllOptions): void {
    if (this.closed) {
      return;
    }
    // Wake-recovery trace (piped to the desktop log via the renderer-console
    // bridge): proves the wake signal arrived and how many sessions re-dialed.
    console.debug(
      `[stream] reconnectAll reason=${reason} sessions=${this.ownedSessions.size} probeFirst=${options.probeFirst}`,
    );
    for (const session of Array.from(this.ownedSessions)) {
      if (options.probeFirst) {
        session.reconnectIfUnresponsive(reason);
      } else {
        session.forceReconnect(reason);
      }
    }
  }

  /** See {@link IHostStreamClient.noteHostMayHaveRestarted}: per socket, so an open sibling is left alone. */
  noteHostMayHaveRestarted(_reason: string): void {
    if (this.ownedSessions.size === 0) {
      // Nothing here will handshake again on its own, and a consumer told
      // `unsupported` opens nothing. Back to what a client that has not met
      // the host answers.
      this.hasCompletedHandshake = false;
      this.forgetHostManifest(false);
      return;
    }
    for (const session of Array.from(this.ownedSessions)) {
      session.redialIfWaiting();
    }
    this.forgetMissingMethods();
  }

  private acceptsCredentialSocket(
    hostId: string,
    socketSequence: number,
  ): boolean {
    return (
      !this.closed &&
      socketSequence > (this.teamCredentialSocketBarriers.get(hostId) ?? 0)
    );
  }

  /**
   * Team unavailability fences older handshakes. Otherwise a peer that
   * accepts provisioning has two jobs, in this order:
   *
   *   1. deliver a credential minted earlier that never found a live socket;
   *   2. otherwise start one mint for a host reporting it has none.
   *
   * Delivery comes first so a reconnect finishes an interrupted handoff rather
   * than minting a second credential and orphaning the first as a phantom row in
   * Devices & Sessions.
   */
  private handleHostCredentialAck(
    hostId: string,
    state: HostCredentialState,
    canProvision: boolean,
    socketSequence: number,
  ): void {
    if (!this.acceptsCredentialSocket(hostId, socketSequence)) {
      return;
    }
    // Recorded before anything else can return early, so no path through this
    // method can lose a transition. A state that never reaches the map is
    // indistinguishable from one that never happened, and the very next ack
    // would then read as "unchanged" against a stale predecessor.
    const previousState = this.lastHostCredentialState.get(hostId) ?? null;
    this.lastHostCredentialState.set(hostId, state);
    if (state === "team-unavailable") {
      // A sibling's delayed ack was formed before this observation. Only a
      // new open can establish that provisioning became appropriate again.
      this.teamCredentialSocketBarriers.set(
        hostId,
        this.openedCredentialSocketSequence,
      );
      if (previousState !== state) {
        this.provisionGenerations.set(
          hostId,
          (this.provisionGenerations.get(hostId) ?? 0) + 1,
        );
      }
      this.discardPendingProvision(hostId);
      this.clearProvisionRetry(hostId);
      this.provisionAttemptedHostIds.delete(hostId);
      this.handedOffHostIds.delete(hostId);
      return;
    }
    if (!canProvision) return;
    if (
      previousState !== state &&
      (state === "missing" || state === "needs-reauth")
    ) {
      // A host that HAD a credential and no longer has a usable one. The two
      // states it can arrive in are the two the host uses to ask for another:
      // `missing` after a discard (revoked, owner switch), `needs-reauth`
      // after a burn - including the burn this change adds for a freshly
      // refreshed credential the cloud refused anyway, which is the whole
      // reason the re-arm has to exist at all. Without it that burn is a
      // one-way door for the rest of the app session: the host stops serving
      // its credential, asks for a replacement on every `openAck`, and the
      // client - having minted once, hours ago, successfully - never answers.
      this.provisionAttemptedHostIds.delete(hostId);
      // Whatever we handed this host, it is not holding it any more.
      this.handedOffHostIds.delete(hostId);
    }
    if (this.flushPendingProvision(hostId)) {
      return;
    }
    if (state === "active") {
      return;
    }
    const mint = this.liveHostCredentialMint(hostId);
    if (mint === null) {
      return;
    }
    if (this.provisionAttemptedHostIds.has(hostId)) {
      return;
    }
    if (!HOST_ID_UUID_PATTERN.test(hostId)) {
      // The server rejects a non-UUID hostId outright - such a host cannot hold
      // a delegated credential at all. Checked here so a legacy host does not
      // spend a mint request on every app run to be told 400.
      this.provisionAttemptedHostIds.add(hostId);
      console.debug(
        `[stream] host credential provisioning skipped, hostId is not a UUID (client=${this.instanceId}, host=${hostId})`,
      );
      return;
    }
    this.provisionAttemptedHostIds.add(hostId);
    void this.runMintFlow(mint, hostId, state);
  }

  /**
   * The host-credential mint flow, or `null` while the live bearer is not this
   * client's user. The flow mints with the live account's bearer and the
   * credential travels on this client's connection, which opened as
   * `options.userId`; after a switch it would be the next user's credential on
   * that connection. What a mint already running at a switch returns is the
   * flow's own decision. A connection a released host opened with the sign-in
   * holds no host-only token; its sign-in is bound to the same user.
   */
  private liveHostCredentialMint(
    hostId: string,
  ): HostCredentialMintFlow | null {
    const live =
      this.bearer(hostId, NO_MINT_CALLER) ??
      this.releasedSignOn?.signIn() ??
      null;
    return live === null ? null : this.options.hostCredentialMint;
  }

  private async runMintFlow(
    mint: HostCredentialMintFlow,
    hostId: string,
    state: Exclude<HostCredentialState, "active" | "team-unavailable">,
  ): Promise<void> {
    const generation = this.provisionGenerations.get(hostId) ?? 0;
    let outcome: HostCredentialMintOutcome;
    try {
      outcome = await mint({ hostId, reason: state });
    } catch (cause) {
      console.warn("[stream] host-credential mint flow threw", {
        kind: "error",
      });
      console.debug(
        `[stream] host-credential mint flow threw (client=${this.instanceId}, host=${hostId})`,
        cause,
      );
      return;
    }
    if (generation !== (this.provisionGenerations.get(hostId) ?? 0)) return;
    if (outcome.kind === "pending-elsewhere") {
      // This client has not actually spent an attempt - the app is waiting on
      // a claim or a backoff window, not refusing. Give the marker back, and
      // arm the retry ourselves: the host's state does NOT change while that
      // window runs (it keeps reporting `needs-reauth`), so there is no edge
      // left to wake anybody, and "the next ack will ask again" is only true
      // if something else happens to reconnect.
      this.provisionAttemptedHostIds.delete(hostId);
      this.armProvisionRetry(hostId, outcome.retryAfterMs, state);
      return;
    }
    if (outcome.kind !== "provisioned") {
      // The attempt marker stays set, so this client asks again only when the
      // host's reported state changes. A host left like that has no credential
      // of its own, and this line is the only record of how it got there.
      console.warn(
        `[stream] host credential not provisioned; not asking again until the host reports a different state (client=${this.instanceId}, host=${hostId}, state=${state})`,
      );
      return;
    }
    if (this.closed) {
      // Nothing can deliver it and nothing will collect it later.
      console.warn(
        `[stream] dropped a minted host credential, the client closed before delivery (client=${this.instanceId}, host=${hostId})`,
      );
      return;
    }
    // The access JWS the host verifies on handoff is short-lived, so a
    // credential that cannot be delivered inside its own lifetime is dead on
    // arrival. The deadline comes from the SERVER's `expiresIn` rather than from
    // decoding the token: an undecodable token would otherwise yield "no
    // deadline", which is precisely the case that must not be held forever.
    const holdForMs = Math.max(0, outcome.expiresIn * 1_000);
    this.discardPendingProvision(hostId);
    const pending: PendingHostCredentialProvision = {
      hostId,
      token: outcome.token,
      refreshToken: outcome.refreshToken,
      familyId: outcome.familyId,
      provisionedAt: outcome.provisionedAt,
      // Armed rather than checked lazily. A credential whose host never comes
      // back produces no further `openAck`, so a lazy check would never run and
      // the refresh JWE - a 30-day credential - would sit in renderer memory for
      // the life of the process.
      expiryTimer: setTimeout(() => {
        this.onPendingProvisionExpired(hostId);
      }, holdForMs),
    };
    this.pendingProvisions.set(hostId, pending);
    this.flushPendingProvision(hostId);
  }

  private onPendingProvisionExpired(hostId: string): void {
    if (!this.pendingProvisions.has(hostId)) {
      return;
    }
    // The server-side row lives on as a host session nobody holds; the next
    // successful provisioning of this host supersedes it, so it self-heals
    // rather than needing cleanup here. The attempt marker stays set on purpose:
    // re-minting from this same client would supersede a credential that may
    // since have been delivered by another one.
    this.discardPendingProvision(hostId);
    console.warn(
      `[stream] discarded host credential that expired before delivery (client=${this.instanceId}, host=${hostId})`,
    );
  }

  /**
   * Re-asks for a credential once the wait a `pending-elsewhere` answer named
   * has passed.
   *
   * Jittered so several transports told to wait on the SAME claim do not all
   * come back on the same millisecond and re-race the thing the claim exists
   * to serialize.
   *
   * Every precondition is re-checked at fire time rather than captured: this
   * runs up to an hour later (the ladder's top rung), by which point the
   * client may be closed, the credential may have been delivered by somebody
   * else, or this client may already be mid-attempt.
   *
   * `reason` is the state that BOUGHT the retry, carried rather than re-read.
   * Re-reading it made the mint's reason a function of the last arrival, and
   * the last arrival is exactly what cannot be trusted here.
   *
   * ## What is allowed to cancel this, and what is not
   *
   * A reported `active` is NOT. It has no provenance: an acknowledgment
   * formed before the burn can be processed after this timer was armed - the
   * arm sits behind a mint round trip, so an ack in flight across it is
   * ordinary rather than exotic - and consuming the retry on one strands the
   * host with nothing left to wake it while its socket stays up. That is the
   * same reason `noteHostCredentialState` is inert, applied to the same
   * report.
   *
   * Only {@link handedOffHostIds} - a delivery this client performed - and a
   * live attempt marker stop it.
   *
   * The accepted cost of that: if ANOTHER transport delivered and the
   * app-wide adoption claim has since lapsed, this re-asks and the fresh mint
   * supersedes a credential that was working. That is bounded on both ends -
   * inside the claim window the flow answers `pending-elsewhere` and re-arms
   * instead of minting, and the escalation ladder caps how often it can
   * repeat - and it resolves to a provisioned host, whereas the failure it
   * replaces resolves to an unprovisioned one.
   */
  private armProvisionRetry(
    hostId: string,
    retryAfterMs: number,
    reason: Exclude<HostCredentialState, "active" | "team-unavailable">,
  ): void {
    if (this.closed) {
      return;
    }
    this.clearProvisionRetry(hostId);
    // FLOORED, and that floor is load-bearing rather than tidy. A wait can
    // legitimately arrive at or near zero - a claim that expired between the
    // flow's gate and its own clock read - and without a floor the retry fires
    // immediately, is answered `pending-elsewhere` again, and spins. Nothing
    // downstream bounds that: the flow's gates are cheap and would happily
    // answer thousands of times a second.
    const delayMs =
      Math.max(retryAfterMs, PROVISION_RETRY_MIN_DELAY_MS) +
      Math.floor(Math.random() * PROVISION_RETRY_JITTER_MS);
    const timer = setTimeout(() => {
      this.provisionRetryTimers.delete(hostId);
      if (this.closed) {
        return;
      }
      const mint = this.liveHostCredentialMint(hostId);
      if (mint === null) {
        return;
      }
      if (this.handedOffHostIds.has(hostId)) {
        // We carried a credential to this host ourselves and it has not asked
        // again since. Nothing to re-ask for, and this is the one form of
        // "recovered" that does not depend on believing a report.
        return;
      }
      if (this.provisionAttemptedHostIds.has(hostId)) {
        // An `openAck` beat the timer to it and an attempt is already running
        // or spent. Re-asking here would double-mint the very host the claim
        // is protecting.
        return;
      }
      this.provisionAttemptedHostIds.add(hostId);
      void this.runMintFlow(mint, hostId, reason);
    }, delayMs);
    this.provisionRetryTimers.set(hostId, timer);
  }

  private clearProvisionRetry(hostId: string): void {
    const timer = this.provisionRetryTimers.get(hostId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.provisionRetryTimers.delete(hostId);
    }
  }

  private clearAllProvisionRetries(): void {
    for (const timer of this.provisionRetryTimers.values()) {
      clearTimeout(timer);
    }
    this.provisionRetryTimers.clear();
  }

  /** Drops one held credential and disarms its timer. Safe to call twice. */
  private discardPendingProvision(hostId: string): void {
    const pending = this.pendingProvisions.get(hostId);
    if (pending === undefined) {
      return;
    }
    clearTimeout(pending.expiryTimer);
    this.pendingProvisions.delete(hostId);
  }

  private discardAllPendingProvisions(): void {
    for (const hostId of Array.from(this.pendingProvisions.keys())) {
      this.discardPendingProvision(hostId);
    }
  }

  /**
   * Hands the credential held for `hostId` to the first live session bound to
   * that host. Returns whether anything was delivered - `false` also covers
   * "there was nothing held", which is the common path.
   */
  private flushPendingProvision(hostId: string): boolean {
    const pending = this.pendingProvisions.get(hostId);
    if (pending === undefined) {
      return false;
    }
    for (const session of Array.from(this.ownedSessions)) {
      if (session.pushHostCredentialProvision(hostId, pending)) {
        this.discardPendingProvision(hostId);
        // ASSUMED-ADOPTED, and recorded so the re-arm edge can see it. Nothing
        // acks an adoption: the host confirms only on its NEXT `openAck`, and
        // the socket that just carried the credential last reported
        // `needs-reauth`. Leaving that as the remembered state made a later
        // burn look like no transition at all - same state, marker still set -
        // so the replacement mint was suppressed for the life of the client.
        //
        // Optimistic on purpose. If the host in fact did not adopt, its next
        // ack says `missing`/`needs-reauth` and corrects this, which is a
        // transition and therefore re-arms; the app-wide claim and the
        // escalation ladder still bound how often that can turn into a mint.
        this.lastHostCredentialState.set(hostId, "active");
        // Recorded separately from the line above because only THIS fact has
        // provenance. See {@link handedOffHostIds}.
        this.handedOffHostIds.add(hostId);
        return true;
      }
    }
    return false;
  }

  private emitAvailabilityRecovered(kind: AvailabilityRecoveryKind): void {
    if (this.closed) {
      return;
    }
    // Guarded per listener: the emission happens inside a session's inbound
    // frame handling (the pong path), so a throwing consumer must not break
    // the socket's message processing or the other listeners.
    for (const listener of Array.from(this.availabilityRecoveredListeners)) {
      try {
        listener(kind);
      } catch (error) {
        console.error(
          `[stream] availability-recovered listener threw (client=${this.instanceId})`,
          error,
        );
      }
    }
  }

  private updateMethodSupport(
    method: string,
    support: StreamMethodSupport,
  ): boolean {
    const previous = this.methodSupport.get(method) ?? "unknown";
    const versionChanged = this.reconcileMethodSchemaVersion(method);
    if (previous === support && !versionChanged) {
      return false;
    }
    this.methodSupport.set(method, support);
    return true;
  }

  private applyHostManifest(
    theirManifest: ConnectionManifest,
    subscribedMethod: string,
    subscribedMethodSupport: "supported" | "unsupported",
    handshakeHostId: string | null,
    owner: HostInstance | null,
    endpointUrl: string | null,
  ): void {
    this.manifestSource =
      owner === null || owner.observed === null || endpointUrl === null
        ? null
        : { owner, observed: owner.observed, endpointUrl };
    // First contact. From here on this client answers only from its own
    // evidence - see `seededMethodSupport`.
    this.hasCompletedHandshake = true;

    const myManifest = selectConnectionManifestForPeer(
      this.options.registry,
      buildStreamManifest(this.options.registry, CLIENT_SERVED_STREAM_MAJORS),
      theirManifest,
    );
    let changed = false;
    for (const method of Object.keys(myManifest)) {
      if (method === subscribedMethod) {
        changed =
          this.updateMethodSupport(method, subscribedMethodSupport) || changed;
        // The subscribing session publishes its own negotiated version, which
        // is the real thing rather than a prediction of it. Recording the
        // prediction too keeps the entry alive across that session's disposal,
        // when the live map drops back to nothing but the peer's manifest is
        // still just as true as it was a moment earlier.
        //
        // Only when the method actually negotiated. On the incompatible
        // handshake path this session's method is `unsupported`, and a
        // prediction recorded anyway - a same-major minor the registry cannot
        // bridge to still yields one - made `getMethodSchemaVersion()` report
        // a usable version for a method that cannot subscribe.
        changed =
          this.recordManifestSchemaVersion(
            method,
            myManifest,
            theirManifest,
            subscribedMethodSupport === "supported",
          ) || changed;
        if (handshakeHostId !== null) {
          recordNegotiatedStreamMethodSupport(
            handshakeHostId,
            method,
            subscribedMethodSupport,
          );
        }
        continue;
      }
      const compat = checkStreamMethodCompatibility(
        this.options.registry,
        myManifest,
        theirManifest,
        "client",
        method,
      );
      const support: "supported" | "unsupported" = compat.ok
        ? "supported"
        : "unsupported";
      changed =
        this.updateMethodSupportFromManifest(method, support) || changed;
      changed =
        this.recordManifestSchemaVersion(
          method,
          myManifest,
          theirManifest,
          compat.ok,
        ) || changed;
      if (handshakeHostId !== null) {
        recordNegotiatedStreamMethodSupport(handshakeHostId, method, support);
      }
    }
    if (handshakeHostId !== null) {
      // The per-HOST version publication, from the map this loop just rebuilt.
      // `manifestSchemaVersions` is the right source rather than
      // `methodSchemaVersions`: the latter holds only what live sessions of
      // THIS client negotiated, which is empty for every method nobody here
      // subscribed to, while a host-keyed reader is asked precisely about
      // methods its caller has no session for. Published as a whole map so a
      // re-handshake REPLACES the host's answer instead of leaving a method a
      // new incarnation no longer bridges behind.
      recordNegotiatedStreamMethodVersions(
        handshakeHostId,
        this.manifestSchemaVersions,
      );
    }
    if (changed) {
      this.notifyMethodSupportListeners();
    }
  }

  /**
   * Caches what a subscribe on `method` would put on the wire, from the peer's
   * manifest alone.
   *
   * `bridgeable` is `checkStreamMethodCompatibility`'s verdict, and gating on
   * it is what makes the arithmetic below exact rather than approximate: it is
   * the proof that the majors match and that the older side's minor has a
   * contract in the registry, which is the precondition
   * {@link prepareStreamSubscribeRequest} is written against. An unbridgeable
   * method has no version a subscribe could declare, so it caches none.
   */
  private recordManifestSchemaVersion(
    method: string,
    myManifest: ConnectionManifest,
    theirManifest: ConnectionManifest,
    bridgeable: boolean,
  ): boolean {
    const previous = this.manifestSchemaVersions.get(method) ?? null;
    const next = bridgeable
      ? predictedSubscribeSchemaVersion(
          myManifest[method] ?? null,
          theirManifest[method] ?? null,
        )
      : null;
    if (previous?.major === next?.major && previous?.minor === next?.minor) {
      return false;
    }
    if (next === null) {
      this.manifestSchemaVersions.delete(method);
      return true;
    }
    this.manifestSchemaVersions.set(method, next);
    return true;
  }

  private updateMethodSupportFromManifest(
    method: string,
    support: "supported" | "unsupported",
  ): boolean {
    // Another session's process manifest is capability evidence, not evidence
    // that this method's already-open sessions lost their negotiations.
    const previous = this.methodSupport.get(method) ?? "unknown";
    if (previous === support) {
      return false;
    }
    this.methodSupport.set(method, support);
    return true;
  }

  private resetMethodSupport(reconnectingMethod: string): void {
    // A reconnect may be a new host incarnation, so capability evidence is
    // client-wide and must be re-probed. Negotiated schema versions belong to
    // individual live sessions, though. Rebuild the method-level view from the
    // remaining sessions so another repo's still-open stream keeps v1.2 frame
    // routing while this session negotiates again.
    this.forgetHostManifest(
      this.reconcileMethodSchemaVersion(reconnectingMethod),
    );
  }

  // Keep positive evidence for version-gated consumers: a ready sibling
  // won't handshake again to restore the manifest's version predictions.
  private forgetMissingMethods(): void {
    const missing = Array.from(this.methodSupport).filter(
      ([, support]) => support === "unsupported",
    );
    if (missing.length === 0) return;
    for (const [method] of missing) this.methodSupport.delete(method);
    this.notifyMethodSupportListeners();
  }

  /** `versionChanged`: the caller already moved a negotiated version, so listeners are owed a call either way. */
  private forgetHostManifest(versionChanged: boolean): void {
    this.manifestSource = null;
    const hadMethodSupport = this.methodSupport.size > 0;
    // The manifest predictions are derived from the SAME evidence
    // `methodSupport` is, so they are re-probed on the same terms: a new
    // incarnation may answer a different set of methods at different minors,
    // and a stale prediction is worse than none because it reads as learned.
    const hadManifestVersions = this.manifestSchemaVersions.size > 0;
    if (!hadMethodSupport && !versionChanged && !hadManifestVersions) {
      return;
    }
    this.methodSupport.clear();
    this.manifestSchemaVersions.clear();
    this.notifyMethodSupportListeners();
  }

  private reconcileMethodSchemaVersion(method: string): boolean {
    const previous = this.methodSchemaVersions.get(method) ?? null;
    let liveVersion: SchemaVersion | null = null;
    for (const session of this.ownedSessions) {
      if (session.getMethod() !== method) {
        continue;
      }
      const sessionVersion = session.getNegotiatedSchemaVersion();
      if (sessionVersion !== null) {
        liveVersion = sessionVersion;
        break;
      }
    }
    if (liveVersion === null) {
      this.methodSchemaVersions.delete(method);
    } else {
      this.methodSchemaVersions.set(method, liveVersion);
    }
    return !schemaVersionEqual(previous, liveVersion);
  }

  // Guarded per listener, for the same reason as `emitAvailabilityRecovered`
  // above: this publishes from `applyHostManifest`, which runs inside a
  // session's `openAck` handling, so a throwing consumer would break that
  // session's inbound processing and the listeners queued behind it rather
  // than only itself. The local-plane twin of the same guard on
  // `RemoteSession.notifyMethodSupportListeners`.
  private notifyMethodSupportListeners(): void {
    for (const listener of Array.from(this.methodSupportListeners)) {
      try {
        listener();
      } catch (error) {
        console.error(
          `[stream] method-support listener threw (client=${this.instanceId})`,
          error,
        );
      }
    }
  }
}

/**
 * Caller-side parameter payload for a streaming method, inferred from the
 * contract's `openRequestSchema`.
 */
export type ParamsOf<
  Registry extends VersionedStreamRpcRegistry,
  Method extends keyof Registry & string,
> = ExtractOpenRequest<Registry[Method]>;

export type { StreamMethodSupport } from "@traycer/protocol/host-transport/stream-session";
import type { StreamMethodSupport } from "@traycer/protocol/host-transport/stream-session";

/** A minted host credential held only until a live session can carry it. */
interface PendingHostCredentialProvision {
  readonly hostId: string;
  readonly token: string;
  readonly refreshToken: string;
  readonly familyId: string;
  readonly provisionedAt: string;
  /** Disarmed on delivery, on replacement, and on client close. */
  readonly expiryTimer: TimerHandle;
}

/**
 * The server requires a UUID hostId (`Host.hostId` is a Postgres `uuid`, so a
 * non-UUID cannot even be looked up on refresh) and answers 400 otherwise.
 * Mirrored client-side purely to avoid entering the INTERACTIVE mint for a host
 * that can never hold a credential.
 */
/**
 * Floor under any `pending-elsewhere` retry. See {@link WsStreamClient.armProvisionRetry}
 * - a near-zero wait must not become a spin.
 */
const PROVISION_RETRY_MIN_DELAY_MS = 1_000;
/**
 * Spread over the retry, so several transports told to wait on the SAME claim
 * do not all come back on one millisecond and re-race what the claim exists to
 * serialize.
 */
const PROVISION_RETRY_JITTER_MS = 250;

const HOST_ID_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function schemaVersionEqual(
  a: SchemaVersion | null,
  b: SchemaVersion | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.major === b.major && a.minor === b.minor;
}

function incompatiblePinnedStreamDetails(
  method: string,
  requiredVersion: SchemaVersion,
  hostVersion: SchemaVersion | undefined,
): FatalErrorDetails {
  return {
    code: "INCOMPATIBLE",
    reason: `Stream method '${method}' requires schema @${requiredVersion.major}.${requiredVersion.minor}`,
    incompatibleMethods: [
      {
        method,
        clientCanonical: requiredVersion,
        hostCanonical: hostVersion ?? null,
        blocking:
          hostVersion === undefined ? "host-missing-method" : "no-bridge",
      },
    ],
    upgradeGuidance: null,
  };
}

type ExtractOpenRequest<MethodRegistry> =
  MethodRegistry extends Readonly<Record<number, infer Line>>
    ? Line extends {
        readonly versions: Readonly<Record<number, infer Entry>>;
      }
      ? Entry extends {
          readonly contract: {
            readonly openRequestSchema: infer OpenSchema;
          };
        }
        ? OpenSchema extends { readonly _output: infer Output }
          ? Output
          : unknown
        : unknown
      : unknown
    : unknown;

interface LocalAttempt {
  readonly owner: HostInstance;
  readonly url: string;
  readonly version: string | null;
}

interface StreamSessionOptions<Registry extends VersionedStreamRpcRegistry> {
  readonly method: keyof Registry & string;
  readonly discoveryObserver: StreamDiscoveryObserver | null;
  /**
   * Read once per wire subscribe, and handed the version the params are about
   * to be declared at. This transport always knows it by then -
   * {@link selectStreamSubscribeVersion} decides it from the two manifests, on
   * the line above the read - so the argument is never `null` here, unlike the
   * `IStreamClient` seam this is invoked from.
   */
  readonly paramsProvider: (onWireVersion: SchemaVersion) => unknown;
  readonly claimDeclaration: (() => boolean) | undefined;
  readonly declarationStillAuthorized: (() => boolean) | undefined;
  /** Exact client version to declare; rejects older peers before subscribe. */
  readonly requiredSchemaVersion: SchemaVersion | null;
  readonly registry: Registry;
  readonly endpoint: HostEndpointProvider;
  /** `WsStreamClientOptions.hostId`: when set, the only host this session dials. */
  readonly boundHostId: string | null;
  /** The client's bearer with this session already bound as the caller of any mint a read starts. */
  readonly bearer: (hostId: string) => OpenFrameBearerSource | null;
  readonly probeToken: WsStreamClientOptions<Registry>["probeToken"];
  readonly localOpenAuth: LocalOpenAuth | undefined;
  /** The only door a session reaches, fenced by host instance. */
  readonly door: InstanceDoor | undefined;
  readonly localVersion: WsStreamClientOptions<Registry>["localVersion"];
  readonly watchLocalReplacement: WsStreamClientOptions<Registry>["watchLocalReplacement"];
  readonly hosts: ReleasedHostMemory;
  readonly releasedWayTaken: ((instance: HostInstance) => void) | undefined;
  readonly releasedSignOn: ReleasedSignOn | null;
  /** See `WsStreamClientOptions.cloudAuthorized`; asked for the socket's host. */
  readonly cloudAuthorized: ((hostId: string) => boolean) | undefined;
  readonly auth: StreamAuthRevalidator | null;
  /** See `WsStreamClientOptions.clock`. */
  readonly clock: ServerClockSkewSignal | null;
  readonly evidence: TransportEvidenceReporter;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly dialTimeoutMs: number;
  readonly openAckTimeoutMs: number;
  readonly pingIntervalMs: number;
  readonly pongTimeoutMs: number;
  readonly initialBackoffMs: number;
  readonly maxBackoffMs: number;
  /**
   * Already projected to the wire shape by the owning client: every session
   * this client opens sends the same process constant, so it is serialized
   * once rather than per session and per redial.
   */
  readonly clientIdentity: ClientHandshakeIdentity;
  readonly capabilities: readonly string[];
  readonly onDispose: () => void;
  readonly onManifest: (
    manifest: ConnectionManifest,
    subscribedMethod: keyof Registry & string,
    support: "supported" | "unsupported",
    /**
     * The host this handshake was with (`openFrameHostId`), or `null` when the
     * open frame named none. Carried so the client can attribute the verdicts
     * it computes to a HOST rather than to itself - see
     * `stream-method-support-registry.ts`.
     */
    hostId: string | null,
    owner: HostInstance | null,
    endpointUrl: string | null,
  ) => void;
  readonly mayPreserveManifest: (
    owner: HostInstance | null,
    endpointUrl: string | null,
  ) => boolean;
  readonly onTransportReconnect: (
    reconnectingMethod: keyof Registry & string,
  ) => void;
  /**
   * Reports the connected host's state after the method's handshake, with
   * the provisioning capability and the order of this socket's open frame.
   * The owning client fences reports across sibling sessions.
   */
  readonly nextCredentialSocketSequence: () => number;
  readonly onHostCredentialAck: (
    hostId: string,
    state: HostCredentialState,
    canProvision: boolean,
    socketSequence: number,
  ) => void;
  /**
   * Passive observation of the same state, delivered EARLIER than
   * `onHostCredentialAck` - before this session's application method can abort
   * the handshake on a version mismatch. The credential state is a handshake
   * fact, not a per-method one, so an observer must see it even from a host
   * this build cannot subscribe to. `null` when nobody is watching.
   */
  readonly onHostCredentialState:
    | ((
        hostId: string,
        state: HostCredentialState,
        socketSequence: number,
        invitedOwner: HostInstance | null,
      ) => void)
    | null;
  /**
   * Reports positive host-recovery evidence to the owning client, with the
   * kind of edge that produced it - see
   * `WsStreamClient.subscribeAvailabilityRecovered` for the two emission
   * sites, why they exist, and which kind each reports.
   */
  readonly onAvailabilityRecovered: (kind: AvailabilityRecoveryKind) => void;
}

/**
 * Slack added to `pingIntervalMs` before a pong gap counts as recovery
 * evidence. On a healthy connection consecutive pongs arrive one ping
 * interval apart (the ping timer is exact; the pong round-trip is
 * RTT-scale), so a gap exceeding the interval by several seconds means at
 * least one ping sat unanswered - the host was unresponsive and has just
 * come back. Kept well under `pongTimeoutMs - pingIntervalMs` so this
 * detects the stalls the drop cutoff deliberately tolerates.
 *
 * The gap alone is not enough, and this used to be the accepted "benign
 * false positive": a renderer whose timers ran late (throttled, busy, or
 * paused) sends its ping late, so the gap between two pongs stretches while
 * the host answered every ping within milliseconds. Each such pong reported a
 * host recovery, every stream client in the window reported it independently,
 * and the resulting host-scope sweep re-issued every active host query. On a
 * desktop with a dozen tabs that was a sweep a minute all day (2026-09-03
 * field measurement: 489 sweeps in 10.5 h, none of them a real outage). The
 * pong handler therefore also requires that the HOST took at least this long
 * to answer the oldest unanswered ping - a stall is the host's delay, and a
 * late ping is the client's own.
 */
const PONG_GAP_RECOVERY_SLACK_MS = 5_000;

/**
 * How long a wake liveness probe waits for a pong before declaring the socket
 * dead and re-dialing (see `WsStreamSession.reconnectIfUnresponsive`).
 *
 * This value IS the wake mechanism: a half-open socket fails only by timeout,
 * so nothing else distinguishes "survived the sleep" from "gone". Too short and
 * a slow-but-alive session is dropped, re-creating the wake-vs-Wi-Fi race the
 * probe exists to end; too long and a genuinely dead remote session recovers
 * later than the old unconditional re-dial. 5s clears any plausible
 * localhost/LAN round trip with room to spare while staying far under the
 * heartbeat's own pong timeout.
 */
const WAKE_PROBE_TIMEOUT_MS = 5_000;

/**
 * One dial sequence's sign-in refresh budget: at most one refresh authn
 * answered. `running` is the refresh in flight, which refusals of the same
 * sequence join. A refresh writes only to the sequence it started under, so a
 * later sequence is never spent by it and never joins it.
 */
interface DialSequence {
  readonly owner: HostInstance | null;
  spent: boolean;
  running: Promise<SignInRefusalAnswer> | null;
}

/**
 * How a refusal recovered, in the stream's own names. `adopted`: the lease now
 * presents a sign-in other than the refused one, which authn did not rotate,
 * so it redials as a rotation does and counts nothing toward the no-progress
 * bound. `refusal-unjudged`: a spent recovery judged the refusal neither
 * rejected nor outlived; it backs off with the streak untouched. A
 * `SignInVerdict` is a rejection of the sign-in it names, which the terminal
 * close carries.
 */
type SignInRefusalAnswer =
  | RevalidateOutcome
  | "adopted"
  | "refusal-unjudged"
  | SignInVerdict;

/** A refusal's recovery, as `revalidateThenReconnect` awaits it. */
type RefusalRecovery = () => Promise<SignInRefusalAnswer>;

/** The host instance whose answer made `authority`. */
function authorityOwner(authority: SignInAuthority): HostInstance {
  return authority.kind === "invited"
    ? authority.invitation.instance
    : authority.owner;
}

/**
 * One open stream. Owns the per-connect socket plus every timer wired to
 * it (dial, open-ack, heartbeat, reconnect backoff). The class is
 * state-machine-flavored - every inbound event runs through a `handleXxx`
 * on the current `phase` so invalid transitions surface as no-ops rather
 * than silent crashes.
 */
class StreamSession<Registry extends VersionedStreamRpcRegistry>
  implements IStreamSession, BackoffSignalling
{
  private readonly config: StreamSessionOptions<Registry>;

  private status: StreamConnectionStatus = "connecting";
  private negotiatedSchemaVersion: SchemaVersion | null = null;
  private handshakeManifests: {
    readonly client: ConnectionManifest;
    readonly host: ConnectionManifest;
  } | null = null;
  /** {@link IStreamSession.hasSentOpenRequest}. */
  private openRequestSent = false;
  declare private firstDial?: StreamDialCapture;
  private serverFrameHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  private readonly backoffListeners = new Set<() => void>();
  private reconnectAttempt = 0;
  /**
   * Count of consecutive recoverable drops caused by a host slow-client
   * eviction (close reason prefixed `SLOW_CLIENT`). A genuinely slow renderer
   * would otherwise loop drop → reconnect → snapshot → stall → drop forever at
   * the fixed initial backoff (the delivered snapshot - or, on event-only
   * streams, the sustained-subscription dwell - resets `reconnectAttempt`
   * each cycle), hammering the host with full snapshots. We fold this
   * streak into the reconnect backoff so repeated evictions escalate toward
   * `maxBackoffMs`, and reset it on any non-slow-client drop. Other streams are
   * unaffected: their closes carry no SLOW_CLIENT marker, so the streak stays 0
   * and the backoff is identical to before.
   */
  private slowClientReconnectStreak = 0;
  private lastCloseWasSlowClient = false;
  /**
   * The last retryable-close line this session logged, so a host that refuses
   * the same subscribe on every reconnect (once per backoff, indefinitely)
   * costs one warn line rather than a log flood. A refusal with another code or
   * a reason of another length is logged again.
   *
   * Cleared on the same proof of health the backoff uses, and at both of its
   * sites: a delivered server frame ({@link emitServerFrame}, "every server
   * frame proves the socket can deliver work") and the sustained-subscription
   * dwell that stands in for one on a quiet stream
   * ({@link resetLoopCounters}). Either way the next identical refusal is a
   * NEW episode and logs again.
   *
   * Deliberately NOT on the subscribe ack, which is the one site that looks
   * like the obvious place. The ack proves the handshake and nothing else:
   * resolver-side failures land AFTER it as fatalError frames - a
   * host-older-than-data refusal IS one - so a host that acks and immediately
   * refuses would clear this key every lap and log the same line on every
   * reconnect forever, which is precisely the flood the key exists to stop.
   * `handleOpenAckFrame` declines to reset the loop counters there for the
   * same reason, and cites the incident it cost (int #4781, traycer#892).
   */
  private lastRetryableCloseLine: string | null = null;
  /**
   * Bounds the rare "valid-but-rejected" loop: AuthnV3 keeps accepting the
   * bearer (revalidation returns "rotated") yet the host keeps rejecting the
   * open frame with `UNAUTHORIZED` because the token never actually changed
   * (clock skew / config mismatch). `revalidateThenReconnect` increments this
   * ONLY when a "rotated" revalidation left the next-dial bearer identical to
   * the just-rejected one; a real rotation, a transient `network-error`, or a
   * successful subscribe all reset it. At the cap the session goes terminal
   * (the user stays signed in, so recovery is a manual reload).
   */
  private noProgressUnauthorizedReconnects = 0;
  /** The host whose refusals `noProgressUnauthorizedReconnects` counts. */
  private noProgressHostId: string | null = null;
  /**
   * Live subscription to the clock tracker's `skewed → ok` edge while this
   * session is PARKED, or `null` when it is not parked. Doubles as the parked
   * flag: a parked session holds no socket and no timer, so this handle is the
   * only thing keeping it reachable, and losing it would strand the session
   * silently — the exact failure mode parking exists to remove.
   */
  private clockParkUnsubscribe: (() => void) | null = null;
  private disposed = false;
  private awaitingAdmissionInvalidation = false;

  private activeSocket: StreamWebSocketLike | null = null;
  private grantMintAbort: AbortController | null = null;
  private usesSessionGrant = false;
  private grantReprobed = false;
  private openAcknowledged = false;
  private openFrameBearer: OpenFrameBearerSource | null = null;
  /**
   * `sign-in-next` after a released host's typed refusal of the host-only token;
   * the dial after a `sign-in` one starts on the token again. `owner-sign-in-next`
   * after a current host answered the probe `owner_sign_in`: that dial presents
   * the sign-in as a current client, while no host-only token can be had.
   */
  private releasedPlan:
    | "host-token"
    | "sign-in-next"
    | "sign-in"
    | "owner-sign-in-next"
    | "owner-sign-in" = "host-token";
  /**
   * Who the sign-in plans are written for: the host instance whose bare
   * refusal showed the released level, or the invitation (`owner_sign_in`) a
   * current host's answer made. A dial to any other host (the endpoint moved
   * meanwhile), or to another instance of it, starts on the host-only token,
   * and every write of the sign-in asks {@link signInMayBeWritten} again: one
   * instance's answer is never spent on another, and a restarted host is
   * asked its own open first.
   */
  private signInAuthority: SignInAuthority | null = null;
  /**
   * With no host-only token to present, the next dial, or this one, carries
   * `NO_HOST_TOKEN_PROBE`, so that only a host answering it the released way is
   * then handed the sign-in. Bound, like the plan, to the host instance it was
   * meant for; `null` when no probe is planned.
   */
  private probeNextOwner: HostInstance | null = null;
  private probing = false;
  private probeSignIn: OpenFrameBearerSource | null = null;
  /**
   * Dials that chose a plan. A refresh that answers after its budget acts only
   * while this is still the count it was asked at: a later dial owns the plan
   * and the door.
   */
  private dialsStarted = 0;
  private credentialSocketSequence = 0;
  private openFrameToken: string | null = null;
  /**
   * The token a refusal on this connection certainly examined: the open
   * frame's, or `null` once a `credentialUpdate` wrote a different one. The
   * host sends no answer to an update, so a later refusal cannot tell which
   * of the two it judged, and it marks neither.
   */
  private presentedToken: string | null = null;
  /**
   * The verdict this connection's `open` frame actually carried, or `undefined`
   * when it carried none (a client with no verdict source).
   *
   * The verdict twin of {@link openFrameToken}, and it exists for the same
   * reason: a change that lands DURING the handshake - after the open frame
   * went out, before `subscribed` - is dropped by the phase gate on the push,
   * and the frame already sent carries the stale value. Without a record of
   * what was sent there is nothing to compare against at `openAck`, so the
   * connection would sit on the wrong verdict for its whole life.
   */
  private openFrameCloudAuthorized: boolean | undefined = undefined;
  /**
   * The hostId of the endpoint THIS connection dialed, captured at dial time.
   * Read from the live socket rather than from `endpoint()` on demand, because
   * the endpoint provider can already point at a different host by the time an
   * asynchronous mint resolves - and handing host A's credential to host B is
   * the one mistake this path must not make.
   */
  private openFrameHostId: string | null = null;
  private acknowledgedHostInstanceId: string | undefined;
  /**
   * The owner of this socket's answers: the process instance of
   * `openFrameHostId` current when its open frame was written. Every mark,
   * report, plan, spend and credit an answer makes names it, and an answer
   * from an owner no longer current makes none.
   */
  private socketOwner: HostInstance | null = null;
  private socketEndpointUrl: string | null = null;
  /** Leaves the door's count of admitted connections, while this socket is in it. */
  private admissionRelease: DoorAdmissionRelease | null = null;
  /** The host instance this socket's invited sign-in was written to, until that open is answered or its socket ends. */
  private invitedSignInOwner: HostInstance | null = null;
  /**
   * The dial sequence the sign-in refresh budget belongs to: replaced when a
   * host admits an open, and begun afresh when its instance is not the one
   * whose refusal consults it.
   */
  private dialSequence: DialSequence | null = null;
  /**
   * The live session this connection has announced to the selection authority,
   * or `null` while it has none.
   *
   * `/stream` is a LIVE SESSION and the authority's strongest evidence class
   * (invariant 5): it suppresses death accumulation entirely. Until this was
   * announced, a healthy long-lived stream counted for nothing, so three fresh
   * unary dials refused during an accept-loop or descriptor-pressure stall
   * reached the confirmed-death streak and failed the local host over while
   * its stream was still carrying frames.
   *
   * The hostId is stored ALONGSIDE the id rather than re-read at retraction
   * time: `openFrameHostId` is cleared on the same paths that retract, and a
   * session announced for host A must never be retracted against host B. An
   * announcement that is never retracted means the host can never be declared
   * dead again, so every path that drops the dialed identity retracts here
   * first - which is exactly the two places that clear `openFrameHostId`.
   */
  private announcedSession: { hostId: string; sessionId: string } | null = null;
  // Whether the host advertised `credentialUpdate` support in the current
  // connection's openAck. Gates `pushCredentialUpdate`; reset on every
  // reconnect and re-read from the next openAck.
  private supportsCredentialUpdate = false;
  /** Same contract as `supportsCredentialUpdate`, for the provision frame. */
  private supportsHostCredentialProvision = false;
  /** Same contract again, for the cloud-verdict frame. */
  private supportsCloudVerdictUpdate = false;
  private phase: SessionPhase = "idle";
  private pendingBinaryEnvelope: StreamFrameEnvelope | null = null;
  private dialTimer: TimerHandle | null = null;
  private openAckTimer: TimerHandle | null = null;
  private pingIntervalTimer: IntervalHandle | null = null;
  /** In-flight wake liveness probe; see {@link reconnectIfUnresponsive}. */
  private wakeProbeTimer: TimerHandle | null = null;
  /**
   * `lastPongAt` as it stood BEFORE a wake probe rebased it, consumed by the
   * first pong that follows. The rebase keeps the heartbeat's stale pre-sleep
   * deadline from condemning an intact socket, but it also erases the very gap
   * the pong handler's availability-recovery edge measures - and on the
   * probe-succeeds path the socket is deliberately KEPT, so the reconnect
   * handshake's recovery emission never runs either. Without this baseline a
   * wake that bridges a sleep-length gap fired NEITHER recovery signal, and
   * queries stranded in error state before the sleep stayed stranded.
   * `Math.min` across overlapping probes keeps the earliest truth.
   */
  private preProbePongBaselineAt: number | null = null;
  /** Monotonic count of pongs received; the wake probe's liveness signal. */
  private pongSeq = 0;
  /**
   * When the OLDEST ping still awaiting a pong was written, or `null` while
   * every ping has been answered. The pong handler reads it to tell a host
   * that answered late (recovery evidence) from a client that asked late (no
   * evidence) - see {@link PONG_GAP_RECOVERY_SLACK_MS}. Oldest rather than
   * latest, because a stalled host can leave two pings hanging and the first
   * pong then answers the first of them.
   */
  private oldestUnansweredPingSentAt: number | null = null;
  private backoffTimer: TimerHandle | null = null;
  private lastLocalDial: LocalAttempt | null = null;
  private localWait: LocalAttempt | "released" | null = null;
  private stopWatchingReplacement: (() => void) | undefined;
  /**
   * Armed when the subscribe completes; fires after
   * `HEALTHY_SUBSCRIBED_DWELL_MS` of SUSTAINED subscription and performs the
   * same loop-counter reset a delivered application frame does. Event-only
   * streams (agent inbox, worktree.changed, a quiet file-list watch) may
   * legitimately deliver nothing for hours - without this second reset
   * signal their `reconnectAttempt` would be a lifetime drop counter, and a
   * handful of cumulative ordinary drops would pin every later reconnect at
   * the backoff cap. Cleared on every drop/teardown path via
   * `resetForReconnect` / `teardownTimers` - which SETTLES it on elapsed
   * time rather than discarding it, see `subscribedAt`.
   */
  private healthyDwellTimer: TimerHandle | null = null;
  /**
   * Wall-clock stamp of the subscribe that armed `healthyDwellTimer`, or
   * null when nothing is subscribed. The timer alone cannot decide the
   * dwell: a backgrounded renderer throttles `setTimeout` (Chromium clamps
   * hidden pages to >=1/min), so a socket can be genuinely subscribed for
   * minutes with the callback still queued. Settling the dwell on elapsed
   * time at the drop keeps the reset the stream has already earned.
   */
  private subscribedAt: number | null = null;
  private lastPongAt: number;

  constructor(options: StreamSessionOptions<Registry>) {
    this.config = options;
    this.lastPongAt = Date.now();
    this.connect();
  }

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (this.disposed || !hostDispatchIsCurrent(envelope)) {
      return;
    }
    if (this.phase !== "subscribed") {
      // Stream contracts are fire-and-forget: dropping a frame while
      // mid-reconnect is fine - Y.js CRDT convergence absorbs the delta
      // once the socket returns.
      return;
    }
    const socket = this.activeSocket;
    if (socket === null) {
      return;
    }
    if (!this.writeEnvelope(socket, envelope, binaryPayload)) {
      this.onSendFailure(socket);
    }
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
  }

  /**
   * Told each time this session waits out a backoff before its next dial: a
   * socket loss (a stale instance's frame among them), an endpoint with no
   * host to dial, no credential to present, a refusal whose recovery enters
   * backoff, or a clock park. Not told for the timed redial a recovery makes
   * after a `rotated`, nor at a terminal end, which `closed` reports.
   */
  onBackoffEntered(listener: () => void): () => void {
    this.backoffListeners.add(listener);
    return () => {
      this.backoffListeners.delete(listener);
    };
  }

  getMethod(): keyof Registry & string {
    return this.config.method;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.negotiatedSchemaVersion;
  }

  getHandshakeMethodSupport(method: string): boolean | null {
    if (this.activeSocket === null || this.handshakeManifests === null)
      return null;
    const { client, host } = this.handshakeManifests;
    return checkStreamMethodCompatibility(
      this.config.registry,
      client,
      host,
      "client",
      method,
    ).ok;
  }

  captureFirstSubscribeDial(capture: StreamDialCapture): void {
    if (!this.openRequestSent) this.firstDial = capture;
  }

  hasSentOpenRequest(): boolean {
    return this.openRequestSent;
  }

  requestReconnect(): void {
    if (this.disposed || this.activeSocket === null) {
      return;
    }
    this.onTransportDrop({
      code: 1000,
      reason: "reconnect-requested-by-consumer",
    });
  }

  /**
   * Whether this session is carrying traffic right now. `"open"` is the only
   * status that qualifies: `"connecting"` has not arrived yet, `"reconnecting"`
   * has lost the socket, and `"closed"` is over. A disposed session is never
   * open, whatever status it last published.
   */
  isOpen(): boolean {
    return !this.disposed && this.status === "open";
  }

  close(): void {
    if (this.awaitingAdmissionInvalidation) {
      this.awaitingAdmissionInvalidation = false;
      this.config.onDispose();
    }
    if (!this.disposeSession()) {
      return;
    }
    this.teardownTimers();
    this.teardownSocket(1000, "closed-by-caller");
    this.transitionTo("closed", { kind: "caller" }, null);
  }

  /**
   * Proactively drops the current socket and re-dials immediately. Used on a
   * device-wake / network-online signal: the socket may be half-open (the OS
   * froze it during sleep) while we still believe we are subscribed, and we
   * would otherwise wait out the full pong timeout (~60s) before noticing.
   * `teardownSocket` closes the (possibly half-open) socket with its `onclose`
   * already detached, so it cannot re-enter the drop path; resetting the attempt
   * counters makes the redial immediate rather than on the accumulated backoff;
   * `onTransportDrop` re-arms the reconnect and the dial re-sends the subscribe
   * frame. No-op once the session is permanently closed.
   */
  forceReconnect(reason: string): void {
    if (this.disposed) {
      return;
    }
    this.probeSignIn = null;
    this.teardownSocket(1000, reason);
    this.reconnectAttempt = 0;
    this.slowClientReconnectStreak = 0;
    this.onTransportDrop(null);
  }

  /**
   * Brings an armed backoff wait to now, keeping the rung it earned. A session
   * with no wait armed is left exactly as it is.
   */
  redialIfWaiting(): void {
    const wait = this.backoffTimer;
    if (wait === null) return;
    if (this.localWait === "released") return;
    // Only a transport wait listens for a PID. A delayed version effect,
    // however, can reach any wait. Keep the version of the last dial across
    // teardown so it cannot hurry that same dial's admission backoff.
    const attempt = this.localWait ?? this.lastLocalDial;
    if (attempt) {
      // Both the directory signal and a later version effect ask the same
      // question. A dial made against the published row already consumed it.
      const endpoint = this.config.endpoint();
      if (
        endpoint?.hostId !== attempt.owner.hostId ||
        endpoint.websocketUrl !== attempt.url
      )
        return;
      const version =
        this.config.localVersion?.() ?? endpoint.hostVersion ?? null;
      if (
        (this.localWait === null ||
          this.config.hosts.isCurrent(attempt.owner)) &&
        attempt.version === version
      )
        return;
      if (wait !== this.backoffTimer) return;
    }
    this.clearBackoff();
    if (attempt) this.localWait = "released";
    this.backoffTimer = setTimeout(() => {
      this.localWait = null;
      this.backoffTimer = null;
      this.connect();
    }, 0);
  }

  /** A confirmed membership change may retry a denied, still-owned subscription. */
  reconnectAfterAdmissionInvalidation(): void {
    if (this.awaitingAdmissionInvalidation) {
      this.awaitingAdmissionInvalidation = false;
      this.disposed = false;
      this.grantReprobed = false;
    }
    this.forceReconnect("local-admission-invalidated");
  }

  /**
   * Wake recovery that keeps a socket which is still ALIVE.
   *
   * `forceReconnect` on every session was the wake path's original shape, and
   * it is wrong for the case that dominates: a lid-open on the same network,
   * where the localhost/LAN socket to a local host survived the sleep intact.
   * Dropping it re-runs `initialize()` for every stream on a machine whose
   * Wi-Fi has not finished re-associating - so the cloud calls in those opens
   * fail, and (before this layer) each failure became a fatal close. That is
   * the overnight "all epics red by morning" report: the RECOVERY signal was
   * causing the damage, once per dark wake, all night.
   *
   * A half-open socket has no positive "dead" signal - the only way to learn
   * is to ask and wait - so the probe timeout IS the detector. It is set well
   * above any plausible localhost/LAN round trip and far below the heartbeat's
   * own pong timeout, so a live session is never dropped and a genuinely dead
   * one recovers only marginally slower than the unconditional re-dial did.
   * Timeout falls through to exactly the old behaviour.
   */
  reconnectIfUnresponsive(reason: string): void {
    if (this.disposed) {
      return;
    }
    const socket = this.activeSocket;
    // Nothing live to keep: an idle or mid-reconnect session has no socket
    // whose survival could be in question, so re-dial as before.
    if (socket === null || this.phase !== "subscribed") {
      this.forceReconnect(reason);
      return;
    }
    const pongSeqAtProbe = this.pongSeq;
    const sent = this.writeEnvelope(
      socket,
      { kind: "ping", hasBinaryPayload: false },
      null,
    );
    if (!sent) {
      // The socket refused the write - it is already gone in all but name.
      this.forceReconnect(reason);
      return;
    }
    this.notePingSent(Date.now());
    // Rebase the heartbeat deadline onto the probe we just sent. After a sleep
    // longer than `pongTimeoutMs`, `lastPongAt` still holds a PRE-sleep
    // timestamp, so the already-armed interval's very next tick takes the
    // `missed-pongs` branch and tears down an intact socket before this probe
    // can be answered - the stale deadline pre-empting the detector that was
    // meant to decide. Nothing is weakened by moving it: an unanswered probe
    // still fails, just through the timeout below, which is deliberately set
    // far under `pongTimeoutMs`. The pre-rebase timestamp is preserved so the
    // probe's pong still answers the TRUE gap - see
    // {@link preProbePongBaselineAt}.
    this.preProbePongBaselineAt =
      this.preProbePongBaselineAt === null
        ? this.lastPongAt
        : Math.min(this.preProbePongBaselineAt, this.lastPongAt);
    this.lastPongAt = Date.now();
    this.clearWakeProbe();
    this.wakeProbeTimer = setTimeout(() => {
      this.wakeProbeTimer = null;
      if (this.disposed) {
        return;
      }
      // A pong landed after the probe went out: the socket survived the sleep
      // and re-subscribing would only cost the user their warm streams.
      if (this.pongSeq !== pongSeqAtProbe) {
        return;
      }
      // Something else already replaced the socket while we waited; that path
      // owns the recovery.
      if (this.activeSocket !== socket) {
        return;
      }
      this.forceReconnect(`${reason}-probe-timeout`);
    }, WAKE_PROBE_TIMEOUT_MS);
  }

  private clearWakeProbe(): void {
    if (this.wakeProbeTimer !== null) {
      clearTimeout(this.wakeProbeTimer);
      this.wakeProbeTimer = null;
    }
  }

  /**
   * Pushes the current bearer onto this open connection so the host rotates its
   * credential lease in place - no reconnect. No-op unless the session is fully
   * `subscribed` AND the host advertised `credentialUpdate` support in its
   * openAck; a mid-reconnect session just carries the fresh bearer in its next
   * open frame. Called by `WsStreamClient.notifyBearerRotated`.
   */
  pushCredentialUpdate(): void {
    if (this.usesSessionGrant) return;
    if (this.disposed) {
      return;
    }
    if (this.phase !== "subscribed" || !this.supportsCredentialUpdate) {
      return;
    }
    const socket = this.activeSocket;
    if (socket === null) {
      return;
    }
    const token = this.currentUserBearerToken(this.openFrameHostId);
    if (token === null) {
      return;
    }
    const frame: ClientStreamCredentialUpdateFrame = {
      kind: "credentialUpdate",
      token,
    };
    if (!this.sendControlText(socket, frame)) {
      this.onSendFailure(socket);
      return;
    }
    if (this.presentedToken !== token) this.presentedToken = null;
  }

  /**
   * Pushes the current cloud verdict onto this open connection so the host
   * updates every request context bound to it in place - no reconnect, and no
   * bearer rotation. Called by `WsStreamClient.notifyCloudVerdictChanged`.
   *
   * GATED ON THE HOST'S TAG, like its two siblings, and here that gate is what
   * keeps a newer client from tripping an older host's unknown-frame guard -
   * which on `/stream` is fatal to the connection.
   *
   * A session that is not `subscribed` sends nothing HERE, and what it needs
   * depends on where in the handshake it is - a distinction an earlier version
   * of this comment got wrong, and the bug it caused is worth naming:
   *
   *   - Before the open frame goes out (`idle` / `dialing`), the drop is
   *     harmless: that frame reads the verdict afresh at send time.
   *   - AFTER the open frame goes out (`awaitingOpenAck`), it is NOT. The frame
   *     already carries the pre-change value, so there is no later read to save
   *     it, and a true -> false transition would leave the host authorizing a
   *     session the client has already demoted for the life of the connection.
   *
   * `handleOpenAckFrame` closes that second window by comparing the live
   * verdict against {@link openFrameCloudAuthorized} and pushing once if they
   * differ - the same shape as the bearer reconciliation beside it, and needed
   * separately because a verdict moves without the bearer moving.
   */
  pushCloudVerdictUpdate(): void {
    if (this.disposed) {
      return;
    }
    if (this.phase !== "subscribed" || !this.supportsCloudVerdictUpdate) {
      return;
    }
    const verdict = this.socketCloudVerdict();
    if (verdict === undefined) {
      return;
    }
    this.pushCloudVerdictValue(verdict);
  }

  /**
   * The gated push for a verdict the caller has ALREADY read. Same phase and
   * socket gates as {@link pushCloudVerdictUpdate}; split so the handshake's
   * post-subscribe reconciliation sends the exact value it compared instead of
   * reading the verdict a second time.
   */
  private pushCloudVerdictValue(cloudAuthorized: boolean): void {
    if (this.disposed) {
      return;
    }
    if (this.phase !== "subscribed" || !this.supportsCloudVerdictUpdate) {
      return;
    }
    const socket = this.activeSocket;
    if (socket === null) {
      return;
    }
    this.sendCloudVerdictFrame(socket, cloudAuthorized);
  }

  /**
   * Writes the verdict frame on `socket`, with no phase gate. Returns whether
   * the frame went out; on `false` the socket has already been torn down and
   * the reconnect scheduled, so a caller mid-handshake must stop there.
   *
   * Split out for the handshake, which has to correct a stale open-frame
   * verdict BEFORE the subscribe frame goes out - and at that moment the phase
   * is not yet `subscribed`, so the public push above would refuse. Every other
   * caller goes through that gate; this one is reached only while holding the
   * socket the handshake is running on.
   */
  private sendCloudVerdictFrame(
    socket: StreamWebSocketLike,
    cloudAuthorized: boolean,
  ): boolean {
    const frame: ClientStreamCloudVerdictUpdateFrame = {
      kind: "cloudVerdictUpdate",
      cloudAuthorized,
    };
    if (!this.sendControlText(socket, frame)) {
      this.onSendFailure(socket);
      return false;
    }
    return true;
  }

  /**
   * Hands a minted credential to the host on the other end of THIS connection.
   * Returns whether the frame actually went out, so the owning client can keep
   * the credential pending and try the next session instead of dropping it.
   *
   * Refuses unless the connection is fully `subscribed`, the host advertised the
   * capability, and this connection is bound to the very host the credential was
   * minted for - a client can hold sessions against several hosts at once, and
   * the credential names its host in a claim the wrong host would reject anyway.
   */
  pushHostCredentialProvision(
    hostId: string,
    credential: {
      readonly token: string;
      readonly refreshToken: string;
      readonly familyId: string;
      readonly provisionedAt: string;
    },
  ): boolean {
    if (this.disposed) {
      return false;
    }
    if (this.phase !== "subscribed" || !this.supportsHostCredentialProvision) {
      return false;
    }
    if (this.openFrameHostId !== hostId) {
      return false;
    }
    const socket = this.activeSocket;
    if (socket === null) {
      return false;
    }
    const frame: ClientStreamHostCredentialProvisionFrame = {
      kind: "hostCredentialProvision",
      token: credential.token,
      refreshToken: credential.refreshToken,
      familyId: credential.familyId,
      provisionedAt: credential.provisionedAt,
    };
    if (!this.sendControlText(socket, frame)) {
      this.onSendFailure(socket);
      return false;
    }
    return true;
  }

  // ---- Internal wiring -------------------------------------------------- //

  private connect(): void {
    if (this.disposed) {
      return;
    }
    // A dial is happening, so nothing is parked any more - whether we got here
    // from the recovery edge itself or from a wake `forceReconnect` that ran
    // straight through the park. Idempotent, and the only place besides
    // `disposeSession` that releases the subscription.
    this.clearClockPark();
    // Single-dial guard: a connect must never overwrite a live `activeSocket`.
    // Normally every reconnect path nulls the socket first (`onTransportDrop` /
    // `resetForReconnect`), but the async `revalidateThenReconnect` can resolve
    // and call `scheduleReconnect()` AFTER a concurrent `forceReconnect` (a wake
    // signal) already re-dialed — without this guard the late connect would
    // orphan the healthy socket (its `onclose`/`onmessage` stay attached and
    // have no identity check), flapping the connection on wake.
    if (this.activeSocket !== null || this.grantMintAbort !== null) {
      return;
    }

    const selected = this.config.endpoint();
    // A client built for one host holds that host's credentials, recovery and
    // door: an endpoint that now names another host is no endpoint here, and
    // its owner builds a client for that host.
    const boundHostId = this.config.boundHostId;
    if (
      selected === null ||
      selected.websocketUrl === null ||
      (boundHostId !== null && selected.hostId !== boundHostId)
    ) {
      this.transitionTo("reconnecting", null, null);
      this.enterBackoff();
      return;
    }

    if (this.reconnectAttempt === 0) {
      this.transitionTo("connecting", null, null);
    }

    const released = this.config.releasedSignOn;
    const signInNow = released?.signIn() ?? null;
    this.dialsStarted += 1;
    // Another host's refusals never count toward this host's give-up bound.
    if (this.noProgressHostId !== selected.hostId) {
      this.noProgressHostId = selected.hostId;
      this.noProgressUnauthorizedReconnects = 0;
    }
    // A plan another instance of this host answered for is dropped here: the
    // instance now observed answers its own open first. The sign-in goes only
    // where it still may be written, asked again here: the row, a reason
    // another transport heard since, and the invitation's eligibility.
    const dialedOwner = this.config.hosts.currentInstance(selected.hostId);
    const registering =
      signInNow !== null &&
      dialedOwner.registrationFor?.(signInNow.identity.userId)?.pending ===
        true;
    const authority = this.signInAuthority;
    const signInPlanned =
      !registering &&
      signInNow !== null &&
      released !== null &&
      authority !== null &&
      authorityOwner(authority) === dialedOwner &&
      signInMayBeWritten(this.signInWriteCheck(released), authority, true);
    this.releasedPlan =
      signInPlanned && this.releasedPlan === "sign-in-next"
        ? "sign-in"
        : signInPlanned && this.releasedPlan === "owner-sign-in-next"
          ? "owner-sign-in"
          : "host-token";
    this.probing =
      (registering || this.probeNextOwner === dialedOwner) &&
      this.releasedPlan === "host-token";
    this.probeNextOwner = null;
    this.probeSignIn =
      this.probing &&
      !registering &&
      selected.hostId === boundHostId &&
      this.config.probeToken !== undefined &&
      released?.mayPresentSignIn() &&
      !this.config.probeToken.heldRefused()
        ? signInNow
        : null;
    const bearer = this.wireBearer(selected.hostId);
    this.openFrameBearer = bearer;
    this.usesSessionGrant = false;
    let token: string;
    try {
      token = extractBearerForOpenFrame(bearer);
    } catch (cause) {
      if (cause instanceof MissingBearerTokenForOpenFrameError) {
        this.transitionTo("reconnecting", null, null);
        if (
          this.releasedPlan === "host-token" &&
          released !== null &&
          signInNow !== null &&
          !released.hosts.probeDeclined(
            signInNow.identity.userId,
            selected.hostId,
          ) &&
          released.hostTokenUnobtainable(selected.hostId) &&
          released.signIn() !== null
        ) {
          this.probeWithoutHostToken(dialedOwner);
          return;
        }
        if (this.releasedPlan === "host-token")
          released?.forgetHeldRefusal(selected.hostId);
        this.enterBackoff();
        return;
      }
      throw cause;
    }

    if (
      bearer !== null &&
      this.releasedPlan === "host-token" &&
      this.config.localOpenAuth?.requiresSessionGrant(selected.hostId)
    ) {
      void this.connectWithSessionGrant(
        selected,
        bearer,
        this.config.localOpenAuth,
      );
      return;
    }
    this.connectWithToken(selected, token);
  }

  private async connectWithSessionGrant(
    selected: HostTransportEndpoint,
    bearer: OpenFrameBearerSource,
    auth: LocalOpenAuth,
  ): Promise<void> {
    const pending = new AbortController();
    this.grantMintAbort = pending;
    try {
      const readiness = await auth.ensureMemberReady(
        selected,
        bearer,
        pending.signal,
      );
      if (
        this.disposed ||
        pending.signal.aborted ||
        this.grantMintAbort !== pending
      )
        return;
      if (readiness.kind === "reprobe") {
        this.grantMintAbort = null;
        if (this.grantReprobed) this.goTerminal(readiness.fatal, null);
        else {
          this.grantReprobed = true;
          this.connect();
        }
        return;
      }
      if (readiness.kind !== "ready") {
        if (!auth.requiresSessionGrant(selected.hostId)) {
          this.grantMintAbort = null;
          this.connect();
          return;
        }
        this.grantMintAbort = null;
        if (readiness.kind === "refused")
          this.goTerminal(readiness.fatal, null);
        else
          this.dropAndReconnect(
            readiness.retryCause ?? teamMembershipUnavailable(),
          );
        return;
      }
      const provision = await auth.mint(
        selected.hostId,
        bearer,
        pending.signal,
      );
      if (
        this.disposed ||
        pending.signal.aborted ||
        this.grantMintAbort !== pending
      )
        return;
      // Never open on a lease or endpoint that changed during the cloud check.
      const current = this.config.endpoint();
      if (
        this.config.bearer(selected.hostId) !== bearer ||
        current?.hostId !== selected.hostId ||
        current.websocketUrl !== selected.websocketUrl
      ) {
        this.grantMintAbort = null;
        this.dropAndReconnect(null);
        return;
      }
      this.grantMintAbort = null;
      if (provision.kind === "refused") {
        this.goTerminal(provision.fatal, null);
        return;
      }
      if (provision.kind === "unavailable") {
        this.dropAndReconnect(
          provision.retryCause ?? teamMembershipUnavailable(),
        );
        return;
      }
      this.usesSessionGrant = true;
      this.connectWithToken(selected, provision.token);
    } catch {
      if (
        !this.disposed &&
        !pending.signal.aborted &&
        this.grantMintAbort === pending
      ) {
        this.grantMintAbort = null;
        this.dropAndReconnect(teamMembershipUnavailable());
      }
    }
  }

  private connectWithToken(
    selected: HostTransportEndpoint,
    token: string,
  ): void {
    if (selected.websocketUrl === null || this.disposed) return;
    const dialUrl = toStreamDialUrl(selected.websocketUrl);
    const socket = this.config.webSocketFactory.create(
      dialUrl,
      // A session is bound to one subscription method for its whole life, so
      // every redial it makes classifies the same way. See `dial-priority.ts`:
      // the Epic's own lanes are `interactive`, the app-chrome subscriptions
      // that flood boot are not.
      dialPriorityForMethod(this.config.method),
    );
    this.activeSocket = socket;
    // The instance this dial is for, observed as the socket is committed to
    // it: an instance observed later never answered this connection.
    this.socketOwner = this.config.hosts.currentInstance(selected.hostId);
    this.socketEndpointUrl = selected.websocketUrl;
    if (this.config.watchLocalReplacement) {
      this.lastLocalDial = {
        owner: this.socketOwner,
        url: selected.websocketUrl,
        version: this.config.localVersion?.() ?? selected.hostVersion ?? null,
      };
    }
    if (this.usesSessionGrant) this.openFrameToken = token;
    this.openAcknowledged = false;
    this.acknowledgedHostInstanceId = undefined;
    this.openFrameHostId = selected.hostId;
    this.phase = "dialing";
    this.pendingBinaryEnvelope = null;

    // Every handler ignores events from a socket that is no longer the active
    // one. `teardownSocket` detaches handlers before closing, so a torn-down
    // socket stays silent; this guard additionally protects against any socket
    // that was superseded without teardown (the `connect()` single-dial guard
    // makes that unreachable today, but keeping the four handlers symmetric
    // means a future double-socket path can never let a stale socket drive the
    // live session's state machine).
    socket.onopen = () => {
      if (socket !== this.activeSocket) {
        return;
      }
      this.handleOpen();
    };
    socket.onmessage = (event: StreamWebSocketMessageEvent) => {
      if (socket !== this.activeSocket) {
        return;
      }
      this.handleMessage(event);
    };
    socket.onerror = (_event: WebSocketErrorEvent) => {
      if (socket !== this.activeSocket) {
        return;
      }
      this.handleSocketError();
    };
    socket.onclose = (event: WebSocketCloseEvent) => {
      if (socket !== this.activeSocket) {
        return;
      }
      this.handleSocketClose(event);
    };

    this.notifyDiscovery((observer) =>
      observer.socketStarted(() => socket.hasDialStarted?.() ?? true),
    );

    // Time queued for a dial slot says nothing about the host.
    whenDialStarted(socket, () => {
      if (socket !== this.activeSocket) {
        return;
      }
      streamDialGrantSeq += 1;
      const grantSeq = streamDialGrantSeq;
      this.dialTimer = setTimeout(() => {
        this.dialTimer = null;
        if (this.phase === "dialing") {
          reportStreamDialTimeout(
            this.config.evidence,
            selected.hostId,
            grantSeq,
          );
          this.onTransportDrop({ code: 4000, reason: "dial-timeout" });
        }
      }, this.config.dialTimeoutMs);
    });
  }

  private handleOpen(): void {
    if (this.phase !== "dialing") {
      return;
    }
    if (this.dialTimer !== null) {
      clearTimeout(this.dialTimer);
      this.dialTimer = null;
    }
    const socket = this.activeSocket;
    if (socket === null) {
      return;
    }

    const hostId = this.openFrameHostId;
    if (hostId === null) return;
    // A dial whose instance the host has since left writes no open frame: its
    // socket is lost like one an earlier instance answers, and the next dial
    // asks the instance now observed. The sign-in goes only where it still
    // may, asked again here, synchronously before the write, because the dial
    // can wait for a slot: the plan's owner, the row, a reason another
    // transport heard, and the invitation.
    const owner = this.socketOwner;
    if (owner === null || !this.config.hosts.isCurrent(owner)) {
      this.onTransportDrop({ code: 1000, reason: "earlier-host-instance" });
      return;
    }
    if (this.releasedPlan !== "host-token" && this.signInWithdrawn(true))
      this.releasedPlan = "host-token";
    // A queued dial must still belong to its signed-in user at OPEN. Keep a
    // minted grant as the wire token, but recheck its user's live bearer too.
    const liveBearer = this.currentUserBearerToken(hostId);
    const token = this.usesSessionGrant ? this.openFrameToken : liveBearer;
    if (liveBearer === null || token === null) {
      this.teardownSocket(4000, "missing-open-token");
      this.onTransportDrop(null);
      return;
    }
    this.openFrameToken = token;
    this.presentedToken = liveBearer;
    const manifest = buildStreamManifest(
      this.config.registry,
      CLIENT_SERVED_STREAM_MAJORS,
    );
    // Read ONCE and recorded, rather than read again later for the comparison:
    // two reads of a live source can straddle a transition, which would make
    // the reconciliation below compare the frame against a verdict the frame
    // never carried - and then either push a redundant frame or, worse, skip a
    // genuinely needed one because the two reads happened to agree.
    const sentCloudAuthorized = this.socketCloudVerdict();
    this.openFrameCloudAuthorized = sentCloudAuthorized;
    this.credentialSocketSequence = this.config.nextCredentialSocketSequence();
    const openFrame: ClientStreamOpenFrame = {
      kind: "open",
      token,
      manifest,
      capabilities: [...this.config.capabilities],
      clientIdentity: this.config.clientIdentity,
      // READ AT DIAL TIME, per redial, not captured at construction: a session
      // that reconnects after a demotion must assert the verdict it holds NOW,
      // otherwise every reconnect would silently re-authorize it. Sending
      // `undefined` (a client with no verdict source) omits the key, which an
      // older host strips anyway and a newer host reads as "does not speak
      // verdicts" - the same answer from both ends.
      cloudAuthorized: sentCloudAuthorized,
    };
    if (!this.sendControlText(socket, openFrame)) {
      this.onSendFailure(socket);
      return;
    }
    if (this.releasedPlan === "owner-sign-in") {
      this.invitedSignInOwner = owner;
      this.config.hosts.invitedSignInWritten(owner);
    }
    this.phase = "awaitingOpenAck";

    this.openAckTimer = setTimeout(() => {
      this.openAckTimer = null;
      if (this.phase === "awaitingOpenAck") {
        this.onTransportDrop({ code: 4000, reason: "openAck-timeout" });
      }
    }, this.config.openAckTimeoutMs);
  }

  private handleMessage(event: StreamWebSocketMessageEvent): void {
    // Every frame from an instance of the host that is no longer the one
    // observed ends here, before any dispatch: it marks, plans and spends
    // nothing, and reaches no door, manifest, announcement, availability edge,
    // credential report or consumer. Its socket is lost like any other, with
    // that loss's status and pacing, and the next dial asks the instance now
    // observed with no plan inherited.
    const owner = this.socketOwner;
    if (owner !== null && !this.config.hosts.isCurrent(owner)) {
      this.onTransportDrop({ code: 1000, reason: "earlier-host-instance" });
      return;
    }
    if (event.type === "binary") {
      this.handleBinaryFrame(event.data);
      return;
    }
    this.handleTextFrame(event.data);
  }

  private handleTextFrame(raw: string): void {
    if (this.pendingBinaryEnvelope !== null) {
      // A prior envelope said `hasBinaryPayload: true` but a fresh text
      // frame arrived before its paired binary - protocol violation.
      this.onTransportDrop({ code: 4003, reason: "missing-binary-payload" });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (cause) {
      void cause;
      this.onTransportDrop({ code: 4002, reason: "malformed-text-frame" });
      return;
    }

    if (!isObjectLike(parsed)) {
      this.onTransportDrop({ code: 4002, reason: "malformed-text-frame" });
      return;
    }

    const kind = parsed["kind"];
    if (kind === "openAck") {
      this.handleOpenAckFrame(parsed);
      return;
    }
    if (kind === "fatalError") {
      this.handleFatalErrorFrame(parsed);
      return;
    }

    // Any non-control text frame must be an application stream frame. We
    // require only an envelope with `kind` + `hasBinaryPayload`; typed
    // wrappers above us validate the full contract schema.
    const envelopeParse = streamMethodFrameEnvelopeSchema.safeParse(parsed);
    if (!envelopeParse.success) {
      this.onTransportDrop({ code: 4002, reason: "malformed-text-frame" });
      return;
    }
    const envelope: StreamFrameEnvelope = envelopeParse.data;

    if (this.phase !== "subscribed") {
      this.onTransportDrop({
        code: 4003,
        reason: "stream-frame-before-subscribe",
      });
      return;
    }

    if (envelope.kind === "pong") {
      const now = Date.now();
      // Measure the gap from the pre-probe baseline when a wake probe rebased
      // `lastPongAt`: against the rebased value the probe's own pong reads as
      // a round trip, and a sleep-length outage would emit no recovery at all.
      const answersWakeProbe = this.preProbePongBaselineAt !== null;
      const pongGapMs = now - (this.preProbePongBaselineAt ?? this.lastPongAt);
      // How long the host sat on the oldest ping it had not yet answered.
      // `null` when a pong arrives with nothing outstanding (a host-initiated
      // extra pong, or a pong racing the handshake reset) - that carries no
      // stall evidence either way.
      const hostAnswerMs =
        this.oldestUnansweredPingSentAt === null
          ? null
          : now - this.oldestUnansweredPingSentAt;
      this.oldestUnansweredPingSentAt = null;
      this.preProbePongBaselineAt = null;
      this.lastPongAt = now;
      // Counted, not timestamped: a wake probe has to know whether a pong
      // ARRIVED, and two pongs inside the same millisecond are
      // indistinguishable by `lastPongAt` alone.
      this.pongSeq += 1;
      const stallLengthGap =
        pongGapMs >= this.config.pingIntervalMs + PONG_GAP_RECOVERY_SLACK_MS;
      const hostAnsweredLate =
        hostAnswerMs !== null && hostAnswerMs >= PONG_GAP_RECOVERY_SLACK_MS;
      if (answersWakeProbe || (stallLengthGap && hostAnsweredLate)) {
        // Two distinct recovery edges share this emission. A probe-answering
        // pong is one unconditionally: probes are sent only on a device-wake /
        // network-online signal, an epoch in which host-scoped queries may
        // have failed while the socket itself survived - and a cycle shorter
        // than the heartbeat threshold left the gap check false, so the
        // stranded queries (whose other automatic refetch routes are
        // disabled) never recovered. A big gap WITHOUT a probe is the other:
        // the host answered after leaving at least one ping hanging (an
        // event-loop stall), again with no socket drop, so the reconnect
        // path's recovery emission never fires for either. The gap arm needs
        // BOTH halves: a stall-length gap whose ping the host answered at
        // once was the client's late ping, not a host outage (see
        // `PONG_GAP_RECOVERY_SLACK_MS`), and a sweep on it refetches queries
        // nothing stranded.
        //
        // Both edges are a `"stall"`: the socket survived, so the process
        // answering is the one that answered before, and what it already
        // answered still stands. Only the reads that failed in the gap are
        // stranded, and the sweep this feeds re-asks only those.
        this.config.onAvailabilityRecovered("stall");
      } else if (stallLengthGap) {
        console.debug(
          `[stream] pong gap of ${pongGapMs}ms was the client's own late ping (host answered in ${hostAnswerMs ?? -1}ms) - no recovery`,
        );
      }
      return;
    }

    if (envelope.kind === "ping") {
      // Host-originated keepalive. The `/stream` server actively pings
      // and expects a matching pong to clear its deadline; answer on the
      // wire without surfacing the ping to the contract-frame handler and
      // without touching `lastPongAt` (that bookkeeping tracks replies to
      // OUR pings, which is a separate liveness check).
      const socket = this.activeSocket;
      if (socket !== null) {
        const sent = this.writeEnvelope(
          socket,
          { kind: "pong", hasBinaryPayload: false },
          null,
        );
        if (!sent) {
          this.onSendFailure(socket);
        }
      }
      return;
    }

    if (envelope.hasBinaryPayload === true) {
      this.pendingBinaryEnvelope = envelope;
      return;
    }

    this.emitServerFrame(envelope, null);
  }

  private handleBinaryFrame(data: Uint8Array): void {
    if (this.pendingBinaryEnvelope === null) {
      this.onTransportDrop({ code: 4003, reason: "unexpected-binary-frame" });
      return;
    }
    const envelope = this.pendingBinaryEnvelope;
    this.pendingBinaryEnvelope = null;
    this.emitServerFrame(envelope, data);
  }

  private handleOpenAckFrame(parsed: object): void {
    if (this.phase !== "awaitingOpenAck") {
      this.onTransportDrop({ code: 4003, reason: "unexpected-openAck" });
      return;
    }
    const ackParse = hostStreamOpenAckFrameSchema.safeParse(parsed);
    if (!ackParse.success) {
      this.onTransportDrop({ code: 4002, reason: "malformed-text-frame" });
      return;
    }
    this.notifyDiscovery((observer) =>
      observer.acknowledged(ackParse.data.capabilities),
    );
    this.openAcknowledged = true;
    this.acknowledgedHostInstanceId = ackParse.data.hostInstanceId;
    this.answerInvitedSignIn();
    // `handleMessage` passed this ack only from the instance now observed.
    const owner = this.socketOwner;
    this.dialSequence = null;
    if (owner !== null && this.releasedPlan === "host-token" && !this.probing)
      this.config.hosts.hostTokenAdmitted(owner);
    else owner?.registrationSettled?.();
    this.supportsCredentialUpdate = ackParse.data.capabilities.includes(
      STREAM_CAPABILITY_CREDENTIAL_UPDATE,
    );
    this.supportsHostCredentialProvision = ackParse.data.capabilities.includes(
      STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION,
    );
    this.supportsCloudVerdictUpdate = ackParse.data.capabilities.includes(
      STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE,
    );
    const hostCredentialState = ackParse.data.hostCredentialState;
    if (this.openAckTimer !== null) {
      clearTimeout(this.openAckTimer);
      this.openAckTimer = null;
    }
    if (owner !== null && this.config.door !== undefined) {
      this.releaseAdmission();
      this.admissionRelease = this.config.door.admitted(owner);
    }
    if (
      this.usesSessionGrant &&
      this.openFrameHostId !== null &&
      this.openFrameBearer !== null
    ) {
      this.config.localOpenAuth?.noteAdmitted(
        this.openFrameHostId,
        this.openFrameBearer,
      );
    }

    const theirManifest = ackParse.data.manifest;
    const myOffer = buildStreamManifest(
      this.config.registry,
      CLIENT_SERVED_STREAM_MAJORS,
    );
    const selectedManifest = selectConnectionManifestForPeer(
      this.config.registry,
      myOffer,
      theirManifest,
    );
    const requiredVersion = this.config.requiredSchemaVersion;
    const theirVersion = theirManifest[this.config.method];
    const explicitState =
      this.config.method === "epic.state.subscribe" && requiredVersion !== null;
    const stateLine = explicitState
      ? selectStateSubscribeLine(
          this.config.registry,
          myOffer[this.config.method],
          theirVersion,
          requiredVersion,
        )
      : null;
    const pinnedVersionSupported = explicitState
      ? stateLine !== null
      : requiredVersion === null ||
        (theirVersion !== undefined &&
          theirVersion.major === requiredVersion.major &&
          theirVersion.minor >= requiredVersion.minor);
    const ordinaryCompatibility = checkStreamMethodCompatibility(
      this.config.registry,
      selectedManifest,
      theirManifest,
      "client",
      this.config.method,
    );
    const compat =
      stateLine !== null
        ? { ok: true as const }
        : pinnedVersionSupported || requiredVersion === null
          ? ordinaryCompatibility
          : {
              ok: false as const,
              details: incompatiblePinnedStreamDetails(
                this.config.method,
                requiredVersion,
                theirVersion,
              ),
            };

    const socket = this.activeSocket;
    if (socket === null) {
      return;
    }

    // Reported HERE, ahead of the compatibility abort below, because the
    // credential state is a property of the HANDSHAKE and not of this
    // session's application method: a host whose `hostCredentialState` says
    // `missing` said so whether or not our build agrees with it about one
    // method's version. Firing this only on the success path made the
    // observer's contract ("every state-carrying ack") false, and left an
    // observer unable to tell a version-skewed host apart from an
    // unreachable one. The MINT hook stays at the end of this method, where a
    // live session can actually carry the provision frame - only the passive
    // observation moves.
    this.reportHostCredentialState(hostCredentialState);

    if (!compat.ok) {
      this.config.onManifest(
        theirManifest,
        this.config.method,
        explicitState && ordinaryCompatibility.ok ? "supported" : "unsupported",
        this.openFrameHostId,
        this.socketOwner,
        this.socketEndpointUrl,
      );
      const details = explicitState
        ? { ...compat.details, code: STATE_STREAM_VERSION_UNAVAILABLE }
        : compat.details;
      const terminalFrame: ClientStreamFatalErrorFrame = {
        kind: "fatalError",
        details,
      };
      this.sendControlText(socket, terminalFrame);
      if (!this.disposeSession()) {
        return;
      }
      this.teardownTimers();
      this.teardownSocket(1000, "mirror-incompatible");
      this.transitionTo(
        "closed",
        { kind: "fatalError", details, signInVerdict: null },
        null,
      );
      return;
    }

    if (this.config.claimDeclaration?.() === false) {
      this.goTerminal(stateStreamNeedsSelection(), null);
      return;
    }
    // The version is decided BEFORE the params are read, so a method served on
    // more than one major can shape its open request for the one that was
    // negotiated. `prepareStreamSubscribeRequest` re-derives the same answer
    // from the same pair, so the payload can never be declared at a version
    // its provider was not told about.
    const myCanonical =
      stateLine?.client ?? selectedManifest[this.config.method];
    const theirCanonical = stateLine?.host ?? theirManifest[this.config.method];
    const prepared = prepareStreamSubscribeRequest(
      this.config.registry,
      this.config.method,
      myCanonical,
      theirCanonical,
      this.config.paramsProvider(
        selectStreamSubscribeVersion(myCanonical, theirCanonical),
      ),
    );
    const onWireVersion =
      requiredVersion === null
        ? prepared.onWireVersion
        : schemaVersionSchema.parse(prepared.onWireVersion);
    const subscribeFrame: ClientStreamSubscribeFrame = {
      kind: "subscribe",
      method: this.config.method,
      schemaVersion: onWireVersion,
      params: prepared.onWirePayload,
    };
    // RECONCILE THE VERDICT BEFORE THE SUBSCRIBE FRAME, not after the
    // handshake completes. The host may construct and start a resolver the
    // moment it reads `subscribe`, and it does so under whatever verdict the
    // OPEN frame asserted - so a correction that lands after this write is
    // already too late for the work it was supposed to govern. A verdict that
    // moved during the handshake had its `notifyCloudVerdictChanged` dropped
    // by the phase gate (we are not `subscribed` yet, which is also why this
    // writes the frame directly rather than going through the public push).
    //
    // Needed separately from the bearer reconciliation further down for the
    // reason that one cannot cover: a verdict moves without the bearer moving.
    if (this.supportsCloudVerdictUpdate) {
      const current = this.socketCloudVerdict();
      if (current !== undefined && current !== this.openFrameCloudAuthorized) {
        // A failed write has already torn the socket down and scheduled the
        // reconnect (`onSendFailure`); the subscribe frame below would go to
        // a dead socket and the session must not be marked `subscribed` on
        // it. The next open frame carries the live verdict, so
        // `openFrameCloudAuthorized` is deliberately left as it was.
        if (!this.sendCloudVerdictFrame(socket, current)) {
          return;
        }
        this.openFrameCloudAuthorized = current;
      }
    }
    if (this.config.declarationStillAuthorized?.() === false) {
      this.goTerminal(stateStreamNeedsSelection(), null);
      return;
    }
    if (!this.sendControlText(socket, subscribeFrame)) {
      this.onSendFailure(socket);
      return;
    }
    if (this.firstDial) {
      this.firstDial.dial = socket.dialTiming;
      delete this.firstDial;
    }
    this.openRequestSent = true;
    this.negotiatedSchemaVersion = onWireVersion;
    this.handshakeManifests = { client: selectedManifest, host: theirManifest };
    this.config.onManifest(
      theirManifest,
      this.config.method,
      "supported",
      this.openFrameHostId,
      this.socketOwner,
      this.socketEndpointUrl,
    );
    // Read BEFORE `transitionTo("open")` overwrites it: a session that was
    // "reconnecting" (dropped socket, or failed dial attempts) has just proved
    // the host is reachable again. The initial clean connect ("connecting" →
    // "open") is NOT recovery - nothing was stuck - so it stays silent.
    const recoveredFromUnavailable = this.status === "reconnecting";
    this.phase = "subscribed";
    // The subscription is established: this is a live session, and the
    // authority is told so before any outbound callback below can re-enter.
    this.announceSession();

    // Deliberately NOT resetting `reconnectAttempt` /
    // `noProgressUnauthorizedReconnects` here. The subscribe-ack only proves
    // the transport handshake; resolver-side initialization failures land
    // AFTER it as fatalError frames, and resetting the loop counters on every
    // ack made both the reconnect backoff and the UNAUTHORIZED give-up bound
    // unreachable for a host that acks then fails - an unbounded floor-delay
    // loop that hammers authn each lap (int #4781, field: traycer#892). The
    // counters reset on the first delivered APPLICATION frame instead - the
    // proof the stream is actually usable (see `emitServerFrame`) - or after
    // a sustained-subscription dwell for streams with nothing to say (see
    // `armHealthyDwell`).
    this.lastPongAt = Date.now();
    // A fresh handshake supersedes any wake-probe baseline: this path emits
    // its own recovery edge below, and a stale baseline would double-count
    // the outage on the first post-handshake pong. Same for a ping the OLD
    // socket never answered - the new socket owes nothing for it.
    this.preProbePongBaselineAt = null;
    this.oldestUnansweredPingSentAt = null;
    this.startHeartbeat();
    this.armHealthyDwell();
    this.transitionTo("open", null, null);
    if (recoveredFromUnavailable) {
      // A `"reconnect"`: the host may have restarted while this socket was
      // down, so a read that settled before the drop may describe a process
      // that is gone.
      this.config.onAvailabilityRecovered("reconnect");
    }
    // If the bearer rotated DURING the handshake - after the open frame was sent
    // but before we became `subscribed` - that rotation's `notifyBearerRotated`
    // was dropped (we weren't subscribed yet) and the open frame carried the now
    // stale token. Reconcile once here so the host still gets the fresh bearer in
    // place. No-op on the common path where the bearer is unchanged.
    if (
      this.supportsCredentialUpdate &&
      this.openFrameToken !== null &&
      this.currentBearerToken(this.openFrameHostId) !== this.openFrameToken
    ) {
      this.pushCredentialUpdate();
    }
    // A SECOND VERDICT RECONCILIATION, covering only the window this method
    // itself opens: the frames and callbacks above (`announceSession`, the
    // status transition, the recovery edge) can re-enter and move the verdict
    // again. The pre-subscribe correction is the one that matters for the
    // resolver; this one keeps the host from finishing the handshake on a
    // value that changed while it was being completed.
    if (this.supportsCloudVerdictUpdate) {
      const current = this.socketCloudVerdict();
      if (current !== undefined && current !== this.openFrameCloudAuthorized) {
        this.openFrameCloudAuthorized = current;
        // The value COMPARED is the value SENT. Nothing between the read and
        // the write is re-entrant today; pushing the read value rather than
        // re-reading keeps that true if something ever is.
        this.pushCloudVerdictValue(current);
      }
    }
    // Reported last, once the connection can actually carry a provision frame:
    // the owning client may respond to this synchronously by flushing a
    // credential minted on an earlier, now-dead socket.
    const hostId = this.openFrameHostId;
    if (
      !this.usesSessionGrant &&
      hostCredentialState !== null &&
      hostId !== null
    ) {
      this.config.onHostCredentialAck(
        hostId,
        hostCredentialState,
        this.supportsHostCredentialProvision,
        this.credentialSocketSequence,
      );
    }
  }

  /**
   * Passive observation of the ack's credential state, split out from the mint
   * hook so it can fire before a compatibility abort. A team's unavailable
   * state is still observable while provisioning is deliberately unsupported.
   * An observer cannot throw into the handshake.
   */
  private reportHostCredentialState(state: HostCredentialState | null): void {
    const observe = this.config.onHostCredentialState;
    const hostId = this.openFrameHostId;
    if (observe === null || state === null || hostId === null) {
      return;
    }
    try {
      observe(
        hostId,
        state,
        this.credentialSocketSequence,
        this.releasedPlan === "owner-sign-in" ? this.socketOwner : null,
      );
    } catch (cause) {
      console.warn("[stream] host-credential state observer threw", {
        kind: "error",
      });
      console.debug(
        `[stream] host-credential state observer threw (method=${this.config.method}, host=${hostId})`,
        cause,
      );
    }
  }

  /**
   * Forwards a host-published restart tombstone to the selection authority.
   *
   * Silent when the host published none - every host predating the tombstone,
   * and every ordinary fatal on a host that does publish them. Duplicates are
   * forwarded rather than filtered here: the authority keys episodes by
   * (hostId, tombstoneId) and treats a repeat as inert, and that rule belongs
   * in the one place that can apply it across every window in the app.
   */
  /**
   * Announces this connection's live session once its subscription is
   * established. Idempotent: a repeat while one is already announced is inert,
   * so a re-entrant handshake callback cannot double-count.
   */
  private announceSession(): void {
    if (this.announcedSession !== null) return;
    const hostId = this.openFrameHostId;
    if (hostId === null) return;
    streamSessionSeq += 1;
    const sessionId = `local-stream:s${streamSessionSeq}`;
    this.announcedSession = { hostId, sessionId };
    this.config.evidence.sessionEstablished(
      hostId,
      sessionId,
      "local-ws",
      this.acknowledgedHostInstanceId ?? null,
    );
  }

  /**
   * Retracts the announced session, against the host it was announced FOR.
   * Idempotent, and called on every path that drops the dialed identity.
   */
  private retractSession(): void {
    const announced = this.announcedSession;
    if (announced === null) return;
    this.announcedSession = null;
    this.config.evidence.sessionLost(
      announced.hostId,
      announced.sessionId,
      "local-ws",
    );
  }

  /**
   * Refreshes the sign-in the host instance `refusedBy` refused, within its
   * dial sequence's budget. Once spent, a recovery that judges sign-ins answers
   * through that judgement (`judgeSpentRefusal`); one that does not answers
   * `rotated` with no refresh, which counts as no progress for a refused
   * sign-in (`revalidateThenReconnect`), so the bound ends the sequence without
   * a report. A refusal while the sequence's refresh or judgement runs joins
   * it. Only an
   * answer from authn spends it, and only for the sequence it started under:
   * a sibling's rotation adopted from the store is redialed on like a
   * rotation, and the next refusal may still make one real refresh. A refresh
   * starts only while the refusal still owns this stream (`askedAt`, the dial
   * count it was heard at): after a close or a newer dial it starts nothing,
   * and its answer is one `revalidateThenReconnect` discards.
   */
  private refreshSignInWithinBudget(
    refusedBy: HostInstance | null,
    refused: string | null,
    askedAt: number,
    recovery: SignInRecovery,
  ): Promise<SignInRefusalAnswer> {
    const current = this.dialSequence;
    const sequence: DialSequence =
      current !== null && current.owner === refusedBy
        ? current
        : { owner: refusedBy, spent: false, running: null };
    this.dialSequence = sequence;
    if (sequence.running !== null) return sequence.running;
    const judge = recovery.signInRejectedFor;
    if (sequence.spent && judge === undefined)
      return Promise.resolve("rotated");
    const stillWanted = (): boolean =>
      !this.disposed && this.dialsStarted === askedAt;
    // A host's refusal of the person's sign-in, not a mint: no mint order.
    const signIn = hostSignInKey(refused);
    const refusal = signIn === null ? null : { signIn, order: null };
    if (sequence.spent && judge !== undefined) {
      const judging = Promise.resolve()
        .then(() =>
          stillWanted() && refusedBy !== null
            ? this.judgeSpentRefusal(sequence, refused, stillWanted, () =>
                judge(refusal),
              )
            : ("network-error" as const),
        )
        .finally(() => {
          if (sequence.running === judging) sequence.running = null;
        });
      sequence.running = judging;
      return judging;
    }
    const running: Promise<SignInRefusalAnswer> = Promise.resolve()
      .then(() =>
        stillWanted() && refusedBy !== null
          ? recovery.revalidateForReconnect(refusedBy, refusal, stillWanted)
          : ("network-error" as const),
      )
      .then((outcome): SignInRefusalAnswer => {
        // An adoption the lease does not present is no progress: it is
        // answered as a rotation that left the sign-in where it was.
        if (outcome === "adopted")
          return this.heldSignInMovedFrom(refused) ? "adopted" : "rotated";
        // The refusing process was replaced while the recovery ran: the redial
        // reads the current one, and nothing is spent.
        if (outcome === "process-replaced") return "network-error";
        if (outcome !== "network-error") sequence.spent = true;
        return outcome;
      })
      .finally(() => {
        if (sequence.running === running) sequence.running = null;
      });
    sequence.running = running;
    return running;
  }

  /**
   * Answers a refusal after its sequence's refresh was spent, by the
   * recovery's own judgement of the refused sign-in, which adopts the stored
   * sign-in before it judges. `adopted` when the lease now holds a sign-in
   * other than the one refused. A refusal judged neither rejected nor outlived
   * is `refusal-unjudged`: the sequence is released, so the next attempt makes
   * its one refresh. Rotations alone count toward the bound. A judgement that
   * throws is judged not rejected.
   */
  private async judgeSpentRefusal(
    sequence: DialSequence,
    refused: string | null,
    stillWanted: () => boolean,
    judge: () => Promise<boolean> | boolean,
  ): Promise<SignInRefusalAnswer> {
    const rejected = await Promise.resolve()
      .then(judge)
      .catch(() => false);
    if (!stillWanted()) return "network-error";
    if (rejected) {
      const signIn = hostSignInKey(refused);
      return signIn === null
        ? "rejected"
        : { kind: "sign-in-rejected", signIn };
    }
    if (this.heldSignInMovedFrom(refused)) return "adopted";
    if (this.dialSequence === sequence) this.dialSequence = null;
    return "refusal-unjudged";
  }

  /** Whether the lease now holds a sign-in, and one other than `refused`. */
  private heldSignInMovedFrom(refused: string | null): boolean {
    const held = this.heldSignIn();
    return refused !== null && held !== null && held !== refused;
  }

  private answerInvitedSignIn(): void {
    const owner = this.invitedSignInOwner;
    this.invitedSignInOwner = null;
    if (owner !== null) this.config.hosts.invitedSignInAnswered(owner);
  }

  private releaseAdmission(): void {
    const release = this.admissionRelease;
    this.admissionRelease = null;
    release?.();
  }

  /** Tells the door the socket's owner refused this connection; a socket that wrote no open has no owner to report. */
  private reportRefusal(
    details: FatalErrorDetails,
    owner: HostInstance | null,
  ): void {
    if (owner !== null) this.config.door?.refused(details, owner);
  }

  private reportRestartIntentIfPresent(details: FatalErrorDetails): void {
    const restartIntent = details.restartIntent;
    if (restartIntent === undefined) {
      return;
    }
    const hostId = this.openFrameHostId;
    if (hostId === null) {
      // No dialed identity captured yet, so there is no host to file the
      // tombstone against. Dropping is right: a guess would hold the wrong
      // lease, and a fatal this early means nothing was serving anyway.
      return;
    }
    this.config.evidence.reportRestartIntent(
      hostId,
      restartIntent.tombstoneId,
      restartIntent.expiresAt,
    );
  }

  private handleFatalErrorFrame(parsed: object): void {
    const termParse = hostStreamFatalErrorFrameSchema.safeParse(parsed);
    if (!termParse.success) {
      this.onTransportDrop({ code: 4002, reason: "malformed-text-frame" });
      return;
    }
    const details = readHostRefusal(termParse.data.details);
    // `handleMessage` passed this fatal only from the instance now observed.
    const owner = this.socketOwner;
    const reason = readDoorReason(details.doorReason);
    const probeUser = this.openFrameBearer?.identity.userId;
    if (
      this.probing &&
      owner !== null &&
      probeUser !== undefined &&
      !this.openAcknowledged
    ) {
      owner.probeAnswered?.(probeUser, reason === "registering");
      if (reason === "registering") {
        this.teardownSocket(1000, "no-host-token-probe");
        this.onTransportDrop(null);
        return;
      }
    }
    this.answerInvitedSignIn();
    // A fatal frame ends this connection: it is no longer admitted when its
    // own refusal is reported.
    this.releaseAdmission();
    // The restart tombstone (P1.4 / D5 / M1), read before any routing so every
    // arm reports it. The host is stating that the outage it is about to cause
    // is deliberate - the one thing this window cannot infer for a restart it
    // did not issue.
    //
    // `openFrameHostId`, not `endpoint()`: the identity THIS connection
    // dialed, for the same reason the credential path reads it - the endpoint
    // provider may already point somewhere else, and a tombstone filed
    // against the wrong host would hold the wrong lease.
    this.reportRestartIntentIfPresent(details);
    const hostId = this.openFrameHostId;
    const hostInstanceId = this.acknowledgedHostInstanceId;
    const finalStop = isFinalStopForHostInstance(details, hostInstanceId);
    if (hostId !== null && finalStop) {
      this.config.evidence.reportFinalStop(hostId, hostInstanceId);
    }
    // `retryable` marks a transient host-side rejection. The stable subscribe-
    // timeout code is checked too because hosts through 1.1.9 emitted it without
    // the additive flag; a new client must still recover when paired with one of
    // those hosts. The chat session's lifecycle codes are the same case for
    // `chat.subscribe`: a host released before it flagged them sends them bare,
    // and reading them as terminal is what turned a Try again pressed mid-open
    // into "This agent could not be opened." In every case credential recovery
    // cannot help.
    const retryable =
      details.retryable === true ||
      details.code === STREAM_SUBSCRIBE_TIMEOUT_FATAL_CODE ||
      isRetryableSessionLifecycleFatal(this.config.method, details);
    const clearing =
      details.code === HOST_RESTARTING_FATAL_CODE &&
      details.restartIntent === undefined;
    const namedReason = reason !== "absent" && !clearing;
    const released = this.config.releasedSignOn;
    const releasedWay = this.answersReleasedWay(details);
    if (namedReason && owner !== null)
      this.config.hosts.refusedNamingReason(owner, reason === "owner_sign_in");
    // The mark makes way for the owner's sign-in only: a row the sign-in may
    // not go to keeps presenting its held token until the host admits it.
    if (
      reason === "token_expired" &&
      this.releasedPlan === "host-token" &&
      !this.probing &&
      this.presentedToken !== null &&
      owner !== null &&
      released !== null &&
      released.mayPresentSignIn()
    )
      released.heldTokenRefused(owner, this.presentedToken);
    // The probe carried no credential of the person's: a current host's answer
    // to it is not theirs to see. `owner_sign_in` is followed by the sign-in
    // only while no host-only token can be had; otherwise (a mint ended `ok`
    // meanwhile) the next dial presents the token. Any other answer goes on as
    // with no token, and that host is not probed again.
    if (this.probing && !releasedWay && namedReason) {
      if (
        reason === "owner_sign_in" &&
        released !== null &&
        released.mayPresentSignIn() &&
        owner !== null &&
        released.ownerSignInEligible(owner.hostId)
      ) {
        // Planned before the teardown drops the dialed host.
        this.planNext("owner-sign-in-next");
        const endpointUrl = this.socketEndpointUrl;
        this.teardownSocket(1000, "owner-sign-in");
        this.redialWithSignInNow(owner, endpointUrl);
        return;
      }
      // The placeholder stays on the wire even when a token arrives in the
      // dial queue. Check before declineProbe forgets a held refusal.
      const url = this.socketEndpointUrl;
      const attempt = this.dialsStarted;
      const ready =
        !this.openAcknowledged &&
        !retryable &&
        reason !== "not_provisioned" &&
        this.probeTokenReady();
      this.declineProbe(reason);
      this.teardownSocket(1000, "no-host-token-probe");
      this.dropAndReconnect(details);
      // Status and backoff listeners can close, force a reconnect or move
      // the endpoint. Consume this wait synchronously or leave it intact.
      if (ready && owner !== null && probeUser !== undefined) {
        const timer = this.backoffTimer;
        const endpoint = this.config.endpoint();
        if (
          timer !== null &&
          endpoint?.hostId === owner.hostId &&
          endpoint.websocketUrl === url &&
          this.config.hosts.isCurrent(owner) &&
          !owner.registrationFor?.(probeUser)?.pending &&
          this.probeTokenReady() &&
          this.dialsStarted === attempt &&
          this.backoffTimer === timer &&
          !this.disposed &&
          this.activeSocket === null &&
          this.grantMintAbort === null
        ) {
          this.clearBackoff();
          this.connect();
        }
      }
      return;
    }
    // Only a refusal of the invited sign-in, a credential one or one naming its
    // reason: a restart or an unnamed close of that stream takes its ordinary
    // route below.
    if (
      this.releasedPlan === "owner-sign-in" &&
      !retryable &&
      (isCredentialRefusal(details) || namedReason)
    ) {
      this.answerOwnerSignInRefusal(details, reason === "token_expired");
      return;
    }
    // A refusal the sign-in answers is not reported, nor is a refusal of the
    // sign-in itself; a host-only token refused bare where no sign-in can
    // follow reaches the door here.
    if (clearing || (!releasedWay && !this.probing))
      this.reportRefusal(details, owner);
    const localAuth = this.config.localOpenAuth;
    if (localAuth !== undefined && this.openFrameHostId !== null) {
      if (this.openFrameBearer !== null) {
        localAuth.noteRefusal(
          this.openFrameHostId,
          this.openFrameBearer,
          details,
        );
      }
      if (
        this.usesSessionGrant &&
        !this.openAcknowledged &&
        !isLocalAdmissionFatal(details.code) &&
        !this.grantReprobed
      ) {
        const refusedHostId = this.openFrameHostId;
        this.grantReprobed = true;
        this.teardownSocket(1000, "local-grant-refused");
        this.resetConnection(false);
        localAuth.invalidateHost(refusedHostId, details);
        return;
      }
      if (details.code === SESSION_GRANT_REQUIRED && !this.usesSessionGrant) {
        localAuth.noteSessionGrantRequired(this.openFrameHostId);
        this.teardownSocket(1000, "session-grant-required");
        this.resetConnection(false);
        this.connect();
        return;
      }
    }
    // A retryable close goes through ordinary transport reconnect before the
    // `UNAUTHORIZED` branch.
    if (retryable) {
      // A transient host blip must not count toward the credential give-up
      // bound, mirroring the `network-error` revalidation outcome: clear any
      // streak left by a prior genuine `UNAUTHORIZED` episode so a later real
      // rejection starts from a clean slate.
      this.noProgressUnauthorizedReconnects = 0;
      // The details ride the `reconnecting` transition below as its
      // `retryCause` - never as a close reason, because the stream is not
      // closed - so a consumer that counts failed attempts can name the host's
      // code. Before they did, a host that retries forever (a shipped 1.2.0
      // host refusing a chat store written by 1.3, once per reconnect) was
      // silent everywhere: the tile spun, and no log named the host's code.
      // This line is still what support has to go on where no tile is
      // watching. The reason is the host's text, so only its length is logged.
      const line =
        `[stream] host closed the stream as retryable; reconnecting ` +
        `(method=${this.config.method}, code=${remoteCodeForLog(details.code)}, ` +
        `reasonChars=${details.reason.length})`;
      if (line !== this.lastRetryableCloseLine) {
        this.lastRetryableCloseLine = line;
        console.warn(line);
      }
      const cause = finalStop ? null : details;
      if (
        namedReason ||
        isLocalAdmissionFatal(details.code) ||
        isCredentialRefusal(details)
      ) {
        this.teardownSocket(1000, "host-retryable");
        this.dropAndReconnect(cause);
      } else {
        this.onTransportDrop({
          code: 1000,
          reason: "host-retryable",
          retryCause: cause,
        });
      }
      return;
    }
    if (releasedWay) {
      this.answerReleasedWay(details);
      return;
    }
    // A credential refusal is recoverable when an auth revalidator is wired:
    // the host rejected our token (e.g. it expired during an overnight sleep),
    // but a single-flight revalidation may rotate a fresh one that the next
    // dial carries. `isCredentialRefusal` decides by the `doorReason`, or by
    // `UNAUTHORIZED` from a host that sends none. Every other fatalError (e.g.
    // `INCOMPATIBLE` or a stream domain code such as `CHAT_INVALID`), and the
    // no-revalidator case, stays terminal exactly as before.
    if (
      isCredentialRefusal(details) &&
      !this.usesSessionGrant &&
      this.config.auth !== null
    ) {
      const auth = this.config.auth;
      this.handleUnauthorizedFatalError(details, () =>
        revalidateStream(auth, details),
      );
      return;
    }
    this.goTerminal(details, null);
  }

  /**
   * See `released-sign-on.ts`. Only a refusal of this dial's open switches to the
   * sign-in: a current host can close a stream it admitted the same way. With
   * no sign-in to present, the refusal takes the token's own path.
   */
  private answersReleasedWay(details: FatalErrorDetails): boolean {
    const released = this.config.releasedSignOn;
    if (
      released === null ||
      released.ownerInvitation !== undefined ||
      this.usesSessionGrant ||
      !isReleasedHostTokenRefusal(details)
    )
      return false;
    // The refusal of a sign-in already sent is its recovery's to answer, even
    // if the host named a reason or the row changed since: the next dial asks
    // both again before it sends anything.
    if (this.releasedPlan === "sign-in") return true;
    return (
      released.mayPresentSignIn() &&
      (this.openFrameHostId === null ||
        !released.hosts.namedReason(this.openFrameHostId)) &&
      !this.openAcknowledged &&
      released.signIn() !== null
    );
  }

  /**
   * A released host refused the host-only token, or the probe: its refusal shows
   * the released level, so the next dial presents the sign-in, with no row asked.
   * It refused the sign-in: recover that as a released app did. That refusal
   * is never reported to the door; the cover is drawn only for a host-only
   * token refused bare where no sign-in can follow.
   */
  private answerReleasedWay(details: FatalErrorDetails): void {
    const released = this.config.releasedSignOn;
    if (released === null) return;
    const recovery = released.recovery;
    if (this.releasedPlan === "host-token") {
      // Planned and read before the teardown drops the refused socket's owner.
      const refusedBy = this.socketOwner;
      this.planNext("sign-in-next");
      this.teardownSocket(1000, "released-host-sign-on");
      this.redialWithSignInNow(null, null);
      if (refusedBy !== null) this.config.releasedWayTaken?.(refusedBy);
      return;
    }
    // The same object every terminal branch below closes with. A host's
    // refusal of the person's sign-in never reaches its door: each branch
    // ends the stream on that refusal, and its surface shows it.
    markReleasedSignInRefusal(details);
    this.planNext("sign-in-next");
    if (recovery === null) {
      this.goTerminal(details, null);
      return;
    }
    this.answerSignInRefusal(details, this.socketOwner, recovery);
  }

  private probeTokenReady(): boolean {
    const signIn = this.probeSignIn;
    const released = this.config.releasedSignOn;
    return (
      signIn !== null &&
      released !== null &&
      released.signIn() === signIn &&
      released.mayPresentSignIn() &&
      this.config.probeToken?.ready(signIn) === true
    );
  }

  /**
   * The dialed host named `reason` for not admitting this person: it is not
   * probed again for them. `not_provisioned` describes the host, not the
   * person, and lasts only until it takes an owner, so it is asked again.
   */
  private declineProbe(reason: HostDoorReasonReading): void {
    const released = this.config.releasedSignOn;
    // No owner's sign-in follows, so a held token the host refused is presented again.
    if (this.openFrameHostId !== null)
      released?.forgetHeldRefusal(this.openFrameHostId);
    const userId = released?.signIn()?.identity.userId ?? null;
    if (
      reason === "absent" ||
      reason === "owner_sign_in" ||
      reason === "not_provisioned" ||
      released === undefined ||
      released === null ||
      userId === null ||
      this.socketOwner === null
    )
      return;
    this.config.hosts.declineProbe(userId, this.socketOwner);
  }

  /**
   * The host refused the sign-in a current host invited. Expired: refresh it
   * within the sequence's budget; the invitation is spent either way. The next
   * dial asks for a host-only token first; only when none can be had does it
   * probe, and the sign-in goes only if the host invites it again. No door
   * hears an expired one, nor a bare one: a refusal of the person's sign-in
   * never draws the cover. Any other refusal names its reason and is
   * reported, and that host is not probed again.
   */
  private answerOwnerSignInRefusal(
    details: FatalErrorDetails,
    expired: boolean,
  ): void {
    const refusedBy = this.socketOwner;
    const recovery = this.config.releasedSignOn?.recovery ?? null;
    if (!expired) {
      const reason = readDoorReason(details.doorReason);
      this.declineProbe(reason);
      if (reason !== "absent") this.reportRefusal(details, refusedBy);
      this.teardownSocket(1000, "owner-sign-in-refused");
      this.dropAndReconnect(details);
      return;
    }
    // Refused as expired, the invited sign-in is the person's: no door hears it.
    if (recovery === null) {
      this.goTerminal(details, null);
      return;
    }
    // Reads the refused plan as a refused sign-in before the plan moves on.
    this.answerSignInRefusal(details, refusedBy, recovery);
    this.releasedPlan = "host-token";
  }

  /**
   * A refusal of the sign-in, read before the teardown clears what this
   * connection presented. When this client's sign-in lease now holds a
   * different sign-in than the one refused, the refusal was not of it: no
   * recovery runs, the refresh budget and the no-progress count stay as they
   * are, and one redial presents the held sign-in after the ordinary
   * reconnect delay. Otherwise the sign-in recovers.
   */
  private answerSignInRefusal(
    details: FatalErrorDetails,
    refusedBy: HostInstance | null,
    recovery: SignInRecovery,
  ): void {
    const refused = this.usesSessionGrant ? null : this.presentedToken;
    if (this.heldSignInMovedFrom(refused)) {
      this.teardownSocket(1000, "sign-in-adopted");
      this.slowClientReconnectStreak = 0;
      this.lastCloseWasSlowClient = false;
      this.resetForReconnect(null, false);
      this.scheduleReconnect();
      return;
    }
    this.handleUnauthorizedFatalError(
      details,
      this.signInRefusalRecovery(refusedBy, recovery),
    );
  }

  /** The sign-in this client's lease holds now, or `null` when it holds none. */
  private heldSignIn(): string | null {
    try {
      return extractBearerForOpenFrame(
        this.config.releasedSignOn?.signIn() ?? null,
      );
    } catch {
      return null;
    }
  }

  /**
   * How a refusal of the sign-in recovers, read before the teardown clears
   * what this connection presented.
   *
   * After a `credentialUpdate` wrote a different sign-in on this connection,
   * the refusal may have judged either: the host never answers an update. It
   * refreshes nothing. It answers `rotated`, which a refused sign-in counts
   * against the no-progress bound, and the redial carries the stored sign-in,
   * whose refusal names it.
   *
   * Otherwise the refresh names the sign-in refused, or `null` under a session
   * grant, where the sign-in was not on the wire.
   */
  private signInRefusalRecovery(
    refusedBy: HostInstance | null,
    recovery: SignInRecovery,
  ): RefusalRecovery {
    if (!this.usesSessionGrant && this.presentedToken === null)
      return () => Promise.resolve("rotated");
    const refused = this.usesSessionGrant ? null : this.presentedToken;
    const askedAt = this.dialsStarted;
    return () =>
      this.refreshSignInWithinBudget(refusedBy, refused, askedAt, recovery);
  }

  /**
   * No host-only token can be presented to this machine's host. A released
   * client opened it with the sign-in, but the sign-in goes only to a host
   * that answers the probe the released way: team computers and sandboxes are
   * all current hosts, and every current host names its reason.
   */
  private probeWithoutHostToken(owner: HostInstance): void {
    this.probeNextOwner = owner;
    this.connect();
  }

  /** Plans the next dial to the host instance whose answer this dial just heard. */
  private planNext(plan: "sign-in-next" | "owner-sign-in-next"): void {
    const owner = this.socketOwner;
    this.releasedPlan = plan;
    this.signInAuthority =
      owner === null
        ? null
        : plan === "sign-in-next"
          ? { kind: "released", owner }
          : {
              kind: "invited",
              invitation: this.config.hosts.invitationHeard(owner),
            };
  }

  /** The local reads {@link signInMayBeWritten} asks at each write, all synchronous. */
  private signInWriteCheck(released: ReleasedSignOn): SignInWriteCheck {
    return {
      hosts: this.config.hosts,
      rowAllows: released.mayPresentSignIn,
      ownerSignInEligible: released.ownerSignInEligible,
    };
  }

  /**
   * The lease this dial presents to `hostId`, the host its socket was selected
   * for, or the next one will: the host-only token, or the sign-in. No host,
   * no host-only token. A sign-in that may no longer go to `hostId` is not
   * read: an admitted sign-in socket's credential update carries the host-only
   * token then, as the relay's does, and the next open plans afresh.
   */
  private wireBearer(hostId: string | null): OpenFrameBearerSource | null {
    const signIn = this.config.releasedSignOn?.signIn() ?? null;
    if (this.releasedPlan !== "host-token" && !this.signInWithdrawn(false))
      return signIn;
    if (this.probing && signIn !== null)
      return {
        identity: signIn.identity,
        getBearerToken: () => NO_HOST_TOKEN_PROBE,
      };
    return hostId === null ? null : this.config.bearer(hostId);
  }

  /**
   * Whether the sign-in this socket's plan carries may no longer be written
   * ({@link signInMayBeWritten}), asked at every write of it with nothing
   * awaited before the write. `atOpen` for the OPEN only: an invited sign-in's
   * eligibility is asked there, and not again once that OPEN is answered.
   */
  private signInWithdrawn(atOpen: boolean): boolean {
    const released = this.config.releasedSignOn;
    const authority = this.signInAuthority;
    if (released === null) return false;
    return (
      authority === null ||
      !signInMayBeWritten(this.signInWriteCheck(released), authority, atOpen)
    );
  }

  /** The cloud verdict for the live socket's host, or `undefined` from a client with no verdict source. */
  private socketCloudVerdict(): boolean | undefined {
    const read = this.config.cloudAuthorized;
    const hostId = this.openFrameHostId;
    if (read === undefined) return undefined;
    return hostId !== null && read(hostId);
  }

  /**
   * Recovers an `UNAUTHORIZED` open-frame rejection by revalidating the
   * credential and acting on the normalized outcome:
   *   - "rotated"       → re-dial; the next open frame carries the fresh bearer.
   *   - "network-error" → stay in reconnect backoff (transient); the next cycle
   *                       revalidates again once connectivity returns.
   *   - "rejected"      → terminal (the revalidator has already signed out).
   * A no-progress streak (revalidation keeps returning a current credential the
   * host keeps rejecting) is bounded and goes terminal to stop looping.
   */
  private handleUnauthorizedFatalError(
    details: FatalErrorDetails,
    recover: RefusalRecovery,
  ): void {
    if (this.disposed) {
      return;
    }
    // Capture the bearer the host just rejected BEFORE teardown nulls it, so
    // after revalidation we can tell whether the next dial would carry a
    // DIFFERENT token (progress) or the same rejected one (no progress).
    const rejectedToken = this.openFrameToken;
    const rejectedHostId = this.openFrameHostId;
    // The instance whose refusal this is; the lease's recovery reads the same
    // one synchronously as it starts.
    const refusedBy = this.socketOwner;
    // Planned by the sign-in's own refusal (`planNext`) before it got here.
    const refusedSignIn = this.releasedPlan !== "host-token";

    // The host closed this connection. Drop the (now-dead) socket and show
    // "reconnecting" synchronously while we revalidate — do NOT dispose; the
    // session is recoverable unless revalidation says otherwise.
    this.teardownSocket(1000, "host-unauthorized");
    this.slowClientReconnectStreak = 0;
    this.lastCloseWasSlowClient = false;
    // `null`: this close is not a retryable one. Revalidation decides whether
    // there is a next attempt at all. This is the refused attempt's only
    // `reconnecting`; an outcome that enters backoff tells
    // {@link onBackoffEntered}.
    this.resetForReconnect(null, false);

    void this.revalidateThenReconnect(
      recover,
      details,
      rejectedToken,
      rejectedHostId,
      refusedBy,
      refusedSignIn,
    );
  }

  private async revalidateThenReconnect(
    recover: RefusalRecovery,
    details: FatalErrorDetails,
    rejectedToken: string | null,
    rejectedHostId: string | null,
    refusedBy: HostInstance | null,
    /**
     * The refused open carried the sign-in. A refresh that rotates it is no
     * progress either: a released host that refuses every sign-in would
     * otherwise spend a refresh token on every lap with no bound.
     */
    refusedSignIn: boolean,
  ): Promise<void> {
    const askedAt = this.dialsStarted;
    const outcome = await this.revalidateWithinBudget(recover);
    // A dial started meanwhile (a wake) owns the stream now: its own answers
    // decide, never this refresh's.
    if (this.disposed || this.dialsStarted !== askedAt) {
      return;
    }
    // Wake-recovery trace: which way the overnight-expired-bearer revalidation
    // resolved, so an on-device wake shows whether the fresh bearer landed.
    console.debug(
      `[stream] UNAUTHORIZED revalidate outcome=${
        typeof outcome === "object" ? outcome.kind : outcome
      } method=${String(this.config.method)}`,
    );
    // The streak counts one host's refusals. If the endpoint now names another,
    // that host has not been dialed yet: redial without counting.
    const countsForDialedHost =
      this.config.endpoint()?.hostId === this.noProgressHostId;
    // A verdict names the sign-in it judged, and the terminal close carries it.
    const signInVerdict = typeof outcome === "object" ? outcome : null;
    if (outcome === "rejected" || signInVerdict !== null) {
      // A rejection that left this client's person signed in is an answer
      // about the instance that refused. Once that instance is replaced, it
      // ends nothing by itself: it counts toward the host's bound like any
      // refusal that made no progress, and the instance now observed is
      // dialed and answers for itself. A rejection that signed the person out
      // ends the stream for any instance. With no sign-in to read, every
      // rejection ends it.
      const released = this.config.releasedSignOn;
      if (
        refusedBy !== null &&
        !this.config.hosts.isCurrent(refusedBy) &&
        released !== null &&
        released.signIn() !== null
      ) {
        if (countsForDialedHost) {
          this.noProgressUnauthorizedReconnects += 1;
          if (
            this.noProgressUnauthorizedReconnects >=
            MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS
          ) {
            console.error(
              `[stream] giving up after ${this.noProgressUnauthorizedReconnects} ` +
                `no-progress UNAUTHORIZED reconnects (method=${String(
                  this.config.method,
                )}); reload required`,
            );
            this.goTerminal(details, signInVerdict);
            return;
          }
        }
        this.enterBackoff();
        return;
      }
      // The credential was rejected (revoked / dead refresh token); the
      // revalidator has already signed out. Stop retrying.
      this.goTerminal(details, signInVerdict);
      return;
    }
    if (outcome === "local-plane-retained") {
      if (!countsForDialedHost) {
        this.enterBackoff();
        return;
      }
      // The cloud verdict is gone but the SESSION is not, and it is still
      // admitted to the local plane - so this stream, which a local host can
      // still serve, must not be closed the way a sign-out closes it.
      //
      // Counted as no-progress UNCONDITIONALLY, which is the difference from
      // "rotated" below and is not a heuristic: no better bearer can arrive
      // while the session stays in this state, so the token comparison that
      // decides progress there can only ever answer "same". Bounding it is
      // what keeps this from becoming an unbounded reconnect loop that spends
      // a single-use refresh token on every cycle - the failure the terminal
      // close was, crudely, preventing.
      this.noProgressUnauthorizedReconnects += 1;
      if (
        this.noProgressUnauthorizedReconnects >=
        MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS
      ) {
        console.error(
          `[stream] giving up after ${this.noProgressUnauthorizedReconnects} ` +
            `UNAUTHORIZED reconnects on a session with no cloud verdict ` +
            `(method=${String(this.config.method)}); reload required`,
        );
        this.goTerminal(details, null);
        return;
      }
      this.enterBackoff();
      return;
    }
    if (outcome === "refusal-unjudged") {
      // No rotation happened, and none was lost to the network: the streak
      // neither moves nor resets.
      this.enterBackoff();
      return;
    }
    if (outcome === "network-error") {
      // Transient (authn unreachable / refresh timed out): the bearer is
      // untouched. This is NOT a no-progress signal — a wake-time network blip
      // must not count toward the give-up bound — so reset the streak and stay
      // in reconnect backoff; the next cycle revalidates again once
      // connectivity returns.
      this.noProgressUnauthorizedReconnects = 0;
      this.enterBackoff();
      return;
    }
    // outcome === "rotated" or "adopted": authn accepts the credential, or the
    // lease took a sibling's newer sign-in. If the bearer the
    // NEXT dial will carry is still the one the host just rejected, no
    // progress was made (authn validates it but the host keeps rejecting —
    // clock skew / config mismatch). Bound that loop so we don't hammer authn
    // forever; otherwise reset and re-dial with the fresh token.
    const sameCredential =
      rejectedToken !== null &&
      this.currentBearerToken(rejectedHostId) === rejectedToken;
    if (refusedSignIn || sameCredential) {
      // "authn validates it, the host rejects it" has exactly two causes, and
      // only one of them is this session's fault. The revalidation that just
      // resolved is itself the strongest evidence available: it is an authn
      // round trip, so its `Date` header has already reached the tracker. If
      // our clock is running FAST, that is why - park before the counter
      // moves, so skew can never contribute to the terminal bound.
      //
      // Keyed on the CLOCK and never on the rejection shape: host config
      // mismatch produces an identical no-progress streak and must still reach
      // `goTerminal`, because retrying it forever helps nobody. And keyed on
      // the direction that can cause this, not on `skewed`: a SLOW clock
      // leaves this rejection just as unexplained as no skew at all.
      if (this.parkIfClockSkewed("no-progress-unauthorized")) {
        return;
      }
      if (!countsForDialedHost) {
        this.enterBackoff();
        return;
      }
      // An adoption the lease presents asked authn nothing and counts nothing.
      if (outcome === "rotated") this.noProgressUnauthorizedReconnects += 1;
      if (
        this.noProgressUnauthorizedReconnects >=
        MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS
      ) {
        // Retrying can't make progress. Go terminal so we stop looping. The
        // user is still signed in (no sign-out), so recovery is a manual reload.
        console.error(
          `[stream] giving up after ${this.noProgressUnauthorizedReconnects} ` +
            `no-progress UNAUTHORIZED reconnects (method=${String(
              this.config.method,
            )}); reload required`,
        );
        this.goTerminal(details, null);
        return;
      }
      // A refused sign-in authn rotated is counted, yet its redial carries the
      // fresh sign-in, as the refusal's `reconnecting` announced. Only a redial
      // with the credential the host just refused is backoff.
      if (sameCredential) this.enterBackoff();
      else this.scheduleReconnect();
      return;
    }
    // Progress: the redial the refusal's `reconnecting` announced, after the
    // ordinary short delay.
    this.noProgressUnauthorizedReconnects = 0;
    this.scheduleReconnect();
  }

  /**
   * Awaits the auth revalidation but never longer than `REVALIDATE_TIMEOUT_MS`.
   * Without the budget a hung refresh (a half-open authn socket after sleep)
   * would strand the session in "reconnecting" forever — `resetForReconnect`
   * deliberately armed no timer. On timeout (or a thrown revalidation) we treat
   * it as transient and let the normal reconnect backoff retry.
   */
  private async revalidateWithinBudget(
    recover: RefusalRecovery,
  ): Promise<SignInRefusalAnswer> {
    let timer: TimerHandle | null = null;
    const budget = new Promise<SignInRefusalAnswer>((resolve) => {
      timer = setTimeout(() => resolve("network-error"), REVALIDATE_TIMEOUT_MS);
    });
    // Invoke inside a promise chain, never bare — see the twin in
    // `remote-session.ts`. A `revalidateForReconnect` that throws synchronously
    // would otherwise skip this `.catch` and the `finally` that clears the
    // budget timer, and surface as an unhandled rejection instead of the
    // "network-error" this method promises for a thrown revalidation.
    const revalidation = Promise.resolve()
      .then(recover)
      .catch((): SignInRefusalAnswer => "network-error");
    try {
      return await Promise.race([revalidation, budget]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Parks this session if - and only if - the shared tracker reads the local
   * clock as wrong IN THE DIRECTION THAT CAN CAUSE THIS FAILURE: running
   * AHEAD, where a valid bearer reads as expired locally. Returns whether it
   * parked, so its call site reads as a guard.
   *
   * Not merely `skewed`. A clock running BEHIND is equally wrong and equally
   * banner-worthy, but it cannot make a bearer look expired and cannot make a
   * host reject one, so an UNAUTHORIZED alongside it has some other cause -
   * one the terminal bound diagnoses honestly today. Parking on that would
   * strand a recoverable session behind a "fix your clock" that fixes nothing.
   * See `clockCanMakeValidBearersLookExpired`.
   *
   * A parked session holds NO socket, NO retry timer and NO backoff ladder. It
   * is not terminal: `goTerminal`'s "recovery is a manual reload" contract is
   * reserved for genuinely broken sessions, and a wrong clock is a condition
   * the user fixes in seconds. The only thing keeping the session alive is a
   * subscription to the tracker's `skewed → ok` edge, on which it resumes the
   * ordinary dial path with whatever bearer is current by then.
   *
   * Not parking when the tracker is absent, says `ok`/`unknown`, or says the
   * clock is wrong the other way is the whole safety story: without a
   * trustworthy server-time reference that names THIS failure's cause, this
   * must degrade to exactly the behaviour that shipped before it existed.
   */
  private parkIfClockSkewed(trigger: string): boolean {
    if (this.disposed) {
      return false;
    }
    const clock = this.config.clock;
    if (clock === null || !clock.canMakeValidBearersLookExpired()) {
      return false;
    }
    if (this.clockParkUnsubscribe !== null) {
      return true;
    }
    console.warn(
      `[stream] parking session on system-clock skew ` +
        `(trigger=${trigger}, method=${String(this.config.method)}): ` +
        clockSkewStreamReason(clock.currentState()),
    );
    this.teardownTimers();
    this.teardownSocket(1000, "clock-skew-park");
    this.phase = "idle";
    // SUBSCRIBE BEFORE THE STATUS EMIT, and re-check disposal after it.
    // `transitionTo` invokes the consumer's handler SYNCHRONOUSLY, and a
    // consumer closing the session from inside it (an unmounting owner does
    // exactly that) runs `disposeSession` → `clearClockPark` against a handle
    // this method has not assigned yet. Control then returns here and installs
    // a recovery listener on an already-disposed session, which
    // `resumeFromClockPark` refuses to act on and therefore never releases -
    // the app-wide tracker would retain the dead session for the life of the
    // page. Assigning first means the re-entrant `clearClockPark` finds a real
    // handle; the post-emit check covers the ordering either way.
    this.clockParkUnsubscribe = clock.subscribeToRecovery(() => {
      this.resumeFromClockPark();
    });
    // "reconnecting", not "closed": the session IS coming back, and consumers
    // already render this state as an interruption rather than a failure. The
    // app-level clock banner is what names the cause.
    this.transitionTo("reconnecting", null, null);
    if (this.disposed) {
      this.clearClockPark();
    }
    // No dial follows until the clock is corrected.
    this.signalBackoff();
    return true;
  }

  /**
   * The `skewed → ok` edge: the clock was corrected, so dial immediately.
   *
   * Every loop counter is reset first. The streak this session accumulated was
   * measuring a condition that no longer exists, and carrying it forward would
   * let a handful of pre-fix cycles push the first honest post-fix attempt into
   * a long backoff - or, worse, into the terminal bound.
   */
  private resumeFromClockPark(): void {
    if (this.clockParkUnsubscribe === null) {
      return;
    }
    if (this.disposed) {
      // RELEASE, never just bail: a disposed session that returns here still
      // holding its handle stays in the tracker's listener set forever. Belt
      // and braces alongside `parkIfClockSkewed`'s post-emit check.
      this.clearClockPark();
      return;
    }
    console.info(
      `[stream] system clock corrected; resuming parked session ` +
        `method=${String(this.config.method)}`,
    );
    this.reconnectAttempt = 0;
    this.slowClientReconnectStreak = 0;
    this.resetLoopCounters();
    // `connect()` releases the park subscription itself.
    this.connect();
  }

  private clearClockPark(): void {
    const unsubscribe = this.clockParkUnsubscribe;
    if (unsubscribe === null) {
      return;
    }
    this.clockParkUnsubscribe = null;
    unsubscribe();
  }

  /** The bearer the next open frame to `hostId` would carry, or null if none is available. */
  private currentBearerToken(hostId: string | null): string | null {
    if (this.usesSessionGrant) return this.openFrameToken;
    return this.currentUserBearerToken(hostId);
  }

  private currentUserBearerToken(hostId: string | null): string | null {
    try {
      return extractBearerForOpenFrame(this.wireBearer(hostId));
    } catch {
      return null;
    }
  }

  /**
   * Terminal teardown for a fatal error: dispose the session, clear timers,
   * close the socket, and surface the close reason. Used for non-recoverable
   * fatalErrors and the bounded/rejected `UNAUTHORIZED` outcomes.
   */
  private goTerminal(
    details: FatalErrorDetails,
    signInVerdict: SignInVerdict | null,
  ): void {
    if (this.disposed) return;
    // Denial stays terminal until an explicit membership/ownership change.
    // Retain only the caller's subscription so that signal can restart it.
    this.awaitingAdmissionInvalidation =
      details.code === TEAM_MEMBERSHIP_REQUIRED &&
      this.config.localOpenAuth !== undefined;
    if (!this.disposeSession()) {
      return;
    }
    this.teardownTimers();
    this.teardownSocket(1000, "host-fatal-error");
    this.transitionTo(
      "closed",
      {
        kind: "fatalError",
        details,
        signInVerdict:
          signInVerdict === null ? null : { signIn: signInVerdict.signIn },
      },
      null,
    );
  }

  private handleSocketError(): void {
    const socket = this.activeSocket;
    if (socket === null) {
      return;
    }
    this.onTransportDrop({ code: 4005, reason: "socket-error" });
  }

  private handleSocketClose(event: WebSocketCloseEvent): void {
    if (this.disposed) {
      return;
    }
    // A host slow-client eviction is a recoverable close (no fatalError
    // frame) whose reason is prefixed `SLOW_CLIENT`. Flag it so the reconnect
    // backoff escalates across repeated evictions instead of retrying at the
    // fixed initial delay. `onTransportDrop` consumes the flag.
    this.lastCloseWasSlowClient = isSlowClientCloseReason(event.reason);
    this.onTransportDrop(null);
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.pingIntervalTimer = setInterval(() => {
      const now = Date.now();
      if (now - this.lastPongAt >= this.config.pongTimeoutMs) {
        this.onTransportDrop({ code: 4004, reason: "missed-pongs" });
        return;
      }
      const activeSocket = this.activeSocket;
      if (activeSocket === null) {
        return;
      }
      if (this.phase !== "subscribed") {
        return;
      }
      const sent = this.writeEnvelope(
        activeSocket,
        { kind: "ping", hasBinaryPayload: false },
        null,
      );
      if (!sent) {
        this.onSendFailure(activeSocket);
        return;
      }
      this.notePingSent(now);
    }, this.config.pingIntervalMs);
  }

  /** Records a ping on the wire; only the oldest unanswered one is kept. */
  private notePingSent(at: number): void {
    if (this.oldestUnansweredPingSentAt === null) {
      this.oldestUnansweredPingSentAt = at;
    }
  }

  private clearHeartbeat(): void {
    if (this.pingIntervalTimer !== null) {
      clearInterval(this.pingIntervalTimer);
      this.pingIntervalTimer = null;
    }
  }

  private onTransportDrop(
    close: {
      code: number;
      reason: string;
      retryCause?: FatalErrorDetails | null;
    } | null,
  ): void {
    const attempt = this.activeSocket === null ? null : this.lastLocalDial;
    if (close) this.teardownSocket(close.code, close.reason);
    this.backoffAfterDrop(close?.retryCause ?? null, attempt);
  }

  // Credential and admission recovery do not own a transport retry.
  private dropAndReconnect(retryCause: FatalErrorDetails | null): void {
    this.backoffAfterDrop(retryCause, null);
  }

  private backoffAfterDrop(
    retryCause: FatalErrorDetails | null,
    attempt: LocalAttempt | null,
  ): void {
    if (this.disposed) {
      return;
    }
    // Escalate backoff only for consecutive slow-client evictions; any other
    // drop resets the streak so normal reconnects are unaffected. The flag is
    // set by `handleSocketClose` and consumed here (every other drop path
    // leaves it false).
    if (this.lastCloseWasSlowClient) {
      this.slowClientReconnectStreak += 1;
    } else {
      this.slowClientReconnectStreak = 0;
    }
    this.lastCloseWasSlowClient = false;
    this.resetForReconnect(retryCause, false);
    this.signalBackoff();
    this.armWait(attempt);
  }

  /**
   * Arms the sustained-subscription reset: staying subscribed past the dwell
   * is health even when the stream has nothing to say, so the loop counters
   * reset exactly as a delivered application frame would reset them. The
   * ack-then-fail loop this file's counters bound fails in milliseconds and
   * can never dwell this long. (Predicate precedent: the CLI monitor's
   * HEALTHY_OPEN_MS - "sustained openness past the subscribe-accept window
   * is health".)
   */
  private armHealthyDwell(): void {
    this.clearHealthyDwell();
    this.subscribedAt = Date.now();
    this.healthyDwellTimer = setTimeout(() => {
      this.healthyDwellTimer = null;
      this.resetLoopCounters();
    }, HEALTHY_SUBSCRIBED_DWELL_MS);
  }

  /**
   * Disarms the dwell and SETTLES it on elapsed time: if the socket really
   * did stay subscribed past `HEALTHY_SUBSCRIBED_DWELL_MS`, the reset is
   * applied here even though the timer never got to run.
   *
   * A timer is not a clock. `setTimeout` is throttled in a backgrounded
   * renderer, so on a quiet event-only stream - the exact case the dwell
   * exists to serve, since it has no application frames to reset on - a
   * drop can be processed while the callback is still queued. Clearing it
   * silently would discard a reset the stream had already earned and leave
   * `reconnectAttempt` a lifetime drop counter, restoring the pinned-at-cap
   * behavior this change removes. Elapsed time is the honest predicate.
   *
   * Ordering note: `onTransportDrop` calls `resetForReconnect()` (→ here)
   * BEFORE `scheduleReconnect()`, so a settled dwell zeroes the counter and
   * the redial is then attempt 1 - a healthy stream restarts its backoff
   * from the floor rather than resuming a lifetime ladder.
   */
  private clearHealthyDwell(): void {
    if (this.healthyDwellTimer !== null) {
      clearTimeout(this.healthyDwellTimer);
      this.healthyDwellTimer = null;
    }
    const subscribedAt = this.subscribedAt;
    this.subscribedAt = null;
    if (
      subscribedAt !== null &&
      Date.now() - subscribedAt >= HEALTHY_SUBSCRIBED_DWELL_MS
    ) {
      this.resetLoopCounters();
    }
  }

  /**
   * The single reset applied by all three health signals - a delivered
   * application frame, the dwell timer, and an elapsed-time dwell settle.
   */
  private resetLoopCounters(): void {
    this.grantReprobed = false;
    this.reconnectAttempt = 0;
    this.noProgressUnauthorizedReconnects = 0;
    // The retryable-close suppression rides the same proof, for the same
    // reason. This is the half that covers a QUIET stream, which has no frame
    // to prove itself with; `emitServerFrame` clears it for every other.
    this.lastRetryableCloseLine = null;
  }

  /**
   * Clears the per-connect socket + timers and transitions to "reconnecting"
   * WITHOUT scheduling the redial. `onTransportDrop` follows it with
   * `scheduleReconnect`; the `UNAUTHORIZED` path follows it with a revalidation
   * that decides whether to reconnect or go terminal. `retryCause` goes out on
   * the transition (see {@link dropAndReconnect}).
   */
  private resetForReconnect(
    retryCause: FatalErrorDetails | null,
    preserveManifest: boolean,
  ): void {
    this.resetConnection(preserveManifest);
    this.transitionTo("reconnecting", null, retryCause);
  }

  /**
   * Waits out a backoff before the next dial and tells
   * {@link onBackoffEntered}. It emits no status: the `reconnecting` that
   * precedes it is the attempt's own, as a released app emitted it.
   */
  private enterBackoff(): void {
    this.signalBackoff();
    this.scheduleReconnect();
  }

  private signalBackoff(): void {
    if (this.disposed) return;
    // Guarded per listener: a throwing consumer must not skip the redial that
    // follows, nor the other listeners.
    for (const listener of Array.from(this.backoffListeners)) {
      try {
        listener();
      } catch (error) {
        console.error(
          `[stream] backoff listener threw (method=${String(this.config.method)})`,
          error,
        );
      }
    }
  }

  /** Redials at once, with no timer, to hand over the sign-in this dial just planned. */
  private redialWithSignInNow(
    owner: HostInstance | null,
    endpointUrl: string | null,
  ): void {
    const preserveManifest = this.config.mayPreserveManifest(
      owner,
      endpointUrl,
    );
    this.resetForReconnect(null, preserveManifest);
    // Status listeners may change the host or endpoint before the next dial.
    if (
      preserveManifest &&
      !this.config.mayPreserveManifest(owner, endpointUrl)
    )
      this.config.onTransportReconnect(this.config.method);
    this.connect();
  }

  private resetConnection(preserveManifest: boolean): void {
    this.negotiatedSchemaVersion = null;
    this.handshakeManifests = null;
    if (!preserveManifest) this.config.onTransportReconnect(this.config.method);
    this.clearHeartbeat();
    if (this.openAckTimer !== null) {
      clearTimeout(this.openAckTimer);
      this.openAckTimer = null;
    }
    if (this.dialTimer !== null) {
      clearTimeout(this.dialTimer);
      this.dialTimer = null;
    }
    this.clearHealthyDwell();
    // Before the dialed identity is dropped - the retraction needs the host it
    // was announced for.
    this.retractSession();
    this.releaseAdmission();
    this.answerInvitedSignIn();
    if (this.activeSocket !== null)
      this.notifyDiscovery((observer) => observer.socketEnded());
    this.activeSocket = null;
    this.openFrameToken = null;
    this.presentedToken = null;
    this.openFrameHostId = null;
    this.socketOwner = null;
    this.socketEndpointUrl = null;
    this.supportsCredentialUpdate = false;
    // Reset with its siblings. Not currently reachable - the push is gated on
    // `phase === "subscribed"`, which no redial reaches before the next
    // `openAck` overwrites this - but a capability flag surviving the socket
    // that advertised it is wrong on its own terms, and the two doors beside it
    // already make the opposite decision.
    this.supportsCloudVerdictUpdate = false;
    this.openFrameCloudAuthorized = undefined;
    this.supportsHostCredentialProvision = false;
    this.phase = "idle";
    this.pendingBinaryEnvelope = null;
  }

  private scheduleReconnect(): void {
    this.armWait(null);
  }

  private armWait(attempt: LocalAttempt | null): void {
    if (this.disposed) {
      return;
    }
    this.clearBackoff();
    // Fold the slow-client eviction streak into the attempt count so repeated
    // host evictions of a too-slow renderer escalate toward `maxBackoffMs`
    // rather than retrying at the initial delay (which resets on every
    // successful subscribe). For all other drops the streak is 0 and this is
    // exactly `backoffFor(reconnectAttempt, ...)`.
    const delay = backoffFor(
      Math.max(this.reconnectAttempt, this.slowClientReconnectStreak),
      this.config.initialBackoffMs,
      this.config.maxBackoffMs,
    );
    this.reconnectAttempt += 1;
    this.backoffTimer = setTimeout(() => {
      this.clearBackoff();
      this.connect();
    }, delay);
    const watch = this.config.watchLocalReplacement;
    if (!attempt || !watch) return;
    this.localWait = attempt;
    const reconsider = () => {
      if (this.localWait === attempt) this.redialIfWaiting();
    };
    this.stopWatchingReplacement = watch(reconsider);
    // Publication may have beaten the close. Read the row after the
    // directory's synchronous PID and endpoint updates have both landed.
    queueMicrotask(reconsider);
  }

  private clearBackoff(): void {
    if (this.backoffTimer !== null) clearTimeout(this.backoffTimer);
    this.backoffTimer = null;
    this.localWait = null;
    this.stopWatchingReplacement?.();
    this.stopWatchingReplacement = undefined;
  }

  private teardownTimers(): void {
    this.clearHeartbeat();
    // A pending wake probe must never outlive the session it was measuring:
    // its callback would otherwise force a reconnect on a disposed session.
    this.clearWakeProbe();
    if (this.dialTimer !== null) {
      clearTimeout(this.dialTimer);
      this.dialTimer = null;
    }
    if (this.openAckTimer !== null) {
      clearTimeout(this.openAckTimer);
      this.openAckTimer = null;
    }
    this.clearBackoff();
    this.clearHealthyDwell();
  }

  private teardownSocket(code: number, reason: string): void {
    const socket = this.activeSocket;
    if (socket !== null)
      this.notifyDiscovery((observer) => observer.socketEnded());
    // Same ordering rule as the drop path: retract while the announced host is
    // still known. `teardownSocket` is the caller-`close()` and fatal-error
    // leg, so between the two of them no announced session outlives its socket.
    this.retractSession();
    this.releaseAdmission();
    this.answerInvitedSignIn();
    this.activeSocket = null;
    this.openFrameToken = null;
    this.presentedToken = null;
    this.openFrameHostId = null;
    this.socketOwner = null;
    this.socketEndpointUrl = null;
    this.pendingBinaryEnvelope = null;
    if (socket === null) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close(code, reason);
    } catch (cause) {
      void cause;
    }
  }

  private notifyDiscovery(
    notify: (observer: StreamDiscoveryObserver) => void,
  ): void {
    const observer = this.config.discoveryObserver;
    if (observer === null) return;
    try {
      notify(observer);
    } catch {
      // An observer cannot interrupt the legacy session's handshake or close.
    }
  }

  private sendControlText(
    socket: StreamWebSocketLike,
    frame:
      | ClientStreamOpenFrame
      | ClientStreamSubscribeFrame
      | ClientStreamFatalErrorFrame
      | ClientStreamCredentialUpdateFrame
      | ClientStreamCloudVerdictUpdateFrame
      | ClientStreamHostCredentialProvisionFrame,
  ): boolean {
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch (cause) {
      void cause;
      return false;
    }
  }

  private writeEnvelope(
    socket: StreamWebSocketLike,
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): boolean {
    try {
      const payload = JSON.stringify(envelope);
      noteHostHandoff(hostWithdrawal(envelope) ?? null);
      socket.send(payload);
      if (binaryPayload !== null) {
        socket.send(binaryPayload);
      }
      return true;
    } catch (cause) {
      void cause;
      return false;
    }
  }

  private onSendFailure(socket: StreamWebSocketLike): void {
    if (this.disposed || this.activeSocket !== socket) {
      return;
    }
    this.onTransportDrop({ code: 4005, reason: "send-failed" });
  }

  private emitServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    // Every server frame proves the socket can deliver work, so it resets the
    // transport backoff. Only a snapshot proves an epic stream completed its
    // establishing path: `earlyMeta`, permission changes, and incremental
    // frames can arrive before the host has initialized the cloud-backed
    // replica. Treating any of those as auth-loop progress lets an `earlyMeta`
    // → `UNAUTHORIZED` loop evade the give-up bound forever (int #4781 /
    // traycer#892). The dwell remains the separate health proof for quiet
    // non-epic streams.
    this.reconnectAttempt = 0;
    this.grantReprobed = false;
    if (envelope.kind === "snapshot") {
      this.noProgressUnauthorizedReconnects = 0;
    }
    // The retryable-close suppression rides the same proof as the backoff, and
    // for the same reason: a socket that has carried work since the last
    // refusal ends that episode, so the next refusal is news rather than the
    // repeat the key exists to swallow. Any frame counts here, unlike the
    // auth-loop bound above - that one needs a `snapshot` because it is a
    // give-up BOUND that an `earlyMeta` loop could otherwise evade, where this
    // is only a log gate whose failure mode is one extra line.
    this.lastRetryableCloseLine = null;
    const handler = this.serverFrameHandler;
    if (handler === null) {
      return;
    }
    handler(envelope, binaryPayload);
  }

  private transitionTo(
    next: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    retryCause: FatalErrorDetails | null,
  ): void {
    if (this.status === next && next !== "reconnecting") {
      return;
    }
    this.status = next;
    const handler = this.statusHandler;
    if (handler === null) {
      return;
    }
    handler(next, reason, retryCause, null);
  }

  private disposeSession(): boolean {
    if (this.disposed) {
      return false;
    }
    this.disposed = true;
    this.grantMintAbort?.abort();
    this.grantMintAbort = null;
    // The single choke point for both `close()` and `goTerminal()`. A parked
    // session's tracker subscription is the one handle that is NOT a timer, so
    // `teardownTimers` cannot reach it: left attached it would re-dial a
    // disposed session the next time somebody's clock came right.
    this.clearClockPark();
    if (!this.awaitingAdmissionInvalidation) this.config.onDispose();
    return true;
  }
}

interface PreparedStreamSubscribeRequest {
  readonly onWireVersion: SchemaVersion;
  readonly onWirePayload: unknown;
}

/**
 * The version {@link prepareStreamSubscribeRequest} would declare, without the
 * payload transform - the whole of what a manifest can predict about a
 * subscribe that has not happened.
 *
 * The rule is copied deliberately rather than shared through that function:
 * the transform half needs a live `params` value, which is precisely what a
 * pre-check does not have. Both sides encode the framework's asymmetric
 * contract - the older side never transforms, so the newer side declares the
 * older minor - and must move together.
 *
 * `null` when either side does not carry the method at all, or across a major
 * skew, which streams have no bridge for.
 */
function predictedSubscribeSchemaVersion(
  mine: SchemaVersion | null,
  theirs: SchemaVersion | null,
): SchemaVersion | null {
  if (mine === null || theirs === null) return null;
  if (mine.major !== theirs.major) return null;
  return mine.minor <= theirs.minor ? mine : theirs;
}

/**
 * Computes what the `subscribe` control frame should actually declare on the
 * wire - the streaming analog of `ws-rpc-client.ts`'s `prepareRequestPayload`.
 *
 * `checkStreamMethodCompatibility` already proved `mine`/`theirs` are
 * bridgeable before this runs. For a same-major minor skew that only ever
 * means one thing: MY OWN registry carries a contract at the peer's exact
 * (older) minor - that's what made `canBridgeStream()` return `true`. Per the
 * framework's asymmetric contract, the older side never transforms, so the
 * newer side is the one that must downgrade what it declares: sending my own
 * canonical here would declare a minor the older peer's dispatch table has
 * never heard of, even though the abstract compatibility check passed (this
 * is what broke `chat.subscribe@1.1` against host-v1.0.0 - the compat check
 * passed, but the client still declared `1.1`, which host-v1.0.0's registry
 * has no contract for). Cross-major canonical skew never reaches here: the
 * open-ack selection has already chosen the highest shared installed major
 * before this request is prepared.
 */
export function prepareStreamSubscribeRequest(
  registry: VersionedStreamRpcRegistry,
  method: string,
  myCanonical: SchemaVersion,
  theirCanonical: SchemaVersion,
  params: unknown,
): PreparedStreamSubscribeRequest {
  const onWireVersion = selectStreamSubscribeVersion(
    myCanonical,
    theirCanonical,
  );
  if (schemaVersionEqual(onWireVersion, myCanonical)) {
    return { onWireVersion, onWirePayload: params };
  }
  const methodRegistry = registry[method] as StreamMethodVersionRegistry;
  const olderLine = methodRegistry[myCanonical.major];
  const olderEntry = olderLine.versions[onWireVersion.minor];
  return {
    onWireVersion,
    onWirePayload: olderEntry.contract.openRequestSchema.parse(params),
  };
}

import {
  selectStateSubscribeLine,
  selectStreamSubscribeVersion,
  STATE_STREAM_VERSION_UNAVAILABLE,
  stateStreamNeedsSelection,
} from "@traycer/protocol/host-transport/remote/stream-codec";
export { selectStreamSubscribeVersion };

type SessionPhase = "idle" | "dialing" | "awaitingOpenAck" | "subscribed";

/**
 * Cap on consecutive `UNAUTHORIZED` reconnects where revalidation keeps
 * returning a current credential the host keeps rejecting (no token rotation
 * making progress). After this many no-progress cycles the session goes
 * terminal instead of looping forever — a rare clock-skew / config-mismatch
 * edge whose recovery is a manual reload (the user is still signed in).
 */
const MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS = 3;
/**
 * How long a connection must STAY subscribed before that alone resets the
 * reconnect loop counters (see `armHealthyDwell`). Long enough that the
 * subscribe-ack-then-fatal loop (which fails in milliseconds) can never
 * reach it; short enough that one long-lived healthy connection between two
 * ordinary drops always does. Mirrors the CLI monitor's HEALTHY_OPEN_MS.
 */
const HEALTHY_SUBSCRIBED_DWELL_MS = 10_000;

/**
 * Upper bound on how long an `UNAUTHORIZED` revalidation may run before the
 * stream gives up waiting and treats it as a transient `network-error`. Caps
 * the "reconnecting" window so a hung authn refresh (a half-open socket after
 * sleep) can never strand the session — the normal reconnect backoff then
 * retries.
 */
const REVALIDATE_TIMEOUT_MS = 10_000;

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Marker prefix the host puts on the WebSocket close reason when it evicts a
 * slow client (a recoverable drop, not a fatalError). Kept in sync with the
 * host's `dropConnection("SLOW_CLIENT: …")` call in the chat session.
 */
const SLOW_CLIENT_CLOSE_REASON_PREFIX = "SLOW_CLIENT";

/**
 * True when a recoverable close came from a host slow-client eviction.
 * Detecting it lets the reconnect backoff escalate for a persistently slow
 * renderer without changing any other close path. A missing/empty reason
 * (some environments drop it) simply reads as "not a slow-client close", which
 * degrades to the prior fixed-backoff behavior.
 */
function isSlowClientCloseReason(reason: string): boolean {
  return reason.startsWith(SLOW_CLIENT_CLOSE_REASON_PREFIX);
}

/**
 * Rewrite a host directory entry's `websocketUrl` to the `/stream` path.
 *
 * Host directory entries today advertise a single `websocketUrl` that
 * targets the unary `/rpc` endpoint. `WsStreamClient` always needs to land
 * on `/stream`, so the stream transport rewrites the path suffix locally
 * rather than forcing every directory producer to carry a second field.
 *
 * Behaviour:
 *   - `…/rpc`   → `…/stream`
 *   - `…/stream` left unchanged (idempotent)
 *   - no path / bare host → append `/stream`
 *   - any other trailing segment → append `/stream` to the existing path
 *
 * Query strings and fragments (if present) are preserved verbatim so future
 * entries carrying auth hints or build identifiers keep working.
 */
export function toStreamDialUrl(websocketUrl: string): string {
  const queryIdx = websocketUrl.indexOf("?");
  const fragIdx = websocketUrl.indexOf("#");
  const cutIdx = pickFirst(queryIdx, fragIdx);
  const base = cutIdx === -1 ? websocketUrl : websocketUrl.slice(0, cutIdx);
  const tail = cutIdx === -1 ? "" : websocketUrl.slice(cutIdx);

  if (base.endsWith("/stream")) {
    return base + tail;
  }
  if (base.endsWith("/rpc")) {
    return `${base.slice(0, -"/rpc".length)}/stream${tail}`;
  }
  const trimmed = base.endsWith("/") ? base.slice(0, -1) : base;
  return `${trimmed}/stream${tail}`;
}

function pickFirst(a: number, b: number): number {
  if (a === -1) {
    return b;
  }
  if (b === -1) {
    return a;
  }
  return Math.min(a, b);
}

export { streamMethodFrameEnvelopeSchema };
