/**
 * Payload schemas for provider-native MCP / plugins / skills settings.
 * The registry defines the RPCs that carry these payloads.
 *
 * Content is computed host-side from the contract registry (ticket R04) — no
 * probing at `providers.list` time. Enums encode every verification-gate
 * branch so a later gate outcome does not force another protocol PR.
 */
import { z } from "zod";
import { providerIdSchema } from "./provider-ids";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// ── Scope tuple (shared by every native verb) ──────────────────────────────

/** Wire scope is `global | project` only (tech-plan Decision 5). Provider
 * cwd-local files (e.g. kimi-code `.kimi-code/mcp.json`) are host path-contract
 * details, not a third wire scope. */
export const providerNativeScopeSchema = lazySchema(() =>
  z.enum(["global", "project"]),
);
export type ProviderNativeScope = z.infer<typeof providerNativeScopeSchema>;

/**
 * Base object for the scope tuple — kept unrefined so request schemas can
 * `.extend()` it. Apply {@link withProviderNativeScopeInvariant} to each
 * final request schema so the wire enforces:
 * - `scope: "project"` → non-empty `workspaceRoot`
 * - `scope: "global"` → `workspaceRoot: null`
 */
export const providerNativeScopeTupleBaseSchema = lazySchema(() =>
  z.object({
    providerId: providerIdSchema,
    scope: providerNativeScopeSchema,
    workspaceRoot: z.string().nullable(),
  }),
);

/**
 * Shared scope/workspaceRoot invariant used by every nested native context
 * (list query, mutation, auth action/poll). Wire rule:
 * - `scope: "project"` → non-empty `workspaceRoot`
 * - `scope: "global"` → `workspaceRoot: null`
 */
export function refineProviderNativeScope(
  value: { readonly scope?: unknown; readonly workspaceRoot?: unknown },
  ctx: z.RefinementCtx,
): void {
  if (!("scope" in value) || !("workspaceRoot" in value)) {
    return;
  }
  const scope = value.scope;
  const workspaceRoot = value.workspaceRoot;
  if (scope !== "global" && scope !== "project") {
    return;
  }
  if (typeof workspaceRoot !== "string" && workspaceRoot !== null) {
    return;
  }
  if (scope === "project") {
    if (workspaceRoot === null || workspaceRoot.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["workspaceRoot"],
        message: 'scope "project" requires a non-empty workspaceRoot',
      });
    }
    return;
  }
  if (workspaceRoot !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["workspaceRoot"],
      message: 'scope "global" requires workspaceRoot: null',
    });
  }
}

/**
 * Refine any object schema that includes the scope-tuple fields. Applied to
 * final object schemas (and re-used via {@link refineProviderNativeScope} on
 * discriminated unions) so every nested native context rejects invalid
 * scope/workspaceRoot combos at the wire boundary.
 */
export function withProviderNativeScopeInvariant<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
) {
  return schema.superRefine(refineProviderNativeScope);
}

export const providerNativeScopeTupleSchema = lazySchema(() =>
  withProviderNativeScopeInvariant(providerNativeScopeTupleBaseSchema),
);
export type ProviderNativeScopeTuple = z.infer<
  typeof providerNativeScopeTupleSchema
>;

/**
 * Per-account target for Antigravity native MCP / plugins / skills operations.
 * Required by Antigravity on `providers.list@10.16` and
 * `providers.nativeMutate@1.6`; omitted or null for accountless providers.
 */
export const providerNativeAccountSelectorSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("terminal") }),
    z.object({
      kind: z.literal("managed"),
      profileId: z.string().min(1),
    }),
  ]),
);
export type ProviderNativeAccountSelector = z.infer<
  typeof providerNativeAccountSelectorSchema
>;

// ── Native error contract (rides inside additive native result fields) ─────

const providerNativeErrorCodesV11 = [
  "duplicate_name",
  "unsupported_scope",
  "unsupported_action",
  "no_change_detected",
  "external_drift",
  "store_version_unsupported",
  "rollback_failed",
  // The provider's own config could not be READ or PARSED - a malformed
  // `config.yaml`/`config.toml`/`mcp.json`, or an unreadable one.
  //
  // This is a LIST-side failure, unlike every code above it, and it exists
  // because the alternative is worse in both directions. Swallowing the
  // failure into an empty list tells the user "this provider has no MCP
  // servers", which is indistinguishable from the truth and sends them
  // looking for the wrong bug. Letting it reject instead takes down the whole
  // `providers.list` response - native results ride on that call, so one
  // malformed file would empty the entire provider catalog on every poll.
  //
  // A typed result is the only option that scopes the failure to the provider
  // it belongs to. `detail` carries a REDACTED parser message (see
  // `ConfigParseError`, which redacts at construction): parse errors quote the
  // offending source line, which is routinely a credential.
  "config_unreadable",
] as const;

/** The error vocabulary on every published list, mutation and auth line. */
export const providerNativeErrorCodeSchemaV11Preimage = lazySchema(() =>
  z.enum(providerNativeErrorCodesV11),
);

export const providerNativeErrorCodeSchema = lazySchema(() =>
  z.enum([
    ...providerNativeErrorCodesV11,
    "server_not_found",
    "change_shadowed",
  ]),
);
export type ProviderNativeErrorCode = z.infer<
  typeof providerNativeErrorCodeSchema
>;

export const providerNativeErrorResultSchema = lazySchema(() =>
  z.object({
    ok: z.literal(false),
    code: providerNativeErrorCodeSchema,
    detail: z.string().nullable(),
  }),
);
export const providerNativeErrorResultSchemaV11Preimage = lazySchema(() =>
  z.object({
    ok: z.literal(false),
    code: providerNativeErrorCodeSchemaV11Preimage,
    detail: z.string().nullable(),
  }),
);
export type ProviderNativeErrorResult = z.infer<
  typeof providerNativeErrorResultSchema
>;

// ── Capability descriptor (action → scope table) ───────────────────────────

export const providerSettingsTabSchema = lazySchema(() =>
  z.enum([
    "general",
    "env",
    "usage",
    "mcp",
    "plugins",
    "skills",
    "modelProviders",
  ]),
);
export type ProviderSettingsTab = z.infer<typeof providerSettingsTabSchema>;

/**
 * Which provider operations receive Settings → Providers environment
 * overrides. Most harnesses receive them for both their chat process and
 * native configuration operations; an in-process harness can only use them
 * for the latter.
 */
export const providerEnvOverrideScopeSchema = lazySchema(() =>
  z.enum(["harness-and-native-config", "native-config-only"]),
);
export type ProviderEnvOverrideScope = z.infer<
  typeof providerEnvOverrideScopeSchema
>;

export const providerMcpTransportSchema = lazySchema(() =>
  z.enum(["stdio", "http", "sse"]),
);
export type ProviderMcpTransport = z.infer<typeof providerMcpTransportSchema>;

export const providerMcpAuthTypeSchema = lazySchema(() =>
  z.enum(["none", "header", "env", "oauth"]),
);
export type ProviderMcpAuthType = z.infer<typeof providerMcpAuthTypeSchema>;

/**
 * Auth actions the UI may render for this provider. Descriptor-driven so
 * config-only providers never show a fake login button.
 * - `login` / `submitCode` / `logout` / `clearAuth` — standard flows
 * - `forceReauth` — copilot-style "logout" (no clean logout; re-auth only)
 */
export const providerMcpAuthActionSchema = lazySchema(() =>
  z.enum(["login", "submitCode", "logout", "clearAuth", "forceReauth"]),
);
export type ProviderMcpAuthAction = z.infer<typeof providerMcpAuthActionSchema>;

/**
 * Mutation verbs the host will accept for this provider. Cursor has no
 * cli-add/remove (patch + enable/disable only); opencode has CLI add but no
 * remove; kimi is patch-only; etc.
 */
export const providerMcpMutationActionSchema = lazySchema(() =>
  z.enum([
    "add",
    "update",
    "remove",
    "toggleServer",
    "toggleTool",
    "applyRemedy",
  ]),
);
export type ProviderMcpMutationAction = z.infer<
  typeof providerMcpMutationActionSchema
>;

/**
 * How per-tool toggles are persisted.
 * - `native` — provider config fields (opencode tools map, droid lists, kiro
 *   disabledTools, copilot `tools[]` allowlist, kilocode permissions, …)
 * - `store` — Traycer-owned store + session injection (amp, codex; also
 *   grok/kimi when V1 per-tool identity is confirmed)
 * - `degraded-server-level` — V1 fallback: server enable/disable only, tools
 *   grid read-only (grok/kimi until request_permission identity is proven)
 * - `none` — no per-tool control in v1
 */
export const providerMcpPerToolBackingSchema = lazySchema(() =>
  z.enum(["native", "store", "degraded-server-level", "none"]),
);
export type ProviderMcpPerToolBacking = z.infer<
  typeof providerMcpPerToolBackingSchema
>;

/**
 * Where live server status / tool names / schemas come from.
 * - `native` — provider CLI/RPC
 * - `probe` — Traycer MCP client (no-auth / API-key servers only)
 * - `none` — capability unavailable
 */
export const providerMcpDataSourceSchema = lazySchema(() =>
  z.enum(["native", "probe", "none"]),
);
export type ProviderMcpDataSource = z.infer<typeof providerMcpDataSourceSchema>;

/**
 * Write path for server CRUD. Cursor is patch-only; opencode CLI add + patch
 * remove; kimi patch-only (kimi-code has no `mcp` CLI).
 */
export const providerMcpWritePathSchema = lazySchema(() =>
  z.enum(["cli", "patch", "none"]),
);
export type ProviderMcpWritePath = z.infer<typeof providerMcpWritePathSchema>;

/**
 * MCP surface actions that may be advertised with a per-action scope list.
 * Missing/empty scopes means the action is unsupported for that provider.
 */
export const providerMcpCapabilityActionSchema = lazySchema(() =>
  z.enum([
    "list",
    "add",
    "update",
    "remove",
    "toggleServer",
    "toggleTool",
    "discover",
    "auth",
    "applyRemedy",
  ]),
);
export type ProviderMcpCapabilityAction = z.infer<
  typeof providerMcpCapabilityActionSchema
>;

/**
 * OAuth fields to capture on Add when `authTypes` includes `"oauth"`.
 * Declarative per-provider metadata — the renderer shows exactly these
 * fields and no more, replacing a renderer-side provider allowlist.
 */
export const providerMcpOauthFieldSchema = lazySchema(() =>
  z.enum(["clientId", "resource"]),
);
export type ProviderMcpOauthField = z.infer<typeof providerMcpOauthFieldSchema>;

export const providerMcpCapabilitiesSchema = lazySchema(() =>
  z.object({
    transports: z.array(providerMcpTransportSchema),
    authTypes: z.array(providerMcpAuthTypeSchema),
    authActions: z.array(providerMcpAuthActionSchema),
    /**
     * Action → supported scopes table. Empty array means the action is not
     * offered for any scope (UI hides it; host rejects it).
     */
    actionScopes: z.object({
      list: z.array(providerNativeScopeSchema),
      add: z.array(providerNativeScopeSchema),
      update: z.array(providerNativeScopeSchema),
      remove: z.array(providerNativeScopeSchema),
      toggleServer: z.array(providerNativeScopeSchema),
      toggleTool: z.array(providerNativeScopeSchema),
      discover: z.array(providerNativeScopeSchema),
      auth: z.array(providerNativeScopeSchema),
      applyRemedy: z.array(providerNativeScopeSchema).default([]).optional(),
    }),
    addServer: providerMcpWritePathSchema,
    removeServer: providerMcpWritePathSchema,
    updateServer: providerMcpWritePathSchema,
    /**
     * True when the provider's write path genuinely serializes more than one
     * header row (installed-CLI-confirmed repeatable flag, or a config-file
     * headers map). False (default) — the renderer shows exactly one header
     * row with no "Add header" affordance, so no captured row is ever
     * silently dropped by the host.
     */
    supportsMultipleHeaders: z.boolean().default(false).optional(),
    /**
     * OAuth fields to render on Add when `authTypes` includes `"oauth"`.
     * Empty (default) — the provider has no Add-time OAuth field capture
     * (e.g. OAuth completes entirely via a separate login action).
     */
    oauthFields: z.array(providerMcpOauthFieldSchema).default([]).optional(),
    perToolBacking: providerMcpPerToolBackingSchema,
    /**
     * Status dot source. UI labels probe results as connectivity checks, never
     * as "provider CLI is logged in."
     */
    statusSource: providerMcpDataSourceSchema,
    toolsSource: providerMcpDataSourceSchema,
    /**
     * Tool input schemas. Always `probe` or `none` today (universal native
     * negative for instructions; schemas follow the same rule except droid /
     * codex / amp / opencode-family native paths).
     */
    schemasSource: providerMcpDataSourceSchema,
    /** `initialize.instructions` — probe-only for every provider. */
    instructionsSource: z.enum(["probe", "none"]),
    /**
     * True when store-backed enforcement only applies inside Traycer-launched
     * sessions (codex `-c enabled_tools`, amp SDK `enabledTools`). UI shows
     * the "Traycer sessions only" note.
     */
    traycerSessionsOnlyEnforcement: z.boolean(),
    /**
     * V3 ACP fallback: stdio servers are config-management-only (cannot inject
     * over ACP). UI shows a degrade notice when true.
     */
    stdioDegradeNotice: z.boolean(),
    /**
     * OAuth'd servers have no Traycer probe path (wrong OAuth client). Status /
     * names only where a native source exists; hover schemas/instructions omit.
     */
    oauthDegradesToConfigOnly: z.boolean(),
  }),
);
export type ProviderMcpCapabilities = z.infer<
  typeof providerMcpCapabilitiesSchema
