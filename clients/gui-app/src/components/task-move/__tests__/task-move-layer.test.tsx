import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  baseMove,
  MOVE_ID,
  surroundingsOf,
} from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  move: null as TaskMove | null,
  toast: vi.fn(),
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: vi.fn() }),
}));
vi.mock("@/hooks/task-move/use-task-move-progress", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-progress")
  >()),
  useTaskMove: () => harness.move,
  useTaskMoveSurroundings: () => surroundingsOf({}),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: { taskMove: harness.taskMove } }),
}));
vi.mock("@/hooks/home-focus/use-focus-stop-agent-mutation", () => ({
  useFocusStopAgent: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { TaskMoveHiddenBar, TaskMoveLayer } =
  await import("../task-move-moving");

function tree(queryClient: QueryClient): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <div data-epic-shell-root="true" />
      <TaskMoveHiddenBar epicId="task-1" />
      <TaskMoveLayer epicId="task-1" />
    </QueryClientProvider>
  );
}
function moveIn(
  state: TaskMove["state"],
  endReason: TaskMove["endReason"],
): TaskMove {
  return baseMove({
    state,
    endReason,
    chats: [
      {
        chatId: "chat-1",
        state: state === "done" ? "rekeyed" : "pending",
        sourceHostId: "host-laptop",
      },
    ],
  });
}
function startedHere(): void {
  useTaskMoveDialogStore
    .getState()
    .showStarted({ taskId: "task-1", moveId: MOVE_ID, teamName: "Acme" });
}

beforeEach(() => {
  vi.useRealTimers();
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  startedHere();
  harness.move = null;
  harness.toast.mockReset();
  harness.taskMove.mockReset();
  harness.taskMove.mockResolvedValue({
    kind: "move",
    move: null,
    startsAllowed: true,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("task move progress layer", () => {
  it("debounces the moving dialog, so a fast completed move never flashes it", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    const client = new QueryClient();
    const view = render(tree(client));
    expect(screen.queryByRole("dialog")).toBeNull();
    harness.move = moveIn("done", "moved");
    view.rerender(tree(client));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).toHaveBeenCalledTimes(1);
    expect(harness.toast).toHaveBeenCalledWith("Moved to Acme");
  });

  it("shows the moving dialog after the debounce for a slow move", async () => {
    vi.useFakeTimers();
    harness.move = moveIn("preparing", null);
    render(tree(new QueryClient()));
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(
      screen.getByRole("dialog", { name: "Moving to Acme…" }),
    ).toBeTruthy();
  });

  it("shows the hidden bar only after Hide and removes it while the modal is open", async () => {
    vi.useRealTimers();
    harness.move = moveIn("preparing", null);
    render(tree(new QueryClient()));
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Hide" }));
    expect(screen.getByTestId("task-move-hidden-bar")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.queryByTestId("task-move-hidden-bar")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
