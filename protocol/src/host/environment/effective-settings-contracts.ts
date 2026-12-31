import { z } from "zod";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  canonicalJsonSha256,
  canonicalJsonStringify,
} from "@traycer/protocol/environment/canonical-sha256";
import { HOST_OS_VALUES } from "@traycer/protocol/host/environment/host-os";

/**
 * `host.effectiveSettings.read` — fast disk + in-memory cache read of what
 * this host effectively uses right now, split cleanly into:
 *
 * - `declarative`: hashed into `snapshotHash` (provider On/Off, CLI selections/
 *   paths/pins, `providerOptions`, `autoJudge`, configured Traycer global &
 *   per-provider env vars [never process/shell environ], shell, MCP configs/
 *   toggles, skill IDs/toggles, and model-provider visibility/origin).
 * - `telemetry`: explicitly EXCLUDED from `snapshotHash` (`detectedVersions`,
 *   `accountLabels`, probe timestamps) so background version or auth probes
 *   finishing while a Move review is open never trigger false
 *   `E_MOVE_PLAN_STALE` loops.
 *
 * Never carries raw OAuth tokens, API keys, or secret values.
 * Callable in Local, Personal, or Team state (never gated on
 * `E_MOVE_NOT_AWAITING`). Registered off `RELEASED_FLOOR_METHOD_NAMES` with
 * `degrade: { kind: "unsupported" }`.
 */

const sha256HexSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/u));

export const hostEffectiveBindingKindSchema = lazySchema(() =>
  z.enum(["local", "personal", "team"]),
);
export type HostEffectiveBindingKind = z.infer<
  typeof hostEffectiveBindingKindSchema
>;

export const hostEffectiveSettingsReadRequestSchema = lazySchema(() =>
  z.object({}),
);
export type HostEffectiveSettingsReadRequest = z.infer<
  typeof hostEffectiveSettingsReadRequestSchema
>;

/** Non-secret account metadata for a signed-in provider on this host. */
export const hostEffectiveProviderAccountSchema = lazySchema(() =>
  z.object({
    harnessId: z.string().min(1).max(64),
    label: z.string().min(1).max(320),
    profileId: z.string().min(1).max(128).nullable().optional(),
    shared: z.boolean().optional(),
  }),
);
export type HostEffectiveProviderAccount = z.infer<
  typeof hostEffectiveProviderAccountSchema
>;

export const MAX_EFFECTIVE_CLI_CUSTOM_PATHS = 32;

/** Effective CLI selection, custom/PATH binary path, or pinned Managed version. */
export const hostEffectiveCliSelectionSchema = lazySchema(() =>
  z.object({
    selection: z.enum(["bundled", "path", "custom"]),
    path: z.string().min(1).max(4096).nullable(),
    pinnedVersion: z.string().min(1).max(64).nullable(),
    line: z.union([z.literal(1), z.literal(2)]).optional(),
    customPaths: z
      .array(z.string().min(1).max(4096))
      .max(MAX_EFFECTIVE_CLI_CUSTOM_PATHS)
      .optional(),
    // Only paths explicitly saved on this host survive a reset to Managed.
    customPathsSource: z.literal("host_override").optional(),
  }),
);
export type HostEffectiveCliSelection = z.infer<
  typeof hostEffectiveCliSelectionSchema
>;

/** All 6 cloud-synced `CLI & Args` option groups (`provider_options`). */
export const hostEffectiveProviderOptionsSchema = lazySchema(() =>
  z.object({
    nativeSubagents: z.boolean().optional(),
    nativeMemory: z.boolean().optional(),
    claudeArtifacts: z.boolean().optional(),
    claudeAgentLaunchNativeMemory: z.boolean().optional(),
    claudeAgentLaunchLeanSkills: z.boolean().optional(),
    claudeSessionNameTemplate: z.string().max(256).optional(),
    catalogProbeTimeoutSeconds: z.number().int().min(1).max(300).optional(),
  }),
);
export type HostEffectiveProviderOptions = z.infer<
  typeof hostEffectiveProviderOptionsSchema
>;

export const hostEffectiveShellSchema = lazySchema(() =>
  z.object({
    path: z.string().min(1).max(4096),
    args: z.array(z.string().max(4096)).max(64),
  }),
);
export type HostEffectiveShell = z.infer<typeof hostEffectiveShellSchema>;

