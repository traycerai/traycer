import { TASK_MOVE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/task-move";
import { toast as notification } from "sonner";
import { rememberedMove } from "@/stores/task-move/task-move-window";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  moveDraftKey,
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import { INITIAL_MOVE_CHOICES } from "@/lib/task-move/task-move-facts";
import { INPUTS, baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  TaskMoveDialogHost,
  harness,
  mount,
  outdatedTeamInputs,
  queryClient,
  reviewDialog,
} from "./task-move-dialog-rig";

describe("task move setup, refusals and start", () => {
  it("keeps the newer failed setup check after an older focus refresh succeeds", async () => {
    const finishes: Array<(result: boolean) => void> = [];
    harness.refreshDestinationSetup.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishes.push(resolve);
        }),
    );
    harness.inputs = INPUTS;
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
      sources: INPUTS.sources,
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

  it("shows a definite start refusal as a blocked screen with only Close", async () => {
    const user = userEvent.setup();
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start")
        return Promise.resolve({ kind: "refused", code: "NOT_OWNER" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toContain("Only the owner can move it");
    expect(screen.queryByTestId("task-move-overview")).toBeNull();
    expect(screen.queryByTestId("task-move-choices-left")).toBeNull();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(
      Array.from(
        screen
          .getByRole("dialog")
          .querySelectorAll('[data-slot="dialog-footer"] button'),
        (button) => button.textContent.trim(),
      ),
    ).toEqual(["Close"]);
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(useTaskMoveSetupStore.getState().records.size).toBe(0);
  });

  it("replaces a stale TASK_MOVING start refusal with a fresh move read", async () => {
    const user = userEvent.setup();
    let starts = 0;
    let reads = 0;
    const laterRead = Promise.withResolvers<unknown>();
    let deferRead = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "get") {
        reads += 1;
        if (deferRead) return laterRead.promise;
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      }
      if (call.op === "start" && starts++ === 0)
        return Promise.resolve({ kind: "refused", code: "TASK_MOVING" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const view = mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    const beforeReads = reads;
    const beforePreviews = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() => expect(reads).toBeGreaterThan(beforeReads));
    await waitFor(() =>
      expect(screen.queryByTestId("task-move-blocker")).toBeNull(),
    );
    expect(screen.getByTestId("task-move-overview")).toBeTruthy();
    expect(
      harness.taskMove.mock.calls.filter(([call]) => call.op === "preview"),
    ).toHaveLength(beforePreviews);
    deferRead = true;
    const start = screen.getByTestId("task-move-start");
    start.focus();
    const poll = queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.moves(),
      type: "active",
    });
    await waitFor(() => expect(reads).toBeGreaterThan(beforeReads + 1));
    view.rerender(reviewDialog());
    expect(start.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(start);
    await user.keyboard("{Enter} ");
    await user.click(start);
    expect(document.activeElement).toBe(start);
    expect(starts).toBe(1);
    laterRead.resolve({ kind: "move", move: null, startsAllowed: false });
    await poll;
    expect(await screen.findByTestId("task-move-blocker")).toBeTruthy();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
  });

  it("replaces a stale CHAT_NOT_MOVABLE refusal with the private bot found in a fresh preview", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    const preview = inputs.preview;
    let starts = 0;
    const laterPreview = Promise.withResolvers<unknown>();
    let deferPreview = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview") {
        if (deferPreview) return laterPreview.promise;
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      }
      if (call.op === "start" && starts++ === 0) {
        harness.inputs = {
          ...inputs,
          preview: {
            ...preview,
            blockingChats: [
              {
                chatId: "c-scratch",
                reason: "too-large",
                historyBytes: 214_000_000,
              },
            ],
          },
        };
        return Promise.resolve({ kind: "refused", code: "CHAT_NOT_MOVABLE" });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const view = mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const privateChoice = screen.getByRole("checkbox", {
      name: /Flame graph scratch/,
    });
    await user.click(privateChoice);
    const start = screen.getByTestId("task-move-start");
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    const previewsBefore = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(start);
    expect(await screen.findByText(/has too much history/)).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toHaveProperty("disabled", false);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore),
    );
    deferPreview = true;
    const retry = queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.previews(),
      type: "active",
    });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore + 1),
    );
    view.rerender(reviewDialog());
    expect(screen.queryByTestId("task-move-blocker")).toBeNull();
    laterPreview.resolve({ kind: "preview", preview: harness.inputs?.preview });
    await retry;
    expect(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toBeTruthy();
  });

  it("rechecks a blocked reason and keeps the review answers", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        refusals: ["CO_OWNER_OUTSIDE_TEAM", "UNKNOWN"],
      },
    };
    const preservedChoices = {
      ...INITIAL_MOVE_CHOICES,
      privateTicked: new Set(["c-scratch"]),
    };
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", "env-acme"), preservedChoices);
    mount();
    expect(await screen.findByTestId("task-move-blocker")).toBeTruthy();
    expect(screen.getByTestId("task-move-blocker").textContent).toContain(
      "isn’t in Acme Platform",
    );
    expect(screen.queryByText("The task can’t move right now")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull();
    const before = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["UNKNOWN"] },
    };
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("The task can’t move right now");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Check again" }),
      ).toHaveProperty("disabled", false),
    );
    harness.inputs = inputs;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByRole("combobox", { name: "Computer" });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(before),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(2);
    const preview = harness.taskMove.mock.calls
      .filter(([call]) => call.op === "preview")
      .at(-1)?.[0];
    expect(
      preview?.op === "preview" ? preview.body.plan.privateChatIds : [],
    ).toContain("c-scratch");
  });

  it("keeps an editable size refusal in review until the new preview passes", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const [bot, , , privateBot] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        bot,
        ...Array.from({ length: 999 }, (_, i) => ({
          ...bot,
          chatId: `child-${String(i)}`,
          parentChatId: bot.chatId,
        })),
        privateBot,
      ],
    };
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview")
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      const full = call.body.plan.privateChatIds.includes(privateBot.chatId);
      return Promise.resolve({
        kind: "preview",
        preview: { ...preview, refusals: full ? ["TOO_MANY_CHATS"] : [] },
      });
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const toggle = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await user.click(toggle());
    await screen.findByText(/A move can take 1,000 chats/);
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(toggle());
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it("waits for critical reads before showing any blocked remedy", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    harness.targetAdmin = true;
    harness.readsLoading = true;
    const view = mount();
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
    harness.readsLoading = false;
    view.rerender(reviewDialog());
    await screen.findByTestId("task-move-blocker");
    expect(
      screen.getByRole("button", { name: "Open team members" }),
    ).toBeTruthy();
    harness.refreshDestinationSetup.mockResolvedValue(false);
    harness.inputs = inputs;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("We couldn’t check this move");
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
  });

  it("coalesces overlapping Check again presses while critical reads refresh", async () => {
    let finish: (result: boolean) => void = () => undefined;
    const gate = {
      promise: new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    };
    harness.refreshDestinationSetup.mockReturnValue(gate.promise);
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    const user = userEvent.setup();
    mount();
    const checkAgain = await screen.findByRole("button", {
      name: "Check again",
    });
    await user.click(checkAgain);
    expect(document.activeElement).toBe(checkAgain);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(checkAgain);
    expect(harness.refreshDestinationSetup).toHaveBeenCalledOnce();
    finish(true);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-disabled")).toBe("false"),
    );
  });

  it.each([
    ["TARGET_HOST_INVALID", /can’t be used/, "TARGET_HOST_INVALID"],
    ["on-target-computer", /already runs on/, "CHAT_NOT_MOVABLE"],
    ["on-target-computer alone", /already runs on/, null],
  ] as const)(
    "keeps %s fixable at Computer with a disabled Move",
    async (code, expected, refusal) => {
      const inputs = harness.inputs;
      if (inputs === null || inputs.preview === null)
        throw new Error("expected loaded move inputs");
      harness.inputs = {
        ...inputs,
        preview: {
          ...inputs.preview,
          refusals: refusal === null ? [] : [refusal],
          blockingChats:
            code !== "TARGET_HOST_INVALID"
              ? [{ chatId: "c-api", reason: "on-target-computer" }]
              : [],
        },
      };
      mount();
      const computer = await screen.findByRole("combobox", {
        name: "Computer",
      });
      const describedBy = computer.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      const error = document.getElementById(describedBy ?? "");
      expect(error?.textContent).toMatch(expected);
      expect(screen.queryByTestId("task-move-blocker")).toBeNull();
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        true,
      );
    },
  );

  it("locks Close while starting and keeps setup pending after a transport failure", async () => {
    const user = userEvent.setup();
    let failStart: (error: Error) => void = () => undefined;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start") {
        return new Promise((_resolve, reject) => {
          failStart = reject;
        });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    expect(
      useTaskMoveDialogStore.getState().reviews.get("task-1"),
    ).toMatchObject({
      viewerId: "user-me",
      taskId: "task-1",
      taskTitle: "Checkout latency",
      facts: { direction: "personal-to-team" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(useTaskMoveSetupStore.getState().records.size).toBe(1);
    failStart(new Error("network down"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(useTaskMoveSetupStore.getState().records.size).toBe(1);
  });

  it("shows another active move and opens it without claiming it as this start", async () => {
    const user = userEvent.setup();
    const otherMoveId = "move-from-another-viewer";
    mount();
    await screen.findByRole("combobox", { name: "Computer" });
    act(() => {
      useTaskMoveDialogStore
        .getState()
        .setMoveHidden("task-1", otherMoveId, true);
      queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
        kind: "move",
        move: baseMove({ moveId: otherMoveId }),
        startsAllowed: false,
      });
    });
    await screen.findByText("It’s already moving");
    await user.click(screen.getByRole("button", { name: "Show the move" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
    expect(
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", otherMoveId)),
    ).toBe(false);
  });

  it("rechecks a blocker before a successful start hands off to progress once", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (!inputs?.preview) throw new Error("expected a preview");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    harness.pathname = "/settings";
    let started: TaskMove | null = null;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview,
        });
      if (call.op === "start") started = baseMove({ moveId: call.body.moveId });
      return Promise.resolve({
        kind: "move",
        move: started,
        startsAllowed: !started,
      });
    });
    mount();
    await screen.findByTestId("task-move-blocker");
    harness.inputs = inputs;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      harness.taskMove.mock.calls.filter(([call]) => call.op === "start"),
    ).toHaveLength(1);
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
      viewerId: "user-me",
      teamName: "Acme Platform",
    });
  });

  it("hands off a polled start once from outside the task and keeps it hidden", async () => {
    const user = userEvent.setup();
    const startAnswer = Promise.withResolvers<unknown>();
    let observedMove: TaskMove | null = null;
    harness.pathname = "/settings";
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "get")
        return Promise.resolve({
          kind: "move",
          move: observedMove,
          startsAllowed: true,
        });
      if (call.op === "start") return startAnswer.promise;
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.some(([call]) => call.op === "start"),
      ).toBe(true),
    );
    expect(
      useTaskMoveDialogStore.getState().reviews.get("task-1"),
    ).toMatchObject({
      viewerId: "user-me",
      taskId: "task-1",
      taskTitle: "Checkout latency",
    });

    const start = harness.taskMove.mock.calls.find(
      ([call]) => call.op === "start",
    )?.[0];
    if (start?.op !== "start") throw new Error("Expected a start");
    const { moveId } = start.body;
    observedMove = baseMove({ moveId });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
      moveId,
      viewerId: "user-me",
    });
    act(() =>
      useTaskMoveDialogStore.getState().setMoveHidden("task-1", moveId, true),
    );
    startAnswer.resolve({
      kind: "move",
      move: observedMove,
      startsAllowed: false,
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", moveId)),
    ).toBe(true);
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
      name: /Move Compare pool sizes as saved/,
    });
    await user.click(savedAnswer);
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
    expect(
      screen
        .getByRole("radio", { name: /Move Compare pool sizes as saved/ })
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

it.each(["lost", "refused"])(
  "ignores a late %s answer after a poll shows success",
  async (outcome) => {
    const spy = vi.spyOn(notification, "error").mockClear();
    const pending = Promise.withResolvers<unknown>();
    let current: TaskMove | null = null;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview,
        });
      if (call.op === "start") return pending.promise;
      return Promise.resolve({
        kind: "move",
        move: current,
        startsAllowed: true,
      });
    });
    mount();
    const user = userEvent.setup();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const id = rememberedMove("user-me", "task-1") ?? "";
    expect(id).toBeTruthy();
    current = baseMove({ moveId: id, state: "done", endReason: "moved" });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    if (outcome === "lost") pending.reject(new Error("late transport error"));
    else pending.resolve({ kind: "refused", code: "ADMIN_REQUIRED" });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  },
);
it("a failed refresh then a successful empty read retires the failed start", async () => {
  const pending = Promise.withResolvers<unknown>();
  let failRead = false;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: harness.inputs?.preview,
      });
    if (call.op === "start") return pending.promise;
    if (failRead) return Promise.reject(new Error("offline"));
    return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
  });
  mount();
  const user = userEvent.setup();
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByTestId("task-move-start"));
  expect(rememberedMove("user-me", "task-1")).toBeTruthy();
  failRead = true;
  pending.reject(new Error("offline"));
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
  failRead = false;
  const key = taskMoveQueryKeys.move("user-me", "task-1");
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: key });
  });
  clock.mockRestore();
  expect(queryClient.getQueryState(key)?.status).toBe("success");
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect([
    useTaskMoveDialogStore.getState().reviews.size,
    rememberedMove("user-me", "task-1"),
  ]).toEqual([0, null]);
});
it("preserve B when A start returns after B and verification fails", async () => {
  const pending = Promise.withResolvers<unknown>();
  let current: TaskMove | null = null;
  let offline = false;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: harness.inputs?.preview,
      });
    if (call.op === "start") return pending.promise;
    if (offline) return Promise.reject(new Error("offline"));
    return Promise.resolve({
      kind: "move",
      move: current,
      startsAllowed: true,
    });
  });
  mount();
  const user = userEvent.setup();
  const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByTestId("task-move-start"));
  const id = rememberedMove("user-me", "task-1") ?? "";
  expect(id).toBeTruthy();
  current = baseMove({ moveId: id, state: "done", endReason: "moved" });
  await queryClient.refetchQueries({ queryKey });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  current = baseMove({
    moveId: crypto.randomUUID(),
    state: "done",
    endReason: "moved",
  });
  await queryClient.refetchQueries({ queryKey });
  expect(queryClient.getQueryData(queryKey)).toMatchObject({ move: current });
  offline = true;
  pending.resolve({
    kind: "move",
    move: baseMove({ moveId: id }),
    startsAllowed: false,
  });
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(queryClient.getQueryData(queryKey)).toMatchObject({ move: current });
});

