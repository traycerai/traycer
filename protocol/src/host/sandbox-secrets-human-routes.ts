/**
 * Strict client parse for authn secrets human routes; mirrors packages/common.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  SANDBOX_ROUTE_PROTOCOLS,
  SANDBOX_SECRET_KINDS,
  SANDBOX_SECRET_NAME_PATTERN,
} from "@traycer/protocol/host/secret-intake-catalogue";

const uuidSchema = lazySchema(() => z.string().uuid());
const epochMsSchema = lazySchema(() => z.number().int().nonnegative());
const sandboxSecretNameSchema = lazySchema(() =>
  z
    .string()
    .regex(SANDBOX_SECRET_NAME_PATTERN, "an env name is [A-Z][A-Z0-9_]*"),
);
const envNameSchema = sandboxSecretNameSchema;
const sandboxHostnameSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(253)
    .regex(/^[A-Za-z0-9._-]+$/, "a hostname is letters, digits, dots, dashes"),
);
const hostnameSchema = sandboxHostnameSchema;
const portSchema = lazySchema(() => z.number().int().min(1).max(65_535));
const environmentIdSchema = lazySchema(() => z.string().min(1).max(128));

export const SECRET_REMOVAL_OUTCOMES = [
  "revoked",
  "cleanup_requested",
  "destroyed",
] as const;
export const SECRET_BROKER_CLEANUP_TARGETS = [
  "broker_current",
  "broker_old",
  "broker_held",
] as const;

export const sandboxSecretVariableSchema = lazySchema(() =>
  z.strictObject({
    name: envNameSchema,
    dialect: z.string().min(1).max(64),
  }),
);

function isCanonicalDestinationPattern(pattern: string): boolean {
  const host = pattern.startsWith("*.") ? pattern.slice(2) : pattern;
  return host.length > 0 && host === host.toLowerCase() && host.includes(".");
}

export const sandboxSecretHolderSchema = lazySchema(() =>
  z.strictObject({
    hostId: uuidSchema,
    /** The host's display name; null when it has none yet. */
    name: z.string().max(256).nullable(),
  }),
);

/** One row of `GET /api/v3/environments/:environmentId/secrets` (and the create's answer). */
export const sandboxSecretRowSchema = lazySchema(() =>
  z.strictObject({
    id: uuidSchema,
    name: envNameSchema,
    kind: z.enum(SANDBOX_SECRET_KINDS),
    protocol: z.enum(SANDBOX_ROUTE_PROTOCOLS),
    hosts: z.array(z.string()),
    port: portSchema.nullable(),
    connector: z
      .strictObject({ id: uuidSchema, name: z.string().max(128) })
      .nullable(),
    identity: z.string().nullable(),
    database: z.string().nullable(),
    variables: z.array(sandboxSecretVariableSchema),
    sandboxesByDefault: z.boolean(),
    plaintextConsent: z.boolean(),
    /** The live version; an editor sends it back as `expectedVersionId`. */
    currentVersionId: uuidSchema,
    heldBy: z.array(sandboxSecretHolderSchema),
    /**
     * Who allowed it on every sandbox from an agent's request:
     * the deciding admin's display name and the requesting sandbox's name,
     * read from the latest default grant. Null when that grant answered no
     * request (created on, switched on, re-granted) or sandboxes do not get
     * it by default.
     */
    defaultGrantedBy: z
      .strictObject({
        displayName: z.string(),
        hostName: z.string().nullable(),
      })
      .nullable(),
    createdAt: epochMsSchema,
    updatedAt: epochMsSchema,
  }),
);
export type SandboxSecretRow = z.infer<typeof sandboxSecretRowSchema>;

/**
 * A secret's Remove (environments design, desktop Settings › Secrets): the
 * outcome reached, `revoked` at confirmation, `cleanup_requested` once every
 * target is asked, `destroyed` once each confirmed, with each target's
 * state. A target is a host that held the value, or the broker's current,
 * old or held ciphertext. Never a value.
 */
export const sandboxSecretRemovalSchema = lazySchema(() =>
  z.strictObject({
    outcome: z.enum(SECRET_REMOVAL_OUTCOMES),
    revokedAt: epochMsSchema,
    destroyedAt: epochMsSchema.nullable(),
    targets: z.array(
      z.strictObject({
        target: z.enum(["host", ...SECRET_BROKER_CLEANUP_TARGETS]),
        hostId: z.string().nullable(),
        hostName: z.string().nullable(),
        state: z.enum(["requested", "confirmed"]),
        at: epochMsSchema,
        /**
         * A host target still `requested`: when its report last said it could
         * not delete its copy, else null. Only on a list asked
         * `include=cleanup_failure`.
         */
        failedAt: epochMsSchema.nullable().optional(),
      }),
    ),
  }),
);
export type SandboxSecretRemoval = z.infer<typeof sandboxSecretRemovalSchema>;

/** A removed secret beside the live ones: metadata only, no version. */
export const sandboxRemovedSecretRowSchema = lazySchema(() =>
  z.strictObject({
    id: z.string(),
    name: z.string(),
    removal: sandboxSecretRemovalSchema,
  }),
);
export type SandboxRemovedSecretRow = z.infer<
  typeof sandboxRemovedSecretRowSchema
>;

export const SANDBOX_GRANT_REQUEST_STATUSES = [
  "pending",
  "approved",
  "approved_default",
  "declined",
  "expired",
] as const;

