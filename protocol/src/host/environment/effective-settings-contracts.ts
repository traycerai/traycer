import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import { HOST_OS_VALUES } from "@traycer/protocol/host/environment/host-os";

/**
 * `host.effectiveSettings.read@1.0` — fast disk + in-memory cache read of what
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

/** Effective CLI selection, custom/PATH binary path, or pinned Managed version. */
export const hostEffectiveCliSelectionSchema = lazySchema(() =>
  z.object({
    selection: z.enum(["bundled", "path", "custom"]),
    path: z.string().min(1).max(4096).nullable(),
    pinnedVersion: z.string().min(1).max(64).nullable(),
    line: z.union([z.literal(1), z.literal(2)]).optional(),
    customPaths: z.array(z.string().min(1).max(4096)).max(32).optional(),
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
    skills: z.array(hostEffectiveSkillSchema),
    modelProviders: z.array(hostEffectiveModelProviderSchema),
  }),
);
export type HostEffectiveDeclarativeSettings = z.infer<
  typeof hostEffectiveDeclarativeSettingsSchema
>;

/**
 * Volatile probe telemetry explicitly EXCLUDED from `snapshotHash`.
 */
export const hostEffectiveTelemetrySchema = lazySchema(() =>
  z.object({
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
    telemetry: hostEffectiveTelemetrySchema,
  }),
);
export type HostEffectiveSettingsSnapshotV10 = z.infer<
  typeof hostEffectiveSettingsSnapshotSchemaV10
>;
export type HostEffectiveSettingsSnapshot = HostEffectiveSettingsSnapshotV10;

export const hostEffectiveSettingsReadResponseSchema =
  hostEffectiveSettingsSnapshotSchemaV10;
export type HostEffectiveSettingsReadResponse =
  HostEffectiveSettingsSnapshotV10;

export const hostEffectiveSettingsReadV10 = defineRpcContract({
  method: "host.effectiveSettings.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostEffectiveSettingsReadRequestSchema,
  responseSchema: hostEffectiveSettingsSnapshotSchemaV10,
});

function mcpSortKey(entry: HostEffectiveMcpServer): string {
  return entry.scope === "environment"
    ? `0:${entry.name}`
    : `1:${entry.harnessId}:${entry.name}`;
}

function skillSortKey(entry: HostEffectiveSkill): string {
  return entry.scope === "environment"
    ? `0:${entry.skillKey}`
    : `1:${entry.harnessId}:${entry.name}`;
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
      const byHarness = left.harnessId.localeCompare(right.harnessId);
      if (byHarness !== 0) return byHarness;
      const byProfile = (left.profileId ?? "").localeCompare(
        right.profileId ?? "",
      );
      if (byProfile !== 0) return byProfile;
      return left.label.localeCompare(right.label);
    });

  const normalizedCliSelections: Record<string, unknown> = {};
  for (const [harnessId, cli] of Object.entries(declarative.cliSelections)) {
    normalizedCliSelections[harnessId] = {
      selection: cli.selection,
      path: cli.path,
      pinnedVersion: cli.pinnedVersion,
      ...(cli.line !== undefined ? { line: cli.line } : {}),
      ...(cli.customPaths !== undefined && cli.customPaths.length > 0
        ? { customPaths: [...cli.customPaths].sort() }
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
    .sort((left, right) => mcpSortKey(left).localeCompare(mcpSortKey(right)));

  const normalizedSkills = [...declarative.skills].sort((left, right) =>
    skillSortKey(left).localeCompare(skillSortKey(right)),
  );

  const normalizedModelProviders = [...declarative.modelProviders].sort(
    (left, right) => {
      const byHarness = left.harnessId.localeCompare(right.harnessId);
      if (byHarness !== 0) return byHarness;
      const byProvider = left.modelProviderId.localeCompare(
        right.modelProviderId,
      );
      if (byProvider !== 0) return byProvider;
      return left.origin.localeCompare(right.origin);
    },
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
