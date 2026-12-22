/**
 * Integrated human review in the GUI: one continuous flow in
 * the gui-app, through the real consumers.
 *
 * Real: the cloud-feed store fed through a `WsStreamClient`, the merged
 * notification rows and actions, the real notification popover and its
 * activation path, the review queue dialog, and a real `HostClient` over
 * `MockHostMessenger` for the queue's `a2aReview.*` calls.
 *
 * Simulated boundary (an invariant of this file): there is no real host
 * process and no real server. Feed frames and RPC answers stand in for leg
 * A's, and each is parsed with the protocol schema the GUI uses before it is
 * fed (`boundary` below), so a shape the schemas refuse never reaches the GUI.
 * The write RPCs of the notification feed (`markRead`, `clearAll`, ...) go to
 * a recording stub of the notification host, and the feed's answer to each is
 * a frame the test delivers.
 *
 * Cited, not retested: the feed merge rules and the 1.11 / 1.12 server
 * behaviour (03: `notification-feed-merge.test.ts`, the protocol's
 * `a2a-review-pending.test.ts`) and the queue internals
 * (`a2a-review-queue-dialog*.test.tsx`, `a2a-review-selection.test.ts`).
 * What this file adds is the continuity. The stores are module singletons,
 * so the current and the older client run one after the other.
 */
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  WsStreamClient,
  type ParamsOf,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV111,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV112,
  visibleHostNotificationKinds,
} from "@traycer/protocol/host/notifications/host-notifications";
import type {
  HostNotificationsCloudFeedRowV112,
  HostNotificationsCloudFeedSummary,
} from "@traycer/protocol/host/notifications/contracts";
import {
  a2aReviewDecideResponseSchema,
  a2aReviewListResponseSchema,
  type A2aReviewDecideResponse,
  type A2aReviewListResponse,
} from "@traycer/protocol/host/a2a-review/schemas";
import { A2aReviewQueueDialogHost } from "@/components/a2a-review/a2a-review-queue-dialog";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import {
  earlierDecision,
  REVIEW_ENVIRONMENT_ID,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import { __resetAppLocalNotificationsStoreForTests } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { __resetNotificationsStoreForTests } from "@/stores/notifications/notifications-store";
import {
  openCloudNotificationsStream,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useA2aReviewQueueStore } from "@/stores/a2a-review/a2a-review-queue-store";
import {
  button,
  checkboxOf,
  decideButton,
  dialogText,
  installHost,
  manyRows,
  queue,
  resetQueue,
  receiptText,
  rowIds,
  setUpQueueTest,
  tabText,
  tearDownQueueTest,
  windowAuth,
} from "./a2a-review-dialog-fixture";

// The queue dialog's host and environment list are the fixture's.
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state = await import("./a2a-review-dialog-state");
  return { useHostClientForHostId: () => state.hostClient.current };
});

vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const state = await import("./a2a-review-dialog-state");
  return {
    useEnvironmentListQuery: () => ({
      data: { environments: state.environments.current },
    }),
  };
});

/** The notification host's write RPCs, recorded, and what it answers. */
const notificationHost = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; params: unknown }>,
  binding: null as { hostClient: unknown; auth: unknown } | null,
}));

vi.mock("@/lib/host", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => notificationHost.binding };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-notification-window",
}));

vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => "host-notification-window",
  useNotificationResolveHost: () => ({
    hostId: "host-notification-window",
    client: notificationHost.binding?.hostClient ?? null,
  }),
}));

vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  return {
    ...actual,
    useNotificationFeedMode: () => "cloud",
    useNotificationFeedModeSettling: () => false,
  };
});

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const reconnectEngine = createHostReconnectEngine();
const VIEWER = "viewer-A";
const ENV = REVIEW_ENVIRONMENT_ID;
const CLOUD_ORIGIN = "00000000-0000-0000-0000-000000000000";
const FEED_SURFACE = {
  method: "host.notifications.cloudFeed.subscribe",
} as const;

class FeedSession implements IStreamSession {
  private frames: ServerFrameHandler | null = null;
  constructor(private readonly negotiated: SchemaVersion) {}
  sendClientFrame(): void {}
  onServerFrame(handler: ServerFrameHandler): void {
    this.frames = handler;
  }
  onStatusChange(_handler: StatusChangeHandler): void {}
  getNegotiatedSchemaVersion(): SchemaVersion {
    return this.negotiated;
  }
  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}
  close(): void {}
  emit(envelope: StreamFrameEnvelope): void {
    this.frames?.(envelope, null);
  }
}

