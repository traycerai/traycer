import { z } from "zod";
import type {
  ConnectionManifest,
  FatalErrorDetails,
  HostRestartIntent,
} from "../framework/ws-protocol";
import {
  connectionManifestSchema,
  fatalErrorDetailsSchema,
  hostInstanceIdWireFieldSchema,
  hostResponseErrorSchema,
  schemaVersionSchema,
} from "../framework/ws-protocol";
import type { SchemaVersion } from "../framework/versioned-rpc-types";
import {
  clientStreamHostCredentialChallengeFrameSchema,
  hostStreamHostCredentialProofFrameSchema,
  hostCredentialChannelBindingSchema,
  clientStreamHostCredentialProvisionFrameSchema,
  hostCredentialStateSchema,
} from "../framework/stream-ws-protocol";
import type { WorktreeBusyHolder } from "../framework/worktree-busy-holders";
import type { EnvironmentStaleWrite } from "../framework/environment-stale-write";
import {
  clientHandshakeIdentitySchema,
  type ClientHandshakeIdentity,
} from "../framework/client-identity";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Shared client<->host mux wire contract carried E2E-encrypted inside the
 * Noise session (remote-host Architecture §3).
 *
 * Layering:
 *   1. Relay frame: client leg `[ciphertext]`, host leg `[sid:u32 BE][ciphertext]`.
 *   2. Noise transport frame: `[v:1][counter:8 BE][AES-GCM ct||tag]`.
 *   3. Mux frame (this module): the Noise plaintext, a binary envelope
 *      `{v,type,streamId,seq,flags}` followed by `[jsonLen][json][binary]`.
 *
 * Transport behavior such as chunking, scheduling, reconnect, and replay
 * windows stays in the client/host transport packages. This module owns only
 * the byte-level contract and payload schemas both peers must share exactly.
 */

/** Mux envelope protocol version carried in every frame's `v` byte. */
export const MUX_PROTOCOL_VERSION = 1;

/**
 * Hard cap on one mux frame as the RELAY sees it (`workers/relay-do`'s
 * `MAX_FRAME_BYTES` — a larger frame closes the whole session). The relay
 * measures the Noise CIPHERTEXT, so the plaintext budget senders must obey is
 * {@link MAX_MUX_FRAME_PLAINTEXT_BYTES}, this minus the Noise overhead.
 * Inbound decode still tolerates up to this full size.
 */
export const MAX_MUX_FRAME_BYTES = 1024 * 1024;

/**
 * Bytes the Noise transport adds around one mux plaintext:
 * `[v:1][counter:8 BE]` header + the 16-byte AES-GCM tag (see
 * `crypto/noise/session.ts`). Budgeted here so a frame at the plaintext cap
 * can never produce a ciphertext the relay's own 1 MiB cap kills.
 */
export const NOISE_TRANSPORT_OVERHEAD_BYTES = 9 + 16;

/**
 * The relay's host uplink is one multiplexed WebSocket, so every frame on it
 * rides wrapped as `[sid:u32 BE][noise ciphertext]` (host→relay stamped by
 * `session-fan-out`'s host-leg framing; relay→host stamped by the relay).
 * The relay applies its 1 MiB `MAX_FRAME_BYTES` to the WHOLE WebSocket
 * message BEFORE stripping the prefix, so the prefix eats into the frame
 * budget and must be subtracted from the plaintext cap. Budgeted for both
 * directions (the client leg carries bare ciphertext, but a symmetric cap
 * keeps one number true everywhere).
 */
export const RELAY_HOST_LEG_PREFIX_BYTES = 4;

/**
 * The sender-side cap on one encoded mux plaintext
 * (relay cap − Noise overhead − host-leg demux prefix).
 */
export const MAX_MUX_FRAME_PLAINTEXT_BYTES =
  MAX_MUX_FRAME_BYTES -
  NOISE_TRANSPORT_OVERHEAD_BYTES -
  RELAY_HOST_LEG_PREFIX_BYTES;

/**
 * Receiver-side robustness bound on one LOGICAL mux message (the reassembled
 * chunk-sequence body). Sized to the platform, not to expected content: V8's
 * `MAX_STRING_LENGTH` sits 24 bytes UNDER this, so a JSON payload can never
 * quite reach it and enforcement on the sender is necessarily
 * stringify-in-a-try (`RangeError`) followed by a byte check — see
 * `chunking.ts`. Droppable once windowed/paged transfers ship.
 */
export const MAX_MUX_MESSAGE_BYTES = 512 * 1024 * 1024;

/** Fixed mux frame header length: `[v:1][type:1][streamId:4][seq:4][flags:1][jsonLen:4]`. */
export const MUX_FRAME_HEADER_LEN = 15;

const HEADER_LEN = MUX_FRAME_HEADER_LEN;

// -----------------------------------------------------------------------------
// Frame envelope
// -----------------------------------------------------------------------------

