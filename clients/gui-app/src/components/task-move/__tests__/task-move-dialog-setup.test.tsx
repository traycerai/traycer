import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  moveDraftKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  TaskMoveDialogHost,
  harness,
  mount,
  outdatedTeamInputs,
  queryClient,
  reviewDialog,
  continueMove,
} from "./task-move-dialog-rig";

describe("task move setup and settings", () => {
  it("keeps the newer failed setup check after an older focus refresh succeeds", async () => {
    const finishes: Array<(result: boolean) => void> = [];
    harness.refreshDestinationSetup.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishes.push(resolve);
        }),
    );
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(finishes).toHaveLength(1));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(finishes).toHaveLength(2));

    finishes[1](false);
    await screen.findByText("We couldn’t check this move");
    await act(async () => {
      finishes[0](true);
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    });
    expect(screen.getByText("We couldn’t check this move")).toBeTruthy();
  });

  it.each([
    ["editable destination", true, false, true],
    ["viewer destination", false, false, false],
    ["transport read-only destination", true, true, false],
  ] as const)(
    "shows Connect now only for an editable destination: %s",
    async (_name, canEdit, transportReadOnly, visible) => {
      const currentInputs = harness.inputs;
      if (currentInputs === null || currentInputs.preview === null)
        throw new Error("expected loaded preview");
      harness.inputs = {
        ...currentInputs,
        destinationAccess: { canEdit, transportReadOnly },
        preview: {
          ...currentInputs.preview,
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
      const user = userEvent.setup();
      mount();
      await user.click(
        await screen.findByRole("button", { name: /To set up/ }),
      );
      const connectorButton = screen.queryByRole("button", {
        name: "Connect now",
      });
      expect(connectorButton !== null).toBe(visible);
    },
  );

  it("identifies missing setup and approvals without inline secret or OAuth controls", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    expect(await screen.findByText("Bot folders")).toBeTruthy();
    expect(screen.queryByLabelText(/Add secret/i)).toBeNull();
    expect(screen.queryByLabelText(/OAuth/i)).toBeNull();
    expect(screen.getByText("STRIPE_KEY")).toBeTruthy();
    expect(screen.getByText(/Bots ask for approval again/)).toBeTruthy();
  });

  it("shows a connected link separately from one that will pause", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move preview");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "linear",
            scopeLabel: "OPS Operations",
            outcome: "may_pause",
            keepsRunning: true,
            canConnectToPrevent: false,
          },
          {
            chatId: "c-api",
            provider: "linear",
            scopeLabel: "ENG Engineering",
            outcome: "will_pause",
            canConnectToPrevent: false,
          },
        ],
      },
    };
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(
      screen.getByText("Will pause. Set up again in Bot Settings."),
    ).toBeTruthy();
  });

  it("offers Slack setup from the open row while source checks run", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move preview");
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
          {
            chatId: "c-api",
            provider: "discord",
            scopeLabel: "#ops",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    harness.recheckingSources = true;
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    expect(screen.getByRole("button", { name: "Connect now" })).toBeTruthy();
  });

  it("opens team members from the CO_OWNER_OUTSIDE_TEAM remedy", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetAdmin = true;
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Open team members" }),
    );
    expect(useTaskMoveDialogStore.getState().reviews.has("task-1")).toBe(false);
    expect(harness.navigate).toHaveBeenCalledWith("members");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
  });

  it("opens team computer settings for the destination team", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetEditor = true;
    harness.inputs = {
      ...inputs,
      targets: [],
      preview: null,
    };
    mount();
    await userEvent.setup().click(
      await screen.findByRole("button", {
        name: "Connect a computer",
      }),
    );
    expect(harness.navigate).toHaveBeenCalledWith("members", "team-computers");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
  });

  it("takes a removed computer back to the owning team", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const root = { ...INPUTS.chats[0], ownerUserId: "env-previous" };
    harness.inputs = {
      ...INPUTS,
      sourceEnvironmentId: "env-previous",
      direction: "team-to-team",
      chats: [root],
      preview: {
        ...preview,
        blockingChats: [{ reason: "no-synced-copy", chatId: root.chatId }],
      },
    };
    harness.sourceCanEdit = true;
    harness.removedHostIds.add(root.hostId);
    mount();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Connect a computer" }));
    expect(harness.navigate).toHaveBeenCalledWith("members", "team-computers");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-previous",
    });
  });

  it("does not offer team members to an Editor or Sharing when that view is unreachable", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetEditor = true;
    harness.sharingReachable = false;
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        refusals: ["CO_OWNER_OUTSIDE_TEAM", "FEATURE_OFF"],
      },
    };
    mount();
    await screen.findByTestId("task-move-blocker");
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Sharing" })).toBeNull();
  });

  it("returns from Settings to the open setup row with its answer intact", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      sources: INPUTS.sources,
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
    const user = userEvent.setup();
    const view = mount();
    const savedAnswer = await screen.findByRole("radio", {
      name: /Move the saved copies/,
    });
    await user.click(savedAnswer);
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    expect(harness.navigate).toHaveBeenCalledWith("mcp-servers");
    harness.pathname = "/settings";
    view.rerender(reviewDialog());
    harness.pathname = "/";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const setup = await screen.findByRole("button", { name: /To set up/ });
    expect(setup.getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen
        .getByRole("radio", { name: /Move the saved copies/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() =>
      expect(harness.refreshDestinationSetup).toHaveBeenCalled(),
    );
  });

  it("purges suspended choices when Settings returns on another route or a new move replaces it", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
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
    const user = userEvent.setup();
    const view = mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    const draftKey = moveDraftKey("task-1", "env-acme");
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      true,
    );
    harness.pathname = "/settings";
    view.rerender(reviewDialog());
    harness.pathname = "/epics/task-2/chat";
    view.rerender(reviewDialog());
    expect(useTaskMoveDialogStore.getState().suspendedForConnectors).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      false,
    );
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-2",
      taskTitle: "Other task",
      environmentId: "env-other",
      teamName: "Other",
    });
    expect(useTaskMoveDialogStore.getState().suspendedForConnectors).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      false,
    );
  });

  it("resumes after a split-pane Settings tab closes on the same route", async () => {
    const inputs = outdatedTeamInputs();
    if (inputs.preview === null) throw new Error("expected move inputs");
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
    const user = userEvent.setup();
    const view = mount();
    const copy = { name: /Move Compare pool sizes as saved/ };
    await user.click(await screen.findByRole("checkbox", copy));
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    const tabs = useTabsStore.getState();
    useTabsStore.setState({
      ...tabs,
      activeItemId: "split-settings",
      items: [
        {
          kind: "split",
          id: "split-settings",
          left: { kind: "tab", ref: { kind: "epic", id: "task-1" } },
          right: { kind: "tab", ref: { kind: "settings", id: "settings" } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
    });
    view.rerender(reviewDialog());
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    const splitState = useTabsStore.getState();
    useTabsStore.setState({ ...splitState, items: [], activeItemId: null });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    expect(
      (await screen.findByRole("button", { name: /To set up/ })).getAttribute(
        "aria-expanded",
      ),
    ).toBe("true");
    expect(
      screen.getByRole("checkbox", copy).getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() =>
      expect(harness.refreshDestinationSetup).toHaveBeenCalled(),
    );
  });
});
