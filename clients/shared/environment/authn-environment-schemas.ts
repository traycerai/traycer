// Mirrors the fields the app reads from authn's environment routes. Non-strict,
// so a field a newer authn adds still parses.
import { z } from "zod";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  SANDBOX_SECRET_ACCESS_MODES,
  sandboxSecretComputersSchema,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  credentialVersionSchema,
  spendScopeKeySchema,
} from "@traycer/protocol/host/provider-credential-home-schemas";

export const ITEM_OS_VALUES = ["any", "linux", "macos", "windows"] as const;

/** `secret` and `member` are never read here; `auto_policy` is written only through the policy route. */
export const ITEM_ROUTE_KINDS = [
  "managed_profile",
  "env_override",
  "variable",
  "shell",
  "mcp_server",
  "skill",
  "setup_script",
  "pack_policy",
  "fallback_policy",
  "browser_agent_access",
  "agent_memory",
  "agent_selection_guide",
  "auto_policy",
  "sandbox_defaults",
  "storage_policy",
  "snapshot_policy",
  "provider_enabled",
  "provider_auto_judge",
  "provider_options",
  "model_provider_config",
] as const;
const revisionSchema = lazySchema(() => z.number().int().nonnegative());
const epochMsSchema = lazySchema(() => z.number().int().nonnegative());
const nullableOsSchema = lazySchema(() => z.enum(ITEM_OS_VALUES).nullable());

const authnItemRowSchema = lazySchema(() =>
  z.object({
    kind: z.string().min(1).max(64),
    key: z.string().min(1).max(3072),
    os: nullableOsSchema,
    value: z.json(),
    revision: revisionSchema,
    updatedAt: epochMsSchema,
    writtenBy: z.object({
      source: z.string().min(1).max(32),
      hostId: z.string().nullable(),
      hostName: z.string().max(256).nullable(),
    }),
  }),
);
export type AuthnItemRow = z.infer<typeof authnItemRowSchema>;

export const authnItemsResponseSchema = lazySchema(() =>
  z.object({ items: z.array(authnItemRowSchema) }),
);

export const authnItemWriteResponseSchema = lazySchema(() =>
  z.object({
    item: authnItemRowSchema.nullable(),
    replayed: z.boolean(),
    revision: revisionSchema,
  }),
);
/** `current` is null when the row is gone. */
export const authnItemConflictSchema = lazySchema(() =>
  z.object({
    code: z.literal("revision_conflict"),
    current: authnItemRowSchema.nullable(),
  }),
);

export const authnMcpServerItemValueSchema = lazySchema(() =>
  z.object({
    mcpServerId: z.string().min(1),
    toolToggles: z.record(z.string(), z.record(z.string(), z.boolean())),
    offFor: z.array(z.string()).optional(),
  }),
);

const authnMcpCredentialSchema = lazySchema(() =>
  z.object({ present: z.boolean(), secretId: z.string().nullable() }),
);

const authnMcpServerSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    updatedAt: epochMsSchema.optional(),
    name: z.string().min(1).max(128),
    transport: z.enum(["http", "stdio"]),
    url: z.string().nullable(),
    command: z.string().nullable(),
    args: z.array(z.string()),
    env: z.array(z.string()),
    toolToggles: z.record(z.string(), z.record(z.string(), z.boolean())),
    status: z.string().optional(),
    authType: z.enum(["NO_AUTH", "PAT", "OAUTH"]).optional(),
    omittedFromComputers: z.literal(true).optional(),
    managedGithub: z
      .object({
        linkId: z.string().uuid(),
        ownershipGeneration: z.string().uuid(),
        revision: z.number().int().positive(),
        nativeKey: z.string().min(1),
        accountLogin: z.string().min(1),
      })
      .optional(),
    credentials: z.object({
      pat: authnMcpCredentialSchema,
      customHeaders: authnMcpCredentialSchema,
      oauth: z.object({ present: z.boolean() }),
    }),
  }),
);
export type AuthnMcpServer = z.infer<typeof authnMcpServerSchema>;

