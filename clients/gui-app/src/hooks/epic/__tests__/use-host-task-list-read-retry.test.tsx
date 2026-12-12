import { createElement, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useHostTaskListRead } from "@/hooks/epic/use-host-task-list-read";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_ID = "host-a";
const USER_ID = "user-test";
const TASK_IDS = ["task-1", "task-2"];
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

function renderRead() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return renderHook(
    (taskIds: readonly string[]) =>
      useHostTaskListRead(HOST_ID, taskIds, USER_ID),
    {
      wrapper,
      initialProps: TASK_IDS,
    },
  );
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

describe("useHostTaskListRead after a failed read", () => {
  it("asks once for the open tasks and not again when the read is answered", async () => {
    requestWithSignal.mockResolvedValue(answer("task-1"));
    const { result } = renderRead();
    await elapse(0);

    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual(answer("task-1"));

    await elapse(10 * 60 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);
  });

  it("asks again after the first back-off step, not before", async () => {
    requestWithSignal.mockRejectedValueOnce(failure());
    requestWithSignal.mockResolvedValue(answer("task-1"));
    renderRead();
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    await elapse(5 * SECOND - 1);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    await elapse(1);
    expect(requestWithSignal).toHaveBeenCalledTimes(2);
  });

  it("keeps asking at 5 s, 15 s and 45 s, then once a minute, while it keeps failing", async () => {
    requestWithSignal.mockImplementation(() => Promise.reject(failure()));
    renderRead();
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
    const { result } = renderRead();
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
    const { result } = renderRead();
    await elapse(0);
    expect(result.current).toBeUndefined();

    await elapse(5 * SECOND);
    expect(result.current).toBeUndefined();
    await elapse(15 * SECOND);
    // React Query hands a result to its observers on a timer of its own.
    await elapse(0);

    expect(requestWithSignal).toHaveBeenCalledTimes(3);
    expect(result.current).toEqual(answer("task-1"));

    // Answered, so the back-off is over.
    await elapse(10 * 60 * SECOND);
    expect(requestWithSignal).toHaveBeenCalledTimes(3);
  });

  it("holds no timer once the window shows no open task on the host", async () => {
    requestWithSignal.mockImplementation(() => Promise.reject(failure()));
    const { unmount } = renderRead();
    await elapse(0);
    expect(requestWithSignal).toHaveBeenCalledTimes(1);

    unmount();
    await elapse(10 * 60 * SECOND);

    expect(requestWithSignal).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("asks only about the task added to a settled task list", async () => {
  requestWithSignal.mockImplementation(
    async (_method, params: { taskIds: string[] }) => ({
      tasks: Object.fromEntries(
        params.taskIds.map((id) => [id, { status: "confirmed-absent" }]),
      ),
    }),
  );
  const { result, rerender } = renderRead();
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
