import type { ReactNode } from "react";
import { GitBranch } from "lucide-react";
import { PersonAvatar } from "@/components/identity/person-avatar";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import { agentShown, authorName } from "@/lib/skill-store/skill-store-words";
import { AgentMark } from "./agent-mark";

/**
 * The small picture of who changed a skill, in the "Who" and "Last changed"
 * columns: a bot's mascot or a task's sign, a person's own picture or
 * initials, the Git mark for a repository. Every kind takes the same box, so
 * the names beside it line up. It is decoration: the name is always said
 * beside it or in the row's accessible text.
 */
export function AuthorPicture(props: { readonly author: Author }): ReactNode {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
    >
      <Picture author={props.author} />
    </span>
  );
}

function Picture(props: { readonly author: Author }): ReactNode {
  const { author } = props;
  if (author.source !== null) return <GitBranch className="size-3.5" />;
  const agent = agentShown(author);
  if (agent !== null)
    return (
      <AgentMark
        agent={agent}
        taskId={author.agent?.taskId ?? null}
        size="column"
      />
    );
  return (
    <PersonAvatar
      userId={null}
      name={authorName(author)}
      avatarUrl={author.avatarUrl}
      size="xs"
    />
  );
}