export const MuxFrameType = {
  /** Session open: `{bearer, manifest, authz}` (streamId 0). */
  OPEN: 1,
  /** Host ack of the open: `{manifest, capabilities}` (streamId 0). */
  OPEN_ACK: 2,
  /** Unary request: `{requestId, method, schemaVersion, params, callerAgentId, idempotencyKey}`. */
  REQUEST: 3,
  /** Unary response: `{requestId, method, result|error}`. */
  RESPONSE: 4,
  /** Stream subscribe: `{method, schemaVersion, params}`. */
  SUBSCRIBE: 5,
  /** Application stream frame: json = the stream envelope, binary = its payload. */
  STREAM_FRAME: 6,
  /** Logical stream close intent: `{reason}`. */
  CLOSE: 7,
  /** Stream or session fatal error: `{details}` (streamId 0 = whole session). */
  FATAL: 8,
  /** Flow-control credit grant: `{credits}` (streamId 0 = session bulk window). */
  CREDIT: 9,
  /** Host-standing evidence (R4-D2 peer-enforcement): `{standingUntil}`. */
  REAUTH_NOTICE: 10,
  /** Session resume: `{received, attempt}` (streamId 0), exempt from resume counts. */
  RESUME: 11,
  /** In-place credential update on streamId 0: `{bearer}`, the renewed host-only token. */
  CREDENTIAL_UPDATE: 12,
  /** In-place cloud-verdict change: `{cloudAuthorized}` on streamId 0. */
  CLOUD_VERDICT_UPDATE: 13,
  /** Local host credential state: `{state}` on streamId 0. */
  HOST_CREDENTIAL_STATE: 14,
  /** Local host credential handoff on streamId 0. */
  HOST_CREDENTIAL_PROVISION: 15,
  /** Local-carrier liveness probe and its response, on streamId 0. */
  LOCAL_PING: 16,
  LOCAL_PONG: 17,
  /** Local session controls on stream zero, after hostRegistrationProof.v1. */
  HOST_CREDENTIAL_CHALLENGE: 18,
  HOST_CREDENTIAL_PROOF: 19,
} as const;

export type MuxFrameTypeValue =
  (typeof MuxFrameType)[keyof typeof MuxFrameType];

/** QoS class, fixed per logical stream at creation. */
export const QosClass = {
  /** Keystrokes, live output, unary/control: preempts bulk, not credit-gated. */
  INTERACTIVE: 0,
  /** Bulk transfers: chunked at 64 KiB locally, credit-gated, yields to interactive. */
  BULK: 1,
} as const;

export type QosClassValue = (typeof QosClass)[keyof typeof QosClass];

/** Envelope flag bits (the `flags` byte). */
export const MuxFlags = {
  /** The frame carries a binary payload section after the json section. */
  HAS_BINARY: 0b0000_0001,
  /** The frame is bulk-class (interactive when unset). */
  BULK: 0b0000_0010,
  /** The frame is one chunk of a multi-chunk logical message. */
  CHUNKED: 0b0000_0100,
  /** The final chunk of a multi-chunk logical message (set with CHUNKED). */
  CHUNK_LAST: 0b0000_1000,
  /**
   * The first chunk of a multi-chunk logical message (set with CHUNKED).
   * Load-bearing for reassembly: every data frame now carries its payload as
   * opaque body bytes (`chunking.ts`), so no in-band field distinguishes a
   * sequence start from a stray continuation — this flag is that distinction,
   * and without it an orphaned continuation would silently seed a fresh
   * accumulator and surface later as an undiagnosable body-decode failure.
   */
  CHUNK_FIRST: 0b0001_0000,
  /**
   * This frame's payload is DEFLATE-compressed and must be inflated before it
   * is appended to its stream's reassembly buffer (`chunking.ts`). Set
   * PER FRAME, not per message: each frame is compressed independently, so a
   * sequence may mix compressed and uncompressed frames freely (the sender
   * drops the flag whenever deflate fails to shrink that particular payload,
   * which is what keeps already-compressed content — assets, images — from
   * paying for a second pass).
   *
   * Only ever set when the session negotiated
   * {@link SESSION_CAPABILITY_BODY_COMPRESSION}. That gate is mandatory, not
   * defensive: {@link decodeMuxFrame} ignores flag bits it does not know, so a
   * peer predating this bit would append DEFLATE bytes straight into its
   * accumulator and fail later, at `decodeMuxMessageBody`, as an
   * undiagnosable body-decode error on a healthy channel.
   */
  COMPRESSED: 0b0010_0000,
} as const;

/** The stream id reserved for session-level control frames. */
export const SESSION_CONTROL_STREAM_ID = 0;

export interface MuxFrame {
  readonly type: MuxFrameTypeValue;
  readonly streamId: number;
  readonly seq: number;
  readonly qos: QosClassValue;
  readonly chunked: boolean;
  readonly chunkFirst: boolean;
  readonly chunkLast: boolean;
  /** This frame's payload is DEFLATE-compressed ({@link MuxFlags.COMPRESSED}). */
  readonly compressed: boolean;
  readonly json: Record<string, unknown> | null;
  readonly binary: Uint8Array | null;
}

export interface EncodeMuxFrameInput {
  readonly type: MuxFrameTypeValue;
  readonly streamId: number;
  readonly seq: number;
  readonly qos: QosClassValue;
  readonly chunked: boolean;
  readonly chunkFirst: boolean;
  readonly chunkLast: boolean;
  /** Set only by a sender whose session negotiated body compression. */
  readonly compressed: boolean;
  readonly json: Record<string, unknown> | null;
  readonly binary: Uint8Array | null;
}

// -----------------------------------------------------------------------------
// Session-control payloads
// -----------------------------------------------------------------------------

