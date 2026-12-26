/**
 * The mount, the arms it publishes and the graph that reads them: a position
 * held on a team environment's message outlasts every moment at which the app
 * does not know which arms there are.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphComposition } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useCommGraphTransport } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import {
  PoolArmClient,
  armEvent,
  eventsFrame,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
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
          readonly ownerKind: "organization";
          readonly ownerId: string;
        }>;
      }
    | undefined;
  /** The last read of the environments brought none. */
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
        isFetching: environments === undefined && !listFailed,
      };
    },
  };
});
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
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
const ON_TEAM_ROW: CommGraphTimeCursor = {
  timestamp: TEAM_ROW.capturedAt,
  hostId: TEAM_ROW.originHostId,
  id: TEAM_ROW.originSequence,
  eventId: TEAM_ROW.eventId,
};

const ORDERS = [
  { order: "the mount first", mountFirst: true },
  { order: "the graph first", mountFirst: false },
];

let requests: CommGraphCloudSubscriptionRequest[] = [];

function openApp(mountFirst: boolean) {
  const latest: { positionId: string | undefined; pending: boolean | null } = {
    positionId: undefined,
    pending: null,
  };
  const publish = (rendered: typeof latest) => Object.assign(latest, rendered);
  function Graph() {
    const { snapshot } = useCommGraphComposition(EPIC, ["origin-a"], null);
    const { position } = useCommGraphTransport(EPIC, snapshot.events);
    const { pending } = useEnvironmentArmGraphEvents(EPIC);
    publish({ positionId: position?.eventId, pending });
    return null;
  }
  const mount = <EnvironmentArmScopeMount key="mount" />;
  const graph = <Graph key="graph" />;
  render(<>{mountFirst ? [mount, graph] : [graph, mount]}</>);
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
  const session = client.armSessions[client.armSessions.length - 1];
  act(() => {
    session.emit(
      eventsFrame({
        epicId: EPIC,
        generation: 0,
        events: [TEAM_ROW],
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
    __setCommGraphCloudSubscriptionOpenerForTests((request) => {
      requests.push(request);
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
    edge.write({
      client: null,
      support: "unknown",
      environments: undefined,
      listFailed: false,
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
});
