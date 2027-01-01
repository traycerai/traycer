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
  surroundingsOf,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { appServerClock } from "@/lib/clock/app-server-clock";
import { claimBlockingLayer } from "@/components/layout/shell/blocking-layer-claim";
import { INITIAL_MOVE_CHOICES } from "@/lib/task-move/task-move-overview";
import { buildTaskMoveMovingModel } from "@/lib/task-move/task-move-progress";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import type { TaskMoveRead } from "../use-task-move-calls";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  userId: "user-me",
  generation: 1,
  toastError: vi.fn(),
  toast:
    vi.fn<
      (
        message: string,
        options: { action: { label: string; onClick: () => void } },
      ) => void
    >(),
}));
const signInSource = signalSource("user-me");
const auth = {
  ...signInSource.auth,
  taskMove: harness.taskMove,
  chosenSignIn: () => ({
    userId: harness.userId,
    identityGeneration: harness.generation,
    accountGeneration: 1,
    sessionFamily: "fixture-session",
  }),
};

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth }),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => harness.userId,
}));

vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: harness.toastError }),
}));

const {
  useSendTaskMoveRequest,
  useTaskMoveAvailable,
  useTaskMoveQuery,
  useTaskMoveSendMutation,
} = await import("../use-task-move-calls");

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
  harness.userId = "user-me";
  harness.generation = 1;
  harness.toastError.mockReset();
  harness.toast.mockReset();
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  setWindowVisibility("visible");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useTaskMoveQuery polling", () => {
  it("starts a new read for an invitation even during the first get", async () => {
    const old = Promise.withResolvers<TaskMoveRead>();
    const requested = answered(moveIn("requested"), false);
    harness.taskMove
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue(requested);
    const view = renderHook(
      (ids: string) =>
        useTaskMoveQuery("task-1", ids ? { invitations: ids } : "while-moving"),
      { wrapper, initialProps: "" },
    );
    expect(getCalls()).toHaveLength(1);
    view.rerender("new");
    expect(getCalls()).toHaveLength(2);
    await waitForMoveQuery("success", true);
    await act(async () => {
      old.resolve(answered(moveIn("cancelled"), true));
      await old.promise;
    });
    expect(
      queryClient.getQueryData(taskMoveQueryKeys.move("user-me", "task-1")),
    ).toEqual(requested);
  });

  it("recovers an unavailable invitation with short gaps then a minute and stops on closure", async () => {
    harness.taskMove
      .mockResolvedValueOnce(answered(moveIn("cancelled"), true))
      .mockResolvedValue({ kind: "unavailable" });
    const view = renderHook(
      (ids: string) =>
        useTaskMoveQuery("task-1", ids ? { invitations: ids } : "while-moving"),
      { wrapper, initialProps: "" },
    );
    await waitForMoveQuery("success", true);
    view.rerender("new");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getCalls()).toHaveLength(2);
    for (const gap of [500, 1000, 2000, 60000]) {
      const before = getCalls().length;
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(getCalls()).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(getCalls()).toHaveLength(before + 1);
    }
    harness.taskMove.mockResolvedValue(answered(moveIn("cancelled"), true));
    await vi.advanceTimersByTimeAsync(60000);
    expect(getCalls()).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(60000);
    expect(getCalls()).toHaveLength(7);
  });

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

  it("polls every two seconds under 'while-moving' while the move freezes the task, even once starting moves is off", async () => {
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

  it("refreshes a pending request each minute until another person answers", async () => {
    harness.taskMove.mockResolvedValue(answered(moveIn("requested"), true));
    const view = renderHook(() => useTaskMoveQuery("task-1", "while-moving"), {
      wrapper,
    });
    await act(async () => {
      await view.result.current.refetch();
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(getCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getCalls()).toHaveLength(2);
    harness.taskMove.mockResolvedValue(
      answered(baseMove({ state: "cancelled", endReason: "declined" }), true),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getCalls()).toHaveLength(3);
    view.rerender();
    expect(view.result.current.data).toMatchObject({
      move: { endReason: "declined" },
    });
    await vi.advanceTimersByTimeAsync(60_000);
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

  it("keeps Move to available for a pending return to the viewer's Personal", () => {
    const move = baseMove({
      state: "requested",
      requestedByUserId: "user-me",
      to: { kind: "personal", userId: "user-me" },
    });
    expect(availableWith(answered(move, true))).toBe(true);
  });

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
  const startBody = {
    taskId: "task-1",
    moveId: MOVE_ID,
    plan: {
      to: { kind: "personal" as const },
      targetHostId: "host-2",
      privateChatIds: [],
      leaveChatIds: [],
      cloudCopyChatIds: [],
    },
  };

  it.each([
    ["start", "user-me"],
    ["start", "user-next"],
    ["decline", "user-next"],
    ["cancel", "user-next"],
  ] as const)(
    "ignores a late %s after changing sign-ins to %s",
    async (op, nextUser) => {
      const answer = Promise.withResolvers<TaskMoveRead>();
      const started = Promise.withResolvers<void>();
      harness.taskMove.mockImplementation(() => {
        started.resolve();
        return answer.promise;
      });
      const onAnswer = vi.fn();
      const view = renderHook(() => useTaskMoveSendMutation(onAnswer), {
        wrapper,
      });
      const body = { taskId: "task-1", moveId: MOVE_ID };
      const calls = {
        start: { op: "start", body: startBody },
        decline: { op: "decline", body, selfRequest: false },
        cancel: { op: "cancel", body },
      } as const;
      const sending = view.result.current.mutateAsync(calls[op]);
      await started.promise;
      harness.userId = nextUser;
      harness.generation++;
      view.rerender();
      answer.resolve(
        answered(moveIn(op === "start" ? "preparing" : "cancelled"), false),
      );
      await sending;
      expect(
        queryClient.getQueryData(taskMoveQueryKeys.move("user-me", "task-1")),
      ).toBeUndefined();
      expect(
        queryClient.getQueryData(taskMoveQueryKeys.move("user-next", "task-1")),
      ).toBeUndefined();
      expect(onAnswer).not.toHaveBeenCalled();
    },
  );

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
    act(() => {
      queryClient.setQueryData(
        taskMoveQueryKeys.move("user-me", "task-1"),
        answered(baseMove({ moveId: "move-ended", state: "done" }), true),
      );
    });
    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    const failedRefetch = waitForMoveQuery("error", true);
    await act(async () => {
      await send.result.current.mutateAsync({
        op: "start",
        body: startBody,
      });
    });
    await failedRefetch;
    const state = queryClient.getQueryState(
      taskMoveQueryKeys.move("user-me", "task-1"),
    );
    expect(state?.status).toBe("error");
    expect(state?.data).toMatchObject({
      move: { moveId: MOVE_ID, state: "preparing" },
    });
  });

  it("does not apply a late start answer after sign-in changes and the mutation unmounts", async () => {
    const started = Promise.withResolvers<TaskMoveRead>();
    const sent = Promise.withResolvers<void>();
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "start") return Promise.resolve({ kind: "unavailable" });
      sent.resolve();
      return started.promise;
    });
    const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
    const prior = answered(
      baseMove({ moveId: "move-old", state: "done" }),
      true,
    );
    queryClient.setQueryData(queryKey, prior);
    const onAnswer = vi.fn();
    const send = renderHook(() => useTaskMoveSendMutation(onAnswer), {
      wrapper,
    });
    const pending = send.result.current.mutateAsync({
      op: "start",
      body: startBody,
    });
    await sent.promise;
    send.unmount();
    const writes: string[] = [];
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.queryKey === queryKey) {
        writes.push(event.action.type);
      }
    });
    harness.userId = "user-other";
    signInSource.move("change");
    const writesAfterSwitch = writes.length;
    await act(async () => {
      started.resolve(answered(moveIn("preparing"), false));
      await pending;
    });
    unsubscribe();

    expect(queryClient.getQueryData(queryKey)).toEqual(prior);
    expect(writes).toHaveLength(writesAfterSwitch);
    expect(onAnswer).not.toHaveBeenCalled();
    expect(harness.taskMove.mock.calls.map(([call]) => call.op)).toEqual([
      "start",
    ]);
  });

  it("cancels an older read before starting and keeps the start answer when its follow-up read fails", async () => {
    const olderRead = Promise.withResolvers<TaskMoveRead>();
    const start = Promise.withResolvers<TaskMoveRead>();
    const olderReadStarted = Promise.withResolvers<void>();
    const startSent = Promise.withResolvers<void>();
    let getCount = 0;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "start") {
        startSent.resolve();
        return start.promise;
      }
      getCount += 1;
      if (getCount === 1) {
        olderReadStarted.resolve();
        return olderRead.promise;
      }
      return Promise.resolve({ kind: "unavailable" });
    });
    const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
    const ended = answered(
      baseMove({ moveId: "move-ended", state: "done" }),
      true,
    );
    queryClient.setQueryData(queryKey, answered(null, true));
    const read = renderHook(() => useTaskMoveQuery("task-1", false), {
      wrapper,
    });
    let readPromise: Promise<unknown> | undefined;
    act(() => {
      readPromise = read.result.current.refetch();
    });
    await olderReadStarted.promise;

    const send = renderHook(() => useTaskMoveSendMutation(null), { wrapper });
    const pending = send.result.current.mutateAsync({
      op: "start",
      body: startBody,
    });
    await startSent.promise;

    await act(async () => {
      olderRead.resolve(ended);
      await readPromise;
    });
    await act(async () => {
      start.resolve(answered(moveIn("preparing"), false));
      await pending;
    });
    expect(queryClient.getQueryState(queryKey)?.status).toBe("error");

    expect(getCount).toBe(2);
    expect(queryClient.getQueryData(queryKey)).toEqual(
      answered(moveIn("preparing"), false),
    );

    read.unmount();
  });

  const otherMove = answered(
    baseMove({ moveId: "move-b", state: "done" }),
    true,
  );
  const accepted = answered(moveIn("preparing"), false);

  async function startWhilePollFindsEndedMove() {
    const start = Promise.withResolvers<TaskMoveRead>();
    const sent = Promise.withResolvers<void>();
    const olderPoll = Promise.withResolvers<TaskMoveRead>();
    const fresh = Promise.withResolvers<
      TaskMoveRead | { kind: "unavailable" }
    >();
    harness.taskMove
      .mockResolvedValueOnce(answered(null, true))
      .mockImplementationOnce(() => {
        sent.resolve();
        return start.promise;
      })
      .mockResolvedValueOnce(otherMove)
      .mockReturnValueOnce(olderPoll.promise)
      .mockReturnValueOnce(fresh.promise);

    const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
    const initialProps: { poll: true | "while-moving" } = { poll: true };
    const read = renderHook(
      ({ poll }: typeof initialProps) => useTaskMoveQuery("task-1", poll),
      { wrapper, initialProps },
    );
    await waitForMoveQuery("success", true);
    const onAnswer = vi.fn();
    const send = renderHook(() => useTaskMoveSendMutation(onAnswer), {
      wrapper,
    });
    const pending = send.result.current.mutateAsync({
      op: "start",
      body: startBody,
    });
    await sent.promise;
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(queryClient.getQueryData(queryKey)).toEqual(otherMove);

    // The next poll is still in flight when Start answers. It cannot tell
    // which move came last, so the check must issue its own read.
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(getCalls()).toHaveLength(3);
    await act(async () => {
      start.resolve(accepted);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getCalls()).toHaveLength(4);
    expect(send.result.current.isPending).toBe(true);
    expect(onAnswer).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(queryKey)).toEqual(otherMove);

    async function finish(result: TaskMoveRead | { kind: "unavailable" }) {
      const callsBefore = getCalls().length;
      await act(async () => {
        fresh.resolve(result);
        await pending;
        olderPoll.resolve(otherMove);
      });
      expect(getCalls()).toHaveLength(callsBefore);
      return queryClient.getQueryData<TaskMoveRead>(queryKey);
    }
    return { finish, onAnswer, read, queryKey };
  }

  const progress = answered(
    baseMove({
      chats: [{ chatId: "chat-1", sourceHostId: "host-1", state: "pending" }],
    }),
    false,
  );
  it.each([
    {
      outcome: "fails",
      latest: { kind: "unavailable" } as const,
      expected: accepted,
    },
    {
      outcome: "confirms the start with updated progress",
      latest: progress,
      expected: progress,
    },
  ])(
    "shows progress and Cancel when the fresh read $outcome",
    async ({ latest, expected }) => {
      const { finish, onAnswer } = await startWhilePollFindsEndedMove();
      const cached = await finish(latest);
      expect(cached).toEqual(expected);
      if (cached?.kind !== "move" || !cached.move)
        throw new Error("Missing move");
      expect(
        buildTaskMoveMovingModel(cached.move, surroundingsOf({})).canCancel,
      ).toBe(true);
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith(accepted, {
        op: "start",
        body: startBody,
      });
    },
  );

  it("ignores the start if a fresh read confirms the other ended move", async () => {
    const { finish, onAnswer } = await startWhilePollFindsEndedMove();
    expect(await finish(otherMove)).toEqual(otherMove);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("corrects a fallback start on the next while-moving poll", async () => {
    const { finish, read, queryKey } = await startWhilePollFindsEndedMove();
    read.rerender({ poll: "while-moving" });
    expect(await finish({ kind: "unavailable" })).toEqual(accepted);
    harness.taskMove.mockResolvedValueOnce(otherMove);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(queryClient.getQueryData(queryKey)).toEqual(otherMove);
  });

  it("does not write or hand off a start after sign-out during the fresh read", async () => {
    const { finish, onAnswer } = await startWhilePollFindsEndedMove();
    act(() => useAuthStore.setState({ status: "signed-out" }));
    expect(await finish(accepted)).toEqual(otherMove);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  async function finishAfterPoll(
    polled: TaskMoveRead,
    verification: TaskMoveRead | { kind: "unavailable" },
  ) {
    const { finish, onAnswer, queryKey } = await startWhilePollFindsEndedMove();
    harness.taskMove.mockResolvedValueOnce(polled);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(getCalls()).toHaveLength(5);
    expect(queryClient.getQueryData(queryKey)).toEqual(polled);
    const count = queryClient.getQueryState(queryKey)?.dataUpdateCount;
    const cached = await finish(verification);
    expect(cached).toEqual(polled);
    expect(queryClient.getQueryState(queryKey)?.dataUpdateCount).toBe(count);
    return { cached, onAnswer };
  }

  it.each([
    { outcome: "returns preparing", result: accepted },
    { outcome: "fails", result: { kind: "unavailable" } as const },
  ])(
    "keeps Cancel unavailable after a poll sees the commit and verification $outcome",
    async ({ result }) => {
      const { cached, onAnswer } = await finishAfterPoll(
        answered(moveIn("committed"), false),
        result,
      );
      if (cached?.kind !== "move" || !cached.move)
        throw new Error("Missing move");
      expect(
        buildTaskMoveMovingModel(cached.move, surroundingsOf({})).canCancel,
      ).toBe(false);
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith(accepted, {
        op: "start",
        body: startBody,
      });
    },
  );

  it("keeps a running move when verification returns an older cancellation", async () => {
    const { onAnswer } = await finishAfterPoll(
      answered(baseMove({ moveId: "move-c", state: "preparing" }), false),
      answered(
        baseMove({
          moveId: "move-b",
          state: "cancelled",
          endReason: "cancelled",
        }),
        true,
      ),
    );
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("keeps a later poll even when it repeats the same ended move", async () => {
    const { onAnswer } = await finishAfterPoll(otherMove, accepted);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "the same move has reached handover",
      op: "start" as const,
      current: baseMove({
        state: "committed",
        chats: [{ chatId: "chat-1", sourceHostId: "host-1", state: "copied" }],
      }),
      callback: true,
      answer: baseMove({ state: "preparing" }),
    },
    {
      name: "a newer move has replaced the started move",
      op: "start" as const,
      current: baseMove({ moveId: "move-b", state: "preparing" }),
      answer: baseMove({ state: "preparing" }),
      callback: false,
    },
    {
      name: "a newer move has replaced the cancelled move",
      op: "cancel" as const,
      current: baseMove({ moveId: "move-b", state: "preparing" }),
      answer: baseMove({ state: "cancelled", endReason: "cancelled" }),
      callback: false,
    },
    {
      name: "the same move is still preparing with copied chats",
      op: "start" as const,
      current: baseMove({
        state: "preparing",
        chats: [{ chatId: "chat-1", sourceHostId: "host-1", state: "copied" }],
      }),
      answer: baseMove({
        state: "preparing",
        chats: [{ chatId: "chat-1", sourceHostId: "host-1", state: "pending" }],
      }),
      callback: true,
    },
  ])(
    "does not apply a delayed $op answer after $name",
    async ({ op, current, answer, callback }) => {
      const delayed = Promise.withResolvers<TaskMoveRead>();
      const sent = Promise.withResolvers<void>();
      harness.taskMove
        .mockResolvedValueOnce(
          answered(op === "start" ? null : moveIn("preparing"), false),
        )
        .mockImplementationOnce(() => {
          sent.resolve();
          return delayed.promise;
        })
        .mockResolvedValueOnce(answered(current, false))
        .mockResolvedValue({ kind: "unavailable" });
      const read = renderHook(() => useTaskMoveQuery("task-1", true), {
        wrapper,
      });
      await waitForMoveQuery("success", true);
      const onAnswer = vi.fn();
      const send = renderHook(() => useTaskMoveSendMutation(onAnswer), {
        wrapper,
      });
      const pending =
        op === "start"
          ? send.result.current.mutateAsync({ op, body: startBody })
          : send.result.current.mutateAsync({
              op,
              body: { taskId: "task-1", moveId: MOVE_ID },
            });
      await sent.promise;
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      act(() =>
        useTaskMoveDialogStore
          .getState()
          .setMoveHidden("task-1", current.moveId, true),
      );
      await act(async () => {
        delayed.resolve(answered(answer, false));
        await pending;
      });
      await waitForMoveQuery("error", true);
      expect(
        queryClient.getQueryData(taskMoveQueryKeys.move("user-me", "task-1")),
      ).toEqual(answered(current, false));
      if (callback) {
        expect(onAnswer).toHaveBeenCalledWith(answered(answer, false), {
          op,
          body:
            op === "start" ? startBody : { taskId: "task-1", moveId: MOVE_ID },
        });
      } else {
        expect(onAnswer).not.toHaveBeenCalled();
      }
      read.unmount();
    },
  );
});

describe("useSendTaskMoveRequest", () => {
  const target = {
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme",
  };

  const targetB = { ...target, taskId: "task-2", taskTitle: "Deploy staging" };

  function mountRequest(
    requestTarget: typeof target,
    members:
      | readonly { readonly userId: string; readonly label: string }[]
      | null,
  ) {
    return renderHook(
      () =>
        useSendTaskMoveRequest(requestTarget, requestTarget.taskTitle, members),
      { wrapper },
    );
  }

  const teamMembers = [{ userId: "user-priya", label: "Priya Shah" }] as const;

  function requestedMove(moveId: string, recipient: string): TaskMove {
    return baseMove({
      moveId,
      state: "requested",
      from: { kind: "team", environmentId: target.environmentId },
      to: { kind: "personal", userId: recipient },
      targetHostId: null,
    });
  }

  function requestBody(index: number) {
    const [call] = harness.taskMove.mock.calls[index];
    if (call.op !== "request") throw new Error("Missing request");
    return call.body;
  }

  it("sends only once for two presses before the pending render", async () => {
    const request = mountRequest(target, null);
    act(() => {
      request.result.current.request("user-me");
      request.result.current.request("user-me");
    });
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(harness.taskMove).toHaveBeenCalledTimes(1);
  });

  it.each(["sign-out", "account switch"])(
    "ignores a late review after %s",
    async (change) => {
      const pending = Promise.withResolvers<TaskMoveRead>();
      harness.taskMove.mockReturnValueOnce(pending.promise);
      const request = mountRequest(target, null);
      act(() => request.result.current.request("user-me"));
      await vi.waitFor(() => expect(harness.taskMove).toHaveBeenCalledOnce());
      request.unmount();
      if (change === "sign-out")
        useAuthStore.setState({ status: "signed-out" });
      else harness.userId = "user-other";
      pending.resolve(answered(requestedMove(MOVE_ID, "user-me"), false));
      await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
    },
  );

  it("reuses the failed request id after reopening and shows the refusal without opening a review", async () => {
    harness.taskMove.mockRejectedValueOnce(new Error("offline"));
    const request = mountRequest(target, null);
    act(() => request.result.current.request("user-me"));
    request.unmount();
    await vi.waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledWith(
        "Couldn't send the request. Try again.",
      ),
    );
    harness.taskMove.mockResolvedValueOnce({
      kind: "refused",
      code: "ADMIN_REQUIRED",
    });
    const retry = mountRequest(target, null);
    act(() => retry.result.current.request("user-me"));
    retry.unmount();
    await vi.waitFor(() =>
      expect(harness.toastError).toHaveBeenCalledWith(
        "Only an Admin of the team that owns this task can move it.",
      ),
    );
    expect(harness.taskMove.mock.calls[1]).toEqual(
      harness.taskMove.mock.calls[0],
    );
    expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
  });

  it.each([
    { name: "picker", recipient: "user-priya", members: teamMembers },
    { name: "Personal", recipient: "user-me", members: null },
  ])(
    "retries a lost $name request with the same id and renews it once after a decline",
    async ({ recipient, members }) => {
      harness.taskMove.mockRejectedValueOnce(new Error("reply lost"));
      const first = mountRequest(target, members);
      act(() => first.result.current.request(recipient));
      first.unmount();
      await vi.waitFor(() => expect(harness.toastError).toHaveBeenCalledOnce());
      const failed = requestBody(0);
      expect(failed).toMatchObject({
        taskId: target.taskId,
        recipientUserId: recipient,
      });

      const fresh = Promise.withResolvers<TaskMoveRead>();
      harness.taskMove
        .mockResolvedValueOnce(
          answered(
            {
              ...requestedMove(failed.moveId, recipient),
              state: "cancelled",
              endReason: "declined",
            },
            true,
          ),
        )
        .mockReturnValueOnce(fresh.promise);
      if (members !== null)
        useTaskMoveDialogStore.getState().openRequest(target);
      const retry = mountRequest(target, members);
      act(() => retry.result.current.request(recipient));
      await vi.waitFor(() => expect(harness.taskMove).toHaveBeenCalledTimes(3));
      expect(requestBody(1)).toEqual(failed);
      const renewed = requestBody(2);
      expect(renewed.moveId).not.toBe(failed.moveId);
      expect(renewed).toEqual({ ...failed, moveId: renewed.moveId });
      expect(queryClient.isMutating()).toBe(1);
      expect(harness.toast).not.toHaveBeenCalled();
      expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
      act(() => retry.result.current.request(recipient));
      retry.unmount();
      fresh.resolve(answered(requestedMove(renewed.moveId, recipient), false));
      await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(harness.taskMove).toHaveBeenCalledTimes(3);
      if (members === null) {
        expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual({
          taskId: target.taskId,
          moveId: renewed.moveId,
          taskTitle: target.taskTitle,
        });
      } else {
        expect(harness.toast.mock.calls).toEqual([
          [`Asked Priya Shah to take over “${target.taskTitle}”.`],
        ]);
        expect(useTaskMoveDialogStore.getState().requestTarget).toBeNull();
        expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
      }
    },
  );

  it("stops after the fresh id also comes back ended", async () => {
    harness.taskMove
      .mockResolvedValueOnce(answered(moveIn("cancelled"), true))
      .mockResolvedValueOnce(answered(moveIn("done"), true));
    const request = mountRequest(target, null);
    act(() => request.result.current.request("user-me"));
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(harness.taskMove).toHaveBeenCalledTimes(2);
    expect(harness.toastError).toHaveBeenCalledWith(
      "This move has already ended.",
    );
    expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
  });

  it("renews an expired request still marked requested", async () => {
    harness.taskMove
      .mockResolvedValueOnce(
        answered(
          {
            ...requestedMove("expired-request", "user-me"),
            expiresAt: Date.now() - 1,
          },
          true,
        ),
      )
      .mockResolvedValueOnce(
        answered(requestedMove(MOVE_ID, "user-me"), false),
      );
    const request = mountRequest(target, null);
    act(() => request.result.current.request("user-me"));
    request.unmount();
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(harness.taskMove).toHaveBeenCalledTimes(2);
    expect(requestBody(1).moveId).not.toBe(requestBody(0).moveId);
    expect(useTaskMoveDialogStore.getState().acceptTarget?.moveId).toBe(
      MOVE_ID,
    );
  });

  it.each([
    {
      name: "ahead",
      offsetMs: -10 * 60_000,
      expiryDeltaMs: -9 * 60_000,
      renew: false,
    },
    {
      name: "behind",
      offsetMs: 10 * 60_000,
      expiryDeltaMs: 5 * 60_000,
      renew: true,
    },
  ])(
    "uses server time when the local clock is $name",
    async ({ offsetMs, expiryDeltaMs, renew }) => {
      vi.spyOn(appServerClock, "currentState").mockReturnValue({
        verdict: "skewed",
        offsetMs,
      });
      const expiry = Date.now() + expiryDeltaMs;
      harness.taskMove
        .mockResolvedValueOnce(
          answered(
            { ...requestedMove("clock-request", "user-me"), expiresAt: expiry },
            true,
          ),
        )
        .mockResolvedValueOnce(
          answered(requestedMove(MOVE_ID, "user-me"), false),
        );
      const request = mountRequest(target, null);
      act(() => request.result.current.request("user-me"));
      request.unmount();
      await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(harness.taskMove).toHaveBeenCalledTimes(renew ? 2 : 1);
      expect(useTaskMoveDialogStore.getState().acceptTarget?.moveId).toBe(
        renew ? MOVE_ID : "clock-request",
      );
    },
  );

  function pendingPersonal(task: typeof target, moveId: string) {
    const pending = Promise.withResolvers<TaskMoveRead>();
    harness.taskMove.mockReturnValueOnce(pending.promise);
    const request = mountRequest(task, null);
    act(() => request.result.current.request("user-me"));
    request.unmount();
    return {
      review: { taskId: task.taskId, moveId, taskTitle: task.taskTitle },
      resolve: () =>
        pending.resolve(answered(requestedMove(moveId, "user-me"), false)),
    };
  }

  function openFromToast(review: {
    taskId: string;
    taskTitle: string;
    moveId: string;
  }) {
    expect(harness.toast).toHaveBeenCalledOnce();
    const [message, { action }] = harness.toast.mock.calls[0];
    expect(message).toBe(`“${review.taskTitle}” is ready to review.`);
    expect(action.label).toBe("Open request");
    action.onClick();
    expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual(review);
  }

  it.each(["A", "B"])(
    "keeps the first review open when task %s answers first",
    async (order) => {
      const a = pendingPersonal(target, "personal-a");
      const b = pendingPersonal(targetB, "personal-b");
      const [first, second] = order === "A" ? [a, b] : [b, a];
      first.resolve();
      await vi.waitFor(() =>
        expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual(
          first.review,
        ),
      );
      second.resolve();
      await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual(
        first.review,
      );
      openFromToast(second.review);
    },
  );

  it.each(["picker", "overview"])(
    "offers the review without covering a different task's %s",
    async (surface) => {
      const request = pendingPersonal(target, MOVE_ID);
      await vi.waitFor(() => expect(harness.taskMove).toHaveBeenCalledOnce());
      const dialogs = useTaskMoveDialogStore.getState();
      if (surface === "picker") dialogs.openRequest(targetB);
      else dialogs.openOverview(targetB);
      request.resolve();
      await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
      const state = useTaskMoveDialogStore.getState();
      expect(state.acceptTarget).toBeNull();
      expect(surface === "picker" ? state.requestTarget : state.target).toBe(
        targetB,
      );
      openFromToast(request.review);
    },
  );

  it("closes the picker that sent a successful Personal request", async () => {
    useTaskMoveDialogStore.getState().openRequest(target);
    const request = pendingPersonal(target, MOVE_ID);
    request.resolve();
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual(
      request.review,
    );
    expect(useTaskMoveDialogStore.getState().requestTarget).toBeNull();
  });

  it("keeps a suspended Connectors review and its computer draft when a late request answers", async () => {
    const request = pendingPersonal(target, MOVE_ID);
    const key = moveDraftKey(targetB.taskId, targetB.environmentId);
    const choices = { ...INITIAL_MOVE_CHOICES, targetHostId: "computer-b" };
    const dialogs = useTaskMoveDialogStore.getState();
    dialogs.openOverview(targetB);
    dialogs.setDraftChoices(key, choices);
    dialogs.suspendForConnectors({
      kind: "overview",
      target: targetB,
      draftKey: key,
      returnPathname: "/epics/task-2/chat",
    });
    request.resolve();
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
    expect(harness.toast).toHaveBeenCalledOnce();
    dialogs.resumeFromConnectors();
    expect(useTaskMoveDialogStore.getState().target).toEqual(targetB);
    expect(
      useTaskMoveDialogStore.getState().draftsByKey.get(key)?.targetHostId,
    ).toBe("computer-b");
  });

  it("toasts behind a foreground blocking surface, but opens directly for a hidden move", async () => {
    const release = claimBlockingLayer();
    try {
      const foreground = pendingPersonal(target, "foreground-a");
      foreground.resolve();
      await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(useTaskMoveDialogStore.getState().acceptTarget).toBeNull();
      expect(harness.toast).toHaveBeenCalledOnce();
    } finally {
      release();
    }
    harness.toast.mockClear();
    useTaskMoveDialogStore
      .getState()
      .setMoveHidden(targetB.taskId, "hidden-b", true);
    const hidden = pendingPersonal(target, "personal-a");
    hidden.resolve();
    await vi.waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual(
      hidden.review,
    );
    expect(harness.toast).not.toHaveBeenCalled();
  });
});
