import { create } from "zustand";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import {
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "./worktree-intent-staging-store";

/**
 * The LIVE seeded-workspace snapshot (folders + primaryPath) for a
 * not-yet-created seeded picker (chat fork) - mirrors `useHomeWorkspaceSource`'s
 * component-local `seededWorkspaceState` into an externally-readable slot,
 * keyed by the SAME `WorktreeStagingKey` the staged intent uses.
 *
 * Read the snapshot at submit. The initial workspaceSeed misses edits to
 * folders without staged intents, such as non-git folders. This also keeps
 * the primary flag without manufacturing a staged entry.
 *
 * Transient (never persisted) - matches the staging store's own scratch
 * slots for these same keys (see `isTransientStagingOwnerId`).
 */
interface SeededWorkspaceSnapshotStore {
  readonly snapshotByKey: Readonly<
    Record<string, LandingDraftWorkspaceSnapshot | undefined>
  >;
  readonly setSnapshot: (
    key: WorktreeStagingKey,
    snapshot: LandingDraftWorkspaceSnapshot,
  ) => void;
  readonly clear: (key: WorktreeStagingKey) => void;
  readonly resetForTests: () => void;
}

export const useSeededWorkspaceSnapshotStore =
  create<SeededWorkspaceSnapshotStore>()((set) => ({
    snapshotByKey: {},
    setSnapshot: (key, snapshot) =>
      set((state) => ({
        snapshotByKey: {
          ...state.snapshotByKey,
          [worktreeStagingKeyString(key)]: snapshot,
        },
      })),
    clear: (key) =>
      set((state) => {
        const id = worktreeStagingKeyString(key);
        if (!(id in state.snapshotByKey)) return state;
        const next = { ...state.snapshotByKey };
        delete next[id];
        return { snapshotByKey: next };
      }),
    resetForTests: () => set({ snapshotByKey: {} }),
  }));

/**
 * The serialized staging keys this store currently holds a snapshot for. A
 * seeded picker writes here on mount even when nothing was staged, so a sweep
 * that enumerated only the intent-staging store would miss those slots.
 */
export function seededWorkspaceSnapshotKeyIds(): readonly string[] {
  return Object.keys(useSeededWorkspaceSnapshotStore.getState().snapshotByKey);
}

/** Non-hook read for imperative (submit-time) callers. */
export function readSeededWorkspaceSnapshot(
  key: WorktreeStagingKey,
): LandingDraftWorkspaceSnapshot | null {
  return (
    useSeededWorkspaceSnapshotStore.getState().snapshotByKey[
      worktreeStagingKeyString(key)
    ] ?? null
  );
}
