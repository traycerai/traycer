import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  defaultScheduler,
  notifyManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/**
 * The two presentation hooks over ONE real QueryClient.
 *
 * The pin controls (`useEpicTaskPinnedStates` +
 * `useRetryUnansweredTaskPinReading`) and the task list
 * (`useHostTaskListRead`) read the same per-task presentation queries, so what
 * one observer settles is what the other sees. Nothing here reaches into
 * query internals: the fake is the host client (the transport), everything
 * above it is real - `useQueries` + `combine`, the structural-sharing merge,
 * the dispatch gates - and every assertion is on what the two hooks return or
 * on what the host was asked.
 *
 * No local-homed epics are registered, so `useLocalHomedOpenTaskRows` and
 * `overlayLocalHomedPinnedStates` run over an empty population and are inert:
 * this drives the CLOUD arm alone.
 */

const HOST_ID = "host-1";
const USER_ID = "user-1";

interface GetTaskContextsParams {
  readonly taskIds: ReadonlyArray<string>;
}

const transport = vi.hoisted(() => {
  const state: {
    dispatched: Array<{ taskIds: ReadonlyArray<string> }>;
    /** The request-context user the host client reports. */
    contextUserId: string | null;
  } = { dispatched: [], contextUserId: "user-1" };
  return state;
});

/** What the host currently says about a task. A task not named is left out. */
type Reading = { readonly pinned: boolean } | "unknown" | "denied";
const world: Partial<Record<string, Reading>> = {};
/** Tasks the host marks local-homed in its answers. */
const homed = new Set<string>();

function listTaskLight(epicId: string, pinned: boolean): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title: epicId,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned,
  };
}

function response(
  entries: Readonly<Record<string, Reading>>,
): GetTaskContextsResponse {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  for (const [epicId, value] of Object.entries(entries)) {
    if (value === "unknown") {
      tasks[epicId] = { status: "unknown", reason: "transport" };
    } else if (value === "denied") {
      tasks[epicId] = { status: "unknown", reason: "denied" };
    } else {
      tasks[epicId] = {
        status: "found",
        task: listTaskLight(epicId, value.pinned),
      };
    }
  }
  return { tasks, localHomedTaskIds: undefined };
}

/** The host's answer for `taskIds` from the world as it is when asked. */
function answerAbout(
  taskIds: ReadonlyArray<string>,
): Promise<GetTaskContextsResponse> {
  const entries: Record<string, Reading> = {};
  for (const id of taskIds) {
    const reading = world[id];
    if (reading !== undefined) entries[id] = reading;
  }
  const answer = response(entries);
  return Promise.resolve(
    homed.size === 0
      ? answer
      : { ...answer, localHomedTaskIds: taskIds.filter((id) => homed.has(id)) },
  );
}

interface SetPinnedWire {
  readonly epicId: string;
  readonly pinned: boolean;
}

/** `epic.setPinned` answers at once, unless a case holds it to settle by hand. */
const pinWrite: {
  hold: boolean;
  settle: {
    commit: () => void;
    refuse: () => void;
  } | null;
} = { hold: false, settle: null };

const mockClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: (): string | null => transport.contextUserId,
  request: (
    _method: string,
    params: unknown,
  ): Promise<{ readonly pinned: boolean }> => {
    const { pinned } = params as SetPinnedWire;
    if (!pinWrite.hold) return Promise.resolve({ pinned });
    return new Promise((resolve, reject) => {
      pinWrite.settle = {
        commit: () => resolve({ pinned }),
        refuse: () => reject(new Error("epic.setPinned rejected")),
      };
    });
  },
  requestWithSignal: (
    _method: string,
    params: unknown,
  ): Promise<GetTaskContextsResponse> => {
    const { taskIds } = params as GetTaskContextsParams;
    transport.dispatched.push({ taskIds });
    return answerAbout(taskIds);
  },
};

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mockClient,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useHostClient: () => mockClient,
    useOptionalHostClient: () => mockClient,
    useHostBinding: () => ({
      hostId: HOST_ID,
      hostClient: {
        ...mockClient,
        createRequesterForHostId: () => mockClient,
      },
    }),
  };
});

