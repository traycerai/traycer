import type { ReactNode } from "react";
import { Bot } from "lucide-react";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import { authorIsAgent } from "@/lib/skill-store/skill-store-words";
import { authorChatMark } from "./author-mark";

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
      taskId={null}
      className="size-3"
      fallback={agentMark}
      mascotSize={12}
    />
  );
}
