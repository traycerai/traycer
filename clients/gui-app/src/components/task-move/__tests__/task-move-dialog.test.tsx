import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { INPUTS, MINI } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  TaskMoveDialogHost,
  harness,
  mount,
  outdatedTeamInputs,
  queryClient,
  reviewDialog,
  continueMove,
} from "./task-move-dialog-rig";

describe("task move review", () => {
  it("places the route above the review and permanent losses above the buttons", async () => {
    mount();
    await screen.findByRole("combobox", { name: "Computer" });
    const dialog = screen.getByRole("dialog");
    const header = dialog.querySelector('[data-slot="dialog-header"]');
    const body = screen.getByTestId("task-move-overview");
    const strip = screen.getByTestId("task-move-choices-left");
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    if (!header || !footer) throw new Error("Missing move dialog bands");
    expect(header.tagName).toBe("DIV");
    expect(footer.tagName).toBe("DIV");
    expect(screen.getByRole("heading").textContent).toBe(
      "Move “Checkout latency”",
    );
    expect(header.textContent).toContain("Personal");
    expect(header.textContent).toContain("Acme Platform");
    expect(
      header.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      body.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      strip.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(strip.getAttribute("aria-live")).toBe("polite");
    expect(strip.textContent).toContain(
      "Earlier bot changes can’t be undone after the move.",
    );
    expect(
      Array.from(
        footer.querySelectorAll("button"),
        (button) => button.textContent,
      ),
    ).toEqual(["Cancel", "Move to Acme Platform"]);
  });

  it("renders mapped person, missing-owner, and loading route labels", async () => {
    harness.source = { kind: "person", name: "Alex Rivera" };
    const view = mount();
    await screen.findByRole("combobox", { name: "Computer" });
    const header = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-header"]');
    expect(header?.textContent).toContain("Alex Rivera");
    expect(header?.textContent).toContain("Acme Platform");
    expect(
      Array.from(
        header?.querySelectorAll("[aria-hidden=true]") ?? [],
        (el) => el.textContent,
      ),
    ).toContain("A");

    harness.source = null;
    view.rerender(reviewDialog());
    expect(header?.textContent).not.toContain("Personal");

    harness.source = { kind: "loading" };
    view.rerender(reviewDialog());
    expect(header?.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  });

  it("focuses the title on opening and keeps focus on the setup disclosure", async () => {
    const user = userEvent.setup();
    harness.inputs = INPUTS;
    mount();
    const choice = await screen.findByRole("radio", {
      name: /Move the saved copies/,
    });
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
    await user.click(choice);
    expect(document.activeElement).toBe(choice);
    await continueMove(user);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
    const setup = screen.getByRole("button", { name: /To set up/ });
    await user.click(setup);
    expect(document.activeElement).toBe(setup);
    expect(setup.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps a suspended sandbox selectable and says moving will not wake it", async () => {
    const currentInputs = harness.inputs;
    if (currentInputs === null) throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...currentInputs,
      targets: [
        {
          hostId: "sandbox-1",
          label: "Build sandbox",
          sandbox: true,
          providerIds: null,
          off: false,
          sandboxState: "suspended",
        },
      ],
    };
    mount();
    expect(
      await screen.findByText(
        /Moving won’t wake it\. The first message to a bot does\./,
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("keeps Move guarded while the Computer changes and if the next refresh fails", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    const pendingPreview = Promise.withResolvers<unknown>();
    let previewCalls = 0;
    harness.inputs = {
      ...inputs,
      sources: INPUTS.sources,
      targets: [
        ...inputs.targets,
        {
          hostId: "host-secondary",
          label: "Review computer",
          sandbox: false,
          off: false,
          sandboxState: null,
          providerIds: null,
        },
      ],
    };
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview") {
        previewCalls += 1;
        return previewCalls === 1
          ? Promise.resolve({ kind: "preview", preview: inputs.preview })
          : pendingPreview.promise;
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("radio", {
        name: /Move the saved copies/,
      }),
    );
    await continueMove(user);
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByRole("combobox", { name: "Computer" }));
    await user.click(
      screen.getByRole("option", { name: /Review computerOnline/ }),
    );
    await waitFor(() => expect(previewCalls).toBeGreaterThan(1));
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    pendingPreview.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );

    const move = screen.getByTestId("task-move-start");
    move.focus();
    harness.taskMove.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.previews(),
      });
    });
    await screen.findByText("We couldn’t check this move");
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
  });

  it("offers Check again in Stays when a source computer is unchecked", async () => {
    harness.inputs = INPUTS;
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: /Stays/ }));
    const computer = await screen.findByRole("group", { name: "Mac mini" });
    const refresh = Promise.withResolvers<boolean>();
    harness.refreshDestinationSetup.mockReturnValueOnce(refresh.promise);
    expect(computer.textContent).toContain("Off, not checked");
    const checkAgain = within(computer).getByRole("button", {
      name: "Check again",
    });
    await user.click(checkAgain);
    expect(
      await within(checkAgain).findByTestId("move-rechecking"),
    ).toBeTruthy();
    refresh.resolve(true);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-busy")).toBe("false"),
    );
  });

  it("counts the destination team without an existing grant and keeps names out of computer labels", async () => {
    const inputs = outdatedTeamInputs();
    const name = "Dana Whitfield";
    harness.inputs = {
      ...inputs,
      targetMemberCount: 12,
      names: new Map([["user-me", name]]),
      targets: inputs.targets.map((target) => ({ ...target, label: name })),
      sources: inputs.sources.map((source) =>
        source.hostId === MINI
          ? { ...source, label: " " + name + " ", state: "off" }
          : source,
      ),
    };
    mount();
    const table = await screen.findByRole("table");
    expect(
      within(table).getByRole("row", { name: /Can open it/ }).textContent,
    ).toContain("Everyone in Target Team (12)");
    expect(
      within(table).getByRole("row", { name: /Bots run on/ }).textContent,
    ).not.toContain(name);
    expect(await screen.findByText("The computer is off.")).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /Stays/ }));
    const source = screen.getByRole("group", { name: "Another computer" });
    expect(source.textContent).toContain("Off, not checked");
  });

  it.each(["radio", "checkbox"] as const)(
    "locks every review choice during start and keeps rows readable (%s)",
    async (kind) => {
      const user = userEvent.setup();
      const inputs = kind === "radio" ? INPUTS : outdatedTeamInputs();
      if (!inputs.preview) throw new Error("expected preview");
      harness.inputs = {
        ...inputs,
        preview: {
          ...inputs.preview,
          bindingImpacts: [
            {
              chatId: "c-api",
              provider: "slack",
              scopeLabel: "#eng",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        },
      };
      const pending = Promise.withResolvers<unknown>();
      harness.taskMove.mockImplementation((call) => {
        if (call.op === "start") return pending.promise;
        if (call.op === "preview")
          return Promise.resolve({
            kind: "preview",
            preview: harness.inputs?.preview,
          });
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      });
      mount();
      const answer = await screen.findByRole(kind, {
        name:
          kind === "radio"
            ? /Move the saved copies/
            : /Move Compare pool sizes as saved/,
      });
      await user.click(answer);
      if (kind === "radio") await continueMove(user);
      await user.click(
        screen.getByRole("button", { name: /Add private bots/ }),
      );
      const bot = screen.getByRole("checkbox", { name: /Flame graph scratch/ });
      await user.click(bot);
      const move = screen.getByTestId("task-move-start");
      await waitFor(() => expect(move).toHaveProperty("disabled", false));
      await user.click(move);
      await waitFor(() => expect(move).toHaveProperty("disabled", true));
      await user.click(screen.getByRole("button", { name: /To set up/ }));
      await user.click(screen.getByRole("button", { name: /Stays/ }));
      for (const control of [
        screen.getByRole("combobox", { name: "Computer" }),
        kind === "radio"
          ? screen.getByRole("button", { name: "Back" })
          : answer,
        bot,
        screen.getByRole("button", { name: "Connect now" }),
        ...screen.getAllByRole("button", { name: "Check again" }),
      ]) {
        expect(control).toHaveProperty("disabled", true);
      }
      await user.click(bot);
      expect(bot.getAttribute("aria-checked")).toBe("true");
      await act(async () => {
        pending.resolve({ kind: "refused", code: "UNKNOWN" });
        await pending.promise;
      });
    },
  );

  it("describes an anonymous loss without assuming an invitation", async () => {
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      names: new Map([["user-priya", "hidden@example.test"]]),
    };
    mount();
    const table = await screen.findByRole("table");
    expect(table.textContent).toContain("One person loses access");
    expect(table.textContent).not.toContain("@");
  });

  it("keeps two reader names beside you and counts longer lists", async () => {
    const readers = ["user-me", "member-1", "member-2", "member-3"].map(
      (userId) => ({
        userId,
        key: userId,
        displayName: userId,
        email: "",
        handle: userId,
        avatarUrl: null,
        teamName: null,
        teamId: null,
        accessSource: "direct-user" as const,
        role: userId === "user-me" ? ("owner" as const) : ("editor" as const),
      }),
    );
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      names: new Map([
        ["member-1", "Ava"],
        ["member-2", "Blair"],
        ["member-3", "Jules"],
      ]),
      collaborators: {
        directUsers: readers.slice(0, 3),
        ownerTeam: null,
        teams: [],
        flatRows: [],
      },
    };
    const view = mount();
    const table = await screen.findByRole("table");
    const access = within(table).getByRole("row", { name: /Can open it/ });
    expect(access.textContent).toContain("You, Ava and Blair");
    expect(within(access).queryByText("3 people")).toBeNull();
    harness.inputs = {
      ...harness.inputs,
      collaborators: {
        directUsers: readers,
        ownerTeam: null,
        teams: [],
        flatRows: [],
      },
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    expect(within(access).getByText("4 people")).toBeTruthy();
  });

  it("reports worker counts beside private bot choices", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      chats: [
        ...INPUTS.chats,
        {
          ...INPUTS.chats[3],
          chatId: "child",
          parentChatId: "c-scratch",
          chatKind: "agent",
        },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    expect(
      screen.getByRole("checkbox", {
        name: /Flame graph scratch.*1 worker chat/,
      }),
    ).toBeTruthy();
  });

  it("refreshes destination setup and keeps private choices through the disclosure", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      destinationSecrets: {
        ...INPUTS.destinationSecrets,
        status: "unavailable",
      },
      targets: INPUTS.targets.map((target) => ({ ...target, sandbox: true })),
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    await user.click(await screen.findByText("Flame graph scratch"));
    await user.click(screen.getByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Check again" }),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(1);
    const setupTrigger = screen.getByRole("button", { name: /To set up/ });
    await user.click(setupTrigger);
    expect(document.activeElement).toBe(setupTrigger);
    expect(
      useTaskMoveDialogStore
        .getState()
        .draftsByKey.get(moveDraftKey("task-1", "env-acme"))
        ?.privateTicked.has("c-scratch"),
    ).toBe(true);
  });

  it("uses the resolved team name in the review and the saved setup record", async () => {
    const user = userEvent.setup();
    if (!harness.inputs) throw new Error("expected loaded inputs");
    harness.inputs = { ...harness.inputs, teamName: "the team" };
    render(reviewDialog());
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: INPUTS.environmentId,
      teamName: "org-id-raw",
    });
    await screen.findByRole("button", { name: "Move to the team" });
    expect(screen.getByRole("dialog").textContent).not.toContain("org-id-raw");
    const start = screen.getByTestId("task-move-start");
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    const [record] = useTaskMoveSetupStore.getState().records.values();
    expect(record.destinationLabel).toBe("the team");
  });

  it("lowercases a missing reader name inside the access list", async () => {
    harness.inputs = {
      ...INPUTS,
      targets: [],
      collaborators: {
        ownerTeam: null,
        teams: [],
        flatRows: [],
        directUsers: [INPUTS.viewerUserId, "unknown"].map((userId) => ({
          key: userId,
          userId,
          displayName: userId,
          email: "",
          handle: "",
          avatarUrl: null,
          role: "owner" as const,
          accessSource: "direct-user" as const,
          teamId: null,
          teamName: null,
        })),
      },
    };
    mount();
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toContain("You and a member");
  });
});
