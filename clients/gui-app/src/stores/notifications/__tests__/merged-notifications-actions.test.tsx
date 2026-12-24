import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV113,
} from "@traycer/protocol/host/notifications/contracts";
import {
  __resetAppLocalNotificationsStoreForTests,
  chatStreamErrorNotification,
  emitChatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  useAttentionNotificationIds,
  useFilteredNotificationTargets,
  useMergedNotificationRow,
  useMergedNotificationRows,
  useMergedNotificationsActions,
  type MergedNotificationRow,
  type MergedNotificationsActions,
} from "@/stores/notifications/merged-notifications";
import { collabInviteRow } from "./collab-invite-row-fixture";

const hostRequestMock = vi.hoisted(() =>
  vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
);
const notificationFeedMode = vi.hoisted<{ value: "local" | "cloud" }>(() => ({
  value: "local",
}));
/** The provider's settling hold: a held `cloud` whose host is re-negotiating. */
const notificationFeedModeSettling = vi.hoisted<{ value: boolean }>(() => ({
  value: false,
}));

/**
 * The minor the CONNECTION carrying the next frame reports, per method.
 *
 * Separate from `notificationFeedMode` on purpose, because the whole point of
 * a dispatch-bound floor is that these two can disagree: the render already
 * settled on `cloud` off one process's handshake, and the frame is written to
 * whatever process is there a moment later. Lowering an entry between the
 * render and the gesture is how a test stands in for the process-replacement
 * gap.
 *
 * Keyed by METHOD rather than a single number because the floors are a class,
 * not one case: a fixture that could only refuse `clearAll` would have let
 * `markAllRead`'s floor land completely unpinned while every suite stayed
 * green.
 */
const negotiatedMinors = vi.hoisted<{ readonly byMethod: Map<string, number> }>(
  () => ({ byMethod: new Map<string, number>() }),
);

/** Every dispatch-bound floor the subject claimed, in order. */
const floorsRequested = vi.hoisted<{ readonly calls: unknown[] }>(() => ({
  calls: [],
}));

interface StubHostClient {
  readonly request: (method: string, params: unknown) => Promise<unknown>;
  readonly getActiveHostId: () => string | null;
  /**
   * The spine resolves a host id into a client (redesign P4.2); production
   * calls this instead of reading a bound host off the client itself.
   */
  readonly createRequesterForHostId: (hostId: string | null) => StubHostClient;
  /**
   * The dispatch a `requiredHostMethodVersion` takes (`use-host-query.ts`).
   *
   * It has to exist here for the same reason the note above gives, and the
   * reason is not hypothetical: this stub HAD no such method, so the moment
   * `clearHostAll` began claiming a floor every cloud-mode clear died on
   * "not a function" and read exactly like a request that was never sent -
   * an under-provisioned mock wearing the shape of a missing feature.
   */
  readonly requestWithSignalRequiringHostMethodVersion: (
    method: string,
    params: unknown,
    signal: AbortSignal | undefined,
    requirement: { readonly method: string; readonly version: SchemaVersion },
  ) => Promise<unknown>;
}

const hostBindingState = vi.hoisted(() => ({
  current: null as { readonly hostClient: StubHostClient } | null,
}));

vi.mock("@/lib/host", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => hostBindingState.current,
  };
});

vi.mock("@/lib/host-error-toast", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/host-error-toast")>();
  return {
    ...actual,
    toastFromHostError: vi.fn(actual.toastFromHostError),
  };
});

// A whole-module factory, so anything the subject imports from here has to be
// re-exported explicitly: the floor CONSTANT would otherwise arrive as
// `undefined` and the dispatch floor would silently claim `@1.undefined`.
// Spread the real module rather than listing values by hand, so the next
// export added there does not have to be discovered by a failing test.
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  return {
    ...actual,
    useNotificationFeedMode: () => notificationFeedMode.value,
    useNotificationFeedModeSettling: () => notificationFeedModeSettling.value,
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () =>
    hostBindingState.current?.hostClient.getActiveHostId() ?? null,
}));

// The notification centre reads its host from `useNotificationResolveHost` (the local
// host that owns the streams), not from the app-wide active host. Projected
// from this suite's existing host ref so the scenario it was already
// describing is unchanged.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () =>
    hostBindingState.current?.hostClient.getActiveHostId() ?? null,
  useNotificationResolveHost: () => ({
    hostId: hostBindingState.current?.hostClient.getActiveHostId() ?? null,
    client: hostBindingState.current?.hostClient ?? null,
  }),
}));

const confirmedWriteSpy = vi.hoisted(() =>
  vi.fn<(accountId: string, writeVersion: number | null) => void>(),
);

// The real module with its one recording edge spied, so the floor a cloud
// write leaves is read off the call the subject actually makes.
vi.mock(
  "@/lib/view-replica/notification-feed-replica",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/lib/view-replica/notification-feed-replica")
      >();
    return {
      ...actual,
      noteNotificationFeedConfirmedWrite: (
        accountId: string,
        writeVersion: number | null,
      ): void => {
        confirmedWriteSpy(accountId, writeVersion);
        actual.noteNotificationFeedConfirmedWrite(accountId, writeVersion);
      },
    };
  },
);

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

import { toast } from "sonner";
import { toastFromHostError } from "@/lib/host-error-toast";

function unsupportedDetails(): FatalErrorDetails {
  return {
    code: "E_HOST_UNSUPPORTED",
    reason: "Method not advertised by this host",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function createWrapper(): (props: {
  readonly children: ReactNode;
}) => ReactNode {
  const queryClient = createTestQueryClient();
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

function createRetryingMutationWrapper(): (props: {
  readonly children: ReactNode;
}) => ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: 1, retryDelay: 0 },
    },
  });
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

function hostPrompt(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Deploy checkout fix",
      taskTitle: "Checkout notifications",
      approvalId: id,
    },
  };
}

function hostDone(
  id: string,
  updatedAt: number,
  readAt: number | null,
): HostNotificationEntry {
  return {
    id,
    updatedAt,
    readAt,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "done",
    outcome: "completed",
    epicId: "epic-1",
    chatId: "chat-1",
    payload: {
      kind: "chat",
      epicId: "epic-1",
      chatId: "chat-1",
      agentName: "Agent",
      taskTitle: "Checkout notifications",
      outcome: "completed",
    },
  };
}

/** One occurrence of the `agent.stopped:chat-1` group. A reopen is a DIFFERENT
 * `entryId` under the same `coalesceKey`, never an edit of this one. */
function cloudDone(
  entryId: string,
  createdAt: number,
  readAt: number | null,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: "host-cloud",
    coalesceKey: "agent.stopped:chat-1",
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt,
      kind: "agent.stopped",
      sourceRef: entryId,
      severity: "done",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        outcome: "completed",
      },
    },
    presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
  };
}

/** `reset` keeps the reads still owed, which outlive a stream session. */
function resetCloudStore(): void {
  const store = useCloudNotificationsStore.getState();
  store.dropOccurrenceReads(Object.keys(store.occurrenceReads));
  store.reset();
}

/** A team's waiting review count: ended only by the cloud, never by a client. */
function cloudReviewPending(
  entryId: string,
): HostNotificationsCloudFeedRowV113 {
  return {
    entryId,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: "a2a-review-queue:env-1",
    entry: {
      id: entryId,
      updatedAt: 3,
      readAt: null,
      kind: "a2a.review.pending",
      sourceRef: null,
      severity: "needs_action",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "a2a_review_pending",
        environmentId: "env-1",
        pendingCount: 2,
        revision: 3,
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}

function applyHostSnapshot(
  entries: ReadonlyArray<HostNotificationEntry>,
  summary: { readonly unreadCount: number; readonly attentionCount: number },
): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: {
      entries: entries.filter(
        (entry) =>
          entry.readAt === null &&
          (entry.severity === "needs_action" || entry.severity === "failure"),
      ),
      nextCursor: null,
    },
    recent: { entries, nextCursor: null },
    summary,
  });
}

/** A session holding a cloud verdict - what `feedMode === "cloud"` presumes. */
function signInForActions(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-actions", userName: "U", email: "u@example.com" },
      { userId: "user-actions", username: "U" },
      [],
    );
}

/** The same session after authn withdrew its verdict, rows still rendered. */
function demoteToUnverified(): void {
  useAuthStore
    .getState()
    .setUnverifiedSession(
      { userId: "user-actions", userName: "U", email: "u@example.com" },
      { userId: "user-actions", username: "U" },
    );
}

/** The computer each request reached, in order. */
const requestedHostIds: string[] = [];

function bindHostClient(): void {
  hostBindingState.current = {
    hostClient: stubHostClient(mockLocalHostEntry.hostId),
  };
}

function stubHostClient(hostId: string): StubHostClient {
  const request: StubHostClient["request"] = (method, params) => {
    requestedHostIds.push(hostId);
    return hostRequestMock(method, params);
  };
  const hostClient: StubHostClient = {
    request,
    getActiveHostId: () => hostId,
    createRequesterForHostId: (requestedHostId) =>
      requestedHostId === null || requestedHostId === hostId
        ? hostClient
        : stubHostClient(requestedHostId),
    // Stands in for the transport's own check, which answers the floor from
    // the handshake of the connection carrying the frame rather than from
    // anything the render observed. `ws-rpc-client.test.ts` pins that the real
    // transport enforces it; this pins that the subject CLAIMS it and that a
    // peer below the floor never receives the frame.
    requestWithSignalRequiringHostMethodVersion: (
      method,
      params,
      _signal,
      requirement,
    ) => {
      floorsRequested.calls.push(requirement);
      // An unset method is AT the floor, so a case that says nothing about
      // versions behaves like a current host; only an explicit entry can
      // refuse.
      const negotiated =
        negotiatedMinors.byMethod.get(requirement.method) ??
        requirement.version.minor;
      if (negotiated < requirement.version.minor) {
        return Promise.reject(
          new HostMethodVersionUnsatisfiedError({
            requirement,
            negotiated: {
              major: requirement.version.major,
              minor: negotiated,
            },
            requestId: "req-floor-refused",
            method,
            hostId,
          }),
        );
      }
      return request(method, params);
    },
  };
  return hostClient;
}

function defaultHostRequest(method: string): Promise<unknown> {
  if (
    method === "host.notifications.markRead" ||
    method === "host.notifications.markAllRead"
  ) {
    return Promise.resolve({ ok: true });
  }
  return Promise.resolve({});
}

