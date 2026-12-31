import { z } from "zod";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  clientCompatibilityRequirementSchema,
  clientHandshakeIdentitySchema,
  type ClientCompatibilityRequirement,
  type ClientHandshakeIdentity,
} from "@traycer/protocol/framework/client-identity";
import {
  holdersRevisionWireFieldSchema,
  worktreeBusyHoldersWireFieldSchema,
  type WorktreeBusyHolder,
} from "./worktree-busy-holders";
import {
  staleWriteWireFieldSchema,
  type EnvironmentStaleWrite,
} from "./environment-stale-write";
import {
  doorReasonWireFieldSchema,
  hostRecoveryObservationSchema,
  type HostRecoveryObservation,
} from "./door-reason";
import { lazySchema } from "./lazy-schema";

/**
 * Wire-level frame types for the local WebSocket RPC protocol.
 *
 * A connection that does not negotiate {@link UNARY_CAPABILITY_PERSISTENT_SESSION}
 * carries exactly one RPC call and the preceding open/manifest dance, which is
 * what every released peer does. A connection that does negotiate it carries
 * many unary calls on that one socket: the manifest is exchanged once, and
 * each call is its own request and response. Frames are JSON text frames
 * discriminated by `kind`.
 *
 * This module is the authoritative home for the full WS session contract:
 * every frame type and the canonical Zod schema that validates it on the
 * wire lives here. Host-side dispatch, client-side transport, and any
 * future mirror implementations must parse frames through these schemas so
 * shapes on the wire stay byte-identical across sides.
 */

/**
 * Per-method version manifest exchanged on connection open.
 *
 * Each side advertises, per known method, its canonical (highest installed)
 * `{ major, minor }` plus every installed major. An omitted `supportedMajors`
 * names only the canonical major. A dual-major epic.state.subscribe offer also
 * describes the maximum minor it can serve on the other line.
 */
export type ConnectionManifest = Readonly<Record<string, ManifestMethodEntry>>;

/**
 * Discriminated reason for a method being incompatible between two sides.
 *
 * - `client-missing-method`: host advertises the method; client does not.
 * - `host-missing-method`: client advertises the method; host does not.
 * - `no-bridge`: both sides advertise the method but neither side can bridge
 *   between the two canonicals using its installed upgrade/downgrade paths.
 */
export type IncompatibleMethodBlocking =
  | "client-missing-method"
  | "host-missing-method"
  | "no-bridge";

/**
 * Per-method incompatibility record carried on a fatal error frame. Either
 * canonical may be `null` when the method is absent from that side.
 */
export type IncompatibleMethodDetails = {
  readonly method: string;
  readonly clientCanonical: SchemaVersion | null;
  readonly hostCanonical: SchemaVersion | null;
  readonly blocking: IncompatibleMethodBlocking;
};

/**
 * Hints for which side should upgrade when a connection is terminated for
 * incompatibility. Both flags may be `true` when the break is mutual.
 */
export type IncompatibilityUpgradeGuidance = {
  readonly clientShouldUpgrade: boolean;
  readonly hostShouldUpgrade: boolean;
};

/**
 * Fatal code emitted when the unary host sent `openAck` but did not observe the
 * client's `request` before its bounded post-open deadline. This is a transport
 * timeout, not an authentication rejection: the request was never dispatched,
 * so a client may safely retry even a non-idempotent method on a fresh socket.
 */
export const RPC_REQUEST_TIMEOUT_FATAL_CODE = "RPC_REQUEST_TIMEOUT";

/**
 * Host-to-client unary capability: this exact host handshake accepts a stable
 * per-request idempotency key and deduplicates it for the authenticated user.
 *
 * Capability names are semantic versions. If the guarantee ever changes, a
 * new name must be introduced; this string must never be redefined in place.
 */
export const UNARY_CAPABILITY_IDEMPOTENCY_KEY = "unary.idempotencyKey";

/**
 * The same guarantee as {@link UNARY_CAPABILITY_IDEMPOTENCY_KEY}, as a host
 * advertises it to another host that dials it. Host 2.0.0 resends a call whose
 * answer was lost whenever the connection it resends on takes keys, even if
 * the first send went to a build that took none and so recorded nothing. It
 * does not know this name, so it sends no key and refuses that resend.
 */
