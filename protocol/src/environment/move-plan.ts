import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  canonicalJsonSha256,
  canonicalJsonStringify,
} from "@traycer/protocol/environment/canonical-sha256";
import {
  AMBIENT_AUTH_PROVIDER_IDS,
  PROVIDER_ID_VALUES,
  PROVIDER_KEY_PROVIDER_IDS,
  type ProviderId,
} from "@traycer/protocol/host/provider-ids";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  packIdForHarness,
  packIdForProviderInEnvironment,
} from "@traycer/protocol/host/provider-pack-map";
import {
  HOST_OS_VALUES,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import {
  canonicalEnvOverrideKey,
  canonicalEnvOverridePrefix,
  chooseEnvOverrideRow,
  parseEnvOverrideKey,
} from "@traycer/protocol/host/environment/env-override-key";
import {
  harnessIdOfProvider,
  providerIdOfHarness,
} from "@traycer/protocol/host/environment/item-identity";
import {
  compareCodeUnits,
  computeEffectiveSettingsSnapshotHash,
  hostEffectiveDeclarativeSettingsSchema,
  hostEffectiveProviderOptionsSchema,
  MAX_EFFECTIVE_CLI_CUSTOM_PATHS,
  KNOWN_OPENCODE_ENV_TO_PROVIDER_ID,
  type HostEffectiveCliSelection,
  type HostEffectiveDeclarativeSettings,
  type HostEffectiveMcpServer,
  type HostEffectiveModelProvider,
  type HostEffectiveProviderAccount,
  type HostEffectiveProviderOptions,
  type HostEffectiveSettingsSnapshot,
  type HostEffectiveShell,
  type HostEffectiveTelemetry,
} from "@traycer/protocol/host/environment/effective-settings-contracts";

/**
 * Pure, deterministic, zero-I/O one-plan move engine shared across OSS clients
 * (`clients/shared`, `clients/gui-app`) and internal services (`authn-v3`,
 * `traycer-host`). Zero `node:crypto` or Node-only imports.
 */

const sha256HexSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/u));

export const MOVE_UNSET_TEXT = "Unset";

export function moveNotInDestinationText(destinationLabel: string): string {
  return `Not in ${destinationLabel}`;
}

export const MOVE_DIRECTIONS = [
  "local_to_personal",
  "personal_to_local",
  "local_to_team",
  "personal_to_team",
  "personal_to_personal",
  "team_to_local",
  "team_to_team",
  "team_to_personal",
] as const;
export const moveDirectionSchema = lazySchema(() => z.enum(MOVE_DIRECTIONS));
export type MoveDirection = z.infer<typeof moveDirectionSchema>;

export const MOVE_ENVIRONMENT_OS_VALUES = [
  "any",
  "linux",
  "macos",
  "windows",
] as const;
export const moveEnvironmentOsSchema = lazySchema(() =>
  z.enum(MOVE_ENVIRONMENT_OS_VALUES),
);
export type MoveEnvironmentOs = z.infer<typeof moveEnvironmentOsSchema>;

export const MOVE_ROW_CATEGORIES = [
  "remote_access",
  "replaced",
  "gain",
  "stay",
  "move",
  "keep",
  "depart",
  "same",
] as const;
export const moveRowCategorySchema = lazySchema(() =>
  z.enum(MOVE_ROW_CATEGORIES),
);
export type MoveRowCategory = z.infer<typeof moveRowCategorySchema>;

export const MOVE_ROW_SETTING_KINDS = [
  "remote_access",
  "provider_account",
  "provider_enabled",
  "cli",
  "provider_auto_judge",
  "provider_options",
  "variable",
  "shell",
  "provider_env",
  "connector",
  "skill",
  "model_provider",
  "machine_connector",
  "machine_model_provider",
] as const;
export const moveRowSettingKindSchema = lazySchema(() =>
  z.enum(MOVE_ROW_SETTING_KINDS),
);
export type MoveRowSettingKind = z.infer<typeof moveRowSettingKindSchema>;

export const moveRowSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    category: moveRowCategorySchema,
    settingKind: moveRowSettingKindSchema,
    key: z.string().min(1),
    keys: z.array(z.string().min(1)).min(1),
    harnessId: z.string().min(1).nullable(),
    os: moveEnvironmentOsSchema.nullable(),
    label: z.string().min(1),
    before: z.string().nullable(),
    after: z.string().nullable(),
    beforeDetail: z.string().nullable(),
    afterDetail: z.string().nullable(),
  }),
);
export type MoveRow = z.infer<typeof moveRowSchema>;

export const moveEnvironmentItemSchema = lazySchema(() =>
  z.object({
    kind: z.string().min(1).max(64),
    key: z.string().min(1).max(3072),
    os: moveEnvironmentOsSchema,
    value: z.json(),
    revision: z.string().min(1).optional(),
  }),
);
export type MoveEnvironmentItem = z.infer<typeof moveEnvironmentItemSchema>;

export const moveCloudEnvironmentSnapshotSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["personal", "team"]),
    environmentId: z.string().min(1),
    label: z.string().min(1),
    teamId: z.string().min(1).nullable(),
    revision: z.string().min(1),
    hostCount: z.number().int().nonnegative(),
    items: z.array(moveEnvironmentItemSchema),
    modelProviderKeys: z
      .array(
        z.object({
          harnessId: z.string().min(1).max(64),
          modelProviderId: z.string().min(1).max(64),
          sourceKind: z.enum(["api_key", "config", "custom"]).optional(),
        }),
      )
      .optional(),
    providerKeys: z
      .array(
        z.object({
          harnessId: z.string().min(1).max(64),
          label: z.string().min(1).max(320).optional(),
        }),
      )
      .optional(),
  }),
);
export type MoveCloudEnvironmentSnapshot = z.infer<
  typeof moveCloudEnvironmentSnapshotSchema
>;

export const moveStoredTeamSourceSchema = lazySchema(() =>
  z.object({
    environment: moveCloudEnvironmentSnapshotSchema,
    hostOverrides: z.array(
      z.object({
        kind: z.string().min(1).max(64),
        key: z.string().min(1).max(3072),
        value: z.json(),
      }),
    ),
  }),
);
export type MoveStoredTeamSource = z.infer<typeof moveStoredTeamSourceSchema>;

export const MOVE_PUT_ITEM_KINDS = [
  "variable",
  "shell",
  "env_override",
  "provider_enabled",
  "provider_auto_judge",
  "provider_options",
  "pack_policy",
  "mcp_server",
  "model_provider_config",
] as const;
export const movePutItemKindSchema = lazySchema(() =>
  z.enum(MOVE_PUT_ITEM_KINDS),
);
export type MovePutItemKind = z.infer<typeof movePutItemKindSchema>;

export const MOVE_CREDENTIAL_HANDOFFS = [
  "existing_personal",
  "team_enrolled_key",
  "delegated_personal",
  "await_local_sign_in",
] as const;
export const moveCredentialHandoffSchema = lazySchema(() =>
  z.enum(MOVE_CREDENTIAL_HANDOFFS),
);
export type MoveCredentialHandoff = z.infer<typeof moveCredentialHandoffSchema>;

export const moveOperationSchema = lazySchema(() =>
  z.discriminatedUnion("op", [
    z.object({
      op: z.literal("put_environment_item"),
      environmentId: z.string().min(1),
      kind: movePutItemKindSchema,
      key: z.string().min(1),
      os: moveEnvironmentOsSchema,
      value: z.json(),
      requiresExecutableWrite: z.boolean(),
    }),
    z.object({
      op: z.literal("stage_environment_skill"),
      environmentId: z.string().min(1),
      skillKey: z.string().min(1),
      name: z.string().min(1),
      requiresExecutableWrite: z.boolean(),
    }),
    z.object({
      op: z.literal("stage_model_provider_key"),
      environmentId: z.string().min(1),
      harnessId: z.string().min(1),
      modelProviderId: z.string().min(1),
    }),
    z.object({
      op: z.literal("stage_provider_account"),
      environmentId: z.string().min(1),
      harnessId: z.string().min(1),
      label: z.string().min(1),
      profileId: z.string().min(1).nullable(),
    }),
    z.object({
      op: z.literal("put_host_override"),
      environmentId: z.string().min(1),
      hostId: z.string().min(1),
      kind: z.enum(["host_mcp_server", "cli_path", "variable", "env_override"]),
      origin: z.literal("provider_config").optional(),
      key: z.string().min(1),
      value: z.json(),
      requiresExecutableWrite: z.boolean(),
    }),
    z.object({
      op: z.literal("delete_all_host_overrides"),
      environmentId: z.string().min(1),
      hostId: z.string().min(1),
    }),
    z.object({
      op: z.literal("clear_team_environment"),
      teamId: z.string().min(1),
      environmentId: z.string().min(1),
      hostId: z.string().min(1),
      offline: z.boolean(),
    }),
    z.object({
      op: z.literal("bind_host_to_environment"),
      hostId: z.string().min(1),
      targetKind: z.enum(["personal", "team"]),
      targetEnvironmentId: z.string().min(1),
      targetTeamId: z.string().min(1).nullable(),
      credentialHandoff: moveCredentialHandoffSchema,
    }),
    z.object({
      op: z.literal("unbind_host_to_local"),
      hostId: z.string().min(1),
      fromKind: z.enum(["personal", "team"]),
      fromEnvironmentId: z.string().min(1).nullable(),
      fromTeamId: z.string().min(1).nullable(),
      keepLocal: z.boolean(),
    }),
    z.object({
      op: z.literal("materialize_local_settings"),
      hostId: z.string().min(1),
      declarative: hostEffectiveDeclarativeSettingsSchema,
      clearStaleCliPaths: z.boolean(),
    }),
  ]),
);
export type MoveOperation = z.infer<typeof moveOperationSchema>;

export const movePlanSummarySchema = lazySchema(() =>
  z.object({
    replacedCount: z.number().int().nonnegative(),
    gainCount: z.number().int().nonnegative(),
    stayCount: z.number().int().nonnegative(),
    moveCount: z.number().int().nonnegative(),
    keepCount: z.number().int().nonnegative(),
    departCount: z.number().int().nonnegative(),
    sameCount: z.number().int().nonnegative(),
    hasRemoteAccessChange: z.boolean(),
    offlineWipePending: z.boolean(),
    requiresExecutableWrite: z.boolean(),
    footerNote: z.string().min(1),
  }),
);
export type MovePlanSummary = z.infer<typeof movePlanSummarySchema>;

export const moveDisclosureSchema = lazySchema(() =>
  z.strictObject({
    additionalReaderCount: z.int().nonnegative(),
    stoppedChatCount: z.int().nonnegative(),
  }),
);
export const movePlanSchema = lazySchema(() =>
  z.object({
    planHash: sha256HexSchema,
    direction: moveDirectionSchema,
    hostId: z.string().min(1),
    hostName: z.string().min(1),
    sourceHostOs: z.enum(HOST_OS_VALUES),
    sourceEnvironmentId: z.string().min(1).nullable(),
    targetEnvironmentId: z.string().min(1).nullable(),
    targetTeamId: z.string().min(1).nullable(),
    firstMoveToPersonal: z.boolean(),
    sourceSnapshotHash: sha256HexSchema.nullable(),
    rows: z.array(moveRowSchema),
    choosableRowIds: z.array(z.string().min(1)).optional(),
    operations: z.array(moveOperationSchema),
    summary: movePlanSummarySchema,
  }),
);
export type MovePlan = z.infer<typeof movePlanSchema>;

/** A skill in use: `store:<id>`, or `builtin:<name>` for one of Traycer's own. */
export interface MoveSkill {
  readonly key: string;
  readonly name: string;
}

/**
 * The skills in use where the computer takes them from: the environment it is
 * in, or its owner's Personal while it is Local. The store reads both lists,
 * so they hold whatever the computer is running and whether or not it answers.
 */
export interface MoveSkills {
  readonly before: readonly MoveSkill[];
  readonly after: readonly MoveSkill[];
}

export interface MovePlanContext {
  readonly direction: MoveDirection;
  readonly hostId: string;
  readonly hostName: string;
  readonly sourceHostOs: HostOs;
  readonly sourceEnvironmentId: string | null;
  readonly sourceEnvironmentLabel: string | null;
  readonly sourceTeamId: string | null;
  readonly skills: MoveSkills;
  readonly isThisHost?: boolean | undefined;
  readonly sourceOnline?: boolean | undefined;
  readonly providerConnectorKeys?: ReadonlySet<string>;
  readonly storedSourceTeamSnapshot?: MoveStoredTeamSource | null | undefined;
}

export type MoveSourceSnapshotInput =
  | HostEffectiveSettingsSnapshot
  | HostEffectiveDeclarativeSettings
  | null;
export type MoveDestinationSnapshotInput = MoveCloudEnvironmentSnapshot | null;

// ── Launch-sensitive variable names & formatting helpers ────────────────────

const LAUNCH_SENSITIVE_NAMES: ReadonlySet<string> = new Set(
  [
    "PATH,SHELL,BASH_ENV,ENV,ZDOTDIR,PROMPT_COMMAND,IFS,EDITOR,VISUAL,PAGER",
    "BROWSER,NODE_OPTIONS,NODE_PATH,PYTHONPATH,PYTHONSTARTUP,PYTHONHOME",
    "PERL5LIB,PERL5OPT,RUBYLIB,RUBYOPT,JAVA_TOOL_OPTIONS,JDK_JAVA_OPTIONS",
    "_JAVA_OPTIONS,CLASSPATH,GIT_EXEC_PATH,GIT_TEMPLATE_DIR,GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM,COMSPEC,PATHEXT,PSMODULEPATH,SSH_ASKPASS,GIT_SSH",
  ]
    .join(",")
    .split(","),
);
const LAUNCH_SENSITIVE_PREFIXES = ["LD_", "DYLD_", "GIT_CONFIG_"] as const;
const LAUNCH_SENSITIVE_SUFFIXES = [
  "_COMMAND",
  "_ASKPASS",
  "_EXECUTABLE",
  "_PROGRAM",
  "_OPTIONS",
  "_OPTS",
] as const;