/**
 * `OPEN.authz.v` values. `1`: a host-agent attach grant (a host dialing another
 * of its owner's hosts; `bearer` is empty). `2`: a session grant minted beside
 * a client attach grant; the frame carries the grant and an empty `bearer`.
 */
export const OPEN_AUTHZ_HOST_AGENT_GRANT_VERSION = 1;
export const OPEN_AUTHZ_SESSION_GRANT_VERSION = 2;

/** Reserved versioned authorization slot (R4-D1). v1 sends `null`. */
export type ReservedAuthzSlot = {
  readonly v: number;
  readonly grant: string;
  /** Admitted only when it matches the reference authn signed into the grant; not read on `v: 2`. */
  readonly namedUserId?: string;
} | null;

/** The session `open` frame (R4-A2 bridging-never-identity). */
export interface SessionOpenPayload {
  readonly muxVersion: number;
  readonly bearer: string;
  readonly manifest: SessionManifests;
  readonly authz: ReservedAuthzSlot;
  /** Stays null; `session.resume` replaces the descriptor reserved by R4-E3. */
  readonly resume: null;
  /**
   * Additive transport capabilities the CLIENT can honour, mirroring the
   * host's existing {@link SessionOpenAckPayload.capabilities} in the other
   * direction. `undefined` means a peer predating the field — never "none by
   * accident", because every capability here is a thing the HOST would
   * otherwise do TO a client that cannot handle it.
   *
   * Deliberately `.optional()` rather than required, unlike `optionalRpc`
   * above, and the difference is not inconsistency. Tolerating a missing
   * `optionalRpc` would have moved a failure rather than removed one (a
   * pre-split peer sends a MERGED manifest, so the floor check fails either
   * way, just less honestly). Here absence is a complete, correct, and
   * permanently-supported state: it is exactly the rc.1 client, and the host's
   * whole response to it is to keep doing what it does today. There is no
   * downstream check that a missing value would corrupt.
   *
   * An OPTIONAL PROPERTY rather than a required one holding `undefined`, and
   * that distinction is load-bearing rather than stylistic. Zod's only shape
   * that tolerates an ABSENT key is `.optional()`: a required key declared
   * `z.array(z.string()).or(z.undefined())` still rejects `{}` outright
   * (`expected nonoptional`), which would make every rc.1 client's `open` fail
   * schema validation and take `UNAUTHORIZED: Malformed OPEN frame` — turning
   * a purely additive capability into a fleet-wide break. Verified against
   * zod 4 rather than assumed.
   */
  readonly capabilities?: readonly string[];
  /**
   * Who is connecting - see {@link ClientHandshakeIdentity}.
   *
   * `.optional()` for exactly the reason spelled out above `capabilities`,
   * and it matters at least as much here: a required key holding `undefined`
   * still fails zod's shape check, which would turn every pre-identity
   * client's `open` into `UNAUTHORIZED: Malformed OPEN frame` - a fleet-wide
   * break delivered by a purely additive field.
   *
   * The remote session gates ONCE, on this frame. Unary calls and streams
   * multiplexed inside it inherit that verdict rather than re-declaring
   * identity per logical stream.
   */
  readonly clientIdentity?: ClientHandshakeIdentity;
  /**
   * Whether this session may spend a CLOUD CAPABILITY on the account behind
   * `bearer` - the mux copy of the local `/stream` open frame's field, with the
   * same contract: presence is the declaration that this peer speaks verdicts,
   * absence is a peer that predates the capability and is authorized in fact.
   *
   * `.optional()` for exactly the reason `capabilities` and `clientIdentity`
   * above are: a required key holding `undefined` still fails zod's shape check,
   * which would turn every rc.1 client's `open` into `UNAUTHORIZED: Malformed
   * OPEN frame` - a fleet-wide break delivered by a purely additive field.
   *
   * The session gates ONCE on this frame and updates through
   * {@link MuxFrameType.CLOUD_VERDICT_UPDATE}; the unary calls and streams
   * multiplexed inside it inherit the verdict rather than re-declaring it per
   * logical stream.
   */
  readonly cloudAuthorized?: boolean;
  /**
   * Window UUID v4 and a generation, separated by a dot. The generation grows
   * with each page load and with each connection to the server pool. Older
   * peers may omit it.
   */
  readonly windowLineageId?: string;
}

/**
 * The manifests each side advertises at session open - the same
 * floor/optional split the local ws OPEN frame carries, with the same
 * semantics:
 *
 * - `rpc` is the RELEASED FLOOR - the frozen method set both sides must
 *   serve. It is the ONLY surface the session-level compatibility check
 *   runs over; a floor mismatch is fatal to the session.
 * - `optionalRpc` holds every non-floor method. It is merged with `rpc` for
 *   version selection, dispatch, and UI capability gating, and is NEVER
 *   compat-checked: a peer missing an optional method degrades (the feature
 *   hides or the call fails typed), it does not kill the session. Without
 *   this split, any version skew between client and host would fatal the
 *   whole remote session - exactly what keeping methods off the floor is
 *   meant to prevent.
 * - `stream` stays a single merged map: stream methods are checked
 *   per-subscription at open (a missing method fails that one stream, not
 *   the session), so a session-level floor for them adds nothing.
 *
 * `optionalRpc` is deliberately REQUIRED, not `.default({})`. Tolerating its
 * absence would only move the failure: a pre-split peer sends its floor and
 * optional methods MERGED in `rpc`, so the floor check would then compare a
 * merged set against a floor set and fatal the session anyway - with a
 * confusing compat error instead of an honest "malformed frame". The mux is
 * unreleased, so no such peer exists; when it ships, a future frame-shape
 * change gets the same treatment this split did - evolve the shape while it
 * is still pre-release, or version the frame. See
 * `remote-session.test.ts` > "RemoteSession openAck without optionalRpc",
 * which pins the rejection.
 */
