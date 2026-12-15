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
const portSchema = lazySchema(() => z.number().int().min(1).max(65_535));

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
