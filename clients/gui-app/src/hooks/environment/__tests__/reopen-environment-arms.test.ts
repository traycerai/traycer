import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  publishEnvironmentArmScope,
  reopenEnvironmentArms,
} from "@/hooks/environment/use-environment-arms";
import { watchEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";
import { useAuthStore } from "@/stores/auth/auth-store";

const TASK_ID = "task-1";
const TEAM_ID = "team-1";
const ENVIRONMENT_ID = "environment-1";

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [{ teamId: TEAM_ID, slug: TEAM_ID, avatarUrl: null }],
    );
}

function listEnvironments(
  viewerId: string,
  environmentIdByTeamId: ReadonlyMap<string, string>,
): void {
  publishEnvironmentArmScope(
    {
      poolHostId: "pool-host",
      client: new PoolArmClient(),
      viewerId,
      environmentIds: [...environmentIdByTeamId.values()],
      environmentIdByTeamId,
      supported: new Set(["environment.communicationGraph.subscribe"]),
    },
    "ready",
    false,
  );
}

/** How often what reads the team's feed as the account of now is told. */
function watchFeed(): () => number {
  const onAttached = vi.fn();
  onTestFinished(
    watchEnvironmentGraph(
      { epicId: TASK_ID, environmentId: ENVIRONMENT_ID },
      { onRefused: vi.fn(), onAttached },
    ),
  );
  return () => onAttached.mock.calls.length;
}

describe("a task attached to a team while the list of environments is out", () => {
  const ofTheTeam = new Map([[TEAM_ID, ENVIRONMENT_ID]]);

  beforeEach(() => {
    signIn("user-1");
    publishEnvironmentArmScope(null, "ready", true);
  });

  afterEach(() => {
    publishEnvironmentArmScope(null, "ready", false);
    useAuthStore.getState().setSignedOut();
  });

  it("is told once to what reads the team's feed, when the list is back", () => {
    const told = watchFeed();

    reopenEnvironmentArms(TEAM_ID, TASK_ID);
    reopenEnvironmentArms(TEAM_ID, TASK_ID);
    publishEnvironmentArmScope(null, "ready", "failed");
    expect(told()).toBe(0);

    listEnvironments("user-1", ofTheTeam);
    expect(told()).toBe(1);

    listEnvironments("user-1", ofTheTeam);
    expect(told()).toBe(1);
  });

  it("is not told to another account's", () => {
    reopenEnvironmentArms(TEAM_ID, TASK_ID);

    signIn("user-2");
    const told = watchFeed();
    listEnvironments("user-2", ofTheTeam);

    expect(told()).toBe(0);
  });

  it("is forgotten once the list is known to be without the team", () => {
    const told = watchFeed();
    reopenEnvironmentArms(TEAM_ID, TASK_ID);

    listEnvironments("user-1", new Map());
    listEnvironments("user-1", ofTheTeam);

    expect(told()).toBe(0);
  });
});
