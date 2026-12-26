import type { ReactNode } from "react";
import { Bot, Layers } from "lucide-react";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import { agentShown } from "@/lib/skill-store/skill-store-words";

/** The sign beside an agent's name: a bot, or the task where the task stands for it. None for a person or a repository. */
export function AuthorChatMark(props: { readonly author: Author }): ReactNode {
  const agent = agentShown(props.author);
  if (agent === null) return null;
  const Icon = agent.kind === "task" ? Layers : Bot;
  return <Icon className="size-3 shrink-0" aria-hidden />;
}
