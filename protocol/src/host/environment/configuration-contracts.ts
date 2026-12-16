/**
 * A configuration's settings read and written through the server pool, for a
 * team configuration as for Personal: the caller names the environment, and
 * the host forwards to that environment's authn routes on the caller's
 * session. The built-in skills are read instead from the computer the caller
 * targets.
 *
 * `environment.configuration.items` / `.items.put` / `.items.delete` - the
 * item rows, compare-and-set per address on each row's own revision.
 * `environment.configuration.mcpServers.list` / `.put` / `.delete` - the
 * environment's MCP server declarations, a server with its credential.
 * `environment.builtInSkills.list` / `.read` - the skills Traycer ships.
 * `environment.configuration.policy.put` - the approval policy.
 * `environment.configuration.a2aScreeningPolicy.get` / `.put` - a team's
 * review policy for screened messages to its bots, its Admins' alone.
 * `environment.configuration.guide.get` / `.set` / `.reset` - the agent
 * selection guide. `environment.plans.list` / `.unlinkPreview` / `.unlink` -
 * the plans linked into a configuration.
 * `environment.history` - what happened to a configuration, or to one thing
 * in it.
 *
 * Every answer is value-free of secrets: the item routes serve no `secret`
 * row, a credential travels only in a request, and no answer carries one
 * back. Optional capabilities with `degrade: { kind: "unsupported" }`.
 */
import { z } from "zod";
import {
  defineContextualUpgradePath,
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  environmentItemKindSchema,
  environmentOsSchema,
} from "@traycer/protocol/host/environment-schemas";
import { providerSkillInspectCandidateSchema } from "@traycer/protocol/host/provider-native-schemas";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";

const environmentIdSchema = lazySchema(() => z.string().min(1));
const itemKeySchema = lazySchema(() => z.string().min(1).max(3072));
const itemRevisionSchema = lazySchema(() => z.number().int().nonnegative());

/** The apply-plane position, independent of host delivery and item inventory. */
export const environmentConfigurationRevisionResponseSchema = lazySchema(() =>
  z.object({ revision: z.string().regex(/^(0|[1-9][0-9]{0,18})$/) }),
);
export type EnvironmentConfigurationRevisionResponse = z.infer<
  typeof environmentConfigurationRevisionResponseSchema
>;

export const environmentConfigurationRevisionV10 = defineRpcContract({
  method: "environment.configuration.revision",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: lazySchema(() =>
    z.object({ environmentId: environmentIdSchema }),
  ),
  responseSchema: environmentConfigurationRevisionResponseSchema,
});

// ── environment.configuration.items ─────────────────────────────────────────

export const environmentConfigurationItemsRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export type EnvironmentConfigurationItemsRequest = z.infer<
  typeof environmentConfigurationItemsRequestSchema
>;

/** Known `writtenBy.source` values: live, offline, migration, undo. */
export const ENVIRONMENT_ITEM_WRITTEN_BY_SOURCES = [
  "live",
  "offline",
  "migration",
  "undo",
] as const;

/**
 * One item row as authn's items route answers it. `os` is null for a kind
 * with no per-OS rows; `revision` is the row's own, the one a write quotes;
 * `writtenBy` is who wrote it last (`live` with no host is the dashboard).
 */
export const environmentConfigurationItemSchema = lazySchema(() =>
  z.object({
    kind: environmentItemKindSchema,
    key: itemKeySchema,
    os: environmentOsSchema.nullable(),
    value: z.json(),
    revision: itemRevisionSchema,
    updatedAt: z.number().int().nonnegative(),
    writtenBy: z.object({
      source: z.string().min(1).max(32),
      hostId: z.string().min(1).nullable(),
      hostName: z.string().max(256).nullable(),
    }),
  }),
);
export type EnvironmentConfigurationItem = z.infer<
  typeof environmentConfigurationItemSchema
>;

export const environmentConfigurationItemsResponseSchema = lazySchema(() =>
  z.object({ items: z.array(environmentConfigurationItemSchema) }),
);
export type EnvironmentConfigurationItemsResponse = z.infer<
  typeof environmentConfigurationItemsResponseSchema
>;

export const environmentConfigurationItemsV10 = defineRpcContract({
  method: "environment.configuration.items",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationItemsRequestSchema,
  responseSchema: environmentConfigurationItemsResponseSchema,
});

/** The row a rename replaces: its address and the revision the editor read. */
export const environmentConfigurationItemRenameFromSchema = lazySchema(() =>
  z.object({
    key: itemKeySchema,
    os: environmentOsSchema.nullable(),
    revision: itemRevisionSchema,
  }),
);
export type EnvironmentConfigurationItemRenameFrom = z.infer<
  typeof environmentConfigurationItemRenameFromSchema
>;

/**
 * `environment.configuration.items.put@1.0`: one row, against the revision
 * the editor read; `revision` null creates. `from`, null for a plain put,
 * names the row a rename replaces in the same save: the new key is created,
 * so `revision` is null and the editor's revision is `from.revision`.
 */
export const environmentConfigurationItemPutRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    kind: environmentItemKindSchema,
    key: itemKeySchema,
    os: environmentOsSchema.nullable(),
    value: z.json(),
    revision: itemRevisionSchema.nullable(),
    from: environmentConfigurationItemRenameFromSchema.nullable().default(null),
  }),
);
export type EnvironmentConfigurationItemPutRequest = z.infer<
  typeof environmentConfigurationItemPutRequestSchema
>;

/** `environment.configuration.items.delete@1.0`: the same address and revision. */
export const environmentConfigurationItemDeleteRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    kind: environmentItemKindSchema,
    key: itemKeySchema,
    os: environmentOsSchema.nullable(),
    revision: itemRevisionSchema.nullable(),
  }),
);
export type EnvironmentConfigurationItemDeleteRequest = z.infer<
  typeof environmentConfigurationItemDeleteRequestSchema
>;

/**
 * The answer to a put or a delete. `saved` with the address's new revision,
 * null for a delete authn answers with no revision; `conflict` when the row moved since the revision the editor read, with the
 * row as it stands and who changed it (`changedBy` a person's or a host's
 * name, null when there is none to show), or `current: null` when the row is
 * gone; `forbidden` for a reader who may not write this configuration.
 */
export const environmentConfigurationItemWriteResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("saved"),
      revision: itemRevisionSchema.nullable(),
    }),
    z.object({
      outcome: z.literal("conflict"),
      current: z
        .object({
          revision: itemRevisionSchema,
          changedBy: z.string().nullable(),
          changedAt: z.number().int().nonnegative(),
        })
        .nullable(),
    }),
    z.object({ outcome: z.literal("forbidden") }),
  ]),
);
export type EnvironmentConfigurationItemWriteResponse = z.infer<
  typeof environmentConfigurationItemWriteResponseSchema
>;

export const environmentConfigurationItemsPutV10 = defineRpcContract({
  method: "environment.configuration.items.put",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationItemPutRequestSchema,
  responseSchema: environmentConfigurationItemWriteResponseSchema,
});

export const environmentConfigurationItemsDeleteV10 = defineRpcContract({
  method: "environment.configuration.items.delete",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationItemDeleteRequestSchema,
  responseSchema: environmentConfigurationItemWriteResponseSchema,
});

// ── mcpServers.put / skills.upload / policy.put ─────────────────────────────

/**
 * The answer to an MCP server, skill or policy write: `saved`, `forbidden`
 * for a reader who may not write it, or `refused` by authn with its code in
 * `reason` (a stale policy version, a team-only policy, an invalid body).
 * `reason` is null unless `refused`.
 */
