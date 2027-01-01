import { z } from "zod";
import { teamRecoveryPendingSchema } from "./door-reason";
import { lazySchema } from "./lazy-schema";
import {
  connectionManifestSchema,
  schemaVersionSchema,
  fatalErrorDetailsSchema,
  hostInstanceIdWireFieldSchema,
  type ConnectionManifest,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  clientHandshakeIdentitySchema,
  type ClientHandshakeIdentity,
} from "@traycer/protocol/framework/client-identity";
import { isoMillisecondTimestampSchema } from "@traycer/protocol/common/schemas";

/** Both peers opt in before switching the local stream socket to mux framing. */
export const STREAM_CAPABILITY_MUX_V1 = "stream.mux.v1";

/**
 * Control frames exchanged on the `/stream` WS before (and alongside) the
 * per-method stream traffic declared by the active streaming contract. These
 * mirror the unary `/rpc` handshake plus a `subscribe` frame that declares
 * the streaming method being activated on the connection.
 *
 * Per the tech plan:
 *   - client dials `/stream`, sends `open { token, manifest }`
 *   - host replies `openAck { manifest }` or `fatalError { details }`
 *   - client runs mirror `checkStreamCompatibility`, then sends
 *     `subscribe { method, schemaVersion, params }` declaring the streaming
 *     method
 *   - from that point onward, frames are defined by the active contract's
 *     `serverFrameSchema` / `clientFrameSchema`. Paired binary frames are
 *     the payload of the immediately preceding text envelope whose control
 *     flag `hasBinaryPayload` is `true`.
 *
 * Control-kind values (`open`, `openAck`, `subscribe`, `fatalError`) are
 * deliberately disjoint from the per-method server/client frame kinds
 * shipped by the combined `streamRpcRegistry` (`snapshot`, `update`,
 * `awareness`, `permissionChanged`, `pong`, `applyUpdate`, `ping`) so that
 * the stream client can route inbound text envelopes cleanly between
 * control-path and application-path handlers.
 */

/**
 * Capability tag a host advertises in `openAck.capabilities` when it accepts
 * the `credentialUpdate` control frame (in-place renewal of the host-only token
 * on a live stream connection, no reconnect). A host at this protocol
 * advertises it on every connection a person opens. A client MUST only send `credentialUpdate`
 * after seeing this tag in the host's `openAck`; against an older host that
 * omits it the client stays silent and relies on reconnect-time re-auth. This
 * keeps a newer-client / older-host pairing from tripping the host's
 * unknown-frame guard and dropping the connection.
 */
export const STREAM_CAPABILITY_CREDENTIAL_UPDATE = "credentialUpdate";

/**
 * Send the host's own credential only if openAck advertises this tag.
 * Older hosts can drop the connection on an unknown frame.
 *
 * The two capabilities are deliberately independent. `credentialUpdate` pushes
 * the connection's renewed token onto a live connection; this one hands the host its
 * OWN long-lived credential, which it then refreshes autonomously.
 */
export const STREAM_CAPABILITY_HOST_CREDENTIAL_PROVISION =
  "hostCredentialProvision";

/**
 * Enables cloud authorization changes without reconnect or bearer rotation.
 * Send `cloudVerdictUpdate` only if `openAck` advertises this tag.
 * An older host may close the connection on an unknown frame.
 * A demotion during store unavailability or a regain after `validateToken`
 * can happen without a refresh. Conversely, a refresh must not reassert
 * a verdict and undo a concurrent demotion.
 */
export const STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE = "cloudVerdictUpdate";

/**
 * Client declaration that `openAck` can carry the team credential state. A host at this protocol
 * does not read it: it fills `openAck.hostCredentialState` for every `/stream` client.
 */
export const STREAM_CAPABILITY_TEAM_CREDENTIAL_STATE = "teamCredentialState";

/**
 * Client declaration that it follows the host's credential state while it stays connected. The host
 * then sends `HOST_CREDENTIAL_STATE` on a `mux.v1` connection each time the state differs from the
 * last one it reported. The frame only reports: a client MUST NOT mint a credential in answer to it,
 * since an enrolled host refuses the handoff.
 */