export const UNARY_CAPABILITY_HOST_IDEMPOTENCY_KEY = "unary.hostIdempotencyKey";

/**
 * Host-to-client unary capability: this host keeps the socket open after the
 * response and accepts further `request` frames on it. Each request carries
 * its own bearer. A host advertises the name on `openAck`; a client opts in
 * by listing the same name on `open`. Either side omitting it keeps the
 * one-request socket.
 *
 * Capability names are semantic versions. A different session rule needs a
 * new name; this string must never be redefined in place.
 */
export const UNARY_CAPABILITY_PERSISTENT_SESSION = "unary.persistentSession";
export const UNARY_CAPABILITY_SHUTDOWN_REFUSAL = "unary.shutdownRefusal";

/** Negotiated local unary notice and client-initiated graceful close. */
export const UNARY_CAPABILITY_GRACEFUL_SHUTDOWN = "unary.gracefulShutdown.v1";

/**
 * The invariant fragment of the sentence the host writes when its idempotency
 * cache refuses a reused key (`keyReuseConflict` in the host's
 * `transport/rpc/idempotency-cache.ts`).
 *
 * ONE DEFINITION, imported by both sides. The host builds its message from
 * this constant; the renderer's `isIdempotencyKeyReuseConflict` matches it
 * case-insensitively, by substring, so a reworded prefix or a wrapped message
 * still lands. It used to be a string literal written out twice in two repos
 * with a docblock on each pointing at the other - a coupling nothing could
 * fail on when one side was reworded.
 *
 * THIS IS NOW THE FALLBACK, not the contract. The wire answer is the
 * `IDEMPOTENCY_KEY_REUSE` error code; this fragment only recognises hosts that
 * predate it, which narrow the unknown code to `RPC_ERROR` and leave the prose
 * as the sole discriminator. Read the code first and reach for this second.
 * It cannot be deleted until no such host is in the field.
 *
 * Lower-cased at the definition so the comparison has one direction to worry
 * about: callers lower-case the message, not this.
 */
export const IDEMPOTENCY_KEY_REUSE_MESSAGE_FRAGMENT =
  "idempotency key was already used";

/**
 * Client-to-host capability for the first write-path command contract.
 *
 * A host may emit write-path-specific typed errors only after the caller
 * advertises this name. As with every capability name, changed semantics get
 * a new name instead of silently widening this contract.
 */
export const CLIENT_CAPABILITY_EPIC_WRITE_PATH_V1 = "epic.writePath/1";

/**
 * Client-to-host capability: this client shows a not_provisioned answer on a
 * remote door as a state of its own; a host gives that answer only to an open
 * that lists this name.
 */
export const CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1 = "door.nobodySignedIn/1";

/** The client displays a clearing stop and continues to retry its open. */
export const CLIENT_CAPABILITY_LOCAL_RECORD_STALLED_V1 =
  "door.localRecordStalled/1";

/**
 * Client-to-host capability: this client closes a task it deletes from the
 * delete's own answer, and ignores a deleted verdict on that task's lanes
 * while its delete is pending. A host tells the lanes of the deleting
 * account that the account deleted the task only when every client on those
 * lanes lists this name; a client that does not is never told, and closes the
 * task only the ways it already did.
 */
export const CLIENT_CAPABILITY_OWN_DELETE_VERDICT_V1 =
  "epic.ownDeleteVerdict/1";

/**
 * Client-to-host capability: this client reads a profile refusal by its own
 * code (`PROFILE_NOT_FOUND`, `PROFILE_DISABLED`, `PROFILE_NOT_READY`,
 * `PROFILE_NOT_INHERITED`). A host sends those codes only to a caller that
 * lists this name. Any other caller gets the older code with the same message.
 */
export const CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1 =
  "profile.refusalCodes/1";

/**
 * Client-to-host capability: this client reads
 * {@link FatalErrorDetails.taskUnavailable}. It shows a task the cloud cannot
 * open by its reason, and backs off repeated memory-full ends. A pool gives a
 * reason only to an open that lists this name; any other caller gets the
 * answer it got before pools gave reasons.
 */