export interface SessionManifests {
  readonly rpc: ConnectionManifest;
  readonly optionalRpc: ConnectionManifest;
  readonly stream: ConnectionManifest;
}

/** Host ack of `open`: its own split manifests + additive capabilities. */
export interface SessionOpenAckPayload {
  readonly manifest: SessionManifests;
  readonly capabilities: readonly string[];
  readonly hostInstanceId?: string;
  readonly hostCredentialChannelBinding?: string;
}

/** Host-standing evidence payload (REAUTH_NOTICE, R4-D2). */
export interface ReauthNoticePayload {
  readonly standingUntil: number;
}

/** Peer's count of received transport mux frames, excluding RESUME itself. */
export interface ResumePayload {
  readonly received: number;
  /** Positive safe integer, numbered by the client and echoed by the host. */
  readonly attempt: number;
}

// -----------------------------------------------------------------------------
// Logical-stream payloads
// -----------------------------------------------------------------------------

export interface UnaryRequestPayload {
  readonly requestId: string;
  readonly method: string;
  readonly schemaVersion: SchemaVersion;
  readonly params: unknown;
  /**
   * Per-request sender attribution for host-agent sessions that multiplex
   * several agents over one authenticated leg. `null` for user sessions and
   * peers predating this additive field.
   */
  readonly callerAgentId: string | null;
  /**
   * Stable client command id when the host advertised unary idempotency, or
   * `null` for ordinary/unnegotiated requests.
   */
  readonly idempotencyKey: string | null;
}

export interface WireRpcErrorDetails {
  readonly code: string;
  readonly message: string;
  readonly holders?: readonly WorktreeBusyHolder[];
  readonly holdersRevision?: string;
  readonly staleWrite?: EnvironmentStaleWrite;
  /** A transient refusal: the call may be sent again unchanged. */
  readonly retryable?: boolean;
  readonly restartIntent?: HostRestartIntent;
  /** As on a local `/rpc` reply; absent from an older host. */
  readonly doorReason?: string;
}

export interface UnaryResponsePayload {
  readonly requestId: string;
  readonly method: string;
  readonly result: unknown;
  readonly error: WireRpcErrorDetails | null;
}

export interface StreamSubscribePayload {
  readonly method: string;
  readonly schemaVersion: SchemaVersion;
  readonly params: unknown;
}

export interface StreamClosePayload {
  readonly reason: string;
}

export interface FatalPayload {
  readonly details: FatalErrorDetails;
}

export interface CreditPayload {
  readonly credits: number;
}

export interface CredentialUpdatePayload {
  /** The host-only token the client holds for this host, renewed. */
  readonly bearer: string;
}

/**
 * Payload of {@link MuxFrameType.CLOUD_VERDICT_UPDATE}: the session's new
 * ABSOLUTE cloud verdict, not an edge, so a dropped or reordered frame converges
 * on the next one rather than leaving the peers disagreeing about how many
 * transitions have occurred.
 */
export interface CloudVerdictUpdatePayload {
  readonly cloudAuthorized: boolean;
}

// -----------------------------------------------------------------------------
// Zod schemas
// -----------------------------------------------------------------------------

const sessionManifestsSchema: z.ZodType<SessionManifests> = lazySchema(() =>
  z.object({
    rpc: connectionManifestSchema,
    optionalRpc: connectionManifestSchema,
    stream: connectionManifestSchema,
  }),
);

const reservedAuthzSlotSchema: z.ZodType<ReservedAuthzSlot> = lazySchema(() =>
  // Non-strict, so a released receiving host strips `namedUserId` and keeps
  // parsing the OPEN.
  z
    .object({
      v: z.number(),
      grant: z.string(),
      namedUserId: z.string().min(1).optional(),
    })
    .nullable(),
);

export const windowLineageIdSchema: z.ZodType<string> = lazySchema(() =>
  z
    .string()
    .max(53)
    .regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[1-9][0-9]{0,15}$/,
    )
    .refine((value) => Number.isSafeInteger(Number(value.slice(37)))),
);

export const sessionOpenPayloadSchema: z.ZodType<SessionOpenPayload> =
  lazySchema(() =>
    z.object({
      muxVersion: z.number().int(),
      bearer: z.string(),
      manifest: sessionManifestsSchema,
      authz: reservedAuthzSlotSchema,
      resume: z.null(),
      capabilities: z.array(z.string()).optional(),
      clientIdentity: clientHandshakeIdentitySchema.optional(),
      // `.optional()` and NOT `.default(true)`: absence ("this peer does not speak
      // verdicts, and never will on this session") and an asserted `true` ("it
      // does, and right now it is authorized") license different host behaviour -
      // only the second may later be withdrawn by a control frame - so the parse
      // boundary keeps them apart instead of collapsing them.
      cloudAuthorized: z.boolean().optional(),
      // Lineage conveys no privilege, so an invalid value must not refuse the session.
      windowLineageId: windowLineageIdSchema.optional().catch(undefined),
    }),
  );