export const environmentConfigurationWriteResponseSchema = lazySchema(() =>
  z.object({
    outcome: z.enum(["saved", "forbidden", "refused"]),
    reason: z.string().min(1).max(64).nullable(),
  }),
);
export type EnvironmentConfigurationWriteResponse = z.infer<
  typeof environmentConfigurationWriteResponseSchema
>;

/**
 * An MCP server's credential on a write: `unchanged` keeps what the server
 * holds (a read never returns it), `none` removes it, `pat` and `headers` set
 * it; authn stores it as a broker secret. A `stdio` server carries `none` or
 * `unchanged`.
 */
export const environmentMcpServerCredentialSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("unchanged") }),
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.literal("pat"), pat: z.string().min(1).max(4096) }),
    z.object({
      kind: z.literal("headers"),
      headers: z.record(z.string().min(1).max(256), z.string().max(8192)),
    }),
  ]),
);
export type EnvironmentMcpServerCredential = z.infer<
  typeof environmentMcpServerCredentialSchema
>;

/**
 * `environment.configuration.mcpServers.put@1.0`: authn's `mcp-servers`
 * route body, the declaration plus its credential. `serverId` null creates;
 * otherwise the declaration replaces the named server's. An `http` server
 * names its `url`, a `stdio` server its `command`; `env` names the variables
 * it reads, never their values; `toolToggles` is per harness id, each tool's
 * on or off.
 */
export const environmentConfigurationMcpServerPutRequestSchema = lazySchema(
  () =>
    z.object({
      environmentId: environmentIdSchema,
      serverId: z.string().min(1).nullable(),
      name: z.string().min(1).max(128),
      transport: z.enum(["http", "stdio"]),
      url: z.string().min(1).max(2048).nullable(),
      command: z.string().min(1).max(1024).nullable(),
      args: z.array(z.string().max(4096)).max(64),
      env: z.array(z.string().min(1).max(128)).max(64),
      toolToggles: z.record(
        z.string().min(1).max(64),
        z.record(z.string().min(1).max(256), z.boolean()),
      ),
      credential: environmentMcpServerCredentialSchema,
    }),
);
export type EnvironmentConfigurationMcpServerPutRequest = z.infer<
  typeof environmentConfigurationMcpServerPutRequestSchema
>;

export const environmentConfigurationMcpServersPutV10 = defineRpcContract({
  method: "environment.configuration.mcpServers.put",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationMcpServerPutRequestSchema,
  responseSchema: environmentConfigurationWriteResponseSchema,
});

/** authn's cap on one skill folder's archive, in bytes. */
export const ENVIRONMENT_SKILL_ARCHIVE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Why a write to an environment skill was refused when its update policy
 * (`auto-update` or `frozen`) takes no edit: a skill upload's `reason`, and
 * the `detail` of a provider-native `edit`'s `unsupported_action` refusal
 * inside such a skill.
 */
export const ENVIRONMENT_SKILL_READ_ONLY_REASON = "read_only";

/**
 * `environment.configuration.skills.upload@1.0`: authn's `skill-content`
 * route body, a skill folder as a gzipped tar in standard base64 (its files
 * at the archive's top, or the folder itself as its one entry), and the
 * skill's name. The host uploads the archive and writes the `skill` item that
 * names it.
 */
export const environmentConfigurationSkillUploadRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    name: z.string().min(1).max(128),
    archive: z
      .base64()
      .max(Math.ceil(ENVIRONMENT_SKILL_ARCHIVE_MAX_BYTES / 3) * 4),
  }),
);
export type EnvironmentConfigurationSkillUploadRequest = z.infer<
  typeof environmentConfigurationSkillUploadRequestSchema
>;

/**
 * A skill upload's answer: the write answer, plus `not_served` when the asked
 * host does not serve that environment's room (the client asks one that does).
 * A refusal's `reason` is `invalid_name`, `not_ready`, `too_large`,
 * `invalid_archive`, `no_skill_md` for an archive with no `SKILL.md` at its
 * top or at the top of its one folder, or
 * {@link ENVIRONMENT_SKILL_READ_ONLY_REASON} for an upload over a skill whose
 * policy takes no edit.
 */
export const environmentConfigurationSkillUploadResponseSchema = lazySchema(
  () =>
    z.object({
      outcome: z.enum(["saved", "forbidden", "refused", "not_served"]),
      reason: z.string().min(1).max(64).nullable(),
    }),
);
export type EnvironmentConfigurationSkillUploadResponse = z.infer<
  typeof environmentConfigurationSkillUploadResponseSchema
>;

export const environmentConfigurationSkillsUploadV10 = defineRpcContract({
  method: "environment.configuration.skills.upload",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillUploadRequestSchema,
  responseSchema: environmentConfigurationSkillUploadResponseSchema,
});

// ── mcpServers.list / put@1.1 / delete ──────────────────────────────────────

/**
 * Known `reason` codes of a refused MCP server write, beside authn's own:
 * `name_taken` (another server of the environment has this name),
 * `stdio_credential` (a `stdio` server carries a credential other than
 * `none` or `unchanged`: the broker cannot bind one), `secret_not_bindable`
 * (a picked secret is of another environment, not brokered, not live, has no
 * header swap, is another server's own credential, or is not sent to the
 * server's address), `secret_destination_mismatch` (an edit moves the url off
 * the picked secret's address without a new credential).
 */
export const ENVIRONMENT_MCP_SERVER_REFUSAL_REASONS = [
  "name_taken",
  "stdio_credential",
  "secret_not_bindable",
  "secret_destination_mismatch",
] as const;

/**
 * A server's credential, never its value: `secret` names the broker secret
 * holding it (both null while authn still holds it in the row; custom
 * headers win over a PAT, as the applier reads them), `oauth` a sign-in the
 * row keeps sealed. `owned` is a secret added with this server, deleted with
 * it; a picked one is only unbound and stays on Secrets.
 */
export const environmentMcpServerCredentialStateSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["none", "secret", "oauth"]),
    secretId: z.string().min(1).nullable(),
    secretName: z.string().min(1).nullable(),
    owned: z.boolean(),
  }),
);

/**
 * The server's `mcp_server` item: the row hosts apply. `offFor` holds the
 * harness ids the server is switched off for, `toolToggles` each harness's
 * tools.
 */
export const environmentMcpServerItemStateSchema = lazySchema(() =>
  z.object({
    key: itemKeySchema,
    revision: itemRevisionSchema,
    toolToggles: z.record(z.string(), z.record(z.string(), z.boolean())),
    offFor: z.array(z.string().min(1).max(64)),
  }),
);

/**
 * One server as the environment holds it: authn's declaration and its item.
 * `item` null is a server with no `mcp_server` item, which reaches no host.
 */
export const environmentMcpServerDeclarationSchema = lazySchema(() =>
  z.object({
    serverId: z.string().min(1),
    name: z.string().min(1).max(128),
    transport: z.enum(["http", "stdio"]),
    url: z.string().nullable(),
    command: z.string().nullable(),
    args: z.array(z.string()),
    env: z.array(z.string()),
    credential: environmentMcpServerCredentialStateSchema,
    item: environmentMcpServerItemStateSchema.nullable(),
  }),
);
export type EnvironmentMcpServerDeclaration = z.infer<
  typeof environmentMcpServerDeclarationSchema
>;

/** `environment.configuration.mcpServers.list@1.0`: the environment's servers, oldest first. */
export const environmentConfigurationMcpServersListRequestSchema = lazySchema(
  () => z.object({ environmentId: environmentIdSchema }),
);
export const environmentConfigurationMcpServersListResponseSchema = lazySchema(
  () => z.object({ servers: z.array(environmentMcpServerDeclarationSchema) }),
);
export type EnvironmentConfigurationMcpServersListResponse = z.infer<
  typeof environmentConfigurationMcpServersListResponseSchema
>;

