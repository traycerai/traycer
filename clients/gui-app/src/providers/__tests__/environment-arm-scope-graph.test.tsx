/**
 * The mount, the arms it publishes and the graph that reads them: a position
 * held on a team environment's message outlasts every moment at which the app
 * does not know which arms there are.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphComposition } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphPictureRows } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import {
  PoolArmClient,
  armEvent,
  eventsFrame,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import { useEnvironmentArmGraphFeeds } from "@/hooks/environment/use-environment-arms";
import { CloudFeed } from "@/lib/comm-graph/__tests__/cloud-feed-test-support";
import {
  personComputer,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphPlaybackPace } from "@/lib/comm-graph/comm-graph-transport";
import { EnvironmentArmScopeMount } from "@/providers/environment-arm-scope-mount";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

/** What the mount reads of the pool, changed by a case as the app would. */
interface PoolEdge {
  readonly client: PoolArmClient | null;
  readonly support: "supported" | "unknown";
  readonly environments:
    | {
        readonly environments: ReadonlyArray<{
          readonly environmentId: string;
          readonly ownerKind: "organization" | "user";
          readonly ownerId: string;
        }>;
      }
    | undefined;
  /** The last read of the environments brought none. */
  readonly listFailed: boolean;
  /** It is being asked for again. */
  readonly listRetrying: boolean;
}

const edge = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let value: PoolEdge = {
    client: null,
    support: "unknown",
    environments: undefined,
    listFailed: false,
    listRetrying: false,
  };
  return {
    read: () => value,
    write: (next: PoolEdge) => {
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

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
        pool: { hostId: "pool-host" },
      }),
    };
  },
);
vi.mock("@/hooks/host/use-pool-tier", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRoutedStreamClient: () => ({
      client: useSyncExternalStore(edge.subscribe, edge.read).client,
      peerHostId: null,
    }),
  };
});
vi.mock("@/lib/host/stream-runtime-context", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useStreamMethodSupportFor: () =>
      useSyncExternalStore(edge.subscribe, edge.read).support,
  };
});
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useEnvironmentListQuery: () => {
      const { environments, listFailed, listRetrying } = useSyncExternalStore(
        edge.subscribe,
        edge.read,
      );
      const isUnread = environments === undefined;
      return {
        data: environments,
        isFetching: isUnread && (!listFailed || listRetrying),
        isFetched: !isUnread || listFailed,
        isError: listFailed && !listRetrying,
        failureCount: 0,
      };
    },
  };
});
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
const listedHosts = vi.hoisted(() => ({
  current: [] as ReadonlyArray<HostDirectoryEntry>,
}));
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => listedHosts.current,
}));

const EPIC = "epic-arm-scope";
const TEAM = {
  teamId: "team-1",
  slug: "team",
  avatarUrl: null,
};
const TEAM_ENVIRONMENTS = {
  environments: [
    {
      environmentId: "environment-1",
      ownerKind: "organization" as const,
      ownerId: TEAM.teamId,
    },
  ],
};

/** The task's own feed: one message, sent after the team's. */
const CLOUD_ROW: HostCommunicationGraphCloudFeedEvent = {
  ...armEvent("cloud-1", 200),
  originHostId: "origin-a",
};
const TEAM_ROW = armEvent("team-1", 1);
const ON_TEAM_ROW = cursorOn(TEAM_ROW);

function cursorOn(
  row: HostCommunicationGraphCloudFeedEvent,
): CommGraphTimeCursor {
  return {
    timestamp: row.capturedAt,
    hostId: row.originHostId,
    id: row.originSequence,
    eventId: row.eventId,
  };
}

const OWN_COMPUTER = personComputer("origin-a");
const TEAM_COMPUTER = teamComputer("team-computer", TEAM.teamId);
const OWN_ONLY = [OWN_COMPUTER];
const WITH_TEAM_COMPUTER = [OWN_COMPUTER, TEAM_COMPUTER];

const ORDERS = [
  { order: "the mount first", mountFirst: true },
  { order: "the graph first", mountFirst: false },
];

