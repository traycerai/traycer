// A task's messages are in the person's feed and in one for each team, and each
// numbers its messages for itself: a resume cursor means nothing outside the
// feed it came from. In a build with a pool the person's feed is relayed by
// their own computers with the pool behind them, and a team's comes from the
// pool's arm alone. These cases run the real hook, registry, manager, relay and
// arms over it. Only the wire is a stand-in, which answers as a host does: rows
// after the cursor it was opened with, and nothing else.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import {
  PoolArmClient,
  armEvent,
  eventsFrame,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import {
  personComputer,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type {
  CommGraphCloudSubscriptionHandle,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const EPIC = "epic-1";
const OWN = personComputer("own-computer");
const TEAM = teamComputer("team-computer", "team-1");

/** The build's pool, and the list of computers as it was last read. */
const app = vi.hoisted(
  (): {
    hasPool: boolean;
    listed: ReadonlyArray<HostDirectoryEntry> | null;
    listFailed: boolean;
  } => ({ hasPool: true, listed: null, listFailed: false }),
);
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => ({
        ...actual.readProcessHostRpcTierPlan(),
        pool: app.hasPool ? { hostId: "traycer-cloud" } : null,
      }),
    };
  },
);
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => app.listed,
}));
vi.mock(
  "@/hooks/host/use-host-discovery-concluded",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-discovery-concluded")
    >()),
    useHostDiscoveryFailed: () => app.listFailed,
  }),
);
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));

function idsOf(
  rows: ReadonlyArray<Pick<CommGraphEvent, "eventId">>,
): ReadonlyArray<string | undefined> {
  return rows.map((row) => row.eventId);
}

/** One feed as Traycer cloud keeps it, and the hosts that relay it now. */
class CloudFeed {
  readonly rows: HostCommunicationGraphCloudFeedEvent[];
  /** By whom it was asked, and for what comes after which version. */
  readonly asked: Array<readonly [string, number]> = [];
  private readonly name: string;
  private readonly open = new Set<CommGraphCloudSubscriptionRequest>();

  constructor(name: string, versions: number) {
    this.name = name;
    this.rows = Array.from({ length: versions }, (_, index) =>
      armEvent(`${name}-${String(index + 1)}`, index + 1),
    );
  }

  relay(
    request: CommGraphCloudSubscriptionRequest,
  ): CommGraphCloudSubscriptionHandle {
    const after = request.readSinceCursor()?.ingestVersion ?? 0;
    this.asked.push([request.hostId, after]);
    this.open.add(request);
    const head = this.rows.length;
    request.handlers.onStatus("live");
    request.handlers.onAvailability("available");
    request.handlers.onSnapshot(this.rows.slice(after), head, null);
    request.handlers.onCaughtUp(
      { ingestVersion: head, eventId: this.rows[head - 1].eventId },
      head,
    );
    return { close: () => void this.open.delete(request) };
  }

  record(sentAt: number): HostCommunicationGraphCloudFeedEvent {
    const version = this.rows.length + 1;
    const row = {
      ...armEvent(`${this.name}-${String(version)}`, version),
      capturedAt: sentAt,
    };
    this.rows.push(row);
    this.bring(row);
    return row;
  }

  bring(row: HostCommunicationGraphCloudFeedEvent): void {
    for (const { handlers } of this.open) handlers.onEvent(row);
  }
}