import {
  useEpicTaskPinnedStates,
  useRetryUnansweredTaskPinReading,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useEpicSetPinned } from "@/hooks/epic/use-epic-set-pinned-mutation";
import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
const CONTEXT = { userId: USER_ID, username: "U" };

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Both presentation hooks over one QueryClient, as the window mounts them. */
function renderShared(
  initialIds: ReadonlyArray<string>,
  queryClient: QueryClient,
) {
  const view = renderHook(
    (ids: ReadonlyArray<string>) => {
      const userId = useAuthStore((state) => state.contextMetadata?.userId);
      return {
        pins: useEpicTaskPinnedStates(ids),
        retry: useRetryUnansweredTaskPinReading(ids),
        list: useHostTaskListRead(HOST_ID, ids, userId ?? null),
      };
    },
    { initialProps: initialIds, wrapper: makeWrapper(queryClient) },
  );
  return { ...view, queryClient };
}

/** The ids each request named, sorted so a request's order does not matter. */
function asked(): string[][] {
  return transport.dispatched.map(({ taskIds }) => [...taskIds].sort());
}

function signIn(userId: string): void {
  transport.contextUserId = userId;
  useAuthStore
    .getState()
    .setSignedIn({ ...PROFILE, userId }, { ...CONTEXT, userId }, []);
}

/** Asks the host again about one task, as a pin, rename or home change does. */
function askAgain(queryClient: QueryClient, taskId: string): void {
  act(() => {
    void queryClient.invalidateQueries({
      queryKey: openTaskContextReadKey(HOST_ID, USER_ID, taskId),
    });
  });
}

beforeEach(() => {
  transport.dispatched.length = 0;
  transport.contextUserId = USER_ID;
  pinWrite.hold = false;
  pinWrite.settle = null;
  useTaskLossRegister.setState({ byUserId: {} });
  homed.clear();
  for (const id of Object.keys(world)) Reflect.deleteProperty(world, id);
});