export const CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1 = "epic.taskUnavailable/1";

/**
 * Client-to-host capability: this client also reads the `needs-newer-app`
 * {@link FatalErrorDetails.taskUnavailable}, and shows such a task as one a
 * newer app opens. It implies {@link CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1}. A
 * server sends that reason only to an open that lists this name
 * ({@link taskUnavailableForClient}); any other caller gets the refusal with
 * no reason.
 */
export const CLIENT_CAPABILITY_TASK_UNAVAILABLE_V2 = "epic.taskUnavailable/2";

/**
 * The socket-level keepalive a session's client sends and the peer answers,
 * as TEXT frames beside the binary mux frames.
 *
 * The relay answers it at its edge, and the server pool answers it on its
 * direct leg. It is the client's only way to find a peer that stopped
 * answering - a browser cannot send WebSocket ping control frames - so a peer
 * on either leg must answer exactly {@link SOCKET_KEEPALIVE_PING} with exactly
 * {@link SOCKET_KEEPALIVE_PONG}, and the strings never change: every relay and
 * every released client already speaks them.
 */
export const SOCKET_KEEPALIVE_PING = "relay-ping";
export const SOCKET_KEEPALIVE_PONG = "relay-pong";

/**
 * Fatal code a host emits on every live connection when it is deliberately
 * standing itself down and expects to come back - the restart tombstone
 * (connection registry §3 / D5 / M1). Always paired with `retryable: true`
 * and a {@link FatalErrorDetails.restartIntent} payload.
 *
 * The code is stable and separate from the payload on purpose: the payload is
 * what a selection authority acts on, while the code is what a log line, a
 * support transcript, or a client that never grew the payload reads.
 */
export const HOST_RESTARTING_FATAL_CODE = "HOST_RESTARTING";
export const HOST_SHUTTING_DOWN_CODE = "HOST_SHUTTING_DOWN";

/** A client OPEN advertises that it can interpret a final-stop notice. */
export const CLIENT_CAPABILITY_FINAL_STOP = "host.finalStop/1";
/** Retryable close carrying evidence of this process's final clean stop. */
export const HOST_STOPPING_FATAL_CODE = "HOST_STOPPING";

const hostRecoveryObservationWireFieldSchema = lazySchema(() =>
  hostRecoveryObservationSchema.optional(),
);

const hostInstanceIdSchema = lazySchema(() => z.string().min(1).max(64));

/** Opaque ID of one host process, sent on the session's successful OPEN_ACK. */
export const hostInstanceIdWireFieldSchema = lazySchema(() =>
  hostInstanceIdSchema.optional().catch(undefined),
);

/**
 * The restart tombstone a host publishes to every client attached to it, at
 * the moment it latches restart intent and before any teardown step runs.
 *
 * It rides {@link FatalErrorDetails} rather than a frame kind of its own
 * because that one payload is shared verbatim by all three host->client
 * planes - the unary `/rpc` `fatalError` frame, the `/stream` `fatalError`
 * frame, and the relay mux's `FATAL` on the session control stream - so one
 * additive field reaches every attached client whatever transport it holds.
 * The alternatives are both fail-closed against peers that predate them: a
 * new mux frame type throws `MuxFrameDecodeError` in `decodeMuxFrame`
 * (unknown type bytes are rejected, not skipped), and a new `/stream` control
 * kind falls through to the application-frame envelope, whose required
 * `hasBinaryPayload` is absent - tearing the socket down as malformed.
 *
 * A new METHOD name does not fit either, though the reason is narrower than
 * "the release invariant forbids it" - a new OPTIONAL stream method is
 * additive and degrades quietly, as this repo's own two-sided tests show. It
 * fails for a different reason: a method is something a client SUBSCRIBES to,
 * and this frame has to reach peers that already hold whatever sessions they
 * hold, at the instant the host is going down. A host cannot make an attached
 * client subscribe to a new method retroactively, so the ones that never did
 * would hear nothing. Putting it on the FLOOR instead - so every peer must
 * serve it - is what the release invariant genuinely bars, since a floor
 * addition breaks every host below the version bump.
 *
 * `tombstoneId` is minted once per teardown episode and is IDENTICAL on every
 * connection and both planes. That is what makes the authority's
 * (hostId, tombstoneId) episode key work: first receipt anchors one fixed
 * expected-outage episode and every duplicate - another window, the other
 * plane, a replay - is inert.
 *
 * `expiresAt` is the HOST's clock (epoch ms) and is display-only; an
 * authority bounds the episode with its own ceiling, never with a peer's
 * clock.
 */