let requests: CommGraphCloudSubscriptionRequest[] = [];
/**
 * Each case signs in a viewer of its own: an arm let go of while the pool was
 * down starts as down for the same viewer again.
 */
let viewer = 0;
/** What the team's computer reads, none of which is `TEAM_ROW`. */
let teamFeed: CloudFeed;

function openApp(mountFirst: boolean) {
  const queryClient = new QueryClient();
  function tree(mounted: boolean) {
    const mount = mounted ? <EnvironmentArmScopeMount key="mount" /> : null;
    const graph = <Graph key="graph" />;
    return (
      <QueryClientProvider client={queryClient}>
        {mountFirst ? [mount, graph] : [graph, mount]}
      </QueryClientProvider>
    );
  }
  const latest: {
    positionId: string | undefined;
    eventIds: ReadonlyArray<string | undefined>;
    pending: boolean | null;
    unread: boolean | null;
    isWhole: boolean | null;
    /** What the pool has last said of the team's arm. */
    answer: string | undefined;
    /** Takes the mount away, or brings one back, while the graph stays. */
    showMount: (mounted: boolean) => void;
  } = {
    positionId: undefined,
    eventIds: [],
    pending: null,
    unread: null,
    isWhole: null,
    answer: undefined,
    showMount: (mounted) => view.rerender(tree(mounted)),
  };
  const publish = (rendered: Partial<typeof latest>) =>
    Object.assign(latest, rendered);
  function Graph() {
    const { isWhole } = useCommGraphComposition(EPIC, ["origin-a"], null);
    const held = useCommGraphHeldFeed(EPIC, ["origin-a"], null);
    const { asOfEvents } = useCommGraphPictureRows(held);
    useCommGraphPlayback(EPIC, held);
    const { arms, pending, unread } = useEnvironmentArmGraphFeeds(EPIC);
    publish({
      positionId:
        held.position === null ? undefined : asOfEvents.at(-1)?.eventId,
      eventIds: held.events.map((event) => event.eventId),
      pending,
      unread,
      isWhole,
      answer: arms.at(0)?.answer,
    });
    return null;
  }
  const view = render(tree(true));
  return latest;
}

async function catchUpCloud(): Promise<void> {
  await waitFor(() => expect(requests).toHaveLength(1));
  const { handlers } = requests[0];
  act(() => {
    handlers.onAvailability("available");
    handlers.onSnapshot([CLOUD_ROW], CLOUD_ROW.ingestVersion, null);
    handlers.onCaughtUp(
      {
        ingestVersion: CLOUD_ROW.ingestVersion,
        eventId: CLOUD_ROW.eventId,
      },
      CLOUD_ROW.ingestVersion,
    );
  });
}

/** The newest stream `client` was asked for hands over its whole history. */
function bringTeamRow(client: PoolArmClient): void {
  bringTeamRows(client, [TEAM_ROW]);
}

function bringTeamRows(
  client: PoolArmClient,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): void {
  const session = client.armSessions[client.armSessions.length - 1];
  act(() => {
    session.emit(
      eventsFrame({
        epicId: EPIC,
        generation: 0,
        events: [...events],
        caughtUp: true,
      }),
      null,
    );
  });
}

function change(next: Partial<PoolEdge>): void {
  act(() => edge.write({ ...edge.read(), ...next }));
}

function cursor(): CommGraphTimeCursor | null {
  return readCommGraphTimelineEpicState(EPIC).cursor;
}

/** One tick of playback at its first speed, on fake timers. */
function passTick(): void {
  act(() => {
    vi.advanceTimersByTime(commGraphPlaybackPace(1).tickMs + 1);
  });
}

/** The app at the team's message, everything in. */
async function holdOnTeamRow(mountFirst: boolean) {
  const client = new PoolArmClient();
  change({
    client,
    support: "supported",
    environments: TEAM_ENVIRONMENTS,
  });
  const app = openApp(mountFirst);
  await catchUpCloud();
  bringTeamRow(client);
  act(() => {
    useCommGraphTimelineStore.getState().setCursor(EPIC, ON_TEAM_ROW);
  });
  expect(app.positionId).toBe(TEAM_ROW.eventId);
  return { app, client };
}

