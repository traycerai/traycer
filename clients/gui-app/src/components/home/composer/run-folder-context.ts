import { createContext } from "react";

/**
 * The folder the composer's next run starts in, or the one its new worktree is
 * cut from: `null` for a run in no project, `undefined` where the surface
 * cannot tell. What Claude's `default` runs depends on it.
 */
export type RunFolder = string | null | undefined;

export const RunFolderContext = createContext<RunFolder>(undefined);
