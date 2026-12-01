import { isRecord } from "@/lib/editor/prosemirror-json";
import { create } from "zustand";
import {
  WORKTREE_INTENT_MEMORY_EPIC_CAP,
  WORKTREE_INTENT_MEMORY_FOLDER_CAP,
  type WorktreeEpicIntentEntry,
  type WorktreeFolderIntentEntry,
  type WorktreeIntentMemoryHostBucket,
  WORKTREE_INTENT_MIGRATION,
  purgeBucket,
  folderIntentForMemory,
  copyWorktreeIntent,
  parseFolderIntentEntries,
  parseEpicIntentEntries,
} from "./worktree-intent-memory-persisted";
export {
  WORKTREE_INTENT_MEMORY_EPIC_CAP,
  WORKTREE_INTENT_MEMORY_FOLDER_CAP,
  type WorktreeEpicIntentEntry,
  type WorktreeFolderIntentEntry,
  type WorktreeIntentMemoryHostBucket,
  migrateWorktreeIntentMemoryPersistedState,
} from "./worktree-intent-memory-persisted";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  accountPreferenceStorage,
  withAccountPreferenceOperation,
} from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";
import {
  type WorktreeFolderIntent,
  type WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import { cappedByUpdatedAt } from "@/lib/bounded-record";
import { basePersistOptions, worktreeIntentMemoryKey } from "@/lib/persist";
import { type RemovedWorktreeRefs } from "@/lib/worktree/removed-worktree-refs";

export const EMPTY_WORKTREE_INTENT_MEMORY_BUCKET: WorktreeIntentMemoryHostBucket =
  { folderIntentByPath: {}, epicIntentByEpicId: {} };

interface WorktreeIntentMemoryStore {
  byHost: Readonly<Record<string, WorktreeIntentMemoryHostBucket>>;
  // Frozen pre-host-scoping (v1) data, kept so the common single-host install
  // keeps its remembered defaults across the migration - a migration cannot
  // know which host the flat data belonged to. Read-only and per-key: a read
  // prefers the host's bucket and falls back here only when it has no entry.
  // The tier is TRANSITIONAL - the first host to act adopts it wholesale (see
  // `adoptLegacyInto`), so the window in which several hosts can read the same
  // unattributed entry lasts until the next write or sweep, and a superseded
  // legacy choice can never resurface afterwards.
  legacyFolderIntentByPath: Readonly<Record<string, WorktreeFolderIntentEntry>>;
  legacyEpicIntentByEpicId: Readonly<Record<string, WorktreeEpicIntentEntry>>;
  // WRITE - `hostId === null` (no resolved target host) drops the write: a
  // remembered default that cannot be attributed to a host must not leak onto
  // another one.
  setFolderIntent: (
    hostId: string | null,
    intent: WorktreeFolderIntent,
    updatedAt: number,
  ) => void;
  getFolderIntent: (
    hostId: string | null,
    workspacePath: string,
  ) => WorktreeFolderIntent | null;
  setEpicIntent: (
    epicId: string,
    hostId: string | null,
    intent: WorktreeIntent,
    updatedAt: number,
  ) => void;
  getEpicIntent: (
    epicId: string,
    hostId: string | null,
  ) => WorktreeIntent | null;
  /** Clears an epic across EVERY host's bucket and the legacy fallback. */
  clearEpicIntent: (epicIds: ReadonlyArray<string>) => void;
  /**
   * Drops remembered intents that reference just-removed worktrees (deleted
   * branch checkout / fork source, or an import of a removed directory), so a
   * remembered default can never re-offer a selection that no longer
   * materializes. Per-folder entries are dropped whole; per-epic intents keep
   * their still-valid entries and are dropped only once empty.
   *
   * Scoped to the host the removal actually happened on: a sweep on host A
   * says nothing about the identically-named path or branch on host B, and
   * purging B's entry would destroy a selection that still materializes there.
   * A completed sweep is also proof this host is live here, so it adopts any
   * still-unattributed legacy tier first - otherwise a single-host install,
   * whose live data IS that tier until it writes again, keeps being re-offered
   * the worktree it just swept, which is the bug this purge exists to fix.
   */
  purgeRemovedWorktreeIntents: (
    hostId: string,
    removed: RemovedWorktreeRefs,
  ) => void;
  resetForTests: () => void;
}

/** The one read seam: a host's bucket, or the shared empty bucket for a
 *  missing/null host (stable identity, so selectors don't churn). */
export function selectWorktreeIntentMemoryBucket(
  state: Pick<WorktreeIntentMemoryStore, "byHost">,
  hostId: string | null,
): WorktreeIntentMemoryHostBucket {
  if (hostId === null || !Object.hasOwn(state.byHost, hostId)) {
    return EMPTY_WORKTREE_INTENT_MEMORY_BUCKET;
  }
  return state.byHost[hostId];
}

/**
 * Reactive selector for one folder's remembered choice on `hostId`, with the
 * per-key legacy fallback (see `getFolderIntent` for the imperative twin).
 */
export function selectRememberedFolderIntent(
  state: Pick<WorktreeIntentMemoryStore, "byHost" | "legacyFolderIntentByPath">,
  hostId: string | null,
  workspacePath: string,
): WorktreeFolderIntent | null {
  const bucket = selectWorktreeIntentMemoryBucket(state, hostId);
  if (Object.hasOwn(bucket.folderIntentByPath, workspacePath)) {
    return bucket.folderIntentByPath[workspacePath].intent;
  }
  return Object.hasOwn(state.legacyFolderIntentByPath, workspacePath)
    ? state.legacyFolderIntentByPath[workspacePath].intent
    : null;
}

/** Reactive selector for one epic's remembered intent on `hostId`, with the
 *  same per-key legacy fallback as `selectRememberedFolderIntent`. */
export function selectRememberedEpicIntent(
  state: Pick<WorktreeIntentMemoryStore, "byHost" | "legacyEpicIntentByEpicId">,
  hostId: string | null,
  epicId: string,
): WorktreeIntent | null {
  const bucket = selectWorktreeIntentMemoryBucket(state, hostId);
  if (Object.hasOwn(bucket.epicIntentByEpicId, epicId)) {
    return bucket.epicIntentByEpicId[epicId].intent;
  }
  return Object.hasOwn(state.legacyEpicIntentByEpicId, epicId)
    ? state.legacyEpicIntentByEpicId[epicId].intent
    : null;
}

export const useWorktreeIntentMemoryStore = create<WorktreeIntentMemoryStore>()(
  persistRouted(
    (set, get) => ({
      byHost: {},
      legacyFolderIntentByPath: {},
      legacyEpicIntentByEpicId: {},
      setFolderIntent: (hostId, intent, updatedAt) => {
        if (hostId === null) return;
        // Always write - no value dedup. `updatedAt` is the recency key the cap
        // sorts on, so re-selecting the same choice must still refresh it.
        withAccountPreferenceOperation(
          { kind: "worktree-folder", hostId, intent, updatedAt },
          () =>
            set((state) => {
              const adopted = adoptLegacyInto(state, hostId);
              return {
                ...adopted.clearedLegacy,
                byHost: {
                  ...state.byHost,
                  [hostId]: {
                    ...adopted.bucket,
                    folderIntentByPath: cappedByUpdatedAt(
                      {
                        ...adopted.bucket.folderIntentByPath,
                        [intent.workspacePath]: {
                          intent: folderIntentForMemory(intent),
                          updatedAt,
                        },
                      },
                      WORKTREE_INTENT_MEMORY_FOLDER_CAP,
                    ),
                  },
                },
              };
            }),
        );
      },
      getFolderIntent: (hostId, workspacePath) =>
        selectRememberedFolderIntent(get(), hostId, workspacePath),
      setEpicIntent: (epicId, hostId, intent, updatedAt) => {
        if (hostId === null) return;
        // Always write - no value dedup. `updatedAt` is the recency key the cap
        // sorts on, so even re-selecting the same intent must refresh it; a
        // just-touched epic must not be evicted as "least recently used".
        withAccountPreferenceOperation(
          { kind: "worktree-epic", hostId, epicId, intent, updatedAt },
          () =>
            set((state) => {
              const adopted = adoptLegacyInto(state, hostId);
              return {
                ...adopted.clearedLegacy,
                byHost: {
                  ...state.byHost,
                  [hostId]: {
                    ...adopted.bucket,
                    epicIntentByEpicId: cappedByUpdatedAt(
                      {
                        ...adopted.bucket.epicIntentByEpicId,
                        [epicId]: {
                          intent: copyWorktreeIntent(intent),
                          updatedAt,
                        },
                      },
                      WORKTREE_INTENT_MEMORY_EPIC_CAP,
                    ),
                  },
                },
              };
            }),
        );
      },
      getEpicIntent: (epicId, hostId) =>
        selectRememberedEpicIntent(get(), hostId, epicId),
      clearEpicIntent: (epicIds) => {
        if (epicIds.length === 0) return;
        const dropped = new Set(epicIds);
        withAccountPreferenceOperation(
          { kind: "worktree-clear-epics", epicIds },
          () =>
            set((state) => {
              let changed = false;
              const byHost: Record<string, WorktreeIntentMemoryHostBucket> = {};
              for (const [hostId, bucket] of Object.entries(state.byHost)) {
                const epicIntentByEpicId = omitKeys(
                  bucket.epicIntentByEpicId,
                  dropped,
                );
                if (epicIntentByEpicId === bucket.epicIntentByEpicId) {
                  byHost[hostId] = bucket;
                  continue;
                }
                changed = true;
                byHost[hostId] = { ...bucket, epicIntentByEpicId };
              }
              const legacyEpicIntentByEpicId = omitKeys(
                state.legacyEpicIntentByEpicId,
                dropped,
              );
              if (legacyEpicIntentByEpicId !== state.legacyEpicIntentByEpicId) {
                changed = true;
              }
              return changed ? { byHost, legacyEpicIntentByEpicId } : state;
            }),
        );
      },
      purgeRemovedWorktreeIntents: (hostId, removed) => {
        withAccountPreferenceOperation(
          {
            kind: "worktree-purge",
            hostId,
            paths: [...removed.worktreePaths],
            branches: removed.branches,
          },
          () =>
            set((state) => {
              // A completed sweep is proof this host is live on this client, so it
              // adopts the unattributed tier the same way a write does - and the
              // purge then has a single, host-scoped tier to filter. This keeps
              // MORE data than purging the legacy tier by the same predicate
              // would: a legacy entry that survives the filter lands in this
              // host's bucket instead of staying readable by every host.
              const adopted = adoptLegacyInto(state, hostId);
              const nextBucket = purgeBucket(adopted.bucket, removed);
              if (
                nextBucket === adopted.bucket &&
                adopted.bucket ===
                  selectWorktreeIntentMemoryBucket(state, hostId)
              ) {
                return state;
              }
              return {
                ...adopted.clearedLegacy,
                // An unchanged, still-empty bucket is never written back: an
                // unknown host must not gain an empty bucket just by being swept.
                byHost:
                  nextBucket === EMPTY_WORKTREE_INTENT_MEMORY_BUCKET
                    ? state.byHost
                    : { ...state.byHost, [hostId]: nextBucket },
              };
            }),
        );
      },
      resetForTests: () => {
        set({
          byHost: {},
          legacyFolderIntentByPath: {},
          legacyEpicIntentByEpicId: {},
        });
      },
    }),
    {
      ...basePersistOptions(worktreeIntentMemoryKey(null)),
      ...WORKTREE_INTENT_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(accountPreferenceStorage, WORKTREE_INTENT_MIGRATION),
      ),
      partialize: (state) => ({
        byHost: state.byHost,
        legacyFolderIntentByPath: state.legacyFolderIntentByPath,
        legacyEpicIntentByEpicId: state.legacyEpicIntentByEpicId,
      }),
      // Defensive re-derivation on every rehydration (mirrors
      // `workspace-folders-store.ts`): every bucket, and every entry in it, is
      // validated from raw JSON and re-capped regardless of shape. `migrate`
      // above only runs for version < 2; this validates the CURRENT shape too,
      // so an oversized or hand-edited payload cannot bypass the caps. The
      // parsers are idempotent, so running this over `migrate`'s output (which
      // is how zustand orders the two) is a no-op.
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState)
          ? persistedState
          : {};
        return {
          ...currentState,
          byHost: parsePersistedByHost(persisted.byHost),
          legacyFolderIntentByPath: cappedByUpdatedAt(
            parseFolderIntentEntries(persisted.legacyFolderIntentByPath),
            WORKTREE_INTENT_MEMORY_FOLDER_CAP,
          ),
          legacyEpicIntentByEpicId: cappedByUpdatedAt(
            parseEpicIntentEntries(persisted.legacyEpicIntentByEpicId),
            WORKTREE_INTENT_MEMORY_EPIC_CAP,
          ),
        };
      },
    },
  ),
);

