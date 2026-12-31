import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  NO_SERVING_PEER_DECISION,
  createHostRpcTierPlan,
  settleProcessHostRpcTierPlan,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  getNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { accountWideManifestFixtures } from "@traycer-clients/shared/test-fixtures/account-wide-manifest";
import { stageNotificationPartitionFloors } from "./notification-partition-floors";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import type { ReactNode } from "react";

interface PoolProviderHarness {
  client: HostClient<HostRpcRegistry> | null;
  messenger: MockHostMessenger<HostRpcRegistry> | null;
  addressableHostId: string | null;
  noComputer: boolean;
  teamServing: boolean | null;
  localCloudFeedMinor: number;
  cloudFeedUnavailable: boolean;
  readonly cloudArrivalCompletions: Array<Promise<void>>;
  readonly streams: Map<string, IHostStreamClient<HostStreamRpcRegistry>>;
}

const harness = vi.hoisted<PoolProviderHarness>(() => ({
  client: null,
  messenger: null,
  addressableHostId: null,
  noComputer: false,
  teamServing: false,
  localCloudFeedMinor: 2,
  cloudFeedUnavailable: false,
  cloudArrivalCompletions: [],
  streams: new Map(),
}));

const showNotificationMock = vi.hoisted(() =>
  vi.fn(() => Promise.resolve("presented" as const)),
);
const toastMock = vi.hoisted(() => {
  const toast = vi.fn();
  Object.assign(toast, { error: vi.fn(), success: vi.fn() });
  return toast;
});
let restarting = false;
let localHostId = mockLocalHostEntry.hostId;
const directoryListeners = new Set<() => void>();
const directory = {
  list: () =>
    Promise.resolve(
      harness.noComputer && harness.addressableHostId === null
        ? []
        : [computerEntry(), remotePersonalEntry],
    ),
  awaitsFirstListing: () => false,
  getLocalHostId: () => (harness.noComputer ? null : localHostId),
  getLocalEntry: () => {
    if (harness.noComputer || restarting) return null;
    return { ...computerEntry(), hostId: localHostId };
  },
  findById: (id: string) => harness.client?.resolveHostById(id) ?? null,
  onChange: (listener: () => void) => {
    directoryListeners.add(listener);
    return { dispose: () => directoryListeners.delete(listener) };
  },
};

const mockAuth = {
  onChange: vi.fn((_handler: (status: string) => void) => ({
    dispose: vi.fn(),
  })),
  revalidateCurrentContext: vi.fn(() => Promise.resolve(null)),
};

let binding: {
  hostClient: HostClient<HostRpcRegistry>;
  directory: typeof directory;
} | null = null;

vi.mock("@/lib/host", () => ({
  useHostBinding: () => binding,
  useHostClient: () => harness.client,
  useHostRuntimeClient: () => harness.client,
  useAuthService: () => mockAuth,
}));

vi.mock("@/lib/host/runtime", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () => binding,
  };
});

vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => ({ major: 1, minor: 2 }),
  useStreamMethodSupportFor: (
    client: IHostStreamClient<HostStreamRpcRegistry> | null,
    method: string,
  ) => {
    const hostId = [...harness.streams].find(
      ([, stream]) => stream === client,
    )?.[0];
    return method === "host.notifications.cloudFeed.subscribe" &&
      harness.cloudFeedUnavailable &&
      hostId !== undefined
      ? "unsupported"
      : "supported";
  },
  useStreamMethodSchemaVersionFor: (
    client: IHostStreamClient<HostStreamRpcRegistry> | null,
    method: string,
  ) => {
    const hostId = [...harness.streams].find(
      ([, stream]) => stream === client,
    )?.[0];
    if (method !== "host.notifications.cloudFeed.subscribe") {
      return { major: 1, minor: 2 };
    }
    if (hostId === mockLocalHostEntry.hostId) {
      return { major: 1, minor: harness.localCloudFeedMinor };
    }
    return harness.cloudFeedUnavailable ? null : { major: 1, minor: 2 };
  },
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => ({
    revalidateForReconnect: () => Promise.resolve("rejected" as const),
  }),
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async () => {
  const { remoteAwareOwnerIdentityKey } =
    await import("@/lib/host/transport-key");
  const binding = (
    target: HostDirectoryEntry | null,
  ): HostStreamClientBinding | null => {
    if (target === null || harness.client === null) return null;
    const client = harness.streams.get(target.hostId);
    const transportKey = remoteAwareOwnerIdentityKey(
      target,
      harness.client.getRequestContextUserId(),
    );
    if (client === undefined || transportKey === null) return null;
    return {
      client,
      transportKey,
      pin: () => undefined,
      unpin: () => undefined,
    };
  };
  return {
    useHostStreamClientBindingFor: binding,
    useHostStreamClientBindingWithDemand: binding,
  };
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () =>
    harness.noComputer
      ? {
          hasLocalHost: false,
          onSystemSuspended: () => ({ dispose: () => undefined }),
          onSystemResumed: () => ({ dispose: () => undefined }),
        }
      : null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => harness.addressableHostId,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: HostDirectoryEntry | null) =>
    target === null || harness.client === null
      ? null
      : harness.client.createRequester(target),
}));

vi.mock("@/hooks/notifications/use-notifications", () => ({
  useNotificationShow: () => showNotificationMock,
}));

vi.mock(
  "@/hooks/notifications/use-notification-activation",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/hooks/notifications/use-notification-activation")
      >();
    return {
      ...actual,
      useNotificationActivationWithNavigate: () => ({
        activate: vi.fn(),
        pendingFeedId: null,
      }),
    };
  },
);

vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/notifications/notification-display", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-display")
    >();
  return {
    ...actual,
    displayCloudSnapshotArrivals: (
      ...args: Parameters<typeof actual.displayCloudSnapshotArrivals>
    ) => {
      const completion = actual.displayCloudSnapshotArrivals(...args);
      harness.cloudArrivalCompletions.push(completion);
      return completion;
    },
  };
});

