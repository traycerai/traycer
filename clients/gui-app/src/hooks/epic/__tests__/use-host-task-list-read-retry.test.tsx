import { createElement, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { updateEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import {
  directHistoryGrant,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { isTaskListReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_ID = "host-a";
const USER_ID = "user-test";
const TASK_ID = "task-1";
const TASK_IDS = [TASK_ID, "task-2"];
const LOCAL_TITLE = "Fresh local title";
const SECOND = 1_000;

const requestWithSignal = vi.fn();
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

function renderRead(taskIds: readonly string[]) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const rendered = renderHook(
    ({ ids }: { readonly ids: readonly string[] }) =>
      useHostTaskListRead(HOST_ID, ids, USER_ID),
    { initialProps: { ids: taskIds }, wrapper },
  );
  return { ...rendered, queryClient };
}

function foundTitle(
  response: GetTaskContextsResponse | undefined,
  taskId: string,
): string | null {
  const result = response?.tasks[taskId];
  return result?.status === "found"
    ? (result.task.epic?.light?.title ?? null)
    : null;
}

/** Lets what is due by now run, and what that starts. */
async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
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
  vi.useRealTimers();
});

describe("useHostTaskListRead", () => {
  it("keeps a write-through title visible and stops asking when host answers repeat", async () => {
    requestWithSignal.mockImplementation(
      () =>
        new Promise<GetTaskContextsResponse>((resolve) => {
          setTimeout(
            () =>
              resolve(
                taskContextsAt14(
                  [TASK_ID],
                  [
                    {
                      kind: "cloud-found",
                      taskId: TASK_ID,
                      title: "Host's old title",
                      grant: directHistoryGrant("owner", USER_ID),
                      recentAt: undefined,
                      pinned: false,
                    },
                  ],
                ),
              ),
            10,
          );
        }),
    );

    const rendered = renderRead([TASK_ID]);
    const unsubscribe = rendered.queryClient
      .getQueryCache()
      .subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return;
        const key: unknown = event.query.queryKey;
        if (!Array.isArray(key) || !isTaskListReadKey(key)) return;
        updateEpicTitleInCloudTaskCaches(
          rendered.queryClient,
          { hostId: null, userId: USER_ID },
          TASK_ID,
          LOCAL_TITLE,
        );
      });
    try {
      await elapse(0);
      expect(requestWithSignal).toHaveBeenCalledTimes(1);

      for (let delivery = 0; delivery < 3; delivery += 1) {
        await elapse(10);
        await elapse(1);
      }
      expect(foundTitle(rendered.result.current, TASK_ID)).toBe(LOCAL_TITLE);
      expect(requestWithSignal).toHaveBeenCalledTimes(1);

      const nextIds = ["task-2"];
      rendered.rerender({ ids: nextIds });
      await elapse(0);
      expect(requestWithSignal).toHaveBeenCalledTimes(2);
      expect(requestWithSignal.mock.calls[1]?.[1]).toEqual({
        taskIds: nextIds,
      });
    } finally {
      rendered.unmount();
      unsubscribe();
    }
  });

  it("asks once for the open tasks and not again when the read is answered", async () => {
    requestWithSignal.mockResolvedValue(answer("first"));
    const { result } = renderRead(TASK_IDS);
    await elapse(0);

    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual(answer("first"));

    await elapse(10 * 60 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);
  });

  it("asks again after the first back-off step, not before", async () => {
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockResolvedValue(answer("second"));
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
    requestWithSignal.mockResolvedValue(answer("after the reconnect"));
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
    expect(result.current).toEqual(answer("after the reconnect"));
  });

  it("shows the answer of a later ask that succeeds", async () => {
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockResolvedValue(answer("third"));
    const { result } = renderRead(TASK_IDS);
    await elapse(0);
    expect(result.current).toBeUndefined();

    await elapse(5 * SECOND);
    expect(result.current).toBeUndefined();
    await elapse(15 * SECOND);
    // React Query hands a result to its observers on a timer of its own.
    await elapse(0);

    expect(requestWithSignal).toHaveBeenCalledTimes(3);
    expect(result.current).toEqual(answer("third"));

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