export const sessionOpenAckPayloadSchema: z.ZodType<SessionOpenAckPayload> =
  lazySchema(() =>
    z.object({
      manifest: sessionManifestsSchema,
      capabilities: z.array(z.string()),
      hostInstanceId: hostInstanceIdWireFieldSchema,
      hostCredentialChannelBinding: hostCredentialChannelBindingSchema,
    }),
  );

export const unaryRequestPayloadSchema: z.ZodType<UnaryRequestPayload> =
  lazySchema(() =>
    z.object({
      requestId: z.string(),
      method: z.string(),
      schemaVersion: schemaVersionSchema,
      params: z.unknown(),
      callerAgentId: z.string().nullable().default(null),
      idempotencyKey: z.string().min(1).nullable(),
    }),
  );

export const unaryResponsePayloadSchema: z.ZodType<UnaryResponsePayload> =
  lazySchema(() =>
    z.object({
      requestId: z.string(),
      method: z.string(),
      result: z.unknown(),
      error: hostResponseErrorSchema.nullable(),
    }),
  );

export const streamSubscribePayloadSchema: z.ZodType<StreamSubscribePayload> =
  lazySchema(() =>
    z.object({
      method: z.string(),
      schemaVersion: schemaVersionSchema,
      params: z.unknown(),
    }),
  );

export const streamClosePayloadSchema: z.ZodType<StreamClosePayload> =
  lazySchema(() =>
    z.object({
      reason: z.string(),
    }),
  );

export const fatalPayloadSchema: z.ZodType<FatalPayload> = lazySchema(() =>
  z.object({
    details: fatalErrorDetailsSchema,
  }),
);

export const creditPayloadSchema: z.ZodType<CreditPayload> = lazySchema(() =>
  z.object({
    credits: z.number().int().nonnegative(),
  }),
);

export const reauthNoticePayloadSchema: z.ZodType<ReauthNoticePayload> =
  lazySchema(() =>
    z.object({
      standingUntil: z.number().int().nonnegative(),
    }),
  );

export const resumePayloadSchema: z.ZodType<ResumePayload> = lazySchema(() =>
  z.object({
    received: z.number().int().nonnegative(),
    attempt: z.number().int().positive(),
  }),
);

export const credentialUpdatePayloadSchema: z.ZodType<CredentialUpdatePayload> =
  lazySchema(() => z.object({ bearer: z.string() }));

export const cloudVerdictUpdatePayloadSchema: z.ZodType<CloudVerdictUpdatePayload> =
  lazySchema(() => z.object({ cloudAuthorized: z.boolean() }));

/** Local mux credential controls are used only after `stream.mux.v1` negotiation. */
export const hostCredentialStatePayloadSchema = lazySchema(() =>
  z.object({ state: hostCredentialStateSchema }),
);

export const hostCredentialChallengePayloadSchema = lazySchema(() =>
  clientStreamHostCredentialChallengeFrameSchema.omit({ kind: true }),
);
export const hostCredentialProofPayloadSchema = lazySchema(() =>
  hostStreamHostCredentialProofFrameSchema.omit({ kind: true }),
);

export const hostCredentialProvisionPayloadSchema = lazySchema(() =>
  clientStreamHostCredentialProvisionFrameSchema.omit({ kind: true }),
);

/**
 * Capability tag advertised in `openAck.capabilities` for in-place renewal of
 * the host-only token ({@link MuxFrameType.CREDENTIAL_UPDATE}). A host at this
 * protocol advertises it on every session a person opens.
 */
export const SESSION_CAPABILITY_CREDENTIAL_UPDATE = "credentialUpdate";

/**
 * Advertised in `openAck.capabilities` by a host that accepts
 * {@link MuxFrameType.CLOUD_VERDICT_UPDATE} - an in-place change to what this
 * session's credential may BUY, carrying no bearer.
 *
 * Kept independent of {@link SESSION_CAPABILITY_CREDENTIAL_UPDATE} for the reason
 * its `/stream` twin is: "what the token is" and "what it may buy" change
 * independently in BOTH directions, so one frame cannot carry both honestly. A
 * client MUST NOT send the frame without seeing this tag.
 *
 * THAT GATE IS MANDATORY, NOT ADVISORY, and this carrier is stricter than
 * `/stream` about it. {@link decodeMuxFrame} rejects an unrecognized frame TYPE
 * outright - `KNOWN_MUX_FRAME_TYPES` is closed - and the host's decode-failure
 * branch force-closes the session. So an ungated send does not degrade to "the
 * host ignored it": it kills every logical stream multiplexed inside that
 * session. Contrast the additive open-frame FIELD, which needs no tag at all
 * because zod objects are non-strict and an older host simply strips it.
 */
export const SESSION_CAPABILITY_CLOUD_VERDICT_UPDATE = "cloudVerdictUpdate";

/**
 * Advertised by a peer that can INFLATE {@link MuxFlags.COMPRESSED} frames.
 * Direction-independent: a client advertises it in `open.capabilities`, a host
 * in `openAck.capabilities`, and each side compresses only towards a peer that
 * advertised it. Absence is the rc.1 peer and is permanently supported.
 */