/** `POST /api/v3/environments/:environmentId/secrets/requests/:id/decide`. */
export const sandboxGrantDecisionRequestSchema = lazySchema(() =>
  z.strictObject({
    decision: z.enum(["approve", "approve_default", "decline"]),
  }),
);
/**
 * `200 { status, decidedBy }`; the same decision again is 200 with the same
 * status. `409 { status, decidedBy }` when decided otherwise or expired;
 * `409 { status: "pending", code: "secret_required", decidedBy: null }` when
 * the request names only a destination and no secret exists yet.
 * `decidedBy` is the deciding admin's display name, the ORIGINAL decider on a
 * 409 or a replay; null while pending, on an expiry, and on a row decided
 * before it was kept.
 */
export const sandboxGrantDecisionResponseSchema = lazySchema(() =>
  z.strictObject({
    status: z.enum(SANDBOX_GRANT_REQUEST_STATUSES),
    code: z.literal("secret_required").optional(),
    decidedBy: z.string().nullable(),
  }),
);
export type SandboxGrantDecisionRequest = z.infer<
  typeof sandboxGrantDecisionRequestSchema
>;
export type SandboxGrantDecisionResponse = z.infer<
  typeof sandboxGrantDecisionResponseSchema
>;

/**
 * `POST /api/v3/hosts/:hostId/secret-requests` (the sandbox itself, for an
 * agent's `traycer_secret_request`): a secret by name, a destination, or
 * both, and the agent's reason. Answers `200 { request }`: a new pending
 * request, or the same host's pending request for the same secret and
 * destination. The host tool files the `secret.grant.requested`
 * notification from that answer. Refusals: `404 secret_not_found` (no live
 * secret of that name), `409 already_granted`, `429 too_many_requests`
 * (more than 20 pending on the host).
 */
export const sandboxSecretRequestCreateSchema = lazySchema(() =>
  z
    .strictObject({
      agentId: z.string().min(1).max(128),
      secretName: envNameSchema.nullable(),
      destinationHost: hostnameSchema.nullable(),
      reason: z.string().trim().min(1).max(1_000),
    })
    .refine(
      (request) =>
        request.secretName !== null || request.destinationHost !== null,
      "name a secret, a destination, or both",
    ),
);
export type SandboxSecretRequestCreate = z.infer<
  typeof sandboxSecretRequestCreateSchema
>;

/**
 * A request as its sandbox sees it. `GET /api/v3/hosts/:hostId/
 * secret-requests/:id?wait=<0-25 s>` answers `200 { request }` as soon as
 * it is decided or expires, or after `wait` seconds still `pending`.
 */
export const sandboxSecretRequestStateSchema = lazySchema(() =>
  z.strictObject({
    id: uuidSchema,
    status: z.enum(SANDBOX_GRANT_REQUEST_STATUSES),
    secretName: z.string().nullable(),
    destinationHost: z.string().nullable(),
    /** The secret's protocol, when the request names one. */
    protocol: z.string().nullable(),
    reason: z.string(),
    createdAt: epochMsSchema,
    expiresAt: epochMsSchema,
  }),
);
export type SandboxSecretRequestState = z.infer<
  typeof sandboxSecretRequestStateSchema
>;
export const sandboxSecretRequestResponseSchema = lazySchema(() =>
  z.strictObject({ request: sandboxSecretRequestStateSchema }),
);

/** `GET /api/v3/environments/:environmentId/secrets/requests`: the user's pending requests, newest first. */
export const sandboxGrantRequestRowSchema = lazySchema(() =>
  z.strictObject({
    id: uuidSchema,
    hostId: uuidSchema,
    hostName: z.string().nullable(),
    secretName: z.string().nullable(),
    destinationHost: z.string().nullable(),
    reason: z.string(),
    createdAt: epochMsSchema,
    expiresAt: epochMsSchema,
  }),
);
export const sandboxGrantRequestsResponseSchema = lazySchema(() =>
  z.strictObject({ requests: z.array(sandboxGrantRequestRowSchema) }),
);
export type SandboxGrantRequestRow = z.infer<
  typeof sandboxGrantRequestRowSchema
>;
export type SandboxGrantRequestsResponse = z.infer<
  typeof sandboxGrantRequestsResponseSchema
>;

/** `GET /api/v3/environments/:environmentId/secrets/hosts/:hostId/grants`: the sandbox card's summary. */

export const SANDBOX_ENVIRONMENT_SECRETS_V1_CAPABILITY =
  "environment_secrets_v1" as const;

export const SANDBOX_SECRET_ACCESS_MODES = [
  "fixed",
  "deferred",
  "scoped",
  "environment",
] as const;
export type SandboxSecretAccessMode =
  (typeof SANDBOX_SECRET_ACCESS_MODES)[number];

/** Consumer-visible lifecycle status for deferred and scoped secrets. */
export const SANDBOX_SECRET_ACCESS_STATUSES = [
  "saved_only",
  "applying",
  "active",
  "removing",
  "failed",
] as const;
export type SandboxSecretAccessStatus =
  (typeof SANDBOX_SECRET_ACCESS_STATUSES)[number];
export const SANDBOX_SECRET_SCOPED_STATUSES = SANDBOX_SECRET_ACCESS_STATUSES;
export type SandboxSecretScopedStatus = SandboxSecretAccessStatus;

/**
 * A canonical stored/returned destination pattern: lowercase DNS hostname
 * without trailing dot, optionally prefixed with `*.` (no bare `*`, interior
 * wildcards, ports, URLs or IP/numeric literals).
 */
export const sandboxDestinationPatternSchema = lazySchema(() =>
  z
    .string()
    .min(3)
    .max(255)
    .refine(
      isCanonicalDestinationPattern,
      "a destination pattern is a canonical DNS name optionally prefixed with *.",
    ),
);
export type SandboxDestinationPattern = z.infer<
  typeof sandboxDestinationPatternSchema
