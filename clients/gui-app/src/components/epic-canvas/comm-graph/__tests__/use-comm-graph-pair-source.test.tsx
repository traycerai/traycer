import { GraphTestCalls } from "@/lib/comm-graph/__tests__/graph-test-signals";
/**
 * Where a pair's panel gets the messages from before the graph's own: the real
 * hook, over a real `HostClient` of the one computer the feed comes through.
 */
const bindingMock = vi.hoisted(
  (): { current: { readonly hostClient: unknown } | null } => ({
    current: null,
  }),
);
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bindingMock.current,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => LISTED,
}));

import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  deferred,
  pairCursor,
  pairEvent,
  pairPosition,
} from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  graphPageFrom,
  teamPageFrame,
} from "@/hooks/environment/__tests__/graph-pool-pages";
import {
  publishEnvironmentArmScope,
  reopenEnvironmentArms,
} from "@/hooks/environment/use-environment-arms";
import { setPagedGraphOpenerForTests } from "@/lib/comm-graph/__tests__/cloud-page-ports";
import { personComputer } from "@/lib/comm-graph/__tests__/listed-computers";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const METHOD = "host.communicationGraph.readPairPage";
const TEAM_METHOD = "environment.communicationGraph.readPairPage";
const TEAM = "environment-1";
const RELAY = "computer-1";
const LISTED = [personComputer(RELAY)];
const HEAD = {
  ingestVersion: 10,
  eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
};

function signIn(userId: string, teamIds: ReadonlyArray<string>): void {
  useAuthStore.getState().setSignedIn(
    { userId, userName: userId, email: `${userId}@example.com` },
    { userId, username: userId },
    teamIds.map((teamId) => ({ teamId, slug: teamId, avatarUrl: null })),
  );
}

const PAIR = {
  a: "agent-a",
  b: "agent-b",
  farTask: null,
  isFarIdKnownHere: true,
};

function message(id: number, messageText: string) {
  const [from, to] = [PAIR.a, PAIR.b];
  const originRefId = `receipt-${String(id)}`;
  return pairEvent({ id, from, to, messageText, originRefId });
}

