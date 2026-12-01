import { isRecord } from "@/lib/editor/prosemirror-json";
import { create } from "zustand";
import {
  type WorkspaceFolderInfo,
  type WorkspaceFoldersHostBucket,
  MAX_FOLDERS,
  WORKSPACE_FOLDERS_MIGRATION,
  normalizeBucket,
  parsePersistedPrimaryPath,
  parsePersistedFolders,
  parsePersistedFolderInfoByPath,
} from "./workspace-folders-persisted";
export {
  type WorkspaceFolderInfo,
  type WorkspaceFoldersHostBucket,
  migrateWorkspaceFoldersPersistedState,
} from "./workspace-folders-persisted";
import { createJSONStorage } from "zustand/middleware";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import { persistRouted } from "@/lib/persist/routed-persist";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import type { TaskRepoIdentifier } from "@traycer/protocol/host/epic/unary-schemas";
import {
  resolvePrimaryPath,
  trimFoldersPreservingPrimary,
} from "@/lib/worktree/resolve-primary-path";

interface WorkspaceFoldersStore {
  byHost: Readonly<Record<string, WorkspaceFoldersHostBucket>>;
  // Returns the paths EVICTED by the 50-folder cap (empty when nothing was
  // evicted) so callers can unstage any in-flight worktree intent for them -
  // otherwise an evicted folder can disappear from rows/persistence while
  // still riding along in a staged/outgoing WorktreeIntent. `hostId === null`
  // (no resolved host) is a no-op: a folder selection always belongs to the
  // host it was browsed on.
  addResolvedFolders: (
    hostId: string | null,
    folders: ReadonlyArray<WorkspaceFolderInfo>,
  ) => ReadonlyArray<string>;
  removeFolder: (hostId: string | null, folderPath: string) => void;
  setPrimaryFolder: (hostId: string | null, folderPath: string) => void;
}

export const EMPTY_WORKSPACE_FOLDERS_BUCKET: WorkspaceFoldersHostBucket = {
  folders: [],
  folderInfoByPath: {},
  primaryPath: null,
};

/** The one read seam: a host's bucket, or the shared empty bucket for a
 *  missing/null host (stable identity, so selectors don't churn). */
export function selectWorkspaceFoldersBucket(
  state: Pick<WorkspaceFoldersStore, "byHost">,
  hostId: string | null,
): WorkspaceFoldersHostBucket {
  if (hostId === null || !Object.hasOwn(state.byHost, hostId)) {
    return EMPTY_WORKSPACE_FOLDERS_BUCKET;
  }
  return state.byHost[hostId];
}

const WORKSPACE_FOLDERS_KEY = persistKey(STORE_KEYS.workspaceFolders);

export const useWorkspaceFoldersStore = create<WorkspaceFoldersStore>()(
  persistRouted(
    (set, get) => ({
      byHost: {},
      addResolvedFolders: (hostId, folders) => {
        if (hostId === null) return [];
        // `hostId` is canonical, so a bucket only ever holds rows stamped with
        // its own host. The picker stamps each row with its DISPATCH-time
        // host, which a host switch landing between `pickAndPrepareFolders()`
        // and this call can outrun - filing host A's paths under host B is the
        // exact cross-host leak the buckets exist to prevent, so a mismatched
        // row is dropped rather than rehomed.
        const ownFolders = folders.filter((folder) => folder.hostId === hostId);
        const before = selectWorkspaceFoldersBucket(get(), hostId).folders;
        set((state) => {
          const bucket = selectWorkspaceFoldersBucket(state, hostId);
          const nextBucket = mergeWorkspaceFolderInfo(bucket, ownFolders);
          if (nextBucket === bucket) return state;
          return { byHost: { ...state.byHost, [hostId]: nextBucket } };
        });
        const afterSet = new Set(
          selectWorkspaceFoldersBucket(get(), hostId).folders,
        );
        return before.filter((path) => !afterSet.has(path));
      },
      removeFolder: (hostId, folderPath) => {
        if (hostId === null) return;
        set((state) => {
          const bucket = selectWorkspaceFoldersBucket(state, hostId);
          if (!bucket.folders.includes(folderPath)) return state;
          const nextInfoByPath = { ...bucket.folderInfoByPath };
          delete nextInfoByPath[folderPath];
          const nextFolders = bucket.folders.filter(
            (folder) => folder !== folderPath,
          );
          return {
            byHost: {
              ...state.byHost,
              [hostId]: {
                folders: nextFolders,
                folderInfoByPath: nextInfoByPath,
                // Deterministic fallback to the first remaining folder when
                // the removed folder WAS the primary; `resolvePrimaryPath`
                // also covers the "no folders left" case (`null`).
                primaryPath: resolvePrimaryPath(
                  nextFolders,
                  bucket.primaryPath,
                ),
              },
            },
          };
        });
      },
      setPrimaryFolder: (hostId, folderPath) => {
        if (hostId === null) return;
        set((state) => {
          const bucket = selectWorkspaceFoldersBucket(state, hostId);
          if (!bucket.folders.includes(folderPath)) return state;
          if (bucket.primaryPath === folderPath) return state;
          return {
            byHost: {
              ...state.byHost,
              [hostId]: { ...bucket, primaryPath: folderPath },
            },
          };
        });
      },
    }),
    {
      ...basePersistOptions(WORKSPACE_FOLDERS_KEY),
      ...WORKSPACE_FOLDERS_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(preferenceStorage, WORKSPACE_FOLDERS_MIGRATION),
      ),
      // Defensive re-derivation on every rehydration (mirrors
      // `landing-draft-store.ts`'s `merge`): every bucket - and every field
      // in it - is validated from raw JSON regardless of shape, so an
      // absent/stale/out-of-bounds value always resolves sanely instead of
      // rehydrating verbatim. `migrate` above only runs for version < 2;
      // this validates the CURRENT shape too.
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState)
          ? persistedState
          : {};
        return {
          ...currentState,
          byHost: parsePersistedByHost(persisted.byHost),
        };
      },
    },
  ),
);