>;

/**
 * Plugins add modes.
 * - `cli-source` — install by source string / package ref via CLI
 * - `marketplace` — machine-readable marketplace browse + install
 * - `file-drop` — copy into plugins dir (amp)
 * - `patch` — edit config plugin array (opencode family)
 * - `read-only` — list only; no install button
 */
export const providerPluginsAddModeSchema = lazySchema(() =>
  z.enum(["cli-source", "marketplace", "file-drop", "patch", "read-only"]),
);
export type ProviderPluginsAddMode = z.infer<
  typeof providerPluginsAddModeSchema
>;

export const providerPluginsCapabilityActionSchema = lazySchema(() =>
  z.enum(["list", "add", "remove", "setEnabled"]),
);
export type ProviderPluginsCapabilityAction = z.infer<
  typeof providerPluginsCapabilityActionSchema
>;

export const providerPluginsCapabilitiesSchema = lazySchema(() =>
  z.object({
    addModes: z.array(providerPluginsAddModeSchema),
    /**
     * Machine-readable marketplace listing. False for droid/copilot/qwen
     * (text-only) — UI offers add-by-source instead of browse.
     */
    marketplaceBrowse: z.boolean(),
    /**
     * Action → supported scopes table. Empty array means the action is not
     * offered for any scope.
     */
    actionScopes: z.object({
      list: z.array(providerNativeScopeSchema),
      add: z.array(providerNativeScopeSchema),
      remove: z.array(providerNativeScopeSchema),
      setEnabled: z.array(providerNativeScopeSchema),
    }),
    /**
     * V4 amp: plugins load for CLI `tools list` / `plugins list`, but plugin
     * tools are absent from Traycer `execute()` stream. UI warns when true.
     */
    traycerSessionToolsNotice: z.boolean(),
    /**
     * Only a host that advertises this field promises next-message pickup.
     * Older host capability literals omit it; clients treat absence as false.
     */
    openChatsApplyNextMessage: z.boolean().optional(),
  }),
);
export type ProviderPluginsCapabilities = z.infer<
  typeof providerPluginsCapabilitiesSchema
>;

export const providerSkillsCapabilityActionSchema = lazySchema(() =>
  z.enum([
    "list",
    "add",
    "create",
    "import",
    "remove",
    "inspect",
    "edit",
    "update",
  ]),
);
export type ProviderSkillsCapabilityAction = z.infer<
  typeof providerSkillsCapabilityActionSchema
>;

export const providerSkillsCapabilitiesSchema = lazySchema(() =>
  z.object({
    /**
     * Action → supported scopes table. Empty array means the action is not
     * offered for any scope.
     *
     * `inspect` / `edit` / `update` are the skew gate for the picker/edit
     * composer. They are optional so an older host (or a descriptor that has
     * not advertised them yet) still parses; a GUI seeing no `inspect` uses
     * legacy single-shot `import`. Do not default them - absent is the signal.
     */
    actionScopes: z.object({
      list: z.array(providerNativeScopeSchema),
      add: z.array(providerNativeScopeSchema),
      create: z.array(providerNativeScopeSchema),
      import: z.array(providerNativeScopeSchema),
      remove: z.array(providerNativeScopeSchema),
      inspect: z.array(providerNativeScopeSchema).optional(),
      edit: z.array(providerNativeScopeSchema).optional(),
      update: z.array(providerNativeScopeSchema).optional(),
    }),
  }),
);
export type ProviderSkillsCapabilities = z.infer<
  typeof providerSkillsCapabilitiesSchema
>;

/**
 * Actions the Model Providers tab may offer for a provider's UPSTREAM LLM
 * credentials (OpenCode's `opencode auth login` surface, rendered visually).
 *
 * - `connect` — write a credential (plain API key, or the prompted fields an
 *   advertised method asks for)
 * - `oauth` — run an advertised OAuth method (authorize → callback)
 * - `disconnect` — stop using this provider. Not "delete the API key": for a
 *   config-declared custom provider there may be no stored credential at all,
 *   and the host disables the provider in its config instead. One verb because
 *   it is one user intention; which mechanism serves it is the host's to know.
 * - `createCustom` / `updateCustom` — declare or edit an OpenAI-compatible
 *   provider block (name, base URL, model ids) in the user's OpenCode config.
 *   There is no `removeCustom`: removing one IS disconnecting it, and a second
 *   verb would have let a client remove the block while leaving the provider
 *   enabled.
 *
 * There is deliberately no `list` member and no action→scope table (the shape
 * `mcp`/`plugins`/`skills` use). Listing is what a non-null capability block
 * MEANS - a block that cannot list has nothing to render - and upstream
 * credentials are per-user, so `global`/`project` has no referent here (see
 * the plan's "Scope selector" decision). An action→scope table would have to
 * answer `["global"]` for everything, which reads as a real choice and is not.
 */
export const providerModelProvidersCapabilityActionSchema = lazySchema(() =>
  z.enum(["connect", "oauth", "disconnect", "createCustom", "updateCustom"]),
);
export type ProviderModelProvidersCapabilityAction = z.infer<
  typeof providerModelProvidersCapabilityActionSchema
>;

/**
 * Model Providers tab facts. A non-null block means the provider can LIST its
 * upstream provider catalog; `actions` says which mutations the host will
 * accept on top of that.
 *
 * `actions` is a closed list rather than booleans so the set can grow (a
 * device-code variant, a console-account link) without another field per
 * verb - the same reason `providerMcpCapabilitiesSchema` carries
 * `authActions`. An empty array is a legal, honest state: a read-only catalog
 * (e.g. the CLI version gate allows the list endpoints but not the write
 * ones).
 */
export const providerModelProvidersCapabilitiesSchema = lazySchema(() =>
  z.object({
    actions: z.array(providerModelProvidersCapabilityActionSchema),
  }),
);
export type ProviderModelProvidersCapabilities = z.infer<
  typeof providerModelProvidersCapabilitiesSchema
>;

/**
 * Per-capability facts the UI renders tabs/modals from. Null domain objects
 * mean the tab is unsupported (also reflected in `supportedTabs`).
 */
export const providerNativeCapabilitiesSchema = lazySchema(() =>
  z.object({
    supportedTabs: z.array(providerSettingsTabSchema),
    /**
     * Omitted by older hosts and ordinary contracts, which retain the existing
     * harness-and-native-config behaviour. A non-default value lets the client
     * make the Env tab honest without a provider-id special case.
     */
    envOverrideScope: providerEnvOverrideScopeSchema.optional(),
    mcp: providerMcpCapabilitiesSchema.nullable(),
    plugins: providerPluginsCapabilitiesSchema.nullable(),
    skills: providerSkillsCapabilitiesSchema.nullable(),
    /**
     * Upstream LLM credential management - see
     * `providerModelProvidersCapabilitiesSchema`. Null for every provider that
     * is not the `opencode` module.
     *
     * Required-and-nullable, exactly like its three siblings, rather than
     * `.optional()`: every hop that lands on this shape has to fill it, and
     * required is what makes forgetting fail loudly. Optional would let a missed
     * fill pass type-checking and reach the wire as an absent key, which the
     * whole-object `.catch()` on `providerCliStateSchema` turns into a silently
     * empty capability object - MCP, Plugins and Skills gone with it, for a
     * field nobody set.
     */
    modelProviders: providerModelProvidersCapabilitiesSchema.nullable(),
  }),
);
export type ProviderNativeCapabilities = z.infer<
  typeof providerNativeCapabilitiesSchema
>;

/** Plugin shape before open-chat application, also used by frozen v7–v9. */
export const providerNativeCapabilitiesSchemaBeforeOpenChatPlugins = lazySchema(
  () =>
    providerNativeCapabilitiesSchema.extend({
      plugins: providerPluginsCapabilitiesSchema
        .omit({ openChatsApplyNextMessage: true })
        .nullable(),
    }),
);
export type ProviderNativeCapabilitiesBeforeOpenChatPlugins = z.infer<
  typeof providerNativeCapabilitiesSchemaBeforeOpenChatPlugins
>;

/** Keep list@10.0's MCP descriptor independent of the live remedy capability. */
export const providerNativeCapabilitiesSchemaBeforeMcpRemedies = lazySchema(
  () =>
    providerNativeCapabilitiesSchemaBeforeOpenChatPlugins.extend({
      mcp: providerMcpCapabilitiesSchemaV70.nullable(),
    }),
);

/**
 * Default descriptor for old-host responses / `.catch()` on wire parse.
 * Empty tabs → UI shows only the pre-existing General/Env/Usage surfaces
 * that do not depend on this field.
 */
export const DEFAULT_PROVIDER_NATIVE_CAPABILITIES: ProviderNativeCapabilities =
  {
    supportedTabs: ["general", "env", "usage"],
    mcp: null,
    plugins: null,
    skills: null,
    modelProviders: null,
  };

// ── Transport + auth (write vs masked read) ────────────────────────────────

/** Write-side secret: raw value is accepted on the wire once, never echoed. */
export const providerMcpSecretWriteSchema = lazySchema(() =>
  z.object({
    name: z.string().min(1),
    value: z.string(),
  }),
);
export type ProviderMcpSecretWrite = z.infer<
  typeof providerMcpSecretWriteSchema
>;

/** Read-side secret mask: name + presence only. */
export const providerMcpSecretMaskSchema = lazySchema(() =>
  z.object({
    name: z.string().min(1),
    hasValue: z.boolean(),
  }),
);
export type ProviderMcpSecretMask = z.infer<typeof providerMcpSecretMaskSchema>;

export const providerMcpAuthWriteSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("header"),
      name: z.string().min(1),
      value: z.string(),
      /**
       * Extra repeatable header rows beyond `name`/`value` (the first row).
       * Additive: providers that only serialize one header (most CLIs) ignore
       * it; providers with repeatable `--header` support (Qwen) consume it.
       * Defaults to `[]` so older payloads/providers parse unchanged.
       */
      additionalHeaders: z
        .array(providerMcpSecretWriteSchema)
        .default([])
        .optional(),
    }),
    z.object({
      type: z.literal("env"),
      name: z.string().min(1),
      value: z.string(),
    }),
    z.object({
      type: z.literal("oauth"),
      /**
       * Provider-specific OAuth client identity (Codex `--oauth-client-id`).
       * Additive/optional: null when the provider has no client-id concept or
       * the user left it blank.
       */
      oauthClientId: z.string().nullable().default(null).optional(),
      /**
       * Provider-specific OAuth resource indicator (Codex `--oauth-resource`).
       */
      oauthResource: z.string().nullable().default(null).optional(),
    }),
  ]),
);
export type ProviderMcpAuthWrite = z.infer<typeof providerMcpAuthWriteSchema>;

export const providerMcpAuthReadSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("header"),
      name: z.string().min(1),
      hasValue: z.boolean(),
    }),
    z.object({
      type: z.literal("env"),
      name: z.string().min(1),
      hasValue: z.boolean(),
    }),
    z.object({
      type: z.literal("oauth"),
    }),
  ]),
);
export type ProviderMcpAuthRead = z.infer<typeof providerMcpAuthReadSchema>;

/**
 * Write-side transport (mutate add/update). Secrets may be present; host never
 * echoes them on list responses.
 */
export const providerMcpServerTransportWriteSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("stdio"),
      command: z.string().min(1),
      args: z.array(z.string()),
      env: z.array(providerMcpSecretWriteSchema).nullable(),
    }),
    z.object({
      type: z.literal("http"),
      url: z.string().min(1),
      auth: providerMcpAuthWriteSchema.nullable(),
    }),
    z.object({
      type: z.literal("sse"),
      url: z.string().min(1),
      auth: providerMcpAuthWriteSchema.nullable(),
    }),
  ]),
);
export type ProviderMcpServerTransportWrite = z.infer<
  typeof providerMcpServerTransportWriteSchema
>;

/**
 * Read-side transport (list/discover). Least-privilege: no raw env/headers/
 * argv on the wire — command/url identity only, secrets masked.
 */
export const providerMcpServerTransportReadSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("stdio"),
      command: z.string(),
      env: z.array(providerMcpSecretMaskSchema).nullable(),
    }),
    z.object({
      type: z.literal("http"),
      url: z.string(),
      auth: providerMcpAuthReadSchema.nullable(),
    }),
    z.object({
      type: z.literal("sse"),
      url: z.string(),
      auth: providerMcpAuthReadSchema.nullable(),
    }),
  ]),
);
export type ProviderMcpServerTransportRead = z.infer<
  typeof providerMcpServerTransportReadSchema
>;

// ── MCP list / server row ──────────────────────────────────────────────────

export const providerMcpServerStatusSchema = lazySchema(() =>
  z.enum([
    "connected",
    "disconnected",
    "connecting",
    "needs_auth",
    "error",
    "unknown",
    "config_only",
  ]),
);
export type ProviderMcpServerStatus = z.infer<
  typeof providerMcpServerStatusSchema
