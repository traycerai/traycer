import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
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

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

function moveIn(state: TaskMove["state"]): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state,
    endReason: null,
    chats: [],
    folders: [],
  };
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
  harness.taskMove.mockResolvedValue({ kind: "move", move: null });
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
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

  it("polls under 'while-moving' only while the move freezes the task", async () => {
    harness.taskMove.mockResolvedValue({
      kind: "move",
      move: moveIn("preparing"),
    });
    renderHook(() => useTaskMoveQuery("task-1", "while-moving"), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getCalls()).toHaveLength(2);

    harness.taskMove.mockResolvedValue({ kind: "move", move: moveIn("done") });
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

  it("asks no idle task again after the first FEATURE_OFF answer, but keeps following a task whose move is still running", async () => {
    harness.taskMove.mockImplementation((call) =>
      Promise.resolve(
        call.op === "get" && call.body.taskId === "task-live"
          ? { kind: "move", move: moveIn("preparing") }
          : { kind: "refused", code: "FEATURE_OFF" },
      ),
    );
    renderHook(() => useTaskMoveQuery("task-live", "while-moving"), {
      wrapper,
    });
    await vi.advanceTimersByTimeAsync(0);
    renderHook(() => useTaskMoveQuery("task-idle", true), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    expect(useTaskMoveDialogStore.getState().featureOff).toBe(true);

    const askedFor = (taskId: string) =>
      getCalls().filter(
        (call) => call.op === "get" && call.body.taskId === taskId,
      ).length;
    const liveBefore = askedFor("task-live");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(askedFor("task-idle")).toBe(1);
    expect(askedFor("task-live")).toBeGreaterThan(liveBefore);

    renderHook(() => useTaskMoveQuery("task-other", true), { wrapper });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(askedFor("task-other")).toBe(0);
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

  it("is true with no move and after a finished one, false while one runs or when the feature is off", async () => {
    expect(await availableWith({ kind: "move", move: null })).toBe(true);
    queryClient.clear();
    expect(await availableWith({ kind: "move", move: moveIn("done") })).toBe(
      true,
    );
    queryClient.clear();
    expect(
      await availableWith({ kind: "move", move: moveIn("preparing") }),
    ).toBe(false);
    queryClient.clear();
    expect(await availableWith({ kind: "refused", code: "FEATURE_OFF" })).toBe(
      false,
    );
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
    vi.useRealTimers();
    harness.taskMove.mockResolvedValue({ kind: "unavailable" });
    const read = renderHook(() => useTaskMoveQuery("task-1", false), {
      wrapper,
    });
    await waitFor(() => expect(read.result.current.isFetched).toBe(true));
    const readsBefore = getCalls().length;

    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    act(() => {
      send.result.current.mutate({
        op: "cancel",
        body: { taskId: "task-1", moveId: MOVE_ID },
      });
    });
    await waitFor(() => expect(send.result.current.isError).toBe(true));
    expect(send.result.current.error?.name).toBe("TaskMoveUnavailableError");
    await waitFor(() => expect(getCalls().length).toBeGreaterThan(readsBefore));
  });
});
