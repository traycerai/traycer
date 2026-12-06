import {
  Profiler,
  StrictMode,
  createElement,
  useContext,
  useEffect,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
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
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  useNotificationIndicatorsSnapshot,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import { ChatIndicatorAttestedContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  NotificationIndicatorAccumulator,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";
import * as hostQueries from "@/hooks/host/use-host-queries";
import * as indicatorQueryUtils from "@/hooks/notifications/indicator-query-utils";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { clearNotificationIndicatorCaches } from "@/lib/notifications/notification-indicator-cache";
import { queryKeys, notificationsQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  __resetHostNotificationsStoreForTests,
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";
import { useNotificationIndicatorsWithFreshness } from "@/hooks/notifications/use-notification-indicators-query";
import { useHostNotificationIndicators } from "@/hooks/notifications/use-host-notification-indicators-query";
import { indicatorRequests } from "@/hooks/notifications/use-host-notification-indicators-query";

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
  };
});
const feedMode = vi.hoisted((): { value: "local" | "cloud" } => ({
  value: "local",
}));
const indicatorReadBehavior = vi.hoisted(() => ({
  hostId: null as string | null,
  mode: "normal" as "normal" | "pending" | "failed",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : (clientsByHostId.value.get(hostId) ?? null),
}));

const servingHost = vi.hoisted((): { value: string | null } => ({
  value: null,
}));

