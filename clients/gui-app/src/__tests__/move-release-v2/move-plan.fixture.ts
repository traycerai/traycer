import { computeMovePlan } from "@traycer/protocol/environment/move-plan";
import type { HostEffectiveDeclarativeSettings } from "@traycer/protocol/host/environment/effective-settings-contracts";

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

const computed = computeMovePlan(
  declarative,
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

/** New protocol plan adapted to the response shape accepted by desktop v2.0.0. */
export const releasePlan = {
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