/** A real `WsStreamClient` whose one subscription is a session the test drives. */
class FeedClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly session: FeedSession;
  constructor(negotiated: SchemaVersion) {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("the feed client opens no websocket");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
    this.session = new FeedSession(negotiated);
  }
  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.session;
  }
}

/** What the boundary let through, so the contract is asserted once, at the end. */
const boundary = {
  frames: [] as string[],
  answers: [] as string[],
};

const pendingRow = (
  entryId: string,
  pendingCount: number,
  revision: number,
  readAt: number | null,
): HostNotificationsCloudFeedRowV112 => ({
  entryId,
  originHostId: CLOUD_ORIGIN,
  coalesceKey: `a2a-review-queue:${ENV}`,
  entry: {
    id: entryId,
    updatedAt: 100 + revision,
    readAt,
    kind: "a2a.review.pending",
    sourceRef: null,
    severity: "needs_action",
    outcome: "completed",
    epicId: null,
    chatId: null,
    payload: {
      kind: "a2a_review_pending",
      environmentId: ENV,
      pendingCount,
      revision,
    },
  },
  presentation: { epicTitle: null, chatTitle: null },
});

const ordinaryRow = (): HostNotificationsCloudFeedRowV112 => ({
  entryId: "entry-done",
  originHostId: mockLocalHostEntry.hostId,
  coalesceKey: "agent.stopped:chat-cloud",
  entry: {
    id: "entry-done",
    updatedAt: 90,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: "entry-done",
    severity: "done",
    outcome: "completed",
    epicId: "epic-cloud",
    chatId: "chat-cloud",
    payload: {
      kind: "chat",
      epicId: "epic-cloud",
      chatId: "chat-cloud",
      agentName: "Cloud agent",
      taskTitle: "Cloud task",
      outcome: "completed",
    },
  },
  presentation: { epicTitle: "Cloud task", chatTitle: "Cloud agent" },
});

function summaryOf(
  rows: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
): HostNotificationsCloudFeedSummary {
  return {
    totalCount: rows.length,
    unreadCount: rows.filter((row) => row.entry.readAt === null).length,
    attentionCount: rows.filter(
      (row) =>
        row.entry.severity === "needs_action" && row.entry.readAt === null,
    ).length,
  };
}

/**
 * The cloud's feed for one account, as its merge service keeps it: every write
 * that changes the feed produces the next version, a bulk read marks only the
 * ordinary rows (a team's waiting count is read by its own id and ended only
 * by the cloud), and Clear all removes only the ordinary rows. A write's
 * answer carries the version it produced, and the snapshot delivered after it
 * carries that same version.
 */
interface FeedWorld {
  version: number;
  rows: HostNotificationsCloudFeedRowV112[];
  clock: number;
}

const feedWorld: FeedWorld = { version: 0, rows: [], clock: 1_000 };

const PENDING_KIND = "a2a.review.pending";

function resetFeedWorld(rows: HostNotificationsCloudFeedRowV112[]): void {
  feedWorld.version = 1;
  feedWorld.rows = rows;
  feedWorld.clock = 1_000;
}

/** A change the cloud makes on its own (a new count, a decided group): the next version. */
function cloudChanges(rows: HostNotificationsCloudFeedRowV112[]): void {
  feedWorld.version += 1;
  feedWorld.rows = rows;
}

function withReadAt(
  row: HostNotificationsCloudFeedRowV112,
  readAt: number,
): HostNotificationsCloudFeedRowV112 {
  return { ...row, entry: { ...row.entry, readAt } };
}