it("ignores a read begun before losing the start reply", async () => {
  const overlap = Promise.withResolvers<unknown>();
  const start = Promise.withResolvers<unknown>();
  const key = taskMoveQueryKeys.move("user-me", "task-1");
  let reads = 0;
  let id = "";
  const spy = vi.spyOn(notification, "error").mockClear();
  harness.taskMove.mockImplementation(async (call) => {
    if (call.op === "preview")
      return { kind: "preview", preview: harness.inputs?.preview };
    if (call.op === "start") {
      id = call.body.moveId;
      return start.promise;
    }
    reads++;
    if (reads === 1) return { kind: "move", move: null, startsAllowed: true };
    if (reads === 2) return overlap.promise;
    return {
      kind: "move",
      move: baseMove({ moveId: id, state: "done", endReason: "moved" }),
      startsAllowed: true,
    };
  });
  mount();
  const user = userEvent.setup();
  const btn = await screen.findByTestId("task-move-start");
  await waitFor(() => expect(btn).toHaveProperty("disabled", false));
  await user.click(btn);
  await waitFor(() => expect(id).toBeTruthy());
  expect(reads).toBe(1);
  const concurrent = queryClient.resetQueries({ queryKey: key, exact: true });
  expect(reads).toBe(2);
  start.reject(new Error("lost"));
  await act(async () => {
    await Promise.resolve();
  });
  overlap.resolve({ kind: "move", move: null, startsAllowed: true });
  await concurrent;
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});