export const SESSION_CAPABILITY_BODY_COMPRESSION = "bodyCompression.deflate";

/**
 * Advertised by a peer whose inbound credit tracker grants back every
 * {@link FINE_INBOUND_CREDIT_GRANT_BATCH} bulk frames rather than the legacy
 * 256. It licenses the PEER to shrink its initial send window to
 * {@link FINE_INITIAL_BULK_SEND_CREDITS}, and it exists because that shrink is
 * the one direction of this change that can deadlock.
 */
export const SESSION_CAPABILITY_FINE_CREDITS = "flowControl.fineCredits";

/**
 * Advertised by a peer that sizes its bulk from the grants it gets back
 * (`BulkSendWindow`) and, toward a peer that also advertises this, grants every
 * {@link PACED_INBOUND_CREDIT_GRANT_BATCH} bulk frames. Both halves apply only
 * when both peers say it: the sender holds fewer frames ungranted than
 * {@link FINE_INBOUND_CREDIT_GRANT_BATCH}, down to what the link carries. Sent
 * beside {@link SESSION_CAPABILITY_FINE_CREDITS}, never instead of it: a peer
 * that knows only that tag keeps its fixed window and its grant batch.
 */
export const SESSION_CAPABILITY_PACED_CREDITS = "flowControl.pacedCredits";

/**
 * Whether this side paces its bulk and grants every
 * {@link PACED_INBOUND_CREDIT_GRANT_BATCH} frames: only when it sent
 * {@link SESSION_CAPABILITY_PACED_CREDITS} AND the peer did, in this handshake.
 * Pacing against a peer that was never told to grant that often stalls for good.
 */
export function negotiatesPacedCredits(
  sent: readonly string[],
  received: readonly string[],
): boolean {
  return (
    sent.includes(SESSION_CAPABILITY_PACED_CREDITS) &&
    received.includes(SESSION_CAPABILITY_PACED_CREDITS)
  );
}

/**
 * Both peers advertise this in OPEN / OPEN_ACK to keep a session through a
 * relay-leg loss; otherwise the session behaves as before. The ledger starts
 * before negotiation, at the first transport mux frame, and is dropped if the
 * acknowledgement does not carry this tag.
 */
export const SESSION_CAPABILITY_RESUME = "session.resume";

/**
 * Advertised in `openAck.capabilities` by a host that serves tunnel streams
 * (`streamMethodIsTunnel`, see `host-transport/remote/tunnel-stream.ts`). A tunnel rides
 * the ordinary SUBSCRIBE / STREAM_FRAME / CLOSE frames, so the tag changes no
 * frame format; what it declares is the per-stream credit discipline inside
 * that stream. A dialer refuses to open a tunnel against a host that did not
 * send it, with a typed `INCOMPATIBLE` whose guidance names the host, before
 * any SUBSCRIBE goes out.
 */
export const SESSION_CAPABILITY_TUNNEL_STREAMS = "tunnel.streams";

/**
 * The negotiated credit window, single-sourced here so the two peers cannot
 * drift by hand (the same reason `BULK_CHUNK_SIZE_BYTES` lives in
 * `chunking.ts` rather than in two hand-mirrored configs).
 *
 * WHY THE LEGACY WINDOW HAD TO GO. `sendData` on both peers is synchronous and
 * non-blocking and nothing anywhere reads `bufferedAmount`, so these credits
 * are the ONLY end-to-end backpressure in the whole path. At the legacy
 * 512 frames × 64 KiB the window is 32 MiB — larger than an entire epic
 * bootstrap — so the sender emits the whole body at its pacer rate with the
 * receiver's drain rate having no influence at all, and the bytes pile up in
 * the relay's client-bound socket buffer where NEITHER endpoint can see them.
 * 64 frames (4 MiB) is ~9× the bandwidth-delay product of the target bad link
 * (6 Mbps × 600 ms RTT ≈ 450 KB), so a healthy transfer is never throttled by
 * the window while a slow one is finally paced by the peer that is actually
 * slow.
 *
 * THE FLOOR, AND WHY THE SHRINK IS CAPABILITY-GATED. A sender that runs out of
 * credits waits for a grant, and a receiver only grants once it has consumed a
 * whole batch — so a send window BELOW the peer's grant batch deadlocks the
 * first transfer outright, with no timeout and no recovery. Hence the split
 * that makes every skew combination safe:
 *
 *  - Granting MORE OFTEN is unilaterally safe (it can only ever un-stall a
 *    sender), so both peers adopt {@link FINE_INBOUND_CREDIT_GRANT_BATCH}
 *    unconditionally, with no negotiation.
 *  - Shrinking the SEND WINDOW is only safe against a peer that grants finely,
 *    so it happens only when that peer advertised
 *    {@link SESSION_CAPABILITY_FINE_CREDITS}.
 *
 * | sender | receiver | window | grants at | deadlock |
 * | ------ | -------- | ------ | --------- | -------- |
 * | legacy | legacy   | 32 MiB | 256       | no (today) |
 * | legacy | new      | 32 MiB | 32        | no — grants merely arrive sooner |
 * | new    | legacy   | 32 MiB | 256       | no — no advert, so no shrink |
 * | new    | new      | 4 MiB  | 32        | no — window is 2× the batch |
 *
 * Two peers that both advertise {@link SESSION_CAPABILITY_PACED_CREDITS} grant
 * every {@link PACED_INBOUND_CREDIT_GRANT_BATCH} frames, and `BulkSendWindow`
 * sizes the window below this one, so live frames do not queue behind 4 MiB on
 * a slow link. Its floor is twice that batch. With any other pairing both the
 * window and the batch are the ones above.
 *
 * HOW COMPRESSION INTERACTS, because it is obvious today and invisible later.
 * Credits meter FRAMES, not bytes, so a compressed frame still costs exactly
 * one credit while carrying ~3.6× fewer wire bytes (measured). Every byte
 * figure above is therefore a PLAINTEXT ceiling, and the wire window is
 * whatever compression makes of it:
 *
 * - Uncompressed session: 64 frames ≈ 4 MiB in flight ≈ 5.3 s of a 6 Mbps
 *   link.
 * - Compressed session: 64 frames ≈ 1.1 MiB in flight ≈ 1.5 s.
 *
 * Both stay comfortably above the bandwidth-delay product that bounds
 * throughput (6 Mbps × 600 ms ≈ 450 KB), so neither configuration throttles a
 * healthy transfer — but the margin is ~2.5× compressed, not the ~9× the
 * plaintext arithmetic suggests, so this is the number to re-check before
 * anyone shrinks the window further.
 *
 * The DEADLOCK floor is untouched by any of this, and that is the reassuring
 * part: it compares a frame count against a frame count, so compression
 * cannot move it in either direction.
 */