/**
 * Effective MCP server entry on the host (`environment` shared/promotable vs
 * `machine_only` single-provider native config / `host_mcp_server`).
 * Never includes secret header values or auth tokens.
 */
export const hostEffectiveMcpServerSchema = lazySchema(() =>
  z.discriminatedUnion("scope", [
    z.object({
      scope: z.literal("environment"),
      name: z.string().min(1).max(256),
      mcpServerId: z.string().min(1).max(128).nullable().optional(),
      transport: z.enum(["stdio", "http"]),
      command: z.string().min(1).max(4096).optional(),
      args: z.array(z.string().max(4096)).max(64).optional(),
      url: z.string().min(1).max(2048).optional(),
      enabledByHarness: z.record(z.string().min(1).max(64), z.boolean()),
      toolToggles: z
        .record(
          z.string().min(1).max(64),
          z.record(z.string().max(256), z.boolean()),
        )
        .optional(),
    }),
    z.object({
      scope: z.literal("machine_only"),
      harnessId: z.string().min(1).max(64),
      name: z.string().min(1).max(256),
      transport: z.enum(["stdio", "http"]),
      command: z.string().min(1).max(4096).optional(),
      args: z.array(z.string().max(4096)).max(64).optional(),
      url: z.string().min(1).max(2048).optional(),
      enabled: z.boolean(),
      sourceLabel: z.string().min(1).max(256).optional(),
    }),
  ]),
);
export type HostEffectiveMcpServer = z.infer<
  typeof hostEffectiveMcpServerSchema
>;

/**
 * Effective skill entry on the host (`environment` Skill Store / built-in skill
 * vs `machine_only` local provider-folder skill).
 */
export const hostEffectiveSkillSchema = lazySchema(() =>
  z.discriminatedUnion("scope", [
    z.object({
      scope: z.literal("environment"),
      skillKey: z.string().min(1).max(512),
      name: z.string().min(1).max(256),
      enabledByHarness: z.record(z.string().min(1).max(64), z.boolean()),
    }),
    z.object({
      scope: z.literal("machine_only"),
      harnessId: z.string().min(1).max(64),
      name: z.string().min(1).max(256),
      enabled: z.boolean(),
      origin: z.enum(["folder", "added"]),
      sourceLabel: z.string().min(1).max(256).optional(),
    }),
  ]),
);
export type HostEffectiveSkill = z.infer<typeof hostEffectiveSkillSchema>;

export const hostEffectiveModelProviderSourceKindSchema = lazySchema(() =>
  z.enum(["api_key", "oauth", "env", "config", "custom"]),
);
export type HostEffectiveModelProviderSourceKind = z.infer<
  typeof hostEffectiveModelProviderSourceKindSchema
>;

/**
 * Effective OpenCode model-provider visibility & origin metadata on the host.
 * Never carries API keys or secret values.
 */
export const hostEffectiveModelProviderSchema = lazySchema(() =>
  z.object({
    harnessId: z.string().min(1).max(64),
    modelProviderId: z.string().min(1).max(64),
    origin: z.enum(["traycer_cloud", "local_native"]),
    hidden: z.boolean(),
    sourceKind: hostEffectiveModelProviderSourceKindSchema.optional(),
  }),
);
export type HostEffectiveModelProvider = z.infer<
  typeof hostEffectiveModelProviderSchema
>;

/**
 * Declarative effective settings hashed into `snapshotHash`.
 * Contains ONLY Traycer-configured / environment-projected settings (never
 * process or shell environment dumps, never raw credentials).
 */