afterEach(() => {
  cleanup();
  useTaskLossRegister.setState({ byUserId: {} });
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

describe("the pin controls and the task list over one QueryClient and overlapping tasks", () => {
  it("asks once for both hooks, and afterwards only for a task that was added", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const { result, rerender } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );

    await waitFor(() => {
      expect(result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
      expect(Object.keys(result.current.list?.tasks ?? {}).sort()).toEqual([
        "epic-a",
        "epic-b",
      ]);
    });
    // Two observers per task, one question.
    expect(asked()).toEqual([["epic-a", "epic-b"]]);

    world["epic-c"] = { pinned: true };
    rerender(["epic-a", "epic-b", "epic-c"]);

    await waitFor(() => {
      expect(result.current.pins.get("epic-c")?.pinned).toBe(true);
      expect(result.current.list?.tasks["epic-c"]?.status).toBe("found");
    });
    // Only the added task was asked, and the answered ones were left alone.
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-c"]]);
    expect(result.current.pins.get("epic-a")?.pinned).toBe(true);
    expect(result.current.pins.get("epic-b")?.pinned).toBe(false);
  });

  it("asks nothing when the same tasks come back reordered or fewer", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const { result, rerender, queryClient } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );
    await waitFor(() => {
      expect(result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
      expect(result.current.list?.tasks["epic-b"]?.status).toBe("found");
    });
    const before = asked();

    rerender(["epic-b", "epic-a"]);

    // Nothing started: a refetch would be in flight at once.
    expect(queryClient.isFetching()).toBe(0);
    expect(asked()).toEqual(before);
    expect(result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });

    rerender(["epic-b"]);

    expect(queryClient.isFetching()).toBe(0);
    expect(asked()).toEqual(before);
    expect(Object.keys(result.current.list?.tasks ?? {})).toEqual(["epic-b"]);
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
  });

  it("keeps the pin controls on the prior pin through a transient unknown, while the list gets the raw latest answer", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const { result, queryClient } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );
    await waitFor(() => {
      expect(result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
      expect(result.current.list?.tasks["epic-a"]?.status).toBe("found");
    });

    // The host cannot decide epic-a this time.
    world["epic-a"] = "unknown";
    askAgain(queryClient, "epic-a");

    await waitFor(() => {
      expect(result.current.list?.tasks["epic-a"]).toEqual({
        status: "unknown",
        reason: "transport",
      });
    });
    // The pin control still shows what was read, and epic-b is untouched.
    expect(result.current.pins.get("epic-a")).toEqual({
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    expect(result.current.list?.tasks["epic-b"]?.status).toBe("found");
    // Only the one task was asked again.
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-a"]]);

    // A later real answer replaces the retained reading.
    world["epic-a"] = { pinned: false };
    askAgain(queryClient, "epic-a");

    await waitFor(() => {
      expect(result.current.list?.tasks["epic-a"]?.status).toBe("found");
      expect(result.current.pins.get("epic-a")?.pinned).toBe(false);
    });
    expect(result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
  });

  it("withdraws the pin when the host says the account may no longer see the task", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    const { result, queryClient } = renderShared(["epic-a"], newQueryClient());
    await waitFor(() => {
      expect(result.current.pins.get("epic-a")?.pinned).toBe(true);
    });

    world["epic-a"] = "denied";
    askAgain(queryClient, "epic-a");

    await waitFor(() => {
      expect(result.current.list?.tasks["epic-a"]).toEqual({
        status: "unknown",
        reason: "denied",
      });
    });
    // A denial is an answer, not a transient failure: no stale Pin control.
    expect(result.current.pins.get("epic-a")).toEqual({
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: false,
    });
  });

  it("re-asks only the task a menu retry names, leaving the answered one alone", async () => {
    signIn(USER_ID);
    // The host answers epic-a and leaves epic-b undecided.
    world["epic-a"] = { pinned: true };
    const { result, queryClient } = renderShared(
      ["epic-a", "epic-b"],
      newQueryClient(),
    );
    await waitFor(() => {
      expect(result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
      // Settled without an answer: the unanswered filler, not absence.
      expect(result.current.pins.get("epic-b")).toEqual({
        pinned: false,
        home: undefined,
        hostId: null,
        pinnedKnown: false,
      });
    });
    expect(asked()).toEqual([["epic-a", "epic-b"]]);

    // Now the host knows it. The menu opens for epic-b only.
    world["epic-b"] = { pinned: true };
    act(() => {
      result.current.retry("epic-b");
    });

    await waitFor(() => {
      expect(result.current.pins.get("epic-b")).toEqual({
        pinned: true,
        home: undefined,
        hostId: null,
        pinnedKnown: true,
      });
    });
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-b"]]);
    expect(result.current.pins.get("epic-a")?.pinned).toBe(true);

    // Answered now, so another menu open asks nothing.
    act(() => {
      result.current.retry("epic-b");
      result.current.retry("epic-a");
    });
    expect(queryClient.isFetching()).toBe(0);
    expect(asked()).toHaveLength(2);
  });
});

describe("useEpicTaskPinnedStates while a changed task list is being asked", () => {
  /** Holds every `epic.getTaskContexts` request until the case answers it. */
  function holdRequests(): Array<(value: GetTaskContextsResponse) => void> {
    const held: Array<(value: GetTaskContextsResponse) => void> = [];
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      (_method, params) => {
        transport.dispatched.push({
          taskIds: (params as GetTaskContextsParams).taskIds,
        });
        return new Promise<GetTaskContextsResponse>((resolve) => {
          held.push(resolve);
        });
      },
    );
    return held;
  }

  async function renderAnswered() {
    signIn(USER_ID);
    const held = holdRequests();
    const view = renderShared(["epic-a", "epic-b"], newQueryClient());
    await waitFor(() => expect(held).toHaveLength(1));
    act(() => {
      held[0]?.(
        response({
          "epic-a": { pinned: true },
          "epic-b": { pinned: false },
        }),
      );
    });
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-b")?.pinnedKnown).toBe(true);
    });
    return { ...view, held };
  }

  it("keeps the open tasks' readings until the new task answers, and asks only about it", async () => {
    const { result, rerender, held } = await renderAnswered();

    rerender(["epic-a", "epic-b", "epic-c"]);

    await waitFor(() => expect(held).toHaveLength(2));
    expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-c"]]);
    expect(result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-c")).toBeUndefined();

    act(() => {
      held[1]?.(response({ "epic-c": { pinned: true } }));
    });
    await waitFor(() => {
      expect(result.current.pins.get("epic-c")?.pinned).toBe(true);
    });
    // The answered tasks were not asked again, so their readings stand.
    expect(result.current.pins.get("epic-a")?.pinned).toBe(true);
    expect(result.current.pins.get("epic-b")?.pinned).toBe(false);
  });

  it("leaves a newly opened task absent while the host cannot run the batch", async () => {
    const { result, rerender, held } = await renderAnswered();
    // No request context, as mid-reconnect: the new task's read is disabled.
    vi.spyOn(mockClient, "getRequestContextUserId").mockReturnValue(null);

    rerender(["epic-a", "epic-b", "epic-c"]);

    expect(held).toHaveLength(1);
    expect(result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.pins.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    // Nobody was asked, so the menu keeps loading rather than "unknown".
    expect(result.current.pins.get("epic-c")).toBeUndefined();
  });

  it("never stands in an answer the account got through another host", async () => {
    signIn(USER_ID);
    const held = holdRequests();
    const queryClient = newQueryClient();
    queryClient.setQueryData(
      openTaskContextReadKey("host-2", USER_ID, "epic-a"),
      response({ "epic-a": { pinned: true } }),
    );

    const { result } = renderShared(["epic-a"], queryClient);

    await waitFor(() => expect(held).toHaveLength(1));
    expect(result.current.pins.size).toBe(0);
    expect(result.current.list).toBeUndefined();
  });

  it("never stands one account's readings in for another's", async () => {
    const { result, held } = await renderAnswered();
    expect(result.current.list?.tasks["epic-a"]?.status).toBe("found");

    // The host client now serves the second account too.
    act(() => {
      signIn("user-2");
    });

    await waitFor(() => expect(held).toHaveLength(2));
    expect(asked()).toEqual([
      ["epic-a", "epic-b"],
      ["epic-a", "epic-b"],
    ]);
    expect(result.current.pins.size).toBe(0);
    expect(result.current.list).toBeUndefined();
  });
});

