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

const SECRET_REMOVAL_OUTCOMES = [
  "revoked",
  "cleanup_requested",
  "destroyed",
] as const;
const SECRET_BROKER_CLEANUP_TARGETS = [
  "broker_current",
  "broker_old",
  "broker_held",
] as const;

const sandboxSecretVariableSchema = lazySchema(() =>
  z.strictObject({
    name: envNameSchema,
    dialect: z.string().min(1).max(64),
  }),
);

function isCanonicalDestinationPattern(pattern: string): boolean {
  const host = pattern.startsWith("*.") ? pattern.slice(2) : pattern;
  return host.length > 0 && host === host.toLowerCase() && host.includes(".");
}

const sandboxSecretHolderSchema = lazySchema(() =>
  z.strictObject({
    hostId: uuidSchema,
    /** The host's display name; null when it has none yet. */
    name: z.string().max(256).nullable(),
  }),
);

const SANDBOX_SECRET_ACCESS_MODES = ["fixed", "environment"] as const;

const sandboxDestinationPatternSchema = lazySchema(() =>
  z
    .string()
    .min(3)
    .max(255)
    .refine(
      isCanonicalDestinationPattern,
      "a destination pattern is a canonical DNS name optionally prefixed with *.",
    ),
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
    /** These three are set only on a list asked `include=access`. */
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES).optional(),
    destinationPatterns: z.array(sandboxDestinationPatternSchema).optional(),
    accessRevision: z.number().int().nonnegative().optional(),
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
const sandboxSecretRemovalSchema = lazySchema(() =>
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

/** A removed secret beside the live ones: metadata only, no version. */
const sandboxRemovedSecretRowSchema = lazySchema(() =>
  z.strictObject({
    id: z.string(),
    name: z.string(),
    removal: sandboxSecretRemovalSchema,
  }),
);

/** `GET .../secrets?include=access`: live secrets with their access fields, and removed ones. */
export const sandboxSecretsListResponseSchema = lazySchema(() =>
  z.strictObject({
    secrets: z.array(sandboxSecretRowSchema),
    removed: z.array(sandboxRemovedSecretRowSchema),
  }),
);
export type SandboxSecretsListResponse = z.infer<
  typeof sandboxSecretsListResponseSchema
>;

/**
 * `GET .../secrets/capabilities`: whether this person may save environment
 * keys here, and the egress policy every environment key stays inside.
 */
export const sandboxSecretsCapabilitiesResponseSchema = lazySchema(() =>
  z.strictObject({
    environmentSecretsWrite: z.boolean(),
    networkPolicy: z
      .strictObject({
        mode: z.enum(["warn", "enforce"]),
        allow: z.array(z.string().max(255)),
      })
      .nullable(),
  }),
);
export type SandboxSecretsCapabilitiesResponse = z.infer<
  typeof sandboxSecretsCapabilitiesResponseSchema
>;

/**
 * `POST .../secrets/values`: an environment key. Patterns go as typed; the
 * server normalizes them and answers `422` with a typed pattern code.
 */
export const sandboxSecretValueCreateRequestSchema = lazySchema(() =>
  z.strictObject({
    name: envNameSchema,
    value: z.string().min(1).max(65_536),
    destinationPatterns: z.array(z.string().min(1).max(255)).max(16),
  }),
);
export type SandboxSecretValueCreateRequest = z.infer<
  typeof sandboxSecretValueCreateRequestSchema
>;

/**
 * The running sandboxes a save was pushed to, and how many of those failed.
 * A sleeping sandbox takes the change when it wakes and is not counted.
 */
export const sandboxSecretDeliverySchema = lazySchema(() =>
  z
    .strictObject({
      sandboxes: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    })
    .refine((delivery) => delivery.failed <= delivery.sandboxes),
);
export type SandboxSecretDelivery = z.infer<typeof sandboxSecretDeliverySchema>;

export const sandboxSecretValueCreateResponseSchema = lazySchema(() =>
  z.strictObject({
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    accessRevision: z.number().int().nonnegative(),
    destinationPatterns: z.array(sandboxDestinationPatternSchema),
    delivery: sandboxSecretDeliverySchema,
  }),
);
export type SandboxSecretValueCreateResponse = z.infer<
  typeof sandboxSecretValueCreateResponseSchema
>;

/** `409` from a create: the live secret holding the name, for a version-checked replace. */
export const sandboxSecretNameTakenConflictSchema = lazySchema(() =>
  z.strictObject({
    code: z.literal("secret_name_taken"),
    message: z.string(),
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
  }),
);
export type SandboxSecretNameTakenConflict = z.infer<
  typeof sandboxSecretNameTakenConflictSchema
>;

/** An environment key's current access, as a limits edit answers it. */
export const sandboxSecretAccessResponseSchema = lazySchema(() =>
  z.strictObject({
    secretId: uuidSchema,
    name: envNameSchema,
    versionId: uuidSchema,
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES),
    accessRevision: z.number().int().nonnegative(),
    editable: z.boolean(),
    destinationPatterns: z.array(sandboxDestinationPatternSchema),
  }),
);
export type SandboxSecretAccessResponse = z.infer<
  typeof sandboxSecretAccessResponseSchema
>;

/** `PUT .../secrets/:id/access`: an environment key's limits; `[]` is any domain. */
export const sandboxSecretAccessPutRequestSchema = lazySchema(() =>
  z.strictObject({
    versionId: uuidSchema,
    accessRevision: z.number().int().nonnegative(),
    destinationPatterns: z.array(z.string().min(1).max(255)).max(16),
  }),
);
export type SandboxSecretAccessPutRequest = z.infer<
  typeof sandboxSecretAccessPutRequestSchema
>;

export const sandboxSecretAccessPutResponseSchema = lazySchema(() =>
  z.strictObject({
    access: sandboxSecretAccessResponseSchema,
    delivery: sandboxSecretDeliverySchema,
  }),
);
export type SandboxSecretAccessPutResponse = z.infer<
  typeof sandboxSecretAccessPutResponseSchema
>;

export const SANDBOX_SECRET_ACCESS_CONFLICT_CODES = [
  "secret_access_stale",
  "secret_version_stale",
  "access_mode_fixed",
] as const;
export type SandboxSecretAccessConflictCode =
  (typeof SANDBOX_SECRET_ACCESS_CONFLICT_CODES)[number];

/** `409` from a limits edit, carrying the current access. */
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
