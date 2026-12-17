import type { HistoryState } from "@tanstack/react-router";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";

export type HistoryStamp = HistoryState & {
  historySearchScope: string | null;
};

// An entry is stamped with the account it was made under, so the same account
// finds its filters again after signing out and back in within one session.
export function historyStamp(): HistoryStamp {
  return { historySearchScope: captureAccountWriteLifetime().accountId };
}

export function isStaleHistory(
  location: { readonly state: unknown } | undefined,
  owner: string | null | undefined,
): boolean {
  const state = location?.state;
  if (!state || typeof state !== "object" || !("historySearchScope" in state))
    return false;
  const { accountId } = captureAccountWriteLifetime();
  // The route loads once before the window binds its account.
  if (owner !== undefined && accountId !== null && accountId !== owner)
    return true;
  return state.historySearchScope !== (owner === undefined ? accountId : owner);
}