>;

/**
 * Raw pattern entry on `PUT .../secrets/:id/access`: bounded string so the
 * service layer normalizes case/trailing dot and returns typed `422` refusals
 * (`pattern_invalid`, `pattern_public_suffix`, `pattern_duplicate`).
 */
export const sandboxDestinationPatternInputSchema = lazySchema(() =>
  z.string().min(1).max(255),
);

/** `GET /api/v3/environments/:environmentId/secrets/capabilities` schema version. */
export const SANDBOX_SECRETS_CAPABILITIES_VERSION = 2 as const;
export const SANDBOX_SECRETS_CAPABILITIES_VERSION_LEGACY = 1 as const;

/** A pre-authorized environment binding rule advertised in capabilities. */
export const sandboxSecretEnvironmentRuleSchema = lazySchema(() =>
  z.strictObject({
    templateId: z.string().min(1).max(128),
    revision: z.number().int().nonnegative(),
    name: envNameSchema,
    hostId: uuidSchema,
    hostName: z.string().max(256).nullable(),
    patterns: z.array(sandboxDestinationPatternSchema).min(1).max(16),
  }),
);
export type SandboxSecretEnvironmentRule = z.infer<
  typeof sandboxSecretEnvironmentRuleSchema
>;

const SANDBOX_EGRESS_CAPABILITY_MODES = ["warn", "enforce"] as const;

export const sandboxSecretsCapabilitiesNetworkPolicySchema = lazySchema(() =>
  z.strictObject({
    mode: z.enum(SANDBOX_EGRESS_CAPABILITY_MODES),
    allow: z.array(z.string().max(255)),
  }),
);
export type SandboxSecretsCapabilitiesNetworkPolicy = z.infer<
  typeof sandboxSecretsCapabilitiesNetworkPolicySchema
>;

export const sandboxSecretsCapabilitiesResponseV2Schema = lazySchema(() =>
  z.strictObject({
    version: z.literal(SANDBOX_SECRETS_CAPABILITIES_VERSION),
    canWrite: z.boolean(),
    values: z.boolean(),
    scopedAccess: z.boolean(),
    domainPatterns: z.boolean(),
    requestResolve: z.boolean(),
    githubConfigured: z.boolean(),
    environmentSecrets: z.boolean(),
    networkPolicy: sandboxSecretsCapabilitiesNetworkPolicySchema.nullable(),
    rules: z.array(sandboxSecretEnvironmentRuleSchema),
  }),
);
export type SandboxSecretsCapabilitiesResponseV2 = z.infer<
  typeof sandboxSecretsCapabilitiesResponseV2Schema
>;

export const sandboxSecretsCapabilitiesResponseLegacySchema = lazySchema(() =>
  z.strictObject({
    version: z.literal(SANDBOX_SECRETS_CAPABILITIES_VERSION_LEGACY),
    canWrite: z.boolean(),
    values: z.boolean(),
    scopedAccess: z.boolean(),
    domainPatterns: z.boolean(),
    requestResolve: z.boolean(),
    githubConfigured: z.boolean(),
    rules: z.array(sandboxSecretEnvironmentRuleSchema),
  }),
);
export type SandboxSecretsCapabilitiesResponseLegacy = z.infer<
  typeof sandboxSecretsCapabilitiesResponseLegacySchema
>;

export const sandboxSecretsCapabilitiesResponseSchema = lazySchema(() =>
  z.union([
    sandboxSecretsCapabilitiesResponseV2Schema,
    sandboxSecretsCapabilitiesResponseLegacySchema,
  ]),
);
export type SandboxSecretsCapabilitiesResponse = z.infer<
  typeof sandboxSecretsCapabilitiesResponseSchema
>;

/**
 * Opt-in row returned by `GET /api/v3/environments/:environmentId/secrets?include=scoped_metadata`.
 * Bare `GET .../secrets` omits the four scoped fields so strict legacy readers stay intact.
 */
export const sandboxSecretScopedRowSchema = lazySchema(() =>
  sandboxSecretRowSchema.extend({
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
    destinationPatterns: z.array(sandboxDestinationPatternSchema),
    accessRevision: z.number().int().nonnegative(),
    scopedStatus: z.enum(SANDBOX_SECRET_ACCESS_STATUSES).nullable(),
  }),
);
export type SandboxSecretScopedRow = z.infer<
  typeof sandboxSecretScopedRowSchema
>;

export const sandboxSecretsScopedListResponseSchema = lazySchema(() =>
  z.strictObject({
    secrets: z.array(sandboxSecretScopedRowSchema),
    removed: z.array(sandboxRemovedSecretRowSchema),
  }),
);
export type SandboxSecretsScopedListResponse = z.infer<
  typeof sandboxSecretsScopedListResponseSchema
>;

/** Legacy deferred save (`accessMode` omitted): saved-only two-field storage. */
export const sandboxSecretValueCreateDeferredRequestSchema = lazySchema(() =>
  z
    .strictObject({
      name: envNameSchema,
      value: z.string().min(1).max(65_536),
      operationId: uuidSchema,
      templateId: z.string().min(1).max(128).nullable().optional(),
      templateRevision: z.number().int().nonnegative().nullable().optional(),
    })
    .refine(
      (body) =>
        (body.templateId ?? null) === null
          ? (body.templateRevision ?? null) === null
          : typeof body.templateRevision === "number",
      "a templateId carries its expected templateRevision",
    ),
);

