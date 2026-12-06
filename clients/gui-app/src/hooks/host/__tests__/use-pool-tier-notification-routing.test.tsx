import "fake-indexeddb/auto";
import { Profiler } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostRpcTierPlan,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry as computer } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  getNegotiatedStreamMethodVersion,
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { HostNotificationsCloudFeedRow } from "@traycer/protocol/host/notifications/contracts";
import {
  organizationCommandSchema,
  type OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { useRoutedStreamClient } from "@/hooks/host/use-pool-tier";
import {
  useOrganization,
  useOrganizationView,
} from "@/hooks/organization/organization-context";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import {
  stableTestHostRequester,
  stableTestHostRequesterForEntry,
} from "@/lib/host/test-support/stable-host-requester";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { notificationsMutationKeys } from "@/lib/query-keys/notifications-mutation-keys";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { NotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { stageNotificationPartitionFloors } from "@/providers/__tests__/notification-partition-floors";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  useMergedNotificationRow,
  useMergedNotificationsActions,
} from "@/stores/notifications/merged-notifications";

const harness = vi.hoisted(() => ({
  hostClient: null as HostClient<HostRpcRegistry> | null,
  requester: null as HostClient<HostRpcRegistry> | null,
  streams: new Map<string, FakeStreamClient>(),
}));
const directory = {
  list: () => Promise.resolve([]),
  onChange: () => ({ dispose: () => undefined }),
  findById: (hostId: string) =>
    harness.hostClient?.resolveHostById(hostId) ?? null,
};
const auth = {
  onChange: () => ({ dispose: () => undefined }),
  revalidateCurrentContext: () => Promise.resolve(null),
};
const userId = "routing-user";
const cloudFeedMethod = "host.notifications.cloudFeed.subscribe";
const cloudMarkReadMethod = "host.notifications.cloudFeed.markRead";
const partitionVersion = { major: 1, minor: 2 };
const organizationVersion = { major: 1, minor: 1 };
const organizationUnaryManifest = {
  "organization.command": organizationVersion,
  "organization.read": organizationVersion,
  "organization.refresh": organizationVersion,
};
const organizationView: OrganizationView = {
  catalog: [],
  groups: { version: "0", groups: [], memberships: [] },
  appearances: [],
  taskLabels: {},
  ready: true,
  authenticationRequired: false,
  pending: [],
  failures: [],
};

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: vi.fn(),
  }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const getBinding = () =>
    harness.hostClient === null
      ? null
      : { hostClient: harness.hostClient, directory };
  return {
    ...actual,
    getHostBindingSnapshot: getBinding,
    useHostBinding: getBinding,
    useHostClient: () => {
      if (harness.requester === null)
        throw new Error("Host requester fixture missing");
      return harness.requester;
    },
    useAuthService: () => auth,
  };
});

vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientBindingFor: (
    target: HostDirectoryEntry | null,
  ): HostStreamClientBinding | null => {
    if (target === null) return null;
    const client = harness.streams.get(target.hostId);
    const transportKey = remoteAwareOwnerIdentityKey(target, userId);
    if (client === undefined || transportKey === null) return null;
    return {
      client,
      transportKey,
      pin: () => undefined,
      unpin: () => undefined,
    };
  },
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => ({
    revalidateForReconnect: () => Promise.resolve("rejected" as const),
  }),
}));

vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => computer,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: HostDirectoryEntry | null) =>
    entry === null
      ? null
      : stableTestHostRequesterForEntry(requireHostClient(), entry),
}));

vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => computer.hostId,
  useNotificationResolveHost: () => ({
    hostId: computer.hostId,
    client: stableTestHostRequester(requireHostClient(), computer.hostId),
  }),
}));

vi.mock("@/hooks/bots/use-bot-list-changed-subscription", () => ({
  useBotListChangedSubscriptionForHost: () => undefined,
}));

