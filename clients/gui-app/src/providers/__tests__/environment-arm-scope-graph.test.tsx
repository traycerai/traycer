/**
 * The mount, the arms it publishes and the graph that reads them: a position
 * held on a team environment's message outlasts every moment at which the app
 * does not know which arms there are.
 */
import {
  GraphTestCalls,
  waitForGraphSignal,
} from "@/lib/comm-graph/__tests__/graph-test-signals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import {
  cloudPagePorts,
  setPagedGraphOpenerForTests,
} from "@/lib/comm-graph/__tests__/cloud-page-ports";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import {
  takeCommGraphSteps,
  useCommGraphPlayback,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { CommGraphNotice } from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphPictureRows } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import {
  PoolArmClient,
  armEvent,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  reopenEnvironmentArms,
  useEnvironmentGraphFeeds,
} from "@/hooks/environment/use-environment-arms";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import {
  normalizeCloudEvent,
  type CommGraphCloudPageReader,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphCloudPageReaderForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphPlaybackPace } from "@/lib/comm-graph/comm-graph-transport";
import { EnvironmentArmScopeMount } from "@/providers/environment-arm-scope-mount";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

import { pairCursor } from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import {
  graphPageFrom,
  teamPageFrame,
  testGraphPool,
  TEAM_PAGE_HEAD_ID,
} from "@/hooks/environment/__tests__/graph-pool-pages";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

const binding = vi.hoisted(() => ({
  current: null as Pick<
    HostRuntimeBinding<HostRpcRegistry>,
    "hostClient"
  > | null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => binding.current,
}));

/** What the mount reads of the pool, changed by a case as the app would. */
interface PoolEdge {
  readonly client: PoolArmClient | null;
  readonly support: "supported" | "unsupported" | "unknown";
  readonly environments:
    | {
        readonly environments: ReadonlyArray<{
          readonly environmentId: string;
          readonly ownerKind: "organization" | "user";
          readonly ownerId: string;
        }>;
      }
    | undefined;
  /** The last read of the environments brought none, and no other has begun. */
  readonly listFailed: boolean;
}

const edge = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let value: PoolEdge = {
    client: null,
    support: "unknown",
    environments: undefined,
    listFailed: false,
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
      const { environments, listFailed } = useSyncExternalStore(
        edge.subscribe,
        edge.read,
      );
      return {
        data: environments,
        isError: listFailed,
        isFetching: environments === undefined && !listFailed,
      };
    },
  };
});
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
vi.mock("@/hooks/host/use-listed-hosts", async () => {
  const { personComputer } =
    await import("@/lib/comm-graph/__tests__/listed-computers");
  const listed = [personComputer("origin-a")];
  return { useListedHosts: () => listed };
});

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
const TEAM_ROW = teamEvent(1);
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

const ORDERS = [
  { order: "the mount first", mountFirst: true },
  { order: "the graph first", mountFirst: false },
];

let cloudCalls: GraphTestCalls<CommGraphCloudSubscriptionRequest>;

async function whenCloudOpened(count: number, step: string): Promise<void> {
  await cloudCalls.whenCount(count, step);
  expect(cloudCalls.calls).toHaveLength(count);
}

function openApp(mountFirst: boolean) {
  const latest: {
    positionId: string | undefined;
    step: () => void;
    pending: boolean | null;
    isWhole: boolean | null;
    isComplete: boolean | null;
    history: CommGraphHeldState | null;
    older: "end" | "more";
    eventIds: ReadonlyArray<string | undefined>;
  } = {
    positionId: undefined,
    step: () => undefined,
    pending: null,
    isWhole: null,
    isComplete: null,
    history: null,
    older: "end",
    eventIds: [],
  };
  const publish = (rendered: typeof latest) => Object.assign(latest, rendered);
  function Graph() {
    const held = useCommGraphHeldFeed(EPIC, ["origin-a"], null);
    const { asOfEvents } = useCommGraphPictureRows(held);
    useCommGraphPlayback(EPIC, held);
    const { pending: graphPending } = useEnvironmentGraphFeeds();
    const pending = graphPending !== false;
    const failed = graphPending === "failed";
    publish({
      step: () => takeCommGraphSteps(EPIC, held, 1),
      positionId:
        held.position === null ? undefined : asOfEvents.at(-1)?.eventId,
      eventIds: held.events.map((event) => event.eventId),
      older: held.older,
      pending,
      isWhole:
        held.opened &&
        held.older === "end" &&
        held.newer === "end" &&
        (!pending || failed),
      isComplete: held.state === "ready",
      history:
        held.state === "ready" && held.isMissingArms === true
          ? "unavailable"
          : held.state,
    });
    return <CommGraphNotice epicId={EPIC} held={held} />;
  }
  const mount = <EnvironmentArmScopeMount key="mount" />;
  const graph = <Graph key="graph" />;
  const view = render(<>{mountFirst ? [mount, graph] : [graph, mount]}</>);
  return Object.assign(latest, { close: view.unmount });
}

