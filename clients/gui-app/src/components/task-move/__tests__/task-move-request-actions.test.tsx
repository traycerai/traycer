import {
  TaskMoveDialogHost,
  calls,
  enabled,
  harness,
  mountAccept,
  mountPicker,
  observeTask,
  outgoing,
  pickerTarget,
  queryClient,
  request,
  signInSource,
} from "./task-move-request-rig";
import { TASK_MOVE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/task-move";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MOVE_ID } from "@/lib/task-move/__tests__/task-move-fixtures";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

describe("task move request acceptance", () => {
  function openRequestState(state: string) {
    if (state === "personal") harness.requesterId = "user-me";
    if (state === "unknown" || state === "personal" || state === "mine") {
      mountAccept();
      return;
    }
    if (state === "direct" || state === "waiting") harness.current = outgoing();
    if (state === "answered")
      harness.current = {
        ...outgoing(),
        state: "cancelled",
        endReason: "declined",
      };
    if (state === "direct") {
      render(
        <QueryClientProvider client={queryClient}>
          <TaskMoveDialogHost />
        </QueryClientProvider>,
      );
      useTaskMoveDialogStore.getState().openOverview(pickerTarget);
    } else mountPicker();
  }

  async function reopenReview(personal: boolean) {
    const label = personal ? "Move to Personal" : "Accept and move";
    await enabled(label);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const store = useTaskMoveDialogStore.getState();
    if (personal) store.openRequest(pickerTarget);
    else {
      const server = harness.taskMove.getMockImplementation();
      if (!server) throw new Error("Missing task move transport");
      harness.taskMove.mockImplementation((call) => {
        if (call.op !== "get") return server(call);
        harness.taskMove.mockImplementation(server);
        return Promise.resolve({ kind: "refused", code: "UNKNOWN" });
      });
      store.openAccept({ ...pickerTarget, moveId: MOVE_ID });
    }
    if (!personal)
      await waitFor(() =>
        expect(
          queryClient.getQueryState(taskMoveQueryKeys.move("user-me", "task-1"))
            ?.errorUpdateCount,
        ).toBeGreaterThan(0),
      );
    await enabled(label);
    expect(screen.queryByText("A request is waiting")).toBeNull();
    expect(calls("request")).toHaveLength(0);
    expect(calls("start")).toHaveLength(0);
    await userEvent.click(await enabled(personal ? "Cancel" : "Decline"));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  }

  const actions = {
    "Move to Personal": "start",
    "Send request": "request",
    "Cancel request": "cancel",
    "Accept and move": "start",
    Decline: "decline",
    Cancel: "decline",
  } as const;
  type Action = keyof typeof actions;
  type Reply = "ok" | "lost" | "refused" | "notification" | "new sign-in";

  async function checkAfterPress(press: Action, outcome: Reply) {
    if (outcome === "new sign-in") {
      await act(() =>
        queryClient.invalidateQueries({
          queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
        }),
      );
      expect(useTaskMoveDialogStore.getState().attempts.size).toBe(0);
      expect(harness.toastError).not.toHaveBeenCalled();
      await enabled(press);
      if (press === "Decline" || press === "Accept and move") {
        await enabled("Accept and move");
        await userEvent.click(await enabled("Decline"));
        await waitFor(() =>
          expect(calls("decline")).toHaveLength(press === "Decline" ? 2 : 1),
        );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
      return;
    }
    if (press === "Cancel request" && outcome === "ok") {
      harness.refuse = true;
      await userEvent.click(
        await screen.findByRole("radio", { name: /Dana Reed/ }),
      );
      await userEvent.click(await enabled("Send request"));
      await screen.findByText("The task isn’t in the cloud yet");
      await enabled("Check again");
      return;
    }
    if (outcome === "ok" || outcome === "notification") {
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      return;
    }
    if (
      outcome === "refused" &&
      (press === "Send request" || press === "Accept and move")
    ) {
      await screen.findByText("The task isn’t in the cloud yet");
      await userEvent.click(await enabled("Check again"));
    } else {
      const lost = {
        "Cancel request": "Couldn't cancel. Try again.",
        "Send request": "Couldn't send the request. Try again.",
        "Move to Personal": "Couldn't start the move. Try again.",
        "Accept and move": "Couldn't start the move. Try again.",
        Decline: "Couldn't decline. Try again.",
        Cancel: "Couldn't cancel the move",
      };
      expect(harness.toastError).toHaveBeenCalledExactlyOnceWith(
        outcome === "lost" ? lost[press] : "This move can't be cancelled now.",
      );
    }
    await enabled(press);
  }

  async function interruptPress(
    outcome: Reply | "sign-in during check",
    preflight: boolean,
  ) {
    if (outcome === "notification") {
      observeTask("older");
      await waitFor(() =>
        expect(calls("get").length).toBeGreaterThanOrEqual(preflight ? 2 : 1),
      );
      if (preflight)
        harness.current = {
          ...outgoing(),
          state: "preparing",
          targetHostId: "host-second",
        };
    }
    if (outcome === "new sign-in" || outcome === "sign-in during check")
      act(() => {
        harness.generation++;
        signInSource.move("change");
      });
  }

  // Exercise only actions that are available in the given state. The next
  // press stays on the same mounted dialog to detect stale answers and locks.
  const replies = [
    "ok",
    "refused",
    "lost",
    "notification",
    "new sign-in",
  ] as const;
  const cases = replies.flatMap(
    (reply) =>
      [
        [reply === "lost" ? "answered" : "none", "Send request", reply],
        ["waiting", "Cancel request", reply],
        ["mine", "Accept and move", reply],
        ["mine", "Decline", reply],
        ["personal", "Cancel", reply],
      ] as const,
  );
  it.each([
    ...cases,
    ["direct", "Cancel request", "notification"],
    ["direct", "Cancel request", "ok"],
    ["personal", "Move to Personal", "ok"],
    ["waiting", "Cancel request", "sign-in during check"],
    ["personal", "close and reopen", "ok"],
    ["unknown", "close and reopen", "ok"],
  ] as const)("%s / %s / %s", async (state, press, outcome) => {
    openRequestState(state);
    if (press === "close and reopen") return reopenReview(state === "personal");
    if (press === "Send request")
      await userEvent.click(
        await screen.findByRole("radio", { name: /Dana Reed/ }),
      );
    const button = await enabled(press);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const server = harness.taskMove.getMockImplementation();
    if (!server) throw new Error("Missing task move transport");
    const gate = Promise.withResolvers<void>();
    const preflight =
      outcome === "sign-in during check" ||
      (outcome === "notification" && press === "Cancel request");
    const intercepted = preflight ? "get" : actions[press];
    harness.taskMove.mockClear().mockImplementation(async (call) => {
      if (call.op !== intercepted) return server(call);
      await gate.promise;
      if (outcome === "refused")
        return {
          kind: "refused",
          code:
            call.op === "cancel" || call.op === "decline"
              ? "CANCEL_NOT_ALLOWED"
              : "TASK_LOCAL_ONLY",
        };
      if (outcome === "lost" || outcome === "new sign-in")
        throw new Error("Lost reply");
      if (call.op === "request") {
        harness.current = { ...outgoing(), moveId: call.body.moveId };
        return { kind: "move", move: harness.current, startsAllowed: true };
      }
      if (call.op === "decline" || call.op === "cancel") {
        harness.current = {
          ...(harness.current ?? request()),
          moveId: call.body.moveId,
          state: "cancelled",
          endReason: call.op === "decline" ? "declined" : "cancelled",
        };
        return { kind: "move", move: harness.current, startsAllowed: true };
      }
      return server(call);
    });
    fireEvent.click(button);
    await waitFor(() => expect(harness.taskMove).toHaveBeenCalled());
    if (press === "Cancel request")
      expect(harness.taskMove.mock.calls[0][0].op).toBe("get");
    await waitFor(() => expect(calls(intercepted)).toHaveLength(1));
    await interruptPress(outcome, preflight);
    gate.resolve();
    await waitFor(() =>
      expect(queryClient.isMutating() + queryClient.isFetching()).toBe(0),
    );
    harness.taskMove.mockImplementation(server);
    expect(calls(actions[press])).toHaveLength(preflight ? 0 : 1);
    if (outcome === "sign-in during check") {
      await userEvent.click(await enabled(press));
      await waitFor(() => expect(calls("cancel")).toHaveLength(1));
      await screen.findByRole("radio", { name: /Dana Reed/ });
      return;
    }
    if (state === "direct" && outcome === "ok") {
      await screen.findByTestId("task-move-start");
      expect(screen.queryByRole("button", { name: press })).toBeNull();
      return;
    }
    if (preflight) {
      await screen.findByText("It’s already moving");
      expect(screen.queryByRole("button", { name: press })).toBeNull();
      return;
    }
    if (outcome === "lost" && press === "Accept and move") {
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
      try {
        await act(() =>
          queryClient.refetchQueries({
            queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
          }),
        );
      } finally {
        clock.mockRestore();
      }
    }
    await checkAfterPress(press, outcome);
  });
});
