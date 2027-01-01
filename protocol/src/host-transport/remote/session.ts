import { WithdrawableStreamWrites } from "./withdrawable-stream-writes";
import {
  hostDispatchIsCurrent,
  hostWithdrawal,
  noteHostHandoff,
} from "../dispatch-lifetime";
import type { RemoteDialInterest } from "../dial-priority";
import {
  CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1,
  HOST_RESTARTING_FATAL_CODE,
} from "../../framework/ws-protocol";
import {
  CLIENT_CAPABILITY_EPIC_WRITE_PATH_V1,
  CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1,
  CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1,
  CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1,
  CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1,
  checkCompatibility,
  isRpcErrorCode,
  schemaVersionSchema,
  UNARY_CAPABILITY_HOST_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type ConnectionManifest,
  type FatalErrorDetails,
  type IncompatibilityUpgradeGuidance,
  type MethodVersionRegistry,
  type SchemaVersion,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  CLIENT_CAPABILITY_FINAL_STOP,
  isFinalStopForHostInstance,
} from "@traycer/protocol/framework/ws-protocol";
import {
  STREAM_CAPABILITY_MUX_V1,
  STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION,
  STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP,
  STREAM_CAPABILITY_HOST_CREDENTIAL_STATE_UPDATES,
  hostStreamFatalErrorFrameSchema,
  hostStreamOpenAckFrameSchema,
  type ClientStreamOpenFrame,
  type HostCredentialState,
} from "@traycer/protocol/framework/stream-ws-protocol";
import {
  mergeConnectionManifests,
  selectConnectionManifestForPeer,
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { readHostRefusal } from "@traycer/protocol/host/older-host-refusal";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  HOST_TUNNEL_OPEN_METHOD,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  PAGE_EGRESS_OPEN_METHOD,
  streamMethodForbidsChunking,
  streamMethodIsTunnel,
} from "@traycer/protocol/host/tunnel-stream";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import { isOlderVersion } from "@traycer/protocol/framework/compat-helpers";
import { remoteCodeForLog } from "@traycer/protocol/framework/remote-code-for-log";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  clockSkewStreamReason,
  type NegotiatedManifestRecorder,
  type NegotiatedStreamVersionRecorder,
  type ServerClockSkewSignal,
  type ServedStreamMajors,
  type WakeProbeTuning,
} from "./session-client-params";
import type {
  PoolSessionAuth,
  RemoteSessionAuth,
  RemoteSessionAuthRecoveryOutcome,
  RemoteSessionOpenAuth,
} from "./auth";
import type { IStreamWebSocketFactory } from "../stream-websocket";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamSignInVerdict,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "../stream-session";
import { isRetryableSessionLifecycleFatal } from "../stream-session";
import { isCredentialRefusal } from "../door-refusal";
import {
  HOST_UPDATE_RESUME_ACTIVATION_WHEN_IDLE,
  noteHostUpdateIdleCapability,
} from "../../framework/host-update-idle-capability";
import type { TimerHandle } from "../timers";
import {
  HostMethodVersionUnsatisfiedError,
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  IdempotencyKeyUnsupportedError,
  markMayHaveReachedHost,
  markRequestNotSent,
  markUpdateRestartRefusedBeforeEntry,
  markTargetAnswer,
  negotiatedVersionMeetsRequirement,
  remoteTerminalRpcErrorCode,
  selectUnaryPeerVersion,
  RetryableTransportError,
  SESSION_CLOSE_REQUEST_ID,
  type RequestOfMethod,
  type UnaryRequestVersionSelection,
  type ResponseOfMethod,
} from "./rpc-types";
import {
  prepareRequestPayload,
  decodeResponsePayloadWithContext,
} from "./rpc-codec";
import {
  prepareStreamSubscribeRequest,
  selectStateSubscribeLine,
  selectStreamSubscribeVersion,
  STATE_STREAM_VERSION_UNAVAILABLE,
  stateStreamNeedsSelection,
  type ParamsOf,
  notifySubscribeWritten,
  type StreamParamsProvider,
} from "./stream-codec";
import type { StreamMethodSupport } from "../stream-session";
import { jitteredBackoffFor } from "../backoff";
import {
  CLIENT_REAUTH_INTERVAL_MS,
  CLIENT_REAUTH_JITTER_MS,
  DIAL_FAILURE_RESTATE_MS,
  HOST_STANDING_BOUND_MS,
  INITIAL_BULK_SEND_CREDITS,
  MAX_TERMINAL_STREAM_IDS,
  ATTACH_ACK_TIMEOUT_MS,
  NOISE_HANDSHAKE_TIMEOUT_MS,
  SESSION_OPEN_ACK_TIMEOUT_MS,
  LOCAL_STREAM_OPEN_ACK_TIMEOUT_MS,
  RECONNECT_INITIAL_BACKOFF_MS,
  RECONNECT_MAX_BACKOFF_MS,
  RECONNECT_STABLE_RESET_MS,
  RELAY_WAKE_PROBE_TIMEOUT_MS,
  RESTORE_STALL_LOG_AFTER_MS,
  REASSEMBLY_PROGRESS_TIMEOUT_MS,
  RESUME_ACK_MS,
  RESUME_HOLD_MS,
  RESUME_MASK_MS,
  SESSION_LIVENESS_PROBE_TIMEOUT_MS,
  SESSION_SILENCE_TIMEOUT_MS,
} from "./config";
import { DialFailureLog, mintDialSessionInstance } from "./dial-failure-log";
import { resolveUnavailableMethodDegrade } from "./unavailable-method-degrade";
import {
  CURRENT_MUX_VERSION,
  FINE_INITIAL_BULK_SEND_CREDITS,
  MuxFrameDecodeError,
  MuxFrameType,
  type CredentialUpdatePayload,
  MuxMessageSizeError,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
  negotiatesPacedCredits,
  SESSION_CAPABILITY_BODY_COMPRESSION,
  SESSION_CAPABILITY_CREDENTIAL_UPDATE,
  SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE,
  SESSION_CAPABILITY_FINE_CREDITS,
  SESSION_CAPABILITY_PACED_CREDITS,
  SESSION_CAPABILITY_RESUME,
  SESSION_CAPABILITY_TUNNEL_STREAMS,
  creditPayloadSchema,
  decodeMuxFrame,
  encodeMuxFrame,
  encodedSubscribeStreamId,
  fatalPayloadSchema,
  hostCredentialStatePayloadSchema,
  sessionOpenAckPayloadSchema,
  unaryResponsePayloadSchema,
  type EncodeMuxFrameInput,
  type MuxFrame,
  type QosClassValue,
  type SessionManifests,
  type SessionOpenAckPayload,
  type SessionOpenPayload,
} from "@traycer/protocol/host-transport/mux";
import {
  encodeResumeFrame,
  parseResumeFrame,
  RESUME_RING_BYTES,
  ResumeLedger,
  type ResumeGapReport,
} from "@traycer/protocol/host-transport/resume-ledger";
import {
  toClientHandshakeIdentity,
  type ClientHandshakeIdentity,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/client-identity";
import {
  ChunkReassembler,
  BULK_CHUNK_SIZE_BYTES,
  ChunkReassemblyError,
  COMPRESSION_MIN_PAYLOAD_BYTES,
  encodeMuxMessageBody,
  MuxFrameOverExpansionError,
  STREAM_FRAME_NOT_ALLOWED_CODE,
  StreamFrameNotAllowedError,
  unchunkedStreamFrameViolation,
  OutboundChunkSource,
  type OutboundMessage,
  type ReassembledMessage,
} from "@traycer/protocol/host-transport/chunking";
import { InboundCreditTracker, PriorityScheduler } from "./scheduler";
import type { NoiseSuite } from "@traycer/protocol/crypto/noise";
import { assertXWingPublicKey } from "@traycer/protocol/crypto/pq";
import { NoiseChannel } from "./noise-channel";
import { PLAIN_MUX_CHANNEL, type MuxChannel } from "./mux-channel";
import {
  RelaySocket,
  type RelayKillReason,
  RELAY_CLIENT_CLOSE_REASONS,
  RELAY_RELINK_CLOSE_CODE,
  RELAY_RELINK_CLOSE_REASON,
  type RelayLegEnd,
  type RelayResumeClaim,
  type RelaySocketHandlers,
  type RelaySocketOptions,
} from "./relay-socket";
import type {
  AttachGrant,
  AttachGrantProvision,
  AttachGrantWithheld,
  AttemptGrantProvider,
} from "./grant";
import { LogicalStream, type LogicalStreamPort } from "./logical-stream";
import {
  RemoteTrafficAccounting,
  type RemoteTrafficSnapshot,
} from "./traffic-accounting";
import {
  InboundTransferTraces,
  type InboundTransferVerdict,
} from "./inbound-transfer-trace";

/**
 * Streaming methods that ride the credit-gated `BULK` mux queue instead of
 * the default `INTERACTIVE` class. Every other stream method stays
 * interactive - keystrokes, terminal/chat output, and status polls must
 * preempt bulk traffic. Today this is only the two asset-fetch streams: a
 * 20 MiB image must not starve interactive traffic sharing the same
 * connection. A simple per-method lookup rather than a negotiated QoS
 * scheme, matching the tech plan's "minimal method-to-QoS policy" - grow
 * this set, don't build a config system, if a third bulk method shows up.
 */
const BULK_QOS_STREAM_METHODS: ReadonlySet<string> = new Set([
  "workspace.streamAsset",
  "git.streamFileAsset",
  // Tunnel data must yield to interactive traffic exactly as a bulk transfer
  // does; its own per-stream window (`tunnel-stream.ts`) sits above this.
  HOST_TUNNEL_OPEN_METHOD,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  PAGE_EGRESS_OPEN_METHOD,
]);

/** The frames of a stream or a request, beside those of the session itself. */
const SENDERS_STEP_FRAMES: ReadonlySet<number> = new Set([
  MuxFrameType.REQUEST,
  MuxFrameType.SUBSCRIBE,
  MuxFrameType.STREAM_FRAME,
  MuxFrameType.CLOSE,
]);

function qosForStreamMethod(method: string): QosClassValue {
  return BULK_QOS_STREAM_METHODS.has(method)
    ? QosClass.BULK
    : QosClass.INTERACTIVE;
}

/**
 * The client's persistent, E2E, multiplexed remote session (Architecture §3).
 * ONE long-lived relay socket carries a Noise-NK channel over which unary RPC +
 * N subscribe streams are multiplexed. It is the single owner of everything the
 * transport-seam spike relocated off the per-socket local clients: connection
 * lifecycle, re-subscribe-on-reconnect, keepalive, credential rotation,
 * slow-client/credit flow control, and shared-fate resume.
 *
 * Connection lifecycle (each connect is a FULL attach — the v1 resume path,
 * R4-E3):
 *   mint fresh grant → dial relay(?grant) → attach_ack{sid}
 *     → Noise-NK handshake (msg0 → msg1)
 *     → open{bearer:"", manifest, authz:{v:2, grant}, resume:null}  (host-only token, A2)
 *     → openAck{manifest, capabilities}  → compat mirror → ready
 *     → re-subscribe every live stream
 *
 * A session to the server pool ({@link PoolSessionOptions}) runs the same
 * lifecycle from `open` on, over a direct WSS leg instead of the relay: no
 * grant, no `attach_ack` (the socket opening stands for it), no Noise
 * handshake (the pool is trusted infrastructure and TLS carries the channel),
 * and `authz: null` always. The `open` and `openAck` bytes are the same as on
 * the relay leg, and so is everything after.
 *
 * Ready is the host's ack, not the fan-out that follows it: the re-subscribes
 * go out from a session that is already carrying traffic, and what each stream
 * then has to say is its own status rather than the connection's.
 *
 * Backoff resets ONLY after a connection SURVIVES: the ready boundary
 * (transport open · E2E handshake · session open · host attached) must
 * be reached AND held for `RECONNECT_STABLE_RESET_MS`. Never on socket-open,
 * never on the boundary alone, and never on a wake — a connection that opens
 * and dies repeatedly must escalate, not present itself as a first failure
 * forever.
 *
 * Own-leg loss: a session with a relay claim outlives its socket. The mask
 * starts or continues, the next dial mints a grant as ever and presents
 * `resume=<sid>:<key>`, and no Noise runs: the same sid in the ack goes on
 * through a resume, any other sid rebuilds on that leg. Without a claim, or
 * before ready, a loss is a full attach as above.
 *
 * Host blip: `host_detached` PAUSES (the scheduler holds its frames rather
 * than losing them to a host-less relay). What `host_attached` does depends on
 * the open. A host that advertised `SESSION_CAPABILITY_RESUME` held this
 * session through its uplink loss, so the client sends RESUME on the same Noise
 * session and both peers resend what the other missed (see
 * {@link ResumeExchange}). Any other host discarded its Noise state, so the
 * frame is proof this session's responder is gone, whether or not the matching
 * detach was ever delivered here, and the session REBUILDS at once, on the
 * backoff rung it already stands on: the host coming back is not a failure.
 * A socket drop, a `peer_gone`, a proven session silence and a failed resume
 * reach the same full attach, from the backoff ladder.
 *
 * The states of a session that negotiated resume, read off the connection:
 *   live:     `hostAttached`, no exchange.
 *   masked:   `masked`. Readiness holds for `RESUME_MASK_MS` from the detach,
 *             so a heal inside it is not an outage to anyone above.
 *             `isHostAttached()` does not hold: it is true when live alone.
 *   down:     neither. The mask expired and today's down edge ran.
 *   resuming: a {@link ResumeExchange}. Readiness stays what it was.
 */

/**
 * Whether a connection loss is evidence ABOUT THE HOST, or only about us.
 *
 * The one funnel (`handleConnectionLost`) is shared by both, deliberately -
 * backoff, stream re-subscribe and pending-unary rejection belong in one
 * place. What is NOT shared is the verdict that leaves it:
 *
 *  - `host-transport-plane` - the relay socket closed, a Noise/handshake step
 *    was rejected, a known host-leg peer loss arrived, or a phase deadline
 *    elapsed with the host silent. The host's own transport plane answered (or
 *    failed to), so this is `confirmed-refusal` evidence.
 *  - `relay-before-open` - a live grant failed to upgrade. Only the shared
 *    authority knows whether this is first contact or a returning computer.
 *  - `not-host-evidence` - we tore the connection down ourselves (a caller's
 *    reconnect nudge), could not present a credential (no bearer), or the
 *    relay killed only its client leg for a policy/future reason. The host
 *    refused nothing; it may be perfectly healthy. Reported `indeterminate`.
 *
 * This is the durable classification rule applied one layer down from where
 * it was written: `confirmed-refusal` requires evidence from the HOST's
 * transport plane, and a client's own teardown request is self-evidence.
 */
type ConnectionLossProvenance =
  | "host-transport-plane"
  | "not-host-evidence"
  | "relay-before-open";

/**
 * What armed a backoff wait: the loss of a connection the host's door had
 * admitted, or a dial that failed (a fresh attach, a grant, a claim dial). Only
 * the first may be pulled forward from inside the session.
 */
type WaitArmedBy = "admitted-loss" | "failed-dial";

/** An attach the owner's {@link RemoteSessionOptions.identityAdmitted} refused. */
const IDENTITY_WITHHELD: AttachGrantWithheld = {
  kind: "withheld",
  detail: "host identity unavailable",
};

/**
 * Whether a host-sent session FATAL is evidence about the HOST's transport
 * plane, or about the credential plane standing between us and it.
 *
 * The durable classification rule decides this, not the frame's severity or
 * its `retryable` flag: `confirmed-refusal` requires evidence from the HOST's
 * transport plane, and an authn/credential rejection says nothing about
 * whether the host is alive - it is alive enough to have rejected us.
 *
 * `UNAUTHORIZED` is the credential plane's code on this wire, and it is
 * checked by CODE rather than by any recovery flag because the two are
 * orthogonal: the same code arrives both retryable (the host's JWKS lookup
 * timed out) and terminal (our bearer is genuinely bad), and neither is host
 * evidence. A refusal carrying a `doorReason` is credential plane whatever its
 * code (`keys_unavailable` rides `NETWORK_ERROR`).
 *
 * Deliberately narrow rather than a guessed "credential family": every other
 * fatal on this path - a relay policy close, a malformed frame, a phase
 * deadline, and `HOST_RESTARTING` - IS the host's own plane answering, and
 * widening this predicate on suspicion would silently stop counting real
 * deaths. A new credential-plane code gets added here explicitly, with the
 * same reasoning written down.
 */
/**
 * Where the wall-clock of one connect attempt went, stamped at each phase
 * transition. Every field after `startedAt` is `null` until its phase is
 * reached, so a breakdown emitted for a partial attempt is honest about which
 * legs never happened rather than reporting them as zero-cost.
 */
interface ReattachMarks {
  /**
   * When the link was LOST, not when the redial began - `0` when this connect
   * follows no loss (the first-ever connect). The two differ by the whole
   * backoff wait, which is the client's own contribution to the outage and the
   * single largest term in it at the upper rungs.
   */
  lostAt: number;
  startedAt: number;
  attachAckAt: number | null;
  handshakeAt: number | null;
  openAckAt: number | null;
}

function emptyReattachMarks(): ReattachMarks {
  return {
    lostAt: 0,
    startedAt: 0,
    attachAckAt: null,
    handshakeAt: null,
    openAckAt: null,
  };
}

function sessionFatalProvenance(
  details: FatalErrorDetails,
): ConnectionLossProvenance {
  return details.code === "UNAUTHORIZED" || details.doorReason !== undefined
    ? "not-host-evidence"
    : "host-transport-plane";
}

/**
 * Relay `policy_violation` is commonly a client-leg congestion decision, not
 * a statement from the host. Unknown relay kill reasons must fail the same
 * way: new relays can emit them before this client learns their semantics.
 * Only the two established host-leg losses are evidence about host liveness.
 */
function relayKillProvenance(
  reason: RelayKillReason,
): ConnectionLossProvenance {
  return reason === "reauth_timeout" || reason === "host_gone"
    ? "host-transport-plane"
    : "not-host-evidence";
}

/**
 * Which kind of leg a session's evidence speaks for: a host reached through
 * the relay, or the server pool dialed directly. Typed per session shape
 * ({@link RemoteSessionOptions} takes `"remote-relay"` evidence, and
 * {@link PoolSessionOptions} `"pool-direct"`), so a sink that feeds the
 * selection authority, which may only ever choose a host, cannot be handed a
 * pool session's evidence.
 */
export type RemoteSessionTransportKind =
  | "remote-relay"
  | "pool-direct"
  | "local-ws";

export interface RemoteSessionEvidence<
  Kind extends RemoteSessionTransportKind = "remote-relay",
> {
  sessionEstablished(
    hostId: string,
    sessionId: string,
    transportKind: Kind,
    hostInstanceId: string | null | undefined,
  ): void;
  sessionLost(hostId: string, sessionId: string, transportKind: Kind): void;
  relayRetired?(hostId: string, sessionId: string): void;
  reportDialSuccess(
    hostId: string,
    attemptId: string,
    transportKind: Kind,
    hostInstanceId: string | undefined,
  ): void;
  reportDialRefusal(
    hostId: string,
    attemptId: string,
    transportKind: Kind,
    beforeRelayOpen: boolean,
  ): void;
  /**
   * A refusal the relay gave by answering that it holds no leg for the host
   * (`host_detached` before ready): the host is not connected at all.
   * `parkId` names the parked connection that got the answer.
   */
  reportDialHostAbsent(
    hostId: string,
    attemptId: string,
    parkId: string,
    transportKind: Kind,
  ): void;
  /**
   * The parked connection `parkId` is gone: it is no longer watching for the
   * host to attach.
   */
  reportHostAbsenceEnded(
    hostId: string,
    parkId: string,
    transportKind: Kind,
  ): void;
  reportDialIndeterminate(
    hostId: string,
    attemptId: string,
    transportKind: Kind,
  ): void;
  reportRestartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void;
  reportFinalStop(hostId: string, hostInstanceId: string): void;
}

/**
 * The cheap unary a session sends to DISCRIMINATE silence: has this host
 * stopped answering, or is one slow resolver making an otherwise healthy
 * session look dead?
 *
 * Deliberately untyped (`method: string`, `params: unknown`) rather than keyed
 * off the session's RPC registry. The registry's key type would have to be
 * threaded through every composition root that builds a session - five generic
 * seams on the desktop client alone, none of which knows a concrete registry -
 * so a typed probe could not actually be filled anywhere it matters. The
 * session already indexes its manifests by string and hands `method: string,
 * params: unknown` to its own dispatch, so nothing is lost here: an unknown
 * method simply fails the pre-send negotiation check, which the verdict rule
 * treats as "the probe could not be sent" and never as death.
 */
export type SessionLivenessProbe = {
  readonly method: string;
  readonly params: unknown;
};

/**
 * Everything a session needs whichever peer it dials. The two dialable
 * shapes, {@link RemoteSessionOptions} (a host behind the relay) and
 * {@link PoolSessionOptions} (the server pool, directly), add only how the
 * peer is reached and authenticated.
 */
interface SessionCommonOptions<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> {
  readonly hostId: string;
  /**
   * Reads whether the session behind `auth` may spend a CLOUD CAPABILITY,
   * asserted to the host on every session `open` and updated in place through
   * {@link MuxFrameType.CLOUD_VERDICT_UPDATE}.
   *
   * A LIVE READ rather than a captured boolean: this session outlives any one
   * verdict and re-handshakes across relay drops, so each `open` must carry the
   * verdict as it stands at that moment.
   *
   * Distinct from `CreateRemoteTransportOptions.cloudAuthorized`, which gates
   * the attach-grant MINT - the permission to reach the relay at all. This one
   * reports the same fact to the HOST at the other end, so its background work
   * inherits the verdict instead of defaulting to authorized. Omitted by a
   * caller with no admission/authorization split to report, which leaves the
   * open-frame field absent and suppresses the control frame entirely.
   */
  readonly cloudAuthorized?: () => boolean;
  /**
   * Whether every OPEN lists {@link CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1}:
   * `true` only for a client that shows a `not_provisioned` answer as a state
   * of its own.
   */
  readonly showsNobodySignedIn: boolean;
  readonly showsLocalRecordStalled?: boolean;
  /**
   * Whether every OPEN lists {@link CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1}:
   * `true` only for a client that closes a task it deletes from the delete's
   * answer and ignores a deleted verdict while that delete is pending. Absent
   * is not listed, which a host serves as it serves a client that never heard
   * of the name.
   */
  readonly takesOwnDeleteVerdict?: boolean;
  /**
   * Whether every OPEN lists {@link CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1}:
   * `true` only for a client that reads a profile refusal by its own code.
   * Absent is not listed, and the host answers with the older codes.
   */
  readonly readsProfileRefusalCodes?: boolean;
  /**
   * Whether every OPEN lists {@link CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1}:
   * `true` only for a client that shows a task the cloud cannot open by its
   * `taskUnavailable` reason. Absent is not listed, and a pool answers as it
   * did before it gave reasons.
   */
  readonly readsTaskUnavailable?: boolean;
  /**
   * Verdict on whether this machine's WALL CLOCK is trustworthy, from the
   * shared server-time offset tracker. The twin of
   * `WsStreamClientOptions.clock`, and it is here for the reason a remote
   * session most needs it: the clock is a property of the MACHINE, so a user
   * whose clock is hours off wedges identically whether their host is local or
   * across a relay - and a remote user is the one least able to guess why.
   *
   * Read at exactly one site here (the no-progress `UNAUTHORIZED` bound),
   * because unlike the local transport this session has no pre-dial expiry
   * gate to read it at. `null` restores the pre-existing behaviour exactly.
   */
  readonly clock: ServerClockSkewSignal | null;
  readonly rpcRegistry: RpcRegistry;
  readonly streamRegistry: StreamRegistry;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly requestId: () => string;
  /**
   * Optional client-side capability publication hook. `null` on host dialers.
   */
  readonly onNegotiatedMethods: NegotiatedManifestRecorder | null;
  /**
   * The stream sibling of {@link onNegotiatedMethods}: publishes what a
   * subscribe on each stream method would negotiate with this host, so a
   * dispatch that holds only a host id can read a stream version floor without
   * owning a session.
   *
   * OPTIONAL rather than `| null`, unlike its unary sibling, because it arrived
   * later: every existing composition - the client's own adapter aside, that is
   * the host dialing another host - already constructs these options, and a
   * required field would be a compile break for a publication host dialers have
   * no use for. Omitted means "publish nothing", which is what a host dialer
   * wants: nothing in a host process reads a per-host stream version registry.
   */
  readonly onNegotiatedStreamMethodVersions?: NegotiatedStreamVersionRecorder;
  /** Stream majors this composition can actually serve. */
  readonly servedStreamMajors: ServedStreamMajors;
  /**
   * Per-session unary response budget. Host dialers pass 330s; GUI clients
   * pass the shared 30s default. Per-call `responseTimeoutMs` still overrides.
   */
  readonly unaryResponseMs: number;
  /**
   * WHO THIS CLIENT IS, sent on the session `open` frame and re-sent on every
   * redial (each attach re-authenticates, so each is re-gated).
   *
   * Required for the same reason the two local transports' is: an absent
   * identity reads to the host as legacy epoch 1, and a defaulted value here
   * would let a composition root ship a build a floored host terminally
   * refuses, with nothing at compile time to catch it.
   *
   * IT IS DELIBERATELY NOT PART OF THE SESSION CACHE KEY
   * (`active-remote-sessions.ts`). Kind, epoch and build version are process
   * constants - updating the application restarts the process - so two
   * consumers in one process can never want different identities on one host,
   * and keying on it would only fragment the cache.
   *
   * NOTHING TESTS THAT EXCLUSION, and it is worth knowing which way the gap
   * runs. `remote-session.test.ts > RemoteSession client identity` pins that
   * the value reaches the wire on every dial and redial; it does not - and
   * from inside one process cannot - observe the cache key. So a future field
   * here that is NOT a process constant (a window id, a per-consumer label)
   * would be silently inherited by every cache hit from whichever consumer
   * built the session first. Keep this type to process constants, or key the
   * cache on it.
   */
  readonly clientIdentity: FirstPartyClientIdentity;
  /** The window lineage to send, read once for every OPEN this session sends. */
  readonly windowLineageId?: () => string;
  /**
   * The probe behind the session-silence verdict, or `null` to make no
   * silence claims at all.
   *
   * REQUIRED rather than optional, and `null` rather than a default, because
   * the verdict it enables DROPS A LIVE CONNECTION: a composition that has not
   * decided what a cheap, always-negotiated call looks like on ITS peer must
   * say so rather than inherit one. `null` disables the machinery end to end -
   * no candidate is ever raised and no verdict timer is ever armed - which is
   * what keeps a host-to-host dialer, and every construction that does not opt
   * in, on exactly today's behaviour.
   *
   * The desktop client fills it with `HOST_STATUS_LIVENESS_PROBE`
   * (`host.status` - a released floor method, so it is negotiated on every
   * host, and an ordinary domain resolver, so answering it exercises the whole
   * host rather than the transport layer alone).
   */
  readonly livenessProbe: SessionLivenessProbe | null;
  /**
   * Who asked for this dial, read when a failure is logged. Absent prints
   * `unspecified`. Not part of the failure dedup key.
   */
  readonly dialInitiator?: () => string;
  /**
   * Directory verdict for this computer, read when a failure is logged.
   * Absent prints `unknown`. Not part of the failure dedup key.
   */
  readonly directoryVerdict?: () => string;
}

/** A session to a host reached through the relay, over a Noise channel. */
export interface RemoteSessionOptions<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> extends SessionCommonOptions<RpcRegistry, StreamRegistry> {
  /** Relay attach URL (e.g. `wss://relay.example/attach`). */
  readonly attachBaseUrl: string;
  /** Host static X25519 public key for the NK handshake (registry-published). */
  readonly hostStaticPublicKey: Uint8Array;
  /** Registry-published X-Wing key, or null for an NK handshake. */
  readonly hostStaticPqPublicKey?: Uint8Array | null;
  /** The owning cache can distinguish a held observer from its own passive listeners. */
  readonly hasObserver?: () => boolean;
  /** Live local scheduling policy. Never part of a peer's identity or sent on the wire. */
  readonly dialDemand?: RemoteDialInterest;
  /**
   * The owner's check that this session's host identity may still be dialed,
   * asked again just before each wire effect a grant buys: a new leg's socket
   * (after the handshake's first message is built), a relink's socket, and a
   * re-auth's grant. `false` withholds that attach, as a grant source's own
   * refusal does, and a re-auth sends nothing. Absent where nothing can
   * retire the identity mid-dial.
   */
  readonly identityAdmitted?: () => boolean;
  /** Synchronous local permission at construction, commitment and socket write. */
  readonly permit?: Extract<
    RelaySocketOptions,
    { attachBaseUrl: string }
  >["permit"];
  /** Mints a fresh single-use `role:"client"` attach grant per attach + reauth. */
  readonly grantProvider: AttemptGrantProvider;
  /** Supplies the encrypted in-channel identity proof and recovery policy. */
  readonly auth: RemoteSessionAuth;
  /**
   * Where this session's dial outcomes and liveness go (redesign P1.3). The
   * selection authority's confirmed-death counter is fed from HERE and from
   * the local WS transport - never from the directory's cloud DTO, and never
   * from `isConfirmedTransportRefusal`, which is a pre-dial gate that folds
   * DTO verdicts in (invariant 5). Shells with no authority to feed pass
   * `NO_TRANSPORT_EVIDENCE`. Host dialers pass `null`.
   */
  readonly evidence: RemoteSessionEvidence | null;
}

/**
 * A session to the server pool, dialed directly over `wss:` with no relay,
 * no Noise, no attach grant and no `Host` row behind it.
 *
 * It speaks the same mux as a host session, `open` and `openAck` included, so
 * negotiation, credits, chunking and the silence probe are the same code.
 * What it cannot carry is fixed by the shape of these options rather than
 * checked at run time:
 *
 *  - `authz` is always `null` on its `open`: {@link PoolSessionAuth} has no
 *    slot to fill.
 *
 * There is no re-authentication loop: that loop re-presents an attach grant
 * to the relay, and the pool re-authorizes its own connections. Nor a
 * host-standing watchdog: that one exists because a revoked host will not
 * enforce its own death and relay frames cannot prove it alive, while every
 * keepalive answer on a direct leg is the pool's own.
 */
export interface PoolSessionOptions<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> extends SessionCommonOptions<RpcRegistry, StreamRegistry> {
  /** The pool's `wss:` URL, from trusted client configuration only. */
  readonly poolUrl: string;
  readonly auth: PoolSessionAuth;
  /** Stream versions required by the client when reading from this pool. */
  readonly minimumStreamVersions?: ReadonlyMap<string, SchemaVersion>;
  /**
   * Where this session's open, loss and restart intent go. Never the
   * selection authority's sink: the pool is not a host it may choose.
   */
  readonly evidence: RemoteSessionEvidence<"pool-direct"> | null;
}

/** One local admission attempt and the fences on its socket. */
export interface LocalPreparedStreamOpen {
  readonly frame: ClientStreamOpenFrame;
  readonly mayWrite: () => boolean;
  readonly mayContinue: () => boolean;
  /** An admitted local one-shot may finish on its existing socket after an address move. */
  readonly mayDrainSentReplies?: () => boolean;
  readonly mayWriteCredential: (bearer: string) => boolean;
  readonly onWritten: () => void;
  readonly onAcknowledged: () => void;
  readonly onEnded: () => void;
  /** A local door may answer a probe without reporting it as a refusal. */
  readonly recoverFatal: (
    details: FatalErrorDetails,
  ) => "none" | "immediate" | "backoff";
}

/** A local attach ended before its ready boundary. The delay reflects the
 * active timer after synchronous pulls. A later wake may still shorten it. */
export type LocalCarrierExit = {
  attempt: number;
  closeClass:
    | "transport"
    | "admission"
    | "connect"
    | "terminal"
    | "closed"
    | "withdrawn";
  rung: number;
  delayMs: number;
  resumeTried: boolean;
};

/** A stream-only mux on the host's authenticated local `/stream` socket. */
export interface LocalSessionOptions<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> extends SessionCommonOptions<RpcRegistry, StreamRegistry> {
  readonly localUrl: () => string | null;
  readonly onLocalEarlyExit?: (exit: LocalCarrierExit) => void;
  readonly auth: PoolSessionAuth;
  readonly evidence: RemoteSessionEvidence<"local-ws"> | null;
  readonly prepareOpen: (
    manifest: ConnectionManifest,
    identity: ClientHandshakeIdentity,
    cloudAuthorized: boolean | undefined,
    dialedUrl: string,
    stillCurrent: () => boolean,
  ) => Promise<LocalPreparedStreamOpen | null>;
  readonly onLegacyRequired: () => void;
  readonly onHostCredentialState: (
    state: HostCredentialState,
    canProvision: boolean,
    sessionId: string,
    /** Last definite sign-in while the local handshake was in flight. */
    signInState: "active" | "needs-reauth" | undefined,
  ) => void;
}

/** A session's evidence sink with its transport kind already applied. */
interface BoundSessionEvidence {
  established(
    hostId: string,
    sessionId: string,
    hostInstanceId: string | null | undefined,
  ): void;
  lost(hostId: string, sessionId: string, idle: boolean): void;
  dialSuccess(
    hostId: string,
    attemptId: string,
    hostInstanceId: string | undefined,
  ): void;
  dialRefusal(
    hostId: string,
    attemptId: string,
    beforeRelayOpen: boolean,
  ): void;
  dialHostAbsent(hostId: string, attemptId: string, parkId: string): void;
  hostAbsenceEnded(hostId: string, parkId: string): void;
  dialIndeterminate(hostId: string, attemptId: string): void;
  restartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void;
  finalStop(hostId: string, hostInstanceId: string): void;
}

function bindSessionEvidence<Kind extends RemoteSessionTransportKind>(
  evidence: RemoteSessionEvidence<Kind> | null,
  kind: Kind,
): BoundSessionEvidence | null {
  if (evidence === null) {
    return null;
  }
  return {
    established: (hostId, sessionId, hostInstanceId) =>
      evidence.sessionEstablished(hostId, sessionId, kind, hostInstanceId),
    lost: (hostId, sessionId, idle) => {
      if (idle && kind === "remote-relay" && evidence.relayRetired)
        evidence.relayRetired(hostId, sessionId);
      else evidence.sessionLost(hostId, sessionId, kind);
    },
    dialSuccess: (hostId, attemptId, hostInstanceId) =>
      evidence.reportDialSuccess(hostId, attemptId, kind, hostInstanceId),
    dialRefusal: (hostId, attemptId, beforeRelayOpen) =>
      evidence.reportDialRefusal(hostId, attemptId, kind, beforeRelayOpen),
    dialHostAbsent: (hostId, attemptId, parkId) =>
      evidence.reportDialHostAbsent(hostId, attemptId, parkId, kind),
    hostAbsenceEnded: (hostId, parkId) =>
      evidence.reportHostAbsenceEnded(hostId, parkId, kind),
    dialIndeterminate: (hostId, attemptId) =>
      evidence.reportDialIndeterminate(hostId, attemptId, kind),
    restartIntent: (hostId, tombstoneId, expiresAt) =>
      evidence.reportRestartIntent(hostId, tombstoneId, expiresAt),
    finalStop: (hostId, hostInstanceId) =>
      evidence.reportFinalStop(hostId, hostInstanceId),
  };
}

/** How a constructed session reaches its peer, resolved once. */
type SessionDial =
  | {
      readonly kind: "relay";
      readonly attachBaseUrl: string;
      readonly hostStaticPublicKey: Uint8Array;
      readonly hostStaticPqPublicKey: Uint8Array | null;
      readonly grantProvider: AttemptGrantProvider;
      readonly identityAdmitted: () => boolean;
      readonly auth: RemoteSessionAuth;
    }
  | {
      readonly kind: "pool";
      readonly poolUrl: string;
      readonly auth: PoolSessionAuth;
    }
  | {
      readonly kind: "local";
      readonly localUrl: () => string | null;
      readonly auth: PoolSessionAuth;
    };

/**
 * Public surface of `RemoteSession` (Architecture §4 / S1 session-collapse).
 * A plain interface (not the concrete class) so the session cache
 * (`active-remote-sessions.ts`) can hand each consumer its OWN wrapper object
 * over one shared `RemoteSession` - every method delegates straight through
 * except `close()`, which the cache intercepts to release that consumer's
 * reference instead of tearing down the shared connection outright.
 */
export interface IRemoteSession<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> {
  start(): void;
  isClosed(): boolean;
  /**
   * Dequeues a leg still waiting for a dial slot and does nothing else: see
   * the implementation.
   */
  dequeueUndialedLeg?(): void;
  /**
   * Withdraws a leg still queued for a dial slot, for an owner that has just
   * retired the identity it was granted for: see the implementation.
   */
  withdrawUndialedLeg?(): void;
  /**
   * Ends a fresh leg not yet admitted, for an owner that has just retired the
   * identity it was dialed for: see the implementation.
   */
  withdrawUnadmittedLeg?(): void;
  isReady(): boolean;
  /** Identity and capabilities of this pool's current ready handshake. */
  getReadyPoolStreamHandshake?(): ReadonlyMap<string, SchemaVersion> | null;
  /**
   * Whether this session is READY and has received no in-channel frame for at
   * least `ms` - the session's own answer to "is the host still talking to
   * me", read by the silence machinery here and by the human Retry paths
   * above the transport.
   *
   * `isReady()` is part of the predicate, which is what makes it safe behind a
   * button: while the relay reports the host DETACHED this answers false, so a
   * Retry pressed during an ordinary host blip stays a plain re-subscribe and
   * never forces a redial whose handshake would bank a refusal against a host
   * that merely blipped.
   *
   * Only IN-CHANNEL frames count. A relay control frame proves the relay is
   * alive, which is the thing this predicate must not be fooled by.
   */
  isSilentFor(ms: number): boolean;
  /**
   * `abortSignal` is the CALLER's request authority (a cancelled TanStack
   * read, a disposed host binding). It matters because `sendUnary` can now
   * park waiting for the session to become ready: without it a cancelled read
   * would still be dispatched at the ready boundary or after a relay mask
   * lifted. On the relay, abort can still stop a request during sealing.
   * Once the writer commits it after the seal and permission check, the
   * host may receive it. `null` for callers that own no authority.
   */
  sendUnary<Method extends keyof RpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<RpcRegistry, Method>,
    idempotencyKey: string | null,
    abortSignal: AbortSignal | null,
    callerAgentId: string | null,
    /**
     * Per-request response budget, overriding `unaryResponseMs`.
     * `undefined` keeps the shared default, so only a caller that has a reason
     * to wait longer changes anything - the extension is scoped to that call
     * rather than re-scoring every unary this session carries.
     */
    responseTimeoutMs: number | undefined,
    /**
     * This send is a REPLAY whose predecessor was only retryable because the
     * key was negotiated (`HostRequestOptions.replayMustBeKeyed` in
     * `host-messenger.ts`, which documents the full rule). The key-stripping
     * this session does for a host that predates the capability is a
     * legitimate downgrade on a FIRST send and a double-execution on this
     * one, so a stripped key here refuses instead of dispatching.
     */
    replayMustBeKeyed: boolean,
    /**
     * A version floor this send's own connection must clear
     * (`HostRequestOptions.requiredHostMethodVersion` in `host-messenger.ts`,
     * which documents why the check cannot live above the transport). Checked
     * against the manifest this session negotiated, so a caller's requirement
     * is answered by the host actually carrying the frame. `null` for the
     * ordinary case.
     */
    versionSelection: UnaryRequestVersionSelection,
  ): Promise<ResponseOfMethod<RpcRegistry, Method>>;
  subscribe<Method extends keyof StreamRegistry & string>(
    method: Method,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession;
  subscribeAtVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession;
  subscribeWithParamsProvider<Method extends keyof StreamRegistry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession;
  /**
   * {@link subscribeWithParamsProvider} pinned as {@link subscribeAtVersion}
   * pins: a host whose line for `method` is below `schemaVersion` (same major,
   * lower minor) is refused before any subscribe is sent.
   */
  subscribeWithParamsProviderAtVersion<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession;
  notifyBearerRotated(): void;
  pushHostCredentialProvision?(
    credential: {
      readonly token: string;
      readonly refreshToken: string;
      readonly familyId: string;
      readonly provisionedAt: string;
    },
    mayWrite: () => boolean,
  ): Promise<boolean>;
  /**
   * Pushes the session's current cloud verdict in place, if the host advertised
   * the capability. Independent of {@link notifyBearerRotated}: a verdict can
   * change with no rotation, and every rotation leaves the verdict alone.
   */
  notifyCloudVerdictChanged(): void;
  /**
   * Tells the session that something outside it has evidence its connection
   * should be re-established sooner than the backoff schedule intends.
   *
   * Two callers, one meaning - "this session was demonstrably needed and did
   * not deliver":
   *  - the runtime resume signal, swept in through `wakeHeldRemoteSessions`
   *    (`IHostStreamClient.reconnectAll` ← `subscribeWakeSignals`). A runtime
   *    that was frozen - laptop sleep, a mobile WebView suspended on every app
   *    switch - comes back with a socket that may already be dead and a backoff
   *    timer armed for a failure that is now minutes old;
   *  - a `sendUnary` caller whose parked request was released by the loss of
   *    a connection the host had admitted.
   *
   * Note what is NOT a caller: a request merely arriving at a session that is
   * not ready, and a parked request released by an attempt the host never
   * admitted. Either would let a read that keeps asking collapse every tier,
   * which turns an unavailable host into a dial loop.
   *
   * The session decides what that evidence is worth. A pending redial is pulled
   * forward once - to a jittered sub-second delay, never instantly, and never
   * more than once per armed timer - and a connection that still reads open is
   * probed on a short deadline rather than trusted, because the drop that made
   * it dead may never have been delivered. It never lengthens a pending redial,
   * never disturbs a healthy session, never cancels an attach already in
   * flight, and never forgives the escalation (that needs a connection to
   * SURVIVE; see the class contract). So repeated wakes cannot become a dial
   * loop, and a fleet woken by one shared event does not redial in a herd.
   *
   * `probe` sizes the probe that verdict rides on; `null` is the default
   * desktop-calibrated deadline. A caller that measured a brief mobile
   * background passes a shorter one, and may additionally ask for the redial
   * after a FAILED probe to skip its backoff rung (see
   * {@link WakeProbeTuning}) - the user is watching that recovery happen.
   */
  wake(reason: string, probe: WakeProbeTuning | null): void;
  /**
   * Drops the current socket - alive or not - and redials with no backoff
   * delay. The forced flavour of {@link wake}, for a caller whose evidence
   * says the socket is not worth probing: a user tapping Retry, a network
   * path change under a socket that cannot have survived it, a mobile resume
   * after a background long enough that iOS has torn the socket down.
   *
   * A session that can claim itself back keeps everything but its leg, whose
   * close asks the relay to park it. Same skip-not-pardon stance as `wake`:
   * the redial is pulled to now, but
   * the escalation counter is untouched, so a host that is genuinely gone
   * keeps climbing the ladder between forced attempts instead of being pinned
   * at the fastest tier. An attach already in flight is left alone - its own
   * phase timers bound it, and a timer frozen through an OS suspend fires
   * immediately on unfreeze, so a stale dial already fails fast on resume.
   */
  forceReconnect(reason: string): void;
  /**
   * Brings an armed backoff wait to now, and does nothing else: a session that
   * is ready, dialling, handshaking, holding a detached leg, resuming, parked
   * before admission or closed has no armed wait and is left exactly as it
   * is. Nothing is closed or probed, and the dial runs on the timer, never
   * inside the caller. A person's Retry on one computer.
   */
  redialIfWaiting(reason: string): void;
  /**
   * Subscribes to the session's terminal close - a caller `close()` (on the
   * shared session, once every consumer released) or a terminal session
   * fatal. Fires once, synchronously, after the session state is fully torn
   * down. NOT retro-fired for an already-closed session - late attachers must
   * check `isClosed()` first, exactly as with `WsStreamClient.onClosed` (the
   * provider-side liveness guard does both).
   */
  onClosed(listener: () => void): () => void;
  /**
   * The terminal fatal that closed this session, or `null` while it is alive
   * OR when it was closed by a caller (`close()` at refcount zero is a
   * lifecycle event, not a verdict). This is how a consumer reacting to
   * `onClosed` distinguishes "the host rejected this session for a reason
   * that will repeat" (incompatible protocol, revoked credential) from "the cache retired an idle session" - the former is
   * worth surfacing and NOT worth immediately redialing, the latter is
   * routine.
   */
  terminalFatal(): FatalErrorDetails | null;
  /**
   * The Noise suite the current connection's handshake negotiated (1: NK,
   * 2: hybrid); `null` while no handshake has completed on it, and always for
   * a pool session. Reuse and readiness checks that depend on the suite read
   * this, never the key the session was dialed with.
   */
  noiseSuite(): NoiseSuite | null;
  /**
   * Subscribes to positive evidence that the session just reached its ready
   * boundary (full attach through the host's own `openAck`, with the host
   * still attached at the relay; what each stream then delivers stays that
   * stream's own status) - EVERY boundary, including the clean first open. The remote analog of the recovery
   * evidence `WsStreamClient` surfaces via `subscribeAvailabilityRecovered`,
   * consumed to un-strand errored host-scoped queries.
   *
   * The clean first open fires deliberately, unlike the local transport:
   * a remote session is built on demand and torn down at refcount zero
   * (after the cache's keep-warm linger), so its FIRST dial races the very
   * queries that created it. Those queries
   * error pre-send ("Remote session is not ready"), exhaust their retry, and
   * then have no automatic signal left - in production that stranded the
   * Providers panel on an error card for 15-20s (until the query layer's own
   * doubling backoff happened to re-fire) when the session had been ready
   * since second two. For a local transport "first open" happens once per
   * app run before anything could have errored, so never-on-first-open costs
   * nothing there. For the remote session it is precisely the gap. HostClient
   * combines recovery reports from streams on the same host.
   */
  subscribeAvailabilityRecovered(listener: () => void): () => void;
  /**
   * The DOWN edge: this session was ready and no longer is.
   *
   * The counterpart to `subscribeAvailabilityRecovered`, and it exists because
   * `hasReadyRemoteSession` used to be read by two 1-second polls. A poll has
   * no direction - it answered "did this stop being ready" by simply asking
   * again. Replacing it with change events kept only the transitions someone
   * enumerated, and both of those point UP (`subscribeAvailabilityRecovered`,
   * `onClosed`), so a relay `host_detached` or a drop into `reconnecting` left
   * every subscriber holding a stale `true` for the whole outage - and if the
   * reconnect succeeded they never observed the loss at all.
   *
   * Fires on the transition only, never on a re-assertion of the same state,
   * and never for a terminal close (`onClosed` owns that edge - a session that
   * died is not a session that became unready).
   */
  subscribeReadinessLost(listener: () => void): () => void;
  /**
   * Whether the host is attached at the relay on this ready session right
   * now: {@link isReady} without the resume mask. Inside the mask `isReady()`
   * keeps answering true so a heal is not an outage to anyone above, yet
   * nothing crosses until the host is back, and a stream opened there that
   * has nothing to keep turns `reconnecting` if the mask ends first. A
   * consumer about to open something NEW that would rather wait for the host
   * than lose it at the mask's end reads this one.
   *
   * Required, so a wrapper cannot leave it out and silently fall back to
   * `isReady()`. A session with no resume mask answers as `isReady()` does.
   */
  isHostAttached(): boolean;
  /**
   * Every edge where {@link isHostAttached} turns true: each ready boundary,
   * and each completed resume, the one inside the mask included. That last
   * one is no availability evidence (nothing was lost to anyone above), so
   * `subscribeAvailabilityRecovered` does not report it; this does.
   */
  subscribeHostAttached(listener: () => void): () => void;
  /**
   * The stream method's compatibility against the manifest from this
   * connection's most recent `openAck`. Until that acknowledgement arrives,
   * the remote session has no capability evidence and answers `"unknown"`.
   */
  getMethodSupport<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): StreamMethodSupport;
  /**
   * Which side has to update before this connection can serve the stream
   * method: the guidance `checkStreamMethodCompatibility` derives against the
   * current `openAck`, or the terminal `INCOMPATIBLE` fatal's once the session
   * has ended on one. `null` while the method is served or nothing is known.
   */
  getMethodUpgradeGuidance?<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): IncompatibilityUpgradeGuidance | null;
  /**
   * The version a new subscription would declare against this connection's
   * current manifest, or `null` before its `openAck` settles.
   */
  getMethodSchemaVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): SchemaVersion | null;
  /**
   * Notified when manifest-derived stream capability evidence changes. A
   * closed session retires its observers after the terminal retraction and
   * accepts no new ones - like `onClosed`, a late attacher must check
   * `isClosed()` and read `getMethodSupport` directly, which answers
   * `"unknown"` forever from there.
   */
  subscribeMethodSupport(listener: () => void): () => void;
  close(): void;
  /** Close a pooled relay after its final reader leaves, immediately or after linger. */
  closeAfterLastReader?(): void;
}

type SessionPhase =
  | "idle"
  | "connecting"
  | "handshaking"
  | "opening"
  | "ready"
  | "reconnecting"
  | "closed";

function isStart(frame: EncodeMuxFrameInput): boolean {
  return (
    (!frame.chunked || frame.chunkFirst) &&
    (frame.type === MuxFrameType.REQUEST ||
      frame.type === MuxFrameType.SUBSCRIBE)
  );
}

interface PulledStart {
  readonly plaintext: Uint8Array;
  readonly streamId: number;
  readonly bulkBytes: number | null;
  readonly declaration: GuardedStateDeclaration | null;
  readonly owner: PendingUnary | LogicalStream | "withdrawable";
}

function startKind({ owner }: PulledStart) {
  if (owner === "withdrawable") return "continuation";
  return owner instanceof LogicalStream ? "subscribe" : "request";
}

function relayWriteKind(
  type: number,
  start: PulledStart | null,
  replay: boolean,
): Parameters<RelaySocket["permits"]>[0] {
  if (start) return startKind(start);
  if (replay) return "replay";
  if (type === MuxFrameType.OPEN) return "open";
  if (type === MuxFrameType.CREDENTIAL_UPDATE) return "reauth";
  return SENDERS_STEP_FRAMES.has(type) ? "continuation" : "maintenance";
}

interface PendingUnary {
  readonly requestId: string;
  readonly method: string;
  readonly clientCanonical: SchemaVersion;
  readonly hostCanonical: SchemaVersion;
  readonly methodRegistry: MethodVersionRegistry;
  readonly onWireRequest: unknown;
  /** This connection promised replay-by-key, so an unheard result may retry. */
  readonly replaySafe: boolean;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: HostRpcError) => void;
  timer: TimerHandle | null;
  readonly detachAbort: () => void;
  readonly abortSignal: AbortSignal | null;
  /** A seal in progress is uncertain on loss, but has not earned a CLOSE. */
  dispatch: "queued" | "sealing" | "committed";
}

/** See {@link RemoteSession.adoptFreshLeg}. */
interface AdoptingLeg {
  readonly socket: RelaySocket;
  /** What the leg delivered while waiting, in arrival order. */
  readonly events: (() => void)[];
  /**
   * How this leg's socket ended, if it ended while waiting. The close it
   * delivered is QUEUED like any other event, so nothing has acted on it yet -
   * and if the adoption then fails, nothing ever will: the connection that
   * would have replayed it never exists. Recorded here so the teardown can
   * still report the leg's real end rather than a close of its own.
   */
  legEnd: RelayLegEnd | null;
}

/**
 * One RESUME round on the existing Noise session: drain, send `received`, wait
 * for the host's answer to this attempt. Replaced, never reused, so a restart
 * strands whatever the last round left in flight.
 */
interface ResumeExchange {
  /**
   * The attempt this round's RESUME carries and the host echoes:
   * `ActiveConnection.startedExchanges` when the round began. Two rounds can
   * both reach the host, so the echo is what tells their answers apart: the
   * replay behind a stale one falls to the inbound gate, and only the awaited
   * one's replay is counted, from the `received` that round stated.
   */
  readonly id: number;
  /** The host's answer landed, so the client's gap replay is running. */
  answered: boolean;
}

/** A loss whose redial is due now, for the generation it was lost on. */
interface ImmediateRedial {
  readonly generation: number;
  readonly reason: string;
  /** The loss's scheduler pulled its wait to now. */
  spent: boolean;
}

interface GuardedStateDeclaration {
  readonly streamId: number;
  readonly stream: LogicalStream;
}

interface ActiveConnection {
  readonly generation: number;
  /** The grant this relay attach presented; `null` on a direct pool leg. */
  attachGrant: AttachGrant | null;
  /** When {@link attachGrant} expires, by {@link attachGrantExpiresAt}. */
  attachGrantExpiresAt: number | null;
  /**
   * The relay leg, or the direct leg to the pool. The one thing that outlives
   * nothing: a relink replaces it and keeps the rest of this record, which is
   * the session. While {@link relinking} it is the failed leg until the claim
   * dial is made, and closed legs refuse every send.
   */
  socket: RelaySocket;
  readonly channel: MuxChannel;
  readonly scheduler: PriorityScheduler;
  readonly reassembler: ChunkReassembler;
  readonly inboundCredits: InboundCreditTracker;
  hostManifest: SessionManifests | null;
  hostInstanceId: string | undefined;
  poolStreamHandshake: ReadonlyMap<string, SchemaVersion> | null;
  /**
   * `hostManifest.rpc` + `hostManifest.optionalRpc`, merged once at ack.
   * Version selection and dispatch read THIS (an optional method must
   * dispatch like any other); only the session-level compatibility check
   * reads the raw floor.
   */
  hostRpcMerged: ConnectionManifest | null;
  hostUpdateIdleActivationSupported: boolean;
  credentialUpdateSupported: boolean;
  /**
   * The bearer each `open` and credential-update frame of this connection
   * carries while it is queued and unwritten, by its control-stream seq:
   * taken out at its write, so it holds no more than the queue does.
   */
  readonly unsentBearers: Map<number, string>;
  /**
   * The bearer of each written chunk of a credential update too long for one
   * frame, by seq, newest last: no single chunk holds it, and a resend needs
   * it. Holds no more chunks than the resume ledger can.
   */
  readonly writtenChunkBearers: Map<number, string>;
  cloudVerdictUpdateSupported: boolean;
  idempotencyKeySupported: boolean;
  /**
   * Whether the HOST advertised that it can inflate compressed frames, i.e.
   * whether frames this client sends may set `MuxFlags.COMPRESSED`. Starts
   * `false` and is only ever raised at `openAck`, so the `open` frame itself —
   * the one frame that must be readable by a host of any vintage — can never
   * go out compressed.
   */
  bodyCompressionSupported: boolean;
  /** Whether the HOST advertised `SESSION_CAPABILITY_TUNNEL_STREAMS`; gates every tunnel stream (`streamMethodIsTunnel`) in `openSubscription`. */
  tunnelStreamsSupported: boolean;
  /**
   * The relay's last word on the host leg. A session that negotiated resume
   * sets it back only when an exchange completes: until then the host has not
   * spoken, so `host_attached` alone is not the host being back.
   */
  hostAttached: boolean;
  /** The host acked this connection's `open`: its door admitted it. */
  admitted: boolean;
  /**
   * The send ring and received count, running from this connection's first
   * transport frame because `open` goes out before the ack that decides
   * whether either end needs them. Dropped at that ack when resume was not
   * negotiated.
   */
  readonly ledger: ResumeLedger;
  /** Uncounted last frame of the gap, owned by the single paused writer. */
  start: PulledStart | null;
  readonly withdrawable: WithdrawableStreamWrites;
  /** Per-frame authorization guards for retained state SUBSCRIBE writes. */
  readonly stateDeclarationWrites: Map<number, GuardedStateDeclaration>;
  /** Both peers advertised `SESSION_CAPABILITY_RESUME`; set at `openAck`. */
  resumeNegotiated: boolean;
  /**
   * What claims this session back after its leg is lost, from the first ack
   * and kept for the session's life. `null` means no claim is ever made: a
   * direct leg, or a relay that cannot park. Holds a secret: never log it.
   */
  relayClaim: RelayResumeClaim | null;
  /**
   * The client's own leg is gone and the session outlives it: from the loss
   * until a claim dial's ack. No leg carries traffic meanwhile.
   */
  relinking: boolean;
  /** Claim dials made so far. Keeps each dial's evidence id its own. */
  relinkDials: number;
  /** The claim dial that owns the relink, or `null` between dials. */
  activeClaimDial: number | null;
  /**
   * This relink has outlasted `RESUME_HOLD_MS`: a stream that has not opened
   * stops waiting on it. See {@link RemoteSession.armOpeningBudget}.
   */
  openingBudgetSpent: boolean;
  /** Readiness is being held through a detach; see `RESUME_MASK_MS`. */
  masked: boolean;
  /** When the mask ends; read when a cancelled exchange falls back to it. */
  maskDeadlineAt: number;
  /** When the current outage's first `host_detached` landed, or `null`. */
  detachedAt: number | null;
  /**
   * The streams were told to reset past the hold while this connection lived.
   * Their consumers then wait on a snapshot that only a fresh subscription
   * sends, so this connection never resumes again: every way back rebuilds,
   * whatever the clock or a claim says later.
   */
  streamsReset: boolean;
  resumeExchange: ResumeExchange | null;
  /**
   * The host's handshake reply was taken for reading. It sends exactly one
   * and then waits for `open`, so any later frame while handshaking is not it
   * and never reaches the handshake.
   */
  responderMessageTaken: boolean;
  /**
   * The pre-ready park wiped {@link channel}. Every way out of that park
   * builds a new connection, so this channel's handshake and keys are dropped
   * at once, and work still pending on them ends without a verdict: it neither
   * writes nor fails the connection the park is holding.
   */
  channelRetired: boolean;
  /**
   * The two counters that gate inbound frames across an exchange. A frame is
   * stamped with `startedExchanges` on ARRIVAL, because a frame already on the
   * socket when `host_attached` landed belongs to the old count and one after
   * it does not, whichever order their decrypts finish in. It is judged against
   * `admittedExchanges` in its continuation, which runs in arrival order, so
   * the host's RESUME admits exactly the frames behind it. A frame stamped past
   * `admittedExchanges` is decrypted and discarded without counting: the host
   * resends it from the count this client gave it.
   */
  startedExchanges: number;
  admittedExchanges: number;
  /**
   * The newest inbound frame's continuation. Continuations resume in arrival
   * order and never reject, so awaiting the last one drains them all.
   */
  inboundTail: Promise<void>;
  /** How this leg's socket ended: its own close, or the one `leaveLeg` gave it. */
  legEnd: RelayLegEnd | null;
  /**
   * Whether this leg reached its own attach ack - whether it ever carried the
   * session. A connection outlives its legs, because a claim dial replaces the
   * socket in place, so this is cleared with `legEnd` for each new leg.
   */
  legAttached: boolean;
  /**
   * When this connection last received a frame THROUGH THE NOISE CHANNEL -
   * the host's own voice, as opposed to the relay's.
   *
   * Per connection rather than per session, so it needs no clearing and can
   * never leak a stale stamp across a redial. Seeded at creation: a connection
   * that has not finished its handshake has not been silent, it has not
   * started.
   */
  lastInChannelInboundAt: number;
  /**
   * How many in-channel frames this connection has received. A MONOTONIC
   * counter, and the only thing the silence verdict compares: an answer, an
   * error envelope and a per-stream FATAL all arrive in-channel and all
   * advance it, so "did anything at all reach us since the probe went out" is
   * a counter equality rather than a wall-clock comparison that a same-
   * millisecond frame could make ambiguous.
   */
  inChannelFrames: number;
  /**
   * Methods this peer answered with the typed `E_HOST_UNSUPPORTED` refusal,
   * keyed to the message it gave. A peer emits that code only at dispatch -
   * an unknown method, or one it does not serve - so it is a fact about the
   * method on this peer, not about one call: every later call to it on this
   * connection is answered here with the peer's own refusal and never sent.
   * Per connection, because a redial may land on a newer incarnation that
   * serves it.
   */
  readonly refusedMethods: Map<string, string>;
}

/**
 * Instance counter behind {@link RemoteSession.evidenceScope}. Process-local
 * and never persisted or sent anywhere - it only has to be distinct.
 */
let nextRemoteEvidenceScope = 0;

type StreamMethodCapability = {
  readonly support: StreamMethodSupport;
  readonly schemaVersion: SchemaVersion | null;
  /** The side to update; `null` while the method is served or nothing is known. */
  readonly upgradeGuidance: IncompatibilityUpgradeGuidance | null;
};

// Module constants, not literals at the return sites: the verdict is read as
// a `useSyncExternalStore` snapshot, so even the "nothing known" answers must
// keep one identity across reads.
const UNKNOWN_STREAM_METHOD_CAPABILITY: StreamMethodCapability = {
  support: "unknown",
  schemaVersion: null,
  upgradeGuidance: null,
};
const UNSUPPORTED_TUNNEL_STREAM_METHOD_CAPABILITY: StreamMethodCapability = {
  support: "unsupported",
  schemaVersion: null,
  upgradeGuidance: { clientShouldUpgrade: false, hostShouldUpgrade: true },
};

interface ReadyWaiter {
  readonly requestId: string;
  readonly method: string;
  readonly resolve: () => void;
  readonly reject: (error: HostRpcError) => void;
  /** Detaches this waiter's abort listener. Called on EVERY settle path. */
  readonly dispose: () => void;
}

interface CapacityStreak {
  readonly count: number;
  /** When the stream's latest SUBSCRIBE went out. */
  subscribedAt: number;
}

const ARTIFACT_ANSWER_OWED_KINDS = new Set([
  "applyUpdate",
  "needPublishedSeq",
  "needSessionRecords",
  "ping",
]);

const CANVAS_ANSWER_OWED_KINDS = new Set([
  "ping",
  "setTitle",
  "addPage",
  "renamePage",
  "removePage",
  "reorderPages",
  "addBoard",
  "moveBoards",
  "moveItems",
  "resizeBoard",
  "setBoardMetadata",
  "assignBoardsPage",
  "removeBoard",
  "reorderBoards",
  "addNote",
  "updateNote",
  "removeNote",
  "removeNotes",
  "undo",
  "redo",
]);

const CHAT_ANSWER_OWED_KINDS = new Set(["send", "loadRange", "resnapshot"]);

/**
 * Whether an outbound `STREAM_FRAME` owes an inbound host response on its
 * stream. Ephemeral presence/awareness frames and fire-and-forget streams
 * return false so they never arm the session-silence probe.
 */
function streamFrameExpectsResponse(
  method: string,
  envelope: StreamFrameEnvelope,
): boolean {
  if (method === "artifact.subscribe") {
    return ARTIFACT_ANSWER_OWED_KINDS.has(envelope.kind);
  }
  if (method === "canvas.subscribe") {
    return CANVAS_ANSWER_OWED_KINDS.has(envelope.kind);
  }
  if (method === "chat.subscribe") {
    return (
      CHAT_ANSWER_OWED_KINDS.has(envelope.kind) ||
      typeof envelope.actionId === "string"
    );
  }
  return false;
}

export class RemoteSession<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
>
  implements LogicalStreamPort, IRemoteSession<RpcRegistry, StreamRegistry>
{
  private readonly options:
    | RemoteSessionOptions<RpcRegistry, StreamRegistry>
    | PoolSessionOptions<RpcRegistry, StreamRegistry>
    | LocalSessionOptions<RpcRegistry, StreamRegistry>;
  /** How this session reaches its peer; fixed for its life. */
  private readonly dial: SessionDial;
  private readonly permit: RemoteSessionOptions<
    RpcRegistry,
    StreamRegistry
  >["permit"];
  private readonly attached = (leg: RelaySocket): boolean =>
    this.connection?.socket === leg &&
    this.isHostAttached() &&
    !this.connection.relinking;
  private localPendingAck: {
    readonly generation: number;
    readonly ack: SessionOpenAckPayload;
    readonly credentialState: HostCredentialState | null;
    readonly signInState: "active" | "needs-reauth" | undefined;
  } | null = null;
  private localHostProvisionSupported = false;
  private readonly localPreparedOpens = new WeakMap<
    ActiveConnection,
    LocalPreparedStreamOpen
  >();
  private readonly localWriteGuards = new WeakMap<
    ActiveConnection,
    {
      readonly mayContinue: () => boolean;
      // hasSentOpenRequest is sticky across reconnects and stream id changes.
      // A retiring socket can answer only its own writes.
      readonly sent: WeakMap<LogicalStream, number>;
      readonly mayWriteCredential: (bearer: string) => boolean;
    }
  >();
  private readonly localProvisionWrites = new WeakMap<
    ActiveConnection,
    {
      readonly pending: Set<(sent: boolean) => void>;
      readonly bySeq: Map<
        number,
        {
          readonly done: (sent: boolean) => void;
          readonly mayWrite: () => boolean;
        }
      >;
    }
  >();
  private readonly dialDemand: RemoteDialInterest | undefined;
  private readonly stopDialDemand: (() => void) | undefined;
  private waitingForPermit = false;
  private dialInProgress = false;
  private feedHostAbsent = false;
  /** Where this session's dial outcomes and liveness go, or `null`. */
  private readonly evidence: BoundSessionEvidence | null;
  private readonly clientManifests: SessionManifests;
  /**
   * Per-method verdicts of {@link streamMethodCapability}, keyed on the host
   * manifest object they were derived from. Everything else the verdict
   * reads (`options.streamRegistry`, `clientManifests`) is fixed for the
   * session's life, so the manifest object is the whole input. It is also
   * the same clock the method-support listeners run on: `handleOpenAck`
   * installs a new manifest and notifies, `teardownConnection` drops it and
   * notifies - so a cached verdict can only change when a listener is told
   * it changed. No explicit invalidation: a new manifest misses the cache.
   */
  private streamMethodCapabilityCache: {
    readonly hostManifest: SessionManifests;
    readonly byMethod: Map<string, StreamMethodCapability>;
  } | null = null;
  /** `clientManifests.rpc` + `.optionalRpc` merged - the dispatch view. */
  private readonly clientRpcMerged: ConnectionManifest;
  /**
   * Serialized once: every member is a process constant, and this frame is
   * rebuilt on every redial.
   */
  private readonly clientIdentity: ClientHandshakeIdentity;

  private phase: SessionPhase = "idle";
  private connectGeneration = 0;
  private reconnectAttempt = 0;
  /**
   * Armed at the ready boundary, fires after RECONNECT_STABLE_RESET_MS of
   * uninterrupted health and only then clears the ladder. Cancelled on every
   * connection loss so a flapping host never collects partial credit.
   */
  private stableResetTimer: TimerHandle | null = null;
  /**
   * Armed when an attach completes, cleared by connection loss. If it fires,
   * some stream has produced no evidence at all for the whole window - no
   * delivered frame and no in-flight chunk - on a mux that is otherwise
   * carrying traffic. Two very different things look identical from here (a
   * subscription whose subject simply has not changed, and one the host failed
   * to replay), and neither is visible anywhere else, so the line names the
   * methods and leaves the reading to whoever has the host's side of it.
   */
  private restoreStallTimer: TimerHandle | null = null;
  /**
   * Per-stream progress deadlines for in-flight chunk reassembly on the
   * current connection - the replacement for the stall bound that message
   * COMPLETION used to provide implicitly, before an accepted chunk counted as
   * a stream having spoken. Armed/reset by every
   * accepted chunk of a subscription stream's message, retired when that
   * message completes (or the stream/connection ends). Expiry is the verdict
   * "this transfer stopped": the stream is reopened on a fresh id through the
   * per-stream reopen backoff. See {@link REASSEMBLY_PROGRESS_TIMEOUT_MS} for
   * why no other deadline can observe this state. The token makes a retired
   * arm's callback provably inert - a cleared or superseded watchdog must
   * never reopen a stream that completed or re-armed after it.
   */
  private readonly reassemblyWatchdogs = new Map<
    number,
    { readonly timer: TimerHandle; readonly token: number }
  >();
  /** Monotonic identity for reassembly-watchdog arms (see the map doc). */
  private reassemblyWatchdogToken = 0;
  /**
   * Timings for in-flight chunked inbound messages. Reporting only: the
   * watchdog, credit grant, reassembly and reopen paths do not read it.
   */
  private readonly inboundTransfers = new InboundTransferTraces();
  /**
   * Streams whose CURRENT id exists because a reassembly-stall verdict
   * re-keyed them. Membership is the license for the FIRST-evidence deadline
   * on a subscribe send: a stall verdict only ever follows accepted chunks,
   * so these resolvers PROVABLY emit, and a replacement subscribe answered
   * with nothing is the same stall one hop later. An event-only stream (one
   * with no initial server frame) can never enter this set - it reaches the
   * reopen regime only through a retryable FATAL - so it is never churned
   * through zero-evidence CLOSE/resubscribe cycles; the restore-stall
   * diagnostic remains its observer. Membership moves with each stall
   * re-key and ends on any delivered frame, a host verdict on the id, or a
   * caller close - a host that ANSWERS, even negatively, has disproven the
   * silent-stall premise. Deliberately kept across connection drops: a
   * session reconnect mid-loop replays the member through the same send
   * path, and the loop must not reset with it.
   */
  private readonly stallReopenedStreamIds = new Set<number>();
  /**
   * Whether this session has EVER reached its ready boundary.
   *
   * Separates "recovering" from "still trying for the first time", which two
   * behaviours below must not conflate. A session that has never connected has
   * no established health to recover TO: its failures are the ordinary
   * can't-reach-the-host case, its retries feed the host-liveness evidence
   * machinery, and its ladder must stay exactly what it has always been.
   */
  private hasReachedReadyOnce = false;
  /**
   * Phase-transition stamps for the CURRENT connect attempt, emitted as one
   * breakdown line at the ready boundary.
   *
   * A single "reconnected in 3.2s" number is unactionable - it cannot say
   * whether the time went to backoff we imposed on ourselves, a grant mint, a
   * Noise round trip, or resubscribing N streams, and those have completely
   * different fixes. The rc.1 diagnosis cost two logs and a code read for
   * exactly this class of missing breakdown. Reset per attempt, so a retry
   * never reports its predecessor's timings.
   */
  private reattachMarks: ReattachMarks = emptyReattachMarks();
  /**
   * When the CURRENT outage began, or `0` while a session is healthy.
   *
   * Deliberately outside {@link reattachMarks}, which every `beginConnect`
   * resets: an outage that costs three failed dials is ONE outage to the user,
   * and re-stamping it per attempt would report only the last attempt's share
   * of it. Set on the first loss edge, cleared once a reattach has been
   * reported.
   */
  private connectionLostAt = 0;
  private connection: ActiveConnection | null = null;
  /** Null on the normal path: no per-frame diagnostic object or clock read. */
  private traffic: RemoteTrafficAccounting | null = null;

  /**
   * This session instance's namespace for the selection authority's evidence
   * ids (redesign P1.3).
   *
   * `connectGeneration` alone is NOT a usable attemptId: the authority
   * deduplicates attempts by (incarnation, attemptId) with no host in the key,
   * so two sessions for two different hosts would both report generation 1 and
   * the second host's first dial would be silently swallowed as a duplicate.
   * The same applies to session ids, which are unique only WITHIN a reporting
   * incarnation. Prefixing with a per-instance label makes both unique across
   * the window without depending on host ids being delimiter-free.
   */
  private readonly evidenceScope = `remote-${(nextRemoteEvidenceScope += 1)}`;
  /**
   * The session id currently announced to the authority as live, or null.
   * Minted at the ready boundary (the ONLY minting site) and retracted at the
   * teardown funnel, so the reporter can never emit `lost` for an id it never
   * announced - nor leave one announced, which would suppress death evidence
   * for this host forever.
   */
  private announcedSessionId: string | null = null;
  /** Distinguishes a mid-session re-auth verdict from its generation's dial. */
  private reauthEvidenceSeq = 0;

  private readonly subscriptions = new Map<number, LogicalStream>();
  private readonly pendingUnary = new Map<number, PendingUnary>();
  /**
   * Next outbound `seq` per stream. The host gates every unchunked frame on
   * this progression (`SESSION_FRAME_SEQUENCE_MISMATCH` closes the SESSION,
   * not the stream), and frames draw their `seq` lazily at scheduler pull -
   * so a path that ends a stream with a CLOSE must retire the counter
   * through {@link retireOutboundSeq} and hand the CLOSE the retired
   * closure. A bare `delete` before the enqueue sends the CLOSE at seq 0.
   */
  private readonly outboundSeq = new Map<number, { next: number }>();
  private readonly restoredStreamIds = new Set<number>();
  /**
   * Terminal-stream tombstones, insertion-ordered (mirror of the host's R-2 /
   * `r2-host-stream-tombstone` frontier): every path that ends a stream —
   * local close, received FATAL/CLOSE, inbound reassembly failure, outbound
   * encode failure, unary rejection — records the streamId here, and inbound
   * frames for a tombstoned stream are dropped BEFORE `reassembler.accept`.
   * Without this, a relay-delayed genuine `CHUNK_FIRST` for a dead stream
   * would seed a fresh accumulator nothing ever completes or collects.
   * Bounded by `MAX_TERMINAL_STREAM_IDS` (streamIds are monotonic and never
   * reused within a session, so evicting the oldest is safe).
   */
  private readonly terminalStreamIds = new Set<number>();
  private readonly closedListeners = new Set<() => void>();
  private readonly availabilityRecoveredListeners = new Set<() => void>();
  private readonly readinessLostListeners = new Set<() => void>();
  private readonly hostAttachedListeners = new Set<() => void>();
  private readonly methodSupportListeners = new Set<() => void>();
  /**
   * Last readiness this session PUBLISHED, not last readiness it had.
   *
   * The edge detector for {@link subscribeReadinessLost}. Kept as a latch
   * rather than deriving the edge at each call site because readiness is a
   * conjunction of four terms (phase, generation, connection, host attach) and
   * enumerating every mutation that can flip it is precisely the mistake this
   * event exists to correct. Comparing against `isReady()` makes the emitter
   * self-correcting: a transition through a path nobody listed is still
   * reported the next time any site syncs.
   */
  private lastPublishedReadiness = false;
  /**
   * Callers parked inside `sendUnary` waiting for this session to become
   * usable. Settled from exactly three places, which together are every exit
   * a pre-ready session has: `handleOpenAck` (ready), `dropConnection` (this
   * attach attempt is over), and `goTerminalFatal` / `close()` (never
   * coming). A waiter that outlived all three would be a permanently parked
   * query, so every phase transition out of pre-ready must keep settling
   * this set.
   */
  private readonly readyWaiters = new Set<ReadyWaiter>();
  private nextStreamId = 1;
  private readyBoundaryGeneration: number | null = null;
  /**
   * The bearer presented in the current connection's `open` frame, captured
   * at send time so the `UNAUTHORIZED` session-fatal recovery can tell
   * whether the NEXT attach would present a different token (progress) or
   * the very one the host just rejected (no progress).
   */
  private openFrameBearer: string | null = null;
  /**
   * The verdict this session's `open` payload actually carried, or `undefined`
   * when it carried none.
   *
   * The verdict twin of {@link openFrameBearer}. A change landing DURING the
   * handshake - after `open` went out, before `ready` - is dropped by the phase
   * gate on {@link notifyCloudVerdictChanged}, and the payload already sent
   * carries the stale value. For a true -> false transition that leaves the
   * host authorizing a session the client has already demoted, for the life of
   * the session, with every multiplexed stream inheriting it.
   */
  private openFrameCloudAuthorized: boolean | undefined = undefined;
  /** What the last `open` advertised; its `openAck` is read against it. */
  private openFrameCapabilities: readonly string[] = [];
  /**
   * Bounds the rare "valid-but-rejected" loop: authn keeps accepting the
   * bearer (revalidation returns "rotated") yet the host keeps FATAL-ing the
   * session `UNAUTHORIZED` because the token never actually changed (clock
   * skew / config mismatch). Incremented ONLY when a "rotated" revalidation
   * left the next-attach bearer identical to the just-rejected one; a real
   * rotation, a transient "network-error", or reaching `ready` all reset it.
   * At the cap the session goes terminal (mirrors the local stream
   * transport's no-progress bound).
   */
  private noProgressUnauthorizedReconnects = 0;
  /** The door's release of the admitted connection, while one is admitted. */
  private doorAdmission: (() => void) | null = null;
  /**
   * Live subscription to the clock tracker's `skewed → ok` edge while this
   * session is PARKED, or `null` when it is not. Doubles as the parked flag.
   *
   * It is also the only thing that can wake a parked session, and that is
   * load-bearing here in a way it is not in the local transport: parking means
   * no armed backoff, and every other resume path in this file is gated on one
   * (`collapseBackoff` and `pullRedialToNow` both return early on a null
   * `backoffTimer`, and `handleConnectionLost` on a null `connection`). Losing
   * this handle strands the session for the life of the page.
   */
  private clockParkUnsubscribe: (() => void) | null = null;

  private phaseTimer: TimerHandle | null = null;
  private backoffTimer: TimerHandle | null = null;
  /**
   * When the pending `backoffTimer` was armed, and for how long - together, the
   * deadline it will actually fire on. Read by {@link collapseBackoff}, which
   * may only move that deadline EARLIER.
   */
  private backoffArmedAt = 0;
  private backoffDelayMs = 0;
  /**
   * Whether the pending `backoffTimer` has already spent its one wake-driven
   * collapse. Cleared when `scheduleReconnect` arms a fresh timer, so each
   * failure earns exactly one accelerated redial no matter how many wakes
   * arrive during it.
   */
  private backoffCollapsed = false;
  /**
   * A local credential write failure can hurry one fresh relay dial per
   * outage. A replacement timer cancels a pending wake. Only sustained
   * health earns another one, even across a successful claim or fresh open.
   */
  private credentialWake: "available" | "waiting" | "spent" = "available";
  /**
   * Whether the pending `backoffTimer` was armed by the loss of an admitted
   * connection: the one wait a parked read's retryable rejection may still
   * pull forward (see `sendUnaryUntyped`).
   */
  private backoffFollowsAdmittedLoss = false;
  /**
   * The connect generation a {@link forceReconnect} arrived DURING, when that
   * generation's dial was already in flight and could be neither dropped
   * (nothing attached yet) nor hurried (its own phase timers bound it). The
   * intent is scoped to exactly that generation: if generation G fails into
   * the loss funnel, the funnel arms its normal backoff (accounting and
   * evidence preserved) and then spends this intent by pulling that one wait
   * to zero; if G reaches ready, the force is satisfied and the intent is
   * consumed unspent. A newer generation never inherits it - `beginConnect`
   * clears any stale value when it allocates - and terminal close clears it,
   * so callback ordering around an iOS unfreeze (resume task vs overdue
   * phase timer) cannot strand the session on its old rung either way.
   */
  private pendingForceGeneration: number | null = null;
  /**
   * A redial due now that the loss being handled will arm, set only while
   * {@link loseLegRedialingNow} runs: the scheduler pulls the wait it armed to
   * zero before it says whether the streams wait.
   */
  private immediateRedial: ImmediateRedial | null = null;
  /** The detail of the withheld attach last logged; `null` once a grant is issued. */
  private withheldDetail: string | null = null;
  /**
   * How the last leg that CARRIED the session ended; sent as `prev`. Written
   * only through {@link recordReplacedLeg}, which is where the rule lives.
   */
  private replacedLeg: RelayLegEnd | null = null;
  /** A fresh relay leg waiting on a rebuild's Noise channel, or `null`. */
  private adoptingLeg: AdoptingLeg | null = null;
  /** Numbers the resumed edges of one generation; see `takeResumedEdge`. */
  private resumedEdges = 0;
  private maskTimer: TimerHandle | null = null;
  private holdTimer: TimerHandle | null = null;
  private openingBudgetTimer: TimerHandle | null = null;
  private resumeAckTimer: TimerHandle | null = null;
  private reauthTimer: TimerHandle | null = null;
  private standingTimer: TimerHandle | null = null;
  /** Re-reports the no-host refusal while parked before ready; see `reportParkedRefusal`. */
  private parkTimer: TimerHandle | null = null;
  /** Refusals reported for the current connection's park; numbers the attempt ids. */
  private parkedRefusals = 0;
  /**
   * The park id the current connection's `host-absent` reports named, until
   * that park is ended (see `endPark`); `null` when it reported
   * none.
   */
  private reportedParkId: string | null = null;
  /**
   * Pending per-stream re-opens after a RETRYABLE per-stream fatal, keyed by
   * stream id, with the escalating attempt count that paces them. Separate
   * from `backoffTimer` (which re-dials the whole socket): one resolver
   * failing its init says nothing about the session, and dropping every other
   * stream to recover it would be the shared-fate outcome this avoids.
   *
   * `streamReopenAttempts` outlives its timer deliberately - it is cleared
   * when the stream ends or delivers a frame, so a stream that flaps every few
   * minutes does not inherit the backoff rung of an hour-old episode.
   */
  private readonly streamReopenTimers = new Map<number, TimerHandle>();
  private readonly streamReopenAttempts = new Map<number, number>();
  /**
   * Consecutive retryable fatals on a stream that said the pool's memory was
   * full (`taskUnavailable: "capacity"`), keyed and re-keyed like
   * `streamReopenAttempts`. Unlike that count, a delivered frame does NOT
   * end a streak: a full replica answers the re-open's snapshot and then ends
   * the task again, and a reset on that snapshot re-opened the whole task at
   * the first rung every time. A stream that stayed subscribed for
   * `RECONNECT_STABLE_RESET_MS` has recovered, so its next capacity end starts
   * a new streak. Any other retryable fatal, and the stream's end, clear it.
   * A re-open waits on whichever of the two has climbed further.
   */
  private readonly streamCapacityStreaks = new Map<number, CapacityStreak>();
  /**
   * The silence probe in flight, or `null`. Single-flight by construction: a
   * candidate raised while this is non-null is dropped, so at most one verdict
   * timer per generation is ever armed and there is no double-drop path.
   *
   * `sentFrames` is `connection.inChannelFrames` at SEND time and is the whole
   * verdict input - see the counter's own doc for why it is not a timestamp.
   * `generation` pins the connection the probe was sent on, so a settle
   * arriving after another cause tore that generation down reads nothing.
   */
  private silenceProbe: {
    readonly generation: number;
    readonly sentFrames: number;
    readonly verdictTimer: TimerHandle;
  } | null = null;
  /**
   * First-evidence deadlines for subscriptions opened on the current
   * connection, keyed by stream id.
   *
   * The gap this closes: a subscribe that is never answered AT ALL has no
   * bound today. The reassembly watchdog is armed only after a first chunk, so
   * a tile whose `chat.subscribe` reaches a host that acks the session and
   * then says nothing sits on "Still opening" until some unrelated unary
   * happens to time out. These timers VALIDATE AT FIRE TIME (still subscribed,
   * not restored) rather than relying on an exhaustive set of eager clears, so
   * a stream re-keyed, closed or restored under that id since arming is a
   * no-op. They raise a candidate; they never reopen a stream, because a
   * subscribe with no first frame is not per-stream evidence.
   *
   * The bound is "this subscribe is unanswered AND the whole session has been
   * silent for `SESSION_SILENCE_TIMEOUT_MS`", so a timer that fires into a
   * session which spoke to SOMEONE ELSE inside its window RE-ARMS for the
   * remainder instead of retiring - see {@link armFirstFrameDeadline}. The
   * entry is re-`set` under the same `streamId` on each re-arm, so the eager
   * clear on this stream's own first frame still finds it.
   */
  private readonly firstFrameDeadlines = new Map<number, TimerHandle>();
  /**
   * Per-stream silence deadlines armed by answer-owed outbound `STREAM_FRAME`
   * edits; cleared on any inbound frame for that stream or connection teardown.
   */
  private readonly outboundFrameDeadlines = new Map<number, TimerHandle>();
  private readonly withdrawableReplies = new Map<
    number,
    { stop: AbortController; remaining: number }
  >();

  /**
   * Throttled connect-loop failure logging (see `dial-failure-log.ts`). The
   * loop otherwise fails in TOTAL silence — a relay hostname that does not
   * resolve in DNS produced months of "Remote session is not ready" with not
   * one diagnostic line anywhere on the client.
   */
  private readonly dialFailures: DialFailureLog;

  /** See {@link IRemoteSession.terminalFatal}. Set once, by `goTerminalFatal`. */
  private terminalFatalDetails: FatalErrorDetails | null = null;

  constructor(
    options:
      | RemoteSessionOptions<RpcRegistry, StreamRegistry>
      | PoolSessionOptions<RpcRegistry, StreamRegistry>
      | LocalSessionOptions<RpcRegistry, StreamRegistry>,
  ) {
    // An unusable `K` means the host is not dialled: refused here, with the
    // decoder's own check, before any grant is minted and with nothing to
    // retry. The session keeps the copy it checked.
    const hostStaticPqPublicKey =
      "poolUrl" in options ||
      "localUrl" in options ||
      options.hostStaticPqPublicKey === null ||
      options.hostStaticPqPublicKey === undefined
        ? null
        : Uint8Array.from(options.hostStaticPqPublicKey);
    if (hostStaticPqPublicKey !== null) {
      assertXWingPublicKey(hostStaticPqPublicKey);
    }
    this.options = options;
    this.permit = "attachBaseUrl" in options ? options.permit : undefined;
    this.dialDemand =
      "poolUrl" in options || "localUrl" in options
        ? undefined
        : options.dialDemand;
    this.stopDialDemand = this.dialDemand?.subscribe(() =>
      this.onDialDemandChanged(),
    );
    this.dial =
      "localUrl" in options
        ? { kind: "local", localUrl: options.localUrl, auth: options.auth }
        : "poolUrl" in options
          ? { kind: "pool", poolUrl: options.poolUrl, auth: options.auth }
          : {
              kind: "relay",
              attachBaseUrl: options.attachBaseUrl,
              hostStaticPublicKey: options.hostStaticPublicKey,
              hostStaticPqPublicKey,
              grantProvider: options.grantProvider,
              identityAdmitted: options.identityAdmitted ?? (() => true),
              auth: options.auth,
            };
    this.evidence =
      "localUrl" in options
        ? bindSessionEvidence(options.evidence, "local-ws")
        : "poolUrl" in options
          ? bindSessionEvidence(options.evidence, "pool-direct")
          : bindSessionEvidence(options.evidence, "remote-relay");
    // The same floor/optional split the local `WsRpcClient` advertises, from
    // the same released-floor list - the remote handshake's compatibility
    // check runs over the floor ONLY, so a peer that lacks an optional
    // method degrades instead of fataling the session.
    const rpcSplit = splitConnectionManifest(
      options.rpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      // Unary methods have no client-side implementation to be missing: the
      // client sends a request and reads a response, so every installed major
      // is serveable. Only the STREAM half needs narrowing.
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    this.clientManifests = {
      rpc: rpcSplit.manifest,
      optionalRpc: rpcSplit.optionalManifest,
      stream: buildStreamManifest(
        options.streamRegistry,
        options.servedStreamMajors,
      ),
    };
    this.clientRpcMerged = mergeConnectionManifests(
      rpcSplit.manifest,
      rpcSplit.optionalManifest,
    );
    this.clientIdentity = toClientHandshakeIdentity(options.clientIdentity);
    const sessionInstance = mintDialSessionInstance();
    this.dialFailures = new DialFailureLog({
      label:
        this.dial.kind === "pool"
          ? `pool session (${options.hostId})`
          : `remote session (host ${options.hostId})`,
      now: () => Date.now(),
      repeatIntervalMs: DIAL_FAILURE_RESTATE_MS,
      // Console on purpose: this is shared OSS transport code with no logger
      // seam (parity with `WsStreamClient`), and the desktop shell forwards
      // renderer console output into `traycer-desktop.log`.
      warn: (message) => console.warn(message),
      info: (message) => console.info(message),
      attribution: () => ({
        initiator: this.options.dialInitiator?.() ?? "unspecified",
        directoryVerdict: this.options.directoryVerdict?.() ?? "unknown",
        sessionInstance,
      }),
    });
  }

  // ---- Public surface (consumed by the messenger + stream client) -------- //

  /** Opt in before the first dial so handshake and control totals reconcile. */
  enableTrafficAccounting(): boolean {
    if (this.phase !== "idle") return false;
    this.traffic = new RemoteTrafficAccounting();
    return true;
  }

  readTrafficSnapshot(): RemoteTrafficSnapshot | null {
    return this.traffic?.snapshot() ?? null;
  }

  /** A debug reader bound only to accounting, never to this session's auth. */
  protected trafficSnapshotReader(): (() => RemoteTrafficSnapshot) | null {
    const accounting = this.traffic;
    return accounting === null ? null : accounting.snapshot.bind(accounting);
  }

  private finishDial(): void {
    this.dialInProgress = false;
    this.waitingForPermit = false;
    this.releaseDialDemand();
  }

  private releaseDialDemand(): void {
    try {
      this.dialDemand?.release?.();
    } catch {
      // A failed permit release must not leave a suspended connection alive.
    }
  }

  private onDialDemandChanged(): void {
    const demand = this.dialDemand;
    if (this.isClosed() || !demand) return;
    let priority = demand.read();
    if (priority === "interactive") {
      // The ordinary view has taken ownership. A queued socket moves in
      // place, so a chat joining the feed does not mint a second grant.
      this.connection?.socket.setQueuedPriority(priority);
      this.releaseDialDemand();
    } else if (this.dialInProgress) {
      if (this.isParkedBeforeReady()) {
        this.suspendAbsentFeed();
        return;
      }
      // The last ordinary user can leave before the socket has started,
      // or while a grant or handshake is outstanding.
      if (priority === "waiting") {
        demand.request?.();
        priority = demand.read();
      }
      if (priority === "waiting") {
        this.dialInProgress = false;
        ++this.connectGeneration;
        this.dropConnection("background dial withdrawn", null, false, null);
        this.retryWithheldAttach("waiting for background admission");
        return;
      }
      this.connection?.socket.setQueuedPriority(priority);
    } else if (
      this.backoffTimer !== null ||
      this.clockParkUnsubscribe !== null ||
      this.feedHostAbsent ||
      (this.phase === "ready" && this.connection?.relinking === false)
    ) {
      // A new feed can adopt an existing leg while it waits for its host.
      // Only a relink needs admission for a new socket in the ready phase.
      this.releaseDialDemand();
    }
    if (priority === "waiting") return;
    if (
      this.waitingForPermit ||
      (this.feedHostAbsent && priority === "interactive")
    ) {
      // A cache acquisition can still be in progress. Recheck on delivery
      // so only the first notification for this wait can start a dial.
      queueMicrotask(() => {
        if (
          this.waitingForPermit ||
          (this.feedHostAbsent && demand.read() === "interactive")
        ) {
          this.beginConnectGuarded();
        }
      });
    }
  }

  // The relay has positively reported no host. A background feed must
  // neither keep a parked leg reporting repeated absences after yielding
  // its slot nor replace that park with a periodic grant loop. A wake,
  // changed host row or ordinary caller can try again.
  private suspendAbsentFeed(): void {
    this.dialInProgress = false;
    this.feedHostAbsent = true;
    this.dropConnection("background host absent", null, false, null);
    this.finishDial();
    this.notifyBackoffEntered();
  }

  /** Kicks off the first connect if the session is idle. Idempotent. */
  start(): void {
    if (this.phase === "idle") {
      this.beginConnectGuarded();
    }
  }

  /**
   * Dequeues the current leg's socket if it is still waiting for a dial slot,
   * and does nothing else: no state moves and no listener runs, so an owner
   * retiring a batch can dequeue all of it before any of it reacts. The
   * dequeued leg has not started, so {@link withdrawUndialedLeg} then settles
   * it.
   */
  dequeueUndialedLeg(): void {
    if (this.phase === "closed") {
      return;
    }
    this.connection?.socket.cancelQueuedDial();
  }

  /**
   * Withdraws the current leg if its socket is still queued for a dial slot:
   * the socket is dequeued unbuilt, so its grant never leaves, and the attach
   * is withheld with no outcome. A leg already dialing is left to the gate
   * before its `open`; nothing an admitted session carries is touched.
   */
  withdrawUndialedLeg(): void {
    const connection = this.connection;
    if (
      connection === null ||
      this.phase === "closed" ||
      !connection.socket.cancelQueuedDial()
    ) {
      return;
    }
    const { generation } = connection;
    if (connection.relinking) {
      connection.activeClaimDial = null;
      this.clearPhaseTimer();
      this.leaveLeg(connection);
      this.onGrantNotIssued(generation, IDENTITY_WITHHELD);
      return;
    }
    this.withholdUnadmittedLeg();
  }

  /**
   * Ends the current leg, queued or started, if its connection has not been
   * admitted: a leg left on the retired route would otherwise go on, parked
   * there, reporting the host absent. Withheld, with no outcome; an admitted
   * session, relinking or not, keeps its own release. An owner withdrawing a
   * batch calls {@link withdrawUndialedLeg} on all of it first, so that the
   * slot a started leg frees here goes to no leg of the batch.
   */
  withdrawUnadmittedLeg(): void {
    if (this.phase === "closed") {
      return;
    }
    // A relink rebuilding on a new sid is a session not yet admitted, with no
    // connection while its channel is built: the teardown ends its leg.
    if (this.adoptingLeg !== null) {
      this.withholdUnadmittedLeg();
      return;
    }
    const connection = this.connection;
    if (connection === null || connection.admitted) {
      return;
    }
    // Queued legs were withdrawn separately. The owner is retiring a
    // started dial with a fixed first-rung wait, without advancing it.
    const opening = this.withholdUnadmittedLeg();
    this.emitLocalExit(opening, "withdrawn", 1);
  }

  /**
   * Ends a fresh leg that has not been admitted, because its owner retired
   * the identity it was dialed for: nothing it carries reached the host's
   * session, so this is the withheld attach, with no outcome.
   */
  private withholdUnadmittedLeg(): number | null {
    this.dropConnection(
      `withheld an attach: ${IDENTITY_WITHHELD.detail}`,
      null,
      false,
      null,
    );
    // A close during drop has already reported. A close in the backoff
    // listener sees a retired dial, so return its pre-arm ordinal.
    const opening = this.localOpening();
    this.retryWithheldAttach(IDENTITY_WITHHELD.detail);
    return opening;
  }

  isClosed(): boolean {
    return this.phase === "closed";
  }

  /** See {@link IRemoteSession.terminalFatal}. */
  terminalFatal(): FatalErrorDetails | null {
    return this.terminalFatalDetails;
  }

  /** See {@link IRemoteSession.noiseSuite}. */
  noiseSuite(): NoiseSuite | null {
    return this.connection === null
      ? null
      : this.connection.channel.noiseSuite();
  }

  /**
   * True once the Noise handshake + in-channel `open`/`openAck` have both
   * completed and the mux is actively carrying traffic — the live, firsthand
   * evidence the "a client holding an open E2E session renders Online
   * regardless of the lease" status-honesty rule (Architecture §7, R4-B5)
   * reads. `false` while idle/connecting/handshaking/reconnecting, so a
   * session that is merely attempting to attach is never mistaken for proof
   * of liveness.
   *
   * `hostAttached` is part of that evidence: after a relay `host_detached`
   * the session keeps its socket and `phase === "ready"` while it waits for
   * the host to come back, but the mux is carrying nothing — the scheduler is
   * paused and every stream is reconnecting. Answering "ready" there is the
   * standing lie R4-B5 exists to kill (Settings would render Online, off this
   * session, for a host that is OFF — for up to the 15-min standing bound).
   *
   * The boundary this reads is the host's own `openAck` for the current
   * generation, not a poll of the subscriptions — see
   * {@link maybeReachReadyBoundary}. This verdict is connection/host liveness
   * for session-level surfaces; a consumer that needs a specific stream's DATA
   * reads that stream's own status, which stays `reconnecting` until its
   * completed frame lands. Those two answers differ on purpose, and a surface
   * that states "the connection is interrupted" must read this one.
   *
   * `masked` is the one exception, and it is bounded: for `RESUME_MASK_MS` from
   * a detach on a session that can resume, the host is expected back and this
   * keeps answering true, so a heal inside the mask is not an outage. A host
   * that stays away reaches the down edge when the mask ends.
   */
  isReady(): boolean {
    return (
      this.phase === "ready" &&
      this.readyBoundaryGeneration === this.connectGeneration &&
      this.connection !== null &&
      (this.connection.hostAttached || this.connection.masked)
    );
  }

  /** See {@link IRemoteSession.isHostAttached}. */
  isHostAttached(): boolean {
    return this.isReady() && this.connection?.hostAttached === true;
  }

  getReadyPoolStreamHandshake(): ReadonlyMap<string, SchemaVersion> | null {
    return this.isReady()
      ? (this.connection?.poolStreamHandshake ?? null)
      : null;
  }

  /** See {@link IRemoteSession.isSilentFor}. */
  isSilentFor(ms: number): boolean {
    const connection = this.connection;
    if (
      connection === null ||
      !this.isReady() ||
      this.awaitingHostBack(connection)
    ) {
      // Not ready is not silent. A detached host, a dial in flight and a
      // closed session are all states with their own recovery; reporting them
      // as silence would let a Retry force a redial at exactly the moments a
      // redial is wrong. A mask or a resume exchange is the same case: no
      // frames are expected, so their absence says nothing.
      return false;
    }
    return Date.now() - connection.lastInChannelInboundAt >= ms;
  }

  getMethodSupport<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): StreamMethodSupport {
    return this.streamMethodCapability(method).support;
  }

  getMethodSchemaVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): SchemaVersion | null {
    return this.streamMethodCapability(method).schemaVersion;
  }

  /** See {@link IRemoteSession.getMethodUpgradeGuidance}. */
  getMethodUpgradeGuidance<Method extends keyof StreamRegistry & string>(
    method: Method,
  ): IncompatibilityUpgradeGuidance | null {
    const terminal = this.terminalFatalDetails;
    if (terminal?.code === "INCOMPATIBLE") return terminal.upgradeGuidance;
    return this.streamMethodCapability(method).upgradeGuidance;
  }

  subscribeMethodSupport(listener: () => void): () => void {
    // The closed guard the other three subscribers carry, for the same reason:
    // `emitClosed` retires the set, so an attacher arriving after that would
    // be added to a set nothing ever clears or notifies again.
    if (this.phase === "closed") {
      return () => undefined;
    }
    this.methodSupportListeners.add(listener);
    return () => {
      this.methodSupportListeners.delete(listener);
    };
  }

  /**
   * Streams with a partially-accumulated inbound chunk sequence on the
   * current connection. Mirror of the host session's accessor: the terminal
   * tombstone regressions pin that a dead stream's delayed chunks can't
   * park an accumulator here forever.
   */
  get pendingReassemblyCount(): number {
    return this.connection?.reassembler.pendingStreamCount ?? 0;
  }

  /**
   * Issues a single unary RPC over the session (single-flight, no post-send
   * auto-retry — local parity).
   *
   * **A session that is still on its way to ready is AWAITED, not rejected.**
   * That is the contract change `createRetryingMessenger` and every
   * pre-send-rejection reader (the Providers panel's recovery reasoning, the
   * compat probe's failure classification) must be read against. Rejecting
   * pre-send looked safe - the class carried the no-dispatch guarantee, so the
   * caller could retry - but the caller's retry budget is a handful of
   * attempts over a few seconds, while a FULL attach is bounded by its phases
   * individually (dial 10s, attach-ack 10s, Noise 15s per round trip, openAck
   * 15s — see `remote/config.ts`) and legitimately exceeds 50s on a slow link.
   * So every consumer that raced a fresh session's first dial - which is every
   * consumer, since the session is built on demand BY those consumers -
   * exhausted its retries against "Remote session is not ready" and then had
   * no automatic signal left. A remote host switch landed on a full-screen
   * "Traycer Host is not responding" for a host that was seconds from ready.
   *
   * The wait is bounded by the session's OWN phase machine, deliberately
   * without a second fixed cap: a disconnected ~20s ceiling would re-introduce
   * exactly the mid-dial strand it was meant to prevent. It ends when the
   * session reaches ready (send), when the attempt it is riding fails (reject
   * `RetryableTransportError` — still provably pre-send, so the caller's
   * retry license is intact and its budget now buys a whole fresh attach), or
   * when the session goes terminal (reject `HostTransportFailureError`).
   *
   * A CLOSED session is not-ready too, but it is never going to become ready:
   * `close()` is terminal (a rejected credential, an incompatible
   * handshake, or the reconnect cap), and `start()` above only
   * re-dials from `idle`. Waiting on one would park forever, and calling it
   * "retryable" would make `createRetryingMessenger` burn its whole budget on
   * a session that cannot answer. So a terminal session rejects immediately
   * with the non-retryable `HostTransportFailureError`, exactly as
   * `HostRequestAbortedError` does for a disposed request authority: still a
   * transport fault, no longer a promise that waiting will help.
   *
   * Any failure AFTER the request frame is enqueued still surfaces as a plain
   * `HostRpcError` — the host may already have begun applying it.
   *
   * The RESPONSE TIMEOUT is the one carve-out, and it is not an exception to
   * that reasoning but an expression of it: the request provably reached the
   * wire and we merely stopped waiting, which is exactly what
   * `HostTransportFailureError` means. It stays non-retryable (only
   * `RetryableTransportError` asks for another attempt), so "may already have
   * been applied" still holds — the class says dispatched-but-unheard, not
   * safe-to-resend. `WsRpcClient` has always drawn the line here
   * (`transientFailure` picks the transport failure once `requestSent`), so
   * this is the two transports agreeing rather than a new semantic. A caller
   * that can recover from an unheard read — `host.getRateLimitUsage` collects
   * the host's gauge cache shortly after — can only do so if it can TELL, and
   * a plain `HostRpcError` reads as a delivered answer.
   */
  sendUnary<Method extends keyof RpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<RpcRegistry, Method>,
    idempotencyKey: string | null,
    abortSignal: AbortSignal | null,
    callerAgentId: string | null,
    responseTimeoutMs: number | undefined,
    replayMustBeKeyed: boolean,
    versionSelection: UnaryRequestVersionSelection,
  ): Promise<ResponseOfMethod<RpcRegistry, Method>> {
    // A typed shell over the untyped path below. The registry's key type never
    // reaches the dispatch - the body indexes its manifests by string - so
    // splitting the two is what lets a caller INSIDE this session (the silence
    // probe) name a method the registry type does not.
    return this.sendUnaryUntyped(
      method,
      params,
      idempotencyKey,
      abortSignal,
      callerAgentId,
      responseTimeoutMs,
      replayMustBeKeyed,
      versionSelection,
    ) as Promise<ResponseOfMethod<RpcRegistry, Method>>;
  }

  /**
   * {@link sendUnary}'s whole body, over `method: string` / `params: unknown`.
   * Everything the doc above says applies here; the public method adds only
   * the registry typing.
   */
  private async sendUnaryUntyped(
    method: string,
    params: unknown,
    idempotencyKey: string | null,
    abortSignal: AbortSignal | null,
    callerAgentId: string | null,
    responseTimeoutMs: number | undefined,
    replayMustBeKeyed: boolean,
    versionSelection: UnaryRequestVersionSelection,
  ): Promise<unknown> {
    const selectedCaller =
      versionSelection !== null && "callerVersion" in versionSelection;
    const requiredHostMethodVersion = selectedCaller
      ? versionSelection.requiredHostMethodVersion
      : versionSelection;
    const requestId = this.options.requestId();
    if (abortSignal !== null && abortSignal.aborted) {
      throw abortedRequestError(requestId, method);
    }
    this.start();
    if (this.phase !== "ready" || this.connection === null) {
      // Throws on a terminal session, a failed attach, or the caller's
      // authority being aborted while parked; returns once this session is
      // ready to carry the frame.
      try {
        if (this.isParkedBeforeReady()) {
          // The relay has already said there is no host, and nothing bounds
          // a wait from here (the phase timer is cleared; see
          // `onHostDetached`). This is the same retryable pre-send failure a
          // waiter parked before the detach was settled with, delivered at
          // once instead of at `host_attached`.
          throw this.hostDetachedRejection(requestId, method);
        }
        await this.awaitReadyBoundary(requestId, method, abortSignal);
      } catch (cause) {
        // A read released by the loss of a connection the door had admitted
        // (a stream's reopen failing inside the open that admitted it) is
        // still waiting on this session, so the wait that loss armed may be
        // pulled forward. A read released by an attempt that was never
        // admitted (a failed grant, a dial, a retryable fatal before
        // openAck) never does: that wait is the failure's own backoff, and
        // pulling it forward lets a read that keeps asking redial a host
        // about once a second for as long as it refuses. Only news from
        // outside the session (online, resume, a Retry, an endpoint change)
        // shortens it. Aborts and terminal closures are not
        // `RetryableTransportError`.
        // A cancelled read wakes nothing, even when the loss settled it first.
        if (
          cause instanceof RetryableTransportError &&
          this.backoffFollowsAdmittedLoss &&
          (abortSignal === null || !abortSignal.aborted)
        ) {
          this.wake("pre-send-failure", null);
        }
        throw cause;
      }
      // LOAD-BEARING, not belt-and-braces. The abort listener above cannot
      // cover every ordering: an abort queued as a MICROTASK before
      // `settleReadyWaiters` resolves this waiter runs before the
      // continuation here, so the waiter is already settled "ready" by the
      // time the signal flips and the listener has been disposed. Nothing
      // else stands between that cancelled read and the wire - the enqueue is
      // a few statements down.
      if (abortSignal !== null && abortSignal.aborted) {
        throw abortedRequestError(requestId, method);
      }
    }
    const connection = this.connection;
    if (this.phase !== "ready" || connection === null) {
      // The wait resolved on a ready boundary that has already been lost
      // again (a drop landing in the same tick). Nothing was sent, so this
      // keeps the pre-send retry license rather than pretending to be a
      // host-originated failure.
      throw this.notReadyRejection(requestId, method);
    }
    if (!connection.hostAttached && !connection.masked) {
      // Relay said `host_detached`: the scheduler is paused and nothing will
      // drain it in time to be worth waiting for. Enqueueing here would park
      // the frame until the 30s unary timeout kills it as a NON-retryable
      // `HostRpcError`. Pre-send and provably undeliverable ⇒ retryable, same
      // as any other not-ready-yet state. A mask queues instead: the host is
      // expected back, and the call stays unsealed if it is not.
      return Promise.reject(this.hostDetachedRejection(requestId, method));
    }
    const hostManifest = connection.hostManifest;
    if (hostManifest === null) {
      return Promise.reject(
        markRequestNotSent(
          new RetryableTransportError({
            code: "RPC_ERROR",
            message: "Remote session manifest is not negotiated",
            requestId,
            method,
            fatalDetails: null,
            // Pre-send, same as the detached case above.
            replaySafetyFromKey: false,
          }),
        ),
      );
    }

    // The caller's version floor, answered by the connection about to carry
    // the frame rather than by an earlier read. Checked before the
    // availability degrade below, because an unmet floor is a refusal and the
    // degrade is a dispatch.
    if (
      requiredHostMethodVersion !== null &&
      !negotiatedVersionMeetsRequirement(
        connection.hostRpcMerged?.[requiredHostMethodVersion.method],
        requiredHostMethodVersion,
      )
    ) {
      return Promise.reject(
        new HostMethodVersionUnsatisfiedError({
          requirement: requiredHostMethodVersion,
          negotiated:
            connection.hostRpcMerged?.[requiredHostMethodVersion.method],
          requestId,
          method,
          hostId: this.options.hostId,
        }),
      );
    }

    const clientCanonical = selectedCaller
      ? versionSelection.callerVersion
      : this.clientRpcMerged[method];
    const hostCanonical = selectUnaryPeerVersion(
      connection.hostRpcMerged?.[method],
      selectedCaller ? versionSelection : undefined,
      method,
      requestId,
    );
    if (hostCanonical instanceof HostRpcError)
      return Promise.reject(hostCanonical);
    const methodRegistry = indexMethodRegistry(
      this.options.rpcRegistry,
      method,
    );
    if (clientCanonical === undefined || hostCanonical === undefined) {
      // Now that optional methods no longer fatal the handshake, "this host
      // doesn't have that method" is a NORMAL runtime outcome here, and it
      // must honor the registry's declared degrade exactly as `WsRpcClient`
      // does - callers key off the resulting `E_HOST_UNSUPPORTED` (e.g. the
      // run-settings write queue suppresses only that code to fall back to
      // legacy persist-on-next-send). A generic `RPC_ERROR` would surface as
      // a real failure instead.
      return this.executeUnavailableMethodDegrade(
        connection,
        method,
        methodRegistry,
        clientCanonical,
        connection.hostRpcMerged ?? {},
        params,
        requestId,
        callerAgentId,
        responseTimeoutMs,
        idempotencyKey,
        replayMustBeKeyed,
        abortSignal,
      );
    }

    const response = await this.dispatchNegotiatedUnary(
      connection,
      method,
      methodRegistry,
      clientCanonical,
      hostCanonical,
      params,
      requestId,
      callerAgentId,
      responseTimeoutMs,
      idempotencyKey,
      replayMustBeKeyed,
      abortSignal,
    );
    noteHostUpdateIdleCapability(
      method,
      response,
      this.connection === connection &&
        connection.hostUpdateIdleActivationSupported,
    );
    return response;
  }

  /**
   * Parks until this session can carry a frame, or until it provably cannot.
   *
   * Resolves at the ready boundary; rejects `RetryableTransportError` when the
   * attach attempt this call is riding fails (pre-send, so the caller may
   * retry into a fresh attempt) and `HostTransportFailureError` when the
   * session goes terminal. There is deliberately NO timer here - the phases
   * are individually bounded and a failed phase lands in `dropConnection`,
   * which settles this waiter; adding a second, shorter ceiling on top would
   * re-create the mid-dial strand this exists to remove.
   */
  private awaitReadyBoundary(
    requestId: string,
    method: string,
    abortSignal: AbortSignal | null,
  ): Promise<void> {
    if (this.isClosed()) {
      return Promise.reject(this.notReadyRejection(requestId, method));
    }
    // A parked waiter carries NO timer of its own, so it is settled only by a
    // later transition reaching `settleReadyWaiters` - `handleOpenAck`,
    // `dropConnection`, `goTerminalFatal` or `close`. `sendUnary` calls
    // `start()` before parking, so an attempt always owns the loop.
    //
    // The one path worth naming: `handleUnauthorizedSessionFatal` calls
    // `dropConnection` and then `revalidateThenReconnect`, which can return
    // without calling `scheduleReconnect` when `phase !== "reconnecting"` or
    // `connection !== null`. Both conditions mean another attempt already owns
    // the loop, so a waiter created in that window is still settled by that
    // attempt - safety that lives in a guard in a different method, exactly
    // like the incidental case documented on `beginConnectGuarded`. An edit
    // that relaxes either condition has to re-check this.
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        requestId,
        method,
        resolve,
        reject,
        dispose: (): void => {
          if (abortSignal === null) return;
          abortSignal.removeEventListener("abort", onAbort);
        },
      };
      // Named rather than inline so `dispose` can remove exactly this
      // listener. A waiter that settles normally must not leave a listener on
      // a signal that can outlive it (a request context's signal lives as
      // long as the sign-in session), which is a leak per parked call.
      const onAbort = (): void => {
        if (!this.readyWaiters.delete(waiter)) return;
        waiter.dispose();
        reject(abortedRequestError(requestId, method));
      };
      if (abortSignal !== null) {
        abortSignal.addEventListener("abort", onAbort);
      }
      this.readyWaiters.add(waiter);
    });
  }

  /**
   * Settles every parked `sendUnary` caller.
   *
   * The failure path re-derives its class per waiter at settle time, so one
   * call site covers both endings correctly: a drop leaves the session able to
   * reach ready again (`RetryableTransportError`), while a terminal fatal or
   * `close()` has already set `phase = "closed"` and therefore yields the
   * non-retryable `HostTransportFailureError` carrying the verdict.
   */
  private settleReadyWaiters(
    ready: boolean,
    updateRefusedWaiters: ReadonlySet<ReadyWaiter> | null,
  ): void {
    this.drainReadyWaiters((waiter) => {
      if (ready) {
        waiter.resolve();
        return;
      }
      const error = this.notReadyRejection(waiter.requestId, waiter.method);
      if (updateRefusedWaiters?.has(waiter) === true)
        markUpdateRestartRefusedBeforeEntry(error);
      waiter.reject(error);
    });
  }

  /**
   * The pre-ready park's ending for parked callers (`onHostDetached`): the
   * same retryable, pre-send failure a call made against a detached host gets
   * at dispatch, so the surface showing it can say the host is away rather
   * than that the session is not ready yet.
   */
  private failReadyWaitersHostDetached(): void {
    this.drainReadyWaiters((waiter) => {
      waiter.reject(
        this.hostDetachedRejection(waiter.requestId, waiter.method),
      );
    });
  }

  private drainReadyWaiters(settle: (waiter: ReadyWaiter) => void): void {
    if (this.readyWaiters.size === 0) {
      return;
    }
    const waiters = Array.from(this.readyWaiters);
    this.readyWaiters.clear();
    for (const waiter of waiters) {
      waiter.dispose();
      settle(waiter);
    }
  }

  /**
   * Relay said `host_detached`: the scheduler is paused and nothing will drain
   * it (host re-attach forces a full re-dial — see `onHostAttached`). Pre-send
   * and provably undeliverable ⇒ retryable, the same license as any other
   * not-ready state, with the reason named.
   */
  private hostDetachedRejection(
    requestId: string,
    method: string,
  ): RetryableTransportError {
    return unsentUnaryFailure(
      requestId,
      method,
      "Remote host is detached from the relay",
    );
  }

  /**
   * The pre-send failure for a session that is not carrying frames. Retryable
   * while the session can still reach ready; a terminal one carries its
   * verdict so the surface showing the failure can say WHY (incompatible
   * protocol vs revoked credential), not just "closed".
   */
  private notReadyRejection(
    requestId: string,
    method: string,
  ): HostTransportFailureError {
    const fatalDetails = this.isClosed() ? this.terminalFatalDetails : null;
    const notReady = {
      code: remoteTerminalRpcErrorCode(fatalDetails?.code),
      message: this.isClosed()
        ? "Remote session is closed"
        : "Remote session is not ready",
      requestId,
      method,
      fatalDetails,
    };
    return markRequestNotSent(
      this.isClosed()
        ? new HostTransportFailureError(notReady)
        : new RetryableTransportError({
            ...notReady,
            // "Not ready" is decided before anything is enqueued, so this
            // retryability is the no-dispatch guarantee, not a key.
            replaySafetyFromKey: false,
          }),
    );
  }

  /**
   * Sends an ALREADY-negotiated method at EXPLICIT versions.
   *
   * The versions are parameters rather than re-derived from the manifests
   * because a degrade fallback targets the version its declaration names
   * (`degrade.to`), which is not necessarily the target method's canonical
   * version - re-deriving would validate the already-adapted request, and
   * transform the response, against the wrong contract.
   */
  private dispatchNegotiatedUnary(
    connection: ActiveConnection,
    method: string,
    methodRegistry: MethodVersionRegistry,
    clientCanonical: SchemaVersion,
    hostCanonical: SchemaVersion,
    params: unknown,
    requestId: string,
    callerAgentId: string | null,
    responseTimeoutMs: number | undefined,
    idempotencyKey: string | null,
    replayMustBeKeyed: boolean,
    abortSignal: AbortSignal | null,
  ): Promise<unknown> {
    if (abortSignal?.aborted === true || !hostDispatchIsCurrent(abortSignal))
      return Promise.reject(abortedRequestError(requestId, method));
    const refusal = connection.refusedMethods.get(method);
    if (refusal !== undefined) {
      return Promise.reject(
        markRequestNotSent(
          HostRpcError.fromWireEnvelope(
            { code: "E_HOST_UNSUPPORTED", message: refusal },
            requestId,
            method,
          ),
        ),
      );
    }
    let prepared: { onWireVersion: SchemaVersion; onWirePayload: unknown };
    try {
      prepared = prepareRequestPayload(
        methodRegistry,
        clientCanonical,
        hostCanonical,
        params,
        requestId,
        method,
      );
    } catch (cause) {
      return Promise.reject(
        markRequestNotSent(asHostRpcError(cause, requestId, method)),
      );
    }

    const wireIdempotencyKey =
      connection.idempotencyKeySupported &&
      method !== "host.previousAccount.remove"
        ? idempotencyKey
        : null;
    if (replayMustBeKeyed && wireIdempotencyKey === null) {
      // Decided BEFORE `allocateStreamId` so a refusal costs no stream id: it
      // reads `connection.idempotencyKeySupported` and nothing else, so
      // hoisting it above the allocation changes no other ordering.
      //
      // An earlier attempt of this call went out keyed and its outcome is
      // unknown; the only reason it was replayable at all is that THAT
      // connection deduplicates the key. This connection does not - either
      // the caller never had a key, or the re-dial landed on a host
      // incarnation whose handshake omits the capability - so dispatching
      // would execute a mutation the host may already have run. Non-retryable,
      // and this attempt sent nothing, so it reads as not reached. An earlier
      // attempt's uncertainty is the retry messenger's wrapper, which engages
      // because these details are non-null.
      return Promise.reject(
        markRequestNotSent(
          new IdempotencyKeyUnsupportedError({ requestId, method }),
        ),
      );
    }
    const streamId = this.allocateStreamId();
    this.traffic?.register(streamId, method, "rpc", prepared.onWirePayload);
    const replaySafe = wireIdempotencyKey !== null;
    return new Promise<unknown>((resolve, reject) => {
      {
        const timer = setTimeout(() => {
          // The timer is cleared with its entry, so the entry is still here.
          let failure: HostRpcError;
          if (this.pendingUnary.get(streamId)?.dispatch === "queued") {
            failure = unsentUnaryFailure(
              requestId,
              method,
              `Remote unary '${method}' timed out before it was sent`,
            );
          } else if (replaySafe) {
            failure = retryableUnaryFailure(
              requestId,
              method,
              `Remote unary '${method}' timed out awaiting a response`,
            );
          } else {
            failure = unaryTimeoutError(requestId, method);
          }
          this.rejectUnary(streamId, failure);
          // The caller settles FIRST, with the timeout it earned: whatever the
          // session decides next about its own liveness is a different
          // question with a different consumer.
          //
          // `connection` is this dispatch's own, and every drop rejects its
          // pending unaries with their timers cleared - so a timer that fires
          // always belongs to a generation that was current when it was armed,
          // and `raiseSilenceCandidate` re-checks that it still is. A call that
          // never left raises it too: a hold is not silence and `isSilentFor`
          // says so, and anything else that stranded it is a real candidate.
          this.raiseSilenceCandidate(connection.generation, `unary:${method}`);
        }, responseTimeoutMs ?? this.options.unaryResponseMs);
        const abort = (): void => {
          this.rejectUnary(streamId, abortedRequestError(requestId, method));
        };
        abortSignal?.addEventListener("abort", abort, { once: true });
        this.pendingUnary.set(streamId, {
          detachAbort: () => abortSignal?.removeEventListener("abort", abort),
          abortSignal,
          requestId,
          method,
          clientCanonical,
          hostCanonical,
          methodRegistry,
          onWireRequest: prepared.onWirePayload,
          replaySafe,
          resolve,
          reject,
          timer,
          dispatch: "queued",
        });
        try {
          this.enqueueMessage(connection, {
            type: MuxFrameType.REQUEST,
            streamId,
            qos: QosClass.INTERACTIVE,
            json: {
              requestId,
              method,
              schemaVersion: prepared.onWireVersion,
              params: prepared.onWirePayload,
              callerAgentId,
              idempotencyKey: wireIdempotencyKey,
            },
            binary: null,
          });
        } catch (cause) {
          this.clearPendingUnary(streamId);
          this.traffic?.end(streamId, true);
          // Nothing was enqueued, so nothing follows on this stream.
          this.retireOutboundSeq(streamId);
          reject(markRequestNotSent(asHostRpcError(cause, requestId, method)));
        }
      }
    });
  }

  /**
   * Opens a logical subscribe stream (interactive class by default, bulk
   * for the methods in `qosForStreamMethod`; see §3 QoS note).
   */
  subscribe<Method extends keyof StreamRegistry & string>(
    method: Method,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(method, () => params, null);
  }

  subscribeAtVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      () => params,
      schemaVersion,
    );
  }

  /**
   * Opens a logical stream whose params are re-read for every full attach.
   * The mux reconnect path re-opens every live LogicalStream, so keeping the
   * provider on that stream makes resume cursors current at the exact wire
   * subscribe boundary rather than frozen at session creation.
   */
  subscribeWithParamsProvider<Method extends keyof StreamRegistry & string>(
    method: Method,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      paramsProvider,
      null,
    );
  }

  subscribeWithParamsProviderAtVersion<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    return this.subscribeWithParamsProviderInternal(
      method,
      paramsProvider,
      schemaVersion,
    );
  }

  private subscribeWithParamsProviderInternal<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
    requiredSchemaVersion: SchemaVersion | null,
  ): IStreamSession {
    this.start();
    const streamId = this.allocateStreamId();
    const stream = new LogicalStream({
      streamId,
      method,
      paramsProvider,
      onSubscribeWritten: paramsProvider.onSubscribeWritten,
      claimDeclaration: paramsProvider.claimDeclaration,
      declarationStillAuthorized: paramsProvider.declarationStillAuthorized,
      // Recomputed against the host manifest at (re)subscribe; a provisional
      // client-canonical version is fine until then.
      schemaVersion: this.clientStreamCanonical(method),
      requiredSchemaVersion,
      qos: qosForStreamMethod(method),
      port: this,
    });
    this.subscriptions.set(streamId, stream);
    this.traffic?.register(streamId, method, "stream", null);
    if (this.phase === "ready" && this.connection !== null) {
      this.openSubscription(this.connection, stream);
    } else {
      stream.notifyStatus("connecting", null, null);
    }
    return stream;
  }

  /** Pushes a rotated bearer in place if the host advertised the capability. */
  notifyBearerRotated(): void {
    if (this.phase === "reconnecting") {
      this.wakeCredentialRebuild();
      return;
    }
    const connection = this.connection;
    if (
      this.phase !== "ready" ||
      connection === null ||
      !connection.credentialUpdateSupported
    ) {
      return;
    }
    const bearer = this.options.auth.readCredentialUpdateBearer();
    if (bearer === null) {
      return;
    }
    this.enqueueCredentialFrame(
      connection,
      {
        type: MuxFrameType.CREDENTIAL_UPDATE,
        streamId: SESSION_CONTROL_STREAM_ID,
        qos: QosClass.INTERACTIVE,
        json: {
          bearer,
        } satisfies CredentialUpdatePayload,
        binary: null,
      },
      bearer,
    );
  }

  pushHostCredentialProvision(
    credential: {
      readonly token: string;
      readonly refreshToken: string;
      readonly familyId: string;
      readonly provisionedAt: string;
    },
    mayWrite: () => boolean,
  ): Promise<boolean> {
    const connection = this.connection;
    if (
      this.dial.kind !== "local" ||
      this.phase !== "ready" ||
      connection === null ||
      !this.localHostProvisionSupported
    )
      return Promise.resolve(false);

    let writes = this.localProvisionWrites.get(connection);
    if (writes === undefined) {
      writes = { pending: new Set(), bySeq: new Map() };
      this.localProvisionWrites.set(connection, writes);
    }
    const state = writes;
    return new Promise<boolean>((resolve) => {
      let seq: number | null = null;
      const done = (sent: boolean): void => {
        state.pending.delete(done);
        if (seq !== null) state.bySeq.delete(seq);
        resolve(sent);
      };
      const source = new OutboundChunkSource(
        {
          type: MuxFrameType.HOST_CREDENTIAL_PROVISION,
          streamId: SESSION_CONTROL_STREAM_ID,
          qos: QosClass.INTERACTIVE,
          json: { ...credential },
          binary: null,
        },
        () => {
          seq = this.nextSeq(SESSION_CONTROL_STREAM_ID);
          state.bySeq.set(seq, { done, mayWrite });
          return seq;
        },
        false,
      );
      // An interrupted credential cannot be finished after retirement.
      // A partial body on stream zero would also block pings and credits.
      if (source.chunked) {
        resolve(false);
        return;
      }
      state.pending.add(done);
      connection.scheduler.enqueue(source);
    });
  }

  /**
   * Pushes the session's current cloud verdict in place if the host advertised
   * the capability - see {@link IRemoteSession.notifyCloudVerdictChanged}.
   *
   * THE TAG CHECK IS NOT OPTIONAL HERE. `decodeMuxFrame` rejects an
   * unrecognized frame type and the host force-closes on a decode failure, so
   * sending this to a host that did not advertise it would take down every
   * logical stream multiplexed inside the session - a strictly worse outcome
   * than the stale verdict it was trying to fix.
   *
   * A session that is not `ready` sends nothing HERE, and whether it needs
   * anything depends on where in the handshake it is. Before `open` goes out
   * the drop is harmless - that payload reads the verdict afresh. After it goes
   * out it is not: the payload already carries the pre-change value, so a
   * true -> false transition would strand the host authorizing a demoted
   * session, with every stream multiplexed inside it inheriting that.
   * `handleOpenAck` closes the window against
   * {@link openFrameCloudAuthorized}.
   */
  notifyCloudVerdictChanged(): void {
    const connection = this.connection;
    if (
      this.phase !== "ready" ||
      connection === null ||
      !connection.cloudVerdictUpdateSupported
    ) {
      return;
    }
    const read = this.options.cloudAuthorized;
    if (read === undefined) {
      return;
    }
    this.enqueueMessage(connection, {
      type: MuxFrameType.CLOUD_VERDICT_UPDATE,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: { cloudAuthorized: read() },
      binary: null,
    });
  }

  /** See {@link IRemoteSession.wake}. */
  wake(reason: string, probe: WakeProbeTuning | null): void {
    if (this.feedHostAbsent) {
      this.beginConnectGuarded();
      return;
    }
    if (this.phase === "closed" || this.phase === "idle") {
      // Closed is terminal, and idle has never dialed - `start()` owns that,
      // and every caller that wants a session calls it first.
      return;
    }
    if (this.phase === "ready" && this.connection !== null) {
      // A ready session is the only one that can be sitting on a socket the
      // runtime never saw die: its liveness rests on an INTERVAL, which was
      // frozen along with the runtime, so an overdue tick is all that stands
      // between a dead socket and work being parked on it. A dial caught
      // mid-flight is bounded by its own one-shot phase timer instead, which
      // comes back overdue and fires on its own, so it needs nothing here.
      //
      // Order matters. The poke can land in `handleConnectionLost` (when the
      // socket is ALREADY provably stale), which arms a fresh backoff - so the
      // collapse below has to run afterwards to pull that redial forward too.
      // A socket that merely looks alive is left connected and answers the
      // poke's probe on its own deadline.
      //
      // Deadline and failure policy travel INTO the socket together: the arm
      // merges concurrent pokes monotonically (earlier deadline wins, the
      // immediate-redial policy can be raised but never lowered), so mixed
      // wake bursts - a measured mobile resume beside a generic online edge,
      // in either order - always keep the stronger evidence.
      this.connection.socket.pokeKeepalive(
        probe === null ? RELAY_WAKE_PROBE_TIMEOUT_MS : probe.timeoutMs,
        probe !== null && probe.immediateRedialOnFailure,
      );
    }
    this.collapseBackoff(reason);
  }

  /** See {@link IRemoteSession.forceReconnect}. */
  forceReconnect(reason: string): void {
    if (this.feedHostAbsent) {
      this.beginConnectGuarded();
      return;
    }
    if (this.phase === "closed") return;
    if (this.phase === "idle") {
      // A previously dialed idle session has lost its leg to suspension.
      if (this.connectGeneration > 0) this.start();
      return;
    }
    const connection = this.connection;
    if (
      connection !== null &&
      !connection.relinking &&
      (this.phase === "ready" || this.isParkedBeforeReady())
    ) {
      // A client-initiated teardown says nothing about the host - the durable
      // rule is that `confirmed-refusal` requires evidence from the HOST's
      // transport plane, and this loss is our own decision (see the provenance
      // note on `handleConnectionLost`).
      //
      // A connection parked before ready is handled here too, deliberately:
      // it has no backoff timer to pull and no in-flight deadline to fail,
      // so the "record the intent" branch below would hold a user's Retry
      // until an unrelated `host_attached`. Dropping it and redialling now is
      // what the caller asked for; the redial parks again if the host is
      // still away.
      this.loseLegRedialingNow(
        connection.generation,
        `forced-reconnect:${reason}`,
        "not-host-evidence",
        reason,
      );
      return;
    }
    if (this.backoffTimer !== null) {
      // An armed backoff timer is the truth REGARDLESS of phase: the
      // pre-dial landers (a failed grant mint, a thrown connect path) arm it
      // while the phase still reads `connecting`, and a force landing just
      // after one of them has no future failure lander left to spend a
      // recorded intent - the pending wait itself is what must move.
      this.pullRedialToNow(reason);
      return;
    }
    // A dial/handshake/revalidation is genuinely in flight with no timer
    // armed: it is not interrupted (one dial owner at a time), but the
    // demand is NOT dropped either - record it against this exact
    // generation, so if this attempt fails its loss redials immediately
    // instead of arming the rung the caller was trying to skip. Success
    // consumes the intent - a fresh attach is everything a force could have
    // bought.
    this.pendingForceGeneration = this.connectGeneration;
  }

  /** See {@link IRemoteSession.redialIfWaiting}. */
  redialIfWaiting(reason: string): void {
    if (this.feedHostAbsent) {
      this.beginConnectGuarded();
      return;
    }
    this.pullRedialToNow(reason);
  }

  /** See {@link IRemoteSession.onClosed}. */
  onClosed(listener: () => void): () => void {
    if (this.phase === "closed") {
      return () => undefined;
    }
    this.closedListeners.add(listener);
    return () => {
      this.closedListeners.delete(listener);
    };
  }

  /** See {@link IRemoteSession.subscribeAvailabilityRecovered}. */
  subscribeAvailabilityRecovered(listener: () => void): () => void {
    if (this.phase === "closed") {
      return () => undefined;
    }
    this.availabilityRecoveredListeners.add(listener);
    return () => {
      this.availabilityRecoveredListeners.delete(listener);
    };
  }

  /** See {@link IRemoteSession.subscribeReadinessLost}. */
  subscribeReadinessLost(listener: () => void): () => void {
    if (this.phase === "closed") {
      return () => undefined;
    }
    this.readinessLostListeners.add(listener);
    return () => {
      this.readinessLostListeners.delete(listener);
    };
  }

  /** See {@link IRemoteSession.subscribeHostAttached}. */
  subscribeHostAttached(listener: () => void): () => void {
    if (this.phase === "closed") {
      return () => undefined;
    }
    this.hostAttachedListeners.add(listener);
    return () => {
      this.hostAttachedListeners.delete(listener);
    };
  }

  /** Tears the session down permanently: closes the socket, fails everything. */
  close(): void {
    this.finishClose(false);
  }

  closeAfterLastReader(): void {
    this.finishClose(true);
  }

  private finishClose(lastReaderLeft: boolean): void {
    if (this.phase === "closed") {
      return;
    }
    // A masked detach can still read ready. Only a physically attached
    // session with no work left may retire without reporting an outage.
    const idle =
      lastReaderLeft &&
      this.isHostAttached() &&
      this.pendingUnary.size === 0 &&
      this.subscriptions.size === 0;
    this.dialFailures.recordAbandoned();
    const opening = this.localOpening();
    this.phase = "closed";
    this.pendingForceGeneration = null;
    this.restoredStreamIds.clear();
    this.stallReopenedStreamIds.clear();
    // A parked session's tracker subscription is the one handle that is NOT a
    // timer, so `clearAllTimers` cannot reach it. Left attached it would redial
    // a closed session the next time somebody's clock came right.
    this.clearClockPark();
    this.clearAllTimers();
    this.teardownConnection("closed-by-caller", false, idle);
    for (const stream of this.subscriptions.values()) {
      this.traffic?.end(stream.streamId, true);
      stream.notifyStatus("closed", { kind: "caller" }, null);
    }
    this.subscriptions.clear();
    this.rejectAllPendingUnary(
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Remote session closed",
          requestId: SESSION_CLOSE_REQUEST_ID,
          method: "",
          fatalDetails: null,
        }),
    );
    this.settleReadyWaiters(false, null);
    this.emitClosed();
    this.emitLocalExit(opening, "closed", 0);
  }

  // ---- LogicalStreamPort ------------------------------------------------- //

  sendStreamFrame(
    streamId: number,
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    const connection = this.connection;
    const stream = this.subscriptions.get(streamId);
    if (this.phase !== "ready" || connection === null || stream === undefined) {
      return;
    }
    try {
      // Fixed-per-stream class (per-stream FIFO invariant); a large binary is
      // still chunked at 64 KiB but stays this stream's class (the chunk
      // source overrides >1 MiB bodies to BULK).
      const signal = hostWithdrawal(envelope);
      if (signal?.aborted) return;
      const message: OutboundMessage = {
        type: MuxFrameType.STREAM_FRAME,
        dispatchIsCurrent: () =>
          !signal?.aborted && hostDispatchIsCurrent(envelope),
        streamId,
        qos: stream.qos,
        json: { ...envelope },
        binary: binaryPayload,
      };
      if (signal && this.dial.kind === "relay" && connection.resumeNegotiated) {
        this.enqueueMessageWithSeq(
          connection,
          message,
          connection.withdrawable.track(signal, connection.ledger, () =>
            this.nextSeq(streamId),
          ),
        );
      } else if (signal) {
        // Without a replaceable ledger slot the first pull is irreversible.
        let first = true;
        this.enqueueMessageWithSeq(connection, message, () => {
          if (first) {
            first = false;
            noteHostHandoff(signal);
          }
          return this.nextSeq(streamId);
        });
      } else {
        this.enqueueMessage(connection, message);
      }
      if (streamFrameExpectsResponse(stream.method, envelope)) {
        this.expectStreamReply(
          connection,
          streamId,
          stream.method,
          envelope.kind,
          signal,
        );
      }
    } catch (error) {
      if (
        !(error instanceof MuxMessageSizeError) &&
        !(error instanceof RangeError)
      ) {
        throw error;
      }
      // Deterministic encode failure: this one frame can never be sent, and
      // stream frames have no per-call reply channel — fail the stream so
      // the surface shows a typed error instead of hanging on a frame the
      // transport silently owed it.
      connection.scheduler.dropStreamOutbound(streamId);
      this.finishInboundTransfer(streamId, "close");
      connection.reassembler.forget(streamId);
      this.markStreamTerminal(streamId);
      this.traffic?.end(streamId, true);
      this.subscriptions.delete(streamId);
      this.restoredStreamIds.delete(streamId);
      const nextSeq = this.retireOutboundSeq(streamId);
      // Terminal end: same retry-state cleanup as the FATAL/CLOSE branches.
      this.clearStreamReopen(streamId);
      stream.goFatal({
        code: "STREAM_MESSAGE_TOO_LARGE",
        reason: error.message,
        incompatibleMethods: null,
        upgradeGuidance: null,
      });
      this.enqueueMessageWithSeq(
        connection,
        {
          type: MuxFrameType.CLOSE,
          streamId,
          qos: QosClass.INTERACTIVE,
          json: { reason: "outbound frame exceeded the message cap" },
          binary: null,
        },
        nextSeq,
      );
    }
  }

  /**
   * `LogicalStreamPort.requestSessionReconnect`. Routes a caller-requested
   * reconnect (a post-sleep/wake liveness nudge, a store discarding a socket
   * whose frames it could not parse) through the SAME `handleConnectionLost`
   * path a real transport drop takes, so the backoff state machine, stream
   * re-subscribe, and pending-unary rejection stay in one place. No-op when
   * idle or closed - there is no socket to replace, and the existing
   * `beginConnect`/backoff already owns getting one.
   *
   * `not-host-evidence`: WE asked for this teardown. The host refused
   * nothing - it may be answering perfectly, which is exactly the case a
   * caller nudging for liveness is in. Sharing the funnel is right; sharing
   * its VERDICT is not.
   */
  requestSessionReconnect(reason: string): void {
    if (
      this.phase === "closed" ||
      this.phase === "idle" ||
      this.connection?.relinking === true
    ) {
      return;
    }
    this.handleLegLost(this.connectGeneration, reason, "not-host-evidence");
  }

  streamOutboundDebtBytes(streamId: number): number {
    return this.connection?.scheduler.queuedBytesForStream(streamId) ?? 0;
  }

  private detachStream(streamId: number): () => number {
    const connection = this.connection;
    this.traffic?.end(streamId, false);
    this.subscriptions.delete(streamId);
    this.restoredStreamIds.delete(streamId);
    const nextSeq = this.retireOutboundSeq(streamId);
    // A caller close outranks a pending retryable re-open: without this the
    // timer would re-subscribe a stream the consumer has already abandoned.
    this.clearStreamReopen(streamId);
    this.clearFirstFrameDeadline(streamId);
    this.clearOutboundFrameDeadline(streamId);
    this.clearReassemblyWatchdog(streamId);
    this.stallReopenedStreamIds.delete(streamId);
    // Locally-closed is terminal: clear any partial inbound accumulator and
    // tombstone the id so an in-flight/delayed server frame can't reseed one.
    // A close made from inside the completing message's own consumer is that
    // message ending, and the inbound path logs it once.
    if (!this.inboundTransfers.callerCloseSuppressed(streamId)) {
      this.finishInboundTransfer(streamId, "close");
    }
    connection?.reassembler.forget(streamId);
    this.markStreamTerminal(streamId);
    // A CLOSE can abort a partial transfer, but must not queue behind it.
    if (this.phase === "ready")
      connection?.scheduler.dropStreamOutbound(streamId);
    return nextSeq;
  }

  reopenAfterHandlerFailure(streamId: number): void {
    const stream = this.subscriptions.get(streamId);
    if (stream === undefined || this.phase === "closed") return;
    // CLOSE tombstones the id on both peers. Carry the backoff to its
    // replacement until a frame actually makes it through the handler.
    const attempts = this.streamReopenAttempts.get(streamId);
    this.closeStream(streamId, "handler-failed");
    const freshId = this.allocateStreamId();
    stream.adoptStreamIdForReopen(freshId);
    this.subscriptions.set(freshId, stream);
    if (attempts !== undefined)
      this.streamReopenAttempts.set(freshId, attempts);
    this.scheduleStreamReopen(stream, null);
  }

  closeStream(streamId: number, reason: string): void {
    const connection = this.connection;
    const nextSeq = this.detachStream(streamId);
    if (
      this.phase === "ready" &&
      connection !== null &&
      (connection.start?.streamId !== streamId ||
        connection.start.owner === "withdrawable")
    ) {
      this.enqueueMessageWithSeq(
        connection,
        {
          type: MuxFrameType.CLOSE,
          streamId,
          qos: QosClass.INTERACTIVE,
          json: { reason },
          binary: null,
        },
        nextSeq,
      );
    }
  }

  // ---- Connect / attach / handshake / open ------------------------------- //

  private async beginConnect(): Promise<void> {
    if (this.phase === "closed") {
      return;
    }
    // A dial is happening, so nothing is parked any more - whether we got here
    // from the recovery edge or from any path that armed a backoff straight
    // through a park. Idempotent.
    this.clearClockPark();
    const dial = this.dial;
    const relinking = this.connection;
    if (relinking?.relinking === true && dial.kind === "relay") {
      this.beginClaimDial(
        relinking,
        dial.grantProvider,
        dial.attachBaseUrl,
        dial.identityAdmitted,
      );
      return;
    }
    const generation = ++this.connectGeneration;
    // Any intent recorded against an earlier generation is stale by
    // construction: that dial ended (its failure spent the intent, or a path
    // that never consults it retired the attempt), and this fresh dial must
    // not inherit a demand nobody made of it.
    this.pendingForceGeneration = null;
    this.phase = "connecting";
    this.clearPhaseTimer();
    this.reattachMarks = {
      ...emptyReattachMarks(),
      lostAt: this.connectionLostAt,
      startedAt: Date.now(),
    };

    if (dial.kind === "local") {
      const localUrl = dial.localUrl();
      if (localUrl === null) {
        throw new Error("local endpoint unavailable");
      }
      const options = this.options;
      if (!("localUrl" in options)) return;
      const stillCurrent = (): boolean =>
        generation === this.connectGeneration && !this.isClosed();
      const prepared = await options.prepareOpen(
        this.clientManifests.stream,
        this.clientIdentity,
        options.cloudAuthorized?.(),
        localUrl,
        stillCurrent,
      );
      if (!stillCurrent()) return;
      if (prepared === null || !prepared.mayWrite())
        throw new Error("local admission unavailable");
      this.attachLocal(generation, localUrl, prepared);
      return;
    }
    if (dial.kind === "pool") {
      this.attachDirect(generation, dial.poolUrl);
      return;
    }
    const grantRequestedAt = Date.now();
    const attachCurrent = (): boolean =>
      generation === this.connectGeneration && !this.isClosed();
    const provision = await dial.grantProvider({
      current: attachCurrent,
      leg: "dial",
    });
    if (!attachCurrent()) {
      return;
    }
    if (this.dialDemand?.read() === "waiting") {
      this.onGrantNotIssued(generation, IDENTITY_WITHHELD);
      return;
    }
    if (provision.kind !== "ok") {
      this.onGrantNotIssued(generation, provision);
      return;
    }
    this.withheldDetail = null;
    const grant = provision.grant;
    const grantExpiresAt = attachGrantExpiresAt(grant, grantRequestedAt);

    const noise = await NoiseChannel.begin(
      dial.hostStaticPublicKey,
      dial.hostStaticPqPublicKey,
    );
    if (generation !== this.connectGeneration || this.isClosed()) {
      noise.wipe();
      return;
    }
    const priority = this.dialDemand?.read();
    if (priority === "waiting" || !dial.identityAdmitted()) {
      noise.wipe();
      this.onGrantNotIssued(generation, IDENTITY_WITHHELD);
      return;
    }

    let relaySocket: RelaySocket;
    try {
      relaySocket = new RelaySocket({
        priority: priority ?? "interactive",
        attachBaseUrl: dial.attachBaseUrl,
        grantJws: grant.grant,
        previousLeg: this.replacedLeg,
        resumeClaim: null,
        dialCurrent: attachCurrent,
        permit: this.permit,
        attached: this.attached,
        webSocketFactory: this.options.webSocketFactory,
        handlers: this.socketHandlers((): RelaySocket => relaySocket),
      });
    } catch (error) {
      // No connection owns the channel yet, so no teardown will wipe it.
      noise.wipe();
      throw error;
    }
    this.installConnection(
      generation,
      grant,
      grantExpiresAt,
      relaySocket,
      noise,
    );
  }

  /**
   * An attach that ends before anything is dialed: authn refused the mint,
   * no grant is available now, or the client withheld it.
   */
  private onGrantNotIssued(
    generation: number,
    provision:
      | Exclude<AttachGrantProvision, { readonly kind: "ok" }>
      | AttachGrantWithheld,
  ): void {
    if (provision.kind === "refused") {
      // Authn's verdict, not a transient: a retry would be refused the same
      // way, so the loop ends here on the typed fatal. Still INDETERMINATE
      // evidence - the host was never dialed, so this says nothing about
      // whether it is alive (see the `unavailable` arm below).
      this.reportEvidenceOutcome(
        this.dialAttemptId(generation),
        "indeterminate",
      );
      this.goTerminalFatal(provision.fatal, null);
      return;
    }
    // No grant (signed out / revoked / transient CS failure): stay in backoff.
    // This attach attempt is over before it dialed, so parked `sendUnary`
    // callers settle here rather than riding an unbounded number of further
    // mint attempts inside one call.
    this.settleReadyWaiters(false, null);
    // INDETERMINATE, never a refusal. Every arm folded into `unavailable` -
    // signed out, a rejected bearer, a revoked host, an authn 5xx, a
    // malformed body - is a CREDENTIAL/AUTHN-plane failure: the host was
    // never dialed, so nothing here is evidence about whether it is alive.
    // Counting it would let one authn outage reach the confirmed-death
    // streak on every remote host simultaneously and fail the whole fleet
    // over to local, which is the false-Offline class invariant 5 exists to
    // prevent. A host that really is down still produces its refusal at the
    // `handleConnectionLost` funnel, which observes the host's own plane.
    //
    // A `withheld` attach reports nothing at all: the client stopped it on its
    // own check of the host identity, so it is no attempt on any plane.
    if (provision.kind === "unavailable")
      this.reportEvidenceOutcome(
        this.dialAttemptId(generation),
        "indeterminate",
      );
    const retryCause =
      provision.kind === "unavailable" ? (provision.retryCause ?? null) : null;
    const connection = this.connection;
    if (connection?.relinking === true) {
      // The session is still held, and the claim that follows either
      // continues its subscriptions or rebuilds, which turns them itself.
      const continuity = connection.openingBudgetSpent ? null : "held";
      for (const stream of this.subscriptions.values()) {
        stream.notifyRetrying(retryCause, continuity);
      }
    } else {
      this.markStreamsReconnecting(retryCause);
    }
    if (provision.kind === "withheld") {
      this.retryWithheldAttach(provision.detail);
      return;
    }
    const retryInMs = this.scheduleReconnectForFailedGeneration(
      generation,
      "backoff",
      "failed-dial",
      "connect",
    );
    this.dialFailures.recordFailure({
      cause: `could not mint an attach grant: ${provision.detail}`,
      // The per-attempt text goes in the CONTEXT, never the cause: a server
      // body routinely carries a request id or timestamp, and a socket-level
      // throw carries the address THIS attempt resolved, so a cause built
      // from either would differ on every attempt and defeat this log's
      // throttle entirely. It arrives already attributed to its source — see
      // `AttachGrantFailure` — so it is passed through, not re-worded.
      context: provision.context,
      retryInMs,
    });
  }

  /**
   * The wait after a withheld attach: the first rung's delay every time, and
   * one log line for a run of them. Nothing was dialed, so neither the
   * reconnect ladder, which paces dials at a host, nor the dial-failure log
   * moves.
   */
  private retryWithheldAttach(detail: string): void {
    if (this.phase === "closed") {
      return;
    }
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
    }
    this.backoffCollapsed = false;
    this.backoffFollowsAdmittedLoss = false;
    const now = Date.now();
    this.armBackoffTimer(now, RECONNECT_INITIAL_BACKOFF_MS, now);
    this.notifyBackoffEntered();
    if (this.withheldDetail === detail) {
      return;
    }
    this.withheldDetail = detail;
    console.warn(
      `[remote-session] remote session (host ${this.options.hostId}) withheld an attach: ${detail} - retrying in ${RECONNECT_INITIAL_BACKOFF_MS}ms`,
    );
  }

  /**
   * One relink dial: a fresh grant and a new leg under the same session, with
   * no Noise begin. The phase stays `ready`, so the ack lands in
   * {@link onRelinkAck} rather than starting a handshake.
   *
   * The generation cannot identify a claim, because every claim of a session
   * shares it. `activeClaimDial` does, and a mint whose dial has been retired
   * does nothing, however it completes: its failure was already handled and a
   * successor may have recovered the session.
   */
  private beginClaimDial(
    connection: ActiveConnection,
    grantProvider: AttemptGrantProvider,
    attachBaseUrl: string,
    identityAdmitted: () => boolean,
  ): void {
    const { generation } = connection;
    connection.relinkDials += 1;
    const claimDial = connection.relinkDials;
    connection.activeClaimDial = claimDial;
    const ownsSession = (): boolean =>
      this.connection === connection &&
      connection.activeClaimDial === claimDial;
    this.pendingForceGeneration = null;
    this.clearPhaseTimer();
    this.reattachMarks = {
      ...emptyReattachMarks(),
      lostAt: this.connectionLostAt,
      startedAt: Date.now(),
    };
    void (async () => {
      const grantRequestedAt = Date.now();
      const provision = await grantProvider({
        current: ownsSession,
        leg: "admitted",
      });
      if (!ownsSession()) {
        return;
      }
      if (
        this.dialDemand?.read() === "waiting" ||
        (provision.kind === "ok" && !identityAdmitted())
      ) {
        connection.activeClaimDial = null;
        this.onGrantNotIssued(generation, IDENTITY_WITHHELD);
        return;
      }
      if (provision.kind === "ok") {
        this.withheldDetail = null;
        this.dialClaim(
          connection,
          ownsSession,
          attachBaseUrl,
          provision.grant,
          grantRequestedAt,
        );
        return;
      }
      connection.activeClaimDial = null;
      this.onGrantNotIssued(generation, provision);
    })().catch((cause: unknown) => {
      if (ownsSession()) {
        this.onClaimDialFailed(
          generation,
          connection,
          `the claim dial threw: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          "not-host-evidence",
        );
      }
    });
  }

  private dialClaim(
    connection: ActiveConnection,
    ownsSession: () => boolean,
    attachBaseUrl: string,
    grant: AttachGrant,
    grantRequestedAt: number,
  ): void {
    const relaySocket: RelaySocket = new RelaySocket({
      priority:
        this.dialDemand?.read() === "background" ? "background" : "interactive",
      attachBaseUrl,
      grantJws: grant.grant,
      previousLeg: this.replacedLeg,
      resumeClaim: connection.relayClaim,
      dialCurrent: ownsSession,
      permit: this.permit,
      attached: this.attached,
      webSocketFactory: this.options.webSocketFactory,
      handlers: this.socketHandlers((): RelaySocket => relaySocket),
    });
    connection.socket = relaySocket;
    connection.attachGrant = grant;
    connection.attachGrantExpiresAt = attachGrantExpiresAt(
      grant,
      grantRequestedAt,
    );
    connection.legEnd = null;
    connection.legAttached = false;
    // The attach_ack budget starts at open: see `onLegOpen`.
    this.clearPhaseTimer();
  }

  /**
   * The pool's attach: one `wss:` dial, no grant to mint and no handshake to
   * run. The socket's open is the attach, and the session's `open` follows
   * it directly (see `onAttachAck`).
   */
  private attachDirect(generation: number, poolUrl: string): void {
    const socket: RelaySocket = new RelaySocket({
      directUrl: poolUrl,
      webSocketFactory: this.options.webSocketFactory,
      handlers: this.socketHandlers((): RelaySocket => socket),
    });
    this.installConnection(generation, null, null, socket, PLAIN_MUX_CHANNEL);
  }

  private attachLocal(
    generation: number,
    localUrl: string,
    prepared: LocalPreparedStreamOpen,
  ): void {
    this.localPendingAck = null;
    this.localHostProvisionSupported = false;
    const socket: RelaySocket = new RelaySocket({
      localUrl,
      webSocketFactory: this.options.webSocketFactory,
      handlers: this.socketHandlers((): RelaySocket => socket),
      onText: (text) => this.onLocalText(generation, socket, text),
      sendPing: () => this.sendLocalPing(generation),
    });
    const connection = this.installConnection(
      generation,
      null,
      null,
      socket,
      PLAIN_MUX_CHANNEL,
    );
    this.localPreparedOpens.set(connection, prepared);
  }

  private canDrainLocalReplies(connection: ActiveConnection): boolean {
    return (
      this.phase === "ready" &&
      this.connection === connection &&
      this.localPreparedOpens.get(connection)?.mayDrainSentReplies?.() === true
    );
  }

  private sendLocalPing(generation: number): boolean | null {
    const connection = this.connection;
    if (!this.isCurrent(generation) || connection === null) return false;
    // The text open may be awaiting local admission. Its own deadline owns
    // that wait; a keepalive tick cannot send mux framing before the ACK.
    if (this.phase !== "ready" && this.localPendingAck === null) return null;
    this.enqueueMessage(connection, {
      type: MuxFrameType.LOCAL_PING,
      streamId: SESSION_CONTROL_STREAM_ID,
      qos: QosClass.INTERACTIVE,
      json: null,
      binary: null,
    });
    return true;
  }

  private async sendLocalOpen(
    generation: number,
    connection: ActiveConnection,
  ): Promise<void> {
    const options = this.options;
    if (!("localUrl" in options)) return;
    this.phase = "opening";
    const cloudAuthorized = options.cloudAuthorized?.();
    const stillCurrent = (): boolean =>
      this.isCurrent(generation) && this.connection === connection;
    const prepared = this.localPreparedOpens.get(connection);
    if (prepared === undefined) {
      this.handleConnectionLost(
        generation,
        options.auth.missingOpenAuthCause,
        "not-host-evidence",
      );
      return;
    }
    const frame = { ...prepared.frame, cloudAuthorized };
    this.openFrameBearer = options.auth.currentFingerprint() ?? frame.token;
    this.openFrameCloudAuthorized = cloudAuthorized;
    const capabilities = new Set(frame.capabilities ?? []);
    capabilities.add(STREAM_CAPABILITY_MUX_V1);
    capabilities.add(CLIENT_CAPABILITY_FINAL_STOP);
    capabilities.add(STREAM_CAPABILITY_HOST_CREDENTIAL_STATE_UPDATES);
    if (options.takesOwnDeleteVerdict === true)
      capabilities.add(CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1);
    if (options.showsLocalRecordStalled === true)
      capabilities.add(CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1);
    if (options.showsNobodySignedIn)
      capabilities.add(CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1);
    const text = JSON.stringify({ ...frame, capabilities: [...capabilities] });
    if (!stillCurrent()) return;
    if (!prepared.mayWrite() || !stillCurrent()) {
      this.handleConnectionLost(
        generation,
        "local-open-no-longer-current",
        "not-host-evidence",
      );
      return;
    }
    this.localWriteGuards.set(connection, {
      mayContinue: prepared.mayContinue,
      sent: new WeakMap(),
      mayWriteCredential: prepared.mayWriteCredential,
    });
    this.armPhaseTimer(
      generation,
      LOCAL_STREAM_OPEN_ACK_TIMEOUT_MS,
      "open-ack-timeout",
    );
    if (!connection.socket.sendLocalText(text)) {
      this.handleConnectionLost(
        generation,
        "local-open-send-failed",
        "host-transport-plane",
      );
      return;
    }
    prepared.onWritten();
  }

  private onLocalText(
    generation: number,
    socket: RelaySocket,
    text: string,
  ): void {
    const options = this.options;
    const connection = this.connection;
    if (
      !("localUrl" in options) ||
      !this.isCurrent(generation) ||
      connection?.socket !== socket
    )
      return;
    const guards = this.localWriteGuards.get(connection);
    if (guards === undefined || !guards.mayContinue()) {
      this.handleConnectionLost(
        generation,
        "local-open-no-longer-current",
        "not-host-evidence",
      );
      return;
    }
    if (this.phase !== "opening") {
      this.handleConnectionLost(
        generation,
        "unexpected-local-text",
        "host-transport-plane",
      );
      return;
    }
    if (this.localPendingAck !== null) {
      options.onLegacyRequired();
      this.close();
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      options.onLegacyRequired();
      this.close();
      return;
    }
    const fatal = hostStreamFatalErrorFrameSchema.safeParse(raw);
    if (fatal.success) {
      this.handleSessionFatal(generation, connection, fatal.data.details);
      return;
    }
    const ack = hostStreamOpenAckFrameSchema.safeParse(raw);
    if (ack.success) this.localPreparedOpens.get(connection)?.onAcknowledged();
    if (!this.isCurrent(generation) || this.connection !== connection) return;
    if (
      this.phase !== "opening" ||
      !ack.success ||
      !ack.data.capabilities.includes(STREAM_CAPABILITY_MUX_V1)
    ) {
      options.onLegacyRequired();
      this.close();
      return;
    }
    this.localPendingAck = {
      generation,
      credentialState: ack.data.hostCredentialState,
      signInState:
        ack.data.hostCredentialState === "active" ||
        ack.data.hostCredentialState === "needs-reauth"
          ? ack.data.hostCredentialState
          : undefined,
      ack: {
        manifest: {
          rpc: this.clientManifests.rpc,
          optionalRpc: this.clientManifests.optionalRpc,
          stream: ack.data.manifest,
        },
        capabilities: ack.data.capabilities,
        hostInstanceId: ack.data.hostInstanceId,
        hostCredentialChannelBinding: ack.data.hostCredentialChannelBinding,
      },
    };
    this.localHostProvisionSupported = ack.data.capabilities.includes(
      STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION,
    );
    if (
      ack.data.capabilities.includes(STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP)
    ) {
      socket.surviveSleeps(() => {
        // What is on screen may be from before the sleep, and a read that
        // failed around it waits for this signal. Stamp the in-channel clock on
        // the surviving leg so an edit sent right after wake gets a full fresh
        // silence window instead of inheriting pre-sleep silence.
        if (this.isCurrent(generation) && this.isReady()) {
          connection.lastInChannelInboundAt = Date.now();
          this.emitAvailabilityRecovered();
        }
      });
    }
    this.armPhaseTimer(
      generation,
      LOCAL_STREAM_OPEN_ACK_TIMEOUT_MS,
      "local-switch-timeout",
    );
    this.sendLocalPing(generation);
  }

  /**
   * One leg's socket callbacks. `socket` is read lazily: the handlers are built
   * before the socket they belong to exists.
   *
   * Everything goes through the leg's identity rather than a generation, because
   * a relink keeps the generation and replaces the socket: a late event from a
   * superseded leg does nothing, and a leg a rebuild adopted
   * ({@link adoptFreshLeg}) keeps working under its new generation.
   */
  private socketHandlers(socket: () => RelaySocket): RelaySocketHandlers {
    const deliver = (event: (generation: number) => void): void => {
      const adopted = this.adoptingLeg;
      if (adopted?.socket === socket()) {
        adopted.events.push(() => deliver(event));
        return;
      }
      const connection = this.connection;
      if (connection?.socket === socket()) {
        event(connection.generation);
      }
    };
    return {
      onAttachAck: (sid, resumeKey) =>
        deliver((generation) => this.onAttachAck(generation, sid, resumeKey)),
      onOpen: () => deliver((generation) => this.onLegOpen(generation)),
      onData: (bytes) => {
        // Count delivery before any filtering: a late socket frame still
        // consumed incoming bytes, even when it cannot enter the current mux.
        // `socketAtMs` is this callback, before leg adoption queues it, so a
        // transfer trace can see the wait until decrypt actually starts.
        const socketAtMs = Date.now();
        const receivedAtMs = this.traffic?.receiveBinary(bytes.byteLength) ?? 0;
        deliver((generation) =>
          this.onData(generation, bytes, receivedAtMs, socketAtMs),
        );
      },
      onTextBytes:
        this.traffic === null
          ? undefined
          : (bytes) => this.traffic?.receiveText(bytes),
      onHostDetached: () =>
        deliver((generation) => this.onHostDetached(generation)),
      onHostAttached: () =>
        deliver((generation) => this.onHostAttached(generation)),
      onReauthAck: () => undefined,
      onPeerGone: (reason) =>
        deliver((generation) => this.onPeerGone(generation, reason)),
      onError: () => undefined,
      onClose: (info) => {
        // Before `deliver` can queue it: a close that lands mid-adoption is
        // the only event whose FACT the session needs while it is still
        // queued, because a failed adoption retires the queue unreplayed and
        // the leg's end would go with it.
        const adopting = this.adoptingLeg;
        if (adopting?.socket === socket()) {
          adopting.legEnd = { code: info.code, reason: info.reason };
        }
        deliver((generation) => {
          if (
            "localUrl" in this.options &&
            this.localPendingAck?.generation === generation
          ) {
            this.localPendingAck = null;
            this.options.onLegacyRequired();
            this.close();
            return;
          }
          // The socket's own verdict on the current wake-probe arm, read at
          // the one moment it matters: this close IS the arm's negative
          // ending, whatever delivered it - the arm's own deadline, an
          // OS-delivered error close, missed pongs. An answered arm reads
          // false here forever, so a loss after proven liveness stays an
          // ordinary loss. Each connection owns its socket object, so this
          // cannot leak across dials.
          const immediateRedialEarned =
            socket().hasUnansweredImmediateRedialProbe();
          if (this.connection !== null) {
            this.connection.legEnd = { code: info.code, reason: info.reason };
          }
          const provenance = this.legEndProvenance(socket());
          const cause =
            provenance !== "not-host-evidence"
              ? describeSocketClose(this.phase, info)
              : `${describeSocketClose(this.phase, info)} after its attach grant expired`;
          if (immediateRedialEarned) {
            // A user is watching this recovery happen; sleeping out the
            // backoff rung the funnel armed would be pure added outage.
            this.loseLegRedialingNow(
              generation,
              cause,
              provenance,
              "wake-probe-failed",
            );
          } else {
            this.handleLegLost(generation, cause, provenance);
          }
        });
      },
    };
  }

  /** Returns the connection it installed, for a caller with more to put on it. */
  private installConnection(
    generation: number,
    attachGrant: AttachGrant | null,
    attachGrantExpiresAt: number | null,
    socket: RelaySocket,
    channel: MuxChannel,
  ): ActiveConnection {
    const scheduler = new PriorityScheduler({
      reserveStart: this.dial.kind === "relay" ? isStart : undefined,
      ...(this.dial.kind === "local" ? { localCarrier: true } : {}),
      write: (frame, reportSent, reportWritten) =>
        this.writeFrame(generation, frame, reportSent, reportWritten),
      onWriteError: () =>
        this.handleConnectionLost(
          generation,
          "write-failed",
          "host-transport-plane",
        ),
      initialBulkCredits: INITIAL_BULK_SEND_CREDITS,
      now: undefined,
    });
    scheduler.onFrameWritten = (streamId) =>
      this.subscriptions.get(streamId)?.notifyOutboundProgress();
    const ledger = new ResumeLedger((report) => this.logResumeGap(report));
    // A local socket cannot be resumed through a relay. Disable retention
    // before the first frame, including the switch probe and credentials.
    if (this.dial.kind === "local") ledger.drop();
    const connection: ActiveConnection = {
      generation,
      attachGrant,
      attachGrantExpiresAt,
      socket,
      channel,
      scheduler,
      reassembler: new ChunkReassembler(undefined),
      inboundCredits: new InboundCreditTracker(),
      hostManifest: null,
      hostInstanceId: undefined,
      poolStreamHandshake: null,
      hostRpcMerged: null,
      hostUpdateIdleActivationSupported: false,
      credentialUpdateSupported: false,
      unsentBearers: new Map(),
      writtenChunkBearers: new Map(),
      stateDeclarationWrites: new Map(),
      withdrawable: new WithdrawableStreamWrites(),
      cloudVerdictUpdateSupported: false,
      idempotencyKeySupported: false,
      bodyCompressionSupported: false,
      tunnelStreamsSupported: false,
      hostAttached: true,
      admitted: false,
      ledger,
      start: null,
      resumeNegotiated: false,
      relayClaim: null,
      relinking: false,
      relinkDials: 0,
      activeClaimDial: null,
      openingBudgetSpent: false,
      masked: false,
      maskDeadlineAt: 0,
      detachedAt: null,
      streamsReset: false,
      resumeExchange: null,
      responderMessageTaken: false,
      channelRetired: false,
      startedExchanges: 0,
      admittedExchanges: 0,
      inboundTail: Promise.resolve(),
      legEnd: null,
      legAttached: false,
      lastInChannelInboundAt: Date.now(),
      inChannelFrames: 0,
      refusedMethods: new Map(),
    };
    this.connection = connection;
    this.parkedRefusals = 0;
    // The attach_ack budget starts at open: see `onLegOpen`.
    this.clearPhaseTimer();
    return connection;
  }

  /**
   * A leg that ended before it opened, at or after its attach grant expired,
   * says nothing about the host: the relay refuses an expired grant, and the
   * grant can expire while the dial waits for a slot (`ws-dial-gate.ts`), a
   * wait with no bound of its own. The redial mints a fresh grant, which can
   * expire in the queue as well. A host that never connects can therefore
   * stay connecting with only indeterminate outcomes for as long as its dials
   * keep outliving their grants: one discarded attempt per grant bounds
   * neither the discarded attempts in a row nor the detection time.
   */
  private legEndProvenance(socket: RelaySocket): ConnectionLossProvenance {
    const expiresAt = this.connection?.attachGrantExpiresAt ?? null;
    if (!socket.hasOpened() && this.dial.kind === "relay") {
      return expiresAt !== null && Date.now() >= expiresAt
        ? "not-host-evidence"
        : "relay-before-open";
    }
    return "host-transport-plane";
  }

  /**
   * The current leg reached WebSocket open. `ATTACH_ACK_TIMEOUT_MS` is the
   * relay budget after the socket opens (`config.ts`), so it starts here and
   * not at the dial: until open, the dial timer of the socket bounds the wait
   * from the dial gate grant, and time this client spent queued behind its
   * own dials is never reported as a host refusal.
   */
  private onLegOpen(generation: number): void {
    if (this.isCurrent(generation)) {
      this.armPhaseTimer(
        generation,
        ATTACH_ACK_TIMEOUT_MS,
        "attach-ack-timeout",
      );
    }
  }

  private onAttachAck(
    generation: number,
    sid: number,
    resumeKey: string | null,
  ): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    const connection = this.connection;
    if (connection === null) {
      return;
    }
    if (connection.relinking) {
      this.onRelinkAck(generation, connection, sid, resumeKey);
      return;
    }
    if (this.phase !== "connecting") {
      return;
    }
    connection.legAttached = true;
    connection.relayClaim = resumeKey === null ? null : { sid, key: resumeKey };
    this.reattachMarks.attachAckAt = Date.now();
    if (this.dial.kind === "local") {
      void this.sendLocalOpen(generation, connection).catch(() => {
        if (this.isCurrent(generation))
          this.handleConnectionLost(
            generation,
            "local-open-failed",
            "not-host-evidence",
          );
      });
      return;
    }
    const handshake = connection.channel.handshake;
    if (handshake === null) {
      // A direct leg has nothing to agree before the session can speak: the
      // socket's own open is the attach, and TLS is already up under it.
      this.sendOpenFrame(generation, connection);
      return;
    }
    this.phase = "handshaking";
    if (!connection.hostAttached) {
      // A `host_detached` that came before this ack found no leg to park.
      // There is no host to handshake with, so the leg parks now, as that
      // detach would have parked it here, and writes no message 0.
      if (this.parkBeforeReady(generation, connection)) {
        this.notifyBackoffEntered();
      }
      return;
    }
    this.armPhaseTimer(
      generation,
      NOISE_HANDSHAKE_TIMEOUT_MS,
      "handshake-timeout",
    );
    void (async () => {
      const msg0 = await handshake.writeInitiatorMessage();
      if (
        !this.isCurrent(generation) ||
        this.phase !== "handshaking" ||
        connection.channelRetired
      ) {
        return;
      }
      const result = connection.socket.sendOperation(msg0, "handshake", null);
      if (result === "withheld") this.writeWithheld(generation);
      else if (result === "failed") {
        this.handleConnectionLost(
          generation,
          "handshake-send-failed",
          "host-transport-plane",
        );
      }
    })().catch(() => {
      if (!this.isCurrent(generation) || connection.channelRetired) {
        return;
      }
      // A message 0 that could not be written ends the attempt like a failed
      // read.
      this.handleConnectionLost(
        generation,
        "handshake-send-failed",
        "not-host-evidence",
      );
    });
  }

  private onData(
    generation: number,
    bytes: Uint8Array,
    receivedAtMs: number,
    socketAtMs: number,
  ): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    const connection = this.connection;
    // A claim's leg speaks only after its ack, which says whose frames these
    // are. Nothing is counted before that. A retired channel has no host to
    // read for.
    if (
      connection === null ||
      connection.relinking ||
      connection.channelRetired
    ) {
      return;
    }
    if (this.phase === "handshaking") {
      this.traffic?.classifyHandshake(bytes.byteLength);
      const handshake = connection.channel.handshake;
      if (handshake === null || connection.responderMessageTaken) {
        return;
      }
      connection.responderMessageTaken = true;
      void (async () => {
        await handshake.readResponderMessage(bytes);
        if (
          !this.isCurrent(generation) ||
          this.phase !== "handshaking" ||
          connection.channelRetired
        ) {
          return;
        }
        // Only a VERIFIED responder message is the host speaking: before its
        // final tag checks, it is traffic and proves nothing.
        this.noteInChannelEvidence(connection);
        // The host leg can drop between its responder frame arriving and this
        // read completing. Opening then would arm an open-ack timer against
        // a host that is gone, and its expiry would restart the redial loop
        // the park exists to end. Stay parked; `host_attached` rebuilds.
        if (!connection.hostAttached) {
          return;
        }
        this.sendOpenFrame(generation, connection);
      })().catch(() => {
        // The park wiped the handshake under this read.
        if (connection.channelRetired) {
          return;
        }
        this.handleConnectionLost(
          generation,
          "handshake-read-failed",
          "host-transport-plane",
        );
      });
      return;
    }
    // A local peer cannot switch before it sends the text OPEN_ACK that
    // advertises the capability. Do not treat an early binary OPEN_ACK as
    // permission to send logical subscriptions.
    if (
      "localUrl" in this.options &&
      this.phase === "opening" &&
      this.localPendingAck === null
    ) {
      this.options.onLegacyRequired();
      this.close();
      return;
    }
    // Established transport: decrypt → decode → reassemble → dispatch.
    //
    // ORDERING INVARIANT (load-bearing once every large message is a long
    // chunk sequence): `channel.decrypt` is entered SYNCHRONOUSLY here and
    // resumes its waiters in call order (Noise through its receive mutex, the
    // plain channel through already-settled promises), so per-frame continuations
    // resume in arrival order — and nothing below may `await` between decrypt
    // and `reassembler.accept`, or concurrent inbound delivery could splice
    // chunk sequences. Pinned by the arrival-order conformance test.
    //
    // Stamped here, BEFORE the decrypt, for the same reason the standing timer
    // always was: arrival is the evidence, and a frame that fails to decode
    // still proves the host is sending. It is also what keeps the silence
    // verdict honest about an error envelope or a FATAL - both are frames.
    this.noteInChannelEvidence(connection);
    const arrivalExchange = connection.startedExchanges;
    connection.inboundTail = (async () => {
      try {
        // `socketAtMs` is the socket callback, before leg adoption. The
        // observer fires once this decrypt holds the Noise receive lock, so
        // the wait covers adoption and the lock. A plain channel has no lock.
        let decryptStartedAt = 0;
        if (connection.channel instanceof NoiseChannel) {
          connection.channel.observeNextDecryptStart(() => {
            decryptStartedAt = Date.now();
          });
        }
        const decryptCallAt = Date.now();
        const muxBytes = await connection.channel.decrypt(bytes);
        const decryptEndAt = Date.now();
        if (!this.isCurrent(generation) || connection.channelRetired) {
          return;
        }
        const guards =
          this.dial.kind === "local"
            ? this.localWriteGuards.get(connection)
            : undefined;
        const draining = this.dial.kind === "local" && !guards?.mayContinue();
        if (draining && !this.canDrainLocalReplies(connection)) {
          this.handleConnectionLost(
            generation,
            "local-carrier-no-longer-current",
            "not-host-evidence",
          );
          return;
        }
        // Here, before anything can drop the frame: the count is of frames that
        // passed the AEAD check, or a frame lost to a tombstone below would be
        // resent forever.
        const discarded = arrivalExchange > connection.admittedExchanges;
        if (!discarded) {
          connection.ledger.receive(muxBytes);
        }
        const frame = decodeMuxFrame(muxBytes);
        // The host spends credit for each delivered bulk frame, even for
        // a stream that moved or closed while that frame was in flight.
        if (
          !discarded &&
          frame.type !== MuxFrameType.RESUME &&
          frame.qos === QosClass.BULK
        ) {
          this.inboundTransfers.noteBulk(socketAtMs);
          const grant = connection.inboundCredits.onBulkFrameConsumed();
          if (grant > 0) {
            // Attributed to the stream that earned it. The CREDIT frame itself
            // stays on the control stream, queued exactly where it was.
            this.inboundTransfers.noteCreditQueued(frame.streamId, Date.now());
            this.enqueueMessage(connection, {
              type: MuxFrameType.CREDIT,
              streamId: SESSION_CONTROL_STREAM_ID,
              qos: QosClass.INTERACTIVE,
              json: { credits: grant },
              binary: null,
            });
          }
        }
        if (draining) {
          // No new exchange or credential state on a retiring socket. A
          // session FATAL still terminates the admitted connection.
          if (frame.streamId === SESSION_CONTROL_STREAM_ID) {
            if (
              frame.type !== MuxFrameType.FATAL &&
              frame.type !== MuxFrameType.LOCAL_PONG
            )
              return;
          } else {
            const stream = this.subscriptions.get(frame.streamId);
            if (
              stream === undefined ||
              guards?.sent.get(stream) !== frame.streamId ||
              (frame.type !== MuxFrameType.STREAM_FRAME &&
                frame.type !== MuxFrameType.CLOSE &&
                frame.type !== MuxFrameType.FATAL)
            )
              return;
          }
        }
        this.traffic?.classifyMux(
          frame,
          bytes.byteLength,
          muxBytes.byteLength,
          receivedAtMs,
        );
        if (frame.type === MuxFrameType.RESUME) {
          this.onHostResume(generation, connection, frame);
          return;
        }
        if (discarded) {
          this.onDiscardedFrame(generation, connection, frame);
          return;
        }
        if (this.terminalStreamIds.has(frame.streamId)) {
          // Client mirror of the host's R-2 tombstone check: every terminal
          // path forgets the reassembler entry for its stream, but a relay can
          // still deliver a withheld genuine frame for that streamId afterward
          // — and since `accept()` starts a FRESH accumulator for any
          // unrecognized stream, letting it through would resurrect an
          // uncollectable accumulator that lingers to connection teardown.
          // Runs AFTER credit accounting (the frame was still delivered, so
          // the grant stays symmetric with the host's per-frame spend).
          return;
        }
        let message: ReassembledMessage | null;
        let inflateMs = 0;
        try {
          // BEFORE the reassembler, and for EVERY mux type on the stream (a
          // chunked CLOSE accumulates as readily as chunked data): a stream
          // whose method never chunks (a tunnel) must not be able to accumulate
          // toward the generic message cap, or pin a frame-sized buffer behind
          // a one-byte payload.
          const subscribed = this.subscriptions.get(frame.streamId);
          const violation =
            subscribed !== undefined &&
            streamMethodForbidsChunking(subscribed.method)
              ? unchunkedStreamFrameViolation(frame, muxBytes.length)
              : null;
          if (violation !== null) {
            throw new StreamFrameNotAllowedError(violation);
          }
          const inflateStartedAt = Date.now();
          message = connection.reassembler.accept(frame);
          inflateMs = Date.now() - inflateStartedAt;
        } catch (error) {
          if (this.failStreamOnInboundError(generation, frame, error)) {
            // The reassembly this watchdog was pacing just ended in a verdict.
            this.clearReassemblyWatchdog(frame.streamId);
            return;
          }
          throw error;
        }
        if (frame.chunked) {
          const waitedFrom =
            decryptStartedAt === 0 ? decryptCallAt : decryptStartedAt;
          this.inboundTransfers.noteChunk({
            streamId: frame.streamId,
            method: this.inboundTransferMethod(frame.streamId),
            socketAtMs,
            wireBytes: bytes.byteLength,
            plaintextBytes:
              message === null
                ? connection.reassembler.inFlightPlaintextBytes(frame.streamId)
                : connection.reassembler.completedPlaintextBytes(),
            waitMs: waitedFrom - socketAtMs,
            decryptMs: decryptEndAt - waitedFrom,
            inflateMs,
          });
        }
        if (message === null) {
          // A chunk was accepted for a message still in flight. For a stream
          // subscription that is all the proof "restored" asks for: the host
          // accepted the subscribe and its data is arriving on the mux, so a
          // transfer that runs for minutes is not a stream that has gone quiet
          // and the stall diagnostic must not name it as one. The stream's own
          // consumer still waits for the completed message. Per-stream reopen
          // escalation is deliberately NOT reset here - a delivered frame
          // remains its only proof (see the dispatch path).
          if (frame.type === MuxFrameType.STREAM_FRAME) {
            this.markStreamRestored(frame.streamId);
            // Early evidence needs its own progress bound: completion used to
            // be the implicit one. Reset on every accepted chunk.
            this.armReassemblyWatchdog(generation, frame.streamId);
          }
          return;
        }
        // A completed message closes its stream's in-flight sequence; the
        // watchdog pacing it is retired (no-op for streams with none armed).
        this.clearReassemblyWatchdog(message.streamId);
        if (frame.chunked || this.inboundTransfers.tracking(message.streamId)) {
          // Set before the consumer runs, so a close it makes from inside
          // the handler is not a second ending of this same message.
          this.inboundTransfers.markCompleting(message.streamId);
          const dispatchStartedAt = Date.now();
          this.dispatchInbound(generation, connection, message);
          this.inboundTransfers.noteDispatch(
            message.streamId,
            Date.now() - dispatchStartedAt,
          );
          const verdict: InboundTransferVerdict =
            message.type === MuxFrameType.CLOSE ||
            message.type === MuxFrameType.FATAL
              ? "close"
              : "complete";
          this.finishInboundTransfer(message.streamId, verdict);
        } else {
          this.dispatchInbound(generation, connection, message);
        }
      } catch {
        if (connection.channelRetired) {
          return;
        }
        if (
          "localUrl" in this.options &&
          this.localPendingAck?.generation === generation
        ) {
          this.options.onLegacyRequired();
          this.close();
          return;
        }
        // In this frame's own turn, because the frames behind it resume next:
        // the drop is what stops them being counted past a frame that never
        // was. This session's channel failed, whichever leg carried the frame.
        this.handleConnectionLost(
          generation,
          "inbound-decode-failed",
          "host-transport-plane",
        );
      }
    })();
  }

  /**
   * Per-stream routing for deterministic inbound reassembly failures
   * (Decision 6 of the whole-body-chunking plan): a chunk-sequence fault, an
   * over-cap message, or an undecodable body on stream N proves nothing about
   * the session — the Noise decrypt already succeeded — so it fails that ONE
   * stream (a live subscription gets its fatal, a pending unary rejects)
   * instead of the blanket connection drop, which at 100 MB snapshot scale
   * would loop: reconnect → identical snapshot → identical failure. Returns
   * false for anything that IS session-level (control-stream faults, unknown
   * errors), which the caller re-throws into the connection-lost path.
   *
   * `MuxFrameDecodeError` belongs in that set even though the class is also
   * thrown for FRAME-level faults, and the placement of the caller's `try` is
   * what makes the distinction sound: `decodeMuxFrame` runs OUTSIDE it, so a
   * malformed header — which names no stream and therefore has nothing to
   * blame — still reaches `handleConnectionLost` unchanged. What reaches HERE
   * is only what `ChunkReassembler.accept` throws for an already-attributed
   * frame: a body whose framing or json will not decode, or a compressed
   * payload `inflateFramePayload` rejects. Both are per-stream by
   * construction. `inflateFramePayload` in particular is a pure function over
   * one frame — raw deflate into a fresh buffer, no context carried between
   * frames or streams — so a corrupt payload cannot have poisoned anything a
   * sibling stream depends on, and failing the session closed would buy no
   * safety while guaranteeing the reconnect loop above for any peer that
   * mis-encodes deterministically.
   */
  private failStreamOnInboundError(
    generation: number,
    frame: MuxFrame,
    error: unknown,
  ): boolean {
    if (
      !(error instanceof ChunkReassemblyError) &&
      !(error instanceof MuxMessageSizeError) &&
      !(error instanceof MuxFrameDecodeError)
    ) {
      return false;
    }
    // The one decode fault that IS session-level: a compressed frame that
    // inflated past its own declaration. No genuine sender produces it, and
    // it is the only inbound fault whose cost is paid in full before it can
    // be rejected, so leaving it per-stream would let a peer repeat ~66 MB
    // of receiver work per fresh stream id at no cost to itself. Falling
    // through to the caller's re-throw routes it to `handleConnectionLost`
    // like a malformed frame header. See `MuxFrameOverExpansionError`.
    if (error instanceof MuxFrameOverExpansionError) {
      return false;
    }
    if (frame.streamId === SESSION_CONTROL_STREAM_ID) {
      return false;
    }
    if (!this.isCurrent(generation)) {
      return true;
    }
    const details: FatalErrorDetails = {
      // Its own code rather than folding into the reassembly one: a corrupt
      // compressed payload and a chunk-sequence fault send a reader to
      // different places, and a fatal that misnames its own cause is the
      // misdirection this epic keeps removing.
      code: streamInboundFailureCode(error),
      reason: error.message,
      incompatibleMethods: null,
      upgradeGuidance: null,
    };
    const pending = this.pendingUnary.get(frame.streamId);
    if (pending !== undefined) {
      // `rejectUnary` is the full terminal transition: drops queued outbound,
      // forgets the accumulator, tombstones the id, and CLOSEs the stream so
      // the host stops producing for it.
      this.rejectUnary(
        frame.streamId,
        new HostRpcError({
          code: "RPC_ERROR",
          message: details.reason,
          requestId: pending.requestId,
          method: pending.method,
          fatalDetails: details,
        }),
      );
      return true;
    }
    // Not local-only (S2 of the cold review): without the outbound drop the
    // stream's own queued frames keep sending, and without the CLOSE the
    // host keeps its resolver and server-push producer alive — serializing,
    // pacing, encrypting, and credit-spending for a stream this side already
    // deleted. Drop the dead transfer FIRST or per-stream FIFO would park
    // the CLOSE behind it.
    const connection = this.connection;
    if (connection !== null) {
      connection.scheduler.dropStreamOutbound(frame.streamId);
      this.finishInboundTransfer(frame.streamId, "close");
      connection.reassembler.forget(frame.streamId);
    }
    this.markStreamTerminal(frame.streamId);
    this.traffic?.end(frame.streamId, true);
    // Retired BEFORE the enqueue even though the delete used to sit below
    // it: the CLOSE draws its seq when the scheduler pulls, which is after
    // every synchronous line of this method, so a delete anywhere in here
    // sent it at seq 0.
    const nextSeq = this.retireOutboundSeq(frame.streamId);
    if (this.phase === "ready" && connection !== null) {
      this.enqueueMessageWithSeq(
        connection,
        {
          type: MuxFrameType.CLOSE,
          streamId: frame.streamId,
          qos: QosClass.INTERACTIVE,
          json: { reason: `inbound stream failed: ${details.code}` },
          binary: null,
        },
        nextSeq,
      );
    }
    const stream = this.subscriptions.get(frame.streamId);
    if (stream !== undefined) {
      stream.goFatal(details);
      this.subscriptions.delete(frame.streamId);
      this.restoredStreamIds.delete(frame.streamId);
      this.clearStreamReopen(frame.streamId);
      this.stallReopenedStreamIds.delete(frame.streamId);
    }
    return true;
  }

  /**
   * The credentials this attach's `open` carries, chosen by how the session
   * was constructed and never by anything the peer has said: no frame has
   * come back by the time `open` is written. A pool session's `authz` is
   * `null` by construction (see {@link PoolSessionAuth}).
   */
  private readOpenAuth(
    connection: ActiveConnection,
  ): RemoteSessionOpenAuth | null {
    const dial = this.dial;
    if (dial.kind === "pool" || dial.kind === "local") {
      const auth = dial.auth.readOpenAuth();
      return auth === null
        ? null
        : { bearer: auth.bearer, authz: null, fingerprint: auth.fingerprint };
    }
    const grant = connection.attachGrant;
    return grant === null ? null : dial.auth.readOpenAuth(grant);
  }

  private sendOpenFrame(
    generation: number,
    connection: ActiveConnection,
  ): void {
    if (this.dial.kind === "relay" && !this.dial.identityAdmitted()) {
      this.withholdUnadmittedLeg();
      return;
    }
    const openAuth = this.readOpenAuth(connection);
    if (openAuth === null) {
      // No bearer to present → cannot authenticate the session; stay in
      // backoff. `not-host-evidence` for the same reason a failed grant mint
      // is indeterminate: this is the CREDENTIAL plane refusing us, one step
      // before the host was ever asked anything. Counting it would let a
      // signed-out moment march every remote host toward confirmed death at
      // once.
      this.handleConnectionLost(
        generation,
        this.options.auth.missingOpenAuthCause,
        "not-host-evidence",
      );
      return;
    }
    this.phase = "opening";
    this.reattachMarks.handshakeAt = Date.now();
    this.openFrameBearer = openAuth.fingerprint;
    this.armPhaseTimer(
      generation,
      SESSION_OPEN_ACK_TIMEOUT_MS,
      "open-ack-timeout",
    );
    // Read ONCE and recorded: two reads of a live source can straddle a
    // transition, which would make the reconciliation at `openAck` compare the
    // payload against a verdict it never carried - and then skip a genuinely
    // needed push because the two reads happened to agree.
    const sentCloudAuthorized = this.options.cloudAuthorized?.();
    this.openFrameCloudAuthorized = sentCloudAuthorized;
    // Advertised UNCONDITIONALLY: every entry describes what this client can
    // COPE with, never what it demands, so a host that has never heard of
    // one simply strips the key (zod objects are non-strict) and keeps
    // behaving exactly as it does today. There is deliberately no version
    // branch here — a capability the peer ignores must be indistinguishable
    // from one it never received.
    const capabilities: string[] = [
      SESSION_CAPABILITY_BODY_COMPRESSION,
      SESSION_CAPABILITY_FINE_CREDITS,
      SESSION_CAPABILITY_PACED_CREDITS,
      SESSION_CAPABILITY_RESUME,
      CLIENT_CAPABILITY_EPIC_WRITE_PATH_V1,
      ...(this.dial.kind === "relay" && this.evidence !== null
        ? [CLIENT_CAPABILITY_FINAL_STOP]
        : []),
      ...(this.options.showsNobodySignedIn
        ? [CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1]
        : []),
      ...(this.options.showsLocalRecordStalled === true
        ? [CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1]
        : []),
      ...(this.options.takesOwnDeleteVerdict === true
        ? [CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1]
        : []),
      ...(this.options.readsProfileRefusalCodes === true
        ? [CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1]
        : []),
      ...(this.options.readsTaskUnavailable === true
        ? [CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1]
        : []),
    ];
    this.openFrameCapabilities = capabilities;
    const open: SessionOpenPayload = {
      muxVersion: CURRENT_MUX_VERSION,
      bearer: openAuth.bearer,
      manifest: this.clientManifests,
      authz: openAuth.authz,
      resume: null,
      capabilities,
      clientIdentity: this.clientIdentity,
      windowLineageId: this.options.windowLineageId?.(),
      // Read HERE, per handshake, not captured at construction: this session
      // re-opens across relay drops and wake redials, and each of those must
      // assert the verdict it holds now. A capture would let a session that
      // dropped while unverified come back authorized.
      cloudAuthorized: sentCloudAuthorized,
    };
    this.enqueueCredentialFrame(
      connection,
      {
        type: MuxFrameType.OPEN,
        streamId: SESSION_CONTROL_STREAM_ID,
        qos: QosClass.INTERACTIVE,
        json: { ...open },
        binary: null,
      },
      openAuth.bearer,
    );
  }

  private dispatchInbound(
    generation: number,
    connection: ActiveConnection,
    message: ReassembledMessage,
  ): void {
    if (
      "localUrl" in this.options &&
      this.localPendingAck?.generation === generation
    ) {
      // The host subscribes to changes as soon as it sends its ACK. Keep
      // the latest statement with that ACK until this leg passes its PONG.
      if (
        message.streamId === SESSION_CONTROL_STREAM_ID &&
        message.type === MuxFrameType.HOST_CREDENTIAL_STATE &&
        message.binary === null
      ) {
        const parsed = hostCredentialStatePayloadSchema.safeParse(message.json);
        if (parsed.success) {
          this.localPendingAck = {
            ...this.localPendingAck,
            credentialState: parsed.data.state,
            signInState:
              parsed.data.state === "active" ||
              parsed.data.state === "needs-reauth"
                ? parsed.data.state
                : this.localPendingAck.signInState,
          };
          return;
        }
      }
      // The host can announce a restart or final stop as soon as it switches
      // framing. Match the notice against this leg's ACK without opening any
      // subscriptions before the first PONG.
      if (
        message.streamId === SESSION_CONTROL_STREAM_ID &&
        message.type === MuxFrameType.FATAL &&
        message.binary === null
      ) {
        const fatal = fatalPayloadSchema.safeParse(message.json);
        if (fatal.success) {
          connection.hostInstanceId = this.localPendingAck.ack.hostInstanceId;
          this.localPendingAck = null;
          this.handleSessionFatal(generation, connection, fatal.data.details);
          return;
        }
      }
      if (
        message.streamId !== SESSION_CONTROL_STREAM_ID ||
        message.type !== MuxFrameType.LOCAL_PONG ||
        message.json !== null ||
        message.binary !== null
      ) {
        this.options.onLegacyRequired();
        this.close();
        return;
      }
    }
    if (message.streamId === SESSION_CONTROL_STREAM_ID) {
      this.dispatchControl(generation, connection, message);
      return;
    }
    this.dispatchStreamScoped(connection, message);
  }

  private dispatchControl(
    generation: number,
    connection: ActiveConnection,
    message: ReassembledMessage,
  ): void {
    switch (message.type) {
      case MuxFrameType.OPEN_ACK:
        this.handleOpenAck(generation, connection, message.json);
        return;
      case MuxFrameType.CREDIT: {
        const parsed = creditPayloadSchema.safeParse(message.json);
        if (parsed.success) {
          connection.scheduler.grantCredits(parsed.data.credits);
        }
        return;
      }
      case MuxFrameType.HOST_CREDENTIAL_STATE: {
        if (!("localUrl" in this.options)) return;
        const parsed = hostCredentialStatePayloadSchema.safeParse(message.json);
        if (parsed.success)
          this.options.onHostCredentialState(
            parsed.data.state,
            this.localHostProvisionSupported,
            this.announcedSessionId ?? this.openingSessionId(),
            undefined,
          );
        return;
      }
      case MuxFrameType.LOCAL_PONG: {
        const pending = this.localPendingAck;
        if (
          pending !== null &&
          pending.generation === generation &&
          "localUrl" in this.options
        ) {
          this.handleOpenAck(generation, connection, { ...pending.ack });
          if (this.localPendingAck === pending) this.localPendingAck = null;
        }
        return;
      }
      case MuxFrameType.REAUTH_NOTICE:
        // Host proved fresh standing (R4-D2); the watchdog reset already
        // happened on frame receipt. Nothing further to do.
        return;
      case MuxFrameType.FATAL: {
        const parsed = fatalPayloadSchema.safeParse(message.json);
        if (parsed.success) {
          this.handleSessionFatal(generation, connection, parsed.data.details);
        } else {
          this.handleConnectionLost(
            generation,
            "malformed-session-fatal",
            "host-transport-plane",
          );
        }
        return;
      }
      default:
        return;
    }
  }

  private dispatchStreamScoped(
    connection: ActiveConnection,
    message: ReassembledMessage,
  ): void {
    if (message.type === MuxFrameType.RESPONSE) {
      this.handleUnaryResponse(message.json);
      return;
    }
    if (message.type === MuxFrameType.FATAL) {
      const parsed = fatalPayloadSchema.safeParse(message.json);
      if (!parsed.success) {
        return;
      }
      // A received terminal verdict ends the stream in BOTH directions:
      // whatever this side still had queued for it (say, a partial upload)
      // is undeliverable by verdict, and the id is tombstoned so a
      // relay-delayed chunk can't reseed an accumulator.
      connection.scheduler.dropStreamOutbound(message.streamId);
      connection.reassembler.forget(message.streamId);
      this.markStreamTerminal(message.streamId);
      const pending = this.pendingUnary.get(message.streamId);
      if (pending !== undefined) {
        // Unary requests live in `pendingUnary`, not `subscriptions` — a
        // host-side per-stream FATAL for a failed request (e.g. the upload
        // exceeded the host's message cap mid-reassembly) must reject the
        // caller NOW, not after the 30s unary timeout (S3 of the cold
        // review).
        const details = parsed.data.details;
        // A retryable end of a request whose key went on the wire is the
        // host's "ask again": it may have applied the call, and a resend with
        // the same key is answered by its ledger. It retries as a dropped
        // keyed request does; an unkeyed one stays an unknown outcome.
        this.rejectUnary(
          message.streamId,
          details.retryable === true && pending.replaySafe
            ? new RetryableTransportError({
                code: "RPC_ERROR",
                message: details.reason,
                requestId: pending.requestId,
                method: pending.method,
                fatalDetails: details,
                replaySafetyFromKey: true,
              })
            : new HostRpcError({
                code: "RPC_ERROR",
                message: details.reason,
                requestId: pending.requestId,
                method: pending.method,
                fatalDetails: details,
              }),
        );
        return;
      }
      const stream = this.subscriptions.get(message.streamId);
      if (stream === undefined) {
        return;
      }
      // A RETRYABLE per-stream fatal is the resolver saying "this open failed,
      // ask again" - not a verdict on the subscription. Disposing it here made
      // `retryable` mean something different on this transport than on the
      // local socket, where the session's own reconnect re-subscribes: the
      // stream went permanently dead while every consumer, reading the same
      // flag, believed a recovery was in flight. Re-open it on the shared
      // backoff instead and keep it in `subscriptions`, so a later session
      // reconnect replays it like any other live stream.
      //
      // A chat session's lifecycle refusal is the same answer from a host
      // released before it flagged those codes, and the local socket reads it
      // the same way (`isRetryableSessionLifecycleFatal`). Without this arm,
      // remote hosts alone would still turn a Try again pressed mid-open into
      // a terminal close.
      const details = parsed.data.details;
      if (
        (details.retryable === true ||
          isRetryableSessionLifecycleFatal(stream.method, details)) &&
        this.phase !== "closed"
      ) {
        this.restoredStreamIds.delete(message.streamId);
        this.outboundSeq.delete(message.streamId);
        // The verdict just tombstoned this id on BOTH peers: the host marks a
        // stream terminal whenever it sends a FATAL, and its R-2 ingest check
        // then drops every later frame for that id - a SUBSCRIBE included -
        // so a re-open under the same id can never be answered on this
        // connection. It would sit `reconnecting` forever against a host that
        // is deliberately ignoring it (only the test fake, which now enforces
        // the same invariant, ever accepted one). The re-open therefore rides
        // a FRESH id, exactly as if the consumer had subscribed anew; the
        // attempt count moves with the stream so the backoff keeps climbing
        // across re-keys, and the old id stays tombstoned so relay-delayed
        // frames from before the verdict remain dead.
        this.subscriptions.delete(message.streamId);
        this.traffic?.end(message.streamId, true);
        const reopenAttempts = this.streamReopenAttempts.get(message.streamId);
        this.streamReopenAttempts.delete(message.streamId);
        const capacityStreak = this.streamCapacityStreaks.get(message.streamId);
        this.streamCapacityStreaks.delete(message.streamId);
        const freshStreamId = this.allocateStreamId();
        // The verdict answers THIS attempt; it says nothing about the next
        // one. A stall license the stream already held is the stronger prior
        // fact - its resolver provably emitted and then stopped - and a
        // retryable refusal of one re-subscribe does not disprove it, so the
        // license MOVES with the re-key exactly as the attempt count does. A
        // stream that entered the reopen regime through this verdict alone
        // never held one, so an event-only method still re-subscribes
        // unarmed.
        if (this.stallReopenedStreamIds.delete(message.streamId)) {
          this.stallReopenedStreamIds.add(freshStreamId);
        }
        stream.adoptStreamIdForReopen(freshStreamId);
        this.subscriptions.set(freshStreamId, stream);
        if (reopenAttempts !== undefined) {
          this.streamReopenAttempts.set(freshStreamId, reopenAttempts);
        }
        if (details.taskUnavailable === "capacity") {
          const endedAt = Date.now();
          this.streamCapacityStreaks.set(freshStreamId, {
            count:
              capacityStreak !== undefined &&
              endedAt - capacityStreak.subscribedAt < RECONNECT_STABLE_RESET_MS
                ? capacityStreak.count + 1
                : 1,
            // Replaced when the re-open's SUBSCRIBE goes out.
            subscribedAt: endedAt,
          });
        }
        this.scheduleStreamReopen(stream, details);
        return;
      }
      stream.goFatal(details);
      this.traffic?.end(message.streamId, true);
      this.subscriptions.delete(message.streamId);
      this.restoredStreamIds.delete(message.streamId);
      this.outboundSeq.delete(message.streamId);
      this.clearStreamReopen(message.streamId);
      this.stallReopenedStreamIds.delete(message.streamId);
      return;
    }
    if (message.type === MuxFrameType.CLOSE) {
      connection.scheduler.dropStreamOutbound(message.streamId);
      connection.reassembler.forget(message.streamId);
      this.markStreamTerminal(message.streamId);
      const stream = this.subscriptions.get(message.streamId);
      if (stream === undefined) {
        return;
      }
      this.traffic?.end(message.streamId, false);
      stream.notifyStatus("closed", { kind: "caller" }, null);
      this.subscriptions.delete(message.streamId);
      this.restoredStreamIds.delete(message.streamId);
      this.outboundSeq.delete(message.streamId);
      // A host CLOSE ends the stream as terminally as a caller close does, so
      // it clears the same retry state: the pending re-open timer (a closed
      // stream must not re-subscribe) AND the attempt count. The count is
      // only otherwise cleared by a delivered frame, so a reopened stream the
      // host closes BEFORE its first frame - a normal end for a short-lived
      // stream - leaked its entry in this long-lived session forever.
      this.clearStreamReopen(message.streamId);
      this.stallReopenedStreamIds.delete(message.streamId);
      return;
    }
    if (message.type === MuxFrameType.STREAM_FRAME) {
      const stream = this.subscriptions.get(message.streamId);
      if (stream === undefined) {
        return;
      }
      const envelope = message.json;
      if (envelope !== null && isStreamEnvelope(envelope)) {
        const delivered = stream.deliverServerFrame(envelope, message.binary);
        if (delivered) {
          this.markStreamRestored(message.streamId);
          // A frame is the only proof the re-open actually worked, so the
          // escalation resets here rather than at subscribe time - a stream
          // that fails init repeatedly must keep climbing the backoff. The
          // stall provenance ends with it: the resolver answered, so a later
          // silence is a fresh episode that must earn its own verdict.
          this.streamReopenAttempts.delete(message.streamId);
          this.stallReopenedStreamIds.delete(message.streamId);
        }
      }
    }
  }

  /**
   * A method this host never advertised. Applies the registry's DECLARED
   * degrade through the shared policy (see `unavailable-method-degrade.ts`) -
   * `E_HOST_UNSUPPORTED` for an `unsupported` declaration, or the declared
   * floor fallback dispatched back through this same session.
   */
  private executeUnavailableMethodDegrade(
    connection: ActiveConnection,
    method: string,
    methodRegistry: MethodVersionRegistry,
    clientCanonical: SchemaVersion | undefined,
    hostRpcMerged: ConnectionManifest,
    params: unknown,
    requestId: string,
    callerAgentId: string | null,
    responseTimeoutMs: number | undefined,
    idempotencyKey: string | null,
    replayMustBeKeyed: boolean,
    abortSignal: AbortSignal | null,
  ): Promise<unknown> {
    return resolveUnavailableMethodDegrade({
      registry: this.options.rpcRegistry,
      method,
      methodRegistry,
      clientCanonical,
      clientManifest: this.clientRpcMerged,
      hostManifest: hostRpcMerged,
      params,
      requestId,
      // Dispatched at the versions the DECLARATION names, not the target's
      // canonical pair: `degrade.to` may anchor an older version, and the
      // request handed over here is already adapted to it. Re-entering
      // `sendUnary` would re-derive canonical versions and validate the
      // adapted payload - and transform the response - against the wrong
      // contract. Same anchoring the local transport's fallback tests pin.
      execute: (input) =>
        this.dispatchNegotiatedUnary(
          connection,
          input.method,
          input.methodRegistry,
          input.clientCanonical,
          input.hostCanonical,
          input.params,
          requestId,
          callerAgentId,
          // The degraded retry is the SAME caller request on an older
          // contract, so it keeps that caller's budget rather than silently
          // reverting to the shared default.
          responseTimeoutMs,
          idempotencyKey,
          // Same caller request on an older contract, so it is the same
          // replay: a degrade must not become the unkeyed dispatch the
          // direct path just refused.
          replayMustBeKeyed,
          abortSignal,
        ),
    });
  }

  private handleOpenAck(
    generation: number,
    connection: ActiveConnection,
    json: Record<string, unknown> | null,
  ): void {
    if (this.phase !== "opening") {
      return;
    }
    if (!connection.hostAttached) {
      // The ack was on the wire, or mid-decrypt, when the relay reported the
      // host leg gone (`onHostDetached`, pre-ready). Crossing the boundary on
      // it would announce a session for a host that is not there, re-arm the
      // standing watchdog, and end the parked-refusal cadence after one
      // report, so the authority would hear nothing more until that watchdog
      // redialled. The connection stays parked in `opening`; `host_attached`
      // rebuilds it and the redial's own ack crosses.
      return;
    }
    const parsed = sessionOpenAckPayloadSchema.safeParse(json);
    if (!parsed.success) {
      this.handleConnectionLost(
        generation,
        "malformed-openAck",
        "host-transport-plane",
      );
      return;
    }
    const hostRpcMerged = mergeConnectionManifests(
      parsed.data.manifest.rpc,
      parsed.data.manifest.optionalRpc,
    );
    // Publish what this host advertised so UI layers can gate an optional
    // (non-floor) affordance without calling the method - the exact mirror of
    // `WsRpcClient`'s publish on the local path, and recorded BEFORE the
    // compatibility check for the same reason: an incompatible pairing still
    // tells us truthfully which methods the host has. A long-lived session
    // refreshes this on every re-attach, which is when a host upgraded
    // underneath us re-handshakes.
    if (this.dial.kind !== "local")
      this.options.onNegotiatedMethods?.(this.options.hostId, hostRpcMerged);
    // Floor vs floor ONLY - optional methods are deliberately outside the
    // session-fatal surface (see `SessionManifests`); a peer lacking one
    // degrades per-call/per-gate instead.
    const compat = checkCompatibility(
      this.options.rpcRegistry,
      this.clientManifests.rpc,
      parsed.data.manifest.rpc,
      "client",
    );
    if (!compat.ok) {
      this.goTerminalFatal(compat.details, null);
      return;
    }
    // Set with the manifest, before either capability publish below: a tunnel
    // stream's support is the manifest AND this tag (`streamMethodCapability`).
    connection.tunnelStreamsSupported = parsed.data.capabilities.includes(
      SESSION_CAPABILITY_TUNNEL_STREAMS,
    );
    connection.hostManifest = parsed.data.manifest;
    connection.hostRpcMerged = hostRpcMerged;
    connection.hostUpdateIdleActivationSupported =
      parsed.data.capabilities.includes(
        HOST_UPDATE_RESUME_ACTIVATION_WHEN_IDLE,
      );
    // This is the first moment a remote session can answer a stream
    // capability pre-check. Publish before re-opening streams: callers such as
    // notification-feed selection deliberately need the prediction that lets
    // them decide whether to open an optional stream in the first place.
    this.notifyMethodSupportListeners();
    // Same moment, same evidence, for the per-HOST reader: a caller holding
    // only a host id (a composer deciding hash-only versus inlined bytes)
    // cannot ask a session it does not own. Published from
    // `streamMethodCapability`, which is the only place the two manifests and
    // this composition's served majors are checked against each other - a raw
    // manifest key would not answer the question. Re-published on every
    // re-attach, which is when a host upgraded underneath us re-handshakes.
    this.publishNegotiatedStreamMethodVersions(connection);
    connection.credentialUpdateSupported = parsed.data.capabilities.includes(
      SESSION_CAPABILITY_CREDENTIAL_UPDATE,
    );
    connection.cloudVerdictUpdateSupported = parsed.data.capabilities.includes(
      SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE,
    );
    connection.idempotencyKeySupported =
      parsed.data.capabilities.includes(UNARY_CAPABILITY_IDEMPOTENCY_KEY) ||
      parsed.data.capabilities.includes(UNARY_CAPABILITY_HOST_IDEMPOTENCY_KEY);
    connection.bodyCompressionSupported =
      this.dial.kind !== "local" &&
      parsed.data.capabilities.includes(SESSION_CAPABILITY_BODY_COMPRESSION);
    connection.resumeNegotiated =
      this.dial.kind !== "local" &&
      parsed.data.capabilities.includes(SESSION_CAPABILITY_RESUME);
    if (!connection.resumeNegotiated) {
      connection.ledger.drop();
    }
    if (
      parsed.data.capabilities.includes(SESSION_CAPABILITY_FINE_CREDITS) &&
      FINE_INITIAL_BULK_SEND_CREDITS < INITIAL_BULK_SEND_CREDITS
    ) {
      // Shrinking the un-granted send window is the ONE half of the credit
      // change that can deadlock, so it happens here and only here: after a
      // host has said, in this session, that it grants finely. A host that
      // said nothing keeps the legacy 32 MiB window, which is wasteful but
      // never wedged.
      connection.scheduler.adoptNegotiatedCreditWindow(
        FINE_INITIAL_BULK_SEND_CREDITS,
      );
    }
    if (
      this.dial.kind !== "local" &&
      negotiatesPacedCredits(
        this.openFrameCapabilities,
        parsed.data.capabilities,
      )
    ) {
      connection.scheduler.paceBulk();
      connection.inboundCredits.grantPaced();
    }
    connection.hostInstanceId =
      this.dial.kind === "pool" ? undefined : parsed.data.hostInstanceId;
    this.completeOpen(generation, connection);
  }

  /** The `ready` boundary of an accepted open. */
  private completeOpen(generation: number, connection: ActiveConnection): void {
    this.clearPhaseTimer();
    this.phase = "ready";
    connection.admitted = true;
    this.reattachMarks.openAckAt = Date.now();
    releaseAdmission(this.takeDoorAdmission());
    this.doorAdmission = this.options.auth.door?.admitted() ?? null;
    // The host accepted the `open{bearer}`: any prior UNAUTHORIZED episode is
    // over, so a later one starts its no-progress bound from a clean slate.
    this.noProgressUnauthorizedReconnects = 0;
    this.restoredStreamIds.clear();

    // RECONCILE THE VERDICT BEFORE THE SUBSCRIPTIONS ARE RE-OPENED.
    //
    // An earlier cut put this after the loop below and argued the correction
    // should "ride the same connection the streams were just restored on".
    // That is backwards: re-opening a subscription is what makes the host
    // construct and start a resolver, and it does so under the verdict the
    // `open` payload asserted. A correction sent afterwards arrives after the
    // work it was supposed to govern has begun - and on this carrier that is
    // every multiplexed stream at once, not one.
    //
    // `phase` became `ready` immediately above, which is the gate
    // `notifyCloudVerdictChanged` checks, so the push goes out from here.
    // A verdict that moved during the handshake had its own notification
    // dropped by that same gate while the payload already sent carried the
    // pre-change value.
    if (
      connection.cloudVerdictUpdateSupported &&
      this.options.cloudAuthorized !== undefined
    ) {
      const current = this.options.cloudAuthorized();
      if (current !== this.openFrameCloudAuthorized) {
        this.openFrameCloudAuthorized = current;
        this.notifyCloudVerdictChanged();
      }
    }
    // A credential that changed while the `open` was in flight is pushed once
    // the session is ready.
    if (connection.credentialUpdateSupported) {
      const fingerprint = this.options.auth.currentFingerprint();
      if (fingerprint !== null && fingerprint !== this.openFrameBearer) {
        this.notifyBearerRotated();
      }
    }
    // BEFORE the re-subscribe fan-out, not after. This ack is the in-channel
    // frame, and the loop below arms each stream's first-frame deadline off
    // the clock it sets - stamping afterwards left every one of those
    // deadlines a few hundred microseconds "early" and their candidates
    // refused for insufficient silence. The re-arm in
    // `armFirstFrameDeadline` covers that case anyway (an unrelated frame
    // mid-window does the same thing and cannot be ordered away), but there is
    // no reason to hand it an off-by-ε it can avoid.
    this.noteInChannelEvidence(connection);
    // A held credential can be handed off now, before subscriptions reopen.
    // Minting remains asynchronous and does not block opening the streams.
    const localAck = this.localPendingAck;
    if (
      "localUrl" in this.options &&
      localAck !== null &&
      localAck.generation === generation
    ) {
      this.localPendingAck = null;
      if (localAck.credentialState !== null)
        this.options.onHostCredentialState(
          localAck.credentialState,
          this.localHostProvisionSupported,
          this.openingSessionId(),
          localAck.signInState,
        );
      if (
        !this.isCurrent(generation) ||
        this.connection !== connection ||
        this.phase !== "ready"
      )
        return;
    }
    const streams = this.streamsForOpen();
    if (!this.isCurrent(generation) || this.connection !== connection) return;
    for (const stream of streams) {
      // A view can disappear while reading visibility or reopening a peer.
      if (this.subscriptions.get(stream.streamId) !== stream) continue;
      this.openSubscription(connection, stream);
      if (!this.isCurrent(generation) || this.connection !== connection) return;
    }
    this.startReauthLoop();
    this.maybeReachReadyBoundary();
    this.armRestoreStallTimer(generation);
    // The session can carry frames from here: release every `sendUnary`
    // caller parked through this attach.
    this.settleReadyWaiters(true, null);
  }

  private streamsForOpen(): Iterable<LogicalStream> {
    if (!this.hasReachedReadyOnce || this.dial.kind !== "relay")
      return this.subscriptions.values();

    // Fresh relay sessions replay snapshots in request order. Read each view
    // once, keeping both groups stable and the entire fan-out in this turn.
    const visible: LogicalStream[] = [];
    const rest: LogicalStream[] = [];
    for (const stream of Array.from(this.subscriptions.values())) {
      if (stream.isVisibleChat()) visible.push(stream);
      else rest.push(stream);
    }
    return visible.concat(rest);
  }

  /**
   * Arms the restore-stall diagnostic for this attach: one line if any stream
   * is still producing zero restore evidence a full window after the attach
   * completed. See the field doc for why that state must be named rather than
   * inferred.
   *
   * A statement about STREAMS, not about the session. The session is ready as
   * soon as the host acks the open, so silence here is not an outage - it is
   * either a stream with nothing to say or a subscription the host did not
   * replay, and only the log line distinguishes them for whoever is reading.
   */
  private armRestoreStallTimer(generation: number): void {
    this.clearRestoreStallTimer();
    this.restoreStallTimer = setTimeout(() => {
      this.restoreStallTimer = null;
      if (!this.isCurrent(generation) || this.phase !== "ready") {
        return;
      }
      const unrestored: string[] = [];
      for (const [streamId, stream] of this.subscriptions) {
        if (
          !this.restoredStreamIds.has(streamId) &&
          !this.streamReopenAttempts.has(streamId)
        ) {
          unrestored.push(`${stream.method}#${streamId}`);
        }
      }
      if (unrestored.length === 0) {
        return;
      }
      console.warn(
        `[remote-session] remote session (host ${this.options.hostId}) ${RESTORE_STALL_LOG_AFTER_MS}ms after attach: ` +
          `streams with no inbound evidence yet [${unrestored.join(", ")}], ` +
          `reassembling=${this.pendingReassemblyCount}`,
      );
    }, RESTORE_STALL_LOG_AFTER_MS);
  }

  private clearRestoreStallTimer(): void {
    if (this.restoreStallTimer !== null) {
      clearTimeout(this.restoreStallTimer);
      this.restoreStallTimer = null;
    }
  }

  /**
   * (Re-)arms the progress deadline for one subscription stream's in-flight
   * reassembly. Non-subscription streams are excluded: a chunked unary
   * response is already bounded by its own response timeout.
   *
   * The fired verdict defers while the host leg is detached at the relay -
   * silence there is the HOST's, not this stream's (the same attribution rule
   * the restore-stall diagnostic follows), and the detach recovery path owns
   * that episode. The watchdog re-arms so the verdict resumes if the leg
   * returns without a reconnect.
   */
  private emitInboundTransfer(line: string | null): void {
    if (line !== null) {
      console.info(line);
    }
  }

  private inboundTransferMethod(streamId: number): string {
    return (
      this.subscriptions.get(streamId)?.method ??
      this.pendingUnary.get(streamId)?.method ??
      "unknown"
    );
  }

  private finishInboundTransfer(
    streamId: number,
    verdict: InboundTransferVerdict,
  ): void {
    this.emitInboundTransfer(
      this.inboundTransfers.finish(streamId, verdict, Date.now()),
    );
  }

  /** A queued inbound credit grant reached the socket `send`. */
  private noteInboundCreditSent(): void {
    const streamId = this.inboundTransfers.noteCreditSent(Date.now());
    if (streamId === null) {
      return;
    }
    this.emitInboundTransfer(this.inboundTransfers.takeReadyLine(streamId));
  }

  private armReassemblyWatchdog(generation: number, streamId: number): void {
    if (!this.subscriptions.has(streamId)) {
      return;
    }
    const existing = this.reassemblyWatchdogs.get(streamId);
    if (existing !== undefined) {
      clearTimeout(existing.timer);
    }
    this.reassemblyWatchdogToken += 1;
    const token = this.reassemblyWatchdogToken;
    const timer = setTimeout(() => {
      const armed = this.reassemblyWatchdogs.get(streamId);
      if (armed === undefined || armed.token !== token) {
        // Retired or superseded arm: the message completed, a newer chunk
        // re-armed, or the connection dropped. Nothing to judge.
        return;
      }
      this.reassemblyWatchdogs.delete(streamId);
      if (!this.isCurrent(generation) || this.phase !== "ready") {
        return;
      }
      const stream = this.subscriptions.get(streamId);
      if (stream === undefined) {
        return;
      }
      const connection = this.connection;
      if (connection === null || this.awaitingHostBack(connection)) {
        this.armReassemblyWatchdog(generation, streamId);
        return;
      }
      console.warn(
        `[remote-session] remote session (host ${this.options.hostId}) stream ${stream.method}#${streamId} ` +
          `made no reassembly progress for ${REASSEMBLY_PROGRESS_TIMEOUT_MS}ms - reopening on a fresh stream id`,
      );
      // A stalled transfer is a symptom of the SESSION too, and the two
      // remedies do not compete: the reopen below is the right answer for a
      // live session with one stuck stream, and the probe decides whether that
      // premise still holds. Raised first so a reopen that throws cannot
      // swallow the question; if the probe then condemns the session, the
      // reopened stream is re-subscribed on the next generation like every
      // other.
      this.raiseSilenceCandidate(
        generation,
        `stall:${stream.method}#${streamId}`,
      );
      this.reopenStalledStream(streamId, stream, connection);
    }, REASSEMBLY_PROGRESS_TIMEOUT_MS);
    this.reassemblyWatchdogs.set(streamId, { timer, token });
  }

  /**
   * The watchdog's expiry verdict: the transfer stopped, so the stream's
   * restore failed. Routed through the same fresh-id reopen shape as a
   * retryable per-stream FATAL - abandon the partial body, tombstone the old
   * id on this side (a relay-delayed late chunk must not reseed an
   * accumulator), tell the host to stop paying for the dead transfer, and
   * re-subscribe under a fresh id on the per-stream reopen backoff. The
   * verdict is stream-local on purpose: the rest of the mux is provably
   * carrying traffic, so the session-level boundary and every surface reading
   * it stay put, exactly as they do for a resolver stuck in its reopen loop.
   */
  private reopenStalledStream(
    streamId: number,
    stream: LogicalStream,
    connection: ActiveConnection,
  ): void {
    this.finishInboundTransfer(streamId, "reassembly-stalled");
    connection.reassembler.forget(streamId);
    this.markStreamTerminal(streamId);
    this.traffic?.end(streamId, true);
    this.restoredStreamIds.delete(streamId);
    const nextSeq = this.retireOutboundSeq(streamId);
    this.subscriptions.delete(streamId);
    // Drop queued outbound first so per-stream FIFO cannot park the CLOSE
    // behind a transfer nobody wants anymore (mirrors `closeStream`).
    connection.scheduler.dropStreamOutbound(streamId);
    this.enqueueMessageWithSeq(
      connection,
      {
        type: MuxFrameType.CLOSE,
        streamId,
        qos: QosClass.INTERACTIVE,
        json: { reason: "reassembly-stalled" },
        binary: null,
      },
      nextSeq,
    );
    const reopenAttempts = this.streamReopenAttempts.get(streamId);
    this.streamReopenAttempts.delete(streamId);
    const capacityStreak = this.streamCapacityStreaks.get(streamId);
    this.streamCapacityStreaks.delete(streamId);
    const freshStreamId = this.allocateStreamId();
    this.inboundTransfers.beginReplacement(
      freshStreamId,
      stream.method,
      Date.now(),
    );
    stream.adoptStreamIdForReopen(freshStreamId);
    this.subscriptions.set(freshStreamId, stream);
    if (reopenAttempts !== undefined) {
      this.streamReopenAttempts.set(freshStreamId, reopenAttempts);
    }
    if (capacityStreak !== undefined) {
      this.streamCapacityStreaks.set(freshStreamId, capacityStreak);
    }
    // The stall provenance moves with the re-key: this is the ONE transition
    // that grants (and carries) the first-evidence deadline license.
    this.stallReopenedStreamIds.delete(streamId);
    this.stallReopenedStreamIds.add(freshStreamId);
    // `null`: this client's own stall verdict, not a close the host explained.
    this.scheduleStreamReopen(stream, null);
  }

  private clearReassemblyWatchdog(streamId: number): void {
    const armed = this.reassemblyWatchdogs.get(streamId);
    if (armed !== undefined) {
      clearTimeout(armed.timer);
      this.reassemblyWatchdogs.delete(streamId);
    }
  }

  /** Connection teardown: every in-flight reassembly died with its socket. */
  private clearAllReassemblyWatchdogs(): void {
    for (const armed of this.reassemblyWatchdogs.values()) {
      clearTimeout(armed.timer);
    }
    this.reassemblyWatchdogs.clear();
  }

  // ---- Session-silence candidate -> probe -> verdict ---------------------- //

  /**
   * A symptom has fired on a session that has been in-channel SILENT for
   * {@link SESSION_SILENCE_TIMEOUT_MS}. Send one cheap unary and arm the
   * verdict timer that will decide.
   *
   * The probe is the whole point, and it is what separates this from "drop the
   * session on any slow RPC". A unary timing out on a QUIET session says
   * nothing: the silence stamp there is minutes old by construction, so
   * without a discriminator every slow resolver would cost a full session
   * rebuild - and the unary path cannot climb the reconnect ladder, so a host
   * with one wedged method would be redialled forever.
   *
   * Four gates, each load-bearing: the generation must still be current, the
   * session must be provably silent, the composition must have given us a
   * probe (`null` means this session makes no silence claims at all), and only
   * one probe may be in flight - which also means at most one verdict timer
   * per generation, so there is no double-drop path.
   */
  private raiseSilenceCandidate(generation: number, origin: string): void {
    const probeSpec = this.options.livenessProbe;
    if (probeSpec === null || this.silenceProbe !== null) {
      return;
    }
    if (
      !this.isCurrent(generation) ||
      !this.isSilentFor(SESSION_SILENCE_TIMEOUT_MS)
    ) {
      return;
    }
    const connection = this.connection;
    if (connection === null) {
      return;
    }
    const sentFrames = connection.inChannelFrames;
    // Declared before the timer so the callback can identify ITS OWN arm:
    // the field alone is not enough, because a verdict of "alive" leaves the
    // generation running and a later candidate installs a different probe.
    const verdictTimer: TimerHandle = setTimeout(() => {
      this.renderSilenceVerdict(verdictTimer, generation, sentFrames, origin);
    }, SESSION_LIVENESS_PROBE_TIMEOUT_MS);
    this.silenceProbe = { generation, sentFrames, verdictTimer };
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) probing liveness after ` +
        `${SESSION_SILENCE_TIMEOUT_MS}ms of in-channel silence (origin ${origin})`,
    );
    // The probe's OWN budget is deliberately twice the verdict's, so its
    // promise cannot reject by timeout before the verdict is in. Unkeyed and
    // with no required version: this asks whether the host answers, nothing
    // more, and a replay refusal or a version floor would turn "cannot
    // discriminate" into a pre-send rejection.
    void this.sendUnaryUntyped(
      probeSpec.method,
      probeSpec.params,
      null,
      null,
      null,
      2 * SESSION_LIVENESS_PROBE_TIMEOUT_MS,
      false,
      null,
    ).then(
      () => this.settleSilenceProbe(verdictTimer, origin, false),
      () => this.settleSilenceProbe(verdictTimer, origin, true),
    );
  }

  /**
   * The probe's promise came back. IT NEVER DECIDES ANYTHING.
   *
   * Every answer the host can give - a result of any shape, an error envelope,
   * a per-stream FATAL - has already arrived in-channel and advanced the
   * counter, so the verdict timer would find the session alive on its own. The
   * one thing this promise knows that the counter does not is that the probe
   * was never ASKED: a method the host does not advertise, an enqueue that
   * threw, a payload that would not encode. Those reject with the counter
   * unchanged, and treating them as death would condemn a healthy host for a
   * client-side fault - so they cancel the verdict instead.
   *
   * Every settle that reaches here cancels the verdict timer, and cancelling it
   * also cancels the "answered during the liveness probe" line it would have
   * written - so a probe that ends here must say so itself, or a support bundle
   * shows a probe start and nothing after it.
   */
  private settleSilenceProbe(
    verdictTimer: TimerHandle,
    origin: string,
    rejected: boolean,
  ): void {
    const probe = this.silenceProbe;
    if (probe === null || probe.verdictTimer !== verdictTimer) {
      // The verdict already ran (this is the probe's own late timeout on a
      // session judged alive), or another cause tore this generation down and
      // rejected the probe on the way past. Either way it is not ours to read.
      return;
    }
    if (!this.isCurrent(probe.generation)) {
      this.clearSilenceProbe();
      return;
    }
    if (
      rejected &&
      this.connection !== null &&
      this.connection.inChannelFrames === probe.sentFrames
    ) {
      console.info(
        `[remote-session] remote session (host ${this.options.hostId}) liveness probe could not be sent ` +
          `(origin ${origin}) - no silence verdict`,
      );
    } else {
      console.info(
        `[remote-session] remote session (host ${this.options.hostId}) liveness probe settled ` +
          `(origin ${origin}, ${rejected ? "answered-error" : "resolved"}) - no silence verdict`,
      );
    }
    this.clearSilenceProbe();
  }

  /**
   * THE verdict, and the only one: the probe's budget has elapsed and not one
   * in-channel frame has arrived since it went out - on ANY stream, from any
   * resolver. A host that has been mute for the silence window plus the probe
   * window is not slow, and the session it cannot answer is worth less than
   * the redial that replaces it.
   *
   * `not-host-evidence` deliberately: this is the CLIENT's own probe and the
   * client's own teardown. The redial's outcome is what speaks about the host -
   * a handshake timeout there is the refusal, a ready boundary clears the
   * streak.
   */
  private renderSilenceVerdict(
    verdictTimer: TimerHandle,
    generation: number,
    sentFrames: number,
    origin: string,
  ): void {
    const probe = this.silenceProbe;
    if (probe === null || probe.verdictTimer !== verdictTimer) {
      return;
    }
    // Fired, so there is nothing left to cancel - just drop the state before
    // any exit below.
    this.silenceProbe = null;
    const connection = this.connection;
    if (!this.isCurrent(generation) || connection === null || !this.isReady()) {
      console.info(
        `[remote-session] remote session (host ${this.options.hostId}) liveness verdict abandoned ` +
          `(origin ${origin}) - the session is no longer ready`,
      );
      return;
    }
    if (connection.inChannelFrames !== sentFrames) {
      console.info(
        `[remote-session] remote session (host ${this.options.hostId}) answered during the liveness probe ` +
          `(origin ${origin}, ${connection.inChannelFrames - sentFrames} frame(s) since it was sent) - no verdict`,
      );
      return;
    }
    console.warn(
      `[remote-session] remote session (host ${this.options.hostId}) is silent: no in-channel frame for ` +
        `${Date.now() - connection.lastInChannelInboundAt}ms including an unanswered liveness probe ` +
        `(origin ${origin}, ${this.pendingUnary.size} pending unary, ${this.subscriptions.size} subscription(s)) - rebuilding`,
    );
    this.handleConnectionLost(
      generation,
      "session-silent",
      "not-host-evidence",
    );
  }

  private clearSilenceProbe(): void {
    if (this.silenceProbe === null) {
      return;
    }
    clearTimeout(this.silenceProbe.verdictTimer);
    this.silenceProbe = null;
  }

  /**
   * Arms the FIRST-evidence deadline for a subscription just sent on this
   * connection. See {@link firstFrameDeadlines} for why a subscribe that is
   * never answered has no other bound.
   *
   * Validated at fire time rather than cleared exhaustively: the id may have
   * been re-keyed by a stall verdict, closed by its caller, or answered since
   * this was armed, and enumerating every one of those paths is the kind of
   * census that goes stale. The eager clears that do exist (a delivered frame,
   * a connection teardown) only keep a retired arm from sitting in the map.
   *
   * IT RE-ARMS FOR THE SILENCE THAT IS LEFT, and that is what makes the
   * deadline mean what its map doc says: "while this subscribe is unanswered,
   * watch for `SESSION_SILENCE_TIMEOUT_MS` of WHOLE-SESSION silence". A frame
   * for some other stream says nothing about whether THIS subscribe was
   * heard, so the window it interrupts has to be re-run rather than
   * abandoned. The attach's own open-ack used to be such a frame: it stamped
   * the clock microseconds AFTER this loop armed, leaving every deadline here
   * that same ε short at its first fire. `handleOpenAck` now stamps BEFORE
   * the fan-out, so that one is ordered away - but an unrelated frame
   * mid-window cannot be, which is why the re-arm and not the ordering is the
   * fix. Dropping it instead was a real hole: a host that
   * went mute right after `OPEN_ACK` had no bound left but the 15-minute
   * standing watchdog, which is the exact symptom this deadline exists to
   * close.
   *
   * `delayMs` is explicit at both call sites - the full window from
   * `openSubscription`, the remainder from the re-arm below.
   */
  private armFirstFrameDeadline(
    generation: number,
    streamId: number,
    method: string,
    delayMs: number,
  ): void {
    if (this.options.livenessProbe === null) {
      // A session with no discriminator makes no silence claims, so this timer
      // could only ever fire into a `raiseSilenceCandidate` that returns
      // immediately. Not arming it at all is what makes `livenessProbe: null`
      // inert BY CONSTRUCTION rather than merely harmless - no stray arm on a
      // host dialer's every subscribe, and nothing new for a suite that
      // identifies the reassembly watchdog by its (deliberately equal) delay.
      return;
    }
    this.clearFirstFrameDeadline(streamId);
    const timer = setTimeout(() => {
      this.firstFrameDeadlines.delete(streamId);
      if (
        !this.subscriptions.has(streamId) ||
        this.restoredStreamIds.has(streamId)
      ) {
        return;
      }
      const connection = this.connection;
      if (
        connection !== null &&
        connection.resumeNegotiated &&
        this.awaitingHostBack(connection)
      ) {
        // A resume keeps this subscribe, so its deadline has to outlive the
        // wait or a host that never answers it has no bound left afterwards.
        // Retires with the connection if the wait ends in a rebuild.
        this.armFirstFrameDeadline(
          generation,
          streamId,
          method,
          SESSION_SILENCE_TIMEOUT_MS,
        );
        return;
      }
      const remainingMs =
        connection === null
          ? 0
          : SESSION_SILENCE_TIMEOUT_MS -
            (Date.now() - connection.lastInChannelInboundAt);
      if (
        remainingMs > 0 &&
        connection !== null &&
        this.isCurrent(generation) &&
        this.isReady()
      ) {
        // INSUFFICIENT SILENCE IS THE ONLY CONDITION WORTH WAITING OUT. Every
        // other reason `raiseSilenceCandidate` would refuse is settled
        // elsewhere: a stale generation is torn down (and its map cleared), a
        // detached host has its own recovery, and a probe already in flight is
        // asking this very question for the whole session. Re-arming for those
        // would be a timer that never retires.
        this.armFirstFrameDeadline(generation, streamId, method, remainingMs);
        return;
      }
      this.raiseSilenceCandidate(generation, `subscribe:${method}#${streamId}`);
    }, delayMs);
    this.firstFrameDeadlines.set(streamId, timer);
  }

  private clearFirstFrameDeadline(streamId: number): void {
    const timer = this.firstFrameDeadlines.get(streamId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.firstFrameDeadlines.delete(streamId);
    }
  }

  /** Connection teardown: every subscribe these paced died with its socket. */
  private clearAllFirstFrameDeadlines(): void {
    for (const timer of this.firstFrameDeadlines.values()) {
      clearTimeout(timer);
    }
    this.firstFrameDeadlines.clear();
  }

  /**
   * Arms the silence check for an answer-owed outbound `STREAM_FRAME`. Mirrors
   * {@link armFirstFrameDeadline}: waits for whole-session silence of
   * `SESSION_SILENCE_TIMEOUT_MS`, re-arming for the remainder if another stream
   * spoke in the meantime, and raises the existing liveness probe when silent.
   */
  private expectStreamReply(
    connection: ActiveConnection,
    streamId: number,
    method: string,
    kind: string,
    signal: AbortSignal | undefined,
  ): void {
    if (this.options.livenessProbe === null) return;
    if (!this.outboundFrameDeadlines.has(streamId)) {
      this.armOutboundFrameDeadline(
        connection.generation,
        streamId,
        method,
        kind,
        SESSION_SILENCE_TIMEOUT_MS,
      );
      if (signal)
        this.withdrawableReplies.set(streamId, {
          stop: new AbortController(),
          remaining: 0,
        });
    }
    // A shared silence deadline remains owed while any other request waits.
    const replies = this.withdrawableReplies.get(streamId);
    if (!replies) return;
    if (!signal) {
      replies.stop.abort();
      this.withdrawableReplies.delete(streamId);
      return;
    }
    replies.remaining++;
    signal.addEventListener(
      "abort",
      () => {
        if (--replies.remaining === 0)
          this.clearOutboundFrameDeadline(streamId);
      },
      { once: true, signal: replies.stop.signal },
    );
  }

  private armOutboundFrameDeadline(
    generation: number,
    streamId: number,
    method: string,
    kind: string,
    delayMs: number,
  ): void {
    if (this.options.livenessProbe === null) {
      return;
    }
    const timer = setTimeout(() => {
      this.outboundFrameDeadlines.delete(streamId);
      if (!this.subscriptions.has(streamId)) {
        return;
      }
      const connection = this.connection;
      if (
        connection !== null &&
        connection.resumeNegotiated &&
        this.awaitingHostBack(connection)
      ) {
        this.armOutboundFrameDeadline(
          generation,
          streamId,
          method,
          kind,
          SESSION_SILENCE_TIMEOUT_MS,
        );
        return;
      }
      const remainingMs =
        connection === null
          ? 0
          : SESSION_SILENCE_TIMEOUT_MS -
            (Date.now() - connection.lastInChannelInboundAt);
      if (
        remainingMs > 0 &&
        connection !== null &&
        this.isCurrent(generation) &&
        this.isReady()
      ) {
        this.armOutboundFrameDeadline(
          generation,
          streamId,
          method,
          kind,
          remainingMs,
        );
        return;
      }
      this.clearOutboundFrameDeadline(streamId);
      this.raiseSilenceCandidate(
        generation,
        `outbound:${method}#${streamId}:${kind}`,
      );
    }, delayMs);
    this.outboundFrameDeadlines.set(streamId, timer);
  }

  private clearOutboundFrameDeadline(streamId: number): void {
    this.withdrawableReplies.get(streamId)?.stop.abort();
    this.withdrawableReplies.delete(streamId);
    const timer = this.outboundFrameDeadlines.get(streamId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.outboundFrameDeadlines.delete(streamId);
    }
  }

  private clearAllOutboundFrameDeadlines(): void {
    for (const timer of this.outboundFrameDeadlines.values()) {
      clearTimeout(timer);
    }
    this.outboundFrameDeadlines.clear();
    for (const replies of this.withdrawableReplies.values())
      replies.stop.abort();
    this.withdrawableReplies.clear();
  }

  private openSubscription(
    connection: ActiveConnection,
    stream: LogicalStream,
  ): void {
    const hostManifest = connection.hostManifest;
    if (hostManifest === null) {
      return;
    }
    if (connection.poolStreamHandshake !== null) {
      stream.recordPoolStreamHandshake(connection.poolStreamHandshake);
    }
    if (
      streamMethodIsTunnel(stream.method) &&
      !connection.tunnelStreamsSupported
    ) {
      // Refused HERE, before any SUBSCRIBE: a host that never advertised the
      // capability does not run the tunnel's per-stream window, so the typed
      // answer - naming the host as the side to upgrade - is the only honest
      // one, and it must not depend on what that host's manifest happens to
      // list.
      stream.goFatal({
        code: "INCOMPATIBLE",
        reason: `The host does not support tunnel streams ('${SESSION_CAPABILITY_TUNNEL_STREAMS}'); update the Traycer host on that machine`,
        incompatibleMethods: [
          {
            method: stream.method,
            clientCanonical: this.clientManifests.stream[stream.method] ?? null,
            hostCanonical: hostManifest.stream[stream.method] ?? null,
            blocking: "host-missing-method",
          },
        ],
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      });
      this.traffic?.end(stream.streamId, true);
      this.subscriptions.delete(stream.streamId);
      this.clearStreamReopen(stream.streamId);
      return;
    }
    const selectedClientManifest = selectConnectionManifestForPeer(
      this.options.streamRegistry,
      this.clientManifests.stream,
      hostManifest.stream,
    );
    const requiredVersion = stream.requiredSchemaVersion;
    const explicitState =
      stream.method === "epic.state.subscribe" && requiredVersion !== null;
    const hostOffer = hostManifest.stream[stream.method];
    const stateLine = explicitState
      ? selectStateSubscribeLine(
          this.options.streamRegistry,
          this.clientManifests.stream[stream.method],
          hostOffer,
          requiredVersion,
        )
      : null;
    const clientCanonical =
      stateLine?.client ?? selectedClientManifest[stream.method];
    const hostCanonical = stateLine?.host ?? hostOffer;
    const pinnedVersionSupported = explicitState
      ? stateLine !== null
      : requiredVersion === null ||
        (hostCanonical !== undefined &&
          hostCanonical.major === requiredVersion.major &&
          hostCanonical.minor >= requiredVersion.minor);
    const compat =
      stateLine !== null
        ? { ok: true as const }
        : pinnedVersionSupported
          ? checkStreamMethodCompatibility(
              this.options.streamRegistry,
              selectedClientManifest,
              hostManifest.stream,
              "client",
              stream.method,
            )
          : {
              ok: false as const,
              details: incompatibleStreamDetails(
                stream.method,
                clientCanonical,
                hostCanonical,
              ),
            };
    if (
      !compat.ok ||
      clientCanonical === undefined ||
      hostCanonical === undefined ||
      !this.poolStreamVersionSupported(
        stream.method,
        clientCanonical,
        hostCanonical,
      )
    ) {
      const details: FatalErrorDetails = compat.ok
        ? incompatibleStreamDetails(
            stream.method,
            clientCanonical,
            hostCanonical,
          )
        : compat.details;
      stream.goFatal(
        explicitState
          ? {
              ...details,
              code: STATE_STREAM_VERSION_UNAVAILABLE,
              reason: `Stream method '${stream.method}' cannot declare requested schema @${requiredVersion.major}.${requiredVersion.minor}`,
            }
          : details,
      );
      this.traffic?.end(stream.streamId, true);
      this.subscriptions.delete(stream.streamId);
      this.clearStreamReopen(stream.streamId);
      this.stallReopenedStreamIds.delete(stream.streamId);
      return;
    }
    if (!stream.mayDeclare()) {
      stream.goFatal(stateStreamNeedsSelection());
      this.traffic?.end(stream.streamId, true);
      this.subscriptions.delete(stream.streamId);
      this.clearStreamReopen(stream.streamId);
      this.stallReopenedStreamIds.delete(stream.streamId);
      return;
    }
    // No tombstone to lift here - deliberately. A tombstoned id is dead on
    // BOTH peers: the host's R-2 ingest drop covers a SUBSCRIBE too, so
    // re-subscribing one could never be answered, and an earlier draft that
    // lifted the client's own tombstone here merely made the client accept
    // frames the host would never send. Instead the retryable-FATAL branch
    // re-keys its stream to a FRESH id at the verdict, which is what keeps
    // every id this method subscribes un-tombstoned by construction - every
    // other terminal path removes its stream from `subscriptions` outright.
    // Decided before the params are read, so a method served on more than one
    // major shapes its open request for the negotiated one - the same ordering
    // the local transport uses, and the same shared derivation, so a provider
    // is never told one version while its payload is declared at another.
    const prepared = prepareStreamSubscribeRequest(
      this.options.streamRegistry,
      stream.method,
      clientCanonical,
      hostCanonical,
      stream.readParams(
        selectStreamSubscribeVersion(clientCanonical, hostCanonical),
      ),
    );
    this.traffic?.register(
      stream.streamId,
      stream.method,
      "stream",
      prepared.onWirePayload,
    );
    const onWireVersion =
      requiredVersion === null
        ? prepared.onWireVersion
        : schemaVersionSchema.parse(prepared.onWireVersion);
    stream.updateSchemaVersion(onWireVersion);
    stream.recordHandshakeMethodSupport(
      (method) =>
        checkStreamMethodCompatibility(
          this.options.streamRegistry,
          selectedClientManifest,
          hostManifest.stream,
          "client",
          method,
        ).ok,
    );
    if (this.stallReopenedStreamIds.has(stream.streamId)) {
      this.inboundTransfers.noteSubscribeQueued(
        stream.streamId,
        stream.method,
        Date.now(),
      );
    }
    this.enqueueMessage(connection, {
      type: MuxFrameType.SUBSCRIBE,
      streamId: stream.streamId,
      qos: stream.qos,
      json: {
        method: stream.method,
        schemaVersion: onWireVersion,
        params: prepared.onWirePayload,
      },
      binary: null,
    });
    const capacityStreak = this.streamCapacityStreaks.get(stream.streamId);
    if (capacityStreak !== undefined) capacityStreak.subscribedAt = Date.now();
    // EVERY subscribe, not only the stall-reopened ones below: this deadline's
    // verdict is a session-level candidate, not a stream reopen, so an
    // event-only stream with nothing to say costs at most one probe on an
    // otherwise-quiet session and is never churned through a CLOSE/resubscribe
    // cycle. On a large epic the first tile's deadline sends the probe and
    // every later one finds it in flight - one probe per attach.
    this.armFirstFrameDeadline(
      connection.generation,
      stream.streamId,
      stream.method,
      SESSION_SILENCE_TIMEOUT_MS,
    );
    if (this.stallReopenedStreamIds.has(stream.streamId)) {
      // A stall-reopened stream's resolver provably emits (the stall verdict
      // only ever follows accepted chunks), so its replacement subscribe
      // cannot be trusted to produce evidence on its own: its FIRST evidence
      // is bounded exactly as inter-chunk progress is, from the moment the
      // subscribe is sent. This is what makes the stall recovery a
      // self-sustaining loop - an expiry with zero frames re-keys and
      // re-subscribes again on the climbing per-stream backoff - and it
      // covers the reconnect-mid-loop case too, since the openAck replay of
      // a loop member passes through here as well. Every OTHER subscribe
      // stays unarmed - including a retryable-FATAL reopen, whose method may
      // legitimately emit nothing on subscribe (an event-only stream) and
      // must not be churned through zero-evidence CLOSE/resubscribe cycles;
      // the attach fan-out's silent streams have the stall diagnostic naming
      // them. The arm retires through the same evidence/verdict/close/drop
      // set as any other.
      this.armReassemblyWatchdog(this.connectGeneration, stream.streamId);
    }
  }

  /**
   * Mirrors `openSubscription`'s manifest selection and compatibility check
   * without opening a stream. A remote session has one peer manifest, so this
   * is the exact answer a fresh subscription would reach on its current
   * connection.
   *
   * Answered from {@link streamMethodCapabilityCache}, and the cache is for
   * IDENTITY, not speed. `getMethodSupport` / `getMethodSchemaVersion` are
   * read as `useSyncExternalStore` snapshots (gui-app's
   * `useStreamMethodValueForClient`), and a snapshot has to hold one identity
   * between notifications: React re-reads it after every commit, treats a
   * fresh object as a change, commits again and reads again - fifty deep and
   * it throws #185. `selectConnectionManifestForPeer` builds a new entry per
   * call, so the client-canonical half of the answer below was a new object on
   * every read whenever it won the minor comparison, which is whenever the
   * host is at least as new as this client. The Start Page renders one such
   * reader per remote host and crashed on open.
   */
  /**
   * Hands {@link RemoteSessionOptions.onNegotiatedStreamMethodVersions} the
   * version a subscribe would settle on for every method this composition's
   * registry names, omitting the ones this pairing cannot bridge.
   *
   * Every entry goes through `streamMethodCapability`, so the published map is
   * by construction the same answer `getMethodSchemaVersion` gives for this
   * session - one source, two readers. It also warms that method cache, which
   * is keyed on the very manifest object just installed.
   */
  private publishNegotiatedStreamMethodVersions(
    connection: ActiveConnection,
  ): void {
    const publish = this.options.onNegotiatedStreamMethodVersions;
    const pool = "poolUrl" in this.options;
    if (publish === undefined && !pool) {
      return;
    }
    const versions = new Map<string, SchemaVersion>();
    for (const method of Object.keys(this.options.streamRegistry)) {
      const schemaVersion = this.streamMethodCapability(method).schemaVersion;
      if (schemaVersion !== null) {
        versions.set(method, schemaVersion);
      }
    }
    if (pool) connection.poolStreamHandshake = versions;
    publish?.(this.options.hostId, versions);
  }

  private streamMethodCapability(method: string): StreamMethodCapability {
    const connection = this.connection;
    const hostManifest = connection?.hostManifest ?? null;
    if (connection === null || hostManifest === null) {
      return UNKNOWN_STREAM_METHOD_CAPABILITY;
    }
    // A tunnel listed in the manifest is still unusable without the session
    // tag: `openSubscription` refuses it before any SUBSCRIBE. Answering
    // "unsupported" here keeps every reader of this capability (the phone's
    // "Open on this phone" gate among them) in step with that refusal.
    if (streamMethodIsTunnel(method) && !connection.tunnelStreamsSupported) {
      return UNSUPPORTED_TUNNEL_STREAM_METHOD_CAPABILITY;
    }
    let cache = this.streamMethodCapabilityCache;
    if (cache === null || cache.hostManifest !== hostManifest) {
      cache = { hostManifest, byMethod: new Map() };
      this.streamMethodCapabilityCache = cache;
    }
    const cached = cache.byMethod.get(method);
    if (cached !== undefined) {
      return cached;
    }
    const computed = this.computeStreamMethodCapability(hostManifest, method);
    cache.byMethod.set(method, computed);
    return computed;
  }

  private computeStreamMethodCapability(
    hostManifest: SessionManifests,
    method: string,
  ): StreamMethodCapability {
    const selectedClientManifest = selectConnectionManifestForPeer(
      this.options.streamRegistry,
      this.clientManifests.stream,
      hostManifest.stream,
    );
    const clientCanonical = selectedClientManifest[method];
    const hostCanonical = hostManifest.stream[method];
    // Run before the pool floor below, because its guidance is what an
    // absent or unbridgeable method reports as the side to update.
    const compatibility = checkStreamMethodCompatibility(
      this.options.streamRegistry,
      selectedClientManifest,
      hostManifest.stream,
      "client",
      method,
    );
    if (
      clientCanonical === undefined ||
      hostCanonical === undefined ||
      !compatibility.ok
    ) {
      return {
        support: "unsupported",
        schemaVersion: null,
        upgradeGuidance: compatibility.ok
          ? null
          : compatibility.details.upgradeGuidance,
      };
    }
    const poolGuidance = this.poolStreamVersionGuidance(
      method,
      clientCanonical,
      hostCanonical,
    );
    if (poolGuidance !== null) {
      return {
        support: "unsupported",
        schemaVersion: null,
        upgradeGuidance: poolGuidance,
      };
    }
    // `prepareStreamSubscribeRequest` declares the older same-major minor.
    // Compatibility above proved that either canonical can be selected safely;
    // this is its payload-independent version half.
    const schemaVersion =
      clientCanonical.minor <= hostCanonical.minor
        ? clientCanonical
        : hostCanonical;
    return { support: "supported", schemaVersion, upgradeGuidance: null };
  }

  private poolStreamVersionSupported(
    method: string,
    clientCanonical: SchemaVersion,
    hostCanonical: SchemaVersion,
  ): boolean {
    return (
      this.poolStreamVersionGuidance(method, clientCanonical, hostCanonical) ===
      null
    );
  }

  /**
   * The pool's floor on a stream method, as the side to update: `null` when
   * both canonicals meet it. Judged on the HOST's canonical, because the
   * client's is the one selected to bridge that host and follows its major: a
   * pool below the floor is the one to update, and any other miss - a pool on
   * a newer major, or this client short of the floor - is this client's.
   */
  private poolStreamVersionGuidance(
    method: string,
    clientCanonical: SchemaVersion,
    hostCanonical: SchemaVersion,
  ): IncompatibilityUpgradeGuidance | null {
    if (!("poolUrl" in this.options)) return null;
    const minimum = this.options.minimumStreamVersions?.get(method);
    if (minimum === undefined) return null;
    const meetsFloor = (version: SchemaVersion): boolean =>
      version.major === minimum.major && version.minor >= minimum.minor;
    if (meetsFloor(clientCanonical) && meetsFloor(hostCanonical)) return null;
    const hostShouldUpgrade =
      !meetsFloor(hostCanonical) && isOlderVersion(hostCanonical, minimum);
    return { clientShouldUpgrade: !hostShouldUpgrade, hostShouldUpgrade };
  }

  private notifyMethodSupportListeners(): void {
    // Guarded per listener, same reason as the readiness-lost and
    // availability-recovered emitters: the `handleOpenAck` publish runs inside
    // inbound frame dispatch, whose rejection handler reads ANY throw as
    // `inbound-decode-failed` and drops the connection. A capability observer
    // that faults would therefore cost a healthy session - and would silence
    // the other observers on the way out.
    for (const listener of Array.from(this.methodSupportListeners)) {
      try {
        listener();
      } catch (error) {
        console.error("[remote-session] method-support listener threw", error);
      }
    }
  }

  private handleUnaryResponse(json: Record<string, unknown> | null): void {
    const parsed = unaryResponsePayloadSchema.safeParse(json);
    if (!parsed.success) {
      return;
    }
    const pending = this.findPendingByRequestId(parsed.data.requestId);
    if (pending === null) {
      return;
    }
    const { streamId, entry } = pending;
    this.clearPendingUnary(streamId);
    this.traffic?.end(streamId, false);
    // The response ends the exchange; the client sends nothing further here.
    this.retireOutboundSeq(streamId);
    if (parsed.data.error !== null) {
      if (parsed.data.error.code === "E_HOST_UNSUPPORTED") {
        // A pending unary is rejected on every drop, so an answer that finds
        // its entry came over the current connection.
        this.connection?.refusedMethods.set(
          entry.method,
          parsed.data.error.message,
        );
      }
      const wireError = parsed.data.error;
      const answered = HostRpcError.fromWireEnvelope(
        wireError,
        entry.requestId,
        entry.method,
      );
      if (answered.doorRefusal !== null)
        this.options.auth.door?.refused(answered.doorRefusal);
      // A transient refusal is this call's no-dispatch attestation: it may be sent again,
      // and nothing is minted for it.
      const answer =
        wireError.retryable === true
          ? new RetryableTransportError({
              code: answered.code,
              message: answered.message,
              requestId: entry.requestId,
              method: entry.method,
              fatalDetails: answered.doorRefusal ?? {
                code: wireError.code,
                reason: wireError.message,
                incompatibleMethods: null,
                upgradeGuidance: null,
                retryable: true,
              },
              doorRefusal: answered.doorRefusal,
              replaySafetyFromKey: false,
            })
          : answered;
      markTargetAnswer(answer);
      entry.reject(answer);
      return;
    }
    try {
      const decoded = decodeResponsePayloadWithContext(
        entry.methodRegistry,
        entry.clientCanonical,
        entry.hostCanonical,
        parsed.data.result,
        entry.requestId,
        entry.method,
        entry.onWireRequest,
        this.options.hostId,
      );
      entry.resolve(decoded);
    } catch (cause) {
      // The host answered success, so it ran the call; only this side could
      // not read the answer. Unlike the error envelope above, which is the
      // host's own refusal, this one is marked.
      const unreadable = asHostRpcError(cause, entry.requestId, entry.method);
      markMayHaveReachedHost(unreadable);
      entry.reject(unreadable);
    }
  }

  // ---- Host blip / peer death / drop ------------------------------------- //

  /**
   * A relay `host_detached`: the host leg went away, the client leg did not.
   *
   * Two different things are announced from this connection, and they part
   * ways here:
   *
   *  - The SOCKET stays. `host_detached` is transient - the scheduler pauses
   *    and holds its frames rather than losing them to a host-less relay - and
   *    tearing the connection down here would turn a recoverable blip into a
   *    full redial whose handshake would bank a refusal against a host that
   *    merely flapped. The REBUILD belongs to the matching `host_attached`,
   *    which is the frame that proves the host's Noise state is gone (see
   *    `onHostAttached`). `isReady()` includes `hostAttached`, so `hasReadyRemoteSession`
   *    stops counting this host the moment the flag clears; the
   *    `syncReadinessLatch()` at the end is what tells its subscribers.
   *  - The AUTHORITY SESSION goes. `announceSession` at the ready boundary told
   *    the selection authority this host has a live session, and an announced
   *    session suppresses ALL death evidence for its host and pins its lease
   *    `ready` (see `teardownConnection`). A previous version of this method
   *    kept it announced through the detach, reasoning from `isReady()` - a
   *    different consumer. The result was the silent outage: a remote host
   *    whose box lost power read `ready` in every window, refusals against it
   *    were dropped, no corpse ceiling was armed (that arms on `sessionLost`),
   *    and failover was impossible until the 15-minute standing bound - which
   *    is re-armed on every attach, so it measured from the LAST attach, not
   *    from the detach. Retracting here is what lets the authority see the
   *    host as it is; the next ready boundary re-announces under the new
   *    connect generation, exactly as it does after any redial.
   *
   * A session that negotiated resume takes {@link onResumableHostDetached}
   * instead: the same retraction, but only once the mask has expired.
   */
  private onHostDetached(generation: number): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    const connection = this.connection;
    if (
      connection !== null &&
      connection.resumeNegotiated &&
      this.phase === "ready"
    ) {
      this.onResumableHostDetached(connection);
      return;
    }
    if (connection === null || !connection.hostAttached) {
      // Already parked. The relay answers every frame sent while it has no
      // host with another `host_detached` (a Noise initiator written before
      // the park earns one), and a second pass here would report a second
      // refusal for the same absence.
      return;
    }
    connection.hostAttached = false;
    connection.scheduler.pause();
    // Before the ready boundary this frame means "there is no host to
    // handshake with": the relay sends it right after `attach_ack` when no
    // host leg is attached, and in reply to any data frame while that holds.
    // The phase timer that would otherwise fire (`handshake-timeout`,
    // `open-ack-timeout`) did two jobs — tell the authority the host refused,
    // and redial. The first is kept, the second is not: the socket PARKS
    // exactly as it does after a mid-session detach, and `host_attached` —
    // sent from the one site that knows the host is back — rebuilds it.
    // Redialling instead (15 s timeout, 1–30 s backoff, repeat) cost one
    // host's clients 16,891 attaches on 2026-09-24, each minting a grant and
    // waking the relay object, for a host that was simply off.
    //
    // A parked pre-ready connection is a state the rest of this file did not
    // have before, and four things that the phase timer used to bound have to
    // be bounded here instead (see `isParkedBeforeReady`):
    //
    //  - **Evidence keeps its cadence.** The authority confirms a host dead
    //    on a STREAK of refusals, not one, and this connection never reaches
    //    ready, so no retraction arms the corpse ceiling either. The park
    //    timer re-reports a refusal every handshake-timeout interval for as
    //    long as the park lasts — the same signal, at the same rate, the
    //    redial loop produced, minus the attaches. Provenance is the
    //    timeout's: the relay's word about its own host leg is
    //    host-transport-plane evidence. It goes out as `host-absent`, the
    //    refusal that says the host is not connected at all, which the
    //    authority may act on at once for a host that has never served.
    //  - **RPC callers do not hang.** `sendUnary` parks in
    //    `awaitReadyBoundary` with no timer of its own; the pre-send
    //    retryable failure a refused attach promised them is settled here,
    //    and a call made while parked is refused at once (`sendUnaryUntyped`).
    //  - **The relay leg stays authenticated.** The re-auth loop is armed at
    //    `handleOpenAck`, which this connection will not reach; without it
    //    the relay's 60-minute client deadline would close the leg and force
    //    the very redial the park removes.
    //  - **The standing watchdog is not the exit.** A park entered during
    //    `opening` has seen one host frame (the Noise responder), and that
    //    frame armed the 15-minute host-standing watchdog. The watchdog is a
    //    claim about a host that has stopped SPEAKING; this host has been
    //    declared ABSENT by the relay, and the parked-refusal cadence above is
    //    the evidence that absence produces. Left armed, it would lapse at 15
    //    minutes, fail the connection and restart the redial loop. The
    //    ready-phase park below keeps its watchdog on purpose (§9 of
    //    REMOTE-TRANSPORT.md: a client that missed the detach has no other
    //    exit); that costs one redial per detach, after which the redial
    //    parks here, where nothing re-arms it.
    //  - The handshake continuation, `forceReconnect` and `runClientReauth`
    //    each consult the parked state at their own site.
    if (
      (this.phase === "handshaking" || this.phase === "opening") &&
      !this.parkBeforeReady(generation, connection)
    ) {
      return;
    }
    this.markStreamsReconnecting(null);
    // A park before ready moves only when something outside changes (the
    // host attaches, a caller forces a redial, the socket drops): a wait for
    // the streams. A ready connection's detach is not: its streams are held.
    if (this.isParkedBeforeReady()) this.notifyBackoffEntered();
    this.takeHostDownEdge();
  }

  /**
   * Parks an attached leg that has no host before the ready boundary (see
   * {@link onHostDetached}). False when the refusal it reports retired the
   * session or its connection, and the caller stops.
   */
  private parkBeforeReady(
    generation: number,
    connection: ActiveConnection,
  ): boolean {
    // The host that would answer this handshake is gone with its Noise
    // state, and every exit from this park builds a new connection, so the
    // one-time secrets and keys go now rather than when the park ends.
    connection.channelRetired = true;
    connection.channel.wipe();
    this.clearPhaseTimer();
    this.clearStandingTimer();
    this.reportParkedRefusal(generation);
    // The report above can retire this session (see `reportParkedRefusal`).
    if (this.isClosed() || this.connection !== connection) {
      return false;
    }
    this.failReadyWaitersHostDetached();
    if (this.dialDemand?.read() === "background") {
      this.suspendAbsentFeed();
      return false;
    }
    if (this.reauthTimer === null) {
      this.startReauthLoop();
    }
    return true;
  }

  /**
   * The session half of a detach: everything the host leaving means for the
   * session, whichever path got here. The streams are the caller's call (see
   * {@link onResumableHostDetached}).
   */
  private takeHostDownEdge(): void {
    this.retractSession(false);
    // A detach is a DOWN edge even though the socket survives, so the two
    // things every other loss edge does through `handleConnectionLost` have to
    // happen here too - this path does not reach that funnel.
    //
    // The probation timer especially: it is a claim about SUSTAINED HEALTH,
    // and a host that is absent is not healthy. Left armed it would fire mid
    // detach and reset the ladder to rung 0 - so a host whose uplink flaps on
    // a period longer than the probation window would have every failure
    // after its return redialled immediately, which is the exact behaviour the
    // window exists to prevent.
    this.clearStableResetTimer();
    // The stall diagnostic reads "no restore evidence" as a fact about the
    // stream; with the host absent that silence is the HOST's, so the line
    // would misattribute. The reattach path arms a fresh window.
    this.clearRestoreStallTimer();
    this.noteConnectionLost();
    // `isReady()` includes `hostAttached`, so it is already false here - this
    // is what tells anyone.
    this.syncReadinessLatch();
  }

  /**
   * A `host_detached` on a session that negotiated resume, in any of its
   * states. A second detach during a resume cancels the exchange and lands
   * back where the first one left the session: inside the original mask, or
   * down. A session that never saw a detach starts both clocks here.
   */
  private onResumableHostDetached(connection: ActiveConnection): void {
    if (connection.detachedAt === null) {
      connection.detachedAt = Date.now();
      this.armHoldTimer(connection);
    }
    this.cancelResumeExchange(connection);
    this.holdForHostBack(connection);
    // A same-session claim may have attached just before the host left.
    // Its cancelled exchange can no longer release the permit on resume.
    if (
      this.connection === connection &&
      !connection.relinking &&
      this.dialInProgress
    ) {
      this.finishDial();
    }
  }

  /**
   * Starts the mask on a live session: the same state whichever leg went,
   * because either way nothing crosses until an exchange completes. A session
   * already held keeps the deadlines it has.
   */
  private holdForHostBack(connection: ActiveConnection): void {
    if (!connection.hostAttached) {
      return;
    }
    connection.hostAttached = false;
    connection.scheduler.pause();
    connection.masked = true;
    connection.maskDeadlineAt = Date.now() + RESUME_MASK_MS;
    this.armMaskTimer(connection);
    // The silence verdict reads a mute host as a dead session, and this one
    // has been declared absent. The stall line would blame the streams.
    this.clearSilenceProbe();
    this.clearRestoreStallTimer();
  }

  /**
   * Ends the mask. A resume exchange in progress keeps readiness as it was, so
   * the timer does nothing then and the deadline is read again if the exchange
   * is cancelled; the exchange is bounded by `RESUME_ACK_MS` either way.
   */
  private armMaskTimer(connection: ActiveConnection): void {
    this.clearMaskTimer();
    this.maskTimer = setTimeout(() => {
      this.maskTimer = null;
      if (
        this.connection === connection &&
        connection.resumeExchange === null
      ) {
        this.expireMask(connection);
      }
    }, RESUME_MASK_MS);
  }

  /**
   * The down edge of a session that can still resume: retraction, the corpse
   * ceiling, readiness false. Status tells the truth here, so streams turn
   * `reconnecting`, but as `"held"`, because nothing about the subscription is
   * lost: the host keeps it and its frames continue in order after a resume. A
   * plain `reconnecting` would tell a consumer to reset for a snapshot that
   * would never come. Held ends in `"continued"` on the resumed edge, or in a
   * plain `reconnecting` when the session is really going to rebuild: the
   * rebuild itself, or the hold passing ({@link armHoldTimer}).
   */
  private expireMask(connection: ActiveConnection): void {
    connection.masked = false;
    for (const stream of this.subscriptions.values()) {
      stream.notifyHeld();
    }
    this.takeHostDownEdge();
    if (this.isCurrent(connection.generation) && this.isParkedAfterReady()) {
      this.reportParkedRefusal(connection.generation);
    }
  }

  /**
   * The bound on `"held"`: past `RESUME_HOLD_MS` the host has discarded its
   * side, so the only way back is a rebuild, and a stream must stop claiming
   * otherwise even if the host never returns to trigger one. An exchange in
   * progress may still prove otherwise, and so may a claim still being dialed,
   * so the timer leaves both alone. {@link cancelResumeExchange} reads the
   * deadline if an exchange does not complete, and a claim that fails to find
   * the session rebuilds, which turns the streams itself.
   */
  private armHoldTimer(connection: ActiveConnection): void {
    this.clearHoldTimer();
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      if (
        this.connection === connection &&
        connection.resumeExchange === null &&
        !connection.relinking
      ) {
        connection.streamsReset = true;
        this.markStreamsReconnecting(null);
      }
    }, RESUME_HOLD_MS);
  }

  private holdHasPassed(connection: ActiveConnection): boolean {
    return (
      connection.detachedAt !== null &&
      Date.now() - connection.detachedAt >= RESUME_HOLD_MS
    );
  }

  /**
   * Starts a resume exchange: stop sealing, let what is already moving finish,
   * then state this side's count. Nothing inbound is read past the drain, so
   * the count cannot miss a frame still decrypting, which the host would then
   * resend and this side would dispatch twice. Frames arriving from here on
   * are not counted at all (see `startedExchanges`).
   */
  private beginResumeExchange(
    generation: number,
    connection: ActiveConnection,
  ): void {
    connection.scheduler.pause();
    this.clearParkTimer();
    this.clearSilenceProbe();
    this.clearResumeAckTimer();
    connection.startedExchanges += 1;
    const exchange: ResumeExchange = {
      id: connection.startedExchanges,
      answered: false,
    };
    connection.resumeExchange = exchange;
    void Promise.all([
      connection.inboundTail,
      connection.scheduler.writeSettled(),
    ])
      .then(() => this.sendResume(generation, connection, exchange))
      .catch(() => {
        if (connection.resumeExchange === exchange) {
          this.handleConnectionLost(
            generation,
            "resume-send-failed",
            "host-transport-plane",
          );
        }
      });
  }

  private async sendResume(
    generation: number,
    connection: ActiveConnection,
    exchange: ResumeExchange,
  ): Promise<void> {
    if (!this.isCurrent(generation) || connection.resumeExchange !== exchange) {
      return;
    }
    const sealed = await connection.channel.encrypt(
      encodeResumeFrame(connection.ledger.received, exchange.id),
    );
    if (!this.isCurrent(generation) || connection.resumeExchange !== exchange) {
      return;
    }
    const result = connection.socket.sendOperation(sealed, "resume", null);
    if (result === "withheld") return this.writeWithheld(generation);
    if (result === "failed") {
      this.handleLegLost(
        generation,
        "resume-send-failed",
        "host-transport-plane",
      );
      return;
    }
    this.resumeAckTimer = setTimeout(() => {
      this.resumeAckTimer = null;
      this.handleConnectionLost(
        generation,
        "resume-ack-timeout",
        "host-transport-plane",
      );
    }, RESUME_ACK_MS);
  }

  /**
   * Leaves the exchange without completing it. Inbound stays gated: anything
   * the host sent for the cancelled round is resent for the next one.
   */
  private cancelResumeExchange(connection: ActiveConnection): void {
    if (connection.resumeExchange === null) {
      return;
    }
    connection.resumeExchange = null;
    this.clearResumeAckTimer();
    // Ends the gap replay if the answer had already landed.
    connection.scheduler.pause();
    if (connection.masked && Date.now() >= connection.maskDeadlineAt) {
      this.expireMask(connection);
    }
    if (this.holdHasPassed(connection) && !connection.relinking) {
      connection.streamsReset = true;
      this.markStreamsReconnecting(null);
    }
    if (
      this.isCurrent(connection.generation) &&
      this.isParkedAfterReady() &&
      this.parkTimer === null
    ) {
      if (this.reportedParkId === null) {
        this.reportParkedRefusal(connection.generation);
      } else {
        this.armParkTimer(connection.generation);
      }
    }
  }

  /**
   * The host's RESUME. An answer to any other attempt is ignored: a restart or
   * a cancel stranded it, and whatever follows it is still discarded.
   *
   * The answer opens inbound and starts the gap replay, and nothing else: the
   * outage lasts until {@link completeResume}, so a detach during the replay
   * lands where a detach during the wait does.
   */
  private onHostResume(
    generation: number,
    connection: ActiveConnection,
    frame: MuxFrame,
  ): void {
    const exchange = connection.resumeExchange;
    if (exchange === null) {
      return;
    }
    const resume = parseResumeFrame(frame);
    if (resume === null) {
      this.handleConnectionLost(
        generation,
        "malformed-resume",
        "host-transport-plane",
      );
      return;
    }
    if (resume.attempt !== exchange.id || exchange.answered) {
      return;
    }
    const { received } = resume;
    const gap = connection.ledger.gapFrom(received);
    if (gap.kind === "unrecoverable") {
      this.handleConnectionLost(
        generation,
        "resume-gap-unrecoverable",
        "not-host-evidence",
      );
      return;
    }
    connection.ledger.trimReceived(received);
    connection.withdrawable.prune(connection.ledger);
    this.pruneStateDeclarationWrites(connection);
    this.clearResumeAckTimer();
    exchange.answered = true;
    connection.admittedExchanges = exchange.id;
    // writeSettled has left at most one uncounted start after the retained
    // run. It stays on the connection until attempted, even if replay pauses.
    const tail = connection.start;
    let offset = 0;
    connection.scheduler.resumeAfterResend(
      tail === null ? gap.frames : [...gap.frames, tail.plaintext],
      (muxFrame, reportSent) => {
        const position = offset++;
        return this.writeResentFrame(
          generation,
          muxFrame,
          received + position,
          reportSent,
          exchange,
          position === gap.frames.length ? tail : null,
        );
      },
      () => this.completeResume(connection, gap.frames.length),
    );
  }

  /** The gap is resent and the pause is over: the outage ends here. */
  private completeResume(
    connection: ActiveConnection,
    resentFrames: number,
  ): void {
    const resumedFromDown = !connection.hostAttached && !connection.masked;
    this.clearMaskTimer();
    this.clearHoldTimer();
    this.clearParkTimer();
    connection.resumeExchange = null;
    connection.masked = false;
    connection.detachedAt = null;
    connection.hostAttached = true;
    // An in-mask claim restores the leg without emitting a readiness edge.
    this.finishDial();
    // Every host frame so far was stamped while the host still read as away.
    this.armStandingTimer();
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) resumed ` +
        `(${resentFrames} frame(s) resent${resumedFromDown ? ", from down" : ""})`,
    );
    if (resumedFromDown) {
      this.takeResumedEdge(connection);
      this.endPark(this.takeReportedPark());
    } else if (this.stableResetTimer === null) {
      // A relink stood the probation down without the session going down.
      this.armStableResetTimer();
    }
    // From down or inside the mask, the host is back: whatever waited for it
    // to be attached, rather than for the session to be ready, waits no more.
    this.emitHostAttached();
  }

  /**
   * The way back to ready from `down`: the work `maybeReachReadyBoundary` does,
   * on the same generation, with held streams told the subscription went on
   * rather than re-subscribed (see {@link expireMask}).
   *
   * A fresh attempt id and session id per edge, because the authority
   * de-duplicates by both, and a reused id would swallow the success that
   * clears this host's death streak.
   */
  private takeResumedEdge(connection: ActiveConnection): void {
    this.resumedEdges += 1;
    const edge = `${this.connectGeneration}-resumed-${this.resumedEdges}`;
    this.armStableResetTimer();
    this.connectionLostAt = 0;
    this.evidence?.dialSuccess(
      this.options.hostId,
      `${this.evidenceScope}#${edge}`,
      connection.hostInstanceId,
    );
    this.announceSession(
      `${this.evidenceScope}:s${edge}`,
      connection.hostInstanceId,
    );
    for (const stream of this.subscriptions.values()) {
      stream.notifyContinued();
    }
    this.emitAvailabilityRecovered();
  }

  /**
   * A frame the gate discarded. The one kind still read is a session FATAL:
   * a host that refuses the resume says so here, in place of its RESUME, and
   * waiting out the ack timer would only delay the rebuild. Any fatal becomes
   * a rebuild rather than today's verdict, because a verdict that still stands
   * is repeated on the fresh session.
   */
  private onDiscardedFrame(
    generation: number,
    connection: ActiveConnection,
    frame: MuxFrame,
  ): void {
    if (
      frame.type !== MuxFrameType.FATAL ||
      frame.streamId !== SESSION_CONTROL_STREAM_ID
    ) {
      return;
    }
    const parsed = fatalPayloadSchema.safeParse(
      connection.reassembler.accept(frame)?.json,
    );
    let provenance: ConnectionLossProvenance = "host-transport-plane";
    if (parsed.success) {
      const details = parsed.data.details;
      this.reportRestartIntentIfPresent(details);
      provenance = this.reportFinalStopIfMatched(connection, details)
        ? "not-host-evidence"
        : sessionFatalProvenance(details);
    }
    this.handleConnectionLost(generation, "resume-refused", provenance);
  }

  /**
   * True while nothing should be expected from the host: it has left, or a
   * resume exchange owns the wire. Every liveness verdict stands down for it.
   */
  private awaitingHostBack(connection: ActiveConnection): boolean {
    return !connection.hostAttached || connection.resumeExchange !== null;
  }

  private logResumeGap(report: ResumeGapReport): void {
    // Console on purpose, as the dial-failure log: shared transport code with
    // no logger seam. Counts only.
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) resume gap: ` +
        `received=${report.received} sent=${report.sent} oldest=${report.oldest} ` +
        `gapFrames=${report.gapFrames} gapBytes=${report.gapBytes} ` +
        `ringFrames=${report.ringFrames} ringBytes=${report.ringBytes} ` +
        `recoverable=${report.recoverable}`,
    );
  }

  private onHostAttached(generation: number): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    const connection = this.connection;
    if (connection === null) {
      return;
    }
    if (this.phase === "connecting" || connection.relinking) {
      // This socket's own `attach_ack` has not landed yet, so there is no
      // Noise session to be stale - and the relay sends `attach_ack` for a
      // client leg synchronously before any `host_attached` reaches it, so
      // this branch is a guard rather than a case. Should the order vary, the
      // ack acts on the latest presence before it: an attach after an early
      // detach marks the host present again, so the ack starts the handshake
      // rather than parking on an absence the relay has already ended.
      if (this.phase === "connecting" && !connection.hostAttached) {
        connection.hostAttached = true;
        connection.scheduler.resume();
      }
      return;
    }
    // Resume needs a host that said it holds sessions, a detach young enough
    // that it still does, and streams still waiting to continue. Past the hold
    // a RESUME could only fail, and after a reset it would continue
    // subscriptions whose consumers wait on a snapshot, so the rebuild below
    // is the way back in both.
    if (
      connection.resumeNegotiated &&
      this.phase === "ready" &&
      !this.holdHasPassed(connection) &&
      !connection.streamsReset
    ) {
      this.beginResumeExchange(generation, connection);
      return;
    }
    // Otherwise a `host_attached` is PROOF the responder this session was built
    // against no longer exists. The host discards ALL Noise state on any uplink
    // close (`teardownAllSessions`, host-side) and the relay emits this frame
    // from exactly one site, the host's re-attach, precisely so a client re-runs
    // its E2E handshake. That is true whether or not this client ever saw the
    // matching `host_detached`: a client that missed it is left holding a
    // channel whose responder is gone, and its only exit today is the 15-min
    // standing watchdog - which the relay's own control frames kept re-arming.
    //
    // So there is no "still attached, nothing to do" case, and no
    // `armStandingTimer()` here: the drop below clears that timer through
    // `teardownConnection` and the redial's open-ack arms a fresh one. A
    // rebuild during `handshaking`/`opening` replaces that phase's 15s
    // timeout - which lands as a REFUSAL - with an immediate, honest re-attach.
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) rebuilding on relay host_attached ` +
        `(interrupted phase ${this.phase})`,
    );
    this.rebuildAfterRelayChange(generation, "host-reattached");
  }

  /**
   * The relay announced a new host leg or closed this leg for Suspend/Stop.
   * Both invalidate the handshake. An ordinary failure of the replacement
   * attach still takes its usual backoff rung.
   */
  private rebuildAfterRelayChange(
    generation: number,
    cause: "host-reattached" | "peer-gone:suspended",
  ): void {
    const lostAttempt = `${this.dialAttemptId(generation)}-lost`;
    const endedPark = this.takeReportedPark();
    this.finishDial();
    this.dropConnection(cause, null, false, null);
    // A replacement started inside a suspension-loss listener also serves any
    // Retry issued by that notification. Its own later failure uses normal backoff.
    if (
      cause === "peer-gone:suspended" &&
      this.connectGeneration !== generation &&
      this.pendingForceGeneration === this.connectGeneration
    ) {
      this.pendingForceGeneration = null;
    }
    this.syncReadinessLatch();
    this.reportEvidenceOutcome(lostAttempt, "indeterminate");
    this.endPark(endedPark);
    if (this.isClosed() || generation !== this.connectGeneration) return;
    if (cause === "peer-gone:suspended") {
      const observed =
        "hasObserver" in this.options && this.options.hasObserver !== undefined
          ? this.options.hasObserver()
          : this.availabilityRecoveredListeners.size > 0;
      if (
        !observed &&
        this.subscriptions.size === 0 &&
        this.pendingForceGeneration !== generation
      ) {
        return;
      }
    }
    this.beginConnectGuarded();
  }

  private onPeerGone(generation: number, reason: RelayKillReason): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    if (reason === "revoked") {
      this.goTerminalFatal(
        {
          code: "UNAUTHORIZED",
          reason: "Host access was revoked",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
        null,
      );
      return;
    }
    if (reason === "suspended") {
      this.rebuildAfterRelayChange(generation, "peer-gone:suspended");
      return;
    }
    const provenance = relayKillProvenance(reason);
    if (provenance === "not-host-evidence" && reason !== "session_reset") {
      // A relay policy kill can be congestion (for example, the relay's
      // client-leg buffer limit), not an authorization verdict. Future relay
      // kill reasons are conservatively treated the same way: retry them, but
      // never redial an unknown overloaded session at the ordinary 1s rung.
      // The two known non-congestion losses retain their regular schedule.
      // Keep this in the existing reconnect state machine; only its entry rung
      // differs.
      //
      // `session_reset` is the one known reason that is NEITHER: the host
      // asked for a re-handshake because it can no longer serve this Noise
      // session, which means it is alive and waiting. The cap exists for kills
      // whose cause may repeat under load; here the cause is spent the moment
      // we redial, so the ordinary rung applies. Provenance is unchanged -
      // still `not-host-evidence`, still `indeterminate`.
      this.raiseReconnectBackoffToMax();
    }
    // The cause is logged, closes the leg and becomes the next dial's `prev`,
    // so it names the reason only from the known set.
    this.handleConnectionLost(
      generation,
      `peer-gone:${relayKillReasonForCause(reason)}`,
      provenance,
    );
  }

  /**
   * Any transport loss → drop the connection and full-resume from backoff.
   *
   * `provenance` is REQUIRED, and is the whole reason this parameter exists:
   * the funnel is shared by losses that are host evidence and losses that are
   * not, and before it was threaded here every caller was laundered into a
   * confirmed refusal on the way past. A required argument makes the census
   * mechanical - a new caller cannot reach this funnel without stating which
   * kind of loss it is.
   */
  private handleConnectionLost(
    generation: number,
    cause: string,
    provenance: ConnectionLossProvenance,
  ): void {
    this.handleConnectionLostWithRetryCause(
      generation,
      cause,
      provenance,
      null,
      null,
    );
  }

  /**
   * {@link handleConnectionLost} for a loss the host EXPLAINED: `retryCause` is
   * the retryable session fatal that caused it, published to every stream on
   * the `reconnecting` transition this loss causes (see `StatusChangeHandler`).
   * Its one caller is `handleSessionFatal`; every other loss goes through
   * `handleConnectionLost`, which has no cause to give.
   */
  private handleConnectionLostWithRetryCause(
    generation: number,
    cause: string,
    provenance: ConnectionLossProvenance,
    retryCause: FatalErrorDetails | null,
    updateRefusedWaiters: ReadonlySet<ReadyWaiter> | null,
  ): void {
    if (!this.isCurrent(generation) || this.phase === "closed") {
      return;
    }
    const lostAttempt = `${this.dialAttemptId(generation)}-lost`;
    // Read before the drop clears it. A claim dial rides the admitted
    // connection's record, so `relinking` is what tells its failure apart.
    const lost = this.connection;
    const armedBy: WaitArmedBy =
      lost !== null && lost.admitted && !lost.relinking
        ? "admitted-loss"
        : "failed-dial";
    const endedPark = this.takeReportedPark();
    this.dropConnection(cause, retryCause, false, updateRefusedWaiters);
    this.syncReadinessLatch();
    this.redialAfterLoss(generation, lostAttempt, cause, provenance, armedBy);
    this.endPark(endedPark);
  }

  /** Arms the next dial and says what the loss meant for the host. */
  private redialAfterLoss(
    generation: number,
    lostAttempt: string,
    cause: string,
    provenance: ConnectionLossProvenance,
    armedBy: WaitArmedBy,
  ): void {
    const retryInMs = this.scheduleReconnectForFailedGeneration(
      generation,
      "backoff",
      armedBy,
      "transport",
    );
    this.dialFailures.recordFailure({ cause, context: "", retryInMs });
    // THE host-plane funnel: every relay-socket close, Noise/handshake
    // rejection, `peer_gone`, and phase timeout arrives here. This is the one
    // site in the remote loop that observes the HOST rather than the cloud, so
    // it is the one that produces confirmed refusals. `dropConnection` above
    // has already retracted the announced session, so the refusal is not
    // suppressed by liveness that no longer exists.
    //
    // ...but only for losses that ARE host evidence. A caller-requested
    // reconnect and a missing local bearer both arrive here too, and neither
    // is a statement about the host: the durable rule is that
    // `confirmed-refusal` requires evidence from the HOST's transport plane,
    // and a client's own teardown request is self-evidence. Reporting those as
    // refusals let three app-driven reconnects reach the confirmed-death
    // streak on a host that never stopped answering - the false-Offline class
    // invariant 5 exists to prevent, reintroduced from inside the client.
    //
    // Its own attempt id, NOT the generation's: a generation that reached
    // ready already reported success under `#<generation>`, and the authority
    // deduplicates by attempt id - so reusing it would swallow the very first
    // refusal after a live session died, the most common death there is. A
    // subsequent veto during relink belongs to that same loss and leaves
    // its redial in place.
    this.reportEvidenceOutcome(
      lostAttempt,
      provenance === "not-host-evidence"
        ? "indeterminate"
        : provenance === "relay-before-open"
          ? provenance
          : "refusal",
    );
  }

  /**
   * This client's own leg went: a socket close or error, a failed send, a
   * caller's reconnect, a claim dial's timeout. With a claim to make the session
   * outlives it; without one this is any other loss. Only these claim again: a
   * failure of the session itself takes {@link handleConnectionLost}, which
   * ends a relink too, because resuming past it would lose or repeat frames.
   */
  private handleLegLost(
    generation: number,
    cause: string,
    provenance: ConnectionLossProvenance,
  ): void {
    const connection = this.connection;
    if (this.isCurrent(generation) && connection !== null) {
      if (connection.relinking) {
        this.onClaimDialFailed(generation, connection, cause, provenance);
        return;
      }
      if (this.canRelink(connection)) {
        this.enterRelinking(generation, connection, cause, provenance);
        return;
      }
    }
    this.handleConnectionLost(generation, cause, provenance);
  }

  /**
   * {@link handleLegLost} for a loss whose redial is due now: the scheduler it
   * reaches pulls the rung it armed to zero before classifying the wait. A
   * loss that armed nothing still pulls whatever wait stands, as before.
   */
  private loseLegRedialingNow(
    generation: number,
    cause: string,
    provenance: ConnectionLossProvenance,
    reason: string,
  ): void {
    const intent: ImmediateRedial = { generation, reason, spent: false };
    const previous = this.immediateRedial;
    this.immediateRedial = intent;
    try {
      this.handleLegLost(generation, cause, provenance);
    } finally {
      this.immediateRedial = previous;
    }
    if (!intent.spent) {
      this.pullRedialToNow(reason);
    }
  }

  /**
   * Once the streams have been told to reset, the way back is a rebuild, as
   * {@link onHostAttached} takes: a claim that found the session would
   * continue subscriptions whose consumers wait on a snapshot. A hold that
   * passed without a reset (an exchange or a claim in progress) still claims.
   */
  private canRelink(connection: ActiveConnection): boolean {
    return (
      this.phase === "ready" &&
      connection.resumeNegotiated &&
      connection.relayClaim !== null &&
      !connection.streamsReset
    );
  }

  /**
   * Keeps the session and leaves the leg: the mask starts or continues, and
   * the next dial claims the session back. No hold starts here, because only
   * the claim can tell whether the session is still there. Nothing is retracted
   * here: inside the mask the session has not gone down, and past it the down
   * edge has already run.
   */
  private enterRelinking(
    generation: number,
    connection: ActiveConnection,
    cause: string,
    provenance: ConnectionLossProvenance,
  ): void {
    connection.relinking = true;
    if (this.traffic !== null && connection.socket.hasOpened()) {
      this.traffic.connectionLost();
    }
    this.leaveLeg(connection);
    const endedPark = this.takeReportedPark();
    this.clearParkTimer();
    this.clearReauthTimer();
    this.clearStandingTimer();
    this.clearStableResetTimer();
    this.cancelResumeExchange(connection);
    this.holdForHostBack(connection);
    this.armOpeningBudget(connection);
    this.redialAfterLoss(
      generation,
      `${this.dialAttemptId(generation)}-lost`,
      cause,
      provenance,
      "admitted-loss",
    );
    this.endPark(endedPark);
  }

  /**
   * The bound on a relink for a stream that has not opened. A relink arms no
   * hold, and its claim mints may keep failing (signed out, an authn outage)
   * with nothing else ending it, so whatever waits on such a stream's first
   * frame (a tunnel's `accept`, a started cleanup's summary) would wait with
   * no bound. Past `RESUME_HOLD_MS` those streams hear a plain `reconnecting`
   * instead (see `LogicalStream.notifyRetrying`). Streams that have opened
   * keep waiting on the claim: a resume continues them, and a rebuild turns
   * them itself.
   */
  private armOpeningBudget(connection: ActiveConnection): void {
    this.clearOpeningBudgetTimer();
    connection.openingBudgetSpent = false;
    this.openingBudgetTimer = setTimeout(() => {
      this.openingBudgetTimer = null;
      if (this.connection !== connection || !connection.relinking) {
        return;
      }
      connection.openingBudgetSpent = true;
      for (const stream of this.subscriptions.values()) {
        stream.notifyRetrying(null, null);
      }
    }, RESUME_HOLD_MS);
  }

  /** Gives a leg up without giving the session up; see the close code. */
  private leaveLeg(connection: ActiveConnection): void {
    const end = connection.legEnd ?? {
      code: RELAY_RELINK_CLOSE_CODE,
      reason: RELAY_RELINK_CLOSE_REASON,
    };
    // This leg has now ended, whichever of the two ended it, and the socket
    // below is gone. Recorded so a teardown that reaches this connection
    // before the next dial replaces it reports THIS - the close that happened
    // - rather than synthesizing a 1000 for a socket that cannot take one.
    connection.legEnd = end;
    this.recordReplacedLeg(connection.legAttached, end);
    connection.socket.close(RELAY_RELINK_CLOSE_CODE, RELAY_RELINK_CLOSE_REASON);
  }

  /**
   * Records how the leg being left ended, as the `prev` of every later dial.
   * The sole write of {@link replacedLeg}, so the rule lives in one place.
   *
   * Only a leg that ATTACHED may move it. `prev` is the relay's measurement of
   * how the leg that CARRIED a session was lost, and a dial that never reached
   * its ack carried nothing - so it has nothing to report, and reporting its
   * own dial failure instead overwrites the one close the measurement is for.
   * Those dials come in numbers: a refused claim walks the whole ladder, and
   * every rung arrives here through {@link leaveLeg} or the teardown. Without
   * this gate the first failed redial after a lost live leg replaced its close
   * with `4005:relay-socket-error`, and every dial after that - the next claim,
   * and the fresh attach once the session is gone - reported that instead of
   * the close that ended the session's leg.
   *
   * So the value SURVIVES any number of failed claim and redial dials, and is
   * replaced only by the end of the next leg that attached.
   *
   * `attached` rather than a connection because the leg being left does not
   * always have one: a leg between connections, mid-adoption, is attached by
   * construction (see the teardown).
   */
  private recordReplacedLeg(attached: boolean, end: RelayLegEnd): void {
    if (!attached) {
      return;
    }
    this.replacedLeg = end;
  }

  /**
   * A claim dial that did not reach its ack walks the ladder and claims again
   * with the same key: the relay may have spent the row on a leg this client
   * never heard from, and the key is what claims it back from that leg.
   */
  private onClaimDialFailed(
    generation: number,
    connection: ActiveConnection,
    cause: string,
    provenance: ConnectionLossProvenance,
  ): void {
    connection.activeClaimDial = null;
    this.clearPhaseTimer();
    this.leaveLeg(connection);
    this.redialAfterLoss(
      generation,
      `${this.dialAttemptId(generation)}-lost`,
      cause,
      provenance,
      "failed-dial",
    );
  }

  /**
   * The claim's answer. The same sid means the relay kept the session, so it
   * goes on through a resume exactly as after `host_attached`. Any other sid is
   * a fresh attach: the session is gone, and the leg just opened carries its
   * rebuild.
   */
  private onRelinkAck(
    generation: number,
    connection: ActiveConnection,
    sid: number,
    resumeKey: string | null,
  ): void {
    this.clearPhaseTimer();
    this.clearOpeningBudgetTimer();
    connection.relinking = false;
    connection.activeClaimDial = null;
    connection.legAttached = true;
    if (sid !== connection.relayClaim?.sid) {
      this.adoptFreshLeg(generation, connection, sid, resumeKey);
      return;
    }
    this.reattachMarks.attachAckAt = Date.now();
    this.pendingForceGeneration = null;
    this.startReauthLoop();
    this.beginResumeExchange(generation, connection);
  }

  /**
   * Today's rebuild, on the leg that is already attached rather than a second
   * one: the old session is discarded here, in the ack's own turn, and the leg
   * goes into a new connection once its Noise channel exists. An ordinary
   * attach has no such gap, its channel being ready before the dial, so
   * whatever the relay says meanwhile is held in arrival order and delivered
   * after the ack it follows.
   */
  private adoptFreshLeg(
    generation: number,
    connection: ActiveConnection,
    sid: number,
    resumeKey: string | null,
  ): void {
    const dial = this.dial;
    if (dial.kind !== "relay") {
      return;
    }
    const { socket, attachGrant, attachGrantExpiresAt } = connection;
    const lostAttempt = `${this.dialAttemptId(generation)}-lost`;
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) rebuilding: the relay no longer holds this session`,
    );
    this.dropConnection("relink-fresh-session", null, true, null);
    // The rejections and status changes above reach consumers, who may close.
    if (this.isClosed()) {
      socket.close(1000, "closed-by-caller");
      return;
    }
    const adopted: AdoptingLeg = { socket, events: [], legEnd: null };
    this.adoptingLeg = adopted;
    const nextGeneration = ++this.connectGeneration;
    this.pendingForceGeneration = null;
    this.phase = "connecting";
    const attempt = NoiseChannel.begin(
      dial.hostStaticPublicKey,
      dial.hostStaticPqPublicKey,
    ).then((noise) => {
      if (this.adoptingLeg !== adopted) {
        noise.wipe();
        return;
      }
      // A new sid is a new session at the host, so the leg goes on only while
      // the identity it was dialed for is still admitted; its queued events,
      // a `host_detached` among them, are dropped with it.
      if (!dial.identityAdmitted()) {
        noise.wipe();
        this.withholdUnadmittedLeg();
        return;
      }
      this.adoptingLeg = null;
      const installed = this.installConnection(
        nextGeneration,
        attachGrant,
        attachGrantExpiresAt,
        socket,
        noise,
      );
      // The leg may have ENDED while its channel was being built, and that
      // close is still only queued below. It moves onto the connection the
      // leg is now part of, BEFORE the replay: the first queued event can be
      // one that tears this connection down (a `peer_gone`, a
      // `host_attached`), and the teardown would otherwise find no end and
      // report a close of its own - on a socket already past taking one -
      // while the queued close behind it replays into a connection that has
      // gone and is dropped.
      installed.legEnd = adopted.legEnd;
      this.onAttachAck(nextGeneration, sid, resumeKey);
      for (const event of adopted.events) {
        event();
      }
    });
    void attempt.catch((cause: unknown) => {
      if (this.adoptingLeg === adopted) {
        this.onConnectPathThrew(nextGeneration, cause);
      }
    });
    // Last: the authority's answer can close this session.
    this.reportEvidenceOutcome(lostAttempt, "indeterminate");
  }

  /**
   * Shared drop bookkeeping for a lost connection: tear the transport down,
   * fail in-flight unary calls, flag streams reconnecting. The caller decides
   * what happens next - `handleConnectionLost` schedules the backoff redial
   * immediately; the `UNAUTHORIZED` session-fatal path first revalidates the
   * credential and only then reconnects (or goes terminal).
   *
   * "Shared" is now literal. The two lines below used to sit in
   * `handleConnectionLost`, which reads as the funnel but is only ONE of three
   * callers - and the other two are exactly the ones that keep the session
   * disconnected for an unbounded time. `handleUnauthorizedSessionFatal` awaits
   * an auth-plane round trip before it redials, and the connect-path-threw
   * lander is a pre-dial failure; neither cleared the ladder-reset probation
   * timer, so an ABSENT host went on being counted as sustained health and a
   * timer that expired mid-outage handed the eventual redial the immediate
   * rung. Both facts are properties of the DROP - the ladder reset was not
   * earned, and this is when the outage clock starts - so they belong with the
   * drop rather than with one caller's choice of what to do next.
   */
  private dropConnection(
    cause: string,
    retryCause: FatalErrorDetails | null,
    keepLeg: boolean,
    updateRefusedWaiters: ReadonlySet<ReadyWaiter> | null,
  ): void {
    if (
      !keepLeg &&
      this.traffic !== null &&
      this.connection?.socket.hasOpened()
    ) {
      this.traffic.connectionLost();
    }
    // Before anything else: a connection that is being lost never earned its
    // ladder reset, however close it came.
    this.clearStableResetTimer();
    // The stall diagnostic speaks for ONE attach's restores; the drop ends
    // that attach, and the next one arms its own. Same for the reassembly
    // watchdogs: every partial they were pacing died with the connection.
    this.clearRestoreStallTimer();
    this.clearAllReassemblyWatchdogs();
    // Guarded internally to once per outage, so a failed redial arriving here
    // again does not restart the clock.
    this.noteConnectionLost();
    this.phase = "reconnecting";
    this.restoredStreamIds.clear();
    this.teardownConnection(cause, keepLeg, false);
    // A pending per-stream reopen's job transfers to the next handshake: the
    // openAck replay re-subscribes every stream in `subscriptions`, so a timer
    // that survived the drop would only issue a DUPLICATE subscribe for a
    // stream the replay already recovered. The attempts map deliberately
    // stays - a resolver that keeps failing its init must keep climbing the
    // backoff across session drops, not restart it.
    this.clearAllStreamReopens();
    // Only requests carrying a key this connection negotiated are replayable.
    // Unkeyed calls that were sealed retain the old ambiguous-outcome failure
    // on first drop.
    this.rejectPendingOnConnectionDrop();
    // Callers parked awaiting THIS attach are still pre-send, so they keep
    // their retry license - but they must be released rather than left to
    // ride an unbounded number of further attempts inside one call.
    this.settleReadyWaiters(false, updateRefusedWaiters);
    // Loss observers can synchronously start a new dial after the old work settles.
    if (cause === "peer-gone:suspended" && !this.isClosed()) {
      this.phase = "idle";
    }
    this.markStreamsReconnecting(retryCause);
    // The DOWN edge, from the funnel every drop passes through. `isReady()`
    // is false the moment `connection` is nulled above; publishing that here
    // means no caller can forget. `handleUnauthorizedSessionFatal` had - the
    // one drop from a READY session that ran without this - so
    // `subscribeReadinessLost` never fired and `hasReadyRemoteSession` held a
    // stale `true` for the whole revalidate-and-backoff window: exactly the
    // stale-true class that subscription was added to close.
    this.syncReadinessLatch();
  }

  /**
   * A session-level FATAL control frame from the host. Not every fatal is
   * terminal (parity with the local stream transport's fatalError handling):
   *  - `retryable === true` marks a transient host-side rejection (e.g. the
   *    host's JWKS fetch timed out while verifying our bearer) - our
   *    credential is fine, so it is treated exactly like a transport drop and
   *    the reconnect backoff rides until the host recovers.
   *  - `UNAUTHORIZED` is recoverable when an auth revalidator is wired: the
   *    host rejected the in-channel `open{bearer}` (the overnight-wake case -
   *    the bearer expired while the renderer slept, or at a wake re-attach),
   *    and a single-flight revalidation may rotate a fresh one for the next
   *    attach to present.
   *  - every other fatal (e.g. `INCOMPATIBLE`), and the no-revalidator case,
   *    stays terminal exactly as before.
   */
  private handleSessionFatal(
    generation: number,
    connection: ActiveConnection,
    details: FatalErrorDetails,
  ): void {
    const localRecovery =
      this.dial.kind === "local"
        ? this.localPreparedOpens.get(connection)?.recoverFatal(details)
        : undefined;
    if (localRecovery === "immediate") {
      this.loseLegRedialingNow(
        generation,
        "local-door-recovery",
        "not-host-evidence",
        "local-door-recovery",
      );
      return;
    }
    if (localRecovery === "backoff") {
      this.handleConnectionLost(
        generation,
        "local-door-recovery",
        "not-host-evidence",
      );
      return;
    }
    // An observer may start a new request synchronously on this refusal.
    // Only callers already waiting at ingress own this OPEN.
    const updateRefusedWaiters =
      this.phase === "opening" &&
      details.retryable === true &&
      details.code === HOST_RESTARTING_FATAL_CODE &&
      details.restartIntent?.cause === "update" &&
      !isCredentialRefusal(details)
        ? new Set(this.readyWaiters)
        : null;
    // The restart tombstone (P1.4 / D5 / M1), reported BEFORE the teardown it
    // announces. This is the ingress by which a restart issued from ANY
    // client - a GUI on the user's other machine, a CLI on the box, an update
    // install - reaches this window's selection authority, which otherwise
    // sees only a socket dying and cannot tell deliberate from dead.
    //
    // It does not replace the loss report below, and must not: the session
    // really is going away, and the authority's derivation order is what puts
    // the expected-outage HOLD above the death streak the loss feeds. Two
    // honest reports beat one that tries to mean both.
    this.reportRestartIntentIfPresent(details);
    const finalStop = this.reportFinalStopIfMatched(connection, details);
    // Every session fatal ends this connection: it is no longer admitted when
    // its own refusal is reported.
    if (this.isCurrent(generation)) releaseAdmission(this.takeDoorAdmission());
    this.options.auth.door?.refused(details);
    // Classified BEFORE the retryable arm, and that order is the whole point.
    // `retryable` says how to RECOVER; it says nothing about what the failure
    // is evidence OF, and the two are independent. A host whose own JWKS fetch
    // times out while verifying our bearer answers `UNAUTHORIZED` WITH
    // `retryable: true` - it is alive and talking, and the failure is on the
    // credential plane. Reading the retryable flag first and calling every
    // such drop host evidence let a healthy host bank a confirmed refusal per
    // reconnect attempt, and three of them reach the death streak and fail the
    // window away from a host that never stopped answering. That is the
    // false-Offline class invariant 5 exists to prevent, reintroduced through
    // the very arm whose own comment says "a prior genuine UNAUTHORIZED
    // episode" flows through here.
    const provenance = finalStop
      ? "not-host-evidence"
      : sessionFatalProvenance(details);
    if (details.retryable === true) {
      // A transient host blip must not count toward the credential give-up
      // bound - clear any streak left by a prior genuine UNAUTHORIZED episode.
      this.noProgressUnauthorizedReconnects = 0;
      // The details travel on as every stream's retry cause, as the local
      // socket's retryable fatal does: there, each stream's own socket
      // carries this same frame.
      this.handleConnectionLostWithRetryCause(
        generation,
        "session-fatal-retryable",
        provenance,
        finalStop ? null : details,
        updateRefusedWaiters,
      );
      return;
    }
    const auth = this.revalidator();
    if (isCredentialRefusal(details) && auth !== null) {
      this.handleUnauthorizedSessionFatal(generation, details, auth);
      return;
    }
    this.goTerminalFatal(readHostRefusal(details), null);
  }

  /**
   * The wired revalidator, or `null` when there is none to call.
   *
   * `auth` is a REQUIRED option typed `StreamAuthRevalidator | null`, but this
   * transport is also driven from untyped entry points (the connect-path E2E
   * harness, ad-hoc probes) that can omit the property entirely. A bare
   * `!== null` check waves that `undefined` straight through into
   * `auth.revalidateForReconnect()`, and the resulting TypeError is thrown
   * inside a floating promise on the reconnect path - so a session that should
   * have failed cleanly with the host's own UNAUTHORIZED message instead dies
   * as an unhandled rejection with no diagnostic. Normalize once, here.
   */
  private revalidator(): RemoteSessionAuth | PoolSessionAuth | null {
    return this.options.auth.revalidateForReconnect === null
      ? null
      : this.options.auth;
  }

  private handleUnauthorizedSessionFatal(
    generation: number,
    details: FatalErrorDetails,
    auth: RemoteSessionAuth | PoolSessionAuth,
  ): void {
    if (!this.isCurrent(generation) || this.phase === "closed") {
      return;
    }
    // Capture the bearer the host just rejected BEFORE teardown clears it, so
    // after revalidation we can tell whether the next attach would present a
    // DIFFERENT token (progress) or the same rejected one (no progress).
    const rejectedBearer = this.openFrameBearer;
    this.dropConnection("session-fatal-unauthorized", null, false, null);
    // A claim dial waiting out its rung went with the session. The redial below
    // has to wait for the credential.
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    void this.revalidateThenReconnect(
      generation,
      auth,
      details,
      rejectedBearer,
    );
  }

  /**
   * Recovers an `UNAUTHORIZED` session fatal by revalidating the credential
   * and acting on the normalized outcome (mirrors the local stream
   * transport's `revalidateThenReconnect`):
   *   - "rotated"       → redial from backoff; the next `open` frame carries
   *                       the fresh bearer.
   *   - "network-error" → stay in reconnect backoff (transient); the bearer
   *                       is untouched, so this never counts toward the
   *                       give-up bound.
   *   - "rejected"      → terminal (the revalidator has already signed out).
   *   - "local-plane-retained"
   *                     → terminal HERE, unlike the local stream transport.
   *                       That outcome says a local plane survives the lost
   *                       cloud verdict; a relay session is not on it. Reaching
   *                       this host means minting an attach grant, which
   *                       `cloudAuthorized()` now refuses, so every redial is
   *                       futile - and `demoteVerifiedSessionToUnverified`
   *                       force-retires these sessions on the same edge for
   *                       exactly that reason. Kept explicit rather than left
   *                       to fall through to the "rotated" tail below, where it
   *                       would spend the whole no-progress bound first.
   * A no-progress streak (revalidation keeps returning a current credential
   * the host keeps rejecting) is bounded and goes terminal to stop looping.
   */
  private async revalidateThenReconnect(
    generation: number,
    auth: RemoteSessionAuth | PoolSessionAuth,
    details: FatalErrorDetails,
    rejectedBearer: string | null,
  ): Promise<void> {
    const outcome = await this.revalidateWithinBudget(auth, details);
    if (generation !== this.connectGeneration) {
      // A stale completion: the generation this revalidation was recovering
      // has been superseded while it was in flight. It owns nothing now - it
      // must neither schedule a redial for the new owner nor spend an intent
      // recorded against a different generation.
      return;
    }
    if (this.phase !== "reconnecting" || this.connection !== null) {
      // Closed - or a competing path already owns reconnection - while the
      // revalidation was in flight.
      return;
    }
    if (typeof outcome === "object") {
      this.goTerminalFatal(details, { signIn: outcome.signIn });
      return;
    }
    if (
      outcome === "rejected" ||
      (outcome === "local-plane-retained" && this.dial.kind !== "local")
    ) {
      this.goTerminalFatal(details, null);
      return;
    }
    if (outcome === "local-plane-retained") {
      // The local plane can still be usable without a cloud verdict. As on
      // the legacy local stream, bound repeated refusals rather than ending
      // the first one or retrying the same credential without limit.
      this.noProgressUnauthorizedReconnects += 1;
      if (
        this.noProgressUnauthorizedReconnects >=
        MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS
      ) {
        this.goTerminalFatal(details, null);
        return;
      }
      const retryInMs = this.scheduleReconnectForFailedGeneration(
        generation,
        "backoff",
        "failed-dial",
        "admission",
      );
      this.dialFailures.recordFailure({
        cause: "local authorization is retained without a cloud verdict",
        context: "",
        retryInMs,
      });
      this.reportEvidenceOutcome(this.credentialAttemptId(), "indeterminate");
      return;
    }
    if (outcome === "network-error") {
      this.noProgressUnauthorizedReconnects = 0;
      const retryInMs = this.scheduleReconnectForFailedGeneration(
        generation,
        "backoff",
        "failed-dial",
        "admission",
      );
      this.dialFailures.recordFailure({
        cause:
          "the host rejected the session bearer (UNAUTHORIZED) and revalidating the credential hit a network error",
        context: "",
        retryInMs,
      });
      // Credential-plane, so INDETERMINATE: the host is answering (it rejected
      // a bearer, which a dead host cannot do) and what failed is our own
      // revalidation. Neither half is evidence that the host is gone.
      this.reportEvidenceOutcome(this.credentialAttemptId(), "indeterminate");
      return;
    }
    // outcome === "rotated": authn accepts the credential. If the bearer the
    // next attach will present is still the one the host just rejected, no
    // progress was made (authn validates it but the host keeps rejecting -
    // clock skew / config mismatch). Bound that loop; otherwise reset and
    // redial with the fresh token.
    // A credential that moved on makes this the recovery's own timed redial;
    // the same one again is a wait like any other.
    let redial: "backoff" | "recovery" = "recovery";
    if (
      rejectedBearer !== null &&
      this.options.auth.currentFingerprint() === rejectedBearer
    ) {
      redial = "backoff";
      // The clock, not the credential. The revalidation that just resolved is
      // itself an authn round trip, so its `Date` header has already reached
      // the tracker - if our clock is running FAST, this streak is measuring a
      // wrong wall clock and must not walk the session to `goTerminalFatal`.
      // Parked BEFORE the counter moves, so skew can never contribute to the
      // bound.
      //
      // Keyed on the CLOCK and never on the rejection shape: a host config
      // mismatch produces an identical no-progress streak from an identical
      // frame, and that one SHOULD still reach the bound. And keyed on the
      // direction that can cause this, not on `skewed`: a SLOW clock leaves
      // this rejection just as unexplained as no skew at all.
      if (this.parkIfClockSkewed()) {
        return;
      }
      this.noProgressUnauthorizedReconnects += 1;
      if (
        this.noProgressUnauthorizedReconnects >=
        MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS
      ) {
        this.goTerminalFatal(details, null);
        return;
      }
    } else {
      this.noProgressUnauthorizedReconnects = 0;
    }
    const retryInMs = this.scheduleReconnectForFailedGeneration(
      generation,
      redial,
      "failed-dial",
      "admission",
    );
    this.dialFailures.recordFailure({
      cause:
        "the host rejected the session bearer (UNAUTHORIZED); redialing after credential revalidation",
      context: "",
      retryInMs,
    });
    // Same reasoning as the network-error arm: an UNAUTHORIZED redial is a
    // credential rotation, not a statement about host liveness.
    this.reportEvidenceOutcome(this.credentialAttemptId(), "indeterminate");
  }

  /**
   * Parks this session if - and only if - the shared tracker reads the local
   * clock as wrong IN THE DIRECTION THAT CAN CAUSE THIS FAILURE: running
   * AHEAD, where a valid bearer reads as expired locally. Returns whether it
   * parked, so the call site reads as a guard.
   *
   * Not merely `skewed`. A clock running BEHIND is equally wrong and equally
   * banner-worthy, but it cannot make a bearer look expired and cannot make
   * the relay reject one - it validates against its own clock - so an
   * UNAUTHORIZED alongside it has some other cause, and parking would strand a
   * session the bound would have diagnosed honestly. See
   * `clockCanMakeValidBearersLookExpired`.
   *
   * The caller has already dropped the connection and left the phase at
   * `reconnecting`, so parking is mostly a matter of NOT arming the backoff
   * that every other arm of `revalidateThenReconnect` arms. A parked session
   * therefore holds no connection and no timer, and comes back only on the
   * tracker's `skewed → ok` edge. It is not terminal:
   * `goTerminalFatal`'s "the loop is OVER" contract stays reserved for
   * genuinely broken sessions, and a wrong clock is a condition the user fixes
   * in seconds.
   *
   * Two deliberate omissions relative to the sibling arms:
   *
   *  - No `dialFailures.recordFailure`. Its `retryInMs` is a promise to the
   *    reader that the loop will try again at a time, and there is no such
   *    time here; the park's own line below is the honest replacement. The
   *    consecutive-failure streak is deliberately left INTACT so that when the
   *    clock is fixed, `recordSuccess` still prints the true
   *    "recovered after N failures over M seconds".
   *  - The evidence outcome IS still reported, as `indeterminate`, exactly
   *    like both sibling arms: the host is answering (it rejected a bearer,
   *    which a dead host cannot do) and what failed is our own clock. Anything
   *    else would let a wrong clock feed the authority's death streak and fail
   *    the window away from a perfectly healthy host.
   */
  private parkIfClockSkewed(): boolean {
    if (this.phase === "closed") {
      return false;
    }
    const clock = this.options.clock ?? null;
    if (clock === null || !clock.canMakeValidBearersLookExpired()) {
      return false;
    }
    if (this.clockParkUnsubscribe !== null) {
      return true;
    }
    console.warn(
      `[remote-session] remote session (host ${this.options.hostId}) parked on ` +
        `system-clock skew: ${clockSkewStreamReason(clock.currentState())} - ` +
        `it will reconnect on its own once the clock is corrected`,
    );
    // Defensive: a competing path is not supposed to have armed one while the
    // revalidation was in flight (the caller re-checked `phase`/`connection`
    // after its await), but "a parked session runs no retry timer" has to be
    // literally true or the park silently becomes a slow retry loop.
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    // SUBSCRIBE BEFORE THE EXTERNAL CALLBACK, and re-check after it. The twin
    // of the local transport's status-emit hazard: `reportEvidenceOutcome`
    // hands control to the selection authority synchronously, and that is a
    // component whose whole job is to react to transport evidence - a verdict
    // that retires this host can close this very session before the call
    // returns. Assigning the handle first means a re-entrant `close()` finds
    // something to release instead of nulling nothing and leaving the tracker
    // holding a dead session for the life of the page.
    this.clockParkUnsubscribe = clock.subscribeToRecovery(() => {
      this.resumeFromClockPark();
    });
    const opening = this.localOpening();
    this.finishDial();
    this.reportEvidenceOutcome(this.credentialAttemptId(), "indeterminate");
    // Nothing redials until the clock is corrected: a wait for the streams.
    this.notifyBackoffEntered();
    // Through `isClosed()`, not a bare `this.phase === "closed"`. The early
    // return at the top of this method narrows `phase` to exclude `"closed"`,
    // and the checker does not know the call above can re-enter and change it -
    // so the direct comparison type-errors as impossible. That narrowing IS the
    // hazard this check exists for; reading the phase through the accessor is
    // what keeps the check honest.
    if (this.isClosed()) {
      this.clearClockPark();
    }
    this.emitLocalExit(opening, "admission", 0);
    return true;
  }

  /**
   * The `skewed → ok` edge: the clock was corrected, so redial now.
   *
   * `scheduleReconnect` then `pullRedialToNow` is the file's existing forced-
   * resume idiom (it is what `consumePendingForce` does), and it is right here
   * for the same reason: the rung is armed so attempt accounting stays honest,
   * then that one wait is pulled to zero. `reconnectAttempt` is deliberately
   * NOT reset - a host that is genuinely gone must keep climbing the ladder
   * once the clock stops being the explanation.
   *
   * The no-progress streak IS reset, because it was counting a condition that
   * no longer exists; carrying it forward would let a couple of pre-fix cycles
   * push the first honest post-fix attempt into the terminal bound.
   */
  private resumeFromClockPark(): void {
    if (this.clockParkUnsubscribe === null) {
      return;
    }
    this.clearClockPark();
    if (this.phase === "closed") {
      return;
    }
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) resuming: ` +
        `the system clock was corrected`,
    );
    this.noProgressUnauthorizedReconnects = 0;
    this.scheduleReconnect();
    this.pullRedialToNow("system-clock-corrected");
  }

  private clearClockPark(): void {
    const unsubscribe = this.clockParkUnsubscribe;
    if (unsubscribe === null) {
      return;
    }
    this.clockParkUnsubscribe = null;
    unsubscribe();
  }

  /**
   * Awaits the auth revalidation but never longer than
   * `UNAUTHORIZED_REVALIDATE_TIMEOUT_MS`, treating a timeout (or a thrown
   * revalidation) as a transient "network-error" so the normal reconnect
   * backoff retries - a hung authn refresh (a half-open socket after sleep)
   * must never strand the session in "reconnecting" forever.
   */
  private async revalidateWithinBudget(
    auth: RemoteSessionAuth | PoolSessionAuth,
    refusal: FatalErrorDetails,
  ): Promise<RemoteSessionAuthRecoveryOutcome> {
    let timer: TimerHandle | null = null;
    const budget = new Promise<RemoteSessionAuthRecoveryOutcome>((resolve) => {
      timer = setTimeout(
        () => resolve("network-error"),
        UNAUTHORIZED_REVALIDATE_TIMEOUT_MS,
      );
    });
    // Invoke inside a promise chain, never bare: `revalidateForReconnect` is
    // typed to RETURN a promise, but an implementation may still throw
    // synchronously before it returns one — and a bare call would throw past
    // this `.catch`, past the `finally` that clears the budget timer, and out
    // of the `void`-discarded caller as an unhandled rejection, stranding the
    // session in "reconnecting" with nothing armed. Wrapping makes a sync throw
    // reach the same `.catch` an async rejection does.
    const revalidation = Promise.resolve()
      .then(() => {
        const reconnect = auth.revalidateForReconnect;
        if (reconnect === null) {
          return "rejected" as const;
        }
        return reconnect(refusal);
      })
      .catch((): RemoteSessionAuthRecoveryOutcome => "network-error");
    try {
      return await Promise.race([revalidation, budget]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  private goTerminalFatal(
    details: FatalErrorDetails,
    signInVerdict: StreamSignInVerdict | null,
  ): void {
    if (this.phase === "closed") {
      return;
    }
    // One-shot, not throttled: terminal means the loop is OVER, so the
    // absence of further retry lines must not read as recovery. The reason
    // is the other end's text: it reaches the person through the errors
    // below, and this line gives only its length.
    console.warn(
      `[remote-session] remote session (host ${this.options.hostId}) closed terminally: code=${remoteCodeForLog(details.code)} reasonChars=${details.reason.length}`,
    );
    const opening = this.localOpening();
    this.terminalFatalDetails = details;
    this.phase = "closed";
    // Terminal means every recorded demand dies with the loop - the field's
    // contract says terminal close clears it, and BOTH terminal transitions
    // (caller `close()` and this fatal) must honor that, not just one.
    this.pendingForceGeneration = null;
    this.restoredStreamIds.clear();
    // See `close()`: not a timer, so not reachable by `clearAllTimers`.
    this.clearClockPark();
    this.clearAllTimers();
    this.teardownConnection("session-fatal", false, false);
    for (const stream of this.subscriptions.values()) {
      this.traffic?.end(stream.streamId, true);
      if (signInVerdict === null) stream.goFatal(details);
      else
        stream.notifyStatus(
          "closed",
          { kind: "fatalError", details, signInVerdict },
          null,
        );
    }
    this.subscriptions.clear();
    this.rejectAllPendingUnary(
      () =>
        new HostRpcError({
          code: isRpcErrorCode(details.code) ? details.code : "RPC_ERROR",
          message: details.reason,
          requestId: "session-fatal",
          method: "",
          fatalDetails: details,
        }),
    );
    // Phase is already "closed", so parked callers settle as NON-retryable
    // and carry this verdict - waiting cannot help a terminal session.
    this.settleReadyWaiters(false, null);
    this.emitClosed();
    this.emitLocalExit(opening, "terminal", 0);
  }

  /**
   * Arms the ladder reset. Deliberately a TIMER rather than an assignment at
   * the ready boundary: reaching ready proves a session was established, not
   * that it is healthy, and rewarding establishment alone is what let a
   * flapping host be re-dialled at the fastest rung indefinitely.
   */
  private armStableResetTimer(): void {
    this.clearStableResetTimer();
    this.stableResetTimer = setTimeout(() => {
      this.stableResetTimer = null;
      this.reconnectAttempt = 0;
      this.credentialWake = "available";
      // The dial-failure log's recovery line waits for the same proof: a
      // flapping connection that never survives the dwell never logs
      // "recovered", so the log cannot claim a recovery the ladder does not
      // believe in.
      this.dialFailures.recordSuccess();
    }, RECONNECT_STABLE_RESET_MS);
  }

  /**
   * Emits the one line that makes the reattach budget falsifiable: total, and
   * where the time went. Without the split, a regression in any single leg -
   * a slower grant mint, an extra Noise round trip - is invisible inside one
   * aggregate number, and the budget becomes a claim nobody can check against
   * a field log.
   *
   * The legs end at the host's `openAck`, which is where the session is ready.
   * What each stream does afterwards is its own story and is not timed here:
   * a subscription that stays quiet is not a slow reattach, and folding the
   * two together is what the stall diagnostic exists to keep apart.
   *
   * `info`, not `warn`: a successful reattach is not a problem, and the
   * scenario harness asserts zero ERROR-level lines per blip.
   */
  private logReattachBreakdown(): void {
    const marks = this.reattachMarks;
    if (marks.startedAt === 0) {
      return;
    }
    if (!this.hasReachedReadyOnce) {
      // A first-ever connect is not a reattach, and calling it one would put
      // "reattached in Nms" in a field log for a session that had never been
      // attached. The first connect's cost is already covered by the dial
      // failure/recovery log; this line exists to explain RECOVERIES.
      this.reattachMarks = emptyReattachMarks();
      this.connectionLostAt = 0;
      return;
    }
    const now = Date.now();
    const leg = (from: number | null, to: number | null): string =>
      from === null || to === null ? "n/a" : `${to - from}ms`;
    // Measured from the LOSS, not from the dial. The backoff wait is time the
    // user spends disconnected exactly like a slow handshake is, and it is the
    // one leg the client chooses - excluding it let a 30s wait plus a 1s dial
    // report "reattached in 1s", which made the budget unfalsifiable in the
    // only direction that mattered. `wait` breaks it out so a long total can
    // still be read as "we waited" rather than "the network was slow".
    const lostAt = marks.lostAt === 0 ? null : marks.lostAt;
    const outageStartedAt = lostAt ?? marks.startedAt;
    console.info(
      `[remote-session] host=${this.options.hostId} reattached in ${now - outageStartedAt}ms ` +
        `(wait=${leg(lostAt, marks.startedAt)} ` +
        `grant+dial=${leg(marks.startedAt, marks.attachAckAt)} ` +
        `noise=${leg(marks.attachAckAt, marks.handshakeAt)} ` +
        `open=${leg(marks.handshakeAt, marks.openAckAt)} ` +
        `streams=${this.subscriptions.size})`,
    );
    this.reattachMarks = emptyReattachMarks();
    this.connectionLostAt = 0;
  }

  /**
   * Stamps the start of an outage, once per outage.
   *
   * Guarded rather than unconditional: `handleConnectionLost` runs again for
   * every FAILED redial, and re-stamping there would restart the clock on each
   * attempt, so a recovery that took three dials would report only the last
   * one - which is the same understatement this stamp exists to remove.
   */
  private noteConnectionLost(): void {
    if (this.connectionLostAt !== 0) {
      return;
    }
    this.connectionLostAt = Date.now();
  }

  private clearStableResetTimer(): void {
    if (this.stableResetTimer !== null) {
      clearTimeout(this.stableResetTimer);
      this.stableResetTimer = null;
    }
  }

  /**
   * Arms the backoff redial and returns the armed delay, so failure paths can
   * report the SAME value they actually scheduled (never a second jitter/
   * growth roll purely for the log line).
   *
   * The delay carries equal jitter. Every client that shares a cause - a relay
   * deploy, a `window 'online'` event crossing a fleet at once - would
   * otherwise walk the identical 1/2/4/8/16/30 ladder in lockstep and arrive
   * back at the relay in a herd, at each rung, indefinitely. Jitter is what
   * makes the tiers a spread rather than a schedule.
   */
  private scheduleReconnect(): number {
    if (this.phase === "closed") {
      return 0;
    }
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
    }
    // Rung 0 is IMMEDIATE. On a link that blips for a second, the dominant
    // cost of recovery used to be a backoff we imposed on ourselves before
    // even trying - a full second of a ~2 s budget spent waiting to find out
    // whether anything was wrong. A blip is far more likely than a sick host,
    // so the first attempt after a stable session pays nothing and the ladder
    // starts from the SECOND consecutive failure: 0, 1s, 2s, 4s ... 30s. The
    // counter only returns to rung 0 after RECONNECT_STABLE_RESET_MS of
    // sustained health, so this cannot become a hot loop against a host that
    // is genuinely refusing.
    // The immediate rung is for RECOVERY only - a session that was healthy and
    // lost its link, where a blip is far likelier than a sick host. A session
    // that has never connected keeps the original ladder untouched: its
    // retries are evidence about host liveness, and doubling their rate would
    // both hammer a host that is legitimately down and accelerate the
    // death-streak machinery that reads those attempts.
    // Every non-immediate rung carries equal jitter: clients that share a
    // cause (a relay deploy, an `online` event crossing a fleet) would
    // otherwise walk the identical ladder in lockstep and arrive back at the
    // relay in a herd, at each rung, indefinitely.
    const immediate = this.reconnectAttempt === 0 && this.hasReachedReadyOnce;
    const rung = this.reconnectAttempt - this.recoveryRungOffset;
    const delay = immediate
      ? 0
      : jitteredBackoffFor(
          Math.max(0, rung),
          RECONNECT_INITIAL_BACKOFF_MS,
          RECONNECT_MAX_BACKOFF_MS,
          () => this.pseudoJitter(),
        );
    this.reconnectAttempt += 1;
    // A newly armed timer has not been collapsed, so the next wake gets its
    // one draw against it.
    this.backoffCollapsed = false;
    this.backoffFollowsAdmittedLoss = false;
    const now = Date.now();
    this.armBackoffTimer(now, delay, now);
    return delay;
  }

  /**
   * How far `reconnectAttempt` runs AHEAD of the backoff rung it will be
   * spent on.
   *
   * A session that has reached ready spends its first attempt on the immediate
   * recovery redial, so the exponential ladder starts one attempt later and
   * every rung it reaches is `attempt - 1`. A session that has never connected
   * has no such freebie and its rung IS its attempt.
   *
   * Anything that reasons about rungs has to apply this - `scheduleReconnect`
   * picking a delay forwards, and `raiseReconnectBackoffToMax` solving
   * backwards for the attempt that yields a given rung. They disagreed before
   * this existed, and the disagreement was invisible: it produced a working
   * reconnect at the wrong interval rather than a failure.
   */
  private get recoveryRungOffset(): number {
    return this.hasReachedReadyOnce ? 1 : 0;
  }

  /**
   * Starts a congestion-triggered reconnect at the capped backoff rung while
   * preserving the ordinary scheduler and its sustained-ready reset.
   */
  private raiseReconnectBackoffToMax(): void {
    const rungAtMaxBackoff = Math.ceil(
      Math.log2(RECONNECT_MAX_BACKOFF_MS / RECONNECT_INITIAL_BACKOFF_MS),
    );
    this.reconnectAttempt = Math.max(
      this.reconnectAttempt,
      rungAtMaxBackoff + this.recoveryRungOffset,
    );
  }

  /**
   * Arms the redial for the deadline `armedAt + delayMs`, recording both so
   * {@link wake} can reason about how long this session has ALREADY been
   * waiting rather than restarting the clock.
   *
   * The delay is expressed against `armedAt`, not against now, so re-arming an
   * EXISTING deadline stays a deadline: the timer is set to whatever is left of
   * it. Passing the same instant as both `armedAt` and `now` - what a fresh
   * backoff does - makes the two the same thing, and EXACTLY so: `now` is the
   * caller's one clock read rather than a second read in here, because the
   * millisecond that could tick between the two turned a 1000ms rung into a
   * 999ms timer, which the reattach-duration log then reported and the ladder
   * tests caught.
   */
  private armBackoffTimer(armedAt: number, delayMs: number, now: number): void {
    this.finishDial();
    if (this.credentialWake === "waiting") this.credentialWake = "available";
    this.backoffArmedAt = armedAt;
    this.backoffDelayMs = delayMs;
    this.backoffTimer = setTimeout(
      () => {
        this.backoffTimer = null;
        this.beginConnectGuarded();
      },
      Math.max(0, armedAt + delayMs - now),
    );
  }

  /**
   * Pulls a pending redial forward, ONCE per armed timer, to a jittered
   * sub-second delay measured from now.
   *
   * Two properties do all the work, and they are why {@link wake} can be wired
   * to signals that fire freely (every app switch, every `online` edge):
   *
   *  - **One collapse per armed timer.** The draw happens on the first wake
   *    against a given timer and is then recorded as spent. Later wakes do not
   *    redraw and do not shorten again, so a burst buys exactly ONE redial
   *    rather than N increasingly early ones - and the timer that eventually
   *    fires re-arms a fresh, un-collapsed one.
   *  - **Jittered, never fixed.** A shared `online` event or a relay deploy
   *    wakes a whole fleet on the same edge; a fixed sub-second collapse would
   *    turn every one of those wakes into a synchronized redial. The draw is
   *    equal jitter across `[RECONNECT_INITIAL_BACKOFF_MS / 2,
   *    RECONNECT_INITIAL_BACKOFF_MS)`, which still reads as immediate to the
   *    person who just tapped Retry.
   *
   * It can only ever SHORTEN: a draw landing later than the deadline already
   * armed is discarded (though it still spends this timer's one collapse, so a
   * wake never becomes a delay and never becomes a retry lottery). And
   * `reconnectAttempt` is deliberately untouched - the schedule resets only
   * after the connection has SURVIVED (see {@link maybeReachReadyBoundary}), so
   * a host that is genuinely gone keeps escalating between wakes instead of
   * being pinned at the fastest tier.
   */
  private collapseBackoff(reason: string): void {
    if (this.backoffTimer === null || this.backoffCollapsed) {
      return;
    }
    // Spent whether or not the draw wins below: this timer has had its wake.
    this.backoffCollapsed = true;
    const now = Date.now();
    const wokenDelayMs = jitteredBackoffFor(
      0,
      RECONNECT_INITIAL_BACKOFF_MS,
      RECONNECT_INITIAL_BACKOFF_MS,
      () => this.pseudoJitter(),
    );
    const armedRemainingMs = this.backoffArmedAt + this.backoffDelayMs - now;
    if (wokenDelayMs >= armedRemainingMs) {
      return;
    }
    clearTimeout(this.backoffTimer);
    this.backoffTimer = null;
    // Worth a line of its own: the failure log reported the delay this session
    // ORIGINALLY armed, so without this the log claims a 30s wait that a wake
    // then cut to one - and the difference between those two is the whole
    // difference between a session that recovers and one that looks dead.
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) redialing early (${reason}) in ${wokenDelayMs}ms - ${Math.round(armedRemainingMs)}ms of backoff left`,
    );
    this.armBackoffTimer(now, wokenDelayMs, now);
  }

  /**
   * Spends a force recorded against `generation`, pulling the backoff that
   * generation's failure just armed to zero. Called after EVERY path that
   * arms a reconnect for a failed attempt - the connection-loss funnel and
   * the direct schedulers (grant-provision failure, a thrown connect path,
   * UNAUTHORIZED revalidation) alike - so whether the demand is honored does
   * not depend on which lander a failure happens to take. The rung is always
   * armed first: attempt accounting and the failure log see the ordinary
   * schedule, and only then is the one wait pulled to zero.
   * Generation-scoped on both sides: a newer dial's loss can never spend an
   * older intent.
   */
  private consumePendingForce(generation: number): void {
    if (this.pendingForceGeneration !== generation) {
      return;
    }
    this.pendingForceGeneration = null;
    this.pullRedialToNow("pending-forced-redial");
  }

  /**
   * THE reconnect scheduler for a failed attempt: arms the ordinary rung
   * (attempt accounting, jitter, and the failure log all see the ordinary
   * delay, which is returned for that log) and then spends a force recorded
   * against exactly `generation`, or a loss's own immediate redial, by pulling
   * that newly armed wait to zero.
   * Every retryable failure lander must come through here - the loss funnel,
   * the grant-provision failure, the thrown connect path, and both
   * UNAUTHORIZED revalidation arms - so whether a recorded demand is honored
   * cannot depend on which lander a failure happens to take.
   */
  private scheduleReconnectForFailedGeneration(
    generation: number,
    redial: "backoff" | "recovery",
    armedBy: WaitArmedBy,
    failure: LocalCarrierExit["closeClass"],
  ): number {
    // A relink can lose its ledger to a withheld write in the same turn.
    // The armed timer will see the retired connection and dial afresh.
    if (this.backoffTimer !== null && generation === this.connectGeneration)
      return this.backoffDelayMs;
    // Arming the timer finishes the dial. Remember only the ordinal and
    // rung on this stack, before the scheduler advances them.
    const opening = this.localOpening();
    const rung = Math.max(
      0,
      this.reconnectAttempt - this.recoveryRungOffset + 1,
    );
    const retryInMs = this.scheduleReconnect();
    this.backoffFollowsAdmittedLoss = armedBy === "admitted-loss";
    this.consumePendingForce(generation);
    const immediate = this.immediateRedial;
    if (immediate !== null && immediate.generation === generation) {
      immediate.spent = true;
      this.pullRedialToNow(immediate.reason);
    }
    // Classifies the wait for the streams, as armed once every pull above has
    // applied; it changes no delay. A recovery's own timed redial (a
    // credential that moved on) and a redial pulled to now are not a wait.
    if (
      redial === "backoff" &&
      retryInMs > 0 &&
      this.backoffTimer !== null &&
      this.backoffDelayMs > 0
    )
      this.notifyBackoffEntered();
    if (opening === generation) this.emitLocalExit(opening, failure, rung);
    return retryInMs;
  }

  // Snapshot eligibility before the transition retires the dial. Never
  // invoke the observer while it could still close that same dial again.
  private localOpening(): number | null {
    return this.dial.kind === "local" && this.dialInProgress && !this.isClosed()
      ? this.connectGeneration
      : null;
  }

  private emitLocalExit(
    attempt: number | null,
    closeClass: LocalCarrierExit["closeClass"],
    rung: number,
  ): void {
    if (attempt === null || !("localUrl" in this.options)) return;
    const delayMs =
      this.backoffTimer !== null && this.connectGeneration === attempt
        ? this.backoffDelayMs
        : 0;
    try {
      // Local carriers always rebuild. Only a relay can attempt a resume.
      this.options.onLocalEarlyExit?.({
        attempt,
        closeClass,
        rung,
        delayMs,
        resumeTried: false,
      });
    } catch {
      // Logging must not affect teardown or the selected reconnect delay.
    }
  }

  /** {@link LogicalStream.onBackoffEntered}, for every subscribed stream. */
  private notifyBackoffEntered(): void {
    for (const stream of this.subscriptions.values()) {
      stream.notifyBackoffEntered();
    }
  }

  /**
   * Clears a pending backoff wait and dials NOW. Distinct from
   * {@link collapseBackoff} on both axes that make collapse safe to wire to
   * free-firing signals: no jitter (the callers are single-device,
   * user-scoped edges - a Retry tap, a forced resume, a probe this session
   * just watched fail - not fleet-synchronized events), and not
   * once-per-timer (a forced caller's evidence does not expire because an
   * earlier wake already spent the collapse). `reconnectAttempt` stays
   * untouched: this skips ONE wait, it does not forgive the escalation, so a
   * host that is genuinely gone keeps climbing the ladder between forced
   * redials.
   */
  private pullRedialToNow(reason: string): void {
    // Keyed on the ARMED TIMER, not on a phase: the pre-dial landers (a
    // failed grant mint, a thrown connect path) arm their backoff while the
    // phase still reads `connecting`, and a pull that insisted on
    // `reconnecting` silently no-opped for exactly the failures the pending
    // force exists to hurry. A pending wait is a pending wait; `closed` is
    // the only state whose timer must never be revived.
    if (this.phase === "closed" || this.backoffTimer === null) {
      return;
    }
    clearTimeout(this.backoffTimer);
    this.backoffTimer = null;
    // Spend the timer's wake-collapse as well: the wait it guarded no longer
    // exists, so a wake racing in behind this must find nothing to shorten.
    this.backoffCollapsed = true;
    console.info(
      `[remote-session] remote session (host ${this.options.hostId}) redialing now (${reason})`,
    );
    const now = Date.now();
    this.armBackoffTimer(now, 0, now);
  }

  /**
   * `beginConnect` with its pre-connection failure modes routed back into the
   * state machine.
   *
   * Everything it awaits before a `RelaySocket` exists - the grant provider,
   * `NoiseChannel.begin` - can reject, and a bare `void beginConnect()` sent
   * that rejection nowhere: the phase stayed `connecting`, no backoff was
   * armed, and the session simply never dialed again for the life of the
   * page. That was survivable while every `sendUnary` failed fast; it is not
   * survivable now that callers PARK on the phase machine (see
   * `awaitReadyBoundary`), because a phase that never transitions again is a
   * query that never settles. `dropConnection` is the right landing: it
   * settles the parked callers as retryable (nothing was sent) and hands the
   * loop back to the normal backoff.
   */
  private beginConnectGuarded(): void {
    // Initial attach, backoff, wake and relink all enter here. Waiting is
    // neither a failed dial nor an excuse to start a second retry timer.
    if (this.isClosed() || this.backoffTimer !== null) return;
    this.feedHostAbsent = false;
    this.dialDemand?.request?.();
    this.waitingForPermit = this.dialDemand?.read() === "waiting";
    if (this.waitingForPermit) return;
    this.dialInProgress = true;
    if (this.dialDemand?.read() === "interactive") this.releaseDialDemand();
    // `beginConnect` allocates its generation SYNCHRONOUSLY, before its first
    // await, so reading the counter immediately after the call names the
    // generation this attempt owns - not the one it superseded.
    //
    // With ONE exception: the `phase === "closed"` early return never reaches
    // the increment, so this captures the PREVIOUS generation. That is inert
    // today because the same early return resolves rather than rejects, so
    // the `catch` below never runs for it - a stale value nothing reads. If
    // `beginConnect` ever learns to reject before incrementing, this capture
    // stops naming this attempt and the guard silently compares against
    // someone else's generation.
    const attempt = this.beginConnect();
    const generation = this.connectGeneration;
    void attempt.catch((cause: unknown) =>
      this.onConnectPathThrew(generation, cause),
    );
  }

  private onConnectPathThrew(generation: number, cause: unknown): void {
    // The same generation guard every other callback here takes, and it is
    // deliberately NOT load-bearing today: a rejection can only arrive while
    // this attempt is still pre-connection, `dropConnection` nulls
    // `this.connection`, and `isCurrent` requires a non-null one - so
    // `requestSessionReconnect` and every `handleConnectionLost` caller are
    // no-ops for exactly as long as an attempt is parked, and no newer
    // generation can exist to be dropped. That safety is incidental to
    // another method's null check, one refactor deep (a force-redial that
    // does not tear down first, or an `isCurrent` that stops requiring a
    // connection, reintroduces it). Stated here so a superseded attempt
    // owning nothing is a property of THIS code rather than a coincidence.
    if (this.phase === "closed" || generation !== this.connectGeneration) {
      return;
    }
    this.dropConnection("connect-path-threw", null, false, null);
    const retryInMs = this.scheduleReconnectForFailedGeneration(
      generation,
      "backoff",
      "failed-dial",
      "connect",
    );
    this.dialFailures.recordFailure({
      cause: `the connect path threw before dialing: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      context: "",
      retryInMs,
    });
    // Threw BEFORE dialing (a key decode, a factory, an await that rejected)
    // - our own connect path failed, so the host was never asked anything.
    this.reportEvidenceOutcome(this.dialAttemptId(generation), "indeterminate");
  }

  // ---- Re-auth loop + host-standing watchdog (R4-D2) --------------------- //

  private startReauthLoop(): void {
    this.clearReauthTimer();
    // The loop re-presents an attach grant to the relay's client-leg deadline.
    // A direct pool leg has neither, and the pool re-authorizes its own
    // connections.
    if (this.dial.kind !== "relay") {
      return;
    }
    const jitter = Math.round(
      CLIENT_REAUTH_JITTER_MS * 2 * this.pseudoJitter() -
        CLIENT_REAUTH_JITTER_MS,
    );
    const delay = Math.max(CLIENT_REAUTH_INTERVAL_MS + jitter, 60_000);
    this.reauthTimer = setTimeout(() => {
      this.reauthTimer = null;
      void this.runClientReauth();
    }, delay);
  }

  private async runClientReauth(): Promise<void> {
    const connection = this.connection;
    // A connection parked before ready holds a relay leg too, and the relay
    // enforces the same 60-minute client deadline on it; without this the leg
    // would be swept and redialled at the hour, which is the loop the park
    // removes, only slower.
    if (
      connection === null ||
      !(this.phase === "ready" || this.isParkedBeforeReady())
    ) {
      return;
    }
    const dial = this.dial;
    if (dial.kind !== "relay") {
      return;
    }
    const leg = connection.socket;
    // The grant was for that leg, and a claim's ack restarts this loop.
    const legCurrent = (): boolean =>
      this.isLegCurrent(connection, leg) &&
      (this.phase === "ready" || this.isParkedBeforeReady());
    const provision = await dial.grantProvider({
      current: legCurrent,
      leg: "admitted",
    });
    if (!legCurrent()) {
      return;
    }
    // A grant minted for an identity retired meanwhile is not sent.
    if (provision.kind === "ok" && dial.identityAdmitted()) {
      connection.socket.sendReauth(provision.grant.grant);
    }
    // Re-arm regardless. A failed mint (`unavailable`) retries at the next
    // cadence, which lands PAST the relay's 60-min client-leg deadline: the
    // relay then closes the leg and the ordinary redial recovers it. That is
    // accepted, for a ready session and a parked one alike: a mint fails when
    // authn is unreachable, and while authn is unreachable the redial cannot
    // mint its attach grant either, so there is no attach storm to prevent -
    // one extra attach per transient mint failure, at most once an hour.
    this.startReauthLoop();
  }

  /**
   * Resets the peer-enforced host-standing watchdog on any evidence the host is
   * alive + bridging (inbound frame / host_attached / reauth_notice). If the
   * host goes silent past the 15-min bound the client fails the session itself
   * (R4-D2) — a revoked host will not enforce its own death.
   */
  /**
   * Records that the HOST itself just spoke on this connection: stamp the
   * clock, advance the frame counter, re-arm the standing watchdog.
   *
   * The three callers are every place an in-channel frame lands - the
   * handshake reply, an established inbound frame, and the open-ack (stamped
   * before that attach's re-subscribe fan-out, so the deadlines it arms
   * measure from it). A
   * relay control frame is deliberately NOT one of them: the relay answers
   * keepalives at its own edge and re-announces host attachment on every
   * burst, so letting those feed this clock is exactly how a session whose
   * host had stopped answering kept re-arming its own 15-minute watchdog and
   * never found out.
   */
  private noteInChannelEvidence(connection: ActiveConnection): void {
    connection.lastInChannelInboundAt = Date.now();
    connection.inChannelFrames += 1;
    // A host frame processed after the relay reported the host leg gone (one
    // already received, or mid-decrypt, when `host_detached` landed) is not
    // standing evidence: the park cleared the watchdog on purpose
    // (`onHostDetached`), and re-arming it here would redial the parked leg
    // at the 15-minute bound.
    if (!connection.hostAttached) {
      return;
    }
    this.armStandingTimer();
  }

  private armStandingTimer(): void {
    // See `PoolSessionOptions`: on a direct leg every keepalive answer is the
    // pool's own, so missed pongs already detect a peer that stopped.
    if (this.dial.kind !== "relay") {
      return;
    }
    if (this.standingTimer !== null) {
      clearTimeout(this.standingTimer);
    }
    const generation = this.connectGeneration;
    this.standingTimer = setTimeout(() => {
      this.standingTimer = null;
      this.handleConnectionLost(
        generation,
        "host-standing-lapsed",
        "host-transport-plane",
      );
    }, HOST_STANDING_BOUND_MS);
  }

  // ---- Wire write + framing helpers -------------------------------------- //

  /**
   * Encodes one logical message into a pull-based chunk source and queues it
   * (ONE queue slot regardless of body size; frames materialize, drawing
   * their per-stream `seq`, as the scheduler pulls). The two deterministic
   * encode failures — `MuxMessageSizeError` (body over the message cap) and
   * `RangeError` (`JSON.stringify` past V8's string ceiling) — THROW to the
   * caller, which owns routing them (a unary rejects its promise, a stream
   * frame fails its stream).
   */
  private enqueueMessage(
    connection: ActiveConnection,
    message: OutboundMessage,
  ): void {
    this.enqueueMessageWithSeq(connection, message, () =>
      this.nextSeq(message.streamId),
    );
  }

  /**
   * {@link enqueueMessage} with the `seq` source supplied by the caller - for
   * the CLOSE that ends a stream whose counter {@link retireOutboundSeq} has
   * already taken out of {@link outboundSeq}.
   */
  private enqueueMessageWithSeq(
    connection: ActiveConnection,
    message: OutboundMessage,
    nextSeq: () => number,
  ): void {
    const source = new OutboundChunkSource(
      message,
      nextSeq,
      connection.bodyCompressionSupported,
    );
    connection.scheduler.enqueue(source);
  }

  /**
   * Takes a stream's counter out of {@link outboundSeq} and returns a source
   * that continues its progression. Frames draw `seq` only when the
   * scheduler pulls them, so a path that deletes the entry and THEN enqueues
   * the stream's CLOSE would send that CLOSE at seq 0 - on a stream whose
   * SUBSCRIBE or REQUEST already drew 0, the host's sequence gate reads that
   * as a reordered or dropped frame and closes the whole session
   * (`SESSION_FRAME_SEQUENCE_MISMATCH`). The closure keeps the map bounded
   * exactly as the delete did, and keeps the CLOSE contiguous.
   */
  private retireOutboundSeq(streamId: number): () => number {
    // A pulled local write can still be withheld while the caller closes.
    // The queued CLOSE must see that write return its unused sequence.
    const counter = this.outboundSeq.get(streamId) ?? { next: 0 };
    this.outboundSeq.delete(streamId);
    return () => counter.next++;
  }

  /**
   * Writes `frame`, reporting the bytes it hands the socket, and that the
   * socket took them. A frame that ends a stream or the connection instead
   * tells nobody inside the call that sent it.
   */
  private async writeFrame(
    generation: number,
    frame: EncodeMuxFrameInput,
    reportSent: (bytes: number) => void,
    reportWritten: () => void,
  ): Promise<void> {
    if (!this.isCurrent(generation)) {
      return;
    }
    const connection = this.connection;
    if (connection === null) {
      return;
    }
    const stream =
      frame.type === MuxFrameType.SUBSCRIBE
        ? this.subscriptions.get(frame.streamId)
        : undefined;
    const declaration =
      stream?.declarationStillAuthorized === undefined
        ? null
        : { streamId: frame.streamId, stream };
    if (
      declaration !== null &&
      !this.stateDeclarationIsAuthorized(declaration)
    ) {
      await Promise.resolve();
      this.refuseUnwritableStateDeclaration(
        generation,
        declaration,
        frame.seq !== 0,
      );
      return;
    }
    // Taken here: once written, a frame is resent only from the ledger, whose
    // bytes carry the bearer themselves.
    const carried = this.takeUnsentBearer(connection, frame);
    let written: EncodeMuxFrameInput = frame;
    let sealedBearer = carried;
    if (frame.type === MuxFrameType.CREDENTIAL_UPDATE) {
      const write =
        carried === null
          ? null
          : this.credentialWriteNow(connection, frame, carried);
      if (write === null) {
        // A queued rotation can lose its bearer before the seal starts.
        if (
          this.dial.kind === "local" &&
          this.localWriteGuards.get(connection)?.mayContinue() === false &&
          this.canDrainLocalReplies(connection)
        ) {
          this.discardLocalControl(connection, frame);
          return;
        }
        await Promise.resolve();
        this.dropUnwritableCredential(generation);
        return;
      }
      written = write.frame;
      sealedBearer = write.bearer;
      if (frame.chunked)
        rememberChunkBearer(connection, frame.seq, write.bearer);
    }
    const pending = this.pendingUnary.get(frame.streamId);
    if (
      pending !== undefined &&
      pending.dispatch === "queued" &&
      !hostDispatchIsCurrent(pending.abortSignal)
    ) {
      this.rejectUnary(
        frame.streamId,
        abortedRequestError(pending.requestId, pending.method),
      );
      return;
    }
    const plaintext = encodeMuxFrame(written);
    let index: number | null = null;
    let start: PulledStart | null = null;
    const firstSend =
      frame.type === MuxFrameType.STREAM_FRAME &&
      connection.withdrawable.isFirst(connection.ledger.sent);
    if (this.dial.kind === "relay" && (isStart(frame) || firstSend)) {
      const owner = firstSend ? "withdrawable" : (pending ?? stream);
      if (owner === undefined) return;
      if (pending) pending.dispatch = "sealing";
      // Pull consumes the source and its sequence. A lost leg must leave this
      // exact plaintext behind without taking a counted place in the ledger.
      start = {
        plaintext,
        owner,
        streamId: frame.streamId,
        declaration,
        // Only REQUEST and SUBSCRIBE defer their debit. An established
        // stream already paid on pull, even if it later substitutes CREDIT.
        bulkBytes:
          !firstSend && frame.qos === QosClass.BULK
            ? (frame.binary?.byteLength ?? plaintext.byteLength)
            : null,
      };
      connection.start = start;
    } else {
      index = this.appendFrame(connection, plaintext, declaration);
      if (pending?.dispatch === "queued") this.commitRequest(pending);
    }
    await this.sealAndSend(
      generation,
      connection,
      plaintext,
      sealedBearer,
      reportSent,
      this.dial.kind === "local"
        ? this.outboundSeq.get(frame.streamId)
        : undefined,
      null,
      declaration,
      reportWritten,
      index,
      start,
    );
  }

  private appendFrame(
    connection: ActiveConnection,
    plaintext: Uint8Array,
    declaration: GuardedStateDeclaration | null,
  ): number | null {
    const index = connection.ledger.append(plaintext);
    connection.withdrawable.prune(connection.ledger);
    if (index !== null && declaration !== null)
      connection.stateDeclarationWrites.set(index, declaration);
    if (connection.stateDeclarationWrites.size > 0)
      this.pruneStateDeclarationWrites(connection);
    return index;
  }

  // The counted gap cannot omit a frame or replay it under a different
  // permission. Retire the session and keep its dispatch evidence intact.
  private writeWithheld(generation: number): void {
    this.handleConnectionLost(
      generation,
      "write-withheld",
      "not-host-evidence",
    );
  }

  private commitRequest(pending: PendingUnary): void {
    pending.detachAbort();
    pending.dispatch = "committed";
    noteHostHandoff(pending.abortSignal);
  }

  /** Permission to start survives a socket loss, never an ended operation. */
  private mayStart(
    connection: ActiveConnection,
    leg: RelaySocket,
    start: PulledStart,
  ): boolean {
    if (this.connection !== connection || connection.start !== start)
      return false;
    const { owner, streamId } = start;
    const subscription = owner instanceof LogicalStream;
    const permitted = leg.permits(startKind(start), streamId);
    if (this.connection !== connection || connection.start !== start)
      return false;
    // The established stream owes this sequence even if it closed after
    // pull. A veto ends the session rather than leaving a hole before CLOSE.
    if (owner === "withdrawable") {
      if (!permitted) this.writeWithheld(connection.generation);
      return permitted;
    }
    const live = subscription
      ? this.subscriptions.get(streamId) === owner
      : this.pendingUnary.get(streamId) === owner;
    if (live && permitted) return true;
    connection.start = null;
    if (!live) return false;
    if (subscription) {
      this.detachStream(streamId);
      try {
        owner.goFatal({
          code: "CLIENT_CLOSED",
          reason: "Subscription withheld before dispatch",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
      } catch (error) {
        console.error("[remote-session] stream close listener threw", error);
      }
    } else {
      owner.dispatch = "queued";
      this.rejectUnary(
        streamId,
        unsentUnaryFailure(
          owner.requestId,
          owner.method,
          "Remote request withheld before dispatch",
        ),
      );
    }
    return false;
  }

  /**
   * A gap frame is sealed afresh. Only the provisional tail can add a count. A
   * credential update carries the bearer read now, under its own seq: the host
   * never counted the gap (it starts at the host's `received`), so it has seen
   * no encoding of this frame, and its sequence gate reads only the seq. The
   * ledger takes a rewrite at the frame's `index` only as it is sent.
   */
  private async writeResentFrame(
    generation: number,
    muxFrame: Uint8Array,
    index: number,
    reportSent: (bytes: number) => void,
    exchange: ResumeExchange,
    start: PulledStart | null,
  ): Promise<void> {
    const connection = this.connection;
    if (!this.isCurrent(generation) || connection === null) {
      return;
    }
    if (start || muxFrame[1] !== MuxFrameType.CREDENTIAL_UPDATE) {
      if (start && !this.mayStart(connection, connection.socket, start)) return;
      // An `open` is never in a gap: only a ready session relinks.
      await this.sealAndSend(
        generation,
        connection,
        muxFrame,
        null,
        reportSent,
        undefined,
        { exchange, replacesIndex: null },
        start
          ? start.declaration
          : (connection.stateDeclarationWrites.get(index) ?? null),
        null,
        start ? null : index,
        start,
      );
      return;
    }
    const frame = decodeMuxFrame(muxFrame);
    const carried = frame.chunked
      ? (connection.writtenChunkBearers.get(frame.seq) ?? null)
      : writtenCredentialBearer(frame);
    const write =
      carried === null
        ? null
        : this.credentialWriteNow(connection, frame, carried);
    if (write === null) {
      this.dropUnwritableCredential(generation);
      return;
    }
    const rewritten = write.frame !== frame;
    await this.sealAndSend(
      generation,
      connection,
      rewritten ? encodeMuxFrame(write.frame) : muxFrame,
      write.bearer,
      reportSent,
      undefined,
      { exchange, replacesIndex: rewritten ? index : null },
      null,
      null,
      null,
      null,
    );
  }

  /**
   * A credential update as written now, under the seq it drew: the bearer is
   * read at this write, not at its enqueue, so a row or owner that changed in
   * between is honoured. The bearer `carried` writes `frame` itself, as
   * enqueued. A new one is written only into one unchunked, uncompressed frame
   * whose new body `enqueueMessage` would frame the same way: one chunk, and,
   * where the connection compresses bodies, under the size at which a frame is
   * compressed. `null` where nothing correct fits the seq: no bearer, or
   * another framing that would need a new one.
   */
  private credentialWriteNow(
    connection: ActiveConnection,
    frame: EncodeMuxFrameInput,
    carried: string,
  ): { readonly frame: EncodeMuxFrameInput; readonly bearer: string } | null {
    const bearer = this.options.auth.readCredentialUpdateBearer();
    if (bearer === null) return null;
    if (bearer === carried) return { frame, bearer };
    const binary = encodeMuxMessageBody(
      { bearer } satisfies CredentialUpdatePayload,
      null,
    );
    if (
      frame.chunked ||
      frame.compressed ||
      binary.byteLength > BULK_CHUNK_SIZE_BYTES ||
      (connection.bodyCompressionSupported &&
        binary.byteLength >= COMPRESSION_MIN_PAYLOAD_BYTES)
    )
      return null;
    return { frame: { ...frame, json: null, binary }, bearer };
  }

  /** Enqueues an `open` or credential update, recording its bearer by seq. */
  private enqueueCredentialFrame(
    connection: ActiveConnection,
    message: OutboundMessage,
    bearer: string,
  ): void {
    this.enqueueMessageWithSeq(connection, message, () => {
      const seq = this.nextSeq(SESSION_CONTROL_STREAM_ID);
      connection.unsentBearers.set(seq, bearer);
      return seq;
    });
  }

  /** The bearer an unsent `open` or credential update carries, taken out. */
  private takeUnsentBearer(
    connection: ActiveConnection,
    frame: EncodeMuxFrameInput,
  ): string | null {
    if (frame.streamId !== SESSION_CONTROL_STREAM_ID) return null;
    const bearer = connection.unsentBearers.get(frame.seq);
    if (bearer === undefined) return null;
    connection.unsentBearers.delete(frame.seq);
    return bearer;
  }

  /**
   * Nothing may be written under a seq already drawn: the connection ends,
   * and the next one starts a fresh ledger, with no resume.
   */
  private dropUnwritableCredential(generation: number): void {
    if (!this.isCurrent(generation)) return;
    const admittedRelay =
      this.dial.kind === "relay" && this.connection?.admitted === true;
    this.handleConnectionLost(
      generation,
      "the session's credential can no longer be written",
      "not-host-evidence",
    );
    // Arm the ordinary rung first. A rotation during teardown may already
    // have supplied the credential. Otherwise its announcement can wake us.
    if (
      admittedRelay &&
      generation === this.connectGeneration &&
      this.backoffTimer !== null &&
      this.credentialWake === "available"
    ) {
      this.credentialWake = "waiting";
      this.wakeCredentialRebuild();
    }
  }

  private wakeCredentialRebuild(): void {
    const timer = this.backoffTimer;
    if (
      this.credentialWake !== "waiting" ||
      timer === null ||
      this.backoffCollapsed ||
      this.dial.kind !== "relay"
    )
      return;

    // Availability only. The fresh dial obtains its own grant and checks
    // authority again at open and send, even if it changed during jitter.
    this.credentialWake = "spent";
    if (
      !this.dial.identityAdmitted() ||
      this.dial.auth.currentFingerprint() === null
    ) {
      this.credentialWake =
        this.backoffTimer === timer ? "waiting" : "available";
      return;
    }
    if (this.backoffTimer === timer)
      this.collapseBackoff("credential available");
  }

  private pruneStateDeclarationWrites(connection: ActiveConnection): void {
    for (const index of connection.stateDeclarationWrites.keys()) {
      if (connection.ledger.retains(index)) break;
      connection.stateDeclarationWrites.delete(index);
    }
  }

  private stateDeclarationIsAuthorized(
    declaration: GuardedStateDeclaration,
  ): boolean {
    return (
      this.subscriptions.get(declaration.streamId) === declaration.stream &&
      declaration.stream.declarationStillAuthorized?.() === true
    );
  }

  private refuseUnwritableStateDeclaration(
    generation: number,
    declaration: GuardedStateDeclaration,
    retireCarrier: boolean,
  ): void {
    const current =
      this.subscriptions.get(declaration.streamId) === declaration.stream;
    if (current) this.detachStream(declaration.streamId);
    // An unconfirmed declaration in the resume gap needs a fresh status
    // proof. The gap must drain before status can continue, so abandon the
    // carrier rather than replay the declaration using a held proof.
    if (retireCarrier) {
      this.handleConnectionLost(
        generation,
        "state selection changed before its subscription was written",
        "not-host-evidence",
      );
    }
    if (current) {
      try {
        declaration.stream.goFatal(stateStreamNeedsSelection());
      } catch (error) {
        console.error("[remote-session] stream close listener threw", error);
      }
    }
  }

  private discardLocalControl(
    connection: ActiveConnection,
    frame: EncodeMuxFrameInput,
  ): void {
    // The local scheduler pulls one frame at a time and has no resume ledger.
    // Reuse an unwritten control seq for the next credit, verdict or ping.
    this.outboundSeq.set(SESSION_CONTROL_STREAM_ID, { next: frame.seq });
    if (frame.type === MuxFrameType.HOST_CREDENTIAL_PROVISION)
      this.localProvisionWrites
        .get(connection)
        ?.bySeq.get(frame.seq)
        ?.done(false);
  }

  /** Only traffic needed to finish previously admitted work may leave. */
  private localDrainFrame(
    connection: ActiveConnection,
    bytes: Uint8Array,
    counter: { next: number } | undefined,
  ): Uint8Array | null {
    const frame = decodeMuxFrame(bytes);
    if (
      frame.type === MuxFrameType.CREDIT ||
      frame.type === MuxFrameType.LOCAL_PING
    )
      return bytes;
    // An unpulled SUBSCRIBE can be cancelled when the owner moves it.
    if (frame.type === MuxFrameType.CLOSE)
      return frame.seq === 0 ? null : bytes;

    if (frame.type === MuxFrameType.CLOUD_VERDICT_UPDATE) {
      // Even a promotion queued before the move must leave this plain local
      // socket demoted. The advertised verdict is a single uncompressed frame.
      return encodeMuxFrame({
        ...frame,
        binary: encodeMuxMessageBody({ cloudAuthorized: false }, null),
      });
    }
    if (frame.streamId === SESSION_CONTROL_STREAM_ID) {
      this.discardLocalControl(connection, frame);
      return null;
    }

    const { streamId, seq } = frame;
    // A concurrent close already purged the queue and captured this same
    // counter. Preserve its CLOSE for a peer that saw any earlier chunk.
    if (counter !== undefined) counter.next = seq;
    const stream = this.subscriptions.get(streamId);
    if (stream === undefined) {
      if (seq === 0) connection.scheduler.dropStreamOutbound(streamId);
      return null;
    }
    if (frame.type === MuxFrameType.SUBSCRIBE) {
      // An unstarted subscription has no peer to CLOSE. A partial, chunked
      // subscribe needs an abort at the first unwritten sequence instead.
      if (seq === 0) this.detachStream(streamId);
      else this.closeStream(streamId, "local-carrier-retired");
      // A status listener runs inside the scheduler write. Its exception
      // must not look like a physical write failure to the other streams.
      try {
        stream.goFatal({
          code: "CLIENT_CLOSED",
          reason:
            "Local carrier retired before the subscription finished sending",
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
      } catch (error) {
        console.error("[remote-session] stream close listener threw", error);
      }
    } else {
      connection.scheduler.dropStreamOutbound(streamId);
    }
    return null;
  }

  /**
   * Seals and sends `muxFrame`, reporting its bytes once it reaches the
   * socket. `replacesIndex` names the ledger entry the bytes rewrite, recorded
   * in the same step as the send. `exchange` is the resume round a gap frame
   * is resent for, `null` for a first write.
   */
  private async sealAndSend(
    generation: number,
    connection: ActiveConnection,
    muxFrame: Uint8Array,
    sealedBearer: string | null,
    reportSent: (bytes: number) => void,
    localSequence: { next: number } | undefined,
    resume: { exchange: ResumeExchange; replacesIndex: number | null } | null,
    declaration: GuardedStateDeclaration | null,
    reportWritten: (() => void) | null,
    index: number | null,
    start: PulledStart | null,
  ): Promise<void> {
    const exchange = resume?.exchange ?? null;
    const replacesIndex = resume?.replacesIndex ?? null;
    const leg = connection.socket;
    // An interrupted seal stays in the ledger or at its uncounted tail.
    // Both exits decide the operation's fate before releasing this writer.
    // The skipped seal's Noise counter is never reused. A frame sealed under a
    // retired channel is never written: the park's rebuild opens afresh.
    const current = (): boolean =>
      this.isLegCurrent(connection, leg) &&
      !connection.channelRetired &&
      (exchange === null
        ? start === null || connection.hostAttached
        : connection.resumeExchange === exchange);
    const inSendersStep = this.writesInSendersStep(connection, muxFrame);
    let sealed = muxFrame;
    if (!inSendersStep) {
      try {
        sealed = await connection.channel.encrypt(muxFrame);
        if (index !== null && current()) {
          const replacement = connection.withdrawable.replace(
            index,
            muxFrame,
            connection.ledger,
          );
          if (replacement !== null) {
            // A withdrawal can arrive during either the initial seal or a
            // resume seal. The unused ciphertext never reaches the socket.
            muxFrame = replacement;
            sealed = await connection.channel.encrypt(replacement);
          }
        }
      } catch (cause) {
        if (start && !this.mayStart(connection, leg, start)) return;
        if (!current()) return;
        throw cause;
      }
    }
    if (!current()) {
      if (start) this.mayStart(connection, leg, start);
      return;
    }
    // An unadmitted OPEN still needs dial permission. The relay socket
    // checks the operation itself on every write, including admitted updates.
    if (
      sealedBearer !== null &&
      !connection.admitted &&
      this.dial.kind === "relay" &&
      !this.dial.identityAdmitted()
    ) {
      this.withholdUnadmittedLeg();
      return;
    }
    // A sealed `open` or credential update can be neither read again nor
    // skipped: one whose credential may no longer be written ends the
    // connection, and the next dial reads its own.
    if (
      sealedBearer !== null &&
      this.dial.kind === "relay" &&
      this.dial.auth.sealedStillWritable?.(sealedBearer) === false
    ) {
      this.dropUnwritableCredential(generation);
      return;
    }
    if (this.dial.kind === "local") {
      const guards = this.localWriteGuards.get(connection);
      if (guards === undefined || !guards.mayContinue()) {
        if (guards === undefined || !this.canDrainLocalReplies(connection)) {
          this.dropUnwritableCredential(generation);
          return;
        }
        const allowed = this.localDrainFrame(
          connection,
          muxFrame,
          localSequence,
        );
        if (allowed === null) return;
        sealed = allowed;
      } else if (
        sealedBearer !== null &&
        !guards.mayWriteCredential(sealedBearer)
      ) {
        this.dropUnwritableCredential(generation);
        return;
      }
    }
    const provision =
      this.dial.kind === "local" &&
      muxFrame[1] === MuxFrameType.HOST_CREDENTIAL_PROVISION
        ? this.localProvisionWrites
            .get(connection)
            ?.bySeq.get(decodeMuxFrame(muxFrame).seq)
        : undefined;
    if (
      this.dial.kind === "local" &&
      muxFrame[1] === MuxFrameType.HOST_CREDENTIAL_PROVISION &&
      (provision === undefined || !provision.mayWrite())
    ) {
      this.dropUnwritableCredential(generation);
      return;
    }
    if (!current()) return;
    if (
      declaration !== null &&
      !this.stateDeclarationIsAuthorized(declaration)
    ) {
      // A cancelled or withheld start has no peer state. A live declaration
      // that lost its own proof still requires a fresh selection and carrier.
      if (start && !this.mayStart(connection, leg, start)) return;
      this.refuseUnwritableStateDeclaration(generation, declaration, true);
      return;
    }
    // A rewrite reaches the ledger only as it is sent; one that would evict a
    // retained frame to fit is not sent, and its entry stands.
    if (
      replacesIndex !== null &&
      !connection.ledger.replace(replacesIndex, muxFrame)
    ) {
      this.dropUnwritableCredential(generation);
      return;
    }
    const kind = relayWriteKind(muxFrame[1], start, exchange !== null);
    // Only the permission hook needs the stream id of a continuation or
    // replay. Read its mux header without decoding the body.
    const streamId =
      start?.streamId ??
      (this.permit
        ? new DataView(
            muxFrame.buffer,
            muxFrame.byteOffset,
            muxFrame.byteLength,
          ).getUint32(2)
        : null);
    if (start) {
      if (!this.mayStart(connection, leg, start) || !current()) return;
      if (start.owner === "withdrawable") {
        // Permission itself can withdraw the send. Keep the original start
        // through the substitute seal, including a loss during that seal.
        const substitute = connection.withdrawable.replace(
          connection.ledger.sent,
          muxFrame,
          connection.ledger,
        );
        if (substitute !== null) {
          muxFrame = substitute;
          try {
            sealed = await connection.channel.encrypt(substitute);
          } catch (cause) {
            if (!this.mayStart(connection, leg, start) || !current()) return;
            throw cause;
          }
          if (!this.mayStart(connection, leg, start) || !current()) return;
        }
      }
      connection.start = null;
      index = this.appendFrame(connection, muxFrame, declaration);
      if (start.bulkBytes !== null)
        connection.scheduler.spendBulkCredit(start.bulkBytes);
      if (
        start.owner !== "withdrawable" &&
        !(start.owner instanceof LogicalStream)
      )
        this.commitRequest(start.owner);
    }
    // A SUBSCRIBE is sent from here on, whatever the socket answers: the host
    // may act on a write that reports failure. Before here (a seal that
    // rejected, a leg that went while it sealed) nothing left this client, so
    // the subscription may still replay its start. Both the first write and a
    // ledger resend pass through here.
    const subscribeStreamId = encodedSubscribeStreamId(muxFrame);
    if (subscribeStreamId !== null) {
      const stream = this.subscriptions.get(subscribeStreamId);
      if (stream !== undefined) {
        stream.noteOpenRequestSent(connection.socket);
        if (this.dial.kind === "local")
          this.localWriteGuards
            .get(connection)
            ?.sent.set(stream, subscribeStreamId);
      }
      this.inboundTransfers.noteSubscribeSent(subscribeStreamId, Date.now());
    }
    const streamIndex =
      muxFrame[1] === MuxFrameType.STREAM_FRAME ? index : null;
    if (streamIndex !== null) connection.withdrawable.handedOff(streamIndex);

    // Signal handoff and the caller's dial capture can both reenter. Before
    // leaving a counted attempt for replay, check its original permission
    // even if the callback already detached the leg.
    if (start !== null || subscribeStreamId !== null || streamIndex !== null) {
      if (this.connection !== connection) return;
      if (!leg.permits(kind, streamId)) {
        if (this.connection === connection) this.writeWithheld(generation);
        return;
      }
      if (!current()) return;
    }
    // Charged whatever the socket answers: the bytes may have left.
    reportSent(
      this.dial.kind === "local" ? sealed.byteLength : muxFrame.byteLength,
    );
    // The first pull is this grant's send. A gap replay seals the same
    // CREDIT again and must not take the next grant off the queue.
    if (
      exchange === null &&
      muxFrame[1] === MuxFrameType.CREDIT &&
      decodeMuxFrame(muxFrame).streamId === SESSION_CONTROL_STREAM_ID
    ) {
      this.noteInboundCreditSent();
    }
    const result = leg.sendOperation(sealed, kind, streamId);
    if (result !== "sent") {
      if (inSendersStep) {
        // Losing the leg ends streams, and their listeners may not run inside
        // the call that is still sending on one of them.
        await Promise.resolve();
        if (!current()) return;
      }
      if (result === "withheld") this.writeWithheld(generation);
      else
        this.handleLegLost(generation, "write-failed", "host-transport-plane");
      return;
    }
    if (subscribeStreamId !== null)
      notifySubscribeWritten(
        this.subscriptions.get(subscribeStreamId)?.onSubscribeWritten,
        "mux",
      );
    provision?.done(true);
    reportWritten?.();
  }

  /**
   * Whether `muxFrame` reaches the socket before its sender's call returns.
   * Nothing is sealed on the way to this computer, and awaiting a seal that
   * does nothing would put a person's message, or the question a chat opens
   * with, behind every drawing the same key press has queued. Only for a frame
   * of a stream or a request, on a connection that may still write: any other
   * outcome ends or drains the connection, which must not happen inside the
   * sender's call.
   */
  private writesInSendersStep(
    connection: ActiveConnection,
    muxFrame: Uint8Array,
  ): boolean {
    return (
      this.dial.kind === "local" &&
      SENDERS_STEP_FRAMES.has(muxFrame[1]) &&
      this.localWriteGuards.get(connection)?.mayContinue() === true
    );
  }

  private nextSeq(streamId: number): number {
    let counter = this.outboundSeq.get(streamId);
    if (counter === undefined) {
      counter = { next: 0 };
      this.outboundSeq.set(streamId, counter);
    }
    return counter.next++;
  }

  private allocateStreamId(): number {
    const id = this.nextStreamId;
    this.nextStreamId += 1;
    return id;
  }

  // ---- Pending unary bookkeeping ----------------------------------------- //

  private findPendingByRequestId(
    requestId: string,
  ): { streamId: number; entry: PendingUnary } | null {
    for (const [streamId, entry] of this.pendingUnary) {
      if (entry.requestId === requestId) {
        return { streamId, entry };
      }
    }
    return null;
  }

  private clearPendingUnary(streamId: number): void {
    const entry = this.pendingUnary.get(streamId);
    if (entry === undefined) {
      return;
    }
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
    }
    entry.detachAbort();
    this.pendingUnary.delete(streamId);
    // The stream's `outboundSeq` entry is NOT cleared here: `rejectUnary`
    // still has a CLOSE to send on it. Each caller retires the counter itself.
  }

  /**
   * Only a committed request has a peer stream to CLOSE. A timeout during
   * sealing retains its uncertain outcome, even if the seal never finishes.
   * Cancellation before handoff can still withdraw the start.
   */
  private rejectUnary(streamId: number, error: HostRpcError): void {
    const entry = this.pendingUnary.get(streamId);
    if (entry === undefined) {
      return;
    }
    this.clearPendingUnary(streamId);
    this.traffic?.end(streamId, true);
    const nextSeq = this.retireOutboundSeq(streamId);
    // A rejected unary's stream is terminal. Drop any still-queued request
    // upload, clear any partial response accumulator, tombstone the id so a
    // late response chunk (e.g. one landing after the 30s timeout) can't
    // seed a fresh accumulator, and CLOSE the stream so the host drops its
    // own queued response instead of finishing a transfer nobody awaits.
    const connection = this.connection;
    if (connection !== null) {
      connection.scheduler.dropStreamOutbound(streamId);
      if (!this.inboundTransfers.callerCloseSuppressed(streamId)) {
        this.finishInboundTransfer(streamId, "close");
      }
      connection.reassembler.forget(streamId);
    }
    this.markStreamTerminal(streamId);
    if (entry.dispatch !== "committed") {
      if (
        entry.dispatch === "sealing" &&
        !(error instanceof HostRequestAbortedError)
      )
        markMayHaveReachedHost(error);
      entry.reject(error);
      return;
    }
    markMayHaveReachedHost(error);
    if (this.phase === "ready" && connection !== null) {
      this.enqueueMessageWithSeq(
        connection,
        {
          type: MuxFrameType.CLOSE,
          streamId,
          qos: QosClass.INTERACTIVE,
          json: { reason: "unary request rejected" },
          binary: null,
        },
        nextSeq,
      );
    }
    entry.reject(error);
  }

  /**
   * Records `streamId` as terminal (client mirror of the host's R-2 /
   * `r2-host-stream-tombstone` invariant) so a later relay-delayed frame for
   * it is dropped before `reassembler.accept` instead of resurrecting a
   * fresh accumulator. Bounded: streamIds are monotonic and never reused
   * within a session, so evicting the oldest tombstone (insertion order,
   * which tracks the terminal frontier) once the cap is hit never re-admits
   * a still-active stream.
   */
  private markStreamTerminal(streamId: number): void {
    this.clearOutboundFrameDeadline(streamId);
    if (this.terminalStreamIds.has(streamId)) {
      return;
    }
    this.terminalStreamIds.add(streamId);
    if (this.terminalStreamIds.size > MAX_TERMINAL_STREAM_IDS) {
      const oldest = this.terminalStreamIds.values().next().value;
      if (oldest !== undefined) {
        this.terminalStreamIds.delete(oldest);
      }
    }
  }

  /**
   * An in-progress or committed request is uncertain. Its rejection is marked so
   * callers can tell it from a host refusal, which arrives as the same class.
   * The mark lives on the error, so `failure` mints one per call. A closed
   * session has no retry to offer, so a call never sealed keeps the terminal
   * verdict with the local pre-send mark.
   */
  private rejectAllPendingUnary(failure: () => HostRpcError): void {
    for (const [streamId, entry] of Array.from(this.pendingUnary)) {
      this.traffic?.end(streamId, true);
      this.clearPendingUnary(streamId);
      this.outboundSeq.delete(streamId);
      const error = failure();
      if (entry.dispatch !== "queued") {
        markMayHaveReachedHost(error);
      } else {
        markRequestNotSent(error);
      }
      entry.reject(error);
    }
  }

  /**
   * Only a queued call keeps its pre-send retry license on a drop.
   */
  private rejectPendingOnConnectionDrop(): void {
    for (const [streamId, entry] of Array.from(this.pendingUnary)) {
      this.traffic?.end(streamId, true);
      this.clearPendingUnary(streamId);
      this.outboundSeq.delete(streamId);
      if (entry.dispatch === "queued") {
        entry.reject(
          unsentUnaryFailure(
            entry.requestId,
            entry.method,
            "Remote session dropped before the request was sent",
          ),
        );
        continue;
      }
      entry.reject(
        entry.replaySafe
          ? retryableUnaryFailure(
              entry.requestId,
              entry.method,
              "Remote session dropped before the response arrived",
            )
          : new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "Remote session dropped before the response arrived",
              requestId: entry.requestId,
              method: entry.method,
              fatalDetails: null,
            }),
      );
    }
  }

  // ---- Small helpers ----------------------------------------------------- //

  private markStreamsReconnecting(retryCause: FatalErrorDetails | null): void {
    for (const stream of this.subscriptions.values()) {
      stream.notifyStatus("reconnecting", null, retryCause);
    }
  }

  /**
   * Records that a stream has produced inbound evidence on the current attach.
   *
   * Read by the stall diagnostic only. It is deliberately NOT an input to the
   * session's ready boundary: what one stream has to say is a fact about that
   * stream, and a session cannot be held un-ready by a subscription whose
   * subject has simply not changed.
   */
  private markStreamRestored(streamId: number): void {
    // The first-evidence deadline's whole question is "has anything arrived on
    // this subscribe", and this is the one function both answer sites reach -
    // the in-flight chunk path and the completed-frame path. Cleared ahead of
    // the guard: an id no longer subscribed has no deadline worth keeping
    // either.
    this.clearFirstFrameDeadline(streamId);
    this.clearOutboundFrameDeadline(streamId);
    if (!this.subscriptions.has(streamId)) {
      return;
    }
    this.restoredStreamIds.add(streamId);
  }

  /**
   * Crosses the ready boundary for the CURRENT generation, once.
   *
   * The boundary is the host's own answer: `open`/`openAck` accepted in-channel
   * for this generation. That is first-hand host evidence rather than the
   * relay's - the ack travels through the Noise channel, so a relay that
   * accepted a socket cannot produce one - and it is the strongest statement
   * about the CONNECTION that any single frame can carry.
   *
   * Deliberately NOT a poll of the subscriptions. Requiring an inbound frame
   * per stream asks each one to prove something many of them cannot: an
   * event-only subscription emits when its subject changes and is otherwise
   * silent by contract, so a session carrying frames for every other stream
   * stayed un-ready for as long as the quiet one had nothing to say - and with
   * it the announcement, the availability-recovery signal and the host's
   * death-streak clearance. A verdict about the connection cannot be a
   * conjunction over what the application happens to be saying on it.
   *
   * Per-stream restore evidence keeps its own jobs: each stream's status stays
   * `reconnecting` until its data lands, the reassembly watchdog paces
   * in-flight transfers, and the stall diagnostic reports streams that stay
   * silent after an attach. Those are statements about STREAMS, and a consumer
   * that needs one reads it there.
   */
  private maybeReachReadyBoundary(): void {
    const connection = this.connection;
    if (
      this.phase !== "ready" ||
      this.readyBoundaryGeneration === this.connectGeneration ||
      // The same conjunction {@link isReady} answers, and for the same reason:
      // this is where the session is ANNOUNCED, and an announcement pins the
      // host's lease `ready` and suppresses its death evidence until it is
      // retracted. A relay `host_detached` can land between the host's ack and
      // this crossing - the ack's decrypt is awaited while control frames
      // dispatch synchronously - and crossing anyway would announce a live
      // session for a host whose leg is gone, re-arm the probation a detach
      // had just stood down, and publish a recovery that `isReady()` denies in
      // the same tick. `onHostAttached` runs a full re-attach, which reaches
      // this crossing honestly.
      connection === null ||
      !connection.hostAttached
    ) {
      return;
    }
    this.readyBoundaryGeneration = this.connectGeneration;
    this.finishDial();
    // A force recorded against this generation is satisfied by reaching
    // ready: a fresh attach is everything it could have bought. Consumed
    // unspent, so it cannot leak onto a later, unrelated loss.
    this.pendingForceGeneration = null;
    this.armStableResetTimer();
    // Order matters: the breakdown reads `hasReachedReadyOnce` to decide
    // whether this was a REATTACH at all, so the flag is raised after it.
    this.logReattachBreakdown();
    this.hasReachedReadyOnce = true;
    // The ready boundary is the ONLY site that mints a session id, and it runs
    // once per connect generation (the guard above). Order matters: the dial
    // success clears the host's death streak, and the announcement then makes
    // every later failure for this host inert until the session is retracted.
    this.evidence?.dialSuccess(
      this.options.hostId,
      this.dialAttemptId(this.connectGeneration),
      connection.hostInstanceId,
    );
    this.announceSession(this.openingSessionId(), connection.hostInstanceId);
    // Recovery is NOT held behind the dwell either: every ready boundary is
    // availability evidence, the clean first open included - queries that
    // raced this session's first dial have already errored pre-send and
    // exhausted their retry, and this emission is the only automatic signal
    // that can un-strand them (see the `subscribeAvailabilityRecovered`
    // contract). Delaying forgiveness must never mean delaying the data
    // coming back.
    this.emitAvailabilityRecovered();
    this.emitHostAttached();
  }

  private clientStreamCanonical(method: string): SchemaVersion {
    const canonical = this.clientManifests.stream[method];
    return canonical ?? { major: 1, minor: 0 };
  }

  // ---- Selection-authority evidence (redesign P1.3) ---------------------- //

  /** One dial attempt per connect generation (the contract's attempt identity). */
  private dialAttemptId(generation: number): string {
    // A relink dials again on the same generation.
    const relinks =
      this.connection?.generation === generation
        ? this.connection.relinkDials
        : 0;
    return relinks === 0
      ? `${this.evidenceScope}#${generation}`
      : `${this.evidenceScope}#${generation}-relink-${relinks}`;
  }

  /**
   * A credential-plane event, which is never tied to a dial: revalidation can
   * run several times inside one generation, and each needs its own id or the
   * authority's dedup would keep only the first.
   */
  private credentialAttemptId(): string {
    this.reauthEvidenceSeq += 1;
    return `${this.evidenceScope}#auth-${this.reauthEvidenceSeq}`;
  }

  /**
   * Forwards a host-published restart tombstone to the selection authority.
   *
   * Every observation is forwarded, including duplicates across reconnects:
   * the authority keys episodes by (hostId, tombstoneId) and a repeat receipt
   * is inert by contract, so suppressing here would only add a second,
   * weaker copy of a rule that already exists in the one place that can
   * enforce it across every window in the app.
   */
  private reportRestartIntentIfPresent(details: FatalErrorDetails): void {
    const restartIntent = details.restartIntent;
    if (restartIntent === undefined) {
      return;
    }
    this.evidence?.restartIntent(
      this.options.hostId,
      restartIntent.tombstoneId,
      restartIntent.expiresAt,
    );
  }

  private reportFinalStopIfMatched(
    connection: ActiveConnection,
    details: FatalErrorDetails,
  ): boolean {
    const hostInstanceId = connection.hostInstanceId;
    if (!isFinalStopForHostInstance(details, hostInstanceId)) {
      return false;
    }
    this.evidence?.finalStop(this.options.hostId, hostInstanceId);
    return true;
  }

  /** The caller classifies a failed dial from its own transport evidence. */
  private reportEvidenceOutcome(
    attemptId: string,
    outcome: "refusal" | "indeterminate" | "relay-before-open",
  ): void {
    const hostId = this.options.hostId;
    const evidence = this.evidence;
    if (evidence === null) {
      return;
    }
    if (outcome === "indeterminate") {
      evidence.dialIndeterminate(hostId, attemptId);
      return;
    }
    evidence.dialRefusal(hostId, attemptId, outcome === "relay-before-open");
  }

  /**
   * Detaches the current park from the connection so the teardown that
   * follows does not end it: the loss funnel ends it itself, AFTER reporting
   * the loss, so one loss reaches the authority as its refusal first and its
   * withdrawal second - never as a host returned to the pick by the
   * withdrawal and taken out again by the refusal.
   */
  private takeReportedPark(): string | null {
    const parkId = this.reportedParkId;
    this.reportedParkId = null;
    return parkId;
  }

  /**
   * The other half of the park's `host-absent` reports: the connection that
   * made them is going, so it is no longer watching for the host to attach.
   * The authority uses an absence only for as long as the connection that saw
   * it could see the host come back.
   */
  private endPark(parkId: string | null): void {
    if (parkId === null) return;
    try {
      this.evidence?.hostAbsenceEnded(this.options.hostId, parkId);
    } catch {
      // The park has already ended. Its observer cannot interrupt recovery.
    }
  }

  private openingSessionId(): string {
    return `${this.evidenceScope}:s${this.connectGeneration}`;
  }

  private announceSession(
    sessionId: string,
    hostInstanceId: string | undefined,
  ): void {
    // A generation cannot reach its ready boundary twice, so an announcement
    // while one is outstanding would mean the retraction funnel was bypassed.
    // Retract first rather than leaking the previous id.
    this.retractSession(false);
    this.announcedSessionId = sessionId;
    this.evidence?.established(
      this.options.hostId,
      sessionId,
      this.dial.kind === "pool" ? undefined : (hostInstanceId ?? null),
    );
  }

  private retractSession(idle: boolean): void {
    const sessionId = this.announcedSessionId;
    if (sessionId === null) return;
    this.announcedSessionId = null;
    this.evidence?.lost(this.options.hostId, sessionId, idle);
  }

  /**
   * Whether `leg` still carries `connection`. What a completion that can outlive
   * its leg has to ask: a relink keeps the generation, and `relinking` reads
   * false again once a claim's ack lands, so neither can say which leg it was.
   */
  private isLegCurrent(
    connection: ActiveConnection,
    leg: RelaySocket,
  ): boolean {
    return (
      this.connection === connection &&
      connection.socket === leg &&
      !connection.relinking
    );
  }

  private isCurrent(generation: number): boolean {
    return (
      generation === this.connectGeneration &&
      this.connection !== null &&
      this.connection.generation === generation &&
      this.phase !== "closed"
    );
  }

  private emitClosed(): void {
    this.stopDialDemand?.();
    this.feedHostAbsent = false;
    this.finishDial();
    const listeners = Array.from(this.closedListeners);
    this.closedListeners.clear();
    this.availabilityRecoveredListeners.clear();
    this.readinessLostListeners.clear();
    this.hostAttachedListeners.clear();
    // Retired AFTER its last notification, not before: both terminal paths
    // (`close`, `goTerminalFatal`) run `teardownConnection` first, and that is
    // where the final `unknown` publish is delivered. A retired session can
    // never answer anything but `unknown` again, so a retained observer is
    // pure retention - the closure, and everything it captured, outliving the
    // session that was cached for it.
    this.methodSupportListeners.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.error("[remote-session] closed listener threw", error);
      }
    }
  }

  /**
   * Reconciles the published-readiness latch with reality and emits the DOWN
   * edge if one just happened. Safe to call from any state mutation; calling
   * it too often costs a boolean compare, calling it too rarely is the bug.
   */
  private syncReadinessLatch(): void {
    const ready = this.isReady();
    if (ready === this.lastPublishedReadiness) {
      return;
    }
    this.lastPublishedReadiness = ready;
    if (ready) {
      // The UP edge belongs to `subscribeAvailabilityRecovered`, which fires
      // at the ready boundary with more precise timing than this latch has.
      // Recording it here only keeps the next DOWN edge detectable.
      return;
    }
    // Guarded per listener, same reason as the recovered emitter: this runs
    // inside inbound frame dispatch and a throwing consumer must not break
    // message processing or the other listeners.
    for (const listener of Array.from(this.readinessLostListeners)) {
      try {
        listener();
      } catch (error) {
        console.error("[remote-session] readiness-lost listener threw", error);
      }
    }
  }

  private emitAvailabilityRecovered(): void {
    // Keep the loss latch in step on the way up, or the next DOWN edge is
    // invisible: an un-synced latch still reads `false` and the transition
    // compares equal.
    this.syncReadinessLatch();
    // Guarded per listener: the emission happens inside inbound frame
    // dispatch, so a throwing consumer must not break the session's message
    // processing or the other listeners (parity with `WsStreamClient`).
    for (const listener of Array.from(this.availabilityRecoveredListeners)) {
      try {
        listener();
      } catch (error) {
        console.error(
          "[remote-session] availability-recovered listener threw",
          error,
        );
      }
    }
  }

  /** The UP edge of {@link isHostAttached}; see `subscribeHostAttached`. */
  private emitHostAttached(): void {
    if (!this.isHostAttached()) {
      return;
    }
    // Guarded per listener, same reason as the recovered emitter.
    for (const listener of Array.from(this.hostAttachedListeners)) {
      try {
        listener();
      } catch (error) {
        console.error("[remote-session] host-attached listener threw", error);
      }
    }
  }

  private takeDoorAdmission(): (() => void) | null {
    const release = this.doorAdmission;
    this.doorAdmission = null;
    return release;
  }

  private teardownConnection(
    reason: string,
    keepLeg: boolean,
    idle: boolean,
  ): void {
    // THE retraction funnel. All three teardown paths pass through here -
    // `dropConnection` (a transport loss), `goTerminalFatal` (a revoked
    // credential, a mid-session plan downgrade, an incompatible handshake) and
    // the caller's `close()`. Anchoring the retraction at `dropConnection`
    // instead would leave a session announced forever on the two terminal
    // paths, and an announced session suppresses ALL death evidence for its
    // host and pins the lease `ready` - so the host could never be declared
    // dead again. A consumer `close()` reaching here is correct too: the
    // session really has ended, and the authority's transitions are
    // idempotent, so a redundant retraction costs nothing while a missing one
    // is the defect.
    // A listener can reenter or throw while a redial is already armed.
    // Make the old gap unreachable before calling any of them.
    const connection = this.connection;
    this.connection = null;
    connection?.scheduler.stop();
    connection?.ledger.drop();
    const parkId = this.takeReportedPark();
    const release = this.takeDoorAdmission();
    this.openFrameBearer = null;
    this.openFrameCloudAuthorized = undefined;
    this.clearPhaseTimer();
    this.clearParkTimer();
    this.clearReauthTimer();
    this.clearStandingTimer();
    this.clearMaskTimer();
    this.clearHoldTimer();
    this.clearOpeningBudgetTimer();
    this.clearResumeAckTimer();
    // A drop from ANY other cause - a relay close, a `host_attached` rebuild,
    // a person's Retry - leaves no silence timer to fire against the next
    // generation. Both also re-check `isCurrent` when they fire, so these are
    // hygiene rather than correctness: they keep a torn-down generation from
    // leaking a 5s timer or logging a phantom verdict line.
    this.clearSilenceProbe();
    this.clearAllFirstFrameDeadlines();
    this.clearAllOutboundFrameDeadlines();
    // The connection did not survive its dwell, so the streak is not forgiven.
    // This is the single choke point for losing a connection - every drop,
    // fatal and caller close routes through here - which is what keeps the
    // survival test honest without a clear() at each call site.
    this.clearStableResetTimer();
    const adopting = this.adoptingLeg;
    try {
      this.retractSession(idle);
    } catch {
      // A failed loss observer cannot strand the park, admission or waiters.
    }
    this.endPark(parkId);
    releaseAdmission(release);
    if (connection !== null && connection.hostManifest !== null) {
      this.notifyMethodSupportListeners();
    }
    if (adopting !== null && this.adoptingLeg === adopting) {
      adopting.socket.close(1000, reason);
      this.adoptingLeg = null;
      // The adoption ends here, so the leg does: either the close above ends
      // it, or it had already ended while waiting and that close is the one it
      // delivered - which nothing has acted on, and nothing will, because the
      // connection that would have replayed it never exists. `adoptFreshLeg`
      // only ever adopts a leg the relay acknowledged, so either way it
      // carried a session and its end is the next dial's `prev`. Reported
      // unconditionally because an adopting leg has no connection to hold that
      // fact: the one it came from was torn down with `keepLeg`, and the one
      // it is bound for does not exist until its channel does.
      this.recordReplacedLeg(true, adopting.legEnd ?? { code: 1000, reason });
    }
    if (connection === null) {
      return;
    }
    try {
      this.localPreparedOpens.get(connection)?.onEnded();
    } catch {
      // An admission observer must not interrupt socket and resolver teardown.
    }
    const provisions = this.localProvisionWrites.get(connection);
    if (provisions !== undefined) {
      for (const done of [...provisions.pending]) done(false);
      this.localProvisionWrites.delete(connection);
    }
    if (connection.legEnd !== null) {
      this.recordReplacedLeg(connection.legAttached, connection.legEnd);
    } else if (!keepLeg) {
      // The synthetic 1000 is the close below, so a leg this teardown KEEPS (a
      // rebuild adopting it) has not ended here and reports nothing. Its own
      // end comes from whichever teardown does end it - as an adopting leg
      // above, or under the connection it was installed into.
      this.recordReplacedLeg(connection.legAttached, { code: 1000, reason });
    }
    const transferVerdict: InboundTransferVerdict =
      reason === "closed-by-caller" || reason === "session-fatal"
        ? "close"
        : "connection-drop";
    for (const line of this.inboundTransfers.releaseAll(
      transferVerdict,
      Date.now(),
    )) {
      console.info(line);
    }
    connection.reassembler.reset();
    if (!keepLeg) {
      connection.socket.close(1000, reason);
    }
    connection.channel.wipe();
  }

  private armPhaseTimer(
    generation: number,
    timeoutMs: number,
    cause: string,
  ): void {
    this.clearPhaseTimer();
    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      if (
        cause === "local-switch-timeout" &&
        "localUrl" in this.options &&
        this.localPendingAck?.generation === generation
      ) {
        this.options.onLegacyRequired();
        this.close();
        return;
      }
      this.handleLegLost(generation, cause, "host-transport-plane");
    }, timeoutMs);
  }

  private clearPhaseTimer(): void {
    if (this.phaseTimer !== null) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  private clearReauthTimer(): void {
    if (this.reauthTimer !== null) {
      clearTimeout(this.reauthTimer);
      this.reauthTimer = null;
    }
  }

  /**
   * Whether the current connection is parked BEFORE its ready boundary: the
   * relay answered its attach with `host_detached`, the phase timer is
   * cleared, and nothing moves until `host_attached` (a rebuild), a caller's
   * `forceReconnect`, or the socket itself dropping. The ready-state park (a
   * mid-session `host_detached`) is the same shape one phase later and is
   * recognised by `phase === "ready" && !hostAttached` where it matters.
   */
  private isParkedBeforeReady(): boolean {
    const connection = this.connection;
    return (
      connection !== null &&
      !connection.hostAttached &&
      (this.phase === "handshaking" || this.phase === "opening")
    );
  }

  /**
   * Ready-phase park after `RESUME_MASK_MS` has lapsed with the host still
   * detached on an open relay leg and no resume exchange in flight.
   */
  private isParkedAfterReady(): boolean {
    const connection = this.connection;
    return (
      connection !== null &&
      this.phase === "ready" &&
      !connection.relinking &&
      !connection.hostAttached &&
      !connection.masked &&
      connection.resumeExchange === null
    );
  }

  private isParkedAbsent(): boolean {
    return this.isParkedBeforeReady() || this.isParkedAfterReady();
  }

  /**
   * One refusal now, and another every `NOISE_HANDSHAKE_TIMEOUT_MS` while the
   * park lasts — the cadence the handshake timeout gave the authority before
   * parking existed, so a host that is really gone still reaches the
   * confirmed-death streak at the same pace, with no attach behind each
   * report. Each report carries its own attempt id, because the authority
   * de-duplicates by it. Ends with the park: the timer is cleared by
   * `teardownConnection` (every rebuild, drop and close goes through it) and
   * re-checked on fire.
   */
  private reportParkedRefusal(generation: number): void {
    this.parkedRefusals += 1;
    const parkId = `${this.evidenceScope}#${generation}`;
    this.reportedParkId = parkId;
    this.evidence?.dialHostAbsent(
      this.options.hostId,
      `${parkId}-no-host-${this.parkedRefusals}`,
      parkId,
    );
    // RE-CHECK AFTER THE EXTERNAL CALLBACK. `dialHostAbsent` hands
    // control to the selection authority synchronously, and a verdict that
    // retires this host (this report may be the one that confirms its death)
    // can close this very session, or redial it, before the call returns.
    // Teardown has cleared every timer by then; arming one here would hold the
    // closed session for another interval (see the clock park for the same
    // hazard and the same remedy).
    if (!this.isCurrent(generation) || !this.isParkedAbsent()) {
      return;
    }
    this.armParkTimer(generation);
  }

  private armParkTimer(generation: number): void {
    this.clearParkTimer();
    this.parkTimer = setTimeout(() => {
      this.parkTimer = null;
      if (!this.isCurrent(generation) || !this.isParkedAbsent()) {
        return;
      }
      this.reportParkedRefusal(generation);
    }, NOISE_HANDSHAKE_TIMEOUT_MS);
  }

  private clearMaskTimer(): void {
    if (this.maskTimer !== null) {
      clearTimeout(this.maskTimer);
      this.maskTimer = null;
    }
  }

  private clearOpeningBudgetTimer(): void {
    if (this.openingBudgetTimer !== null) {
      clearTimeout(this.openingBudgetTimer);
      this.openingBudgetTimer = null;
    }
  }

  private clearHoldTimer(): void {
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
  }

  private clearResumeAckTimer(): void {
    if (this.resumeAckTimer !== null) {
      clearTimeout(this.resumeAckTimer);
      this.resumeAckTimer = null;
    }
  }

  private clearParkTimer(): void {
    if (this.parkTimer !== null) {
      clearTimeout(this.parkTimer);
      this.parkTimer = null;
    }
  }

  private clearStandingTimer(): void {
    if (this.standingTimer !== null) {
      clearTimeout(this.standingTimer);
      this.standingTimer = null;
    }
  }

  /**
   * Re-opens ONE logical stream after a retryable per-stream fatal, on a
   * per-stream backoff so a resolver that keeps failing its init cannot spin.
   *
   * The status goes to `reconnecting` rather than `closed`: that is the same
   * projection the local transport gives a stream whose session is re-dialling,
   * and it is what makes a consumer's "retryable, so something is recovering"
   * reading true here. The stream stays in `subscriptions` throughout, so a
   * session-level reconnect landing first simply replays it and the pending
   * timer is dropped as redundant.
   *
   * `retryCause` is the fatal's details, or `null` for a local re-open.
   */
  private scheduleStreamReopen(
    stream: LogicalStream,
    retryCause: FatalErrorDetails | null,
  ): void {
    // A handler can start a rebuild before it throws. The next handshake
    // owns replay then. A host hold keeps this connection and needs the timer.
    const connection = this.connection;
    if (connection === null || this.phase !== "ready") return;
    const streamId = stream.streamId;
    const attempt = this.streamReopenAttempts.get(streamId) ?? 0;
    this.streamReopenAttempts.set(streamId, attempt + 1);
    // No close reason, like the session-wide reconnect projection above:
    // `StreamCloseReason` describes a CLOSE, and this stream is not closed.
    // The host's details ride as the transition's `retryCause` instead, so a
    // consumer counting failed attempts can name the code.
    stream.notifyStatus("reconnecting", null, retryCause);
    // A callback can synchronously close the stream or replace its connection.
    const stillCurrent = () =>
      this.connection === connection &&
      this.phase === "ready" &&
      this.subscriptions.get(streamId) === stream;
    if (!stillCurrent()) return;
    const existing = this.streamReopenTimers.get(streamId);
    if (existing !== null && existing !== undefined) {
      clearTimeout(existing);
    }
    // The first capacity end keeps the stream's own rung; each one after it
    // climbs past it, whatever the snapshots in between reset.
    const capacityRung =
      (this.streamCapacityStreaks.get(streamId)?.count ?? 0) - 1;
    const delay = jitteredBackoffFor(
      Math.max(attempt, capacityRung),
      RECONNECT_INITIAL_BACKOFF_MS,
      RECONNECT_MAX_BACKOFF_MS,
      () => this.pseudoJitter(),
    );
    const timer = setTimeout(() => {
      this.streamReopenTimers.delete(streamId);
      if (!stillCurrent()) return;
      this.openSubscription(connection, stream);
    }, delay);
    this.streamReopenTimers.set(streamId, timer);
    stream.notifyBackoffEntered();
  }

  /**
   * Test seam: the per-stream retry state still held. The attempts and
   * capacity-streak maps are the ones that can leak - they deliberately
   * outlive their timer (see the field docs) and are otherwise invisible from
   * the outside, so the "every terminal path clears them" invariant is only
   * checkable here.
   */
  streamReopenStateForTests(): {
    timers: number;
    attempts: number;
    capacityStreaks: number;
  } {
    return {
      timers: this.streamReopenTimers.size,
      attempts: this.streamReopenAttempts.size,
      capacityStreaks: this.streamCapacityStreaks.size,
    };
  }

  /** Streams that currently hold a per-chunk inbound timing record. */
  inboundPerChunkRecordCountForTests(): number {
    return this.inboundTransfers.perChunkRecordCount();
  }

  /** Drops any pending re-open for a stream that has terminally ended. */
  private clearStreamReopen(streamId: number): void {
    const timer = this.streamReopenTimers.get(streamId);
    if (timer !== null && timer !== undefined) {
      clearTimeout(timer);
    }
    this.streamReopenTimers.delete(streamId);
    this.streamReopenAttempts.delete(streamId);
    this.streamCapacityStreaks.delete(streamId);
  }

  /** Clears every pending per-stream re-open (session teardown / re-dial). */
  private clearAllStreamReopens(): void {
    for (const timer of this.streamReopenTimers.values()) {
      clearTimeout(timer);
    }
    this.streamReopenTimers.clear();
  }

  private clearAllTimers(): void {
    this.clearPhaseTimer();
    this.clearParkTimer();
    this.clearReauthTimer();
    this.clearStandingTimer();
    this.clearMaskTimer();
    this.clearHoldTimer();
    this.clearOpeningBudgetTimer();
    this.clearResumeAckTimer();
    this.clearStableResetTimer();
    this.clearRestoreStallTimer();
    this.clearAllReassemblyWatchdogs();
    this.clearAllStreamReopens();
    if (this.backoffTimer !== null) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
  }

  /**
   * Deterministic per-arming jitter in [0,1). `Math.random` is banned in the
   * workflow sandbox but this is production client code (not a workflow), so
   * `Math.random` is used directly for re-auth spread.
   */
  private pseudoJitter(): number {
    return Math.random();
  }
}

// -----------------------------------------------------------------------------
// Module helpers
// -----------------------------------------------------------------------------

function releaseAdmission(release: (() => void) | null): void {
  try {
    release?.();
  } catch {
    // The admission has ended. Its observer cannot suppress the host's verdict.
  }
}

/**
 * The most chunks of credential updates the resume ledger can hold at once:
 * every chunk but a message's last is a full chunk, and the ledger keeps no
 * more than {@link RESUME_RING_BYTES}; the oldest message kept may be down to
 * its last chunk.
 */
const CREDENTIAL_CHUNKS_RESENDABLE =
  2 * Math.floor(RESUME_RING_BYTES / BULK_CHUNK_SIZE_BYTES) + 1;

function rememberChunkBearer(
  connection: ActiveConnection,
  seq: number,
  bearer: string,
): void {
  const remembered = connection.writtenChunkBearers;
  remembered.set(seq, bearer);
  for (const oldest of remembered.keys()) {
    if (remembered.size <= CREDENTIAL_CHUNKS_RESENDABLE) break;
    remembered.delete(oldest);
  }
}

/** The bearer a written single-frame credential update carries, read back from it. */
function writtenCredentialBearer(frame: MuxFrame): string | null {
  const message = new ChunkReassembler(undefined).accept(frame);
  const bearer: unknown = message?.json?.bearer;
  return typeof bearer === "string" ? bearer : null;
}

/**
 * Cap on consecutive `UNAUTHORIZED` session-fatal recoveries where the
 * revalidation keeps returning a current credential the host keeps rejecting
 * (no token rotation making progress). After this many no-progress cycles the
 * session goes terminal instead of looping forever - mirrors the local stream
 * transport's identically-named bound.
 */
const MAX_NO_PROGRESS_UNAUTHORIZED_RECONNECTS = 3;

/**
 * Upper bound on how long an `UNAUTHORIZED` revalidation may run before the
 * session gives up waiting and treats it as a transient "network-error". Caps
 * the "reconnecting" window so a hung authn refresh can never strand the
 * session - the normal reconnect backoff then retries. Mirrors the local
 * stream transport's `REVALIDATE_TIMEOUT_MS`.
 */
const UNAUTHORIZED_REVALIDATE_TIMEOUT_MS = 10_000;

function indexMethodRegistry(
  registry: VersionedRpcRegistry,
  method: string,
): MethodVersionRegistry {
  const entry = registry[method];
  return entry as MethodVersionRegistry;
}

/**
 * When an attach grant expires, by this client clock. Authn mints the grant
 * after it was requested, stamps `iat` in whole seconds rounded down, and sets
 * the JWT `exp` to `iat` plus the `expiresInSeconds` it returns; the relay
 * refuses the grant from `exp` on, with no tolerance. So, read on one clock,
 * the request time rounded down to its second plus that lifetime is at or
 * before `exp`: a leg the relay refused for an expired grant is never counted
 * as the host. The error runs the other way: a leg that failed for a host
 * reason from this until `exp` is discarded instead, at most once per grant.
 * That interval is the mint's second minus the request's second: none when
 * both fall in the same second, and less than the request-to-mint time plus
 * one second otherwise. It is wall-clock time (`Date.now`): a backward clock
 * change can count a leg on an already expired grant as the host, and a
 * forward one can discard the failure of a leg on a live grant; so can a
 * difference between this clock and the authn or relay clock.
 */
function attachGrantExpiresAt(grant: AttachGrant, requestedAt: number): number {
  return (Math.floor(requestedAt / 1000) + grant.expiresInSeconds) * 1000;
}

/**
 * A close reason as the log carries it: named when this client wrote it. One
 * the other end sent can be any text, so it reads `other` with its length.
 */
function closeReasonForLog(reason: string): string {
  if (reason === "") return "";
  return RELAY_CLIENT_CLOSE_REASONS.has(reason)
    ? ` reason=${reason}`
    : ` reason=other reasonChars=${reason.length}`;
}

/** A relay kill reason that costs the connection, or `other` for one this build does not know. */
function relayKillReasonForCause(reason: RelayKillReason): string {
  switch (reason) {
    case "reauth_timeout":
    case "host_gone":
    case "policy_violation":
    case "session_reset":
      return reason;
    default:
      return "other";
  }
}

/**
 * A `DialFailureLog` cause for a relay-socket close. The browser WebSocket
 * strips the discriminating fault: a DNS failure (the outage this logging was
 * written for was a relay hostname with NO DNS record), a refused/blocked
 * connection, and a relay-rejected upgrade (bad grant, wrong relay) ALL
 * surface as `code=1006` with an empty reason. When the close happened before
 * `attach_ack` (phase "connecting") the line says so explicitly, because that
 * is the one client-side observable that narrows the fault to the dial
 * itself. Stable per fault (code + reason + phase bucket), so it dedups.
 */
function describeSocketClose(
  phase: SessionPhase,
  info: { readonly code: number; readonly reason: string },
): string {
  const base = `the relay socket closed (code=${info.code}${closeReasonForLog(info.reason)})`;
  if (phase === "connecting") {
    return `${base} before attach_ack - a DNS failure, a refused/blocked connection, and a relay-rejected upgrade (bad or wrong-environment grant) all look exactly like this`;
  }
  return base;
}

/**
 * The caller's own authority was aborted (a cancelled query, a replaced host
 * binding). Never retryable: the request was not dispatched, and the context
 * that would have owned the answer is gone. Mirrors what the local transport
 * raises for a disposed authority, so `isTransientHostRpcFailure` and the
 * retry wrapper classify both transports identically.
 */
function abortedRequestError(
  requestId: string,
  method: string,
): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "Remote unary was aborted before it was sent",
    requestId,
    method,
    mayHaveDispatched: false,
  });
}

/** The stream-fatal code for one of the three per-stream inbound failures {@link RemoteSession.failStreamOnInboundError} routes. */
function streamInboundFailureCode(
  error: ChunkReassemblyError | MuxMessageSizeError | MuxFrameDecodeError,
):
  | "STREAM_MESSAGE_TOO_LARGE"
  | "STREAM_BODY_DECODE_FAILED"
  | "STREAM_CHUNK_REASSEMBLY_FAILED"
  | typeof STREAM_FRAME_NOT_ALLOWED_CODE {
  if (error instanceof StreamFrameNotAllowedError) {
    return STREAM_FRAME_NOT_ALLOWED_CODE;
  }
  if (error instanceof MuxMessageSizeError) {
    return "STREAM_MESSAGE_TOO_LARGE";
  }
  if (error instanceof MuxFrameDecodeError) {
    return "STREAM_BODY_DECODE_FAILED";
  }
  return "STREAM_CHUNK_REASSEMBLY_FAILED";
}

function unaryTimeoutError(
  requestId: string,
  method: string,
): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: `Remote unary '${method}' timed out awaiting a response`,
    requestId,
    method,
    fatalDetails: null,
  });
}

/**
 * The PRE-SEND retryable failure for a request still queued when its wait
 * ended: the frame was never sealed, so the retry license is the no-dispatch
 * guarantee, not a key. `message` names what ended the wait.
 */
function unsentUnaryFailure(
  requestId: string,
  method: string,
  message: string,
): RetryableTransportError {
  return markRequestNotSent(
    new RetryableTransportError({
      code: "RPC_ERROR",
      message,
      requestId,
      method,
      fatalDetails: null,
      replaySafetyFromKey: false,
    }),
  );
}

/**
 * The POST-SEND retryable failure: a timeout or a connection drop for a
 * request whose frame is already on the wire. Both call sites reach it only
 * on `replaySafe`, i.e. only because the connection negotiated the key - so
 * every error minted here carries `replaySafetyFromKey: true`, and the retry
 * it licenses is one the next attempt must itself key.
 */
function retryableUnaryFailure(
  requestId: string,
  method: string,
  message: string,
): RetryableTransportError {
  return new RetryableTransportError({
    code: "RPC_ERROR",
    message,
    requestId,
    method,
    fatalDetails: null,
    replaySafetyFromKey: true,
  });
}

function asHostRpcError(
  cause: unknown,
  requestId: string,
  method: string,
): HostRpcError {
  if (cause instanceof HostRpcError) {
    return cause;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId,
    method,
    fatalDetails: null,
  });
}

function incompatibleStreamDetails(
  method: string,
  clientCanonical: SchemaVersion | undefined,
  hostCanonical: SchemaVersion | undefined,
): FatalErrorDetails {
  return {
    code: "INCOMPATIBLE",
    reason: `Stream method '${method}' is not compatible with the host`,
    incompatibleMethods: [
      {
        method,
        clientCanonical: clientCanonical ?? null,
        hostCanonical: hostCanonical ?? null,
        blocking:
          clientCanonical === undefined
            ? "client-missing-method"
            : hostCanonical === undefined
              ? "host-missing-method"
              : "no-bridge",
      },
    ],
    upgradeGuidance: null,
  };
}

function isStreamEnvelope(
  value: Record<string, unknown>,
): value is StreamFrameEnvelope {
  return (
    typeof value.kind === "string" &&
    typeof value.hasBinaryPayload === "boolean"
  );
}

/** Re-exported for tests / callers that need the connection status union. */
export type { StreamConnectionStatus, StreamCloseReason };
