import { describe, expect, it } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import type {
  EpicCollaboratorsView,
  EpicCollaboratorView,
  EpicTeamCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  owningTeamIdOf,
  scopeTakesConfiguration,
  scopeTakesHost,
  type TaskSandboxScope,
} from "@/lib/sandboxes/task-sandbox-scope";

const OWNING_TEAM: EpicTeamCollaboratorView = {
  key: "team-1",
  teamId: "team-1",
  teamName: "Acme",
  role: "owner",
  members: [],
};

const PERSON_OWNER: EpicCollaboratorView = {
  key: "u1",
  userId: "u1",
  displayName: "Ada",
  email: "ada@example.test",
  handle: "ada",
  avatarUrl: null,
  role: "owner",
  accessSource: "direct-user",
  teamId: null,
  teamName: null,
};

function view(
  facts: Pick<EpicCollaboratorsView, "directUsers" | "teams" | "ownerTeam">,
): EpicCollaboratorsView {
  return { ...facts, flatRows: facts.directUsers };
}

const TEAM_TASK: TaskSandboxScope = {
  kind: "known",
  teamId: "team-1",
};

const PERSONAL_TASK: TaskSandboxScope = {
  kind: "known",
  teamId: null,
};

const SANDBOX: HostScopeSandbox = {
  state: "awake",
  registryState: "awake",
  frozen: false,
  summary: sandboxSummaryFixture({ id: "sbx-1", hostId: "personal-box" }),
  ownerKind: "user",
  teamOwned: false,
};

const PERSONAL_SANDBOX: HostScopeOption = hostScopeOptionFixture({
  hostId: "personal-box",
  kind: "sandbox",
  isLocalMachine: false,
  sandbox: SANDBOX,
});

const OWN_COMPUTER = hostScopeOptionFixture({ hostId: "laptop" });

const TEAM_ITEM: HostListItem = {
  ...sandboxHostListItemFixture("team-box", "awake", false),
  owner: { kind: "team", id: "team-1", name: "Acme" },
};

const TEAM_HOST = hostScopeOptionFixture({
  hostId: "team-box",
  kind: "sandbox",
  isLocalMachine: false,
  item: TEAM_ITEM,
  sandbox: { ...SANDBOX, ownerKind: "team", teamOwned: true },
});

describe("owningTeamIdOf", () => {
  it.each([
    {
      task: "a team task its environment owns",
      facts: { directUsers: [], teams: [], ownerTeam: OWNING_TEAM },
      teamId: "team-1",
    },
    {
      task: "a team task with an organization owner row and no person at owner",
      facts: { directUsers: [], teams: [OWNING_TEAM], ownerTeam: null },
      teamId: "team-1",
    },
    {
      task: "a personal task a team is attached to as editor",
      facts: {
        directUsers: [PERSON_OWNER],
        teams: [],
        ownerTeam: { ...OWNING_TEAM, role: "editor" as const },
      },
      teamId: null,
    },
    {
      task: "a plain personal task",
      facts: { directUsers: [PERSON_OWNER], teams: [], ownerTeam: null },
      teamId: null,
    },
  ])("reads $task", ({ facts, teamId }) => {
    expect(owningTeamIdOf(view(facts))).toBe(teamId);
  });
});

describe("scopeTakesHost", () => {
  it("leaves a team task only its team's hosts, not a member's own computer or sandbox", () => {
    expect(scopeTakesHost(TEAM_TASK, PERSONAL_SANDBOX)).toBe(false);
    expect(scopeTakesHost(TEAM_TASK, OWN_COMPUTER)).toBe(false);
    expect(scopeTakesHost(TEAM_TASK, TEAM_HOST)).toBe(true);
  });

  it("refuses a team host in a personal task", () => {
    expect(scopeTakesHost(PERSONAL_TASK, TEAM_HOST)).toBe(false);
    expect(scopeTakesHost(PERSONAL_TASK, PERSONAL_SANDBOX)).toBe(true);
    expect(scopeTakesHost(PERSONAL_TASK, OWN_COMPUTER)).toBe(true);
  });

  it("takes no host while the owner is being read, and any once it cannot be", () => {
    expect(scopeTakesHost({ kind: "pending" }, OWN_COMPUTER)).toBe(false);
    expect(
      scopeTakesHost({ kind: "unknown", teamId: null }, OWN_COMPUTER),
    ).toBe(true);
  });
});

describe("scopeTakesConfiguration", () => {
  it("offers a new sandbox only in the task's owner, and none while it is being read", () => {
    const personal = { kind: "personal" } as const;
    const team = {
      kind: "team",
      teamId: "team-1",
      teamName: "Acme",
    } as const;
    expect(scopeTakesConfiguration(TEAM_TASK, team)).toBe(true);
    expect(scopeTakesConfiguration(TEAM_TASK, personal)).toBe(false);
    expect(scopeTakesConfiguration(PERSONAL_TASK, team)).toBe(false);
    expect(scopeTakesConfiguration(PERSONAL_TASK, personal)).toBe(true);
    expect(scopeTakesConfiguration({ kind: "pending" }, personal)).toBe(false);
  });
});