/** Fake time for a case that waits on a retry or a freshness window. */
function useControlledTime(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    // Deliver observer notifications inside the current act, without
    // advancing the clock to a retry or a cache-collection timer.
    notifyManager.setScheduler(queueMicrotask);
  });
  afterEach(() => {
    cleanup();
    notifyManager.setScheduler(defaultScheduler);
    vi.useRealTimers();
  });
}

/** Lets what is due by now run, and what that starts. */
async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function observerCount(
  queryClient: QueryClient,
  taskId: string,
): number | undefined {
  return queryClient
    .getQueryCache()
    .find({ queryKey: openTaskContextReadKey(HOST_ID, USER_ID, taskId) })
    ?.getObserversCount();
}

describe("a task list remounted while the pin controls stay mounted", () => {
  useControlledTime();

  it("refreshes its old answer once the title window has passed, on the key the pin controls hold", async () => {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: false };
    const ids = ["epic-a", "epic-b"];
    const queryClient = newQueryClient();
    const wrapper = makeWrapper(queryClient);
    const renderList = () =>
      renderHook(() => useHostTaskListRead(HOST_ID, ids, USER_ID), { wrapper });
    const strip = renderHook(() => useEpicTaskPinnedStates(ids), { wrapper });
    const first = renderList();
    await elapse(0);
    expect(asked()).toEqual([ids]);
    expect(strip.result.current.get("epic-a")?.pinned).toBe(true);
    first.unmount();

    // The host moves on while no list is mounted.
    world["epic-a"] = { pinned: false };
    await elapse(TASK_CONTEXT_TITLE_STALE_TIME_MS - 1);
    const early = renderList();
    await elapse(0);
    expect(asked()).toEqual([ids]);
    expect(early.result.current?.tasks["epic-a"]).toMatchObject({
      status: "found",
      task: { pinned: true },
    });
    early.unmount();

    await elapse(1);
    const remounted = renderList();
    await elapse(0);

    // One more question, for both tasks together, on the keys already held.
    expect(asked()).toEqual([ids, ids]);
    expect(remounted.result.current?.tasks["epic-a"]).toMatchObject({
      status: "found",
      task: { pinned: false },
    });
    expect(strip.result.current.get("epic-a")?.pinned).toBe(false);
    expect(observerCount(queryClient, "epic-a")).toBe(2);
    expect(observerCount(queryClient, "epic-b")).toBe(2);

    // Time passing alone asks nothing: only a mount does.
    await elapse(2 * TASK_CONTEXT_TITLE_STALE_TIME_MS);
    expect(asked()).toHaveLength(2);
  });
});