vi.mock("@/hooks/notifications/use-notifications", () => ({
  useNotificationShow: () => () => Promise.resolve("presented"),
}));

vi.mock(
  "@/hooks/notifications/use-notification-activation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-notification-activation")
    >()),
    useNotificationActivationWithNavigate: () => ({
      activate: () => undefined,
      pendingFeedId: null,
    }),
  }),
);

function requireHostClient(): HostClient<HostRpcRegistry> {
  if (harness.hostClient === null)
    throw new Error("Host client fixture missing");
  return harness.hostClient;
}

class NegotiatedStreamClient extends FakeStreamClient {
  private readonly hostId: string;

  constructor(hostId: string) {
    super(true);
    this.hostId = hostId;
  }

  override getMethodSchemaVersion(...[method]: string[]): SchemaVersion | null {
    return getNegotiatedStreamMethodVersion(this.hostId, method);
  }

  override getMethodSupport(...methods: string[]): StreamMethodSupport {
    return this.getMethodSchemaVersion(...methods) === null
      ? "unsupported"
      : "supported";
  }

  override subscribeMethodSupport(listener: () => void): () => void {
    return subscribeNegotiatedStreamVersions((hostId) => {
      if (hostId === this.hostId) listener();
    });
  }
}

function setup(options: {
  withPool: boolean;
  computerHasCloudFeed: boolean;
  computerUnaryPending?: boolean;
}) {
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  const plan = createHostRpcTierPlan(options.withPool ? poolEntry : null);
  vi.mocked(readProcessHostRpcTierPlan).mockReturnValue(plan);
  const computerStream = new NegotiatedStreamClient(computer.hostId);
  const poolStream = new NegotiatedStreamClient(poolEntry.hostId);
  harness.streams.set(computer.hostId, computerStream);
  if (options.withPool) harness.streams.set(poolEntry.hostId, poolStream);

  if (!options.computerUnaryPending) {
    stageNotificationPartitionFloors([computer.hostId]);
    const computerManifest: Record<string, SchemaVersion> = {
      [cloudMarkReadMethod]: { major: 1, minor: 1 },
    };
    for (const method of getNegotiatedHostMethods(computer.hostId) ?? []) {
      const version = getNegotiatedHostMethodVersion(computer.hostId, method);
      if (version !== null) computerManifest[method] = version;
    }
    recordNegotiatedHostManifest(computer.hostId, computerManifest);
  }
  if (options.withPool) {
    recordNegotiatedHostManifest(poolEntry.hostId, {
      [cloudMarkReadMethod]: { major: 1, minor: 1 },
      ...organizationUnaryManifest,
    });
    recordNegotiatedStreamMethodVersions(
      poolEntry.hostId,
      new Map([
        [cloudFeedMethod, partitionVersion],
        ["organization.subscribe", organizationVersion],
      ]),
    );
  }
  const computerVersions = new Map<string, SchemaVersion>([
    ["host.notifications.feed.subscribe", partitionVersion],
  ]);
  if (options.computerHasCloudFeed) {
    computerVersions.set(cloudFeedMethod, partitionVersion);
  }
  recordNegotiatedStreamMethodVersions(computer.hostId, computerVersions);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "notification-routing-test",
    handlers: {
      [cloudMarkReadMethod]: () => ({ status: "applied", version: 2 }),
      "organization.command": ({ commandId }) => ({
        commandId,
        disposition: "durably-accepted",
      }),
      "organization.read": () => organizationView,
      "organization.refresh": () => organizationView,
    },
  });
  const findHostById = (hostId: string): HostDirectoryEntry | null => {
    if (hostId === computer.hostId) return computer;
    return hostId === plan.pool?.hostId ? plan.pool : null;
  };
  harness.hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById,
    messenger,
    routing: {
      plan,
      selectedHostId: () => computer.hostId,
      serving: () => readHostServingDecision(findHostById),
    },
  });
  harness.requester = harness.hostClient.createRequesterForHostId(
    computer.hostId,
  );
  harness.hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      identity: { userId, username: userId, providerHandle: userId },
    }),
  );
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: computer.hostId,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: computer.hostId,
    savedPick: computer.hostId,
    readyComputers: [computer.hostId],
    pool: options.withPool ? "ready" : "disabled",
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: "viewer@example.test" },
      { userId, username: userId },
      [],
    );
  return { computerStream, poolStream, queryClient, messenger };
}