export const STREAM_CAPABILITY_HOST_CREDENTIAL_STATE_UPDATES =
  "hostCredentialStateUpdates";

/**
 * Capability tag a host advertises in `openAck.capabilities` when it reads its
 * open tasks again by itself after a sleep of its computer. An app on the same
 * computer keeps its connection through a sleep only with such a host. From
 * any other host it hears what changed meanwhile only by connecting again.
 */
export const STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP = "readsAgainAfterSleep";

/**
 * What the host reports about its own device credential in `openAck`.
 *
 *   - `missing`      - the host holds no credential and can accept a handoff.
 *   - `active`       - the host holds one it believes is usable; do not mint.
 *   - `needs-reauth` - the host held one and its refresh family is dead
 *                      (revoked, superseded, or expired); a fresh handoff is
 *                      the recovery door.
 *   - `team-unavailable` - the team credential cannot currently be obtained.
 *                      The host renews it; a user credential handoff is refused.
 */
export type HostCredentialState =
  | "missing"
  | "active"
  | "needs-reauth"
  | "team-unavailable";

export const hostCredentialStateSchema = z.enum([
  "missing",
  "active",
  "needs-reauth",
  "team-unavailable",
]);

/**
 * Fatal code used by the stream host's pre-subscribe deadlines. In particular,
 * when the host sent `openAck` but did not observe the client's `subscribe`, it
 * pairs this code with `retryable: true`. Older hosts omit the additive flag, so
 * clients also use this stable code as the backward-compatible recovery signal.
 */
export const STREAM_SUBSCRIBE_TIMEOUT_FATAL_CODE = "STREAM_SUBSCRIBE_TIMEOUT";

/**
 * The lifecycle codes a host's chat session answers when a `chat.subscribe`
 * reaches it at the wrong moment, rather than with a verdict on the chat:
 *
 *   - `SESSION_NOT_READY` - the session has not finished opening, or a field a
 *     subscribe needs was released under it.
 *   - `SESSION_CLOSED` - the session is shutting down. The next subscribe
 *     opens a fresh one.
 *
 * Either one means "ask again". Hosts released before these codes were
 * flagged send them as plain fatals without `retryable`, so a client that read
 * only the flag went terminal on a chat its next attempt would have opened.
 * Teardown during subscribe can produce `SESSION_NOT_READY`. Both transports
 * use the method guard in `isRetryableSessionLifecycleFatal`.
 */
export const SESSION_NOT_READY_FATAL_CODE = "SESSION_NOT_READY";
export const SESSION_CLOSED_FATAL_CODE = "SESSION_CLOSED";

/** First frame sent by the client: bearer token + per-method version manifest. */
export type ClientStreamOpenFrame = {
  readonly kind: "open";
  readonly token: string;
  readonly manifest: ConnectionManifest;
  /** Unknown tags are ignored. Omission declares no additional state support. */
  readonly capabilities?: readonly string[];
  /**
   * Who is connecting - see {@link ClientHandshakeIdentity}. The `/stream`
   * socket authenticates independently of `/rpc`, so it gates independently
   * too and carries its own copy of the same process-constant identity.
   */
  readonly clientIdentity?: ClientHandshakeIdentity;
  /**
   * Whether this session may spend a CLOUD CAPABILITY on the account behind
   * `token` - the client's own admission/authorization split asserted to the
   * host, so host-side background work inherits it.
   *
   * Omission grants legacy access. Send the verdict on open so a demoted client
   * gets no default access before the first resolver runs. Older hosts strip
   * this optional field. Gate later `cloudVerdictUpdate` frames on the
   * advertised capability so older hosts never see an unknown frame.
   */
  readonly cloudAuthorized?: boolean;
};

/**
 * Pushes a renewed token onto an already-open stream connection so the host
 * updates the connection's credential lease in place - without a reconnect.
 * Sent only after a proactive/reactive token refresh and only when the host
 * advertised `credentialUpdate` support in its `openAck`. The host verifies the
 * token as it verifies the open frame's and rotates only on a same-person match.
 */
export type ClientStreamCredentialUpdateFrame = {
  readonly kind: "credentialUpdate";
  /** The host-only token the client holds for this host. */
  readonly token: string;
};

