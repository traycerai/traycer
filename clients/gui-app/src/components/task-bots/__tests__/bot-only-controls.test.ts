import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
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
  const adopted = chatProjection("adopted", { parentId: "not-arrived" });
  const chats = {
    byId: { bot, adopted },
    allIds: ["bot", "adopted"],
  };

  it("is not one of the task's bots", () => {
    const bots = summarizeTaskBots({
      chats: [bot, adopted].map(taskChatRowOf),
      terminalAgents: [],
      artifactIds: [],
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      stoppedAt: new Map(),
    });
    expect(bots.map((summary) => summary.chat.id)).toEqual(["bot"]);
  });

  it("has no row in the task panel", () => {
    const state = { ...EMPTY_PROJECTED_SLICES, chats };
    expect(taskPanelChatList(state, "adopted")).toBeNull();
    expect(taskPanelChatList(state, "bot")).toBe("bots");
  });
});
