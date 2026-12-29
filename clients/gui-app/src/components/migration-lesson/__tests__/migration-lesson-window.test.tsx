import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncExternalStore } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import { hostQueryKeys } from "@/lib/query-keys";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  DUE_COPY,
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
  type ListResponse,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  HIDDEN_LESSONS,
  lessonSnapshot,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";

const LOST_DOCUMENT = {
  name: "Lost document",
  kind: "document",
  why: "lost",
} as const;

const unknownWords = vi.hoisted(() => ({
  openThere: "Open this task there to update it." as string | null,
  listeners: new Set<() => void>(),
  subscribe: (listener: () => void) => {
    unknownWords.listeners.add(listener);
    return () => unknownWords.listeners.delete(listener);
  },
  change: (openThere: string | null) => {
    unknownWords.openThere = openThere;
    for (const listener of unknownWords.listeners) listener();
  },
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

vi.mock("@/components/task-bots/task-panel/use-not-updated-words", () => ({
  useNotUpdatedWords: () => {
    const openThere = useSyncExternalStore(
      unknownWords.subscribe,
      () => unknownWords.openThere,
    );
    return { line: "Not updated yet", notice: "", openThere };
  },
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
  unknownWords.change("Open this task there to update it.");
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

async function advanceClock(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

async function refreshListWithFakeClock(task: {
  readonly queryClient: QueryClient;
  readonly listCalls: () => number;
}): Promise<void> {
  const beforeCalls = task.listCalls();
  await task.queryClient.refetchQueries({
    queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
  });
  expect(task.listCalls()).toBeGreaterThan(beforeCalls);
}

async function sayWithLostDocument(
  task: { readonly sendFrame: (frame: StreamFrameEnvelope) => Promise<void> },
  lesson: unknown,
): Promise<void> {
  await task.sendFrame({
    ...lessonSnapshot(lesson, EPOCH_ONE, null),
    conversionLoss: { items: [LOST_DOCUMENT], more: 0 },
  });
}

describe("the migration lesson window", () => {
  it("waits for a first-launch window and another dialog, then opens after both close", async () => {
    useWhatsNewStore.setState({ phase: "launch" });
    const task = await openTask(defaultTask());
    task.renderAgain({ dialogOpen: true });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT - 1, "unset"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);

    act(() => useWhatsNewStore.getState().close());
    task.renderAgain({ dialogOpen: true });
    expect(task.windowNode()).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Another task window" }),
    ).not.toBeNull();
    task.renderAgain({ dialogOpen: false });
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it.each(["launch", "over-app", "undecided"] as const)(
    "waits while the What's new phase is %s, then opens after it closes",
    async (phase) => {
      useWhatsNewStore.setState({ phase });
      const task = await openTask(defaultTask());
      await task.waitForWholeList();
      await task.say(dueLesson(FIRST_MIGRATED_AT - 2, "off"), EPOCH_ONE);
      expect(task.windowNode()).toBeNull();
      expect(task.closeCalls()).toHaveLength(0);

      act(() => useWhatsNewStore.getState().close());
      await waitFor(() => expect(task.windowNode()).not.toBeNull());
    },
  );

  it("does not open when the current status has no lesson word", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.say(undefined, EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("keeps the wait progress up without opening for a pending word", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "upload",
          chunksDone: 2,
          chunksTotal: 5,
        },
      });
    });
    await task.say({ state: "pending" }, EPOCH_ONE);
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    expect(screen.queryByRole("heading", { name: DUE_COPY })).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("does not open before the list; opens once its real answer is applied", async () => {
    const answer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => answer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.say(dueLesson(FIRST_MIGRATED_AT, "unset"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    answer.resolve(listOf([]));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("waits for a whole list after a live row supersedes the held answer", async () => {
    const firstAnswer = deferred<ListResponse>();
    const secondAnswer = deferred<ListResponse>();
    const liveChat = unknownChat("live-chat", HOST_ID, 1000);
    const staleChat = { ...liveChat, title: "stale title", revision: 1 };
    const currentChat = { ...liveChat, title: "live title", revision: 2 };
    let reads = 0;
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => {
        reads += 1;
        return reads === 1 ? firstAnswer.promise : secondAnswer.promise;
      },
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.say(dueLesson(FIRST_MIGRATED_AT + 28, "off"), EPOCH_ONE);

    const { docResident: _docResident, ...streamChat } = currentChat;
    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: task.epicId,
          record: { ...streamChat, ownerEpoch: "unstated" },
        },
      ]);
    });
    firstAnswer.resolve(listOf([staleChat]));
    await waitFor(() => {
      expect(task.rig.handle.store.getState().chatSnapshotIncompleteSeq).toBe(
        1,
      );
    });
    await waitFor(() => expect(reads).toBe(2));
    expect(task.windowNode()).toBeNull();
    expect(task.rig.handle.store.getState().chatRecordListCycle).toBeNull();
    expect(
      task.rig.handle.store.getState().chats.byId["live-chat"]?.title,
    ).toBe("live title");

    secondAnswer.resolve(listOf([currentChat]));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getByText("live title")).not.toBeNull();
    expect(screen.queryByText("stale title")).toBeNull();
  });

  it("keeps the last whole rows until a read under the new epoch answers", async () => {
    const staleAnswer = deferred<ListResponse>();
    const currentAnswer = deferred<ListResponse>();
    const originalChat: ChatRecordSummaryV116 = {
      ...unknownChat("shown-chat", HOST_ID, 1),
      title: "original",
      chatKind: "bot",
      oldHistory: { version: 1, state: "unfolded" },
    };
    const staleChat = { ...originalChat, title: "stale", revision: 2 };
    const currentChat = { ...originalChat, title: "new", revision: 3 };
    let reads = 0;
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve(listOf([originalChat]));
        return reads === 2 ? staleAnswer.promise : currentAnswer.promise;
      },
    });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 29, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const originalWindow = task.windowNode();
    expect(screen.getAllByText("original")).toHaveLength(2);

    invalidateEpicChatRecords(task.queryClient, HOST_ID);
    await waitFor(() => expect(reads).toBe(2));
    await task.say({ state: "pending" }, EPOCH_TWO);

    staleAnswer.resolve(listOf([staleChat]));
    await waitFor(() => {
      const state = task.rig.handle.store.getState();
      expect(state.chats.byId["shown-chat"]?.title).toBe("stale");
      expect(state.chatRecordListCycle).not.toBe(state.statusCycle);
    });
    expect(task.windowNode()).toBe(originalWindow);
    expect(screen.getAllByText("original")).toHaveLength(2);
    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();

    const beforeCurrentAnswer = task.rig.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    const currentRead = task.refreshList();
    await waitFor(() => expect(reads).toBe(3));
    currentAnswer.resolve(listOf([currentChat]));
    await currentRead;
    await waitFor(() =>
      expect(
        task.rig.handle.store
          .getState()
          .chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(beforeCurrentAnswer),
    );
    expect(task.windowNode()).toBe(originalWindow);
    expect(screen.getAllByText("new")).toHaveLength(2);
    expect(screen.queryByText("original")).toBeNull();
    expect(screen.getByText("1 chat")).not.toBeNull();
    expect(screen.getByText("1 bot")).not.toBeNull();
  });

  it("does not open a held lesson after the task is replaced", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    const field = screen.getByTestId("beside-window-textarea");
    act(() => {
      field.focus();
      fireEvent.input(field, { target: { value: "message" } });
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 30, "off"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();

    act(() => task.rig.handle.store.setState({ poolTaskStatus: "replace" }));
    act(() => screen.getByTestId("outside-app-control").focus());
    expect(task.windowNode()).toBeNull();
  });

  it.each(["mouse", "finger"] as const)(
    "holds the lesson through the %s press that sends the text",
    async (press) => {
      const task = await openTask(defaultTask());
      await task.waitForWholeList();
      const field = screen.getByTestId("beside-window-textarea");
      act(() => {
        field.focus();
        fireEvent.input(field, { target: { value: "message" } });
      });
      await task.say(dueLesson(FIRST_MIGRATED_AT + 32, "off"), EPOCH_ONE);
      expect(task.windowNode()).toBeNull();

      const send = screen.getByTestId("send-button");
      fireEvent.pointerDown(send);
      if (press === "finger") fireEvent.pointerUp(send);
      fireEvent.mouseDown(send);
      act(() => send.focus());
      expect(task.windowNode()).toBeNull();
      if (press === "mouse") fireEvent.pointerUp(send);
      fireEvent.mouseUp(send);
      fireEvent.click(send);
      expect(task.sendClicks()).toBe(1);
      await waitFor(() => expect(task.windowNode()).not.toBeNull());
    },
  );

  it("shows lost items at once when there is no lesson", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.sendFrame({
      ...lessonSnapshot(undefined, EPOCH_ONE, null),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
  });

  it.each(HIDDEN_LESSONS)(
    "shows lost items at once for hidden $lesson.state",
    async (hidden) => {
      // A lesson closed before in the same task holds nothing back any more.
      const epicId = `lost-items-hidden-${hidden.lesson.state}`;
      const task = await openTask({ ...defaultTask(), epicId });
      await task.waitForWholeList();
      await sayWithLostDocument(task, hidden);
      expect(task.windowNode()).toBeNull();
      expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    },
  );

  it("shows lost items when the current lesson word is none", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.sendFrame({
      ...lessonSnapshot(
        dueLesson(FIRST_MIGRATED_AT + 34, "off"),
        EPOCH_ONE,
        null,
      ),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    await task.sendFrame({
      ...lessonSnapshot(undefined, EPOCH_ONE, null),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    listAnswer.resolve(listOf([]));
  });

  it("opens when hidden due becomes plain due", async () => {
    const migratedAt = FIRST_MIGRATED_AT + 60;
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.say(
      {
        state: "hidden",
        lesson: { state: "due", migratedAt },
      },
      EPOCH_ONE,
    );
    expect(task.rig.handle.store.getState().lesson).toEqual({
      state: "hidden",
      lesson: { state: "due", migratedAt },
    });
    expect(task.windowNode()).toBeNull();
    await task.say(dueLesson(migratedAt, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("keeps the lesson open when Learn more is pressed", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 35, "off");
    const originalWindow = task.windowNode();
    fireEvent.click(screen.getByRole("link", { name: "Learn more" }));
    expect(task.windowNode()).toBe(originalWindow);
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("leaves a teammate's shared chat out of the lesson", async () => {
    const own = unknownChat("my chat", HOST_ID, 999);
    const shared = {
      ...unknownChat("teammate shared chat", HOST_ID, 1000),
      ownerUserId: "teammate",
      origin: "foreign" as const,
      visibility: "task" as const,
    };
    const task = await openTask(taskWithChats([own, shared]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 40, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    expect(screen.queryByText("teammate shared chat")).toBeNull();
    expect(screen.getByText("my chat")).not.toBeNull();
  });

  it("shows archived counts when every old chat is archived", async () => {
    const archived = {
      ...unknownChat("archived bot", HOST_ID, 1),
      chatKind: "bot" as const,
      archived: true,
      archivedAt: 20,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask(taskWithChats([archived]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 41, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    expect(screen.queryByText("archived bot")).toBeNull();
    expect(screen.getAllByText("1 archived")).toHaveLength(2);
  });

  it("shows live chat renames and removes while the lesson stays open", async () => {
    const renamed = unknownChat("rename me", HOST_ID, 1);
    const removed = unknownChat("remove me", HOST_ID, 2);
    const task = await openTask(taskWithChats([renamed, removed]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 42, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const originalWindow = task.windowNode();

    const {
      docResident: _docResident,
      ownerEpoch: _ownerEpoch,
      ...renamedRecord
    } = {
      ...renamed,
      title: "renamed chat",
      revision: 2,
    };
    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: task.epicId,
          record: { ...renamedRecord, ownerEpoch: 0 },
        },
        {
          kind: "remove",
          epicId: task.epicId,
          chatId: "remove me",
          ownerUserId: "lesson-viewer",
          originHostId: HOST_ID,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
    });

    await waitFor(() =>
      expect(screen.getAllByText("renamed chat")).toHaveLength(2),
    );
    expect(screen.queryByText("rename me")).toBeNull();
    expect(screen.queryByText("remove me")).toBeNull();
    expect(task.windowNode()).toBe(originalWindow);
  });

  it("shows lost items at 30 seconds after three failed list reads", async () => {
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-failed-reads",
      listAnswer: () => Promise.reject(new Error("list unavailable")),
    });
    await waitFor(() =>
      expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 43, "off"));

    await advanceClock(10_000);
    await refreshListWithFakeClock({
      queryClient: task.queryClient,
      listCalls: task.listCalls,
    });
    expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    await advanceClock(10_000);
    await refreshListWithFakeClock({
      queryClient: task.queryClient,
      listCalls: task.listCalls,
    });
    expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    await advanceClock(9_900);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    await advanceClock(100);
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    expect(screen.getByText("Lost document")).not.toBeNull();

    task.setListAnswer(() => Promise.resolve(listOf([])));
    await task.refreshList();
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    fireEvent.click(screen.getByTestId("epic-conversion-loss-close"));
    expect(task.windowNode()).not.toBeNull();
  });

  it("shows lost items at 30 seconds while the lesson stays pending", async () => {
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-pending",
    });
    await task.waitForWholeList();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(task, { state: "pending" });

    await advanceClock(29_900);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    await advanceClock(100);
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 44, "off"));
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();

    fireEvent.click(screen.getByTestId("epic-conversion-loss-close"));
    expect(task.windowNode()).not.toBeNull();
  });

  it("keeps the 30 second loss wait running while another task is open", async () => {
    const neverList = deferred<ListResponse>();
    const first = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-first-task",
      listAnswer: () => neverList.promise,
    });
    await waitFor(() => expect(first.listCalls()).toBe(1));
    const other = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-other-task",
    });
    await other.waitForWholeList();
    other.leave();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(first, dueLesson(FIRST_MIGRATED_AT + 45, "off"));
    await advanceClock(10_000);
    first.leave();

    other.comeBack();
    await advanceClock(10_000);
    other.leave();
    first.comeBack();
    await advanceClock(10_000);
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    expect(screen.getByText("Lost document")).not.toBeNull();
  });

  it("keeps lost items behind a lesson whose list arrives before 30 seconds", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-due-first",
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 46, "off"));
    await advanceClock(25_000);
    listAnswer.resolve(listOf([]));
    await act(async () => {
      await Promise.resolve();
      await task.rig.handle.flush();
    });
    await task.waitForWholeList();
    expect(task.windowNode()).not.toBeNull();

    await advanceClock(15_000);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    fireEvent.keyDown(task.windowNode() as HTMLElement, {
      key: "Escape",
      code: "Escape",
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
  });

  it("starts the 30 second loss wait when migration becomes idle", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-idle-after-migration",
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
        },
      });
    });
    await task.say({ state: "expected" }, EPOCH_ONE);
    await sayWithLostDocument(task, { state: "expected" });
    await advanceClock(40_000);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 47, "off"));
    await advanceClock(5_000);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    const currentRead = task.refreshList();
    listAnswer.resolve(listOf([]));
    await currentRead;
    expect(task.windowNode()).not.toBeNull();
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
  });

  it("polls again after a new epoch makes the old list stale", async () => {
    const nextList = deferred<ListResponse>();
    let reads = 0;
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve(listOf([]));
        if (reads === 2) return nextList.promise;
        return Promise.resolve(listOf([]));
      },
    });
    await task.waitForWholeList();
    await task.say({ state: "pending" }, EPOCH_ONE);
    await task.drop();
    await task.reconnect(dueLesson(FIRST_MIGRATED_AT + 1, "unset"), EPOCH_TWO);
    expect(task.windowNode()).toBeNull();
    await waitFor(() => expect(reads).toBe(2));
    expect(task.windowNode()).toBeNull();
    nextList.resolve(listOf([]));
    await task.refreshList();
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("does not open when the current list request failed", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    task.setListAnswer(() => Promise.reject(new Error("list failed")));
    await task.refreshList();
    await waitFor(() => {
      expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 2, "unset"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
  });

  it("shows the remote unknown-role sentence only for an offline, current other computer", async () => {
    const chats = [
      unknownChat("remote unknown", "remote-host", 1000),
      unknownChat("local unknown", HOST_ID, 1001),
    ];
    const task = await openTask(taskWithChats(chats));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 2, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const sentence = screen.getByText("Open this task there to update it.");
    expect(sentence.closest("button")?.textContent).toContain(
      "remote unknownNot updated yetOpen this task there to update it.",
    );
    expect(
      screen.getAllByText("Open this task there to update it."),
    ).toHaveLength(1);

    unknownWords.change(null);
    await waitFor(() =>
      expect(
        screen.queryByText("Open this task there to update it."),
      ).toBeNull(),
    );
    expect(screen.getByText("Not updated yet")).not.toBeNull();
  });

  it("opens after pending for an own chat without a role", async () => {
    const unknown = unknownChat("unchecked chat", HOST_ID, 2);
    const bot = {
      ...unknownChat("known bot", HOST_ID, 1),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask({
      ...taskWithChats([unknown, bot]),
      epicId: "migration-lesson-own-unknown-chat",
    });
    await task.waitForWholeList();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await task.say({ state: "pending" }, EPOCH_ONE);
    await advanceClock(1_100);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);

    await task.say(dueLesson(FIRST_MIGRATED_AT + 48, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getByText("Not ready yet")).not.toBeNull();
    const nowHeading = screen.getByText("Now");
    expect(
      nowHeading.parentElement?.textContent.endsWith("1 not updated yet"),
    ).toBe(true);
  });

  it("drops counts until the task reloads its chat records", async () => {
    const bot = {
      ...unknownChat("shown-chat", HOST_ID, 1),
      title: "original",
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask(taskWithChats([bot]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 42, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const original = task.windowNode();
    expect(screen.getAllByText("original")).toHaveLength(2);
    expect(screen.getByText("1 chat")).not.toBeNull();
    expect(screen.getByText("1 bot")).not.toBeNull();

    await act(async () => {
      task.rig.handle.requestFreshSnapshot();
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(original);
    expect(screen.getAllByText("original")).toHaveLength(2);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(task.listCalls()).toBe(1);

    await act(async () => {
      task.rig.openStateLaneSocket();
      task.transport.open();
      await task.rig.handle.flush();
    });
    await act(async () => {
      task.transport.send(
        lessonSnapshot(
          dueLesson(FIRST_MIGRATED_AT + 42, "off"),
          EPOCH_ONE,
          null,
        ),
      );
      task.rig.deliverStateSnapshot(EPOCH_ONE, "cold", 1);
      await task.rig.handle.flush();
    });
    await waitFor(() => expect(task.listCalls()).toBe(2));
    await task.waitForWholeList();
    expect(task.windowNode()).toBe(original);
    expect(screen.getByText("1 chat")).not.toBeNull();
    expect(screen.getByText("1 bot")).not.toBeNull();
  });

  it("opens on the list read after the connection came back, though records of a new epoch came first", async () => {
    const first = {
      ...unknownChat("shown-chat", HOST_ID, 1),
      title: "first",
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const second = { ...first, title: "second", revision: 2 };
    const task = await openTask({
      ...taskWithChats([first]),
      firstFrameIsMigration: true,
    });
    await task.say(undefined, EPOCH_ONE);
    await task.waitForWholeList();
    expect(task.listCalls()).toBe(1);
    await task.drop();

    await act(async () => {
      task.rig.openStateLaneSocket();
      task.rig.deliverStateSnapshot(EPOCH_TWO, "cold", 2);
      await task.rig.handle.flush();
    });
    task.setListAnswer(() => Promise.resolve(listOf([second])));
    await act(async () => {
      task.transport.reopen();
      await task.rig.handle.flush();
    });
    await waitFor(() => expect(task.listCalls()).toBe(2));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 43, "off"), EPOCH_TWO);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getAllByText("second")).toHaveLength(2);
    expect(screen.queryByText("first")).toBeNull();
    expect(task.listCalls()).toBe(2);
  });

  it("opens after `pending` was interrupted and a new connection says `due`", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.say({ state: "pending" }, EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    await task.drop();
    await task.reconnect(dueLesson(FIRST_MIGRATED_AT + 4, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.listCalls()).toBe(2));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
  });

  it("opens after the host restarts and finishes a migration", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    task.setListAnswer(() => Promise.reject(new Error("host restarted")));
    await task.drop();
    await task.refreshList();
    await waitFor(() => {
      expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    });

    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: EPOCH_ONE,
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();

    task.setListAnswer(() => Promise.resolve(listOf([])));
    await task.reconnect({ state: "pending" }, EPOCH_TWO);
    await task.waitForWholeList();
    const waitWindow = task.windowNode();
    expect(waitWindow?.getAttribute("data-layout")).toBe("banded");
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 24, "off"), EPOCH_TWO);
    await waitFor(() => expect(task.windowNode()).toBe(waitWindow));
    expect(
      screen.getByRole("dialog", { name: "What changed in this task" }),
    ).toBe(waitWindow);
    expect(screen.getByTestId("epic-migration-layer")).not.toBeNull();
  });

  it("closes on a current no-lesson word without sending a close request", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 5, "off");
    await task.say(undefined, EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("announces that a pressed remote chat is not updated yet", async () => {
    const task = await openTask(
      taskWithChats([unknownChat("remote unknown", "remote-host", 1000)]),
    );
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 30, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /remote unknown/ }));
    expect(screen.getByRole("status").textContent).toBe(
      "remote unknown is not updated yet.",
    );
  });

  it("stays open when the role changes, and closes on lost access without saving", async () => {
    const open = await dueTask(FIRST_MIGRATED_AT + 15, "off");
    const original = open.windowNode();
    await open.changeAccess("owner", 2, EPOCH_ONE);
    await open.changeAccess("editor", 3, EPOCH_ONE);
    expect(open.windowNode()).toBe(original);
    expect(open.closeCalls()).toHaveLength(0);
    await open.changeAccess(null, 4, EPOCH_ONE);
    await waitFor(() => expect(open.windowNode()).toBeNull());
    expect(open.closeCalls()).toHaveLength(0);
    open.leave();
  });

  it("discards a due word held by typing when access is lost", async () => {
    const held = await openTask(defaultTask());
    await held.waitForWholeList();
    const field = screen.getByTestId("beside-window-textarea");
    act(() => {
      field.focus();
      fireEvent.input(field, { target: { value: "message" } });
    });
    await held.say(dueLesson(FIRST_MIGRATED_AT + 16, "off"), EPOCH_ONE);
    expect(held.windowNode()).toBeNull();
    await held.changeAccess(null, 2, EPOCH_ONE);
    expect(held.rig.handle.store.getState().accessLost).toBe(true);
    expect(held.rig.handle.store.getState().lesson).toBeNull();
    await held.sendFrame({
      ...lessonSnapshot(undefined, EPOCH_ONE, null),
      securityEpoch: 3,
    });
    expect(held.rig.handle.store.getState().accessLost).toBe(true);
    await act(async () => {
      held.rig.openStateLaneSocket();
      held.rig.deliverStateSnapshot(EPOCH_ONE, "cold", 2);
      await held.rig.handle.flush();
    });
    expect(held.rig.handle.store.getState().accessLost).toBe(false);
    act(() => screen.getByTestId("outside-app-control").focus());
    expect(held.windowNode()).toBeNull();
    await held.sendFrame({
      ...lessonSnapshot(
        dueLesson(FIRST_MIGRATED_AT + 16, "off"),
        EPOCH_ONE,
        null,
      ),
      securityEpoch: 3,
    });
    expect(held.windowNode()).toBeNull();
    await held.refreshList();
    expect(held.rig.handle.store.getState().accessLost).toBe(false);
    expect(held.rig.handle.store.getState().lesson).toEqual(
      dueLesson(FIRST_MIGRATED_AT + 16, "off"),
    );
    await held.waitForWholeList();
    await waitFor(() => expect(held.windowNode()).not.toBeNull());
  });

  it.each(["input", "paste", "composition"] as const)(
    "%s keeps the lesson away until the person leaves the text field",
    async (kind) => {
      const task = await openTask(defaultTask());
      await task.waitForWholeList();
      const field = screen.getByTestId("beside-window-textarea");
      act(() => field.focus());
      if (kind === "input") {
        fireEvent.input(field, { target: { value: "typed" } });
      } else if (kind === "paste") {
        fireEvent.paste(field);
      } else {
        fireEvent.compositionStart(field);
      }
      await task.say(dueLesson(FIRST_MIGRATED_AT + 17, "off"), EPOCH_ONE);
      if (kind === "composition") {
        fireEvent.compositionEnd(field);
      }
      expect(task.windowNode()).toBeNull();
      act(() => screen.getByTestId("outside-app-control").focus());
      await waitFor(() => expect(task.windowNode()).not.toBeNull());
    },
  );

  it("does not treat focus alone as typing", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => screen.getByTestId("beside-window-textarea").focus());
    await task.say(dueLesson(FIRST_MIGRATED_AT + 18, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("keeps focus in the big window from the first running frame", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
        },
      });
    });
    const hostedChatControl = screen.getByTestId("hosted-chat-control");
    act(() => hostedChatControl.focus());
    expect(document.activeElement).toBe(task.windowNode());

    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 23, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    act(() => hostedChatControl.focus());
    expect(document.activeElement).toBe(task.windowNode());

    const outside = screen.getByTestId("outside-app-control");
    act(() => outside.focus());
    expect(document.activeElement).toBe(outside);
  });

  it("holds for dictation of this task, but not a dictation of another task", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    task.renderAgain({
      dictationEpicId: task.rig.handle.epicId,
      dictationPending: true,
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 19, "off"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    task.renderAgain({ dictationPending: false });
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    task.leave();
    const otherTask = await openTask(defaultTask());
    await otherTask.waitForWholeList();
    otherTask.renderAgain({
      dictationEpicId: "another-task",
      dictationPending: true,
    });
    await otherTask.say(dueLesson(FIRST_MIGRATED_AT + 21, "off"), EPOCH_ONE);
    await waitFor(() => expect(otherTask.windowNode()).not.toBeNull());
  });

  it("shows the wait window during migration, then opens the lesson for its due word", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
        },
      });
    });
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 20, "off"), EPOCH_ONE);
    expect(screen.queryByRole("heading", { name: DUE_COPY })).toBeNull();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: DUE_COPY })).not.toBeNull(),
    );
  });
});