export const sandboxSecretValueCreateEnvironmentRequestSchema = lazySchema(() =>
  z.strictObject({
    accessMode: z.literal("environment"),
    name: envNameSchema,
    value: z.string().min(1).max(65_536),
    operationId: uuidSchema,
    patterns: z.array(sandboxDestinationPatternInputSchema).max(16),
  }),
);

export const sandboxSecretValueCreateRequestSchema = lazySchema(() =>
  z.union([
    sandboxSecretValueCreateEnvironmentRequestSchema,
    sandboxSecretValueCreateDeferredRequestSchema,
  ]),
);
export type SandboxSecretValueCreateDeferredRequest = z.infer<
  typeof sandboxSecretValueCreateDeferredRequestSchema
>;
export type SandboxSecretValueCreateEnvironmentRequest = z.infer<
  typeof sandboxSecretValueCreateEnvironmentRequestSchema
>;
export type SandboxSecretValueCreateRequest = z.infer<
  typeof sandboxSecretValueCreateRequestSchema
>;

/** `201` (or `200` on same-operation replay) from `POST .../secrets/values`; never carries a value. */
export const sandboxSecretValueCreateResponseSchema = lazySchema(() =>
  z.strictObject({
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    accessMode: z.enum(["deferred", "scoped", "environment"]),
    accessRevision: z.number().int().nonnegative(),
    status: z.enum(SANDBOX_SECRET_ACCESS_STATUSES),
    hostId: uuidSchema.nullable(),
    hostName: z.string().max(256).nullable(),
    patterns: z.array(sandboxDestinationPatternSchema),
    replayed: z.boolean(),
  }),
);
export type SandboxSecretValueCreateResponse = z.infer<
  typeof sandboxSecretValueCreateResponseSchema
>;

/**
 * `409 secret_name_taken` from `POST .../secrets/values`: identifies the
 * existing live secret and its `versionId` so the caller can offer deliberate
 * version-checked replacement (`PATCH .../secrets/:id`) rather than overwriting.
 */
export const sandboxSecretNameTakenConflictSchema = lazySchema(() =>
  z.strictObject({
    code: z.literal("secret_name_taken"),
    message: z.string(),
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    kind: z.enum(SANDBOX_SECRET_KINDS),
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
    accessRevision: z.number().int().nonnegative(),
    heldBy: z.array(sandboxSecretHolderSchema),
    patterns: z.array(sandboxDestinationPatternSchema),
    hosts: z.array(z.string()),
  }),
);
export type SandboxSecretNameTakenConflict = z.infer<
  typeof sandboxSecretNameTakenConflictSchema
>;

/** `GET /api/v3/environments/:environmentId/secrets/:id/access` response. */
export const sandboxSecretAccessResponseSchema = lazySchema(() =>
  z.strictObject({
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
    accessRevision: z.number().int().nonnegative(),
    editable: z.boolean(),
    status: z.enum(SANDBOX_SECRET_ACCESS_STATUSES),
    hostId: uuidSchema.nullable(),
    hostName: z.string().max(256).nullable(),
    patterns: z.array(sandboxDestinationPatternSchema),
    hosts: z.array(z.string()),
    heldBy: z.array(sandboxSecretHolderSchema),
  }),
);
export type SandboxSecretAccessResponse = z.infer<
  typeof sandboxSecretAccessResponseSchema
>;

/** Scoped single-sandbox binding write (legacy `scoped` access). */
export const sandboxSecretAccessPutScopedRequestSchema = lazySchema(() =>
  z
    .strictObject({
      operationId: uuidSchema,
      versionId: uuidSchema,
      accessRevision: z.number().int().nonnegative(),
      hostId: uuidSchema.nullable(),
      patterns: z.array(sandboxDestinationPatternInputSchema).max(16),
    })
    .refine(
      (body) => body.patterns.length === 0 || body.hostId !== null,
      "a non-empty pattern list requires hostId",
    ),
);

/** Environment destination policy update: `hostId` must be null; `patterns: []` clears limits. */
export const sandboxSecretAccessPutEnvironmentRequestSchema = lazySchema(() =>
  z.strictObject({
    accessMode: z.literal("environment"),
    operationId: uuidSchema,
    versionId: uuidSchema,
    accessRevision: z.number().int().nonnegative(),
    hostId: z.null(),
    patterns: z.array(sandboxDestinationPatternInputSchema).max(16),
  }),
);

/**
 * `PUT /api/v3/environments/:environmentId/secrets/:id/access` request.
 */
export const sandboxSecretAccessPutRequestSchema = lazySchema(() =>
  z.union([
    sandboxSecretAccessPutEnvironmentRequestSchema,
    sandboxSecretAccessPutScopedRequestSchema,
  ]),
);
export type SandboxSecretAccessPutScopedRequest = z.infer<
  typeof sandboxSecretAccessPutScopedRequestSchema
>;
export type SandboxSecretAccessPutEnvironmentRequest = z.infer<
  typeof sandboxSecretAccessPutEnvironmentRequestSchema
>;
export type SandboxSecretAccessPutRequest = z.infer<
  typeof sandboxSecretAccessPutRequestSchema
>;

export const sandboxSecretAccessPutResponseSchema = lazySchema(() =>
  z.strictObject({
    access: sandboxSecretAccessResponseSchema,
    replayed: z.boolean(),
  }),
);
export type SandboxSecretAccessPutResponse = z.infer<
  typeof sandboxSecretAccessPutResponseSchema
>;

export const SANDBOX_SECRET_ACCESS_CONFLICT_CODES = [
  "secret_access_stale",
  "secret_version_stale",
  "secret_access_conflict",
  "access_mode_fixed",
] as const;
export type SandboxSecretAccessConflictCode =
  (typeof SANDBOX_SECRET_ACCESS_CONFLICT_CODES)[number];

