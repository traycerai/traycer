import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import type { EpicConversionLoss } from "@traycer/protocol/host/epic/status-subscribe";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { ChatMigrationSlice } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  lessonSnapshot,
  lessonSync,
  openRigWithoutRecordsOfTask,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import {
  defaultTask,
  HOST_ID,
  listOf,
  openTask,
  type ListResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";

const FIRST_EPOCH = "lesson-epoch-1";
const NEXT_EPOCH = "lesson-epoch-2";
const MIGRATED_AT = 42;
const NEXT_MIGRATED_AT = 43;

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouter: () => null,
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

function deferred<T>() {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred promise was not initialized");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function running(phase: "prepare" | "upload" | "finalize") {
  return {
    state: "running",
    progress: {
      phase,
      chunksDone: phase === "upload" ? 1 : 0,
      chunksTotal: 3,
    },
  } as const;
}

function syncWithLoss(
  epoch: string,
  conversionLoss: EpicConversionLoss,
): StreamFrameEnvelope {
  return { ...lessonSync(undefined, epoch), conversionLoss };
}

beforeEach(() => {
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  navigateMock.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the migration wait window", () => {
  it("closes the small window when a migration settles without a word", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    const smallWindow = task.windowNode();
    expect(smallWindow).not.toBeNull();
    expect(smallWindow?.getAttribute("data-layout")).toBeNull();
    expect(screen.getByText("33%")).not.toBeNull();

    await task.saySnapshot(undefined, NEXT_EPOCH, null);
    expect(task.windowNode()).toBeNull();
  });

  it("grows the same window when expected arrives during the upload", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBeNull();
    expect(screen.getByText("33%")).not.toBeNull();

    await task.saySnapshot(
      { state: "expected" },
      NEXT_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "Upload data 33%",
    );
  });

  it("stays small until the first-launch window closes during upload", async () => {
    act(() => useWhatsNewStore.setState({ phase: "launch" }));
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBeNull();
    expect(screen.getByText("33%")).not.toBeNull();

    act(() => useWhatsNewStore.getState().close());
    task.renderAgain({});
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "Upload data 33%",
    );
  });

  it("keeps the wait when the tour opens over the task", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");

    act(() => useWhatsNewStore.setState({ phase: "over-app" }));
    task.renderAgain({ tourOpen: true });
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "What's new" })).not.toBeNull(),
    );
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");
  });

  it("opens the lesson after first-launch closes only after due", async () => {
    act(() => useWhatsNewStore.setState({ phase: "launch" }));
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()?.getAttribute("data-layout")).toBeNull();

    await task.saySnapshot(
      { state: "due", migratedAt: 48, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBeNull();

    act(() => useWhatsNewStore.getState().close());
    task.renderAgain({});
    expect(task.windowNode()).not.toBeNull();
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
  });

  it("keeps one element from expected through the lesson", async () => {
    let migrationEnded = false;
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () =>
        migrationEnded
          ? Promise.resolve(listOf([]))
          : Promise.reject(new Error("The task is still migrating")),
    });
    const firstDraws: {
      readonly node: Element;
      readonly layout: string | null;
    }[] = [];
    const observer = new MutationObserver(() => {
      const node = document.querySelector(
        '[data-testid="epic-migration-modal"]',
      );
      if (node?.getAttribute("data-state") === "open") {
        firstDraws.push({ node, layout: node.getAttribute("data-layout") });
      }
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-layout", "data-state"],
      childList: true,
      subtree: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("prepare"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();
    await waitFor(() => expect(firstDraws.length).toBeGreaterThan(0));
    expect(firstDraws.every((draw) => draw.node === window)).toBe(true);
    expect(firstDraws.every((draw) => draw.layout === "banded")).toBe(true);
    observer.disconnect();
    expect(screen.getByText("Prepare")).not.toBeNull();

    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: FIRST_EPOCH,
        phase: "upload",
        chunksDone: 1,
        chunksTotal: 3,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("33%")).not.toBeNull();

    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: FIRST_EPOCH,
        phase: "finalize",
        chunksDone: 3,
        chunksTotal: 3,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Finalize")).not.toBeNull();

    migrationEnded = true;
    await task.say(
      {
        state: "due",
        migratedAt: NEXT_MIGRATED_AT,
        hideForOtherTasks: "off",
      },
      NEXT_EPOCH,
    );
    expect(task.windowNode()).toBe(window);
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    expect(task.rig.handle.store.getState().migration.status).toBe("idle");
    await task.refreshList();
    await waitFor(() => expect(task.windowNode()).toBe(window));
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).not.toBeNull();
    expect(task.closeCalls()).toHaveLength(0);

    await task.drop();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    await task.reconnect(
      {
        state: "due",
        migratedAt: NEXT_MIGRATED_AT,
        hideForOtherTasks: "off",
      },
      NEXT_EPOCH,
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();

    act(() => {
      screen.getByRole("button", { name: "Continue" }).click();
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(1);
  });

  it("keeps the wait at Finalize until the current list arrives", async () => {
    const answer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.waitForWholeList();
    task.setListAnswer(() => answer.promise);
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("finalize"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();

    await task.say(
      { state: "due", migratedAt: MIGRATED_AT, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Finalize")).not.toBeNull();

    await task.refreshListRequest();
    expect(task.windowNode()).toBe(window);
    answer.resolve(listOf([]));
    await task.waitForWholeList();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull(),
    );
    expect(task.windowNode()).toBe(window);
  });

  it("keeps the same wait through a new authority epoch before pending settles", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();

    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    await task.say({ state: "pending" }, NEXT_EPOCH);
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "Upload data 33%",
    );
    expect(task.windowNode()).toBe(window);
  });

  it("shows the lost connection during the upload without replacing the window", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBe("banded");

    await task.drop();
    expect(task.windowNode()).toBe(window);
    expect(task.rig.handle.store.getState().snapshotLoaded).toBe(false);
    expect(task.rig.handle.store.getState().controlTransportStatus).toBe(
      "reconnecting",
    );
    expect(screen.getByText("Waiting for a connection")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).not.toBeNull();
  });

  it("shows the lost connection during pending without replacing the window", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();

    await task.say({ state: "pending" }, NEXT_EPOCH);
    expect(task.windowNode()).toBe(window);
    await task.drop();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Waiting for a connection")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).not.toBeNull();
  });

  it("keeps the wait in the session that is being replaced", async () => {
    let listCanLoad = false;
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () =>
        listCanLoad
          ? Promise.resolve(listOf([]))
          : Promise.reject(new Error("The task is still migrating")),
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(screen.getByText("33%")).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBe("banded");

    act(() => task.rig.handle.store.setState({ poolTaskStatus: "replace" }));
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("33%")).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBe("banded");

    listCanLoad = true;
    await task.say(
      { state: "due", migratedAt: 44, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.waitForWholeList();
    expect(task.rig.handle.store.getState().lesson).toEqual({
      state: "due",
      migratedAt: 44,
      hideForOtherTasks: "off",
    });
    expect(task.rig.handle.store.getState().migration.status).toBe("idle");
    expect(task.rig.handle.store.getState().chatRecordListAuthoritative).toBe(
      true,
    );
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");
    expect(screen.queryByRole("heading", { name: "Now" })).toBeNull();

    act(() => task.rig.handle.store.setState({ poolTaskStatus: null }));
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBe("banded");
  });

  it("ends the wait when the host settles on no lesson word", async () => {
    let migrationEnded = false;
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () =>
        migrationEnded
          ? Promise.resolve(listOf([]))
          : Promise.reject(new Error("The task is still migrating")),
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBe("banded");

    migrationEnded = true;
    await task.say(undefined, NEXT_EPOCH);
    await waitFor(() => expect(task.windowNode()).toBeNull());
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBeNull();
  });

  it.each(["upload", "pending"] as const)(
    "returns to the same %s wait after leaving the task",
    async (step) => {
      const task = await openTask({
        ...defaultTask(),
        firstFrameIsMigration: true,
      });
      await task.saySnapshot(
        { state: "expected" },
        FIRST_EPOCH,
        running("upload"),
      );
      if (step === "pending") {
        await task.saySnapshot({ state: "pending" }, NEXT_EPOCH, null);
        await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
      }
      const previousWindow = task.windowNode();
      expect(previousWindow).not.toBeNull();
      expect(previousWindow?.getAttribute("data-layout")).toBe("banded");
      expect(screen.getByText("33%")).not.toBeNull();

      task.leave();
      expect(task.windowNode()).toBeNull();
      task.comeBack();
      const returnedWindow = task.windowNode();
      expect(returnedWindow).not.toBeNull();
      expect(returnedWindow?.getAttribute("data-layout")).toBe("banded");
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuetext"),
      ).toBe("Upload data 33%");
      expect(
        screen.getByRole("heading", { name: "Migrating your task" }),
      ).not.toBeNull();
    },
  );

  it("opens the lesson when migration ends while the task is away", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()).not.toBeNull();
    task.leave();

    await task.saySnapshot(
      { state: "due", migratedAt: 49, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    task.comeBack();
    await task.refreshList();
    expect(task.windowNode()).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
  });

  it("keeps upload progress from moving backward", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot({ state: "expected" }, FIRST_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 2, chunksTotal: 3 },
    });
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(screen.getByText("67%")).not.toBeNull();

    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: FIRST_EPOCH,
        phase: "upload",
        chunksDone: 1,
        chunksTotal: 3,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("67%")).not.toBeNull();

    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: FIRST_EPOCH,
        phase: "finalize",
        chunksDone: 3,
        chunksTotal: 3,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(screen.getByText("Finalize")).not.toBeNull();
    expect(screen.queryByText("67%")).toBeNull();
  });

  it("keeps lost items behind the wait after a new connection", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window).not.toBeNull();

    await task.drop();
    await task.reconnectFrame(
      syncWithLoss(NEXT_EPOCH, {
        items: [{ name: "Earlier document", kind: "document", why: "older" }],
        more: 0,
      }),
    );
    expect(task.rig.handle.store.getState().migration.status).toBe("idle");
    expect(task.rig.handle.store.getState().lesson).toBeNull();
    expect(task.rig.handle.store.getState().conversionLoss).toEqual({
      items: [{ name: "Earlier document", kind: "document", why: "older" }],
      more: 0,
    });
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("heading", {
        name: "Some items weren't fully recovered",
      }),
    ).toBeNull();
  });

  it("opens the lesson after a failed list read succeeds", async () => {
    let listCanLoad = false;
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () =>
        listCanLoad
          ? Promise.resolve(listOf([]))
          : Promise.reject(new Error("The task is still migrating")),
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("finalize"),
    );
    const waitWindow = task.windowNode();
    expect(waitWindow).not.toBeNull();
    expect(waitWindow?.getAttribute("data-layout")).toBe("banded");

    await task.say(
      { state: "due", migratedAt: 46, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBeNull();

    listCanLoad = true;
    await task.refreshList();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
    });
    expect(task.windowNode()).not.toBeNull();
    expect(task.windowNode()).not.toBe(waitWindow);
  });

  it("ends the wait when the session can no longer load the task", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    await task.saySnapshot({ state: "pending" }, NEXT_EPOCH, null);
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");

    task.renderAgain({
      sessionPresentation: {
        kind: "failed",
        targetHostId: null,
        originalHostId: null,
        retry: vi.fn(),
        openOnOriginalHost: vi.fn(),
      },
    });
    expect(task.windowNode()).toBeNull();
  });

  it("does not restore the wait after access returns or another person signs in", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()).not.toBeNull();

    await task.changeAccess(null, 1, NEXT_EPOCH);
    expect(task.windowNode()).toBeNull();
    await task.changeAccess("owner", 2, NEXT_EPOCH);
    expect(task.windowNode()).toBeNull();

    task.leave();
    const otherTask = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await otherTask.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    await otherTask.saySnapshot({ state: "pending" }, NEXT_EPOCH, null);
    expect(otherTask.windowNode()).not.toBeNull();

    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "different-viewer",
        userName: "different-viewer",
        email: "different-viewer@example.test",
      },
      contextMetadata: {
        userId: "different-viewer",
        username: "different-viewer",
      },
    });
    otherTask.renderAgain({});
    expect(otherTask.windowNode()).toBeNull();
  });

  it.each(["deletion", "access loss"] as const)(
    "does not carry the old wait into a new session after %s",
    async (loss) => {
      const task = await openTask({
        ...defaultTask(),
        firstFrameIsMigration: true,
      });
      await task.saySnapshot(
        { state: "expected" },
        FIRST_EPOCH,
        running("upload"),
      );
      const waitWindow = task.windowNode();
      expect(waitWindow?.getAttribute("data-layout")).toBe("banded");

      if (loss === "deletion") {
        act(() => {
          task.rig.handle.store.setState({
            epicDeleted: {
              deletedByDisplayName: null,
              deletedByTraycerUserId: null,
            },
          });
        });
      } else {
        await task.changeAccess(null, 1, NEXT_EPOCH);
      }
      await waitFor(() =>
        expect(task.windowNode()?.getAttribute("data-layout")).not.toBe(
          "banded",
        ),
      );
      expect(screen.queryByRole("progressbar")).toBeNull();

      const replacement = await openRigWithoutRecordsOfTask(6, task.epicId);
      await act(async () => {
        replacement.transport.send(
          lessonSnapshot({ state: "pending" }, NEXT_EPOCH, null),
        );
        replacement.rig.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
        await replacement.rig.handle.flush();
      });
      task.renderAgain({
        sessionHandle: replacement.rig.handle,
        sessionPresentation: null,
      });
      expect(task.windowNode()).toBeNull();
    },
  );

  it("does not show the chat migration window while the task is pending", async () => {
    const chat: ChatRecordSummaryV116 = {
      chatId: "pending-chat-without-role",
      ownerUserId: "lesson-viewer",
      originHostId: HOST_ID,
      title: "Pending chat",
      isTitleEditedByUser: false,
      parentChatId: null,
      parentKind: "none",
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: false,
      publicId: null,
      pendingMove: false,
      ownerEpoch: 0,
    };
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () => Promise.resolve(listOf([chat])),
    });
    await task.waitForWholeList();
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const waitWindow = task.windowNode();
    expect(waitWindow?.getAttribute("data-layout")).toBe("banded");
    await task.saySnapshot({ state: "pending" }, NEXT_EPOCH, null);
    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    expect(task.windowNode()).toBe(waitWindow);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "Upload data 33%",
    );
    const progress = {
      done: 1,
      total: 2,
    };
    const activeRun = {
      runId: 901,
      quiet: false,
      outcome: "updating",
      reason: null,
      kindlessAreUpdating: true,
      chatCreateReadiness: "ready",
      uncheckedChatIds: [],
      setAsideChatIds: [],
      counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
      progress,
    } satisfies NonNullable<ChatMigrationSlice["running"]>;
    vi.useFakeTimers();
    act(() => {
      task.rig.handle.store.setState({
        chatMigration: {
          generation: "pending-chat-generation",
          seq: 1,
          result: activeRun,
          lastFinished: null,
          running: activeRun,
        },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_001);
    });
    expect(task.windowNode()).toBe(waitWindow);
    expect(screen.queryByTestId("chat-migration-progress-window")).toBeNull();

    vi.useRealTimers();
    await task.saySnapshot(
      { state: "due", migratedAt: 51, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(waitWindow);
    expect(screen.queryByTestId("chat-migration-progress-window")).toBeNull();
    expect(screen.getByText("Not ready yet")).not.toBeNull();
    const nowHeading = screen.getByText("Now");
    expect(
      nowHeading.parentElement?.textContent.endsWith("1 not updated yet"),
    ).toBe(true);
  });

  it("keeps the other mounted window from returning to the wait", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    task.renderAgain({ secondMigrationWindowMounted: true });
    const mountedWindows = screen.getAllByTestId("epic-migration-modal");
    expect(mountedWindows).toHaveLength(2);

    await task.saySnapshot(
      { state: "due", migratedAt: 50, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(screen.getAllByTestId("epic-migration-modal")).toHaveLength(2);
    expect(screen.getAllByRole("heading", { name: "Now" })).toHaveLength(2);

    const [continueButton] = screen.getAllByRole("button", {
      name: "Continue",
    });
    fireEvent.click(continueButton);
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Now" })).toBeNull(),
    );

    expect(screen.queryAllByTestId("epic-migration-modal")).toHaveLength(0);
    expect(
      screen.queryByRole("heading", { name: "Migrating your task" }),
    ).toBeNull();
  });

  it("does not reopen the wait when Escape closes the lesson", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    const waitWindow = task.windowNode();
    expect(waitWindow).not.toBeNull();

    await task.say(
      { state: "due", migratedAt: 47, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(waitWindow);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();

    const lessonWindow = task.windowNode();
    expect(lessonWindow).not.toBeNull();
    if (lessonWindow === null)
      throw new Error("the lesson window was not open");
    fireEvent.keyDown(lessonWindow, { key: "Escape" });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    await task.say(
      { state: "due", migratedAt: 47, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    expect(task.windowNode()).toBeNull();
  });
});