describe("a position held on a team environment's message", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    requests = [];
    viewer += 1;
    listedHosts.current = OWN_ONLY;
    teamFeed = new CloudFeed("teams", 3);
    __setCommGraphCloudSubscriptionOpenerForTests((request) => {
      if (request.hostId === TEAM_COMPUTER.hostId) {
        return teamFeed.open(request);
      }
      requests.push(request);
      return { close: vi.fn() };
    });
    useAuthStore.getState().setSignedIn(
      {
        userId: `user-${String(viewer)}`,
        userName: "U",
        email: "u@example.com",
      },
      { userId: `user-${String(viewer)}`, username: "U" },
      [TEAM],
    );
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    edge.write({
      client: null,
      support: "unknown",
      environments: undefined,
      listFailed: false,
      listRetrying: false,
    });
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
    resetHostConnectionRegistryForTest();
  });

  it.each(ORDERS)(
    "stays while the pool's client is replaced, with $order",
    async ({ mountFirst }) => {
      const { app } = await holdOnTeamRow(mountFirst);
      const next = new PoolArmClient();

      change({ client: null, support: "unknown" });
      expect(cursor()).toEqual(ON_TEAM_ROW);

      change({ client: next });
      expect(cursor()).toEqual(ON_TEAM_ROW);

      change({ support: "supported" });
      expect(next.armSessions).toHaveLength(1);
      expect(cursor()).toEqual(ON_TEAM_ROW);

      bringTeamRow(next);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
    },
  );

  it.each(ORDERS)(
    "keeps its one stream while what the pool serves is unknown, with $order",
    async ({ mountFirst }) => {
      const { app, client } = await holdOnTeamRow(mountFirst);

      change({ support: "unknown" });
      expect(app.eventIds).toContain(TEAM_ROW.eventId);
      expect(cursor()).toEqual(ON_TEAM_ROW);

      change({ support: "supported" });
      expect(app.eventIds).toContain(TEAM_ROW.eventId);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(client.armSessions).toHaveLength(1);
      expect(client.armSessions[0].closed).toBe(false);
    },
  );

  it.each(ORDERS)(
    "does not dial the team's computer before the mount has said which arms there are, with $order",
    async ({ mountFirst }) => {
      listedHosts.current = WITH_TEAM_COMPUTER;
      const client = new PoolArmClient();
      change({
        client,
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });

      openApp(mountFirst);
      await catchUpCloud();
      bringTeamRow(client);

      expect(teamFeed.openedBy).toEqual([]);
    },
  );

  it.each(ORDERS)(
    "stays while the mount goes and comes back, its arms pending in between, with $order",
    async ({ mountFirst }) => {
      listedHosts.current = WITH_TEAM_COMPUTER;
      const { app, client } = await holdOnTeamRow(mountFirst);

      act(() => app.showMount(false));
      expect(app.pending).toBe(true);
      expect(cursor()).toEqual(ON_TEAM_ROW);

      act(() => app.showMount(true));
      expect(app.pending).toBe(false);
      expect(cursor()).toEqual(ON_TEAM_ROW);

      bringTeamRow(client);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
      expect(teamFeed.openedBy).toEqual([]);
    },
  );

  it.each(ORDERS)(
    "stays while the pool is down and its client is then replaced, with $order",
    async ({ mountFirst }) => {
      const { app, client } = await holdOnTeamRow(mountFirst);
      const next = new PoolArmClient();

      act(() => client.armSessions[0].emitStatus("reconnecting"));
      change({ client: null, support: "unknown" });
      change({ client: next, support: "supported" });
      // The new arm is down from the start, and has brought nothing.
      expect(app.answer).toBe("down");
      expect(cursor()).toEqual(ON_TEAM_ROW);

      bringTeamRow(next);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
    },
  );

  it.each(ORDERS)(
    "is given up once the team's computer has brought the whole feed without it, the arm being down, with $order",
    async ({ mountFirst }) => {
      listedHosts.current = WITH_TEAM_COMPUTER;
      teamFeed.withhold();
      const client = new PoolArmClient();
      change({
        client,
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });
      openApp(mountFirst);
      await catchUpCloud();
      act(() => {
        useCommGraphTimelineStore.getState().setCursor(EPIC, ON_TEAM_ROW);
      });

      expect(teamFeed.readers()).toEqual([]);

      act(() => client.armSessions[0].emitStatus("reconnecting"));
      expect(teamFeed.readers()).toEqual([TEAM_COMPUTER.hostId]);
      expect(cursor()).toEqual(ON_TEAM_ROW);

      act(() => teamFeed.deliver());

      await waitFor(() => expect(cursor()).toBeNull());
    },
  );

  // The task's own message is at 200.
  describe.each([
    { own: "between the team's two", heldAt: 1 },
    { own: "older than both of the team's", heldAt: 250 },
  ])("playing, the task's own message $own", ({ heldAt }) => {
    it.each(ORDERS)(
      "waits for the team's messages while the pool's client is replaced, with $order",
      async ({ mountFirst }) => {
        const held = armEvent("team-held", heldAt);
        const later = armEvent("team-later", 300);
        const client = new PoolArmClient();
        change({
          client,
          support: "supported",
          environments: TEAM_ENVIRONMENTS,
        });
        openApp(mountFirst);
        await catchUpCloud();
        bringTeamRows(client, [held, later]);
        // Fake from here on: `waitFor` above needs the real ones.
        vi.useFakeTimers();
        const visited: Array<string | null> = [];
        const unsubscribe = useCommGraphTimelineStore.subscribe(() => {
          const now = cursor()?.eventId ?? null;
          if (visited[visited.length - 1] !== now) visited.push(now);
        });
        act(() => {
          const store = useCommGraphTimelineStore.getState();
          store.setCursor(EPIC, cursorOn(held));
          store.setPlaying(EPIC, true);
        });
        const next = new PoolArmClient();
        change({ client: null, support: "unknown" });
        change({ client: next });

        passTick();
        passTick();

        expect(cursor()).toEqual(cursorOn(held));
        expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(true);

        change({ support: "supported" });
        bringTeamRows(next, [held, later]);
        passTick();
        passTick();
        passTick();
        unsubscribe();

        const own =
          held.capturedAt < CLOUD_ROW.capturedAt ? [CLOUD_ROW.eventId] : [];
        expect(visited).toEqual([held.eventId, ...own, later.eventId, null]);
        expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(false);
      },
    );
  });

  it.each(ORDERS)(
    "stays while the sign-in lapses and returns, with $order",
    async ({ mountFirst }) => {
      const { app, client } = await holdOnTeamRow(mountFirst);

      act(() => useAuthStore.setState({ status: "unverified" }));
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.pending).toBe(true);

      act(() => useAuthStore.setState({ status: "signed-in" }));
      expect(cursor()).toEqual(ON_TEAM_ROW);

      bringTeamRow(client);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
    },
  );

  it.each(ORDERS)(
    "stays while the environment list cannot be read, with $order",
    async ({ mountFirst }) => {
      const { app, client } = await holdOnTeamRow(mountFirst);

      change({ environments: undefined, listFailed: true });
      expect(cursor()).toEqual(ON_TEAM_ROW);

      change({ environments: TEAM_ENVIRONMENTS, listFailed: false });
      bringTeamRow(client);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
    },
  );

  it.each(ORDERS)(
    "keeps a team's computer connected while a list that failed is asked for again, with $order",
    async ({ mountFirst }) => {
      listedHosts.current = WITH_TEAM_COMPUTER;
      change({ client: new PoolArmClient(), support: "supported" });
      openApp(mountFirst);
      await catchUpCloud();
      change({ listFailed: true });
      expect(teamFeed.readers()).toEqual([TEAM_COMPUTER.hostId]);

      change({ listRetrying: true });

      expect(teamFeed.openedBy).toEqual([TEAM_COMPUTER.hostId]);
      expect(teamFeed.readers()).toEqual([TEAM_COMPUTER.hostId]);
    },
  );

  it.each(ORDERS)(
    "is given up once its arm has ended for good, with $order",
    async ({ mountFirst }) => {
      const { client } = await holdOnTeamRow(mountFirst);

      act(() => client.armSessions[0].forbid());

      await waitFor(() => expect(cursor()).toBeNull());
    },
  );

  it.each(ORDERS)(
    "has its arms pending while the environment list loads, with $order",
    ({ mountFirst }) => {
      change({ client: new PoolArmClient(), support: "supported" });

      const app = openApp(mountFirst);
      expect(app.pending).toBe(true);

      change({ environments: { environments: [] } });
      expect(app.pending).toBe(false);
    },
  );

  it.each(ORDERS)(
    "has its arms unread, not pending, once the environment list has failed, with $order",
    ({ mountFirst }) => {
      change({ client: new PoolArmClient(), support: "supported" });
      const app = openApp(mountFirst);

      change({ listFailed: true });

      expect(app.pending).toBe(false);
      expect(app.unread).toBe(true);
    },
  );

  it.each([
    { list: "a personal environment alone", ownerKind: "user" as const },
    { list: "no environment at all", ownerKind: null },
  ])("waits for no arm and no connection with $list", async ({ ownerKind }) => {
    change({
      environments: {
        environments:
          ownerKind === null
            ? []
            : [{ environmentId: "mine", ownerKind, ownerId: "user-1" }],
      },
    });
    const app = openApp(true);
    await catchUpCloud();
    expect(app.pending).toBe(false);

    // Deleted, with the task's own message still before it.
    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, cursorOn(armEvent("deleted-later", 300)));
    });
    expect(app.positionId).toBe(CLOUD_ROW.eventId);

    // Deleted, with nothing held before it.
    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC, cursorOn(armEvent("deleted-first", 50)));
    });
    await waitFor(() => expect(cursor()).toBeNull());
  });

  it("waits for no arm, without a list, for somebody with no team", () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );

    const app = openApp(true);

    expect(app.pending).toBe(false);
  });

  it.each([
    {
      known: "a personal environment alone",
      teams: [TEAM],
      environments: [
        {
          environmentId: "mine",
          ownerKind: "user" as const,
          ownerId: "user-1",
        },
      ],
    },
    { known: "no environment at all", teams: [TEAM], environments: [] },
    {
      known: "no team, and no list read",
      teams: [],
      environments: undefined,
    },
  ])(
    "plays off the end to live, with no connection and $known",
    async ({ teams, environments }) => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-1", userName: "U", email: "u@example.com" },
          { userId: "user-1", username: "U" },
          teams,
        );
      change({
        environments: environments === undefined ? undefined : { environments },
      });
      openApp(true);
      await catchUpCloud();
      // Fake from here on: `waitFor` above needs the real ones.
      vi.useFakeTimers();
      act(() => {
        const store = useCommGraphTimelineStore.getState();
        store.setCursor(EPIC, cursorOn(CLOUD_ROW));
        store.setPlaying(EPIC, true);
      });

      passTick();

      expect(cursor()).toBeNull();
      expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(false);
    },
  );

  it.each([
    { outcome: "delivers", end: bringTeamRow },
    {
      outcome: "is refused",
      end: (client: PoolArmClient) => act(() => client.armSessions[0].forbid()),
    },
  ])("waits for a team's arm until it $outcome", async ({ end }) => {
    const client = new PoolArmClient();
    change({ client, environments: TEAM_ENVIRONMENTS });
    const app = openApp(true);
    await catchUpCloud();
    // The method is not read yet.
    expect(app.isWhole).toBe(false);

    change({ support: "supported" });
    // The arm has delivered nothing.
    expect(app.isWhole).toBe(false);

    end(client);

    await waitFor(() => expect(app.isWhole).toBe(true));
  });
});
