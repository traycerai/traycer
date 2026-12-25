/**
 * The client's parse of authn's environment-key routes. The secret row itself
 * is `packages/common`'s; the list here reads only each row's access fields.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { SANDBOX_SECRET_NAME_PATTERN } from "@traycer/protocol/host/secret-intake-catalogue";

const uuidSchema = lazySchema(() => z.string().uuid());
const envNameSchema = lazySchema(() =>
  z
    .string()
    .regex(SANDBOX_SECRET_NAME_PATTERN, "an env name is [A-Z][A-Z0-9_]*"),
);
const revisionSchema = lazySchema(() => z.number().int().nonnegative());
/** Patterns as typed; the server normalizes them and answers `422` with a pattern code. */
const destinationPatternsInputSchema = lazySchema(() =>
  z.array(z.string().min(1).max(255)).max(16),
);

export const SANDBOX_SECRET_ACCESS_MODES = ["fixed", "environment"] as const;
export type SandboxSecretAccessMode =
  (typeof SANDBOX_SECRET_ACCESS_MODES)[number];

/**
 * Whether the environment's computers receive a secret's value: `released`, or
 * the one reason they don't.
 * - `login_in_parts`: a database login saved as host, user and password.
 * - `not_a_variable`: a kind that isn't one value, such as an AWS key.
 * - `reserved_name`: a name that changes how programs run.
 */
export const SANDBOX_SECRET_COMPUTER_RELEASES = [
  "released",
  "login_in_parts",
  "not_a_variable",
  "reserved_name",
] as const;

/** Any word but `released` is a reason: one this build doesn't know reads as `withheld`. */
const computerReleaseSchema = lazySchema(() =>
  z.enum([...SANDBOX_SECRET_COMPUTER_RELEASES, "withheld"]).catch("withheld"),
);
export type SandboxSecretComputerRelease = z.infer<
  typeof computerReleaseSchema
>;

/**
 * A computer that received a value saved under the secret's name, also one
 * that has left the environment since.
 */
const computerReceiptSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    /** Null when the computer has no name or has left the environment. */
    name: z.string().nullable(),
    /** It received the value the secret has now, not only an earlier one. */
    current: z.boolean(),
  }),
);

/**
 * What `?include=computers` adds to a listed secret: what the environment's
 * computers get of it. A server that doesn't know `computers`, or doesn't give
 * secrets to computers, leaves both fields out.
 */
export const sandboxSecretComputersSchema = lazySchema(() =>
  z.object({
    /** Left out for a secret with its own path to computers, such as a provider key. */
    computerRelease: computerReleaseSchema.optional(),
    /**
     * Left out for a person who can't change the secret; `[]` when none did.
     * One this build can't read is left out too: it doesn't cost the list, and
     * "none" would be wrong.
     */
    receivedByComputers: z
      .array(computerReceiptSchema)
      .optional()
      .catch(undefined),
  }),
);
export type SandboxSecretComputers = z.infer<
  typeof sandboxSecretComputersSchema
>;

/**
 * `GET .../secrets?include=access`, read for each live secret's access fields.
 * Not strict: a row carries more than this reads.
 */
export const sandboxSecretsAccessListSchema = lazySchema(() =>
  z.object({
    secrets: z.array(
      z.object({
        id: uuidSchema,
        accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES).optional(),
        destinationPatterns: z.array(z.string()).optional(),
        accessRevision: revisionSchema.optional(),
      }),
    ),
  }),
);
export type SandboxSecretsAccessList = z.infer<
  typeof sandboxSecretsAccessListSchema
>;

/**
 * `GET .../secrets/capabilities`: whether this person may save environment
 * keys here, and the egress policy every environment key stays inside.
 * `environmentSecretsEnabled`, sent only to `?include=enabled`, is whether the
 * server saves environment keys at all, whoever asks.
 * `environmentSecretsReachComputers`, sent only to `?include=computers`, is
 * whether it gives secrets to computers. An older server leaves either out,
 * and an older app refuses the whole answer when one comes unasked.
 */
export const sandboxSecretsCapabilitiesResponseSchema = lazySchema(() =>
  z.strictObject({
    environmentSecretsWrite: z.boolean(),
    environmentSecretsEnabled: z.boolean().optional(),
    environmentSecretsReachComputers: z.boolean().optional(),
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

/** `POST .../secrets/values`: an environment key. */
export const sandboxSecretValueCreateRequestSchema = lazySchema(() =>
  z.strictObject({
    name: envNameSchema,
    value: z.string().min(1).max(65_536),
    destinationPatterns: destinationPatternsInputSchema,
  }),
);
export type SandboxSecretValueCreateRequest = z.infer<
  typeof sandboxSecretValueCreateRequestSchema
>;

/**
 * The running sandboxes a save was handed to for delivery, and how many could
 * not be handed over. Delivery continues after the answer. A sleeping sandbox
 * takes the change when it wakes and is not counted.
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
    delivery: sandboxSecretDeliverySchema,
  }),
);
export type SandboxSecretValueCreateResponse = z.infer<
  typeof sandboxSecretValueCreateResponseSchema
>;

/**
 * `409` from a create. Only an environment key is identified, with its live
 * version for a version-checked replace; any other key holding the name is not.
 */
export const sandboxSecretNameTakenConflictSchema = lazySchema(() =>
  z.discriminatedUnion("accessMode", [
    z.strictObject({
      code: z.literal("secret_name_taken"),
      message: z.string(),
      accessMode: z.literal("fixed"),
    }),
    z.strictObject({
      code: z.literal("secret_name_taken"),
      message: z.string(),
      accessMode: z.literal("environment"),
      secretId: uuidSchema,
      versionId: uuidSchema,
    }),
  ]),
);
export type SandboxSecretNameTakenConflict = z.infer<
  typeof sandboxSecretNameTakenConflictSchema
>;

/**
 * `PUT .../secrets/:id/access`: an environment key's limits, checked against
 * `accessRevision`; `[]` is any domain.
 */
export const sandboxSecretAccessPutRequestSchema = lazySchema(() =>
  z.strictObject({
    accessRevision: revisionSchema,
    destinationPatterns: destinationPatternsInputSchema,
  }),
);
export type SandboxSecretAccessPutRequest = z.infer<
  typeof sandboxSecretAccessPutRequestSchema
>;

export const sandboxSecretAccessPutResponseSchema = lazySchema(() =>
  z.strictObject({ delivery: sandboxSecretDeliverySchema }),
);
export type SandboxSecretAccessPutResponse = z.infer<
  typeof sandboxSecretAccessPutResponseSchema
>;

export const SANDBOX_SECRET_ACCESS_CONFLICT_CODES = [
  "secret_access_stale",
  "access_mode_fixed",
] as const;
export type SandboxSecretAccessConflictCode =
  (typeof SANDBOX_SECRET_ACCESS_CONFLICT_CODES)[number];

/** `409` from a limits edit, with the key's current revision and version. */
export const sandboxSecretAccessConflictSchema = lazySchema(() =>
  z.strictObject({
    code: z.enum(SANDBOX_SECRET_ACCESS_CONFLICT_CODES),
    message: z.string(),
    accessRevision: revisionSchema,
    versionId: uuidSchema,
  }),
);
export type SandboxSecretAccessConflict = z.infer<
  typeof sandboxSecretAccessConflictSchema
>;
