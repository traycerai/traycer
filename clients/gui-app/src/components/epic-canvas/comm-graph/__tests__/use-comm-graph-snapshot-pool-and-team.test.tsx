// A build with a pool, where a team's feed comes from the pool's arm of its
// environment or from the team's computers: which of the two is read as the
// pool's answer moves, through the real composition hook, arms, registry,
// managers and relays. Only the wires are stand-ins.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { computer } from "@/components/epic-canvas/comm-graph/__tests__/comm-graph-computers-test-support";
import { useCommGraphComposition } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import {
  ArmSession,
  armEvent,
  eventsFrame,
  PoolArmClient,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { CloudFeed } from "@/lib/comm-graph/__tests__/cloud-feed-test-support";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import type { CommGraphSnapshot } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphDirectory } from "@/lib/comm-graph/comm-graph-feed";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

settleProcessHostRpcTierPlan(poolEntry);

const EPIC_ID = "epic-1";
const ENVIRONMENT_ID = "environment-1";
const TEAM_ID = "team-1";
const TEAM_COMPUTER = computer("team-computer", {
  kind: "team",
  id: TEAM_ID,
  name: "Acme",
});

const directory = vi.hoisted(() => ({
  current: [] as CommGraphDirectory,
  /** The list of computers could not be read. */
  failed: false,
}));
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => directory.current,
}));
vi.mock(
  "@/hooks/host/use-host-discovery-concluded",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-discovery-concluded")
    >()),
    useHostDiscoveryFailed: () => directory.failed,
  }),
);
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));

/** The messages of the feed called `name` that the graph shows, in its order. */
function shownOf(snapshot: CommGraphSnapshot, name: string): string[] {
  return snapshot.events.flatMap((event) =>
    event.messageText?.startsWith(`${name}-`) ||
    event.messageText?.startsWith(`${name} `)
      ? [event.messageText]
      : [],
  );
}