export type HostRestartCause = "update";

export type HostRestartIntent = {
  readonly tombstoneId: string;
  readonly expiresAt: number | null;
  readonly cause?: HostRestartCause;
};

/**
 * Full detail payload carried by a fatal error frame prior to WebSocket
 * close. The subsequent close event is only the fatal signal - all rich
 * detail MUST travel inside this frame.
 */
export type FatalErrorDetails = {
  readonly code: string;
  readonly reason: string;
  readonly incompatibleMethods: readonly IncompatibleMethodDetails[] | null;
  readonly upgradeGuidance: IncompatibilityUpgradeGuidance | null;
  /**
   * When `true`, the rejection is transient and host-side (e.g. the host's
   * JWKS fetch timed out while verifying the bearer, or a post-open frame
   * deadline elapsed while a process was suspended) - NOT a statement about the
   * credential's authenticity. A client that understands this field should
   * reconnect with plain backoff instead of running credential recovery or
   * going terminal. Additive and optional: an older host omits it entirely and
   * a newer client then reads "not retryable".
   */
  readonly retryable?: boolean;
  /**
   * A separately-transported recovery action for a refused local WAL store.
   * Optional and additive: old GUI clients ignore it, while the GUI route that
   * can actually invoke a rebind never has to parse a human error string.
   */
  readonly localStoreRemedy?: string;
  /**
   * Present exactly when this connection is being closed by a host that is
   * deliberately restarting - see {@link HostRestartIntent} and
   * {@link HOST_RESTARTING_FATAL_CODE}. Additive and optional in both
   * directions: an older host omits it and a newer client reads "no
   * tombstone" (bouncing exactly as it does today), while an older client
   * STRIPS it at the schema below and handles the frame as the ordinary
   * retryable fatal it already understands.
   */
  readonly restartIntent?: HostRestartIntent;
  /** Present when an opted-in connection's acknowledged host is stopping. */
  readonly finalStop?: { readonly hostInstanceId: string };
  /**
   * Present exactly when this connection was refused by the host's CLIENT
   * COMPATIBILITY EPOCH gate - see {@link ClientCompatibilityRequirement}.
   *
   * Additive and optional under the same rule as the two fields above, and it
   * is what makes this rejection survivable for the population it targets: a
   * released old app strips this member and is left with `code`, `reason`,
   * `upgradeGuidance` and `retryable: false`, which it already handles as a
   * terminal stop. That is precisely why the epoch rejection keeps the
   * existing `INCOMPATIBLE` code and why its `reason` has to be independently
   * actionable - the clients that most need to read it are the ones that
   * cannot see this field at all.
   */
  readonly clientCompatibilityRequirement?: ClientCompatibilityRequirement;
  /** One of `HOST_DOOR_REASONS`, read through `readDoorReason`. Additive and optional. */
  readonly doorReason?: string;
  readonly recovery?: HostRecoveryObservation;
  /**
   * Why Traycer cloud could not open a task, on its `EPIC_NOT_FOUND`. Additive
   * and optional: an older pool omits it and an older client strips it, and
   * both read the refusal as before.
   */
  readonly taskUnavailable?: TaskUnavailableReason;
};

/**
 * Why Traycer cloud could not open a task. `not-in-cloud` and `old-format`
 * are served only by the task's computer; `capacity` is the cloud's memory
 * being full, which clears by itself. `needs-newer-app` is a task the cloud
 * can serve, but only through the artifact index this app does not read
 * (`host/epic/artifact-pair.ts`); a newer app opens it.
 */
export type TaskUnavailableReason =
  | "not-in-cloud"
  | "old-format"
  | "capacity"
  | "needs-newer-app";