export const authnMcpServersResponseSchema = lazySchema(() =>
  z.object({ servers: z.array(authnMcpServerSchema) }),
);
export const authnMcpServerResponseSchema = lazySchema(() =>
  z.object({ server: authnMcpServerSchema }),
);
export const authnMcpServerConnectResponseSchema = lazySchema(() =>
  z.object({
    server: authnMcpServerSchema,
    authorizationUrl: z
      .string()
      .refine((value) => {
        try {
          const protocol = new URL(value).protocol;
          return protocol === "https:" || protocol === "http:";
        } catch {
          return false;
        }
      })
      .nullable(),
  }),
);
export const authnMcpServerDeleteResponseSchema = lazySchema(() =>
  z.object({ deleted: z.boolean() }),
);

const GITHUB_TOOLS_URL = CONNECTOR_CATALOGUE.find(
  (entry) => entry.id === "github",
)?.url;

export function isMcpServerOAuthConnected(server: AuthnMcpServer): boolean {
  return (
    server.status === "CONNECTED" &&
    server.authType === "OAUTH" &&
    server.credentials.oauth.present &&
    server.credentials.pat.present &&
    !server.credentials.customHeaders.present
  );
}

export function hasMcpServerOwnCredential(server: AuthnMcpServer): boolean {
  if (server.credentials.customHeaders.present) return true;
  // A browser sign-in entry for GitHub holds only the relay's token.
  if (server.authType === "OAUTH" && server.url === GITHUB_TOOLS_URL) {
    return false;
  }
  return server.credentials.pat.present && !server.credentials.oauth.present;
}

/** `variables` is absent from an authn that predates it. */
export const authnSecretRowSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    kind: z.string().min(1),
    protocol: z.string().min(1),
    hosts: z.array(z.string()),
    currentVersionId: z.string().min(1),
    updatedAt: z.number(),
    variables: z.array(z.object({ name: z.string().min(1) })).default([]),
    /** Only to `include=version_dates`, from an authn that has it. */
    currentVersionCreatedAt: z.number().optional(),
    /**
     * Only to `include=access`, from an authn that has it. A mode this app
     * doesn't know reads as no mode, never as a list that can't be read.
     */
    accessMode: z.enum(SANDBOX_SECRET_ACCESS_MODES).optional().catch(undefined),
    destinationPatterns: z.array(z.string()).optional(),
    accessRevision: z.number().int().nonnegative().optional(),
    ...sandboxSecretComputersSchema.shape,
  }),
);
export type AuthnSecretRow = z.infer<typeof authnSecretRowSchema>;

/** Older authn versions ignore the view and return full rows. */
export const authnConnectorSecretsSchema = lazySchema(() =>
  z.object({
    secrets: z.array(
      authnSecretRowSchema.pick({
        id: true,
        name: true,
        kind: true,
        hosts: true,
      }),
    ),
  }),
);

export const authnSecretsListSchema = lazySchema(() =>
  z.object({
    secrets: z.array(authnSecretRowSchema),
    removed: z.array(z.unknown()).default([]),
  }),
);

/**
 * What the app's list asks for beyond the plain answer, and what it leaves
 * out: who holds each secret, and each removal's per-host progress. An older
 * authn ignores a name it doesn't know and answers in full.
 */
export const SECRETS_LIST_INCLUDES = [
  "access",
  "cleanup_failure",
  "computers",
  "version_dates",
] as const;
export const SECRETS_LIST_OMITS = ["holders", "removal_targets"] as const;

const authnHarnessConnectionSchema = lazySchema(() =>
  z.object({
    profileId: z.string().min(1),
    harnessId: z.string().min(1),
    bindingVersion: z.number().int().positive().nullable().optional(),
    kind: z.string().min(1),
    status: z.enum([
      "absent",
      "pending",
      "staged",
      "connected",
      "expired",
      "failed",
    ]),
    linkedBy: z
      .object({ displayName: z.string(), you: z.boolean() })
      .nullable(),
  }),
);
export type AuthnHarnessConnection = z.infer<
  typeof authnHarnessConnectionSchema
>;

