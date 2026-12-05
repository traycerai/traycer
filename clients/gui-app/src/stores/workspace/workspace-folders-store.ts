import { isRecord } from "@/lib/editor/prosemirror-json";
import { create } from "zustand";
import {
  type WorkspaceFolderInfo,
  type WorkspaceFoldersHostBucket,
  WORKSPACE_FOLDERS_MIGRATION,
} from "./workspace-folders-persisted";
import {
  addWorkspaceFolders,
  EMPTY_WORKSPACE_FOLDERS_BUCKET,
  parsePersistedByHost,
  removeWorkspaceFolder,
  setPrimaryWorkspaceFolder,
  workspaceFoldersBucket,
  type WorkspaceFoldersByHost,
} from "./workspace-folders-operations";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
export {
  type WorkspaceFolderInfo,
  type WorkspaceFoldersHostBucket,
  migrateWorkspaceFoldersPersistedState,
} from "./workspace-folders-persisted";
import { createJSONStorage } from "zustand/middleware";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";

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

export { EMPTY_WORKSPACE_FOLDERS_BUCKET };

/** The one read seam: a host's bucket, or the shared empty bucket for a
 *  missing/null host (stable identity, so selectors don't churn). */
export function selectWorkspaceFoldersBucket(
  state: Pick<WorkspaceFoldersStore, "byHost">,
  hostId: string | null,
): WorkspaceFoldersHostBucket {
  return hostId === null
    ? EMPTY_WORKSPACE_FOLDERS_BUCKET
    : workspaceFoldersBucket(state.byHost, hostId);
}

export const WORKSPACE_FOLDERS_KEY = persistKey(STORE_KEYS.workspaceFolders);

export const useWorkspaceFoldersStore = create<WorkspaceFoldersStore>()(
  persistRouted(
    (set, get) => {
      // Main applies the same operation to the live record, so a sibling's
      // concurrent add or removal survives this window's.
      const writeFolders = (
        operation: DevicePreferenceOperation,
        apply: (byHost: WorkspaceFoldersByHost) => WorkspaceFoldersByHost,
      ): void => {
        withPreferenceOperation(operation, () => {
          set((state) => {
            const byHost = apply(state.byHost);
            return byHost === state.byHost ? state : { byHost };
          });
        });
      };
      return {
        byHost: {},
        addResolvedFolders: (hostId, folders) => {
          if (hostId === null) return [];
          // `hostId` is canonical, so a bucket only ever holds rows stamped with
          // its own host. The picker stamps each row with its DISPATCH-time
          // host, which a host switch landing between `pickAndPrepareFolders()`
          // and this call can outrun - filing host A's paths under host B is the
          // exact cross-host leak the buckets exist to prevent, so a mismatched
          // row is dropped rather than rehomed.
          const ownFolders = folders.flatMap((folder) =>
            folder.hostId === hostId ? [{ ...folder, hostId }] : [],
          );
          const before = selectWorkspaceFoldersBucket(get(), hostId).folders;
          writeFolders(
            { kind: "workspace-folders-add", hostId, folders: ownFolders },
            (byHost) => addWorkspaceFolders(byHost, hostId, ownFolders),
          );
          const afterSet = new Set(
            selectWorkspaceFoldersBucket(get(), hostId).folders,
          );
          return before.filter((path) => !afterSet.has(path));
        },
        removeFolder: (hostId, folderPath) => {
          if (hostId === null) return;
          writeFolders(
            { kind: "workspace-folders-remove", hostId, path: folderPath },
            (byHost) => removeWorkspaceFolder(byHost, hostId, folderPath),
          );
        },
        setPrimaryFolder: (hostId, folderPath) => {
          if (hostId === null) return;
          writeFolders(
            { kind: "workspace-folders-primary", hostId, path: folderPath },
            (byHost) => setPrimaryWorkspaceFolder(byHost, hostId, folderPath),
          );
        },
      };
    },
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