import {
  __resetAgentActivityStoreForTests,
  getEpicAgentActivity,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { NotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { useChatIndicatorHostScopes } from "@/components/notifications/use-chat-indicator-host-scopes";
import { useMergedNotificationUnreadCount } from "@/stores/notifications/merged-notifications";
import { NotificationsBell } from "@/components/notifications/notifications-bell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { notificationsMutationKeys } from "@/lib/query-keys/notifications-mutation-keys";
import {
  notificationFeedReplicaAddress,
  notificationFeedReplicaService,
} from "@/lib/view-replica/notification-feed-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

settleProcessHostRpcTierPlan(poolEntry);

const REMOTE_PERSONAL_HOST_ID = "remote-personal";
const remotePersonalEntry: HostDirectoryEntry = {
  ...remoteEntry(REMOTE_PERSONAL_HOST_ID, null),
  version: "99.0.0",
  owner: { kind: "user", id: "user-a" },
};

const teamComputerEntry: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  owner: { kind: "team", id: "team-1", name: "Team" },
};

const personalComputerEntry: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  owner: { kind: "user", id: "user-a" },
};

function computerEntry(): HostDirectoryEntry {
  if (harness.teamServing === null)
    return { ...mockLocalHostEntry, owner: null };
  return harness.teamServing ? teamComputerEntry : personalComputerEntry;
}

const chatScopes = [
  { hostId: mockLocalHostEntry.hostId, chatIds: ["chat-cloud"] },
];
function BellAndDots() {
  const unread = useMergedNotificationUnreadCount();
  const tasks = useNotificationIndicators({
    hostId: null,
    epicIds: ["epic-cloud"],
    chatIds: [],
    enabled: true,
  });
  const direct = useNotificationIndicators({
    hostId: mockLocalHostEntry.hostId,
    epicIds: [],
    chatIds: ["chat-cloud"],
    enabled: true,
  });
  const { indicators } = useChatIndicatorHostScopes({
    scopes: chatScopes,
    freshnessMode: "base",
  });
  const chat =
    indicators.byOriginHostId?.[mockLocalHostEntry.hostId]?.chats["chat-cloud"];
  return (
    <>
      <NotificationsBell />
      <output aria-label="Unread">{unread}</output>
      {tasks.epics["epic-cloud"]?.unreadDone ? <span>Task dot</span> : null}
      {direct.chats["chat-cloud"]?.unreadDone ? <span>Chat dot</span> : null}
      {chat?.unreadDone ? <span>History dot</span> : null}
    </>
  );
}

function createHostClient(): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "pool-auth-request",
    handlers: {
      "host.notifications.markRead": () => ({}),
      "host.notifications.cloudFeed.markRead": () => ({
        status: "applied",
        version: 2,
      }),
      "host.notifications.indicatorState": () =>
        ({
          epics: {},
          chats: {},
          complete: true,
        }) satisfies HostNotificationsIndicatorStateResponse,
    },
  });
  harness.messenger = messenger;
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    messenger,
    findHostById: (hostId) => {
      if (hostId === poolEntry.hostId) return poolEntry;
      if (hostId === REMOTE_PERSONAL_HOST_ID) return remotePersonalEntry;
      if (hostId === mockLocalHostEntry.hostId) {
        return computerEntry();
      }
      return null;
    },
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => {
        const peer = useSelectionAuthorityStore.getState().servingPeer;
        if (peer === null) return NO_SERVING_PEER_DECISION;
        let entry: HostDirectoryEntry | null = null;
        if (peer.kind === "pool") entry = poolEntry;
        else if (peer.hostId === mockLocalHostEntry.hostId) {
          entry = computerEntry();
        } else if (peer.hostId === REMOTE_PERSONAL_HOST_ID) {
          entry = remotePersonalEntry;
        }
        return {
          servingPeer: entry,
          servingPeerMethods:
            entry === null ? null : getNegotiatedHostMethods(entry.hostId),
          servingPeerEnvironmentId: null,
        } satisfies HostServingDecision;
      },
    },
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return client;
}

function publishServingPeer(
  peer: "pool" | "computer" | "remote",
  selectionRevision: number,
): void {
  const hosts = {
    computer: mockLocalHostEntry.hostId,
    remote: REMOTE_PERSONAL_HOST_ID,
    pool: null,
  };
  const hostId = hosts[peer];
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: hostId,
    effectiveHostId: hostId,
    servingPeer:
      hostId === null ? { kind: "pool" } : { kind: "computer", hostId },
    noPeerPresentation: null,
    leases: [],
    selectionRevision,
  });
}

function cloudRow(
  entryId: string,
  updatedAt: number,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: mockLocalHostEntry.hostId,
    coalesceKey: `agent.stopped:${entryId}`,
    entry: {
      id: entryId,
      updatedAt,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: entryId,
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
}

function recordComputerNotificationsManifest(cloudFeedMinor: number): void {
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "host.notifications.list": { major: 2, minor: 2 },
    "host.notifications.markAllRead": { major: 1, minor: 1 },
    "host.notifications.indicatorState": { major: 1, minor: 1 },
    "host.notifications.clearAll": { major: 1, minor: 1 },
  });
  recordNegotiatedStreamMethodVersions(
    mockLocalHostEntry.hostId,
    new Map([
      [
        "host.notifications.cloudFeed.subscribe",
        { major: 1, minor: cloudFeedMinor },
      ],
    ]),
  );
}

function recordRemoteCloudFeedManifest(): void {
  recordNegotiatedHostManifest(REMOTE_PERSONAL_HOST_ID, {
    "host.notifications.cloudFeed.markRead": { major: 1, minor: 1 },
  });
  recordNegotiatedStreamMethodVersions(
    REMOTE_PERSONAL_HOST_ID,
    new Map([
      ["host.notifications.cloudFeed.subscribe", { major: 1, minor: 2 }],
    ]),
  );
}