/** `409` from `PUT .../secrets/:id/access`, carrying fresh canonical state. */
export const sandboxSecretAccessConflictSchema = lazySchema(() =>
  z.strictObject({
    code: z.enum(SANDBOX_SECRET_ACCESS_CONFLICT_CODES),
    message: z.string(),
    access: sandboxSecretAccessResponseSchema,
  }),
);
export type SandboxSecretAccessConflict = z.infer<
  typeof sandboxSecretAccessConflictSchema
>;

// ---------------------------------------------------------------------------
// Negotiated v2 host request wire & decision-authorized human request routes
// ---------------------------------------------------------------------------

export const SANDBOX_SECRET_REQUEST_VERSION_HEADER =
  "x-traycer-secret-request-version" as const;
export const SANDBOX_SECRET_REQUEST_TASK_ID_HEADER =
  "x-traycer-task-id" as const;
export const SANDBOX_SECRET_REQUEST_CHAT_ID_HEADER =
  "x-traycer-chat-id" as const;

export function sandboxSecretRequestNegotiatedVersion(
  query: unknown,
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): 1 | 2 {
  const headerRaw = headers[SANDBOX_SECRET_REQUEST_VERSION_HEADER];
  const headerValue = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
  if (typeof headerValue === "string" && headerValue.trim() === "2") {
    return 2;
  }
  const parsedQuery = z
    .object({ version: z.union([z.literal("2"), z.literal(2)]).optional() })
    .safeParse(query);
  if (parsedQuery.success && parsedQuery.data.version !== undefined) {
    return 2;
  }
  return 1;
}

export const SANDBOX_GRANT_RESOLUTION_KINDS = [
  "granted",
  "default_granted",
  "already_covered",
  "declined",
  "expired",
] as const;
export type SandboxGrantResolutionKind =
  (typeof SANDBOX_GRANT_RESOLUTION_KINDS)[number];

export const sandboxSecretRequestV2ContextSchema = lazySchema(() =>
  z.strictObject({
    version: z.literal(2),
    environmentId: environmentIdSchema,
    environmentKind: z.enum(["personal", "team"]),
    teamId: uuidSchema.nullable(),
    teamName: z.string().max(256).nullable(),
    hostId: uuidSchema,
    sandboxName: z.string().max(256).nullable(),
    port: portSchema.nullable(),
    decidedBy: z.string().max(256).nullable(),
    decidedAt: epochMsSchema.nullable(),
    resolutionKind: z.enum(SANDBOX_GRANT_RESOLUTION_KINDS).nullable(),
    epicId: z.string().min(1).max(256).nullable(),
    chatId: z.string().min(1).max(256).nullable(),
  }),
);
export type SandboxSecretRequestV2Context = z.infer<
  typeof sandboxSecretRequestV2ContextSchema
>;

export const sandboxSecretRequestV2ResponseSchema = lazySchema(() =>
  z.strictObject({
    request: sandboxSecretRequestStateSchema,
    context: sandboxSecretRequestV2ContextSchema,
  }),
);
export type SandboxSecretRequestV2Response = z.infer<
  typeof sandboxSecretRequestV2ResponseSchema
>;

/**
 * `GET /api/v3/environments/secret-requests/:id?hostId=` (signed-in user
 * session): membership-scoped origin lookup for legacy notifications carrying
 * no `environmentId`, without falling back to Personal. Answers `404
 * request_not_found` for missing, foreign or mismatched rows.
 */
export const sandboxSecretRequestOriginLookupQuerySchema = lazySchema(() =>
  z.strictObject({
    hostId: uuidSchema.optional(),
  }),
);
export type SandboxSecretRequestOriginLookupQuery = z.infer<
  typeof sandboxSecretRequestOriginLookupQuerySchema
>;

export const sandboxSecretRequestOriginLookupResponseSchema = lazySchema(() =>
  z.strictObject({
    requestId: uuidSchema,
    environmentId: environmentIdSchema,
    environmentKind: z.enum(["personal", "team"]),
    teamId: uuidSchema.nullable(),
    teamName: z.string().max(256).nullable(),
    hostId: uuidSchema,
    hostName: z.string().max(256).nullable(),
    canDecide: z.boolean(),
  }),
);
export type SandboxSecretRequestOriginLookupResponse = z.infer<
  typeof sandboxSecretRequestOriginLookupResponseSchema
>;

/** Actions the server derives and permits on a pending request detail/projection. */
export const SANDBOX_REQUEST_DETAIL_ACTIONS = [
  "allow-linked",
  "choose",
  "bind-existing",
  "create-and-link",
  "review-managed",
  "acknowledge-coverage",
  "decline",
] as const;
export type SandboxRequestDetailAction =
  (typeof SANDBOX_REQUEST_DETAIL_ACTIONS)[number];

/** Authenticated origin metadata on a grant request; never carries an account id. */
export const sandboxRequestOriginSchema = lazySchema(() =>
  z.strictObject({
    agentId: z.string().min(1).max(128).nullable(),
    epicId: z.string().min(1).max(256).nullable(),
    chatId: z.string().min(1).max(256).nullable(),
    taskRef: z.string().min(1).max(256).nullable(),
    requesterDisplayName: z.string().max(256).nullable(),
  }),
);
export type SandboxRequestOrigin = z.infer<typeof sandboxRequestOriginSchema>;

/**
 * Opt-in query check for `GET /api/v3/environments/:environmentId/secrets/requests`:
 * `?projection=decision` (or `?version=2`) selects the decision-authorized
 * projection; bare `GET .../requests` keeps the v1 shape intact.
 */

