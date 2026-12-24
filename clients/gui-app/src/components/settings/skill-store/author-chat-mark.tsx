import type { ReactNode } from "react";
import { Bot } from "lucide-react";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import type { ResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import { authorIsAgent } from "@/lib/skill-store/skill-store-words";

/**
 * The mark the app draws beside an agent's name: its bot mascot sprite,
 * thread mark, or worker mark when known, falling back to a plain bot icon
 * when redacted or unmarked.
 */
export function AuthorChatMark(props: { readonly author: Author }): ReactNode {
  const agentMark = authorIsAgent(props.author) ? (
    <Bot className="size-3 shrink-0" aria-hidden />
  ) : null;
  return (
    <ResolvedTaskChatMarkIcon
      mark={authorChatMark(props.author)}
      className="size-3"
      fallback={agentMark}
      mascotSize={12}
    />
  );
}

/**
 * The chat mark the app gives the agent that saved a version: a bot's mascot
 * in the bot's saved look, a thread's mark, or a worker's mark. Null for a
 * person and a repository, an agent whose computer did not say what it is, and a
 * bot this person cannot open, whose look they are not told, or whose chat a
 * server from before it was sent leaves out.
 */
function authorChatMark(author: Author): ResolvedTaskChatMark | null {
  const { agent, bot } = author;
  if (agent?.kind === "worker") return { kind: "agent" };
  if (agent?.kind === "agent") return null;
  if (agent !== null && agent.botChatId !== null) return { kind: "thread" };
  if (bot === null || bot.chatId === null || bot.name === null) return null;
  return { kind: "bot", chatId: bot.chatId, appearance: bot.appearance };
}
