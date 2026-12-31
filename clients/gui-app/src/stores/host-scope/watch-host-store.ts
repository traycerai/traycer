import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  basePersistOptions,
  persistKey,
  seedPersistedStateFromLegacyKeys,
  STORE_KEYS,
} from "@/lib/persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";

interface WatchHostStoreState {
  /**
   * Usage and Resources share a viewing choice. It changes only their
   * client and stream transport.
   *
   * `null` means "follow the active host", which is not the same as "no host":
   * keeping the unset case distinct is what lets a single-host user never see a
   * stale id after their only host is re-registered.
   *
   * Keep one pick across launches so switching views cannot silently change
   * machines. These views only watch. A stale Settings pick could direct a
   * destructive action to the wrong machine. Show a missing or unreachable
   * pick with a way back to the active host instead of switching silently.
   */
  readonly scopedHostId: string | null;
  readonly scopedHostName: string | null;
  /** Record the name with the pick so a vanished host can still be named. */
  readonly selectHost: (host: {
    readonly hostId: string;
    readonly name: string;
  }) => void;
  /** `null` returns to following the active host. */
  readonly setScopedHostId: (hostId: string | null) => void;
}

const WATCH_HOST_PERSIST_KEY = persistKey(STORE_KEYS.watchHost);

/**
 * When legacy Usage and Resources picks differ, prefer Usage because
 * the header gauge showed that machine.
 */
const LEGACY_PICK_KEYS: ReadonlyArray<string> = [
  persistKey(STORE_KEYS.rateLimitPopover),
  persistKey(STORE_KEYS.resourceMonitor),
];

// Host IDs are opaque. Accept nonempty strings and let resolveScopedHost
// look up the chosen host in the live lists.
function readScopedHostId(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

function readScopedHostName(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

// Runs at module load, BEFORE `create` hydrates the store below: the seed has
// to be a record on disk by the time hydration reads one, or the adoption is
// not a migration at all — merge is not written back, so it would re-run every
// launch and a deliberate return to the active host could never stick. Both
// legacy records are left intact; only this one field of theirs moved.
seedPersistedStateFromLegacyKeys({
  storage: preferenceStorage,
  name: WATCH_HOST_PERSIST_KEY,
  legacyNames: LEGACY_PICK_KEYS,
  seedFrom: (legacyState) => {
    const scopedHostId = readScopedHostId(legacyState.scopedHostId);
    return scopedHostId === null ? null : { scopedHostId };
  },
});

export const useWatchHostStore = create<WatchHostStoreState>()(
  persistRouted(
    (set, get) => ({
      scopedHostId: null,
      scopedHostName: null,
      selectHost: (host) => {
        if (
          get().scopedHostId === host.hostId &&
          get().scopedHostName === host.name
        )
          return;
        set({ scopedHostId: host.hostId, scopedHostName: host.name });
      },
      setScopedHostId: (scopedHostId) => {
        if (get().scopedHostId === scopedHostId) return;
        set({ scopedHostId, scopedHostName: null });
      },
    }),
    {
      ...basePersistOptions(WATCH_HOST_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      merge: (persistedState, currentState) => {
        if (persistedState === null || typeof persistedState !== "object") {
          return { ...currentState, scopedHostId: null, scopedHostName: null };
        }
        const scopedHostId =
          "scopedHostId" in persistedState
            ? readScopedHostId(persistedState.scopedHostId)
            : null;
        const scopedHostName =
          scopedHostId !== null && "scopedHostName" in persistedState
            ? readScopedHostName(persistedState.scopedHostName)
            : null;
        return { ...currentState, scopedHostId, scopedHostName };
      },
      partialize: (state) => ({
        scopedHostId: state.scopedHostId,
        scopedHostName: state.scopedHostName,
      }),
    },
  ),
);