function assertRedactedGrantRequestActions(
  row: {
    readonly redacted: boolean;
    readonly reason: string | null;
    readonly permittedActions: readonly string[];
  },
  ctx: z.RefinementCtx,
): void {
  if (!row.redacted) return;
  if (row.reason !== null) {
    ctx.addIssue({
      code: "custom",
      message: "redacted responses omit reason",
      path: ["reason"],
    });
  }
  if (row.permittedActions.length > 0) {
    ctx.addIssue({
      code: "custom",
      message: "redacted responses omit permittedActions",
      path: ["permittedActions"],
    });
  }
}

function assertRedactedPendingSecretFields(
  row: {
    readonly redacted: boolean;
    readonly secretId: string | null;
    readonly secretName: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (!row.redacted) return;
  if (row.secretId !== null) {
    ctx.addIssue({
      code: "custom",
      message: "redacted rows omit secretId",
      path: ["secretId"],
    });
  }
  if (row.secretName !== null) {
    ctx.addIssue({
      code: "custom",
      message: "redacted rows omit secretName",
      path: ["secretName"],
    });
  }
}

function assertTerminalGrantRequestActions(
  status: (typeof SANDBOX_GRANT_REQUEST_STATUSES)[number],
  permittedActions: readonly string[],
  ctx: z.RefinementCtx,
): void {
  if (status === "pending") return;
  if (permittedActions.length > 0) {
    ctx.addIssue({
      code: "custom",
      message: "terminal requests omit permittedActions",
      path: ["permittedActions"],
    });
  }
}

export function sandboxGrantRequestsIsDecisionProjection(
  query: unknown,
): boolean {
  const parsed = z
    .object({
      projection: z.string().max(64).optional(),
      version: z.union([z.string().max(16), z.number()]).optional(),
    })
    .safeParse(query);
  if (!parsed.success) return false;
  return (
    parsed.data.projection === "decision" ||
    parsed.data.version === "2" ||
    parsed.data.version === 2
  );
}

export const sandboxPendingRequestProjectionRowSchema = lazySchema(() =>
  z
    .strictObject({
      requestId: uuidSchema,
      environmentId: environmentIdSchema,
      environmentKind: z.enum(["personal", "team"]),
      teamName: z.string().max(256).nullable(),
      hostId: uuidSchema,
      hostName: z.string().max(256).nullable(),
      destinationHost: z.string().nullable(),
      port: portSchema.nullable(),
      protocol: z.string().nullable(),
      secretId: uuidSchema.nullable(),
      secretName: z.string().nullable(),
      requestedSecretName: envNameSchema.nullable().optional(),
      reason: z.string().max(1_000).nullable(),
      redacted: z.boolean(),
      origin: sandboxRequestOriginSchema,
      status: z.literal("pending"),
      permittedActions: z.array(z.enum(SANDBOX_REQUEST_DETAIL_ACTIONS)),
      revision: z.string().min(1).max(256),
      createdAt: epochMsSchema,
      expiresAt: epochMsSchema,
    })
    .superRefine((row, ctx) => {
      assertRedactedGrantRequestActions(row, ctx);
      assertRedactedPendingSecretFields(row, ctx);
    }),
);
export type SandboxPendingRequestProjectionRow = z.infer<
  typeof sandboxPendingRequestProjectionRowSchema
>;

export const sandboxPendingRequestsProjectionResponseSchema = lazySchema(() =>
  z.strictObject({
    version: z.literal(2),
    canDecide: z.boolean(),
    requests: z.array(sandboxPendingRequestProjectionRowSchema),
  }),
);
export type SandboxPendingRequestsProjectionResponse = z.infer<
  typeof sandboxPendingRequestsProjectionResponseSchema
>;

export const MANAGED_GITHUB_RETURN_SCHEME_PATTERN =
  /^traycer(-staging|-dev(-[a-z0-9][a-z0-9-]{0,63})?)?$/;

export const sandboxGrantRequestDetailQuerySchema = lazySchema(() =>
  z.strictObject({
    returnScheme: z
      .string()
      .regex(MANAGED_GITHUB_RETURN_SCHEME_PATTERN)
      .optional(),
  }),
);
export type SandboxGrantRequestDetailQuery = z.infer<
  typeof sandboxGrantRequestDetailQuerySchema
>;

export const MANAGED_GITHUB_BLOCKERS = [
  "app_unconfigured",
  "name_conflict",
  "not_linked",
  "needs_installing_admin",
  "no_installation",
  "no_repository_selection",
  "sandbox_not_granted",
  "repository_unreachable",
  "non_admin",
  "broker_unavailable",
] as const;
export type ManagedGithubBlocker = (typeof MANAGED_GITHUB_BLOCKERS)[number];

export const MANAGED_GITHUB_NEXT_OWNERS = [
  "none",
  "self",
  "team_admin",
  "deployment_operator",
] as const;
export type ManagedGithubNextOwner =
  (typeof MANAGED_GITHUB_NEXT_OWNERS)[number];

export const sandboxManagedGithubRepositoryVerificationSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("unknown"),
      repository: z.null(),
      permission: z.null(),
    }),
    z.strictObject({
      status: z.literal("verified"),
      repository: z.string().min(1).max(256),
      permission: z.enum(["read", "write"]),
    }),
    z.strictObject({
      status: z.literal("unreachable"),
      repository: z.string().min(1).max(256),
      permission: z.null(),
    }),
  ]),
);
export type SandboxManagedGithubRepositoryVerification = z.infer<
  typeof sandboxManagedGithubRepositoryVerificationSchema
>;

