import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP } from "@traycer/protocol/host/notifications/contracts";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsEntityRef,
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateRequestV11,
  HostNotificationsIndicatorStateResponse,
  HostNotificationsCopyDeltaFrameV19,
} from "@traycer/protocol/host/notifications/contracts";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useNotificationIndicators,
  useNotificationIndicatorsWithFreshness,
} from "@/hooks/notifications/use-notification-indicators-query";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  useNotificationIndicatorsSnapshot,
  useSurfaceNotificationIndicatorState,
} from "@/components/notifications/notification-indicator-context";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { useCloudIndicatorRows } from "@/stores/notifications/host-copy-delta";
import {
  useMergedNotificationRow,
  useMergedNotificationsActions,
  useMergedNotificationUnreadCount,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";

/**
 * These drive the real derivation end to end: a real `HostClient` over
 * `MockHostMessenger` (so "did the v1 indicator RPC happen?" is observed, not
 * asserted on a spy shape), the real cloud store fed by real snapshot frames,
 * the real `NotificationIndicatorsProvider` context, and the real merged
 * mark-read action. Only the two seams a renderer cannot supply in jsdom - the
 * host runtime binding and stream capability negotiation - are stubbed.
 */

const hostClientRef = vi.hoisted(() => ({
  current: null as HostClient<HostRpcRegistry> | null,
}));
const feedMode = vi.hoisted<{ value: "local" | "cloud" }>(() => ({
  value: "cloud",
}));
const includeOtherOriginInDirectory = vi.hoisted(() => ({ value: false }));

function requireHostClient(): HostClient<HostRpcRegistry> {
  const client = hostClientRef.current;
  if (client === null) throw new Error("host client not created");
  return client;
}

// The binding carries a `directory` as well as a client: the indicator hook
// now resolves its host EXPLICITLY (`useHostClientForHostId`), and that
// resolution consults the directory listing so an explicit id keeps pointing
// at the same machine when the app-wide default moves. A binding without one
// is not a shape the app ever publishes.
const hostDirectoryStub = {
  list: () => Promise.resolve([mockLocalHostEntry]),
  // The local host serves the notification feed, so a read for this same host
  // is never one answered by a feed that is live elsewhere.
  getLocalEntry: () => mockLocalHostEntry,
  onChange: () => ({ dispose: () => undefined }),
};

vi.mock("@/lib/host", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => requireHostClient(),
    useHostBinding: () => ({
      hostClient: requireHostClient(),
      directory: hostDirectoryStub,
    }),
  };
});

// `useHostClientForHostId` reaches the runtime through BOTH entry points: the
// directory listing via `@/lib/host`, and the pinned-requester builder via
// `@/lib/host/runtime`. Mocking only the first leaves the second on the real
// provider, which throws outside `<HostRuntimeProvider>`.
vi.mock("@/lib/host/runtime", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => requireHostClient(),
    useHostBinding: () => ({
      hostClient: requireHostClient(),
      directory: hostDirectoryStub,
    }),
    // The spine must be overridden too: the `importActual` spread would
    // otherwise hand back the REAL hook, which throws outside a provider.
    useHostRuntimeClient: () => requireHostClient(),
  };
});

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

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => mockLocalHostEntry.hostId,
}));
// The fixture used to say "which host" by binding one into the client's slot.
// P4.2 deleted the slot, so the app-wide host is the SELECTION layer's answer
// and a fixture that never seeds it resolves a requester addressing no host -
// which fails as a silent no-op (an action that marks nothing read), not as a
// missing method.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));

