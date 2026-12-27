// What the conversation tab's notice and the header's dot say of a task whose
// messages are in a person's feed and teams' feeds: the composition hook gives
// the history table what the directory, the feeds, the arms and the task's
// collaborators say. Only the wires are stand-ins.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import {
  computer,
  offlineComputer,
  PERSON_OWNER,
} from "@/components/epic-canvas/comm-graph/__tests__/comm-graph-computers-test-support";
import { useCommGraphFeedHealth } from "@/components/epic-canvas/comm-graph/use-comm-graph-feed-health";
import { useCommGraphComposition } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import {
  armEvent,
  eventsFrame,
  PoolArmClient,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { CloudFeed } from "@/lib/comm-graph/__tests__/cloud-feed-test-support";
import {
  __resetCommGraphCloudRegistryForTests,
  askTeamCommGraphFeedAgain,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import type { HostRpcRegistry } from "@/lib/host";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const EPIC_ID = "epic-1";
const TEAM_ID = "team-1";
const TEAM = { kind: "team", id: TEAM_ID, name: "Acme" } as const;
const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };
const OWN_COMPUTER = computer("own-computer", PERSON_OWNER);
const OFFLINE_OWN_COMPUTER = offlineComputer("own-computer", PERSON_OWNER);
const TEAM_COMPUTER = computer("team-computer", TEAM);
const OFFLINE_TEAM_COMPUTER = offlineComputer("team-computer", TEAM);
/** This machine's own computer while the registry does not list it. */
const UNENROLLED_COMPUTER: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  owner: null,
};

const directory = vi.hoisted(() => ({
  current: [] as ReadonlyArray<HostDirectoryEntry>,
}));
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => directory.current,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));

/** The task's owner row when the team `teamId` owns it. */
function ownedByTeam(teamId: string): CollaboratorEntry {
  return {
    role: "owner",
    accessType: "organization",
    environmentId: "environment-1",
    grantedAt: 0,
    grantedBy: "user-1",
    team: { teamId, teamName: "Acme", teamMembers: [] },
  };
}

