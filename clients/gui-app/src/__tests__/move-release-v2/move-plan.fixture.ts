import {
  computeMovePlan,
  type MovePlan,
} from "@traycer/protocol/environment/move-plan";
import {
  computeEffectiveSettingsSnapshotHash,
  type HostEffectiveTelemetry,
  type HostEffectiveDeclarativeSettings,
} from "@traycer/protocol/host/environment/effective-settings-contracts";

const declarative: HostEffectiveDeclarativeSettings = {
  providerAccounts: [],
  providerEnabled: {},
  cliSelections: {
    codex: { selection: "path", path: null, pinnedVersion: null },
    claude: {
      selection: "custom",
      path: "/opt/claude/bin/claude",
      pinnedVersion: null,
    },
  },
  providerOptions: {},
  autoJudge: {},
  variables: {},
  providerEnvOverrides: { claude: { ANTHROPIC_API_KEY: null } },
  shell: null,
  mcpServers: [],
  skills: [],
  modelProviders: [],
};

export function releaseCloudPlan(telemetry: HostEffectiveTelemetry): MovePlan {
  return computeMovePlan(
    {
      hostId: "host-release-fixture",
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      sharingGeneration: 0,
      environmentRevision: null,
      overrideRevision: null,
      snapshotHash: computeEffectiveSettingsSnapshotHash(declarative),
      declarative,
      telemetry,
    },
    {
      kind: "personal",
      environmentId: "22222222-2222-4222-8222-222222222222",
      label: "Personal",
      teamId: null,
      revision: "3",
      hostCount: 1,
      items: [],
    },
    {
      direction: "local_to_personal",
      hostId: "host-release-fixture",
      hostName: "Workstation",
      sourceHostOs: "macos",
      sourceEnvironmentId: null,
      sourceEnvironmentLabel: null,
      sourceTeamId: null,
      skills: { before: [], after: [] },
    },
  );
}

const teamSource: HostEffectiveDeclarativeSettings = {
  ...declarative,
  providerEnabled: { claude: true },
  cliSelections: {},
  variables: { SHARED: "team-value" },
  mcpServers: [
    {
      scope: "machine_only",
      harnessId: "claude",
      name: "manual-team-mcp",
      sourceLabel: "host_override",
      transport: "stdio",
      command: "/usr/local/bin/manual-mcp",
      args: [],
      enabled: true,
    },
  ],
};
const teamComputed = computeMovePlan(
  teamSource,
  {
    kind: "personal",
    environmentId: "22222222-2222-4222-8222-222222222222",
    label: "Personal",
    teamId: null,
    revision: "3",
    hostCount: 2,
    items: [
      {
        kind: "variable",
        key: "SHARED",
        os: "any",
        value: { value: "personal-value" },
      },
    ],
  },
  {
    direction: "team_to_personal",
    hostId: "host-team-fixture",
    hostName: "Workstation",
    sourceHostOs: "macos",
    sourceEnvironmentId: "33333333-3333-4333-8333-333333333333",
    sourceEnvironmentLabel: "Team",
    sourceTeamId: "44444444-4444-4444-8444-444444444444",
    skills: { before: [], after: [] },
  },
);
const personalLocalSource: HostEffectiveDeclarativeSettings = {
  ...declarative,
  providerEnabled: { claude: true, codex: true, opencode: false },
  cliSelections: {},
  providerEnvOverrides: {},
  mcpServers: [
    {
      scope: "environment",
      name: "shared-departs",
      transport: "http",
      url: "https://mcp.example.test",
      enabledByHarness: { claude: true, codex: false },
    },
    {
      scope: "machine_only",
      harnessId: "claude",
      name: "native-local",
      sourceLabel: "native_config",
      transport: "stdio",
      command: "node",
      enabled: true,
    },
    {
      scope: "machine_only",
      harnessId: "codex",
      name: "depart-local",
      sourceLabel: "host_override",
      transport: "stdio",
      command: "node",
      enabled: false,
    },
  ],
  modelProviders: [
    {
      harnessId: "opencode",
      modelProviderId: "cloud-key",
      origin: "traycer_cloud",
      sourceKind: "api_key",
      hidden: false,
    },
  ],
};
const personalLocalComputed = computeMovePlan(personalLocalSource, null, {
  direction: "personal_to_local",
  hostId: "host-personal-local-fixture",
  hostName: "Workstation",
  sourceHostOs: "macos",
  sourceEnvironmentId: "22222222-2222-4222-8222-222222222222",
  sourceEnvironmentLabel: "Personal",
  sourceTeamId: null,
  isThisHost: true,
  skills: { before: [], after: [] },
});

/** New protocol plan adapted to the response shape accepted by desktop v2.0.0. */
function asResponse(computed: MovePlan) {
  return {
    planId: "11111111-1111-4111-8111-111111111111",
    planHash: computed.planHash,
    direction: computed.direction,
    targetEnvironmentId: computed.targetEnvironmentId,
    targetTeamId: computed.targetTeamId,
    firstMoveToPersonal: computed.firstMoveToPersonal,
    rows: computed.rows,
    summary: computed.summary,
    destRevision: "3",
    overrideRevision: "4",
    sharingGeneration: 5,
    sourceSnapshotHash: computed.sourceSnapshotHash,
    choosableRowIds: computed.choosableRowIds,
  };
}

export const releasePlan = asResponse(
  releaseCloudPlan({ detectedVersions: {}, accountLabels: {}, probedAt: null }),
);
export const teamReleasePlan = asResponse(teamComputed);
export const personalLocalReleasePlan = asResponse(personalLocalComputed);
