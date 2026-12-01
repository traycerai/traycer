import { createStore } from "zustand/vanilla";

export const WORKTREE_STAGING_RETIREMENT_LOCK = "traycer-account-retirement";

const retirementByAccount = new Map<string, number>();

/** Changes when the mounted bucket moves or a retirement ends a staging lifetime. */
export const worktreeStagingScope = createStore(() => 0);

export function worktreeStagingGeneration(accountId: string | null): number {
  return accountId === null ? 0 : (retirementByAccount.get(accountId) ?? 0);
}

export function publishWorktreeStagingScope(
  retiredAccountId: string | null,
): void {
  const revision = worktreeStagingScope.getState() + 1;
  if (retiredAccountId !== null)
    retirementByAccount.set(retiredAccountId, revision);
  worktreeStagingScope.setState(revision);
}