export const environmentConfigurationMcpServersListV10 = defineRpcContract({
  method: "environment.configuration.mcpServers.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationMcpServersListRequestSchema,
  responseSchema: environmentConfigurationMcpServersListResponseSchema,
});

/**
 * An MCP server's credential on a `put@1.1`: the 1.0 kinds, plus `secret`,
 * an existing broker secret of the environment bound as the server's PAT
 * without a copy.
 */
export const environmentMcpServerCredentialSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("unchanged") }),
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.literal("pat"), pat: z.string().min(1).max(4096) }),
    z.object({
      kind: z.literal("headers"),
      headers: z.record(z.string().min(1).max(256), z.string().max(8192)),
    }),
    z.object({ kind: z.literal("secret"), secretId: z.string().min(1) }),
  ]),
);
export type EnvironmentMcpServerCredentialV11 = z.infer<
  typeof environmentMcpServerCredentialSchemaV11
>;

/**
 * `environment.configuration.mcpServers.put@1.1`: the 1.0 body with the
 * `secret` credential and `offFor`, the harness ids the server is off for
 * (`[]`: every provider). The host keeps the server's `mcp_server` item with
 * it: a create puts one under the server's name (a name already taken
 * refuses the create, `name_taken`, and leaves no server behind), an update
 * of a server with an item puts the new toggles and `offFor` at the item's
 * revision, a rename moves the item to the new name. An update of a server
 * with no item (switched off by `setEnabled`) updates the server only: it
 * writes no item, so the server stays off with the tool toggles it kept, and
 * the request's `toolToggles` and `offFor` are ignored.
 */
export const environmentConfigurationMcpServerPutRequestSchemaV11 = lazySchema(
  () =>
    z.object({
      environmentId: environmentIdSchema,
      serverId: z.string().min(1).nullable(),
      name: z.string().min(1).max(128),
      transport: z.enum(["http", "stdio"]),
      url: z.string().min(1).max(2048).nullable(),
      command: z.string().min(1).max(1024).nullable(),
      args: z.array(z.string().max(4096)).max(64),
      env: z.array(z.string().min(1).max(128)).max(64),
      toolToggles: z.record(
        z.string().min(1).max(64),
        z.record(z.string().min(1).max(256), z.boolean()),
      ),
      offFor: z.array(z.string().min(1).max(64)).max(64),
      credential: environmentMcpServerCredentialSchemaV11,
    }),
);
export type EnvironmentConfigurationMcpServerPutRequestV11 = z.infer<
  typeof environmentConfigurationMcpServerPutRequestSchemaV11
>;

/** A put@1.1 answer: the write answer and the server's id once `saved`. */
export const environmentConfigurationMcpServerPutResponseSchemaV11 = lazySchema(
  () =>
    z.object({
      outcome: z.enum(["saved", "forbidden", "refused"]),
      reason: z.string().min(1).max(64).nullable(),
      serverId: z.string().min(1).nullable(),
    }),
);
export type EnvironmentConfigurationMcpServerPutResponseV11 = z.infer<
  typeof environmentConfigurationMcpServerPutResponseSchemaV11
>;

export const environmentConfigurationMcpServersPutV11 = defineRpcContract({
  method: "environment.configuration.mcpServers.put",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentConfigurationMcpServerPutRequestSchemaV11,
  responseSchema: environmentConfigurationMcpServerPutResponseSchemaV11,
});

/**
 * A 1.0 request is every provider's (`offFor: []`); a 1.0 host names no id
 * and writes no item, and a request sent to one never carries `secret`.
 */
export const environmentConfigurationMcpServersPutUpgradeV10ToV11 =
  defineUpgradePath<
    typeof environmentConfigurationMcpServersPutV10,
    typeof environmentConfigurationMcpServersPutV11
  >({
    from: environmentConfigurationMcpServersPutV10.schemaVersion,
    to: environmentConfigurationMcpServersPutV11.schemaVersion,
    upgradeRequest: (request) => ({ ...request, offFor: [] }),
    upgradeResponse: (response) => ({ ...response, serverId: null }),
  });

/**
 * `environment.configuration.mcpServers.delete@1.0`: removes the server's
 * `mcp_server` item (so every host takes it out of its providers), then the
 * server and its credential.
 */
export const environmentConfigurationMcpServerDeleteRequestSchema = lazySchema(
  () =>
    z.object({
      environmentId: environmentIdSchema,
      serverId: z.string().min(1),
    }),
);

export const environmentConfigurationMcpServersDeleteV10 = defineRpcContract({
  method: "environment.configuration.mcpServers.delete",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationMcpServerDeleteRequestSchema,
  responseSchema: environmentConfigurationWriteResponseSchema,
});

/**
 * `environment.configuration.mcpServers.setEnabled@1.0`: switches a server on
 * or off for every host. Off keeps its tool toggles on the server and takes
 * its `mcp_server` item away; on puts the item back with them, on for every
 * provider.
 */
export const environmentConfigurationMcpServerSetEnabledRequestSchema =
  lazySchema(() =>
    z.object({
      environmentId: environmentIdSchema,
      serverId: z.string().min(1),
      enabled: z.boolean(),
    }),
  );

export const environmentConfigurationMcpServersSetEnabledV10 =
  defineRpcContract({
    method: "environment.configuration.mcpServers.setEnabled",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: environmentConfigurationMcpServerSetEnabledRequestSchema,
    responseSchema: environmentConfigurationWriteResponseSchema,
  });

// ── skills.list / remove / setProviders ─────────────────────────────────────

/** Why a served skill write was refused. */
const environmentSkillRefusalSchema = lazySchema(() =>
  z.enum(["not_ready", "not_found", "invalid_name"]).nullable(),
);

/**
 * One skill in the environment's skills: its folder name, its description,
 * where it came from (`bundled`: Traycer seeded it; `room`: written or added
 * in Settings), whether a person changed a bundled one, and the provider ids
 * (the Providers rail's) it is switched off for. The `@1.0` row, frozen when
 * `@1.1` opened.
 */
export const environmentSkillSchema = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(128),
    description: z.string().nullable(),
    origin: z.enum(["bundled", "room"]),
    edited: z.boolean(),
    offFor: z.array(z.string().min(1).max(64)),
  }),
);
export type EnvironmentSkill = z.infer<typeof environmentSkillSchema>;

/**
 * `environment.configuration.skills.list@1.0`: the skills of the environment
 * the asked host serves, with the revision of the switches (null while none
 * was written), or `not_served` with none on any other host.
 */
export const environmentConfigurationSkillsListRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export const environmentConfigurationSkillsListResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("listed"),
      revision: z.string().min(1).nullable(),
      skills: z.array(environmentSkillSchema),
    }),
    z.object({ outcome: z.literal("not_served") }),
  ]),
);
export type EnvironmentConfigurationSkillsListResponse = z.infer<
  typeof environmentConfigurationSkillsListResponseSchema
>;

export const environmentConfigurationSkillsListV10 = defineRpcContract({
  method: "environment.configuration.skills.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillsListRequestSchema,
  responseSchema: environmentConfigurationSkillsListResponseSchema,
});

/** `environment.configuration.skills.remove@1.0`: one skill out of the environment, on its serving host. */
export const environmentConfigurationSkillRemoveRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    name: z.string().min(1).max(128),
  }),
);
export const environmentConfigurationSkillRemoveResponseSchema = lazySchema(
  () =>
    z.object({
      outcome: z.enum(["removed", "not_served", "forbidden", "refused"]),
      reason: environmentSkillRefusalSchema,
    }),
);
export type EnvironmentConfigurationSkillRemoveResponse = z.infer<
  typeof environmentConfigurationSkillRemoveResponseSchema
>;