/** The merge service's answer to a write the GUI sent, which also moves the feed. */
function applyWrite(method: string, params: unknown): unknown {
  // Only the cloud feed's own writes reach its merge service.
  if (!method.startsWith("host.notifications.cloudFeed.")) return { ok: true };
  feedWorld.clock += 10;
  const readAt = feedWorld.clock;
  const record =
    typeof params === "object" && params !== null
      ? (params as Record<string, unknown>)
      : {};
  if (method === "host.notifications.cloudFeed.markRead") {
    feedWorld.rows = feedWorld.rows.map((row) =>
      row.entryId === record.entryId && row.entry.readAt === null
        ? withReadAt(row, readAt)
        : row,
    );
  } else if (method === "host.notifications.cloudFeed.markAllRead") {
    feedWorld.rows = feedWorld.rows.map((row) =>
      row.entry.kind !== PENDING_KIND && row.entry.readAt === null
        ? withReadAt(row, readAt)
        : row,
    );
  } else if (method === "host.notifications.cloudFeed.clearAll") {
    feedWorld.rows = feedWorld.rows.filter(
      (row) => row.entry.kind === PENDING_KIND,
    );
  }
  feedWorld.version += 1;
  return { status: "applied", version: feedWorld.version };
}

/** The feed as a client at `minor` is sent it: a server hides kinds it lacks. */
function deliverFeed(client: FeedClient, minor: 11 | 12): void {
  const visible = visibleHostNotificationKinds(FEED_SURFACE, {
    major: 1,
    minor,
  });
  const shown = feedWorld.rows.filter((row) =>
    visible.includes(row.entry.kind),
  );
  const schema =
    minor === 12
      ? hostNotificationsCloudFeedSubscribeServerFrameSchemaV112
      : hostNotificationsCloudFeedSubscribeServerFrameSchemaV111;
  const frame = schema.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    connectionState: "connected",
    version: feedWorld.version,
    rows: shown,
    summary: summaryOf(shown),
  });
  boundary.frames.push(
    `@1.${minor} v${feedWorld.version} ${shown.length} rows`,
  );
  act(() => {
    client.session.emit(frame);
  });
}

/** What the cloud-feed store has observed: the version of the feed it shows. */
const observedVersion = (): number | null =>
  useCloudNotificationsStore.getState().version;

/** The cloud's confirmed versions the store holds for this client's writes, before a snapshot carries them. */
const overlay = () => useCloudNotificationsStore.getState().mutationOverlay;

/** An answer the queue's host RPC gives, parsed with the schema the GUI reads. */
function answerList(response: A2aReviewListResponse): A2aReviewListResponse {
  boundary.answers.push("list");
  return a2aReviewListResponseSchema.parse(response);
}

function answerDecide(
  response: A2aReviewDecideResponse,
): A2aReviewDecideResponse {
  boundary.answers.push("decide");
  return a2aReviewDecideResponseSchema.parse(response);
}

/** Serves the queue's pages from `queue.rows`, as the host would. */
function serveQueue(): void {
  queue.list = (request) => {
    const start =
      request.afterReviewId === null
        ? 0
        : queue.rows.findIndex(
            (row) => row.reviewId === request.afterReviewId,
          ) + 1;
    return answerList({
      status: "ok",
      environmentId: request.environmentId,
      pendingCount: queue.rows.length,
      reviews: queue.rows.slice(start, start + request.limit),
    });
  };
}

function bindNotificationHost(): void {
  const hostClient = {
    request: (method: string, params: unknown): Promise<unknown> => {
      notificationHost.calls.push({ method, params });
      return Promise.resolve(applyWrite(method, params));
    },
    requestWithSignalRequiringHostMethodVersion: (
      method: string,
      params: unknown,
    ): Promise<unknown> => {
      notificationHost.calls.push({ method, params });
      return Promise.resolve(applyWrite(method, params));
    },
    getActiveHostId: () => "host-notification-window",
    createRequesterForHostId: () => hostClient,
  };
  notificationHost.binding = { hostClient, auth: windowAuth() };
}

const callsOf = (method: string) =>
  notificationHost.calls.filter((call) => call.method === method);

function Shell(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <NotificationsPopover
        variant="center"
        onNavigate={() => undefined}
        headingRef={headingRef}
        shellRef={shellRef}
        shellStyle={{}}
        onFilterMenuOpenChange={() => undefined}
      />
      <A2aReviewQueueDialogHost />
    </>
  );
}