>;

/**
 * Claude (and future multi-file) deny provenance for a tool row.
 * - `user` — ~/.claude/settings.json
 * - `shared` — <workspace>/.claude/settings.json
 * - `local` — <workspace>/.claude/settings.local.json
 * Empty when the tool is not denied. Inherited (user/shared) denies lock the
 * row so the UI does not present a no-op local enable toggle.
 */
export const providerMcpToolDenySourceSchema = lazySchema(() =>
  z.enum(["user", "shared", "local"]),
);
export type ProviderMcpToolDenySource = z.infer<
  typeof providerMcpToolDenySourceSchema
>;

/** Tool row published through list@10.2 and nativeMutate@1.1. */
export const providerMcpToolSchemaV101Preimage = lazySchema(() =>
  z.object({
    name: z.string(),
    description: z.string().nullable(),
    /**
     * JSON Schema object for tool input, when known. Null when names-only
     * (native without schemas) or not yet discovered.
     */
    inputSchema: z.record(z.string(), z.unknown()).nullable(),
    enabled: z.boolean(),
    /**
     * True when the tool row is display-only (degraded-server-level backing or
     * OAuth-degraded probe), or when a deny is inherited from a non-local source
     * that a local toggle cannot clear.
     */
    readOnly: z.boolean(),
    /**
     * Sources that currently deny this tool (union). Omitted or empty when the
     * provider has no multi-source deny provenance (Claude is the first consumer).
     * Wire parse defaults missing values to [] via Zod `.default`.
     */
    denySources: z
      .array(providerMcpToolDenySourceSchema)
      .default([])
      .optional(),
  }),
);
export const providerMcpSourceScopeSchema = lazySchema(() =>
  z.enum(["global", "project", "env", "managed", "cloud", "legacy"]),
);
export const providerMcpOriginSchema = lazySchema(() =>
  z.object({
    scope: providerMcpSourceScopeSchema,
    label: z.string(),
    path: z.string().nullable(),
    inherited: z.boolean(),
    editable: z.boolean(),
  }),
);
export type ProviderMcpOrigin = z.infer<typeof providerMcpOriginSchema>;

export const providerMcpCoverageSchema = lazySchema(() =>
  z.object({
    complete: z.boolean(),
    sources: z.array(
      z.object({
        label: z.string(),
        path: z.string().nullable(),
        scope: providerMcpSourceScopeSchema,
        outcome: z.enum([
          "absent",
          "read",
          "rejected",
          "invalid",
          "unsupported",
          "unrefreshed",
        ]),
        reason: z.string().nullable(),
      }),
    ),
  }),
);
export type ProviderMcpCoverage = z.infer<typeof providerMcpCoverageSchema>;

export const providerMcpToolDecidedBySchema = lazySchema(() =>
  z.object({
    pattern: z.string(),
    action: z.enum(["allow", "ask", "deny"]),
    label: z.string(),
    path: z.string().nullable(),
  }),
);
export const providerMcpToolSchema = lazySchema(() =>
  providerMcpToolSchemaV101Preimage.extend({
    decidedBy: providerMcpToolDecidedBySchema
      .nullable()
      .default(null)
      .optional(),
  }),
);
/**
 * Inferred type keeps `denySources` optional so host constructors that do not
 * set Claude provenance need not pass an empty array. Wire parse still
 * materializes `[]` when the field is absent.
 */
export type ProviderMcpTool = z.infer<typeof providerMcpToolSchema>;

/** The MCP row shipped by every list carrier through 10.0 and mutate@1.0. */
export const providerMcpServerSchemaV70Preimage = lazySchema(() =>
  z.object({
    name: z.string(),
    enabled: z.boolean(),
    transport: providerMcpServerTransportReadSchema,
    status: providerMcpServerStatusSchema,
    /**
     * Which plane produced `status` — UI labels probe vs native differently.
     */
    statusSource: providerMcpDataSourceSchema,
    statusDetail: z.string().nullable(),
    tools: z.array(providerMcpToolSchemaV101Preimage),
    /**
     * True while discovery is in-flight; client re-fetches / polls list.
     */
    discoveryPending: z.boolean(),
    /**
     * `initialize.instructions` text when probe-available; null otherwise.
     */
    instructions: z.string().nullable(),
    /**
     * Server is OAuth-gated and Traycer cannot probe it; manage via provider
     * native surface / config only.
     */
    configOnly: z.boolean(),
    /**
     * Stdio server under an ACP provider that cannot inject stdio over ACP
     * (V3 degrade). Config editable; live connect unavailable in-session.
     */
    stdioDegraded: z.boolean(),
  }),
);

export const providerMcpRemedySchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    confirmation: z.string(),
  }),
);
export type ProviderMcpRemedy = z.infer<typeof providerMcpRemedySchema>;

export const providerMcpNoticeSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    tone: z.enum(["info", "warning"]),
    text: z.string().min(1),
    blocking: z.boolean(),
    remedy: providerMcpRemedySchema.nullable(),
  }),
);
export type ProviderMcpNotice = z.infer<typeof providerMcpNoticeSchema>;

export const providerMcpServerSchemaV101Preimage = lazySchema(() =>
  providerMcpServerSchemaV70Preimage.extend({
    remedy: providerMcpRemedySchema.nullable().default(null).optional(),
    enableConfirmation: providerMcpRemedySchema
      .nullable()
      .default(null)
      .optional(),
  }),
);
export const providerMcpServerSchema = lazySchema(() =>
  providerMcpServerSchemaV101Preimage.extend({
    tools: z.array(providerMcpToolSchema),
    origin: providerMcpOriginSchema.nullable().default(null).optional(),
  }),
);
const discoveryServerSchema = lazySchema(() =>
  providerMcpServerSchema.extend({
    // A host listing shared by providers. Null while discovery cannot start.
    discoveryId: z.string().nullable().optional(),
  }),
);
export type ProviderMcpServer = z.infer<typeof discoveryServerSchema>;

// ── Plugins / skills rows ──────────────────────────────────────────────────

export const providerPluginSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    version: z.string().nullable(),
    enabled: z.boolean(),
    source: z.string().nullable(),
    /**
     * True when the plugin is listed but cannot be toggled/removed in v1
     * (read-only tab).
     */
    readOnly: z.boolean(),
    /**
     * Plugin description, when the provider's listing exposes one. Additive:
     * defaults to null for providers that don't populate it yet.
     */
    description: z.string().nullable().default(null).optional(),
    /**
     * Human-facing name from the provider's own manifest ("PDF", "Default
     * templates") where `name` is the install id ("pdf", "openai-templates").
     * Additive; renderers fall back to `name`.
     */
    displayName: z.string().nullable().default(null).optional(),
    /**
     * The provider ships artwork for this plugin AND the file is present on
     * disk. A presence flag, not the image: icons are fetched one at a time
     * through the `pluginIcon` list arm, because the rows carry megabytes of
     * PNG in aggregate and this listing is re-fetched on a 30s staleTime.
     * Renderers that see `false` skip the round trip and draw their fallback.
     */
    hasIcon: z.boolean().default(false).optional(),
    /**
     * The provider ships a SEPARATE dark-theme asset for this plugin.
     *
     * Rare (3 of 13 on a stock Codex install). It exists so renderers only vary
     * their icon request by theme where the answer actually differs: without it,
     * flipping theme would miss the cache for every row and re-fetch the whole
     * ~900 KB set to receive identical bytes.
     */
    hasDarkIcon: z.boolean().default(false).optional(),
  }),
);
export type ProviderPlugin = z.infer<typeof providerPluginSchema>;

/**
 * Which theme variant of a plugin icon to resolve. Hosts fall back to the
 * light asset when a plugin ships no dark one, so `dark` is always answerable.
 */
export const providerPluginIconThemeSchema = lazySchema(() =>
  z.enum(["light", "dark"]),
);
export type ProviderPluginIconTheme = z.infer<
  typeof providerPluginIconThemeSchema
>;

/**
 * One plugin's artwork, inlined as a `data:` URI.
 *
 * A data URI rather than a path or a `file://` URL because BOTH of the other
 * shapes are unreachable from the renderer: desktop CSP is
 * `img-src 'self' data: blob: https:` (no `file:`), the `app://` handler is
 * sealed to the renderer bundle, and a host-local path renders nothing at all
 * against a REMOTE host - which is a shipped, paid mode here. Bytes over the
 * existing websocket work identically for local and remote.
 */
export const providerPluginIconSchema = lazySchema(() =>
  z.object({
    /** `data:<mime>;base64,<bytes>`, or null when unreadable/absent/oversized. */
    dataUri: z.string().nullable(),
    /** Why there is no icon, for logs. Not surfaced as an error state. */
    error: z.string().nullable(),
  }),
);
export type ProviderPluginIcon = z.infer<typeof providerPluginIconSchema>;

export const providerSkillSourceBadgeSchema = lazySchema(() =>
  z.enum(["shared", "provider", "plugin", "managed"]),
);
export type ProviderSkillSourceBadge = z.infer<
  typeof providerSkillSourceBadgeSchema
>;

/** Skill rows through list@10.21 and in all mutation responses. */
const providerSkillSchemaV1021Preimage = lazySchema(() =>
  z.object({
    name: z.string(),
    description: z.string().nullable(),
    path: z.string(),
    source: providerSkillSourceBadgeSchema,
    /**
     * Provenance display line ("Imported from <source>"). Omitted or null when
     * the skill was authored locally or has no recorded origin.
     */
    origin: z.string().nullable().optional(),
    /**
     * True when a foreign real directory occupies a would-be link target.
     * Omitted means this is not a conflict row.
     */
    conflict: z.boolean().optional(),
  }),
);
/** Opaque identity supplied by a host that can verify the listed folder. */
export const providerSkillRemovalIdSchema = lazySchema(() =>
  z.string().regex(/^[0-9a-f]{64}$/),
);

export const providerSkillSchema = lazySchema(() =>
  providerSkillSchemaV1021Preimage.extend({
    removalId: providerSkillRemovalIdSchema.optional(),
  }),
);
export type ProviderSkill = z.infer<typeof providerSkillSchema>;

/**
 * Frozen skill row as of the `providers.list@7.0` cut. Live
 * {@link providerSkillSchema} grew `origin` / `conflict`; v7.0 must not.
 */
export const providerSkillSchemaV70Preimage = lazySchema(() =>
  z.object({
    name: z.string(),
    description: z.string().nullable(),
    path: z.string(),
    source: providerSkillSourceBadgeSchema,
  }),
);
export type ProviderSkillV70Preimage = z.infer<
  typeof providerSkillSchemaV70Preimage
>;

export const providerSkillInspectCandidateSchema = lazySchema(() =>
  z.object({
    name: z.string().min(1),
    description: z.string().nullable(),
    relPath: z.string().min(1),
    installed: z.boolean(),
  }),
);
export type ProviderSkillInspectCandidate = z.infer<
  typeof providerSkillInspectCandidateSchema
>;

export const providersSkillsInspectResultSchema = lazySchema(() =>
  z.object({
    token: z.string().min(1),
    commitSha: z.string().min(1),
    candidates: z.array(providerSkillInspectCandidateSchema),
  }),
);
export type ProvidersSkillsInspectResult = z.infer<
  typeof providersSkillsInspectResultSchema
>;

// ── Mutation action payloads ───────────────────────────────────────────────

export const providersMcpMutateActionSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.object({
      action: z.literal("add"),
      name: z.string().min(1),
      transport: providerMcpServerTransportWriteSchema,
    }),
    z.object({
      action: z.literal("update"),
      name: z.string().min(1),
      transport: providerMcpServerTransportWriteSchema,
    }),
    z.object({
      action: z.literal("remove"),
      name: z.string().min(1),
    }),
    z.object({
      action: z.literal("toggleServer"),
      name: z.string().min(1),
      enabled: z.boolean(),
    }),
    z.object({
      action: z.literal("toggleTool"),
      serverName: z.string().min(1),
      toolName: z.string().min(1),
      enabled: z.boolean(),
    }),
    z.object({
      action: z.literal("applyRemedy"),
      remedyId: z.string().min(1),
    }),
  ]),
);
export type ProvidersMcpMutateAction = z.infer<
  typeof providersMcpMutateActionSchema
>;

export const providersPluginsMutateActionSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.object({
      action: z.literal("add"),
      /**
       * Source string: npm/path/git/`plugin@marketplace`/local path depending
       * on provider add mode.
       */
      source: z.string().min(1),
    }),
    z.object({
      action: z.literal("remove"),
      id: z.string().min(1),
    }),
    z.object({
      action: z.literal("setEnabled"),
      id: z.string().min(1),
      enabled: z.boolean(),
    }),
  ]),
);
export type ProvidersPluginsMutateAction = z.infer<
  typeof providersPluginsMutateActionSchema
>;

