import { createElement, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  defaultScheduler,
} from "@tanstack/react-query";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type GetTaskContextsResponse,
  type ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { TASK_CONTEXT_TITLE_STALE_TIME_MS } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setEpicPinnedInTaskContextsCaches,
  updateEpicTitleInTaskContextsCaches,
} from "@/lib/cloud-epic-tasks-query/cache";

const HOST_ID = "host-a";
const USER_ID = "user-test";
const TASK_IDS = ["task-1", "task-2"];
const SECOND = 1_000;

const requestWithSignal =
  vi.fn<
    (
      _method: string,
      params: { taskIds: string[] },
    ) => Promise<GetTaskContextsResponse>
  >();
const hostClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: () => USER_ID,
  requestWithSignal,
};

/** The host's connection, as the hook reads it: moved by the test. */
const connection = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    canExecute: true,
    listeners,
    set(canExecute: boolean) {
      connection.canExecute = canExecute;
      for (const listener of listeners) listener();
    },
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClient,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: HOST_ID,
    requestContextUserId: USER_ID,
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: useSyncExternalStore(
      (listener) => {
        connection.listeners.add(listener);
        return () => connection.listeners.delete(listener);
      },
      () => connection.canExecute,
    ),
  }),
}));

/** An answer the test can tell from another: it names `marker` as a task. */
function answer(marker: string): GetTaskContextsResponse {
  return {
    tasks: { [marker]: { status: "confirmed-absent" } },
  };
}

function failure(): Error {
  return new Error("The host did not answer.");
}

function renderRead(initialTaskIds: readonly string[]) {
  return renderReadUsing(
    initialTaskIds,
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    }),
  );
}

function renderReadUsing(
  initialTaskIds: readonly string[],
  queryClient: QueryClient,
) {
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return {
    ...renderHook(
      (taskIds: readonly string[]) =>
        useHostTaskListRead(HOST_ID, taskIds, USER_ID),
      {
        wrapper,
        initialProps: initialTaskIds,
      },
    ),
    queryClient,
  };
}

/** Rejects any request that names a task in `failing`, and answers the rest. */
function serveExceptFailing(failing: Set<string>): void {
  requestWithSignal.mockImplementation((_method, params) => {
    if (params.taskIds.some((id) => failing.has(id)))
      return Promise.reject(failure());
    return Promise.resolve({
      tasks: Object.fromEntries(
        params.taskIds.map((id) => [
          id,
          { status: "confirmed-absent" } as const,
        ]),
      ),
    });
  });
}

/** The ids each request named, in the order they were sent. */
function askedIds(): string[][] {
  return requestWithSignal.mock.calls.map(([, params]) =>
    [...params.taskIds].sort(),
  );
}

