import {
  Profiler,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateRequest,
  HostNotificationsIndicatorStateResponse,
  HostNotificationsCopyDeltaFrameV19,
} from "@traycer/protocol/host/notifications/contracts";
import { HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP } from "@traycer/protocol/host/notifications/contracts";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  useNotificationIndicatorsSnapshot,
  useNotificationIndicatorsSelector,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import { ChatIndicatorAttestedContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { queryKeys, notificationsQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  __resetHostNotificationsStoreForTests,
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";
import { useNotificationIndicatorsWithFreshness } from "@/hooks/notifications/use-notification-indicators-query";
import { useHostNotificationIndicators } from "@/hooks/notifications/use-host-notification-indicators-query";
import { IndicatorVisibilityContext } from "@/components/notifications/indicator-visibility-context";
import { indicatorRequests } from "@/hooks/notifications/indicator-query-utils";

/**
 * The multi-host indicator fan-out, driven through real `HostClient`s over
 * `MockHostMessenger` so "which host was asked about which chat" is OBSERVED on
 * the wire rather than asserted against a spy's shape.
 *
 * Only the client resolver is stubbed - `useHostClientForHostId` reaches the
 * live host runtime binding, which no provider publishes in jsdom.
 */

const HOST_A = mockLocalHostEntry.hostId;
const HOST_B = mockRemoteHostEntry.hostId;
type CopyDeltaRow = HostNotificationsCopyDeltaFrameV19["rows"][number];

const clientsByHostId = vi.hoisted((): { value: Map<string, unknown> } => ({
  value: new Map(),
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => ({
      hostClient: {
        createRequesterForHostId: (hostId: string) =>
          clientsByHostId.value.get(hostId) ?? null,
      },
    }),
  };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const directory = () => [...clientsByHostId.value.keys()].map(entryForHostId);
  return {
    ...actual,
    useHostDirectoryReading: () => ({ entries: directory(), loading: false }),
    useHostDirectoryReadingWhen: () => ({
      entries: directory(),
      loading: false,
    }),
  };
});
const feedMode = vi.hoisted((): { value: "local" | "cloud" } => ({
  value: "local",
}));
const indicatorReadBehavior = vi.hoisted(() => ({
  hostId: null as string | null,
  mode: "normal" as "normal" | "pending" | "failed",
}));
const hiddenWork = { selectorReads: 0 };
const groupScopes = vi.fn(chatIndicatorHostScopes);

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : (clientsByHostId.value.get(hostId) ?? null),
  useHostClientForHostIdWhen: (hostId: string | null, visible: boolean) =>
    !visible || hostId === null
      ? null
      : (clientsByHostId.value.get(hostId) ?? null),
}));

const servingHost = vi.hoisted((): { value: string | null } => ({
  value: null,
}));

vi.mock("@/hooks/host/use-notifications-serving-host-entry", () => ({
  useNotificationsServingHostId: () => servingHost.value,
  useNotificationsServingHostIdWhen: (visible: boolean) =>
    visible ? servingHost.value : null,
}));

vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  // Spread the real module: production reads the PARTITIONED_* floor constants
  // from here, and a factory that returns only the two hooks makes every one of
  // them a missing export - which surfaces as a failed RPC, not as a mock error.
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  return {
    ...actual,
    useNotificationFeedMode: () => feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

interface HostStub {
  /** Every chat id set this host was actually ASKED about, in order. */
  readonly asked: string[][];
}

interface Harness {
  readonly queryClient: QueryClient;
  readonly hosts: Map<string, HostStub>;
}

function lit(
  flags: Partial<HostNotificationsIndicatorState>,
): HostNotificationsIndicatorState {
  return {
    pendingApproval: false,
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: false,
    unreadDone: false,
    unreadCount: 0,
    ...flags,
  };
}

/**
 * A host that answers ONLY about chats it owns - which is what the real RPC
 * does, since it is computed over that host's own SQLite rows. A host asked
 * about someone else's chat returns nothing for it.
 */
type OwnedIndicatorRows = ReadonlyArray<
  readonly [string, Record<string, HostNotificationsIndicatorState>]
>;

function entryForHostId(hostId: string) {
  if (hostId === HOST_A) return mockLocalHostEntry;
  if (hostId === HOST_B) return mockRemoteHostEntry;
  return { ...mockRemoteHostEntry, hostId };
}

function createHarness(ownedEntries: OwnedIndicatorRows): Harness {
  return createHarnessForHosts(ownedEntries, [HOST_A, HOST_B]);
}

function createHarnessForHosts(
  ownedEntries: OwnedIndicatorRows,
  hostIds: ReadonlyArray<string>,
): Harness {
  const owned = new Map<
    string,
    Record<string, HostNotificationsIndicatorState>
  >(ownedEntries);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    mutations: { retry: false },
  });
  const hosts = new Map<string, HostStub>();
  clientsByHostId.value = new Map();
  let requestId = 0;
  const entries = hostIds.map(entryForHostId);
  for (const entry of entries) {
    const stub: HostStub = { asked: [] };
    const rows = owned.get(entry.hostId) ?? {};
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => {
          requestId += 1;
          return `request-${String(requestId)}`;
        },
        handlers: {
          "host.notifications.indicatorState": (
            params: HostNotificationsIndicatorStateRequest,
          ) => {
            stub.asked.push([...params.chatIds]);
            if (
              indicatorReadBehavior.hostId === entry.hostId &&
              indicatorReadBehavior.mode === "pending"
            ) {
              return new Promise<HostNotificationsIndicatorStateResponse>(
                () => undefined,
              );
            }
            if (
              indicatorReadBehavior.hostId === entry.hostId &&
              indicatorReadBehavior.mode === "failed"
            ) {
              throw new Error("indicatorState unavailable");
            }
            const chats: Record<string, HostNotificationsIndicatorState> = {};
            for (const chatId of params.chatIds) {
              if (Object.hasOwn(rows, chatId)) chats[chatId] = rows[chatId];
            }
            return { epics: {}, chats, complete: true };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    hosts.set(entry.hostId, stub);
    clientsByHostId.value.set(entry.hostId, spine.createRequester(entry));
  }
  useAuthStore.setState({
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
  return { queryClient, hosts };
}

/**
 * One tab's indicator read, host-qualified end to end: the probe reads with
 * its tab's bound host (the same `originHostId` a real host-bound tab icon
 * passes), and its key and test id carry the host too - `chatId` is
 * host-minted, so two tabs can legitimately share one under different hosts
 * and a chatId-only key would collide in that exact test.
 */
function Probe(props: {
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const state = useSurfaceNotificationIndicatorState(
    {
      epicId: "epic-1",
      chatId: props.chatId,
    },
    props.hostId,
  );
  return (
    <span data-testid={`probe-${props.hostId}-${props.chatId}`}>
      {[
        state.pendingFork ? "fork" : "",
        state.pendingApproval ? "approval" : "",
        state.unreadFailure ? "failure" : "",
      ]
        .filter((flag) => flag.length > 0)
        .join(",")}
    </span>
  );
}

function HiddenSelectorProbe(): ReactNode {
  const pendingFork = useNotificationIndicatorsSelector((indicators) => {
    hiddenWork.selectorReads += 1;
    if (!Object.hasOwn(indicators.chats, "retained-chat-0")) return false;
    return indicators.chats["retained-chat-0"].pendingFork;
  }, Object.is);
  return (
    <span data-testid="hidden-selector-probe">
      {pendingFork ? "fork" : "none"}
    </span>
  );
}

function HostScopeSurface(props: {
  readonly client: QueryClient;
  readonly visible: boolean;
  readonly tabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>;
  readonly children: ReactNode;
}): ReactNode {
  const scopes = useMemo(() => {
    if (!props.visible) return [];
    return groupScopes(props.tabs);
  }, [props.visible, props.tabs]);
  return (
    <QueryClientProvider client={props.client}>
      <IndicatorVisibilityContext.Provider value={props.visible}>
        <ChatIndicatorHostScopes freshnessMode="base" scopes={scopes}>
          <HiddenSelectorProbe />
          {props.children}
        </ChatIndicatorHostScopes>
      </IndicatorVisibilityContext.Provider>
    </QueryClientProvider>
  );
}

function AttestedProbe(props: {
  readonly testId: string;
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const attested = useContext(ChatIndicatorAttestedContext);
  const state = attested.byOriginHostId?.[props.hostId]?.chats[props.chatId];
  return (
    <span data-testid={props.testId}>
      {state?.unreadFailure ? "failure" : "none"}
    </span>
  );
}

function HostPositiveProbe(props: {
  readonly testId: string;
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const indicators = useNotificationIndicatorsWithFreshness({
    hostId: props.hostId,
    epicIds: [],
    chatIds: [props.chatId],
    enabled: true,
  });
  const state =
    indicators.hostPositiveIndicators.byOriginHostId?.[props.hostId]?.chats[
      props.chatId
    ];
  return (
    <span data-testid={props.testId}>
      {state?.unreadFailure ? "failure" : "none"}
    </span>
  );
}

function SingleHostQueryProbe(props: {
  readonly hostId: string;
  readonly chatId: string;
}): ReactNode {
  const result = useHostNotificationIndicators({
    hostId: props.hostId,
    epicIds: [],
    chatIds: [props.chatId],
    enabled: true,
    freshnessMode: "base",
  });
  const displayed = result.displayData;
  return (
    <span data-testid="single-query">
      {displayed.chats[props.chatId]?.pendingFork ? "fork" : "none"}
    </span>
  );
}

class NegotiatedCopyDeltaClient extends FakeStreamClient {
  override getMethodSchemaVersion(): SchemaVersion {
    return { major: 1, minor: 9 };
  }
}

function openCopyDeltaStream(
  kind: "notificationHost" | "otherOrigin",
  hostId: string,
  rows: ReadonlyArray<CopyDeltaRow>,
): () => void {
  const client = new NegotiatedCopyDeltaClient(true);
  const lane: HostNotificationsCloudLane = {
    serving: () => false,
    copyVersion: () => 7,
    subscribe: () => () => undefined,
  };
  const close = openHostNotificationsStream(
    createHostReconnectEngine(),
    client,
    null,
    {
      windowId: `indicator-delta-${hostId}`,
      now: () => 123,
      displayChannelEmission: () => undefined,
      onFeedFrame: () => undefined,
      onPresenceChanged: () => undefined,
      onStreamOpened: () => undefined,
      cloudLane: lane,
      role:
        kind === "otherOrigin"
          ? { kind, hostId, onNotServed: () => undefined }
          : { kind, hostId },
    },
  );
  client.sessions[0].emit(
    {
      kind: "copyDelta",
      hasBinaryPayload: false,
      rows: [...rows],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    },
    null,
  );
  return close;
}

function deltaFailure(id: string, chatId: string): CopyDeltaRow {
  return {
    id,
    updatedAt: 20,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "failure",
    outcome: "errored",
    epicId: "epic-1",
    chatId,
    payload: { kind: "chat", epicId: "epic-1", chatId, outcome: "errored" },
  };
}

function resolvedApprovalRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly chatId: string;
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `approval.requested:${input.chatId}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: null,
      kind: "approval.requested",
      sourceRef: input.entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: 1_200,
      epicId: "epic-1",
      chatId: input.chatId,
      payload: {
        kind: "approval",
        epicId: "epic-1",
        chatId: input.chatId,
        approvalId: input.entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function EpicProbe(): ReactNode {
  const state = useSurfaceNotificationIndicatorState(
    { epicId: "epic-1" },
    null,
  );
  return (
    <span data-testid="probe-epic-1">{state.unreadDone ? "done" : ""}</span>
  );
}

/** The inherited epic's unread count as the aggregate holds it. */
function EpicCountProbe(): ReactNode {
  const indicators = useNotificationIndicatorsSnapshot();
  return (
    <span data-testid="probe-epic-1-count">
      {String(indicators.epics["epic-1"].unreadCount)}
    </span>
  );
}

function renderStrip(
  harness: Harness,
  tabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
  onCommit: (() => void) | undefined,
): void {
  render(
    createElement(
      QueryClientProvider,
      { client: harness.queryClient },
      <Profiler id="chat-indicators" onRender={() => onCommit?.()}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          {tabs.map((tab) => (
            <Probe
              key={`${tab.hostId}:${tab.chatId}`}
              hostId={tab.hostId}
              chatId={tab.chatId}
            />
          ))}
        </ChatIndicatorHostScopes>
      </Profiler>,
    ),
  );
}

function renderDefaultStrip(
  harness: Harness,
  tabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
): void {
  renderStrip(harness, tabs, undefined);
}

function primeChatQueries(
  queryClient: QueryClient,
  hostId: string,
  chatIds: ReadonlyArray<string>,
): void {
  for (const params of indicatorRequests([], chatIds, {}, undefined)) {
    queryClient.setQueryData(
      [
        ...queryKeys.hostMethod(
          hostId,
          "host.notifications.indicatorState",
          params,
        ),
        notificationsQueryKeys.indicatorIdentity("user-a"),
      ],
      {
        epics: {},
        chats: Object.fromEntries(
          params.chatIds.map((chatId) => [chatId, lit({})]),
        ),
        complete: true,
      },
    );
  }
}

function renderSparseStrip(
  harness: Harness,
  allTabs: ReadonlyArray<{ readonly hostId: string; readonly chatId: string }>,
  visibleTabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>,
  onCommit: () => void,
): void {
  render(
    createElement(
      QueryClientProvider,
      { client: harness.queryClient },
      <Profiler id="chat-indicators-large" onRender={() => onCommit()}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(allTabs)}
        >
          {visibleTabs.map((tab) => (
            <Probe
              key={`${tab.hostId}:${tab.chatId}`}
              hostId={tab.hostId}
              chatId={tab.chatId}
            />
          ))}
        </ChatIndicatorHostScopes>
      </Profiler>,
    ),
  );
}

/**
 * An unread, unresolved approval the cloud snapshot attributes to `originHostId`
 * - the row a cloud-mode probe must light `pendingApproval` from.
 */
function cloudApprovalRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly chatId: string;
  readonly epicId?: string;
}): HostNotificationsCloudFeedRow {
  const epicId = input.epicId ?? "epic-1";
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `approval.requested:${input.chatId}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: null,
      kind: "approval.requested",
      sourceRef: input.entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId,
      chatId: input.chatId,
      payload: {
        kind: "approval",
        epicId,
        chatId: input.chatId,
        approvalId: input.entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

afterEach(() => {
  cleanup();
  feedMode.value = "local";
  servingHost.value = null;
  clientsByHostId.value = new Map();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
  __resetHostNotificationsStoreForTests();
  indicatorReadBehavior.hostId = null;
  indicatorReadBehavior.mode = "normal";
  useSelectionAuthorityStore.setState({ leases: [] });
  resetNegotiatedManifests();
});

describe("ChatIndicatorHostScopes", () => {
  it("reuses one cache entry when a single-host observer and fleet batch ask the same request", async () => {
    const harness = createHarness([
      [HOST_A, { "shared-chat": lit({ pendingFork: true }) }],
    ]);
    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_A, chatId: "shared-chat" },
          ])}
        >
          <Probe hostId={HOST_A} chatId="shared-chat" />
          <SingleHostQueryProbe hostId={HOST_A} chatId="shared-chat" />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["shared-chat"]]);
      expect(
        screen.getByTestId(`probe-${HOST_A}-shared-chat`).textContent,
      ).toBe("fork");
      expect(screen.getByTestId("single-query").textContent).toBe("fork");
    });
  });

  it("updates the top host row across a 100-host surface without a React depth error", async () => {
    const hostIds = Array.from(
      { length: 100 },
      (_unused, index) => `scale-host-${String(index)}`,
    );
    const tabs = Array.from({ length: 8560 }, (_unused, index) => ({
      hostId: hostIds[index % hostIds.length],
      chatId: `scale-chat-${String(index)}`,
    }));
    const visibleTabs = hostIds
      .map((hostId) => tabs.find((tab) => tab.hostId === hostId))
      .filter((tab) => tab !== undefined);
    const harness = createHarnessForHosts([], hostIds);
    for (const hostId of hostIds) {
      primeChatQueries(
        harness.queryClient,
        hostId,
        tabs.filter((tab) => tab.hostId === hostId).map((tab) => tab.chatId),
      );
    }
    renderSparseStrip(harness, tabs, visibleTabs, () => undefined);

    await waitFor(() => {
      expect(
        screen.getByTestId(`probe-${hostIds[0]}-${visibleTabs[0].chatId}`)
          .textContent,
      ).toBe("");
    });
    const firstHostChats = tabs
      .filter((tab) => tab.hostId === hostIds[0])
      .map((tab) => tab.chatId)
      .sort((left, right) => left.localeCompare(right));
    const params = { epicIds: [], chatIds: firstHostChats };
    act(() => {
      harness.queryClient.setQueryData(
        [
          ...queryKeys.hostMethod(
            hostIds[0],
            "host.notifications.indicatorState",
            params,
          ),
          notificationsQueryKeys.indicatorIdentity("user-a"),
        ],
        {
          epics: {},
          chats: {
            ...Object.fromEntries(
              firstHostChats.map((chatId) => [chatId, lit({})]),
            ),
            [visibleTabs[0].chatId]: lit({ pendingFork: true }),
          },
          complete: true,
        },
      );
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`probe-${hostIds[0]}-${visibleTabs[0].chatId}`)
          .textContent,
      ).toBe("fork");
    });
  });

  it("retains and reveals coherent dots through a hidden 5-to-48-to-5 host transition", async () => {
    hiddenWork.selectorReads = 0;
    groupScopes.mockClear();
    const visibleHostIds = Array.from(
      { length: 5 },
      (_unused, index) => `retained-host-${String(index)}`,
    );
    const hiddenHostIds = Array.from(
      { length: 48 },
      (_unused, index) => `retained-host-${String(index)}`,
    );
    const visibleTabs = visibleHostIds.map((hostId, index) => ({
      hostId,
      chatId: `retained-chat-${String(index)}`,
    }));
    const hiddenTabs = hiddenHostIds.map((hostId, index) => ({
      hostId,
      chatId: `retained-chat-${String(index)}`,
    }));
    const harness = createHarnessForHosts(
      [
        [
          visibleHostIds[0],
          { [visibleTabs[0].chatId]: lit({ pendingFork: true }) },
        ],
      ],
      visibleHostIds,
    );
    const tree = (visible: boolean, tabs: typeof visibleTabs) => (
      <HostScopeSurface
        client={harness.queryClient}
        visible={visible}
        tabs={tabs}
      >
        {tabs.map((tab) => (
          <Probe key={`${tab.hostId}:${tab.chatId}`} {...tab} />
        ))}
      </HostScopeSurface>
    );
    const view = render(tree(true, visibleTabs));
    expect(groupScopes).toHaveBeenCalledTimes(1);
    expect(groupScopes.mock.results[0]?.value).toEqual(
      chatIndicatorHostScopes(visibleTabs),
    );
    await waitFor(() => {
      expect(harness.hosts.get(visibleHostIds[0])?.asked).toEqual([
        [visibleTabs[0].chatId],
      ]);
      expect(
        screen.getByTestId(
          `probe-${visibleHostIds[0]}-${visibleTabs[0].chatId}`,
        ).textContent,
      ).toBe("fork");
    });
    const hostReadsBeforeHide = [...harness.hosts.values()].reduce(
      (count, host) => count + host.asked.length,
      0,
    );

    view.rerender(tree(false, hiddenTabs));
    expect(
      screen.getByTestId(`probe-${visibleHostIds[0]}-${visibleTabs[0].chatId}`)
        .textContent,
    ).toBe("fork");
    expect(harness.queryClient.isFetching()).toBe(0);
    expect(
      [...harness.queryClient.getQueryCache().getAll()].every(
        (query) => query.getObserversCount() === 0,
      ),
    ).toBe(true);
    expect(
      [...harness.hosts.values()].reduce(
        (count, host) => count + host.asked.length,
        0,
      ),
    ).toBe(hostReadsBeforeHide);
    const selectorReadsAfterHide = hiddenWork.selectorReads;
    const groupingCallsAfterHide = groupScopes.mock.calls.length;
    const firstParams = { epicIds: [], chatIds: [visibleTabs[0].chatId] };
    act(() => {
      harness.queryClient.setQueryData(
        [
          ...queryKeys.hostMethod(
            visibleHostIds[0],
            "host.notifications.indicatorState",
            firstParams,
          ),
          notificationsQueryKeys.indicatorIdentity("user-a"),
        ],
        {
          epics: {},
          chats: { [visibleTabs[0].chatId]: lit({ pendingApproval: true }) },
          complete: true,
        },
      );
    });
    expect(hiddenWork.selectorReads).toBe(selectorReadsAfterHide);
    expect(groupScopes.mock.calls).toHaveLength(groupingCallsAfterHide);
    expect(harness.queryClient.isFetching()).toBe(0);
    expect(
      [...harness.hosts.values()].reduce(
        (count, host) => count + host.asked.length,
        0,
      ),
    ).toBe(hostReadsBeforeHide);
    expect(
      screen.getByTestId(`probe-${visibleHostIds[0]}-${visibleTabs[0].chatId}`)
        .textContent,
    ).toBe("fork");

    view.rerender(tree(true, visibleTabs));
    await waitFor(() => {
      expect(
        screen.getByTestId(
          `probe-${visibleHostIds[0]}-${visibleTabs[0].chatId}`,
        ).textContent,
      ).toBe("approval");
      for (const tab of visibleTabs.slice(1)) {
        expect(
          screen.getByTestId(`probe-${tab.hostId}-${tab.chatId}`).textContent,
        ).toBe("");
      }
    });
  });

  it("commits the same real host-layer update count at 1, 52, and 500 hosts", async () => {
    const commitsBySize: number[] = [];
    for (const count of [1, 52, 500]) {
      const hostIds = Array.from(
        { length: count },
        (_unused, index) => `commit-host-${String(index)}`,
      );
      const tabs = Array.from({ length: 8560 }, (_unused, index) => ({
        hostId: hostIds[index % hostIds.length],
        chatId: `commit-chat-${String(index)}`,
      }));
      const visibleTabs = hostIds
        .map((hostId) => tabs.find((tab) => tab.hostId === hostId))
        .filter((tab) => tab !== undefined);
      const harness = createHarnessForHosts([], hostIds);
      for (const hostId of hostIds) {
        primeChatQueries(
          harness.queryClient,
          hostId,
          tabs.filter((tab) => tab.hostId === hostId).map((tab) => tab.chatId),
        );
      }
      const commits: number[] = [];
      renderSparseStrip(harness, tabs, visibleTabs, () => commits.push(1));
      const before = commits.length;
      const firstHostChats = tabs
        .filter((tab) => tab.hostId === hostIds[0])
        .map((tab) => tab.chatId)
        .sort((left, right) => left.localeCompare(right));
      const params = {
        epicIds: [],
        chatIds: firstHostChats.slice(
          0,
          HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
        ),
      };
      harness.queryClient.setQueryData(
        [
          ...queryKeys.hostMethod(
            tabs[0].hostId,
            "host.notifications.indicatorState",
            params,
          ),
          notificationsQueryKeys.indicatorIdentity("user-a"),
        ],
        {
          epics: {},
          chats: {
            ...Object.fromEntries(
              firstHostChats.map((chatId) => [chatId, lit({})]),
            ),
            [visibleTabs[0].chatId]: lit({ pendingFork: true }),
          },
          complete: true,
        },
      );
      await waitFor(() => {
        expect(
          screen.getByTestId(
            `probe-${visibleTabs[0].hostId}-${visibleTabs[0].chatId}`,
          ).textContent,
        ).toBe("fork");
      });
      commitsBySize.push(commits.length - before);
      cleanup();
    }
    expect(commitsBySize).toEqual([
      commitsBySize[0],
      commitsBySize[0],
      commitsBySize[0],
    ]);
  });

  it("lights a cross-host tab's pendingFork from the host that actually owns it", async () => {
    feedMode.value = "cloud";
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingFork: true }) }],
      [HOST_B, { "chat-b": lit({ pendingFork: true }) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    // Host B is not the app-wide active host. Before the partition it was
    // never asked, so `chat-b` could not light whatever its own host knew.
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "fork",
      );
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "fork",
      );
    });
  });

  it("asks each host only about the chats bound to it", async () => {
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
    });
  });

  it("does not let one host light a tab bound to another that shares its host-minted id", async () => {
    const harness = createHarness([
      // Both hosts have a chat called `shared` - `chatId` is host-minted and
      // not unique across hosts. Only host A's is lit, and BOTH tabs are on
      // screen at once: the collision is only real when the two same-id tabs
      // render together, and each probe must read its own host's answer.
      [HOST_A, { shared: lit({ pendingApproval: true }) }],
      [HOST_B, { shared: lit({}) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "shared" },
      { hostId: HOST_B, chatId: "shared" },
    ]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["shared"]]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["shared"]]);
    });
    // Host A's flag lights host A's tab and ONLY host A's tab - the same-id
    // tab bound to host B stays dark even though the aggregate map now holds
    // an OR of both answers under this one chatId.
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-shared`).textContent).toBe(
        "approval",
      );
    });
    expect(screen.getByTestId(`probe-${HOST_B}-shared`).textContent).toBe("");
  });

  it("preserves inherited epic indicators while adding scoped chat indicators", async () => {
    feedMode.value = "cloud";
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingFork: true }) }],
    ]);
    const inheritedEpic = lit({ unreadDone: true, unreadCount: 2 });
    const inherited: SurfaceNotificationIndicators = {
      epics: { "epic-1": inheritedEpic },
      chats: {},
      byOriginHostId: {
        [HOST_A]: { epics: { "epic-1": inheritedEpic }, chats: {} },
      },
    };

    render(
      <QueryClientProvider client={harness.queryClient}>
        <NotificationIndicatorsProvider indicators={inherited}>
          <ChatIndicatorHostScopes
            freshnessMode="base"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_A, chatId: "chat-a" },
            ])}
          >
            <EpicProbe />
            <EpicCountProbe />
            <Probe hostId={HOST_A} chatId="chat-a" />
          </ChatIndicatorHostScopes>
        </NotificationIndicatorsProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("probe-epic-1").textContent).toBe("done");
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "fork",
      );
    });
    // The host answered its whole origin, but only about the chat: the epic it
    // was not asked about keeps the count it was inherited with.
    expect(screen.getByTestId("probe-epic-1-count").textContent).toBe("2");
  });

  it("lights a host-bound tab from the cloud row its host produced, in that host's bucket", async () => {
    // A host-bound probe reads its host's BUCKET (`byOriginHostId`), never the
    // aggregate. RED before the fix: the cloud base folded the snapshot's rows
    // into the aggregate only and inherited the (empty) buckets, so a cloud
    // row for HOST_B's chat lit nothing on HOST_B's tab - and the host layer
    // below could not supply it either, since it folds only the `home: local`
    // partition, which by construction excludes a cloud-homed row.
    feedMode.value = "cloud";
    useCloudNotificationsStore.setState({
      rows: {
        "entry-b": cloudApprovalRow({
          entryId: "entry-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      },
    });
    const harness = createHarness([]);

    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });

  it("keeps host B's dot on the resolved copy after its delta slice drops", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);
    const resolved = resolvedApprovalRow({
      entryId: "resolved-copy-b",
      originHostId: HOST_B,
      chatId: "chat-b",
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [resolved],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const close = openCopyDeltaStream("otherOrigin", HOST_B, []);
    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
    });

    act(() => {
      useHostNotificationsStore.getState().dropOrigin(HOST_B);
    });
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");
    });

    act(() => {
      useHostNotificationsStore.getState().forgetDeltaOrigins();
    });
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
    close();
  });

  it("keeps a host with no 1.9 report on the released indicator path", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        resolvedApprovalRow({
          entryId: "resolved-copy-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      ],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
    expect(
      useHostNotificationsStore.getState().deltaOriginIds,
    ).not.toHaveProperty(HOST_B);
  });

  it.each(["pending", "failed"] as const)(
    "attests host B's delta failure to Bot Activity while its indicator read is %s",
    async (mode) => {
      feedMode.value = "cloud";
      servingHost.value = HOST_A;
      indicatorReadBehavior.hostId = HOST_B;
      indicatorReadBehavior.mode = mode;
      const harness = createHarness([]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 7,
      });
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      const close = openCopyDeltaStream("otherOrigin", HOST_B, [
        deltaFailure("failure-b", "chat-b"),
      ]);

      render(
        <QueryClientProvider client={harness.queryClient}>
          <ChatIndicatorHostScopes
            freshnessMode="activity"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_B, chatId: "chat-b" },
            ])}
          >
            <Probe hostId={HOST_B} chatId="chat-b" />
            <AttestedProbe
              testId="attested-b"
              hostId={HOST_B}
              chatId="chat-b"
            />
            <HostPositiveProbe
              testId="host-positive-b"
              hostId={HOST_B}
              chatId="chat-b"
            />
          </ChatIndicatorHostScopes>
        </QueryClientProvider>,
      );

      await waitFor(() => {
        expect(harness.hosts.get(HOST_B)?.asked.length).toBeGreaterThan(0);
        expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
          "failure",
        );
        expect(screen.getByTestId("attested-b").textContent).toBe("failure");
        expect(screen.getByTestId("host-positive-b").textContent).toBe(
          "failure",
        );
      });
      close();
    },
  );

  it("keeps the notification host's dot on the resolved copy after its binding disappears", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    const resolved = resolvedApprovalRow({
      entryId: "resolved-copy-a",
      originHostId: HOST_A,
      chatId: "chat-a",
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [resolved],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const close = openCopyDeltaStream("notificationHost", HOST_A, []);
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_A, chatId: "chat-a" },
          ])}
        >
          <Probe hostId={HOST_A} chatId="chat-a" />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>
    );
    const view = render(tree());

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
    });
    servingHost.value = null;
    view.rerender(tree());

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
    });
    close();
  });

  it("issues no read at all for a surface with no chat tabs", async () => {
    const harness = createHarness([]);

    renderDefaultStrip(harness, []);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([]);
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
    });
  });

  it("keeps asking a host whose lease is restarting-expected", async () => {
    // The hold the authority keeps its effective host through is a hold here
    // too: only `dead` silences a layer, never "not usable right now".
    useSelectionAuthorityStore.setState({
      leases: [{ hostId: HOST_B, status: "restarting-expected", dead: null }],
    });
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });

  it("does not ask a dead host, and asks it again once its lease recovers", async () => {
    useSelectionAuthorityStore.setState({
      leases: [
        { hostId: HOST_A, status: "ready", dead: null },
        { hostId: HOST_B, status: "dead", dead: { reason: "offline" } },
      ],
    });
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
      [HOST_B, { "chat-b": lit({ pendingApproval: true }) }],
    ]);

    renderDefaultStrip(harness, [
      { hostId: HOST_A, chatId: "chat-a" },
      { hostId: HOST_B, chatId: "chat-b" },
    ]);

    // The live host's answer landing is the sync point: by then the dead
    // host's layer has had every chance to issue its read and issued none.
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["chat-a"]]);
    });
    expect(harness.hosts.get(HOST_B)?.asked).toEqual([]);
    expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe("");

    act(() => {
      useSelectionAuthorityStore.setState({
        leases: [
          { hostId: HOST_A, status: "ready", dead: null },
          { hostId: HOST_B, status: "ready", dead: null },
        ],
      });
    });

    // Recovery re-enables the read with no user gesture, and the dot lights.
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toEqual([["chat-b"]]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });
});

describe("chatIndicatorHostScopes", () => {
  it("groups by host and sorts both levels so tab reordering does not churn the fan-out", () => {
    const scopes = chatIndicatorHostScopes([
      { hostId: "host-z", chatId: "c2" },
      { hostId: "host-a", chatId: "c9" },
      { hostId: "host-z", chatId: "c1" },
      // A duplicate tab of the same chat contributes one id, not two.
      { hostId: "host-a", chatId: "c9" },
    ]);

    expect(scopes).toEqual([
      { hostId: "host-a", chatIds: ["c9"] },
      { hostId: "host-z", chatIds: ["c1", "c2"] },
    ]);
  });
});
