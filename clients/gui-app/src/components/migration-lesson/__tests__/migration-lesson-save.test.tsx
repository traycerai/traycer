import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { CloseMigrationWindowRow } from "@/components/settings/close-migration-window-row";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  EPOCH_ONE,
  EPOCH_TWO,
  FIRST_MIGRATED_AT,
  boxState,
  deferred,
  dueLesson,
  dueTask,
  taskWithChats,
  unknownChat,
} from "@/components/migration-lesson/test-support/due-lesson-task";
import {
  HOST_ID,
  defaultTask,
  listOf,
  openTask,
  runShortTimersForReal,
  saved,
  type CloseResponse,
  type ListResponse,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { lessonSnapshot } from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";

const settings = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useOptionalHostClient: () => settings.client };
});

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

beforeEach(() => {
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useWhatsNewStore.getState().close();
  resetNegotiatedManifests();
  settings.client = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function closeRefused(): Promise<CloseResponse> {
  return Promise.resolve({ outcome: "refused", reason: "not-saved" });
}

/** The row of General settings, on the computer and the query client of `task`. */
function showSettingsRow(task: OpenedTask) {
  recordNegotiatedHostMethods(HOST_ID, [
    ...BASE_COMPUTER_METHODS,
    "epic.closeMigrationLesson",
    "epic.migrationLessonSettings",
  ]);
  settings.client = task.hostClient;
  const { unmount } = render(
    <QueryClientProvider client={task.queryClient}>
      <CloseMigrationWindowRow />
    </QueryClientProvider>,
  );
  return {
    unmount,
    tick: () =>
      screen
        .queryByRole("switch", { name: "Close the migration window when done" })
        ?.getAttribute("data-state"),
  };
}

describe("the box and the save of the migration lesson", () => {
  it("keeps its place under the What's new dialog and closes it first", async () => {
    const bot = {
      ...unknownChat("tour bot", HOST_ID, 1),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask({
      ...taskWithChats([bot]),
      epicId: "migration-lesson-under-whats-new",
    });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 49, "unset"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const lesson = task.windowNode();
    if (lesson === null) throw new Error("migration lesson did not open");

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    const nowRows = within(screen.getByRole("group", { name: "Now" }));
    const botRow = nowRows.getByRole("button", { name: /tour bot/ });
    fireEvent.click(botRow);
    expect(boxState()).toBe("checked");
    expect(botRow.getAttribute("aria-pressed")).toBe("true");

    act(() => useWhatsNewStore.setState({ phase: "over-app" }));
    task.renderAgain({ tourOpen: true });
    const originalLesson = task.windowNode();
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "What's new" })).not.toBeNull(),
    );
    expect(originalLesson).toBe(lesson);
    expect(task.windowNode()).toBe(lesson);
    expect(
      within(lesson)
        .getByRole("checkbox", {
          name: "Auto-close on done in the future",
          hidden: true,
        })
        .getAttribute("data-state"),
    ).toBe("checked");
    expect(
      within(within(lesson).getByRole("group", { name: "Now", hidden: true }))
        .getByRole("button", { name: /tour bot/, hidden: true })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(task.closeCalls()).toHaveLength(0);

    fireEvent.keyDown(screen.getByRole("dialog", { name: "What's new" }), {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "What's new" })).toBeNull(),
    );
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(task.windowNode()).toBe(lesson);
    expect(task.closeCalls()).toHaveLength(0);

    fireEvent.keyDown(lesson, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
  });

  it("aborts a pending save when the task is replaced", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 31, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    const saveRequest = task.closeCalls().at(0);
    if (saveRequest === undefined)
      throw new Error("save request did not start");

    act(() => task.rig.handle.store.setState({ poolTaskStatus: "replace" }));
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(saveRequest.authority.abortSignal.aborted).toBe(true);
  });

  it("shows lost items after a due lesson has been saved", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.sendFrame({
      ...lessonSnapshot(
        dueLesson(FIRST_MIGRATED_AT + 33, "off"),
        EPOCH_ONE,
        null,
      ),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    listAnswer.resolve(listOf([]));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    task.setCloseAnswer(() => Promise.resolve(saved()));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    expect(screen.getByText("Lost document")).not.toBeNull();
  });

  it("closes the lesson when due becomes hidden, without saving a close", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT, "off");
    await task.say(
      {
        state: "hidden",
        lesson: { state: "due", migratedAt: FIRST_MIGRATED_AT },
      },
      EPOCH_ONE,
    );
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("sends off after a refused save when the box is turned off", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 36, "unset");
    const toastError = vi.spyOn(toast, "error");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    const refused = deferred<CloseResponse>();
    task.setCloseAnswer(() => refused.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    refused.resolve({ outcome: "refused", reason: "not-saved" });
    await waitFor(() =>
      expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull(),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    expect(boxState()).toBe("unchecked");

    task.setCloseAnswer(() => Promise.resolve(saved()));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(2));
    expect(task.closeCalls()[1]?.params).toMatchObject({
      hideForOtherTasks: "off",
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each(["rejected", "refused"] as const)(
    "says once when Escape cannot save that the lesson was seen (%s)",
    async (outcome) => {
      const migratedAt = FIRST_MIGRATED_AT + (outcome === "rejected" ? 64 : 65);
      const task = await dueTask(migratedAt, "off");
      const toastError = vi.spyOn(toast, "error");
      task.setCloseAnswer(() =>
        outcome === "rejected"
          ? Promise.reject(new Error("plain host failure"))
          : Promise.resolve({ outcome: "refused", reason: "not-saved" }),
      );

      const lesson = task.windowNode();
      if (lesson === null) throw new Error("migration lesson did not open");
      fireEvent.keyDown(lesson, { key: "Escape", code: "Escape" });
      expect(task.windowNode()).toBeNull();
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
      expect(toastError).toHaveBeenCalledWith(
        `Couldn't save that you've seen "What changed in this task". It will show once more.`,
      );
    },
  );

  it("aborts a pending save when the task is deleted", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 37, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    const saveRequest = task.closeCalls()[0];

    act(() =>
      task.rig.handle.store.setState({
        epicDeleted: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      }),
    );
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(saveRequest.authority.abortSignal.aborted).toBe(true);
  });

  it("shows each task's own lesson and box when it is in front", async () => {
    const first = await openTask({
      ...defaultTask(),
      epicId: "migration-lesson-first-task",
    });
    await first.waitForWholeList();
    await first.say(dueLesson(FIRST_MIGRATED_AT + 38, "unset"), EPOCH_ONE);
    await waitFor(() => expect(first.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    expect(boxState()).toBe("checked");
    first.leave();

    const second = await openTask({
      ...defaultTask(),
      epicId: "migration-lesson-second-task",
    });
    await second.waitForWholeList();
    await second.say(dueLesson(FIRST_MIGRATED_AT + 39, "off"), EPOCH_ONE);
    await waitFor(() => expect(second.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    expect(boxState()).toBe("checked");
    second.leave();

    first.comeBack();
    await waitFor(() => expect(first.windowNode()).not.toBeNull());
    expect(boxState()).toBe("checked");
    expect(first.closeCalls()).toHaveLength(0);
    expect(second.closeCalls()).toHaveLength(0);
  });

  it("keeps the same window and its box through a short disconnect", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 3, "unset");
    const original = task.windowNode();
    const checkbox = screen.getByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    fireEvent.click(checkbox);
    expect(boxState()).toBe("checked");
    await task.drop();
    expect(task.windowNode()).toBe(original);
    await task.reconnect({ state: "pending" }, EPOCH_TWO);
    expect(task.windowNode()).toBe(original);
    await task.reconnect(dueLesson(FIRST_MIGRATED_AT + 3, "unset"), EPOCH_TWO);
    expect(task.windowNode()).toBe(original);
    expect(boxState()).toBe("checked");
  });

  it("keeps the window and its box while the app rebuilds the connection", async () => {
    const migratedAt = FIRST_MIGRATED_AT + 31;
    const task = await dueTask(migratedAt, "unset");
    const original = task.windowNode();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    expect(boxState()).toBe("checked");

    await act(async () => {
      task.rig.handle.requestFreshSnapshot();
      await task.rig.handle.flush();
    });
    expect(task.rig.handle.store.getState().lesson).toBeNull();
    expect(task.rig.handle.store.getState().hasCurrentStatusSnapshot).toBe(
      false,
    );
    expect(task.windowNode()).toBe(original);
    expect(boxState()).toBe("checked");

    await act(async () => {
      task.rig.openStateLaneSocket();
      task.transport.open();
      await task.rig.handle.flush();
    });
    await act(async () => {
      task.transport.send(
        lessonSnapshot(dueLesson(migratedAt, "unset"), EPOCH_ONE, null),
      );
      task.rig.deliverStateSnapshot(EPOCH_ONE, "cold", 1);
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(original);
    expect(boxState()).toBe("checked");
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("starts a new visit with an empty box and no lit row for another migratedAt", async () => {
    const chat = unknownChat("new chat", HOST_ID, 1000);
    const task = await openTask(taskWithChats([chat]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 6, "unset"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    const chatRow = screen.getByRole("button", { name: /new chat/ });
    fireEvent.click(chatRow);
    expect(chatRow.getAttribute("aria-pressed")).toBe("true");

    await task.say(dueLesson(FIRST_MIGRATED_AT + 7, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    expect(
      screen
        .getByRole("button", { name: /new chat/ })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("sets its tick once and keeps it when a later due word changes the saved tick", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 8, "unset");
    expect(boxState()).toBe("unchecked");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    await task.say(dueLesson(FIRST_MIGRATED_AT + 8, "off"), EPOCH_ONE);
    expect(boxState()).toBe("checked");
  });

  it("ignores the late first answer while the second save is still pending", async () => {
    const task = await openTask({
      ...defaultTask(),
      ignoreCloseAbort: true,
    });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 10, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const lateFirst = deferred<CloseResponse>();
    const second = deferred<CloseResponse>();
    const firstRequestStarted = deferred<void>();
    const secondRequestStarted = deferred<void>();
    const firstAnswerReturned = deferred<void>();
    const secondAnswerReturned = deferred<void>();
    let press = 0;
    task.setCloseAnswer(() => {
      press += 1;
      if (press === 1) {
        firstRequestStarted.resolve(undefined);
        return lateFirst.promise.then((answer) => {
          firstAnswerReturned.resolve(undefined);
          return answer;
        });
      }
      secondRequestStarted.resolve(undefined);
      return second.promise.then((answer) => {
        secondAnswerReturned.resolve(undefined);
        return answer;
      });
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await firstRequestStarted.promise;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull();
    const retryButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Continue",
    });
    expect(retryButton.disabled).toBe(false);
    fireEvent.click(retryButton);
    lateFirst.resolve(saved());
    await act(async () => firstAnswerReturned.promise);
    await secondRequestStarted.promise;
    expect(task.closeCalls()).toHaveLength(2);
    expect(task.windowNode()).not.toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue" })
        .disabled,
    ).toBe(true);
    second.resolve(saved());
    await act(async () => secondAnswerReturned.promise);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(2);
  });

  it("disables Continue while one request is on its way", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 11, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    const button = screen.getByRole("button", { name: "Continue" });
    fireEvent.click(button);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    answer.resolve(saved());
    await waitFor(() => expect(task.windowNode()).toBeNull());
  });

  it("always writes the current box value with Continue", async () => {
    const cases = [
      {
        tick: "unset",
        ticks: false,
        expected: "off",
        migratedAt: FIRST_MIGRATED_AT + 25,
      },
      {
        tick: "off",
        ticks: false,
        expected: "off",
        migratedAt: FIRST_MIGRATED_AT + 26,
      },
      {
        tick: "unset",
        ticks: true,
        expected: "on",
        migratedAt: FIRST_MIGRATED_AT + 63,
      },
    ] as const;
    for (const { tick, ticks, expected, migratedAt } of cases) {
      const task = await dueTask(migratedAt, tick);
      if (ticks) {
        fireEvent.click(
          screen.getByRole("checkbox", {
            name: "Auto-close on done in the future",
          }),
        );
      }
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
      expect(task.closeCalls()[0]?.params).toEqual({
        epicId: task.epicId,
        migratedAt,
        hideForOtherTasks: expected,
      });
      await waitFor(() => expect(task.windowNode()).toBeNull());
      task.leave();
    }
  });

  it("disables the box during save and enables it again after refusal", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 27, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const checkbox = screen.getByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    expect((checkbox as HTMLButtonElement).disabled).toBe(true);
    answer.resolve({ outcome: "refused", reason: "not-saved" });
    await waitFor(() =>
      expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull(),
    );
    expect((checkbox as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(checkbox);
    expect(boxState()).toBe("checked");
  });

  it("Escape closes immediately without starting another request during a save", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 28, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    fireEvent.keyDown(task.windowNode() as HTMLElement, {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(1);
    answer.resolve(saved());
  });

  it("does not close on Escape outside the task or a click beside the lesson", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 29, "off");
    const outside = screen.getByTestId("outside-app-control");
    act(() => outside.focus());
    fireEvent.keyDown(outside, { key: "Escape", code: "Escape" });
    fireEvent.click(screen.getByTestId("beside-window-textarea"));
    expect(task.windowNode()).not.toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it.each([
    { tick: "unset", state: "unchecked", migratedAt: FIRST_MIGRATED_AT + 12 },
    { tick: "off", state: "unchecked", migratedAt: FIRST_MIGRATED_AT + 13 },
  ] as const)("Escape saves seen with the $tick box", async (row) => {
    const { tick, state, migratedAt } = row;
    const task = await dueTask(migratedAt, tick);
    expect(boxState()).toBe(state);
    fireEvent.keyDown(task.windowNode() as HTMLElement, {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(1);
    expect(task.closeCalls()[0]?.params).toEqual({
      epicId: task.epicId,
      migratedAt,
    });
  });

  it("keeps its tick and lit row when the task leaves the front and comes back", async () => {
    const chat = unknownChat("remembered chat", HOST_ID, 1000);
    const task = await openTask(taskWithChats([chat]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 14, "unset"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const checkbox = screen.getByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    expect(boxState()).toBe("unchecked");
    fireEvent.click(checkbox);
    const chatRow = screen.getByRole("button", { name: /remembered chat/ });
    fireEvent.click(chatRow);
    expect(chatRow.getAttribute("aria-pressed")).toBe("true");
    task.leave();
    task.comeBack();
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("checked");
    expect(
      screen
        .getByRole("button", { name: /remembered chat/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it.each([
    ["refused", () => closeRefused()],
    ["thrown error", () => Promise.reject(new Error("close failed"))],
  ])(
    "keeps the window with Close after a %s, and Close sends nothing more",
    async (_kind, answer) => {
      const migratedAt = FIRST_MIGRATED_AT + (_kind === "refused" ? 9 : 22);
      const task = await dueTask(migratedAt, "unset");
      task.setCloseAnswer(answer);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() =>
        expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull(),
      );
      const beforeClose = task.closeCalls().length;
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(task.closeCalls()).toHaveLength(beforeClose);
      expect(task.windowNode()).toBeNull();
    },
  );

  it.each([
    ["mounted", FIRST_MIGRATED_AT + 60],
    ["closed", FIRST_MIGRATED_AT + 62],
  ] as const)(
    "shows the tick of a saved Continue in a Settings row that is %s meanwhile",
    async (row, migratedAt) => {
      const task = await dueTask(migratedAt, "off");
      let savedTick: "on" | "off" = "off";
      task.setSettingsAnswer(() => ({
        outcome: "answered",
        hasMigratedTask: true,
        hideForOtherTasks: savedTick,
      }));
      const settingsRow = showSettingsRow(task);
      await waitFor(() => expect(settingsRow.tick()).toBe("unchecked"));
      if (row === "closed") settingsRow.unmount();
      expect(task.settingsCalls()).toBe(1);

      task.setCloseAnswer(() => {
        savedTick = "on";
        return Promise.resolve(saved());
      });
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Auto-close on done in the future",
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(task.windowNode()).toBeNull());

      const seen = row === "closed" ? showSettingsRow(task) : settingsRow;
      await waitFor(() => expect(seen.tick()).toBe("checked"));
      expect(task.settingsCalls()).toBe(2);
    },
  );

  it("does not read the Settings row again after a refused close", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 61, "off");
    const settingsRow = showSettingsRow(task);
    await waitFor(() => expect(settingsRow.tick()).toBe("unchecked"));
    task.setCloseAnswer(closeRefused);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("alert");
    expect(task.queryClient.isFetching()).toBe(0);
    expect(task.settingsCalls()).toBe(1);
  });
});
