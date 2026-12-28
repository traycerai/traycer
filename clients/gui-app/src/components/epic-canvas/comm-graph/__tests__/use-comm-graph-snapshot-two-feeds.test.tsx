// A task's messages are in the person's feed and in one for each team, and each
// numbers its messages for itself: a resume cursor means nothing outside the
// feed it came from. In a build with a pool the person's feed is relayed by
// their own computers with the pool behind them, and a team's comes from the
// pool's arm alone. These cases run the real hook, registry, manager, relay and
// arms over it. Only the wire is a stand-in, which answers as a host does: rows
// after the cursor it was opened with, and nothing else.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphKnownAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { useCommGraphPictureRows } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import { useCommGraphTransport } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import {
  PoolArmClient,
  armEvent,
  eventsFrame,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  publishEnvironmentArmScope,
  useEnvironmentArmGraphEvents,
  type EnvironmentArmScope,
} from "@/hooks/environment/use-environment-arms";
import {
  personComputer,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import {
  __resetCommGraphCloudRegistryForTests,
  getCommGraphCloudSubscriptionManager,
  useCommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import {
  normalizeCloudEvent,
  type CommGraphCloudSubscriptionHandle,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  __setCommGraphCloudPageReaderForTests,
  __setCommGraphCloudSubscriptionOpenerForTests,
} from "@/lib/comm-graph/comm-graph-opener-override";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";
import {
  compareStretchPlaces,
  placeOfStretchRow,
  type StretchRead,
} from "@/lib/comm-graph/held-stretch";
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
  readonly paged: Array<string> = [];
  visits = 0;
  private readonly name: string;
  private readonly open = new Set<CommGraphCloudSubscriptionRequest>();

  constructor(name: string, versions: number) {
    this.name = name;
    this.rows = Array.from({ length: versions }, (_, index) =>
      armEvent(`a-${name}-${String(index + 1)}`, index + 1),
    );
  }

  read(hostId: string, request: StretchRead): StretchPageAnswer {
    this.paged.push(hostId);
    const { cursor, direction, includeCursor, maxRows } = request;
    const visit = () => {
      this.visits += 1;
    };
    const rows = this.rows
      .map((event) => ({
        ...normalizeCloudEvent(event),
        eventId: event.eventId,
        ingestVersion: event.ingestVersion,
        environmentId: null,
        peerEnd: null,
        get senderAgentId() {
          visit();
          return event.senderAgentId;
        },
      }))
      .sort((a, b) =>
        compareStretchPlaces(placeOfStretchRow(a), placeOfStretchRow(b)),
      );
    const eligible =
      cursor === null
        ? rows
        : rows.filter((row) => {
            const order = compareStretchPlaces(placeOfStretchRow(row), cursor);
            if (order === 0) return includeCursor;
            return direction === "before" ? order < 0 : order > 0;
          });
    const page =
      direction === "before"
        ? eligible.slice(-maxRows)
        : eligible.slice(0, maxRows);
    const outer = direction === "before" ? page.at(0) : page.at(-1);
    const next =
      eligible.length > page.length && outer !== undefined
        ? placeOfStretchRow(outer)
        : null;
    const ingestVersion = this.rows.at(-1)?.ingestVersion ?? 0;
    return {
      page: {
        taskId: EPIC,
        rows: page,
        next,
        readAt: ingestVersion,
        chats: [],
      },
      resumeCursor: {
        ingestVersion,
        eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
      },
    };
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
      ...armEvent(`a-${this.name}-${String(version)}`, version),
      capturedAt: sentAt,
    };
    this.rows.push(row);
    this.bring(row);
    return row;
  }

  bring(row: HostCommunicationGraphCloudFeedEvent): void {
    for (const { handlers } of this.open) handlers.onEvent(row);
  }

  deleteBelow(version: number): void {
    for (const { handlers } of this.open)
      handlers.onSnapshot([], this.rows.length, version);
  }
}

