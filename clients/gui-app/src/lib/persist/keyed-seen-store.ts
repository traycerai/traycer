import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
} from "@/lib/persist/persist-options";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import {
  memberWrittenPreferenceStorage,
  preferenceStorage,
  type PreferenceSeenMark,
} from "@/lib/persist/preference-storage";

/**
 * A once-per-person notice's memory: which (viewer, subject) pairs have seen
 * it, valued by when. Machine-local, capped (oldest out), written one mark
 * at a time so another window's marks survive, and following other windows'
 * writes. The shape the mirror line's store has
 * (`composer-mirror-line-seen-store.ts`), for the notices after it.
 */
export type SeenRecord = Readonly<Record<string, number>>;

export interface KeyedSeenState {
  readonly seen: SeenRecord;
  /** A desktop write can lose to another window after this window marks its copy. */
  readonly markSeenWithOutcome: (
    viewerUserId: string,
    subject: string,
    onOutcome: PreferenceSeenMark["onOutcome"],
  ) => void;
  /** Record that this viewer has seen the notice for this subject. */
  readonly markSeen: (viewerUserId: string, subject: string) => void;
}

function seenKey(viewerUserId: string, subject: string): string {
  return `${viewerUserId}\u0000${subject}`;
}

export function keyedSeen(
  seen: SeenRecord,
  viewerUserId: string,
  subject: string,
): boolean {
  return Object.hasOwn(seen, seenKey(viewerUserId, subject));
}

/** Only finite timestamps survive: a corrupt entry reads as unseen. */
function persistedSeen(persistedState: unknown): SeenRecord {
  if (typeof persistedState !== "object" || persistedState === null) return {};
  if (!("seen" in persistedState)) return {};
  const seen = persistedState.seen;
  if (typeof seen !== "object" || seen === null) return {};
  const next: Record<string, number> = {};
  for (const [key, at] of Object.entries(seen)) {
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    next[key] = at;
  }
  return next;
}

/**
 * What this window holds joined with incoming marks, newest `cap` kept.
 * Pairs are only ever added, so a union loses nothing: storage that was
 * cleared or never written does not erase this window's marks, and another
 * window's marks are taken in. Incoming marks this window does not hold
 * land after its own, so on equal timestamps the stable sort keeps them.
 */
function unionSeen(
  held: SeenRecord,
  incoming: SeenRecord,
  cap: number,
): SeenRecord {
  const merged: Record<string, number> = { ...held, ...incoming };
  const entries = Object.entries(merged);
  if (entries.length <= cap) return merged;
  return Object.fromEntries(
    entries.toSorted((a, b) => a[1] - b[1]).slice(entries.length - cap),
  );
}

// The store's type is zustand's own persisted-store type, inferred.
export function createKeyedSeenStore(storageKey: string, cap: number) {
  const store = create<KeyedSeenState>()(
    persist(
      (set, get, api) => ({
        seen: {},
        markSeen: (viewerUserId, subject) =>
          get().markSeenWithOutcome(viewerUserId, subject, undefined),
        markSeenWithOutcome: (viewerUserId, subject, onOutcome) => {
          const markKey = seenKey(viewerUserId, subject);
          if (Object.hasOwn(get().seen, markKey)) return;
          const seenAt = Date.now();
          try {
            preferenceStorage.markSeen({
              key: storageKey,
              version: CURRENT_PERSIST_VERSION,
              markKey,
              ...(onOutcome ? { onOutcome } : {}),
              seenAt,
              cap,
            });
          } catch {
            // A blocked Local Storage write must still dismiss in this window.
            set({ seen: unionSeen(get().seen, { [markKey]: seenAt }, cap) });
            return;
          }
          // A synchronous storage rehydrates inline, joining the new mark with
          // whatever another window marked since this one hydrated.
          void api.persist.rehydrate();
        },
      }),
      {
        ...basePersistOptions(storageKey),
        storage: createJSONStorage(() => memberWrittenPreferenceStorage),
        merge: (persistedState, currentState) => ({
          ...currentState,
          seen: unionSeen(
            currentState.seen,
            persistedSeen(persistedState),
            cap,
          ),
        }),
        partialize: (state) => ({ seen: state.seen }),
      },
    ),
  );
  installCrossWindowRehydrate(store, storageKey);
  return store;
}
