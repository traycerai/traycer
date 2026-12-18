import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { TaskMoveSurroundings } from "@/lib/task-move/task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const harness = vi.hoisted(() => ({
  move: null as TaskMove | null,
  toast: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(harness.toast, { error: vi.fn() }),
}));

vi.mock("@/hooks/task-move/use-task-move-progress", () => ({
  useTaskMove: () => harness.move,
  useTaskMoveFreeze: () => null,
  useTaskMoveNudge: () => () => undefined,
  useTaskMoveSurroundings: (): TaskMoveSurroundings => ({
    toName: "Acme",
    agentTitles: new Map([["chat-1", "Find the p99 regression"]]),
    agentHosts: new Map([["chat-1", "host-laptop"]]),
    busyChatIds: new Set(),
    hostLabels: new Map([["host-box", "build-box-01"]]),
    names: new Map(),
    viewer: { userId: "user-me", adminOfEnvironmentIds: new Set() },
    plan: null,
  }),
  swapMovedTaskTabs: () => false,
}));

vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveSendMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));

const { TaskMoveLayer } = await import("../task-move-moving");

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

function moveIn(state: TaskMove["state"]): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state,
    endReason: state === "cancelled" ? "cancelled" : null,
    chats: [
      { chatId: "chat-1", state: state === "done" ? "rekeyed" : "pending" },
    ],
    folders: [],
  };
}

function mount(): () => void {
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskMoveLayer epicId="task-1" />
    </QueryClientProvider>,
  );
  return () => {
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveLayer epicId="task-1" />
      </QueryClientProvider>,
    );
  };
}

beforeEach(() => {
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  useTaskMoveDialogStore.getState().showStarted({
    taskId: "task-1",
    moveId: MOVE_ID,
    teamName: "Acme",
    plan: null,
  });
  harness.toast.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("TaskMoveLayer", () => {
  it("shows 'Moved to' once: a return to the task after Done shows nothing again", () => {
    harness.move = moveIn("preparing");
    const rerender = mount();
    expect(screen.getByRole("dialog", { name: "Moving to Acme" })).toBeTruthy();

    harness.move = moveIn("done");
    rerender();
    screen.getByRole("button", { name: "Done" }).click();
    cleanup();

    // The person comes back to the task: the layer mounts again.
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("tells a cancel once, not again when the task is opened again", () => {
    harness.move = moveIn("preparing");
    const rerender = mount();
    harness.move = moveIn("cancelled");
    rerender();
    expect(harness.toast).toHaveBeenCalledTimes(1);
    cleanup();

    mount();
    expect(harness.toast).toHaveBeenCalledTimes(1);
  });
});