export const authnHarnessConnectionsResponseSchema = lazySchema(() =>
  z.object({ connections: z.array(authnHarnessConnectionSchema) }),
);
export const authnHarnessDisconnectResponseSchema = lazySchema(() =>
  z.object({ disconnected: z.boolean() }),
);

/** Equals `MANAGED_PROFILE_IDENTITY_CAPABILITY` in the internal repository. */
export const MANAGED_PROFILE_IDENTITY_CAPABILITY = "managed_profile_identity";

const managedProfileValueRecordSchema = lazySchema(() =>
  z.record(z.string(), z.json()),
);

/**
 * The `managed_profile` fields authn owns and answers only to a reader that
 * declares {@link MANAGED_PROFILE_IDENTITY_CAPABILITY}. Equals the fields
 * `projectManagedProfileValue` strips in the internal repository, which names
 * them in place and has no constant for them.
 */
const MANAGED_PROFILE_SERVER_OWNED_FIELDS: ReadonlySet<string> = new Set([
  "bindingVersion",
  "custodyVersion",
  "spendScopeKey",
  "custodianSignOutCause",
  "mergedInto",
]);

/**
 * A `managed_profile` value as a reader without that capability reads it. A
 * write built from it sends none of authn's fields, so authn keeps the stored
 * ones.
 */
export function releasedManagedProfileValue(
  value: unknown,
): z.infer<typeof managedProfileValueRecordSchema> {
  return Object.fromEntries(
    Object.entries(managedProfileValueRecordSchema.parse(value)).filter(
      ([field]) => !MANAGED_PROFILE_SERVER_OWNED_FIELDS.has(field),
    ),
  );
}

const foldedManagedProfileSchema = lazySchema(() =>
  z.object({ mergedInto: z.string() }),
);

/**
 * The profile id whose item authn reads `profileId`'s account from: the entry
 * a folded member's value names, else `profileId` itself. authn never chains
 * `mergedInto`, so one hop reaches it.
 */
export function managedProfileEntryId(
  value: unknown,
  profileId: string,
): string {
  const folded = foldedManagedProfileSchema.safeParse(value);
  return folded.success ? folded.data.mergedInto : profileId;
}

export const authnManagedProfileBindingSchema = lazySchema(() =>
  z.object({
    bindingVersion: credentialVersionSchema.optional(),
    spendScopeKey: spendScopeKeySchema.optional(),
    mergedInto: z.string().optional(),
  }),
);

// ── notices, undo ───────────────────────────────────────────────────────────

const authnNoticeRowSchema = lazySchema(() =>
  z.object({
    kind: z.string().min(1).max(64),
    key: z.string().min(1).max(3072),
    os: nullableOsSchema,
    revision: revisionSchema,
    writtenAt: epochMsSchema,
    source: z.string().min(1).max(32),
    hostId: z.string().nullable(),
    hostName: z.string().max(256).nullable(),
    displaced: z.json(),
  }),
);
export type AuthnNoticeRow = z.infer<typeof authnNoticeRowSchema>;

export const authnNoticesResponseSchema = lazySchema(() =>
  z.object({ notices: z.array(authnNoticeRowSchema) }),
);

const UNDO_REFUSAL_CODES = [
  "superseded",
  "nothing_displaced",
  "change_not_found",
] as const;

export const authnUndoResponseSchema = lazySchema(() =>
  z.object({ item: authnItemRowSchema }),
);
export const authnUndoConflictSchema = lazySchema(() =>
  z.object({
    code: z.enum(UNDO_REFUSAL_CODES),
    current: authnItemRowSchema.nullable(),
  }),
);

/** A seat stored on the Viewer role answers `viewer` or `null`; both read as `viewer`. */
export const authnMemberRoleSchema = lazySchema(() =>
  z
    .enum(["admin", "editor", "viewer"])
    .nullable()
    .transform((role) => role ?? "viewer"),
);

/** The reader's own seat, as a team's members read (`.../members`) states it. */
export const authnOwnSeatSchema = lazySchema(() =>
  z.object({
    viewer: z.object({
      effectiveRole: authnMemberRoleSchema,
    }),
  }),
);