it.each([
  "previous-done",
  "unavailable",
  "refusal",
  "delayed-verification",
  "unknown-previous",
] as const)("settles a lost start with %s", async (mode) => {
  const spy = vi.spyOn(notification, "error").mockClear();
  const prev = baseMove({
    moveId: crypto.randomUUID(),
    state: "done",
    endReason: "moved",
  });
  let stage = "initial";
  const fresh = Promise.withResolvers<unknown>();
  const old = mode === "previous-done" ? prev : null;
  const read = { kind: "move", move: old, startsAllowed: true };
  harness.taskMove.mockImplementation(async (call) => {
    if (call.op === "preview")
      return { kind: "preview", preview: harness.inputs?.preview };
    if (call.op === "start") {
      stage = "verify";
      throw new Error("network");
    }
    if (stage === "verify") {
      if (mode === "unavailable") throw new Error("offline");
      if (mode === "delayed-verification") return fresh.promise;
      if (mode === "unknown-previous") return { ...read, move: prev };
      if (mode === "refusal") return { kind: "refused", code: "NOT_OWNER" };
    }
    return read;
  });
  mount();
  const user = userEvent.setup();
  const start = () => screen.getByTestId("task-move-start");
  await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  await user.click(start());
  await waitFor(() => expect(stage).toBe("verify"));
  if (mode === "delayed-verification") {
    try {
      await waitFor(() =>
        expect(screen.getByRole("dialog").textContent).toContain(
          "This move couldn't be checked",
        ),
      );
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      fresh.resolve(read);
      spy.mockRestore();
    }
    return;
  }
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  if (mode === "unavailable") {
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "This move couldn't be checked",
      ),
    );
    expect(spy).not.toHaveBeenCalled();
    stage = "recover";
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
  }
  if (mode === "refusal") {
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "Only the owner",
      ),
    );
    expect(screen.queryByTestId("task-move-start")).toBeNull();
  } else {
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "This move couldn't be checked",
      ),
    );
    expect(start()).toHaveProperty("disabled", true);
    expect(spy).not.toHaveBeenCalled();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
    clock.mockRestore();
    if (mode === "unknown-previous") {
      expect(notification.getToasts()).toContainEqual(
        expect.objectContaining({
          title: "We couldn't confirm this move. Check the task.",
        }),
      );
    } else {
      expect(spy).toHaveBeenCalledWith("Couldn't start the move. Try again.");
    }
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
    expect(spy).toHaveBeenCalledTimes(mode === "unknown-previous" ? 0 : 1);
  }
  spy.mockRestore();
});