// The notification centre reads its host from `useNotificationResolveHost` (the local
// host that owns the streams), not from the app-wide active host. Projected
// from this suite's existing host ref so the scenario it was already
// describing is unchanged.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => mockLocalHostEntry.hostId,
  useNotificationResolveHost: () => ({
    hostId: mockLocalHostEntry.hostId,
    client: requireHostClient(),
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

/** The connected host. Anything originating anywhere else is the multi-host
 * case the v1 indicator structurally cannot see. */
const CONNECTED_HOST_ID = mockLocalHostEntry.hostId;
const OTHER_HOST_ID = "host-b";
const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
type CopyDeltaRow = HostNotificationsCopyDeltaFrameV19["rows"][number];
const ENTITY: HostNotificationsEntityRef = {
  epicId: EPIC_ID,
  chatId: CHAT_ID,
};

interface HostIndicatorStub {
  readonly response: HostNotificationsIndicatorStateResponse;
  readonly requestCount: { value: number };
  readonly requests: HostNotificationsIndicatorStateRequestV11[];
}

interface CloudMarkReadStub {
  readonly calls: string[];
  mode: "applied" | "unavailable" | "never-settles";
}

interface Harness {
  readonly queryClient: QueryClient;
  readonly hostIndicators: HostIndicatorStub;
  readonly cloudMarkRead: CloudMarkReadStub;
  readonly hostBulkCalls: Array<{ beforeUpdatedAt: number; home?: "local" }>;
}

function createHarness(
  hostResponse: HostNotificationsIndicatorStateResponse,
): Harness {
  return createHarnessAnswering(hostResponse, () => hostResponse);
}

/** A harness whose host answers each request through `answer`, for a case
 * where the requests of one surface are not answered alike. */
function createHarnessAnswering(
  hostResponse: HostNotificationsIndicatorStateResponse,
  answer: (
    params: HostNotificationsIndicatorStateRequestV11,
  ) =>
    | HostNotificationsIndicatorStateResponse
    | Promise<HostNotificationsIndicatorStateResponse>,
): Harness {
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    mutations: { retry: false },
  });
  const requestCount = { value: 0 };
  const requests: HostNotificationsIndicatorStateRequestV11[] = [];
  const cloudMarkRead: CloudMarkReadStub = { calls: [], mode: "applied" };
  const hostBulkCalls: Array<{ beforeUpdatedAt: number; home?: "local" }> = [];
  let requestId = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      [
        mockLocalHostEntry,
        mockRemoteHostEntry,
        ...(includeOtherOriginInDirectory.value
          ? [{ ...mockRemoteHostEntry, hostId: OTHER_HOST_ID }]
          : []),
      ].find((entry) => entry.hostId === hostId) ?? null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestId += 1;
        return `request-${String(requestId)}`;
      },
      handlers: {
        "host.notifications.indicatorState": (params) => {
          requestCount.value += 1;
          requests.push(params);
          return answer(params);
        },
        "host.notifications.cloudFeed.markRead": (params) => {
          cloudMarkRead.calls.push(params.entryId);
          if (cloudMarkRead.mode === "never-settles") {
            return new Promise<never>(() => undefined);
          }
          return cloudMarkRead.mode === "applied"
            ? { status: "applied", version: 2 }
            : { status: "unavailable", version: null };
        },
        "host.notifications.markAllRead": (params) => {
          hostBulkCalls.push(params);
          return {};
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  hostClientRef.current = spine.createRequester(mockLocalHostEntry);
  // A session holding a cloud verdict: the cloud-feed mark-read this harness
  // drives re-reads the live verdict at dispatch, so the presumed `cloud`
  // feed mode has to be backed by the status that authorizes it.
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
  return {
    queryClient,
    hostIndicators: { response: hostResponse, requestCount, requests },
    cloudMarkRead,
    hostBulkCalls,
  };
}

/** The empty partition a host answers while its cloud lane carries its rows. */
const EMPTY_HOST_RESPONSE: HostNotificationsIndicatorStateResponse = {
  epics: {},
  chats: {},
  complete: false,
};

/** An entity in a host answer with nothing lit and nothing unread. */
const EMPTY_WIRE_STATE: HostNotificationsIndicatorState = {
  pendingApproval: false,
  pendingInterview: false,
  pendingFork: false,
  unreadFailure: false,
  unreadDone: false,
  unreadCount: 0,
  unreadWorthReading: false,
};

/** Serializes the flags so an assertion names the exact indicator the
 * user sees rather than a boolean in isolation. */
function IndicatorProbe(props: {
  readonly entity: HostNotificationsEntityRef;
  readonly testId: string;
}): ReactNode {
  const state = useSurfaceNotificationIndicatorState(props.entity, null);
  const lit = [
    state.pendingApproval ? "pendingApproval" : null,
    state.pendingInterview ? "pendingInterview" : null,
    state.unreadFailure ? "unreadFailure" : null,
    state.unreadDone ? "unreadDone" : null,
  ].filter((flag): flag is string => flag !== null);
  return (
    <span data-testid={props.testId}>
      {lit.length === 0 ? "none" : lit.join(",")}
    </span>
  );
}

/** The chat's unread count as the surface holds it, with its pending
 * approval, which shows a host answer carrying one has been folded in. */
function CountProbe(props: {
  readonly chatId: string;
  readonly testId: string;
}): ReactNode {
  const indicators = useNotificationIndicatorsSnapshot();
  const state = Object.hasOwn(indicators.chats, props.chatId)
    ? indicators.chats[props.chatId]
    : undefined;
  return (
    <span data-testid={props.testId}>
      {state === undefined
        ? "absent"
        : `${String(state.unreadCount)}${state.pendingApproval ? ",pendingApproval" : ""}`}
    </span>
  );
}

function HostScopedIndicatorProbe(props: {
  readonly entity: HostNotificationsEntityRef;
  readonly originHostId: string;
  readonly testId: string;
}): ReactNode {
  const state = useSurfaceNotificationIndicatorState(
    props.entity,
    props.originHostId,
  );
  const lit = [
    state.pendingApproval ? "pendingApproval" : null,
    state.pendingInterview ? "pendingInterview" : null,
    state.unreadFailure ? "unreadFailure" : null,
    state.unreadDone ? "unreadDone" : null,
  ].filter((flag): flag is string => flag !== null);
  return (
    <span data-testid={props.testId}>
      {lit.length === 0 ? "none" : lit.join(",")}
    </span>
  );
}

/** The row's own read state, so "the icon agrees with the row it represents"
 * is asserted against the rendered row, not against store internals. */
function RowReadProbe(props: { readonly entryId: string }): ReactNode {
  const row = useMergedNotificationRow(cloudNotificationFeedId(props.entryId));
  return <span data-testid="row-read">{rowReadLabel(row)}</span>;
}

function rowReadLabel(row: MergedNotificationRow | null): string {
  if (row === null) return "missing";
  return row.readAt === null ? "unread" : "read";
}

function MarkReadButton(props: { readonly entryId: string }): ReactNode {
  const row = useMergedNotificationRow(cloudNotificationFeedId(props.entryId));
  const actions = useMergedNotificationsActions();
  return (
    <button
      type="button"
      data-testid="mark-read"
      onClick={() => {
        if (row !== null) actions.markAsRead(row);
      }}
    >
      Mark read
    </button>
  );
}

function BulkActionsProbe(): ReactNode {
  const actions = useMergedNotificationsActions();
  const unreadCount = useMergedNotificationUnreadCount();
  return (
    <>
      <span data-testid="bulk-unread-count">{unreadCount}</span>
      <button type="button" onClick={() => actions.markAllAsRead()}>
        Mark all read
      </button>
    </>
  );
}

function CloudIndicatorRowsProbe(): ReactNode {
  const { rows } = useCloudIndicatorRows();
  return (
    <span data-testid="cloud-indicator-rows">
      {Object.keys(rows).sort().join(",")}
    </span>
  );
}

function renderBulkActions(harness: Harness): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <BulkActionsProbe />
    </QueryClientProvider>,
  );
}

