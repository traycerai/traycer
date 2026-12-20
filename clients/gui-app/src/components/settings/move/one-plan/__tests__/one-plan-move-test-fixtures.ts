import {
  computeMovePlan,
  type MoveCloudEnvironmentSnapshot,
  type MoveDirection,
  type MoveEnvironmentItem,
  type MoveOperation,
  type MoveStoredTeamSource,
} from "@traycer/protocol/environment/move-plan";
import {
  computeEffectiveSettingsSnapshotHash,
  type HostEffectiveCliSelection,
  type HostEffectiveDeclarativeSettings,
  type HostEffectiveMcpServer,
  type HostEffectiveModelProvider,
  type HostEffectiveProviderAccount,
  type HostEffectiveProviderOptions,
  type HostEffectiveSettingsSnapshot,
  type HostEffectiveShell,
  type HostEffectiveSkill,
} from "@traycer/protocol/host/environment/effective-settings-contracts";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { harnessIdsForPack } from "@traycer/protocol/host/provider-pack-map";
import type { OnePlanMovePlan } from "@traycer-clients/shared/environment/one-plan-move";
import { hostRpcRegistry } from "@traycer/protocol/host";

export const TEST_HOST_ID = "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60";
export const TEST_HOST_NAME = "Studio Mac";
export const TEST_OTHER_HOST_ID = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
export const TEST_USER_ID = "user-one-plan";
export const TEST_PERSONAL_ENV_ID = "env-personal";
export const TEST_TEAM_A_ID = "11111111-1111-4111-8111-111111111111";
export const TEST_TEAM_A_ENV_ID = "env-team-alpha";
export const TEST_TEAM_B_ID = "22222222-2222-4222-8222-222222222222";
export const TEST_TEAM_B_ENV_ID = "env-team-beta";
export const TEST_VIEWER_TEAM_ID = "33333333-3333-4333-8333-333333333333";
export const TEST_VIEWER_ENV_ID = "env-team-viewer";
export const TEST_ACCEPTANCE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function fullHostManifest(): Record<
  string,
  { major: number; minor: number }
> {
  return Object.fromEntries(
    Object.entries(
      buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
    ).map(([method, version]) => [
      method,
      { major: version.major, minor: version.minor },
    ]),
  );
}

export function legacyHostManifest(): Record<
  string,
  { major: number; minor: number }
> {
  const full = fullHostManifest();
  const legacy: Record<string, { major: number; minor: number }> = {};
  for (const [method, version] of Object.entries(full)) {
    if (
      method === "host.effectiveSettings.read" ||
      method === "environment.move.execute"
    ) {
      continue;
    }
    legacy[method] = version;
  }
  return legacy;
}

export function makeDeclarative(
  overrides: Partial<HostEffectiveDeclarativeSettings>,
): HostEffectiveDeclarativeSettings {
  return {
    providerEnabled: { claude: true, codex: true, antigravity: true },
    cliSelections: {},
    providerOptions: {},
    autoJudge: {},
    variables: {},
    providerEnvOverrides: {},
    shell: null,
    mcpServers: [],
    skills: [],
    modelProviders: [],
    ...overrides,
  };
}

export function makeEffectiveSnapshot(input: {
  readonly hostId: string;
  readonly hostOs: HostOs;
  readonly bindingKind: HostEffectiveSettingsSnapshot["bindingKind"];
  readonly environmentId: string | null;
  readonly teamId: string | null;
  readonly declarative: Partial<HostEffectiveDeclarativeSettings>;
  readonly detectedPathVersions: Readonly<Record<string, string | null>>;
}): HostEffectiveSettingsSnapshot {
  const declarative = makeDeclarative(input.declarative);
  return {
    hostId: input.hostId,
    hostOs: input.hostOs,
    bindingKind: input.bindingKind,
    environmentId: input.environmentId,
    teamId: input.teamId,
    sharingGeneration: 2,
    environmentRevision: input.environmentId === null ? null : "4",
    overrideRevision: "1",
    snapshotHash: computeEffectiveSettingsSnapshotHash(declarative),
    declarative,
    telemetry: {
      detectedVersions: {},
      detectedPathVersions: input.detectedPathVersions,
      accountLabels: {},
      probedAt: 1_700_000_000_000,
    },
  };
}

