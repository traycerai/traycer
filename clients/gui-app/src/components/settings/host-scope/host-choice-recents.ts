import { useCallback, useMemo, useSyncExternalStore } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

const EMPTY: readonly string[] = [];
// A long-lived window can visit many tasks. Retain the last 64 scopes in
// which the person accepted a choice; merely opening a picker takes no slot.
const MAX_SCOPES = 64;
type History = ReadonlyMap<string | null, readonly string[]>;

function newHistory(): StoreApi<History> {
  return createStore<History>(() => new Map());
}

// Each renderer is one window. Replacing the store on sign-out also retires
// callbacks still waiting for an accepted stage from the previous session.
let windowHistory: StoreApi<History> | null = null;
function sessionHistory(): StoreApi<History> {
  if (windowHistory === null) {
    windowHistory = newHistory();
    useAuthStore.subscribe((next, previous) => {
      if (signedInUserId(next) !== signedInUserId(previous))
        windowHistory = newHistory();
    });
  }
  return windowHistory;
}

/** With no stable surface key, keep choices only for the caller's mount. */
export function useHostChoiceRecents(
  key: string | null,
  permitted: readonly { readonly hostId: string }[],
): {
  readonly recentIds: readonly string[];
  readonly recordAccepted: (hostId: string) => void;
} {
  const session = useSyncExternalStore(useAuthStore.subscribe, sessionHistory);
  const history = useMemo(
    () => (key === null ? newHistory() : session),
    [key, session],
  );
  const previous = useStore(history, (state) => state.get(key) ?? EMPTY);
  const recentIds = useMemo(
    () => previous.filter((id) => permitted.some((host) => host.hostId === id)),
    [previous, permitted],
  );
  const recordAccepted = useCallback(
    (hostId: string) => {
      if (
        signedInUserId(useAuthStore.getState()) === null ||
        session !== sessionHistory() ||
        !permitted.some((host) => host.hostId === hostId)
      )
        return;
      history.setState((state) => {
        const ids = state.get(key) ?? EMPTY;
        const next = new Map(state);
        next.delete(key);
        next.set(key, [
          hostId,
          ...ids.filter((id) => id !== hostId).slice(0, 2),
        ]);
        const oldest = next.keys().next();
        if (next.size > MAX_SCOPES && !oldest.done) next.delete(oldest.value);
        return next;
      }, true);
    },
    [history, key, permitted, session],
  );
  return { recentIds, recordAccepted };
}