function mountApp(): void {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Shell />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** Lets the fake clock and the promises it holds settle. */
async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const titles = (): string[] =>
  screen.queryAllByTestId("notification-title").map((el) => el.textContent);

function pendingNotification(): HTMLElement {
  const row = screen
    .getAllByTestId("notification-entry")
    .find((entry) => /waiting for/.test(entry.textContent));
  if (row === undefined) throw new Error("expected the waiting-review row");
  return row;
}

beforeEach(async () => {
  // The window's real sign-in on 05's harness, before the clock is faked.
  await setUpQueueTest();
  vi.useFakeTimers();
  focusManager.setFocused(true);
  __resetTabNavigationControllerForTesting();
  __resetNotificationsStoreForTests();
  __resetHostNotificationsStoreForTests();
  __resetAppLocalNotificationsStoreForTests();
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: [], nextCursor: null },
    summary: { unreadCount: 0, attentionCount: 0 },
  });
  useCloudNotificationsStore.getState().reset();
  useNotificationsPopoverStore.setState({
    open: false,
    unreadOnly: false,
    severities: ALL_NOTIFICATION_SEVERITIES,
    categories: ALL_NOTIFICATION_CATEGORIES,
    originUnavailable: false,
    originUnavailableHostLabel: null,
  });
  notificationHost.calls.length = 0;
  boundary.frames.length = 0;
  boundary.answers.length = 0;
  bindNotificationHost();
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  useCloudNotificationsStore.getState().reset();
  notificationHost.binding = null;
  tearDownQueueTest();
  vi.useRealTimers();
});