function unsupportedHostError(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: `${method} is not supported`,
    requestId: "req-unsupported-method",
    method,
    fatalDetails: {
      code: "E_HOST_UNSUPPORTED",
      reason: "Method not advertised by this host",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function markAllReadCallParams(): { readonly beforeUpdatedAt: number } {
  return hostBeforeUpdatedAtCallParams("host.notifications.markAllRead");
}

function clearAllCallParams(): { readonly beforeUpdatedAt: number } {
  return hostBeforeUpdatedAtCallParams("host.notifications.clearAll");
}

function clearAllRawParams(): Record<string, unknown> {
  const call = hostRequestMock.mock.calls.find(
    (entry) => entry[0] === "host.notifications.clearAll",
  );
  const params: unknown = call === undefined ? undefined : call[1];
  if (!isRecord(params)) {
    throw new Error("expected host.notifications.clearAll params");
  }
  return params;
}

function hostBeforeUpdatedAtCallParams(
  method: "host.notifications.markAllRead" | "host.notifications.clearAll",
): { readonly beforeUpdatedAt: number } {
  const call = hostRequestMock.mock.calls.find((entry) => entry[0] === method);
  const params: unknown = call === undefined ? undefined : call[1];
  if (!isRecord(params)) {
    throw new Error(`expected ${method} params`);
  }
  const beforeUpdatedAt = params["beforeUpdatedAt"];
  if (typeof beforeUpdatedAt !== "number") {
    throw new Error(`expected ${method} params`);
  }
  return { beforeUpdatedAt };
}

/** The exact `useHostQueries` cache key shape for one `indicatorState`
 * request pair: host scope, method, request params, identity suffix. */
type IndicatorQueryKey = readonly [
  "host",
  string,
  "host.notifications.indicatorState",
  {
    readonly epicIds: ReadonlyArray<string>;
    readonly chatIds: ReadonlyArray<string>;
  },
  string,
];

describe("useMergedNotificationsActions markAllAsRead composition", () => {
  beforeEach(() => {
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation(defaultHostRequest);
    hostBindingState.current = null;
    notificationFeedMode.value = "local";
    notificationFeedModeSettling.value = false;
    negotiatedMinors.byMethod.clear();
    floorsRequested.calls.length = 0;
    confirmedWriteSpy.mockClear();
    // The cloud-feed mutations re-read the live verdict at dispatch; a
    // `cloud` feed mode below stands for a session that holds one.
    signInForActions();
    vi.mocked(toastFromHostError).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetHostNotificationsStoreForTests();
    resetCloudStore();
    // An opened session for the signed-in account owns the rows seeded below.
    useCloudNotificationsStore.setState({ accountId: "user-actions" });
    __resetAppLocalNotificationsStoreForTests();
    useAppLocalNotificationsStore.getState().activateIdentity("user-actions");
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
  });

  afterEach(() => {
    cleanup();
    hostBindingState.current = null;
    notificationFeedMode.value = "local";
    notificationFeedModeSettling.value = false;
    negotiatedMinors.byMethod.clear();
    floorsRequested.calls.length = 0;
    useAuthStore.getState().setSignedOut();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    __resetAppLocalNotificationsStoreForTests();
  });

  it("marks every unread host row read without resolving prompts", async () => {
    bindHostClient();
    applyHostSnapshot(
      [
        hostPrompt("prompt-a", 200, null),
        hostPrompt("prompt-b", 150, 40),
        hostDone("done-unread", 100, null),
      ],
      { unreadCount: 2, attentionCount: 1 },
    );

    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        attentionIds: useAttentionNotificationIds(),
      }),
      { wrapper: createWrapper() },
    );

    expect(result.current.attentionIds).toEqual(["host:prompt-a"]);

    act(() => {
      result.current.actions.markAllAsRead();
    });

    await waitFor(() => {
      expect(markAllReadCallParams().beforeUpdatedAt).toBeTypeOf("number");
    });

    act(() => {
      useHostNotificationsStore
        .getState()
        .applyReadStateFrame(["prompt-a", "prompt-b"], {
          readAt: 999,
          resolvedAt: null,
          removedIds: [],
          summary: { unreadCount: 0, attentionCount: 0 },
        });
    });

    await waitFor(() => {
      expect(result.current.attentionIds).toEqual([]);
    });
    for (const id of ["prompt-a", "prompt-b"]) {
      const entry = useHostNotificationsStore.getState().byId[id];
      expect("resolvedAt" in entry ? entry.resolvedAt : null).toBeNull();
    }
  });

  it("withholds whole-origin host writes in local mode once the verdict is withdrawn", async () => {
    bindHostClient();
    notificationFeedMode.value = "local";
    applyHostSnapshot(
      [hostPrompt("prompt-a", 200, null), hostDone("done-unread", 100, null)],
      { unreadCount: 2, attentionCount: 1 },
    );
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    demoteToUnverified();
    act(() => {
      result.current.markAsRead("host:prompt-a");
      result.current.markAllAsRead();
      result.current.clearAll();
    });

    // Non-vacuity: the same three gestures dispatch once the verdict returns.
    for (const method of [
      "host.notifications.markRead",
      "host.notifications.markAllRead",
      "host.notifications.clearAll",
    ]) {
      expect(
        hostRequestMock.mock.calls.some((call) => call[0] === method),
      ).toBe(false);
    }
    signInForActions();
    act(() => {
      result.current.markAsRead("host:prompt-a");
      result.current.markAllAsRead();
      result.current.clearAll();
    });
    await waitFor(() => {
      for (const method of [
        "host.notifications.markRead",
        "host.notifications.markAllRead",
        "host.notifications.clearAll",
      ]) {
        expect(
          hostRequestMock.mock.calls.some((call) => call[0] === method),
        ).toBe(true);
      }
    });
  });

  it("withholds the host mark-read in cloud mode too once the verdict is withdrawn: the RPC has no home selector", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    applyHostSnapshot([hostPrompt("prompt-a", 200, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    demoteToUnverified();
    act(() => {
      result.current.markAsRead("host:prompt-a");
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.markRead",
      ),
    ).toBe(false);

    signInForActions();
    act(() => {
      result.current.markAsRead("host:prompt-a");
    });
    await waitFor(() => {
      expect(
        hostRequestMock.mock.calls.some(
          (call) => call[0] === "host.notifications.markRead",
        ),
      ).toBe(true);
    });
  });

  it("holds mark-all and pagination while a held cloud mode's host is re-negotiating, then dispatches", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    notificationFeedModeSettling.value = true;
    applyHostSnapshot([hostPrompt("prompt-a", 200, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });

    const { result, rerender } = renderHook(
      () => useMergedNotificationsActions(),
      { wrapper: createWrapper() },
    );

    // The selector-bearing bulk call waits until the host's method version is
    // known while the negotiated feed mode is still settling.
    act(() => {
      result.current.markAllAsRead();
    });
    // Give the dispatch a real opportunity before reading the mock: the
    // mutation reaches the transport on a later tick, so a synchronous read
    // here passes whether or not the hold exists.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.markAllRead",
      ),
    ).toBe(false);
    expect(result.current.canLoadMoreHost).toBe(false);
    expect(result.current.canLoadMoreUnreadRecent).toBe(false);

    // Non-vacuity: the handshake landed and reconfirmed `cloud`; the same
    // gesture now dispatches with the selector.
    notificationFeedModeSettling.value = false;
    rerender();
    act(() => {
      result.current.markAllAsRead();
    });
    await waitFor(() => {
      expect(
        hostRequestMock.mock.calls.find(
          (call) => call[0] === "host.notifications.markAllRead",
        )?.[1],
      ).toMatchObject({ home: "local" });
    });
  });

  it("does not need a resolve call when no Attention rows exist", async () => {
    bindHostClient();
    applyHostSnapshot([hostDone("done-only", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });

    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(markAllReadCallParams().beforeUpdatedAt).toBeTypeOf("number");
    });
  });

  describe("a cloud write that resolves after the account changed", () => {
    function signInAs(userId: string): void {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId, userName: "U", email: `${userId}@example.com` },
          { userId, username: "U" },
          [],
        );
    }

    /** A host answer the test releases by hand, so the account can change
     * while the write is in flight. */
    function holdCloudAnswer(
      method:
        | "host.notifications.cloudFeed.markRead"
        | "host.notifications.cloudFeed.markAllRead",
    ): { readonly release: (version: number) => void } {
      let resolveAnswer: (answer: unknown) => void = () => undefined;
      const answer = new Promise<unknown>((resolve) => {
        resolveAnswer = resolve;
      });
      hostRequestMock.mockImplementation((requested: string) =>
        requested === method ? answer : defaultHostRequest(requested),
      );
      return {
        release: (version) => {
          resolveAnswer({ status: "applied", version });
        },
      };
    }

    function useCloudActionsAndRow(): {
      readonly actions: MergedNotificationsActions;
      readonly row: MergedNotificationRow | null;
    } {
      return {
        actions: useMergedNotificationsActions(),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      };
    }

    function seedCloudFeed(): void {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-a", 1, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 10,
      });
    }

    it("records the confirmed-write floor for the account that wrote it while that account is still signed in", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      const held = holdCloudAnswer("host.notifications.cloudFeed.markRead");
      seedCloudFeed();
      const { result } = renderHook(() => useCloudActionsAndRow(), {
        wrapper: createWrapper(),
      });
      const row = result.current.row;
      if (row === null) throw new Error("expected cloud row");

      act(() => {
        result.current.actions.markAsRead(row);
      });
      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.cloudFeed.markRead",
          { entryId: "entry-a" },
        );
      });
      act(() => {
        held.release(41);
      });

      await waitFor(() => {
        expect(confirmedWriteSpy).toHaveBeenCalledWith("user-actions", 41);
      });
    });

    it("records the confirmed-write floor for a write answered after the relay session changed", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      const held = holdCloudAnswer("host.notifications.cloudFeed.markRead");
      seedCloudFeed();
      const { result } = renderHook(() => useCloudActionsAndRow(), {
        wrapper: createWrapper(),
      });
      const row = result.current.row;
      if (row === null) throw new Error("expected cloud row");

      act(() => {
        result.current.actions.markAsRead(row);
      });
      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.cloudFeed.markRead",
          { entryId: "entry-a" },
        );
      });
      const epoch = useCloudNotificationsStore.getState().sessionEpoch;
      act(() => {
        useCloudNotificationsStore.getState().retainRowsForNewSession();
      });
      expect(useCloudNotificationsStore.getState().sessionEpoch).not.toBe(
        epoch,
      );
      act(() => {
        held.release(42);
      });

      await waitFor(() => {
        expect(confirmedWriteSpy).toHaveBeenCalledWith("user-actions", 42);
      });
    });

    it("records the confirmed-write floor for a write answered after the lane served again", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      const held = holdCloudAnswer("host.notifications.cloudFeed.markRead");
      seedCloudFeed();
      const { result } = renderHook(() => useCloudActionsAndRow(), {
        wrapper: createWrapper(),
      });
      const row = result.current.row;
      if (row === null) throw new Error("expected cloud row");

      act(() => {
        result.current.actions.markAsRead(row);
      });
      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.cloudFeed.markRead",
          { entryId: "entry-a" },
        );
      });
      const generation =
        useCloudNotificationsStore.getState().servingGeneration;
      act(() => {
        useCloudNotificationsStore
          .getState()
          .setConnectionState("reconnecting");
        useCloudNotificationsStore.getState().setConnectionState("connected");
      });
      expect(useCloudNotificationsStore.getState().servingGeneration).not.toBe(
        generation,
      );
      act(() => {
        held.release(41);
      });

      await waitFor(() => {
        expect(confirmedWriteSpy).toHaveBeenCalledWith("user-actions", 41);
      });
    });

    it.each([
      {
        name: "markRead",
        method: "host.notifications.cloudFeed.markRead" as const,
        gesture: (
          actions: MergedNotificationsActions,
          row: MergedNotificationRow | null,
        ): void => {
          if (row === null) throw new Error("expected cloud row");
          actions.markAsRead(row);
        },
      },
      {
        name: "markAllRead",
        method: "host.notifications.cloudFeed.markAllRead" as const,
        gesture: (
          actions: MergedNotificationsActions,
          _row: MergedNotificationRow | null,
        ): void => {
          actions.markAllAsRead();
        },
      },
    ])(
      "does not record account A's $name version as account B's floor when the auth store switches straight to B first",
      async ({ method, gesture }) => {
        bindHostClient();
        notificationFeedMode.value = "cloud";
        const held = holdCloudAnswer(method);
        seedCloudFeed();
        const { result } = renderHook(() => useCloudActionsAndRow(), {
          wrapper: createWrapper(),
        });

        act(() => {
          gesture(result.current.actions, result.current.row);
        });
        await waitFor(() => {
          expect(hostRequestMock).toHaveBeenCalledWith(
            method,
            expect.anything(),
          );
        });
        // The cross-window projection: one `setSignedIn`, no signed-out gap,
        // so the cloud store's `sessionEpoch` has not moved.
        const epochBefore = useCloudNotificationsStore.getState().sessionEpoch;
        act(() => {
          signInAs("user-b");
        });
        expect(useCloudNotificationsStore.getState().sessionEpoch).toBe(
          epochBefore,
        );
        act(() => {
          held.release(41);
        });
        // Let the settled mutation's success handler run before reading.
        await act(async () => {
          await Promise.resolve();
        });

        expect(confirmedWriteSpy).not.toHaveBeenCalledWith("user-b", 41);
      },
    );
  });
});

