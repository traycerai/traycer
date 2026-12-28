import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import * as beforeNowPairModule from "@/components/migration-lesson/before-now-pairs";
import {
  HOST_ID,
  defaultTask,
  listOf,
  openTask,
  saved,
  type OpenedTask,
  type WindowTaskOptions,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";

const EPOCH = "lesson-epoch-1";
const FIRST_MIGRATED_AT = 42;

function dueLesson(migratedAt: number): EpicMigrationLesson {
  return { state: "due", migratedAt, hideForOtherTasks: "off" };
}

const unknownWords = vi.hoisted(() => ({
  openThere: "Open this task there to update it." as string | null,
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));
vi.mock("@/components/task-bots/task-panel/use-not-updated-words", () => ({
  useNotUpdatedWords: () => ({
    line: "Not updated yet",
    notice: "",
    openThere: unknownWords.openThere,
  }),
}));

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  unknownWords.openThere = "Open this task there to update it.";
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1024,
  });
});

function unknownChat(chatId: string, createdAt: number): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: "lesson-viewer",
    originHostId: HOST_ID,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt,
    updatedAt: createdAt + 1,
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
}

function taskWithChats(
  chats: readonly ChatRecordSummaryV116[],
): WindowTaskOptions {
  return {
    ...defaultTask(),
    ignoreCloseAbort: false,
    epicId: undefined,
    firstFrameIsMigration: false,
    listAnswer: () => Promise.resolve(listOf(chats)),
    cloudListAnswer: () => Promise.resolve({ chats: [] }),
    closeAnswer: () => Promise.resolve(saved()),
  };
}

async function showLesson(task: OpenedTask, migratedAt: number): Promise<void> {
  await task.waitForWholeList();
  await task.say(dueLesson(migratedAt), EPOCH);
  await waitFor(() => expect(task.windowNode()).not.toBeNull());
}

function bot(index: number): ChatRecordSummaryV116 {
  return {
    ...unknownChat(`search bot ${String(index)}`, 1),
    chatKind: "bot",
    oldHistory: { version: 1, state: "unfolded" },
  };
}