export function makeCloudSnapshot(
  overrides: Partial<MoveCloudEnvironmentSnapshot>,
): MoveCloudEnvironmentSnapshot {
  return {
    kind: "personal",
    environmentId: TEST_PERSONAL_ENV_ID,
    label: "Personal",
    teamId: null,
    revision: "7",
    hostCount: 0,
    items: [],
    ...overrides,
  };
}

export function makeEnvironmentDescriptor(
  overrides: Partial<EnvironmentDescriptorV11> & {
    readonly environmentId: string;
    readonly label: string;
  },
): EnvironmentDescriptorV11 {
  return {
    ownerKind: "organization",
    ownerId: TEST_TEAM_A_ID,
    roomId: `room-${overrides.environmentId}`,
    effectiveRole: "admin",
    kind: "team",
    hostCount: 1,
    providerHandle: "team-handle",
    ...overrides,
  };
}

export function personalDescriptor(
  hostCount: number,
): EnvironmentDescriptorV11 {
  return {
    environmentId: TEST_PERSONAL_ENV_ID,
    ownerKind: "user",
    ownerId: TEST_USER_ID,
    roomId: "room-personal",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount,
    providerHandle: null,
  };
}

export function makeRegisteredHostItem(input: {
  readonly hostId: string;
  readonly displayName: string;
  readonly owner: HostListItem["owner"];
  readonly connectivity: HostListItem["status"]["connectivity"];
}): HostListItem {
  return {
    hostId: input.hostId,
    displayName: input.displayName,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "public-key-fixture",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: input.connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.6.0",
      lastSeenAt: "2026-10-01T00:00:00.000Z",
    },
    owner: input.owner,
  };
}

export function planUuidForIndex(index: number): string {
  const tail = String(index).padStart(12, "0");
  return `99999999-9999-4999-8999-${tail}`;
}

export function buildServerMovePlanResponse(input: {
  readonly planIndex: number;
  readonly hostId: string;
  readonly hostName: string;
  readonly sourceHostOs: HostOs;
  readonly direction: MoveDirection;
  readonly sourceEnvironmentId: string | null;
  readonly sourceEnvironmentLabel: string | null;
  readonly sourceTeamId: string | null;
  readonly sourceSnapshot: HostEffectiveSettingsSnapshot | null;
  readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
  readonly storedSourceTeamSnapshot: MoveStoredTeamSource | null;
  readonly isThisHost: boolean;
  readonly sourceOnline: boolean;
}): {
  readonly response: OnePlanMovePlan;
  readonly operations: readonly MoveOperation[];
} {
  const computed = computeMovePlan(input.sourceSnapshot, input.destSnapshot, {
    direction: input.direction,
    hostId: input.hostId,
    hostName: input.hostName,
    sourceHostOs: input.sourceHostOs,
    sourceEnvironmentId: input.sourceEnvironmentId,
    sourceEnvironmentLabel: input.sourceEnvironmentLabel,
    sourceTeamId: input.sourceTeamId,
    isThisHost: input.isThisHost,
    sourceOnline: input.sourceOnline,
    storedSourceTeamSnapshot: input.storedSourceTeamSnapshot,
  });
  return {
    response: {
      planId: planUuidForIndex(input.planIndex),
      planHash: computed.planHash,
      direction: computed.direction,
      targetEnvironmentId: computed.targetEnvironmentId,
      targetTeamId: computed.targetTeamId,
      firstMoveToPersonal: computed.firstMoveToPersonal,
      rows: computed.rows,
      summary: computed.summary,
      destRevision: input.destSnapshot?.revision ?? null,
      overrideRevision: input.sourceSnapshot?.overrideRevision ?? "1",
      sharingGeneration: input.sourceSnapshot?.sharingGeneration ?? 2,
      sourceSnapshotHash: computed.sourceSnapshotHash,
    },
    operations: computed.operations,
  };
}

function isPlainRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface AppliedCloudState {
  readonly items: MoveEnvironmentItem[];
  readonly skills: Array<{ readonly skillKey: string; readonly name: string }>;
  readonly modelProviderKeys: Array<{
    readonly harnessId: string;
    readonly modelProviderId: string;
  }>;
  readonly providerKeys: Array<{
    readonly harnessId: string;
    readonly label: string | null;
  }>;
  readonly hostOverrides: Array<{
    readonly kind: "host_mcp_server" | "host_skill";
    readonly key: string;
    readonly value: unknown;
  }>;
}

function upsertEnvironmentItem(
  items: MoveEnvironmentItem[],
  op: Extract<MoveOperation, { readonly op: "put_environment_item" }>,
): void {
  const nextItem: MoveEnvironmentItem = {
    kind: op.kind,
    key: op.key,
    os: op.os,
    value: op.value,
  };
  const existingIndex = items.findIndex(
    (item) =>
      item.kind === nextItem.kind &&
      item.key === nextItem.key &&
      item.os === nextItem.os,
  );
  if (existingIndex === -1) items.push(nextItem);
  else items[existingIndex] = nextItem;
}

function applySingleCloudOperation(
  op: MoveOperation,
  acc: AppliedCloudState,
): void {
  if (op.op === "put_environment_item") {
    upsertEnvironmentItem(acc.items, op);
    return;
  }
  if (op.op === "stage_environment_skill") {
    if (!acc.skills.some((entry) => entry.skillKey === op.skillKey)) {
      acc.skills.push({ skillKey: op.skillKey, name: op.name });
    }
    return;
  }
  if (op.op === "stage_model_provider_key") {
    const exists = acc.modelProviderKeys.some(
      (entry) =>
        entry.harnessId === op.harnessId &&
        entry.modelProviderId === op.modelProviderId,
    );
    if (!exists) {
      acc.modelProviderKeys.push({
        harnessId: op.harnessId,
        modelProviderId: op.modelProviderId,
      });
    }
    return;
  }
  if (op.op === "stage_provider_account") {
    const exists = acc.providerKeys.some(
      (entry) => entry.harnessId === op.harnessId && entry.label === op.label,
    );
    if (!exists) {
      acc.providerKeys.push({
        harnessId: op.harnessId,
        label: op.label,
      });
    }
    return;
  }
  if (op.op === "put_host_override") {
    acc.hostOverrides.push({ kind: op.kind, key: op.key, value: op.value });
  }
}

function collectCloudOperations(
  baseDest: MoveCloudEnvironmentSnapshot,
  operations: readonly MoveOperation[],
): AppliedCloudState {
  const providerKeys = (baseDest.providerKeys ?? []).map((entry) => ({
    harnessId: entry.harnessId,
    label: entry.label ?? null,
  }));
  const acc: AppliedCloudState = {
    items: [...baseDest.items],
    skills: [...(baseDest.skills ?? [])],
    modelProviderKeys: [...(baseDest.modelProviderKeys ?? [])],
    providerKeys,
    hostOverrides: [],
  };
  for (const op of operations) {
    applySingleCloudOperation(op, acc);
  }
  return acc;
}