export const providersSkillsMutateActionSchema = lazySchema(() =>
  z
    .discriminatedUnion("action", [
      z.object({
        action: z.literal("add"),
        /**
         * Absolute path to a local skill directory (or SKILL.md file) to copy
         * into the shared or provider-native root.
         */
        sourcePath: z.string().min(1),
        /**
         * When true, write under the provider-native root; otherwise the shared
         * `~/.agents/skills` root.
         */
        providerScoped: z.boolean(),
      }),
      z.object({
        action: z.literal("create"),
        /** Skill directory / frontmatter name (host validates name pattern). */
        name: z.string().min(1),
        description: z.string(),
        body: z.string(),
        /**
         * When true, write under the provider-native root; otherwise the shared
         * `~/.agents/skills` root.
         */
        providerScoped: z.boolean(),
      }),
      z.object({
        action: z.literal("import"),
        /**
         * File, URL, or directory depending on provider (e.g. copilot
         * `skill add`).
         */
        source: z.string().min(1),
        /**
         * When true, write under the provider-native root; otherwise the shared
         * `~/.agents/skills` root. Copilot CLI install is used only when
         * provider-scoped (its store is inherently provider-native).
         */
        providerScoped: z.boolean(),
        /**
         * Inspect-session token from a prior `inspect`. Omitted on the legacy
         * single-shot import path.
         */
        token: z.string().min(1).optional(),
        /**
         * Candidate names selected in the picker. Omitted on the legacy
         * single-shot import path.
         */
        names: z.array(z.string().min(1)).optional(),
      }),
      z.object({
        action: z.literal("inspect"),
        /**
         * File, URL, `owner/repo`, tree URL, or `npx skills add …` wrapper.
         */
        source: z.string().min(1),
        /**
         * Dest-root scope used to mark candidates `installed`. Same axis as
         * the mutation envelope's `scope`.
         */
        scope: providerNativeScopeSchema,
      }),
      z.object({
        action: z.literal("edit"),
        path: z.string().min(1),
        /** SHA-256 of the exact SKILL.md text the editor loaded. */
        expectedHash: z.string().regex(/^[0-9a-f]{64}$/),
        name: z.string().min(1),
        description: z.string(),
        body: z.string(),
      }),
      z.object({
        action: z.literal("update"),
        name: z.string().min(1),
        path: z.string().min(1),
        /**
         * Required to clobber local edits (canon hash ≠ recorded
         * `installedHash`). Omitted / false is a dry check that must not write.
         */
        confirm: z.boolean().optional(),
      }),
      z.object({
        action: z.literal("remove"),
        name: z.string().min(1),
        path: z.string().min(1),
      }),
    ])
    .superRefine((value, ctx) => {
      if (value.action !== "import") return;
      if ((value.token === undefined) === (value.names === undefined)) return;
      ctx.addIssue({
        code: "custom",
        path: value.token === undefined ? ["token"] : ["names"],
        message: "token and names must be provided together",
      });
    }),
);
export type ProvidersSkillsMutateAction = z.infer<
  typeof providersSkillsMutateActionSchema
>;

// ── Carrier payloads: list (providers.list@3.1) ────────────────────────────

/**
 * Native list query folded onto `providers.list@3.1` as `native`.
 * Nested discriminant is fine; the top-level request stays an object.
 * Scope/workspaceRoot invariant applied via shared refinement (union arms
 * cannot individually be ZodEffects under discriminatedUnion).
 */
export const nativeListQuerySchema = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("mcp"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
      }),
      z.object({
        kind: z.literal("plugins"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
      }),
      z.object({
        kind: z.literal("skills"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
      }),
      z.object({
        kind: z.literal("mcpDiscover"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
        /**
         * When true, bypass the discovery cache and re-probe / re-query native.
         */
        forceRefresh: z.boolean(),
      }),
      /**
       * One plugin's artwork, addressed BY ID rather than by a path taken from
       * the `plugins` row. The host re-resolves the file from its own walk, so
       * no client-supplied filesystem path is ever opened - the same reason
       * `assertRemovableSkill` re-lists instead of trusting the row it was
       * handed. Split off `plugins` so the megabyte-scale bytes are not re-sent
       * on that list's 30s refetch.
       */
      z.object({
        kind: z.literal("pluginIcon"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        pluginId: z.string().min(1),
        theme: providerPluginIconThemeSchema,
      }),
    ])
    .superRefine(refineProviderNativeScope),
);
export type NativeListQuery = z.infer<typeof nativeListQuerySchema>;

/**
 * `providers.list@10.16` native query: adds optional per-account targeting so
 * account-scoped providers (Antigravity) never fall through to an implicit
 * Terminal account. Frozen `@7.0..@10.15` lines keep `nativeListQuerySchema`.
 */
export const nativeListQuerySchemaV1016 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("mcp"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        account: providerNativeAccountSelectorSchema.nullable().optional(),
      }),
      z.object({
        kind: z.literal("plugins"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        account: providerNativeAccountSelectorSchema.nullable().optional(),
      }),
      z.object({
        kind: z.literal("skills"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        account: providerNativeAccountSelectorSchema.nullable().optional(),
      }),
      z.object({
        kind: z.literal("mcpDiscover"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
        forceRefresh: z.boolean(),
        account: providerNativeAccountSelectorSchema.nullable().optional(),
      }),
      z.object({
        kind: z.literal("pluginIcon"),
        providerId: providerIdSchema,
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        pluginId: z.string().min(1),
        theme: providerPluginIconThemeSchema,
        account: providerNativeAccountSelectorSchema.nullable().optional(),
      }),
    ])
    .superRefine(refineProviderNativeScope),
);
export type NativeListQueryV1016 = z.infer<typeof nativeListQuerySchemaV1016>;

const nativeListSuccessResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcp"),
      servers: z.array(providerMcpServerSchema),
      notices: z.array(providerMcpNoticeSchema).default([]).optional(),
      coverage: providerMcpCoverageSchema.nullable().default(null).optional(),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("plugins"),
      plugins: z.array(providerPluginSchema),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("skills"),
      skills: z.array(providerSkillSchemaV1021Preimage),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcpDiscover"),
      server: providerMcpServerSchema,
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("pluginIcon"),
      icon: providerPluginIconSchema,
    }),
  ]),
);

export const nativeListResultSchema = lazySchema(() =>
  z.union([nativeListSuccessResultSchema, providerNativeErrorResultSchema]),
);
export type NativeListResult = z.infer<typeof nativeListResultSchema>;

function nativeListResultWithReadOnly<
  Skill extends z.ZodType,
  Server extends z.ZodType,
>(skill: Skill, server: Server) {
  const success = z.discriminatedUnion("kind", [
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcp"),
      servers: z.array(server),
      notices: z.array(providerMcpNoticeSchema).default([]).optional(),
      coverage: providerMcpCoverageSchema.nullable().default(null).optional(),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("plugins"),
      plugins: z.array(providerPluginSchema),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("skills"),
      skills: z.array(skill),
      /**
       * True when the selected account's runtime offers read-only skill listing
       * (e.g. Antigravity's legacy `agy_acp_server` runtime).
       */
      readOnly: z.boolean().optional(),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcpDiscover"),
      server,
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("pluginIcon"),
      icon: providerPluginIconSchema,
    }),
  ]);
  return z.union([success, providerNativeErrorResultSchema]);
}

export const nativeListResultSchemaV1016 = lazySchema(() =>
  nativeListResultWithReadOnly(
    providerSkillSchemaV1021Preimage,
    providerMcpServerSchema,
  ),
);
export type NativeListResultV1016 = z.infer<typeof nativeListResultSchemaV1016>;

export const nativeListResultSchemaV1022 = lazySchema(() =>
  nativeListResultWithReadOnly(providerSkillSchema, providerMcpServerSchema),
);
export const nativeListResultSchemaV1025 = lazySchema(() =>
  nativeListResultWithReadOnly(providerSkillSchema, discoveryServerSchema),
);
export type NativeListResultV1022 = z.infer<typeof nativeListResultSchemaV1022>;

/** MCP result published on list@10.1 and 10.2, before origin and coverage. */
export const nativeListResultSchemaV101Preimage = lazySchema(() =>
  z.union([
    z.discriminatedUnion("kind", [
      z.object({
        ok: z.literal(true),
        kind: z.literal("mcp"),
        servers: z.array(providerMcpServerSchemaV101Preimage),
        notices: z.array(providerMcpNoticeSchema).default([]).optional(),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("plugins"),
        plugins: z.array(providerPluginSchema),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("skills"),
        skills: z.array(providerSkillSchemaV1021Preimage),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("mcpDiscover"),
        server: providerMcpServerSchemaV101Preimage,
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("pluginIcon"),
        icon: providerPluginIconSchema,
      }),
    ]),
    providerNativeErrorResultSchemaV11Preimage,
  ]),
);

/** MCP arms before remedies; used by every released list carrier. */
export const nativeListResultSchemaBeforeMcpRemedies = lazySchema(() =>
  z.union([
    z.discriminatedUnion("kind", [
      z.object({
        ok: z.literal(true),
        kind: z.literal("mcp"),
        servers: z.array(providerMcpServerSchemaV70Preimage),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("plugins"),
        plugins: z.array(providerPluginSchema),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("skills"),
        skills: z.array(providerSkillSchemaV1021Preimage),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("mcpDiscover"),
        server: providerMcpServerSchemaV70Preimage,
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("pluginIcon"),
        icon: providerPluginIconSchema,
      }),
    ]),
    providerNativeErrorResultSchemaV11Preimage,
  ]),
);

/**
 * Frozen list result as of the `providers.list@7.0` cut. Live
 * {@link nativeListResultSchema} grew `origin` / `conflict` on skill rows;
 * v7.0 must not. MCP rows are pinned too: remedies and enable confirmation
 * opened only on list@10.1. The remaining arms have not grown.
 */
const nativeListSuccessResultSchemaV70Preimage = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcp"),
      servers: z.array(providerMcpServerSchemaV70Preimage),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("plugins"),
      plugins: z.array(providerPluginSchema),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("skills"),
      skills: z.array(providerSkillSchemaV70Preimage),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcpDiscover"),
      server: providerMcpServerSchemaV70Preimage,
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("pluginIcon"),
      icon: providerPluginIconSchema,
    }),
  ]),
);

export const nativeListResultSchemaV70Preimage = lazySchema(() =>
  z.union([
    nativeListSuccessResultSchemaV70Preimage,
    providerNativeErrorResultSchemaV11Preimage,
  ]),
);
export type NativeListResultV70Preimage = z.infer<
  typeof nativeListResultSchemaV70Preimage
>;

// ── Carrier payloads: mutate (providers.setEnabled@2.1) ────────────────────

/**
 * Native mutation folded onto `providers.setEnabled@2.1` as `native`.
 * Runtime XOR with classic `enabled` is enforced on the request envelope.
 * Scope/workspaceRoot invariant via shared refinement.
 */
export const nativeMutationSchema = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("mcp"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        mutation: providersMcpMutateActionSchema,
      }),
      z.object({
        kind: z.literal("plugins"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        mutation: providersPluginsMutateActionSchema,
      }),
      z.object({
        kind: z.literal("skills"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        mutation: providersSkillsMutateActionSchema,
      }),
    ])
    .superRefine((value, ctx) => {
      refineProviderNativeScope(value, ctx);
      if (
        value.kind === "skills" &&
        value.mutation.action === "inspect" &&
        value.mutation.scope !== value.scope
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["mutation", "scope"],
          message: "inspect scope must match the mutation scope",
        });
      }
    }),
);
export type NativeMutation = z.infer<typeof nativeMutationSchema>;

/**
 * `providers.nativeMutate@1.3`'s `promoteToPersonal`: an MCP server or skill
 * that a CLI or an agent added to this host's native config shows as local, and
 * the person's "Add to Personal" uploads it to their Personal environment so
 * every host gets it. Never uploaded without that click. Named by the native
 * entry's name at its scope, as the remove action names it; the answer is the
 * resulting collection of `entryKind`, the same `mcp` or `skills` success arm
 * the other actions answer.
 *
 * Its own arm rather than an action inside the `mcp` and `skills` arms, so the
 * released request (`nativeMutationSchema`, shared by v1.1 and v1.2) is not
 * widened: a v1.2 host re-parses a v1.3 request onto v1.2 and this arm fails
 * that parse rather than being dropped. A client names that refusal with the
 * floor `PROMOTE_TO_PERSONAL_REQUIRED_HOST_VERSION`.
 */
export const nativePromoteToPersonalMutationSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("promoteToPersonal"),
      entryKind: z.enum(["mcp", "skills"]),
      scope: providerNativeScopeSchema,
      workspaceRoot: z.string().nullable(),
      name: z.string().min(1),
    })
    .superRefine((value, ctx) => {
      refineProviderNativeScope(value, ctx);
    }),
);
export type NativePromoteToPersonalMutation = z.infer<
  typeof nativePromoteToPersonalMutationSchema
>;

/** The v1.3 mutation: every v1.2 arm plus `promoteToPersonal`. */
export const nativeMutationSchemaV12 = lazySchema(() =>
  z.union([nativeMutationSchema, nativePromoteToPersonalMutationSchema]),
);
export type NativeMutationV12 = z.infer<typeof nativeMutationSchemaV12>;

/**
 * `@1.3`'s arm plus `intentOperationId`, the app's `mcp_promote` intent or null; read
 * only for `mcp`. Null, and every `@1.3` or `@1.4` caller, takes the path without one.
 */
export const nativePromoteToPersonalMutationSchemaV15 = lazySchema(() =>
  nativePromoteToPersonalMutationSchema.safeExtend({
    intentOperationId: z.uuid().nullable().default(null),
  }),
);
export type NativePromoteToPersonalMutationV15 = z.infer<
  typeof nativePromoteToPersonalMutationSchemaV15