describe("a team's review queue, from the notice to the last decision", () => {
  it("runs one flow on the current client: entry, read and clear, decisions, clear-down", async () => {
    resetQueue(manyRows(2));
    serveQueue();
    queue.bodies = { "r-001": "Please run the migration." };
    installHost(queue);
    const client = new FeedClient({ major: 1, minor: 12 });
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      VIEWER,
      null,
      null,
    );
    mountApp();

    // 1. Entry: one pending entry, two messages waiting.
    const ordinary = ordinaryRow();
    resetFeedWorld([ordinary, pendingRow("pending-1", 2, 1, null)]);
    deliverFeed(client, 12);
    await settle(0);
    expect(observedVersion()).toBe(feedWorld.version);
    expect(titles()).toContain("2 messages waiting for your team's review");
    fireEvent.click(within(pendingNotification()).getAllByRole("button")[0]);
    await settle(50);
    // The queue admits through the window's real sign-in, and shows its rows.
    expect(useA2aReviewQueueStore.getState().viewerId).toBe(VIEWER);
    expect(useA2aReviewQueueStore.getState().target).toEqual({
      hostId: null,
      environmentId: ENV,
    });
    expect(rowIds()).toEqual(["r-001", "r-002"]);
    fireEvent.click(button("Close"));
    await settle(0);

    // 2. Read and clear. Activating the notice acknowledged it by id, and the
    // cloud answered with the version that write produced.
    const marked = callsOf("host.notifications.cloudFeed.markRead");
    expect(marked).toMatchObject([{ params: { entryId: "pending-1" } }]);
    expect(overlay().entryReads["pending-1"]?.confirmed?.floor).toBe(2);
    deliverFeed(client, 12);
    await settle(0);
    expect(observedVersion()).toBe(feedWorld.version);
    expect(feedWorld.version).toBe(2);
    const readBefore = feedWorld.rows.find((row) => row.entryId === "pending-1")
      ?.entry.readAt;
    expect(readBefore).not.toBeNull();

    fireEvent.click(screen.getByTestId("notifications-mark-all-read"));
    await settle(50);
    expect(callsOf("host.notifications.cloudFeed.markAllRead")).toMatchObject([
      { params: { observedVersion: 2 } },
    ]);
    expect(overlay().bulkReads.map((read) => read.floor)).toEqual([3]);
    deliverFeed(client, 12);
    await settle(0);
    expect(observedVersion()).toBe(3);
    // The bulk read marked the ordinary row; the count was read by its own id only.
    const afterBulk = new Map(
      feedWorld.rows.map((row) => [row.entryId, row.entry.readAt]),
    );
    expect(afterBulk.get("entry-done")).not.toBeNull();
    expect(afterBulk.get("pending-1")).toBe(readBefore);

    fireEvent.click(screen.getByTestId("notifications-clear-all"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    await settle(50);
    const clears = callsOf("host.notifications.cloudFeed.clearAll");
    expect(clears).toMatchObject([{ params: { observedVersion: 3 } }]);
    expect(JSON.stringify(clears[0]?.params)).not.toContain("pending-1");
    expect(overlay().bulkClears.map((clear) => clear.floor)).toEqual([4]);
    deliverFeed(client, 12);
    await settle(0);
    expect(observedVersion()).toBe(4);
    expect(titles()).toEqual(["2 messages waiting for your team's review"]);
    fireEvent.click(within(pendingNotification()).getAllByRole("button")[0]);
    await settle(50);
    expect(rowIds()).toEqual(["r-001", "r-002"]);

    // The queue: the desk reads the first message on its own (once for each
    // opening), and its body arrives through a real read.
    expect(queue.read).toEqual([
      { environmentId: ENV, reviewIds: ["r-001"] },
      { environmentId: ENV, reviewIds: ["r-001"] },
    ]);
    expect(dialogText()).toContain("Please run the migration.");
    boundary.answers.push("read");

    fireEvent.click(checkboxOf("r-001"));
    fireEvent.click(checkboxOf("r-002"));
    expect(decideButton("approve", 2)).toBeTruthy();

    // A third message arrives on the poll: only the original two stay selected.
    queue.rows = manyRows(3);
    cloudChanges([pendingRow("pending-2", 3, 2, null)]);
    deliverFeed(client, 12);
    await settle(16_000);
    expect(observedVersion()).toBe(feedWorld.version);
    // The new message waits behind "Show"; the selection and its decision
    // are the two it was made of.
    expect(rowIds()).toEqual(["r-001", "r-002"]);
    expect(screen.getByTestId("a2a-review-queue-arrivals").textContent).toBe(
      "1 new message · Show",
    );
    expect(tabText("waiting")).toBe("Waiting3");
    expect(titles()).toEqual(["3 messages waiting for your team's review"]);
    expect(decideButton("approve", 2)).toBeTruthy();
    fireEvent.click(screen.getByTestId("a2a-review-queue-arrivals"));
    await settle(50);
    expect(rowIds()).toEqual(["r-001", "r-002", "r-003"]);
    expect(checkboxOf("r-003").getAttribute("aria-checked")).toBe("false");
    expect(decideButton("approve", 2)).toBeTruthy();

    // 3. Bulk approval: message 1 was rejected by another admin first.
    fireEvent.change(screen.getByLabelText(/^Comment/), {
      target: { value: "Batch note." },
    });
    queue.decide = (request) => {
      queue.rows = queue.rows.filter(
        (row) => !request.reviewIds.includes(row.reviewId),
      );
      return answerDecide({
        status: "ok",
        environmentId: request.environmentId,
        results: [
          {
            reviewId: "r-001",
            outcome: "already_reviewed",
            decision: earlierDecision({
              decision: "reject",
              comment: "OTHER-ADMIN-PRIVATE-NOTE",
            }),
            state: "rejected",
            withheldReason: null,
          },
          { reviewId: "r-002", outcome: "approved" },
        ],
      });
    };
    fireEvent.click(decideButton("approve", 2));
    await settle(50);
    expect(queue.decided).toEqual([
      {
        environmentId: ENV,
        reviewIds: ["r-001", "r-002"],
        decision: "approve",
        comment: "Batch note.",
      },
    ]);
    expect(receiptText()).toBe("2 messages decided");
    fireEvent.click(screen.getByTestId("a2a-review-queue-tab-decided"));
    await settle(50);
    const outcomes = screen.getByTestId("a2a-review-queue-decided").textContent;
    expect(outcomes).toContain("Already rejected by another admin");
    expect(outcomes).toContain("Approved and queued for delivery");
    expect(dialogText()).not.toContain("OTHER-ADMIN-PRIVATE-NOTE");
    cloudChanges([pendingRow("pending-3", 1, 3, null)]);
    deliverFeed(client, 12);
    await settle(0);
    expect(observedVersion()).toBe(feedWorld.version);
    expect(titles()).toEqual(["1 message waiting for your team's review"]);

    // 4. Reject the last one: the queue clears and the row leaves.
    await settle(16_000);
    fireEvent.click(screen.getByTestId("a2a-review-queue-tab-waiting"));
    await settle(50);
    expect(rowIds()).toEqual(["r-003"]);
    queue.decide = (request) => {
      queue.rows = [];
      return answerDecide({
        status: "ok",
        environmentId: request.environmentId,
        results: [{ reviewId: "r-003", outcome: "rejected" }],
      });
    };
    // The last message became current while the rest left: Continue re-arms.
    fireEvent.click(screen.getByTestId("a2a-review-queue-arm"));
    await settle(50);
    fireEvent.click(decideButton("reject", null));
    await settle(50);
    expect(queue.decided.at(-1)).toMatchObject({
      reviewIds: ["r-003"],
      decision: "reject",
    });
    cloudChanges([]);
    deliverFeed(client, 12);
    await settle(0);
    expect(observedVersion()).toBe(feedWorld.version);
    expect(titles()).toEqual([]);
    expect(Object.keys(useCloudNotificationsStore.getState().rows)).toEqual([]);
    close();

    expect(boundary.frames.every((frame) => frame.startsWith("@1.12"))).toBe(
      true,
    );
    expect(boundary.answers).toEqual(
      expect.arrayContaining(["decide", "list", "read"]),
    );
  });

  it("never shows the kind to an older client, at any step, and nothing it does marks the entry read", async () => {
    const client = new FeedClient({ major: 1, minor: 11 });
    const close = openCloudNotificationsStream(
      reconnectEngine,
      client,
      VIEWER,
      null,
      null,
    );
    mountApp();
    // The server hides the kind from this client because the older frame
    // schema refuses it (the protocol's own check, cited).
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV111.safeParse({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 1,
        rows: [pendingRow("pending-1", 2, 1, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      }).success,
    ).toBe(false);

    const ordinary = ordinaryRow();
    resetFeedWorld([ordinary, pendingRow("pending-1", 2, 1, null)]);
    deliverFeed(client, 11);
    await settle(0);
    expect(observedVersion()).toBe(1);
    expect(titles()).toHaveLength(1);
    expect(titles().some((title) => /waiting for/.test(title))).toBe(false);

    cloudChanges([ordinary, pendingRow("pending-2", 3, 2, null)]);
    deliverFeed(client, 11);
    await settle(0);
    expect(observedVersion()).toBe(2);
    fireEvent.click(screen.getByTestId("notifications-mark-all-read"));
    await settle(50);
    expect(callsOf("host.notifications.cloudFeed.markAllRead")).toMatchObject([
      { params: { observedVersion: 2 } },
    ]);
    expect(overlay().bulkReads.map((read) => read.floor)).toEqual([3]);
    deliverFeed(client, 11);
    await settle(0);
    expect(observedVersion()).toBe(3);
    fireEvent.click(screen.getByTestId("notifications-clear-all"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    await settle(50);
    // The older client's Clear all names the version it had observed, and the
    // store holds the cloud's confirmation before any snapshot carries it.
    expect(callsOf("host.notifications.cloudFeed.clearAll")).toMatchObject([
      { params: { observedVersion: 3 } },
    ]);
    expect(overlay().bulkClears.map((clear) => clear.floor)).toEqual([4]);
    deliverFeed(client, 11);
    await settle(0);
    expect(observedVersion()).toBe(4);
    // Only the waiting-count entry is left in the cloud's feed, and no write
    // this client made has read it.
    expect(feedWorld.rows.map((row) => row.entryId)).toEqual(["pending-2"]);
    expect(feedWorld.rows.every((row) => row.entry.readAt === null)).toBe(true);
    cloudChanges([pendingRow("pending-3", 1, 3, null)]);
    deliverFeed(client, 11);
    cloudChanges([]);
    deliverFeed(client, 11);
    await settle(0);
    expect(observedVersion()).toBe(feedWorld.version);

    expect(titles()).toEqual([]);
    const kinds = Object.values(useCloudNotificationsStore.getState().rows).map(
      (row) => row?.entry.kind,
    );
    expect(kinds).not.toContain("a2a.review.pending");
    expect(callsOf("host.notifications.cloudFeed.markRead")).toEqual([]);
    expect(JSON.stringify(notificationHost.calls)).not.toContain("pending-");
    expect(feedWorld.rows.filter((row) => row.entry.readAt !== null)).toEqual(
      [],
    );
    expect(useA2aReviewQueueStore.getState().target).toBeNull();
    close();
  });
});