export const sandboxManagedGithubContinuationSchema = lazySchema(() =>
  z.strictObject({
    url: z.string().url(),
    expiresAt: epochMsSchema,
    environmentKind: z.enum(["personal", "team"]),
    scopeDisclosure: z.string().max(1_000),
  }),
);
export type SandboxManagedGithubContinuation = z.infer<
  typeof sandboxManagedGithubContinuationSchema
>;

export const sandboxManagedGithubCoverageSchema = lazySchema(() =>
  z.strictObject({
    environmentKind: z.enum(["personal", "team"]),
    configured: z.boolean(),
    covered: z.boolean(),
    canAcknowledgeCoverage: z.boolean(),
    canOpenSetup: z.boolean(),
    secretId: uuidSchema.nullable(),
    versionId: uuidSchema.nullable(),
    blocker: z.enum(MANAGED_GITHUB_BLOCKERS).nullable(),
    nextOwner: z.enum(MANAGED_GITHUB_NEXT_OWNERS),
    scopeDisclosure: z.string().max(1_000),
    repositoryVerification: sandboxManagedGithubRepositoryVerificationSchema,
    continuation: sandboxManagedGithubContinuationSchema.nullable(),
  }),
);
export type SandboxManagedGithubCoverage = z.infer<
  typeof sandboxManagedGithubCoverageSchema
>;

export const sandboxGrantRequestLinkedSecretSchema = lazySchema(() =>
  z.strictObject({
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    kind: z.enum(SANDBOX_SECRET_KINDS),
    protocol: z.enum(SANDBOX_ROUTE_PROTOCOLS),
    port: portSchema.nullable(),
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
    accessRevision: z.number().int().nonnegative(),
    hosts: z.array(z.string()),
    patterns: z.array(sandboxDestinationPatternSchema),
    sandboxesByDefault: z.boolean(),
    heldByCount: z.number().int().nonnegative(),
    alreadyGrantedToHost: z.boolean(),
    eligibleForNarrowGrant: z.boolean(),
  }),
);
export type SandboxGrantRequestLinkedSecret = z.infer<
  typeof sandboxGrantRequestLinkedSecretSchema
>;

export const SANDBOX_REQUEST_CANDIDATE_ELIGIBILITIES = [
  "compatible_fixed",
  "compatible_scoped",
  "deferred",
  "already_granted",
] as const;
export type SandboxRequestCandidateEligibility =
  (typeof SANDBOX_REQUEST_CANDIDATE_ELIGIBILITIES)[number];

export const sandboxGrantRequestCandidateSchema = lazySchema(() =>
  z.strictObject({
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    kind: z.enum(SANDBOX_SECRET_KINDS),
    protocol: z.enum(SANDBOX_ROUTE_PROTOCOLS),
    port: portSchema.nullable(),
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
    accessRevision: z.number().int().nonnegative(),
    eligibility: z.enum(SANDBOX_REQUEST_CANDIDATE_ELIGIBILITIES),
    hosts: z.array(z.string()),
    patterns: z.array(sandboxDestinationPatternSchema),
    heldBy: z.array(sandboxSecretHolderSchema),
    hasBroaderDestinations: z.boolean(),
  }),
);
export type SandboxGrantRequestCandidate = z.infer<
  typeof sandboxGrantRequestCandidateSchema
>;

/** `GET /api/v3/environments/:environmentId/secrets/requests/:id` response. */
export const sandboxGrantRequestDetailResponseSchema = lazySchema(() =>
  z
    .strictObject({
      requestId: uuidSchema,
      environmentId: environmentIdSchema,
      environmentKind: z.enum(["personal", "team"]),
      teamName: z.string().max(256).nullable(),
      hostId: uuidSchema,
      hostName: z.string().max(256).nullable(),
      destinationHost: z.string().nullable(),
      port: portSchema.nullable(),
      protocol: z.string().nullable(),
      canDecide: z.boolean(),
      redacted: z.boolean(),
      reason: z.string().max(1_000).nullable(),
      origin: sandboxRequestOriginSchema,
      linkedSecret: sandboxGrantRequestLinkedSecretSchema.nullable(),
      candidates: z.array(sandboxGrantRequestCandidateSchema).max(100),
      github: sandboxManagedGithubCoverageSchema.nullable(),
      status: z.enum(SANDBOX_GRANT_REQUEST_STATUSES),
      resolutionKind: z.enum(SANDBOX_GRANT_RESOLUTION_KINDS).nullable(),
      decidedBy: z.string().max(256).nullable(),
      decidedAt: epochMsSchema.nullable(),
      createdAt: epochMsSchema,
      expiresAt: epochMsSchema,
      permittedActions: z.array(z.enum(SANDBOX_REQUEST_DETAIL_ACTIONS)),
      revision: z.string().min(1).max(256),
      requestedSecretName: envNameSchema.nullable().optional(),
    })
    .superRefine((row, ctx) => {
      assertRedactedGrantRequestActions(row, ctx);
      assertTerminalGrantRequestActions(row.status, row.permittedActions, ctx);
      if (row.redacted) {
        if (row.linkedSecret !== null) {
          ctx.addIssue({
            code: "custom",
            message: "redacted responses omit linkedSecret",
            path: ["linkedSecret"],
          });
        }
        if (row.candidates.length > 0) {
          ctx.addIssue({
            code: "custom",
            message: "redacted responses omit candidates",
            path: ["candidates"],
          });
        }
      }
    }),
);
export type SandboxGrantRequestDetailResponse = z.infer<
  typeof sandboxGrantRequestDetailResponseSchema
>;

