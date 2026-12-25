import "../../__tests__/storage";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { expect, it, vi } from "vitest";
import type { TaskLive } from "../../../../live/directory/task";
import { cloudChat, HOST, taskLive, VIEWER } from "../../__tests__/fixtures";
import { readSides, sidesKey } from "../sides";

// The live task feed reaches React Native. Sides read only the task given.
vi.mock("../../../../live/directory/task", () => ({ openTask: vi.fn() }));

function projection(
  id: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    userId: VIEWER,
    ownedByViewer: true,
    hostId: HOST,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    pendingMove: false,
    chatKind: "bot",
    ...overrides,
  };
}

const branch = (id: string, bot: string): ChatProjection =>
  projection(id, { chatKind: "thread", threadOf: bot, parentId: bot });

const chats = [
  projection("one", {}),
  branch("one-thread", "one"),
  projection("two", {}),
  branch("two-thread", "two"),
  projection("helper", { chatKind: "agent", parentId: "one" }),
];
const census: TaskLive["census"] = {
  chats: {
    byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    allIds: chats.map((chat) => chat.id),
  },
  chatMigration: taskLive({}).census.chatMigration,
};
const live = taskLive({ census });

function sides(task: TaskLive, from: string, to: string) {
  const { a, b } = readSides(sidesKey(task, from, to));
  return [[...a].sort(), [...b].sort()];
}

it("puts each bot's threads on its side", () => {
  expect(sides(live, "one", "two")).toEqual([
    ["one", "one-thread"],
    ["two", "two-thread"],
  ]);
});

it("keeps a bot's own thread on the other side of their conversation", () => {
  expect(sides(live, "one", "one-thread")).toEqual([["one"], ["one-thread"]]);
});

it("stands a worker alone", () => {
  expect(sides(live, "helper", "two")[0]).toEqual(["helper"]);
});

it("stands a bot alone when its id also names another owner's chat", () => {
  const forked = taskLive({
    census,
    cloudChats: [
      cloudChat("one", {}),
      cloudChat("one", {
        identity: { taskId: "task", chatId: "one", ownerUserId: "other" },
      }),
    ],
  });
  expect(sides(forked, "one", "two")[0]).toEqual(["one"]);
});
