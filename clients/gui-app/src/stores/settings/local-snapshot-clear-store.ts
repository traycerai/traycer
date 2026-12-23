import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import {
  memberWrittenPreferenceStorage,
  preferenceStorage,
} from "@/lib/persist/preference-storage";

export const LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY = persistKey(
  STORE_KEYS.localSnapshotClear,
);

interface LocalSnapshotClearState {
  readonly clearedAtByScope: Readonly<Record<string, number>>;
  /**
   * `clearRevision`: `preferenceStorage.writeClearRevision()` when the clear
   * began. A time from before a later reset of the preferences is dropped.
   */
  markCleared: (
    userId: string,
    hostId: string,
    clearedAt: number,
    clearRevision: number,
  ) => void;
}

type PersistedLocalSnapshotClearState = Pick<
  LocalSnapshotClearState,
  "clearedAtByScope"
>;

export const useLocalSnapshotClearStore = create<LocalSnapshotClearState>()(
  persist(
    (set, get) => ({
      clearedAtByScope: {},
      markCleared: (userId, hostId, clearedAt, clearRevision) => {
        const key = localSnapshotClearScopeKey(userId, hostId);
        if ((get().clearedAtByScope[key] ?? null) === clearedAt) return;
        if (clearRevision < preferenceStorage.writeClearRevision()) return;
        // The marker is in memory before the write, so a write that throws
        // (a full Local Storage) still hides the cleared snapshots here.
        set((state) => ({
          clearedAtByScope: { ...state.clearedAtByScope, [key]: clearedAt },
        }));
        // Only this scope's time is written, so another window's clear of
        // another scope is never overwritten or brought back.
        preferenceStorage.setClearTime({
          key: LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY,
          version: CURRENT_PERSIST_VERSION,
          scopeKey: key,
          clearedAt,
          clearRevision,
        });
      },
    }),
    {
      ...basePersistOptions(LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY),
      storage: createJSONStorage(() => memberWrittenPreferenceStorage),
      partialize: (state): PersistedLocalSnapshotClearState => ({
        clearedAtByScope: state.clearedAtByScope,
      }),
    },
  ),
);

installCrossWindowRehydrate(
  useLocalSnapshotClearStore,
  LOCAL_SNAPSHOT_CLEAR_PERSIST_KEY,
);

export function localSnapshotClearScopeKey(
  userId: string,
  hostId: string,
): string {
  return `${userId}::${hostId}`;
}

export function localSnapshotsClearedAt(
  clearedAtByScope: Readonly<Record<string, number>>,
  userId: string | null,
  hostId: string | null,
): number | null {
  if (userId === null || hostId === null) return null;
  return clearedAtByScope[localSnapshotClearScopeKey(userId, hostId)] ?? null;
}
