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
import { useLocalUpdateCardDrawn } from "@/stores/host/drawn-door-cover-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  HIDDEN_LESSONS,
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
  runShortTimersForReal,
  type ListResponse,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";

const FIRST_EPOCH = "lesson-epoch-1";
const NEXT_EPOCH = "lesson-epoch-2";
const MIGRATED_AT = 42;
const NEXT_MIGRATED_AT = 43;
const UNDER_A_MINUTE =
  "This usually takes under a minute. Your chats still run on the same computers.";
const TAKES_LONG = /^This is taking longer than usual\./;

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

function ownChat(chatId: string, revision: number): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: "lesson-viewer",
    originHostId: HOST_ID,
    title: "Pending chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt: 1,
    updatedAt: 1 + revision,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
  };
}

/**
 * Makes news of a chat reach the store while each read of the list is out, so
 * no answer is taken whole, until `stop`.
 */
function overtakeEveryListRead(task: OpenedTask): {
  readonly stop: () => void;
} {
  let revision = 0;
  task.setListAnswer(async () => {
    revision += 1;
    task.rig.handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: task.epicId,
        record: { ...ownChat("busy-chat", revision), ownerEpoch: 0 },
      },
    ]);
    await task.rig.handle.flush();
    return listOf([]);
  });
  return { stop: () => task.setListAnswer(() => Promise.resolve(listOf([]))) };
}

/** Passes the time, and whatever it sets going. */
async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Starts an update of the task's old chats, and lets it go on for a second. */
async function updateChatsForASecond(task: OpenedTask): Promise<void> {
  const update = {
    runId: 901,
    quiet: false,
    outcome: "updating",
    reason: null,
    kindlessAreUpdating: true,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    progress: { done: 1, total: 2 },
  } satisfies NonNullable<ChatMigrationSlice["running"]>;
  vi.useFakeTimers();
  act(() => {
    task.rig.handle.store.setState({
      chatMigration: {
        generation: "chat-generation",
        seq: 1,
        result: update,
        lastFinished: null,
        running: update,
      },
    });
  });
  await pass(1_001);
}

function listAnswers(task: OpenedTask): number {
  return task.rig.handle.store
    .getState()
    .chatRecordListAnswerSequence.getState();
}

/** A task whose lesson is due, with every read of its list overtaken. */
async function dueWithOvertakenList(migratedAt: number) {
  const task = await openTask({
    ...defaultTask(),
    firstFrameIsMigration: true,
  });
  await task.saySnapshot(
    { state: "expected" },
    FIRST_EPOCH,
    running("finalize"),
  );
  const window = task.windowNode();
  expect(window?.getAttribute("data-layout")).toBe("banded");
  vi.useFakeTimers();
  runShortTimersForReal();
  const overtaking = overtakeEveryListRead(task);
  const answersBefore = listAnswers(task);
  const due = {
    state: "due",
    migratedAt,
    hideForOtherTasks: "off",
  } as const;
  // The list read before the migration is old by the time it ends.
  await pass(15_000);
  await task.say(due, NEXT_EPOCH);
  await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
  await pass(0);
  const answered = (): number => listAnswers(task) - answersBefore;
  await vi.waitFor(() => expect(answered()).toBeGreaterThan(0));
  expect(task.rig.handle.store.getState().chatRecordListCycle).toBeNull();
  return { task, window, overtaking, answered, due };
}

/**
 * Follows the migration window from the first one drawn: whether it ever left
 * the page, and whether another was ever drawn or it was ever small.
 */