function parsePersistedByHost(
  value: unknown,
): Readonly<Record<string, WorktreeIntentMemoryHostBucket>> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([hostId, rawBucket]) => {
      if (!isRecord(rawBucket)) return [];
      const folderIntentByPath = cappedByUpdatedAt(
        parseFolderIntentEntries(rawBucket.folderIntentByPath),
        WORKTREE_INTENT_MEMORY_FOLDER_CAP,
      );
      const epicIntentByEpicId = cappedByUpdatedAt(
        parseEpicIntentEntries(rawBucket.epicIntentByEpicId),
        WORKTREE_INTENT_MEMORY_EPIC_CAP,
      );
      if (
        Object.keys(folderIntentByPath).length === 0 &&
        Object.keys(epicIntentByEpicId).length === 0
      ) {
        return [];
      }
      return [[hostId, { folderIntentByPath, epicIntentByEpicId }]];
    }),
  );
}

// Referentially stable when nothing is dropped, so every caller can compare
// identity to decide whether the surrounding state changed at all.
function omitKeys<T>(
  entries: Readonly<Record<string, T>>,
  dropped: ReadonlySet<string>,
): Readonly<Record<string, T>> {
  const kept = Object.entries(entries).filter(([key]) => !dropped.has(key));
  return kept.length === Object.keys(entries).length
    ? entries
    : Object.fromEntries(kept);
}

