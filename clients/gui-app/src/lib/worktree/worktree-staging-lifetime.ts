import { createStore } from "zustand/vanilla";
import type { StagingCutoffs } from "@traycer-clients/shared/preference-field-edits";

export function stagingCutoff(
  cutoffs: StagingCutoffs | undefined,
  accountHash: string,
): number {
  return Math.max(cutoffs?.global ?? 0, cutoffs?.accounts[accountHash] ?? 0);
}

export function savedStagingGeneration(raw: string | null): number {
  if (raw === null) return 0;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || !("state" in value))
      return 0;
    const state = value.state;
    if (
      typeof state !== "object" ||
      state === null ||
      !("stagingGeneration" in state)
    )
      return 0;
    const { stagingGeneration } = state;
    return typeof stagingGeneration === "number" &&
      Number.isSafeInteger(stagingGeneration) &&
      stagingGeneration > 0
      ? stagingGeneration
      : 0;
  } catch {
    return 0;
  }
}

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
