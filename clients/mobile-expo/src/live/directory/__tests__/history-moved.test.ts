import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { historyFeed } from "../history";
import { recentTasks } from "../recent-tasks";
import {
  chatUpsert,
  fakeComputer,
  foundContexts,
  listTask,
  recordFeed,
  search,
  storage,
  taskIdsIn,
  taskPage,
} from "./support";

vi.mock("react-native", async () => (await import("./support")).reactNative);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  storage.clear();
});
afterEach(() => vi.useRealTimers());

async function lists(contexts: "answered" | "failing") {
  const computer = fakeComputer();
  let failing = contexts === "failing";
  computer.answer("epic.listTasks", () =>
    taskPage([listTask("a", 30, {}), listTask("b", 20, {})], {
      hasMore: true,
      nextCursor: "next",
    }),
  );
  computer.answer("epic.getTaskContexts", (params) => {
    if (failing) throw new Error("Not now.");
    return foundContexts(params, ["far"]);
  });
  const recent = recentTasks(computer.computer);
  const feed = historyFeed(computer.computer, search);
  const byTitle = historyFeed(computer.computer, {
    ...search,
    sort: "title-asc",
  });
  for (const list of [recent, feed, byTitle]) list.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(10);
  const stream = recordFeed(computer);
  let revision = 0;
  return {
    recent,
    feed,
    byTitle,
    answerContexts() {
      failing = false;
    },
    asked: () => computer.asked("epic.getTaskContexts").map(taskIdsIn),
    async changed(taskId: string, at: number): Promise<void> {
      revision += 1;
      stream.emit(
        chatUpsert(taskId, at, {
          chatId: `chat-${revision}`,
          ownerUserId: "me",
          origin: "own",
        }),
        null,
      );
      await vi.advanceTimersByTimeAsync(10);
    },
    recentIds: () => recent.get().items.map(({ row }) => row.id),
    feedIds: () => feed.get().items.map(({ epicId }) => epicId),
  };
}

describe("a task changed past the loaded pages", () => {
  it("goes to the top of both lists from one read", async () => {
    const { byTitle, feed, asked, changed, recentIds, feedIds } =
      await lists("answered");
    await changed("far", 100);

    expect(asked()).toEqual([["far"]]);
    expect(recentIds()).toEqual(["far", "a", "b"]);
    expect(feedIds()).toEqual(["far", "a", "b"]);
    expect(feed.get().items[0]).toMatchObject({
      recentAtMs: 100,
      isLocalHome: true,
    });
    expect(byTitle.get().items.map(({ epicId }) => epicId)).toEqual(["a", "b"]);
  });

  it("is asked for again after a failed read", async () => {
    const { answerContexts, asked, changed, recentIds, feedIds } =
      await lists("failing");
    await changed("far", 100);
    expect(asked()).toEqual([["far"]]);
    expect(feedIds()).toEqual(["a", "b"]);

    answerContexts();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(asked()).toEqual([["far"], ["far"]]);
    expect(recentIds()).toEqual(["far", "a", "b"]);
    expect(feedIds()).toEqual(["far", "a", "b"]);
  });

  it("keeps the rows that did not change", async () => {
    const { recent, feed, asked, changed, feedIds } = await lists("answered");
    await changed("far", 100);
    const [farRow, aRow] = recent.get().items;
    const [farItem, aItem] = feed.get().items;

    await changed("b", 110);
    expect(feedIds()).toEqual(["b", "far", "a"]);
    expect(asked()).toEqual([["far"]]);
    expect(recent.get().items.slice(1)).toEqual([farRow, aRow]);
    expect(recent.get().items[1]).toBe(farRow);
    expect(recent.get().items[2]).toBe(aRow);
    expect(feed.get().items[1]).toBe(farItem);
    expect(feed.get().items[2]).toBe(aItem);
  });

  it("keeps the first one while a second is read", async () => {
    const { feed, asked, changed, feedIds } = await lists("answered");
    await changed("far", 100);
    const [far] = feed.get().items;

    await changed("farther", 120);
    expect(asked()).toEqual([["far"], ["far", "farther"]]);
    expect(feedIds()).toEqual(["farther", "far", "a", "b"]);
    expect(feed.get().items[1]).toBe(far);
  });
});