async function catchUpCloud(): Promise<void> {
  await whenCloudOpened(1, "the personal feed to open");
  catchUp(cloudCalls.calls[0], [CLOUD_ROW]);
}

function catchUp(
  request: CommGraphCloudSubscriptionRequest,
  rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): void {
  const { handlers } = request;
  const last = rows.at(-1);
  if (last === undefined) throw new Error("Expected a nonempty feed");
  act(() => {
    handlers.onAvailability("available");
    handlers.onSnapshot(rows, last.ingestVersion, null);
    handlers.onCaughtUp(
      { ingestVersion: last.ingestVersion, eventId: last.eventId },
      last.ingestVersion,
    );
  });
}

let opening: PromiseWithResolvers<void>;
let teamRows: Map<string, HostCommunicationGraphCloudFeedEvent>;

function teamEvent(version: number): HostCommunicationGraphCloudFeedEvent {
  return armEvent(pairCursor(version).eventId, version);
}

function bringTeamRow(client: PoolArmClient): Promise<void> {
  return bringTeamPage(client, [TEAM_ROW], true);
}

function bringTeamRows(
  client: PoolArmClient,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<void> {
  return bringTeamPage(client, events, true);
}

async function bringTeamPage(
  client: PoolArmClient,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  caughtUp: boolean,
): Promise<void> {
  const active = client.armSessions.at(-1);
  const arrivals = events.filter((event) => !teamRows.has(event.eventId));
  await act(() => {
    for (const event of events) teamRows.set(event.eventId, event);
    opening.resolve();
    return opening.promise;
  });
  const session = client.armSessions.at(-1);
  if (session === undefined)
    throw new Error("Expected a stream after the page");
  const head = Math.max(
    0,
    ...[...teamRows.values()].map((row) => row.ingestVersion),
  );
  act(() =>
    session.emit(
      teamPageFrame(EPIC, session === active ? arrivals : [], head, caughtUp),
      null,
    ),
  );
}

function change(next: Partial<PoolEdge>): void {
  act(() => edge.write({ ...edge.read(), ...next }));
}

function cursor(): CommGraphTimeCursor | null {
  return readCommGraphTimelineEpicState(EPIC).cursor;
}

function whenCursorMovesTo(wanted: CommGraphTimeCursor | null): Promise<void> {
  return waitForGraphSignal(
    wanted === null
      ? "the timeline to return to Live"
      : `the timeline to reach ${wanted.eventId ?? String(wanted.timestamp)}`,
    useCommGraphTimelineStore.subscribe,
    cursor,
    (actual) =>
      actual?.eventId === wanted?.eventId &&
      actual?.timestamp === wanted?.timestamp,
  );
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
  await bringTeamRow(client);
  act(() => {
    useCommGraphTimelineStore.getState().setCursor(EPIC, ON_TEAM_ROW);
  });
  expect(app.positionId).toBe(TEAM_ROW.eventId);
  return { app, client };
}

describe("a position held on a team environment's message", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    cloudCalls = new GraphTestCalls();
    opening = Promise.withResolvers<void>();
    teamRows = new Map();
    binding.current = testGraphPool({
      "environment.communicationGraph.readPage": async (request) => {
        await opening.promise;
        return graphPageFrom([...teamRows.values()], request);
      },
    });
    setPagedGraphOpenerForTests((request) => {
      cloudCalls.record(request);
      return { close: vi.fn() };
    });
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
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
    });
    useAuthStore.getState().setSignedOut();
    setPagedGraphOpenerForTests(null);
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

      await bringTeamRow(next);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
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
        const held = teamEvent(heldAt);
        const later = teamEvent(300);
        const client = new PoolArmClient();
        change({
          client,
          support: "supported",
          environments: TEAM_ENVIRONMENTS,
        });
        openApp(mountFirst);
        await catchUpCloud();
        await bringTeamRows(client, [held, later]);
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
        await bringTeamRows(next, [held, later]);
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

      await whenCloudOpened(2, "the personal feed to reopen after sign-in");
      catchUp(cloudCalls.calls[1], [CLOUD_ROW]);
      await bringTeamRow(client);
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
      await bringTeamRow(client);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app.positionId).toBe(TEAM_ROW.eventId);
    },
  );

  it.each(ORDERS)(
    "is given up once its arm has ended for good, with $order",
    async ({ mountFirst }) => {
      const { client } = await holdOnTeamRow(mountFirst);

      act(() => client.armSessions[0].forbid());

      await whenCursorMovesTo(null);
      expect(cursor()).toBeNull();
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
    await whenCursorMovesTo(null);
    expect(cursor()).toBeNull();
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
      end: async (client: PoolArmClient) => {
        await bringTeamRows(client, []);
        act(() => client.armSessions[0].forbid());
      },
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

    await end(client);

    await waitFor(() => expect(app.isWhole).toBe(true));
  });

  describe("a team's messages, once they are in", () => {
    const BOTH = [TEAM_ROW.eventId, CLOUD_ROW.eventId];

    it.each(["cached", "loading"] as const)(
      "drops a departed team's rows and closes its tail with a %s directory",
      async (directory) => {
        const remaining = { teamId: "team-2", slug: "second", avatarUrl: null };
        const secondRow = teamEvent(2);
        const client = new PoolArmClient();
        const signIn = (teams: ReadonlyArray<typeof TEAM>) =>
          useAuthStore
            .getState()
            .setSignedIn(
              { userId: "user-1", userName: "U", email: "u@example.com" },
              { userId: "user-1", username: "U" },
              teams,
            );
        signIn([TEAM, remaining]);
        binding.current = testGraphPool({
          "environment.communicationGraph.readPage": (request) =>
            graphPageFrom(
              [
                request.environmentId === "environment-1"
                  ? TEAM_ROW
                  : secondRow,
              ],
              request,
            ),
        });
        change({
          client,
          support: "supported",
          environments: {
            environments: [
              ...TEAM_ENVIRONMENTS.environments,
              {
                environmentId: "environment-2",
                ownerKind: "organization",
                ownerId: remaining.teamId,
              },
            ],
          },
        });
        const app = openApp(true);
        await catchUpCloud();
        await waitFor(() =>
          expect(app.eventIds).toEqual([
            TEAM_ROW.eventId,
            secondRow.eventId,
            CLOUD_ROW.eventId,
          ]),
        );
        act(() => {
          if (directory === "loading")
            edge.write({ ...edge.read(), environments: undefined });
          signIn([remaining]);
        });

        expect(app.eventIds).toEqual([secondRow.eventId, CLOUD_ROW.eventId]);
        expect(client.armSessions.map((session) => session.closed)).toEqual([
          true,
          false,
        ]);
        expect(app.pending).toBe(directory === "loading");
        change({ environments: undefined, listFailed: true });
        expect(app.eventIds).toEqual([secondRow.eventId, CLOUD_ROW.eventId]);
        const another = openApp(false);
        expect(another.eventIds).toEqual([
          secondRow.eventId,
          CLOUD_ROW.eventId,
        ]);
        expect(client.armSessions.map((session) => session.closed)).toEqual([
          true,
          false,
        ]);
      },
    );

    it("blocks playback immediately on interruption, inside the live commit window", async () => {
      __setCommGraphDataCommitWindowMsForTests(80);
      const { app, client } = await holdOnTeamRow(true);
      act(() => client.armSessions[0].emitStatus("reconnecting"));
      expect(app.history).toBe("loading");
      act(() => app.step());
      expect(cursor()).toEqual(ON_TEAM_ROW);
      act(() => client.armSessions[0].emitStatus("open"));
      const next = teamEvent(2);
      await bringTeamPage(client, [next], true);
      await whenCursorMovesTo(cursorOn(next));
      expect(cursor()).toEqual(cursorOn(next));
    });

    it("remembers a task attachment while the arm scope is absent", async () => {
      const { app, client } = await holdOnTeamRow(true);
      act(() => client.armSessions[0].forbid());
      change({ client: null, support: "unknown" });
      opening = Promise.withResolvers<void>();
      act(() => reopenEnvironmentArms(TEAM.teamId, EPIC));
      change({ client, support: "supported" });
      opening.resolve();
      await waitFor(() => expect(app.eventIds).toEqual(BOTH));
      expect(client.armSessions).toHaveLength(2);
    });

    it("shows the person and a retry when a team has never supplied a page", async () => {
      binding.current = testGraphPool({
        "environment.communicationGraph.readPage": () => {
          throw new Error("Team page unavailable");
        },
      });
      change({
        client: new PoolArmClient(),
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });
      const app = openApp(true);
      await catchUpCloud();
      await waitFor(() => expect(app.eventIds).toEqual([CLOUD_ROW.eventId]));
      expect(app.isComplete).toBe(true);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it("keeps a saved position when a team fails before supplying its first page", async () => {
      binding.current = testGraphPool({
        "environment.communicationGraph.readPage": () => {
          throw new Error("Team opening unavailable");
        },
      });
      change({
        client: new PoolArmClient(),
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });
      useCommGraphTimelineStore.getState().setCursor(EPIC, ON_TEAM_ROW);
      const app = openApp(true);

      await catchUpCloud();
      await waitFor(() => {
        expect(app.eventIds).toEqual([CLOUD_ROW.eventId]);
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      });
      expect(app.isComplete).toBe(true);
      expect(cursor()).toEqual(ON_TEAM_ROW);
    });

    it("retries both failed feeds with one press", async () => {
      let personUnavailable = true;
      const read = cloudPagePorts(() => ({ close: () => undefined })).read;
      const personPage = vi.fn<CommGraphCloudPageReader>(
        (hostId, params, signal) =>
          personUnavailable
            ? Promise.reject(new Error("Person opening unavailable"))
            : read(hostId, params, signal),
      );
      __setCommGraphCloudPageReaderForTests(personPage);
      const teamPages = new GraphTestCalls<
        Parameters<typeof graphPageFrom>[1]
      >();
      binding.current = testGraphPool({
        "environment.communicationGraph.readPage": (request) => {
          teamPages.record(request);
          if (teamPages.calls.length === 1)
            throw new Error("Team opening unavailable");
          return graphPageFrom([TEAM_ROW], request);
        },
      });
      change({
        client: new PoolArmClient(),
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });
      openApp(true);
      await screen.findByRole("button", { name: "Try again" });

      personUnavailable = false;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await teamPages.whenCount(2, "Try again to request the team page");
      expect(teamPages.calls).toHaveLength(2);
      await whenCloudOpened(1, "Try again to open the personal feed");
    });

    it("queues a step while an exhausted personal feed opens again", async () => {
      const first = cursorOn(CLOUD_ROW);
      const next = { ...armEvent("cloud-2", 201), originHostId: "origin-a" };
      const openAgain = Promise.withResolvers<void>();
      const read = cloudPagePorts(() => ({ close: () => undefined })).read;
      let unavailable = true;
      __setCommGraphCloudPageReaderForTests(async (hostId, params, signal) => {
        if (unavailable) throw new Error("Person opening unavailable");
        await openAgain.promise;
        return read(hostId, params, signal);
      });
      change({ environments: { environments: [] } });
      useCommGraphTimelineStore.getState().setCursor(EPIC, first);
      const app = openApp(true);
      await screen.findByRole("button", { name: "Try again" });

      unavailable = false;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      act(() => app.step());
      expect(readCommGraphTimelineEpicState(EPIC)).toMatchObject({
        cursor: first,
        pendingSteps: [1],
      });
      openAgain.resolve();
      await whenCloudOpened(1, "Try again to open the personal feed");
      catchUp(cloudCalls.calls[0], [CLOUD_ROW, next]);
      expect(cursor()).toEqual(cursorOn(next));
    });

    it("queues Right when the tile that owns the personal relay closes", async () => {
      const last = { ...armEvent("cloud-3", 203), originHostId: "origin-a" };
      const next = {
        ...armEvent("cloud-2", 204),
        originHostId: "origin-a",
        capturedAt: 2010,
      };
      const first = cursorOn(CLOUD_ROW);
      change({ environments: { environments: [] } });
      const owner = openApp(true);
      await whenCloudOpened(1, "the personal feed to open");
      catchUp(cloudCalls.calls[0], [CLOUD_ROW, last]);
      act(() => useCommGraphTimelineStore.getState().setCursor(EPIC, first));
      const other = openApp(true);
      expect(other.history).toBe("ready");

      owner.close();

      expect(cloudCalls.calls).toHaveLength(2);
      expect(other.history).toBe("loading");
      act(() => other.step());
      expect(readCommGraphTimelineEpicState(EPIC)).toMatchObject({
        cursor: first,
        pendingSteps: [1],
      });
      catchUp(cloudCalls.calls[1], [next]);
      expect(cursor()).toEqual(cursorOn(next));
    });

    it("does not step off an exhausted personal feed until it has caught up again", async () => {
      const last = { ...armEvent("cloud-3", 203), originHostId: "origin-a" };
      const inBetween = {
        ...armEvent("cloud-2", 204),
        originHostId: "origin-a",
        capturedAt: 2010,
      };
      const first = cursorOn(CLOUD_ROW);
      change({ environments: { environments: [] } });
      const app = openApp(true);
      await whenCloudOpened(1, "the personal feed to open");
      catchUp(cloudCalls.calls[0], [CLOUD_ROW, last]);
      act(() => useCommGraphTimelineStore.getState().setCursor(EPIC, first));
      act(() => cloudCalls.calls[0].handlers.onStatus("unreachable"));
      act(() => app.step());
      expect(cursor()).toEqual(first);

      await whenCloudOpened(
        2,
        "the personal relay to redial after the first relay was lost",
      );
      act(() => cloudCalls.calls[1].handlers.onStatus("unreachable"));
      act(() => app.step());
      expect(cursor()).toEqual(first);
      expect(app.eventIds).toEqual([CLOUD_ROW.eventId, last.eventId]);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await whenCloudOpened(3, "Try again to open the exhausted personal feed");
      act(() => cloudCalls.calls[2].handlers.onStatus("live"));
      act(() => app.step());
      expect(cursor()).toEqual(first);

      catchUp(cloudCalls.calls[2], [inBetween]);
      expect(cursor()).toEqual(cursorOn(inBetween));
    });

    it("begins a team feed at the saved position", async () => {
      const pages = new GraphTestCalls<Parameters<typeof graphPageFrom>[1]>();
      binding.current = testGraphPool({
        "environment.communicationGraph.readPage": (request) => {
          pages.record(request);
          return graphPageFrom([TEAM_ROW], request);
        },
      });
      change({
        client: new PoolArmClient(),
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });
      render(<EnvironmentArmScopeMount />);
      useCommGraphTimelineStore.getState().setCursor(EPIC, ON_TEAM_ROW);
      openApp(true);
      await pages.whenCount(
        1,
        "the team feed to request a page at the saved position",
      );
      expect(pages.calls[0].cursor).toEqual({
        capturedAt: TEAM_ROW.capturedAt,
        eventId: TEAM_ROW.eventId,
      });
    });

    it("stay while the pool's connection is made anew, complete only once what was missed is in", async () => {
      const { app, client } = await holdOnTeamRow(true);
      const [arm] = client.armSessions;
      expect(app).toMatchObject({ eventIds: BOTH, history: "ready" });

      change({ support: "unknown" });
      act(() => arm.emitStatus("reconnecting"));
      expect(app).toMatchObject({ eventIds: BOTH, history: "loading" });

      // The pool answers for its methods before the arm's first frame.
      act(() => arm.emitStatus("open"));
      change({ support: "supported" });
      expect(app).toMatchObject({
        eventIds: BOTH,
        history: "loading",
        isComplete: false,
        isWhole: false,
      });

      await bringTeamPage(client, [teamEvent(2)], false);
      expect(app).toMatchObject({ history: "loading", isComplete: false });

      await bringTeamPage(client, [teamEvent(3)], true);
      expect(app).toMatchObject({
        eventIds: [
          TEAM_ROW.eventId,
          teamEvent(2).eventId,
          teamEvent(3).eventId,
          CLOUD_ROW.eventId,
        ],
        history: "ready",
        isComplete: true,
      });
      expect(client.armSessions).toHaveLength(1);
    });

    it("are complete again at once when another stream's connection was made anew", async () => {
      const { app } = await holdOnTeamRow(true);

      change({ support: "unknown" });
      expect(app).toMatchObject({ eventIds: BOTH, history: "loading" });

      change({ support: "supported" });
      expect(app).toMatchObject({ eventIds: BOTH, history: "ready" });
    });

    it.each([
      {
        event: "the pool says it does not serve them",
        end: () => change({ support: "unsupported" }),
      },
      {
        event: "their environment leaves the list",
        end: () => change({ environments: { environments: [] } }),
      },
      {
        event:
          "the person has left the team, before the list for the others is in",
        end: () =>
          act(() => {
            useAuthStore.setState({
              shareableTeams: [{ ...TEAM, teamId: "team-2" }],
            });
            edge.write({ ...edge.read(), environments: undefined });
          }),
      },
      {
        event: "the person has left the team, which the list still names",
        end: () =>
          act(() =>
            useAuthStore.setState({
              shareableTeams: [{ ...TEAM, teamId: "team-2" }],
            }),
          ),
      },
      {
        event: "the sign-in lapses",
        end: () => act(() => useAuthStore.setState({ status: "unverified" })),
      },
      {
        event: "another account signs in",
        end: () =>
          act(() =>
            useAuthStore
              .getState()
              .setSignedIn(
                { userId: "user-2", userName: "V", email: "v@example.com" },
                { userId: "user-2", username: "V" },
                [TEAM],
              ),
          ),
      },
    ])("go, and their stream with them, when $event", async ({ end }) => {
      const { app, client } = await holdOnTeamRow(true);

      end();

      expect(app.eventIds).not.toContain(TEAM_ROW.eventId);
      expect(client.armSessions[0].closed).toBe(true);
    });

    it("stay on their stream when the same teams are read again", async () => {
      const { app, client } = await holdOnTeamRow(true);

      act(() => useAuthStore.setState({ shareableTeams: [{ ...TEAM }] }));

      expect(app).toMatchObject({ eventIds: BOTH, history: "ready" });
      expect(client.armSessions.map(({ closed }) => closed)).toEqual([false]);
    });

    it("are not to be kept by another account in the same team, while the list for it is out", async () => {
      await holdOnTeamRow(true);
      const feeds = renderHook(() => useEnvironmentGraphFeeds());
      expect(feeds.result.current.environmentIds).toEqual(["environment-1"]);

      act(() => {
        edge.write({ ...edge.read(), environments: undefined });
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-2", userName: "V", email: "v@example.com" },
            { userId: "user-2", username: "V" },
            [TEAM],
          );
      });

      expect(feeds.result.current).toMatchObject({
        pending: true,
        environmentIds: [],
      });
    });

    it.each(["FORBIDDEN", "TEAM_MEMBER_REMOVED"])(
      "go on the refusal %s and start with a fresh page on attachment",
      async (code) => {
        const { app, client } = await holdOnTeamRow(true);

        act(() => client.armSessions[0].refuse(code));
        expect(app).toMatchObject({
          eventIds: [CLOUD_ROW.eventId],
          history: "ready",
        });
        expect(client.armSessions).toHaveLength(1);

        change({ support: "unknown" });
        change({ support: "supported" });

        expect(client.armSessions).toHaveLength(1);

        opening = Promise.withResolvers<void>();
        act(() => reopenEnvironmentArms(TEAM.teamId, EPIC));
        expect(app.history).toBe("loading");
        await bringTeamRow(client);
        expect(client.armSessions).toHaveLength(2);
        expect(client.subscribes[1].params).toMatchObject({
          sinceCursor: {
            ingestVersion: TEAM_ROW.ingestVersion,
            eventId: TEAM_PAGE_HEAD_ID,
          },
        });
        expect(app).toMatchObject({ eventIds: BOTH, history: "ready" });
      },
    );

    it("waits for both feeds before drawing its first picture", async () => {
      const client = new PoolArmClient();
      change({
        client,
        support: "supported",
        environments: TEAM_ENVIRONMENTS,
      });
      const app = openApp(true);
      await catchUpCloud();
      const notice = () => screen.getByRole("status").textContent;

      expect(app.eventIds).toEqual([]);
      expect(notice()).toBe("Loading messages");

      await bringTeamRow(client);

      expect(app.eventIds).toEqual(BOTH);
      expect(notice()).toBe("");
    });

    it("keeps the last picture while Home waits for the team's earlier first message", async () => {
      const client = new PoolArmClient();
      change({
        client,
        support: "supported",
        environments: { environments: [] },
      });
      const app = openApp(true);
      await catchUpCloud();
      expect(app.eventIds).toEqual([CLOUD_ROW.eventId]);

      change({ environments: undefined });
      act(() =>
        useCommGraphTimelineStore
          .getState()
          .jumpToCursor(EPIC, COMM_GRAPH_FIRST_POSITION),
      );
      expect(app).toMatchObject({
        eventIds: [CLOUD_ROW.eventId],
        history: "loading",
      });
      expect(cursor()).toEqual(COMM_GRAPH_FIRST_POSITION);

      change({ environments: TEAM_ENVIRONMENTS });
      await bringTeamRow(client);

      await whenCursorMovesTo(ON_TEAM_ROW);
      expect(cursor()).toEqual(ON_TEAM_ROW);
      expect(app).toMatchObject({ eventIds: BOTH, history: "ready" });
    });

    it("keeps a failed person page visible as a failure beside a complete team feed", async () => {
      const read = vi
        .fn<CommGraphCloudPageReader>()
        .mockResolvedValueOnce({
          page: {
            taskId: EPIC,
            rows: [
              {
                ...normalizeCloudEvent(CLOUD_ROW),
                eventId: CLOUD_ROW.eventId,
                ingestVersion: CLOUD_ROW.ingestVersion,
                environmentId: null,
                peerEnd: null,
              },
            ],
            next: {
              capturedAt: CLOUD_ROW.capturedAt,
              eventId: CLOUD_ROW.eventId,
            },
            chats: [],
            readAt: CLOUD_ROW.ingestVersion,
          },
          resumeCursor: {
            ingestVersion: CLOUD_ROW.ingestVersion,
            eventId: CLOUD_ROW.eventId,
          },
        })
        .mockRejectedValue(new Error("Earlier page unavailable"));
      __setCommGraphCloudPageReaderForTests(read);
      const client = new PoolArmClient();
      change({ client, support: "supported", environments: TEAM_ENVIRONMENTS });
      const app = openApp(true);
      await bringTeamRow(client);

      await waitFor(() => expect(app.history).toBe("failed"));
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(app).toMatchObject({ eventIds: [], older: "more" });
    });

    it("cannot be loaded once the list of environments has failed, and are loading again with its next read", async () => {
      const client = new PoolArmClient();
      change({ client, support: "supported" });
      const app = openApp(true);
      const notice = () => screen.getByRole("status").textContent;
      change({ listFailed: true });
      expect(notice()).toBe("Loading messages");

      await catchUpCloud();

      expect(app).toMatchObject({
        eventIds: [CLOUD_ROW.eventId],
        history: "unavailable",
      });
      expect(notice()).toBe("Messages can't be loaded right now.");

      change({ listFailed: false });
      expect(app.history).toBe("loading");
      expect(notice()).toBe("Loading messages");

      change({ environments: TEAM_ENVIRONMENTS });
      await bringTeamRow(client);
      expect(app).toMatchObject({ eventIds: BOTH, history: "ready" });
      expect(notice()).toBe("");
    });

    it("hold play up while the list of environments is read, and not once that has failed", async () => {
      change({ client: new PoolArmClient(), support: "supported" });
      openApp(true);
      await catchUpCloud();
      vi.useFakeTimers();
      act(() => {
        const store = useCommGraphTimelineStore.getState();
        store.setCursor(EPIC, ON_TEAM_ROW);
        store.setPlaying(EPIC, true);
      });
      passTick();
      expect(cursor()).toEqual(ON_TEAM_ROW);

      change({ listFailed: true });
      expect(cursor()).toEqual(ON_TEAM_ROW);
      passTick();
      expect(cursor()).toEqual(cursorOn(CLOUD_ROW));
      expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(true);

      passTick();
      expect(cursor()).toBeNull();
      expect(readCommGraphTimelineEpicState(EPIC).playing).toBe(false);
    });
  });
});
