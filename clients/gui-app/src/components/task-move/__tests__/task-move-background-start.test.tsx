/**
 * A move started from a tab's menu leaves the app where it is: the start says
 * so in a toast that can open the task, unless the task is already on screen.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { harness, queryClient, reviewDialog } from "./task-move-dialog-rig";

const toasts = vi.hoisted(() => ({
  toast:
    vi.fn<
      (
        message: string,
        options: { action: { label: string; onClick: () => void } },
      ) => void
    >(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(toasts.toast, { error: vi.fn() }),
}));

/** Starts the move a tab's menu opened, holding back the server's reply. */
async function startFromTabMenu(): Promise<{
  readonly moveId: string;
  readonly moveSeen: () => Promise<void>;
  readonly reply: () => Promise<void>;
}> {
  const answer = Promise.withResolvers<unknown>();
  let held: TaskMove | null = null;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: harness.inputs?.preview ?? null,
      });
    if (call.op === "start") return answer.promise;
    return Promise.resolve({ kind: "move", move: held, startsAllowed: true });
  });
  const user = userEvent.setup();
  render(reviewDialog());
  act(() =>
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
      inBackground: true,
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByTestId("task-move-start"));
  const [start] =
    harness.taskMove.mock.calls.find(([call]) => call.op === "start") ?? [];
  if (start?.op !== "start") throw new Error("Expected a start");
  const move = baseMove({ moveId: start.body.moveId });
  return {
    moveId: move.moveId,
    moveSeen: async () => {
      held = move;
      await act(() =>
        queryClient.refetchQueries({
          queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
        }),
      );
    },
    reply: async () => {
      held = move;
      answer.resolve({ kind: "move", move, startsAllowed: false });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    },
  };
}

describe("a move started from a tab's menu", () => {
  beforeEach(() => {
    toasts.toast.mockReset();
  });

  it.each(["reply", "poll"] as const)(
    "leaves a task that is not on screen alone and offers it in one toast when the %s comes first",
    async (first) => {
      harness.pathname = "/epics/task-2/chat";
      const start = await startFromTabMenu();

      if (first === "reply") {
        await start.reply();
        await start.moveSeen();
      } else {
        await start.moveSeen();
        await waitFor(() => expect(toasts.toast).toHaveBeenCalled());
        await start.reply();
      }

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(harness.activate).not.toHaveBeenCalled();
      expect(harness.navigate).not.toHaveBeenCalled();
      expect(toasts.toast).toHaveBeenCalledOnce();
      const [message, { action }] = toasts.toast.mock.calls[0];
      expect(message).toBe(
        "Started moving “Checkout latency” to Acme Platform.",
      );
      expect(action.label).toBe("Show the move");

      act(() => action.onClick());
      expect(harness.activate).toHaveBeenCalledExactlyOnceWith(
        harness.navigate,
        expect.objectContaining({ kind: "open-epic", epicId: "task-1" }),
        undefined,
      );
    },
  );

  it("brings back a move the person had closed when they press Show the move", async () => {
    harness.pathname = "/epics/task-2/chat";
    const start = await startFromTabMenu();
    await start.reply();
    await waitFor(() => expect(toasts.toast).toHaveBeenCalledOnce());
    const hidden = () =>
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", start.moveId));
    act(() =>
      useTaskMoveDialogStore
        .getState()
        .setMoveHidden("task-1", start.moveId, true),
    );
    expect(hidden()).toBe(true);

    act(() => toasts.toast.mock.calls[0][1].action.onClick());

    expect(hidden()).toBe(false);
    expect(harness.activate).toHaveBeenCalledOnce();
  });

  it("says nothing when the task is already on screen", async () => {
    harness.pathname = "/epics/task-1/chat";
    const start = await startFromTabMenu();

    await start.reply();

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
    });
    expect(toasts.toast).not.toHaveBeenCalled();
    expect(harness.activate).not.toHaveBeenCalled();
  });
});