describe("the graph's feed over the person's feed and a team's", () => {
  let own: CloudFeed;
  let team: CloudFeed;
  let pool: PoolArmClient;

  function renderGraph(tabHostId: string) {
    const hook = renderHook(() => useCommGraphHeldFeed(EPIC, [], tabHostId));
    return {
      latest: () => hook.result.current,
      shown: () => [...idsOf(hook.result.current.events)].sort(),
      list: (computers: ReadonlyArray<HostDirectoryEntry> | null) => {
        app.listed = computers;
        hook.rerender();
      },
    };
  }

  /** The pool's arm brings `events` of the team's feed. */
  function armBrings(
    events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  ): void {
    act(() =>
      pool.armSessions[0].emit(
        eventsFrame({ epicId: EPIC, generation: 0, events, caughtUp: true }),
        null,
      ),
    );
  }

  const all = (
    ...feeds: ReadonlyArray<ReadonlyArray<HostCommunicationGraphCloudFeedEvent>>
  ) => feeds.flatMap(idsOf).sort();

  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    Object.assign(app, {
      hasPool: true,
      listed: [OWN, TEAM],
      listFailed: false,
    });
    own = new CloudFeed("own", 500);
    team = new CloudFeed("team", 40);
    pool = new PoolArmClient();
    __setCommGraphCloudSubscriptionOpenerForTests((request) =>
      (request.hostId === TEAM.hostId ? team : own).relay(request),
    );
    publishEnvironmentArmScope(
      {
        poolHostId: POOL_HOST_ID,
        client: pool,
        viewerId: "user-1",
        environmentIds: ["environment-1"],
        environmentIdByTeamId: new Map([["team-1", "environment-1"]]),
        supported: new Set(["environment.communicationGraph.subscribe"]),
      },
      "ready",
      false,
    );
  });

  afterEach(() => {
    cleanup();
    publishEnvironmentArmScope(null, "ready", false);
    resetHostConnectionRegistryForTest();
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it.each([
    { gone: "the person's computer", tab: OWN, left: [offline(OWN), TEAM] },
    { gone: "the person's computer", tab: TEAM, left: [offline(OWN), TEAM] },
    { gone: "the team's computer", tab: OWN, left: [OWN, offline(TEAM)] },
    { gone: "the team's computer", tab: TEAM, left: [OWN, offline(TEAM)] },
  ])(
    "holds both whole, and what is sent then, once $gone is offline, on $tab.hostId",
    async ({ tab, left }) => {
      const graph = renderGraph(tab.hostId);
      armBrings(team.rows);
      await waitFor(() =>
        expect(graph.latest().wholeSnapshot?.isComplete).toBe(true),
      );

      graph.list(left);
      act(() => {
        own.record(6_000);
        team.record(6_100);
      });
      armBrings(team.rows.slice(40));

      expect(graph.shown()).toEqual(all(own.rows, team.rows));
      expect(graph.shown()).toHaveLength(501 + 41);
      expect(graph.latest().wholeSnapshot?.isComplete).toBe(true);
    },
  );

  it("does not ask a team's computer, the task's own host and first in the list", async () => {
    app.listed = [TEAM, OWN];

    const graph = renderGraph(TEAM.hostId);

    await waitFor(() => expect(own.asked).toEqual([[OWN.hostId, 0]]));
    graph.list([TEAM, offline(OWN)]);
    expect(own.asked).toEqual([
      [OWN.hostId, 0],
      [POOL_HOST_ID, 500],
    ]);
    expect(team.asked).toEqual([]);
  });

  it("asks nobody until the list is in, and the pool alone once it has failed", async () => {
    app.listed = null;
    const graph = renderGraph(OWN.hostId);
    expect(own.asked).toEqual([]);

    app.listFailed = true;
    graph.list(null);

    await waitFor(() => expect(own.asked).toEqual([[POOL_HOST_ID, 0]]));
    expect(graph.shown()).toEqual(all(own.rows));
  });

  it("reads the person's again once the computer it came through is a team's", async () => {
    const graph = renderGraph(OWN.hostId);
    await waitFor(() => expect(graph.shown()).toEqual(all(own.rows)));
    // The computer has changed hands, and the list does not say so yet.
    act(() => own.bring(armEvent("team-900", 900)));
    act(() => void own.record(6_000));
    expect(graph.shown()).not.toContain("own-501");

    graph.list([teamComputer(OWN.hostId, "team-1"), TEAM]);

    expect(own.asked).toEqual([
      [OWN.hostId, 0],
      [POOL_HOST_ID, 0],
    ]);
    expect(graph.shown()).toEqual(all(own.rows));
  });

  it("asks a team's computer in a build without a pool, and no pool", async () => {
    app.hasPool = false;
    const graph = renderGraph(TEAM.hostId);
    await waitFor(() => expect(team.asked).toEqual([[TEAM.hostId, 0]]));

    graph.list([]);

    expect(own.asked).toEqual([]);
  });

  it("pulses for the message that came last, whichever feed brought it", async () => {
    const graph = renderGraph(OWN.hostId);
    await waitFor(() => expect(graph.shown()).toEqual(all(own.rows)));
    armBrings(team.rows);
    expect(graph.latest().lastArrival).toBeNull();

    act(() => void own.record(9_000));
    expect(graph.latest().lastArrival?.eventId).toBe("own-501");

    // Sent before the one above.
    armBrings([armEvent("team-41", 41)]);
    expect(graph.latest().lastArrival?.eventId).toBe("team-41");

    act(() => void own.record(9_500));
    expect(graph.latest().lastArrival?.eventId).toBe("own-502");

    // Refused, the team's feed takes its message with it: nothing came since.
    armBrings([armEvent("team-42", 42)]);
    act(() => pool.armSessions[0].forbid());
    expect(graph.latest().lastArrival).toBeNull();
  });
});

function offline(computer: HostDirectoryEntry): HostDirectoryEntry {
  return { ...computer, transportDialability: "not-dialable" };
}
