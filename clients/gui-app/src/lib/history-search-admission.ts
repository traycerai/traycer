import type { HistoryState } from "@tanstack/react-router";
import { v4 as uuidv4 } from "uuid";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
// History clones state. Stamp the existing scope with an opaque name.
const scopeNames = new WeakMap<object, string>();

export function historyStamp(): HistoryState & { historySearchScope: string } {
  const { scope } = captureAccountWriteLifetime();
  const name = scopeNames.get(scope) ?? uuidv4();
  scopeNames.set(scope, name);
  return { historySearchScope: name };
}

export function isStaleHistory(
  location: { readonly state: unknown } | undefined,
  owner: string | null | undefined,
): boolean {
  const state = location?.state;
  if (!state || typeof state !== "object" || !("historySearchScope" in state))
    return false;
  const current = captureAccountWriteLifetime();
  return (
    (owner !== undefined && current.accountId !== owner) ||
    state.historySearchScope !== scopeNames.get(current.scope)
  );
}