describe("useCommGraphComposition on a team's feed in a build with a pool", () => {
  let own: CloudFeed;
  let team: CloudFeed;
  let pool: PoolArmClient;
  let queryClient: QueryClient;
  /**
   * Each case signs in a viewer of its own: an arm let go of while the pool was
   * down starts as down for the same viewer again.
   */
  let viewer = 0;
  let viewerId: string;
  let ownComputer: HostDirectoryEntry;

  function wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  }

  function renderGraph() {
    return renderHook(
      () => useCommGraphComposition(EPIC_ID, [], ownComputer.hostId),
      { wrapper },
    );
  }

  /** The pool has said which environments have a graph arm. */
  function publishScope(teams: ReadonlyMap<string, string>): void {
    publishEnvironmentArmScope(
      {
        poolHostId: poolEntry.hostId,
        client: pool,
        viewerId,
        environmentIds: Array.from(teams.values()),
        environmentIdByTeamId: teams,
        supported: new Set(["environment.communicationGraph.subscribe"]),
      },
      "ready",
      false,
      false,
    );
  }

  function publishTeamArm(): void {
    publishScope(new Map([[TEAM_ID, ENVIRONMENT_ID]]));
  }

  function theArm(): ArmSession {
    expect(pool.armSessions).toHaveLength(1);
    return pool.armSessions[0];
  }

  /** A page of the arm's history: the first `count` of the team's messages. */
  function armPage(count: number, caughtUp: boolean): void {
    theArm().emit(
      eventsFrame({
        epicId: EPIC_ID,
        generation: 0,
        events: Array.from({ length: count }, (_, index) =>
          armEvent(`team-${String(index + 1)}`, index + 1),
        ),
        caughtUp,
      }),
      null,
    );
  }

  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    viewer += 1;
    viewerId = `viewer-${String(viewer)}`;
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: viewerId, userName: "U", email: "u@example.com" },
        { userId: viewerId, username: "U" },
        [],
      );
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    queryClient = new QueryClient();
    ownComputer = computer("own-computer", { kind: "user", id: viewerId });
    directory.current = [ownComputer, TEAM_COMPUTER];
    directory.failed = false;
    own = new CloudFeed("own", 3);
    team = new CloudFeed("team", 5);
    pool = new PoolArmClient();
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

  it("does not ask a team's computer while the environments are not known", () => {
    publishEnvironmentArmScope(null, "ready", true, false);

    const { result } = renderGraph();

    expect(team.openedBy).toEqual([]);
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
    expect(result.current.history).toBe("loading");
  });

  it("does not ask a team's computer while the arm has said nothing", () => {
    publishTeamArm();

    const { result } = renderGraph();

    expect(pool.armSessions).toHaveLength(1);
    expect(team.openedBy).toEqual([]);
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
    expect(result.current.history).toBe("loading");
  });

  it.each([
    {
      way: "cannot be reached",
      lose: (arm: ArmSession) => arm.emitStatus("reconnecting"),
    },
    {
      way: "closes for something other than a refusal",
      lose: (arm: ArmSession) => arm.emitStatus("closed"),
    },
  ])("asks a team's computer once the arm $way", ({ lose }) => {
    publishTeamArm();
    const { result } = renderGraph();

    act(() => lose(theArm()));

    expect(team.openedBy).toEqual([TEAM_COMPUTER.hostId]);
    expect(shownOf(result.current.snapshot, "team")).toEqual(team.messages(1));
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
  });

  it("asks a team's computer when the pool serves no arm for its team", () => {
    publishScope(new Map());

    const { result } = renderGraph();

    expect(team.openedBy).toEqual([TEAM_COMPUTER.hostId]);
    expect(shownOf(result.current.snapshot, "team")).toEqual(team.messages(1));
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
  });

  it("reads the person's messages through the pool once the list of computers has failed, and a team's computer once the list is in", () => {
    publishScope(new Map());
    directory.current = null;
    const { result, rerender } = renderGraph();
    expect(own.openedBy).toEqual([]);
    expect(result.current.history).toBe("loading");

    directory.failed = true;
    rerender();

    expect(own.openedBy).toEqual([poolEntry.hostId]);
    expect(team.openedBy).toEqual([]);
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
    expect(result.current.history).toBe("complete");

    directory.current = [ownComputer, TEAM_COMPUTER];
    directory.failed = false;
    rerender();

    expect(own.readers()).toEqual([poolEntry.hostId]);
    expect(team.openedBy).toEqual([TEAM_COMPUTER.hostId]);
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
    expect(shownOf(result.current.snapshot, "team")).toEqual(team.messages(1));
  });

  it("stops asking a team's computer, and hides what it brought, once the pool refuses the viewer", () => {
    const { result } = renderGraph();
    expect(shownOf(result.current.snapshot, "team")).toEqual(team.messages(1));
    act(() => publishTeamArm());
    expect(shownOf(result.current.snapshot, "team")).toEqual(team.messages(1));

    act(() => theArm().forbid());

    expect(team.readers()).toEqual([]);
    expect(shownOf(result.current.snapshot, "team")).toEqual([]);
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));
    expect(result.current.history).toBe("complete");
  });

  it("keeps the team computer's rows until the arm's history is in, and goes back to the computer when the pool is lost", () => {
    const { result } = renderGraph();
    const fromComputer = team.messages(1);
    expect(shownOf(result.current.snapshot, "team")).toEqual(fromComputer);

    act(() => publishTeamArm());
    act(() => armPage(1, false));
    expect(shownOf(result.current.snapshot, "team")).toEqual(fromComputer);

    act(() => armPage(2, true));
    // The arm's cloud filtered the rest away from this viewer.
    expect(shownOf(result.current.snapshot, "team")).toEqual([
      "team-1",
      "team-2",
    ]);
    expect(team.readers()).toEqual([]);
    expect(shownOf(result.current.snapshot, "own")).toEqual(own.messages(1));

    act(() => theArm().emitStatus("reconnecting"));
    act(() => team.record());

    expect(team.readers()).toEqual([TEAM_COMPUTER.hostId]);
    expect(shownOf(result.current.snapshot, "team")).toContain("team 6");
  });
});
