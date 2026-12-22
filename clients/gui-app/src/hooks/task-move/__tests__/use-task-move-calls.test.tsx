import {
  QueryClient,
  QueryClientProvider,
  type QueryState,
} from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  baseMove,
  MOVE_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import type { TaskMoveRead } from "../use-task-move-calls";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: { taskMove: harness.taskMove } }),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));

const { useTaskMoveAvailable, useTaskMoveQuery, useTaskMoveSendMutation } =
  await import("../use-task-move-calls");

function moveIn(state: TaskMove["state"]): TaskMove {
  return baseMove({ state });
}

function answered(move: TaskMove | null, startsAllowed: boolean): TaskMoveRead {
  return { kind: "move", move, startsAllowed };
}

let queryClient: QueryClient;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function getCalls(): ReadonlyArray<TaskMoveCall> {
  return harness.taskMove.mock.calls
    .map(([call]) => call)
    .filter((call) => call.op === "get");
}

function setWindowVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function waitForMoveQuery(
  status: "success" | "error",
  dataPresent: boolean,
): Promise<void> {
  const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const reached = (state: QueryState | undefined): boolean =>
      state !== undefined &&
      state.status === status &&
      state.fetchStatus === "idle" &&
      (state.data !== undefined) === dataPresent;
    const current = queryClient.getQueryState(queryKey);
    if (reached(current)) {
      resolve();
      return;
    }
    unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && reached(event.query.state)) {
        unsubscribe?.();
        resolve();
      }
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = new QueryClient();
  harness.taskMove.mockReset();
  harness.taskMove.mockResolvedValue(answered(null, true));
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setWindowVisibility("visible");
  vi.useRealTimers();
});

describe("useTaskMoveQuery polling", () => {
  it("reads every 2 seconds while polled, and stops when the view stops polling", async () => {
    const view = renderHook(
      (props: { poll: boolean }) => useTaskMoveQuery("task-1", props.poll),
      { wrapper, initialProps: { poll: true } },
    );
    await act(async () => {
      await view.result.current.refetch();
    });
    expect(getCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getCalls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getCalls()).toHaveLength(3);

    view.rerender({ poll: false });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getCalls()).toHaveLength(3);
  });

  it("stops when the view unmounts", async () => {
    const view = renderHook(() => useTaskMoveQuery("task-1", true), {
      wrapper,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    const before = getCalls().length;
    view.unmount();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getCalls()).toHaveLength(before);
  });

  it("does not read while the window is hidden", async () => {
    const view = renderHook(() => useTaskMoveQuery("task-1", true), {
      wrapper,
    });
    await act(async () => {
      await view.result.current.refetch();
    });
    expect(getCalls()).toHaveLength(1);
    setWindowVisibility("hidden");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getCalls()).toHaveLength(1);
  });

  it("polls under 'while-moving' only while the move freezes the task, even once starting moves is off", async () => {
    harness.taskMove.mockResolvedValue(answered(moveIn("preparing"), false));
    const view = renderHook(() => useTaskMoveQuery("task-1", "while-moving"), {
      wrapper,
    });
    await act(async () => {
      await view.result.current.refetch();
    });
    expect(getCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getCalls()).toHaveLength(2);

    harness.taskMove.mockResolvedValue(answered(moveIn("done"), false));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getCalls()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getCalls()).toHaveLength(3);
  });

  it("asks nothing for a task id that is null", async () => {
    renderHook(() => useTaskMoveQuery(null, true), { wrapper });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(harness.taskMove).not.toHaveBeenCalled();
  });
});

describe("useTaskMoveAvailable", () => {
  function availableWith(answer: TaskMoveRead): boolean | null | undefined {
    const view = renderHook(() => useTaskMoveAvailable("task-1"), { wrapper });
    act(() => {
      queryClient.setQueryData(
        taskMoveQueryKeys.move("user-me", "task-1"),
        answer,
      );
    });
    view.rerender();
    const result = view.result.current;
    view.unmount();
    return result;
  }

  it("is unknown until the server answers", () => {
    harness.taskMove.mockReturnValue(new Promise(() => undefined));
    const view = renderHook(() => useTaskMoveAvailable("task-1"), { wrapper });
    expect(view.result.current).toBeNull();
  });

  it("is true with no move and after a finished one, false while one runs or when starting is not allowed", () => {
    expect(availableWith(answered(null, true))).toBe(true);
    queryClient.clear();
    expect(availableWith(answered(moveIn("done"), true))).toBe(true);
    queryClient.clear();
    expect(availableWith(answered(moveIn("preparing"), true))).toBe(false);
    queryClient.clear();
    expect(availableWith(answered(null, false))).toBe(false);
    queryClient.clear();
    expect(availableWith(answered(moveIn("done"), false))).toBe(false);
  });

  it("sends nothing and answers no for a null task", () => {
    const view = renderHook(() => useTaskMoveAvailable(null), { wrapper });
    expect(view.result.current).toBe(false);
    expect(harness.taskMove).not.toHaveBeenCalled();
  });
});

describe("useTaskMoveSendMutation", () => {
  it("rejects an unusable answer and reads the move again", async () => {
    harness.taskMove.mockResolvedValue({ kind: "unavailable" });
    const read = renderHook(() => useTaskMoveQuery("task-1", false), {
      wrapper,
    });
    await act(async () => {
      await read.result.current.refetch();
    });
    const readsBefore = getCalls().length;

    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    await act(async () => {
      await expect(
        send.result.current.mutateAsync({
          op: "cancel",
          body: { taskId: "task-1", moveId: MOVE_ID },
        }),
      ).rejects.toThrow("The move could not be read");
    });
    expect(getCalls().length).toBeGreaterThan(readsBefore);
  });

  it("keeps the start's answer as the move when the read after it fails", async () => {
    harness.taskMove.mockImplementation((call) =>
      Promise.resolve(
        call.op === "start"
          ? answered(moveIn("preparing"), false)
          : { kind: "unavailable" },
      ),
    );
    const read = renderHook(() => useTaskMoveQuery("task-1", "while-moving"), {
      wrapper,
    });
    await act(async () => {
      await read.result.current.refetch();
    });
    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    const failedRefetch = waitForMoveQuery("error", true);
    await act(async () => {
      await send.result.current.mutateAsync({
        op: "start",
        body: {
          taskId: "task-1",
          moveId: MOVE_ID,
          plan: {
            to: { kind: "personal" },
            targetHostId: "host-2",
            privateChatIds: [],
            leaveChatIds: [],
            cloudCopyChatIds: [],
          },
        },
      });
    });
    await failedRefetch;
    const state = queryClient.getQueryState(
      taskMoveQueryKeys.move("user-me", "task-1"),
    );
    expect(state?.status).toBe("error");
    expect(state?.data).toMatchObject({
      move: { state: "preparing" },
    });
  });
});