function recordTeamComputerManifest(): void {
  const current = accountWideManifestFixtures().current;
  if (current.size !== 18) {
    throw new Error("the current team computer manifest must have 18 methods");
  }
  const manifest: Record<string, { major: number; minor: number }> = {};
  for (const method of current) {
    manifest[method] = { major: 1, minor: 1 };
  }
  Object.assign(manifest, {
    "host.notifications.list": { major: 2, minor: 2 },
    "host.notifications.markAllRead": { major: 1, minor: 1 },
    "host.notifications.indicatorState": { major: 1, minor: 1 },
    "host.notifications.clearAll": { major: 1, minor: 1 },
  });
  recordNegotiatedHostManifest(
    mockLocalHostEntry.hostId,
    manifest satisfies ConnectionManifest,
  );
  recordNegotiatedStreamMethodVersions(
    mockLocalHostEntry.hostId,
    new Map([
      ["host.notifications.cloudFeed.subscribe", { major: 1, minor: 2 }],
    ]),
  );
}

function fatalClose(code: "UNAUTHORIZED" | "INCOMPATIBLE"): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: "test host refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function sessionFor(
  client: FakeStreamClient,
  method: string,
): FakeStreamClient["sessions"][number] {
  const index = client.subscribes.findLastIndex(
    (subscription) => subscription.method === method,
  );
  if (index < 0) {
    throw new Error(`No stream session opened for ${method}`);
  }
  return client.sessions[index];
}

function openMethods(client: FakeStreamClient) {
  return client.subscribes
    .filter((_, index) => !client.sessions[index].closed)
    .map(({ method }) => method);
}

function emitWorking(client: FakeStreamClient, chatId: string) {
  act(() =>
    sessionFor(client, "agent.activity.subscribe").emit(
      {
        kind: "state",
        servedBy: "local",
        byEpic: { "epic-cloud": { working: [chatId], turn: [chatId] } },
        hasBinaryPayload: false,
      },
      null,
    ),
  );
  expect([...getEpicAgentActivity("epic-cloud").working]).toEqual([chatId]);
  expect(
    useAgentActivityStore.getState().byHost.has(mockLocalHostEntry.hostId),
  ).toBe(true);
}

function emitCloudSnapshot(
  session: FakeStreamSession,
  version: number,
  rows: ReadonlyArray<HostNotificationsCloudFeedRow>,
): void {
  session.emit(
    {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version,
      rows,
      summary: {
        totalCount: rows.length,
        unreadCount: rows.filter((row) => row.entry.readAt === null).length,
        attentionCount: 0,
      },
    },
    null,
  );
}

async function awaitProviderCloudArrival(index: number): Promise<void> {
  const completion = harness.cloudArrivalCompletions.at(index);
  if (completion === undefined) {
    throw new Error(
      `the provider did not capture cloud arrival ${String(index)}`,
    );
  }
  await act(async () => {
    await completion;
  });
}

async function renderPoolNotificationsProvider(options: {
  readonly addressableHostId?: string | null;
  readonly noComputer: boolean;
  readonly servingPeer: "pool" | "computer" | "remote" | null;
  readonly teamServing: boolean | null;
  readonly localCloudFeedMinor?: number;
  readonly cloudFeedUnavailable?: boolean;
  readonly legacyLocalFloors?: boolean;
  readonly child: ReactNode;
  readonly waitForInitialOpen?: boolean;
}): Promise<{
  readonly serving: FakeStreamClient;
  readonly pool: FakeStreamClient;
  readonly remote: FakeStreamClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
}> {
  const serving = new FakeStreamClient(true);
  const pool = new FakeStreamClient(true);
  const remote = new FakeStreamClient(true);
  const queryClient = new QueryClient();
  harness.client = createHostClient();
  binding = { hostClient: harness.client, directory };
  harness.addressableHostId = options.addressableHostId ?? null;
  harness.noComputer = options.noComputer;
  harness.teamServing = options.teamServing;
  harness.localCloudFeedMinor = options.localCloudFeedMinor ?? 2;
  harness.cloudFeedUnavailable = options.cloudFeedUnavailable ?? false;
  harness.streams.clear();
  harness.streams.set(mockLocalHostEntry.hostId, serving);
  harness.streams.set(poolEntry.hostId, pool);
  harness.streams.set(REMOTE_PERSONAL_HOST_ID, remote);
  if (options.legacyLocalFloors) {
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "host.notifications.feed.subscribe": { major: 1, minor: 1 },
    });
  } else if (options.servingPeer === "computer") {
    if (options.teamServing) recordTeamComputerManifest();
    else recordComputerNotificationsManifest(harness.localCloudFeedMinor);
  }
  if (options.servingPeer === "remote") {
    if (!options.legacyLocalFloors) {
      recordComputerNotificationsManifest(harness.localCloudFeedMinor);
    }
    recordRemoteCloudFeedManifest();
  }
  if (options.servingPeer !== null) {
    publishServingPeer(options.servingPeer, 1);
  }
  useAppLocalNotificationsStore.getState().activateIdentity("user-a");
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "user-a", userName: "user-a", email: "a@example.com" },
    contextMetadata: { userId: "user-a", username: "user-a" },
    subscriptionStatus: "FREE",
  });

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <NotificationsSessionProvider navigate={() => Promise.resolve()}>
          {options.child}
        </NotificationsSessionProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );

  if (options.waitForInitialOpen !== false) {
    await waitFor(() => {
      const opensCloudOnly = options.noComputer || options.teamServing === true;
      const openedClient = opensCloudOnly ? pool : serving;
      const openedMethod = opensCloudOnly
        ? "host.notifications.cloudFeed.subscribe"
        : "host.notifications.feed.subscribe";
      expect(openedClient.subscribes.map(({ method }) => method)).toContain(
        openedMethod,
      );
    });
  }
  const messenger = harness.messenger;
  if (messenger === null) throw new Error("Pool host messenger is missing");
  return { serving, pool, remote, messenger, queryClient };
}

