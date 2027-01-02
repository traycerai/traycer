import {
  calls,
  enabled,
  harness,
  mountAccept,
  mountPicker,
  observeTask,
  outgoing,
  queryClient,
  request,
} from "./task-move-request-rig";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MOVE_ID } from "@/lib/task-move/__tests__/task-move-fixtures";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";

describe("task move request acceptance", () => {
  it("retires a competing Send refusal when the winning request closes", async () => {
    const server = harness.taskMove.getMockImplementation();
    if (!server) throw new Error("Missing task move transport");
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "request") return server(call);
      harness.current = outgoing();
      return Promise.resolve({ kind: "refused", code: "TASK_MOVING" });
    });
    mountPicker();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Dana Reed/ }),
    );
    await userEvent.click(await enabled("Send request"));
    await screen.findByText("A request is waiting");
    harness.current = {
      ...outgoing(),
      state: "cancelled",
      endReason: "declined",
    };
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      }),
    );
    await enabled("Send request");
    expect(calls("request")).toHaveLength(1);
  });

  it("shows a waiting request before choosing and reopens the picker after cancelling", async () => {
    harness.current = outgoing();
    mountPicker();
    await screen.findByText("A request is waiting");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain(
      "Dana Reed has until",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Cancel request" }),
    );
    await screen.findByRole("radio", { name: /Dana Reed/ });
    expect(calls("cancel")).toHaveLength(1);
    expect(calls("request")).toHaveLength(0);
  });

  it("does not cancel an invitation answered while the picker blocker was visible", async () => {
    harness.current = {
      ...request(),
      requestedByUserId: "user-me",
      to: { kind: "personal", userId: "user-dana" },
    };
    mountPicker();
    const cancel = await screen.findByRole("button", {
      name: "Cancel request",
    });
    harness.current = {
      ...harness.current,
      state: "preparing",
      targetHostId: "host-second",
    };
    await userEvent.click(cancel);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cancel request" }),
      ).toBeNull(),
    );
    expect(calls("cancel")).toHaveLength(0);
  });

  it("shows the server refusal inside the picker and lets the sender check again", async () => {
    harness.refuse = true;
    mountPicker();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Dana Reed/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Send request" }));
    await screen.findByText("The task isn’t in the cloud yet");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Open the task once",
    );
    expect(harness.toastError).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(
      await screen.findByRole("button", { name: "Send request" }),
    ).toHaveProperty("disabled", false);
    expect(calls("request")).toHaveLength(1);
  });

  it("leaves Send disabled until a current member is picked and never shows addresses", async () => {
    mountPicker();
    expect(
      await screen.findByRole("heading", { name: "Who takes the task?" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /Team member Viewer/ }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("@");
    expect(screen.queryByText("Owns and pays")).toBeNull();
    expect(screen.getByRole("button", { name: "Send request" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("offers a retry with no recipient or active Send after a failed member read", async () => {
    harness.membersFailed = true;
    mountPicker();
    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );
    expect(harness.retry).toHaveBeenCalledOnce();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByTestId("task-move-send-request")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the selected member's terms and warns the sender before sending", async () => {
    const user = userEvent.setup();
    mountPicker();
    await user.click(
      await screen.findByRole("radio", { name: /Dana Reed Editor/ }),
    );
    const summary = screen.getByText("Owns and pays").closest("dl");
    const day = new Date(Date.now() + 7 * 86400000).toLocaleDateString(
      "en-GB",
      { day: "numeric", month: "long" },
    );
    expect(summary?.textContent).toEqual(
      `Owns and paysDana ReedCan open itOnly DanaBots run onA computer Dana choosesTime to answerUntil ${day}. Work goes on meanwhile.`,
    );
    const send = screen.getByRole("button", {
      name: "Send request",
      description:
        /If Dana accepts, you and everyone else in Acme Platform lose access/,
    });
    await user.click(send);
    await waitFor(() =>
      expect(calls("request")[0]).toMatchObject({
        body: { recipientUserId: "user-dana" },
      }),
    );
  });

  it("names an offline computer and the saved copy risk with Send, without requiring consent", async () => {
    const user = userEvent.setup();
    mountPicker();
    await user.click(await screen.findByRole("radio", { name: /Dana Reed/ }));
    const send = screen.getByRole("button", {
      name: "Send request",
      description:
        /Mac mini is off.*Otherwise Dana can take Compare pool sizes as saved on 28 Dec 2026, 14:20. Its newer messages are lost for good/,
    });
    expect(screen.getByRole("dialog").textContent).toMatch(
      /If Dana accepts.*lose access.*Mac mini is off/,
    );
    expect(send).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(harness.checkAgain).toHaveBeenCalledOnce();
  });

  it("keeps the known offline loss with Send when another computer fails", async () => {
    harness.warning = "partial";
    mountPicker();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Dana Reed/ }),
    );
    const send = screen.getByRole("button", {
      name: "Send request",
      description: /Couldn't check.*Mac mini is off.*lost for good/,
    });
    expect(send).toHaveProperty("disabled", false);
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(harness.checkAgain).toHaveBeenCalledOnce();
  });

  it("keeps arrow navigation in the recipient list without sending a request", async () => {
    const user = userEvent.setup();
    mountPicker();
    const first = await screen.findByRole("radio", {
      name: /Team member Viewer/,
    });
    await user.click(first);
    const group = screen.getByRole("radiogroup", { name: "Member" });
    const self = within(group).getByRole("radio", {
      name: "You Admin · no request needed",
    });
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(self.getAttribute("aria-checked")).toBe("true"));
    expect(document.activeElement).toBe(self);
    expect(calls("request")).toHaveLength(0);
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(first.getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    [
      "unlisted",
      "We couldn't check Sam Reed's computer.",
      /Sam Reed is off|Turn it on/,
    ],
    [
      "unsynced",
      "Compare pool sizes has to sync first.",
      /can take Compare pool sizes/,
    ],
    ["missing", "Couldn't check", /Mac mini is off/],
  ] as const)(
    "warns without blocking Send when the computer or copy is %s",
    async (kind, notice, wrong) => {
      harness.warning = kind;
      const user = userEvent.setup();
      mountPicker();
      await user.click(await screen.findByRole("radio", { name: /Dana Reed/ }));
      expect(document.body.textContent).toContain(notice);
      expect(document.body.textContent).not.toMatch(wrong);
      expect(
        screen.getByRole("button", { name: "Send request" }),
      ).toHaveProperty("disabled", false);
      await user.click(screen.getByRole("button", { name: "Check again" }));
      expect(harness.checkAgain).toHaveBeenCalledOnce();
    },
  );

  it("chooses You locally and opens Personal review only on Continue", async () => {
    harness.requesterId = "user-me";
    const user = userEvent.setup();
    mountPicker();
    await user.click(await screen.findByText("Admin · no request needed"));
    expect(calls("request")).toHaveLength(0);
    expect(screen.getByText("After the move")).toBeTruthy();
    expect(screen.getByText("Owns and pays").closest("dl")?.textContent).toBe(
      "Owns and paysYouCan open itOnly you",
    );
    expect(screen.queryByText("Send request")).toBeNull();
    expect(screen.queryByText("Check again")).toBeNull();
    await user.click(await enabled("Continue"));
    expect(
      await screen.findByRole("button", {
        name: "Move to Personal",
      }),
    ).toBeTruthy();
    expect(calls("request")).toMatchObject([
      { body: { recipientUserId: "user-me" } },
    ]);
    expect(calls("start")).toHaveLength(0);
  });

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