export const hostEffectiveDeclarativeSettingsSchema = lazySchema(() =>
  z.object({
    providerAccounts: z.array(hostEffectiveProviderAccountSchema).optional(),
    providerEnabled: z.record(z.string().min(1).max(64), z.boolean()),
    cliSelections: z.record(
      z.string().min(1).max(64),
      hostEffectiveCliSelectionSchema,
    ),
    providerOptions: z.record(
      z.string().min(1).max(64),
      hostEffectiveProviderOptionsSchema,
    ),
    autoJudge: z.record(
      z.string().min(1).max(64),
      z.enum(["traycer", "provider"]),
    ),
    variables: z.record(z.string().min(1).max(256), z.string().max(64 * 1024)),
    providerEnvOverrides: z.record(
      z.string().min(1).max(64),
      z.record(
        z.string().min(1).max(256),
        z
          .string()
          .max(64 * 1024)
          .nullable(),
      ),
    ),
    shell: hostEffectiveShellSchema.nullable(),
    mcpServers: z.array(hostEffectiveMcpServerSchema),
    /**
     * Empty from this build on: a move reads the skills in use from the store.
     * Kept, because earlier computers list some and the hash covers them.
     */
    skills: z.array(hostEffectiveSkillSchema),
    modelProviders: z.array(hostEffectiveModelProviderSchema),
  }),
);
export type HostEffectiveDeclarativeSettings = z.infer<
  typeof hostEffectiveDeclarativeSettingsSchema
>;

/** Configured variable names the host reports as OpenCode connections. */
export const KNOWN_OPENCODE_ENV_TO_PROVIDER_ID: Readonly<
  Record<string, string>
> = Object.freeze({
  OPENCODE_API_KEY: "opencode",
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  OPENROUTER_API_KEY: "openrouter",
  GEMINI_API_KEY: "google",
  GOOGLE_GENERATIVE_AI_API_KEY: "google",
  XAI_API_KEY: "xai",
  GROQ_API_KEY: "groq",
  MISTRAL_API_KEY: "mistral",
  DEEPSEEK_API_KEY: "deepseek",
  TOGETHER_API_KEY: "togetherai",
  CEREBRAS_API_KEY: "cerebras",
  HF_TOKEN: "huggingface",
});

/**
 * Volatile probe telemetry explicitly EXCLUDED from `snapshotHash`.
 */
export const hostEffectiveTelemetrySchema = lazySchema(() =>
  z.object({
    openCodeKeyWitness: sha256HexSchema.optional(),
    /** Per harness, only names and switches. Missing means unreadable, {} means empty. */
    nativeMcpServers: z
      .record(
        z.string().min(1).max(64),
        z.record(z.string().min(1).max(256), z.boolean()),
      )
      .optional(),
    /** Review-only local state. None of these are writes for the destination. */
    maskedVariableNames: z.array(z.string().min(1).max(256)).optional(),
    /** Masks that survive a Personal leave and Local materialization. */
    retainedMaskedVariableNames: z.array(z.string().min(1).max(256)).optional(),
    retainedProviderOptions: z
      .record(
        z.string().min(1).max(64),
        hostEffectiveProviderOptionsSchema.pick({
          claudeSessionNameTemplate: true,
          catalogProbeTimeoutSeconds: true,
        }),
      )
      .optional(),
    /** No managed build exists on this host, so PATH is the default. */
    unmanagedHarnessIds: z.array(z.string().min(1).max(64)).optional(),
    /** Key slots on a Personal host, split by ownership for the team move review. */
    storedKeyHarnessIds: z.array(z.string().min(1).max(64)).optional(),
    personalKeyHarnessIds: z.array(z.string().min(1).max(64)).optional(),
    detectedVersions: z.record(
      z.string().min(1).max(64),
      z.string().max(128).nullable(),
    ),
    detectedPathVersions: z
      .record(z.string().min(1).max(4096), z.string().max(128).nullable())
      .optional(),
    accountLabels: z.record(
      z.string().min(1).max(64),
      z.string().max(320).nullable(),
    ),
    probedAt: z.number().int().nonnegative().nullable(),
    probeTimestamps: z
      .record(
        z.string().min(1).max(64),
        z.number().int().nonnegative().nullable(),
      )
      .optional(),
  }),
);
export type HostEffectiveTelemetry = z.infer<
  typeof hostEffectiveTelemetrySchema
>;