>;

/** The v1.5 mutation: every v1.2 arm plus the v1.5 `promoteToPersonal`. */
export const nativeMutationSchemaV15 = lazySchema(() =>
  z.union([nativeMutationSchema, nativePromoteToPersonalMutationSchemaV15]),
);
export type NativeMutationV15 = z.infer<typeof nativeMutationSchemaV15>;

const providersMcpMutateActionSchemaV10Preimage = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.object({
      action: z.literal("add"),
      name: z.string().min(1),
      transport: providerMcpServerTransportWriteSchema,
    }),
    z.object({
      action: z.literal("update"),
      name: z.string().min(1),
      transport: providerMcpServerTransportWriteSchema,
    }),
    z.object({ action: z.literal("remove"), name: z.string().min(1) }),
    z.object({
      action: z.literal("toggleServer"),
      name: z.string().min(1),
      enabled: z.boolean(),
    }),
    z.object({
      action: z.literal("toggleTool"),
      serverName: z.string().min(1),
      toolName: z.string().min(1),
      enabled: z.boolean(),
    }),
  ]),
);

/** Request preimage for the released nativeMutate@1.0 carrier. */
export const nativeMutationSchemaV10Preimage = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("mcp"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        mutation: providersMcpMutateActionSchemaV10Preimage,
      }),
      z.object({
        kind: z.literal("plugins"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        mutation: providersPluginsMutateActionSchema,
      }),
      z.object({
        kind: z.literal("skills"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        mutation: providersSkillsMutateActionSchema,
      }),
    ])
    .superRefine((value, ctx) => {
      refineProviderNativeScope(value, ctx);
      if (
        value.kind === "skills" &&
        value.mutation.action === "inspect" &&
        value.mutation.scope !== value.scope
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["mutation", "scope"],
          message: "inspect scope must match the mutation scope",
        });
      }
    }),
);

const nativeMutationSuccessResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      ok: z.literal(true),
      kind: z.literal("mcp"),
      servers: z.array(providerMcpServerSchema),
      notices: z.array(providerMcpNoticeSchema).default([]).optional(),
      coverage: providerMcpCoverageSchema.nullable().default(null).optional(),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("plugins"),
      plugins: z.array(providerPluginSchema),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("skills"),
      skills: z.array(providerSkillSchemaV1021Preimage),
    }),
    z.object({
      ok: z.literal(true),
      kind: z.literal("skillsInspect"),
      ...providersSkillsInspectResultSchema.shape,
    }),
  ]),
);

export const nativeMutationResultSchema = lazySchema(() =>
  z.union([nativeMutationSuccessResultSchema, providerNativeErrorResultSchema]),
);
export type NativeMutationResult = z.infer<typeof nativeMutationResultSchema>;

/**
 * A mutation's refusal codes on `providers.nativeMutate@1.4`: the native
 * vocabulary plus `environment_mismatch`, a write whose
 * `expectedEnvironmentId` is not the environment this host serves when it
 * writes.
 */
export const providerNativeMutateErrorCodeSchema = lazySchema(() =>
  z.enum([
    ...providerNativeErrorCodesV11,
    "server_not_found",
    "change_shadowed",
    "environment_mismatch",
  ]),
);
export type ProviderNativeMutateErrorCode = z.infer<
  typeof providerNativeMutateErrorCodeSchema
>;

/** Mutation result on `providers.nativeMutate@1.4`. */
export const nativeMutationResultSchemaV14 = lazySchema(() =>
  z.union([
    nativeMutationSuccessResultSchema,
    z.object({
      ok: z.literal(false),
      code: providerNativeMutateErrorCodeSchema,
      detail: z.string().nullable(),
    }),
  ]),
);
export type NativeMutationResultV14 = z.infer<
  typeof nativeMutationResultSchemaV14
>;

/**
 * `@1.4`'s codes plus seven only the `promoteToPersonal` arm answers, with a null
 * `detail` and never to a `@1.4` or older caller. `needs_grant`: a null intent and a
 * null executable-write grant; the arm's other refusals stay `unsupported_action`.
 */
export const providerNativeMutateErrorCodeSchemaV15 = lazySchema(() =>
  z.enum([
    ...providerNativeMutateErrorCodeSchema.options,
    "needs_connection",
    "upload_refused",
    "needs_grant",
    "environment_not_served",
    "not_global_scope",
    "bound_to_this_computer",
    "invalid_entry",
  ]),
);
export type ProviderNativeMutateErrorCodeV15 = z.infer<
  typeof providerNativeMutateErrorCodeSchemaV15
>;

export const nativeMutationResultSchemaV15 = lazySchema(() =>
  z.union([
    nativeMutationSuccessResultSchema,
    z.object({
      ok: z.literal(false),
      code: providerNativeMutateErrorCodeSchemaV15,
      detail: z.string().nullable(),
    }),
  ]),
);
export type NativeMutationResultV15 = z.infer<
  typeof nativeMutationResultSchemaV15
>;

/** MCP mutation result published on nativeMutate@1.1. */
export const nativeMutationResultSchemaV11Preimage = lazySchema(() =>
  z.union([
    z.discriminatedUnion("kind", [
      z.object({
        ok: z.literal(true),
        kind: z.literal("mcp"),
        servers: z.array(providerMcpServerSchemaV101Preimage),
        notices: z.array(providerMcpNoticeSchema).default([]).optional(),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("plugins"),
        plugins: z.array(providerPluginSchema),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("skills"),
        skills: z.array(providerSkillSchemaV1021Preimage),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("skillsInspect"),
        ...providersSkillsInspectResultSchema.shape,
      }),
    ]),
    providerNativeErrorResultSchemaV11Preimage,
  ]),
);

/** Response preimage for the released nativeMutate@1.0 carrier. */
export const nativeMutationResultSchemaV10Preimage = lazySchema(() =>
  z.union([
    z.discriminatedUnion("kind", [
      z.object({
        ok: z.literal(true),
        kind: z.literal("mcp"),
        servers: z.array(providerMcpServerSchemaV70Preimage),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("plugins"),
        plugins: z.array(providerPluginSchema),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("skills"),
        skills: z.array(providerSkillSchemaV1021Preimage),
      }),
      z.object({
        ok: z.literal(true),
        kind: z.literal("skillsInspect"),
        ...providersSkillsInspectResultSchema.shape,
      }),
    ]),
    providerNativeErrorResultSchemaV11Preimage,
  ]),
);

// ── Carrier payloads: MCP auth (mcpAuth / awaitMcpAuth) ─────

/**
 * Full MCP auth action set. Sent by `providers.mcpAuth`.
 * Server context uses `workspaceRoot` (same scope-tuple field as list/mutate).
 * Scope/workspaceRoot invariant via shared refinement.
 */
export const nativeAuthActionSchema = lazySchema(() =>
  z
    .discriminatedUnion("action", [
      z.object({
        action: z.literal("login"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
      }),
      z.object({
        action: z.literal("submitCode"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
        code: z.string().min(1),
      }),
      z.object({
        action: z.literal("logout"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
      }),
      z.object({
        action: z.literal("clearAuth"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
      }),
      z.object({
        action: z.literal("forceReauth"),
        scope: providerNativeScopeSchema,
        workspaceRoot: z.string().nullable(),
        serverName: z.string().min(1),
      }),
    ])
    .superRefine(refineProviderNativeScope),
);
export type NativeAuthAction = z.infer<typeof nativeAuthActionSchema>;

/**
 * Bounded status-poll context for `providers.awaitMcpAuth`.
 * Never a long poll — host pending-auth registry (R02) owns concurrency;
 * this schema only supports repeated bounded polls returning a status.
 */
export const nativeAuthPollContextSchema = lazySchema(() =>
  withProviderNativeScopeInvariant(
    z.object({
      scope: providerNativeScopeSchema,
      workspaceRoot: z.string().nullable(),
      serverName: z.string().min(1),
    }),
  ),
);
export type NativeAuthPollContext = z.infer<typeof nativeAuthPollContextSchema>;

/**
 * Login (and forceReauth) result variants:
 * - `authorizationUrl` — open in browser, then poll awaitLogin
 * - `pendingInstruction` — show user-facing text (e.g. kimi log-tail path)
 * - `pending` — auth still in flight (bounded poll status)
 * - `done` — completed synchronously (or logout/clear/submitCode success)
 * - `unsupported` — provider/server cannot perform this action
 */
export const nativeAuthResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("authorizationUrl"),
      authorizationUrl: z.string(),
    }),
    z.object({
      kind: z.literal("pendingInstruction"),
      instruction: z.string(),
    }),
    z.object({
      kind: z.literal("pending"),
    }),
    z.object({
      kind: z.literal("done"),
    }),
    z.object({
      kind: z.literal("unsupported"),
      reason: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("error"),
      code: providerNativeErrorCodeSchemaV11Preimage,
      detail: z.string().nullable(),
    }),
  ]),
);
export type NativeAuthResult = z.infer<typeof nativeAuthResultSchema>;

// ── Model providers (upstream LLM credential connect) ──────────────────────
//
// The payloads behind the `modelProviders` tab: the visual layer of
// `opencode auth login`. These ride the four dedicated
// `providers.*ModelProvider*` methods on the optional-capability channel (see
// `provider-schemas.ts`), never a released carrier.
//
// Everything below is a FROZEN COPY of the shape the upstream server
// advertises, not a re-export of the vendored SDK's generated types. The wire
// contract has to stay put across SDK pin bumps: a regenerated type that
// renames a field or widens a union would otherwise silently redefine what
// released clients decode. The host adapts SDK → these schemas at its own
// boundary, and an SDK shape this contract cannot express is a deliberate
// protocol change, not an automatic one.

/**
 * Conditional display rule for a prompt: show it only while the answer
 * already captured under `key` satisfies `op` against `value`. Upstream
 * evaluates nothing here - the renderer does, over the answers it is
 * collecting in the same form.
 */
export const modelProviderPromptConditionSchema = lazySchema(() =>
  z.object({
    key: z.string().min(1),
    op: z.enum(["eq", "neq"]),
    value: z.string(),
  }),
);
export type ModelProviderPromptCondition = z.infer<
  typeof modelProviderPromptConditionSchema
>;

/**
 * One field an auth method asks for beyond the credential itself (a region, an
 * account id, a deployment name). Two kinds only - free text and a closed
 * choice - which is exactly what upstream advertises.
 *
 * `placeholder` / `hint` / `when` are REQUIRED-and-nullable rather than
 * `.optional()`, even though upstream marks them optional. These schemas are
 * brand new on a brand-new method, so there is no released peer whose omitted
 * key must keep parsing; required-nullable makes the host's adaptation total
 * (every field is answered, explicitly, with `null` for "upstream did not say")
 * instead of letting an unmapped SDK field pass as an absent key.
 */
export const modelProviderPromptSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("text"),
      key: z.string().min(1),
      message: z.string(),
      placeholder: z.string().nullable(),
      when: modelProviderPromptConditionSchema.nullable(),
    }),
    z.object({
      type: z.literal("select"),
      key: z.string().min(1),
      message: z.string(),
      options: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
          hint: z.string().nullable(),
        }),
      ),
      when: modelProviderPromptConditionSchema.nullable(),
    }),
  ]),
);
export type ModelProviderPrompt = z.infer<typeof modelProviderPromptSchema>;

/**
 * One advertised way to authenticate an upstream provider.
 *
 * Methods are addressed BY INDEX into an entry's `methods` array (see
 * `methodIndex` on the auth actions) because upstream gives them no id and
 * `label` is display copy that may repeat. The index is only meaningful
 * against the catalog the client is currently showing, which is why the host
 * re-reads the method set for every action rather than trusting the caller's
 * description of it.
 *
 * `prompts` is a required array (empty, never absent) - "this method asks for
 * nothing extra" is a fact worth stating, and an absent key would make every
 * consumer write the same `?? []`.
 */
export const modelProviderAuthMethodSchema = lazySchema(() =>
  z.object({
    type: z.enum(["oauth", "api"]),
    label: z.string(),
    prompts: z.array(modelProviderPromptSchema),
  }),
);
export type ModelProviderAuthMethod = z.infer<
  typeof modelProviderAuthMethodSchema
>;

/**
 * Where the credential this provider is CURRENTLY using comes from, as the
 * server reports it: `env` a variable in the host's environment, `config` a
 * provider block in an OpenCode config file, `custom` a plugin/loader, `api` a
 * credential stored in OpenCode's own auth store.
 *
 * `null` covers TWO cases, and a reader must not collapse them: the provider
 * is not connected at all, OR it is connected through an origin this enum
 * cannot name. The second is deliberate fail-soft - upstream may report a
 * source value newer than this closed enum, and a row whose origin we cannot
 * name is still a row the user has working. Rejecting it, or reporting it as
 * disconnected, would hide a provider that is serving requests right now.
 *
 * So the invariant runs ONE WAY only: a non-null source implies connected, and
 * nothing may be concluded from null. `connected` is the authoritative answer
 * to "is this usable?"; `source` answers "and where does that come from?", a
 * question with an honest "we do not know" - which is what null carries when
 * `connected` is true. Renderers read `connected` for state and treat a null
 * source as an unlabelled origin, never as an absent credential.
 *
 * Deliberately the EFFECTIVE origin rather than a stored/not-stored flag:
 * upstream exposes no way to read its auth store, so anything stronger would
 * have to be inferred. See the plan's "Credential source display" decision for
 * the consequence that was accepted (a stored key shadowed by an env var
 * reports `env` and reads as read-only).
 */