describe("large migration task", () => {
  it("keeps Find a chat after the list drops from 11 chats to 10", async () => {
    const chats = Array.from({ length: 11 }, (_, index) => bot(index));
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 60);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "search bot 10" } });

    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: task.epicId,
          chatId: "search bot 10",
          ownerUserId: "lesson-viewer",
          originHostId: HOST_ID,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
    });
    await waitFor(() =>
      expect(task.rig.handle.store.getState().chats.allIds).toHaveLength(10),
    );
    const retainedSearch = screen.getByRole("searchbox", {
      name: "Find a chat",
    });
    expect((retainedSearch as HTMLInputElement).value).toBe("search bot 10");
    fireEvent.change(retainedSearch, { target: { value: "" } });
    await waitFor(() =>
      expect(
        screen.queryByRole("searchbox", { name: "Find a chat" }),
      ).toBeNull(),
    );
    expect(task.rig.handle.store.getState().chats.allIds).toHaveLength(10);
  });

  it("finds both bots from one old group, then removes a chat that is taken away", async () => {
    const parent = {
      ...unknownChat("old parent", 1),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const promoted = [
      {
        ...unknownChat("needle alpha", 2),
        chatKind: "bot" as const,
        oldHistory: {
          version: 1 as const,
          state: "unfolded" as const,
          parentBefore: "old parent",
        },
      },
      {
        ...unknownChat("needle beta", 3),
        chatKind: "bot" as const,
        oldHistory: {
          version: 1 as const,
          state: "unfolded" as const,
          parentBefore: "old parent",
        },
      },
    ];
    const otherBots = Array.from({ length: 8 }, (_, index) => ({
      ...unknownChat(`other ${String(index)}`, index + 4),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    }));
    const task = await openTask(
      taskWithChats([parent, ...promoted, ...otherBots]),
    );
    await showLesson(task, FIRST_MIGRATED_AT + 61);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "NEEDLE" } });
    expect(
      screen.getAllByRole("button", { name: "needle alpha" }),
    ).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "needle beta" })).toHaveLength(
      2,
    );

    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: task.epicId,
          chatId: "needle alpha",
          ownerUserId: "lesson-viewer",
          originHostId: HOST_ID,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
    });
    await waitFor(() =>
      expect(
        screen.queryAllByRole("button", { name: "needle alpha" }),
      ).toHaveLength(0),
    );
    expect(screen.getAllByRole("button", { name: "needle beta" })).toHaveLength(
      2,
    );
  });

  it("works out Before once when ten identical list answers arrive", async () => {
    const pairs = vi.spyOn(beforeNowPairModule, "beforeNowPairs");
    const task = await openTask(taskWithChats([bot(0)]));
    await showLesson(task, FIRST_MIGRATED_AT + 62);
    expect(pairs).toHaveBeenCalledTimes(1);

    for (let answer = 0; answer < 10; answer += 1) {
      const { allIds, byId } = task.rig.handle.store.getState().chats;
      act(() => {
        task.rig.handle.store.setState({
          chats: {
            allIds: [...allIds],
            byId: Object.fromEntries(allIds.map((id) => [id, { ...byId[id] }])),
          },
        });
      });
    }
    expect(pairs).toHaveBeenCalledTimes(1);
  });

  it("shows 50 matches, then 50, then the last 20 in a 120 chat search", async () => {
    const chats = Array.from({ length: 120 }, (_, index) => bot(index));
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 64);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a chat" }), {
      target: { value: "search bot" },
    });

    expect(
      screen.getAllByRole("button", { name: "Show 50 more" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: /^search bot / }),
    ).toHaveLength(100);
    fireEvent.click(screen.getAllByRole("button", { name: "Show 50 more" })[0]);
    expect(
      screen.getAllByRole("button", { name: "Show 20 more" }),
    ).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Show 20 more" })[0]);
    expect(screen.queryByRole("button", { name: /^Show .* more$/ })).toBeNull();
    expect(
      ["Before", "Now"].map((side) =>
        screen.getAllByRole("group", { name: side }).reduce(
          (count, group) =>
            count +
            within(group).queryAllByRole("button", {
              name: /^search bot /,
            }).length,
          0,
        ),
      ),
    ).toEqual([120, 120]);
  });

  it("says when a phone side has no match and when neither side has one", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    fireEvent(window, new Event("resize"));
    const newChat = {
      ...unknownChat("new since", FIRST_MIGRATED_AT + 70),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "new" as const },
    };
    const task = await openTask(
      taskWithChats([...Array.from({ length: 10 }, (_, i) => bot(i)), newChat]),
    );
    await showLesson(task, FIRST_MIGRATED_AT + 60);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "new since" } });
    expect(screen.getByText("No match in Before.")).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^Now/ }));
    expect(screen.getByRole("button", { name: "new since" })).not.toBeNull();
    fireEvent.change(search, { target: { value: "no such chat" } });
    expect(screen.getAllByText("No chat with that name.")).toHaveLength(2);
    fireEvent.click(screen.getByRole("tab", { name: /^Before/ }));
    expect(screen.getAllByText("No chat with that name.")).toHaveLength(2);
  });

  it("counts one grey archived parent in the row number but not the worker total", async () => {
    const task = await openTask(
      taskWithChats([
        { ...bot(0), chatId: "bot", title: "Bot" },
        ...Array.from({ length: 14 }, (_, index) => {
          const id = `worker-${String(index + 1)}`;
          const archived = index === 5;
          const worker = unknownChat(id, index + 2);
          return {
            ...worker,
            parentChatId: index === 6 ? "worker-6" : "bot",
            parentKind: index === 6 ? ("agent" as const) : ("bot" as const),
            chatKind: "agent" as const,
            oldHistory: {
              version: 1 as const,
              state: "unfolded" as const,
              parentBefore: "bot",
            },
            archived,
            archivedAt: archived ? 99 : null,
          };
        }),
      ]),
    );
    await showLesson(task, FIRST_MIGRATED_AT + 63);
    fireEvent.click(screen.getByRole("button", { name: "13 workers" }));
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    const lastWorker = screen
      .getAllByRole("button", { name: "worker-14" })
      .at(-1);
    if (lastWorker === undefined) throw new Error("Missing last worker row");
    expect(lastWorker.getAttribute("aria-describedby")).not.toBeNull();
    expect(
      document.getElementById(lastWorker.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("row 13 of 13");
    const archivedRow = screen.getByRole("button", { name: "worker-6" });
    const archivedDescription = archivedRow.getAttribute("aria-describedby");
    expect(archivedDescription).not.toBeNull();
    expect(
      document.getElementById(archivedDescription ?? "")?.textContent,
    ).toBe("a worker for Bot");
  });
});