function extractVariablesAndOverrides(
  items: readonly MoveEnvironmentItem[],
  hostOs: HostOs,
): {
  readonly variables: Record<string, string>;
  readonly providerEnvOverrides: Record<string, Record<string, string | null>>;
} {
  const variables: Record<string, string> = {};
  const providerEnvOverrides: Record<
    string,
    Record<string, string | null>
  > = {};

  for (const osFilter of ["any", hostOs] as const) {
    for (const item of items) {
      if (item.os !== osFilter || !isPlainRecord(item.value)) continue;
      if (item.kind === "variable" && typeof item.value.value === "string") {
        variables[item.key] = item.value.value;
      } else if (
        item.kind === "env_override" &&
        typeof item.value.value === "string"
      ) {
        const sep = item.key.indexOf(":");
        if (sep <= 0) continue;
        const hid = item.key.slice(0, sep);
        const varName = item.key.slice(sep + 1);
        providerEnvOverrides[hid] = {
          ...(providerEnvOverrides[hid] ?? {}),
          [varName]: item.value.value,
        };
      }
    }
  }

  return { variables, providerEnvOverrides };
}

function extractShellSetting(
  items: readonly MoveEnvironmentItem[],
  hostOs: HostOs,
): HostEffectiveShell | null {
  let shell: HostEffectiveShell | null = null;
  for (const osFilter of ["any", hostOs] as const) {
    const shellItem = items.find(
      (item) => item.kind === "shell" && item.os === osFilter,
    );
    if (
      shellItem !== undefined &&
      isPlainRecord(shellItem.value) &&
      typeof shellItem.value.path === "string"
    ) {
      const args = Array.isArray(shellItem.value.args)
        ? shellItem.value.args.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [];
      shell = { path: shellItem.value.path, args };
    }
  }
  return shell;
}

interface ExtractedItemDirectives {
  readonly providerEnabled: Record<string, boolean>;
  readonly autoJudge: Record<string, "traycer" | "provider">;
  readonly providerOptions: Record<string, HostEffectiveProviderOptions>;
  readonly cliSelections: Record<string, HostEffectiveCliSelection>;
  readonly mcpServers: HostEffectiveMcpServer[];
  readonly skillToggles: Map<string, boolean>;
  readonly modelProviders: HostEffectiveModelProvider[];
}

function applyProviderDirective(
  item: MoveEnvironmentItem,
  value: Readonly<Record<string, unknown>>,
  acc: ExtractedItemDirectives,
): boolean {
  if (item.kind === "provider_enabled" && typeof value.enabled === "boolean") {
    acc.providerEnabled[item.key] = value.enabled;
    return true;
  }
  if (
    item.kind === "provider_auto_judge" &&
    (value.autoJudge === "traycer" || value.autoJudge === "provider")
  ) {
    acc.autoJudge[item.key] = value.autoJudge;
    return true;
  }
  if (item.kind === "provider_options") {
    acc.providerOptions[item.key] = {
      ...(typeof value.nativeSubagents === "boolean"
        ? { nativeSubagents: value.nativeSubagents }
        : {}),
      ...(typeof value.nativeMemory === "boolean"
        ? { nativeMemory: value.nativeMemory }
        : {}),
      ...(typeof value.claudeArtifacts === "boolean"
        ? { claudeArtifacts: value.claudeArtifacts }
        : {}),
    };
    return true;
  }
  return false;
}

function connectorSettings(value: Readonly<Record<string, unknown>>) {
  const args =
    Array.isArray(value.args) &&
    value.args.every((arg): arg is string => typeof arg === "string")
      ? [...value.args]
      : undefined;
  return {
    ...(typeof value.url === "string" ? { url: value.url } : {}),
    ...(typeof value.command === "string" ? { command: value.command } : {}),
    ...(args === undefined ? {} : { args }),
  };
}

