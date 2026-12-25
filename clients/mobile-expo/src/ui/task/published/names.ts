import { createContext, use, useCallback } from "react";
import { collaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import type { ComputerClient } from "../../../client";
import { useCollaborators } from "../../chat/task-people";

/** Names a person the task is shared with, or null while they are not known. */
export type NameOf = (userId: string | null) => string | null;

const NamesContext = createContext<NameOf>(() => null);
export const NamesProvider = NamesContext.Provider;

export function useNameOf(): NameOf {
  return use(NamesContext);
}

export function useNames(
  computer: ComputerClient,
  taskId: string,
  wanted: boolean,
): NameOf {
  const people = useCollaborators(computer, taskId, wanted);
  return useCallback(
    (userId) => collaboratorDisplayName(people, userId),
    [people],
  );
}