describe("the pin controls after one failed read of a full batch, on the app's query defaults", () => {
  useControlledTime();

  const ids = Array.from(
    { length: GET_TASK_CONTEXTS_MAX_IDS },
    (_value, index) => `epic-${String(index).padStart(2, "0")}`,
  );
  const RETRY_AFTER_MS = 1_000;

  function rpcError(): Error {
    return new HostRpcError({
      code: "RPC_ERROR",
      message: "The host did not answer.",
      requestId: "req-1",
      method: "epic.getTaskContexts",
      fatalDetails: null,
    });
  }

  /** The first request fails with `firstError`; later ones answer. */
  function failFirstRequest(firstError: () => Error): void {
    let failed = false;
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      (_method, params) => {
        const { taskIds } = params as GetTaskContextsParams;
        transport.dispatched.push({ taskIds });
        if (failed) return answerAbout(taskIds);
        failed = true;
        return Promise.reject(firstError());
      },
    );
  }

  /** One app client for the whole render, so the hook reads its retry policy. */
  function renderStrip(
    initialIds: ReadonlyArray<string>,
    firstError: () => Error,
  ) {
    signIn(USER_ID);
    for (const id of ids) world[id] = { pinned: false };
    failFirstRequest(firstError);
    const queryClient = createAppQueryClient();
    return {
      ...renderHook(
        (taskIds: ReadonlyArray<string>) => useEpicTaskPinnedStates(taskIds),
        {
          initialProps: initialIds,
          wrapper: makeWrapper(queryClient),
        },
      ),
      queryClient,
    };
  }

  it("retries once, as one request for every task it still shows", async () => {
    const { result } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS - 1);
    expect(asked()).toHaveLength(1);
    await elapse(1);

    expect(asked()).toEqual([ids, ids]);
    expect(result.current.size).toBe(ids.length);
    await elapse(10 * 60_000);
    expect(asked()).toHaveLength(2);
  });

  it("leaves a task that is no longer shown out of the retry", async () => {
    const { rerender } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS / 2);
    rerender(ids.slice(0, 40));
    await elapse(RETRY_AFTER_MS / 2);

    expect(asked()).toEqual([ids, ids.slice(0, 40)]);
  });

  it("asks the whole batch again at once when the host recovers during the wait, and not again at the old deadline", async () => {
    const { result, queryClient } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS / 2);
    act(() => {
      createHostQueryInvalidator(queryClient).invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery: "reconnect",
      });
    });
    await elapse(0);

    expect(asked()).toEqual([ids, ids]);
    expect(result.current.size).toBe(ids.length);

    // Past the deadline the abandoned wait would have fired at.
    await elapse(RETRY_AFTER_MS);
    await elapse(10 * 60_000);
    expect(asked()).toHaveLength(2);
  });

  it.each([
    [
      "a host below the minimum version",
      () =>
        new HostBelowMinimumError({
          requestId: "req-1",
          method: "epic.getTaskContexts",
        }),
    ],
    [
      "a request the coordinator cancelled",
      () => new HostRequestControlFlowError("waiter-cancelled"),
    ],
  ])(
    "treats %s as a cancelled read: not retried, and no error left on any task",
    async (_name, makeError) => {
      const { result, queryClient } = renderStrip(ids, makeError);
      await elapse(0);
      await elapse(10 * 60_000);

      expect(asked()).toEqual([ids]);
      expect(result.current.size).toBe(0);
      for (const id of ids) {
        const state = queryClient.getQueryState(
          openTaskContextReadKey(HOST_ID, USER_ID, id),
        );
        expect(state?.error).toBeNull();
        expect(state?.status).toBe("pending");
        expect(state?.fetchStatus).toBe("idle");
      }
    },
  );

  it("does not retry once every task is gone", async () => {
    const { unmount } = renderStrip(ids, rpcError);
    await elapse(0);
    expect(asked()).toEqual([ids]);

    unmount();
    await elapse(10 * 60_000);

    expect(asked()).toEqual([ids]);
  });
});