describe("the graph's feed over the person's feed and a team's", () => {
  let own: CloudFeed;
  let team: CloudFeed;
  let pool: PoolArmClient;
  let client: QueryClient;
  const listed = { chats: [], hostIds: [] };
  let waitForOldest: Promise<void> | null;

  function renderGraph(tabHostId: string) {
    const hook = renderHook(
      () => {
        const held = useCommGraphHeldFeed(EPIC, listed.hostIds, tabHostId);
        const picture = useCommGraphPictureRows(held);
        const agents = useCommGraphKnownAgents(listed, held, {
          placedEvents: picture.placedEvents,
          readsModels: false,
        });
        const transport = useCommGraphTransport(EPIC, held);
        const manager = getCommGraphCloudSubscriptionManager(
          useCommGraphCloudTask(EPIC),
        );
        return { held, picture, agents, transport, manager };
      },
      {
        wrapper: ({ children }: PropsWithChildren) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    return {
      latest: () => hook.result.current.held,
      manager: () => hook.result.current.manager,
      drawn: () => hook.result.current.picture,
      known: () => hook.result.current.agents,
      cursorMs: () => hook.result.current.transport.cursorMs,
      shown: () => [...idsOf(hook.result.current.held.events)].sort(),
      unmount: hook.unmount,
      list: (computers: ReadonlyArray<HostDirectoryEntry> | null) => {
        app.listed = computers;
        hook.rerender();
      },
    };
  }

  /** The pool's arm brings `events` of the team's feed. */
  function armBrings(
    events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    caughtUp: boolean,
  ): void {
    act(() =>
      pool.armSessions[0].emit(
        eventsFrame({ epicId: EPIC, generation: 0, events, caughtUp }),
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
        [{ teamId: "team-1", slug: "team", avatarUrl: null }],
      );
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    Object.assign(app, {
      hasPool: true,
      listed: [OWN, TEAM],
      listFailed: false,
    });
    client = new QueryClient();
    own = new CloudFeed("own", 500);
    waitForOldest = null;
    team = new CloudFeed("team", 40);
    pool = new PoolArmClient();
    const onHost = (hostId: string) => (hostId === TEAM.hostId ? team : own);
    __setCommGraphCloudSubscriptionOpenerForTests((request) =>
      onHost(request.hostId).relay(request),
    );
    __setCommGraphCloudPageReaderForTests(async (hostId, read) => {
      if (
        read.direction === "after" &&
        read.cursor === null &&
        waitForOldest !== null
      ) {
        await waitForOldest;
      }
      return onHost(hostId).read(hostId, read);
    });
    publishEnvironmentArmScope(
      armScope(new Map([["team-1", "environment-1"]])),
      "ready",
      false,
    );
  });

  function armScope(
    environmentIdByTeamId: ReadonlyMap<string, string>,
  ): EnvironmentArmScope {
    return {
      poolHostId: POOL_HOST_ID,
      client: pool,
      viewerId: "user-1",
      environmentIds: [...environmentIdByTeamId.values()],
      environmentIdByTeamId,
      supported: new Set(["environment.communicationGraph.subscribe"]),
    };
  }

  afterEach(() => {
    cleanup();
    client.clear();
    publishEnvironmentArmScope(null, "ready", false);
    resetHostConnectionRegistryForTest();
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __setCommGraphCloudPageReaderForTests(null);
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
    "holds both histories and what is sent then, once $gone is offline, on $tab.hostId",
    async ({ tab, left }) => {
      const graph = renderGraph(tab.hostId);
      armBrings(team.rows, true);
      await waitFor(() => expect(graph.latest().state).toBe("ready"));

      graph.list(left);
      act(() => {
        own.record(6_000);
        team.record(6_100);
      });
      armBrings(team.rows.slice(40), true);

      expect(graph.shown()).toEqual(all(own.rows, team.rows));
      expect(graph.shown()).toHaveLength(501 + 41);
      expect(graph.latest().state).toBe("ready");
    },
  );

  it("tells a pair's panel which feeds are drawn, and that only the person's has deletions", async () => {
    const graph = renderGraph(OWN.hostId);
    armBrings(team.rows, true);
    await waitFor(() => expect(graph.latest().state).toBe("ready"));
    const pairSource = () => {
      const source = graph.latest().pairSource;
      if (source === null) throw new Error("expected a drawn graph");
      return source;
    };
    const { feeds, isDeleted, own: drawn } = pairSource();
    expect(drawn.rows.filter(isDeleted)).toEqual([]);

    act(() => own.deleteBelow(20));

    // The team's first messages have the same versions.
    expect(idsOf(drawn.rows.filter(pairSource().isDeleted))).toEqual(
      idsOf(own.rows.slice(0, 19)),
    );
    expect(pairSource().feeds).toBe(feeds);

    act(() => publishEnvironmentArmScope(null, "ready", false));
    expect(pairSource().feeds).not.toBe(feeds);
  });

  it("keeps the selection when a team that was added brings its first messages, and a panel's feeds until they are drawn", async () => {
    publishEnvironmentArmScope(armScope(new Map()), "ready", false);
    const graph = renderGraph(OWN.hostId);
    await waitFor(() => expect(graph.shown()).toEqual(all(own.rows)));
    const { pairSource, selectionScope } = graph.latest();

    act(() =>
      publishEnvironmentArmScope(
        armScope(new Map([["team-1", "environment-1"]])),
        "ready",
        false,
      ),
    );
    armBrings(team.rows.slice(0, 20), false);
    expect(graph.manager().drawnArms).toEqual([]);
    expect(graph.latest().pairSource?.feeds).toBe(pairSource?.feeds);
    armBrings(team.rows.slice(20), true);
    await waitFor(() =>
      expect(graph.shown()).toEqual(all(own.rows, team.rows)),
    );

    expect(graph.latest().selectionScope).toBe(selectionScope);
    expect(graph.latest().pairSource?.feeds).not.toBe(pairSource?.feeds);
    expect(graph.latest().pairSource?.feeds).toEqual([null, "environment-1"]);
    const newest = team.rows[team.rows.length - 1];
    expect(graph.manager().drawnArms).toMatchObject([
      {
        environmentId: "environment-1",
        appliedThrough: {
          ingestVersion: newest.ingestVersion,
          eventId: newest.eventId,
        },
      },
    ]);
  });

  it("does not ask a team's computer, the task's own host and first in the list", async () => {
    app.listed = [TEAM, OWN];

    const graph = renderGraph(TEAM.hostId);

    await waitFor(() => expect(own.asked).toEqual([[OWN.hostId, 500]]));
    graph.list([TEAM, offline(OWN)]);
    expect(own.asked).toEqual([
      [OWN.hostId, 500],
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

    await waitFor(() => expect(own.asked).toEqual([[POOL_HOST_ID, 500]]));
    armBrings([], true);
    await waitFor(() => expect(graph.shown()).toEqual(all(own.rows)));
  });

  it("reads the person's again once the computer it came through is a team's", async () => {
    const graph = renderGraph(OWN.hostId);
    armBrings([], true);
    await waitFor(() => expect(graph.shown()).toEqual(all(own.rows)));
    // The computer has changed hands, and the list does not say so yet.
    act(() => own.bring(armEvent("team-900", 900)));
    act(() => void own.record(6_000));
    expect(graph.shown()).not.toContain("a-own-501");

    graph.list([teamComputer(OWN.hostId, "team-1"), TEAM]);

    await waitFor(() =>
      expect(own.asked).toEqual([
        [OWN.hostId, 500],
        [POOL_HOST_ID, 501],
      ]),
    );
    await waitFor(() => expect(graph.shown()).toEqual(all(own.rows)));
    expect([...new Set(own.paged)]).toEqual([OWN.hostId, POOL_HOST_ID]);
  });

  it("asks a team's computer in a build without a pool, and no pool", async () => {
    app.hasPool = false;
    const graph = renderGraph(TEAM.hostId);
    await waitFor(() => expect(team.asked).toEqual([[TEAM.hostId, 40]]));

    graph.list([]);

    expect(own.asked).toEqual([]);
  });

  it("opens a second tile on the same picture while Home is loading", async () => {
    own = new CloudFeed("own", 4_000);
    const first = renderGraph(OWN.hostId);
    armBrings(team.rows, true);
    await waitFor(() => expect(first.latest().state).toBe("ready"));
    const live = first.latest().events;
    const oldest = Promise.withResolvers<void>();
    waitForOldest = oldest.promise;

    act(() =>
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, COMM_GRAPH_FIRST_POSITION),
    );
    expect(first.latest().state).toBe("loading");
    expect(first.cursorMs()).toBeNull();

    const second = renderGraph(TEAM.hostId);
    expect(second.latest().events).toBe(live);
    expect(second.latest().opened).toBe(true);
    expect(second.cursorMs()).toBeNull();
    first.unmount();

    oldest.resolve();
    await waitFor(() => expect(second.latest().state).toBe("ready"));
    expect(second.latest().events[0].eventId).toBe("a-own-1");
    expect(second.cursorMs()).toBe(10);
  });

  it("delivers no work to the picture and agents for a discarded arrival", async () => {
    own = new CloudFeed("own", 4_000);
    const graph = renderGraph(OWN.hostId);
    armBrings(team.rows, true);
    await waitFor(() => expect(graph.latest().state).toBe("ready"));
    const previous = graph.latest();
    const drawn = graph.drawn().drawnEvents;
    const known = graph.known();
    own.visits = 0;

    act(() => {
      own.record(0);
    });

    expect(graph.latest()).toBe(previous);
    expect(graph.drawn().drawnEvents).toBe(drawn);
    expect(graph.known()).toBe(known);
    expect(own.visits).toBe(0);
  });

  it("expires the shared arrival before a later tile can replay it", async () => {
    const first = renderGraph(OWN.hostId);
    armBrings(team.rows, true);
    await waitFor(() => expect(first.latest().state).toBe("ready"));
    vi.useFakeTimers();
    try {
      act(() => {
        own.record(9_000);
      });
      const arrived = first.latest().lastArrival;
      expect(arrived?.eventId).toBe("a-own-501");
      expect(
        first.latest().events.some((row) => row.eventId === arrived?.eventId),
      ).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1_400);
      });
      expect(first.latest().lastArrival).toBeNull();
      const reopened = renderGraph(OWN.hostId);
      expect(reopened.latest().events.at(-1)?.eventId).toBe("a-own-501");
      expect(reopened.latest().lastArrival).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets go of the team rows only when the last graph leaves", async () => {
    const one = renderGraph(OWN.hostId);
    const two = renderGraph(TEAM.hostId);
    const arms = renderHook(() => useEnvironmentArmGraphEvents(EPIC));
    armBrings(team.rows, true);
    await waitFor(() => expect(two.shown()).toEqual(all(own.rows, team.rows)));
    const manager = one.manager();

    one.unmount();
    expect(two.shown()).toEqual(all(own.rows, team.rows));

    two.unmount();
    expect(idsOf(manager.getComposedGraph().picture?.range.rows ?? [])).toEqual(
      idsOf(own.rows),
    );
    expect(
      arms.result.current.histories.map((arm) => idsOf(arm.events)),
    ).toEqual([idsOf(team.rows)]);

    act(() => pool.armSessions[0].forbid());
    expect(arms.result.current.histories).toEqual([]);
    arms.unmount();

    const reopened = renderGraph(OWN.hostId);
    expect(reopened.manager()).toBe(manager);
    expect(reopened.shown()).toEqual(all(own.rows));
    expect(reopened.latest().state).toBe("loading");
  });

  it("pulses for the message that came last, whichever feed brought it", async () => {
    const graph = renderGraph(OWN.hostId);
    armBrings(team.rows, true);
    await waitFor(() =>
      expect(graph.shown()).toEqual(all(own.rows, team.rows)),
    );
    expect(graph.latest().lastArrival).toBeNull();

    act(() => void own.record(9_000));
    expect(graph.latest().lastArrival?.eventId).toBe("a-own-501");

    // Sent before the one above.
    armBrings([armEvent("a-team-41", 41)], true);
    expect(graph.latest().lastArrival?.eventId).toBe("a-team-41");

    act(() => void own.record(9_500));
    expect(graph.latest().lastArrival?.eventId).toBe("a-own-502");

    // Refused, the team's feed takes its message with it: nothing came since.
    armBrings([armEvent("a-team-42", 42)], true);
    act(() => pool.armSessions[0].forbid());
    expect(graph.latest().lastArrival).toBeNull();
  });
});

function offline(computer: HostDirectoryEntry): HostDirectoryEntry {
  return { ...computer, transportDialability: "not-dialable" };
}