export const environmentConfigurationSkillsRemoveV10 = defineRpcContract({
  method: "environment.configuration.skills.remove",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillRemoveRequestSchema,
  responseSchema: environmentConfigurationSkillRemoveResponseSchema,
});

/**
 * `environment.configuration.skills.setProviders@1.0`: the provider ids one
 * skill is switched off for, replacing the list, against the switches'
 * revision the editor read (null: none written yet), on its serving host.
 * `stale` answers the current revision: the editor lists again.
 */
export const environmentConfigurationSkillSetProvidersRequestSchema =
  lazySchema(() =>
    z.object({
      environmentId: environmentIdSchema,
      name: z.string().min(1).max(128),
      offFor: z.array(z.string().min(1).max(64)).max(64),
      revision: z.string().min(1).nullable(),
    }),
  );
export const environmentConfigurationSkillSetProvidersResponseSchema =
  lazySchema(() =>
    z.object({
      outcome: z.enum(["saved", "stale", "not_served", "forbidden", "refused"]),
      revision: z.string().min(1).nullable(),
      reason: environmentSkillRefusalSchema,
    }),
  );
export type EnvironmentConfigurationSkillSetProvidersResponse = z.infer<
  typeof environmentConfigurationSkillSetProvidersResponseSchema
>;

export const environmentConfigurationSkillsSetProvidersV10 = defineRpcContract({
  method: "environment.configuration.skills.setProviders",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillSetProvidersRequestSchema,
  responseSchema: environmentConfigurationSkillSetProvidersResponseSchema,
});

// ── skills.list@1.1 / setPolicy / update / restoreBundled ───────────────────

/**
 * A skill's update policy: `auto-update` follows upstream and takes no local
 * edit, `evolve` takes edits and leaves upstream to a manual update, `frozen`
 * takes neither.
 */
export const ENVIRONMENT_SKILL_POLICIES = [
  "auto-update",
  "evolve",
  "frozen",
] as const;

export const environmentSkillPolicySchema = lazySchema(() =>
  z.enum(ENVIRONMENT_SKILL_POLICIES),
);
export type EnvironmentSkillPolicy = z.infer<
  typeof environmentSkillPolicySchema
>;

/** A skill and its policy, bundled version and available bundled update. The legacy upstream field is null. */
export const environmentSkillSchemaV11 = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(128),
    description: z.string().nullable(),
    origin: z.enum(["bundled", "room"]),
    edited: z.boolean(),
    offFor: z.array(z.string().min(1).max(64)),
    policy: environmentSkillPolicySchema,
    version: z.string().min(1).max(256).nullable(),
    updateAvailable: z.boolean(),
    upstream: z
      .object({
        source: z.string().min(1).max(2048),
        ref: z.string().min(1).max(256),
      })
      .nullable(),
  }),
);
export type EnvironmentSkillV11 = z.infer<typeof environmentSkillSchemaV11>;

/**
 * `environment.configuration.skills.list@1.1`: the `@1.0` answer with each
 * skill's policy and version, the policies' revision (null while none was
 * written), which `setPolicy` quotes, and the bundled skills a person
 * removed, which `restoreBundled` seeds again.
 */
export const environmentConfigurationSkillsListResponseSchemaV11 = lazySchema(
  () =>
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("listed"),
        revision: z.string().min(1).nullable(),
        policyRevision: z.string().min(1).nullable(),
        skills: z.array(environmentSkillSchemaV11),
        deletedBundled: z.array(z.string().min(1).max(128)),
      }),
      z.object({ outcome: z.literal("not_served") }),
    ]),
);
export type EnvironmentConfigurationSkillsListResponseV11 = z.infer<
  typeof environmentConfigurationSkillsListResponseSchemaV11
>;

export const environmentConfigurationSkillsListV11 = defineRpcContract({
  method: "environment.configuration.skills.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentConfigurationSkillsListRequestSchema,
  responseSchema: environmentConfigurationSkillsListResponseSchemaV11,
});

/**
 * A `@1.0` answer from a tier that predates the policies, as it behaves: a
 * bundled skill nobody changed takes each build (`auto-update`), an edited
 * one and the configuration's own are kept as they are (`evolve`). It names
 * no version, update, source or removal.
 */
export const environmentConfigurationSkillsListUpgradeV10ToV11 =
  defineUpgradePath<
    typeof environmentConfigurationSkillsListV10,
    typeof environmentConfigurationSkillsListV11
  >({
    from: environmentConfigurationSkillsListV10.schemaVersion,
    to: environmentConfigurationSkillsListV11.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: (response) =>
      response.outcome === "not_served"
        ? response
        : {
            outcome: "listed",
            revision: response.revision,
            policyRevision: null,
            skills: response.skills.map((skill) => ({
              ...skill,
              policy:
                skill.origin === "bundled" && !skill.edited
                  ? "auto-update"
                  : "evolve",
              version: null,
              updateAvailable: false,
              upstream: null,
            })),
            deletedBundled: [],
          },
  });

/**
 * `environment.configuration.skills.setPolicy@1.0`: one skill's update
 * policy, against the policies' revision the editor read (null: none written
 * yet), on its serving tier. Freezing pins the skill at its files as they
 * are. `stale` answers the current revision: the editor lists again.
 * `not_ready` while the configuration takes no write yet or holds no
 * policies yet; `policies_unreadable` while the policies it holds cannot be
 * read, which no retry clears.
 */
export const environmentConfigurationSkillSetPolicyRequestSchema = lazySchema(
  () =>
    z.object({
      environmentId: environmentIdSchema,
      name: z.string().min(1).max(128),
      policy: environmentSkillPolicySchema,
      revision: z.string().min(1).nullable(),
    }),
);
export type EnvironmentConfigurationSkillSetPolicyRequest = z.infer<
  typeof environmentConfigurationSkillSetPolicyRequestSchema
>;

export const environmentConfigurationSkillSetPolicyResponseSchema = lazySchema(
  () =>
    z.object({
      outcome: z.enum(["saved", "stale", "not_served", "forbidden", "refused"]),
      revision: z.string().min(1).nullable(),
      reason: z
        .enum(["not_ready", "not_found", "invalid_name", "policies_unreadable"])
        .nullable(),
    }),
);
export type EnvironmentConfigurationSkillSetPolicyResponse = z.infer<
  typeof environmentConfigurationSkillSetPolicyResponseSchema
>;

export const environmentConfigurationSkillsSetPolicyV10 = defineRpcContract({
  method: "environment.configuration.skills.setPolicy",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillSetPolicyRequestSchema,
  responseSchema: environmentConfigurationSkillSetPolicyResponseSchema,
});

/** Update a bundled skill to the serving host's version. Older refusal codes remain in the wire contract. */
export const environmentConfigurationSkillUpdateRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    name: z.string().min(1).max(128),
    confirm: z.boolean(),
  }),
);
export type EnvironmentConfigurationSkillUpdateRequest = z.infer<
  typeof environmentConfigurationSkillUpdateRequestSchema
>;

export const environmentConfigurationSkillUpdateResponseSchema = lazySchema(
  () =>
    z.object({
      outcome: z.enum([
        "applied",
        "nothing_to_apply",
        "stale",
        "not_served",
        "forbidden",
        "refused",
      ]),
      reason: z
        .enum([
          "not_ready",
          "not_found",
          "invalid_name",
          "has_edits",
          "no_upstream",
          "fetch_failed",
        ])
        .nullable(),
    }),
);
export type EnvironmentConfigurationSkillUpdateResponse = z.infer<
  typeof environmentConfigurationSkillUpdateResponseSchema
>;

export const environmentConfigurationSkillsUpdateV10 = defineRpcContract({
  method: "environment.configuration.skills.update",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillUpdateRequestSchema,
  responseSchema: environmentConfigurationSkillUpdateResponseSchema,
});