export const FINE_INITIAL_BULK_SEND_CREDITS = 64;

/**
 * Inbound bulk frames consumed before granting a fresh batch back. Half the
 * negotiated window ({@link FINE_INITIAL_BULK_SEND_CREDITS}), so a grant is
 * always in flight before the sender can exhaust its credits and the pipe
 * never stops for a round trip. Adopted unconditionally by both peers — see
 * the skew table above for why this direction needs no negotiation.
 */
export const FINE_INBOUND_CREDIT_GRANT_BATCH = 32;

/**
 * Inbound bulk frames consumed before granting back to a peer that advertised
 * {@link SESSION_CAPABILITY_PACED_CREDITS}: it measures its link from these.
 * Two, not one, halves the grant frames.
 */
export const PACED_INBOUND_CREDIT_GRANT_BATCH = 2;

/**
 * What a peer that predates {@link SESSION_CAPABILITY_FINE_CREDITS} grants at,
 * and therefore the floor every LEGACY send window must clear.
 *
 * Kept as a named constant after both peers stopped using it, because it is
 * not dead: it is the batch every rc.1 client in the field still runs and will
 * keep running until its user updates - which for the tester who filed the
 * report that produced this work may be never. The negotiated window is not a
 * replacement for that population, only for peers that opt in, so the legacy
 * pairing has to stay auditable rather than becoming a number nobody can name.
 */
export const LEGACY_INBOUND_CREDIT_GRANT_BATCH = 256;

/** Current mux protocol version. */
export const CURRENT_MUX_VERSION = MUX_PROTOCOL_VERSION;

/** Fixed Noise-NK prologue, mixed into the handshake hash by both endpoints. */
export const NOISE_PROLOGUE: Uint8Array = new TextEncoder().encode(
  "traycer-remote-host/mux/v1",
);

// -----------------------------------------------------------------------------
// Binary mux codec
// -----------------------------------------------------------------------------

/** Thrown when an inbound mux frame is structurally invalid (fail-closed). */
export class MuxFrameDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MuxFrameDecodeError";
  }
}

/** Thrown before send when a plaintext mux frame would exceed the local cap. */
export class MuxFrameSizeError extends Error {
  constructor(byteLength: number) {
    super(
      `mux frame exceeds the ${MAX_MUX_FRAME_PLAINTEXT_BYTES}-byte plaintext cap (${MAX_MUX_FRAME_BYTES}-byte relay cap − ${NOISE_TRANSPORT_OVERHEAD_BYTES}-byte Noise overhead): ${byteLength} bytes`,
    );
    this.name = "MuxFrameSizeError";
  }
}

/**
 * A LOGICAL mux message (the whole encoded body, before/after chunking) over
 * {@link MAX_MUX_MESSAGE_BYTES}. Deterministic per message — routed to
 * per-stream fatal handling, never treated as a droppable transient — on the
 * sender at body encode and on the receiver as a chunk sequence accumulates.
 */
