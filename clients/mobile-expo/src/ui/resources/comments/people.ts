import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import type { MentionCollaborator } from "@/hooks/comments/use-mention-collaborators";
import { useMemo } from "react";
import { connectionOf } from "../../../live/sample/host/connection";
import { useStage } from "../../shell/navigator";
import { useCollaborators } from "../../chat/task-people";
import type { Comment } from "./threads";

export interface Person {
  readonly name: string;
  readonly avatarUrl: string | null;
}

export function useViewerId(): string | null {
  return connectionOf(useStage().computer)?.userId ?? null;
}

/** Who wrote each comment, from the people the task is shared with. */
export function usePeople(
  taskId: string,
): (author: Comment["author"]) => Person {
  const { computer } = useStage();
  const people = useCollaborators(computer, taskId, true);
  return useMemo(() => {
    const known = new Map<string, EpicCollaboratorView>();
    for (const person of people)
      if (person.userId !== null) known.set(person.userId, person);
    return ({ userId, fallbackHandle }) => {
      const person = known.get(userId);
      return {
        name: person?.displayName || fallbackHandle || "Someone",
        avatarUrl: person?.avatarUrl ?? null,
      };
    };
  }, [people]);
}

/** Who can be named in a comment: each person the task is shared with, once. */
export function useMentionable(taskId: string): readonly MentionCollaborator[] {
  const { computer } = useStage();
  const people = useCollaborators(computer, taskId, true);
  return useMemo(() => {
    const known = new Map<string, MentionCollaborator>();
    for (const { userId, displayName, email } of people)
      if (userId !== null && !known.has(userId))
        known.set(userId, { userId, displayName, email });
    return [...known.values()];
  }, [people]);
}