/**
 * `environment.configuration.skills.restoreBundled@1.0`: a bundled skill a
 * person removed, seeded again at this build's version under `auto-update`,
 * on the host that serves the environment. `not_found` for a name this build
 * ships no skill of, `not_deleted` for one still there; `stale` when the
 * room changed under the restore.
 */
export const environmentConfigurationSkillRestoreBundledRequestSchema =
  lazySchema(() =>
    z.object({
      environmentId: environmentIdSchema,
      name: z.string().min(1).max(128),
    }),
  );

export const environmentConfigurationSkillRestoreBundledResponseSchema =
  lazySchema(() =>
    z.object({
      outcome: z.enum([
        "restored",
        "stale",
        "not_served",
        "forbidden",
        "refused",
      ]),
      reason: z
        .enum(["not_ready", "not_found", "invalid_name", "not_deleted"])
        .nullable(),
    }),
  );
export type EnvironmentConfigurationSkillRestoreBundledResponse = z.infer<
  typeof environmentConfigurationSkillRestoreBundledResponseSchema
>;

export const environmentConfigurationSkillsRestoreBundledV10 =
  defineRpcContract({
    method: "environment.configuration.skills.restoreBundled",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: environmentConfigurationSkillRestoreBundledRequestSchema,
    responseSchema: environmentConfigurationSkillRestoreBundledResponseSchema,
  });

// ── skills.state / import ────────────────────────────────────────────────────

/** Host-specific bundled skill versions, available updates and removed built-ins. The legacy refresh field is ignored. */
export const environmentConfigurationSkillsStateRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    refresh: z.boolean(),
  }),
);
export type EnvironmentConfigurationSkillsStateRequest = z.infer<
  typeof environmentConfigurationSkillsStateRequestSchema
>;

export const environmentSkillServedStateSchema = lazySchema(() =>
  z.object({
    name: z.string().min(1).max(128),
    version: z.string().min(1).max(256).nullable(),
    updateAvailable: z.boolean(),
  }),
);
export type EnvironmentSkillServedState = z.infer<
  typeof environmentSkillServedStateSchema
>;

export const environmentConfigurationSkillsStateResponseSchema = lazySchema(
  () =>
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("listed"),
        skills: z.array(environmentSkillServedStateSchema),
        deletedBundled: z.array(z.string().min(1).max(128)),
      }),
      z.object({ outcome: z.literal("not_served") }),
      z.object({ outcome: z.literal("forbidden") }),
    ]),
);
export type EnvironmentConfigurationSkillsStateResponse = z.infer<
  typeof environmentConfigurationSkillsStateResponseSchema
>;

export const environmentConfigurationSkillsStateV10 = defineRpcContract({
  method: "environment.configuration.skills.state",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillsStateRequestSchema,
  responseSchema: environmentConfigurationSkillsStateResponseSchema,
});

/** The most skills one import installs. */
export const ENVIRONMENT_SKILL_IMPORT_MAX_SKILLS = 64;

/**
 * The inspect token the `inspected` answer hands out and the `install` step
 * hands back: one schema on both ends, so a token the host issues always
 * round-trips.
 */
const environmentSkillImportTokenSchema = lazySchema(() =>
  z.string().min(1).max(128),
);

/**
 * `environment.configuration.skills.import@1.0`: skills from a public source
 * installed into the environment, on the host that serves it, in two steps.
 * `inspect` reads the source (GitHub's `owner/repo`, or an `https` URL of a
 * repository or a tree in it, with no credentials) and
 * answers each skill it holds at the commit it resolved, with a token bound
 * to that commit; `install` writes the chosen ones (by name) into the
 * environment's skills, each following its source (`auto-update`), together
 * or not at all.
 */
export const environmentConfigurationSkillImportRequestSchema = lazySchema(() =>
  z.discriminatedUnion("step", [
    z.object({
      step: z.literal("inspect"),
      environmentId: environmentIdSchema,
      source: z.string().min(1).max(2048),
    }),
    z.object({
      step: z.literal("install"),
      environmentId: environmentIdSchema,
      token: environmentSkillImportTokenSchema,
      names: z
        .array(z.string().min(1).max(128))
        .min(1)
        .max(ENVIRONMENT_SKILL_IMPORT_MAX_SKILLS),
    }),
  ]),
);
export type EnvironmentConfigurationSkillImportRequest = z.infer<
  typeof environmentConfigurationSkillImportRequestSchema
>;

/**
 * Why an import was refused:
 * - `not_ready`: the configuration takes no write yet;
 * - `invalid_source`: not a public `https` source (another transport, a
 *   local path, credentials in the URL), or one holding two skills of one
 *   name;
 * - `fetch_failed`: the source could not be reached or read;
 * - `expired`: the token is unknown or its source moved since: inspect again;
 * - `not_found`: a chosen name is not one the source holds;
 * - `invalid_name`: a chosen skill's name is not one a skill may have;
 * - `exists`: the environment holds a skill of a chosen name: remove it first;
 * - `bundled_name`: a chosen name is a built-in skill's;
 * - `too_large`: the chosen skills are over the upload cap
 *   ({@link ENVIRONMENT_SKILL_ARCHIVE_MAX_BYTES}).
 */
export const ENVIRONMENT_SKILL_IMPORT_REFUSAL_REASONS = [
  "not_ready",
  "invalid_source",
  "fetch_failed",
  "expired",
  "not_found",
  "invalid_name",
  "exists",
  "bundled_name",
  "too_large",
] as const;
export type EnvironmentSkillImportRefusalReason =
  (typeof ENVIRONMENT_SKILL_IMPORT_REFUSAL_REASONS)[number];

/**
 * An import's answer: `inspected` with the token and the source's skills
 * (`installed`: the environment holds one of that name), `installed` with
 * the names written, `stale` when the environment changed under the install
 * (inspect is still good: install again). A refusal of a name names it.
 */
export const environmentConfigurationSkillImportResponseSchema = lazySchema(
  () =>
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("inspected"),
        token: environmentSkillImportTokenSchema,
        commitSha: z.string().regex(/^[0-9a-f]{40}$/),
        candidates: z.array(providerSkillInspectCandidateSchema),
      }),
      z.object({
        outcome: z.literal("installed"),
        names: z.array(z.string().min(1).max(128)),
      }),
      z.object({
        outcome: z.literal("refused"),
        reason: z.enum(ENVIRONMENT_SKILL_IMPORT_REFUSAL_REASONS),
        name: z.string().min(1).max(128).nullable(),
      }),
      z.object({ outcome: z.literal("stale") }),
      z.object({ outcome: z.literal("not_served") }),
      z.object({ outcome: z.literal("forbidden") }),
    ]),
);
export type EnvironmentConfigurationSkillImportResponse = z.infer<
  typeof environmentConfigurationSkillImportResponseSchema
>;

export const environmentConfigurationSkillsImportV10 = defineRpcContract({
  method: "environment.configuration.skills.import",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillImportRequestSchema,
  responseSchema: environmentConfigurationSkillImportResponseSchema,
});

/** The most results one directory search answers. */
export const ENVIRONMENT_SKILL_SEARCH_MAX_RESULTS = 20;

/**
 * `environment.configuration.skills.search@1.0`: the public skills.sh
 * directory searched for `query` (at least two characters), optionally
 * within one `owner`'s skills, on the host the page reads from. It sends the
 * query text and nothing else, and answers each result's id
 * (`owner/repo/slug`), name, install count and source (`owner/repo`), most
 * installed first. Only skills held in a GitHub repository are answered, as
 * an import reads git sources only. `unavailable` when the directory could
 * not be reached or answered something else: the page shows no results.
 */
