import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

function answered(move: TaskMove | null, startsAllowed: boolean) {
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

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = new QueryClient();
  harness.taskMove.mockReset();
  harness.taskMove.mockResolvedValue(answered(null, true));
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  setWindowVisibility("visible");
  vi.useRealTimers();
});

describe("useTaskMoveQuery polling", () => {
  it("reads every 2 seconds while polled, and stops when the view stops polling", async () => {
    const view = renderHook(
      (props: { poll: boolean }) => useTaskMoveQuery("task-1", props.poll),
      { wrapper, initialProps: { poll: true } },
    );
    await vi.advanceTimersByTimeAsync(0);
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
    renderHook(() => useTaskMoveQuery("task-1", true), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    setWindowVisibility("hidden");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getCalls()).toHaveLength(1);
  });

  it("polls under 'while-moving' only while the move freezes the task, even once starting moves is off", async () => {
    harness.taskMove.mockResolvedValue(answered(moveIn("preparing"), false));
    renderHook(() => useTaskMoveQuery("task-1", "while-moving"), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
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
  async function availableWith(
    answer: unknown,
  ): Promise<boolean | null | undefined> {
    harness.taskMove.mockResolvedValue(answer);
    const view = renderHook(() => useTaskMoveAvailable("task-1"), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    return view.result.current;
  }

  it("is unknown until the server answers", () => {
    harness.taskMove.mockReturnValue(new Promise(() => undefined));
    const view = renderHook(() => useTaskMoveAvailable("task-1"), { wrapper });
    expect(view.result.current).toBeNull();
  });

  it("is true with no move and after a finished one, false while one runs or when starting is not allowed", async () => {
    expect(await availableWith(answered(null, true))).toBe(true);
    queryClient.clear();
    expect(await availableWith(answered(moveIn("done"), true))).toBe(true);
    queryClient.clear();
    expect(await availableWith(answered(moveIn("preparing"), true))).toBe(
      false,
    );
    queryClient.clear();
    expect(await availableWith(answered(null, false))).toBe(false);
    queryClient.clear();
    expect(await availableWith(answered(moveIn("done"), false))).toBe(false);
  });

  it("sends nothing and answers no for a null task", async () => {
    const view = renderHook(() => useTaskMoveAvailable(null), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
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
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(read.result.current.isFetched).toBe(true);
    const readsBefore = getCalls().length;

    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    act(() => {
      send.result.current.mutate({
        op: "cancel",
        body: { taskId: "task-1", moveId: MOVE_ID },
      });
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(send.result.current.isError).toBe(true);
    expect(send.result.current.error?.message).toBe(
      "The move could not be read",
    );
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
    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    act(() => {
      send.result.current.mutate({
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
            folders: [],
            bringUnpushedWork: false,
          },
        },
      });
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(read.result.current.data).toMatchObject({
      move: { state: "preparing" },
    });
  });
});