/**
 * The `taskUnavailable` a server may send to a client that listed
 * `capabilities` on its open, for `reason`: the reason itself when the client
 * reads it, else `undefined`, the refusal it got before pools gave reasons.
 *
 * A client's schema for the field is a closed enum, so a value it does not
 * know would fail its whole fatal frame. `needs-newer-app` therefore needs
 * {@link CLIENT_CAPABILITY_TASK_UNAVAILABLE_V2}, and the first three need
 * {@link CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1} or the second.
 *
 * This gates only the optional field. The rest of the refusal is the same for
 * every client, and is the reason's own: for `needs-newer-app` it is the
 * existing `EPIC_NOT_FOUND` with `retryable` false, on which a released app
 * fences the task (`host/epic/artifact-pair.ts`). `capacity` keeps its
 * retryable refusal.
 */
export function taskUnavailableForClient(
  reason: TaskUnavailableReason,
  capabilities: readonly string[],
): TaskUnavailableReason | undefined {
  if (capabilities.includes(CLIENT_CAPABILITY_TASK_UNAVAILABLE_V2))
    return reason;
  if (reason === "needs-newer-app") return undefined;
  return capabilities.includes(CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1)
    ? reason
    : undefined;
}

/**
 * First frame sent by the client: bearer token plus the client's per-method
 * version manifest.
 */
export type ClientOpenFrame = {
  readonly kind: "open";
  readonly token: string;
  readonly manifest: ConnectionManifest;
  readonly optionalManifest?: ConnectionManifest;
  /** Additive capabilities this client can classify or receive. */
  readonly capabilities?: readonly string[];
  /**
   * Who is connecting - see {@link ClientHandshakeIdentity}. Optional on the
   * wire so an old client's omission reaches the host's deliberate
   * legacy-epoch verdict instead of a generic parse failure.
   */
  readonly clientIdentity?: ClientHandshakeIdentity;
  /**
   * Whether this connection may spend a CLOUD CAPABILITY on the account behind
   * `token`. Same contract as the stream `open` frame's field of the same name -
   * presence is the declaration, absence is a peer that predates the capability
   * and is therefore authorized in fact.
   *
   * On a one-request socket the open frame is the only carrier: the socket
   * closes with the response, so the verdict cannot go stale under it. On a
   * persistent session the open frame still carries the handshake's verdict,
   * and each `request` carries its own, because a later call can be demoted
   * without the session being torn down.
   */
  readonly cloudAuthorized?: boolean;
};

/**
 * Single request frame sent by the client after a successful ack from the
 * host and a successful client-side compatibility check against the host
 * manifest. Carries the envelope `dispatchRpc()` already accepts.
 */
export type ClientRequestFrame = {
  readonly kind: "request";
  readonly requestId: string;
  readonly method: string;
  readonly schemaVersion: SchemaVersion;
  readonly params: unknown;
  /**
   * Non-null only after this connection's host openAck advertised
   * {@link UNARY_CAPABILITY_IDEMPOTENCY_KEY}. New clients send `null` for an
   * ordinary or unnegotiated request; released clients omit the additive field
   * and released hosts strip it. Only a negotiated non-null value claims retry
   * safety.
   */
  readonly idempotencyKey?: string | null;
  /**
   * The bearer THIS call is admitted under. Present only on a persistent
   * session ({@link UNARY_CAPABILITY_PERSISTENT_SESSION}); a one-request
   * socket carries the bearer on `open` and omits this field. An older host
   * strips the key. A session request without it is refused as that call's
   * authorization failure and the socket stays up.
   */
  readonly token?: string;
  /**
   * Whether THIS call may spend a cloud capability. Same presence rule as
   * the open frame's field. Omitted on a one-request socket, whose verdict
   * travelled on `open`.
   */
  readonly cloudAuthorized?: boolean;
};

/**
 * Drops one in-flight call on a persistent session. The socket stays open.
 * A host that did not advertise the session never receives one: the client
 * closes the one-request socket instead, which is how that call is cancelled.
 */
export type ClientCancelFrame = {
  readonly kind: "cancel";
  readonly requestId: string;
};

/**
 * Fatal error frame emitted by the client (typically when its mirror-check
 * against the host manifest fails). Followed by a WebSocket close.
 */