vi.mock("@/hooks/host/use-notifications-serving-host-entry", () => ({
  useNotificationsServingHostId: () => servingHost.value,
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

function FoldRenderProbe(props: {
  readonly hostId: string;
  readonly chatId: string;
  readonly renders: number[];
}): ReactNode {
  props.renders.push(1);
  const state = useSurfaceNotificationIndicatorState(
    { epicId: "epic-1", chatId: props.chatId },
    props.hostId,
  );
  return (
    <span data-testid={`fold-${props.hostId}-${props.chatId}`}>
      {state.unreadFailure ? "failure" : "none"}
    </span>
  );
}

function FoldReferenceProbe(props: {
  readonly reads: Array<{
    readonly displayed: SurfaceNotificationIndicators;
    readonly attested: SurfaceNotificationIndicators;
  }>;
}): ReactNode {
  const displayed = useNotificationIndicatorsSnapshot();
  const attested = useContext(ChatIndicatorAttestedContext);
  useEffect(() => {
    props.reads.push({ displayed, attested });
  }, [props.reads, displayed, attested]);
  return null;
}

function HostScopeSurface(props: {
  readonly client: QueryClient;
  readonly visible: boolean;
  readonly freshnessMode: "base" | "activity";
  readonly tabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>;
  readonly children: ReactNode;
}): ReactNode {
  const scopes = chatIndicatorHostScopes(props.tabs);
  return (
    <QueryClientProvider client={props.client}>
      <SurfacePresentationBoundary
        visible={props.visible}
        focused={props.visible}
      >
        <div hidden={!props.visible}>
          <ChatIndicatorHostScopes
            freshnessMode={props.freshnessMode}
            scopes={scopes}
          >
            {props.children}
          </ChatIndicatorHostScopes>
        </div>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

function StrictActivitySurface(props: {
  readonly client: QueryClient;
  readonly tabs: ReadonlyArray<{
    readonly hostId: string;
    readonly chatId: string;
  }>;
}): ReactNode {
  return (
    <QueryClientProvider client={props.client}>
      <StrictMode>
        <ChatIndicatorHostScopes
          freshnessMode="activity"
          scopes={chatIndicatorHostScopes(props.tabs)}
        >
          {props.tabs.map((tab) => (
            <Probe
              key={`${tab.hostId}:${tab.chatId}`}
              hostId={tab.hostId}
              chatId={tab.chatId}
            />
          ))}
        </ChatIndicatorHostScopes>
      </StrictMode>
    </QueryClientProvider>
  );
}

function PersistentChild(props: { readonly mounts: number[] }): ReactNode {
  useEffect(() => {
    props.mounts.push(1);
    return () => {
      props.mounts.push(-1);
    };
  }, [props.mounts]);
  return <span data-testid="persistent-child">mounted</span>;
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
  const displayed = result.data;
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
  vi.restoreAllMocks();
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
  it("does not duplicate the same whitelist for two unresolved owners", async () => {
    const hostIds = ["unresolved-scope-a", "unresolved-scope-b"];
    const harness = createHarnessForHosts([], []);
    const tabs = hostIds.map((hostId) => ({
      hostId,
      chatId: "shared-whitelist-chat",
    }));
    render(
      <HostScopeSurface
        client={harness.queryClient}
        visible
        freshnessMode="base"
        tabs={tabs}
      >
        {tabs.map((tab) => (
          <Probe key={tab.hostId} hostId={tab.hostId} chatId={tab.chatId} />
        ))}
      </HostScopeSurface>,
    );
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
      expect(harness.queryClient.getQueryCache().findAll()).toHaveLength(0);
    });
    expect(harness.hosts.size).toBe(0);
  });

  it("runs the attested fold for status changes and both folds for data changes", async () => {
    const [firstHostId, lastHostId] = [HOST_A, HOST_B].sort();
    const firstChatId = "status-chat-first";
    const lastChatId = "status-chat-last";
    const harness = createHarness([
      [firstHostId, { [firstChatId]: lit({ unreadFailure: true }) }],
      [lastHostId, { [lastChatId]: lit({ unreadFailure: true }) }],
    ]);
    const tabs = [
      { hostId: firstHostId, chatId: firstChatId },
      { hostId: lastHostId, chatId: lastChatId },
    ];
    const queryOptions = vi.spyOn(hostQueries, "hostQueryOptions");
    const responseMerges = vi.spyOn(
      indicatorQueryUtils,
      "mergeIndicatorResponses",
    );
    const foldSnapshots = vi.spyOn(
      NotificationIndicatorAccumulator.prototype,
      "snapshot",
    );
    const foldRenders: number[] = [];
    const foldReferences: Array<{
      readonly displayed: SurfaceNotificationIndicators;
      readonly attested: SurfaceNotificationIndicators;
    }> = [];
    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          <FoldRenderProbe
            hostId={firstHostId}
            chatId={firstChatId}
            renders={foldRenders}
          />
          <FoldRenderProbe
            hostId={lastHostId}
            chatId={lastChatId}
            renders={foldRenders}
          />
          <AttestedProbe
            testId="status-attested-a"
            hostId={firstHostId}
            chatId={firstChatId}
          />
          <AttestedProbe
            testId="status-attested-b"
            hostId={lastHostId}
            chatId={lastChatId}
          />
          <FoldReferenceProbe reads={foldReferences} />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(firstHostId)?.asked).toEqual([[firstChatId]]);
      expect(harness.hosts.get(lastHostId)?.asked).toEqual([[lastChatId]]);
      expect(screen.getByTestId("status-attested-a").textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("status-attested-b").textContent).toBe(
        "failure",
      );
    });

    const lastKey = [
      ...queryKeys.hostMethod(lastHostId, "host.notifications.indicatorState", {
        epicIds: [],
        chatIds: [lastChatId],
      }),
      notificationsQueryKeys.indicatorIdentity("user-a"),
    ];
    const firstKey = [
      ...queryKeys.hostMethod(
        firstHostId,
        "host.notifications.indicatorState",
        { epicIds: [], chatIds: [firstChatId] },
      ),
      notificationsQueryKeys.indicatorIdentity("user-a"),
    ];
    const lastQuery = harness.queryClient
      .getQueryCache()
      .find({ queryKey: lastKey });
    const firstQuery = harness.queryClient
      .getQueryCache()
      .find({ queryKey: firstKey });
    if (lastQuery === undefined || firstQuery === undefined) {
      throw new Error("The owner query keys were not mounted");
    }
    const firstQueryKey = firstQuery.queryKey;
    const firstOptions = firstQuery.options;
    const firstData = firstQuery.state.data;
    const settledFoldRenders = foldRenders.length;
    const settledDisplayedReference = foldReferences.at(-1)?.displayed;
    const firstOptionBuilds = queryOptions.mock.calls.filter(
      (call) => call[2].hostId === firstHostId,
    ).length;
    const firstResponseMerges = responseMerges.mock.calls.filter((call) =>
      call[0].some((response) =>
        Object.hasOwn(response?.chats ?? {}, firstChatId),
      ),
    ).length;
    const beforeStaleFoldSnapshots = foldSnapshots.mock.results.length;

    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: lastKey,
        exact: true,
        refetchType: "none",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("status-attested-a").textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("status-attested-b").textContent).toBe("none");
    });
    const staleFoldSnapshots = foldSnapshots.mock.results
      .slice(beforeStaleFoldSnapshots)
      .filter((result) => result.type === "return");
    expect(staleFoldSnapshots).toHaveLength(1);
    expect(staleFoldSnapshots[0]?.value).toBe(foldReferences.at(-1)?.attested);
    expect(foldReferences.at(-1)?.displayed).toBe(settledDisplayedReference);
    expect(foldRenders).toHaveLength(settledFoldRenders);

    indicatorReadBehavior.hostId = lastHostId;
    indicatorReadBehavior.mode = "failed";
    const beforeErrorFoldSnapshots = foldSnapshots.mock.results.length;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: lastKey,
        exact: true,
      });
    });
    await waitFor(() => {
      expect(harness.hosts.get(lastHostId)?.asked).toHaveLength(2);
      expect(lastQuery.state.status).toBe("error");
      expect(screen.getByTestId("status-attested-a").textContent).toBe(
        "failure",
      );
      expect(screen.getByTestId("status-attested-b").textContent).toBe("none");
    });
    expect(foldSnapshots.mock.results).toHaveLength(beforeErrorFoldSnapshots);
    expect(foldReferences.at(-1)?.displayed).toBe(settledDisplayedReference);
    expect(foldRenders).toHaveLength(settledFoldRenders);

    const beforeDataFoldSnapshots = foldSnapshots.mock.results.length;
    act(() => {
      harness.queryClient.setQueryData(lastKey, {
        epics: {},
        chats: { [lastChatId]: lit({}) },
        complete: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`fold-${lastHostId}-${lastChatId}`).textContent,
      ).toBe("none");
    });
    const dataFoldSnapshots = foldSnapshots.mock.results
      .slice(beforeDataFoldSnapshots)
      .filter((result) => result.type === "return");
    expect(dataFoldSnapshots).toHaveLength(2);
    expect(
      dataFoldSnapshots.some(
        (result) => result.value === foldReferences.at(-1)?.displayed,
      ),
    ).toBe(true);
    expect(
      dataFoldSnapshots.some(
        (result) => result.value === foldReferences.at(-1)?.attested,
      ),
    ).toBe(true);

    expect(
      screen.getByTestId(`fold-${firstHostId}-${firstChatId}`).textContent,
    ).toBe("failure");
    expect(
      screen.getByTestId(`fold-${lastHostId}-${lastChatId}`).textContent,
    ).toBe("none");
    expect(firstQuery.queryKey).toBe(firstQueryKey);
    expect(firstQuery.options).toEqual(firstOptions);
    expect(firstQuery.state.data).toBe(firstData);
    expect(
      queryOptions.mock.calls.filter((call) => call[2].hostId === firstHostId),
    ).toHaveLength(firstOptionBuilds);
    expect(
      responseMerges.mock.calls.filter((call) =>
        call[0].some((response) =>
          Object.hasOwn(response?.chats ?? {}, firstChatId),
        ),
      ),
    ).toHaveLength(firstResponseMerges);
    expect(harness.hosts.get(firstHostId)?.asked).toHaveLength(1);
    expect(foldRenders.length).toBeGreaterThan(settledFoldRenders);
  });

  it("has no active indicator query for zero scopes and releases the host observer again", async () => {
    const harness = createHarness([
      [HOST_A, { "zero-scope-chat": lit({ pendingFork: true }) }],
    ]);
    const mounts: number[] = [];
    const empty: Array<{ hostId: string; chatId: string }> = [];
    const one = [{ hostId: HOST_A, chatId: "zero-scope-chat" }];
    const tree = (tabs: typeof empty) => (
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(tabs)}
        >
          <PersistentChild mounts={mounts} />
          {tabs.map((tab) => (
            <Probe key={tab.chatId} hostId={tab.hostId} chatId={tab.chatId} />
          ))}
        </ChatIndicatorHostScopes>
      </QueryClientProvider>
    );
    const view = render(tree(empty));
    const queryCache = harness.queryClient.getQueryCache();
    const indicatorQueries = () =>
      queryCache.findAll({
        predicate: (query) =>
          query.queryKey.includes("host.notifications.indicatorState"),
      });
    expect(indicatorQueries()).toHaveLength(0);

    view.rerender(tree(one));
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["zero-scope-chat"]]);
    });

    view.rerender(tree(empty));
    await waitFor(() => {
      expect(
        indicatorQueries().every((query) => query.getObserversCount() === 0),
      ).toBe(true);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(mounts).toEqual([1]);
    expect(screen.getByTestId("persistent-child").textContent).toBe("mounted");
  });

  it("attaches one in-flight Activity request through StrictMode setup and cleanup", async () => {
    const harness = createHarness([
      [HOST_A, { "activity-chat": lit({ unreadFailure: true }) }],
    ]);
    indicatorReadBehavior.hostId = HOST_A;
    indicatorReadBehavior.mode = "pending";

    render(
      <StrictActivitySurface
        client={harness.queryClient}
        tabs={[{ hostId: HOST_A, chatId: "activity-chat" }]}
      />,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked.length).toBeGreaterThan(0);
      expect(harness.queryClient.isFetching()).toBeGreaterThan(0);
    });
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([["activity-chat"]]);
  });

  it("reveals a retained pane from an exact-key cached response after rekey", async () => {
    const harness = createHarness([
      [HOST_A, { "before-rekey": lit({ pendingFork: true }) }],
    ]);
    const before = [{ hostId: HOST_A, chatId: "before-rekey" }];
    const after = [{ hostId: HOST_A, chatId: "after-rekey" }];
    const tree = (visible: boolean, tabs: typeof before) => (
      <HostScopeSurface
        client={harness.queryClient}
        visible={visible}
        freshnessMode="base"
        tabs={tabs}
      >
        {tabs.map((tab) => (
          <Probe key={tab.chatId} hostId={tab.hostId} chatId={tab.chatId} />
        ))}
      </HostScopeSurface>
    );
    const view = render(tree(true, before));
    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.asked).toEqual([["before-rekey"]]);
      expect(
        screen.getByTestId(`probe-${HOST_A}-before-rekey`).textContent,
      ).toBe("fork");
    });

    act(() => {
      view.rerender(tree(false, after));
      harness.queryClient.setQueryData(
        [
          ...queryKeys.hostMethod(HOST_A, "host.notifications.indicatorState", {
            epicIds: [],
            chatIds: ["after-rekey"],
          }),
          notificationsQueryKeys.indicatorIdentity("user-a"),
        ],
        {
          epics: {},
          chats: { "after-rekey": lit({ pendingFork: true }) },
          complete: true,
        },
      );
    });
    flushSync(() => view.rerender(tree(true, after)));

    expect(screen.getByTestId(`probe-${HOST_A}-after-rekey`).textContent).toBe(
      "fork",
    );
  });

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

  it("keeps a retained hidden surface constant-depth at 54 and 500 hosts", async () => {
    const commitsBySize: number[] = [];
    for (const count of [54, 500]) {
      const hostIds = Array.from(
        { length: count },
        (_unused, index) => `retained-scale-host-${String(index)}`,
      );
      const tabs = hostIds.map((hostId, index) => ({
        hostId,
        chatId: `retained-scale-chat-${String(index)}`,
      }));
      const harness = createHarnessForHosts([], hostIds);
      for (const tab of tabs) {
        primeChatQueries(harness.queryClient, tab.hostId, [tab.chatId]);
      }
      const tree = (visible: boolean, commits: number[]) => (
        <Profiler
          id={`retained-${String(count)}`}
          onRender={() => commits.push(1)}
        >
          <HostScopeSurface
            client={harness.queryClient}
            visible={visible}
            freshnessMode="base"
            tabs={tabs}
          >
            {tabs.map((tab) => (
              <Probe key={tab.hostId} hostId={tab.hostId} chatId={tab.chatId} />
            ))}
          </HostScopeSurface>
        </Profiler>
      );
      const commits: number[] = [];
      const view = render(tree(true, commits));
      const first = tabs[0];
      const params = { epicIds: [], chatIds: [first.chatId] };
      const cacheKey = [
        ...queryKeys.hostMethod(
          first.hostId,
          "host.notifications.indicatorState",
          params,
        ),
        notificationsQueryKeys.indicatorIdentity("user-a"),
      ];
      await waitFor(() => {
        expect(
          screen.getByTestId(`probe-${first.hostId}-${first.chatId}`)
            .textContent,
        ).toBe("");
      });

      view.rerender(tree(false, commits));
      const beforeHiddenUpdate = commits.length;
      act(() => {
        harness.queryClient.setQueryData(cacheKey, {
          epics: {},
          chats: { [first.chatId]: lit({ pendingFork: true }) },
          complete: true,
        });
      });
      await waitFor(() => {
        expect(
          screen.getByTestId(`probe-${first.hostId}-${first.chatId}`)
            .textContent,
        ).toBe("fork");
      });
      commitsBySize.push(commits.length - beforeHiddenUpdate);
      view.rerender(tree(true, commits));
      cleanup();
    }
    expect(commitsBySize[0]).toBeGreaterThan(0);
    expect(commitsBySize[1]).toBe(commitsBySize[0]);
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

  it("drops a lit unchanged key on the render that purges its query", async () => {
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingApproval: true }) }],
    ]);
    let commits = 0;
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <Profiler id="purge-render" onRender={() => (commits += 1)}>
          <ChatIndicatorHostScopes
            freshnessMode="base"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_A, chatId: "chat-a" },
            ])}
          >
            <Probe hostId={HOST_A} chatId="chat-a" />
          </ChatIndicatorHostScopes>
        </Profiler>
      </QueryClientProvider>
    );
    const view = render(tree());
    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "approval",
      );
    });

    act(() => {
      const before = commits;
      clearNotificationIndicatorCaches(harness.queryClient);
      flushSync(() => view.rerender(tree()));
      expect(commits).toBeGreaterThan(before);
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe("");
    });
  });

  it("does not attest a cached Activity answer while its recovered host refetches", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: HOST_A, kind: "local", teamOwned: false, route: "relay" },
        { hostId: HOST_B, kind: "remote", teamOwned: false, route: "relay" },
      ],
      localHostId: HOST_A,
      readyComputers: [HOST_B],
      pool: "disabled",
    });
    const harness = createHarness([
      [HOST_B, { "chat-b": lit({ unreadFailure: true }) }],
    ]);
    let commits = 0;
    const tree = () => (
      <QueryClientProvider client={harness.queryClient}>
        <Profiler id="activity-recovery" onRender={() => (commits += 1)}>
          <ChatIndicatorHostScopes
            freshnessMode="activity"
            scopes={chatIndicatorHostScopes([
              { hostId: HOST_B, chatId: "chat-b" },
            ])}
          >
            <Probe hostId={HOST_B} chatId="chat-b" />
            <AttestedProbe
              testId="activity-attested"
              hostId={HOST_B}
              chatId="chat-b"
            />
          </ChatIndicatorHostScopes>
        </Profiler>
      </QueryClientProvider>
    );
    const result = render(tree());
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(1);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "failure",
      );
    });

    act(() => {
      authority.goCold(HOST_B);
    });
    await waitFor(() => {
      expect(
        authority.snapshot().leases.find((lease) => lease.hostId === HOST_B)
          ?.status,
      ).toBe("dead");
    });

    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("chat-b") &&
          JSON.stringify(query.queryKey).includes(HOST_B),
      });
    });
    expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
      "failure",
    );

    const beforeRecovery = commits;
    act(() => {
      indicatorReadBehavior.hostId = HOST_B;
      indicatorReadBehavior.mode = "pending";
      authority.connectComputer(HOST_B);
      authority.succeedDial(HOST_B);
      flushSync(() => result.rerender(tree()));
      expect(commits).toBeGreaterThan(beforeRecovery);
      expect(screen.getByTestId("activity-attested").textContent).toBe("none");
    });
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(2);
      expect(harness.queryClient.isFetching()).toBeGreaterThan(0);
      expect(screen.getByTestId("activity-attested").textContent).toBe("none");
    });
    result.unmount();
    indicatorReadBehavior.hostId = null;
    indicatorReadBehavior.mode = "normal";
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