describe("a pin write over a task the host has since failed to decide", () => {
  /** The pin control retained its reading, and the list holds the raw answer. */
  async function renderRetained() {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    const queryClient = newQueryClient();
    const view = renderHook(
      () => ({
        pins: useEpicTaskPinnedStates(["epic-a"]),
        list: useHostTaskListRead(HOST_ID, ["epic-a"], USER_ID),
        setPinned: useEpicSetPinned(),
      }),
      { wrapper: makeWrapper(queryClient) },
    );
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    });
    world["epic-a"] = "unknown";
    askAgain(queryClient, "epic-a");
    await waitFor(() => {
      expect(view.result.current.list?.tasks["epic-a"]).toEqual({
        status: "unknown",
        reason: "transport",
      });
    });
    expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    return {
      ...view,
      writePin(pinned: boolean) {
        act(() => {
          view.result.current.setPinned.mutate({
            epicId: "epic-a",
            pinned,
            hostId: null,
            isLocalHome: false,
          });
        });
      },
      expectListStillRaw() {
        expect(view.result.current.list?.tasks["epic-a"]).toEqual({
          status: "unknown",
          reason: "transport",
        });
      },
    };
  }

  it("shows the written bit while the write is held and once it commits, and the bit an undo writes back", async () => {
    const view = await renderRetained();
    const askedBefore = asked();
    pinWrite.hold = true;

    view.writePin(false);
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(false);
    });
    expect(view.result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
    view.expectListStillRaw();

    act(() => {
      pinWrite.settle?.commit();
    });
    await waitFor(() => {
      expect(view.result.current.setPinned.isSuccess).toBe(true);
    });
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    view.expectListStillRaw();

    // Undo is the inverse write.
    pinWrite.hold = false;
    view.writePin(true);
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    });
    await waitFor(() => {
      expect(view.result.current.setPinned.isSuccess).toBe(true);
    });
    expect(view.result.current.pins.get("epic-a")?.pinnedKnown).toBe(true);
    view.expectListStillRaw();
    expect(asked()).toEqual(askedBefore);
  });

  it("returns the menu to the retained reading when the write is refused", async () => {
    const view = await renderRetained();
    pinWrite.hold = true;

    view.writePin(false);
    await waitFor(() => {
      expect(view.result.current.pins.get("epic-a")?.pinned).toBe(false);
    });

    act(() => {
      pinWrite.settle?.refuse();
    });
    await waitFor(() => {
      expect(view.result.current.setPinned.isError).toBe(true);
    });
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    view.expectListStillRaw();
  });
});