function IndicatorSurface(props: {
  readonly epicIds: ReadonlyArray<string>;
  readonly chatIds: ReadonlyArray<string>;
  readonly children: ReactNode;
}): ReactNode {
  const indicators = useNotificationIndicators({
    hostId: null,
    epicIds: props.epicIds,
    chatIds: props.chatIds,
    enabled: props.epicIds.length > 0 || props.chatIds.length > 0,
  });
  return (
    <NotificationIndicatorsProvider indicators={indicators}>
      {props.children}
    </NotificationIndicatorsProvider>
  );
}

/** What one named host's read carries for the chat: the displayed indicators
 * and the positives it attests, each from that host's bucket. */
function NamedHostProbe(props: { readonly hostId: string }): ReactNode {
  const args = {
    hostId: props.hostId,
    epicIds: [],
    chatIds: [CHAT_ID],
    enabled: true,
  };
  const indicators = useNotificationIndicators(args);
  const read = useNotificationIndicatorsWithFreshness(args);
  const describe = (state: HostNotificationsIndicatorState | undefined) =>
    [state?.pendingApproval ? "approval" : "", state?.unreadDone ? "done" : ""]
      .filter((flag) => flag.length > 0)
      .join(",");
  return (
    <>
      <span data-testid="displayed">
        {describe(indicators.byOriginHostId?.[props.hostId]?.chats[CHAT_ID])}
      </span>
      <span data-testid="attested">
        {describe(
          read.hostPositiveIndicators.byOriginHostId?.[props.hostId]?.chats[
            CHAT_ID
          ],
        )}
      </span>
    </>
  );
}

function renderSurface(
  harness: Harness,
  options: {
    readonly epicIds: ReadonlyArray<string>;
    readonly chatIds: ReadonlyArray<string>;
    readonly children: ReactNode;
  },
): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <IndicatorSurface epicIds={options.epicIds} chatIds={options.chatIds}>
        {options.children}
      </IndicatorSurface>
    </QueryClientProvider>,
  );
}

/** One visible cloud entry. The relay only ever sends whole visible
 * snapshots, so a row present here is a row the popover renders. */