export const environmentConfigurationSkillSearchRequestSchema = lazySchema(() =>
  z.object({
    query: z.string().min(2).max(200),
    owner: z.string().min(1).max(100).nullable(),
  }),
);
export type EnvironmentConfigurationSkillSearchRequest = z.infer<
  typeof environmentConfigurationSkillSearchRequestSchema
>;

/** One directory result. */
export const environmentSkillSearchResultSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1).max(512),
    name: z.string().min(1).max(256),
    installs: z.number().int().nonnegative(),
    source: z.string().min(1).max(256),
  }),
);
export type EnvironmentSkillSearchResult = z.infer<
  typeof environmentSkillSearchResultSchema
>;

export const environmentConfigurationSkillSearchResponseSchema = lazySchema(
  () =>
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("found"),
        skills: z
          .array(environmentSkillSearchResultSchema)
          .max(ENVIRONMENT_SKILL_SEARCH_MAX_RESULTS),
      }),
      z.object({ outcome: z.literal("unavailable") }),
    ]),
);
export type EnvironmentConfigurationSkillSearchResponse = z.infer<
  typeof environmentConfigurationSkillSearchResponseSchema
>;

export const environmentConfigurationSkillsSearchV10 = defineRpcContract({
  method: "environment.configuration.skills.search",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationSkillSearchRequestSchema,
  responseSchema: environmentConfigurationSkillSearchResponseSchema,
});

// ── builtInSkills.list / read ───────────────────────────────────────────────

const builtInSkillNameSchema = lazySchema(() => z.string().min(1).max(128));
const appReleaseSchema = lazySchema(() => z.string().min(1).max(256));

/**
 * `environment.builtInSkills.list@1.0`: each skill the app on the asked
 * computer ships for the environment it serves, by name and the description
 * its `SKILL.md` gives, with that app's release; `not_served` on a computer
 * that does not serve that environment.
 */
const environmentBuiltInSkillsListRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
const environmentBuiltInSkillsListResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("listed"),
      release: appReleaseSchema,
      skills: z.array(
        z.object({ name: builtInSkillNameSchema, description: z.string() }),
      ),
    }),
    z.object({ outcome: z.literal("not_served") }),
  ]),
);
export type EnvironmentBuiltInSkillsListResponse = z.infer<
  typeof environmentBuiltInSkillsListResponseSchema
>;

export const environmentBuiltInSkillsListV10 = defineRpcContract({
  method: "environment.builtInSkills.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentBuiltInSkillsListRequestSchema,
  responseSchema: environmentBuiltInSkillsListResponseSchema,
});

/**
 * `environment.builtInSkills.read@1.1`: one built-in's files as the app on the
 * asked computer ships them, each path inside the skill's folder with its
 * bytes in standard base64, `SKILL.md` among them, with that app's release
 * and the built-in's fixed id; `not_found` when that app ships no built-in of
 * that name, `not_served` on a computer that does not serve that environment.
 * 1.0 answered without the id.
 *
 * The release travels with the files because the store records the two as
 * one pair: a release from an earlier `list` can belong to an app the
 * computer has since updated, or to another computer. The id is what the
 * store keeps the built-in's changed copy under, whatever its name.
 */
const environmentBuiltInSkillsReadRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    name: builtInSkillNameSchema,
  }),
);
function builtInSkillsReadResponseSchema<Read extends z.ZodRawShape>(
  read: Read,
) {
  return z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("read"),
      ...read,
      release: appReleaseSchema,
      files: z
        .array(
          z.object({ path: artifactManifestPathSchema, content: z.base64() }),
        )
        .refine((files) => files.some((file) => file.path === "SKILL.md"), {
          message: "no SKILL.md",
        }),
    }),
    z.object({ outcome: z.literal("not_found") }),
    z.object({ outcome: z.literal("not_served") }),
  ]);
}
const environmentBuiltInSkillsReadResponseSchema = lazySchema(() =>
  builtInSkillsReadResponseSchema({ id: builtInSkillNameSchema }),
);
export type EnvironmentBuiltInSkillsReadResponse = z.infer<
  typeof environmentBuiltInSkillsReadResponseSchema
>;

export const environmentBuiltInSkillsReadV10 = defineRpcContract({
  method: "environment.builtInSkills.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentBuiltInSkillsReadRequestSchema,
  responseSchema: lazySchema(() => builtInSkillsReadResponseSchema({})),
});

export const environmentBuiltInSkillsReadV11 = defineRpcContract({
  method: "environment.builtInSkills.read",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentBuiltInSkillsReadRequestSchema,
  responseSchema: environmentBuiltInSkillsReadResponseSchema,
});

/**
 * A computer from before ids answers none. A built-in's id is the name it
 * first shipped under, and no built-in was renamed before ids existed, so the
 * id of the one read is the name asked for.
 */
export const environmentBuiltInSkillsReadUpgradeV10ToV11 =
  defineContextualUpgradePath<
    typeof environmentBuiltInSkillsReadV10,
    typeof environmentBuiltInSkillsReadV11
  >({
    from: environmentBuiltInSkillsReadV10.schemaVersion,
    to: environmentBuiltInSkillsReadV11.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: (response, context) => {
      if (response.outcome !== "read") return response;
      if (context === undefined)
        throw new Error(
          "environment.builtInSkills.read 1.0 answers require the request when upgraded to 1.1",
        );
      return { ...response, id: context.request.name };
    },
  });

/** authn's cap on a team policy document, in bytes. */
export const ENVIRONMENT_POLICY_MAX_BYTES = 64 * 1024;

/**
 * `environment.configuration.policy.put@1.0`: authn's `policy` route body, the
 * policy document against the version the editor read (a decimal revision),
 * null to write the first one.
 */
export const environmentConfigurationPolicyPutRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    body: z.string().max(ENVIRONMENT_POLICY_MAX_BYTES),
    policyVersion: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .nullable(),
  }),
);
export type EnvironmentConfigurationPolicyPutRequest = z.infer<
  typeof environmentConfigurationPolicyPutRequestSchema
>;

export const environmentConfigurationPolicyPutV10 = defineRpcContract({
  method: "environment.configuration.policy.put",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationPolicyPutRequestSchema,
  responseSchema: environmentConfigurationWriteResponseSchema,
});

// ── a2aScreeningPolicy.get / .put ───────────────────────────────────────────

/** authn's bound on a team's screening guide, in UTF-8 bytes. */
export const ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES = 16 * 1024;

// No lookbehind: a regex literal with one fails to parse on older WebKit.
const UNPAIRED_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const utf8 = new TextEncoder();

/**
 * A team's screening guide, the Admins' own restrictions a judge reads with
 * every message: not empty (a reset is its own change), within
 * {@link ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES}, with no NUL and no
 * unpaired surrogate, as authn stores it.
 */
export const environmentA2aScreeningGuideSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .refine(
      (guide) =>
        utf8.encode(guide).byteLength <=
        ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES,
      `a screening guide is at most ${ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES} bytes`,
    )
    .refine(
      (guide) => !guide.includes("\u0000") && !UNPAIRED_SURROGATE.test(guide),
      "a screening guide holds storable text",
    ),
);

export const ENVIRONMENT_A2A_SCREENING_MODES = ["human", "auto"] as const;
export type EnvironmentA2aScreeningMode =
  (typeof ENVIRONMENT_A2A_SCREENING_MODES)[number];

/**
 * A team environment's review policy for screened messages to its bots:
 * `human` sends each held message to its Admins, `auto` has the team's judge
 * screen it first. `guide` is null while none is saved. `revision` is a
 * decimal string, `"0"` before any change, and moves only when a change
 * alters the policy.
 */