describe("a pair panel's source of earlier messages", () => {
  const requests: Array<RequestOfMethod<HostRpcRegistry, typeof METHOD>> = [];
  let teamRequests: GraphTestCalls<
    RequestOfMethod<HostRpcRegistry, typeof TEAM_METHOD>
  >;
  const newestTeamMessage = message(8, "a team's message");
  let isTeamRefused = false;
  /** A team's page is given once this is over. */
  let teamPageHeld: Promise<void> = Promise.resolve();

  beforeEach(() => {
    isTeamRefused = false;
    teamPageHeld = Promise.resolve();
    teamRequests = new GraphTestCalls();
    __setCommGraphDataCommitWindowMsForTests(0);
    signIn("user-a", ["team-1"]);
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    setPagedGraphOpenerForTests(({ handlers }) => {
      handlers.onStatus("live");
      handlers.onAvailability("available");
      handlers.onSnapshot([], HEAD.ingestVersion, null);
      handlers.onCaughtUp(null, HEAD.ingestVersion);
      return { close: () => undefined };
    });
    requests.length = 0;
    const hostClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: (hostId) => {
        if (hostId === POOL_HOST_ID)
          return poolHostDirectoryEntry("wss://pool.invalid/rpc");
        return hostId === RELAY ? LISTED[0] : null;
      },
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `pair-page-${requests.length}`,
        handlers: {
          [METHOD]: (request) => {
            requests.push(request);
            return {
              result: "page",
              events: [message(4, "an earlier message")],
              next: pairPosition(4),
              newer: null,
              anchor: null,
              resumeCursor: HEAD,
            };
          },
          "environment.communicationGraph.readPage": (request) =>
            graphPageFrom([newestTeamMessage], request),
          [TEAM_METHOD]: async (request) => {
            teamRequests.record(request);
            await teamPageHeld;
            if (isTeamRefused) {
              throw new HostRpcError({
                code: "FORBIDDEN",
                message: "not a member",
                requestId: "team-page",
                method: TEAM_METHOD,
                fatalDetails: null,
              });
            }
            return {
              result: "page",
              events: [message(3, "a team's earlier message")],
              next: null,
              newer: null,
              anchor: null,
              resumeCursor: {
                ...HEAD,
                ingestVersion: newestTeamMessage.ingestVersion,
              },
            };
          },
        },
      }),
    });
    hostClient.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    bindingMock.current = { hostClient };
  });

  afterEach(() => {
    cleanup();
    publishEnvironmentArmScope(null, "ready", false);
    resetHostConnectionRegistryForTest();
    bindingMock.current = null;
    useAuthStore.getState().setSignedOut();
    setPagedGraphOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("asks the computer the feed comes through, and no longer once another person is signed in", async () => {
    const { result } = renderHook(() =>
      useCommGraphHeldFeed("epic-1", [RELAY], null),
    );
    await waitFor(() =>
      expect(result.current.pairSource?.read ?? null).not.toBeNull(),
    );
    const read = result.current.pairSource?.read;
    if (read === null || read === undefined) throw new Error("no reader");
    const readOlder = () =>
      read(
        PAIR,
        { feed: null, before: pairPosition(5) },
        new AbortController().signal,
      );

    const page = await readOlder();

    expect(requests).toEqual([
      expect.objectContaining({ epicId: "epic-1", before: pairPosition(5) }),
    ]);
    expect(page).toEqual({
      rows: [
        expect.objectContaining({
          eventId: pairCursor(4).eventId,
          timestamp: 4_000,
          messageText: "an earlier message",
        }),
      ],
      next: pairPosition(4),
    });

    act(() => signIn("user-b", []));

    await expect(readOlder()).rejects.toThrow("The graph feed changed");
    expect(requests).toHaveLength(1);
  });

  /** The graph with a team in it, whose feed stands at 8. */
  async function openWithTeam() {
    const streams = new PoolArmClient();
    publishEnvironmentArmScope(
      {
        poolHostId: POOL_HOST_ID,
        client: streams,
        viewerId: "user-a",
        environmentIds: [TEAM],
        environmentIdByTeamId: new Map([["team-1", TEAM]]),
        supported: new Set(["environment.communicationGraph.subscribe"]),
      },
      "ready",
      false,
    );
    const { result } = renderHook(() =>
      useCommGraphHeldFeed("epic-1", [RELAY], null),
    );
    const bring = async (count: number): Promise<void> => {
      await streams.openedArms.whenCount(
        count,
        "the panel’s team stream to open",
      );
      expect(streams.armSessions).toHaveLength(count);
      act(() =>
        streams.armSessions[count - 1].emit(
          teamPageFrame("epic-1", [], newestTeamMessage.ingestVersion, true),
          null,
        ),
      );
      await waitFor(() =>
        expect(result.current.pairSource?.feeds).toEqual([null, TEAM]),
      );
    };
    await bring(1);
    const readOlder = () => {
      const read = result.current.pairSource?.read ?? null;
      if (read === null) throw new Error("no reader");
      return read(
        PAIR,
        { feed: TEAM, before: pairPosition(5) },
        new AbortController().signal,
      );
    };
    return { result, bring, readOlder };
  }

  it("takes no page of a team that was asked for before the task was attached to it anew", async () => {
    const { bring, readOlder } = await openWithTeam();
    const answered = deferred<void>();
    teamPageHeld = answered.promise;
    const page = readOlder();
    await teamRequests.whenCount(
      1,
      "the panel to request an earlier team page",
    );
    expect(teamRequests.calls).toHaveLength(1);

    act(() => reopenEnvironmentArms("team-1", "epic-1"));
    await bring(2);
    answered.resolve();

    await expect(page).rejects.toThrow("The team's feed changed");
    expect((await readOlder()).rows).toHaveLength(1);
  });

  it("gives a team up once the person has left it, while the list still names it", async () => {
    const { result } = await openWithTeam();

    act(() => signIn("user-a", []));

    await waitFor(() =>
      expect(result.current.pairSource?.feeds).toEqual([null]),
    );
  });

  it("asks the pool for a team's, and gives the team up once a page of it is refused", async () => {
    const { result, readOlder } = await openWithTeam();

    expect((await readOlder()).rows).toEqual([
      expect.objectContaining({
        environmentId: TEAM,
        messageText: "a team's earlier message",
      }),
    ]);
    expect(teamRequests.calls).toEqual([
      expect.objectContaining({ epicId: "epic-1", environmentId: TEAM }),
    ]);

    isTeamRefused = true;
    await act(() => expect(readOlder()).rejects.toThrow("not a member"));

    await waitFor(() =>
      expect(result.current.pairSource?.feeds).toEqual([null]),
    );
    expect(result.current.events).toEqual([]);
  });
});