describe("useMergedNotificationsActions indicator invalidation", () => {
  beforeEach(() => {
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation(defaultHostRequest);
    hostBindingState.current = null;
    notificationFeedMode.value = "local";
    notificationFeedModeSettling.value = false;
    negotiatedMinors.byMethod.clear();
    floorsRequested.calls.length = 0;
    confirmedWriteSpy.mockClear();
    // The cloud-feed mutations re-read the live verdict at dispatch; a
    // `cloud` feed mode below stands for a session that holds one.
    signInForActions();
    vi.mocked(toastFromHostError).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetHostNotificationsStoreForTests();
    // The feed version is monotonic within a session, so a snapshot below the
    // one already applied is dropped as a stale frame. Leaking it across tests
    // would silently swallow the next test's seed.
    resetCloudStore();
    // An opened session for the signed-in account owns the rows seeded below.
    useCloudNotificationsStore.setState({ accountId: "user-actions" });
    __resetAppLocalNotificationsStoreForTests();
    useAppLocalNotificationsStore.getState().activateIdentity("user-actions");
  });

  afterEach(() => {
    cleanup();
    hostBindingState.current = null;
    notificationFeedMode.value = "local";
    notificationFeedModeSettling.value = false;
    negotiatedMinors.byMethod.clear();
    floorsRequested.calls.length = 0;
    useAuthStore.getState().setSignedOut();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    __resetAppLocalNotificationsStoreForTests();
  });

  function indicatorKey(epicId: string, chatId: string): IndicatorQueryKey {
    return [
      "host",
      mockLocalHostEntry.hostId,
      "host.notifications.indicatorState",
      { epicIds: [epicId], chatIds: [chatId] },
      "notifications:indicator-state:user-actions",
    ];
  }

  function seededIndicatorHarness(): {
    readonly queryClient: QueryClient;
    readonly rowKey: IndicatorQueryKey;
    readonly unrelatedKey: IndicatorQueryKey;
    readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  } {
    const queryClient = createTestQueryClient();
    const rowKey = indicatorKey("epic-1", "chat-1");
    const unrelatedKey = indicatorKey("epic-other", "chat-other");
    queryClient.setQueryData(rowKey, { epics: {}, chats: {} });
    queryClient.setQueryData(unrelatedKey, { epics: {}, chats: {} });
    return {
      queryClient,
      rowKey,
      unrelatedKey,
      wrapper: function Wrapper(props: {
        readonly children: ReactNode;
      }): ReactNode {
        return (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        );
      },
    };
  }

  it("invalidates the row's entity-scoped indicator queries on mark-read success", async () => {
    // The tab/sidebar error badges refetch off `indicatorState` queries. The
    // host's `readStateChanged` echo on the feed stream is one invalidation
    // trigger, but a successful unary mark-read must clear them on its own -
    // otherwise a stream outage freezes badges while the popover row greys out.
    bindHostClient();
    applyHostSnapshot([hostDone("done-1", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const { queryClient, rowKey, unrelatedKey, wrapper } =
      seededIndicatorHarness();

    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper,
    });

    act(() => {
      result.current.markAsRead("host:done-1");
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(rowKey)?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(unrelatedKey)?.isInvalidated).toBe(false);
  });

  it("falls back to the full indicator scope when the marked row names no entity", async () => {
    // A live row with no `epicId` never named an entity, so it cannot produce
    // an entity-scoped invalidation. The fallback must refresh the whole host
    // scope rather than silently skip - a skip would strand exactly the badges
    // this change exists to clear. The row has to be live: a row that already
    // left the feed is refused at dispatch.
    bindHostClient();
    applyHostSnapshot(
      [{ ...hostDone("no-entity", 100, null), epicId: null, chatId: null }],
      {
        unreadCount: 1,
        attentionCount: 0,
      },
    );
    const { queryClient, rowKey, unrelatedKey, wrapper } =
      seededIndicatorHarness();

    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper,
    });

    act(() => {
      result.current.markAsRead("host:no-entity");
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(rowKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(unrelatedKey)?.isInvalidated).toBe(true);
    });
  });

  it("invalidates the full indicator scope on mark-all-read success", async () => {
    bindHostClient();
    applyHostSnapshot([hostDone("done-1", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const { queryClient, rowKey, unrelatedKey, wrapper } =
      seededIndicatorHarness();

    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper,
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(rowKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(unrelatedKey)?.isInvalidated).toBe(true);
    });
  });

  describe("a write through another origin", () => {
    const ORIGIN = "host-b";

    function originIndicatorKey(): IndicatorQueryKey {
      return [
        "host",
        ORIGIN,
        "host.notifications.indicatorState",
        { epicIds: ["epic-1"], chatIds: ["chat-1"] },
        "notifications:indicator-state:user-actions",
      ];
    }

    function deliverOriginDelta(rowId: string): void {
      useHostNotificationsStore.getState().applyOriginCopyDelta(ORIGIN, {
        rows: [hostDone(rowId, 100, null)],
        patches: [],
        hiddenIds: [],
        copyVersion: 7,
      });
    }

    /** Host B's accepted delta at the copy's version 7, and a cached
     * `indicatorState` answer for each host. */
    function seedOriginOutage(): {
      readonly queryClient: QueryClient;
      readonly originKey: IndicatorQueryKey;
      readonly notificationHostKey: IndicatorQueryKey;
      readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
    } {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 7,
      });
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      useHostNotificationsStore.getState().setOriginReport(ORIGIN, 7);
      deliverOriginDelta("b-done");
      const harness = seededIndicatorHarness();
      const originKey = originIndicatorKey();
      harness.queryClient.setQueryData(originKey, { epics: {}, chats: {} });
      return {
        queryClient: harness.queryClient,
        originKey,
        notificationHostKey: harness.rowKey,
        wrapper: harness.wrapper,
      };
    }

    it("re-asks that host's indicator cache after a mark-read whose slice was replaced in flight", async () => {
      const { queryClient, originKey, notificationHostKey, wrapper } =
        seedOriginOutage();
      let answer: (value: unknown) => void = () => undefined;
      hostRequestMock.mockImplementation((method) =>
        method === "host.notifications.markRead"
          ? new Promise((resolve) => {
              answer = resolve;
            })
          : defaultHostRequest(method),
      );

      const { result } = renderHook(() => useMergedNotificationsActions(), {
        wrapper,
      });

      act(() => {
        result.current.markAsRead(`host:@${ORIGIN}/b-done`);
      });
      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.markRead",
          { kind: "ids", ids: ["b-done"] },
        );
      });
      // A new delta replaces the slice, so the local write is skipped.
      act(() => {
        deliverOriginDelta("b-done");
      });
      act(() => {
        answer({ ok: true });
      });

      await waitFor(() => {
        expect(queryClient.getQueryState(originKey)?.isInvalidated).toBe(true);
      });
      expect(
        useHostNotificationsStore.getState().otherOrigins[ORIGIN].byId["b-done"]
          .readAt,
      ).toBeNull();
      expect(
        queryClient.getQueryState(notificationHostKey)?.isInvalidated,
      ).toBe(false);
    });

    it.each([
      ["Mark all read", "host.notifications.markAllRead"],
      ["Clear all", "host.notifications.clearAll"],
    ] as const)(
      "%s reaches both delta origins while a second device keeps the account lane serving",
      async (gesture, method) => {
        const { queryClient, originKey, wrapper } = seedOriginOutage();
        const host = useHostNotificationsStore.getState();
        useHostNotificationsStore.setState({
          copyReport: 7,
          deltaReader: true,
        });
        const mainHostId = mockLocalHostEntry.hostId;
        const acceptedHostIds: string[] = [];
        // Each computer's rows change only by the write that reached it.
        const redeliver = (): void => {
          const rows = (hostId: string, id: string) => {
            const accepted = acceptedHostIds.includes(hostId);
            if (accepted && gesture === "Clear all") return [];
            return [hostDone(id, 100, accepted ? 200 : null)];
          };
          const delta = { patches: [], hiddenIds: [], copyVersion: 7 };
          host.applyCopyDelta({ ...delta, rows: rows(mainHostId, "a-done") });
          host.applyOriginCopyDelta(ORIGIN, {
            ...delta,
            rows: rows(ORIGIN, "b-done"),
          });
        };
        redeliver();
        // A serving sibling makes home=local empty on both hosts. A scoped
        // request succeeds but writes nothing to the copy delta.
        hostRequestMock.mockImplementation((name, params) => {
          if (
            name === method &&
            isRecord(params) &&
            !("home" in params) &&
            typeof params.beforeUpdatedAt === "number" &&
            params.beforeUpdatedAt >= 100
          ) {
            acceptedHostIds.push(...requestedHostIds.slice(-1));
          }
          return defaultHostRequest(name);
        });
        const { result } = renderHook(() => useMergedNotificationsActions(), {
          wrapper,
        });
        const press = () => {
          if (gesture === "Mark all read") result.current.markAllAsRead();
          else result.current.clearAll();
        };
        const floor = { method, version: { major: 1, minor: 1 } };
        negotiatedMinors.byMethod.set(method, 0);
        act(press);
        await waitFor(() =>
          expect(floorsRequested.calls).toEqual([floor, floor]),
        );
        // The main computer's refusal is told; the other computer's is not.
        await waitFor(() =>
          expect(vi.mocked(toast.error).mock.calls).toEqual([
            [
              gesture === "Mark all read"
                ? "Couldn't mark notifications as read."
                : "Couldn't clear notifications.",
            ],
          ]),
        );
        expect(
          hostRequestMock.mock.calls.filter(([name]) => name === method),
        ).toEqual([]);
        expect(
          useHostNotificationsStore.getState().byId["a-done"]?.readAt,
        ).toBeNull();
        expect(
          useHostNotificationsStore.getState().otherOrigins[ORIGIN].byId[
            "b-done"
          ]?.readAt,
        ).toBeNull();

        negotiatedMinors.byMethod.set(method, 1);
        act(press);
        await waitFor(() => {
          expect(queryClient.getQueryState(originKey)?.isInvalidated).toBe(
            true,
          );
          expect(
            hostRequestMock.mock.calls.filter(([name]) => name === method),
          ).toHaveLength(2);
        });
        expect(acceptedHostIds.toSorted()).toEqual(
          [mainHostId, ORIGIN].toSorted(),
        );
        expect(floorsRequested.calls).toEqual([floor, floor, floor, floor]);
        act(redeliver);
        const current = useHostNotificationsStore.getState();
        const after = [
          current.byId["a-done"],
          current.otherOrigins[ORIGIN].byId["b-done"],
        ];
        if (gesture === "Clear all")
          expect(after).toEqual([undefined, undefined]);
        else expect(after.map((row) => row.readAt)).toEqual([200, 200]);
      },
    );
  });

  it("refuses the entry captured by the click once it left the feed, and addresses only the reopened entry", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });

    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
        reopened: useMergedNotificationRow(cloudNotificationFeedId("entry-b")),
      }),
      { wrapper: createWrapper() },
    );
    const captured = result.current.row;
    if (captured === null) throw new Error("expected cloud row");

    // The group reopens: a NEW entry supersedes the captured one, and it
    // arrives under its own feed id rather than mutating the old row.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-b", 2, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 2,
      });
    });
    act(() => {
      result.current.actions.clear(captured);
    });
    const reopened = result.current.reopened;
    if (reopened === null) throw new Error("expected reopened cloud row");
    act(() => {
      result.current.actions.clear(reopened);
    });

    // The superseded entry is no longer live, so its click sends nothing; the
    // reopened one is addressed by its own id, never retargeted from entry-a.
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.clear",
        { entryId: "entry-b" },
      );
    });
    expect(hostRequestMock).not.toHaveBeenCalledWith(
      "host.notifications.cloudFeed.clear",
      { entryId: "entry-a" },
    );
  });

  it("keeps a reopened entry unread after the entry it superseded was read", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });

    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        readRow: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
        reopenedRow: useMergedNotificationRow(
          cloudNotificationFeedId("entry-b"),
        ),
      }),
      { wrapper: createWrapper() },
    );
    const captured = result.current.readRow;
    if (captured === null) throw new Error("expected cloud row");
    act(() => {
      result.current.actions.markAsRead(captured);
    });
    const optimisticallyRead =
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("entry-a")
      ];
    expect(optimisticallyRead?.entry.readAt).toBeTypeOf("number");
    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(0);
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "entry-a" },
      );
    });

    // `entry-a` is now read in the cloud, and the reopen arrives as its own
    // immutable entry with its own null markers. Nothing can carry the read
    // across: there is no shared row for a marker to have been written on.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-b", 2, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 11,
      });
    });

    expect(result.current.reopenedRow?.readAt).toBeNull();
    expect(result.current.readRow).toBeNull();
  });

  it("sends an identical body on a retried mutation - a set-once marker needs no idempotency key", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    let attempts = 0;
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markRead") {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(
            unsupportedHostError("host.notifications.cloudFeed.markRead"),
          );
        }
        return Promise.resolve({ status: "applied", version: 11 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createRetryingMutationWrapper() },
    );
    const captured = result.current.row;
    if (captured === null) throw new Error("expected cloud row");

    act(() => {
      result.current.actions.markAsRead(captured);
    });

    await waitFor(() => {
      const calls = hostRequestMock.mock.calls.filter(
        (call) => call[0] === "host.notifications.cloudFeed.markRead",
      );
      expect(calls).toHaveLength(2);
      expect(calls[0]?.[1]).toEqual({ entryId: "entry-a" });
      expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
    });
  });

  it("does not dispatch cloud-feed writes after the session is demoted to unverified", async () => {
    // The provider closes the cloud lanes in an EFFECT, so for the
    // commit/effect window after a demotion the popover still holds cloud
    // rows and their callbacks - and the retained local-host connection
    // carries no renderer verdict. Every cloud write re-reads the store at
    // dispatch instead of trusting its rendered closure.
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    useCloudNotificationsStore.getState().setConnectionState("connected");
    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createWrapper() },
    );
    const captured = result.current.row;
    if (captured === null) throw new Error("expected cloud row");

    // The demotion lands between the render and the click: the closure the
    // click reaches was built under `cloud` feed mode.
    demoteToUnverified();
    act(() => {
      result.current.actions.markAsRead(captured);
      result.current.actions.markAllAsRead();
      result.current.actions.clear(captured);
      result.current.actions.clearAll();
    });
    // Settle any mutation that WOULD have been dispatched.
    await act(async () => {
      await Promise.resolve();
    });

    const cloudCalls = hostRequestMock.mock.calls.filter((call) =>
      String(call[0]).startsWith("host.notifications.cloudFeed."),
    );
    expect(cloudCalls).toEqual([]);
    // The reads are kept, to go out once the session holds a verdict again.
    const cloudState = useCloudNotificationsStore.getState();
    expect(Object.keys(cloudState.occurrenceReads)).toEqual([
      "entry-a",
      "entry-b",
    ]);
    expect(
      Object.values(cloudState.rows).map((row) => typeof row?.entry.readAt),
    ).toEqual(["number", "number"]);
  });

  it("captures clear-all at the observed version while a newer entry survives", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-observed", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.clearAll();
      // A newer entry lands between the click and the request. Membership is
      // decided by the observed version, not by a timestamp threshold, so this
      // one is simply not in the set - whatever its clock says.
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-later", 2, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 11,
      });
    });

    await waitFor(() => {
      const call = hostRequestMock.mock.calls.find(
        (entry) => entry[0] === "host.notifications.cloudFeed.clearAll",
      );
      expect(call?.[1]).toEqual({ observedVersion: 10 });
    });
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("entry-later")
      ]?.entryId,
    ).toBe("entry-later");
  });

  it("clears the active host feed through the local clear-all RPC", async () => {
    bindHostClient();
    applyHostSnapshot([hostDone("entry-local", 1, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.clearAll();
    });

    await waitFor(() => {
      expect(clearAllCallParams().beforeUpdatedAt).toBeTypeOf("number");
      expect(useHostNotificationsStore.getState().byId).toEqual({});
    });
  });

  it("sends a local home selector in cloud mode and omits it in local mode", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    applyHostSnapshot([hostDone("cloud-mode-entry", 1, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const cloudHook = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      cloudHook.result.current.clearAll();
    });

    await waitFor(() => {
      expect(clearAllRawParams().home).toBe("local");
    });
    expect(clearAllRawParams()).toHaveProperty("beforeUpdatedAt");

    cleanup();
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation(defaultHostRequest);
    notificationFeedMode.value = "local";
    const localHook = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      localHook.result.current.clearAll();
    });

    await waitFor(() => {
      expect(clearAllRawParams()).toHaveProperty("beforeUpdatedAt");
    });
    expect(clearAllRawParams()).not.toHaveProperty("home");
  });

  it("holds clear-all while a held cloud mode's host is re-negotiating, then dispatches", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    notificationFeedModeSettling.value = true;
    applyHostSnapshot([hostDone("settling-entry", 1, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const { result, rerender } = renderHook(
      () => useMergedNotificationsActions(),
      { wrapper: createWrapper() },
    );

    // The selector-bearing bulk call waits until the host's method version is
    // known while the negotiated feed mode is still settling.
    act(() => {
      result.current.clearAll();
    });
    // Give the dispatch a real opportunity first. A synchronous read of the
    // mock straight after `act` is vacuous: the mutation reaches the transport
    // on a later tick, so an unguarded `clearAll` would also read as absent.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.clearAll",
      ),
    ).toBe(false);

    // Non-vacuity: release ONLY the settling flag - same mode, same snapshot,
    // same arrangement - and the identical gesture dispatches with the
    // selector. Changing the feed mode here as well would make the absence
    // above unattributable.
    notificationFeedModeSettling.value = false;
    rerender();
    act(() => {
      result.current.clearAll();
    });
    await waitFor(() => {
      expect(clearAllRawParams()).toMatchObject({ home: "local" });
    });
  });

  it("refuses a selector-bearing clear at DISPATCH when the process behind a settled render fell below clearAll@1.1", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    applyHostSnapshot([hostDone("dispatch-floor-entry", 1, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    // The render has SETTLED on mixed mode - the hold is not what is under
    // test here, and leaving it armed would make the absence below prove the
    // hold again rather than the floor.
    expect(notificationFeedModeSettling.value).toBe(false);

    // The process is replaced between that settled render and the gesture.
    // Nothing re-renders: this is precisely the window the render guard
    // cannot see, and on an `@1.0` peer `home` is an optional field that
    // would be STRIPPED into a whole-origin delete answering 200.
    negotiatedMinors.byMethod.set("host.notifications.clearAll", 0);

    act(() => {
      result.current.clearAll();
    });
    await waitFor(() => {
      expect(floorsRequested.calls).toHaveLength(1);
    });
    expect(floorsRequested.calls[0]).toEqual({
      method: "host.notifications.clearAll",
      version: { major: 1, minor: 1 },
    });
    // Refused before send: the frame never reached the peer.
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.clearAll",
      ),
    ).toBe(false);

    // Non-vacuity: the SAME gesture on the SAME render, with only the
    // process's negotiated minor restored, does reach the peer and carries
    // the selector it claimed the floor for.
    negotiatedMinors.byMethod.clear();
    act(() => {
      result.current.clearAll();
    });
    await waitFor(() => {
      expect(clearAllRawParams()).toMatchObject({ home: "local" });
    });
  });

  it("refuses a selector-bearing mark-all at DISPATCH when the process fell below markAllRead@1.1", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    applyHostSnapshot([hostPrompt("mark-floor-entry", 200, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    // Same class as clear-all, one method over: `markAllRead` has an empty
    // downgrade map, so an older peer STRIPS `home` and marks cloud-home rows
    // read that this session was never shown.
    negotiatedMinors.byMethod.set("host.notifications.markAllRead", 0);

    act(() => {
      result.current.markAllAsRead();
    });
    await waitFor(() => {
      expect(
        floorsRequested.calls.some(
          (call) =>
            isRecord(call) && call.method === "host.notifications.markAllRead",
        ),
      ).toBe(true);
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.markAllRead",
      ),
    ).toBe(false);

    // Non-vacuity: only the negotiated minor moves, and the same gesture lands
    // carrying the selector it claimed the floor for.
    negotiatedMinors.byMethod.set("host.notifications.markAllRead", 1);
    act(() => {
      result.current.markAllAsRead();
    });
    await waitFor(() => {
      expect(
        hostRequestMock.mock.calls.find(
          (call) => call[0] === "host.notifications.markAllRead",
        )?.[1],
      ).toMatchObject({ home: "local" });
    });
  });

  it("keeps local-mode rows unchanged when markAllRead is below 1.1, then marks the whole origin when it recovers", async () => {
    bindHostClient();
    notificationFeedMode.value = "local";
    applyHostSnapshot([hostPrompt("local-mark-floor-entry", 200, null)], {
      unreadCount: 1,
      attentionCount: 1,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    negotiatedMinors.byMethod.set("host.notifications.markAllRead", 0);
    act(() => {
      result.current.markAllAsRead();
    });
    await waitFor(() => {
      expect(floorsRequested.calls).toEqual([
        {
          method: "host.notifications.markAllRead",
          version: { major: 1, minor: 1 },
        },
      ]);
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.markAllRead",
      ),
    ).toBe(false);
    expect(
      useHostNotificationsStore.getState().byId["local-mark-floor-entry"]
        ?.readAt,
    ).toBeNull();

    negotiatedMinors.byMethod.set("host.notifications.markAllRead", 1);
    act(() => {
      result.current.markAllAsRead();
    });
    await waitFor(() => {
      expect(markAllReadCallParams().beforeUpdatedAt).toBeTypeOf("number");
    });
    expect(
      hostRequestMock.mock.calls.find(
        (call) => call[0] === "host.notifications.markAllRead",
      )?.[1],
    ).not.toHaveProperty("home");
  });

  it("refuses a selector-bearing page at DISPATCH on a SAME-MAJOR list rollback", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    // Applied directly rather than through `applyHostSnapshot`, which pins
    // `nextCursor: null` - and `loadMoreHost` returns early with no cursor, so
    // the helper would have made this case pass by never dispatching at all.
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [hostDone("list-floor-entry", 1, null)],
        // The real cursor SHAPE, not a placeholder string: the mocked
        // transport never parses it, so a bare `"cursor-1"` runs green here
        // and is rejected only by the compile.
        nextCursor: {
          kind: "chronological",
          updatedAt: 1,
          id: "list-floor-entry",
        },
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    // `@2.1`, NOT a cross-major rollback. This is the case the cross-major
    // refusing downgrade does not cover and that nearly kept `list` out of
    // this class: the transport projects the params through the older MINOR's
    // plain `z.object`, which STRIPS `home` and succeeds, so the peer answers
    // 200 having merged whole-origin rows into the cloud lane.
    negotiatedMinors.byMethod.set("host.notifications.list", 1);

    act(() => {
      result.current.loadMoreHost();
    });
    await waitFor(() => {
      expect(
        floorsRequested.calls.some(
          (call) => isRecord(call) && call.method === "host.notifications.list",
        ),
      ).toBe(true);
    });
    expect(floorsRequested.calls.at(-1)).toEqual({
      method: "host.notifications.list",
      version: { major: 2, minor: 2 },
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.list",
      ),
    ).toBe(false);

    // Non-vacuity: only the negotiated minor moves.
    negotiatedMinors.byMethod.set("host.notifications.list", 2);
    act(() => {
      result.current.loadMoreHost();
    });
    await waitFor(() => {
      expect(
        hostRequestMock.mock.calls.find(
          (call) => call[0] === "host.notifications.list",
        )?.[1],
      ).toMatchObject({ home: "local" });
    });
  });

  it("refuses a local-mode clear at dispatch when the host is below clearAll@1.1", async () => {
    bindHostClient();
    notificationFeedMode.value = "local";
    applyHostSnapshot([hostDone("no-floor-entry", 1, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    // The host remains in local feed mode; only the method minor changes.
    negotiatedMinors.byMethod.set("host.notifications.clearAll", 0);

    act(() => {
      result.current.clearAll();
    });
    await waitFor(() => {
      expect(floorsRequested.calls).toEqual([
        {
          method: "host.notifications.clearAll",
          version: { major: 1, minor: 1 },
        },
      ]);
    });
    expect(
      hostRequestMock.mock.calls.some(
        (call) => call[0] === "host.notifications.clearAll",
      ),
    ).toBe(false);
    expect(
      useHostNotificationsStore.getState().byId["no-floor-entry"],
    ).toBeDefined();
  });

  it("quotes the newest version to clear-all even when the rendered feed did not change", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    const row = cloudDone("entry-a", 1, null);
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [row],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    // A relay frame whose rendered rows are identical but whose version moved:
    // something changed in the feed that this build cannot display. The
    // clear-all the user issues next must name THAT feed, not the one from
    // before - otherwise the change it could not render also escapes the
    // clear.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [row],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 11,
      });
    });
    act(() => {
      result.current.clearAll();
    });

    await waitFor(() => {
      const call = hostRequestMock.mock.calls.find(
        (entry) => entry[0] === "host.notifications.cloudFeed.clearAll",
      );
      expect(call?.[1]).toEqual({ observedVersion: 11 });
    });
  });

  it("keeps a read the cloud could not take until a later send applies it", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markRead") {
        return Promise.resolve({ status: "unavailable", version: null });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createWrapper() },
    );
    const captured = result.current.row;
    if (captured === null) throw new Error("expected cloud row");

    act(() => {
      result.current.actions.markAsRead(captured);
    });

    await waitFor(() => {
      expect(
        useCloudNotificationsStore.getState().occurrenceReads["entry-a"],
      ).toMatchObject({ accountId: "user-actions", delivery: "pending" });
    });
    // A write refusal never degrades the read stream's connectionState.
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "connected",
    );
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("entry-a")
      ]?.entryId,
    ).toBe("entry-a");
    expect(result.current.row?.readAt).toBeTypeOf("number");

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-a", 1, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 11,
      });
    });
    expect(result.current.row?.readAt).toBeTypeOf("number");
    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(0);

    act(() => {
      const store = useCloudNotificationsStore.getState();
      store.observeOccurrenceDelivery("served");
      const attempt = store.beginOccurrenceReadAttempt("entry-a");
      if (attempt === null) throw new Error("expected a kept read to send");
      store.finishOccurrenceReadAttempt({
        entryId: "entry-a",
        attempt,
        applied: true,
      });
    });
    expect(useCloudNotificationsStore.getState().occurrenceReads).toEqual({});
    expect(
      useCloudNotificationsStore.getState().mutationOverlay.entryReads,
    ).toEqual({});
  });

  it.each([
    {
      name: "is refused",
      answer: (): Promise<unknown> =>
        Promise.resolve({ status: "unavailable", version: null }),
    },
    {
      name: "fails",
      answer: (): Promise<unknown> =>
        Promise.reject(new Error("transient write failure")),
    },
  ])("keeps every read of a mark-all that $name", async ({ answer }) => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.cloudFeed.markAllRead"
        ? answer()
        : defaultHostRequest(method),
    );
    const snapshot = {
      rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
    };
    useCloudNotificationsStore
      .getState()
      .applySnapshot({ ...snapshot, version: 10 });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(
        Object.keys(useCloudNotificationsStore.getState().occurrenceReads),
      ).toEqual(["entry-a", "entry-b"]);
    });
    act(() => {
      useCloudNotificationsStore
        .getState()
        .applySnapshot({ ...snapshot, version: 11 });
    });
    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(0);
  });

  it("does not acknowledge a retained v1 row while cloud is authoritative", () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    applyHostSnapshot([hostDone("retained-local", 1, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });

    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });
    act(() => {
      result.current.markAsRead("host:retained-local");
    });

    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("marks an absent cloud entry by occurrence id and resolves the server applying it", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.cloudFeed.markRead"
        ? Promise.resolve({ status: "applied", version: 12 })
        : defaultHostRequest(method),
    );
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    let outcome: Promise<"applied" | "failed"> | null = null;
    act(() => {
      outcome = result.current.markCloudEntryRead("push-entry", "user-actions");
    });

    await expect(outcome).resolves.toBe("applied");
    const calls = hostRequestMock.mock.calls.filter(
      (call) => call[0] === "host.notifications.cloudFeed.markRead",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toEqual({ entryId: "push-entry" });
  });

  it("resolves an occurrence mark the cloud answers unavailable as failed", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.cloudFeed.markRead"
        ? Promise.resolve({ status: "unavailable", version: null })
        : defaultHostRequest(method),
    );
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    let outcome: Promise<"applied" | "failed"> | null = null;
    act(() => {
      outcome = result.current.markCloudEntryRead("push-entry", "user-actions");
    });

    await expect(outcome).resolves.toBe("failed");
  });

  it("leaves a lane that served again untouched by a failure sent before it", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    let answerMark: (answer: unknown) => void = () => {
      throw new Error("expected the mark to be in flight");
    };
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.cloudFeed.markRead"
        ? new Promise((resolve) => {
            answerMark = resolve;
          })
        : defaultHostRequest(method),
    );
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 10,
    });
    const epoch = useCloudNotificationsStore.getState().sessionEpoch;
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    let outcome: Promise<"applied" | "failed"> | null = null;
    act(() => {
      outcome = result.current.markCloudEntryRead("push-entry", "user-actions");
    });
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "push-entry" },
      );
    });
    act(() => {
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      useCloudNotificationsStore.getState().setConnectionState("connected");
    });
    answerMark({ status: "unavailable", version: null });

    await expect(outcome).resolves.toBe("failed");
    expect(useCloudNotificationsStore.getState()).toMatchObject({
      sessionEpoch: epoch,
      connectionState: "connected",
    });
  });

  it("does not mark an absent cloud entry for a different account", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    await expect(
      result.current.markCloudEntryRead("push-entry", "user-other"),
    ).resolves.toBe("failed");
    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("does not mark an absent cloud entry when the feed is not cloud", async () => {
    bindHostClient();
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    await expect(
      result.current.markCloudEntryRead("push-entry", "user-actions"),
    ).resolves.toBe("failed");
    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("does not mark a cloud entry from a feed-id string without its row", () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAsRead(cloudNotificationFeedId("push-entry"));
    });

    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("uses one observed-version mark-all for renderable and summary-only unread entries", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markAllRead") {
        return Promise.resolve({ status: "applied", version: 2 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      // The second unread entry exists in the raw cloud feed but was omitted
      // by the relay's renderer conversion, so it appears only in the summary.
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(0);
    expect(
      Object.values(useCloudNotificationsStore.getState().rows).every(
        (row) => row?.entry.readAt !== null,
      ),
    ).toBe(true);
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markAllRead",
        { observedVersion: 10 },
      );
    });
    expect(
      hostRequestMock.mock.calls.filter(
        (call) => call[0] === "host.notifications.cloudFeed.markRead",
      ),
    ).toHaveLength(0);
  });

  it("marks renderer-local failures read alongside the cloud feed", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    useAppLocalNotificationsStore.getState().upsert({
      id: "terminal-crash",
      updatedAt: 2,
      readAt: null,
      kind: "terminal.crashed",
      sourceRef: "terminal-instance",
      payload: {
        kind: "terminal",
        epicId: "epic-1",
        terminalId: "terminal-1",
        tabId: "tab-1",
        paneId: "pane-1",
        tileInstanceId: "terminal-instance",
      },
      message: "Build terminal exited unexpectedly.",
      detail: "The terminal process ended with an error.",
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    expect(
      useAppLocalNotificationsStore.getState().byId["terminal-crash"].readAt,
    ).toBeTypeOf("number");
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markAllRead",
        { observedVersion: 10 },
      );
    });
  });

  it("marks cloud invitations read alongside the cloud feed", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudDone("entry-a", 1, null),
        collabInviteRow({
          entryId: "epic-invite",
          epicId: "epic-1",
          readAt: null,
        }),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 1 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markAllRead",
        { observedVersion: 10 },
      );
    });
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("epic-invite")
      ]?.entry.readAt,
    ).toBeTypeOf("number");
  });

  it("marks every listed row read over a reconnecting cloud feed, except one the cloud ends", () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudDone("entry-a", 1, null),
        cloudReviewPending("review-pending"),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 1 },
      version: 10,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    useAppLocalNotificationsStore.getState().upsert({
      id: "terminal-crash",
      updatedAt: 2,
      readAt: null,
      kind: "terminal.crashed",
      sourceRef: "terminal-instance",
      payload: null,
      message: "Build terminal exited unexpectedly.",
      detail: "The terminal process ended with an error.",
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    expect(
      useAppLocalNotificationsStore.getState().byId["terminal-crash"].readAt,
    ).toBeTypeOf("number");
    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(1);
    expect(
      Object.keys(useCloudNotificationsStore.getState().occurrenceReads),
    ).toEqual(["entry-a"]);
    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("falls back to renderable cloud entries when an older relay lacks mark-all", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markAllRead") {
        return Promise.reject(
          new HostRpcError({
            code: "E_HOST_UNSUPPORTED",
            message: "host.notifications.cloudFeed.markAllRead is unsupported",
            requestId: "test-request",
            method,
            fatalDetails: {
              code: "E_HOST_UNSUPPORTED",
              reason: "unsupported method",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          }),
        );
      }
      if (method === "host.notifications.cloudFeed.markRead") {
        return Promise.resolve({ status: "applied", version: 10 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "entry-a" },
      );
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "entry-b" },
      );
    });
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "connected",
    );
  });

  it("falls back when an older cloud server cannot acknowledge mark-all", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markAllRead") {
        return Promise.resolve({ status: "unsupported", version: null });
      }
      if (method === "host.notifications.cloudFeed.markRead") {
        return Promise.resolve({ status: "applied", version: 10 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "entry-a" },
      );
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "entry-b" },
      );
    });
    expect(useCloudNotificationsStore.getState().connectionState).toBe(
      "connected",
    );
  });

  it("continues the compatibility fallback after one entry write fails", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string, params: unknown) => {
      if (method === "host.notifications.cloudFeed.markAllRead") {
        return Promise.resolve({ status: "unsupported", version: null });
      }
      if (method === "host.notifications.cloudFeed.markRead") {
        if (isRecord(params) && params["entryId"] === "entry-a") {
          return Promise.reject(new Error("transient entry write failure"));
        }
        return Promise.resolve({ status: "applied", version: 10 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });

    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        { entryId: "entry-b" },
      );
    });
  });

  describe("a team's waiting review count", () => {
    function seedOrdinaryAndPending(): void {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudDone("entry-a", 1, null),
          cloudDone("entry-b", 2, null),
          cloudReviewPending("review-pending"),
        ],
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 1 },
        version: 10,
      });
    }

    function markReadEntryIds(): unknown[] {
      return hostRequestMock.mock.calls
        .filter((call) => call[0] === "host.notifications.cloudFeed.markRead")
        .map((call) => (isRecord(call[1]) ? call[1]["entryId"] : undefined));
    }

    it("is marked read by id beside the bulk mark-all, and ordinary rows are left to the bulk", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.cloudFeed.markAllRead") {
          return Promise.resolve({ status: "applied", version: 11 });
        }
        if (method === "host.notifications.cloudFeed.markRead") {
          return Promise.resolve({ status: "applied", version: 12 });
        }
        return defaultHostRequest(method);
      });
      seedOrdinaryAndPending();
      const { result } = renderHook(() => useMergedNotificationsActions(), {
        wrapper: createWrapper(),
      });

      act(() => {
        result.current.markAllAsRead();
      });

      await waitFor(() => {
        expect(hostRequestMock).toHaveBeenCalledWith(
          "host.notifications.cloudFeed.markAllRead",
          { observedVersion: 10 },
        );
        expect(markReadEntryIds()).toEqual(["review-pending"]);
      });
    });

    it("is sent exactly once when the bulk mark-all is unsupported, beside the ordinary rows", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.cloudFeed.markAllRead") {
          return Promise.resolve({ status: "unsupported", version: null });
        }
        if (method === "host.notifications.cloudFeed.markRead") {
          return Promise.resolve({ status: "applied", version: 12 });
        }
        return defaultHostRequest(method);
      });
      seedOrdinaryAndPending();
      const { result } = renderHook(() => useMergedNotificationsActions(), {
        wrapper: createWrapper(),
      });

      act(() => {
        result.current.markAllAsRead();
      });

      await waitFor(() => {
        expect(markReadEntryIds()).toHaveLength(3);
      });
      expect([...markReadEntryIds()].sort()).toEqual([
        "entry-a",
        "entry-b",
        "review-pending",
      ]);
    });

    it("sends nothing for a clear of its row", () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      seedOrdinaryAndPending();
      const { result } = renderHook(
        () => ({
          actions: useMergedNotificationsActions(),
          row: useMergedNotificationRow(
            cloudNotificationFeedId("review-pending"),
          ),
        }),
        { wrapper: createWrapper() },
      );
      const pendingRow = result.current.row;
      if (pendingRow === null) throw new Error("expected the pending row");

      act(() => {
        result.current.actions.clear(pendingRow);
      });

      expect(hostRequestMock).not.toHaveBeenCalled();
    });

    it("stays unread through a same-version bulk success until its own read is applied", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      let answerMarkRead: (answer: unknown) => void = () => {};
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.cloudFeed.markAllRead") {
          return Promise.resolve({ status: "applied", version: 11 });
        }
        if (method === "host.notifications.cloudFeed.markRead") {
          return new Promise((resolve) => {
            answerMarkRead = resolve;
          });
        }
        return defaultHostRequest(method);
      });
      seedOrdinaryAndPending();
      const { result } = renderHook(
        () => ({
          actions: useMergedNotificationsActions(),
          pending: useMergedNotificationRow(
            cloudNotificationFeedId("review-pending"),
          ),
        }),
        { wrapper: createWrapper() },
      );

      act(() => {
        result.current.actions.markAllAsRead();
      });
      await waitFor(() => {
        expect(markReadEntryIds()).toEqual(["review-pending"]);
      });
      // The bulk's own version arrives with the pending row still unread.
      act(() => {
        useCloudNotificationsStore.getState().applySnapshot({
          rows: [
            cloudDone("entry-a", 1, 5),
            cloudDone("entry-b", 2, 5),
            cloudReviewPending("review-pending"),
          ],
          summary: { totalCount: 3, unreadCount: 1, attentionCount: 1 },
          version: 11,
        });
      });

      expect(result.current.pending?.readAt).toBeNull();
      expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(
        1,
      );

      act(() => {
        answerMarkRead({ status: "applied", version: 12 });
      });

      await waitFor(() => {
        expect(result.current.pending?.readAt).not.toBeNull();
      });
      expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(
        0,
      );
    });

    it.each([
      {
        name: "rejects",
        answer: (): Promise<unknown> =>
          Promise.reject(new Error("transient write failure")),
      },
      {
        name: "answers unavailable",
        answer: (): Promise<unknown> =>
          Promise.resolve({ status: "unavailable", version: null }),
      },
    ])(
      "is shown read at once and restored with the bell when its own read $name",
      async ({ answer }) => {
        bindHostClient();
        notificationFeedMode.value = "cloud";
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        hostRequestMock.mockImplementation((method: string) => {
          if (method === "host.notifications.cloudFeed.markRead") {
            return gate.then(answer);
          }
          return defaultHostRequest(method);
        });
        seedOrdinaryAndPending();
        const { result } = renderHook(
          () => ({
            actions: useMergedNotificationsActions(),
            pending: useMergedNotificationRow(
              cloudNotificationFeedId("review-pending"),
            ),
          }),
          { wrapper: createWrapper() },
        );
        const pendingRow = result.current.pending;
        if (pendingRow === null) throw new Error("expected the pending row");

        act(() => {
          result.current.actions.markAsRead(pendingRow);
        });
        expect(result.current.pending?.readAt).not.toBeNull();
        expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(
          2,
        );

        act(() => {
          release();
        });

        await waitFor(() => {
          expect(result.current.pending?.readAt).toBeNull();
        });
        expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(
          3,
        );
      },
    );

    describe("read before any live snapshot", () => {
      const REPLICA_SUMMARY = {
        totalCount: 2,
        unreadCount: 2,
        attentionCount: 1,
      };

      function seedFromReplicaOnly(): void {
        useCloudNotificationsStore.getState().seedFromReplica({
          accountId: "user-actions",
          rows: [cloudDone("entry-a", 1, null), cloudReviewPending("pending")],
          summary: REPLICA_SUMMARY,
          sourceGeneration: 1,
        });
      }

      function unreadCount(): number | undefined {
        return useCloudNotificationsStore.getState().summary?.unreadCount;
      }

      /** Holds the single-row read's answer until the test lets it go. */
      function holdMarkRead(answer: () => Promise<unknown>): {
        readonly release: () => void;
      } {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        hostRequestMock.mockImplementation((method: string) =>
          method === "host.notifications.cloudFeed.markRead"
            ? gate.then(answer)
            : defaultHostRequest(method),
        );
        return { release };
      }

      interface RenderedRows {
        readonly current: {
          readonly actions: MergedNotificationsActions;
          readonly pending: MergedNotificationRow | null;
          readonly ordinary: MergedNotificationRow | null;
        };
      }

      function renderRows(): RenderedRows {
        bindHostClient();
        notificationFeedMode.value = "cloud";
        return renderHook(
          () => ({
            actions: useMergedNotificationsActions(),
            pending: useMergedNotificationRow(
              cloudNotificationFeedId("pending"),
            ),
            ordinary: useMergedNotificationRow(
              cloudNotificationFeedId("entry-a"),
            ),
          }),
          { wrapper: createWrapper() },
        ).result;
      }

      function readPending(rows: RenderedRows): void {
        const row = rows.current.pending;
        if (row === null) throw new Error("expected the pending row");
        act(() => {
          rows.current.actions.markAsRead(row);
        });
      }

      const FAILURES = [
        {
          name: "rejects",
          answer: (): Promise<unknown> =>
            Promise.reject(new Error("transient write failure")),
        },
        {
          name: "answers unavailable",
          answer: (): Promise<unknown> =>
            Promise.resolve({ status: "unavailable", version: null }),
        },
      ];

      it.each(FAILURES)(
        "never shows the row read when its read $name",
        async ({ answer }) => {
          const held = holdMarkRead(answer);
          seedFromReplicaOnly();
          const rows = renderRows();

          readPending(rows);
          await waitFor(() => {
            expect(markReadEntryIds()).toEqual(["pending"]);
          });
          expect(rows.current.pending?.readAt).toBeNull();
          expect(unreadCount()).toBe(2);

          await act(async () => {
            held.release();
            await Promise.resolve();
          });

          expect(rows.current.pending?.readAt).toBeNull();
          expect(unreadCount()).toBe(2);
        },
      );

      it("shows the row read, and drops the count, only once the read is applied", async () => {
        const held = holdMarkRead(() =>
          Promise.resolve({ status: "applied", version: 12 }),
        );
        seedFromReplicaOnly();
        const rows = renderRows();

        readPending(rows);
        await waitFor(() => {
          expect(markReadEntryIds()).toEqual(["pending"]);
        });
        expect(rows.current.pending?.readAt).toBeNull();
        expect(unreadCount()).toBe(2);

        act(() => {
          held.release();
        });

        await waitFor(() => {
          expect(rows.current.pending?.readAt).not.toBeNull();
        });
        expect(unreadCount()).toBe(1);
      });

      it.each([
        {
          name: "applied",
          answer: (): Promise<unknown> =>
            Promise.resolve({ status: "applied", version: 12 }),
        },
        ...FAILURES,
      ])(
        "leaves the new account's feed alone when a read answers $name after an account switch",
        async ({ answer }) => {
          const held = holdMarkRead(answer);
          seedFromReplicaOnly();
          const rows = renderRows();
          readPending(rows);
          await waitFor(() => {
            expect(markReadEntryIds()).toEqual(["pending"]);
          });
          act(() => {
            useAuthStore
              .getState()
              .setSignedIn(
                { userId: "user-b", userName: "B", email: "b@example.com" },
                { userId: "user-b", username: "B" },
                [],
              );
            useCloudNotificationsStore.getState().reset();
            useCloudNotificationsStore.getState().seedFromReplica({
              accountId: "user-b",
              rows: [cloudReviewPending("pending")],
              summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
              sourceGeneration: 1,
            });
          });

          await act(async () => {
            held.release();
            await Promise.resolve();
          });

          expect(
            useCloudNotificationsStore.getState().rows[
              cloudNotificationFeedId("pending")
            ]?.entry.readAt,
          ).toBeNull();
          expect(useCloudNotificationsStore.getState().summary).toEqual({
            totalCount: 1,
            unreadCount: 1,
            attentionCount: 1,
          });
        },
      );

      it("matches a live snapshot that arrived while the read was in flight, once the read fails", async () => {
        const held = holdMarkRead(() =>
          Promise.reject(new Error("transient write failure")),
        );
        seedFromReplicaOnly();
        const rows = renderRows();
        readPending(rows);
        await waitFor(() => {
          expect(markReadEntryIds()).toEqual(["pending"]);
        });
        act(() => {
          useCloudNotificationsStore.getState().applySnapshot({
            rows: [cloudDone("entry-a", 1, 5), cloudReviewPending("pending")],
            summary: { totalCount: 2, unreadCount: 1, attentionCount: 1 },
            version: 11,
          });
        });

        await act(async () => {
          held.release();
          await Promise.resolve();
        });

        expect(rows.current.pending?.readAt).toBeNull();
        expect(rows.current.ordinary?.readAt).toBe(5);
        expect(useCloudNotificationsStore.getState().summary).toEqual({
          totalCount: 2,
          unreadCount: 1,
          attentionCount: 1,
        });
      });

      it("still shows an ordinary row read at once", () => {
        holdMarkRead(() => Promise.resolve({ status: "applied", version: 12 }));
        seedFromReplicaOnly();
        const rows = renderRows();
        const ordinary = rows.current.ordinary;
        if (ordinary === null) throw new Error("expected the ordinary row");

        act(() => {
          rows.current.actions.markAsRead(ordinary);
        });

        expect(rows.current.ordinary?.readAt).not.toBeNull();
        expect(unreadCount()).toBe(1);
      });
    });

    it("stays in the merged rows after a confirmed clear-all that hides the ordinary rows", async () => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      hostRequestMock.mockImplementation((method: string) => {
        if (method === "host.notifications.cloudFeed.clearAll") {
          return Promise.resolve({ status: "applied", version: 12 });
        }
        return defaultHostRequest(method);
      });
      seedOrdinaryAndPending();
      const { result } = renderHook(
        () => ({
          actions: useMergedNotificationsActions(),
          pending: useMergedNotificationRow(
            cloudNotificationFeedId("review-pending"),
          ),
          ordinary: useMergedNotificationRow(
            cloudNotificationFeedId("entry-a"),
          ),
        }),
        { wrapper: createWrapper() },
      );

      act(() => {
        result.current.actions.clearAll();
      });

      await waitFor(() => {
        expect(result.current.ordinary).toBeNull();
      });
      expect(result.current.pending).not.toBeNull();
    });
  });

  it("does not replay a bulk compatibility fallback into a replacement cloud session", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    let resolveMarkAll:
      | ((result: {
          readonly status: "unsupported";
          readonly version: null;
        }) => void)
      | undefined;
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markAllRead") {
        return new Promise((resolve) => {
          resolveMarkAll = resolve;
        });
      }
      if (method === "host.notifications.cloudFeed.markRead") {
        return Promise.resolve({ status: "applied", version: 10 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.markAllAsRead();
    });
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markAllRead",
        { observedVersion: 10 },
      );
    });
    act(() => {
      useCloudNotificationsStore.getState().reset();
    });
    if (resolveMarkAll === undefined) {
      throw new Error("expected pending cloud mark-all request");
    }
    const resolvePendingMarkAll = resolveMarkAll;
    await act(async () => {
      resolvePendingMarkAll({ status: "unsupported", version: null });
      await Promise.resolve();
    });

    expect(
      hostRequestMock.mock.calls.filter(
        (call) => call[0] === "host.notifications.cloudFeed.markRead",
      ),
    ).toHaveLength(0);
  });

  it("does not mark a newer cloud snapshot from a stale action closure", () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });
    const staleMarkAllAsRead = result.current.markAllAsRead;

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        version: 11,
      });
      staleMarkAllAsRead();
    });

    expect(useCloudNotificationsStore.getState().summary?.unreadCount).toBe(2);
    expect(
      Object.values(useCloudNotificationsStore.getState().rows).every(
        (row) => row?.entry.readAt === null,
      ),
    ).toBe(true);
    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("ignores a cloud command completion from a replaced ownership epoch", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 1,
    });
    let settleRequest: (() => void) | null = null;
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.markRead") {
        return new Promise((resolve) => {
          settleRequest = () =>
            resolve({ status: "unavailable", version: null });
        });
      }
      return defaultHostRequest(method);
    });

    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createWrapper() },
    );
    const captured = result.current.row;
    if (captured === null) throw new Error("expected cloud row");
    act(() => {
      result.current.actions.markAsRead(captured);
    });
    await waitFor(() => {
      expect(hostRequestMock).toHaveBeenCalledWith(
        "host.notifications.cloudFeed.markRead",
        expect.any(Object),
      );
    });

    act(() => {
      useCloudNotificationsStore.getState().reset();
      useCloudNotificationsStore.setState({ accountId: "user-actions" });
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-b", 2, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 2,
      });
      if (settleRequest === null) {
        throw new Error("expected pending cloud request");
      }
      settleRequest();
    });
    await waitFor(() => {
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "connected",
      );
    });
  });

  it("hides a cleared cloud row on applied and keeps it hidden across pre-write snapshots", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.clear") {
        return Promise.resolve({ status: "applied", version: 12 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        rowA: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createWrapper() },
    );
    const captured = result.current.rowA;
    if (captured === null) throw new Error("expected cloud row");

    act(() => {
      result.current.actions.clear(captured);
    });

    await waitFor(() => {
      expect(
        useCloudNotificationsStore.getState().rows[
          cloudNotificationFeedId("entry-a")
        ],
      ).toBeUndefined();
    });
    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 1,
      unreadCount: 1,
      attentionCount: 0,
    });

    // A pre-write snapshot at v11 still carrying entry-a must keep it hidden
    // and must not report it as a fresh arrival.
    let arrivals: ReadonlyArray<unknown> | null = null;
    act(() => {
      arrivals = useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        version: 11,
      });
    });
    expect(arrivals).toEqual([]);
    expect(
      useCloudNotificationsStore.getState().rows[
        cloudNotificationFeedId("entry-a")
      ],
    ).toBeUndefined();
    expect(
      useCloudNotificationsStore.getState().mutationOverlay.entryClears[
        "entry-a"
      ]?.floor,
    ).toBe(12);

    // Once the stream reaches v12, the overlay prunes cleanly.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-b", 2, null)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 12,
      });
    });
    expect(
      useCloudNotificationsStore.getState().mutationOverlay.entryClears[
        "entry-a"
      ],
    ).toBeUndefined();
  });

  it("hides covered cloud rows on clearAll applied while preserving newer arrivals in pre-write snapshots", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) => {
      if (method === "host.notifications.cloudFeed.clearAll") {
        return Promise.resolve({ status: "applied", version: 12 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      // Includes 1 off-window unread row in addition to entry-a.
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });

    act(() => {
      result.current.clearAll();
    });

    await waitFor(() => {
      expect(useCloudNotificationsStore.getState().rows).toEqual({});
    });
    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 0,
      unreadCount: 0,
      attentionCount: 0,
    });

    // A pre-write snapshot at v11 includes a brand-new row entry-new alongside
    // the pre-clear entry-a and off-window row. Only entry-new survives.
    const arrivalIds: string[] = [];
    act(() => {
      const arrivals = useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-a", 1, null), cloudDone("entry-new", 3, null)],
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 0 },
        version: 11,
      });
      expect(arrivals).not.toBeNull();
      if (arrivals !== null) {
        arrivalIds.push(...arrivals.map((row) => row.entryId));
      }
    });
    expect(arrivalIds).toEqual(["entry-new"]);
    expect(Object.keys(useCloudNotificationsStore.getState().rows)).toEqual([
      cloudNotificationFeedId("entry-new"),
    ]);
    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 1,
      unreadCount: 1,
      attentionCount: 0,
    });
  });

  it("refuses cloud clearAll when the store version advanced past the rendered closure", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    const clearAllParams: unknown[] = [];
    let signalClearAllDispatched: (() => void) | null = null;
    const clearAllDispatched = new Promise<void>((resolve) => {
      signalClearAllDispatched = resolve;
    });
    hostRequestMock.mockImplementation((method: string, params: unknown) => {
      if (method === "host.notifications.cloudFeed.clearAll") {
        clearAllParams.push(params);
        signalClearAllDispatched?.();
        return Promise.resolve({ status: "applied", version: 12 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    const { result } = renderHook(() => useMergedNotificationsActions(), {
      wrapper: createWrapper(),
    });
    const staleClearAll = result.current.clearAll;

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudDone("entry-a", 1, null), cloudDone("entry-b", 2, null)],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        version: 11,
      });
    });

    // Invoke the stale v10 closure first, then the fresh v11 closure through
    // the same async mutation pipeline and await dispatch completion. If the
    // stale guard were absent, observedVersion: 10 would dispatch ahead of 11.
    await act(async () => {
      staleClearAll();
      result.current.clearAll();
      await clearAllDispatched;
    });

    expect(clearAllParams).toEqual([{ observedVersion: 11 }]);
  });

  it("keeps pending individual reads eligible for unsupported markAllRead fallback and continues past a removed row", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    const firstManualRead: { resolve: ((value: unknown) => void) | null } = {
      resolve: null,
    };
    let signalFinalFallbackDispatched: (() => void) | null = null;
    const finalFallbackDispatched = new Promise<void>((resolve) => {
      signalFinalFallbackDispatched = resolve;
    });
    const markReadCalls: string[] = [];
    hostRequestMock.mockImplementation((method: string, params: unknown) => {
      if (method === "host.notifications.cloudFeed.markAllRead") {
        return Promise.resolve({ status: "unsupported", version: null });
      }
      if (method === "host.notifications.cloudFeed.markRead") {
        const entryId =
          typeof params === "object" &&
          params !== null &&
          "entryId" in params &&
          typeof params.entryId === "string"
            ? params.entryId
            : "";
        markReadCalls.push(entryId);
        if (markReadCalls.length === 1 && entryId === "entry-a") {
          return new Promise((resolve) => {
            firstManualRead.resolve = resolve;
          });
        }
        if (entryId === "entry-a") {
          // Simulate entry-b disappearing before its fallback turn.
          useCloudNotificationsStore.getState().applySnapshot({
            rows: [
              cloudDone("entry-a", 1, null),
              cloudDone("entry-c", 3, null),
            ],
            summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
            version: 11,
          });
        }
        if (entryId === "entry-c") {
          signalFinalFallbackDispatched?.();
        }
        return Promise.resolve({ status: "applied", version: 12 });
      }
      return defaultHostRequest(method);
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudDone("entry-a", 1, null),
        cloudDone("entry-b", 2, null),
        cloudDone("entry-c", 3, null),
      ],
      summary: { totalCount: 3, unreadCount: 3, attentionCount: 0 },
      version: 10,
    });

    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        rowA: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createWrapper() },
    );
    const rowA = result.current.rowA;
    if (rowA === null) throw new Error("expected entry-a");

    // Start an in-flight manual read on entry-a, then click markAllAsRead.
    // Fallback must still cover entry-a (pending, unconfirmed), skip entry-b
    // once it disappears, and continue to entry-c.
    await act(async () => {
      result.current.actions.markAsRead(rowA);
      result.current.actions.markAllAsRead();
      await finalFallbackDispatched;
    });

    expect(markReadCalls).toEqual(["entry-a", "entry-a", "entry-c"]);
    firstManualRead.resolve?.({ status: "unavailable", version: null });
  });
});