describe("a task the account has lost after the pin controls and the list read it", () => {
  const IDS = ["epic-a", "epic-b", "epic-c"];
  const DENIED = { status: "unknown", reason: "denied" } as const;
  const GONE = { status: "confirmed-absent" } as const;
  const WITHDRAWN = {
    pinned: false,
    home: undefined,
    hostId: null,
    pinnedKnown: false,
  };

  async function renderRead() {
    signIn(USER_ID);
    for (const id of IDS) {
      world[id] = { pinned: true };
      homed.add(id);
    }
    const view = renderShared(IDS, newQueryClient());
    await waitFor(() => {
      for (const id of IDS) {
        expect(view.result.current.pins.get(id)).toMatchObject({
          pinned: true,
          home: "local",
          pinnedKnown: true,
        });
      }
      expect(view.result.current.list?.tasks["epic-c"]?.status).toBe("found");
    });
    return view;
  }

  it.each([
    ["a denial", "denied", DENIED, false],
    ["a deletion", "gone", GONE, false],
    ["a denial after a transient unknown", "denied", DENIED, true],
    ["a deletion after a transient unknown", "gone", GONE, true],
  ] as const)(
    "withdraws the pin and the row at once on %s, keeping the other tasks' home markers",
    async (_label, loss, answer, afterTransientUnknown) => {
      const view = await renderRead();
      if (afterTransientUnknown) {
        world["epic-a"] = "unknown";
        askAgain(view.queryClient, "epic-a");
        await waitFor(() => {
          expect(view.result.current.list?.tasks["epic-a"]).toEqual({
            status: "unknown",
            reason: "transport",
          });
        });
        // The retained reading is what the loss has to withdraw.
        expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
      }
      const askedBefore = asked();

      act(() => {
        recordTaskLoss({ hostId: HOST_ID, userId: USER_ID }, ["epic-a"], loss);
      });

      await waitFor(() => {
        expect(view.result.current.list?.tasks["epic-a"]).toEqual(answer);
      });
      expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      for (const id of ["epic-b", "epic-c"]) {
        expect(view.result.current.pins.get(id)).toMatchObject({
          pinned: true,
          home: "local",
          pinnedKnown: true,
        });
        expect(view.result.current.list?.tasks[id]?.status).toBe("found");
      }
      expect(view.result.current.list?.localHomedTaskIds).toEqual(
        expect.arrayContaining(["epic-b", "epic-c"]),
      );
      expect(asked()).toEqual(askedBefore);
    },
  );

  it("withdraws a task only for the account and host that lost it", async () => {
    const view = await renderRead();

    act(() => {
      recordTaskLoss({ hostId: HOST_ID, userId: "user-2" }, ["epic-a"], "gone");
      recordTaskLoss(
        { hostId: "host-2", userId: USER_ID },
        ["epic-a"],
        "denied",
      );
      // A loss learned on every host reaches this one.
      recordTaskLoss({ hostId: null, userId: USER_ID }, ["epic-b"], "gone");
    });

    await waitFor(() => {
      expect(view.result.current.list?.tasks["epic-b"]).toEqual(GONE);
    });
    expect(view.result.current.pins.get("epic-b")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-a"]?.status).toBe("found");
    expect(view.result.current.pins.get("epic-a")).toMatchObject({
      pinned: true,
      home: "local",
      pinnedKnown: true,
    });
  });
});

describe("a menu retry after a chip withdrew a task the host has since granted again", () => {
  useControlledTime();
  const scope = { hostId: HOST_ID, userId: USER_ID };
  const WITHDRAWN = {
    pinned: false,
    home: undefined,
    hostId: null,
    pinnedKnown: false,
  };

  async function renderRead() {
    signIn(USER_ID);
    world["epic-a"] = { pinned: true };
    world["epic-b"] = { pinned: true };
    const view = renderShared(["epic-a", "epic-b"], newQueryClient());
    await elapse(0);
    expect(view.result.current.pins.get("epic-a")?.pinned).toBe(true);
    expect(asked()).toEqual([["epic-a", "epic-b"]]);
    return view;
  }

  /** Holds every later request until the case releases it. */
  function holdRequests(): Array<() => void> {
    const held: Array<() => void> = [];
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      (_method, params) => {
        const { taskIds } = params as GetTaskContextsParams;
        transport.dispatched.push({ taskIds });
        return new Promise<GetTaskContextsResponse>((resolve) => {
          held.push(() => void answerAbout(taskIds).then(resolve));
        });
      },
    );
    return held;
  }

  it.each([
    ["a denial", "denied"],
    ["a recheck", "recheck"],
  ] as const)(
    "reads the new answer after %s, shows it, and asks nothing on later menus",
    async (_label, loss) => {
      const view = await renderRead();
      act(() => {
        recordTaskLoss(scope, ["epic-a"], loss);
      });
      await elapse(0);
      if (loss === "denied") {
        expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
      }

      // The host now says the account may read it, with a bit the first read
      // did not have.
      world["epic-a"] = { pinned: false };
      act(() => {
        view.result.current.retry("epic-a");
      });
      await elapse(0);

      expect(asked()).toEqual([["epic-a", "epic-b"], ["epic-a"]]);
      expect(view.result.current.pins.get("epic-a")).toMatchObject({
        pinned: false,
        pinnedKnown: true,
      });
      expect(view.result.current.list?.tasks["epic-a"]).toMatchObject({
        status: "found",
        task: { pinned: false },
      });
      expect(
        view.queryClient.getQueryData(
          openTaskContextReadKey(HOST_ID, USER_ID, "epic-a"),
        ),
      ).toMatchObject({ tasks: { "epic-a": { status: "found" } } });

      // The grant is recorded, so each later menu is answered from the cache.
      act(() => {
        view.result.current.retry("epic-a");
        view.result.current.retry("epic-b");
        view.result.current.retry("epic-a");
      });
      await elapse(0);
      expect(asked()).toHaveLength(2);
    },
  );

  it("lets a loss learned while the retry is in flight win over its found answer", async () => {
    const view = await renderRead();
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    await elapse(0);
    const held = holdRequests();
    world["epic-a"] = { pinned: false };

    act(() => {
      view.result.current.retry("epic-a");
    });
    await elapse(0);
    expect(held).toHaveLength(1);
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    act(() => {
      held[0]();
    });
    await elapse(0);

    expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "unknown",
      reason: "denied",
    });
  });

  it("keeps a deleted task gone through a menu retry, a found answer and a later denial", async () => {
    const view = await renderRead();
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "gone");
    });
    await elapse(0);

    act(() => {
      view.result.current.retry("epic-a");
    });
    await elapse(0);
    act(() => {
      recordTaskLoss(scope, ["epic-a"], "denied");
    });
    await elapse(0);

    expect(view.result.current.pins.get("epic-a")).toEqual(WITHDRAWN);
    expect(view.result.current.list?.tasks["epic-a"]).toEqual({
      status: "confirmed-absent",
    });
    expect(view.result.current.pins.get("epic-b")?.pinned).toBe(true);
  });
});