const cloudRow: HostNotificationsCloudFeedRow = {
  entryId: "cloud-entry",
  originHostId: computer.hostId,
  coalesceKey: "agent.stopped:cloud-entry",
  entry: {
    id: "cloud-entry",
    updatedAt: 7,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: "cloud-entry",
    severity: "done",
    outcome: "completed",
    epicId: "epic-cloud",
    chatId: "chat-cloud",
    payload: {
      kind: "chat",
      epicId: "epic-cloud",
      chatId: "chat-cloud",
      taskTitle: "Cloud epic",
      agentName: "Cloud chat",
      outcome: "completed",
    },
  },
  presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
};

function MarkCloudRowRead() {
  const actions = useMergedNotificationsActions();
  const row = useMergedNotificationRow(
    cloudNotificationFeedId(cloudRow.entryId),
  );
  return (
    <button
      type="button"
      disabled={row === null}
      onClick={() => {
        if (row !== null) actions.markAsRead(row);
      }}
    >
      Mark cloud row as read
    </button>
  );
}

function OrganizationControls() {
  const organization = useOrganization();
  const editStatus = useOrganizationView(
    (view) => view?.failures[0]?.message ?? view?.pending[0]?.status ?? "",
    Object.is,
  );
  const disabled = organization?.supported !== true;
  return (
    <>
      <output>{editStatus}</output>
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          void organization?.command({
            kind: "groups",
            operations: [
              {
                operation: "create",
                groupId: "routing-test-group",
                name: "Routing test group",
                color: "#4488cc",
                position: 0,
              },
            ],
          })
        }
      >
        Create group
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          void organization?.client.request("organization.read", {
            taskIds: [],
          })
        }
      >
        Read organization
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => void organization?.refresh()}
      >
        Refresh organization
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  harness.hostClient?.dispose();
  harness.hostClient = null;
  harness.requester = null;
  harness.streams.clear();
  useAuthStore.getState().setSignedOut();
  useCloudNotificationsStore.getState().reset();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
});