/** Lets what is due by now run, and what that starts. */
async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function foundAnswer(
  taskId: string,
  title: string,
  homeLocal: boolean,
  kind: "task" | "factory",
): GetTaskContextsResponse {
  const task: ListTaskLight = {
    epic: {
      light: {
        id: taskId,
        title,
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
    pinned: false,
  };
  return {
    tasks: { [taskId]: { status: "found", task } },
    localHomedTaskIds: homeLocal ? [taskId] : [],
    taskKindByTaskId: { [taskId]: { kind } },
  };
}

function shownRow(result: GetTaskContextsResponse | undefined, taskId: string) {
  const resolution = result?.tasks[taskId];
  return resolution?.status === "found"
    ? {
        title: resolution.task.epic?.light?.title,
        pinned: resolution.task.pinned,
        homeLocal: result?.localHomedTaskIds?.includes(taskId) === true,
        kind: result?.taskKindByTaskId?.[taskId]?.kind,
      }
    : null;
}

function foundListAnswer(
  taskIds: readonly string[],
  title: string,
): GetTaskContextsResponse {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  const taskKindByTaskId: NonNullable<
    GetTaskContextsResponse["taskKindByTaskId"]
  > = {};
  for (const taskId of taskIds) {
    const row = foundAnswer(taskId, title, false, "factory");
    Object.assign(tasks, row.tasks);
    Object.assign(taskKindByTaskId, row.taskKindByTaskId);
  }
  return { tasks, localHomedTaskIds: [], taskKindByTaskId };
}

beforeEach(() => {
  vi.useFakeTimers();
  // Deliver observer notifications in the current act without advancing
  // the clock to a future retry or cache-collection timer.
  notifyManager.setScheduler(queueMicrotask);
  requestWithSignal.mockReset();
  connection.canExecute = true;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  notifyManager.setScheduler(defaultScheduler);
  vi.useRealTimers();
});

describe("useHostTaskListRead after a title patch", () => {
  it("keeps the home and kind refresh owed when the last observer unmounts", async () => {
    const interrupted: Array<(value: GetTaskContextsResponse) => void> = [];
    const holdRefresh = () =>
      new Promise<GetTaskContextsResponse>((resolve) => {
        interrupted.push(resolve);
      });
    requestWithSignal
      .mockResolvedValueOnce(
        foundAnswer("task-1", "Old title", false, "factory"),
      )
      .mockImplementationOnce(holdRefresh)
      .mockImplementationOnce(holdRefresh)
      .mockResolvedValue(foundAnswer("task-1", "Fresh title", true, "task"));

    const first = renderRead(["task-1"]);
    await elapse(0);
    expect(shownRow(first.result.current, "task-1")).toEqual({
      title: "Old title",
      pinned: false,
      homeLocal: false,
      kind: "factory",
    });

    const key = openTaskContextReadKey(HOST_ID, USER_ID, "task-1");
    act(() => {
      void first.queryClient.invalidateQueries({ queryKey: key, exact: true });
    });
    await elapse(0);
    expect(askedIds()).toEqual([["task-1"], ["task-1"]]);
    expect(first.result.current).toEqual(
      foundAnswer("task-1", "Old title", false, "factory"),
    );

    act(() => {
      updateEpicTitleInTaskContextsCaches(
        first.queryClient,
        { hostId: HOST_ID, userId: USER_ID },
        "task-1",
        "Renamed title",
      );
    });
    await elapse(0);
    expect(askedIds()).toEqual([["task-1"], ["task-1"], ["task-1"]]);
    expect(shownRow(first.result.current, "task-1")).toMatchObject({
      title: "Renamed title",
      homeLocal: false,
      kind: "factory",
    });
    expect(first.queryClient.getQueryState(key)?.isInvalidated).toBe(true);

    first.unmount();
    await elapse(0);
    expect(first.queryClient.getQueryState(key)?.fetchStatus).toBe("idle");
    expect(first.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(
      first.queryClient.getQueryData<GetTaskContextsResponse>(key)?.tasks[
        "task-1"
      ],
    ).toMatchObject({
      status: "found",
      task: { epic: { light: { title: "Renamed title" } } },
    });

    const second = renderReadUsing(["task-1"], first.queryClient);
    await elapse(0);
    expect(askedIds()).toEqual([
      ["task-1"],
      ["task-1"],
      ["task-1"],
      ["task-1"],
    ]);
    expect(shownRow(second.result.current, "task-1")).toEqual({
      title: "Fresh title",
      pinned: false,
      homeLocal: true,
      kind: "task",
    });

    // Neither interrupted reply can publish over the remount's answer.
    act(() => {
      interrupted[0]?.(
        foundAnswer("task-1", "Late title from refresh 2", false, "factory"),
      );
      interrupted[1]?.(
        foundAnswer("task-1", "Late title from refresh 3", false, "factory"),
      );
    });
    await elapse(0);
    expect(shownRow(second.result.current, "task-1")).toEqual({
      title: "Fresh title",
      pinned: false,
      homeLocal: true,
      kind: "task",
    });
    expect(
      first.queryClient.getQueryData<GetTaskContextsResponse>(key)?.tasks[
        "task-1"
      ],
    ).toMatchObject({
      status: "found",
      task: { epic: { light: { title: "Fresh title" } } },
    });
  });

  it.each(["invalidateQueries", "refetchQueries"] as const)(
    "keeps a failed background read's five-second retry scoped through title and pin patches after %s",
    async (refreshMethod) => {
      requestWithSignal.mockImplementation((_method, params) => {
        const call = requestWithSignal.mock.calls.length;
        if (call === 1)
          return Promise.resolve(foundListAnswer(params.taskIds, "Original"));
        if (call === 2) return Promise.reject(failure());
        return Promise.resolve(
          foundListAnswer(params.taskIds, "Fresh after retry"),
        );
      });

      const { result, queryClient } = renderRead(TASK_IDS);
      await elapse(0);
      expect(askedIds()).toEqual([TASK_IDS]);
      expect(shownRow(result.current, "task-1")?.title).toBe("Original");
      expect(shownRow(result.current, "task-2")?.title).toBe("Original");

      const key = openTaskContextReadKey(HOST_ID, USER_ID, "task-1");
      act(() => {
        if (refreshMethod === "invalidateQueries") {
          void queryClient.invalidateQueries({ queryKey: key, exact: true });
        } else {
          void queryClient.refetchQueries({ queryKey: key, exact: true });
        }
      });
      await elapse(0);
      expect(askedIds()).toEqual([TASK_IDS, ["task-1"]]);
      expect(queryClient.getQueryState(key)?.status).toBe("error");
      expect(shownRow(result.current, "task-1")?.title).toBe("Original");

      await elapse(SECOND);
      act(() => {
        updateEpicTitleInTaskContextsCaches(
          queryClient,
          { hostId: HOST_ID, userId: USER_ID },
          "task-1",
          "Renamed during backoff",
        );
        setEpicPinnedInTaskContextsCaches(
          queryClient,
          { hostId: HOST_ID, userId: USER_ID },
          "task-1",
          true,
        );
      });
      await elapse(0);
      expect(shownRow(result.current, "task-1")).toMatchObject({
        title: "Renamed during backoff",
        pinned: true,
      });
      expect(shownRow(result.current, "task-2")).toMatchObject({
        title: "Original",
        pinned: false,
      });

      await elapse(4 * SECOND - 1);
      expect(askedIds()).toEqual([TASK_IDS, ["task-1"]]);
      await elapse(1);
      expect(askedIds()).toEqual([TASK_IDS, ["task-1"], ["task-1"]]);
      expect(shownRow(result.current, "task-1")?.title).toBe(
        "Fresh after retry",
      );
      expect(shownRow(result.current, "task-2")?.title).toBe("Original");
    },
  );
});

describe("useHostTaskListRead after a failed read", () => {
  it("asks once for the open tasks and not again when the read is answered", async () => {
    requestWithSignal.mockResolvedValue(answer("task-1"));
    const { result } = renderRead(TASK_IDS);
    await elapse(0);

    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual(answer("task-1"));

    await elapse(10 * 60 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);
  });

  it("asks again after the first back-off step, not before", async () => {
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockResolvedValue(answer("task-1"));
    renderRead(TASK_IDS);
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    await elapse(5 * SECOND - 1);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    await elapse(1);
    expect(requestWithSignal).toHaveBeenCalledTimes(2);
  });

  it("keeps asking at 5 s, 15 s and 45 s, then once a minute, while it keeps failing", async () => {
    requestWithSignal.mockImplementation(() => Promise.reject(failure()));
    renderRead(TASK_IDS);
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    // The second ask comes 5 s after the first failed.
    await elapse(5 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(2);

    // The third, 15 s after the second failed.
    await elapse(15 * SECOND - 1);
    expect(requestWithSignal).toHaveBeenCalledTimes(2);
    await elapse(1);
    expect(requestWithSignal).toHaveBeenCalledTimes(3);

    // The fourth, 45 s after the third failed.
    await elapse(45 * SECOND - 1);
    expect(requestWithSignal).toHaveBeenCalledTimes(3);
    await elapse(1);
    expect(requestWithSignal).toHaveBeenCalledTimes(4);

    // Then no more often than once a minute.
    await elapse(60 * SECOND - 1);
    expect(requestWithSignal).toHaveBeenCalledTimes(4);
    await elapse(1);
    expect(requestWithSignal).toHaveBeenCalledTimes(5);
    await elapse(60 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(6);
  });

  it("asks again at once when the host's connection comes back (guard: already so through `enabled`)", async () => {
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockResolvedValue(answer("task-1"));
    const { result } = renderRead(TASK_IDS);
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    await elapse(SECOND);
    act(() => {
      connection.set(false);
    });
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    act(() => {
      connection.set(true);
    });
    await elapse(0);

    expect(requestWithSignal).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual(answer("task-1"));
  });

  it("shows the answer of a later ask that succeeds", async () => {
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockResolvedValue(answer("task-1"));
    const { result } = renderRead(TASK_IDS);
    await elapse(0);
    expect(result.current).toBeUndefined();

    await elapse(5 * SECOND);
    expect(result.current).toBeUndefined();
    const due = Date.now() + 15 * SECOND;
    await elapse(15 * SECOND);
    expect(Date.now()).toBe(due);

    expect(requestWithSignal).toHaveBeenCalledTimes(3);
    expect(result.current).toEqual(answer("task-1"));

    // Answered, so the back-off is over.
    await elapse(10 * 60 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(3);
  });

  it("holds no timer once the window shows no open task on the host", async () => {
    requestWithSignal.mockImplementation(() => Promise.reject(failure()));
    const { unmount } = renderRead(TASK_IDS);
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    unmount();
    await elapse(10 * 60 * SECOND);

    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("asks only about the task added to a settled task list", async () => {
  serveExceptFailing(new Set());
  const { result, rerender } = renderRead(TASK_IDS);
  await elapse(0);
  expect(Object.keys(result.current?.tasks ?? {})).toEqual(TASK_IDS);

  rerender([...TASK_IDS, "new-task"]);
  await elapse(0);
  expect(
    requestWithSignal.mock.calls.map(([, params]) => params.taskIds),
  ).toEqual([TASK_IDS, ["new-task"]]);
  expect(Object.keys(result.current?.tasks ?? {})).toEqual([
    ...TASK_IDS,
    "new-task",
  ]);
});

describe("useHostTaskListRead retries only what failed", () => {
  const wideIds = Array.from(
    { length: GET_TASK_CONTEXTS_MAX_IDS + 10 },
    (_value, index) => `task-${String(index).padStart(3, "0")}`,
  );
  const failedBatch = wideIds.slice(0, GET_TASK_CONTEXTS_MAX_IDS);
  const healthyBatch = wideIds.slice(GET_TASK_CONTEXTS_MAX_IDS);

  it("asks again only for the failed batch of a list wider than one request, and stops once it is answered", async () => {
    const failing = new Set(failedBatch);
    serveExceptFailing(failing);
    const { result } = renderRead(wideIds);
    await elapse(0);
    expect(askedIds()).toHaveLength(2);
    expect(askedIds()).toEqual(
      expect.arrayContaining([failedBatch, healthyBatch]),
    );
    // The healthy batch answered, whatever the failed one did.
    expect(Object.keys(result.current?.tasks ?? {}).sort()).toEqual(
      healthyBatch,
    );

    // 5 s after the failure: only the failed batch goes out again.
    await elapse(5 * SECOND);
    expect(askedIds()).toHaveLength(3);
    expect(askedIds()[2]).toEqual(failedBatch);

    // It succeeds the next time, 15 s on.
    failing.clear();
    const due = Date.now() + 15 * SECOND;
    await elapse(15 * SECOND);
    expect(Date.now()).toBe(due);
    expect(askedIds()).toHaveLength(4);
    expect(askedIds()[3]).toEqual(failedBatch);
    expect(Object.keys(result.current?.tasks ?? {}).sort()).toEqual(wideIds);

    // The back-off is over, and the healthy batch was never asked again.
    await elapse(10 * 60 * SECOND);
    expect(askedIds()).toHaveLength(4);
    expect(
      askedIds().filter((ids) => ids.includes(healthyBatch[0])),
    ).toHaveLength(1);
  });

  it("retries a failed 50-task batch at its first deadline despite staggered error publications", async () => {
    notifyManager.setScheduler(defaultScheduler);
    const failing = new Set(failedBatch);
    serveExceptFailing(failing);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const taskIdByKey = new Map<string, string>();
    for (const taskId of failedBatch) {
      taskIdByKey.set(
        JSON.stringify(openTaskContextReadKey(HOST_ID, USER_ID, taskId)),
        taskId,
      );
    }
    const errorTimes = new Map<string, number>();
    const { promise: allErrorsPublished, resolve: resolveAllErrors } =
      Promise.withResolvers<void>();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "error") return;
      const taskId = taskIdByKey.get(JSON.stringify(event.query.queryKey));
      if (taskId === undefined || errorTimes.has(taskId)) return;
      errorTimes.set(taskId, event.query.state.errorUpdatedAt);
      if (errorTimes.size === 1) {
        vi.setSystemTime(event.query.state.errorUpdatedAt + 5);
      }
      if (errorTimes.size === failedBatch.length) resolveAllErrors();
    });

    const { result } = renderReadUsing(failedBatch, queryClient);
    await elapse(0);
    expect(askedIds()).toEqual([failedBatch]);
    await allErrorsPublished;
    await elapse(0);

    expect([...errorTimes.keys()].sort()).toEqual(failedBatch);
    const publishedAt = [...errorTimes.values()];
    const earliestErrorAt = Math.min(...publishedAt);
    const latestErrorAt = Math.max(...publishedAt);
    expect(latestErrorAt - earliestErrorAt).toBe(5);
    unsubscribe();

    failing.clear();
    const firstBatchRetryDeadline = earliestErrorAt + 5 * SECOND;
    const untilDeadline = firstBatchRetryDeadline - Date.now();
    expect(untilDeadline).toBeGreaterThan(0);
    await elapse(untilDeadline - 1);
    expect(askedIds()).toEqual([failedBatch]);
    await elapse(1);
    expect(askedIds()).toEqual([failedBatch, failedBatch]);

    await elapse(5 * SECOND);
    expect(askedIds()).toEqual([failedBatch, failedBatch]);
    expect(Object.keys(result.current?.tasks ?? {}).sort()).toEqual(
      failedBatch,
    );
    await elapse(10 * 60 * SECOND);
    expect(askedIds()).toEqual([failedBatch, failedBatch]);
  });

  it("asks again for each failed task on its own deadline, not all at the earliest", async () => {
    const failing = new Set(["task-1", "task-2", "task-3"]);
    serveExceptFailing(failing);
    const { rerender } = renderRead(["task-1", "task-2"]);
    await elapse(0);
    expect(askedIds()).toEqual([["task-1", "task-2"]]);

    // task-3 joins 3 s later and fails too: its first retry is due 5 s after
    // that, at 8 s, later than the other two's at 5 s.
    await elapse(3 * SECOND);
    rerender(["task-1", "task-2", "task-3"]);
    await elapse(0);
    expect(askedIds()).toEqual([["task-1", "task-2"], ["task-3"]]);

    await elapse(2 * SECOND - 1);
    expect(askedIds()).toHaveLength(2);
    await elapse(1);
    expect(askedIds()).toHaveLength(3);
    expect(askedIds()[2]).toEqual(["task-1", "task-2"]);

    await elapse(3 * SECOND - 1);
    expect(askedIds()).toHaveLength(3);
    await elapse(1);
    expect(askedIds()).toHaveLength(4);
    expect(askedIds()[3]).toEqual(["task-3"]);
  });

  it("starts the back-off over when a read that had succeeded fails again", async () => {
    const failing = new Set(TASK_IDS);
    serveExceptFailing(failing);
    const { queryClient } = renderRead(TASK_IDS);
    await elapse(0);
    await elapse(5 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(2);

    // Two failures in, the third ask succeeds.
    failing.clear();
    await elapse(15 * SECOND);
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(3);

    // Something asks again (a rename, a pin) and the host fails once more.
    failing.add("task-1");
    failing.add("task-2");
    act(() => {
      for (const id of TASK_IDS) {
        void queryClient.invalidateQueries({
          queryKey: openTaskContextReadKey(HOST_ID, USER_ID, id),
        });
      }
    });
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(4);

    // This is a first failure of a read that had succeeded: 5 s, not 45.
    await elapse(5 * SECOND - 1);
    expect(requestWithSignal).toHaveBeenCalledTimes(4);
    await elapse(1);
    expect(requestWithSignal).toHaveBeenCalledTimes(5);
  });
});

describe("useHostTaskListRead after one failed read of a full batch, on the app's query defaults", () => {
  const ids = Array.from(
    { length: GET_TASK_CONTEXTS_MAX_IDS },
    (_value, index) => `task-${String(index).padStart(2, "0")}`,
  );
  const RETRY_AFTER_MS = SECOND;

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
    requestWithSignal.mockImplementation((_method, params) => {
      if (failed) {
        return Promise.resolve({
          tasks: Object.fromEntries(
            params.taskIds.map((id) => [
              id,
              { status: "confirmed-absent" } as const,
            ]),
          ),
        });
      }
      failed = true;
      return Promise.reject(firstError());
    });
  }

  /** One app client for the whole render, so the hook reads its retry policy. */
  function renderAppRead(
    initialTaskIds: readonly string[],
    firstError: () => Error,
  ) {
    failFirstRequest(firstError);
    const queryClient = createAppQueryClient();
    const wrapper = ({
      children,
    }: {
      readonly children: ReactNode;
    }): ReactNode =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    return {
      ...renderHook(
        (taskIds: readonly string[]) =>
          useHostTaskListRead(HOST_ID, taskIds, USER_ID),
        { wrapper, initialProps: initialTaskIds },
      ),
      queryClient,
    };
  }

  it("retries once, as one request for every task it still shows", async () => {
    const { result } = renderAppRead(ids, rpcError);
    await elapse(0);
    expect(askedIds()).toEqual([ids]);
    expect(result.current).toBeUndefined();

    await elapse(RETRY_AFTER_MS - 1);
    expect(askedIds()).toHaveLength(1);
    await elapse(1);

    expect(askedIds()).toEqual([ids, ids]);
    expect(Object.keys(result.current?.tasks ?? {}).sort()).toEqual(ids);
    await elapse(10 * 60 * SECOND);
    expect(askedIds()).toHaveLength(2);
  });

  it("leaves a task that is no longer shown out of the retry", async () => {
    const { rerender } = renderAppRead(ids, rpcError);
    await elapse(0);
    expect(askedIds()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS / 2);
    rerender(ids.slice(0, 40));
    await elapse(RETRY_AFTER_MS / 2);

    expect(askedIds()).toEqual([ids, ids.slice(0, 40)]);
  });

  it("does not retry once every task is gone", async () => {
    const { unmount } = renderAppRead(ids, rpcError);
    await elapse(0);
    expect(askedIds()).toEqual([ids]);

    unmount();
    await elapse(10 * 60 * SECOND);

    expect(askedIds()).toEqual([ids]);
  });

  it("asks the whole batch again at once when the host recovers during the wait, and not again at the old deadline", async () => {
    const { result, queryClient } = renderAppRead(ids, rpcError);
    await elapse(0);
    expect(askedIds()).toEqual([ids]);

    await elapse(RETRY_AFTER_MS / 2);
    act(() => {
      createHostQueryInvalidator(queryClient).invalidateHostScope(HOST_ID, {
        refetchActive: true,
        recovery: "reconnect",
      });
    });
    await elapse(0);

    expect(askedIds()).toEqual([ids, ids]);
    expect(Object.keys(result.current?.tasks ?? {}).sort()).toEqual(ids);

    // Past the deadline the abandoned wait would have fired at.
    await elapse(RETRY_AFTER_MS);
    await elapse(10 * 60 * SECOND);
    expect(askedIds()).toHaveLength(2);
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
      const { result, queryClient } = renderAppRead(ids, makeError);
      await elapse(0);
      await elapse(10 * 60 * SECOND);

      expect(askedIds()).toEqual([ids]);
      expect(result.current).toBeUndefined();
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
});

it("asks only for the stale task and the new one when a list stays mounted past the title window", async () => {
  serveExceptFailing(new Set());
  const { result, rerender } = renderRead(["task-a"]);
  await elapse(0);
  expect(askedIds()).toEqual([["task-a"]]);

  await elapse(TASK_CONTEXT_TITLE_STALE_TIME_MS - 60 * SECOND);
  rerender(["task-a", "task-c"]);
  await elapse(0);
  expect(askedIds()).toEqual([["task-a"], ["task-c"]]);

  // task-a is now older than the window, task-c two minutes old.
  await elapse(120 * SECOND);
  rerender(["task-a", "task-c", "task-b"]);
  await elapse(0);

  expect(askedIds()).toEqual([["task-a"], ["task-c"], ["task-a", "task-b"]]);
  expect(Object.keys(result.current?.tasks ?? {}).sort()).toEqual([
    "task-a",
    "task-b",
    "task-c",
  ]);
  await elapse(10 * SECOND);
  expect(askedIds()).toHaveLength(3);
});

describe("useHostTaskListRead when the five-second retry is cancelled", () => {
  it("keeps B's staggered retry at its original eight-second deadline when A's five-second retry is cancelled", async () => {
    notifyManager.setScheduler(defaultScheduler);
    let attemptsA = 0;
    let attemptsB = 0;
    requestWithSignal.mockImplementation((_method, params) => {
      const taskId = params.taskIds[0];
      if (taskId === "task-a") {
        attemptsA += 1;
        if (attemptsA === 1) return Promise.reject(failure());
        if (attemptsA === 2)
          return Promise.reject(
            new HostRequestControlFlowError("waiter-cancelled"),
          );
        return Promise.resolve(answer("task-a"));
      }
      attemptsB += 1;
      if (attemptsB === 1) return Promise.reject(failure());
      return Promise.resolve(answer("task-b"));
    });

    const { rerender, queryClient } = renderRead(["task-a"]);
    await elapse(0);
    expect(askedIds()).toEqual([["task-a"]]);

    await elapse(3 * SECOND);
    rerender(["task-a", "task-b"]);
    await elapse(0);
    expect(askedIds()).toEqual([["task-a"], ["task-b"]]);
    const taskAKey = openTaskContextReadKey(HOST_ID, USER_ID, "task-a");
    const firstFailureA = queryClient.getQueryState(taskAKey);
    expect(firstFailureA?.status).toBe("error");
    expect(firstFailureA?.error).toBeInstanceOf(Error);
    const firstError = firstFailureA?.error;
    const firstErrorUpdatedAt = firstFailureA?.errorUpdatedAt;
    const firstErrorUpdateCount = firstFailureA?.errorUpdateCount;

    await elapse(2 * SECOND - 1);
    expect(askedIds()).toEqual([["task-a"], ["task-b"]]);
    await elapse(1);
    expect(askedIds()).toEqual([["task-a"], ["task-b"], ["task-a"]]);
    const cancelledA = queryClient.getQueryState(taskAKey);
    expect(cancelledA?.status).toBe("error");
    expect(cancelledA?.fetchStatus).toBe("idle");
    expect(cancelledA?.error).toBe(firstError);
    expect(cancelledA?.errorUpdatedAt).toBe(firstErrorUpdatedAt);
    expect(cancelledA?.errorUpdateCount).toBe(firstErrorUpdateCount);

    await elapse(3 * SECOND - 1);
    expect(askedIds()).toEqual([["task-a"], ["task-b"], ["task-a"]]);
    await elapse(1);
    expect(askedIds()).toEqual([
      ["task-a"],
      ["task-b"],
      ["task-a"],
      ["task-b"],
    ]);
    await elapse(0);
    expect(
      queryClient.getQueryData<GetTaskContextsResponse>(
        openTaskContextReadKey(HOST_ID, USER_ID, "task-b"),
      )?.tasks["task-b"],
    ).toEqual({ status: "confirmed-absent" });
    expect(
      queryClient.getQueryState(
        openTaskContextReadKey(HOST_ID, USER_ID, "task-b"),
      )?.status,
    ).toBe("success");

    await elapse(10 * 60 * SECOND);
    expect(askedIds()).toEqual([
      ["task-a"],
      ["task-b"],
      ["task-a"],
      ["task-b"],
    ]);
    expect(attemptsA).toBe(2);
    expect(attemptsB).toBe(2);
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
    "does not arm the old deadline again after %s",
    async (_name, makeCancellation) => {
      // Only the second ask is refused. A third answers, so a loop shows as
      // a count above two instead of an endless red run.
      let calls = 0;
      requestWithSignal.mockImplementation(() => {
        calls += 1;
        if (calls === 1) return Promise.reject(failure());
        if (calls === 2) return Promise.reject(makeCancellation());
        return Promise.resolve(answer("task-1"));
      });
      const { result } = renderRead(TASK_IDS);
      await elapse(0);
      expect(askedIds()).toHaveLength(1);

      await elapse(5 * SECOND - 1);
      expect(askedIds()).toHaveLength(1);
      await elapse(1);
      expect(askedIds()).toHaveLength(2);

      await elapse(10 * 60 * SECOND);
      expect(askedIds()).toHaveLength(2);
      expect(result.current).toBeUndefined();
    },
  );
});