export function isLaunchSensitiveEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    LAUNCH_SENSITIVE_NAMES.has(upper) ||
    LAUNCH_SENSITIVE_PREFIXES.some((p) => upper.startsWith(p)) ||
    LAUNCH_SENSITIVE_SUFFIXES.some((s) => upper.endsWith(s))
  );
}

const CANONICAL_HARNESS_IDS: readonly string[] = [
  ...new Set(PROVIDER_ID_VALUES.map((id) => harnessIdOfProvider(id))),
];
const DEFAULT_ENABLED_HARNESS_IDS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "antigravity",
]);
const OPT_IN_ONLY_HARNESS_IDS: ReadonlySet<string> = new Set(["traycer"]);

function harnessName(harnessId: string): string {
  const providerId: ProviderId | null = providerIdOfHarness(harnessId);
  return providerId !== null ? PROVIDER_DISPLAY_NAMES[providerId] : harnessId;
}

function onOff(enabled: boolean): "On" | "Off" {
  return enabled ? "On" : "Off";
}

function autoJudgeText(id: string, judge: "traycer" | "provider"): string {
  return judge === "provider"
    ? `${harnessName(id)}'s classifier`
    : "Traycer's judge";
}

function shellText(shell: HostEffectiveShell): string {
  return [shell.path, ...shell.args]
    .map((part) =>
      part === "" || /[\s"]/u.test(part) ? JSON.stringify(part) : part,
    )
    .join(" ");
}

function quotedAccountLabels(labels: readonly string[]): string {
  return labels.map((label) => JSON.stringify(label)).join(", ");
}

function normalizeProviderOptions(
  o: HostEffectiveProviderOptions | undefined,
): HostEffectiveProviderOptions {
  if (o === undefined) return {};
  return {
    ...(o.nativeSubagents !== undefined
      ? { nativeSubagents: o.nativeSubagents }
      : {}),
    ...(o.nativeMemory !== undefined ? { nativeMemory: o.nativeMemory } : {}),
    ...(o.claudeArtifacts !== undefined
      ? { claudeArtifacts: o.claudeArtifacts }
      : {}),
    ...(o.claudeAgentLaunchNativeMemory !== undefined
      ? { claudeAgentLaunchNativeMemory: o.claudeAgentLaunchNativeMemory }
      : {}),
    ...(o.claudeAgentLaunchLeanSkills !== undefined
      ? { claudeAgentLaunchLeanSkills: o.claudeAgentLaunchLeanSkills }
      : {}),
    ...(o.claudeSessionNameTemplate !== undefined
      ? { claudeSessionNameTemplate: o.claudeSessionNameTemplate }
      : {}),
    ...(o.catalogProbeTimeoutSeconds !== undefined
      ? { catalogProbeTimeoutSeconds: o.catalogProbeTimeoutSeconds }
      : {}),
  };
}

function isOptsEmpty(opts: HostEffectiveProviderOptions): boolean {
  return Object.keys(opts).length === 0;
}

function formatOptsSummary(o: HostEffectiveProviderOptions): string {
  const p: string[] = [];
  if (o.nativeSubagents !== undefined)
    p.push(`Subagents ${onOff(o.nativeSubagents)}`);
  if (o.nativeMemory !== undefined) p.push(`Memory ${onOff(o.nativeMemory)}`);
  if (o.claudeArtifacts !== undefined)
    p.push(`Artifacts ${onOff(o.claudeArtifacts)}`);
  if (o.claudeAgentLaunchNativeMemory !== undefined) {
    p.push(
      `Agent launch · Provider memories ${onOff(o.claudeAgentLaunchNativeMemory)}`,
    );
  }
  if (o.claudeAgentLaunchLeanSkills !== undefined) {
    p.push(
      `Agent launch · Shorter skill list ${onOff(o.claudeAgentLaunchLeanSkills)}`,
    );
  }
  if (o.claudeSessionNameTemplate !== undefined) {
    p.push(`Session template ${o.claudeSessionNameTemplate}`);
  }
  if (o.catalogProbeTimeoutSeconds !== undefined) {
    p.push(`Catalog timeout ${String(o.catalogProbeTimeoutSeconds)}s`);
  }
  return p.join(" · ");
}

function isFullSnapshot(
  input: HostEffectiveSettingsSnapshot | HostEffectiveDeclarativeSettings,
): input is HostEffectiveSettingsSnapshot {
  return "declarative" in input && "snapshotHash" in input;
}

function isRec(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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

function compareProviderAccount(
  left: HostEffectiveProviderAccount,
  right: HostEffectiveProviderAccount,
): number {
  const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
  if (byHarness !== 0) return byHarness;
  const byLabel = compareCodeUnits(left.label, right.label);
  if (byLabel !== 0) return byLabel;
  const byProfile = compareNullableCodeUnits(
    left.profileId ?? null,
    right.profileId ?? null,
  );
  if (byProfile !== 0) return byProfile;
  return compareBooleans(left.shared ?? false, right.shared ?? false);
}

function compareMcpServerByName(
  left: HostEffectiveMcpServer,
  right: HostEffectiveMcpServer,
): number {
  const byName = compareCodeUnits(left.name, right.name);
  if (byName !== 0) return byName;
  const byScope = compareCodeUnits(left.scope, right.scope);
  if (byScope !== 0) return byScope;
  if (left.scope === "machine_only" && right.scope === "machine_only") {
    const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
    if (byHarness !== 0) return byHarness;
  } else if (left.scope === "environment" && right.scope === "environment") {
    const byId = compareNullableCodeUnits(
      left.mcpServerId ?? null,
      right.mcpServerId ?? null,
    );
    if (byId !== 0) return byId;
  }
  return compareCodeUnits(
    canonicalJsonStringify(left),
    canonicalJsonStringify(right),
  );
}

function compareModelProvider(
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
  return compareNullableCodeUnits(
    left.sourceKind ?? null,
    right.sourceKind ?? null,
  );
}

function compareMachineMcpServer(
  left: Extract<HostEffectiveMcpServer, { scope: "machine_only" }>,
  right: Extract<HostEffectiveMcpServer, { scope: "machine_only" }>,
): number {
  const byHarness = compareCodeUnits(left.harnessId, right.harnessId);
  if (byHarness !== 0) return byHarness;
  const byName = compareCodeUnits(left.name, right.name);
  if (byName !== 0) return byName;
  const byTransport = compareCodeUnits(left.transport, right.transport);
  if (byTransport !== 0) return byTransport;
  return compareCodeUnits(
    canonicalJsonStringify(left),
    canonicalJsonStringify(right),
  );
}

type NormalizedConnectorTransport =
  | {
      readonly kind: "http";
      readonly url: string;
    }
  | {
      readonly kind: "stdio";
      readonly command: string;
      readonly args: readonly string[];
    };

interface NormalizedConnectorConfig {
  readonly transport: NormalizedConnectorTransport | null;
  readonly toolToggles: Readonly<
    Record<string, Readonly<Record<string, boolean>>>
  > | null;
}

interface ConnectorConfigDiff {
  readonly sourceFacet: string;
  readonly destFacet: string;
}

function normalizeConnectorToolToggles(
  raw: unknown,
): Readonly<Record<string, Readonly<Record<string, boolean>>>> | null {
  if (raw === undefined) return {};
  if (!isRec(raw)) return null;
  const out: Record<string, Record<string, boolean>> = {};
  for (const [harnessKey, rawMap] of Object.entries(raw)) {
    if (!isRec(rawMap)) return null;
    const harnessMap: Record<string, boolean> = {};
    for (const [toolName, enabled] of Object.entries(rawMap)) {
      if (typeof enabled !== "boolean") return null;
      harnessMap[toolName] = enabled;
    }
    if (Object.keys(harnessMap).length > 0) {
      out[harnessKey] = harnessMap;
    }
  }
  return out;
}

function normalizeCloudConnectorConfig(
  v: Readonly<Record<string, unknown>>,
): NormalizedConnectorConfig {
  const toolToggles = normalizeConnectorToolToggles(v.toolToggles);
  const tr = readStr(v, "transport");
  if (tr === "http") {
    const rawUrl = readStr(v, "url");
    const url = rawUrl !== null ? rawUrl.trim() : "";
    const hasCommand =
      v.command !== undefined && v.command !== null && v.command !== "";
    const hasArgs =
      v.args !== undefined &&
      v.args !== null &&
      (!Array.isArray(v.args) || v.args.length > 0);
    return {
      transport:
        url.length > 0 && !hasCommand && !hasArgs
          ? { kind: "http", url }
          : null,
      toolToggles,
    };
  }
  if (tr === "stdio") {
    const rawCmd = readStr(v, "command");
    const command = rawCmd !== null ? rawCmd.trim() : "";
    const hasUrl = v.url !== undefined && v.url !== null && v.url !== "";
    let args: readonly string[] | null = null;
    if (v.args === undefined || v.args === null) {
      args = [];
    } else if (
      Array.isArray(v.args) &&
      v.args.every((entry): entry is string => typeof entry === "string")
    ) {
      args = [...v.args];
    }
    return {
      transport:
        command.length > 0 && !hasUrl && args !== null
          ? { kind: "stdio", command, args }
          : null,
      toolToggles,
    };
  }
  return { transport: null, toolToggles };
}

function normalizeSourceConnectorConfig(
  s: Extract<HostEffectiveMcpServer, { scope: "environment" }>,
): NormalizedConnectorConfig {
  const toolToggles = normalizeConnectorToolToggles(s.toolToggles);
  if (s.transport === "http") {
    const url = s.url !== undefined ? s.url.trim() : "";
    const hasCommand = s.command !== undefined && s.command.length > 0;
    const hasArgs = s.args !== undefined && s.args.length > 0;
    return {
      transport:
        url.length > 0 && !hasCommand && !hasArgs
          ? { kind: "http", url }
          : null,
      toolToggles,
    };
  }
  const command = s.command !== undefined ? s.command.trim() : "";
  const hasUrl = s.url !== undefined && s.url.length > 0;
  return {
    transport:
      command.length > 0 && !hasUrl
        ? {
            kind: "stdio",
            command,
            args: s.args !== undefined ? [...s.args] : [],
          }
        : null,
    toolToggles,
  };
}

function stringArraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function diffConnectorConfigs(
  source: NormalizedConnectorConfig,
  dest: NormalizedConnectorConfig,
  destLabel: string,
): ConnectorConfigDiff | null {
  if (
    source.transport === null ||
    dest.transport === null ||
    source.toolToggles === null ||
    dest.toolToggles === null
  ) {
    return {
      sourceFacet: "Current settings",
      destFacet: `${destLabel} settings`,
    };
  }
  const sourceFacets: string[] = [];
  const destFacets: string[] = [];
  if (source.transport.kind !== dest.transport.kind) {
    sourceFacets.push(
      source.transport.kind === "http" ? "Current HTTP" : "Current stdio",
    );
    destFacets.push(
      dest.transport.kind === "http"
        ? `${destLabel} HTTP`
        : `${destLabel} stdio`,
    );
  } else if (
    source.transport.kind === "http" &&
    dest.transport.kind === "http"
  ) {
    if (source.transport.url !== dest.transport.url) {
      sourceFacets.push("Current HTTP URL");
      destFacets.push(`${destLabel} HTTP URL`);
    }
  } else if (
    source.transport.kind === "stdio" &&
    dest.transport.kind === "stdio"
  ) {
    const cmdDiff = source.transport.command !== dest.transport.command;
    const argsDiff = !stringArraysEqual(
      source.transport.args,
      dest.transport.args,
    );
    if (cmdDiff && argsDiff) {
      sourceFacets.push("Current command & args");
      destFacets.push(`${destLabel} command & args`);
    } else if (cmdDiff) {
      sourceFacets.push("Current command");
      destFacets.push(`${destLabel} command`);
    } else if (argsDiff) {
      sourceFacets.push("Current args");
      destFacets.push(`${destLabel} args`);
    }
  }
  if (
    canonicalJsonStringify(source.toolToggles) !==
    canonicalJsonStringify(dest.toolToggles)
  ) {
    sourceFacets.push(
      sourceFacets.length === 0 ? "Current tool toggles" : "tool toggles",
    );
    destFacets.push(
      destFacets.length === 0 ? `${destLabel} tool toggles` : "tool toggles",
    );
  }
  if (sourceFacets.length === 0) return null;
  return {
    sourceFacet: sourceFacets.join(", "),
    destFacet: destFacets.join(", "),
  };
}

function enablementText(
  states: readonly boolean[],
  basis: readonly string[],
): string {
  const off = basis.filter((_, idx) => states[idx] === false);
  if (off.length === 0) return "On";
  if (off.length === basis.length) return "Off";
  return `Off for ${off.map((id) => harnessName(id)).join(", ")}`;
}

// ── Row & scalar diff builders ──────────────────────────────────────────────

function makeRow(
  category: MoveRowCategory,
  settingKind: MoveRowSettingKind,
  key: string,
  harnessId: string | null,
  label: string,
  before: string | null,
  after: string | null,
): MoveRow {
  return {
    id: category === "remote_access" ? key : `${category}:${key}`,
    category,
    settingKind,
    key,
    keys: [key],
    harnessId,
    os: null,
    label,
    before,
    after,
    beforeDetail: null,
    afterDetail: null,
  };
}

interface ScalarDiffSpec {
  readonly kind: MoveRowSettingKind;
  readonly key: string;
  readonly label: string;
  readonly source: string | null;
  readonly dest: string | null;
  readonly canMove: boolean;
  readonly onMove: ((val: string) => void) | null;
  readonly harnessId?: string | null;
  readonly absentDest?: string;
  readonly moveOs?: MoveEnvironmentOs | null;
  readonly compareOs?: MoveEnvironmentOs | null;
  readonly moveLabel?: string;
  readonly gainLabel?: string;
  readonly sameLabel?: string;
  readonly isSame?: boolean;
  readonly suppress?: boolean;
  /** Only a real pair of strings in the typed projection can be kept. */
  readonly onConflict?: (id: string) => void;
}

function diffScalarSetting(
  rows: MoveRow[],
  defaultAbsentDest: string,
  toggledHarnesses: ReadonlySet<string>,
  s: ScalarDiffSpec,
): void {
  const hid = s.harnessId ?? null;
  const cmpOs = s.compareOs ?? null;
  const suppress =
    s.suppress ??
    (hid !== null &&
      s.kind !== "provider_account" &&
      toggledHarnesses.has(hid));
  if (s.source !== null && s.dest === null) {
    if (s.canMove && s.onMove !== null) {
      const lbl = s.moveLabel ?? s.label;
      rows.push({
        ...makeRow("move", s.kind, s.key, hid, lbl, s.source, s.source),
        os: s.moveOs ?? null,
      });
      s.onMove(s.source);
    } else if (!suppress) {
      const aft = s.absentDest ?? defaultAbsentDest;
      rows.push({
        ...makeRow("replaced", s.kind, s.key, hid, s.label, s.source, aft),
        os: cmpOs,
      });
    }
  } else if (s.source === null && s.dest !== null) {
    if (!suppress) {
      const lbl = s.gainLabel ?? s.label;
      rows.push({
        ...makeRow("gain", s.kind, s.key, hid, lbl, null, s.dest),
        os: cmpOs,
      });
    }
  } else if (s.source !== null && s.dest !== null) {
    if (s.isSame ?? s.source === s.dest) {
      const lbl = s.sameLabel ?? s.label;
      rows.push({
        ...makeRow("same", s.kind, s.key, hid, lbl, s.dest, s.dest),
        os: cmpOs,
      });
    } else if (!suppress) {
      const row = makeRow(
        "replaced",
        s.kind,
        s.key,
        hid,
        s.label,
        s.source,
        s.dest,
      );
      rows.push({ ...row, os: cmpOs });
      s.onConflict?.(row.id);
    }
  }
}

// ── Cloud environment projection (dest[sourceHostOs] ?? dest["any"]) ────────

// A model key can be present without a visibility setting.
interface ProjectedModelProvider {
  readonly hidden: boolean | null;
}

interface ProjectedCloudState {
  readonly explicitEnabled: ReadonlyMap<string, boolean>;
  readonly autoJudge: ReadonlyMap<string, "traycer" | "provider">;
  readonly providerOptions: ReadonlyMap<string, HostEffectiveProviderOptions>;
  readonly packPolicies: ReadonlyMap<
    string,
    { readonly pinnedVersion: string | null; readonly autoDownload: boolean }
  >;
  readonly variables: ReadonlyMap<string, string>;
  readonly maskedVariables: ReadonlySet<string>;
  readonly shell: HostEffectiveShell | null;
  readonly providerEnv: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly mcpServers: ReadonlyMap<
    string,
    {
      readonly name: string;
      readonly mcpServerId: string | null;
      readonly offFor: ReadonlySet<string>;
      readonly config: NormalizedConnectorConfig;
    }
  >;
  readonly modelProviders: ReadonlyMap<
    string,
    ReadonlyMap<string, ProjectedModelProvider>
  >;
  readonly accountsByHarness: ReadonlyMap<string, readonly string[]>;
}

function projectPerOsItems(
  items: readonly MoveEnvironmentItem[],
  kind: string,
  hostOs: HostOs,
): Map<string, MoveEnvironmentItem> {
  const out = new Map<string, MoveEnvironmentItem>();
  for (const item of items) {
    if (item.kind !== kind) continue;
    if (
      item.os === hostOs ||
      (item.os === "any" && out.get(item.key)?.os !== hostOs)
    )
      out.set(item.key, item);
  }
  return out;
}

function readStr(
  obj: Readonly<Record<string, unknown>>,
  field: string,
): string | null {
  return typeof obj[field] === "string" ? obj[field] : null;
}

function readBool(
  obj: Readonly<Record<string, unknown>>,
  field: string,
): boolean | null {
  return typeof obj[field] === "boolean" ? obj[field] : null;
}

function readShellValue(raw: unknown): HostEffectiveShell | null {
  if (!isRec(raw)) return null;
  const path = readStr(raw, "path");
  if (path === null || path.length === 0) return null;
  const args = Array.isArray(raw.args)
    ? raw.args.filter((e): e is string => typeof e === "string")
    : [];
  return { path, args };
}

function splitColon(key: string): readonly [string, string] | null {
  const sep = key.indexOf(":");
  return sep > 0 ? [key.slice(0, sep), key.slice(sep + 1)] : null;
}

function projectCloudSnapshot(
  snapshot: MoveCloudEnvironmentSnapshot,
  hostOs: HostOs,
): ProjectedCloudState {
  const explicitEnabled = new Map<string, boolean>();
  const autoJudge = new Map<string, "traycer" | "provider">();
  const providerOptions = new Map<string, HostEffectiveProviderOptions>();
  const packPolicies = new Map<
    string,
    { readonly pinnedVersion: string | null; readonly autoDownload: boolean }
  >();
  const mcpServers = new Map<
    string,
    {
      readonly name: string;
      readonly mcpServerId: string | null;
      readonly offFor: ReadonlySet<string>;
      readonly config: NormalizedConnectorConfig;
    }
  >();
  const modelProviders = new Map<string, Map<string, ProjectedModelProvider>>();
  const accountsMap = new Map<string, string[]>();

  const ensureMprov = (id: string): Map<string, ProjectedModelProvider> => {
    const cur =
      modelProviders.get(id) ?? new Map<string, ProjectedModelProvider>();
    modelProviders.set(id, cur);
    return cur;
  };
  const addAccount = (harnessId: string, label: string): void => {
    const list = accountsMap.get(harnessId) ?? [];
    if (!list.includes(label)) list.push(label);
    accountsMap.set(harnessId, list);
  };

  for (const mp of snapshot.modelProviderKeys ?? []) {
    const map = ensureMprov(mp.harnessId);
    if (!map.has(mp.modelProviderId)) {
      map.set(mp.modelProviderId, { hidden: null });
    }
  }
  for (const pk of snapshot.providerKeys ?? []) {
    addAccount(pk.harnessId, pk.label ?? "API key");
  }

  for (const item of snapshot.items) {
    if (!isRec(item.value)) continue;
    const v = item.value;
    switch (item.kind) {
      case "provider_enabled": {
        const en = readBool(v, "enabled");
        if (en !== null) explicitEnabled.set(item.key, en);
        break;
      }
      case "provider_auto_judge": {
        const j = readStr(v, "autoJudge");
        if (j === "traycer" || j === "provider") {
          autoJudge.set(item.key, j);
        }
        break;
      }
      case "provider_options": {
        const parsed = hostEffectiveProviderOptionsSchema.safeParse(v);
        const norm = parsed.success
          ? normalizeProviderOptions(parsed.data)
          : {};
        if (!isOptsEmpty(norm)) {
          providerOptions.set(item.key, {
            ...(providerOptions.get(item.key) ?? {}),
            ...norm,
          });
        }
        break;
      }
      case "pack_policy":
        packPolicies.set(item.key, {
          pinnedVersion: readStr(v, "pinnedVersion"),
          autoDownload: readBool(v, "autoDownload") ?? true,
        });
        break;
      case "mcp_server":
        mcpServers.set(item.key, {
          name: item.key,
          mcpServerId: readStr(v, "mcpServerId"),
          offFor: new Set(
            Array.isArray(v.offFor)
              ? v.offFor.filter((e): e is string => typeof e === "string")
              : [],
          ),
          config: normalizeCloudConnectorConfig(v),
        });
        break;
      case "model_provider_config": {
        const parts = splitColon(item.key);
        const hidden = readBool(v, "hidden");
        if (parts !== null && hidden !== null) {
          ensureMprov(parts[0]).set(parts[1], { hidden });
        }
        break;
      }
      case "managed_profile": {
        if (readBool(v, "enabled") === false) break;
        if (readStr(v, "mergedInto") !== null) break;
        const parts = splitColon(item.key);
        const hid = readStr(v, "harnessId") ?? (parts ? parts[0] : item.key);
        const lbl =
          readStr(v, "accountIdentity") ?? readStr(v, "name") ?? "Account";
        addAccount(hid, lbl);
        break;
      }
      default:
        break;
    }
  }

  const variables = new Map<string, string>();
  const maskedVariables = new Set<string>();
  for (const [k, { value: raw }] of projectPerOsItems(
    snapshot.items,
    "variable",
    hostOs,
  )) {
    const val = isRec(raw) ? readStr(raw, "value") : null;
    if (val !== null) variables.set(k, val);
    else if (isRec(raw) && raw.value === null) maskedVariables.add(k);
  }
  const shell = readShellValue(
    projectPerOsItems(snapshot.items, "shell", hostOs).get("shell")?.value,
  );
  const providerEnv = new Map<string, Map<string, string>>();
  const envOverrideGroups = new Map<
    string,
    {
      readonly key: string;
      readonly os: MoveEnvironmentOs;
      readonly revision: string | null;
      readonly value: string;
    }[]
  >();
  for (const item of snapshot.items) {
    if (item.kind !== "env_override") continue;
    const val = isRec(item.value) ? readStr(item.value, "value") : null;
    if (val === null) continue;
    const canonicalKey = canonicalEnvOverrideKey(item.key);
    const group = envOverrideGroups.get(canonicalKey) ?? [];
    group.push({
      key: item.key,
      os: item.os,
      revision: item.revision ?? null,
      value: val,
    });
    envOverrideGroups.set(canonicalKey, group);
  }
  for (const canonicalKey of [...envOverrideGroups.keys()].sort(
    compareCodeUnits,
  )) {
    const group = envOverrideGroups.get(canonicalKey);
    if (group === undefined) continue;
    const winner = chooseEnvOverrideRow(group, hostOs);
    if (winner === null) continue;
    const parts = parseEnvOverrideKey(canonicalKey);
    if (parts === null) continue;
    const map = providerEnv.get(parts.prefix) ?? new Map<string, string>();
    map.set(parts.name, winner.value);
    providerEnv.set(parts.prefix, map);
  }

  return {
    explicitEnabled,
    autoJudge,
    providerOptions,
    packPolicies,
    variables,
    maskedVariables,
    shell,
    providerEnv,
    mcpServers,
    modelProviders,
    accountsByHarness: accountsMap,
  };
}

function sharedItemDisplay(
  name: string,
  enabledByHarness: Readonly<Record<string, boolean>>,
  harnesses: readonly string[],
): { label: string; state: string | null } {
  const known = harnesses.filter((id) => Object.hasOwn(enabledByHarness, id));
  if (!known.length) return { label: name, state: null };
  const state = enablementText(
    known.map((id) => enabledByHarness[id] === true),
    known,
  );
  return { label: state === "On" ? name : `${name} · ${state}`, state };
}

function allHarnessesOrdered(extraKeys: Iterable<string>): readonly string[] {
  const seen = new Set<string>(CANONICAL_HARNESS_IDS);
  const extras: string[] = [];
  for (const key of extraKeys) {
    if (!seen.has(key)) {
      seen.add(key);
      extras.push(key);
    }
  }
  return [...CANONICAL_HARNESS_IDS, ...extras.sort(compareCodeUnits)];
}

function sourceProviderEnvForHarness(
  providerEnvOverrides: Readonly<
    Record<string, Readonly<Record<string, string | null>>>
  >,
  harnessId: string,
): Readonly<Record<string, string | null>> {
  const merged = new Map<string, string | null>();
  for (const [prefix, map] of Object.entries(providerEnvOverrides)) {
    if (
      canonicalEnvOverridePrefix(prefix) !== harnessId ||
      prefix === harnessId
    ) {
      continue;
    }
    for (const [name, value] of Object.entries(map)) {
      merged.set(name, value);
    }
  }
  const canonical = providerEnvOverrides[harnessId];
  if (canonical !== undefined) {
    for (const [name, value] of Object.entries(canonical)) {
      merged.set(name, value);
    }
  }
  return Object.fromEntries(merged);
}

function collectDeclarativeHarnessKeys(
  d: HostEffectiveDeclarativeSettings,
): readonly string[] {
  return [
    ...Object.keys(d.providerEnabled),
    ...Object.keys(d.cliSelections),
    ...Object.keys(d.autoJudge),
    ...Object.keys(d.providerOptions),
    ...Object.keys(d.providerEnvOverrides).map(canonicalEnvOverridePrefix),
    ...(d.providerAccounts ?? []).map((e) => e.harnessId),
    ...d.modelProviders.map((e) => e.harnessId),
    ...d.mcpServers.flatMap((e) =>
      e.scope === "machine_only" ? [e.harnessId] : [],
    ),
  ];
}

function hasSourceArtifactsForHarness(
  d: HostEffectiveDeclarativeSettings,
  id: string,
): boolean {
  const cli = d.cliSelections[id];
  return (
    (d.providerAccounts ?? []).some((a) => a.harnessId === id) ||
    (cli !== undefined &&
      (cli.selection !== "bundled" || cli.pinnedVersion !== null)) ||
    d.autoJudge[id] !== undefined ||
    !isOptsEmpty(normalizeProviderOptions(d.providerOptions[id])) ||
    Object.keys(sourceProviderEnvForHarness(d.providerEnvOverrides, id))
      .length > 0 ||
    d.modelProviders.some((mp) => mp.harnessId === id) ||
    d.mcpServers.some((e) => e.scope === "machine_only" && e.harnessId === id)
  );
}

function isSourceHarnessActive(
  d: HostEffectiveDeclarativeSettings,
  id: string,
): boolean {
  return (
    d.providerEnabled[id] ??
    (DEFAULT_ENABLED_HARNESS_IDS.has(id) || hasSourceArtifactsForHarness(d, id))
  );
}

function hasStoredKey(
  snapshot: MoveCloudEnvironmentSnapshot,
  id: string,
): boolean {
  return (
    snapshot.providerKeys?.some((key) => key.harnessId === id) === true &&
    PROVIDER_KEY_PROVIDER_IDS.some(
      (provider) => harnessIdOfProvider(provider) === id,
    )
  );
}

function enabledAfterClearing(id: string, storedKey: boolean): boolean {
  return (
    DEFAULT_ENABLED_HARNESS_IDS.has(id) ||
    (!OPT_IN_ONLY_HARNESS_IDS.has(id) && storedKey)
  );
}

function resolvePackId(
  harnessId: string,
  envKind: "personal" | "team",
): string | null {
  const providerId = providerIdOfHarness(harnessId);
  return providerId !== null
    ? packIdForProviderInEnvironment(providerId, envKind)
    : packIdForHarness(harnessId);
}

export const MODEL_KEY_ROW_PREFIX = "replaced:model-key:opencode::";

export function reviewedModelKeyHash(
  snapshotHash: string,
  witness: string,
): string {
  return canonicalJsonSha256({ snapshotHash, openCodeKeyWitness: witness });
}

export function computeMovePlanHash(input: {
  readonly sourceSnapshotHash?: string | null;
  readonly choosableRowIds?: readonly string[];
  readonly direction: MoveDirection;
  readonly hostId: string;
  readonly sourceHostOs: HostOs;
  readonly sourceEnvironmentId: string | null;
  readonly targetEnvironmentId: string | null;
  readonly targetTeamId: string | null;
  readonly firstMoveToPersonal: boolean;
  readonly rows: readonly MoveRow[];
  readonly operations: readonly MoveOperation[];
}): string {
  return canonicalJsonSha256({
    ...(input.choosableRowIds?.some((id) => id.startsWith(MODEL_KEY_ROW_PREFIX))
      ? { sourceSnapshotHash: input.sourceSnapshotHash }
      : {}),
    // A server without keep support must reject a review offering choices.
    ...(input.choosableRowIds?.length
      ? { choosableRowIds: input.choosableRowIds }
      : {}),
    direction: input.direction,
    hostId: input.hostId,
    sourceHostOs: input.sourceHostOs,
    sourceEnvironmentId: input.sourceEnvironmentId,
    targetEnvironmentId: input.targetEnvironmentId,
    targetTeamId: input.targetTeamId,
    firstMoveToPersonal: input.firstMoveToPersonal,
    rows: input.rows.map((r) => ({
      category: r.category,
      settingKind: r.settingKind,
      key: r.key,
      keys: r.keys,
      harnessId: r.harnessId,
      os: r.os,
      label: r.label,
      before: r.before,
      after: r.after,
    })),
    // Connector provenance affects badges only. Keep existing reviews valid
    // when the executable configuration and the rows are unchanged.
    operations: input.operations.map((op) => {
      if (op.op !== "put_host_override" || op.origin === undefined) return op;
      const { origin: _origin, ...write } = op;
      return write;
    }),
  });
}

function buildFooterNote(
  direction: MoveDirection,
  hostName: string,
  destLabel: string | null,
): string {
  switch (direction) {
    case "personal_to_personal":
    case "local_to_personal":
    case "team_to_personal":
      return `You can move ${hostName} back to local later.`;
    case "personal_to_local":
      return `You can move ${hostName} back later.`;
    case "team_to_local":
      return `Team settings and credentials are cleared from ${hostName}.`;
    case "local_to_team":
    case "personal_to_team":
    case "team_to_team":
      return `You can move ${hostName} out of ${destLabel ?? "this team"} later.`;
  }
}

/**
 * A row for each skill the computer loses or gains. One in use before and
 * after has none, so a move between Local and Personal names no skill.
 */
function skillRows(
  { before, after }: MoveSkills,
  destLabel: string | null,
): readonly MoveRow[] {
  const onlyIn = (
    list: readonly MoveSkill[],
    other: readonly MoveSkill[],
  ): readonly MoveSkill[] => {
    const others = new Set(other.map((skill) => skill.key));
    return list
      .filter((skill) => !others.has(skill.key))
      .sort(
        (left, right) =>
          compareCodeUnits(left.name, right.name) ||
          compareCodeUnits(left.key, right.key),
      );
  };
  return [
    ...onlyIn(before, after).map(({ key, name }) =>
      makeRow(
        destLabel === null ? "depart" : "replaced",
        "skill",
        `skill:${key}`,
        null,
        name,
        "On",
        destLabel === null ? null : moveNotInDestinationText(destLabel),
      ),
    ),
    ...onlyIn(after, before).map(({ key, name }) =>
      makeRow("gain", "skill", `skill:${key}`, null, name, null, "On"),
    ),
  ];
}

function finishMovePlan(p: {
  readonly choosableRowIds?: string[];
  readonly context: MovePlanContext;
  readonly sourceEnvId: string | null;
  readonly targetEnvId: string | null;
  readonly targetTeamId: string | null;
  readonly destLabel: string | null;
  readonly firstMoveToPersonal: boolean;
  readonly sourceSnapshotHash: string | null;
  readonly offlineWipePending: boolean;
  readonly rows: MoveRow[];
  readonly operations: MoveOperation[];
}): MovePlan {
  const rows = [...p.rows, ...skillRows(p.context.skills, p.destLabel)];
  const count = (c: MoveRowCategory): number =>
    rows.filter((r) => r.category === c).length;
  const requiresExecutableWrite = p.operations.some(
    (op) =>
      (op.op === "put_environment_item" || op.op === "put_host_override") &&
      op.requiresExecutableWrite,
  );
  const base = {
    ...(p.choosableRowIds === undefined
      ? {}
      : { choosableRowIds: p.choosableRowIds }),
    direction: p.context.direction,
    hostId: p.context.hostId,
    hostName: p.context.hostName,
    sourceHostOs: p.context.sourceHostOs,
    sourceEnvironmentId: p.sourceEnvId,
    targetEnvironmentId: p.targetEnvId,
    targetTeamId: p.targetTeamId,
    firstMoveToPersonal: p.firstMoveToPersonal,
    sourceSnapshotHash: p.sourceSnapshotHash,
    rows,
    operations: p.operations,
  };
  return {
    planHash: computeMovePlanHash(base),
    ...base,
    summary: {
      replacedCount: count("replaced"),
      gainCount: count("gain"),
      stayCount: count("stay"),
      moveCount: count("move"),
      keepCount: count("keep"),
      departCount: count("depart"),
      sameCount: count("same"),
      hasRemoteAccessChange: rows.some(
        (r) => r.category === "remote_access" && r.before !== r.after,
      ),
      offlineWipePending: p.offlineWipePending,
      requiresExecutableWrite,
      footerNote: buildFooterNote(
        p.context.direction,
        p.context.hostName,
        p.destLabel,
      ),
    },
  };
}

// ── Offline stored Team synthesis (`team_to_local` when host is unreachable) ─

function synthesizeStoredTeamDeclarative(
  stored: MoveStoredTeamSource,
  hostOs: HostOs,
): HostEffectiveDeclarativeSettings & { maskedVariableNames: string[] } {
  const overrideItems: MoveEnvironmentItem[] = [];
  const envOverrideHostOverrides: {
    readonly harnessId: string;
    readonly name: string;
    readonly value: string;
  }[] = [];
  const cliOverrides: Record<string, HostEffectiveCliSelection> = {};
  const mcpToggles = new Map<string, boolean>();
  const hostMcps: HostEffectiveMcpServer[] = [];

  for (const ov of stored.hostOverrides) {
    if (!isRec(ov.value)) continue;
    const v = ov.value;
    const en = readBool(v, "enabled");
    const parts = splitColon(ov.key);
    if (ov.kind === "host_variable" || ov.kind === "variable") {
      overrideItems.push({
        kind: "variable",
        key: ov.key,
        os: hostOs,
        value: v,
      });
    } else if (ov.kind === "host_env_override" || ov.kind === "env_override") {
      const envParts = parseEnvOverrideKey(canonicalEnvOverrideKey(ov.key));
      const val = readStr(v, "value");
      if (envParts !== null && val !== null) {
        envOverrideHostOverrides.push({
          harnessId: envParts.prefix,
          name: envParts.name,
          value: val,
        });
      }
    } else if (ov.kind === "shell") {
      if (readShellValue(v) !== null) {
        overrideItems.push({
          kind: "shell",
          key: "shell",
          os: hostOs,
          value: v,
        });
      }
    } else if (
      ov.kind === "provider_auto_judge" ||
      ov.kind === "provider_options" ||
      ov.kind === "model_provider_config"
    ) {
      overrideItems.push({ kind: ov.kind, key: ov.key, os: hostOs, value: v });
    } else if (ov.kind === "cli_path") {
      const sel = readStr(v, "selection");
      const path = readStr(v, "path");
      if ((sel === "path" || sel === "custom") && path !== null) {
        cliOverrides[ov.key] = { selection: sel, path, pinnedVersion: null };
      }
    } else if (ov.kind === "mcp_server_toggle" && en !== null) {
      mcpToggles.set(ov.key, en);
    } else if (ov.kind === "host_mcp_server" && parts !== null && en !== null) {
      const tr = readStr(v, "transport");
      if (tr === "stdio" || tr === "http") {
        const cmd = readStr(v, "command");
        const url = readStr(v, "url");
        hostMcps.push({
          scope: "machine_only",
          sourceLabel: "host_override",
          harnessId: parts[0],
          name: parts[1],
          transport: tr,
          ...(cmd !== null ? { command: cmd } : {}),
          ...(url !== null ? { url } : {}),
          enabled: en,
        });
      }
    }
  }

  const projected = projectCloudSnapshot(
    {
      ...stored.environment,
      items: [...stored.environment.items, ...overrideItems],
    },
    hostOs,
  );
  const mergedProviderEnv = new Map<string, Map<string, string>>(
    [...projected.providerEnv].map(([k, m]) => [k, new Map(m)]),
  );
  for (const ov of envOverrideHostOverrides) {
    const map =
      mergedProviderEnv.get(ov.harnessId) ?? new Map<string, string>();
    map.set(ov.name, ov.value);
    mergedProviderEnv.set(ov.harnessId, map);
  }
  const providerAccounts = [...projected.accountsByHarness].flatMap(
    ([harnessId, labels]) =>
      labels.map((label) => ({ harnessId, label, shared: true })),
  );
  const providerEnabled: Record<string, boolean> = {};
  const cliSelections: Record<string, HostEffectiveCliSelection> = {};
  for (const id of CANONICAL_HARNESS_IDS) {
    providerEnabled[id] =
      projected.explicitEnabled.get(id) ??
      enabledAfterClearing(id, hasStoredKey(stored.environment, id));
    const packId = resolvePackId(id, "team");
    const pin =
      (packId ? projected.packPolicies.get(packId) : undefined)
        ?.pinnedVersion ?? null;
    if (pin !== null) {
      cliSelections[id] = {
        selection: "bundled",
        path: null,
        pinnedVersion: pin,
      };
    }
  }
  Object.assign(cliSelections, cliOverrides);

  const base: HostEffectiveDeclarativeSettings = {
    providerAccounts,
    providerEnabled,
    cliSelections,
    providerOptions: Object.fromEntries(
      [...projected.providerOptions].map(([k, v]) => [k, { ...v }]),
    ),
    autoJudge: Object.fromEntries(projected.autoJudge),
    variables: Object.fromEntries(projected.variables),
    providerEnvOverrides: Object.fromEntries(
      [...mergedProviderEnv].map(([k, m]) => [k, Object.fromEntries(m)]),
    ),
    shell: projected.shell,
    mcpServers: hostMcps,
    skills: [],
    modelProviders: [...projected.modelProviders].flatMap(([harnessId, map]) =>
      [...map].map(([modelProviderId, cfg]) => ({
        harnessId,
        modelProviderId,
        origin: "traycer_cloud" as const,
        hidden: cfg.hidden ?? false,
      })),
    ),
  };
  return {
    ...base,
    maskedVariableNames: [...projected.maskedVariables],
    mcpServers: [
      ...[...projected.mcpServers.values()].map((s) => ({
        scope: "environment" as const,
        name: s.name,
        mcpServerId: s.mcpServerId,
        ...(s.config.transport?.kind === "stdio"
          ? {
              transport: "stdio" as const,
              command: s.config.transport.command,
              ...(s.config.transport.args.length > 0
                ? { args: [...s.config.transport.args] }
                : {}),
            }
          : {
              transport: "http" as const,
              ...(s.config.transport?.kind === "http"
                ? { url: s.config.transport.url }
                : {}),
            }),
        ...(s.config.toolToggles !== null &&
        Object.keys(s.config.toolToggles).length > 0
          ? {
              toolToggles: Object.fromEntries(
                Object.entries(s.config.toolToggles).map(([hid, map]) => [
                  hid,
                  { ...map },
                ]),
              ),
            }
          : {}),
        enabledByHarness: Object.fromEntries(
          CANONICAL_HARNESS_IDS.map((id) => [
            id,
            (s.mcpServerId !== null
              ? mcpToggles.get(`${id}:${s.mcpServerId}`)
              : undefined) ?? !s.offFor.has(id),
          ]),
        ),
      })),
      ...hostMcps,
    ],
    skills: [],
  };
}

// ── Shared row collector for Local materialization (`keep`) & Team release (`depart`) ──

function collectSourceSnapshotRows(
  rows: MoveRow[],
  d: HostEffectiveDeclarativeSettings,
  mode: "depart" | "keep",
  providerConnectorKeys: ReadonlySet<string> | undefined,
  hostOs: HostOs,
  telemetry: HostEffectiveTelemetry | undefined,
  masks: readonly string[] | undefined,
): readonly string[] {
  const harnesses = allHarnessesOrdered(collectDeclarativeHarnessKeys(d));
  const activeHarnesses = harnesses.filter((id) =>
    isSourceHarnessActive(d, id),
  );
  const activeSet = new Set<string>(activeHarnesses);
  const aft = (val: string): string | null => (mode === "keep" ? val : null);
  const emit = (
    category: "depart" | "keep",
    kind: MoveRowSettingKind,
    key: string,
    hid: string | null,
    label: string,
    val: string | null,
  ): void => {
    rows.push(
      makeRow(
        category,
        kind,
        key,
        hid,
        label,
        val,
        category === "keep" ? val : null,
      ),
    );
  };
  const emitOs = (
    kind: MoveRowSettingKind,
    key: string,
    hid: string | null,
    label: string,
    val: string,
  ): void => {
    rows.push({
      ...makeRow(mode, kind, key, hid, label, val, aft(val)),
      os: hostOs,
    });
  };

  for (const a of [...(d.providerAccounts ?? [])]
    .filter((x) => mode === "depart" || activeSet.has(x.harnessId))
    .sort(compareProviderAccount)) {
    const suffix = a.profileId ?? a.label;
    const key =
      mode === "depart"
        ? `acct:${a.harnessId}:${suffix}`
        : `acct:${a.harnessId}`;
    const lbl = `${harnessName(a.harnessId)} · ${a.label}`;
    const row = makeRow(
      mode,
      "provider_account",
      key,
      a.harnessId,
      lbl,
      a.label,
      aft(a.label),
    );
    rows.push(mode === "keep" ? { ...row, id: `keep:${key}:${suffix}` } : row);
  }

  for (const k of Object.keys(d.variables).sort(compareCodeUnits)) {
    const val = d.variables[k];
    if (val !== undefined) emitOs("variable", `var:${k}`, null, k, val);
  }
  const retainedMasks = new Set(
    telemetry?.retainedMaskedVariableNames ?? masks,
  );
  for (const name of [...new Set(masks)].sort(compareCodeUnits)) {
    if (Object.hasOwn(d.variables, name)) continue;
    const category =
      mode === "keep" && retainedMasks.has(name) ? "keep" : "depart";
    rows.push({
      ...makeRow(
        category,
        "variable",
        `var:${name}`,
        null,
        name,
        MOVE_UNSET_TEXT,
        category === "keep" ? MOVE_UNSET_TEXT : null,
      ),
      beforeDetail: telemetry === undefined ? MOVE_UNSET_TEXT : null,
      os: hostOs,
    });
  }
  if (d.shell !== null) {
    const s = shellText(d.shell);
    emitOs("shell", "shell", null, `Shell · ${s}`, s);
  }

  const telemetryPathVersions = telemetry?.detectedPathVersions ?? {};
  const native = telemetry?.nativeMcpServers;
  // An empty map proves absence. Only a missing read needs the stored origin.
  const remains = (id: string, name: string): boolean => {
    const bag = native?.[id];
    return bag === undefined
      ? providerConnectorKeys?.has(`${id}:${name}`) === true
      : Object.hasOwn(bag, name);
  };
  const keepConnector = (
    id: string,
    name: string,
    before: boolean | null,
    after: boolean | null,
  ): void => {
    rows.push(
      makeRow(
        "keep",
        "machine_connector",
        `xconn:${id}::${name}`,
        id,
        after === false ? `${name} · Off` : name,
        before === null ? null : onOff(before),
        after === null ? null : onOff(after),
      ),
    );
  };
  const hostSwitches = new Map<string, boolean>();
  for (const s of d.mcpServers) {
    if (s.scope === "machine_only" && s.sourceLabel === "host_override")
      hostSwitches.set(`${s.harnessId}:${s.name}`, s.enabled);
  }
  const departConnector = (
    id: string,
    name: string,
    enabled: boolean,
  ): void => {
    emit(
      "depart",
      "machine_connector",
      `xconn:${id}::${name}`,
      id,
      mode === "depart"
        ? `${harnessName(id)} · ${name}`
        : enabled
          ? name
          : `${name} · Off`,
      onOff(enabled),
    );
  };
  const effectiveSwitches = new Map<string, boolean>();
  for (const s of [...d.mcpServers].sort(compareMcpServerByName)) {
    if (s.scope === "environment") {
      const providers = mode === "depart" ? harnesses : activeHarnesses;
      const known = providers.filter((id) =>
        Object.hasOwn(s.enabledByHarness, id),
      );
      if (known.length === 0) continue;
      // When the name survives, only providers losing an active connection
      // belong in Removed. Otherwise retain the shared switch summary.
      const retained = new Set(
        activeHarnesses.filter((id) => remains(id, s.name)),
      );
      if (retained.size > 0) {
        for (const id of known) {
          if (!activeSet.has(id)) continue;
          const key = `${id}:${s.name}`;
          const host = hostSwitches.get(key);
          // The host uses an enabled shared connector first, then an
          // enabled computer definition. A native namesake stays hidden.
          const enabled = s.enabledByHarness[id] || host === true;
          effectiveSwitches.set(key, enabled);
          if (!retained.has(id) && (enabled || host !== undefined))
            departConnector(id, s.name, enabled);
        }
      } else {
        const { label, state } = sharedItemDisplay(
          s.name,
          s.enabledByHarness,
          known,
        );
        emit("depart", "connector", `conn:${s.name}`, null, label, state);
      }
      continue;
    }
    const { harnessId: id, name } = s;
    const key = `${id}:${name}`;
    // The shared entry sorts first. When it emits a per-provider row,
    // that row already accounts for the computer definition.
    if (s.sourceLabel === "host_override" && !remains(id, name)) {
      if (!effectiveSwitches.has(key)) departConnector(id, name, s.enabled);
    } else if (
      native?.[id] === undefined &&
      mode === "keep" &&
      activeSet.has(id)
    ) {
      const enabled = s.sourceLabel === "host_override" ? null : s.enabled;
      keepConnector(id, name, enabled, enabled);
    } else if (mode === "keep" && !effectiveSwitches.has(key)) {
      effectiveSwitches.set(key, s.enabled);
    }
  }
  if (mode === "keep" && native) {
    for (const id of activeHarnesses) {
      const bag = native[id];
      if (!bag) continue;
      for (const name of Object.keys(bag).sort(compareCodeUnits))
        keepConnector(
          id,
          name,
          effectiveSwitches.get(`${id}:${name}`) ?? bag[name],
          bag[name],
        );
    }
  }

  for (const id of harnesses) {
    const hName = harnessName(id);
    const cli = d.cliSelections[id];
    if (mode === "keep" && !activeSet.has(id)) continue;
    if (
      mode === "depart" &&
      d.providerEnabled[id] !== undefined &&
      activeSet.has(id) !== enabledAfterClearing(id, false)
    ) {
      emit(
        "depart",
        "provider_enabled",
        `pon:${id}`,
        id,
        hName,
        onOff(activeSet.has(id)),
      );
    }
    const defaultPath =
      cli?.selection === "path" &&
      (telemetry?.unmanagedHarnessIds?.includes(id) ||
        resolvePackId(id, "personal") === null);
    if (
      cli !== undefined &&
      (mode === "keep" ||
        (cli.selection !== "bundled" && !defaultPath) ||
        cli.line !== undefined ||
        cli.pinnedVersion !== null)
    ) {
      const text =
        cli.selection === "bundled"
          ? cli.pinnedVersion !== null
            ? `Managed · ${cli.pinnedVersion}`
            : mode === "depart" && cli.line !== undefined
              ? `Managed · ${cli.line}.x`
              : "Managed"
          : (cli.path ?? "PATH");
      const ver =
        cli.selection !== "bundled" &&
        cli.path !== null &&
        Object.hasOwn(telemetryPathVersions, cli.path)
          ? (telemetryPathVersions[cli.path] ?? null)
          : null;
      const lbl = mode === "keep" ? `${hName} CLI · ${text}` : `${hName} CLI`;
      rows.push({
        ...makeRow(mode, "cli", `cli:${id}`, id, lbl, text, aft(text)),
        beforeDetail: ver,
        afterDetail: mode === "keep" ? ver : null,
      });
    }

    const judge = d.autoJudge[id];
    if (judge !== undefined && (mode === "keep" || judge !== "traycer")) {
      const jt = autoJudgeText(id, judge);
      const lbl =
        mode === "keep"
          ? `${hName} · Permissions · ${jt}`
          : `${hName} · Permissions`;
      emit(mode, "provider_auto_judge", `perm:${id}`, id, lbl, jt);
    }

    const opts = normalizeProviderOptions(d.providerOptions[id]);
    const retained = telemetry?.retainedProviderOptions?.[id];
    if (mode === "depart" && retained) {
      if (opts.claudeSessionNameTemplate === retained.claudeSessionNameTemplate)
        delete opts.claudeSessionNameTemplate;
      if (
        opts.catalogProbeTimeoutSeconds === retained.catalogProbeTimeoutSeconds
      )
        delete opts.catalogProbeTimeoutSeconds;
    }
    if (!isOptsEmpty(opts)) {
      emit(
        mode,
        "provider_options",
        `poptions:${id}`,
        id,
        `${hName} · CLI options`,
        formatOptsSummary(opts),
      );
    }

    const envMap = sourceProviderEnvForHarness(d.providerEnvOverrides, id);
    for (const k of Object.keys(envMap).sort(compareCodeUnits)) {
      const val = envMap[k];
      if (val !== undefined) {
        emitOs(
          "provider_env",
          `penv:${id}::${k}`,
          id,
          `${hName} · ${k}`,
          val ?? MOVE_UNSET_TEXT,
        );
      }
    }
  }

  for (const mp of [...d.modelProviders].sort(compareModelProvider)) {
    const isCloud = mp.origin === "traycer_cloud";
    // Stop clears owned OpenCode API keys even if the provider is disabled.
    // A hidden preference alone has no key, and native API keys stay on disk.
    const losesKey =
      isCloud && mp.harnessId === "opencode" && mp.sourceKind === "api_key";
    const losesVisibility = mp.harnessId === "opencode" && mp.hidden;
    if (
      mode === "depart"
        ? !isCloud && !losesVisibility
        : !losesKey && !activeSet.has(mp.harnessId)
    )
      continue;
    const base = isCloud
      ? `${harnessName(mp.harnessId)} · ${mp.modelProviderId}`
      : mp.modelProviderId;
    emit(
      losesKey ? "depart" : mode,
      isCloud ? "model_provider" : "machine_model_provider",
      `${isCloud ? "mprov" : "xmprov"}:${mp.harnessId}::${mp.modelProviderId}`,
      mp.harnessId,
      (mode === "keep" || !isCloud) && mp.hidden ? `${base} · Hidden` : base,
      mp.hidden ? "Hidden" : "Shown",
    );
  }
  return harnesses;
}

// ── Shared connectors across harnesses ──────────────────────────────────────

function diffSharedConnector<TSource, TDest>(
  ctx: {
    readonly rows: MoveRow[];
    readonly activeDestHarnesses: readonly string[];
    readonly isFromLocalToPersonal: boolean;
    readonly destLabel: string;
  },
  spec: {
    readonly name: string;
    readonly sourceItem: TSource | undefined;
    readonly destItem: TDest | undefined;
    readonly sourceEnabledByHarness: Readonly<Record<string, boolean>>;
    readonly isDestEnabledForHarness: (harnessId: string) => boolean;
    readonly configDiff: ConnectorConfigDiff | null;
    readonly onMove: (activeDestHarnesses: readonly string[]) => void;
  },
): void {
  // A clearing erases the source switches even for inactive providers.
  // Older snapshots omit some switches. Never invent a value for them.
  const harnesses = ctx.activeDestHarnesses;
  if (
    harnesses.length === 0 &&
    (ctx.isFromLocalToPersonal || spec.sourceItem === undefined)
  )
    return;
  const rowKey = `conn:${spec.name}`;
  const keysFor = (ids: readonly string[]): string[] =>
    ids.length ? ids.map((id) => `conn:${id}::${spec.name}`) : [rowKey];
  const allKeys = keysFor(harnesses);
  const basis = ctx.isFromLocalToPersonal
    ? harnesses.filter((id) => Object.hasOwn(spec.sourceEnabledByHarness, id))
    : allHarnessesOrdered(Object.keys(spec.sourceEnabledByHarness)).filter(
        (id) => Object.hasOwn(spec.sourceEnabledByHarness, id),
      );

  if (spec.sourceItem !== undefined && spec.destItem === undefined) {
    if (ctx.isFromLocalToPersonal) {
      const { label, state } = sharedItemDisplay(
        spec.name,
        spec.sourceEnabledByHarness,
        harnesses,
      );
      ctx.rows.push({
        ...makeRow("move", "connector", rowKey, null, label, state, state),
        keys: allKeys,
      });
      spec.onMove(harnesses);
    } else {
      const bef =
        basis.length === 0
          ? null
          : enablementText(
              basis.map((id) => spec.sourceEnabledByHarness[id] !== false),
              basis,
            );
      const aft = moveNotInDestinationText(ctx.destLabel);
      ctx.rows.push({
        ...makeRow("replaced", "connector", rowKey, null, spec.name, bef, aft),
        keys: keysFor(basis),
      });
    }
    return;
  }
  if (spec.sourceItem === undefined && spec.destItem !== undefined) {
    const after = enablementText(
      harnesses.map(spec.isDestEnabledForHarness),
      harnesses,
    );
    ctx.rows.push({
      ...makeRow("gain", "connector", rowKey, null, spec.name, null, after),
      keys: allKeys,
    });
    return;
  }
  if (spec.sourceItem === undefined || spec.destItem === undefined) return;

  if (basis.length === 0 && spec.configDiff === null) return;
  const perHarness = basis.map((harnessId) => ({
    harnessId,
    key: `conn:${harnessId}::${spec.name}`,
    sOn: spec.sourceEnabledByHarness[harnessId] === true,
    dOn: spec.isDestEnabledForHarness(harnessId),
  }));
  if (spec.configDiff !== null) {
    const sEnablement = enablementText(
      perHarness.map((e) => e.sOn),
      basis,
    );
    const dEnablement = enablementText(
      perHarness.map((e) => e.dOn),
      basis,
    );
    ctx.rows.push({
      ...makeRow(
        "replaced",
        "connector",
        rowKey,
        null,
        spec.name,
        basis.length
          ? `${sEnablement} · ${spec.configDiff.sourceFacet}`
          : spec.configDiff.sourceFacet,
        basis.length
          ? `${dEnablement} · ${spec.configDiff.destFacet}`
          : spec.configDiff.destFacet,
      ),
      keys: keysFor(basis),
    });
    return;
  }
  const changed = perHarness.filter((e) => e.sOn !== e.dOn);
  if (changed.length === 0) {
    const w = enablementText(
      perHarness.map((e) => e.sOn),
      basis,
    );
    ctx.rows.push({
      ...makeRow("same", "connector", rowKey, null, spec.name, w, w),
      keys: keysFor(basis),
    });
  } else if (
    changed.length === perHarness.length &&
    changed.every((e) => e.sOn === changed[0]?.sOn)
  ) {
    const bef = onOff(changed[0]?.sOn ?? true);
    const aft = onOff(changed[0]?.dOn ?? true);
    ctx.rows.push({
      ...makeRow("replaced", "connector", rowKey, null, spec.name, bef, aft),
      keys: changed.map((e) => e.key),
    });
  } else {
    for (const e of changed) {
      const lbl = `${harnessName(e.harnessId)} · ${spec.name}`;
      ctx.rows.push(
        makeRow(
          "replaced",
          "connector",
          e.key,
          e.harnessId,
          lbl,
          onOff(e.sOn),
          onOff(e.dOn),
        ),
      );
    }
  }
}

// ── Route planners ──────────────────────────────────────────────────────────

function planTeamToLocal(
  sourceDeclarative: HostEffectiveDeclarativeSettings | null,
  sourceSnapshotHash: string | null,
  telemetry: HostEffectiveTelemetry | undefined,
  context: MovePlanContext,
): MovePlan {
  const stored = context.storedSourceTeamSnapshot;
  const sourceEnvId =
    context.sourceEnvironmentId ?? stored?.environment.environmentId ?? null;
  const sourceTeamId =
    context.sourceTeamId ?? stored?.environment.teamId ?? null;
  if (sourceEnvId === null || sourceTeamId === null) {
    throw new Error(
      `computeMovePlan requires non-null sourceEnvironmentId and sourceTeamId for direction "${context.direction}"`,
    );
  }
  if (
    stored &&
    (stored.environment.environmentId !== sourceEnvId ||
      stored.environment.teamId !== sourceTeamId)
  ) {
    throw new Error(
      "sourceEnvironmentId and sourceTeamId must match the stored team binding",
    );
  }

  const offline = sourceDeclarative === null || context.sourceOnline === false;
  const befReach = `Members of ${context.sourceEnvironmentLabel ?? "Team"}`;
  const rows: MoveRow[] = [
    makeRow(
      "remote_access",
      "remote_access",
      "remote_access",
      null,
      "Remote access",
      befReach,
      "Your devices",
    ),
  ];
  const fallback =
    sourceDeclarative === null && stored
      ? synthesizeStoredTeamDeclarative(stored, context.sourceHostOs)
      : null;
  const effectiveSource = sourceDeclarative ?? fallback;
  if (effectiveSource !== null) {
    collectSourceSnapshotRows(
      rows,
      effectiveSource,
      "depart",
      context.providerConnectorKeys,
      context.sourceHostOs,
      telemetry,
      fallback?.maskedVariableNames ?? telemetry?.maskedVariableNames,
    );
  }

  return finishMovePlan({
    context,
    sourceEnvId,
    targetEnvId: null,
    targetTeamId: null,
    destLabel: null,
    firstMoveToPersonal: false,
    sourceSnapshotHash,
    offlineWipePending: offline,
    rows,
    operations: [
      {
        op: "delete_all_host_overrides",
        environmentId: sourceEnvId,
        hostId: context.hostId,
      },
      {
        op: "clear_team_environment",
        teamId: sourceTeamId,
        environmentId: sourceEnvId,
        hostId: context.hostId,
        offline,
      },
      {
        op: "unbind_host_to_local",
        hostId: context.hostId,
        fromKind: "team",
        fromEnvironmentId: sourceEnvId,
        fromTeamId: sourceTeamId,
        keepLocal: context.isThisHost === true,
      },
    ],
  });
}

function planPersonalToLocal(
  sourceDeclarative: HostEffectiveDeclarativeSettings,
  sourceSnapshotHash: string,
  telemetry: HostEffectiveTelemetry | undefined,
  context: MovePlanContext,
): MovePlan {
  const rows: MoveRow[] = [];
  const harnesses = collectSourceSnapshotRows(
    rows,
    sourceDeclarative,
    "keep",
    context.providerConnectorKeys,
    context.sourceHostOs,
    telemetry,
    telemetry?.maskedVariableNames,
  );
  const cliSelections: Record<string, HostEffectiveCliSelection> = {};
  for (const id of harnesses) {
    const cli = sourceDeclarative.cliSelections[id];
    if (cli === undefined) continue;
    if (cli.selection === "bundled") {
      cliSelections[id] = {
        selection: "bundled",
        path: null,
        pinnedVersion: cli.pinnedVersion,
        ...(cli.line !== undefined ? { line: cli.line } : {}),
        customPaths:
          cli.customPathsSource === "host_override"
            ? [...(cli.customPaths ?? [])]
            : [],
      };
    } else {
      const customPaths = [...(cli.customPaths ?? [])];
      if (
        cli.selection === "custom" &&
        cli.path !== null &&
        customPaths.length < MAX_EFFECTIVE_CLI_CUSTOM_PATHS &&
        !customPaths.includes(cli.path)
      ) {
        customPaths.push(cli.path);
      }
      cliSelections[id] = {
        selection: cli.selection,
        path: cli.path,
        pinnedVersion: null,
        customPaths,
      };
    }
  }

  const providerEnvOverrides: Record<
    string,
    Readonly<Record<string, string | null>>
  > = {};
  for (const id of harnesses) {
    const envMap = sourceProviderEnvForHarness(
      sourceDeclarative.providerEnvOverrides,
      id,
    );
    if (Object.keys(envMap).length > 0) {
      providerEnvOverrides[id] = envMap;
    }
  }

  return finishMovePlan({
    context,
    sourceEnvId: context.sourceEnvironmentId,
    targetEnvId: null,
    targetTeamId: null,
    destLabel: null,
    firstMoveToPersonal: false,
    sourceSnapshotHash,
    offlineWipePending: false,
    rows,
    operations: [
      ...(context.sourceEnvironmentId !== null
        ? [
            {
              op: "delete_all_host_overrides" as const,
              environmentId: context.sourceEnvironmentId,
              hostId: context.hostId,
            },
          ]
        : []),
      {
        op: "materialize_local_settings",
        hostId: context.hostId,
        declarative: {
          ...sourceDeclarative,
          ...(sourceDeclarative.providerAccounts !== undefined
            ? {
                providerAccounts: [...sourceDeclarative.providerAccounts].sort(
                  compareProviderAccount,
                ),
              }
            : {}),
          cliSelections,
          providerEnvOverrides,
          mcpServers: [...sourceDeclarative.mcpServers].sort(
            compareMcpServerByName,
          ),
          skills: [],
          modelProviders: [...sourceDeclarative.modelProviders].sort(
            compareModelProvider,
          ),
        },
        clearStaleCliPaths: true,
      },
      {
        op: "unbind_host_to_local",
        hostId: context.hostId,
        fromKind: "personal",
        fromEnvironmentId: context.sourceEnvironmentId,
        fromTeamId: null,
        keepLocal: context.isThisHost === true,
      },
    ],
  });
}

/** Read only from the same snapshot that produced the reviewed plan. */
export function keepMoveRowOperation(
  plan: MovePlan,
  source: MoveSourceSnapshotInput,
  rowId: string,
): Extract<MoveOperation, { op: "put_host_override" }> | null {
  if (
    source === null ||
    plan.targetEnvironmentId === null ||
    (plan.direction !== "local_to_personal" &&
      plan.direction !== "team_to_personal" &&
      plan.direction !== "personal_to_personal") ||
    !plan.choosableRowIds?.includes(rowId)
  )
    return null;
  const matches = plan.rows.filter((row) => row.id === rowId);
  const row = matches[0];
  if (matches.length !== 1 || row?.category !== "replaced") return null;
  const settings = isFullSnapshot(source) ? source.declarative : source;
  const id = row.harnessId;
  const name = row.key.slice(
    id === null ? "var:".length : `penv:${id}::`.length,
  );
  const value =
    id === null
      ? settings.variables[name]
      : sourceProviderEnvForHarness(settings.providerEnvOverrides, id)[name];
  if (typeof value !== "string" || value !== row.before) return null;
  return {
    op: "put_host_override",
    environmentId: plan.targetEnvironmentId,
    hostId: plan.hostId,
    kind: id === null ? "variable" : "env_override",
    key: id === null ? name : `${id}:${name}`,
    value: { value },
    requiresExecutableWrite: isLaunchSensitiveEnvName(name),
  };
}

function planToCloudEnvironment(
  sourceDeclarative: HostEffectiveDeclarativeSettings,
  sourceSnapshotHash: string,
  telemetry: HostEffectiveTelemetry | undefined,
  destSnapshot: MoveCloudEnvironmentSnapshot,
  context: MovePlanContext,
): MovePlan {
  const isFromTeam =
    context.direction === "team_to_team" ||
    context.direction === "team_to_personal";
  if (
    isFromTeam &&
    (context.sourceEnvironmentId === null || context.sourceTeamId === null)
  ) {
    throw new Error(
      `computeMovePlan requires non-null sourceEnvironmentId and sourceTeamId for direction "${context.direction}"`,
    );
  }

  const rows: MoveRow[] = [];
  const operations: MoveOperation[] = [];
  const destEnvId = destSnapshot.environmentId;
  const notInDest = moveNotInDestinationText(destSnapshot.label);
  const isFromLocalToPersonal =
    context.direction === "local_to_personal" &&
    destSnapshot.kind === "personal";
  const firstMoveToPersonal =
    isFromLocalToPersonal && destSnapshot.hostCount === 0;
  const isToTeam = destSnapshot.kind === "team";
  const choosableRowIds: string[] = [];
  const keyConflicts = new Set<string>();
  for (const mp of sourceDeclarative.modelProviders) {
    if (
      mp.harnessId !== "opencode" ||
      mp.origin !== "local_native" ||
      mp.sourceKind !== "api_key" ||
      keyConflicts.has(mp.modelProviderId) ||
      !destSnapshot.modelProviderKeys?.some(
        (key) =>
          key.harnessId === "opencode" &&
          key.modelProviderId === mp.modelProviderId,
      )
    )
      continue;
    keyConflicts.add(mp.modelProviderId);
    const name =
      mp.modelProviderId === "openai" ? "OpenAI" : mp.modelProviderId;
    const destination = isToTeam ? destSnapshot.label : "Personal";
    const row = makeRow(
      "replaced",
      "model_provider",
      "model-key:opencode::" + mp.modelProviderId,
      "opencode",
      name + " key in OpenCode",
      "This computer's key",
      destination + "'s key",
    );
    if (telemetry?.openCodeKeyWitness) choosableRowIds.push(row.id);
    else
      row.afterDetail =
        destination +
        "'s key will replace this computer's key. Update this computer first to keep its key.";
    rows.push(row);
  }
  const offerChoice = (id: string): void => {
    if (!isToTeam) choosableRowIds.push(id);
  };

  const putItem = (
    kind: MovePutItemKind,
    key: string,
    os: MoveEnvironmentOs,
    value: MoveEnvironmentItem["value"],
    requiresExecutableWrite: boolean,
  ): void => {
    operations.push({
      op: "put_environment_item",
      environmentId: destEnvId,
      kind,
      key,
      os,
      value,
      requiresExecutableWrite,
    });
  };

  if (isFromTeam || isToTeam) {
    const bef = isFromTeam
      ? `Members of ${context.sourceEnvironmentLabel ?? "Team"}`
      : "Your devices";
    const aft = isToTeam ? `Members of ${destSnapshot.label}` : "Your devices";
    rows.push(
      makeRow(
        "remote_access",
        "remote_access",
        "remote_access",
        null,
        "Remote access",
        bef,
        aft,
      ),
    );
  }

  const dest = projectCloudSnapshot(destSnapshot, context.sourceHostOs);
  const harnesses = allHarnessesOrdered([
    ...collectDeclarativeHarnessKeys(sourceDeclarative),
    ...dest.explicitEnabled.keys(),
    ...dest.autoJudge.keys(),
    ...dest.providerOptions.keys(),
    ...dest.providerEnv.keys(),
    ...dest.accountsByHarness.keys(),
    ...dest.modelProviders.keys(),
  ]);

  const telemetryPathVersions = telemetry?.detectedPathVersions ?? {};
  const unmanagedHarnessIds = telemetry?.unmanagedHarnessIds ?? [];
  const destOff = new Map<string, boolean>();
  const toggledHarnesses = new Set<string>();
  const scalar = (s: ScalarDiffSpec): void =>
    diffScalarSetting(rows, notInDest, toggledHarnesses, s);

  for (const id of harnesses) {
    const sEnabled = isSourceHarnessActive(sourceDeclarative, id);
    const explicitDest = dest.explicitEnabled.get(id);
    const storedKey = hasStoredKey(destSnapshot, id);
    let dEnabled: boolean;
    let movedEnablement = false;
    if (explicitDest !== undefined) {
      dEnabled = explicitDest;
    } else if (firstMoveToPersonal) {
      const baseDefault = DEFAULT_ENABLED_HARNESS_IDS.has(id) || storedKey;
      dEnabled = sEnabled;
      if (sEnabled !== baseDefault) {
        movedEnablement = true;
        const w = onOff(sEnabled);
        rows.push(
          makeRow(
            "move",
            "provider_enabled",
            `pon:${id}`,
            id,
            `${harnessName(id)} · ${w}`,
            w,
            w,
          ),
        );
        putItem("provider_enabled", id, "any", { enabled: sEnabled }, false);
      }
    } else {
      // Only Local → Personal retains the computer's mode.
      dEnabled = isFromLocalToPersonal
        ? sEnabled || storedKey
        : enabledAfterClearing(id, storedKey);
    }
    destOff.set(id, !dEnabled);
    if (!movedEnablement && sEnabled !== dEnabled) {
      // A switch row can explain an inactive setting only on a move
      // without clearing. Crossing a team boundary erases it independently.
      if (isFromLocalToPersonal) toggledHarnesses.add(id);
      const dependsOnSignIn =
        context.direction === "personal_to_team" &&
        sEnabled &&
        explicitDest === undefined &&
        !storedKey &&
        AMBIENT_AUTH_PROVIDER_IDS.some(
          (provider) => harnessIdOfProvider(provider) === id,
        );
      rows.push(
        makeRow(
          "replaced",
          "provider_enabled",
          `pon:${id}`,
          id,
          harnessName(id),
          onOff(sEnabled),
          dependsOnSignIn
            ? "On only if signed in on this computer"
            : onOff(dEnabled),
        ),
      );
    }
  }

  // Provider Accounts (`acct:<harnessId>` — never suppressed by `toggledHarnesses`)
  const sourceAccounts = new Map<string, HostEffectiveProviderAccount[]>();
  for (const a of sourceDeclarative.providerAccounts ?? []) {
    sourceAccounts.set(a.harnessId, [
      ...(sourceAccounts.get(a.harnessId) ?? []),
      a,
    ]);
  }
  for (const id of harnesses) {
    if (isFromLocalToPersonal && destOff.get(id) === true) continue;
    const sAcc = sourceAccounts.get(id) ?? [];
    const dAcc = dest.accountsByHarness.get(id) ?? [];
    // Key slots are separate from profiles and never staged as accounts.
    const labels = new Set(sAcc.map((a) => a.label));
    if (context.direction === "personal_to_team") {
      if (telemetry?.personalKeyHarnessIds?.includes(id)) {
        const teamHasKey = destSnapshot.providerKeys?.some(
          (key) => key.harnessId === id,
        );
        labels.add(teamHasKey ? "API key from Personal" : "API key");
      } else if (telemetry?.storedKeyHarnessIds?.includes(id))
        labels.add("API key on this computer");
    }
    if (labels.size === 0 && dAcc.length === 0) continue;
    const hName = harnessName(id);
    const sLabels = [...labels].sort(compareCodeUnits);
    const dLabels = [...dAcc].sort(compareCodeUnits);
    const isSame = stringArraysEqual(sLabels, dLabels);
    const sSum = sLabels.length > 0 ? sLabels.join(", ") : null;
    const dSum = dLabels.length > 0 ? dLabels.join(", ") : null;
    // Quote only collisions so other reviews keep their plan hash.
    const ambiguous = !isSame && sSum === dSum;
    scalar({
      kind: "provider_account",
      key: `acct:${id}`,
      harnessId: id,
      label: `${hName} account`,
      moveLabel: `${hName} · ${sSum ?? ""}`,
      gainLabel: `${hName} · ${dSum ?? ""}`,
      sameLabel: `${hName} · ${dSum ?? ""}`,
      source: ambiguous ? quotedAccountLabels(sLabels) : sSum,
      dest: ambiguous ? quotedAccountLabels(dLabels) : dSum,
      isSame,
      canMove: isFromLocalToPersonal,
      onMove: () => {
        const seen = new Set<string>();
        for (const a of [...sAcc].sort(compareProviderAccount)) {
          const dedup = `${a.label}\u0000${a.profileId ?? ""}`;
          if (!seen.has(dedup)) {
            seen.add(dedup);
            operations.push({
              op: "stage_provider_account",
              environmentId: destEnvId,
              harnessId: id,
              label: a.label,
              profileId: a.profileId ?? null,
            });
          }
        }
      },
    });
  }

  // Global Variables (`var:<name>`) & Shell (`shell`)
  const maskedNames = new Set(telemetry?.maskedVariableNames);
  const projectedVariables = new Map<string, string | null>();
  for (const name of [
    ...new Set([
      ...Object.keys(sourceDeclarative.variables),
      ...maskedNames,
      ...dest.variables.keys(),
      ...dest.maskedVariables,
    ]),
  ].sort(compareCodeUnits)) {
    const value = Object.hasOwn(sourceDeclarative.variables, name)
      ? sourceDeclarative.variables[name]
      : undefined;
    const masked = value === undefined && maskedNames.has(name);
    const destination = dest.variables.get(name);
    if (destination !== undefined) projectedVariables.set(name, destination);
    if (dest.maskedVariables.has(name)) {
      projectedVariables.set(name, null);
      const change = value === undefined ? "gain" : "replaced";
      const category = masked ? "same" : change;
      // Keep the null typed on the wire. The detail gives older reviews
      // the display text without confusing a literal "Unset" with a mask.
      const row = makeRow(
        category,
        "variable",
        `var:${name}`,
        null,
        name,
        masked ? MOVE_UNSET_TEXT : (value ?? null),
        masked ? MOVE_UNSET_TEXT : null,
      );
      if (category === "replaced") offerChoice(row.id);
      rows.push({
        ...row,
        afterDetail: masked ? null : MOVE_UNSET_TEXT,
        os: context.sourceHostOs,
      });
    } else if (masked) {
      const stays = isFromLocalToPersonal && destination === undefined;
      rows.push({
        ...makeRow(
          stays ? "stay" : "replaced",
          "variable",
          `var:${name}`,
          null,
          name,
          MOVE_UNSET_TEXT,
          stays ? MOVE_UNSET_TEXT : (destination ?? notInDest),
        ),
        os: context.sourceHostOs,
      });
    } else {
      scalar({
        kind: "variable",
        key: `var:${name}`,
        label: name,
        moveOs: "any",
        compareOs: context.sourceHostOs,
        source: value ?? null,
        dest: destination ?? null,
        onConflict: offerChoice,
        canMove: isFromLocalToPersonal,
        onMove: (v) =>
          putItem(
            "variable",
            name,
            "any",
            { value: v },
            isLaunchSensitiveEnvName(name),
          ),
      });
    }
  }

  const sShell = sourceDeclarative.shell;
  const sShellText = sShell !== null ? shellText(sShell) : null;
  const dShellText = dest.shell !== null ? shellText(dest.shell) : null;
  scalar({
    kind: "shell",
    key: "shell",
    label: "Shell",
    moveLabel: `Shell · ${sShellText ?? ""}`,
    gainLabel: `Shell · ${dShellText ?? ""}`,
    sameLabel: `Shell · ${dShellText ?? ""}`,
    moveOs: context.sourceHostOs,
    compareOs: context.sourceHostOs,
    source: sShellText,
    dest: dShellText,
    isSame:
      sShell !== null &&
      dest.shell !== null &&
      sShell.path === dest.shell.path &&
      stringArraysEqual(sShell.args, dest.shell.args),
    canMove: isFromLocalToPersonal,
    onMove: () => {
      if (sShell !== null) {
        putItem(
          "shell",
          "shell",
          context.sourceHostOs,
          { path: sShell.path, args: [...sShell.args] },
          true,
        );
      }
    },
  });

  // Per-Harness Settings: CLI (`cli`), Auto-Judge (`perm`), Options (`poptions`), Env (`penv`), Model Providers (`mprov`/`xmprov`)
  const activeDestHarnesses = harnesses.filter(
    (id) => destOff.get(id) !== true,
  );
  const movedPackIds = new Set<string>();
  for (const id of harnesses) {
    const isToggled = toggledHarnesses.has(id);
    const hName = harnessName(id);
    const sCli = sourceDeclarative.cliSelections[id];
    const managedOnly = isToTeam && id === "antigravity";
    const packId =
      !managedOnly && unmanagedHarnessIds.includes(id)
        ? null
        : resolvePackId(id, destSnapshot.kind);
    const dPolicy = packId !== null ? dest.packPolicies.get(packId) : undefined;
    const dPin = dPolicy?.pinnedVersion ?? null;
    const cliKey = `cli:${id}`;
    const cliLabel = `${hName} CLI`;

    if (sCli?.selection === "custom" && sCli.path === null) {
      throw new Error("A custom CLI selection requires a path");
    }
    const installed =
      sCli?.selection === "path" || sCli?.selection === "custom";
    // Only the selected installation is reviewed when a team is involved.
    const customPaths = isFromTeam || isToTeam ? [] : (sCli?.customPaths ?? []);
    const keepInstalled =
      installed &&
      !managedOnly &&
      (packId !== null ||
        sCli.selection === "custom" ||
        customPaths.length > 0);
    const path = sCli?.path ?? "PATH";
    if (keepInstalled || customPaths.length > 0) {
      operations.push({
        op: "put_host_override",
        environmentId: destEnvId,
        hostId: context.hostId,
        kind: "cli_path",
        key: id,
        value: keepInstalled
          ? {
              selection: sCli.selection,
              path,
              ...(customPaths.length > 0 ? { customPaths } : {}),
            }
          : { selection: "inherit", customPaths },
        requiresExecutableWrite: true,
      });
    }
    if (keepInstalled || (installed && managedOnly)) {
      rows.push({
        ...makeRow(
          keepInstalled ? "stay" : "replaced",
          "cli",
          cliKey,
          id,
          keepInstalled ? `${cliLabel} · ${path}` : cliLabel,
          path,
          keepInstalled
            ? path
            : dPin === null
              ? "Managed"
              : `Managed · ${dPin}`,
        ),
        beforeDetail:
          sCli.path !== null && Object.hasOwn(telemetryPathVersions, sCli.path)
            ? (telemetryPathVersions[sCli.path] ?? null)
            : null,
      });
    }
    const sEnv = sourceProviderEnvForHarness(
      sourceDeclarative.providerEnvOverrides,
      id,
    );
    const dEnv = dest.providerEnv.get(id) ?? new Map<string, string>();
    const compareProviderEnv = (): void => {
      for (const k of [...new Set([...Object.keys(sEnv), ...dEnv.keys()])].sort(
        compareCodeUnits,
      )) {
        const sVal = Object.hasOwn(sEnv, k) ? sEnv[k] : undefined;
        if (sVal === null) continue;
        const dVal = dEnv.get(k) ?? null;
        // Even an off provider can lose a value the next time it is enabled.
        if (
          isFromLocalToPersonal &&
          destOff.get(id) === true &&
          (sVal === undefined || dVal === null || sVal === dVal)
        )
          continue;
        scalar({
          kind: "provider_env",
          key: `penv:${id}::${k}`,
          harnessId: id,
          moveOs: "any",
          compareOs: context.sourceHostOs,
          label: `${hName} · ${k}`,
          source: sVal ?? null,
          dest: dVal,
          onConflict: offerChoice,
          suppress: false,
          canMove: isFromLocalToPersonal,
          onMove: (value) => {
            putItem(
              "env_override",
              `${id}:${k}`,
              "any",
              { value },
              isLaunchSensitiveEnvName(k),
            );
          },
        });
      }
    };
    for (const k of Object.keys(sEnv).sort(compareCodeUnits)) {
      if (sEnv[k] !== null) continue;
      const destValue = dEnv.get(k);
      const label = `${hName} · ${k}`;
      const staysCleared = destValue === undefined && isFromLocalToPersonal;
      rows.push({
        ...makeRow(
          staysCleared ? "stay" : "replaced",
          "provider_env",
          `penv:${id}::${k}`,
          id,
          staysCleared ? `${label} · ${MOVE_UNSET_TEXT}` : label,
          MOVE_UNSET_TEXT,
          destValue ?? (isFromLocalToPersonal ? MOVE_UNSET_TEXT : notInDest),
        ),
        os: context.sourceHostOs,
      });
    }
    const losesLine =
      !isFromLocalToPersonal &&
      sCli?.selection === "bundled" &&
      sCli.line !== undefined;
    if (losesLine) {
      rows.push(
        makeRow(
          "replaced",
          "cli",
          cliKey,
          id,
          cliLabel,
          sCli.pinnedVersion !== null && sCli.pinnedVersion !== dPin
            ? `Managed · ${sCli.pinnedVersion}`
            : `Managed · ${sCli.line}.x`,
          dPin === null ? "Managed" : `Managed · ${dPin}`,
        ),
      );
    }
    if (isFromLocalToPersonal && destOff.get(id) === true) {
      compareProviderEnv();
      continue;
    }

    if (packId === null) {
      if (!keepInstalled && sCli?.selection === "path") {
        rows.push(makeRow("same", "cli", cliKey, id, cliLabel, "PATH", "PATH"));
      }
    } else if (!installed && !losesLine) {
      const dDisplay = dPin !== null ? `Managed · ${dPin}` : "Managed";
      if (sCli === undefined) {
        if (dPin !== null) {
          rows.push(
            makeRow(
              "replaced",
              "cli",
              cliKey,
              id,
              cliLabel,
              "Managed",
              dDisplay,
            ),
          );
        }
      } else {
        const sPin = sCli.pinnedVersion;
        const movePin = firstMoveToPersonal && sPin !== null && dPin === null;
        scalar({
          kind: "cli",
          key: cliKey,
          suppress: isToggled && dPin === null,
          harnessId: id,
          label: cliLabel,
          moveLabel: `${hName} · Managed ${sPin ?? ""}`,
          source: sPin !== null ? `Managed · ${sPin}` : "Managed",
          dest: movePin ? null : dDisplay,
          absentDest: dDisplay,
          canMove: movePin,
          onMove: () => {
            if (sPin !== null && !movedPackIds.has(packId)) {
              movedPackIds.add(packId);
              const autoDownload = dPolicy?.autoDownload ?? true;
              putItem(
                "pack_policy",
                packId,
                "any",
                { pinnedVersion: sPin, autoDownload },
                false,
              );
            }
          },
        });
      }
    }

    const sExpJudge = sourceDeclarative.autoJudge[id];
    const dExpJudge = dest.autoJudge.get(id);
    if (sExpJudge !== undefined || dExpJudge !== undefined) {
      const sJudge = sExpJudge ?? "traycer";
      const dJudge = dExpJudge ?? "traycer";
      const sText = autoJudgeText(id, sJudge);
      const dText = autoJudgeText(id, dJudge);
      const permLabel = `${hName} · Permissions`;
      const moveJudge =
        firstMoveToPersonal && dExpJudge === undefined && sJudge !== "traycer";
      scalar({
        kind: "provider_auto_judge",
        key: `perm:${id}`,
        harnessId: id,
        label: permLabel,
        suppress: isToggled && dExpJudge === undefined,
        moveLabel: `${permLabel} · ${sText}`,
        source: sText,
        dest: moveJudge ? null : dText,
        absentDest: dText,
        canMove: moveJudge,
        onMove: () =>
          putItem(
            "provider_auto_judge",
            id,
            "any",
            { autoJudge: sJudge },
            false,
          ),
      });
    }

    const sOpts = normalizeProviderOptions(
      sourceDeclarative.providerOptions[id],
    );
    // Only the first move seeds missing options. On later moves the
    // destination overlays each field on the settings left on disk.
    const sharedOptions = dest.providerOptions.get(id);
    const moveOptions = firstMoveToPersonal && sharedOptions === undefined;
    const dOpts = moveOptions
      ? {}
      : normalizeProviderOptions({
          ...(isFromLocalToPersonal
            ? sOpts
            : telemetry?.retainedProviderOptions?.[id]),
          ...sharedOptions,
        });
    const sEmpty = isOptsEmpty(sOpts);
    const dEmpty = isOptsEmpty(dOpts);
    if (!sEmpty || !dEmpty) {
      scalar({
        kind: "provider_options",
        key: `poptions:${id}`,
        harnessId: id,
        label: `${hName} · CLI options`,
        suppress: isToggled && dEmpty,
        source: sEmpty ? null : formatOptsSummary(sOpts),
        dest: dEmpty ? null : formatOptsSummary(dOpts),
        isSame:
          !sEmpty &&
          !dEmpty &&
          canonicalJsonStringify(sOpts) === canonicalJsonStringify(dOpts),
        absentDest: "Default",
        canMove: moveOptions,
        onMove: () => putItem("provider_options", id, "any", sOpts, false),
      });
    }

    compareProviderEnv();

    const dMprovs =
      dest.modelProviders.get(id) ?? new Map<string, ProjectedModelProvider>();
    const sLocal = new Map<string, HostEffectiveModelProvider>();
    const sCloud = new Map<string, HostEffectiveModelProvider>();
    for (const e of sourceDeclarative.modelProviders) {
      if (e.harnessId === id)
        (e.origin === "local_native" ? sLocal : sCloud).set(
          e.modelProviderId,
          e,
        );
    }

    const reconciled = new Set<string>();
    // Apply the same global → provider overlay as the spawn environment.
    // Only Windows folds the spelling of a variable name.
    const envConnections = new Set<string>();
    if (id === "opencode") {
      const values = new Map<string, string | null>();
      const add = (
        entries: Iterable<readonly [string, string | null]>,
      ): void => {
        for (const [name, value] of entries)
          values.set(
            context.sourceHostOs === "windows" ? name.toUpperCase() : name,
            value,
          );
      };
      if (isFromLocalToPersonal)
        add(Object.entries(sourceDeclarative.variables));
      add(projectedVariables);
      if (isFromLocalToPersonal) add(Object.entries(sEnv));
      add(dEnv);
      for (const [name, provider] of Object.entries(
        KNOWN_OPENCODE_ENV_TO_PROVIDER_ID,
      ))
        if (values.get(name)?.trim()) envConnections.add(provider);
    }
    for (const mpId of [...sLocal.keys()].sort(compareCodeUnits)) {
      const loc = sLocal.get(mpId);
      if (loc === undefined) continue;
      const destCloud = dMprovs.get(mpId);
      if (
        destCloud === undefined &&
        id === "opencode" &&
        loc.sourceKind === "env" &&
        !envConnections.has(mpId)
      )
        continue;
      const sVis = loc.hidden ? "Hidden" : "Shown";
      if (destCloud !== undefined) {
        reconciled.add(mpId);
        const dVis =
          (destCloud.hidden ??
          (id === "opencode" && isFromLocalToPersonal && loc.hidden))
            ? "Hidden"
            : "Shown";
        if (id === "opencode" && keyConflicts.has(mpId) && sVis === dVis)
          continue;
        const cat = sVis === dVis ? "same" : "replaced";
        rows.push(
          makeRow(
            cat,
            "model_provider",
            `mprov:${id}::${mpId}`,
            id,
            `${hName} · ${mpId}`,
            sVis,
            dVis,
          ),
        );
      } else if (!isFromLocalToPersonal && id === "opencode" && loc.hidden) {
        rows.push(
          makeRow(
            "replaced",
            "machine_model_provider",
            `xmprov:${id}::${mpId}`,
            id,
            `${hName} · ${mpId}`,
            sVis,
            "Shown",
          ),
        );
      } else if (!isFromTeam) {
        const lbl = loc.hidden ? `${mpId} · Hidden` : mpId;
        rows.push(
          makeRow(
            "stay",
            "machine_model_provider",
            `xmprov:${id}::${mpId}`,
            id,
            lbl,
            sVis,
            sVis,
          ),
        );
      }
    }

    for (const mpId of [...new Set([...sCloud.keys(), ...dMprovs.keys()])]
      .filter((k) => !reconciled.has(k))
      .sort(compareCodeUnits)) {
      const sEntry = sCloud.get(mpId);
      const dEntry = dMprovs.get(mpId);
      scalar({
        kind: "model_provider",
        key: `mprov:${id}::${mpId}`,
        suppress: isToggled && dEntry === undefined,
        harnessId: id,
        label: `${hName} · ${mpId}`,
        source:
          sEntry !== undefined ? (sEntry.hidden ? "Hidden" : "Shown") : null,
        dest:
          dEntry !== undefined ? (dEntry.hidden ? "Hidden" : "Shown") : null,
        canMove: isFromLocalToPersonal,
        onMove: () => {
          if (sEntry === undefined) return;
          operations.push({
            op: "stage_model_provider_key",
            environmentId: destEnvId,
            harnessId: id,
            modelProviderId: mpId,
          });
          if (sEntry.hidden)
            putItem(
              "model_provider_config",
              `${id}:${mpId}`,
              "any",
              { hidden: true },
              false,
            );
        },
      });
    }
  }

  // Shared & Machine-Only Connectors (`conn`/`xconn`)
  const sharedCtx = {
    rows,
    activeDestHarnesses,
    isFromLocalToPersonal,
    destLabel: destSnapshot.label,
  };

  const sourceEnvMcps = new Map<
    string,
    Extract<HostEffectiveMcpServer, { scope: "environment" }>
  >();
  const sourceMachineMcps: Extract<
    HostEffectiveMcpServer,
    { scope: "machine_only" }
  >[] = [];
  for (const e of sourceDeclarative.mcpServers) {
    if (e.scope === "environment") sourceEnvMcps.set(e.name, e);
    else sourceMachineMcps.push(e);
  }
  sourceMachineMcps.sort(compareMachineMcpServer);
  for (const e of sourceMachineMcps) {
    const key = `${e.harnessId}:${e.name}`;
    const fromProvider =
      e.sourceLabel === "native_config" ||
      context.providerConnectorKeys?.has(key) === true;
    const state = onOff(e.enabled);
    if (isFromTeam && !fromProvider) {
      rows.push(
        makeRow(
          "replaced",
          "machine_connector",
          `xconn:${e.harnessId}::${e.name}`,
          e.harnessId,
          `${harnessName(e.harnessId)} · ${e.name}`,
          state,
          notInDest,
        ),
      );
      continue;
    }
    rows.push(
      makeRow(
        "stay",
        "machine_connector",
        `xconn:${e.harnessId}::${e.name}`,
        e.harnessId,
        e.enabled ? e.name : `${e.name} · Off`,
        state,
        state,
      ),
    );
    operations.push({
      op: "put_host_override",
      environmentId: destEnvId,
      hostId: context.hostId,
      kind: "host_mcp_server",
      ...(fromProvider ? { origin: "provider_config" as const } : {}),
      key,
      value: {
        transport: e.transport,
        ...(e.command !== undefined ? { command: e.command } : {}),
        ...(e.args !== undefined ? { args: [...e.args] } : {}),
        ...(e.url !== undefined ? { url: e.url } : {}),
        enabled: e.enabled,
      },
      requiresExecutableWrite: true,
    });
  }
  for (const name of [
    ...new Set([...sourceEnvMcps.keys(), ...dest.mcpServers.keys()]),
  ].sort(compareCodeUnits)) {
    const sServer = sourceEnvMcps.get(name);
    const dServer = dest.mcpServers.get(name);
    const configDiff =
      sServer !== undefined && dServer !== undefined
        ? diffConnectorConfigs(
            normalizeSourceConnectorConfig(sServer),
            dServer.config,
            destSnapshot.label,
          )
        : null;
    diffSharedConnector(sharedCtx, {
      name,
      sourceItem: sServer,
      destItem: dServer,
      sourceEnabledByHarness: sServer?.enabledByHarness ?? {},
      isDestEnabledForHarness: (id) => !(dServer?.offFor.has(id) ?? false),
      configDiff,
      onMove: (destHarnesses) => {
        if (sServer === undefined) return;
        const offFor = destHarnesses.filter(
          (id) => sServer.enabledByHarness[id] === false,
        );
        putItem(
          "mcp_server",
          name,
          "any",
          {
            ...(sServer.mcpServerId !== undefined &&
            sServer.mcpServerId !== null
              ? { mcpServerId: sServer.mcpServerId }
              : {}),
            transport: sServer.transport,
            ...(sServer.command !== undefined
              ? { command: sServer.command }
              : {}),
            ...(sServer.args !== undefined ? { args: [...sServer.args] } : {}),
            ...(sServer.url !== undefined ? { url: sServer.url } : {}),
            toolToggles: sServer.toolToggles ?? {},
            ...(offFor.length > 0 ? { offFor } : {}),
          },
          true,
        );
      },
    });
  }

  if (context.sourceEnvironmentId !== null) {
    operations.push({
      op: "delete_all_host_overrides",
      environmentId: context.sourceEnvironmentId,
      hostId: context.hostId,
    });
  }
  if (
    isFromTeam &&
    context.sourceTeamId !== null &&
    context.sourceEnvironmentId !== null
  ) {
    operations.push({
      op: "clear_team_environment",
      teamId: context.sourceTeamId,
      environmentId: context.sourceEnvironmentId,
      hostId: context.hostId,
      offline: context.sourceOnline === false,
    });
  }
  operations.push({
    op: "bind_host_to_environment",
    hostId: context.hostId,
    targetKind: destSnapshot.kind,
    targetEnvironmentId: destEnvId,
    targetTeamId: destSnapshot.teamId,
    credentialHandoff:
      destSnapshot.kind === "team"
        ? "team_enrolled_key"
        : context.direction === "team_to_personal"
          ? context.isThisHost === true
            ? "delegated_personal"
            : "await_local_sign_in"
          : "existing_personal",
  });

  return finishMovePlan({
    choosableRowIds,
    context,
    sourceEnvId: context.sourceEnvironmentId,
    targetEnvId: destEnvId,
    targetTeamId: destSnapshot.teamId,
    destLabel: destSnapshot.label,
    firstMoveToPersonal,
    sourceSnapshotHash:
      keyConflicts.size && telemetry?.openCodeKeyWitness
        ? reviewedModelKeyHash(sourceSnapshotHash, telemetry.openCodeKeyWitness)
        : sourceSnapshotHash,
    offlineWipePending: false,
    rows,
    operations,
  });
}

export function computeMovePlan(
  sourceSnapshot: MoveSourceSnapshotInput,
  destSnapshot: MoveDestinationSnapshotInput,
  context: MovePlanContext,
): MovePlan {
  let sourceDeclarative: HostEffectiveDeclarativeSettings | null = null;
  let sourceSnapshotHash: string | null = null;
  let telemetry: HostEffectiveTelemetry | undefined;

  if (sourceSnapshot !== null) {
    if (isFullSnapshot(sourceSnapshot)) {
      sourceDeclarative = sourceSnapshot.declarative;
      sourceSnapshotHash = computeEffectiveSettingsSnapshotHash(
        sourceSnapshot.declarative,
      );
      telemetry = sourceSnapshot.telemetry;
    } else {
      sourceDeclarative = sourceSnapshot;
      sourceSnapshotHash = computeEffectiveSettingsSnapshotHash(sourceSnapshot);
    }
  }

  if (context.direction === "team_to_local") {
    return planTeamToLocal(
      sourceDeclarative,
      sourceSnapshotHash,
      telemetry,
      context,
    );
  }
  if (sourceDeclarative === null || sourceSnapshotHash === null) {
    throw new Error(
      `computeMovePlan requires a non-null sourceSnapshot for direction "${context.direction}"`,
    );
  }
  if (context.direction === "personal_to_local") {
    return planPersonalToLocal(
      sourceDeclarative,
      sourceSnapshotHash,
      telemetry,
      context,
    );
  }
  if (destSnapshot === null) {
    throw new Error(
      `computeMovePlan requires a non-null destSnapshot for cloud direction "${context.direction}"`,
    );
  }
  return planToCloudEnvironment(
    sourceDeclarative,
    sourceSnapshotHash,
    telemetry,
    destSnapshot,
    context,
  );
}