export const environmentA2aScreeningPolicySchema = lazySchema(() =>
  z.object({
    mode: z.enum(ENVIRONMENT_A2A_SCREENING_MODES),
    guide: environmentA2aScreeningGuideSchema.nullable(),
    revision: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
  }),
);
export type EnvironmentA2aScreeningPolicy = z.infer<
  typeof environmentA2aScreeningPolicySchema
>;

/**
 * `environment.configuration.a2aScreeningPolicy.get@1.0`: authn's
 * `a2a-screening-policy` route, for a current Admin of a team environment.
 */
export const environmentA2aScreeningPolicyGetRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export type EnvironmentA2aScreeningPolicyGetRequest = z.infer<
  typeof environmentA2aScreeningPolicyGetRequestSchema
>;

export const environmentConfigurationA2aScreeningPolicyGetV10 =
  defineRpcContract({
    method: "environment.configuration.a2aScreeningPolicy.get",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: environmentA2aScreeningPolicyGetRequestSchema,
    responseSchema: environmentA2aScreeningPolicySchema,
  });

/** One change; each leaves the other setting as it is. */
export const environmentA2aScreeningPolicyChangeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("mode"),
      mode: z.enum(ENVIRONMENT_A2A_SCREENING_MODES),
    }),
    z.object({
      kind: z.literal("guide"),
      guide: environmentA2aScreeningGuideSchema,
    }),
    z.object({ kind: z.literal("reset_guide") }),
  ]),
);
export type EnvironmentA2aScreeningPolicyChange = z.infer<
  typeof environmentA2aScreeningPolicyChangeSchema
>;

/**
 * `environment.configuration.a2aScreeningPolicy.put@1.0`: one change against
 * the revision the editor read.
 */
export const environmentA2aScreeningPolicyPutRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    revision: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
    change: environmentA2aScreeningPolicyChangeSchema,
  }),
);
export type EnvironmentA2aScreeningPolicyPutRequest = z.infer<
  typeof environmentA2aScreeningPolicyPutRequestSchema
>;

/**
 * Why authn refused a screening policy write: a Personal environment
 * (`team_only`), a change it does not take (`invalid`), an environment, team
 * or seat that no longer resolves (`environment_not_found`), or a session it
 * does not accept (`unauthorized`).
 */
export const ENVIRONMENT_A2A_SCREENING_POLICY_REFUSALS = [
  "team_only",
  "invalid",
  "environment_not_found",
  "unauthorized",
] as const;

/**
 * A put's answer. `saved` with the policy as it now stands; a change that
 * alters nothing saves with the revision unchanged. `stale` when the policy
 * moved since the editor's revision, with the policy as it stands.
 * `forbidden` for a reader who is not a current Admin.
 */
export const environmentA2aScreeningPolicyPutResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("saved"),
      policy: environmentA2aScreeningPolicySchema,
    }),
    z.object({
      outcome: z.literal("stale"),
      current: environmentA2aScreeningPolicySchema,
    }),
    z.object({ outcome: z.literal("forbidden") }),
    z.object({
      outcome: z.literal("refused"),
      reason: z.enum(ENVIRONMENT_A2A_SCREENING_POLICY_REFUSALS),
    }),
  ]),
);
export type EnvironmentA2aScreeningPolicyPutResponse = z.infer<
  typeof environmentA2aScreeningPolicyPutResponseSchema
>;

export const environmentConfigurationA2aScreeningPolicyPutV10 =
  defineRpcContract({
    method: "environment.configuration.a2aScreeningPolicy.put",
    schemaVersion: { major: 1, minor: 0 } as const,
    requestSchema: environmentA2aScreeningPolicyPutRequestSchema,
    responseSchema: environmentA2aScreeningPolicyPutResponseSchema,
  });

// ── environment.plans.* ─────────────────────────────────────────────────────

/**
 * One plan linked into a configuration: the profile it signs in, the harness
 * it is for, its state, and who linked it (`you` when the reader did), null
 * when nobody is on record. Never a token.
 */
export const environmentPlanSchema = lazySchema(() =>
  z.object({
    profileId: z.string().min(1),
    harness: z.string().min(1).max(64),
    status: z.enum(["linked", "pending", "expired", "empty"]),
    linkedBy: z.object({ name: z.string(), you: z.boolean() }).nullable(),
    bindingVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .optional(),
  }),
);
export type EnvironmentPlan = z.infer<typeof environmentPlanSchema>;

export const environmentPlansListRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export type EnvironmentPlansListRequest = z.infer<
  typeof environmentPlansListRequestSchema
>;

export const environmentPlansListResponseSchema = lazySchema(() =>
  z.object({ plans: z.array(environmentPlanSchema) }),
);
export type EnvironmentPlansListResponse = z.infer<
  typeof environmentPlansListResponseSchema
>;

export const environmentPlansListV10 = defineRpcContract({
  method: "environment.plans.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentPlansListRequestSchema,
  responseSchema: lazySchema(() =>
    z.object({
      plans: z.array(environmentPlanSchema.omit({ bindingVersion: true })),
    }),
  ),
});

export const environmentPlansListV11 = defineRpcContract({
  method: "environment.plans.list",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentPlansListRequestSchema,
  responseSchema: environmentPlansListResponseSchema,
});
export const environmentPlansListUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentPlansListV10,
  typeof environmentPlansListV11
>({
  from: environmentPlansListV10.schemaVersion,
  to: environmentPlansListV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

const environmentPlanTargetRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    profileId: z.string().min(1),
  }),
);

/**
 * `environment.plans.unlinkPreview@1.0`: what unlinking a plan stops, for the
 * confirm: the turns running on it on `localHostId`, the serving host (both
 * null when it holds no facts for that configuration), and the names of what
 * keeps working without it.
 */
export const environmentPlansUnlinkPreviewRequestSchema =
  environmentPlanTargetRequestSchema;
export type EnvironmentPlansUnlinkPreviewRequest = z.infer<
  typeof environmentPlansUnlinkPreviewRequestSchema
>;

export const environmentPlansUnlinkPreviewResponseSchema = lazySchema(() =>
  z.object({
    activeTurns: z.number().int().nonnegative().nullable(),
    localHostId: z.string().min(1).nullable(),
    keepsWorking: z.array(z.string()),
  }),
);
export type EnvironmentPlansUnlinkPreviewResponse = z.infer<
  typeof environmentPlansUnlinkPreviewResponseSchema
>;

export const environmentPlansUnlinkPreviewV10 = defineRpcContract({
  method: "environment.plans.unlinkPreview",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentPlansUnlinkPreviewRequestSchema,
  responseSchema: environmentPlansUnlinkPreviewResponseSchema,
});

/** `environment.plans.unlink@1.1`: compare the held binding; `not_linked` has no plan. */
export const environmentPlansUnlinkRequestSchema = lazySchema(() =>
  environmentPlanTargetRequestSchema.extend({
    expectedBindingVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
  }),
);
export type EnvironmentPlansUnlinkRequest = z.infer<
  typeof environmentPlansUnlinkRequestSchema
>;

export const environmentPlansUnlinkResponseSchema = lazySchema(() =>
  z.object({ outcome: z.enum(["unlinked", "forbidden", "not_linked"]) }),
);
export type EnvironmentPlansUnlinkResponse = z.infer<
  typeof environmentPlansUnlinkResponseSchema
>;

export const environmentPlansUnlinkV10 = defineRpcContract({
  method: "environment.plans.unlink",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentPlanTargetRequestSchema,
  responseSchema: environmentPlansUnlinkResponseSchema,
});
export const environmentPlansUnlinkV11 = defineRpcContract({
  method: "environment.plans.unlink",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentPlansUnlinkRequestSchema,
  responseSchema: environmentPlansUnlinkResponseSchema,
});
export const environmentPlansUnlinkUpgradeV10ToV11 = defineUpgradePath<
  typeof environmentPlansUnlinkV10,
  typeof environmentPlansUnlinkV11
