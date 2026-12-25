import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationResult,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { EMPTY_PROJECTED_SLICES } from "@/stores/epics/open-epic/types";
import { taskPanelChatList } from "../chat-rows";
import {
  summarizeTaskBots,
  taskChatRowOf,
} from "../task-panel/task-bots-model";

/**
 * A chat with no stated kind under a parent the task does not show may still
 * be a child of a chat not arrived yet, so it has none of what only a bot
 * has: no row in the Bots list and no place in the task's bot count.
 */
describe("a chat whose role rests on a parent the task has not shown", () => {
  const bot = chatProjection("bot", { chatKind: "bot" });
  const adopted = chatProjection("adopted", {
    parentId: "not-arrived",
    parentKind: "none",
  });
  const chats = {
    byId: { bot, adopted },
    allIds: ["bot", "adopted"],
  };

  it("is not one of the task's bots", () => {
    const bots = summarizeTaskBots({
      chats: [bot, adopted].map((chat) => taskChatRowOf(chat, {})),
      census: censusOf({ chatIds: chats.allIds, uncheckedChatIds: [] }),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    expect(bots.map((summary) => summary.chat.id)).toEqual(["bot"]);
  });

  it("has no row in the task panel", () => {
    const state = {
      ...EMPTY_PROJECTED_SLICES,
      chats,
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    };
    expect(taskPanelChatList(state, "adopted")).toBeNull();
    expect(taskPanelChatList(state, "bot")).toBe("bots");
  });
});

/**
 * A chat its own computer could not check waits for no parent: that computer
 * read the task and found none, so the chat is listed, read-only by its
 * powers, rather than hidden.
 */
describe("a chat its computer could not check, under a parent the task has not shown", () => {
  const bot = chatProjection("bot", { chatKind: "bot" });
  const unchecked = chatProjection("unchecked", {
    parentId: "elsewhere",
    parentKind: "none",
  });
  const child = chatProjection("child", {
    parentId: "bot",
    parentKind: "chat",
  });
  const chats = {
    byId: { bot, unchecked, child },
    allIds: ["bot", "unchecked", "child"],
  };
  const result: ChatMigrationResult = {
    runId: 3,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [
      { chatId: "unchecked", ownerUserId: "user-1", reason: "no-evidence" },
      { chatId: "child", ownerUserId: "user-1", reason: "no-evidence" },
    ],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 2, setAside: 0, waiting: 0 },
  };
  const state = {
    ...EMPTY_PROJECTED_SLICES,
    chats,
    chatMigration: { ...EMPTY_CHAT_MIGRATION_SLICE, result },
  };

  it("is one of the task's bots", () => {
    const bots = summarizeTaskBots({
      chats: [bot, unchecked, child].map((chat) => taskChatRowOf(chat, {})),
      census: censusOf({
        chatIds: chats.allIds,
        uncheckedChatIds: ["unchecked", "child"],
      }),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    });
    expect(bots.map((summary) => summary.chat.id)).toEqual([
      "bot",
      "unchecked",
    ]);
  });

  it("has a Bots row in the task panel, and one under a chat of the task stays an agent", () => {
    expect(taskPanelChatList(state, "unchecked")).toBe("bots");
    expect(taskPanelChatList(state, "child")).toBe("agents");
  });

  it("names no chat of another owner that shares the id", () => {
    const theirs = { ...unchecked, userId: "user-2" };
    const other = {
      ...state,
      chats: {
        byId: { bot, unchecked: theirs, child },
        allIds: chats.allIds,
      },
    };
    expect(taskPanelChatList(other, "unchecked")).toBeNull();
  });
});