export type ClientFatalErrorFrame = {
  readonly kind: "fatalError";
  readonly details: FatalErrorDetails;
};

/**
 * Discriminated union of every frame the client may emit over the life of a
 * connection.
 */
export type ClientFrame =
  | ClientOpenFrame
  | ClientRequestFrame
  | ClientCancelFrame
  | ClientFatalErrorFrame;

/**
 * Host acknowledgement of a successful token + compatibility check, carrying
 * the host's selected per-method manifest so the client can run its own mirror
 * check.
 */
export type HostOpenAckFrame = {
  readonly kind: "openAck";
  readonly manifest: ConnectionManifest;
  readonly optionalManifest?: ConnectionManifest;
  /** Additive capabilities this exact host connection can honour. */
  readonly capabilities?: readonly string[];
};

/**
 * Single response frame emitted by the host. Mirrors the envelope
 * `dispatchRpc()` already emits; `result` and `error` are mutually exclusive
 * and exactly one is populated on any given frame.
 */
export type HostResponseFrame = {
  readonly kind: "response";
  readonly requestId: string;
  readonly method: string;
  readonly schemaVersion: SchemaVersion;
  readonly result: unknown | null;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly holders?: readonly WorktreeBusyHolder[];
    readonly holdersRevision?: string;
    readonly staleWrite?: EnvironmentStaleWrite;
    /**
     * A persistent-session request whose bearer check failed transiently
     * (the validator's `NETWORK_ERROR`, the same class `fatalError.retryable`
     * carries on the open frame). Absent on every other envelope, including
     * a permanent `UNAUTHORIZED` and any host that predates the field.
     */
    readonly retryable?: boolean;
    readonly restartIntent?: HostRestartIntent;
    /** As {@link FatalErrorDetails.doorReason}; a malformed value fails the frame and ends the session. */
    readonly doorReason?: string;
    readonly recovery?: HostRecoveryObservation;
  } | null;
};

/**
 * Fatal error frame emitted by the host for authentication, compatibility,
 * or stream-domain rejection. Followed by a WebSocket close.
 */
export type HostFatalErrorFrame = {
  readonly kind: "fatalError";
  readonly details: FatalErrorDetails;
};

/** Fence new requests and identify unresolved calls already accepted for dispatch or replay. */
export type HostShutdownNoticeFrame = {
  readonly kind: "shutdownNotice";
  readonly unresolvedRequestIds: readonly string[];
};

/**
 * Discriminated union of every frame the host may emit over the life of a
 * connection.
 */
export type HostFrame =
  | HostOpenAckFrame
  | HostResponseFrame
  | HostFatalErrorFrame
  | HostShutdownNoticeFrame;

// ---- Canonical Zod schemas -------------------------------------------- //

/** Canonical schema for `{ major, minor }` on the wire. */
export const schemaVersionSchema = z.object({
  major: z.number().int().nonnegative(),
  minor: z.number().int().nonnegative(),
});

/**
 * Per-method manifest entry. This deliberately remains non-strict: a newer
 * peer's future additive keys must be stripped by an older peer rather than
 * rejecting an otherwise compatible connection.
 */
export const manifestMethodEntrySchema = schemaVersionSchema.extend({
  supportedMajors: z.array(z.number().int().nonnegative()).min(1).optional(),
  // Invalid alternate evidence cannot take the canonical line offline.
  nonCanonicalVersions: z
    .array(schemaVersionSchema)
    .optional()
    .catch(undefined),
});

export type ManifestMethodEntry = z.infer<typeof manifestMethodEntrySchema>;

/**
 * Canonical schema for the per-method version manifest exchanged on `open` /
 * `openAck`.
 */
export const connectionManifestSchema = z.record(
  z.string(),
  manifestMethodEntrySchema,
);

/**
 * Canonical schema for the per-method incompatibility record carried on a
 * fatal error frame.
 */
export const incompatibleMethodDetailsSchema = z.object({
  method: z.string(),
  clientCanonical: schemaVersionSchema.nullable(),
  hostCanonical: schemaVersionSchema.nullable(),
  blocking: z.enum([
    "client-missing-method",
    "host-missing-method",
    "no-bridge",
  ]),
});