interface AdoptedLegacy {
  /** `hostId`'s bucket with any adopted entries folded in. */
  readonly bucket: WorktreeIntentMemoryHostBucket;
  /** Spread into the `set` result; empty object when nothing was adopted. */
  readonly clearedLegacy: {
    readonly legacyFolderIntentByPath?: Readonly<
      Record<string, WorktreeFolderIntentEntry>
    >;
    readonly legacyEpicIntentByEpicId?: Readonly<
      Record<string, WorktreeEpicIntentEntry>
    >;
  };
}

/**
 * The first host to ACT after the migration adopts the frozen v1 memory into
 * its own bucket, and the fallback is retired.
 *
 * Pre-host-scoping data came from an install that had one host in practice,
 * and the host that acts first is the only one this client can show was live.
 * Leaving the tier shared is the exact leak this store exists to prevent, and
 * it never terminates: a host that supersedes a legacy choice and later has
 * that entry swept would fall back to the superseded choice and silently
 * re-seed a selection the user had already replaced.
 *
 * The bucket's own entries always win - an adopted value can only fill a key
 * this host has not already decided for itself - and the caps are reapplied,
 * so adopting a full legacy map cannot push a host over its budget.
 */
function adoptLegacyInto(
  state: Pick<
    WorktreeIntentMemoryStore,
    "byHost" | "legacyFolderIntentByPath" | "legacyEpicIntentByEpicId"
  >,
  hostId: string,
): AdoptedLegacy {
  const bucket = selectWorktreeIntentMemoryBucket(state, hostId);
  const legacyFolders = state.legacyFolderIntentByPath;
  const legacyEpics = state.legacyEpicIntentByEpicId;
  if (
    Object.keys(legacyFolders).length === 0 &&
    Object.keys(legacyEpics).length === 0
  ) {
    return { bucket, clearedLegacy: {} };
  }
  return {
    bucket: {
      folderIntentByPath: cappedByUpdatedAt(
        { ...legacyFolders, ...bucket.folderIntentByPath },
        WORKTREE_INTENT_MEMORY_FOLDER_CAP,
      ),
      epicIntentByEpicId: cappedByUpdatedAt(
        { ...legacyEpics, ...bucket.epicIntentByEpicId },
        WORKTREE_INTENT_MEMORY_EPIC_CAP,
      ),
    },
    clearedLegacy: {
      legacyFolderIntentByPath: {},
      legacyEpicIntentByEpicId: {},
    },
  };
}