describe("a task list remounted or widened after an optimistic pin write", () => {
  useControlledTime();
  const SECOND = 1_000;

  /** The pin controls and the writer stay mounted; the list comes and goes. */
  function renderStripAndList() {
    signIn(USER_ID);
    world["epic-a"] = { pinned: false };
    world["epic-b"] = { pinned: false };
    const queryClient = newQueryClient();
    const wrapper = makeWrapper(queryClient);
    const strip = renderHook(
      () => ({
        pins: useEpicTaskPinnedStates(["epic-a"]),
        setPinned: useEpicSetPinned(),
      }),
      { wrapper },
    );
    const renderList = (initialIds: ReadonlyArray<string>) =>
      renderHook(
        (ids: ReadonlyArray<string>) =>
          useHostTaskListRead(HOST_ID, ids, USER_ID),
        { wrapper, initialProps: initialIds },
      );
    async function pinJustBeforeExpiry(): Promise<void> {
      await elapse(TASK_CONTEXT_TITLE_STALE_TIME_MS - SECOND);
      world["epic-a"] = { pinned: true };
      act(() => {
        strip.result.current.setPinned.mutate({
          epicId: "epic-a",
          pinned: true,
          hostId: null,
          isLocalHome: false,
        });
      });
      await elapse(0);
      expect(strip.result.current.setPinned.isSuccess).toBe(true);
      expect(strip.result.current.pins.get("epic-a")?.pinned).toBe(true);
    }

    return { pinJustBeforeExpiry, renderList };
  }

  it("refreshes a remounted list when the last real read is five minutes old, not the write", async () => {
    const { pinJustBeforeExpiry, renderList } = renderStripAndList();
    const first = renderList(["epic-a"]);
    await elapse(0);
    expect(asked()).toEqual([["epic-a"]]);
    first.unmount();

    await pinJustBeforeExpiry();
    expect(asked()).toEqual([["epic-a"]]);

    // One millisecond short of the window: still fresh.
    await elapse(SECOND - 1);
    const early = renderList(["epic-a"]);
    await elapse(0);
    expect(asked()).toEqual([["epic-a"]]);
    early.unmount();

    await elapse(1);
    const remounted = renderList(["epic-a"]);
    await elapse(0);

    expect(asked()).toEqual([["epic-a"], ["epic-a"]]);
    expect(remounted.result.current?.tasks["epic-a"]).toMatchObject({
      status: "found",
      task: { pinned: true },
    });
  });

  it("asks the stale task with the added one when the list widens", async () => {
    const { pinJustBeforeExpiry, renderList } = renderStripAndList();
    const list = renderList(["epic-a"]);
    await elapse(0);
    expect(asked()).toEqual([["epic-a"]]);

    await pinJustBeforeExpiry();
    await elapse(SECOND);
    list.rerender(["epic-a", "epic-b"]);
    await elapse(0);

    expect(asked()).toEqual([["epic-a"], ["epic-a", "epic-b"]]);
  });
});
