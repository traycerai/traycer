import { createContext } from "react";

/**
 * The folder the next run starts in, whose project settings can move Claude's
 * `default`. `null` for a run in no project, `undefined` where the surface
 * cannot tell.
 */
export const RunFolderContext = createContext<string | null | undefined>(
  undefined,
);
