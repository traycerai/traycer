import "./storage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../client";
import type { TaskLive } from "../../../live/directory/task";
import {
  archiveBot,
  archivePlan,
  deletePlan,
  deleteTree,
  type ArchivePlan,
} from "../groups";
import { deleteChat, setChatArchived, stopChat } from "../writes";
import { chat, taskLive, thread, worker } from "./fixtures";

// The real module reaches React Native. These record what would be written.
vi.mock("../writes", () => ({
  Refusal: class Refusal extends Error {},
  deleteChat: vi.fn(),
  setChatArchived: vi.fn(),
  stopChat: vi.fn(),
}));

const bot = chat("bot", {});
const branch = thread("branch", "bot", {});
const helper = worker("helper", "bot", {});
const nested = worker("nested", "branch", {});
const rows = [bot, branch, helper, nested];

const computer: ComputerClient = {
  account: null,
  pool: () => null,
  copies: () => null,
  name: "Computer",
  remote: null,
  tasks: () => Promise.resolve([]),
  chats: () => Promise.resolve([]),
  open: () => {
    throw new Error("No chat is opened here.");
  },
  dispose: () => undefined,
};

const ids = (entries: readonly { readonly id: string }[]) =>
  entries.map((entry) => entry.id).sort();

const busy = (id: string): Partial<TaskLive> => ({
  activity: { turn: new Set(), working: new Set([id]) },
});

/** Each write in the order it was made. */
let written: string[] = [];

beforeEach(() => {
  written = [];
  vi.mocked(stopChat).mockReset();
  vi.mocked(stopChat).mockImplementation((_, place) => {
    written.push(`stop ${place.chatId}`);
    return Promise.resolve();
  });
  vi.mocked(setChatArchived).mockReset();
  vi.mocked(setChatArchived).mockImplementation((_, place) => {
    written.push(`archive ${place.chatId}`);
    return Promise.resolve("applied");
  });
  vi.mocked(deleteChat).mockReset();
  vi.mocked(deleteChat).mockImplementation((_, place) => {
    written.push(`delete ${place.chatId}`);
    return Promise.resolve("applied");
  });
});

describe("archivePlan", () => {
  it("takes the bot's threads and the workers under it and them, archived ones left out", () => {
    const plan = archivePlan(
      taskLive({
        rows: [...rows, worker("old", "bot", { archivedAt: 2 })],
        ...busy("nested"),
      }),
      bot,
    );
    expect(ids(plan.threads)).toEqual(["branch"]);
    expect(ids(plan.workers)).toEqual(["helper", "nested"]);
    expect(ids(plan.busy)).toEqual(["nested"]);
    expect(plan.refused).toBeNull();
  });

  it("is refused while another bot is under it", () => {
    const live = taskLive({
      rows: [...rows, chat("child-bot", { parentId: "bot" })],
    });
    expect(archivePlan(live, bot).refused).not.toBeNull();
  });
});

describe("archiveBot", () => {
  const plan = (): ArchivePlan =>
    archivePlan(taskLive({ rows, ...busy("nested") }), bot);
  const whenIdle = vi.fn(() => {
    written.push("idle");
    return Promise.resolve();
  });

  it("stops what is working, waits, then archives workers, threads and the bot", async () => {
    await archiveBot(computer, "task", plan(), whenIdle);
    expect(written.slice(0, 2)).toEqual(["stop nested", "idle"]);
    expect(written.slice(2, 4).sort()).toEqual([
      "archive helper",
      "archive nested",
    ]);
    expect(written.slice(4)).toEqual(["archive branch", "archive bot"]);
  });

  it("archives nothing when a stop fails", async () => {
    vi.mocked(stopChat).mockRejectedValue(new Error("no"));
    await expect(
      archiveBot(computer, "task", plan(), whenIdle),
    ).rejects.toThrow();
    expect(setChatArchived).not.toHaveBeenCalled();
  });

  it.each([
    ["a worker", "helper", ["helper", "nested"]],
    ["a thread", "branch", ["branch", "helper", "nested"]],
  ])(
    "leaves the bot in place when %s is not archived",
    async (_, held, tried) => {
      vi.mocked(setChatArchived).mockImplementation((_computer, place) => {
        written.push(`archive ${place.chatId}`);
        return place.chatId === held
          ? Promise.reject(new Error("no"))
          : Promise.resolve("applied");
      });
      await expect(
        archiveBot(computer, "task", plan(), whenIdle),
      ).rejects.toThrow();
      expect(
        written
          .filter((entry) => entry.startsWith("archive "))
          .map((entry) => entry.slice("archive ".length))
          .sort(),
      ).toEqual(tried);
    },
  );
});