describe("useCommGraphComposition's history notice", () => {
  let own: CloudFeed;
  let team: CloudFeed;
  let queryClient: QueryClient;
  /** How often the cloud was asked who has access to the task. */
  let asked: number;
  let answer: () => Promise<ReadonlyArray<CollaboratorEntry>>;

  function renderTask() {
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "request",
        handlers: {
          "epic.listCollaborators": async () => {
            asked += 1;
            return {
              collaborators: [...(await answer())],
              collaboratorsAvailable: true,
            };
          },
        },
      }),
    });
    const client = spine.createRequester(mockLocalHostEntry);
    client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    function wrapper({ children }: { readonly children: ReactNode }) {
      return (
        <QueryClientProvider client={queryClient}>
          <EpicSessionHostClientContext value={client}>
            {children}
          </EpicSessionHostClientContext>
        </QueryClientProvider>
      );
    }
    return renderHook(
      () => ({
        graph: useCommGraphComposition(EPIC_ID, [], null),
        health: useCommGraphFeedHealth(EPIC_ID),
      }),
      { wrapper },
    );
  }

  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    asked = 0;
    answer = () => Promise.resolve([]);
    own = new CloudFeed("own", 3);
    team = new CloudFeed("team", 5);
    __setCommGraphCloudSubscriptionOpenerForTests((request) =>
      (request.hostId === TEAM_COMPUTER.hostId ? team : own).open(request),
    );
  });

  afterEach(() => {
    cleanup();
    publishEnvironmentArmScope(null, "ready", false, false);
    resetHostConnectionRegistryForTest();
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
    queryClient.clear();
  });

  it("says nothing of a team's computer that refuses a person's task, and reads it once the task is attached", () => {
    directory.current = [OWN_COMPUTER, TEAM_COMPUTER];
    team.refuse();

    const { result } = renderTask();

    expect(team.openedBy).toEqual([TEAM_COMPUTER.hostId]);
    expect(result.current.graph.history).toBe("complete");
    expect(result.current.health).toBeNull();
    expect(result.current.graph.snapshot.events).toHaveLength(3);
    expect(asked).toBe(0);

    team.allow();
    act(() => askTeamCommGraphFeedAgain(TEAM_ID, EPIC_ID));

    expect(result.current.graph.snapshot.events).toHaveLength(8);
    expect(result.current.graph.history).toBe("complete");
  });

  it("keeps the rows of a team's feed that is refused after it was read, and says they can't be loaded", () => {
    directory.current = [OWN_COMPUTER, TEAM_COMPUTER];
    const { result } = renderTask();
    expect(result.current.graph.history).toBe("complete");

    act(() => team.refuse());

    expect(result.current.graph.snapshot.events).toHaveLength(8);
    expect(result.current.graph.history).toBe("unavailable");
  });

  it.each([
    { task: "that team's", owner: TEAM_ID, history: "unavailable" },
    { task: "another team's", owner: "team-2", history: "complete" },
  ])(
    "asks whose the task is when a team's computers are all offline, and says $history where it is $task",
    async ({ owner, history }) => {
      directory.current = [OWN_COMPUTER, OFFLINE_TEAM_COMPUTER];
      const owners = Promise.withResolvers<ReadonlyArray<CollaboratorEntry>>();
      answer = () => owners.promise;

      const { result } = renderTask();
      expect(result.current.graph.history).toBe("loading");

      await act(async () => {
        owners.resolve([ownedByTeam(owner)]);
        await owners.promise;
      });

      await waitFor(() => expect(result.current.graph.history).toBe(history));
      expect(asked).toBe(1);
    },
  );

  it.each([
    {
      task: "a team's",
      owners: [ownedByTeam(TEAM_ID)],
      history: "unavailable",
    },
    { task: "no team's", owners: [], history: "complete" },
  ])(
    "says $history where the environment list could not be read and the task is $task, with no computer of a team listed",
    async ({ owners, history }) => {
      directory.current = [OWN_COMPUTER];
      publishEnvironmentArmScope(null, "ready", false, true);
      answer = () => Promise.resolve(owners);

      const { result } = renderTask();

      await waitFor(() => expect(result.current.graph.history).toBe(history));
      expect(asked).toBe(1);
    },
  );

  it("asks nothing where the pool's arm brings the offline team's feed", () => {
    directory.current = [OWN_COMPUTER, OFFLINE_TEAM_COMPUTER];
    const pool = new PoolArmClient();
    publishEnvironmentArmScope(
      {
        poolHostId: "pool-host-id",
        client: pool,
        viewerId: "user-1",
        environmentIds: ["environment-1"],
        environmentIdByTeamId: new Map([[TEAM_ID, "environment-1"]]),
        supported: new Set(["environment.communicationGraph.subscribe"]),
      },
      "ready",
      false,
      false,
    );
    const { result } = renderTask();

    act(() =>
      pool.armSessions[0].emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("team-1", 1)],
          caughtUp: true,
        }),
        null,
      ),
    );

    expect(result.current.graph.history).toBe("complete");
    expect(asked).toBe(0);
  });

  it("says a person's messages can't be loaded when their computers are all offline, though a team's reads", () => {
    directory.current = [OFFLINE_OWN_COMPUTER, TEAM_COMPUTER];

    const { result } = renderTask();

    expect(result.current.graph.snapshot.events).toHaveLength(5);
    expect(result.current.graph.history).toBe("unavailable");
  });

  it("says the messages can't be loaded, not that they are loading, on a sign-in the cloud has not confirmed", () => {
    useAuthStore.getState().setUnverifiedSession(PROFILE, CONTEXT);
    directory.current = [OWN_COMPUTER];

    const { result } = renderTask();

    expect(result.current.graph.history).toBe("unavailable");
  });

  it("misses nothing for a person who has no computer of their own", () => {
    directory.current = [TEAM_COMPUTER];

    const { result } = renderTask();

    expect(result.current.graph.history).toBe("complete");
  });

  it("is complete where an unenrolled local computer reads and the person's other one is offline", () => {
    directory.current = [UNENROLLED_COMPUTER, OFFLINE_OWN_COMPUTER];

    const { result } = renderTask();

    expect(own.openedBy).toEqual([UNENROLLED_COMPUTER.hostId]);
    expect(result.current.graph.history).toBe("complete");
  });
});