describe("NotificationsSessionProvider pool sign-in recovery", () => {
  beforeEach(() => {
    harness.cloudArrivalCompletions.length = 0;
    window.localStorage.clear();
    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
    useSelectionAuthorityStore.getState().reset();
    useNotificationsPopoverStore.getState().setOpen(false);
    restarting = false;
    localHostId = mockLocalHostEntry.hostId;
    harness.noComputer = false;
    harness.addressableHostId = null;
    harness.teamServing = false;
    harness.localCloudFeedMinor = 2;
    harness.cloudFeedUnavailable = false;
    harness.messenger = null;
    showNotificationMock.mockClear();
    stageNotificationPartitionFloors([mockLocalHostEntry.hostId]);
    mockAuth.onChange.mockClear();
    mockAuth.revalidateCurrentContext.mockClear();
    __resetAgentActivityStoreForTests();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().resetForTests();
  });

  afterEach(async () => {
    cleanup();
    binding = null;
    harness.client = null;
    harness.messenger = null;
    harness.addressableHostId = null;
    harness.noComputer = false;
    harness.teamServing = false;
    harness.localCloudFeedMinor = 2;
    harness.cloudFeedUnavailable = false;
    harness.streams.clear();
    __resetAgentActivityStoreForTests();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().resetForTests();
    useSelectionAuthorityStore.getState().reset();
    useNotificationsPopoverStore.getState().setOpen(false);
    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
    await viewReplicaStore.evict({ kind: "identity-retired" });
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("revalidates sign-in when the pool cloud-feed connection closes unauthorized", async () => {
    const { pool } = await renderPoolNotificationsProvider({
      noComputer: false,
      servingPeer: null,
      teamServing: false,
      child: <div />,
    });
    act(() => {
      sessionFor(pool, "host.notifications.cloudFeed.subscribe").emitClosed(
        fatalClose("UNAUTHORIZED"),
      );
    });
    expect(mockAuth.revalidateCurrentContext).toHaveBeenCalledTimes(1);
  });

  it("serves and reads the cloud bell from the pool, then reopens once on the serving computer", async () => {
    const { messenger, pool, queryClient, serving } =
      await renderPoolNotificationsProvider({
        addressableHostId: mockLocalHostEntry.hostId,
        noComputer: true,
        servingPeer: "pool",
        teamServing: false,
        child: <NotificationsBell />,
      });
    await viewReplicaStore.warm("user-a");
    expect(pool.subscribes.map(({ method }) => method)).toEqual([
      "host.notifications.cloudFeed.subscribe",
    ]);
    expect(serving.subscribes).toEqual([]);

    const originalPoolSession = sessionFor(
      pool,
      "host.notifications.cloudFeed.subscribe",
    );
    const poolReplicaAddress = notificationFeedReplicaAddress(
      "user-a",
      poolEntry.hostId,
    );
    const computerReplicaAddress = notificationFeedReplicaAddress(
      "user-a",
      mockLocalHostEntry.hostId,
    );
    if (poolReplicaAddress === null || computerReplicaAddress === null) {
      throw new Error("both cloud-feed replica addresses must exist");
    }
    const row = cloudRow("pool-cloud-entry", 7);
    act(() => emitCloudSnapshot(originalPoolSession, 1, []));
    const initialRowDeliveryIndex = harness.cloudArrivalCompletions.length;
    act(() => emitCloudSnapshot(originalPoolSession, 2, [row]));
    await awaitProviderCloudArrival(initialRowDeliveryIndex);
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(
        viewReplicaStore
          .read(notificationFeedReplicaService, poolReplicaAddress)
          ?.page.rows.map((storedRow) => storedRow.entryId),
      ).toEqual([row.entryId]);
    });

    fireEvent.click(screen.getByTestId("notifications-bell"));
    const title = await screen.findByTestId("notification-title");
    expect(title.textContent).toBe("Cloud epic");
    expect(screen.getAllByTestId("notification-title")).toHaveLength(1);
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId(row.entryId)
      ],
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    await waitFor(() => {
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId(row.entryId)
        ]?.entry.readAt,
      ).not.toBeNull();
    });
    await waitFor(() => {
      expect(
        queryClient.getMutationCache().find({
          mutationKey: notificationsMutationKeys.cloudMarkRead(),
        })?.state.status,
      ).toBe("success");
    });
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "host.notifications.cloudFeed.markRead",
        ),
      ).toHaveLength(1);
    });
    expect(
      messenger.calls
        .filter(
          (call) => call.method === "host.notifications.cloudFeed.markRead",
        )
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          params: call.params,
        })),
    ).toEqual([
      {
        hostId: poolEntry.hostId,
        params: { entryId: row.entryId },
      },
    ]);

    // This frame is already queued on the live pool stream when the serving
    // store moves. Deliver it before React commits the replacement composition.
    const delayedPoolRow = {
      ...row,
      presentation: { ...row.presentation, epicTitle: "Pool late snapshot" },
    };
    const delayedPoolDeliveryIndex = harness.cloudArrivalCompletions.length;
    act(() => {
      harness.noComputer = false;
      recordComputerNotificationsManifest(2);
      publishServingPeer("computer", 2);
      emitCloudSnapshot(originalPoolSession, 4, [delayedPoolRow]);
    });
    await awaitProviderCloudArrival(delayedPoolDeliveryIndex);
    await waitFor(() => {
      expect(serving.subscribes.map(({ method }) => method).sort()).toEqual(
        [
          "agent.activity.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ].sort(),
      );
      expect(
        sessionFor(pool, "host.notifications.cloudFeed.subscribe").closed,
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        viewReplicaStore
          .read(notificationFeedReplicaService, poolReplicaAddress)
          ?.page.rows.map((storedRow) => [
            storedRow.entryId,
            storedRow.presentation.epicTitle,
          ]),
      ).toEqual([[row.entryId, "Pool late snapshot"]]);
    });
    expect(
      viewReplicaStore.read(
        notificationFeedReplicaService,
        computerReplicaAddress,
      ),
    ).toBeNull();
    expect(showNotificationMock).toHaveBeenCalledTimes(1);

    const computerDeliveryIndex = harness.cloudArrivalCompletions.length;
    act(() =>
      emitCloudSnapshot(
        sessionFor(serving, "host.notifications.cloudFeed.subscribe"),
        3,
        [row],
      ),
    );
    await awaitProviderCloudArrival(computerDeliveryIndex);
    await waitFor(() => {
      expect(screen.getAllByTestId("notification-title")).toHaveLength(1);
      expect(
        viewReplicaStore
          .read(notificationFeedReplicaService, computerReplicaAddress)
          ?.page.rows.map((storedRow) => storedRow.entryId),
      ).toEqual([row.entryId]);
    });
    expect(
      viewReplicaStore
        .read(notificationFeedReplicaService, poolReplicaAddress)
        ?.page.rows.map((storedRow) => [
          storedRow.entryId,
          storedRow.presentation.epicTitle,
        ]),
    ).toEqual([[row.entryId, "Pool late snapshot"]]);
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
    expect(pool.subscribes).toHaveLength(1);
    expect(
      serving.subscribes.filter(
        ({ method }) => method === "host.notifications.cloudFeed.subscribe",
      ),
    ).toHaveLength(1);

    act(() => {
      harness.noComputer = true;
      publishServingPeer("pool", 3);
    });
    await waitFor(() => {
      expect(
        pool.subscribes.filter(
          ({ method }) => method === "host.notifications.cloudFeed.subscribe",
        ),
      ).toHaveLength(2);
      expect(serving.sessions.every((session) => session.closed)).toBe(true);
    });
    expect(pool.sessions).toHaveLength(2);
    expect(pool.sessions[0].closed).toBe(true);
    const reopenedPoolSession = pool.sessions[1];
    expect(reopenedPoolSession.closed).toBe(false);
    const reopenedPoolDeliveryIndex = harness.cloudArrivalCompletions.length;
    act(() => emitCloudSnapshot(reopenedPoolSession, 5, [row]));
    await awaitProviderCloudArrival(reopenedPoolDeliveryIndex);
    await waitFor(() => {
      expect(screen.getAllByTestId("notification-title")).toHaveLength(1);
    });
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId(row.entryId)
      ],
    ).toBeDefined();
  });

  it("opens the existing four stream composition when a computer serves from startup", async () => {
    const { pool, serving } = await renderPoolNotificationsProvider({
      noComputer: false,
      servingPeer: "computer",
      teamServing: false,
      child: <NotificationsBell />,
    });

    expect(serving.subscribes.map(({ method }) => method).sort()).toEqual(
      [
        "agent.activity.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ].sort(),
    );
    expect(pool.subscribes).toEqual([]);
  });

  it.each([
    { localCloudFeedMinor: 1, cloudPeer: "pool" },
    { localCloudFeedMinor: 2, cloudPeer: "computer" },
  ] as const)(
    "keeps local notification lanes on the bell computer and routes the cloud feed to $cloudPeer when its cloud minor is $localCloudFeedMinor",
    async ({ localCloudFeedMinor, cloudPeer }) => {
      const { messenger, pool, remote, serving } =
        await renderPoolNotificationsProvider({
          noComputer: false,
          servingPeer: "remote",
          teamServing: false,
          localCloudFeedMinor,
          child: <NotificationsBell />,
        });

      const expectedLocalMethods = [
        "agent.activity.subscribe",
        "host.notifications.feed.subscribe",
      ];
      if (cloudPeer === "computer") {
        expectedLocalMethods.push("host.notifications.cloudFeed.subscribe");
      }
      await waitFor(() => {
        expect(serving.subscribes.map(({ method }) => method).sort()).toEqual(
          expectedLocalMethods.sort(),
        );
        expect(
          (cloudPeer === "pool" ? pool : serving).subscribes.filter(
            ({ method }) => method === "host.notifications.cloudFeed.subscribe",
          ),
        ).toHaveLength(1);
      });
      expect(remote.subscribes).toEqual([]);
      expect(
        (cloudPeer === "pool" ? serving : pool).subscribes.filter(
          ({ method }) => method === "host.notifications.cloudFeed.subscribe",
        ),
      ).toEqual([]);

      const cloudClient = cloudPeer === "pool" ? pool : serving;
      const cloudHostId =
        cloudPeer === "pool" ? poolEntry.hostId : mockLocalHostEntry.hostId;
      await viewReplicaStore.warm("user-a");
      const replicaAddress = notificationFeedReplicaAddress(
        "user-a",
        cloudHostId,
      );
      if (replicaAddress === null) {
        throw new Error("the selected cloud peer must have a replica address");
      }
      const row = cloudRow(`cloud-minor-${localCloudFeedMinor}`, 11);
      const deliveryIndex = harness.cloudArrivalCompletions.length;
      act(() =>
        emitCloudSnapshot(
          sessionFor(cloudClient, "host.notifications.cloudFeed.subscribe"),
          1,
          [row],
        ),
      );
      await awaitProviderCloudArrival(deliveryIndex);
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId(row.entryId)
        ],
      ).toBeDefined();
      await waitFor(() => {
        expect(
          viewReplicaStore
            .read(notificationFeedReplicaService, replicaAddress)
            ?.page.rows.map((storedRow) => storedRow.entryId),
        ).toEqual([row.entryId]);
      });
      fireEvent.click(screen.getByTestId("notifications-bell"));
      await screen.findByTestId("notification-title");
      fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
      await waitFor(() => {
        expect(
          messenger.calls
            .filter(
              (call) => call.method === "host.notifications.cloudFeed.markRead",
            )
            .map((call) => call.authority.endpoint.hostId),
        ).toEqual([cloudHostId]);
      });
    },
  );

  it("keeps the legacy local-only feed when partition floors and cloud feed support are missing", async () => {
    const { pool, remote, serving } = await renderPoolNotificationsProvider({
      noComputer: false,
      servingPeer: "pool",
      teamServing: false,
      cloudFeedUnavailable: true,
      legacyLocalFloors: true,
      child: <NotificationsBell />,
    });

    const localLegacyMethods = [
      "agent.activity.subscribe",
      "host.notifications.feed.subscribe",
    ].sort();
    await waitFor(() => {
      expect(serving.subscribes.map(({ method }) => method).sort()).toEqual(
        localLegacyMethods,
      );
    });
    expect(pool.subscribes).toEqual([]);
    expect(remote.subscribes).toEqual([]);

    recordRemoteCloudFeedManifest();
    act(() => publishServingPeer("remote", 2));
    await waitFor(() => {
      expect(serving.subscribes.map(({ method }) => method).sort()).toEqual(
        localLegacyMethods,
      );
    });
    expect(pool.subscribes).toEqual([]);
    expect(remote.subscribes).toEqual([]);
  });

  it("keeps every bell stream on the healthy local computer while the pool waits for another computer and after it serves", async () => {
    recordComputerNotificationsManifest(2);
    const { pool, remote, serving } = await renderPoolNotificationsProvider({
      addressableHostId: mockLocalHostEntry.hostId,
      noComputer: false,
      servingPeer: "pool",
      teamServing: false,
      child: <NotificationsBell />,
      waitForInitialOpen: false,
    });

    await waitFor(() => {
      expect({
        local: serving.subscribes.map(({ method }) => method).sort(),
        remote: remote.subscribes.map(({ method }) => method).sort(),
        pool: pool.subscribes.map(({ method }) => method).sort(),
      }).toEqual({
        local: [
          "agent.activity.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ].sort(),
        remote: [],
        pool: [],
      });
    });

    recordRemoteCloudFeedManifest();
    act(() => publishServingPeer("remote", 2));
    await waitFor(() => {
      expect({
        local: serving.subscribes.map(({ method }) => method).sort(),
        remote: remote.subscribes.map(({ method }) => method).sort(),
        pool: pool.subscribes.map(({ method }) => method).sort(),
      }).toEqual({
        local: [
          "agent.activity.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ].sort(),
        remote: [],
        pool: [],
      });
    });

    const row = cloudRow("remote-cloud-entry", 9);
    const localDeliveryIndex = harness.cloudArrivalCompletions.length;
    act(() =>
      emitCloudSnapshot(
        sessionFor(serving, "host.notifications.cloudFeed.subscribe"),
        1,
        [row],
      ),
    );
    await awaitProviderCloudArrival(localDeliveryIndex);

    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect((await screen.findByTestId("notification-title")).textContent).toBe(
      "Cloud epic",
    );
  });

  it.each(["same", "different"])(
    "keeps the pool bell across a restart with the %s computer id",
    async (computer) => {
      const { serving, pool } = await renderPoolNotificationsProvider({
        noComputer: false,
        teamServing: true,
        servingPeer: "computer",
        child: <BellAndDots />,
      });
      const bell = sessionFor(pool, "host.notifications.cloudFeed.subscribe");
      act(() => emitCloudSnapshot(bell, 1, [cloudRow("answer", 1)]));
      emitWorking(serving, "first");
      act(() => {
        restarting = true;
        for (const listener of directoryListeners) listener();
      });
      expect(openMethods(serving)).toEqual([]);
      expect(bell.closed).toBe(false);
      expect(
        screen.getByTestId("notifications-bell").getAttribute("aria-label"),
      ).toBe("Notifications, unread activity");
      expect([...getEpicAgentActivity("epic-cloud").working]).toEqual([
        "first",
      ]);
      expect(
        useAgentActivityStore.getState().byHost.get(localHostId)
          ?.connectionStatus,
      ).toBe("reconnecting");
      const replacement = new FakeStreamClient(true);
      act(() => {
        if (computer === "different") localHostId = "another-computer";
        harness.streams.set(localHostId, replacement);
        restarting = false;
        for (const listener of directoryListeners) listener();
      });
      expect([...getEpicAgentActivity("epic-cloud").working]).toEqual(
        computer === "same" ? ["first"] : [],
      );
      expect(serving.subscribes.map(({ method }) => method)).toEqual([
        "agent.activity.subscribe",
      ]);
      expect(replacement.subscribes.map(({ method }) => method)).toEqual([
        "agent.activity.subscribe",
      ]);
      if (computer === "same") emitWorking(replacement, "second");
      expect(pool.subscribes).toHaveLength(1);
      expect(bell.closed).toBe(false);
      expect(screen.getByLabelText("Unread").textContent).toBe("1");
    },
  );

  it("keeps the pool bell live while the team activity connection is replaced", async () => {
    const { serving, pool } = await renderPoolNotificationsProvider({
      noComputer: false,
      teamServing: true,
      servingPeer: "computer",
      child: <BellAndDots />,
    });
    const bell = sessionFor(pool, "host.notifications.cloudFeed.subscribe");
    act(() => emitCloudSnapshot(bell, 1, [cloudRow("answer", 1)]));
    expect(openMethods(serving)).toEqual(["agent.activity.subscribe"]);
    emitWorking(serving, "first");
    act(() => {
      harness.streams.delete(mockLocalHostEntry.hostId);
      publishServingPeer("pool", 2);
    });
    expect(openMethods(serving)).toEqual([]);
    expect(bell.closed).toBe(false);
    expect(screen.getByLabelText("Unread").textContent).toBe("1");
    const replacement = new FakeStreamClient(true);
    act(() => {
      harness.streams.set(mockLocalHostEntry.hostId, replacement);
      publishServingPeer("computer", 3);
    });
    expect(openMethods(replacement)).toEqual(["agent.activity.subscribe"]);
    emitWorking(replacement, "second");
    expect(pool.subscribes).toHaveLength(1);
    expect(bell.closed).toBe(false);
    expect(screen.getByLabelText("Unread").textContent).toBe("1");
  });

  it.each([
    { from: "team", to: "personal" },
    { from: "personal", to: "team" },
  ])(
    "keeps activity when switching from $from to $to while unverified",
    async ({ from, to }) => {
      const { serving, pool } = await renderPoolNotificationsProvider({
        noComputer: false,
        teamServing: from === "team",
        servingPeer: "computer",
        child: <BellAndDots />,
      });
      const activity = "agent.activity.subscribe";
      const feed = "host.notifications.feed.subscribe";
      const cloud = "host.notifications.cloudFeed.subscribe";
      act(() => useAuthStore.setState({ status: "unverified" }));
      expect(openMethods(serving).sort()).toEqual(
        from === "team" ? [activity] : [activity, feed],
      );
      act(() => {
        harness.teamServing = to === "team";
        for (const listener of directoryListeners) listener();
      });
      expect(openMethods(pool)).toEqual([]);
      expect(openMethods(serving).sort()).toEqual(
        to === "team" ? [activity] : [activity, feed],
      );
      expect(
        serving.subscribes.findLast(({ method }) => method === activity)
          ?.params,
      ).toEqual({ plane: "local-only" });
      act(() => useAuthStore.setState({ status: "signed-in" }));
      expect(openMethods(pool)).toEqual(to === "team" ? [cloud] : []);
      expect(openMethods(serving).sort()).toEqual(
        to === "team" ? [activity] : [activity, cloud, feed],
      );
      expect(
        serving.subscribes.findLast(({ method }) => method === activity)
          ?.params,
      ).toEqual({});
    },
  );

  it("keeps team activity local during sign-in loss and resumes both streams on regain", async () => {
    const { serving, pool } = await renderPoolNotificationsProvider({
      noComputer: false,
      teamServing: true,
      servingPeer: "computer",
      child: <NotificationsBell />,
    });
    emitWorking(serving, "first");
    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(openMethods(pool)).toEqual([]);
    expect(getEpicAgentActivity("epic-cloud").working.size).toBe(0);
    expect(openMethods(serving)).toEqual(["agent.activity.subscribe"]);
    expect(serving.subscribes.at(-1)?.params).toEqual({ plane: "local-only" });
    act(() => useAuthStore.setState({ status: "signed-in" }));
    expect(openMethods(pool)).toEqual([
      "host.notifications.cloudFeed.subscribe",
    ]);
    expect(openMethods(serving)).toEqual(["agent.activity.subscribe"]);
    expect(serving.subscribes.at(-1)?.params).toEqual({});
  });

  it("does not ask the team computer for indicators while the cloud feed is unavailable", async () => {
    const { messenger, serving } = await renderPoolNotificationsProvider({
      noComputer: false,
      servingPeer: "computer",
      teamServing: true,
      cloudFeedUnavailable: true,
      waitForInitialOpen: false,
      child: <BellAndDots />,
    });
    expect(
      screen.getByTestId("notifications-bell").getAttribute("aria-label"),
    ).toBe("Notifications, status unavailable");
    expect(
      messenger.calls.filter((call) =>
        call.method.startsWith("host.notifications."),
      ),
    ).toEqual([]);
    expect(serving.subscribes.map(({ method }) => method)).toEqual([
      "agent.activity.subscribe",
    ]);
  });

  it("keeps the personal bell working offline without a registry owner", async () => {
    const { serving, pool } = await renderPoolNotificationsProvider({
      noComputer: false,
      teamServing: null,
      servingPeer: "computer",
      legacyLocalFloors: true,
      cloudFeedUnavailable: true,
      waitForInitialOpen: false,
      child: <NotificationsBell />,
    });
    const feed = sessionFor(serving, "host.notifications.feed.subscribe");
    act(() =>
      feed.emit(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          attention: { entries: [], nextCursor: null },
          recent: { entries: [cloudRow("offline", 1).entry], nextCursor: null },
          summary: { unreadCount: 1, attentionCount: 0 },
        },
        null,
      ),
    );
    expect(pool.subscribes).toEqual([]);
    expect(
      screen.getByTestId("notifications-bell").getAttribute("aria-label"),
    ).toBe("Notifications, unread activity");
  });

  it("recovers on the pool when a refused computer's owner resolves to a team", async () => {
    const { serving, pool } = await renderPoolNotificationsProvider({
      noComputer: false,
      teamServing: null,
      servingPeer: "computer",
      legacyLocalFloors: true,
      waitForInitialOpen: false,
      child: <BellAndDots />,
    });
    const feed = sessionFor(serving, "host.notifications.feed.subscribe");
    act(() => feed.emitClosed(fatalClose("INCOMPATIBLE")));
    expect(useHostNotificationsStore.getState().refusedFeedClientId).toBe(
      serving.instanceId,
    );
    expect(pool.subscribes).toEqual([]);
    act(() => {
      harness.teamServing = true;
      for (const listener of directoryListeners) listener();
    });
    const session = sessionFor(pool, "host.notifications.cloudFeed.subscribe");
    act(() => emitCloudSnapshot(session, 1, [cloudRow("answer", 1)]));
    expect(
      screen.getByTestId("notifications-bell").getAttribute("aria-label"),
    ).toBe("Notifications, unread activity");
    expect(screen.getByLabelText("Unread").textContent).toBe("1");
    expect(screen.getByText("History dot")).toBeDefined();
  });

  it("counts team and personal notifications once when both computers are open", async () => {
    const { serving, pool, remote, messenger } =
      await renderPoolNotificationsProvider({
        noComputer: false,
        teamServing: true,
        servingPeer: "remote",
        child: <BellAndDots />,
      });
    expect(serving.subscribes.map(({ method }) => method)).toEqual([
      "agent.activity.subscribe",
    ]);
    expect(remote.subscribes).toEqual([]);
    expect(pool.subscribes).toHaveLength(1);
    const session = sessionFor(pool, "host.notifications.cloudFeed.subscribe");
    act(() =>
      emitCloudSnapshot(session, 1, [
        cloudRow("team", 1),
        { ...cloudRow("personal", 2), originHostId: REMOTE_PERSONAL_HOST_ID },
      ]),
    );
    expect(screen.getByLabelText("Unread").textContent).toBe("2");
    expect(screen.getByText("History dot")).toBeDefined();
    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect(await screen.findAllByTestId("notification-title")).toHaveLength(2);
    expect(
      messenger.calls.filter((call) =>
        call.method.startsWith("host.notifications."),
      ),
    ).toEqual([]);
  });

  it("replaces the bell feeds when the same computer moves to a team and back", async () => {
    const { serving, pool } = await renderPoolNotificationsProvider({
      noComputer: false,
      servingPeer: "computer",
      teamServing: false,
      child: <BellAndDots />,
    });
    const method = "host.notifications.cloudFeed.subscribe";
    const original = sessionFor(serving, method);
    expect(
      openMethods(serving).filter(
        (method) => method === "agent.activity.subscribe",
      ),
    ).toHaveLength(1);
    act(() => emitCloudSnapshot(original, 1, [cloudRow("first", 1)]));
    expect(screen.getByLabelText("Unread").textContent).toBe("1");
    act(() => {
      harness.teamServing = true;
      for (const listener of directoryListeners) listener();
    });
    expect(openMethods(serving)).toEqual(["agent.activity.subscribe"]);
    const pooled = sessionFor(pool, method);
    act(() => emitCloudSnapshot(pooled, 2, [cloudRow("second", 2)]));
    expect(screen.getByLabelText("Unread").textContent).toBe("1");
    expect(Object.keys(useCloudNotificationsStore.getState().rows)).toEqual([
      cloudNotificationFeedId("second"),
    ]);
    emitWorking(serving, "team-chat");
    act(() => {
      harness.teamServing = false;
      for (const listener of directoryListeners) listener();
    });
    expect(getEpicAgentActivity("epic-cloud").working.size).toBe(0);
    expect(pooled.closed).toBe(true);
    expect(
      openMethods(serving).filter(
        (method) => method === "agent.activity.subscribe",
      ),
    ).toHaveLength(1);
    const reopened = serving.subscribes.findLastIndex(
      (subscription) => subscription.method === method,
    );
    expect(serving.sessions[reopened]).not.toBe(original);
    act(() =>
      emitCloudSnapshot(serving.sessions[reopened], 3, [cloudRow("third", 3)]),
    );
    expect(screen.getByLabelText("Unread").textContent).toBe("1");
    expect(Object.keys(useCloudNotificationsStore.getState().rows)).toEqual([
      cloudNotificationFeedId("third"),
    ]);
  });

  it.each([false, true])(
    "opens only the pool feed for a team computer (relay only %s)",
    async (relayOnly) => {
      const { messenger, pool, serving } =
        await renderPoolNotificationsProvider({
          noComputer: relayOnly,
          addressableHostId: mockLocalHostEntry.hostId,
          servingPeer: "computer",
          teamServing: true,
          legacyLocalFloors: true,
          waitForInitialOpen: false,
          child: <BellAndDots />,
        });
      expect(serving.subscribes.map(({ method }) => method)).toEqual([
        "agent.activity.subscribe",
      ]);
      expect(pool.subscribes.map(({ method }) => method)).toEqual([
        "host.notifications.cloudFeed.subscribe",
      ]);
      act(() =>
        emitCloudSnapshot(
          sessionFor(pool, "host.notifications.cloudFeed.subscribe"),
          1,
          [cloudRow("answer", 1)],
        ),
      );
      expect(screen.getByLabelText("Unread").textContent).toBe("1");
      expect(
        screen.getByTestId("notifications-bell").getAttribute("aria-label"),
      ).toBe("Notifications, unread activity");
      expect(screen.getByText("Task dot")).toBeDefined();
      expect(screen.getByText("Chat dot")).toBeDefined();
      expect(screen.getByText("History dot")).toBeDefined();
      expect(
        messenger.calls.filter((call) =>
          call.method.startsWith("host.notifications."),
        ),
      ).toEqual([]);
    },
  );

  it("keeps the team-serving peer's cloud bell feed and mark-read on the pool", async () => {
    const { messenger, pool, serving } = await renderPoolNotificationsProvider({
      noComputer: false,
      servingPeer: "computer",
      teamServing: true,
      child: <NotificationsBell />,
    });
    expect(teamComputerEntry.owner).toEqual({
      kind: "team",
      id: "team-1",
      name: "Team",
    });
    expect(accountWideManifestFixtures().current.size).toBe(18);
    expect(
      pool.subscribes.filter(
        ({ method }) => method === "host.notifications.cloudFeed.subscribe",
      ),
    ).toHaveLength(1);
    expect(
      serving.subscribes.filter(
        ({ method }) => method === "host.notifications.cloudFeed.subscribe",
      ),
    ).toEqual([]);

    const row = cloudRow("team-cloud-entry", 9);
    act(() =>
      emitCloudSnapshot(
        sessionFor(pool, "host.notifications.cloudFeed.subscribe"),
        1,
        [row],
      ),
    );
    fireEvent.click(screen.getByTestId("notifications-bell"));
    expect((await screen.findByTestId("notification-title")).textContent).toBe(
      "Cloud epic",
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "host.notifications.cloudFeed.markRead",
        ),
      ).toHaveLength(1);
    });
    expect(
      messenger.calls
        .filter(
          (call) => call.method === "host.notifications.cloudFeed.markRead",
        )
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([poolEntry.hostId]);
  });

  it.each([
    "agent.activity.subscribe",
    "host.notifications.feed.subscribe",
  ] as const)(
    "does not revalidate sign-in when serving-host %s closes",
    async (method) => {
      const { serving } = await renderPoolNotificationsProvider({
        noComputer: false,
        servingPeer: null,
        teamServing: false,
        child: <div />,
      });
      act(() => {
        sessionFor(serving, method).emitClosed(fatalClose("UNAUTHORIZED"));
      });
      expect(mockAuth.revalidateCurrentContext).not.toHaveBeenCalled();
    },
  );
});
