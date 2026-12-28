import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import * as beforeNowPairModule from "@/components/migration-lesson/before-now-pairs";
import {
  beforeNowPairs,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
import { BeforeNowWait } from "@/components/migration-lesson/before-now-view";
import {
  NOTHING_LIT_OR_OPEN,
  withChanged,
} from "@/components/migration-lesson/before-now-state";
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
import {
  putChange,
  roleChangeKey,
  useRoleChangeStore,
} from "@/lib/chat-role-change/role-change-store";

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
  useRoleChangeStore.setState(useRoleChangeStore.getInitialState(), true);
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

function oldWorker(
  chatId: string,
  createdAt: number,
  parentChatId: string,
  parentKind: ChatRecordSummaryV116["parentKind"],
): ChatRecordSummaryV116 {
  return {
    ...unknownChat(chatId, createdAt),
    parentChatId,
    parentKind,
    chatKind: "agent",
    archived: false,
    archivedAt: null,
    oldHistory: {
      version: 1,
      state: "unfolded",
      parentBefore: parentChatId,
    },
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

  it("keeps a matching chat after rename until the search text changes", async () => {
    const task = await openTask(
      taskWithChats(Array.from({ length: 11 }, (_, index) => bot(index))),
    );
    await showLesson(task, FIRST_MIGRATED_AT + 60);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "search bot 0" } });
    act(() => {
      const { allIds, byId } = task.rig.handle.store.getState().chats;
      const current = byId["search bot 0"];
      task.rig.handle.store.setState({
        chats: {
          allIds,
          byId: {
            ...byId,
            "search bot 0": { ...current, title: "renamed chat" },
          },
        },
      });
    });
    expect(
      screen.getAllByRole("button", { name: "renamed chat" }),
    ).toHaveLength(2);
    fireEvent.change(search, { target: { value: "renamed" } });
    fireEvent.change(search, { target: { value: "search bot 0" } });
    expect(
      screen.queryAllByRole("button", { name: "renamed chat" }),
    ).toHaveLength(0);
  });

  it("scrolls the refused search result into view when search clears", async () => {
    const chats = [
      { ...bot(0), chatId: "parent", title: "Bot" },
      ...Array.from({ length: 340 }, (_, index) =>
        oldWorker(`Worker ${String(index + 1)}`, index + 2, "parent", "chat"),
      ),
    ];
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 60);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "Worker 200" } });
    putChange(roleChangeKey("lesson-viewer", task.epicId, "Worker 200"), {
      kind: "refused",
      refusal: { hostId: HOST_ID, reason: "busy", connections: [] },
      place: null,
      stoodAtPress: null,
      stood: null,
      isListLate: false,
    });
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    scrollIntoView.mockClear();
    fireEvent.change(search, { target: { value: "" } });
    const row = screen.getByRole("button", { name: "Worker 200" });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.contexts).toContain(row);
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
    const chats = Array.from({ length: 120 }, (_, index) => ({
      ...bot(index),
      createdAt: 1,
    }));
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

  it("keeps the hundredth refused match and counts the last 19 after one more press", async () => {
    const chats = Array.from({ length: 120 }, (_, index) => ({
      ...bot(index),
      createdAt: 1,
    }));
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 64);
    const search = screen.getByRole("searchbox", { name: "Find a chat" });
    fireEvent.change(search, { target: { value: "search bot" } });
    putChange(roleChangeKey("lesson-viewer", task.epicId, "search bot 99"), {
      kind: "refused",
      refusal: { hostId: HOST_ID, reason: "busy", connections: [] },
      place: null,
      stoodAtPress: null,
      stood: null,
      isListLate: false,
    });
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^search bot / }),
      ).toHaveLength(102),
    );
    expect(
      screen.getAllByRole("button", { name: "Show 50 more" }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show 50 more" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^search bot / }),
      ).toHaveLength(202),
    );
    expect(screen.getByRole("button", { name: "Show 19 more" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 19 more" }));
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^search bot / }),
      ).toHaveLength(240),
    );
    expect(screen.queryByRole("button", { name: /^Show .* more$/ })).toBeNull();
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
          const worker = oldWorker(
            id,
            index + 2,
            index === 6 ? "worker-6" : "bot",
            "chat",
          );
          return archived
            ? { ...worker, archived: true, archivedAt: index + 3 }
            : worker;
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
    const archivedRow = within(
      screen.getByRole("group", { name: "Now" }),
    ).getByRole("button", { name: "worker-6" });
    const archivedDescription = archivedRow.getAttribute("aria-describedby");
    expect(archivedDescription).not.toBeNull();
    expect(
      document.getElementById(archivedDescription ?? "")?.textContent,
    ).toBe("a worker for Bot");
  });

  it("does not scroll the changed row again when a wait receives new pairs", async () => {
    const old = (
      id: string,
      kind: BeforeNowChat["kind"],
      wasUnder: string | null,
    ): BeforeNowChat => ({
      id,
      name: id,
      appearance: null,
      wasUnder,
      kind,
      isUnder: wasUnder,
      threadOf: null,
      isNew: false,
      isArchived: false,
    });
    const chats = [
      old("wait-bot", "bot", null),
      ...Array.from({ length: 20 }, (_, index) =>
        old(`wait-worker-${String(index + 1)}`, "worker", "wait-bot"),
      ),
    ];
    const pairs = beforeNowPairs(chats);
    const changed = withChanged(NOTHING_LIT_OR_OPEN, pairs, "wait-worker-15");
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const view = render(
      <BeforeNowWait
        shown={{ side: "now", onSideChange: () => undefined }}
        pairs={pairs}
        state={changed}
        onStateChange={() => undefined}
        nowRowEnd={null}
        nowSlot="Waiting"
        showsNumbers={false}
        archived={{ before: 0, now: 0 }}
        spoken={null}
      />,
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    for (const answer of ["late-answer", "later-answer"]) {
      const later = beforeNowPairs([...chats, old(answer, "bot", null)]);
      view.rerender(
        <BeforeNowWait
          shown={{ side: "now", onSideChange: () => undefined }}
          pairs={later}
          state={changed}
          onStateChange={() => undefined}
          nowRowEnd={null}
          nowSlot="Waiting"
          showsNumbers={false}
          archived={{ before: 0, now: 0 }}
          spoken={null}
        />,
      );
    }
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("opens and scrolls to a refused row in its folded worker group", async () => {
    const chats = [
      { ...bot(0), chatId: "parent", title: "Bot" },
      ...Array.from({ length: 40 }, (_, index) =>
        oldWorker(`Worker ${String(index + 1)}`, index + 2, "parent", "chat"),
      ),
    ];
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 60);
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    act(() => {
      putChange(roleChangeKey("lesson-viewer", task.epicId, "Worker 30"), {
        kind: "refused",
        refusal: { hostId: HOST_ID, reason: "busy", connections: [] },
        place: { kind: "bot" },
        stoodAtPress: null,
        stood: null,
        isListLate: false,
      });
    });
    const nowGroup = screen.getByRole("group", { name: "Now" });
    const now = within(nowGroup);
    await waitFor(() => {
      const row = now.getByRole("button", { name: "Worker 30" });
      expect(
        now
          .getByRole("button", { name: "40 workers" })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      expect(now.getByRole("status")).not.toBeNull();
      expect(scrollIntoView.mock.contexts).toContain(row);
    });
  });

  it("shows a refusal that was already in the store when its worker group opens", async () => {
    const chats = [
      { ...bot(0), chatId: "parent", title: "Bot" },
      ...Array.from({ length: 40 }, (_, index) =>
        oldWorker(`Worker ${String(index + 1)}`, index + 2, "parent", "chat"),
      ),
    ];
    const task = await openTask(taskWithChats(chats));
    putChange(roleChangeKey("lesson-viewer", task.epicId, "Worker 30"), {
      kind: "refused",
      refusal: { hostId: HOST_ID, reason: "busy", connections: [] },
      place: { kind: "bot" },
      stoodAtPress: null,
      stood: null,
      isListLate: false,
    });
    await showLesson(task, FIRST_MIGRATED_AT + 60);

    const nowGroup = screen.getByRole("group", { name: "Now" });
    const now = within(nowGroup);
    const workers = now.getByRole("button", { name: "40 workers" });
    expect(workers.getAttribute("aria-expanded")).toBe("false");
    expect(now.queryByRole("button", { name: "Worker 30" })).toBeNull();

    fireEvent.click(workers);
    await waitFor(() =>
      expect(workers.getAttribute("aria-expanded")).toBe("true"),
    );
    const names = [
      ...nowGroup.querySelectorAll<HTMLElement>("[data-now-row^='Worker']"),
    ].map((row) => row.getAttribute("data-now-row"));
    expect(names).toEqual([
      ...Array.from(
        { length: 10 },
        (_, index) => `Worker ${String(index + 1)}`,
      ),
      "Worker 30",
    ]);
    expect(now.getByRole("status")).not.toBeNull();
    expect(now.getByRole("button", { name: "Show 29 more" })).not.toBeNull();
  });

  it("keeps all 50 old chats open when the fifty-first arrives", async () => {
    const chats = [
      { ...bot(0), chatId: "parent", title: "Bot" },
      ...Array.from({ length: 49 }, (_, index) =>
        oldWorker(`old ${String(index + 1)}`, index + 2, "parent", "chat"),
      ),
    ];
    const task = await openTask(taskWithChats(chats));
    await showLesson(task, FIRST_MIGRATED_AT + 60);
    expect(screen.getAllByRole("button", { name: /^old / })).toHaveLength(49);
    const next = oldWorker("old 50", 51, "parent", "chat");
    const { docResident: _docResident, ...record } = next;
    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: task.epicId,
          record: { ...record, ownerEpoch: "unstated" },
        },
      ]);
    });
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^old / })).toHaveLength(50),
    );
    expect(
      screen.queryByRole("button", { name: "51 chats inside" }),
    ).toBeNull();
  });
});