export class MuxMessageSizeError extends Error {
  constructor(byteLength: number) {
    super(
      `mux message exceeds ${MAX_MUX_MESSAGE_BYTES}-byte cap: ${byteLength} bytes`,
    );
    this.name = "MuxMessageSizeError";
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function encodedMuxFrameSize(input: EncodeMuxFrameInput): number {
  const jsonBytes = encodeJsonSection(input.json);
  const binaryLength = input.binary === null ? 0 : input.binary.length;
  return HEADER_LEN + jsonBytes.length + binaryLength;
}

export function assertMuxFrameFits(input: EncodeMuxFrameInput): void {
  assertMuxFrameByteLength(encodedMuxFrameSize(input));
}

export function encodeMuxFrame(input: EncodeMuxFrameInput): Uint8Array {
  const jsonBytes = encodeJsonSection(input.json);
  const binary = input.binary === null ? new Uint8Array(0) : input.binary;
  const byteLength = HEADER_LEN + jsonBytes.length + binary.length;
  assertMuxFrameByteLength(byteLength);

  let flags = 0;
  if (input.binary !== null) {
    flags |= MuxFlags.HAS_BINARY;
  }
  if (input.qos === QosClass.BULK) {
    flags |= MuxFlags.BULK;
  }
  if (input.chunked) {
    flags |= MuxFlags.CHUNKED;
  }
  if (input.chunkFirst) {
    flags |= MuxFlags.CHUNK_FIRST;
  }
  if (input.chunkLast) {
    flags |= MuxFlags.CHUNK_LAST;
  }
  if (input.compressed) {
    flags |= MuxFlags.COMPRESSED;
  }

  const out = new Uint8Array(byteLength);
  const view = new DataView(out.buffer);
  out[0] = MUX_PROTOCOL_VERSION;
  out[1] = input.type;
  view.setUint32(2, input.streamId);
  view.setUint32(6, input.seq);
  out[10] = flags;
  view.setUint32(11, jsonBytes.length);
  out.set(jsonBytes, HEADER_LEN);
  out.set(binary, HEADER_LEN + jsonBytes.length);
  return out;
}

/**
 * The stream id of an encoded frame when it is a SUBSCRIBE, else `null`. Reads
 * the header only, so a write path can ask it of every frame it sends.
 */
export function encodedSubscribeStreamId(bytes: Uint8Array): number | null {
  if (bytes.length < HEADER_LEN || bytes[1] !== MuxFrameType.SUBSCRIBE) {
    return null;
  }
  return new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).getUint32(2);
}

const KNOWN_MUX_FRAME_TYPES: ReadonlySet<number> = new Set(
  Object.values(MuxFrameType),
);

export function decodeMuxFrame(bytes: Uint8Array): MuxFrame {
  if (bytes.length > MAX_MUX_FRAME_BYTES) {
    throw new MuxFrameDecodeError(
      `mux frame exceeds ${MAX_MUX_FRAME_BYTES}-byte cap: ${bytes.length} bytes`,
    );
  }
  if (bytes.length < HEADER_LEN) {
    throw new MuxFrameDecodeError(
      `mux frame too short: ${bytes.length} < ${HEADER_LEN}`,
    );
  }
  const version = bytes[0];
  if (version !== MUX_PROTOCOL_VERSION) {
    throw new MuxFrameDecodeError(`unsupported mux version: ${version}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const typeByte = bytes[1];
  if (!KNOWN_MUX_FRAME_TYPES.has(typeByte)) {
    throw new MuxFrameDecodeError(`unknown mux frame type: ${typeByte}`);
  }
  const type = typeByte as MuxFrameTypeValue;
  const streamId = view.getUint32(2);
  const seq = view.getUint32(6);
  const flags = bytes[10];
  const jsonLen = view.getUint32(11);

  const jsonStart = HEADER_LEN;
  const jsonEnd = jsonStart + jsonLen;
  if (jsonEnd > bytes.length) {
    throw new MuxFrameDecodeError(
      `mux json length ${jsonLen} exceeds frame (${bytes.length - jsonStart} available)`,
    );
  }

  const hasBinary = (flags & MuxFlags.HAS_BINARY) !== 0;
  const json =
    jsonLen === 0 ? null : parseJsonSection(bytes, jsonStart, jsonEnd);
  // A view, not a copy: at chunked-transfer scale a copy per frame doubles
  // peak receive memory. The backing buffer is this frame's own decrypt
  // output, never reused, so aliasing is safe and the view holds at most the
  // 15-byte header beyond the payload.
  const binary = hasBinary ? bytes.subarray(jsonEnd) : null;

  return {
    type,
    streamId,
    seq,
    qos: (flags & MuxFlags.BULK) !== 0 ? QosClass.BULK : QosClass.INTERACTIVE,
    chunked: (flags & MuxFlags.CHUNKED) !== 0,
    chunkFirst: (flags & MuxFlags.CHUNK_FIRST) !== 0,
    chunkLast: (flags & MuxFlags.CHUNK_LAST) !== 0,
    compressed: (flags & MuxFlags.COMPRESSED) !== 0,
    json,
    binary,
  };
}

function encodeJsonSection(json: Record<string, unknown> | null): Uint8Array {
  return json === null
    ? new Uint8Array(0)
    : textEncoder.encode(JSON.stringify(json));
}

function assertMuxFrameByteLength(byteLength: number): void {
  if (byteLength > MAX_MUX_FRAME_PLAINTEXT_BYTES) {
    throw new MuxFrameSizeError(byteLength);
  }
}

function parseJsonSection(
  bytes: Uint8Array,
  start: number,
  end: number,
): Record<string, unknown> {
  let decoded: string;
  try {
    decoded = textDecoder.decode(bytes.subarray(start, end));
  } catch {
    throw new MuxFrameDecodeError("mux json section is not valid utf-8");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new MuxFrameDecodeError("mux json section is not valid json");
  }
  if (!isRecord(parsed)) {
    throw new MuxFrameDecodeError("mux json section is not an object");
  }
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
