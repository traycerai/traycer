import { createContext, use, useLayoutEffect } from "react";

export interface GitDiffRefresh {
  readonly trigger: () => void;
  readonly refreshing: boolean;
}

export const GitDiffRefreshContext = createContext<GitDiffRefresh | null>(null);
export const RegisterRefreshContext = createContext<
  ((value: GitDiffRefresh | null) => void) | null
>(null);

export function usePublishGitDiffRefresh({
  trigger,
  refreshing,
}: GitDiffRefresh): void {
  const register = use(RegisterRefreshContext);
  useLayoutEffect(() => {
    if (register === null) return;
    register({ trigger, refreshing });
    return () => register(null);
  }, [register, trigger, refreshing]);
}
