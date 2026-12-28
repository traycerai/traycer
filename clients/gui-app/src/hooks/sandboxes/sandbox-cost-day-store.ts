import { useCallback, useSyncExternalStore } from "react";
import type { AuthService } from "@/lib/auth/auth-service";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";

const dayByAuth = new WeakMap<AuthService, Map<string, string>>();
const refreshedByClient = new WeakMap<
  object,
  WeakMap<AuthService, Map<string, string>>
>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Local calendar day and IANA timezone key for a cost read at `nowMs`. */
export function sandboxCostDayKey(timezone: string, nowMs: number): string {
  const date = lastNCalendarDays(1, timezone, nowMs)[0] ?? "";
  return `${date}|${timezone}`;
}

/** Local calendar day and IANA timezone key from a `ViewerLocalDay`. */
export function viewerLocalDayKey(day: {
  readonly date: string;
  readonly timezone: string;
}): string {
  return `${day.date}|${day.timezone}`;
}

export function recordSandboxCostDay(
  auth: AuthService,
  scopeKey: string,
  dayKey: string,
): void {
  let scopes = dayByAuth.get(auth);
  if (scopes === undefined) {
    scopes = new Map();
    dayByAuth.set(auth, scopes);
  }
  if (scopes.get(scopeKey) === dayKey) return;
  scopes.set(scopeKey, dayKey);
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Deduplicates local-day rollover refreshes across sibling observers sharing
 * one `QueryClient`, returning `true` only for the first caller that claims
 * `(queryClient, auth, scopeKey, dayKey)`.
 */
export function claimSandboxCostDayRefresh(
  queryClient: object,
  auth: AuthService,
  scopeKey: string,
  dayKey: string,
): boolean {
  let byAuth = refreshedByClient.get(queryClient);
  if (byAuth === undefined) {
    byAuth = new WeakMap();
    refreshedByClient.set(queryClient, byAuth);
  }
  let scopes = byAuth.get(auth);
  if (scopes === undefined) {
    scopes = new Map();
    byAuth.set(auth, scopes);
  }
  if (scopes.get(scopeKey) === dayKey) return false;
  scopes.set(scopeKey, dayKey);
  return true;
}

export function useSandboxCostDay(
  auth: AuthService | null,
  scopeKey: string,
): string | undefined {
  const getSnapshot = useCallback(
    () => (auth === null ? undefined : dayByAuth.get(auth)?.get(scopeKey)),
    [auth, scopeKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