/**
 * Hands the host a freshly minted device credential of its own. Sent at most
 * once per acquisition, only after the host advertised
 * `hostCredentialProvision` AND reported a `hostCredentialState` other than
 * `active`. The client mints it against authn-v3 with its own step-up-fresh
 * bearer; the host verifies the access JWS (own `hostId`, connection's verified
 * user) and treats `refreshToken` as OPAQUE - only authn-v3 can decrypt it, so
 * the host's first scheduled rotation is its real validation.
 *
 * Fire-and-forget by design: there is no host->client ack in v1. Whether the
 * handoff stuck is reported by the NEXT connection's `openAck.hostCredentialState`.
 */
export type ClientStreamHostCredentialProvisionFrame = {
  readonly kind: "hostCredentialProvision";
  readonly token: string;
  readonly refreshToken: string;
  /**
   * The credential's own refresh family, and when the server recorded it
   * (ISO-8601, millisecond resolution).
   *
   * Adopt the greater `(provisionedAt, familyId)` tuple to match the server's
   * supersede order, including ties. The access JWS lacks the family id.
   * Its second-resolution `iat` can reverse record order when signing stalls,
   * leaving the host with a retired credential.
   */
  readonly familyId: string;
  readonly provisionedAt: string;
};

/**
 * Pushes a changed cloud verdict onto an already-open stream connection so the
 * host updates every request context bound to it IN PLACE - no reconnect, and
 * no bearer rotation.
 *
 * Sent only after the host advertised {@link STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE}.
 * Verdict-aware clients declare `cloudAuthorized` on open. Honour an update
 * even without that declaration. Ignoring a demotion could allow continued
 * spending. Send the absolute verdict so the next update corrects a lost
 * or reordered frame.
 */
export type ClientStreamCloudVerdictUpdateFrame = {
  readonly kind: "cloudVerdictUpdate";
  readonly cloudAuthorized: boolean;
};

/**
 * Second client frame - sent after `openAck` passes the mirror compatibility
 * check. Declares the streaming method that binds this connection.
 */
export type ClientStreamSubscribeFrame = {
  readonly kind: "subscribe";
  readonly method: string;
  readonly schemaVersion: SchemaVersion;
  readonly params: unknown;
};

/**
 * Fatal error emitted by the client (typically when its mirror compat
 * check against the host manifest fails). Identical in shape to the unary
 * `ClientFatalErrorFrame`, intentionally - the wire-level close envelope
 * is shared across `/rpc` and `/stream`.
 */
export type ClientStreamFatalErrorFrame = {
  readonly kind: "fatalError";
  readonly details: FatalErrorDetails;
};

/** Host ack of the open + manifest, plus the control-frame capabilities it accepts. */
export type HostStreamOpenAckFrame = {
  readonly kind: "openAck";
  readonly manifest: ConnectionManifest;
  readonly hostInstanceId?: string;
  /**
   * Optional, additive control-frame capabilities (e.g.
   * `credentialUpdate`). A client only uses a capability it finds here; an
   * older host omits the field entirely and the schema defaults it to `[]`,
   * so a newer client safely reads "none supported".
   */
  readonly capabilities: readonly string[];
  /**
   * What the host reports about its own device credential, or `null` when it
   * did not report at all (every host predating the delegated-credential work).
   * A host at this protocol fills it for every `/stream` client, whatever the
   * client declares in `capabilities`.
   *
   * Only explicit `missing` or `needs-reauth` permits provisioning. Treating
   * null as missing could trigger an unsolicited OTP challenge.
   */
  readonly hostCredentialState: HostCredentialState | null;
  /** Only on the authenticated stream that can answer hostRegistrationProof.v1. */
  readonly hostCredentialChannelBinding?: string;
  /** A pending team recovery keeps the legacy team-unavailable state and suppresses provisioning. */
  readonly recovery?: z.infer<typeof teamRecoveryPendingSchema>;
};

/** Fatal error from the host (auth or compat rejection). */
export type HostStreamFatalErrorFrame = {
  readonly kind: "fatalError";
  readonly details: FatalErrorDetails;
};

