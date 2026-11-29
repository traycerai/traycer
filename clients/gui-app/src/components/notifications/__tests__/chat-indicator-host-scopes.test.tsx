import { createElement, useContext, type ReactNode } from "react";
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
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  useNotificationIndicatorsSnapshot,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import { ChatIndicatorAttestedContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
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

function createHarness(ownedEntries: OwnedIndicatorRows): Harness {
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
  for (const entry of [mockLocalHostEntry, mockRemoteHostEntry]) {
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
): void {
  render(
    createElement(
      QueryClientProvider,
      { client: harness.queryClient },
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
      </ChatIndicatorHostScopes>,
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
  it("lights a cross-host tab's pendingFork from the host that actually owns it", async () => {
    feedMode.value = "cloud";
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingFork: true }) }],
      [HOST_B, { "chat-b": lit({ pendingFork: true }) }],
    ]);

    renderStrip(harness, [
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

    renderStrip(harness, [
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

    renderStrip(harness, [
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

    renderStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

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
    renderStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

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

    renderStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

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

    renderStrip(harness, []);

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

    renderStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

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

    renderStrip(harness, [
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