export const hostEffectiveSettingsSnapshotSchemaV10 = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    hostOs: z.enum(HOST_OS_VALUES),
    bindingKind: hostEffectiveBindingKindSchema,
    environmentId: z.string().min(1).nullable(),
    teamId: z.string().min(1).nullable().optional(),
    sharingGeneration: z.number().int().nonnegative(),
    environmentRevision: z.string().min(1).nullable(),
    overrideRevision: z.string().min(1).nullable(),
    snapshotHash: sha256HexSchema,
    declarative: hostEffectiveDeclarativeSettingsSchema,
    // Keep the released 1.0 response independent of later probe fields.
    telemetry: hostEffectiveTelemetrySchema.pick({
      detectedVersions: true,
      detectedPathVersions: true,
      accountLabels: true,
      probedAt: true,
      probeTimestamps: true,
    }),
  }),
);
export type HostEffectiveSettingsSnapshotV10 = z.infer<
  typeof hostEffectiveSettingsSnapshotSchemaV10
>;
export const hostEffectiveSettingsReadV10 = defineRpcContract({
  method: "host.effectiveSettings.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostEffectiveSettingsReadRequestSchema,
  responseSchema: hostEffectiveSettingsSnapshotSchemaV10,
});

/** 1.1 adds optional move telemetry. Absence on older hosts means unknown. */
export const hostEffectiveSettingsReadResponseSchema = lazySchema(() =>
  hostEffectiveSettingsSnapshotSchemaV10.extend({
    telemetry: hostEffectiveTelemetrySchema,
  }),
);
export type HostEffectiveSettingsReadResponse = z.infer<
  typeof hostEffectiveSettingsReadResponseSchema
>;
export type HostEffectiveSettingsSnapshot = HostEffectiveSettingsReadResponse;

export const hostEffectiveSettingsReadV11 = defineRpcContract({
  method: "host.effectiveSettings.read",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostEffectiveSettingsReadRequestSchema,
  responseSchema: lazySchema(() =>
    hostEffectiveSettingsSnapshotSchemaV10.extend({
      telemetry: hostEffectiveTelemetrySchema.omit({
        openCodeKeyWitness: true,
      }),
    }),
  ),
});

export const hostEffectiveSettingsReadV12 = defineRpcContract({
  method: "host.effectiveSettings.read",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: hostEffectiveSettingsReadRequestSchema,
  responseSchema: hostEffectiveSettingsReadResponseSchema,
});
export const hostEffectiveSettingsReadUpgradeV11ToV12 = defineUpgradePath<
  typeof hostEffectiveSettingsReadV11,
  typeof hostEffectiveSettingsReadV12