describe("deletePlan", () => {
  it("deletes a bot's whole tree, each chat after everything under it", () => {
    const plan = deletePlan(taskLive({ rows }), bot, false);
    const order = plan.chats.map((entry) => entry.id);
    expect(order.at(-1)).toBe("bot");
    expect(order.indexOf("nested")).toBeLessThan(order.indexOf("branch"));
    expect(plan).toMatchObject({
      threads: 1,
      workers: 2,
      kept: 0,
      refused: null,
    });
  });

  it("deletes a thread alone and keeps what is under it", () => {
    const plan = deletePlan(taskLive({ rows }), branch, false);
    expect(ids(plan.chats)).toEqual(["branch"]);
    expect(plan.kept).toBe(1);
    expect(plan.refused).toBeNull();
  });

  it("takes a thread's workers when asked to", () => {
    const plan = deletePlan(taskLive({ rows }), branch, true);
    expect(ids(plan.chats)).toEqual(["branch", "nested"]);
  });

  it("lets a thread go alone while a chat under it is working", () => {
    const live = taskLive({ rows, ...busy("nested") });
    expect(deletePlan(live, branch, false).refused).toBeNull();
    expect(deletePlan(live, branch, true).refused).not.toBeNull();
  });

  it.each<[string, Partial<TaskLive>]>([
    ["a chat under it is working", { rows, ...busy("nested") }],
    [
      "a chat under it is someone else's",
      { rows: [...rows, worker("x", "bot", { ownedByViewer: false })] },
    ],
    [
      "a chat under it is being moved",
      { rows: [...rows, worker("x", "bot", { pendingMove: true })] },
    ],
    [
      "another bot is under it",
      { rows: [...rows, chat("x", { parentId: "bot" })] },
    ],
    [
      "a thread under it is another bot's",
      { rows: [...rows, thread("x", "other", { parentId: "bot" })] },
    ],
    [
      "one of its threads sits under another chat",
      { rows: [...rows, thread("x", "bot", { parentId: "elsewhere" })] },
    ],
  ])("refuses a bot while %s", (_, live) => {
    expect(deletePlan(taskLive(live), bot, false).refused).not.toBeNull();
  });
});

describe("deleteTree", () => {
  const plan = deletePlan(taskLive({ rows }), bot, false);

  it("deletes each chat in the plan's order", async () => {
    await deleteTree(computer, "task", bot, plan, false, () =>
      taskLive({ rows }),
    );
    expect(written).toEqual(plan.chats.map((entry) => `delete ${entry.id}`));
  });

  it.each<[string, Partial<TaskLive>]>([
    ["a chat starts working", { rows, ...busy("bot") }],
    ["a worker appears", { rows: [...rows, worker("late", "bot", {})] }],
    ["the chat is gone", { rows: [] }],
  ])("stops once %s", async (_, later) => {
    let reads = 0;
    await expect(
      deleteTree(computer, "task", bot, plan, false, () => {
        reads += 1;
        return taskLive(reads === 1 ? { rows } : later);
      }),
    ).rejects.toThrow();
    expect(written).toEqual([`delete ${plan.chats[0].id}`]);
  });
});