export const SANDBOX_GRANT_RESOLVE_ACTIONS = [
  "allow-linked",
  "link-existing",
  "bind-existing",
  "create-and-link",
  "acknowledge-coverage",
  "decline",
] as const;
export type SandboxGrantResolveAction =
  (typeof SANDBOX_GRANT_RESOLVE_ACTIONS)[number];

const resolveRevisionSchema = lazySchema(() => z.string().min(1).max(256));

/**
 * `POST /api/v3/environments/:environmentId/secrets/requests/:id/resolve`
 * (signed-in user session): revision-checked, idempotent request resolution
 * scoped to one sandbox (`hostId`) with no client destination override.
 */
export const sandboxGrantRequestResolveRequestSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("allow-linked"),
      revision: resolveRevisionSchema,
      operationId: uuidSchema,
      hostId: uuidSchema,
      secretId: uuidSchema,
      versionId: uuidSchema,
      accessRevision: z.number().int().nonnegative(),
    }),
    z.strictObject({
      action: z.literal("link-existing"),
      revision: resolveRevisionSchema,
      operationId: uuidSchema,
      hostId: uuidSchema,
      secretId: uuidSchema,
      versionId: uuidSchema,
      accessRevision: z.number().int().nonnegative(),
    }),
    z.strictObject({
      action: z.literal("bind-existing"),
      revision: resolveRevisionSchema,
      operationId: uuidSchema,
      hostId: uuidSchema,
      secretId: uuidSchema,
      versionId: uuidSchema,
      accessRevision: z.number().int().nonnegative(),
    }),
    z
      .strictObject({
        action: z.literal("create-and-link"),
        revision: resolveRevisionSchema,
        operationId: uuidSchema,
        hostId: uuidSchema,
        name: envNameSchema,
        value: z.string().min(1).max(65_536),
        accessMode: z.literal("environment").optional(),
        patterns: z
          .array(sandboxDestinationPatternInputSchema)
          .max(16)
          .optional(),
      })
      .superRefine((body, ctx) => {
        const hasMode = body.accessMode === "environment";
        const hasPatterns = body.patterns !== undefined;
        if (hasMode !== hasPatterns) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              "environment create-and-link carries accessMode and patterns together",
          });
        }
      }),
    z.strictObject({
      action: z.literal("acknowledge-coverage"),
      revision: resolveRevisionSchema,
      operationId: uuidSchema,
      hostId: uuidSchema.optional(),
      secretId: uuidSchema,
      versionId: uuidSchema,
    }),
    z.strictObject({
      action: z.literal("decline"),
      revision: resolveRevisionSchema,
      operationId: uuidSchema,
      hostId: uuidSchema.optional(),
    }),
  ]),
);
export type SandboxGrantRequestResolveRequest = z.infer<
  typeof sandboxGrantRequestResolveRequestSchema
>;

export const sandboxGrantRequestResolveResponseSchema = lazySchema(() =>
  z.strictObject({
    request: sandboxGrantRequestDetailResponseSchema,
    replayed: z.boolean(),
  }),
);
export type SandboxGrantRequestResolveResponse = z.infer<
  typeof sandboxGrantRequestResolveResponseSchema
>;

export const SANDBOX_GRANT_RESOLVE_CONFLICT_CODES = [
  "request_revision_stale",
  "request_already_decided",
  "request_expired",
  "secret_version_stale",
  "secret_access_stale",
  "secret_name_taken",
  "operation_conflict",
  "capability_disabled",
] as const;
export type SandboxGrantResolveConflictCode =
  (typeof SANDBOX_GRANT_RESOLVE_CONFLICT_CODES)[number];

/** `409` from `POST .../secrets/requests/:id/resolve`, returning safe canonical request state. */
export const sandboxGrantRequestResolveConflictSchema = lazySchema(() =>
  z.strictObject({
    code: z.enum(SANDBOX_GRANT_RESOLVE_CONFLICT_CODES),
    message: z.string(),
    request: sandboxGrantRequestDetailResponseSchema.nullable(),
    existingSecret: z
      .strictObject({
        secretId: uuidSchema,
        name: envNameSchema,
        versionId: uuidSchema,
        accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
        accessRevision: z.number().int().nonnegative(),
      })
      .nullable()
      .optional(),
  }),
);
export type SandboxGrantRequestResolveConflict = z.infer<
  typeof sandboxGrantRequestResolveConflictSchema
>;

/**
 * `POST /api/v3/environments/:environmentId/secrets/requests/github-continuation/consume`
 * (signed-in user session): consumes a single-use, expiring managed GitHub
 * setup continuation bound to the initiating user, environment, host and request.
 */
export const sandboxGithubContinuationConsumeRequestSchema = lazySchema(() =>
  z.strictObject({
    token: z.string().min(1).max(256),
  }),
);
export type SandboxGithubContinuationConsumeRequest = z.infer<
  typeof sandboxGithubContinuationConsumeRequestSchema
>;

export const sandboxGithubContinuationConsumeResponseSchema = lazySchema(() =>
  z.strictObject({
    continuation: z.strictObject({
      environmentId: environmentIdSchema,
      environmentKind: z.enum(["personal", "team"]),
      teamSlug: z.string().max(256).nullable(),
      hostId: uuidSchema,
      hostName: z.string().max(256).nullable(),
      requestId: uuidSchema,
      destinationHost: z.string().nullable(),
      returnScheme: z
        .string()
        .regex(MANAGED_GITHUB_RETURN_SCHEME_PATTERN)
        .nullable(),
      scopeDisclosure: z.string().max(1_000),
      expiresAt: epochMsSchema,
    }),
  }),
);
export type SandboxGithubContinuationConsumeResponse = z.infer<
  typeof sandboxGithubContinuationConsumeResponseSchema
>;