function watchTheWindow() {
  const selector = '[data-testid="epic-migration-modal"]';
  let first: Element | null = null;
  const seen = { removed: false, others: false };
  const read = (records: readonly MutationRecord[]): void => {
    for (const node of document.querySelectorAll(selector)) {
      first ??= node;
      if (node !== first || node.getAttribute("data-layout") !== "banded") {
        seen.others = true;
      }
    }
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (first !== null && node.contains(first)) seen.removed = true;
      }
    }
  };
  const observer = new MutationObserver(read);
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["data-layout"],
    childList: true,
    subtree: true,
  });
  return {
    first: (): Element => {
      if (first === null) throw new Error("no migration window was drawn");
      return first;
    },
    stop: () => {
      read(observer.takeRecords());
      observer.disconnect();
      return seen;
    },
  };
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
  useLocalUpdateCardDrawn.setState(false);
  window.localStorage.clear();
  navigateMock.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the migration wait window", () => {
  it("keeps the big wait and task through update-card suppression", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    const waitWindow = task.windowNode();
    expect(waitWindow).not.toBeNull();
    expect(waitWindow?.getAttribute("data-layout")).toBe("banded");
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    expect(screen.getByText("33%")).not.toBeNull();

    act(() => useLocalUpdateCardDrawn.setState(true));
    expect(task.windowNode()).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByTestId("outside-app-control"));
    expect(useEpicCanvasStore.getState().tabsById["lesson-tab"]).toBeDefined();
    expect(task.rig.handle.store.getState().migration.status).toBe("running");

    act(() => useLocalUpdateCardDrawn.setState(false));
    const restoredWait = task.windowNode();
    expect(restoredWait).not.toBeNull();
    expect(restoredWait?.getAttribute("data-layout")).toBe("banded");
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    expect(screen.getByText("33%")).not.toBeNull();
  });

  it("keeps a running wait through update-card suppression and Escape", async () => {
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

    act(() => useLocalUpdateCardDrawn.setState(true));
    expect(task.windowNode()).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(task.rig.handle.store.getState().migration.status).toBe("running");

    act(() => useLocalUpdateCardDrawn.setState(false));
    expect(task.windowNode()).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
  });

  it("closes the big wait when a migration settles without a word", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    const watched = watchTheWindow();
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    const waitWindow = task.windowNode();
    expect(waitWindow).not.toBeNull();
    expect(waitWindow?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByText("33%")).not.toBeNull();

    await task.saySnapshot(undefined, NEXT_EPOCH, null);
    expect(task.windowNode()).toBeNull();
    expect(watched.stop().others).toBe(false);
  });

  it("starts with the big window and keeps it when expected arrives during upload", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    const window = task.windowNode();
    expect(window).not.toBeNull();
    expect(window?.getAttribute("data-layout")).toBe("banded");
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

  it("closes after hidden pending settles, with no close request", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    const watched = watchTheWindow();
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "expected" } },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");

    await task.saySnapshot(
      { state: "hidden", lesson: { state: "pending" } },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    expect(task.windowNode()).toBeNull();
    expect(watched.stop().others).toBe(false);
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("closes after hidden due settles without opening a lesson or saving a close", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    const watched = watchTheWindow();
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "expected" } },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "due", migratedAt: MIGRATED_AT } },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    expect(task.windowNode()).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "What changed in this task" }),
    ).toBeNull();
    expect(watched.stop().others).toBe(false);
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("closes the big wait when hidden pending settles", async () => {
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
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "expected" } },
      FIRST_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");

    await task.saySnapshot(
      { state: "hidden", lesson: { state: "pending" } },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("shows chat updates after hidden pending settles and never reopens the wait", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "expected" } },
      FIRST_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
    await updateChatsForASecond(task);
    expect(screen.queryByTestId("chat-migration-progress-window")).toBeNull();
    vi.useRealTimers();

    await task.saySnapshot(
      { state: "hidden", lesson: { state: "pending" } },
      NEXT_EPOCH,
      null,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "authorityEpochChanged", 1);
    expect(task.windowNode()).toBeNull();
    // A new epoch clears the update until the host says it again.
    await updateChatsForASecond(task);
    expect(screen.getByTestId("chat-migration-progress-window")).not.toBeNull();
    expect(task.windowNode()).toBeNull();
  });

  it("keeps a hidden expected wait through the move failure", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "expected" } },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "failed",
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
  });

  it("turns hidden expected into the lesson if the person unticks before due", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(
      { state: "hidden", lesson: { state: "expected" } },
      FIRST_EPOCH,
      running("upload"),
    );
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");
    await task.saySnapshot(
      { state: "expected" },
      FIRST_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()).toBe(window);
    await task.saySnapshot(
      { state: "due", migratedAt: MIGRATED_AT, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    );
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("dialog", { name: "What changed in this task" }),
    ).not.toBeNull();
  });

  it("stays small while the first-launch window is open, then grows during upload", async () => {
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
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () =>
        Promise.reject(new Error("The task is still migrating")),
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
    await task.waitForListFailure();
    expect(task.windowNode()).toBeNull();

    task.setListAnswer(() => Promise.resolve(listOf([])));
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
    const chat = ownChat("pending-chat-without-role", 1);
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
    await updateChatsForASecond(task);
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

  it.each(HIDDEN_LESSONS)(
    "shows the chat migration window for hidden $lesson.state",
    async (hidden) => {
      const chat = ownChat("hidden-chat-progress", 1);
      const task = await openTask({
        ...defaultTask(),
        listAnswer: () => Promise.resolve(listOf([chat])),
      });
      await task.waitForWholeList();
      await task.say(hidden, FIRST_EPOCH);
      await updateChatsForASecond(task);
      expect(
        screen.getByTestId("chat-migration-progress-window"),
      ).not.toBeNull();
    },
  );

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

  it("keeps the longer estimate in the big window", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    vi.useFakeTimers();
    runShortTimersForReal();
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");
    await pass(61_000);
    expect(screen.getByText(TAKES_LONG)).not.toBeNull();

    await task.saySnapshot(
      { state: "expected" },
      NEXT_EPOCH,
      running("upload"),
    );
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");
    expect(screen.getByText(TAKES_LONG)).not.toBeNull();
    expect(screen.queryByText(UNDER_A_MINUTE)).toBeNull();
  });

  it("starts the estimate again after a lost connection", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    vi.useFakeTimers();
    runShortTimersForReal();
    await task.saySnapshot(undefined, FIRST_EPOCH, running("upload"));
    await pass(61_000);
    expect(screen.getByText(TAKES_LONG)).not.toBeNull();

    await task.drop();
    expect(screen.getByText("Waiting for a connection")).not.toBeNull();
    await task.reconnectFrame({
      ...lessonSnapshot(undefined, FIRST_EPOCH, null),
      migration: running("upload"),
    });
    expect(screen.getByText(UNDER_A_MINUTE)).not.toBeNull();
    expect(screen.queryByText(TAKES_LONG)).toBeNull();
  });

  it.each([
    { arrives: "between pending and due", migratedAt: 55 },
    { arrives: "after due", migratedAt: 56 },
  ] as const)(
    "keeps one big window through the hand-over when the list arrives $arrives",
    async ({ arrives, migratedAt }) => {
      const late = deferred<ListResponse>();
      const task = await openTask({
        ...defaultTask(),
        firstFrameIsMigration: true,
        listAnswer: () =>
          Promise.reject(new Error("The task is still migrating")),
      });
      vi.useFakeTimers();
      runShortTimersForReal();
      const watched = watchTheWindow();
      const expectTheWindow = (): void => {
        const drawn = screen.getAllByTestId("epic-migration-modal");
        expect(drawn).toHaveLength(1);
        expect(drawn[0]).toBe(watched.first());
        expect(watched.first().getAttribute("data-layout")).toBe("banded");
      };
      const frame = async (send: () => Promise<void>): Promise<void> => {
        await send();
        await pass(0);
        expectTheWindow();
      };

      await frame(() =>
        task.saySnapshot(
          { state: "expected" },
          FIRST_EPOCH,
          running("prepare"),
        ),
      );
      await frame(() =>
        task.sendFrame(
          parsed({
            kind: "migrationProgress",
            authorityEpoch: FIRST_EPOCH,
            phase: "upload",
            chunksDone: 1,
            chunksTotal: 3,
          }),
        ),
      );
      await frame(() =>
        task.sendFrame(
          parsed({
            kind: "migrationProgress",
            authorityEpoch: FIRST_EPOCH,
            phase: "finalize",
            chunksDone: 3,
            chunksTotal: 3,
          }),
        ),
      );
      await frame(() => pass(15_000));

      task.setListAnswer(() =>
        arrives === "after due" ? late.promise : Promise.resolve(listOf([])),
      );
      const callsBefore = task.listCalls();
      const answersBefore = listAnswers(task);
      await frame(() =>
        task.saySnapshot({ state: "pending" }, NEXT_EPOCH, null),
      );
      await vi.waitFor(() =>
        expect(task.listCalls()).toBeGreaterThan(callsBefore),
      );
      if (arrives === "between pending and due") {
        await vi.waitFor(() =>
          expect(listAnswers(task)).toBeGreaterThan(answersBefore),
        );
        // Any later read stays out: the lesson has only the list that is in.
        task.setListAnswer(() => late.promise);
      }
      expectTheWindow();
      await frame(() => task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1));
      expect(screen.queryByRole("heading", { name: "Now" })).toBeNull();
      await frame(() =>
        task.sendFrame(
          lessonSync(
            { state: "due", migratedAt, hideForOtherTasks: "off" },
            NEXT_EPOCH,
          ),
        ),
      );
      if (arrives === "after due") {
        expect(screen.getByRole("progressbar")).not.toBeNull();
        await frame(async () => {
          late.resolve(listOf([]));
          await late.promise;
        });
      }
      await vi.waitFor(() =>
        expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull(),
      );
      expectTheWindow();
      expect(watched.stop()).toEqual({ removed: false, others: false });

      act(() => screen.getByRole("button", { name: "Continue" }).click());
      await vi.waitFor(() => expect(task.windowNode()).toBeNull());
      expect(task.closeCalls()).toHaveLength(1);
    },
  );

  it("ends the wait 30 seconds after a lesson is due with no whole list, and opens it on the first one", async () => {
    const { task, window, overtaking, answered } =
      await dueWithOvertakenList(52);

    const answeredAtDue = answered();
    await pass(29_000);
    await vi.waitFor(() => expect(answered()).toBeGreaterThan(answeredAtDue));
    expect(task.rig.handle.store.getState().chatRecordListCycle).toBeNull();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("progressbar")).not.toBeNull();

    await pass(2_000);
    expect(task.windowNode()).toBeNull();

    overtaking.stop();
    await pass(20_000);
    await vi.waitFor(() =>
      expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull(),
    );
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
  });

  it("counts the 30 seconds on while another task is in front", async () => {
    const { task } = await dueWithOvertakenList(57);
    const expectTheWait = (): void => {
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
      expect(screen.getByRole("progressbar")).not.toBeNull();
    };

    await pass(20_000);
    task.leave();
    await pass(5_000);
    task.comeBack();
    expectTheWait();
    await pass(4_000);
    expectTheWait();

    await pass(2_000);
    expect(task.windowNode()).toBeNull();
  });

  it("starts the 30 seconds again after a lost connection", async () => {
    const { task, window, due } = await dueWithOvertakenList(53);

    await pass(20_000);
    await task.drop();
    await pass(40_000);
    expect(task.windowNode()).toBe(window);

    await task.reconnect(due, NEXT_EPOCH);
    await pass(29_000);
    expect(task.rig.handle.store.getState().chatRecordListCycle).toBeNull();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("progressbar")).not.toBeNull();

    await pass(2_000);
    expect(task.windowNode()).toBeNull();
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