describe("bulk actions over chosen rows", () => {
  beforeEach(() => {
    hostRequestMock.mockReset();
    hostRequestMock.mockImplementation(defaultHostRequest);
    hostBindingState.current = null;
    notificationFeedMode.value = "local";
    notificationFeedModeSettling.value = false;
    negotiatedMinors.byMethod.clear();
    floorsRequested.calls.length = 0;
    confirmedWriteSpy.mockClear();
    // The cloud-feed mutations re-read the live verdict at dispatch; a
    // `cloud` feed mode below stands for a session that holds one.
    signInForActions();
    vi.mocked(toastFromHostError).mockClear();
    vi.mocked(toast.error).mockClear();
    __resetHostNotificationsStoreForTests();
    resetCloudStore();
    // An opened session for the signed-in account owns the rows seeded below.
    useCloudNotificationsStore.setState({ accountId: "user-actions" });
    __resetAppLocalNotificationsStoreForTests();
    useAppLocalNotificationsStore.getState().activateIdentity("user-actions");
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
  });

  afterEach(() => {
    cleanup();
    hostBindingState.current = null;
    notificationFeedMode.value = "local";
    notificationFeedModeSettling.value = false;
    negotiatedMinors.byMethod.clear();
    floorsRequested.calls.length = 0;
    useAuthStore.getState().setSignedOut();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    __resetAppLocalNotificationsStoreForTests();
  });

  function renderChosen(): {
    readonly current: {
      readonly actions: MergedNotificationsActions;
      readonly rows: readonly MergedNotificationRow[];
    };
  } {
    return renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        rows: useMergedNotificationRows(),
      }),
      { wrapper: createWrapper() },
    ).result;
  }

  it.each([
    {
      verb: "markRowsAsRead",
      method: "host.notifications.cloudFeed.markRead",
    },
    { verb: "clearRows", method: "host.notifications.cloudFeed.clear" },
  ] as const)(
    "$verb sends cloud rows at most four at a time, past a failed one",
    async ({ verb, method }) => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      const sends: Array<PromiseWithResolvers<unknown>> = [];
      const sentIds: unknown[] = [];
      let inFlight = 0;
      let mostInFlight = 0;
      hostRequestMock.mockImplementation((called: string, params: unknown) => {
        if (called !== method) return defaultHostRequest(called);
        const send = Promise.withResolvers<unknown>();
        sends.push(send);
        sentIds.push(isRecord(params) ? params["entryId"] : undefined);
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        return send.promise.finally(() => {
          inFlight -= 1;
        });
      });
      const ids = Array.from({ length: 9 }, (_unused, n) => `entry-${n}`);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: ids.map((id, n) => cloudDone(id, n + 1, null)),
        summary: { totalCount: 9, unreadCount: 9, attentionCount: 0 },
        version: 10,
      });
      const result = renderChosen();

      let left: Promise<number> | null = null;
      act(() => {
        left = result.current.actions[verb](result.current.rows);
      });

      await waitFor(() => expect(sends).toHaveLength(4));
      if (verb === "markRowsAsRead") {
        // A row shows read only once its own send has started.
        expect(
          result.current.rows.filter((row) => row.readAt !== null),
        ).toHaveLength(4);
      }
      for (let n = 0; n < ids.length; n += 1) {
        await waitFor(() => expect(sends.length).toBeGreaterThan(n));
        await act(async () => {
          if (n === 0) sends[n].reject(new Error("relay dropped it"));
          else sends[n].resolve({ status: "applied", version: 11 + n });
          await sends[n].promise.catch(() => undefined);
        });
      }

      // The one failed send is what is left of a clear. A failed read is owed
      // to the cloud, and its row stays read.
      await expect(left).resolves.toBe(verb === "clearRows" ? 1 : 0);
      if (verb === "markRowsAsRead") {
        const failedId = String(sentIds[0]);
        expect(
          result.current.rows.find(
            (row) => row.feedId === cloudNotificationFeedId(failedId),
          )?.readAt,
        ).toBeTypeOf("number");
        expect(
          useCloudNotificationsStore.getState().occurrenceReads[failedId],
        ).toMatchObject({ accountId: "user-actions", delivery: "pending" });
      }
      expect([...sentIds].sort()).toEqual(ids);
      expect(mostInFlight).toBe(4);
    },
  );

  it("clearRows takes the chosen app-local rows and no other", async () => {
    bindHostClient();
    useAppLocalNotificationsStore.getState().activateIdentity("user-actions");
    for (const id of ["chosen", "kept"])
      emitChatStreamErrorNotification({
        hostId: id,
        epicId: "epic-1",
        chatId: "chat-1",
        details: unsupportedDetails(),
      });
    const result = renderChosen();

    await act(async () => {
      await result.current.actions.clearRows(
        result.current.rows.filter((row) => row.originHostId === "chosen"),
      );
    });

    expect(result.current.rows.map((row) => row.originHostId)).toEqual([
      "kept",
    ]);
  });

  it("clearRows leaves a failure that happened again after its row was chosen", async () => {
    bindHostClient();
    const failure = chatStreamErrorNotification({
      hostId: "host-a",
      epicId: "epic-1",
      chatId: "chat-1",
      details: unsupportedDetails(),
    });
    useAppLocalNotificationsStore.getState().upsertRecurringFailure(failure);
    const result = renderChosen();
    const chosen = result.current.rows;

    act(() => {
      useAppLocalNotificationsStore.getState().upsertRecurringFailure({
        ...failure,
        updatedAt: failure.updatedAt + 1_000,
      });
    });
    await act(async () => {
      await expect(result.current.actions.clearRows(chosen)).resolves.toBe(1);
    });

    expect(result.current.rows).toHaveLength(1);
  });

  it.each(["a-done", "b-done"])(
    "markRowsAsRead waits for every host's answer and counts a refused %s without its own toast",
    async (refusedId) => {
      bindHostClient();
      notificationFeedMode.value = "cloud";
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 7,
      });
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
      applyHostSnapshot([hostDone("a-done", 100, null)], {
        unreadCount: 1,
        attentionCount: 0,
      });
      useHostNotificationsStore.getState().setOriginReport("host-b", 7);
      useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
        rows: [hostDone("b-done", 100, null)],
        patches: [],
        hiddenIds: [],
        copyVersion: 7,
      });
      const sends = new Map<string, PromiseWithResolvers<unknown>>();
      hostRequestMock.mockImplementation((method: string, params: unknown) => {
        if (method !== "host.notifications.markRead")
          return defaultHostRequest(method);
        const send = Promise.withResolvers<unknown>();
        const ids = isRecord(params) ? params["ids"] : undefined;
        sends.set(String(ids), send);
        return send.promise;
      });
      const result = renderChosen();

      let answered = false;
      let left: Promise<number> | null = null;
      act(() => {
        left = result.current.actions
          .markRowsAsRead(result.current.rows)
          .finally(() => {
            answered = true;
          });
      });
      await waitFor(() =>
        expect([...sends.keys()].sort()).toEqual(["a-done", "b-done"]),
      );
      expect(answered).toBe(false);
      const acceptedId = refusedId === "a-done" ? "b-done" : "a-done";
      await act(async () => {
        sends.get(acceptedId)?.resolve({ ok: true });
        await sends.get(acceptedId)?.promise;
      });
      expect(answered).toBe(false);
      await act(async () => {
        sends.get(refusedId)?.reject(new Error("refused"));
        await expect(left).resolves.toBe(1);
      });

      const readAt = (id: string) =>
        result.current.rows.find((row) => row.sourceId.endsWith(id))?.readAt;
      expect(readAt(refusedId)).toBeNull();
      expect(readAt(acceptedId)).toBeTypeOf("number");
      expect(toastFromHostError).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("markRowsAsRead counts a host row as left, unsent, with the notification host disconnected", async () => {
    applyHostSnapshot([hostDone("a-done", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    const result = renderChosen();
    expect(result.current.rows).toHaveLength(1);

    await act(async () => {
      await expect(
        result.current.actions.markRowsAsRead(result.current.rows),
      ).resolves.toBe(1);
    });

    expect(hostRequestMock).not.toHaveBeenCalled();
  });

  it("markAsRead on one host row still says its refusal", async () => {
    bindHostClient();
    applyHostSnapshot([hostDone("a-done", 100, null)], {
      unreadCount: 1,
      attentionCount: 0,
    });
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.markRead"
        ? Promise.reject(new Error("refused"))
        : defaultHostRequest(method),
    );
    const result = renderChosen();

    act(() => {
      result.current.actions.markAsRead(result.current.rows[0]);
    });

    await waitFor(() =>
      expect(toastFromHostError).toHaveBeenCalledExactlyOnceWith(
        expect.any(Error),
        "Couldn't mark the notification as read.",
      ),
    );
  });

  it("reads an ordinary cloud row, never a server-ended one, while the cloud is not connected", async () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    hostRequestMock.mockImplementation((method: string) =>
      method === "host.notifications.cloudFeed.markRead"
        ? Promise.reject(new Error("relay unreachable"))
        : defaultHostRequest(method),
    );
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudDone("entry-a", 1, null),
        cloudReviewPending("review-pending"),
      ],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 1 },
      version: 10,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    const { result } = renderHook(
      () => ({
        actions: useMergedNotificationsActions(),
        targets: useFilteredNotificationTargets(true),
        row: useMergedNotificationRow(cloudNotificationFeedId("entry-a")),
      }),
      { wrapper: createWrapper() },
    );
    expect(result.current.targets.unread.map((row) => row.sourceId)).toEqual([
      "entry-a",
    ]);
    expect(result.current.targets.clearable).toEqual([]);

    await act(async () => {
      await expect(
        result.current.actions.markRowsAsRead(result.current.targets.unread),
      ).resolves.toBe(0);
    });

    expect(result.current.row?.readAt).toBeTypeOf("number");
    expect(
      Object.keys(useCloudNotificationsStore.getState().occurrenceReads),
    ).toEqual(["entry-a"]);
    expect(hostRequestMock.mock.calls).toEqual([
      ["host.notifications.cloudFeed.markRead", { entryId: "entry-a" }],
    ]);
  });

  it("counts no cloud row while the session is not verified", () => {
    bindHostClient();
    notificationFeedMode.value = "cloud";
    useAppLocalNotificationsStore.getState().activateIdentity("user-actions");
    emitChatStreamErrorNotification({
      hostId: "host-a",
      epicId: "epic-1",
      chatId: "chat-1",
      details: unsupportedDetails(),
    });
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [cloudDone("entry-a", 1, null)],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 10,
    });
    useCloudNotificationsStore.setState({ connectionState: "connected" });
    const { result } = renderHook(() => useFilteredNotificationTargets(true), {
      wrapper: createWrapper(),
    });
    const sources = (rows: readonly MergedNotificationRow[]): string[] =>
      rows.map((row) => row.source).sort();
    const all = ["app-local", "cloud"];
    expect(sources(result.current.unread)).toEqual(all);
    expect(sources(result.current.clearable)).toEqual(all);

    act(() => {
      demoteToUnverified();
    });

    expect(sources(result.current.unread)).toEqual(["app-local"]);
    expect(sources(result.current.clearable)).toEqual(["app-local"]);
  });
});
