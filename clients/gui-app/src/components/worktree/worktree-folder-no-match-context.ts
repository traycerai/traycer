import { createContext } from "react";

/** The surrounding picker can disable its action when the filtered list is empty. */
export const WorktreeFolderNoMatchContext = createContext<
  ((noMatch: boolean) => void) | null
>(null);
