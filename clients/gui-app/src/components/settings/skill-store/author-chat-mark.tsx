import type { ReactNode } from "react";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import { agentShown } from "@/lib/skill-store/skill-store-words";
import { AgentMark } from "./agent-mark";

/** The sign beside an agent's name: its bot's, or its task's. None for a person or a repository. */
export function AuthorChatMark(props: { readonly author: Author }): ReactNode {
  const agent = agentShown(props.author);
  return agent === null ? null : (
    <AgentMark
      agent={agent}
      taskId={props.author.agent?.taskId ?? null}
      size="name"
    />
  );
}