export const clientStreamOpenFrameSchema = z.object({
  kind: z.literal("open"),
  token: z.string(),
  manifest: connectionManifestSchema,
  capabilities: z.array(z.string()).optional(),
  // Additive/optional in both directions - same rule as the unary open frame.
  clientIdentity: clientHandshakeIdentitySchema.optional(),
  // Legacy peers omit this field. createRequestContext defaults to authorized.
  // A later cloudVerdictUpdate can change that verdict even after omission.
  cloudAuthorized: z.boolean().optional(),
});

export const clientStreamCloudVerdictUpdateFrameSchema = z.object({
  kind: z.literal("cloudVerdictUpdate"),
  cloudAuthorized: z.boolean(),
});

export const clientStreamSubscribeFrameSchema = z.object({
  kind: z.literal("subscribe"),
  method: z.string().min(1),
  schemaVersion: schemaVersionSchema,
  params: z.unknown(),
});

export const clientStreamCredentialUpdateFrameSchema = z.object({
  kind: z.literal("credentialUpdate"),
  token: z.string().min(1),
});

export const hostCredentialChannelBindingSchema = lazySchema(() =>
  z.uuidv4().optional(),
);

// The host supplies the channel binding and both keys. Only the cloud's V2
// challenge crosses from the client, with no choice of proof purpose.
export const clientStreamHostCredentialChallengeFrameSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("hostCredentialChallenge"),
    challengeId: z.base64url().min(1).max(256),
    nonce: z.base64().length(44),
    serverPublicKey: z.base64().length(44),
    kemCiphertext: z.base64().length(1496),
  }),
);
export const hostStreamHostCredentialProofFrameSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("hostCredentialProof"),
    challengeId: z.base64url().min(1).max(256),
    proofOfPossession: z.base64().length(44),
  }),
);
export type ClientStreamHostCredentialChallengeFrame = z.infer<
  typeof clientStreamHostCredentialChallengeFrameSchema
>;
export type HostStreamHostCredentialProofFrame = z.infer<
  typeof hostStreamHostCredentialProofFrameSchema
>;

export const clientStreamHostCredentialProvisionFrameSchema = z.object({
  kind: z.literal("hostCredentialProvision"),
  token: z.string().min(1),
  refreshToken: z.string().min(1),
  familyId: z.string().min(1),
  // Share the HTTP mint schema. Ordering requires exact millisecond precision
  // or the host could adopt a retired credential.
  provisionedAt: isoMillisecondTimestampSchema,
});

export const clientStreamFatalErrorFrameSchema = z.object({
  kind: z.literal("fatalError"),
  details: fatalErrorDetailsSchema,
});

export const hostStreamOpenAckFrameSchema = z
  .object({
    kind: z.literal("openAck"),
    manifest: connectionManifestSchema,
    hostInstanceId: hostInstanceIdWireFieldSchema,
    // Absent capabilities mean none. Missing state must never prompt provisioning.
    capabilities: z.array(z.string()).default([]),
    hostCredentialState: hostCredentialStateSchema.nullable().default(null),
    hostCredentialChannelBinding: hostCredentialChannelBindingSchema,
    recovery: lazySchema(() => teamRecoveryPendingSchema.optional()),
  })
  .refine(
    (ack) =>
      ack.recovery === undefined ||
      ack.hostCredentialState === "team-unavailable",
  );

export const hostStreamFatalErrorFrameSchema = z.object({
  kind: z.literal("fatalError"),
  details: fatalErrorDetailsSchema,
});

/**
 * Text-envelope shape used for every post-`openAck` frame authored by a
 * streaming contract (both directions). The stream client only needs two
 * things from the envelope before pairing it with the (optional) binary
 * follower: a discriminant `kind` and whether a binary payload is
 * expected. Typed wrappers (`EpicStreamClient`, `NotificationsStreamClient`)
 * re-parse the envelope against their contract's full discriminated-union
 * schema to reach typed callbacks.
 */
export const streamMethodFrameEnvelopeSchema = z
  .object({
    kind: z.string().min(1),
    hasBinaryPayload: z.boolean(),
  })
  .passthrough();
export type StreamMethodFrameEnvelope = z.infer<
  typeof streamMethodFrameEnvelopeSchema
>;
