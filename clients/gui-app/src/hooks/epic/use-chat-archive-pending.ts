import { useCallback } from "react";
import type { Mutation } from "@tanstack/react-query";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { epicMutationKeys } from "@/lib/query-keys";

/**
 * Whether an archive or unarchive of this chat is on its way to its host. Read
 * from the mutation cache, so a row mounted after the press, as when its panel
 * was left and opened again, still sees it.
 */
export function useChatArchivePending(
  epicId: string,
  chatId: string,
  hostId: string,
): boolean {
  const predicate = useCallback(
    (mutation: Mutation) =>
      isArchiveWriteOf(mutation.state.variables, epicId, chatId, hostId),
    [epicId, chatId, hostId],
  );
  return (
    useIsMutatingOf({
      mutationKey: epicMutationKeys.setChatArchived(),
      predicate,
    }) > 0
  );
}

function isArchiveWriteOf(
  variables: unknown,
  epicId: string,
  chatId: string,
  hostId: string,
): boolean {
  if (variables === null || typeof variables !== "object") return false;
  return (
    "epicId" in variables &&
    variables.epicId === epicId &&
    "chatId" in variables &&
    variables.chatId === chatId &&
    "hostId" in variables &&
    variables.hostId === hostId
  );
}