function cloudRow(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly readAt: number | null;
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `agent.stopped:${CHAT_ID}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_000,
      readAt: input.readAt,
      kind: "agent.stopped",
      sourceRef: input.entryId,
      severity: "done",
      outcome: "completed",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        outcome: "completed",
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function cloudFailureRow(
  entryId: string,
  originHostId: string,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId,
    coalesceKey: `agent.stopped:${CHAT_ID}`,
    entry: {
      id: entryId,
      updatedAt: 1_000,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: entryId,
      severity: "failure",
      outcome: "errored",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        outcome: "errored",
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function cloudApproval(input: {
  readonly entryId: string;
  readonly originHostId: string;
  readonly readAt: number | null;
  readonly resolvedAt: number | null;
}): HostNotificationsCloudFeedRow {
  return {
    entryId: input.entryId,
    originHostId: input.originHostId,
    coalesceKey: `approval.requested:${CHAT_ID}`,
    entry: {
      id: input.entryId,
      updatedAt: 1_100,
      readAt: input.readAt,
      kind: "approval.requested",
      sourceRef: input.entryId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: input.resolvedAt,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      payload: {
        kind: "approval",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        approvalId: input.entryId,
      },
    },
    presentation: { epicTitle: "Epic", chatTitle: "Chat" },
  };
}

function applyCloudSnapshot(
  rows: ReadonlyArray<HostNotificationsCloudFeedRow>,
  version: number,
): void {
  // The simulated stream was opened for the harness's signed-in user-a.
  useCloudNotificationsStore.setState({ accountId: "user-a" });
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    version,
    summary: {
      totalCount: rows.length,
      unreadCount: rows.filter((row) => row.entry.readAt === null).length,
      attentionCount: 0,
    },
  });
}

function indicatorText(testId: string): string {
  return screen.getByTestId(testId).textContent;
}

async function expectSingleLocalIndicatorRequest(
  harness: Harness,
  input: {
    readonly epicIds: ReadonlyArray<string>;
    readonly chatIds: ReadonlyArray<string>;
  },
): Promise<void> {
  await waitFor(() => {
    expect(harness.hostIndicators.requestCount.value).toBe(1);
    expect(harness.hostIndicators.requests).toEqual([
      {
        epicIds: input.epicIds,
        chatIds: input.chatIds,
        home: "local",
      },
    ]);
  });
}

/** No indicator read was made, and none is in flight: a disabled query
 * never starts one, while an enabled one is fetching from its mount. */
function expectNoIndicatorRequest(harness: Harness): void {
  expect(
    harness.queryClient.isFetching({
      predicate: (query) =>
        JSON.stringify(query.queryKey).includes("indicatorState"),
    }),
  ).toBe(0);
  expect(harness.hostIndicators.requests).toEqual([]);
}

/** An unread app-local failure on the entity. Client-side state that belongs
 * to neither feed, so it must contribute in both modes. */
function seedAppLocalFailure(): void {
  useAppLocalNotificationsStore.getState().activateIdentity("user-a");
  useAppLocalNotificationsStore.getState().upsert({
    id: "terminal-1",
    updatedAt: 1,
    readAt: null,
    kind: "terminal.closed",
    sourceRef: "terminal-1",
    payload: { kind: "chat", epicId: EPIC_ID, chatId: CHAT_ID },
    message: "Terminal closed",
    detail: null,
  });
}

afterEach(() => {
  cleanup();
  hostClientRef.current = null;
  includeOtherOriginInDirectory.value = false;
  feedMode.value = "cloud";
  const cloudStore = useCloudNotificationsStore.getState();
  // `reset` keeps the reads still owed, which outlive a stream session.
  cloudStore.dropOccurrenceReads(Object.keys(cloudStore.occurrenceReads));
  cloudStore.reset();
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("mixed-plane notification indicators", () => {
  it("asks no host while the cloud feed is live, and lights the dot from the cloud row", async () => {
    const harness = createHarness({
      epics: {},
      chats: { [CHAT_ID]: { ...EMPTY_WIRE_STATE, pendingApproval: true } },
      complete: true,
    });
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-b",
          originHostId: OTHER_HOST_ID,
          readAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("unreadDone");
    });
    expectNoIndicatorRequest(harness);
  });

  it("asks the serving host for its whole origin while the cloud feed is not live, and lights the dot from its answer", async () => {
    const harness = createHarness({
      epics: {},
      chats: {
        [CHAT_ID]: { ...EMPTY_WIRE_STATE, unreadDone: true, unreadCount: 1 },
      },
      complete: true,
    });

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("unreadDone");
    });
    await expectSingleLocalIndicatorRequest(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
    });
  });

  it("does not decorate a host-bound tab with another host's same-id feed row", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-b",
          originHostId: OTHER_HOST_ID,
          readAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: (
        <>
          <IndicatorProbe entity={ENTITY} testId="aggregate" />
          <HostScopedIndicatorProbe
            entity={ENTITY}
            originHostId={CONNECTED_HOST_ID}
            testId="connected-host"
          />
          <HostScopedIndicatorProbe
            entity={ENTITY}
            originHostId={OTHER_HOST_ID}
            testId="origin-host"
          />
        </>
      ),
    });

    await waitFor(() => {
      expect(indicatorText("aggregate")).toBe("unreadDone");
      expect(indicatorText("connected-host")).toBe("none");
      expect(indicatorText("origin-host")).toBe("unreadDone");
    });
  });

  it("rolls an unread foreign-host chat entry into its epic without a chat projection", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot(
      [
        cloudApproval({
          entryId: "entry-approval",
          originHostId: OTHER_HOST_ID,
          readAt: null,
          resolvedAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [EPIC_ID],
      chatIds: [],
      children: <IndicatorProbe entity={{ epicId: EPIC_ID }} testId="epic" />,
    });

    await waitFor(() => {
      expect(indicatorText("epic")).toBe("pendingApproval");
    });
  });

  it("keeps a task approval glyph lit after the notification is marked read", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    harness.cloudMarkRead.mode = "never-settles";
    applyCloudSnapshot(
      [
        cloudApproval({
          entryId: "entry-approval",
          originHostId: OTHER_HOST_ID,
          readAt: null,
          resolvedAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [EPIC_ID],
      chatIds: [],
      children: (
        <>
          <IndicatorProbe entity={{ epicId: EPIC_ID }} testId="epic" />
          <RowReadProbe entryId="entry-approval" />
          <MarkReadButton entryId="entry-approval" />
        </>
      ),
    });
    await waitFor(() => {
      expect(indicatorText("epic")).toBe("pendingApproval");
    });

    screen.getByRole("button", { name: "Mark read" }).click();

    await waitFor(() => {
      expect(indicatorText("row-read")).toBe("read");
    });
    expect(indicatorText("epic")).toBe("pendingApproval");
    expect(harness.cloudMarkRead.calls).toEqual(["entry-approval"]);
  });

  it("stops lighting an approval once the cloud row carries resolvedAt", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot(
      [
        cloudApproval({
          entryId: "entry-approval",
          originHostId: OTHER_HOST_ID,
          readAt: null,
          resolvedAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });
    await waitFor(() => {
      expect(indicatorText("chat")).toBe("pendingApproval");
    });

    applyCloudSnapshot(
      [
        cloudApproval({
          entryId: "entry-approval",
          originHostId: OTHER_HOST_ID,
          readAt: null,
          resolvedAt: 2_000,
        }),
      ],
      2,
    );

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("none");
    });
  });

  it("clears the icon on mark-read before any request settles", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    // The mutation never resolves, so anything that clears the icon can only
    // be the optimistic set-once marker - never a host or cloud round trip.
    harness.cloudMarkRead.mode = "never-settles";
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-b",
          originHostId: OTHER_HOST_ID,
          readAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: (
        <>
          <IndicatorProbe entity={ENTITY} testId="chat" />
          <RowReadProbe entryId="entry-b" />
          <MarkReadButton entryId="entry-b" />
        </>
      ),
    });
    await waitFor(() => {
      expect(indicatorText("chat")).toBe("unreadDone");
    });

    screen.getByRole("button", { name: "Mark read" }).click();

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("none");
    });
    expect(indicatorText("row-read")).toBe("read");
    expect(harness.cloudMarkRead.calls).toEqual(["entry-b"]);
    // An optimistic cloud mutation asks no host for its indicators.
    expectNoIndicatorRequest(harness);
  });

  it("keeps the icon and the row read through the next snapshot when the cloud cannot take a mark-read, without degrading the read stream", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    harness.cloudMarkRead.mode = "unavailable";
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-b",
          originHostId: OTHER_HOST_ID,
          readAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: (
        <>
          <IndicatorProbe entity={ENTITY} testId="chat" />
          <RowReadProbe entryId="entry-b" />
          <MarkReadButton entryId="entry-b" />
        </>
      ),
    });
    await waitFor(() => {
      expect(indicatorText("chat")).toBe("unreadDone");
    });

    screen.getByRole("button", { name: "Mark read" }).click();

    await waitFor(() => {
      expect(harness.cloudMarkRead.calls).toEqual(["entry-b"]);
      expect(
        useCloudNotificationsStore.getState().occurrenceReads["entry-b"],
      ).toMatchObject({ accountId: "user-a", delivery: "pending" });
    });
    // The read is kept to be sent again, and the refused write does not
    // degrade the read stream.
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "connected",
    );
    expect(indicatorText("row-read")).toBe("read");
    expect(indicatorText("chat")).toBe("none");

    // The server never took the mark, so its next snapshot still says unread.
    // The person did read the row, so neither the row nor the icon goes back.
    act(() => {
      applyCloudSnapshot(
        [
          cloudRow({
            entryId: "entry-b",
            originHostId: OTHER_HOST_ID,
            readAt: null,
          }),
        ],
        2,
      );
    });
    expect(useCloudNotificationsStore.getState().version).toBe(2);
    expect(indicatorText("row-read")).toBe("read");
    expect(indicatorText("chat")).toBe("none");
  });

  it("keeps the cloud's count for a row on the host's origin while the host answers the empty partition", async () => {
    const heldByCloud = cloudRow({
      entryId: "entry-a",
      originHostId: CONNECTED_HOST_ID,
      readAt: null,
    });
    const harness = createHarness({
      epics: {},
      chats: {},
      complete: false,
    });
    applyCloudSnapshot([heldByCloud], 1);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <CountProbe chatId={CHAT_ID} testId="count" />,
    });

    await waitFor(() => {
      expect(indicatorText("count")).toBe("1");
    });
    await expectSingleLocalIndicatorRequest(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
    });
    expect(indicatorText("count")).toBe("1");
  });

  it("counts a notification once when the host answers its whole origin for the same row the cloud snapshot holds", async () => {
    const heldByBoth = cloudRow({
      entryId: "entry-a",
      originHostId: CONNECTED_HOST_ID,
      readAt: null,
    });
    const harness = createHarness({
      epics: {},
      chats: {
        [CHAT_ID]: {
          pendingApproval: true,
          pendingInterview: false,
          pendingFork: false,
          unreadFailure: false,
          unreadDone: true,
          unreadCount: 1,
          unreadWorthReading: true,
        },
      },
      complete: true,
    });
    applyCloudSnapshot([heldByBoth], 1);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <CountProbe chatId={CHAT_ID} testId="count" />,
    });

    await waitFor(() => {
      expect(indicatorText("count")).toBe("1,pendingApproval");
    });
  });

  it("keeps the cloud's count for an id whose chunk has not answered, though another chunk said it was the whole origin", async () => {
    const chatIds = Array.from(
      { length: HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP + 1 },
      (_value, index) => `chat-${String(index).padStart(4, "0")}`,
    );
    const answeredChatId = chatIds[0];
    const silentChatId = chatIds[chatIds.length - 1];
    const harness = createHarnessAnswering(EMPTY_HOST_RESPONSE, (params) =>
      params.chatIds.includes(silentChatId)
        ? new Promise<HostNotificationsIndicatorStateResponse>(() => undefined)
        : {
            epics: {},
            chats: {
              [answeredChatId]: {
                pendingApproval: true,
                pendingInterview: false,
                pendingFork: false,
                unreadFailure: false,
                unreadDone: false,
                unreadCount: 0,
                unreadWorthReading: false,
              },
            },
            complete: true,
          },
    );
    applyCloudSnapshot(
      [answeredChatId, silentChatId].map((chatId) => {
        const row = cloudRow({
          entryId: `entry-${chatId}`,
          originHostId: CONNECTED_HOST_ID,
          readAt: null,
        });
        return { ...row, entry: { ...row.entry, chatId } };
      }),
      1,
    );
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    renderSurface(harness, {
      epicIds: [],
      chatIds,
      children: (
        <>
          <CountProbe chatId={answeredChatId} testId="answered" />
          <CountProbe chatId={silentChatId} testId="silent" />
        </>
      ),
    });

    // The answered chunk has landed once its pending approval is drawn.
    await waitFor(() => {
      expect(indicatorText("answered")).toBe("1,pendingApproval");
    });
    // Both would read "0" if the answered chunk's `complete` were taken to
    // cover every id: it holds no unread record for either chat.
    expect(indicatorText("silent")).toBe("1");
  });

  it("folds unread app-local failures in alongside the cloud rows", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot([], 1);
    seedAppLocalFailure();

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("unreadFailure");
    });
  });
});

describe("local-mode notification indicators", () => {
  it("still derives from the host response on a methodless host", async () => {
    feedMode.value = "local";
    const harness = createHarness({
      complete: true,
      epics: {},
      chats: {
        [CHAT_ID]: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        },
      },
    });
    // A stale cloud replica must not contribute in local mode - the host
    // response is the whole truth there.
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-b",
          originHostId: OTHER_HOST_ID,
          readAt: null,
        }),
      ],
      1,
    );

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("pendingApproval");
    });
    expect(harness.hostIndicators.requestCount.value).toBeGreaterThan(0);
  });

  it("does not decorate another host's bound tab with the active host response", async () => {
    feedMode.value = "local";
    const harness = createHarness({
      complete: true,
      epics: {},
      chats: {
        [CHAT_ID]: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
          unreadWorthReading: true,
        },
      },
    });

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: (
        <>
          <IndicatorProbe entity={ENTITY} testId="aggregate" />
          <HostScopedIndicatorProbe
            entity={ENTITY}
            originHostId={CONNECTED_HOST_ID}
            testId="connected-host"
          />
          <HostScopedIndicatorProbe
            entity={ENTITY}
            originHostId={OTHER_HOST_ID}
            testId="other-host"
          />
        </>
      ),
    });

    await waitFor(() => {
      expect(indicatorText("aggregate")).toBe("unreadDone");
      expect(indicatorText("connected-host")).toBe("unreadDone");
      expect(indicatorText("other-host")).toBe("none");
    });
  });

  it("folds unread app-local failures into the host response", async () => {
    feedMode.value = "local";
    const harness = createHarness({
      complete: true,
      epics: {},
      chats: {
        [CHAT_ID]: {
          unreadFailure: false,
          pendingFork: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
          unreadCount: 1,
          unreadWorthReading: true,
        },
      },
    });
    seedAppLocalFailure();

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("unreadFailure,unreadDone");
    });
  });
});

/** The one answer the host gives for the epic, whichever observer asks. */
const EPIC_ANSWER: HostNotificationsIndicatorStateResponse = {
  complete: false,
  epics: {
    [EPIC_ID]: {
      unreadFailure: false,
      pendingFork: false,
      pendingApproval: false,
      pendingInterview: false,
      unreadDone: true,
      unreadCount: 1,
      unreadWorthReading: true,
    },
  },
  chats: {},
};

/** An ordinary surface: the hook every sidebar, tab and drag chip uses. */
function BaseObserver(props: { readonly testId: string }): ReactNode {
  const indicators = useNotificationIndicators({
    hostId: null,
    epicIds: [EPIC_ID],
    chatIds: [],
    enabled: true,
  });
  return (
    <span data-testid={props.testId}>
      {Object.hasOwn(indicators.epics, EPIC_ID) ? "has-epic" : "no-epic"}
    </span>
  );
}

/** The Activity list's hook: the same key, read under its own freshness. */
function ActivityObserver(props: { readonly testId: string }): ReactNode {
  const read = useNotificationIndicatorsWithFreshness({
    hostId: null,
    epicIds: [EPIC_ID],
    chatIds: [],
    enabled: true,
  });
  return (
    <span data-testid={props.testId}>
      {read.positiveFresh ? "fresh" : "not-fresh"}
    </span>
  );
}

function renderObservers(
  harness: Harness,
  observers: ReactNode,
): { readonly rerender: (observers: ReactNode) => void } {
  const view = render(
    <QueryClientProvider client={harness.queryClient}>
      {observers}
    </QueryClientProvider>,
  );
  return {
    rerender: (next) =>
      view.rerender(
        <QueryClientProvider client={harness.queryClient}>
          {next}
        </QueryClientProvider>,
      ),
  };
}

const settleReads = (): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

describe("a named host's notification indicators", () => {
  it("does not ask a host that does not serve this window, though the cloud feed is not live, and shows its cloud rows", async () => {
    const harness = createHarness({
      epics: {},
      chats: { [CHAT_ID]: { ...EMPTY_WIRE_STATE, pendingApproval: true } },
      complete: true,
    });
    applyCloudSnapshot(
      [
        cloudRow({
          entryId: "entry-b",
          originHostId: mockRemoteHostEntry.hostId,
          readAt: null,
        }),
      ],
      1,
    );
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    render(
      <QueryClientProvider client={harness.queryClient}>
        <NamedHostProbe hostId={mockRemoteHostEntry.hostId} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(indicatorText("displayed")).toBe("done");
    });
    expect(indicatorText("attested")).toBe("");
    expectNoIndicatorRequest(harness);
  });
});

describe("ordinary and Activity notification indicator observers over one key", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("an ordinary second mount inside 60 s reads nothing", async () => {
    const harness = createHarness(EPIC_ANSWER);
    const view = renderObservers(harness, <BaseObserver testId="a" />);
    await vi.waitFor(() => {
      expect(indicatorText("a")).toBe("has-epic");
    });
    expect(harness.hostIndicators.requestCount.value).toBe(1);

    view.rerender(
      <>
        <BaseObserver testId="a" />
        <BaseObserver testId="b" />
      </>,
    );
    await settleReads();

    expect(indicatorText("b")).toBe("has-epic");
    expect(harness.hostIndicators.requestCount.value).toBe(1);
  });

  it("an Activity mount over an answered ordinary cache starts exactly one read, though two mount together", async () => {
    const harness = createHarness(EPIC_ANSWER);
    const view = renderObservers(harness, <BaseObserver testId="a" />);
    await vi.waitFor(() => {
      expect(indicatorText("a")).toBe("has-epic");
    });
    expect(harness.hostIndicators.requestCount.value).toBe(1);

    view.rerender(
      <>
        <BaseObserver testId="a" />
        <ActivityObserver testId="x" />
        <ActivityObserver testId="y" />
      </>,
    );
    await vi.waitFor(() => {
      expect(indicatorText("x")).toBe("fresh");
    });
    await settleReads();

    expect(harness.hostIndicators.requestCount.value).toBe(2);
  });

  it("an ordinary mount after 60 s still reads, though an Activity observer holds the same key", async () => {
    const harness = createHarness(EPIC_ANSWER);
    const view = renderObservers(harness, <ActivityObserver testId="x" />);
    await vi.waitFor(() => {
      expect(indicatorText("x")).toBe("fresh");
    });
    expect(harness.hostIndicators.requestCount.value).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    view.rerender(
      <>
        <ActivityObserver testId="x" />
        <BaseObserver testId="b" />
      </>,
    );
    await settleReads();

    expect(harness.hostIndicators.requestCount.value).toBe(2);
    expect(indicatorText("b")).toBe("has-epic");
  });

  it("an Activity observer is not fresh from an invalidation until the replacement read lands, and an ordinary one keeps showing its answer", async () => {
    let release: (() => void) | null = null;
    let hold = false;
    const harness = createHarnessAnswering(EPIC_ANSWER, async () => {
      if (hold) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return EPIC_ANSWER;
    });
    renderObservers(
      harness,
      <>
        <BaseObserver testId="b" />
        <ActivityObserver testId="x" />
      </>,
    );
    await vi.waitFor(() => {
      expect(indicatorText("x")).toBe("fresh");
    });

    hold = true;
    act(() => {
      void harness.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("indicatorState"),
      });
    });
    await settleReads();

    // Held: the Activity list has no current answer; the ordinary surface
    // keeps drawing the last one it had.
    expect(indicatorText("x")).toBe("not-fresh");
    expect(indicatorText("b")).toBe("has-epic");

    hold = false;
    await act(async () => {
      release?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(indicatorText("x")).toBe("fresh");
  });

  it("an ordinary surface reads and shows what it would alone, with or without an Activity observer", async () => {
    const alone = createHarness(EPIC_ANSWER);
    renderObservers(alone, <BaseObserver testId="b" />);
    await vi.waitFor(() => {
      expect(indicatorText("b")).toBe("has-epic");
    });
    await settleReads();
    const aloneReads = alone.hostIndicators.requestCount.value;
    cleanup();
    useCloudNotificationsStore.getState().reset();

    const beside = createHarness(EPIC_ANSWER);
    renderObservers(
      beside,
      <>
        <ActivityObserver testId="x" />
        <BaseObserver testId="b" />
      </>,
    );
    await vi.waitFor(() => {
      expect(indicatorText("b")).toBe("has-epic");
    });
    await settleReads();

    expect(aloneReads).toBe(1);
    expect(beside.hostIndicators.requestCount.value).toBe(aloneReads);
  });
});

describe("notification host indicators while its copy delta is shown", () => {
  it("marks the notification host's whole origin during its outage without home", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot([], 7);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    useHostNotificationsStore.setState({ copyReport: 7, deltaReader: true });
    renderBulkActions(harness);

    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

    await waitFor(() => {
      expect(harness.hostBulkCalls).toHaveLength(1);
    });
    expect(typeof harness.hostBulkCalls[0]?.beforeUpdatedAt).toBe("number");
    expect(harness.hostBulkCalls[0]).not.toHaveProperty("home");
  });

  it("keeps home local for a serving-null notification host reader", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot([], 7);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    useHostNotificationsStore.setState({ copyReport: 7, deltaReader: false });
    renderBulkActions(harness);

    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

    await waitFor(() => {
      expect(harness.hostBulkCalls).toHaveLength(1);
    });
    expect(harness.hostBulkCalls[0]).toMatchObject({ home: "local" });
  });

  it("marks host B's slice rows locally after its whole-origin bulk write succeeds", async () => {
    includeOtherOriginInDirectory.value = true;
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot([], 7);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    useHostNotificationsStore.getState().setOriginReport(OTHER_HOST_ID, 7);
    useHostNotificationsStore.getState().noteDeltaOrigin(OTHER_HOST_ID);
    useHostNotificationsStore.getState().applyOriginCopyDelta(OTHER_HOST_ID, {
      rows: [
        {
          id: "failure-b",
          updatedAt: 20,
          readAt: null,
          kind: "agent.stopped",
          sourceRef: "failure-b",
          severity: "failure",
          outcome: "errored",
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          payload: {
            kind: "chat",
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            outcome: "errored",
          },
        },
      ],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });
    renderBulkActions(harness);

    expect(screen.getByTestId("bulk-unread-count").textContent).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

    await waitFor(() => {
      expect(harness.hostBulkCalls).toHaveLength(2);
      expect(screen.getByTestId("bulk-unread-count").textContent).toBe("0");
    });
    expect(
      harness.hostBulkCalls.map((call) => Object.hasOwn(call, "home")).sort(),
    ).toEqual([false, true]);
    const wholeOriginCall = harness.hostBulkCalls.find(
      (call) => !Object.hasOwn(call, "home"),
    );
    expect(typeof wholeOriginCall?.beforeUpdatedAt).toBe("number");
  });

  it("lights host B's chat dot from a later origin delta without re-reading indicatorState", async () => {
    const harness = createHarness(EMPTY_HOST_RESPONSE);
    applyCloudSnapshot([], 7);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    useHostNotificationsStore.getState().setOriginReport(OTHER_HOST_ID, 7);
    useHostNotificationsStore.getState().noteDeltaOrigin(OTHER_HOST_ID);

    const failure: CopyDeltaRow = {
      id: "failure-b",
      updatedAt: 20,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: "failure-b",
      severity: "failure",
      outcome: "errored",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        outcome: "errored",
      },
    };

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: (
        <>
          <HostScopedIndicatorProbe
            entity={ENTITY}
            originHostId={OTHER_HOST_ID}
            testId="host-b-chat"
          />
          <CloudIndicatorRowsProbe />
        </>
      ),
    });

    act(() => {
      useHostNotificationsStore.getState().applyOriginCopyDelta(OTHER_HOST_ID, {
        rows: [],
        patches: [],
        hiddenIds: [],
        copyVersion: 7,
      });
    });
    await waitFor(() => {
      expect(harness.hostIndicators.requestCount.value).toBe(1);
      expect(indicatorText("host-b-chat")).toBe("none");
    });

    act(() => {
      useHostNotificationsStore.getState().applyOriginCopyDelta(OTHER_HOST_ID, {
        rows: [failure],
        patches: [],
        hiddenIds: ["copy-failure"],
        copyVersion: 7,
      });
    });

    await waitFor(() => {
      expect(indicatorText("cloud-indicator-rows")).toBe(
        "origin:host-b:failure-b",
      );
      expect(indicatorText("host-b-chat")).toBe("unreadFailure");
    });
    expect(harness.hostIndicators.requestCount.value).toBe(1);

    act(() => {
      applyCloudSnapshot([cloudFailureRow("copy-failure", OTHER_HOST_ID)], 7);
      useHostNotificationsStore.getState().dropOrigin(OTHER_HOST_ID);
    });

    await waitFor(() => {
      expect(indicatorText("cloud-indicator-rows")).toBe("cloud:copy-failure");
      expect(indicatorText("host-b-chat")).toBe("unreadFailure");
    });
    expect(harness.hostIndicators.requestCount.value).toBe(1);
  });

  it("does not ask the serving host while it serves a copy delta, and shows and attests the delta's rows", async () => {
    const hostAnswer: HostNotificationsIndicatorStateResponse = {
      epics: {},
      chats: { [CHAT_ID]: { ...EMPTY_WIRE_STATE, pendingInterview: true } },
      complete: true,
    };
    const harness = createHarness(hostAnswer);
    applyCloudSnapshot([], 7);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const entry = cloudApproval({
      entryId: "host-approval",
      originHostId: CONNECTED_HOST_ID,
      readAt: null,
      resolvedAt: null,
    }).entry;
    useHostNotificationsStore.getState().applyCopyDelta({
      rows: [entry],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });
    useHostNotificationsStore.setState({ copyReport: 7 });

    function PositiveProbe(): ReactNode {
      const state = useNotificationIndicatorsWithFreshness({
        hostId: null,
        epicIds: [],
        chatIds: [CHAT_ID],
        enabled: true,
      });
      const positive =
        state.hostPositiveIndicators.byOriginHostId?.[CONNECTED_HOST_ID]?.chats[
          CHAT_ID
        ];
      return (
        <span data-testid="host-positive">
          {[
            positive?.pendingApproval ? "pendingApproval" : "",
            positive?.pendingInterview ? "pendingInterview" : "",
          ]
            .filter((flag) => flag.length > 0)
            .join(",")}
        </span>
      );
    }

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: (
        <>
          <IndicatorProbe entity={ENTITY} testId="chat" />
          <PositiveProbe />
        </>
      ),
    });

    await waitFor(() => {
      expect(indicatorText("chat")).toBe("pendingApproval");
      expect(indicatorText("host-positive")).toBe("pendingApproval");
    });
    expectNoIndicatorRequest(harness);
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "reconnecting",
    );
  });
});

/** An indicator read the test answers when it chooses. */
interface HeldRead {
  readonly answer: Promise<HostNotificationsIndicatorStateResponse>;
  readonly settle: (response: HostNotificationsIndicatorStateResponse) => void;
}

function holdRead(): HeldRead {
  let settle: (
    response: HostNotificationsIndicatorStateResponse,
  ) => void = () => undefined;
  const answer = new Promise<HostNotificationsIndicatorStateResponse>(
    (resolve) => {
      settle = resolve;
    },
  );
  return { answer, settle: (response) => settle(response) };
}

/** The serving host's whole origin for chat X. */
function wholeOrigin(flags: {
  readonly pendingApproval: boolean;
  readonly unreadDone: boolean;
}): HostNotificationsIndicatorStateResponse {
  return {
    epics: {},
    chats: {
      [CHAT_ID]: {
        ...EMPTY_WIRE_STATE,
        ...flags,
        unreadCount: flags.unreadDone ? 1 : 0,
      },
    },
    complete: true,
  };
}

/** A harness whose host gives `answers` in order, one per read. */
function createHarnessInOrder(
  answers: Array<
    | HostNotificationsIndicatorStateResponse
    | Promise<HostNotificationsIndicatorStateResponse>
  >,
): Harness {
  return createHarnessAnswering(
    EMPTY_HOST_RESPONSE,
    () => answers.shift() ?? EMPTY_HOST_RESPONSE,
  );
}

/** Answers the held read with chat X's finished turn, and waits until the
 * surface draws that answer. */
async function settleRead(
  held: HeldRead,
  pendingApproval: boolean,
): Promise<void> {
  await act(async () => {
    held.settle(wholeOrigin({ pendingApproval, unreadDone: true }));
    await held.answer;
  });
  await waitFor(() => {
    expect(indicatorText("chat")).toContain("unreadDone");
  });
}

describe("the serving host's indicators after it stops being asked", () => {
  it.each([
    { name: "no approval", lit: false, shows: "unreadDone" },
    {
      name: "the approval lit",
      lit: true,
      shows: "pendingApproval,unreadDone",
    },
  ])(
    "shows none of its old answer when the cloud feed stops being live, until its new answer, with $name, lands",
    async ({ lit, shows }) => {
      const next = holdRead();
      const harness = createHarnessInOrder([
        wholeOrigin({ pendingApproval: true, unreadDone: false }),
        next.answer,
      ]);

      renderSurface(harness, {
        epicIds: [],
        chatIds: [CHAT_ID],
        children: <IndicatorProbe entity={ENTITY} testId="chat" />,
      });
      await waitFor(() => {
        expect(indicatorText("chat")).toBe("pendingApproval");
      });

      act(() => {
        applyCloudSnapshot([], 1);
      });
      expect(indicatorText("chat")).toBe("none");

      act(() => {
        useCloudNotificationsStore
          .getState()
          .setConnectionState("reconnecting");
      });
      await waitFor(() => {
        expect(harness.hostIndicators.requests).toHaveLength(2);
      });
      expect(indicatorText("chat")).toBe("none");

      await settleRead(next, lit);
      expect(indicatorText("chat")).toBe(shows);
      expect(harness.hostIndicators.requests).toHaveLength(2);
    },
  );

  it("shows none of its pre-delta answer once it stops serving a copy delta", async () => {
    const next = holdRead();
    const harness = createHarnessInOrder([
      wholeOrigin({ pendingApproval: true, unreadDone: false }),
      next.answer,
    ]);
    applyCloudSnapshot([], 7);
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    renderSurface(harness, {
      epicIds: [],
      chatIds: [CHAT_ID],
      children: <IndicatorProbe entity={ENTITY} testId="chat" />,
    });
    await waitFor(() => {
      expect(indicatorText("chat")).toBe("pendingApproval");
    });

    act(() => {
      useHostNotificationsStore.getState().applyCopyDelta({
        rows: [],
        patches: [],
        hiddenIds: [],
        copyVersion: 7,
      });
      useHostNotificationsStore.setState({ copyReport: 7 });
    });
    expect(indicatorText("chat")).toBe("none");

    act(() => {
      useHostNotificationsStore.setState({ copyDelta: null, copyReport: null });
    });
    await waitFor(() => {
      expect(harness.hostIndicators.requests).toHaveLength(2);
    });
    expect(indicatorText("chat")).toBe("none");

    await settleRead(next, false);
    expect(indicatorText("chat")).toBe("unreadDone");
    expect(harness.hostIndicators.requests).toHaveLength(2);
  });
});