export const modelProviderSourceSchema = lazySchema(() =>
  z.enum(["env", "config", "custom", "api"]),
);
export type ModelProviderSource = z.infer<typeof modelProviderSourceSchema>;

/**
 * One upstream provider row.
 *
 * `connected` is the server's own verdict about whether this provider is
 * usable right now. It is not derivable from `source`, and a renderer must not
 * try.
 *
 * `hasStoredCredential` and `canDisconnect` are separate fields because they
 * answer different questions: "does Traycer hold a credential for this?"
 * versus "will Disconnect actually change something?" Those come apart in both
 * directions. A provider can be usable with nothing in the auth store to
 * delete - declared in a config file, or autoloaded by a plugin - and
 * disconnecting it still means something, because the host disables it in
 * config instead. And a provider whose credential lives in the environment has
 * nothing this tab can do at all: the value is not ours to remove, so no
 * affordance should be drawn.
 *
 * So a renderer gates its disconnect affordance on `canDisconnect` ALONE -
 * never on `connected`, never on `source`, and never on
 * `hasStoredCredential`. This schema fixes what each field MEANS and leaves
 * the rule that computes them to the host, which is the only side that can see
 * the auth store, the config files and the loader set. That rule has already
 * widened once during this feature; nothing here had to change with it, which
 * is the property the split is for.
 *
 * No secret ever appears here. Credentials are write-only on this surface
 * (`connect` carries plaintext once), and the read side reports presence and
 * origin only - the same convention the MCP secret write/mask pair follows.
 */
const modelProviderEntryBaseSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string(),
    source: modelProviderSourceSchema.nullable(),
    hasStoredCredential: z.boolean(),
    canDisconnect: z.boolean(),
    connected: z.boolean(),
    methods: z.array(modelProviderAuthMethodSchema),
    /**
     * This provider is declared in the user's own OpenCode config AS an
     * OpenAI-compatible custom provider - upstream's `T(id)` predicate: a
     * `provider[id]` block whose `npm` is `@ai-sdk/openai-compatible` with a
     * non-empty model map.
     *
     * It exists to split one badge into two. `source: "config"` covers both a
     * provider the user hand-wrote as a custom endpoint and one a config file
     * merely supplies a key for; upstream shows those as "Custom" and "Config"
     * respectively, and the difference is not recoverable from `source` alone.
     *
     * It is also what tells a client the row is EDITABLE: `updateCustom` applies
     * to exactly the rows this flag is true for, because those are the ones
     * whose name / base URL / model ids Traycer wrote and can rewrite.
     *
     * The predicate is upstream's and stays host-side - a client that re-derived
     * it from a config file would be guessing at `npm` strings and model-map
     * emptiness, and would drift the first time upstream tightened either.
     */
    configDeclaredCustom: z.boolean(),
    /**
     * The values this provider is DECLARED with, when it is a config-declared
     * custom one. Non-null exactly when `configDeclaredCustom` is true - an
     * invariant this schema enforces rather than describes (see the refinement
     * below).
     *
     * Edit needs it, and needs it to be real. `updateCustom` carries the whole
     * block, so a dialog opened with nothing to prefill would submit blanks over
     * a working declaration - the user would "edit the name" and silently lose
     * their base URL and model list. Sending the current values is what makes
     * the round trip lossless.
     *
     * It also keeps the verb set closed. Re-enabling a disconnected custom
     * provider is `updateCustom` with the row's own values - no `enable` verb,
     * no `setDisabled` toggle, and nothing that could disagree with disconnect
     * about what "off" means.
     *
     * It mirrors the write shape field for field - base URL, models with their
     * names, headers, env var names - because a prefill that carries only part
     * of the block is the blank-overwrite one field at a time. `key` is the one
     * deliberate omission: the credential is write-only on this surface, so Edit
     * reopens with the key field empty and leaving it empty must not clear a
     * stored one. That is the host's rule to keep; the wire simply never carries
     * a secret back.
     *
     * Read-side constraints are LOOSER than the write side on purpose. A user
     * can hand-edit `opencode.json`, so a declared base URL may be malformed, a
     * model may have no name, and a header key may be blank;
     * `createCustom`/`updateCustom` reject all of those, but refusing to REPORT
     * them would fail the row's parse and vanish the one provider whose
     * declaration needs fixing - with Edit, the only surface that could fix it,
     * gone with it. Validate what we accept; report what we find.
     */
    custom: z
      .object({
        baseUrl: z.string(),
        models: z.array(z.object({ id: z.string(), name: z.string() })),
        headers: z.array(z.object({ key: z.string(), value: z.string() })),
        env: z.array(z.string()),
      })
      .nullable(),
  }),
);

/**
 * `configDeclaredCustom` and `custom` are one fact in two fields, so the wire
 * enforces that they agree rather than trusting every producer to.
 *
 * Both halves matter and they fail differently. A row claiming custom with no
 * values gives Edit nothing to prefill, which is the blank-overwrite this
 * field exists to prevent. A row carrying values while denying it is custom
 * gives the client an Edit affordance the host will refuse - or worse, one it
 * accepts, quietly converting a provider the user never declared.
 *
 * Refined, not merely tested, on the same reasoning as
 * `refineProviderNativeScope` above: a state nothing downstream can act on
 * should be unrepresentable, not just unasserted.
 */
export const modelProviderOriginSchema = lazySchema(() =>
  z.enum(["traycer_cloud", "local_native"]),
);
export type ModelProviderOrigin = z.infer<typeof modelProviderOriginSchema>;

export const modelProviderEntrySchemaV10 = lazySchema(() =>
  modelProviderEntryBaseSchema.superRefine((entry, ctx) => {
    if (entry.configDeclaredCustom && entry.custom === null) {
      ctx.addIssue({
        code: "custom",
        path: ["custom"],
        message:
          "configDeclaredCustom: true requires the declared custom values",
      });
    }
    if (!entry.configDeclaredCustom && entry.custom !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["custom"],
        message: "custom values require configDeclaredCustom: true",
      });
    }
  }),
);
export type ModelProviderEntryV10 = z.infer<typeof modelProviderEntrySchemaV10>;

export const modelProviderEntrySchema = lazySchema(() =>
  modelProviderEntryBaseSchema
    .extend({
      origin: modelProviderOriginSchema.optional(),
    })
    .superRefine((entry, ctx) => {
      if (entry.configDeclaredCustom && entry.custom === null) {
        ctx.addIssue({
          code: "custom",
          path: ["custom"],
          message:
            "configDeclaredCustom: true requires the declared custom values",
        });
      }
      if (!entry.configDeclaredCustom && entry.custom !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["custom"],
          message: "custom values require configDeclaredCustom: true",
        });
      }
    }),
);
export type ModelProviderEntry = z.infer<typeof modelProviderEntrySchema>;

/**
 * Failure vocabulary for this surface. Deliberately its OWN enums rather than
 * `providerNativeErrorCodeSchema`.

 *
 * The two vocabularies are disjoint: no member here is spelled the way the
 * shared enum spells one of its own.
 *
 * That enum describes editing provider CONFIG FILES - `duplicate_name`,
 * `external_drift`, `rollback_failed`, `no_change_detected`. None of it
 * describes an OAuth attempt, and this surface's settled semantics (attempts
 * are single-flight per `(providerId, modelProviderId)`, a new attempt
 * supersedes the pending one, stale attempt ids are discarded, attempts expire
 * server-side) have no member there at all. Reusing it would force the host to
 * report "your attempt was superseded" as `external_drift` - a code whose
 * meaning is already spoken for, in a union released clients decode. Widening
 * the shared enum was the other option and is not available: it rides released
 * carriers, so a new member is a value already-shipped peers reject.
 *
 * Split in TWO, per context, because most of the vocabulary is impossible in
 * one of them. Listing the catalog has no attempt to supersede and no code to
 * reject; the auth methods report the gated-off case through their
 * `unsupported` RESULT ARM, so a `capability_unavailable` CODE there would be
 * a second spelling of the same fact. A single wide enum would type-check both
 * mistakes and leave the impossibility to a comment.
 *
 * Listing failures - all about REACHING the catalog, never about a credential:
 * - `capability_unavailable` — the surface is not offered here (not the
 *   `opencode` module, or the CLI is below the version gate). Nothing to
 *   retry. This is the list result's counterpart of the auth methods'
 *   `unsupported` arm.
 * - `server_unavailable` — the managed server could not be started or leased.
 *   This is also how a MALFORMED USER CONFIG arrives, and there is no separate
 *   code for that. Every config read and write on this surface goes through
 *   the managed server, and a config the server cannot parse is a server that
 *   never boots - so no GET or PATCH exists to fail, and the condition can
 *   only present as a failed lease. The `detail` carries the redacted stderr
 *   tail (parse error, line, column), which points at the file and the
 *   character more precisely than a typed code could.
 *
 *   `providerNativeErrorCodeSchema` does name that condition, because the MCP
 *   surface reads provider config files directly and can observe it. Nothing
 *   here can, and a code no producer can emit is worse than a missing one: it
 *   gets handled, weighed, and never reached.
 */
export const modelProviderListErrorCodeSchema = lazySchema(() =>
  z.enum(["capability_unavailable", "server_unavailable"]),
);
export type ModelProviderListErrorCode = z.infer<
  typeof modelProviderListErrorCodeSchema
>;

/**
 * Auth failures. Each member exists because a client does something DIFFERENT
 * about it - that is the test for whether a code earns its place here:
 * - `server_unavailable` — managed server could not be started or leased.
 *   Nothing is wrong with the credential; retry later.
 * - `provider_not_found` — the named upstream provider is not in the catalog
 *   (stale client-side list). Re-list.
 * - `attempt_not_found` — no attempt with that id: it completed, was
 *   cancelled, or was never minted. Start a fresh flow.
 * - `attempt_superseded` — a newer attempt for the same pair replaced this
 *   one. Do NOT restart: drop this attempt's UI, the newer one owns the
 *   surface.
 * - `attempt_expired` — the attempt timed out in the pending-auth registry.
 *   Start a fresh flow.
 * - `code_rejected` — the pasted code was refused, and the attempt is STILL
 *   LIVE. Re-prompt for a code; restarting would throw away a usable attempt.
 * - `invalid_input` — the submitted prompt answers failed the provider's own
 *   validation. Re-show the form with the detail.
 * - `provider_auth_failed` — the provider refused the credential, or the OAuth
 *   callback failed. Show the detail; retrying is the user's call.
 * A malformed user config is NOT a member here either, for the same reason it
 * is not one on the list enum: `createCustom`, `updateCustom` and a
 * config-declared `disconnect` all reach the file through the managed server,
 * and a config that cannot be parsed is a server that never starts. The write
 * path meets it as `server_unavailable` with the parser's own message in
 * `detail`, exactly as the read path does.
 *
 * No `capability_unavailable` either: the auth result carries an `unsupported`
 * arm for exactly that condition, and two ways to say one thing is how
 * consumers end up handling only one of them.
 */
export const modelProviderAuthErrorCodeSchema = lazySchema(() =>
  z.enum([
    "server_unavailable",
    "provider_not_found",
    "attempt_not_found",
    "attempt_superseded",
    "attempt_expired",
    "code_rejected",
    "invalid_input",
    "provider_auth_failed",
  ]),
);
export type ModelProviderAuthErrorCode = z.infer<
  typeof modelProviderAuthErrorCodeSchema
>;

/** Same envelope shape as `providerNativeErrorResultSchema`, own vocabulary. */
export const modelProviderListErrorResultSchema = lazySchema(() =>
  z.object({
    ok: z.literal(false),
    code: modelProviderListErrorCodeSchema,
    detail: z.string().nullable(),
  }),
);
export type ModelProviderListErrorResult = z.infer<
  typeof modelProviderListErrorResultSchema
>;

const modelProvidersListSuccessResultSchemaV10 = lazySchema(() =>
  z.object({
    ok: z.literal(true),
    providers: z.array(modelProviderEntrySchemaV10),
  }),
);

export const modelProvidersListResultSchemaV10 = lazySchema(() =>
  z.union([
    modelProvidersListSuccessResultSchemaV10,
    modelProviderListErrorResultSchema,
  ]),
);
export type ModelProvidersListResultV10 = z.infer<
  typeof modelProvidersListResultSchemaV10
>;

const modelProvidersListSuccessResultSchema = lazySchema(() =>
  z.object({
    ok: z.literal(true),
    providers: z.array(modelProviderEntrySchema),
  }),
);

/**
 * `providers.listModelProviders` payload. Success or a typed error, the same
 * union shape `nativeListResultSchema` uses - a capability that is gated off,
 * or a managed server that would not start, is a result rather than a
 * transport failure.
 */
export const modelProvidersListResultSchema = lazySchema(() =>
  z.union([
    modelProvidersListSuccessResultSchema,
    modelProviderListErrorResultSchema,
  ]),
);
export type ModelProvidersListResult = z.infer<
  typeof modelProvidersListResultSchema
>;

