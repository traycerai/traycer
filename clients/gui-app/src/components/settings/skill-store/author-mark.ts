import type { ResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import type { Author } from "@/lib/skill-store/skill-store-answers";

/**
 * The chat mark the app gives the agent that saved a version: a bot's mascot
 * in the bot's saved look, a thread's mark, or a worker's mark. Null for a
 * person and a repository, an agent whose computer did not say what it is, and a
 * bot this person cannot open, whose look they are not told, or whose chat a
 * server from before it was sent leaves out.
 */
export function authorChatMark(author: Author): ResolvedTaskChatMark | null {
  const { agent, bot } = author;
  if (agent?.kind === "worker") return { kind: "agent" };
  if (agent?.kind === "agent") return null;
  if (agent !== null && agent.botChatId !== null) return { kind: "thread" };
  if (bot === null || bot.chatId === null || bot.name === null) return null;
  return { kind: "bot", chatId: bot.chatId, appearance: bot.appearance };
}