>({
  from: environmentPlansUnlinkV10.schemaVersion,
  to: environmentPlansUnlinkV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, expectedBindingVersion: null }),
  upgradeResponse: (response) => response,
});

// ── environment.configuration.guide.* ───────────────────────────────────────

/**
 * A team's agent selection guide, held in its configuration's room.
 * `revision` is the room's opaque version of the text, quoted back by a set.
 */
export const environmentConfigurationGuideGetRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export type EnvironmentConfigurationGuideGetRequest = z.infer<
  typeof environmentConfigurationGuideGetRequestSchema
>;

/**
 * `not_served` on every guide method: the asked host does not serve that
 * environment's room, so the client asks a host that does.
 */
export const environmentConfigurationGuideGetResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("ok"),
      text: z.string(),
      revision: z.string().min(1),
    }),
    z.object({ outcome: z.literal("not_served") }),
  ]),
);
export type EnvironmentConfigurationGuideGetResponse = z.infer<
  typeof environmentConfigurationGuideGetResponseSchema
>;

export const environmentConfigurationGuideGetV10 = defineRpcContract({
  method: "environment.configuration.guide.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationGuideGetRequestSchema,
  responseSchema: environmentConfigurationGuideGetResponseSchema,
});

/**
 * `environment.configuration.guide.get@1.1`: `unset` when the configuration's
 * room holds no guide yet. Agents get the generated default until a host
 * writes it or someone saves one; `revision` is the empty text's, so a `set`
 * quoting it writes the first guide. A `@1.0` caller is answered
 * `not_served` instead, so it asks a host as before (the minor is
 * projection-gated in the registry).
 */
export const environmentConfigurationGuideGetResponseSchemaV11 = lazySchema(
  () =>
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("ok"),
        text: z.string(),
        revision: z.string().min(1),
      }),
      z.object({ outcome: z.literal("not_served") }),
      z.object({ outcome: z.literal("unset"), revision: z.string().min(1) }),
    ]),
);
export type EnvironmentConfigurationGuideGetResponseV11 = z.infer<
  typeof environmentConfigurationGuideGetResponseSchemaV11
>;

export const environmentConfigurationGuideGetV11 = defineRpcContract({
  method: "environment.configuration.guide.get",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentConfigurationGuideGetRequestSchema,
  responseSchema: environmentConfigurationGuideGetResponseSchemaV11,
});

export const environmentConfigurationGuideGetUpgradeV10ToV11 =
  defineUpgradePath<
    typeof environmentConfigurationGuideGetV10,
    typeof environmentConfigurationGuideGetV11
  >({
    from: environmentConfigurationGuideGetV10.schemaVersion,
    to: environmentConfigurationGuideGetV11.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: (response) => response,
  });

/** `set` against the revision read; `conflict` when the text moved since. */
export const environmentConfigurationGuideSetRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    text: z.string(),
    revision: z.string().min(1),
  }),
);
export type EnvironmentConfigurationGuideSetRequest = z.infer<
  typeof environmentConfigurationGuideSetRequestSchema
>;

export const environmentConfigurationGuideSetResponseSchema = lazySchema(() =>
  z.object({ outcome: z.enum(["set", "conflict", "not_served"]) }),
);
export type EnvironmentConfigurationGuideSetResponse = z.infer<
  typeof environmentConfigurationGuideSetResponseSchema
>;

export const environmentConfigurationGuideSetV10 = defineRpcContract({
  method: "environment.configuration.guide.set",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationGuideSetRequestSchema,
  responseSchema: environmentConfigurationGuideSetResponseSchema,
});

/** Back to the default guide. */
export const environmentConfigurationGuideResetRequestSchema = lazySchema(() =>
  z.object({ environmentId: environmentIdSchema }),
);
export type EnvironmentConfigurationGuideResetRequest = z.infer<
  typeof environmentConfigurationGuideResetRequestSchema
>;

export const environmentConfigurationGuideResetResponseSchema = lazySchema(() =>
  z.object({ outcome: z.enum(["reset", "not_served"]) }),
);
export type EnvironmentConfigurationGuideResetResponse = z.infer<
  typeof environmentConfigurationGuideResetResponseSchema
>;

export const environmentConfigurationGuideResetV10 = defineRpcContract({
  method: "environment.configuration.guide.reset",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentConfigurationGuideResetRequestSchema,
  responseSchema: environmentConfigurationGuideResetResponseSchema,
});

// ── environment.history ─────────────────────────────────────────────────────

/**
 * What a history reads about, beyond the item kinds: a secret, a member, the
 * team's plan, the move, and a host's settings. Open, like the item kinds.
 */
export const ENVIRONMENT_HISTORY_SUBJECT_EXTRA_KINDS = [
  "secret",
  "member",
  "plan",
  "move",
  "host_settings",
] as const;

/** The whole configuration's history when `subject` is null. */
export const environmentHistoryRequestSchema = lazySchema(() =>
  z.object({
    environmentId: environmentIdSchema,
    subject: z
      .object({ kind: environmentItemKindSchema, key: z.string().min(1) })
      .nullable(),
  }),
);
export type EnvironmentHistoryRequest = z.infer<
  typeof environmentHistoryRequestSchema
>;

/**
 * One event. `actor` is who did it, `tombstoned` once that person's account
 * is gone (the label is then what remains of them), null for the system;
 * `operation` and `outcome` are open codes.
 */
export const environmentHistoryEntrySchema = lazySchema(() =>
  z.object({
    at: z.number().int().nonnegative(),
    actor: z.object({ label: z.string(), tombstoned: z.boolean() }).nullable(),
    operation: z.string().min(1).max(64),
    outcome: z.string().min(1).max(64),
  }),
);
export type EnvironmentHistoryEntry = z.infer<
  typeof environmentHistoryEntrySchema
>;

/**
 * A computer's Remote access. A current sign-in service reports every
 * computer enabled; the field stays for released apps.
 */
export const environmentHostRemoteAccessSchema = lazySchema(() =>
  z.object({ enabled: z.boolean() }),
);
export type EnvironmentHostRemoteAccess = z.infer<
  typeof environmentHostRemoteAccessSchema
>;

/**
 * How one host of the configuration stands on the subject: `state` an open
 * code with its `reason`, as of `at`, and when the host last reported. Both
 * times are null for a host that has not reported yet; neither is ever
 * filled in for it. `remoteAccess` is null for a sandbox, and absent from an
 * older sign-in service.
 */
export const environmentHistoryHostStateSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    hostName: z.string(),
    state: z.string().min(1).max(32),
    reason: z.string().min(1).max(64).nullable(),
    at: z.number().int().nonnegative().nullable(),
    lastReportedAt: z.number().int().nonnegative().nullable(),
    remoteAccess: environmentHostRemoteAccessSchema.nullable().optional(),
  }),
);
export type EnvironmentHistoryHostState = z.infer<
  typeof environmentHistoryHostStateSchema
>;

/**
 * `entries` newest first; `readerScope` is how much of them this reader may
 * see: `full`, `own` (only the reader's own events), or `status_only` (no
 * entries; the client draws no history). `hostStates` is one row per host of
 * the configuration, for every scope.
 */
export const environmentHistoryResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(environmentHistoryEntrySchema),
    readerScope: z.enum(["full", "own", "status_only"]),
    hostStates: z.array(environmentHistoryHostStateSchema),
  }),
);
export type EnvironmentHistoryResponse = z.infer<
  typeof environmentHistoryResponseSchema
>;

export const environmentHistoryV10 = defineRpcContract({
  method: "environment.history",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentHistoryRequestSchema,
  responseSchema: environmentHistoryResponseSchema,
});