/** Canonical schema for upgrade-guidance hints on a fatal error frame. */
export const incompatibilityUpgradeGuidanceSchema = z.object({
  clientShouldUpgrade: z.boolean(),
  hostShouldUpgrade: z.boolean(),
});

/** Canonical schema for the restart tombstone carried on a fatal error frame. */
export const hostRestartIntentSchema = z.object({
  tombstoneId: z.string().min(1),
  // The host's own clock, and display-only - so a peer whose clock is absurd
  // costs a wrong tooltip, never a wrong deadline. Nullable rather than
  // omitted-when-unknown: "the host did not say" is a real answer here.
  expiresAt: z.number().nullable(),
  cause: z.literal("update").optional(),
});

/**
 * Canonical schema for the full detail payload carried by a fatal error
 * frame.
 *
 * Deliberately NOT `.strict()`, and load-bearingly so: every additive field
 * below (`retryable`, `restartIntent`) is backward-safe precisely because a
 * peer that predates it parses the frame with its own older copy of this
 * schema, which STRIPS the unknown key instead of rejecting the frame. A
 * `.strict()` here would turn each future addition into a connection-killing
 * parse error on every older peer in the field.
 */
export const fatalErrorDetailsSchema = z.object({
  code: z.string().min(1),
  reason: z.string(),
  incompatibleMethods: z.array(incompatibleMethodDetailsSchema).nullable(),
  upgradeGuidance: incompatibilityUpgradeGuidanceSchema.nullable(),
  // Additive/optional: an older host omits it, so a newer client parsing an
  // older host's frame reads `undefined` (not retryable). Set `true` only for
  // transient host-side rejections (e.g. a JWKS fetch or post-open frame
  // timeout) that the client recovers from with plain reconnect backoff, not
  // credential revalidation.
  retryable: z.boolean().optional(),
  localStoreRemedy: z.string().min(1).optional(),
  // Additive/optional, same rule as `retryable`: absent from every host that
  // predates the restart tombstone, and stripped by every client that does.
  restartIntent: hostRestartIntentSchema.optional(),
  finalStop: z
    .object({ hostInstanceId: hostInstanceIdSchema })
    .optional()
    .catch(undefined),
  // Additive/optional, same rule again: absent from every host that predates
  // the compatibility-epoch gate, and stripped by every client that does -
  // which is exactly the population this rejection is aimed at, so the
  // envelope's `reason` carries the whole remedy on its own.
  clientCompatibilityRequirement:
    clientCompatibilityRequirementSchema.optional(),
  doorReason: doorReasonWireFieldSchema,
  recovery: hostRecoveryObservationWireFieldSchema,
  // Additive/optional, same rule as `retryable`: why Traycer cloud could not
  // open a task on an `EPIC_NOT_FOUND`. An older pool omits it and an older
  // client strips it, and both read as today's refusal.
  taskUnavailable: z
    .enum(["not-in-cloud", "old-format", "capacity", "needs-newer-app"])
    .optional(),
});

/** Canonical schema for the client `open` frame. */
export const clientOpenFrameSchema = z.object({
  kind: z.literal("open"),
  token: z.string(),
  manifest: connectionManifestSchema,
  optionalManifest: connectionManifestSchema.optional(),
  capabilities: z.array(z.string()).optional(),
  // Additive/optional in BOTH directions: a released old host's copy of this
  // schema strips it (so a new client still connects), and a released old
  // client omits it (so a new host sees "no identity" and applies its legacy
  // epoch rule rather than rejecting the frame as malformed).
  clientIdentity: clientHandshakeIdentitySchema.optional(),
  // `.optional()` and not `.default(true)`, for the reason spelled out on the
  // stream open frame's copy: absence and an asserted `true` are different
  // facts about the peer, and the parse boundary is where the difference is
  // still there to keep.
  cloudAuthorized: z.boolean().optional(),
});

/** Canonical schema for the client `request` frame. */
export const clientRequestFrameSchema = z.object({
  kind: z.literal("request"),
  requestId: z.string().min(1),
  method: z.string().min(1),
  schemaVersion: schemaVersionSchema,
  params: z.unknown(),
  idempotencyKey: z.string().min(1).nullable().optional(),
  // Additive on a persistent session. A one-request peer omits both, and a
  // host that predates the session strips them.
  token: z.string().min(1).optional(),
  cloudAuthorized: z.boolean().optional(),
});

