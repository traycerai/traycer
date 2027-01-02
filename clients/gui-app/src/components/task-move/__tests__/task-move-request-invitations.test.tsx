import {
  harness,
  queryClient,
  request,
  observeTask,
  mountAccept,
  calls,
  enabled,
} from "./task-move-request-rig";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MOVE_ID } from "@/lib/task-move/__tests__/task-move-fixtures";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";

describe("task move request acceptance", () => {
  it("retries a notification without a cached answer or an open task", async () => {
    harness.taskMove.mockResolvedValueOnce({ kind: "unavailable" });
    mountAccept();
    await screen.findByText(
      "This request couldn't be read. Try again in a moment.",
    );
    await enabled("Accept and move");
    await enabled("Decline");
  });

  it("checks a native invitation before it arrives in the task list", async () => {
    const first = Promise.withResolvers<unknown>();
    const fresh = Promise.withResolvers<unknown>();
    harness.taskMove
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(fresh.promise);
    const task = observeTask("");
    expect(calls("get")).toHaveLength(1);
    mountAccept();
    await screen.findByRole("dialog");
    task.rerender(MOVE_ID);
    await act(async () => {
      first.resolve({ kind: "move", move: null, startsAllowed: true });
      await first.promise;
    });
    expect(calls("get")).toHaveLength(2);
    expect(
      screen.getByTestId("task-move-request-closed").textContent,
    ).toContain("Checking the request");
    fresh.resolve({ kind: "move", move: request(), startsAllowed: true });
    await enabled("Accept and move");
    await enabled("Decline");
  });

  it.each(
    ["empty", "declined"].flatMap(
      (previous) =>
        [
          [previous, "ok"],
          [previous, "unavailable"],
          [previous, "unknown"],
        ] as const,
    ),
  )("new invitation over %s / %s", async (previous, reply) => {
    queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
      kind: "move",
      startsAllowed: true,
      move:
        previous === "empty"
          ? null
          : {
              ...request(),
              moveId: "earlier",
              state: "cancelled",
              endReason: "declined",
            },
    });
    const server = harness.taskMove.getMockImplementation();
    if (!server) throw new Error("Missing task move transport");
    const gate = Promise.withResolvers<unknown>();
    harness.taskMove.mockImplementation((call) =>
      call.op === "get" ? gate.promise : server(call),
    );
    observeTask(MOVE_ID);
    await waitFor(() => expect(calls("get").length).toBeGreaterThan(0));
    mountAccept();
    expect(
      (await screen.findByTestId("task-move-request-closed")).textContent,
    ).toContain("Checking the request");
    harness.taskMove.mockImplementation(server);
    if (reply === "ok")
      gate.resolve({ kind: "move", move: request(), startsAllowed: true });
    else {
      gate.resolve(
        reply === "unknown"
          ? { kind: "refused", code: "UNKNOWN" }
          : { kind: "unavailable" },
      );
      await screen.findByText(
        "This request couldn't be read. Try again in a moment.",
      );
    }
    await enabled("Accept and move");
    await enabled("Decline");
    expect(calls("start")).toHaveLength(0);
    expect(calls("decline")).toHaveLength(0);
  });
});