>({
  from: hostEffectiveSettingsReadV11.schemaVersion,
  to: hostEffectiveSettingsReadV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostEffectiveSettingsReadUpgradeV10ToV11 = defineUpgradePath<
  typeof hostEffectiveSettingsReadV10,
  typeof hostEffectiveSettingsReadV11
>({
  from: hostEffectiveSettingsReadV10.schemaVersion,
  to: hostEffectiveSettingsReadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** Locale-independent UTF-16 code-unit string comparator. */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareNullableCodeUnits(
  left: string | null,
  right: string | null,
): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return compareCodeUnits(left, right);
}

function compareBooleans(left: boolean, right: boolean): number {
  return left === right ? 0 : left ? 1 : -1;
}

function compareSnapshotMcpServers(
  left: HostEffectiveMcpServer,
  right: HostEffectiveMcpServer,
): number {
  if (left.scope !== right.scope) {
    return left.scope === "environment" ? -1 : 1;
  }
  if (left.scope === "environment" && right.scope === "environment") {
    const byName = compareCodeUnits(left.name, right.name);
    if (byName !== 0) return byName;
    const byId = compareNullableCodeUnits(
      left.mcpServerId ?? null,
      right.mcpServerId ?? null,
    );
    if (byId !== 0) return byId;
  } else if (left.scope === "machine_only" && right.scope === "machine_only") {
    const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
    if (byHarness !== 0) return byHarness;
    const byName = compareCodeUnits(left.name, right.name);
    if (byName !== 0) return byName;
  }
  const byTransport = compareCodeUnits(left.transport, right.transport);
  if (byTransport !== 0) return byTransport;
  return compareCodeUnits(
    canonicalJsonStringify(left),
    canonicalJsonStringify(right),
  );
}

function compareSnapshotSkills(
  left: HostEffectiveSkill,
  right: HostEffectiveSkill,
): number {
  if (left.scope !== right.scope) {
    return left.scope === "environment" ? -1 : 1;
  }
  if (left.scope === "environment" && right.scope === "environment") {
    const byKey = compareCodeUnits(left.skillKey, right.skillKey);
    if (byKey !== 0) return byKey;
    const byName = compareCodeUnits(left.name, right.name);
    if (byName !== 0) return byName;
  } else if (left.scope === "machine_only" && right.scope === "machine_only") {
    const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
    if (byHarness !== 0) return byHarness;
    const byName = compareCodeUnits(left.name, right.name);
    if (byName !== 0) return byName;
    const byOrigin = compareCodeUnits(left.origin, right.origin);
    if (byOrigin !== 0) return byOrigin;
  }
  return compareCodeUnits(
    canonicalJsonStringify(left),
    canonicalJsonStringify(right),
  );
}

function compareSnapshotModelProviders(
  left: HostEffectiveModelProvider,
  right: HostEffectiveModelProvider,
): number {
  const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
  if (byHarness !== 0) return byHarness;
  const byProvider = compareCodeUnits(
    left.modelProviderId,
    right.modelProviderId,
  );
  if (byProvider !== 0) return byProvider;
  const byOrigin = compareCodeUnits(left.origin, right.origin);
  if (byOrigin !== 0) return byOrigin;
  const byHidden = compareBooleans(left.hidden, right.hidden);
  if (byHidden !== 0) return byHidden;
  const bySourceKind = compareNullableCodeUnits(
    left.sourceKind ?? null,
    right.sourceKind ?? null,
  );
  if (bySourceKind !== 0) return bySourceKind;
  return compareCodeUnits(
    canonicalJsonStringify(left),
    canonicalJsonStringify(right),
  );
}

/**
 * Normalizes array ordering inside `declarative` and computes the canonical
 * 64-hex SHA-256 `snapshotHash`. Telemetry is never included.
 */
export function computeEffectiveSettingsSnapshotHash(
  declarative: HostEffectiveDeclarativeSettings,
): string {
  const normalizedAccounts = [...(declarative.providerAccounts ?? [])]
    .map((account) => ({
      harnessId: account.harnessId,
      label: account.label,
      profileId: account.profileId ?? null,
      shared: account.shared ?? false,
    }))
    .sort((left, right) => {
      const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
      if (byHarness !== 0) return byHarness;
      const byProfile = compareNullableCodeUnits(
        left.profileId,
        right.profileId,
      );
      if (byProfile !== 0) return byProfile;
      const byLabel = compareCodeUnits(left.label, right.label);
      if (byLabel !== 0) return byLabel;
      return compareBooleans(left.shared, right.shared);
    });

  const normalizedCliSelections: Record<string, unknown> = {};
  for (const [harnessId, cli] of Object.entries(declarative.cliSelections)) {
    normalizedCliSelections[harnessId] = {
      selection: cli.selection,
      path: cli.path,
      pinnedVersion: cli.pinnedVersion,
      ...(cli.line !== undefined ? { line: cli.line } : {}),
      ...(cli.customPaths !== undefined && cli.customPaths.length > 0
        ? { customPaths: [...cli.customPaths].sort(compareCodeUnits) }
        : {}),
      ...(cli.customPathsSource !== undefined
        ? { customPathsSource: cli.customPathsSource }
        : {}),
    };
  }

  const normalizedMcpServers = declarative.mcpServers
    .map((entry) =>
      entry.scope === "environment"
        ? {
            ...entry,
            mcpServerId: entry.mcpServerId ?? null,
          }
        : entry,
    )
    .sort(compareSnapshotMcpServers);

  const normalizedSkills = [...declarative.skills].sort(compareSnapshotSkills);

  const normalizedModelProviders = [...declarative.modelProviders].sort(
    compareSnapshotModelProviders,
  );

  return canonicalJsonSha256({
    providerAccounts: normalizedAccounts,
    providerEnabled: declarative.providerEnabled,
    cliSelections: normalizedCliSelections,
    providerOptions: declarative.providerOptions,
    autoJudge: declarative.autoJudge,
    variables: declarative.variables,
    providerEnvOverrides: declarative.providerEnvOverrides,
    shell: declarative.shell,
    mcpServers: normalizedMcpServers,
    skills: normalizedSkills,
    modelProviders: normalizedModelProviders,
  });
}