/** Canonical schema for the client `cancel` frame. */
export const clientCancelFrameSchema = z.object({
  kind: z.literal("cancel"),
  requestId: z.string().min(1),
});

/** A final-stop notice must name the process that authenticated this session. */
export function isFinalStopForHostInstance(
  details: FatalErrorDetails,
  hostInstanceId: string | undefined,
): hostInstanceId is string {
  return (
    hostInstanceId !== undefined &&
    details.code === HOST_STOPPING_FATAL_CODE &&
    details.retryable === true &&
    details.finalStop?.hostInstanceId === hostInstanceId
  );
}

/** Canonical schema for the client `fatalError` frame. */
export const clientFatalErrorFrameSchema = z.object({
  kind: z.literal("fatalError"),
  details: fatalErrorDetailsSchema,
});

/**
 * Discriminated-union schema covering every frame the client may emit. Use
 * this from the host side to parse an inbound text frame directly into the
 * `ClientFrame` union type.
 */
export const clientFrameSchema = z.discriminatedUnion("kind", [
  clientOpenFrameSchema,
  clientRequestFrameSchema,
  clientCancelFrameSchema,
  clientFatalErrorFrameSchema,
]);

/** Canonical schema for the host `openAck` frame. */
export const hostOpenAckFrameSchema = z.object({
  kind: z.literal("openAck"),
  manifest: connectionManifestSchema,
  optionalManifest: connectionManifestSchema.optional(),
  capabilities: z.array(z.string()).optional(),
});

/**
 * Canonical schema for the host `response` envelope's error payload. The
 * error `code` is intentionally an open string because resolvers can surface
 * arbitrary domain-specific codes; the client narrows to the known
 * `RpcErrorCode` set when it interprets the envelope.
 */
export const hostResponseErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  // Typed `WORKTREE_BUSY` inventory. Malformed values are sanitized to
  // absent rather than rejecting the envelope — adding this optional
  // field must never fail a `{ code, message }` that parsed before it.
  holders: worktreeBusyHoldersWireFieldSchema,
  holdersRevision: holdersRevisionWireFieldSchema,
  // `ENVIRONMENT_WRITE_STALE`'s detail; sanitized to absent like `holders`.
  staleWrite: staleWriteWireFieldSchema,
  // A persistent-session request whose bearer check failed transiently
  // (the validator's `NETWORK_ERROR`, the same class `fatalError.retryable`
  // carries on the open frame). Absent on every other envelope, including
  // a permanent `UNAUTHORIZED` and any host that predates the field.
  retryable: z.boolean().optional(),
  doorReason: doorReasonWireFieldSchema,
  recovery: hostRecoveryObservationWireFieldSchema,
  restartIntent: z
    .unknown()
    .transform((value) => {
      const parsed = hostRestartIntentSchema.safeParse(value);
      return parsed.success ? parsed.data : undefined;
    })
    .optional(),
});

/** Canonical schema for the host `response` frame. */
export const hostResponseFrameSchema = z.object({
  kind: z.literal("response"),
  requestId: z.string().min(1),
  method: z.string().min(1),
  schemaVersion: schemaVersionSchema,
  result: z.unknown().nullable(),
  error: hostResponseErrorSchema.nullable(),
});

/** Canonical schema for the host `fatalError` frame. */
export const hostFatalErrorFrameSchema = z.object({
  kind: z.literal("fatalError"),
  details: fatalErrorDetailsSchema,
});

export const hostShutdownNoticeFrameSchema = z.object({
  kind: z.literal("shutdownNotice"),
  unresolvedRequestIds: z.array(z.string().min(1)),
});

/**
 * Discriminated-union schema covering every frame the host may emit. Use
 * this from the client side to parse an inbound text frame directly into the
 * `HostFrame` union type.
 */
export const hostFrameSchema = z.discriminatedUnion("kind", [
  hostOpenAckFrameSchema,
  hostResponseFrameSchema,
  hostFatalErrorFrameSchema,
  hostShutdownNoticeFrameSchema,
]);
