import { createContext } from "react";

/**
 * The folder flow the surface showing the diff offers from its empty state.
 * `disabledReason` names why it cannot run right now.
 */
export interface NoGitWorktreesAction {
  readonly opening: boolean;
  readonly onAddFolder: () => void;
  readonly disabledReason: string | null;
}

/** `null` where the surface has no folder flow: the empty state is its line alone. */
export const NoGitWorktreesActionContext =
  createContext<NoGitWorktreesAction | null>(null);