function applyResourceDirective(
  item: MoveEnvironmentItem,
  value: Readonly<Record<string, unknown>>,
  sourceDeclarative: HostEffectiveDeclarativeSettings,
  acc: ExtractedItemDirectives,
): void {
  if (item.kind === "pack_policy" && typeof value.pinnedVersion === "string") {
    for (const harnessId of harnessIdsForPack(item.key)) {
      acc.cliSelections[harnessId] = {
        selection: "bundled",
        path: null,
        pinnedVersion: value.pinnedVersion,
      };
    }
    return;
  }
  if (
    item.kind === "skill_provider_toggle" &&
    typeof value.enabled === "boolean"
  ) {
    acc.skillToggles.set(item.key, value.enabled);
    return;
  }
  if (
    item.kind === "mcp_server" &&
    (value.transport === "stdio" || value.transport === "http")
  ) {
    const offFor = Array.isArray(value.offFor)
      ? value.offFor.filter(
          (entry): entry is string => typeof entry === "string",
        )
      : [];
    const enabledByHarness: Record<string, boolean> = {};
    for (const hid of Object.keys(sourceDeclarative.providerEnabled)) {
      enabledByHarness[hid] = !offFor.includes(hid);
    }
    acc.mcpServers.push({
      scope: "environment",
      name: item.key,
      transport: value.transport,
      ...connectorSettings(value),
      enabledByHarness,
    });
    return;
  }
  if (
    item.kind === "model_provider_config" &&
    typeof value.hidden === "boolean"
  ) {
    const sep = item.key.indexOf(":");
    if (sep > 0) {
      acc.modelProviders.push({
        harnessId: item.key.slice(0, sep),
        modelProviderId: item.key.slice(sep + 1),
        origin: "traycer_cloud",
        hidden: value.hidden,
      });
    }
  }
}

function applySingleItemDirective(
  item: MoveEnvironmentItem,
  sourceDeclarative: HostEffectiveDeclarativeSettings,
  acc: ExtractedItemDirectives,
): void {
  if (!isPlainRecord(item.value)) return;
  if (applyProviderDirective(item, item.value, acc)) return;
  applyResourceDirective(item, item.value, sourceDeclarative, acc);
}

function fillUnpinnedCliSelections(
  cliSelections: Record<string, HostEffectiveCliSelection>,
  sourceCliSelections: HostEffectiveDeclarativeSettings["cliSelections"],
): void {
  for (const [harnessId, sCli] of Object.entries(sourceCliSelections)) {
    if (Object.hasOwn(cliSelections, harnessId)) continue;
    cliSelections[harnessId] = {
      selection:
        (sCli.selection === "custom" || sCli.selection === "path") &&
        harnessId === "cursor"
          ? "path"
          : "bundled",
      path: null,
      pinnedVersion: null,
    };
  }
}

function mergeModelProvidersAndSkills(
  state: AppliedCloudState,
  sourceDeclarative: HostEffectiveDeclarativeSettings,
  directives: ExtractedItemDirectives,
): readonly HostEffectiveSkill[] {
  for (const mpKey of state.modelProviderKeys) {
    if (
      !directives.modelProviders.some(
        (entry) =>
          entry.harnessId === mpKey.harnessId &&
          entry.modelProviderId === mpKey.modelProviderId,
      )
    ) {
      directives.modelProviders.push({
        harnessId: mpKey.harnessId,
        modelProviderId: mpKey.modelProviderId,
        origin: "traycer_cloud",
        hidden: false,
      });
    }
  }
  for (const localMp of sourceDeclarative.modelProviders) {
    if (localMp.origin === "local_native") {
      directives.modelProviders.push(localMp);
    }
  }

  return state.skills.map((skill) => {
    const enabledByHarness: Record<string, boolean> = {};
    const suffix =
      skill.skillKey.startsWith("store:") ||
      skill.skillKey.startsWith("builtin:")
        ? skill.skillKey
        : `builtin:${skill.skillKey}`;
    for (const hid of Object.keys(sourceDeclarative.providerEnabled)) {
      enabledByHarness[hid] =
        directives.skillToggles.get(`${hid}:${suffix}`) ?? true;
    }
    return {
      scope: "environment",
      skillKey: skill.skillKey,
      name: skill.name,
      enabledByHarness,
    };
  });
}