/**
 * Prompt answers, keyed by each prompt's `key` - the shape upstream stores as
 * `ApiAuth.metadata`. A map rather than a list of `{key, value}` pairs because
 * a prompt key answered twice is not a state anything downstream can act on,
 * and a map makes it unrepresentable instead of merely wrong.
 *
 * Values are plaintext and travel exactly once, on the way in: nothing reads
 * them back (see `modelProviderEntrySchema`).
 */
export const modelProviderAuthInputsSchema = lazySchema(() =>
  z.record(z.string(), z.string()),
);
export type ModelProviderAuthInputs = z.infer<
  typeof modelProviderAuthInputsSchema
>;

/**
 * The Model Providers auth action set.
 *
 * `modelProviderId` is the UPSTREAM provider (`anthropic`, `openai`, …); the
 * Traycer provider whose settings tab is open rides the request envelope as
 * `providerId`. Two different namespaces that would be very easy to collapse
 * into one field and impossible to separate afterwards.
 *
 * `connect` carries the credential itself and nothing that names it. `key` is
 * the SECRET VALUE the user pasted - it lands in upstream's `ApiAuth.key` - and
 * `inputs` are the answers to that method's prompts, which land in
 * `ApiAuth.metadata`. The name is upstream's and it reads like an identifier,
 * which it is not; nothing on this wire identifies a credential by name.
 *
 * No env-var NAME appears anywhere on this wire. When `/provider/auth` offers
 * no methods, a generic API-key method is synthesized and the value is
 * submitted alone - the name the value ends up stored under is never asked
 * for, so a plain-key connect is legal for every provider rather than only
 * those whose env member could be resolved.
 *
 * `methodIndex: null` therefore means "the client chose no advertised method",
 * which the host serves with that same synthesized generic method. A host that
 * surfaces the synthesized method in `methods[]` is addressed by index like
 * any other - one rule, not a special case. `startOauth` requires an index
 * because an OAuth flow only ever exists as an advertised method.
 *
 * `createCustom` / `updateCustom` declare and edit an OpenAI-compatible
 * provider block in the user's config. There is deliberately no `removeCustom`
 * arm: removing a custom provider IS disconnecting it (upstream's disconnect
 * for a config-declared custom disables the block rather than deleting a
 * credential it may not have), and a separate verb would have let a client
 * delete the declaration while leaving the provider enabled - two ways to
 * reach one state, one of which nothing would clean up.
 *
 * `submitCode` carries `attemptId` rather than re-identifying the flow by
 * provider: attempts are single-flight per `(providerId, modelProviderId)` and
 * a new one SUPERSEDES the pending one, so a code arriving for a superseded
 * attempt has to be discardable. Without the id it would be applied to
 * whatever attempt happens to be pending.
 */
/**
 * Config key for a NEW custom provider block. Lowercase alphanumeric first
 * character, then alphanumerics, hyphens and underscores - the rule OpenCode's
 * own connect dialog validates against, mirrored so a name their app accepts
 * is a name this one accepts.
 *
 * A rule about NAMING, which is why it applies only where a name is being
 * chosen. Every other verb - `updateCustom`, `connect`, `disconnect`,
 * `startOauth` - addresses a provider that already exists, and its id is a
 * fact rather than a choice: the catalog carries `wafer.ai`, and a
 * hand-written `opencode.json` can declare `My.Gateway`. Enforcing a naming
 * rule on those makes a real provider unreachable to punish a name Traycer
 * never chose - and unreachable by the one verb that could rename it.
 */
const newCustomProviderIdSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-_]*$/),
);

/**
 * Config key of an EXISTING provider block. Non-empty and nothing more: the
 * id is whatever is already on disk, and this verb's job includes rescuing a
 * block whose name predates - or ignores - the creation rule.
 *
 * Persistability is the host's to refuse. It owns the config file, so it is
 * the side that knows which keys cannot survive a write; a charset list here
 * would be a second, weaker copy of that judgement, and the weaker copy is
 * the one that would drift.
 */
const existingCustomProviderIdSchema = lazySchema(() => z.string().min(1));

/**
 * One model in a custom provider's map: the id the API is called with, and the
 * label the picker shows.
 *
 * `name` is REQUIRED and non-empty. A model row with a blank name renders as
 * an unlabelled entry in every model picker in the app, which is worse than
 * refusing the row - and upstream's dialog requires it too, so accepting one
 * would be a shape their app cannot produce.
 *
 * `id` carries NO character rule, and that is not an oversight: model ids in
 * the live catalog routinely contain `@`, `/` and `.`
 * (`@cf/meta/llama-3.2-1b-instruct`). The provider-id rule above must never be
 * reused here - it would reject roughly 2,000 real model ids.
 */
const customProviderModelSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string().min(1),
  }),
);

/** One literal request header written to the block's `options.headers`. */
const customProviderHeaderSchema = lazySchema(() =>
  z.object({
    key: z.string().min(1),
    value: z.string(),
  }),
);

/**
 * The declarable half of a custom provider - everything the form collects
 * about the block itself. Shared by `createCustom` and `updateCustom` because
 * upstream's own dialog is the same form either way, and letting these fields
 * drift between the two would be a bug the type system could not see.
 *
 * `modelProviderId` is NOT here either, and that is the one field the two
 * arms genuinely differ on: creating picks a name and is held to the naming
 * rule, updating addresses a block that already exists and must accept
 * whatever its key happens to be. Each arm supplies its own.
 *
 * `npm` is NOT here. Every provider this surface can declare is an
 * OpenAI-compatible endpoint (`@ai-sdk/openai-compatible`), the host writes
 * that constant, and putting it on the wire would offer a choice the rest of
 * the feature cannot honour - upstream's `T(id)` only recognizes that one
 * value, so any other would produce a block this tab could never edit again.
 */
const customProviderShape = {
  /** Display name for the provider itself. */
  name: lazySchema(() => z.string().min(1)),
  /**
   * `options.baseURL`. A `http://` or `https://` PREFIX check, matching what
   * OpenCode's connect dialog enforces - not a full URL parse.
   *
   * The looser rule is the point. A parse rejects inputs their app accepts,
   * which turns "same form, same values" into a Traycer-only failure the user
   * cannot explain; parity on a validation rule means adopting its edges too,
   * including the ones a stricter check would have caught. The host still has
   * to survive a URL that parses here and fails to connect, which it did
   * anyway - nothing downstream ever trusted this field to be reachable.
   */
  baseUrl: lazySchema(() => z.string().regex(/^https?:\/\//)),
  /**
   * The block's model map, as ordered rows. NON-EMPTY, and that is upstream's
   * constraint rather than tidiness: `T(id)` requires a non-empty model map,
   * so a custom provider declared with none would fail the very predicate that
   * decides whether this row is editable - it would be created and then
   * immediately unreachable.
   *
   * Order is the user's. Duplicate ids are the host's to collapse, since it
   * owns the map this becomes.
   */
  models: lazySchema(() => z.array(customProviderModelSchema).min(1)),
  /**
   * Literal headers for `options.headers`. Defaulted rather than nullable
   * because this field has only TWO states to express - some headers, or none
   * - and a default gives "none" exactly one spelling. The host omits the
   * config key when the list is empty, which is where absence belongs: in the
   * file it writes, not in two possible payloads.
   *
   * Contrast `env` below, which needs three. The difference is not style: a
   * header set is always fully described by what the form submits, so an
   * omitted field and an empty one mean the same thing. Nothing is destroyed
   * by treating them alike.
   */
  headers: lazySchema(() => z.array(customProviderHeaderSchema).default([])),
  /**
   * The API key typed into the form, or null when the user left it blank.
   *
   * Null rather than an empty string for the same reason `credentialKey` once
   * was: two spellings of "no key" means one of them ends up unhandled. This
   * is the same secret `connect` carries and travels under the same rule -
   * plaintext once, on the way in, never echoed back on a row.
   */
  key: lazySchema(() => z.string().min(1).nullable().default(null)),
  /**
   * Environment variable NAMES the block's key may be read from.
   *
   * Upstream's form accepts `{env:VAR}` in its key field and resolves it
   * client-side; this wire carries the parsed result, so the syntax stays a
   * presentation detail of whichever client offers it and the host is handed
   * names rather than a template to re-parse.
   *
   * THREE states, which is why this one is nullable where `headers` is
   * defaulted:
   *
   * - `null` (or absent) — leave whatever the block already declares alone.
   * - `[]` — clear the declaration. Deleting the key server-side needs an
   *   explicit `env: null` at the block level, so "clear" has to be a value a
   *   client can actually send.
   * - non-empty — replace the declaration with these names.
   *
   * Absent must NOT mean clear, and that is the whole reason for the shape. A
   * defaulted `[]` would make every client that simply does not populate this
   * field submit a silent wipe of the user's env declaration - an update that
   * asked to change the display name would delete how the provider reads its
   * key. Clearing is a thing someone has to ask for; not mentioning it is not
   * asking.
   */
  env: lazySchema(() => z.array(z.string().min(1)).nullable().default(null)),
};

export const modelProviderAuthActionSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.object({
      action: z.literal("connect"),
      modelProviderId: z.string().min(1),
      methodIndex: z.number().int().nonnegative().nullable(),
      /** The pasted secret. Upstream's `ApiAuth.key`, not a key NAME. */
      key: z.string().min(1),
      inputs: modelProviderAuthInputsSchema,
    }),
    z.object({
      action: z.literal("startOauth"),
      modelProviderId: z.string().min(1),
      methodIndex: z.number().int().nonnegative(),
      inputs: modelProviderAuthInputsSchema,
    }),
    z.object({
      action: z.literal("submitCode"),
      modelProviderId: z.string().min(1),
      attemptId: z.string().min(1),
      code: z.string().min(1),
    }),
    z.object({
      action: z.literal("disconnect"),
      modelProviderId: z.string().min(1),
    }),
    z.object({
      action: z.literal("createCustom"),
      modelProviderId: newCustomProviderIdSchema,
      ...customProviderShape,
    }),
    z.object({
      action: z.literal("updateCustom"),
      modelProviderId: existingCustomProviderIdSchema,
      ...customProviderShape,
    }),
  ]),
);
export type ModelProviderAuthAction = z.infer<
  typeof modelProviderAuthActionSchema
>;

/**
 * Bounded status-poll context. Never a long poll - the host's pending-auth
 * registry owns concurrency and this returns whatever the attempt's state is
 * right now, exactly like `providers.awaitMcpAuth`.
 *
 * The `attemptId` is what makes a stale poll answerable: a caller holding the
 * id of a superseded attempt is told so (`error`), rather than being handed
 * the live attempt's status under the impression it is its own.
 */
export const modelProviderAuthPollContextSchema = lazySchema(() =>
  z.object({
    modelProviderId: z.string().min(1),
    attemptId: z.string().min(1),
  }),
);
export type ModelProviderAuthPollContext = z.infer<
  typeof modelProviderAuthPollContextSchema
>;

/** Cancel context - the same addressing as the poll. */
export const modelProviderAuthCancelContextSchema = lazySchema(() =>
  z.object({
    modelProviderId: z.string().min(1),
    attemptId: z.string().min(1),
  }),
);
export type ModelProviderAuthCancelContext = z.infer<
  typeof modelProviderAuthCancelContextSchema
>;

/**
 * Result variants, mirroring `nativeAuthResultSchema`:
 *
 * - `authorizationUrl` — an OAuth attempt is live. Carries the host-minted
 *   `attemptId` every later call in the flow is addressed by, the url to open,
 *   and `method`: `auto` completes on the server's own loopback (poll until
 *   done), `code` needs the user to paste what the provider shows
 *   (`submitCode`). `instructions` is the provider's own wording for that
 *   step, shown verbatim rather than paraphrased - it is the only honest copy
 *   for a flow Traycer does not otherwise understand.
 * - `pending` — bounded-poll status: the attempt is still in flight.
 * - `done` — the credential is written (connect / successful OAuth /
 *   disconnect).
 * - `unsupported` — the action is not available (capability gated off, CLI
 *   below the version gate, the provider advertises no such method). Never
 *   faked into a `done`.
 * - `error` — a typed failure from `modelProviderAuthErrorCodeSchema`, this
 *   surface's OWN vocabulary. The shared native error enum cannot express an
 *   attempt lifecycle at all - see that schema's comment - and the settled
 *   attempt semantics (supersede, expiry, stale ids) are exactly what a poll
 *   or a late `submitCode` has to report. `capability_unavailable` is NOT a
 *   member: that condition is the `unsupported` arm above.
 *
 * `nativeAuthResultSchema`'s `pendingInstruction` arm has no counterpart:
 * upstream carries its instruction text ON the authorization response, so a
 * separate instruction-only arm would never be produced. An arm nothing can
 * emit is a promise to clients that cannot be kept.
 */
export const modelProviderAuthResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("authorizationUrl"),
      attemptId: z.string().min(1),
      authorizationUrl: z.string(),
      method: z.enum(["auto", "code"]),
      instructions: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("pending"),
    }),
    z.object({
      kind: z.literal("done"),
    }),
    z.object({
      kind: z.literal("unsupported"),
      reason: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("error"),
      code: modelProviderAuthErrorCodeSchema,
      detail: z.string().nullable(),
    }),
  ]),
);
export type ModelProviderAuthResult = z.infer<
  typeof modelProviderAuthResultSchema
>;