describe("routing with separate unary and stream handshakes", () => {
  it.each([
    {
      name: "the computer when its stream handshake includes the method",
      withPool: true,
      computerHasCloudFeed: true,
      peer: "computer",
    },
    {
      name: "the pool when the computer's stream handshake omits the method",
      withPool: true,
      computerHasCloudFeed: false,
      peer: "pool",
    },
    {
      name: "the surface computer in a build without a pool",
      withPool: false,
      computerHasCloudFeed: true,
      peer: "computer",
    },
  ])(
    "opens the cloud feed and marks its row read on $name",
    async ({ withPool, computerHasCloudFeed, peer }) => {
      const { computerStream, poolStream, queryClient, messenger } = setup({
        withPool,
        computerHasCloudFeed,
      });
      const expectedStream = peer === "computer" ? computerStream : poolStream;
      const otherStream = peer === "computer" ? poolStream : computerStream;
      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider navigate={() => Promise.resolve()}>
            <MarkCloudRowRead />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      const openIndex = expectedStream.subscribes.findIndex(
        ({ method }) => method === cloudFeedMethod,
      );
      expect(
        openIndex,
        `cloud feed subscription on the ${peer}`,
      ).toBeGreaterThanOrEqual(0);
      expect(otherStream.subscribes.map(({ method }) => method)).not.toContain(
        cloudFeedMethod,
      );
      act(() => {
        expectedStream.sessions[openIndex].emit(
          {
            kind: "snapshot",
            hasBinaryPayload: false,
            connectionState: "connected",
            version: 1,
            rows: [cloudRow],
            summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
          },
          null,
        );
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Mark cloud row as read" }),
      );
      await waitFor(() => {
        expect(
          queryClient.getMutationCache().find({
            mutationKey: notificationsMutationKeys.cloudMarkRead(),
          })?.state.status,
        ).toBe("success");
      });
      expect(
        messenger.calls
          .filter(({ method }) => method === cloudMarkReadMethod)
          .map((call) => ({
            hostId: call.authority.endpoint.hostId,
            params: call.params,
          })),
      ).toEqual([
        {
          hostId: peer === "computer" ? computer.hostId : poolEntry.hostId,
          params: { entryId: cloudRow.entryId },
        },
      ]);
    },
  );

  it.each(["stream-first", "unary-first", "partial-manifest"] as const)(
    "keeps organization operations on the subscription peer with %s negotiation",
    async (order) => {
      const { computerStream, poolStream, queryClient, messenger } = setup({
        withPool: true,
        computerHasCloudFeed: false,
        computerUnaryPending: order !== "partial-manifest",
      });
      const computerRecovery = vi.spyOn(
        computerStream,
        "subscribeAvailabilityRecovered",
      );
      const releasePoolRecovery = vi.fn();
      vi.spyOn(poolStream, "subscribeAvailabilityRecovered").mockReturnValue(
        releasePoolRecovery,
      );
      let commits = 0;
      render(
        <QueryClientProvider client={queryClient}>
          <Profiler
            id="organization"
            onRender={() => {
              commits += 1;
            }}
          >
            <OrganizationProvider>
              <OrganizationControls />
            </OrganizationProvider>
          </Profiler>
        </QueryClientProvider>,
      );

      const subscription = {
        method: "organization.subscribe",
        params: { taskIds: [] },
      };
      expect(poolStream.subscribes).toEqual([subscription]);
      expect(computerStream.subscribes).toEqual([]);

      const createGroup = screen.getByRole("button", { name: "Create group" });
      const read = screen.getByRole("button", { name: "Read organization" });
      const refresh = screen.getByRole("button", {
        name: "Refresh organization",
      });
      await waitForOrganizationView(poolEntry.hostId);

      if (order === "unary-first") {
        advertiseUnary();
        await exerciseOperations(poolEntry.hostId);
        expect(poolStream.sessions[0].closed).toBe(false);
        expect(computerStream.subscribes).toEqual([]);
        advertiseStream();
      } else if (order === "partial-manifest") {
        advertiseStream();
        act(() => {
          recordNegotiatedHostManifest(computer.hostId, {
            "organization.read": organizationVersion,
            "organization.refresh": organizationVersion,
          });
        });
        expect(createGroup.hasAttribute("disabled")).toBe(false);
        expect(computerStream.subscribes).toEqual([]);
        expect(poolStream.sessions[0].closed).toBe(false);
        await exerciseOperations(poolEntry.hostId);
        advertiseUnary();
      } else {
        const previous = messenger.calls.length;
        advertiseStream();
        expect(createGroup.hasAttribute("disabled")).toBe(true);
        expect(computerStream.subscribes).toEqual([subscription]);
        act(() => {
          computerStream.sessions[0].emit(
            {
              kind: "snapshot",
              hasBinaryPayload: false,
              view: {
                ...organizationView,
                groups: { ...organizationView.groups, version: "42" },
              },
            },
            null,
          );
        });
        await waitFor(() => {
          expect(
            queryClient.getQueryData<OrganizationView>(
              organizationKeys.view(computer.hostId, userId),
            )?.groups.version,
          ).toBe("42");
        });
        fireEvent.click(createGroup);
        fireEvent.click(read);
        fireEvent.click(refresh);
        expect(messenger.calls).toHaveLength(previous);
        expect(computerRecovery).toHaveBeenCalledTimes(1);
        expect(poolStream.sessions[0].closed).toBe(true);
        advertiseUnary();
      }

      await waitForOrganizationView(computer.hostId);
      expect(computerStream.subscribes).toEqual([subscription]);
      expect(computerRecovery).toHaveBeenCalledTimes(1);
      expect(poolStream.sessions[0].closed).toBe(true);
      expect(releasePoolRecovery).toHaveBeenCalledTimes(1);

      const { commandId } = await exerciseOperations(computer.hostId);
      const session = computerStream.sessions[0];
      function emitView(view: OrganizationView): void {
        act(() => {
          session.emit(
            { kind: "snapshot", hasBinaryPayload: false, view },
            null,
          );
        });
      }

      emitView({
        ...organizationView,
        pending: [
          { commandIds: [commandId], scope: "groups", status: "queued" },
        ],
      });
      await waitFor(() => {
        expect(screen.getByRole("status").textContent).toBe("queued");
      });

      emitView({
        ...organizationView,
        failures: [
          {
            commandIds: [commandId],
            scope: "groups",
            reason: "conflict",
            message: "Group changed elsewhere",
          },
        ],
      });
      await waitFor(() => {
        expect(screen.getByRole("status").textContent).toBe(
          "Group changed elsewhere",
        );
      });
      expect(commits, `${order} provider commits`).toBeLessThan(40);

      function advertiseStream(): void {
        act(() => {
          recordNegotiatedStreamMethodVersions(
            computer.hostId,
            new Map([["organization.subscribe", organizationVersion]]),
          );
        });
      }

      function advertiseUnary(): void {
        act(() => {
          recordNegotiatedHostManifest(
            computer.hostId,
            organizationUnaryManifest,
          );
        });
      }

      async function waitForOrganizationView(hostId: string): Promise<void> {
        await waitFor(() => {
          expect(
            queryClient.getQueryData(organizationKeys.view(hostId, userId)),
          ).toEqual(expect.objectContaining({ ready: true }));
        });
      }

      async function exerciseOperations(hostId: string) {
        const previous = messenger.calls.length;
        const mutationCache = queryClient.getMutationCache();
        const commandKey = { mutationKey: organizationKeys.command() };
        fireEvent.click(read);
        fireEvent.click(refresh);
        fireEvent.click(createGroup);
        await waitFor(() => {
          expect(mutationCache.findAll(commandKey).at(-1)?.state.status).toBe(
            "success",
          );
          const calls = messenger.calls.slice(previous);
          expect(calls.map(({ method }) => method).sort()).toEqual([
            "organization.command",
            "organization.read",
            "organization.refresh",
          ]);
          expect(
            calls.map(({ authority }) => authority.endpoint.hostId),
          ).toEqual([hostId, hostId, hostId]);
        });
        return organizationCommandSchema.parse(
          messenger.calls
            .slice(previous)
            .find(({ method }) => method === "organization.command")?.params,
        );
      }
    },
  );

  it.each([
    "chat.serving.subscribe",
    "environment.chats.subscribe",
    "environment.communicationGraph.subscribe",
    "environment.plainTerminals.subscribe",
  ] as const)(
    "keeps %s on the pool even when the computer advertises it",
    (method) => {
      const { computerStream, poolStream } = setup({
        withPool: true,
        computerHasCloudFeed: false,
      });
      recordNegotiatedStreamMethodVersions(
        computer.hostId,
        new Map([[method, organizationVersion]]),
      );
      const { result } = renderHook(() =>
        useRoutedStreamClient(method, computer.hostId, computerStream, {
          userId,
          computerScope: "app-serving-peer",
        }),
      );
      expect(result.current).toEqual({
        peerHostId: poolEntry.hostId,
        client: poolStream,
      });
    },
  );
});