function applyMachineOverrides(
  hostOverrides: AppliedCloudState["hostOverrides"],
  mcpServers: HostEffectiveMcpServer[],
  resolvedSkills: HostEffectiveSkill[],
): void {
  for (const override of hostOverrides) {
    if (!isPlainRecord(override.value)) continue;
    const sep = override.key.indexOf(":");
    if (sep <= 0) continue;
    const harnessId = override.key.slice(0, sep);
    const name = override.key.slice(sep + 1);
    const enabled = override.value.enabled === true;
    if (
      override.kind === "host_mcp_server" &&
      (override.value.transport === "stdio" ||
        override.value.transport === "http")
    ) {
      mcpServers.push({
        scope: "machine_only",
        harnessId,
        name,
        transport: override.value.transport,
        ...connectorSettings(override.value),
        enabled,
      });
    } else if (
      override.kind === "host_skill" &&
      (override.value.origin === "folder" || override.value.origin === "added")
    ) {
      resolvedSkills.push({
        scope: "machine_only",
        harnessId,
        name,
        enabled,
        origin: override.value.origin,
      });
    }
  }
}

/**
 * Applies `plan.operations` onto the source declarative settings and destination
 * cloud snapshot to compute the exact after-move effective settings on the host,
 * matching `computeMovePlan`'s semantics for One-Plan Invariant verification.
 */
export function applyPlanOperationsToEffectiveSnapshot(input: {
  readonly sourceDeclarative: HostEffectiveDeclarativeSettings;
  readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
  readonly operations: readonly MoveOperation[];
  readonly hostOs: HostOs;
}): {
  readonly boundTargetKind: "local" | "personal" | "team";
  readonly boundEnvironmentId: string | null;
  readonly declarative: HostEffectiveDeclarativeSettings;
} {
  const materialize = input.operations.find(
    (op) => op.op === "materialize_local_settings",
  );
  const unbind = input.operations.find(
    (op) => op.op === "unbind_host_to_local",
  );
  if (unbind !== undefined) {
    return {
      boundTargetKind: "local",
      boundEnvironmentId: null,
      declarative:
        materialize !== undefined
          ? materialize.declarative
          : makeDeclarative({}),
    };
  }

  const bind = input.operations.find(
    (op) => op.op === "bind_host_to_environment",
  );
  if (bind === undefined) throw new Error("Missing bind_host_to_environment");
  const state = collectCloudOperations(
    input.destSnapshot ?? makeCloudSnapshot({}),
    input.operations,
  );
  const providerAccounts: HostEffectiveProviderAccount[] =
    state.providerKeys.map((entry) => ({
      harnessId: entry.harnessId,
      label: entry.label ?? "API key",
      shared: true,
    }));
  const { variables, providerEnvOverrides } = extractVariablesAndOverrides(
    state.items,
    input.hostOs,
  );
  const shell = extractShellSetting(state.items, input.hostOs);

  const directives: ExtractedItemDirectives = {
    providerEnabled: {},
    autoJudge: {},
    providerOptions: {},
    cliSelections: {},
    mcpServers: [],
    skillToggles: new Map(),
    modelProviders: [],
  };
  for (const item of state.items) {
    applySingleItemDirective(item, input.sourceDeclarative, directives);
  }
  fillUnpinnedCliSelections(
    directives.cliSelections,
    input.sourceDeclarative.cliSelections,
  );

  const resolvedSkills = [
    ...mergeModelProvidersAndSkills(state, input.sourceDeclarative, directives),
  ];
  applyMachineOverrides(
    state.hostOverrides,
    directives.mcpServers,
    resolvedSkills,
  );

  return {
    boundTargetKind: bind.targetKind,
    boundEnvironmentId: bind.targetEnvironmentId,
    declarative: {
      providerAccounts,
      providerEnabled: directives.providerEnabled,
      cliSelections: directives.cliSelections,
      providerOptions: directives.providerOptions,
      autoJudge: directives.autoJudge,
      variables,
      providerEnvOverrides,
      shell,
      mcpServers: directives.mcpServers,
      skills: resolvedSkills,
      modelProviders: directives.modelProviders,
    },
  };
}
