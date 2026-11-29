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
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateRequestV13,
  HostNotificationsIndicatorStateResponseV13,
  HostNotificationsCopyDeltaV19,
} from "@traycer/protocol/host/notifications/contracts";
import { HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP } from "@traycer/protocol/host/notifications/contracts";
import { ChatIndicatorAttestedContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  useNotificationIndicatorsSnapshot,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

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

const clientsByHostId = vi.hoisted((): { value: Map<string, unknown> } => ({
  value: new Map(),
}));
const feedMode = vi.hoisted((): { value: "local" | "cloud" } => ({
  value: "local",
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
  readonly copyVersions: Array<number | null>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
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

type CopyDeltaAnswers = ReadonlyMap<
  string,
  | HostNotificationsCopyDeltaV19
  | ((
      params: HostNotificationsIndicatorStateRequestV13,
    ) => HostNotificationsCopyDeltaV19 | null)
>;

const NO_COPY_DELTAS: CopyDeltaAnswers = new Map();
const NO_DELAYED_ANSWERS: ReadonlyMap<string, Promise<void>> = new Map();

function createHarness(ownedEntries: OwnedIndicatorRows): Harness {
  return createHarnessWith(ownedEntries, NO_COPY_DELTAS, NO_DELAYED_ANSWERS);
}

function createHarnessWith(
  ownedEntries: OwnedIndicatorRows,
  copyDeltas: CopyDeltaAnswers,
  delayedAfterFirst: ReadonlyMap<string, Promise<void>>,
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
  for (const entry of [mockLocalHostEntry, mockRemoteHostEntry]) {
    const asked: string[][] = [];
    const copyVersions: Array<number | null> = [];
    const rows = owned.get(entry.hostId) ?? {};
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestId += 1;
        return `request-${String(requestId)}`;
      },
      handlers: {
        "host.notifications.indicatorState": async (
          params: HostNotificationsIndicatorStateRequestV13,
        ): Promise<HostNotificationsIndicatorStateResponseV13> => {
          asked.push([...params.chatIds]);
          copyVersions.push(params.copyVersion);
          const chats: Record<string, HostNotificationsIndicatorState> = {};
          for (const chatId of params.chatIds) {
            if (Object.hasOwn(rows, chatId)) chats[chatId] = rows[chatId];
          }
          const delta = copyDeltas.get(entry.hostId);
          const response: HostNotificationsIndicatorStateResponseV13 = {
            epics: {},
            chats,
            complete: true,
            copyDelta:
              typeof delta === "function" ? delta(params) : (delta ?? null),
          };
          if (asked.length > 1) {
            await delayedAfterFirst.get(entry.hostId);
          }
          return response;
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    hosts.set(entry.hostId, { asked, copyVersions, messenger });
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
      ]
        .filter((flag) => flag.length > 0)
        .join(",")}
    </span>
  );
}

function HookIndicatorsProbe(props: {
  readonly testId: string;
  readonly epicIds: ReadonlyArray<string>;
  readonly chatIds: ReadonlyArray<string>;
  readonly chatId: string;
  readonly chatEpicId: string;
}): ReactNode {
  const indicators = useNotificationIndicators({
    hostId: HOST_B,
    epicIds: props.epicIds,
    chatIds: props.chatIds,
    chatEpicIds: { [props.chatId]: props.chatEpicId },
    enabled: true,
  });
  const aggregate = Object.hasOwn(indicators.chats, props.chatId)
    ? indicators.chats[props.chatId]
    : null;
  const hostChats = indicators.byOriginHostId?.[HOST_B]?.chats ?? {};
  const owned = Object.hasOwn(hostChats, props.chatId)
    ? hostChats[props.chatId]
    : null;
  return (
    <span data-testid={props.testId}>
      {JSON.stringify({
        aggregateApproval: aggregate?.pendingApproval ?? false,
        aggregateCount: aggregate?.unreadCount ?? 0,
        hostApproval: owned?.pendingApproval ?? false,
        hostCount: owned?.unreadCount ?? 0,
      })}
    </span>
  );
}

/** What a consumer below the scope reads for one chat, from the aggregate
 * (`originHostId` null) or from a host's bucket. */
function UnreadProbe(props: {
  readonly testId: string;
  readonly originHostId: string | null;
  readonly chatId: string;
}): ReactNode {
  const state = useSurfaceNotificationIndicatorState(
    { epicId: "epic-1", chatId: props.chatId },
    props.originHostId,
  );
  return (
    <span data-testid={props.testId}>
      {[
        state.pendingFork ? "fork" : "",
        state.unreadDone || state.unreadFailure ? "unread" : "read",
      ]
        .filter((flag) => flag.length > 0)
        .join(",")}
    </span>
  );
}

/** The positives the scope attests for one chat, from the aggregate
 * (`originHostId` null) or from a host's bucket. */
function AttestedProbe(props: {
  readonly testId: string;
  readonly originHostId: string | null;
  readonly chatId: string;
}): ReactNode {
  const attested = useContext(ChatIndicatorAttestedContext);
  const records =
    props.originHostId === null
      ? attested
      : attested.byOriginHostId?.[props.originHostId];
  const state = records?.chats[props.chatId];
  return (
    <span data-testid={props.testId}>
      {[state?.pendingFork ? "fork" : "", state?.unreadDone ? "done" : ""]
        .concat(state?.pendingApproval ? ["approval"] : [])
        .filter((flag) => flag.length > 0)
        .join(",")}
    </span>
  );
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

/** A done notification the cloud feed already holds as read. */
function cloudReadDoneRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly chatId: string;
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `agent.stopped:${input.chatId}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: 1_200,
      kind: "agent.stopped",
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: input.chatId,
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: input.chatId,
        outcome: "completed",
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
  useSelectionAuthorityStore.setState({ leases: [] });
  resetNegotiatedManifests();
});

function ChatCountProbe(props: {
  readonly testId: string;
  readonly originHostId: string | null;
  readonly chatId: string;
}): ReactNode {
  const indicators = useNotificationIndicatorsSnapshot();
  const records =
    props.originHostId === null
      ? indicators
      : (indicators.byOriginHostId?.[props.originHostId] ?? indicators);
  return (
    <span data-testid={props.testId}>
      {String(records.chats[props.chatId]?.unreadCount ?? 0)}
    </span>
  );
}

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

describe("ChatIndicatorHostScopes against a stale host answer", () => {
  /**
   * HOST_B still answers its whole origin with `chat-b` unread-done and
   * counted, while the cloud feed - reached through HOST_A - holds that
   * notification as read. HOST_B also owns a pending fork, which no feed row
   * carries, so its landing is the point after which the read state is settled.
   */
  function renderStaleAnswer(cloud: {
    readonly hasSnapshot: boolean;
    readonly connectionState: "connected" | "unavailable";
  }): void {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "entry-b": cloudReadDoneRow({
          entryId: "entry-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      },
      ...cloud,
    });
    const harness = createHarness([
      [
        HOST_B,
        {
          "chat-b": lit({
            unreadDone: true,
            unreadCount: 1,
            pendingFork: true,
          }),
        },
      ],
    ]);
    render(
      createElement(
        QueryClientProvider,
        { client: harness.queryClient },
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <UnreadProbe testId="aggregate" originHostId={null} chatId="chat-b" />
          <UnreadProbe testId="bucket" originHostId={HOST_B} chatId="chat-b" />
          <AttestedProbe
            testId="attested-aggregate"
            originHostId={null}
            chatId="chat-b"
          />
          <AttestedProbe
            testId="attested-bucket"
            originHostId={HOST_B}
            chatId="chat-b"
          />
        </ChatIndicatorHostScopes>,
      ),
    );
  }

  it("keeps a chat read that the live cloud feed marked read, whatever another host's cached answer says", async () => {
    renderStaleAnswer({ hasSnapshot: true, connectionState: "connected" });

    await waitFor(() => {
      expect(screen.getByTestId("aggregate").textContent).toBe("fork,read");
      expect(screen.getByTestId("bucket").textContent).toBe("fork,read");
      expect(screen.getByTestId("attested-aggregate").textContent).toBe("fork");
      expect(screen.getByTestId("attested-bucket").textContent).toBe("fork");
    });
  });

  it("lights the chat from the host's answer while the cloud feed is not live", async () => {
    renderStaleAnswer({ hasSnapshot: false, connectionState: "unavailable" });

    await waitFor(() => {
      expect(screen.getByTestId("aggregate").textContent).toBe("fork,unread");
      expect(screen.getByTestId("bucket").textContent).toBe("fork,unread");
      expect(screen.getByTestId("attested-aggregate").textContent).toBe(
        "fork,done",
      );
      expect(screen.getByTestId("attested-bucket").textContent).toBe(
        "fork,done",
      );
    });
  });

  it("hides a copied row that H2's delta says was cleared elsewhere", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "copy-entry": cloudApprovalRow({
          entryId: "copy-entry",
          originHostId: HOST_B,
          chatId: "chat-b",
          epicId: "other-epic",
        }),
      },
      copyVersion: 77,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const delta: HostNotificationsCopyDeltaV19 = {
      rows: [],
      patches: [],
      hiddenIds: ["copy-entry"],
      copyVersion: 77,
    };
    const harness = createHarnessWith(
      [
        [
          HOST_B,
          {
            "chat-b": lit({
              pendingFork: true,
              pendingApproval: true,
              unreadCount: 1,
            }),
          },
        ],
      ],
      new Map([[HOST_B, delta]]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          chatEpicIds={{ "chat-b": "mapped-epic" }}
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <UnreadProbe testId="aggregate" originHostId={null} chatId="chat-b" />
          <UnreadProbe testId="bucket" originHostId={HOST_B} chatId="chat-b" />
          <ChatCountProbe
            testId="aggregate-count"
            originHostId={null}
            chatId="chat-b"
          />
          <ChatCountProbe
            testId="bucket-count"
            originHostId={HOST_B}
            chatId="chat-b"
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([77]);
      expect(
        harness.hosts.get(HOST_B)?.messenger.calls[0]
          ?.requiredHostMethodVersion,
      ).toEqual({
        method: "host.notifications.indicatorState",
        version: { major: 1, minor: 3 },
      });
      expect(screen.getByTestId("aggregate").textContent).toBe("fork,read");
      expect(screen.getByTestId("bucket").textContent).toBe("fork,read");
      expect(screen.getByTestId("aggregate-count").textContent).toBe("0");
      expect(screen.getByTestId("bucket-count").textContent).toBe("0");
    });
  });

  it("keeps another chat-scoped H2 row whose epic differs from chatEpicIds", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "copy-cleared": cloudApprovalRow({
          entryId: "copy-cleared",
          originHostId: HOST_B,
          chatId: "chat-c",
          epicId: "epic-prime",
        }),
        "copy-kept": cloudApprovalRow({
          entryId: "copy-kept",
          originHostId: HOST_B,
          chatId: "chat-c",
          epicId: "epic-double-prime",
        }),
      },
      copyVersion: 76,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const delta: HostNotificationsCopyDeltaV19 = {
      rows: [],
      patches: [],
      hiddenIds: ["copy-cleared"],
      copyVersion: 76,
    };
    const harness = createHarnessWith(
      [[HOST_B, { "chat-c": lit({ pendingApproval: true, unreadCount: 2 }) }]],
      new Map([[HOST_B, delta]]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          chatEpicIds={{ "chat-c": "epic-e" }}
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-c" },
          ])}
        >
          <Probe hostId={HOST_B} chatId="chat-c" />
          <ChatCountProbe
            testId="aggregate-count"
            originHostId={null}
            chatId="chat-c"
          />
          <ChatCountProbe
            testId="bucket-count"
            originHostId={HOST_B}
            chatId="chat-c"
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([76]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-c`).textContent).toBe(
        "approval",
      );
      expect(screen.getByTestId("aggregate-count").textContent).toBe("1");
      expect(screen.getByTestId("bucket-count").textContent).toBe("1");
    });
  });

  it("lights a pending approval H2 added during the copy outage", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {},
      copyVersion: 78,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const delta: HostNotificationsCopyDeltaV19 = {
      rows: [
        cloudApprovalRow({
          entryId: "host-entry",
          originHostId: HOST_B,
          chatId: "chat-b",
        }).entry,
      ],
      patches: [],
      hiddenIds: [],
      copyVersion: 78,
    };
    const harness = createHarnessWith(
      [],
      new Map([[HOST_B, delta]]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <Probe hostId={HOST_B} chatId="chat-b" />
          <ChatCountProbe
            testId="aggregate-count"
            originHostId={null}
            chatId="chat-b"
          />
          <ChatCountProbe
            testId="bucket-count"
            originHostId={HOST_B}
            chatId="chat-b"
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([78]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
      expect(screen.getByTestId("aggregate-count").textContent).toBe("1");
      expect(screen.getByTestId("bucket-count").textContent).toBe("1");
    });
  });

  it("joins H2's marker patches onto the copy rows they name, and leaves the others", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "copy-answered": cloudApprovalRow({
          entryId: "copy-answered",
          originHostId: HOST_B,
          chatId: "chat-c",
        }),
        "copy-untouched": cloudApprovalRow({
          entryId: "copy-untouched",
          originHostId: HOST_B,
          chatId: "chat-d",
        }),
      },
      copyVersion: 90,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    // The approval on chat C was answered on H2 after the copy was taken:
    // the copy still holds it, and the delta carries only its markers.
    const delta: HostNotificationsCopyDeltaV19 = {
      rows: [],
      patches: [{ entryId: "copy-answered", readAt: 2_000, resolvedAt: 2_000 }],
      hiddenIds: [],
      copyVersion: 90,
    };
    const harness = createHarnessWith(
      [
        [
          HOST_B,
          {
            "chat-c": lit({ pendingApproval: true, unreadCount: 1 }),
            "chat-d": lit({ pendingApproval: true, unreadCount: 1 }),
          },
        ],
      ],
      new Map([[HOST_B, delta]]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-c" },
            { hostId: HOST_B, chatId: "chat-d" },
          ])}
        >
          <Probe hostId={HOST_B} chatId="chat-c" />
          <Probe hostId={HOST_B} chatId="chat-d" />
          <ChatCountProbe
            testId="answered-count"
            originHostId={HOST_B}
            chatId="chat-c"
          />
          <ChatCountProbe
            testId="untouched-count"
            originHostId={HOST_B}
            chatId="chat-d"
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([90]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-c`).textContent).toBe("");
      expect(screen.getByTestId("answered-count").textContent).toBe("0");
      expect(screen.getByTestId(`probe-${HOST_B}-chat-d`).textContent).toBe(
        "approval",
      );
      expect(screen.getByTestId("untouched-count").textContent).toBe("1");
    });
  });

  it("attests only H2 delta rows and its pending fork, while ordinary indicators keep copy rows", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "copy-approval": cloudApprovalRow({
          entryId: "copy-approval",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      },
      copyVersion: 87,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    let hostRaisedRow = false;
    const delta = (params: HostNotificationsIndicatorStateRequestV13) => {
      if (params.copyVersion === null) {
        throw new Error("expected a versioned copy read");
      }
      return {
        rows: hostRaisedRow
          ? [
              cloudApprovalRow({
                entryId: "host-approval",
                originHostId: HOST_B,
                chatId: "chat-b",
              }).entry,
            ]
          : [],
        patches: [],
        hiddenIds: hostRaisedRow ? ["copy-approval"] : [],
        copyVersion: params.copyVersion,
      };
    };
    const harness = createHarnessWith(
      [
        [
          HOST_B,
          { "chat-b": lit({ pendingFork: true, pendingApproval: true }) },
        ],
      ],
      new Map([[HOST_B, delta]]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <Probe hostId={HOST_B} chatId="chat-b" />
          <AttestedProbe
            testId="attested"
            originHostId={HOST_B}
            chatId="chat-b"
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "fork,approval",
      );
      expect(screen.getByTestId("attested").textContent).toBe("fork");
    });

    hostRaisedRow = true;
    act(() => useCloudNotificationsStore.setState({ copyVersion: 88 }));
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([87, 88]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "fork,approval",
      );
      expect(screen.getByTestId("attested").textContent).toBe("fork,approval");
    });
  });

  it("merges rows from both indicator chunks and applies the second chunk's hide", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const chatIds = Array.from(
      { length: HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP + 1 },
      (_value, index) => `chat-${String(index).padStart(4, "0")}`,
    );
    const addedId = chatIds[0];
    const hiddenId = chatIds[chatIds.length - 1];
    const copiedRow = cloudApprovalRow({
      entryId: "copy-last",
      originHostId: HOST_B,
      chatId: hiddenId,
    });
    useCloudNotificationsStore.setState({
      rows: { "copy-last": copiedRow },
      copyVersion: 84,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const harness = createHarnessWith(
      [],
      new Map([
        [
          HOST_B,
          (params) =>
            params.chatIds.includes(addedId)
              ? {
                  rows: [
                    cloudApprovalRow({
                      entryId: "local-first",
                      originHostId: HOST_B,
                      chatId: addedId,
                    }).entry,
                  ],
                  patches: [],
                  hiddenIds: [],
                  copyVersion: 84,
                }
              : {
                  rows: [
                    cloudApprovalRow({
                      entryId: "local-last",
                      originHostId: HOST_B,
                      chatId: hiddenId,
                    }).entry,
                  ],
                  patches: [],
                  hiddenIds: ["copy-last"],
                  copyVersion: 84,
                },
        ],
      ]),
      NO_DELAYED_ANSWERS,
    );

    render(
      createElement(
        QueryClientProvider,
        { client: harness.queryClient },
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(
            chatIds.map((chatId) => ({ hostId: HOST_B, chatId })),
          )}
        >
          {chatIds.map((chatId) => (
            <Probe key={chatId} hostId={HOST_B} chatId={chatId} />
          ))}
          <ChatCountProbe
            testId="hidden-count"
            originHostId={HOST_B}
            chatId={hiddenId}
          />
        </ChatIndicatorHostScopes>,
      ),
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(2);
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([84, 84]);
      expect(screen.getByTestId(`probe-${HOST_B}-${addedId}`).textContent).toBe(
        "approval",
      );
      expect(
        screen.getByTestId(`probe-${HOST_B}-${hiddenId}`).textContent,
      ).toBe("approval");
      expect(screen.getByTestId("hidden-count").textContent).toBe("1");
    });
  });

  it("uses one chunk's answer for an entity when overlapping snapshots disagree", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const epicIds = Array.from(
      { length: HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP + 1 },
      (_value, index) => `epic-${String(index).padStart(4, "0")}`,
    );
    const chatIds = Array.from(
      { length: HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP + 1 },
      (_value, index) => `chat-${String(index).padStart(4, "0")}`,
    );
    const firstEpic = epicIds[0];
    const lastEpic = epicIds[epicIds.length - 1];
    const targetChat = chatIds[0];
    const copiedRow = cloudApprovalRow({
      entryId: "copy-overlap",
      originHostId: HOST_B,
      chatId: targetChat,
    });
    const raisedForEpic = cloudApprovalRow({
      entryId: "local-overlap",
      originHostId: HOST_B,
      chatId: targetChat,
      epicId: lastEpic,
    }).entry;
    useCloudNotificationsStore.setState({
      rows: { "copy-overlap": copiedRow },
      copyVersion: 88,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const harness = createHarnessWith(
      [],
      new Map([
        [
          HOST_B,
          (params) => {
            if (
              params.epicIds.includes(lastEpic) &&
              params.chatIds.includes(targetChat)
            ) {
              return {
                rows: [raisedForEpic],
                patches: [],
                hiddenIds: [],
                copyVersion: 88,
              };
            }
            if (
              params.epicIds.includes(firstEpic) &&
              params.chatIds.includes(targetChat)
            ) {
              return {
                rows: [],
                patches: [],
                hiddenIds: ["copy-overlap"],
                copyVersion: 88,
              };
            }
            return {
              rows: [],
              patches: [],
              hiddenIds: [],
              copyVersion: 88,
            };
          },
        ],
      ]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <HookIndicatorsProbe
          testId="overlap-indicator"
          epicIds={epicIds}
          chatIds={chatIds}
          chatId={targetChat}
          chatEpicId={lastEpic}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(4);
      expect(
        JSON.parse(screen.getByTestId("overlap-indicator").textContent),
      ).toEqual({
        aggregateApproval: false,
        aggregateCount: 0,
        hostApproval: false,
        hostCount: 0,
      });
    });
  });

  it("uses only pendingFork when one versioned chunk has no delta yet", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const chatIds = Array.from(
      { length: HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP + 1 },
      (_value, index) => `chat-${String(index).padStart(4, "0")}`,
    );
    const addedId = chatIds[0];
    const copiedId = chatIds[chatIds.length - 1];
    const copiedDone = cloudReadDoneRow({
      entryId: "copy-done-last",
      originHostId: HOST_B,
      chatId: copiedId,
    });
    useCloudNotificationsStore.setState({
      rows: {
        "copy-done-last": {
          ...copiedDone,
          entry: { ...copiedDone.entry, readAt: null },
        },
      },
      copyVersion: 85,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const harness = createHarnessWith(
      [
        [
          HOST_B,
          {
            [addedId]: lit({ pendingApproval: true }),
            [copiedId]: lit({ pendingFork: true, pendingApproval: true }),
          },
        ],
      ],
      new Map([
        [
          HOST_B,
          (params) =>
            params.chatIds.includes(addedId)
              ? {
                  rows: [
                    cloudApprovalRow({
                      entryId: "local-first",
                      originHostId: HOST_B,
                      chatId: addedId,
                    }).entry,
                  ],
                  patches: [],
                  hiddenIds: [],
                  copyVersion: 85,
                }
              : null,
        ],
      ]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes(
            chatIds.map((chatId) => ({ hostId: HOST_B, chatId })),
          )}
        >
          <Probe hostId={HOST_B} chatId={addedId} />
          <Probe hostId={HOST_B} chatId={copiedId} />
          <UnreadProbe
            testId="copied-row"
            originHostId={HOST_B}
            chatId={copiedId}
          />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.asked).toHaveLength(2);
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([85, 85]);
      expect(screen.getByTestId(`probe-${HOST_B}-${addedId}`).textContent).toBe(
        "",
      );
      expect(
        screen.getByTestId(`probe-${HOST_B}-${copiedId}`).textContent,
      ).toBe("fork");
      expect(screen.getByTestId("copied-row").textContent).toBe("fork,unread");
    });
  });

  it("holds only the same host's pending fork while the copy version changes", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {},
      copyVersion: 86,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const delayedAnswer = Promise.withResolvers<void>();
    const harness = createHarnessWith(
      [
        [
          HOST_B,
          { "chat-b": lit({ pendingFork: true, pendingApproval: true }) },
        ],
      ],
      new Map([
        [
          HOST_B,
          (params) => {
            if (params.copyVersion === null) {
              throw new Error("expected a versioned copy read");
            }
            return {
              rows: [],
              patches: [],
              hiddenIds: [],
              copyVersion: params.copyVersion,
            };
          },
        ],
      ]),
      new Map([[HOST_B, delayedAnswer.promise]]),
    );

    renderStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([86]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "fork",
      );
    });
    act(() => useCloudNotificationsStore.setState({ copyVersion: 87 }));
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([86, 87]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "fork",
      );
    });
    await act(async () => {
      delayedAnswer.resolve();
      await delayedAnswer.promise;
    });
  });

  it("does not report a copy version to a 1.2 host and keeps its existing fold", async () => {
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 2 },
    });
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "entry-b": cloudReadDoneRow({
          entryId: "entry-b",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      },
      copyVersion: 79,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    const harness = createHarness([
      [
        HOST_B,
        {
          "chat-b": lit({
            unreadDone: true,
            unreadCount: 1,
            pendingFork: true,
          }),
        },
      ],
    ]);
    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <UnreadProbe testId="bucket" originHostId={HOST_B} chatId="chat-b" />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([null]);
      expect(screen.getByTestId("bucket").textContent).toBe("fork,unread");
    });
  });

  it("leaves copied rows standing while the reported version is still awaiting", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    const copiedDone = cloudReadDoneRow({
      entryId: "copy-entry",
      originHostId: HOST_B,
      chatId: "chat-b",
    });
    useCloudNotificationsStore.setState({
      rows: {
        "copy-entry": {
          ...copiedDone,
          entry: { ...copiedDone.entry, readAt: null },
        },
      },
      copyVersion: 81,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const mismatchedDelta: HostNotificationsCopyDeltaV19 = {
      rows: [],
      patches: [],
      hiddenIds: ["copy-entry"],
      copyVersion: 80,
    };
    const harness = createHarnessWith(
      [
        [
          HOST_B,
          { "chat-b": lit({ pendingFork: true, pendingApproval: true }) },
        ],
      ],
      new Map([[HOST_B, mismatchedDelta]]),
      NO_DELAYED_ANSWERS,
    );

    render(
      <QueryClientProvider client={harness.queryClient}>
        <ChatIndicatorHostScopes
          freshnessMode="base"
          scopes={chatIndicatorHostScopes([
            { hostId: HOST_B, chatId: "chat-b" },
          ])}
        >
          <Probe hostId={HOST_B} chatId="chat-b" />
          <UnreadProbe testId="bucket" originHostId={HOST_B} chatId="chat-b" />
        </ChatIndicatorHostScopes>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([81]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "fork",
      );
      expect(screen.getByTestId("bucket").textContent).toBe("fork,unread");
    });
  });

  it("sends no copy version while the cloud lane serves and keeps its rows", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {
        "copy-entry": cloudApprovalRow({
          entryId: "copy-entry",
          originHostId: HOST_B,
          chatId: "chat-b",
        }),
      },
      copyVersion: 82,
      hasSnapshot: true,
      connectionState: "connected",
    });
    recordNegotiatedHostManifest(HOST_B, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const delta: HostNotificationsCopyDeltaV19 = {
      rows: [],
      patches: [],
      hiddenIds: ["copy-entry"],
      copyVersion: 82,
    };
    const harness = createHarnessWith(
      [],
      new Map([[HOST_B, delta]]),
      NO_DELAYED_ANSWERS,
    );

    renderStrip(harness, [{ hostId: HOST_B, chatId: "chat-b" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_B)?.copyVersions).toEqual([null]);
      expect(screen.getByTestId(`probe-${HOST_B}-chat-b`).textContent).toBe(
        "approval",
      );
    });
  });

  it("never sends a copy version to the notification host", async () => {
    feedMode.value = "cloud";
    servingHost.value = HOST_A;
    useCloudNotificationsStore.setState({
      rows: {},
      copyVersion: 83,
      hasSnapshot: false,
      connectionState: "unavailable",
    });
    recordNegotiatedHostManifest(HOST_A, {
      "host.notifications.indicatorState": { major: 1, minor: 3 },
    });
    const harness = createHarness([
      [HOST_A, { "chat-a": lit({ pendingFork: true }) }],
    ]);

    renderStrip(harness, [{ hostId: HOST_A, chatId: "chat-a" }]);

    await waitFor(() => {
      expect(harness.hosts.get(HOST_A)?.copyVersions).toEqual([null]);
      expect(screen.getByTestId(`probe-${HOST_A}-chat-a`).textContent).toBe(
        "fork",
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
