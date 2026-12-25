import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { describe, expect, it, vi } from "vitest";
import { threadKey, threadsByAnchor } from "../threads-at";

vi.mock("../../../../../live/directory/task", () => ({ openTask: vi.fn() }));
vi.mock("../../context", () => ({ useTranscript: vi.fn() }));

const bot: TaskChatRow = {
  id: "bot",
  title: "Bot",
  parentId: null,
  threadOf: null,
  chatKind: "bot",
  parentKind: "unconfirmed",
  appearance: undefined,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  ownedByViewer: true,
  hostId: "computer-a",
  userId: "person-a",
  starterUserId: null,
  pendingMove: false,
};

function thread(id: string, createdAt: number): TaskChatRow {
  return {
    ...bot,
    id,
    chatKind: "thread",
    threadOf: bot.id,
    anchorMessageId: "message-1",
    createdAt,
  };
}

describe("threadsByAnchor", () => {
  it("lists the threads of a bot by message, oldest first", () => {
    const newer = thread("newer", 30);
    const older = thread("older", 20);
    const moved = { ...thread("moved", 40), hostId: "computer-b" };
    const other = { ...thread("other", 10), anchorMessageId: "message-2" };

    expect([...threadsByAnchor([newer, bot, moved, other, older])]).toEqual([
      [threadKey("bot", "message-1"), [older, newer, moved]],
      [threadKey("bot", "message-2"), [other]],
    ]);
  });

  it.each<[string, Partial<TaskChatRow>]>([
    ["an archived thread", { archivedAt: 5 }],
    ["another person's thread", { ownedByViewer: false }],
    ["a thread of an unknown bot", { threadOf: "missing" }],
    ["a thread whose owner is not the bot's", { userId: "person-b" }],
    ["a thread with no computer under a bot with one", { hostId: null }],
    ["a thread with no starting message", { anchorMessageId: undefined }],
  ])("leaves out %s", (_, change) => {
    const rows = [bot, { ...thread("t", 2), ...change }];

    expect(threadsByAnchor(rows).size).toBe(0);
  });
});
