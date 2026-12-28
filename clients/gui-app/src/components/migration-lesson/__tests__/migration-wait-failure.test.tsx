import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  lessonSnapshot,
  openRigWithoutRecords,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import {
  defaultTask,
  listOf,
  openTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";

const EPOCH = "failure-epoch-1";
const NEXT_EPOCH = "failure-epoch-2";
const FINAL_EPOCH = "failure-epoch-3";
// The migration's Close action uses the same live strip as the tab header.
installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouter: () => ({
    state: {
      location: {
        pathname: `/epics/${useEpicCanvasStore.getState().tabsById["lesson-tab"]?.epicId}/lesson-tab`,
      },
    },
  }),
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

const FAILURE_CASES = [
  ["SOURCE", "This task couldn't be read.", true],
  ["BINDING", "This task changed while it was being updated.", true],
  ["OBJECT", "One of this task's files couldn't be loaded.", true],
  ["CHAT", "One of this task's conversations couldn't be moved.", true],
  ["PUBLISH", "The updated task couldn't be saved.", true],
  [
    "CONTENT_IN_NEW_TASK",
    "This task can't be opened. Its content is in a new task with the same name.",
    false,
  ],
  [
    "TOO_LARGE",
    "This task is too large to update right now. Nothing is lost, and it still opens in older versions.",
    false,
  ],
] as const;

const BINDING_COPY = "This task changed while it was being updated.";
const SOURCE_COPY = "This task couldn't be read.";

beforeEach(() => {
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  navigateMock.mockReset();
  useDesktopDialogStore.setState(useDesktopDialogStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useWhatsNewStore.getState().close();
});

/** The wait of a running migration. */
async function waiting() {
  const task = await openTask({
    ...defaultTask(),
    firstFrameIsMigration: true,
  });
  await task.saySnapshot({ state: "expected" }, EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  const window = task.windowNode();
  expect(window).not.toBeNull();
  expect(window?.getAttribute("data-layout")).toBe("banded");
  return { task, window };
}

async function failWith(reason: string) {
  const { task, window } = await waiting();
  await task.sendFrame(
    parsed({
      kind: "migrationFailed",
      authorityEpoch: EPOCH,
      epicId: task.epicId,
      reason,
    }),
  );
  return { task, window };
}

describe("migration failure window", () => {
  it.each(FAILURE_CASES)(
    "shows the reason and bottom-line reassurance for %s",
    async (code, reason, canRetry) => {
      const { task, window } = await failWith(code);
      expect(task.windowNode()).toBe(window);
      const description = screen.getByText(reason);
      const dialog = screen.getByRole("dialog", {
        name: "Migration didn't finish",
      });
      expect(dialog.getAttribute("aria-describedby")).toBe(description.id);
      const reassurance = screen.getByText("Your data is safe.");
      expect(reassurance.closest('[data-slot="dialog-footer"]')).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" }) !== null).toBe(
        canRetry,
      );
    },
  );

  it("leaves reassurance and Retry out when the content is on another computer", async () => {
    const { task, window } = await failWith("CONTENT_ON_OTHER_COMPUTER");
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByText(
        "This task can't be opened here. Open it on the computer where it was created.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Your data is safe.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("changes the full failure view when the content location becomes known", async () => {
    const { task, window } = await failWith("BINDING");
    expect(screen.getByText(BINDING_COPY)).not.toBeNull();
    expect(screen.getByText("Your data is safe.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();

    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: "failure-epoch-2",
        epicId: task.epicId,
        reason: "CONTENT_ON_OTHER_COMPUTER",
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByText(
        "This task can't be opened here. Open it on the computer where it was created.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Your data is safe.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("reports the whole failure text", async () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    await failWith("SOURCE");
    act(() => {
      screen.getByRole("button", { name: "Report issue" }).click();
    });
    expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject({
      title: "Migration didn't finish",
      message: SOURCE_COPY,
      code: null,
      source: "Task migration",
    });
  });

  it("keeps the wait on Prepare while Retry opens a new connection", async () => {
    const { task, window } = await failWith("SOURCE");
    await task.drop();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      task.transport.open();
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    expect(screen.getByText("Prepare")).not.toBeNull();
    expect(screen.queryByText(/\d+%/)).toBeNull();
  });

  it.each(["upload", "pending", "failure"] as const)(
    "closes during %s without asking the host",
    async (step) => {
      const task = await openTask({
        ...defaultTask(),
        firstFrameIsMigration: true,
      });
      await task.saySnapshot({ state: "expected" }, EPOCH, {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      });
      if (step === "pending") {
        await task.say({ state: "pending" }, NEXT_EPOCH);
      } else if (step === "failure") {
        await task.sendFrame(
          parsed({
            kind: "migrationFailed",
            authorityEpoch: EPOCH,
            epicId: task.epicId,
            reason: "SOURCE",
          }),
        );
      }

      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      task.leave();
      await waitFor(() => expect(task.windowNode()).toBeNull());
      expect(navigateMock).toHaveBeenCalledTimes(1);
      expect(task.closeCalls()).toHaveLength(0);
      expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
        "lesson-tab",
      );
    },
  );

  it("reopens during the upload, then opens the lesson after the move", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot({ state: "expected" }, EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 2, chunksTotal: 3 },
    });
    task.leave();
    task.comeBack();
    const firstReopenedWindow = task.windowNode();
    expect(firstReopenedWindow).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "Upload data 67%",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    task.leave();

    useEpicCanvasStore.setState({
      tabsById: {
        "lesson-tab": {
          tabId: "lesson-tab",
          epicId: task.epicId,
          name: "Task",
          surfaceMode: { kind: "epic" },
        },
      },
      openTabOrder: ["lesson-tab"],
      activeTabId: "lesson-tab",
    });
    task.comeBack();
    const reopenedWindow = task.windowNode();
    expect(reopenedWindow).not.toBeNull();
    expect(reopenedWindow?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "Upload data 67%",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    task.leave();

    const movedTask = await openTask({
      ...defaultTask(),
      listAnswer: () =>
        Promise.reject(new Error("The list is not complete yet")),
    });
    await movedTask.saySnapshot(
      { state: "due", migratedAt: 81, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await movedTask.deliverStateSnapshot(
      NEXT_EPOCH,
      "authorityEpochChanged",
      1,
    );
    await movedTask.waitForListFailure();
    expect(movedTask.windowNode()).toBeNull();

    movedTask.setListAnswer(() => Promise.resolve(listOf([])));
    await movedTask.refreshList();
    expect(movedTask.windowNode()).not.toBeNull();
    expect(movedTask.windowNode()?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
  });

  it("tells a screen reader of the failure and of a changed reason", async () => {
    const { task, window } = await waiting();
    if (window === null) throw new Error("wait window was not open");
    const spoken = within(window).getByRole("status");
    expect(spoken.textContent).toBe("");
    const fail = (reason: string, authorityEpoch: string) =>
      task.sendFrame(
        parsed({
          kind: "migrationFailed",
          authorityEpoch,
          epicId: task.epicId,
          reason,
        }),
      );

    await fail("SOURCE", EPOCH);
    expect(within(window).getByRole("status")).toBe(spoken);
    expect(spoken.textContent).toBe(`Migration didn't finish. ${SOURCE_COPY}`);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(within(window).getByRole("status")).toBe(spoken);
    expect(spoken.textContent).toBe("");

    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: EPOCH,
        epicId: task.epicId,
      }),
    );
    await fail("SOURCE", EPOCH);
    await fail("CONTENT_ON_OTHER_COMPUTER", NEXT_EPOCH);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(window).getByRole("status")).toBe(spoken);
    expect(spoken.textContent).toBe(
      "Migration didn't finish. This task can't be opened here. Open it on the computer where it was created.",
    );
  });

  it("returns to Prepare and then the lesson on failed-session Retry", async () => {
    const { task, window } = await failWith("SOURCE");
    const establishing = {
      kind: "establishing" as const,
      targetHostId: null,
      originalHostId: null,
      retry: vi.fn(),
      openOnOriginalHost: vi.fn(),
    };
    const retry = vi.fn(() => {
      task.renderAgain({ sessionPresentation: establishing });
    });
    task.renderAgain({
      sessionPresentation: {
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
        retry,
        openOnOriginalHost: vi.fn(),
      },
    });

    const expectPrepare = (): void => {
      expect(task.windowNode()).toBe(window);
      expect(screen.getByText("Prepare")).not.toBeNull();
      expect(screen.queryByText(/\d+%/)).toBeNull();
      expect(
        screen.queryByRole("heading", { name: "Migration didn't finish" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    };
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expectPrepare();

    task.renderAgain({
      sessionPresentation: {
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
        retry,
        openOnOriginalHost: vi.fn(),
      },
    });
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expectPrepare();

    // The deadline passed, and the replacement is still connecting.
    task.renderAgain({
      sessionPresentation: {
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
        retry,
        openOnOriginalHost: vi.fn(),
        successorPending: true,
      },
    });
    expectPrepare();

    const replacement = await openRigWithoutRecords(6);
    await act(async () => {
      replacement.transport.send({
        ...lessonSnapshot(undefined, NEXT_EPOCH, null),
        migration: {
          state: "running",
          progress: {
            phase: "prepare",
            chunksDone: 0,
            chunksTotal: 3,
          },
        },
      });
      await replacement.rig.handle.flush();
    });
    task.renderAgain({
      sessionHandle: replacement.rig.handle,
      sessionPresentation: null,
    });
    expect(replacement.rig.handle.store.getState().migration.status).toBe(
      "running",
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Prepare")).not.toBeNull();
    expect(screen.queryByText(/\d+%/)).toBeNull();

    await act(async () => {
      replacement.transport.send({
        ...lessonSnapshot(
          { state: "due", migratedAt: 85, hideForOtherTasks: "off" },
          FINAL_EPOCH,
          null,
        ),
        migration: null,
      });
      await replacement.rig.handle.flush();
      replacement.rig.deliverStateSnapshot(FINAL_EPOCH, "cold", 1);
      await replacement.rig.handle.flush();
    });
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
  });

  it("sends one Retry for two presses, and goes from Prepare to the lesson in the same window", async () => {
    const { task, window } = await failWith("SOURCE");
    const retry = screen.getByRole("button", { name: "Retry" });
    await act(async () => {
      retry.click();
      retry.click();
      await task.rig.handle.flush();
    });
    expect(task.retries()).toHaveLength(1);
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Prepare")).not.toBeNull();
    expect(screen.queryByText(/\d+%/)).toBeNull();

    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: EPOCH,
        epicId: task.epicId,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Prepare")).not.toBeNull();

    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: EPOCH,
        epicId: task.epicId,
        phase: "finalize",
        chunksDone: 3,
        chunksTotal: 3,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Finalize")).not.toBeNull();

    await task.saySnapshot(
      { state: "due", migratedAt: 83, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
  });

  it("returns to the failure with Retry in the same window when the Retry is refused", async () => {
    const { task, window } = await failWith("SOURCE");
    await act(async () => {
      screen.getByRole("button", { name: "Retry" }).click();
      await task.rig.handle.flush();
    });
    expect(screen.getByText("Prepare")).not.toBeNull();

    await act(async () => {
      task.retries()[0].refuse();
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
  });
});