installCrossWindowRehydrate(useWorkspaceFoldersStore, WORKSPACE_FOLDERS_KEY);

function parsePersistedByHost(
  value: unknown,
): Readonly<Record<string, WorkspaceFoldersHostBucket>> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([hostId, rawBucket]) => {
      if (!isRecord(rawBucket)) return [];
      // Same invariant the writer enforces, re-applied to raw JSON: a bucket
      // keeps only rows stamped with ITS host. A hand-edited or otherwise
      // corrupt payload therefore cannot surface one host's local paths under
      // another host. Filtering the metadata BEFORE parsing `folders` also
      // drops the now-ghost paths, since a path survives only while it
      // resolves metadata.
      const bucketFolderInfoByPath = Object.fromEntries(
        Object.entries(
          parsePersistedFolderInfoByPath(rawBucket.folderInfoByPath),
        ).filter(([, info]) => info.hostId === hostId),
      );
      const folders = parsePersistedFolders(
        rawBucket.folders,
        bucketFolderInfoByPath,
      );
      if (folders.length === 0) return [];
      return [
        [
          hostId,
          normalizeBucket(
            folders,
            bucketFolderInfoByPath,
            parsePersistedPrimaryPath(rawBucket.primaryPath),
          ),
        ],
      ];
    }),
  );
}

function mergeWorkspaceFolderInfo(
  bucket: WorkspaceFoldersHostBucket,
  folders: ReadonlyArray<WorkspaceFolderInfo>,
): WorkspaceFoldersHostBucket {
  const trimmed = folders.flatMap((folder) => {
    const path = folder.path.trim();
    return path.length > 0
      ? [
          {
            path,
            name: folder.name,
            repoIdentifier: folder.repoIdentifier,
            hostId: folder.hostId,
          },
        ]
      : [];
  });
  if (trimmed.length === 0) return bucket;

  const accumulator: MergeAccumulator = {
    folders: [...bucket.folders],
    infoByPath: { ...bucket.folderInfoByPath },
    changed: false,
  };
  for (const folder of trimmed) {
    mergeOneFolder(accumulator, folder);
  }
  if (!accumulator.changed) return bucket;
  // Cap eviction must never silently move primary: trim the oldest
  // SECONDARY folders first, keeping the resolved primary's slot intact even
  // when it sits at the front (the most eviction-prone position under naive
  // front-trimming).
  const nextFolders = trimFoldersPreservingPrimary(
    accumulator.folders,
    bucket.primaryPath,
    MAX_FOLDERS,
  );
  const nextFolderSet = new Set(nextFolders);
  // Prune evicted metadata the same functional way `merge()` does on rehydrate.
  const nextInfoByPath = Object.fromEntries(
    Object.entries(accumulator.infoByPath).filter(([path]) =>
      nextFolderSet.has(path),
    ),
  );
  return {
    folders: nextFolders,
    folderInfoByPath: nextInfoByPath,
    // Only stamps a primary when none was resolvable before (a fresh bucket,
    // or one whose stored primary no longer names a folder); an existing
    // valid primary is never disturbed by an add.
    primaryPath: resolvePrimaryPath(nextFolders, bucket.primaryPath),
  };
}

interface MergeAccumulator {
  folders: string[];
  infoByPath: Record<string, WorkspaceFolderInfo>;
  changed: boolean;
}

function mergeOneFolder(
  acc: MergeAccumulator,
  folder: WorkspaceFolderInfo,
): void {
  // Path is the identity - two clones of the same repo at different
  // paths coexist as separate entries.
  if (!acc.folders.includes(folder.path)) {
    acc.folders.push(folder.path);
    acc.changed = true;
  }
  const existing = Object.hasOwn(acc.infoByPath, folder.path)
    ? acc.infoByPath[folder.path]
    : null;
  if (
    existing === null ||
    !sameRepoIdentifier(existing.repoIdentifier, folder.repoIdentifier) ||
    existing.name !== folder.name ||
    existing.hostId !== folder.hostId
  ) {
    acc.infoByPath[folder.path] = folder;
    acc.changed = true;
  }
}

function sameRepoIdentifier(
  a: TaskRepoIdentifier | null,
  b: TaskRepoIdentifier | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.owner === b.owner && a.repo === b.repo;
}
