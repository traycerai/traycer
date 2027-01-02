import {
  harness,
  TaskMoveDialogHost,
  queryClient,
  request,
  mountAccept,
  calls,
  mountPicker,
  outgoing,
  enabled,
} from "./task-move-request-rig";
import { TASK_MOVE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/task-move";
import { rememberedMove } from "@/stores/task-move/task-move-window";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { INPUTS, MOVE_ID } from "@/lib/task-move/__tests__/task-move-fixtures";
import { INITIAL_MOVE_CHOICES } from "@/lib/task-move/task-move-overview";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useSendTaskMoveRequest } from "@/hooks/task-move/use-task-move-calls";
import {
  acceptDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { TaskMoveSubmenu } from "../task-move-submenu";
import userEvent from "@testing-library/user-event";

describe("task move request acceptance", () => {
  it.each([
    ["user-me", "Cancel"],
    ["user-dana", "Decline"],
  ])(
    "lets %s end a large request from the first question",
    async (id, label) => {
      const user = userEvent.setup();
      harness.large = true;
      harness.requesterId = id;
      mountAccept();
      await screen.findByText(/Only 1,000 chats/);
      await user.click(screen.getByRole("button", { name: label }));
      await waitFor(() => expect(calls("decline")).toHaveLength(1));
      expect(calls("start")).toHaveLength(0);
    },
  );

  it("cancels a move back to the viewer and says nothing was moved", async () => {
    const user = userEvent.setup();
    harness.requesterId = "user-me";
    mountAccept();
    expect(
      await screen.findByRole("button", { name: "Move to Personal" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Asked by/)).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith("Nothing was moved."),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the requesting team and Personal, with Decline in place of Cancel", async () => {
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    const header = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-header"]');
    expect(header?.textContent).toContain("Acme Platform");
    expect(header?.textContent).toContain("Personal");
    const footer = decline.closest('[data-slot="dialog-footer"]');
    if (!footer) throw new Error("Missing accept footer");
    expect(
      Array.from(
        footer.querySelectorAll("button"),
        (button) => button.textContent,
      ),
    ).toEqual(["Decline", "Accept and move"]);
  });

  it("accepts the original request on the computer chosen in review", async () => {
    const user = userEvent.setup();
    mountAccept();
    await user.click(await screen.findByRole("combobox", { name: "Computer" }));
    await user.click(screen.getByRole("option", { name: /Travel notebook/ }));
    const accept = screen.getByRole("button", { name: "Accept and move" });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));
    await user.click(accept);
    await waitFor(() => expect(calls("start")).toHaveLength(1));
    expect(calls("start")[0]).toMatchObject({
      body: {
        moveId: MOVE_ID,
        plan: { to: { kind: "personal" }, targetHostId: "host-second" },
      },
    });
    expect(useTaskMoveDialogStore.getState().started?.moveId).toBe(MOVE_ID);
  });

  it("does not hand off a cancelled answer as a successful start", async () => {
    harness.closed = true;
    mountAccept();
    const accept = await screen.findByRole("button", {
      name: "Accept and move",
    });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));
    await userEvent.click(accept);
    expect(calls("start")).toHaveLength(1);
    await screen.findByText("Acme Platform cancelled the request.");
    expect(harness.toast).not.toHaveBeenCalledWith(
      expect.stringContaining("press Move"),
    );
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
  });

  it("describes cancelling a Personal review in another window without a decline", async () => {
    harness.requesterId = "user-me";
    harness.current = {
      ...request(),
      state: "cancelled",
      endReason: "declined",
    };
    mountAccept();
    await screen.findByText("The move was cancelled.");
  });

  it("stops reading a closed review and names the task that stayed", async () => {
    harness.taskMove.mockResolvedValue({
      kind: "move",
      move: { ...request(), state: "cancelled", endReason: "expired" },
      startsAllowed: true,
    });
    vi.useFakeTimers();
    try {
      mountAccept();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(calls("get")).toHaveLength(1);
      expect(screen.getByRole("dialog").textContent).toContain(
        "The request expired. “Checkout latency” stays with Acme Platform.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers no answer for a past deadline even when still requested", async () => {
    harness.expiresAt = Date.now() - 1000;
    mountAccept();
    await screen.findByText("The deadline has passed.");
    expect(
      screen.queryByRole("button", { name: "Accept and move" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it("guards against a second or opposite answer in the same tick", async () => {
    mountAccept();
    const accept = await screen.findByRole("button", {
      name: "Accept and move",
    });
    await waitFor(() => expect(accept).toHaveProperty("disabled", false));
    const decline = screen.getByRole("button", { name: "Decline" });
    act(() => {
      decline.click();
      accept.click();
      decline.click();
    });
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    expect(calls("start")).toHaveLength(0);
  });

  it("opens the server move review after Personal's dropdown menu has unmounted", async () => {
    const requestAnswer = Promise.withResolvers<unknown>();
    harness.taskMove
      .mockResolvedValueOnce({
        kind: "move",
        move: null,
        startsAllowed: true,
      })
      .mockReturnValueOnce(requestAnswer.promise);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
        <DropdownMenu>
          <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <TaskMoveSubmenu
              taskId="task-1"
              title="Checkout latency"
              source={{ teamId: "team-acme", permissionRole: "editor" }}
              dropdown
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </QueryClientProvider>,
    );
    async function openMoveMenu() {
      await user.click(screen.getByText("Menu"));
      const moveMenu = await screen.findByRole("menuitem", {
        name: "Move to…",
      });
      await waitFor(() =>
        expect(moveMenu.getAttribute("aria-disabled")).not.toBe("true"),
      );
      await user.click(moveMenu);
      return screen.getByRole("menuitem", { name: "Personal" });
    }
    fireEvent.click(await openMoveMenu());

    await waitFor(() => expect(calls("request")).toHaveLength(1));
    expect(calls("request")[0]).toMatchObject({
      body: { taskId: "task-1", recipientUserId: "user-me" },
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    const personalItem = await openMoveMenu();
    expect(personalItem.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(personalItem).queryByTestId("task-move-personal-sending"),
    ).not.toBeNull();
    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();

    requestAnswer.resolve({
      kind: "move",
      move: request(),
      startsAllowed: true,
    });
    expect(
      await screen.findByRole("heading", {
        name: "Move “Checkout latency”",
      }),
    ).toBeTruthy();
    expect(useTaskMoveDialogStore.getState().acceptTarget).toMatchObject({
      taskId: "task-1",
      moveId: MOVE_ID,
    });
  });

  it("renders the merged take-over review with display names and no member email", async () => {
    mountAccept();
    expect(
      await screen.findByRole("heading", {
        name: "Move “Checkout latency”",
      }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("combobox", { name: "Computer" }),
    ).toBeTruthy();
    expect(screen.getByText(/Asked by Dana/)).toBeTruthy();
    const table = screen.getByRole("table");
    expect(table.textContent).toContain("Only you");
    expect(table.textContent).toContain("Priya Shah loses access");
    expect(table.textContent).toContain("The share link stops working");
    expect(
      screen.getByRole("button", { name: "Accept and move" }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("dana@acme.com");
    expect(document.body.textContent).not.toContain("me@acme.com");
  });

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

  it.each([
    ["user-me", "Cancel", "Move to Personal"],
    ["user-dana", "Decline", "Accept and move"],
  ])(
    "reviews the saved team copy after %s asks to move over 1,000 chats",
    async (id, cancel, start) => {
      const user = userEvent.setup();
      harness.requesterId = id;
      harness.large = true;
      if (id === "user-me") {
        mountPicker();
        await user.click(
          await screen.findByRole("radio", { name: /You Admin/ }),
        );
        await user.click(await enabled("Continue"));
      } else mountAccept();

      await screen.findByText(/Only 1,000 chats/);
      expect(await enabled(cancel)).toBeTruthy();
      await user.click(
        screen.getByRole("checkbox", { name: /Compare pool sizes/ }),
      );
      await user.click(await enabled("Continue"));
      const copy = await screen.findByRole("checkbox", {
        name: /Move Find the p99 regression as saved/,
      });
      expect(screen.getByRole("button", { name: start })).toHaveProperty(
        "disabled",
        true,
      );
      await user.click(copy);
      await user.click(await enabled(start));
      await waitFor(() =>
        expect(calls("start")).toMatchObject([
          {
            body: {
              plan: { leaveChatIds: ["c-pool"], cloudCopyChatIds: ["c-api"] },
            },
          },
        ]),
      );
    },
  );

  it("keeps Decline enabled while Personal computers and preview are still loading", async () => {
    harness.loading = true;
    const user = userEvent.setup();
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    expect(decline).toHaveProperty("disabled", false);
    await user.click(decline);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  });

  it("lets the recipient retry a failed directory read or decline without accepting", async () => {
    harness.directoryFailed = true;
    const user = userEvent.setup();
    mountAccept();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(
      screen.getByRole("button", { name: "Accept and move" }),
    ).toHaveProperty("disabled", true);
    await user.click(retry);
    expect(harness.retry).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
  });

  it("keeps unresolved Personal distinct until its environment id arrives", async () => {
    harness.personalAvailable = false;
    harness.loading = true;
    mountAccept();
    expect(
      await screen.findByRole("button", { name: "Decline" }),
    ).toHaveProperty("disabled", false);
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull();
  });

  it("keeps Decline on the blocked accept screen when Personal has no computer", async () => {
    harness.noPersonalComputer = true;
    let finish: () => void = () => undefined;
    harness.declineGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const user = userEvent.setup();
    mountAccept();
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toMatch(/computer/i);
    const decline = screen.getByRole("button", { name: "Decline" });
    expect(decline).toHaveProperty("disabled", false);
    await user.click(decline);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    expect(decline).toHaveProperty("disabled", true);
    finish();
    await waitFor(() =>
      expect(screen.queryByTestId("task-move-blocker")).toBeNull(),
    );
  });

  it("lets the requester cancel a blocked self-request and shows no decline or close footer", async () => {
    harness.requesterId = "user-me";
    harness.noPersonalComputer = true;
    const user = userEvent.setup();
    mountAccept();

    await screen.findByTestId("task-move-blocker");
    const footer = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-footer"]');
    expect(footer?.textContent).toContain("Cancel");
    expect(footer?.textContent).toContain("Check again");
    expect(footer?.textContent).not.toContain("Decline");
    expect(footer?.textContent).not.toContain("Close");
    if (!(footer instanceof HTMLElement)) throw new Error("Missing footer");
    const cancel = within(footer).getByRole("button", { name: "Cancel" });
    expect(cancel.dataset.variant).toBe("ghost");
    await user.click(cancel);
    await waitFor(() => expect(calls("decline")).toHaveLength(1));
    expect(harness.toast).toHaveBeenCalledWith("Nothing was moved.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps X as a close-only action for a blocked self-request", async () => {
    harness.requesterId = "user-me";
    harness.previewRefusals = ["FEATURE_OFF"];
    const user = userEvent.setup();
    mountAccept();

    await screen.findByTestId("task-move-blocker");
    expect(
      screen.getByRole("dialog").querySelector('[data-slot="dialog-footer"]')
        ?.textContent,
    ).toBe("Cancel");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("decline")).toHaveLength(0);
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("uses Cancel for a self-request review", async () => {
    harness.requesterId = "user-me";
    mountAccept();
    await screen.findByRole("button", { name: "Move to Personal" });
    expect(screen.getByRole("button", { name: "Cancel" }).dataset.variant).toBe(
      "ghost",
    );
    expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it.each([
    ["self-request", "user-me", "Couldn't cancel the move"],
    ["another person's request", "user-dana", "Couldn't decline. Try again."],
  ])(
    "shows the matching error when cancelling %s fails",
    async (_label, requesterId, expected) => {
      harness.requesterId = requesterId;
      const declineAnswer = Promise.withResolvers<void>();
      harness.declineGate = declineAnswer.promise;
      const user = userEvent.setup();
      mountAccept();
      const actionName = requesterId === "user-me" ? "Cancel" : "Decline";
      await user.click(await screen.findByRole("button", { name: actionName }));
      await waitFor(() => expect(calls("decline")).toHaveLength(1));
      declineAnswer.reject(new Error("transport unavailable"));
      await waitFor(() =>
        expect(harness.toastError).toHaveBeenCalledWith(expected),
      );
    },
  );

  it.each(["user-dana", null])(
    "keeps ghost Decline for a request from %s",
    async (requesterId) => {
      harness.requesterId = requesterId;
      mountAccept();
      const decline = await screen.findByRole("button", { name: "Decline" });
      expect(decline.dataset.variant).toBe("ghost");
    },
  );

  it.each(["env-acme", "team-acme", "dana@acme.com"] as const)(
    "does not show the source team identifier or email %s as its name",
    async (untrustedName) => {
      harness.teamLabel = untrustedName;
      harness.noPersonalComputer = true;
      mountAccept();
      await screen.findByTestId("task-move-blocker");
      expect(document.body.textContent).not.toContain(untrustedName);
      expect(document.body.textContent).toContain("the team");
    },
  );

  it.each([
    ["ADMIN_REQUIRED", "The person who asked can no longer move this task."],
    ["MOVE_ENDED", "This request is no longer open."],
    ["NOT_RECIPIENT", "You can’t answer this request."],
  ] as const)(
    "handles %s from the acceptance preview as a request status",
    async (code, line) => {
      harness.previewRefusals = [code];
      mountAccept();
      await waitFor(() =>
        expect(screen.getByRole("dialog").textContent).toContain(line),
      );
      expect(screen.queryByTestId("task-move-start")).toBeNull();
      await waitFor(() => expect(calls("preview").length).toBeGreaterThan(1));
    },
  );

  it("locks Decline and the dialog close control while decline is pending", async () => {
    let finish: () => void = () => undefined;
    harness.declineGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const user = userEvent.setup();
    mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    await user.click(decline);
    await waitFor(() => {
      expect(calls("decline")).toHaveLength(1);
      expect(decline).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        true,
      );
    });
    finish();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull(),
    );
  });

  it("closes without repeating the outcome when polling already saw the decline", async () => {
    const gate = Promise.withResolvers<void>();
    harness.declineGate = gate.promise;
    const user = userEvent.setup();
    mountAccept();
    await user.click(await screen.findByRole("button", { name: "Decline" }));
    await waitFor(() => expect(calls("decline")).toHaveLength(1));

    harness.taskMove.mockResolvedValueOnce({
      kind: "move",
      move: { ...request(), state: "cancelled", endReason: "declined" },
      startsAllowed: true,
    });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await screen.findByText(/You declined.*stays with Acme Platform/);
    expect(harness.toast).not.toHaveBeenCalled();
    gate.resolve();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("keeps focus while Personal resolves", async () => {
    harness.loading = true;
    harness.personalAvailable = false;
    const refresh = mountAccept();
    const decline = await screen.findByRole("button", { name: "Decline" });
    decline.focus();
    harness.loading = false;
    harness.personalAvailable = true;
    refresh();
    await screen.findByRole("combobox", { name: "Computer" });
    expect(document.activeElement).toBe(decline);
  });

  it.each(["decline", "start"] as const)(
    "keeps task B's toast-opened review and draft when task A's %s settles late",
    async (action) => {
      const answerA = Promise.withResolvers<unknown>();
      const answerB = Promise.withResolvers<unknown>();
      const targetB = {
        taskId: "task-2",
        taskTitle: "Deploy staging",
        environmentId: "env-acme",
        teamName: "Acme Platform",
      };
      const moveB = { ...request(), moveId: "request-b" };
      harness.taskMove.mockImplementation((call) => {
        if (call.op === "request") return answerB.promise;
        if (call.op === action) return answerA.promise;
        if (call.op === "preview")
          return Promise.resolve({ kind: "preview", preview: INPUTS.preview });
        return Promise.resolve({
          kind: "move",
          move: call.body.taskId === targetB.taskId ? moveB : request(),
          startsAllowed: true,
        });
      });
      const sendB = renderHook(
        () => useSendTaskMoveRequest(targetB, targetB.taskTitle, null),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
      act(() => sendB.result.current.request("user-me"));
      await waitFor(() => expect(calls("request")).toHaveLength(1));
      sendB.unmount();

      const user = userEvent.setup();
      mountAccept();
      const button = await screen.findByRole("button", {
        name: action === "start" ? "Accept and move" : "Decline",
      });
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      await user.click(button);
      await waitFor(() => expect(calls(action)).toHaveLength(1));

      answerB.resolve({ kind: "move", move: moveB, startsAllowed: false });
      await waitFor(() => expect(harness.toast).toHaveBeenCalledOnce());
      const [, options] = harness.toast.mock.calls[0];
      expect(options.action.label).toBe("Open request");
      act(() => options.action.onClick());
      const heading = await screen.findByRole("heading", {
        name: "Move “Deploy staging”",
      });
      expect(document.activeElement).toBe(heading);
      const key = acceptDraftKey({
        taskId: targetB.taskId,
        moveId: moveB.moveId,
      });
      const choices = { ...INITIAL_MOVE_CHOICES, targetHostId: "host-box" };
      act(() =>
        useTaskMoveDialogStore.getState().setDraftChoices(key, choices),
      );

      answerA.resolve({
        kind: "move",
        move: {
          ...request(),
          state: action === "start" ? "preparing" : "cancelled",
        },
        startsAllowed: true,
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      const state = useTaskMoveDialogStore.getState();
      expect(state.acceptTarget).toEqual({
        taskId: targetB.taskId,
        moveId: moveB.moveId,
        taskTitle: targetB.taskTitle,
      });
      expect(heading.isConnected).toBe(true);
      expect(document.activeElement).toBe(heading);
      expect(state.draftsByKey.get(key)).toEqual(choices);
      if (action === "start")
        expect(state.started).toMatchObject({
          taskId: "task-1",
          moveId: MOVE_ID,
        });
      if (action === "start")
        expect(state.reviews.get("task-1")).toMatchObject({
          viewerId: "user-me",
          taskId: "task-1",
          moveId: MOVE_ID,
          taskTitle: "Checkout latency",
          facts: { direction: "team-to-person" },
        });
    },
  );
});

it("clears a lost acceptance when a later read still shows the request", async () => {
  const pending = Promise.withResolvers<unknown>();
  let offline = false;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({ kind: "preview", preview: INPUTS.preview });
    if (call.op === "start") return pending.promise;
    if (offline) return Promise.reject(new Error("offline"));
    return Promise.resolve({
      kind: "move",
      move: request(),
      startsAllowed: true,
    });
  });
  const user = userEvent.setup();
  mountAccept();
  const btn = await screen.findByRole("button", { name: "Accept and move" });
  await waitFor(() => expect(btn).toHaveProperty("disabled", false));
  await user.click(btn);
  offline = true;
  pending.reject(new Error("no network"));
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  offline = false;
  const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
  await act(async () => {
    await queryClient.refetchQueries({ queryKey });
  });
  expect(queryClient.getQueryData(queryKey)).toMatchObject({
    kind: "move",
    move: { state: "requested" },
  });
  expect(harness.toastError).not.toHaveBeenCalled();
  expect(rememberedMove("user-me", "task-1")).toBe(MOVE_ID);
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
  await act(async () => {
    await queryClient.refetchQueries({ queryKey });
  });
  clock.mockRestore();
  await waitFor(() =>
    expect(harness.toastError).toHaveBeenCalledWith(
      "Couldn't start the move. Try again.",
    ),
  );
  expect(harness.toastError).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(useTaskMoveDialogStore.getState().reviews.size).toBe(0);
  expect(rememberedMove("user-me", "task-1")).toBeNull();
});
