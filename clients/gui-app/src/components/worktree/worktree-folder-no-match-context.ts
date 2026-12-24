import { createContext } from "react";

/** The surrounding picker can disable its action when the chosen folder is filtered out. */
export const WorktreeFolderNoMatchContext = createContext<
  ((noMatch: boolean) => void) | null
>(null);