// ── v7.0 pre-image native payloads ─────────────────────────────────────────
//
// The capability descriptor as it stood BEFORE `modelProviders` landed,
// hand-copied. `providerCliStateSchemaV70Preimage` reads the whole descriptor
// through one `.catch()`, which is what makes growth here FATAL rather than
// additive: one unknown enum member fails its array, then the object, and the
// `.catch()` serves the empty default - a reader would lose MCP, Plugins and
// Skills over a value it merely could not read. So every closed enum reachable
// from the descriptor is copied, and any projection down from the live
// descriptor must STRIP that growth rather than let a reparse hit the trap.
// There is no such projection today - the collapse deleted the hop that needed
// one; see the note at the end of this section before writing the next.
//
// Only the copies that actually DIVERGED from live carry `Preimage`. The enums
// below that still equal their live counterparts keep a bare `V70`, because an
// unchanged shape is still exactly what v7.0 serializes - that name blocks
// nothing, and `provider-model-providers-compat.test.ts` fails the day one of
// them stops matching live.
//
// The deep JSON-Schema snapshot in
// `__tests__/__fixtures__/frozen-catalog-lines.ts` pins the v7.0 shape end to
// end; when it goes red, hand-freeze the sub-schema that grew - do not
// regenerate the fixture to green.

export const providerNativeScopeSchemaV70 = lazySchema(() =>
  z.enum(["global", "project"]),
);
export type ProviderNativeScopeV70 = z.infer<
  typeof providerNativeScopeSchemaV70
>;

export const providerEnvOverrideScopeSchemaV70 = lazySchema(() =>
  z.enum(["harness-and-native-config", "native-config-only"]),
);

export const providerSettingsTabSchemaV70Preimage = lazySchema(() =>
  z.enum([
    "general",
    "env",
    "usage",
    "mcp",
    "plugins",
    "skills",
    // `modelProviders` is NOT here. The tab rides the live enum, which v7.0 now
    // binds directly. Anything that produces this pre-image shape must FILTER
    // `supportedTabs` rather than reparse it - this enum rejects a whole array
    // for one unknown member, and the capability object's `.catch()` would then
    // serve an empty default, costing the reader MCP, Plugins and Skills over a
    // single tab id.
  ]),
);
export type ProviderSettingsTabV70Preimage = z.infer<
  typeof providerSettingsTabSchemaV70Preimage
>;

export const providerMcpTransportSchemaV70 = lazySchema(() =>
  z.enum(["stdio", "http", "sse"]),
);
export const providerMcpAuthTypeSchemaV70 = lazySchema(() =>
  z.enum(["none", "header", "env", "oauth"]),
);
export const providerMcpAuthActionSchemaV70 = lazySchema(() =>
  z.enum(["login", "submitCode", "logout", "clearAuth", "forceReauth"]),
);
export const providerMcpPerToolBackingSchemaV70 = lazySchema(() =>
  z.enum(["native", "store", "degraded-server-level", "none"]),
);
export const providerMcpDataSourceSchemaV70 = lazySchema(() =>
  z.enum(["native", "probe", "none"]),
);
export const providerMcpWritePathSchemaV70 = lazySchema(() =>
  z.enum(["cli", "patch", "none"]),
);
export const providerMcpOauthFieldSchemaV70 = lazySchema(() =>
  z.enum(["clientId", "resource"]),
);

export const providerMcpCapabilitiesSchemaV70 = lazySchema(() =>
  z.object({
    transports: z.array(providerMcpTransportSchemaV70),
    authTypes: z.array(providerMcpAuthTypeSchemaV70),
    authActions: z.array(providerMcpAuthActionSchemaV70),
    actionScopes: z.object({
      list: z.array(providerNativeScopeSchemaV70),
      add: z.array(providerNativeScopeSchemaV70),
      update: z.array(providerNativeScopeSchemaV70),
      remove: z.array(providerNativeScopeSchemaV70),
      toggleServer: z.array(providerNativeScopeSchemaV70),
      toggleTool: z.array(providerNativeScopeSchemaV70),
      discover: z.array(providerNativeScopeSchemaV70),
      auth: z.array(providerNativeScopeSchemaV70),
    }),
    addServer: providerMcpWritePathSchemaV70,
    removeServer: providerMcpWritePathSchemaV70,
    updateServer: providerMcpWritePathSchemaV70,
    supportsMultipleHeaders: z.boolean().default(false).optional(),
    oauthFields: z.array(providerMcpOauthFieldSchemaV70).default([]).optional(),
    perToolBacking: providerMcpPerToolBackingSchemaV70,
    statusSource: providerMcpDataSourceSchemaV70,
    toolsSource: providerMcpDataSourceSchemaV70,
    schemasSource: providerMcpDataSourceSchemaV70,
    instructionsSource: z.enum(["probe", "none"]),
    traycerSessionsOnlyEnforcement: z.boolean(),
    stdioDegradeNotice: z.boolean(),
    oauthDegradesToConfigOnly: z.boolean(),
  }),
);

export const providerPluginsAddModeSchemaV70 = lazySchema(() =>
  z.enum(["cli-source", "marketplace", "file-drop", "patch", "read-only"]),
);

export const providerPluginsCapabilitiesSchemaV70 = lazySchema(() =>
  z.object({
    addModes: z.array(providerPluginsAddModeSchemaV70),
    marketplaceBrowse: z.boolean(),
    actionScopes: z.object({
      list: z.array(providerNativeScopeSchemaV70),
      add: z.array(providerNativeScopeSchemaV70),
      remove: z.array(providerNativeScopeSchemaV70),
      setEnabled: z.array(providerNativeScopeSchemaV70),
    }),
    traycerSessionToolsNotice: z.boolean(),
  }),
);

export const providerSkillsCapabilitiesSchemaV70Preimage = lazySchema(() =>
  z.object({
    actionScopes: z.object({
      list: z.array(providerNativeScopeSchemaV70),
      add: z.array(providerNativeScopeSchemaV70),
      create: z.array(providerNativeScopeSchemaV70),
      import: z.array(providerNativeScopeSchemaV70),
      remove: z.array(providerNativeScopeSchemaV70),
    }),
  }),
);
export type ProviderSkillsCapabilitiesV70Preimage = z.infer<
  typeof providerSkillsCapabilitiesSchemaV70Preimage
>;

/**
 * Frozen capability descriptor as shipped on the `providers.list@7.0` line.
 *
 * A hand-copy, NOT `.omit()` on the live schema - the same discipline
 * `providerLoginCapabilitySchemaV40` documents, and for the same reason: a
 * field added to the live capability object must not appear on an already-
 * negotiated line just because the frozen schema was derived from it.
 *
 * `mcp`/`plugins`/`skills` point at the frozen copies above rather than the
 * live trees. Pointing them at the live trees would have pinned the OUTER
 * object while leaving every enum inside it free to grow - and this descriptor
 * is the one place where growth is not merely leaked but fatal, because
 * `providerCliStateSchemaV70Preimage` reads the whole thing through one `.catch()`.
 */
export const providerNativeCapabilitiesSchemaV70Preimage = lazySchema(() =>
  z.object({
    supportedTabs: z.array(providerSettingsTabSchemaV70Preimage),
    envOverrideScope: providerEnvOverrideScopeSchemaV70.optional(),
    mcp: providerMcpCapabilitiesSchemaV70.nullable(),
    plugins: providerPluginsCapabilitiesSchemaV70.nullable(),
    skills: providerSkillsCapabilitiesSchemaV70Preimage.nullable(),
  }),
);
export type ProviderNativeCapabilitiesV70Preimage = z.infer<
  typeof providerNativeCapabilitiesSchemaV70Preimage
>;

/**
 * The pre-image counterpart of {@link DEFAULT_PROVIDER_NATIVE_CAPABILITIES},
 * used by `providerCliStateSchemaV70Preimage`'s own `.catch()` so that shape
 * keeps decoding exactly as it does today.
 */
export const DEFAULT_PROVIDER_NATIVE_CAPABILITIES_V70_PREIMAGE: ProviderNativeCapabilitiesV70Preimage =
  {
    supportedTabs: ["general", "env", "usage"],
    mcp: null,
    plugins: null,
    skills: null,
  };

// A `projectNativeCapabilitiesToV70Preimage` used to sit here, feeding the
// v8->v7 response bridge. The release collapsed v8.0 into v7.0 and deleted that
// hop, which left the projection with no production caller at all - only its
// own tests - so it is gone rather than kept warm by them.
//
// What it decided is worth more than what it executed, so the three cuts stay
// written down. Whoever opens v8.0 needs a projection back and has to make them
// again:
//
// THE PROJECTION IS BACK - `../frozen-line-projection.ts`. v8.0, v9.0, v9.1 and
// v9.2 all opened in the interval and none of them brought it, so the gap this
// note predicted was real and stayed open across four lines. Cut 1 below is now
// general rather than per-field: every array on a frozen line keeps the members
// that line can represent and drops the rest, which covers `supportedTabs` and
// the 29 other array-of-enum leaves measured on `providers.list@7.0` at once.
// Cuts 2 and 3 remain the reparse's job, unchanged.
//
// Read that as REACH, not as effect. The mechanism acts on a leaf only where
// the frozen line pins it strictly narrower than the head, because the host
// rejects a resolver result against the head before any downgrade runs. The
// `supportedTabs` pin just below is byte-identical to live today, so cut 1 is
// armed and idle: it starts dropping tabs on the day a tab id is added to the
// live enum and not before - which is the day this note was written for.
//
// 1. FILTER `supportedTabs` before the parse; never reparse it. `z.array(enum)`
//    rejects a whole array over one unknown member, the capability object fails
//    with it, and the `.catch()` on the pre-image state then serves the empty
//    default - the peer loses MCP, Plugins AND Skills over a single tab id it
//    never knew. This is the trap every closed enum above is copied to avoid.
// 2. Drop `modelProviders` by destructuring it out as well as letting the
//    strict reparse through `providerNativeCapabilitiesSchemaV70Preimage`
//    perform the drop, so the projection reads as the contract it is.
// 3. Drop the Skills `inspect` / `edit` / `update` actionScopes. The pre-image
//    table does not model them, and a live descriptor that advertises them must
//    not leak those keys into the pre-image shape.

// ── Frozen settings tabs for the RELEASED providers.list lines ─────────────
//
// Note the deliberate difference from the `...V70Preimage` enum directly above:
// that one has six members, this one has seven. They are not two names for one
// thing. The pre-image is v7.0 BEFORE the version-manager group - a bridge
// shape - whereas this is the tab list v7.0 actually RELEASED, and the released
// baseline settles which is which: `released-baseline-surface.json` carries
// `modelProviders` in the `providers.list` 7.0 AND 8.0 response bytes. Freezing
// the released lines against the six-member pre-image would therefore not be a
// freeze at all, it would be a silent narrowing of two shipped wires. The same
// Preimage-vs-real split already exists one layer up for
// `providerCliStateSchemaV70Preimage` vs `providerCliStateSchemaV70`.
//
// One declaration serves 7.0, 8.0, 9.0 and 9.1 because all four released the
// same seven members - the byte comparison of the 7.0 and 8.0 baselines is
// exact - exactly as `providerLoginCapabilitySchemaV70` serves several lines.
//
// This pin is byte-identical to the live enum TODAY, and that is the point: it
// changes no snapshot and no wire now, and it stops the EIGHTH member from
// reaching four already-shipped lines the day someone adds one.
export const providerSettingsTabSchemaV70 = lazySchema(() =>
  z.enum([
    "general",
    "env",
    "usage",
    "mcp",
    "plugins",
    "skills",
    "modelProviders",
  ]),
);
export type ProviderSettingsTabV70 = z.infer<
  typeof providerSettingsTabSchemaV70
>;

/**
 * Frozen `nativeCapabilities` for the released `providers.list` lines: the live
 * descriptor with the settings-tab enum and pre-open-chat plugin shape pinned.
 *
 * `.extend()` reaches exactly ONE level, which is why this pins the tab list
 * and not the enums nested inside `mcp` / `plugins` / `skills` /
 * `modelProviders`. That limit is not an oversight and not a claim those are
 * safe - it is the same limit that left `managedVersions.sharedWithProviders`
 * live when `providerCliStateSchemaV91` pinned `providerId`. What keeps the
 * rest honest is no longer a promise in a comment: `__tests__/frozen-lines-reach-no-unreviewed-live-enum.test.ts`
 * enumerates every enum each released row can still reach and fails on any one
 * that is not on its reviewed list, so the next leaf added to this subtree is
 * named by a test rather than found by a reader.
 *
 * `supportedTabs` is pinned FIRST among them because it is the leaf with the
 * worst blast radius that has actually grown: it sits in an array under this
 * object's whole-object `.catch(DEFAULT)`, so one unknown member costs a peer
 * its MCP, Plugins and Skills tabs together - and it grew once already, when
 * `modelProviders` landed.
 */
export const providerNativeCapabilitiesSchemaV70 = lazySchema(() =>
  providerNativeCapabilitiesSchemaBeforeOpenChatPlugins.extend({
    supportedTabs: z.array(providerSettingsTabSchemaV70),
    mcp: providerMcpCapabilitiesSchemaV70.nullable(),
  }),
);
export type ProviderNativeCapabilitiesV70 = z.infer<
  typeof providerNativeCapabilitiesSchemaV70
>;
