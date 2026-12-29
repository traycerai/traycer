import { describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  render,
  waitFor,
  within,
} from "@testing-library/react";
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
  openTask,
  bot,
  FIRST_MIGRATED_AT,
  oldWorker,
  showLesson,
  taskWithChats,
  unknownChat,
} from "./migration-large-task-rig";
import {
  putChange,
  roleChangeKey,
} from "@/lib/chat-role-change/role-change-store";

async function waitTwoAnimationFrames(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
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
    await waitTwoAnimationFrames();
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
      await waitTwoAnimationFrames();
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
