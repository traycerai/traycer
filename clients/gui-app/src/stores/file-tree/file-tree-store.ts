/**
 * Standalone zustand store for the file-tree panel. Owns the per-epic +
 * per-host "selected workspace root" so multi-host users keep distinct
 * selections per host (a feature the previous slice in
 * `left-panel-store` could not represent - it was keyed by epicId alone),
 * plus the expanded-directory set per `[epicId, hostId, workspacePath]`.
 *
 * Expansion is durable client state, not server state: it is what the live
 * `workspace.subscribeFileList` stream's coverage is derived from, so it has
 * to survive a remount (and a reload) to be restorable as one batched `watch`
 * frame on (re)connect. Paths are the stream's trailing-slash directory
 * tokens, stored verbatim - never parsed here beyond the descendant test
 * pruning needs.
 */
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import {
  changeExpansion,
  normalizeExpandedPaths,
  pruneExpansion,
  type ExpandedPathsByScope,
} from "./file-tree-expansion";

const PERSIST_KEY = persistKey(STORE_KEYS.fileTree);

/** Unambiguous separator for the expansion scope key parts. */
const SCOPE_KEY_SEPARATOR = "\u0000";

const EMPTY_EXPANDED_PATHS: ReadonlyArray<string> = Object.freeze([]);

type SelectedWorkspaceByEpicAndHost = Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, string>>>>>
>;

/**
 * Flat key for the `[epicId, hostId, workspacePath]` expansion scope. The
 * separator is a control character, so it cannot occur in an epic id, a host
 * id, or a workspace path - the join is unambiguous.
 */
export function fileTreeExpansionScopeKey(
  epicId: string,
  hostId: string,
  workspacePath: string,
): string {
  return [epicId, hostId, workspacePath].join(SCOPE_KEY_SEPARATOR);
}

interface FileTreeStore {
  /** `epicId -> hostId -> workspacePath`. */
  readonly selectedWorkspaceByEpicAndHost: SelectedWorkspaceByEpicAndHost;

  /** `fileTreeExpansionScopeKey(...) -> expanded directory tokens`. */
  readonly expandedPathsByScope: ExpandedPathsByScope;

  readonly setSelectedWorkspace: (
    epicId: string,
    hostId: string,
    workspacePath: string | null,
  ) => void;

  readonly setExpandedPaths: (
    epicId: string,
    hostId: string,
    workspacePath: string,
    expandedPaths: ReadonlyArray<string>,
  ) => void;

  /**
   * Drops directories the host stopped serving (a `pruned` frame) and every
   * expanded descendant of them, so a vanished or refused directory cannot sit
   * expanded forever re-requesting a watch the host will refuse again.
   */
  readonly pruneExpandedPaths: (
    epicId: string,
    hostId: string,
    workspacePath: string,
    prunedPaths: ReadonlyArray<string>,
  ) => void;
}

export const useFileTreeStore = create<FileTreeStore>()(
  persistRouted(
    (set, get) => ({
      selectedWorkspaceByEpicAndHost: {},
      expandedPathsByScope: {},

      setSelectedWorkspace: (epicId, hostId, workspacePath) => {
        set((state) => {
          const current =
            state.selectedWorkspaceByEpicAndHost[epicId]?.[hostId] ?? null;
          if (current === workspacePath) return state;

          const epicEntry = {
            ...state.selectedWorkspaceByEpicAndHost[epicId],
          };
          if (workspacePath === null) {
            delete epicEntry[hostId];
          } else {
            epicEntry[hostId] = workspacePath;
          }

          const nextByEpic = {
            ...state.selectedWorkspaceByEpicAndHost,
          };
          if (Object.keys(epicEntry).length === 0) {
            delete nextByEpic[epicId];
          } else {
            nextByEpic[epicId] = epicEntry;
          }

          return { selectedWorkspaceByEpicAndHost: nextByEpic };
        });
      },

      setExpandedPaths: (epicId, hostId, workspacePath, expandedPaths) => {
        const scopeKey = fileTreeExpansionScopeKey(
          epicId,
          hostId,
          workspacePath,
        );
        // Sent as what this window expanded and collapsed, so a sibling's
        // expansion in the same scope is not undone by this window's list.
        const next = new Set(normalizeExpandedPaths(expandedPaths));
        const current = new Set(
          get().expandedPathsByScope[scopeKey] ?? EMPTY_EXPANDED_PATHS,
        );
        const expand = [...next].filter((path) => !current.has(path));
        const collapse = [...current].filter((path) => !next.has(path));
        if (expand.length === 0 && collapse.length === 0) return;
        withPreferenceOperation(
          { kind: "file-tree-expansion", scopeKey, expand, collapse },
          () => {
            set((state) => ({
              expandedPathsByScope: changeExpansion(
                state.expandedPathsByScope,
                scopeKey,
                expand,
                collapse,
              ),
            }));
          },
        );
      },

      pruneExpandedPaths: (epicId, hostId, workspacePath, prunedPaths) => {
        if (prunedPaths.length === 0) return;
        const scopeKey = fileTreeExpansionScopeKey(
          epicId,
          hostId,
          workspacePath,
        );
        const directories = [...prunedPaths];
        withPreferenceOperation(
          { kind: "file-tree-prune", scopeKey, directories },
          () => {
            set((state) => {
              const expandedPathsByScope = pruneExpansion(
                state.expandedPathsByScope,
                scopeKey,
                directories,
              );
              return expandedPathsByScope === state.expandedPathsByScope
                ? state
                : { expandedPathsByScope };
            });
          },
        );
      },
    }),
    {
      ...basePersistOptions(PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({
        selectedWorkspaceByEpicAndHost: state.selectedWorkspaceByEpicAndHost,
        expandedPathsByScope: state.expandedPathsByScope,
      }),
    },
  ),
);

export function useSelectedFileTreeWorkspace(
  epicId: string,
  hostId: string | null,
): string | null {
  return useFileTreeStore((s) =>
    hostId === null
      ? null
      : (s.selectedWorkspaceByEpicAndHost[epicId]?.[hostId] ?? null),
  );
}

/**
 * The expanded directory tokens for one file-tree scope. The stored array is
 * returned by reference (and replaced only when the set actually changes), so
 * it is a stable dependency for the coverage effect that turns it into
 * `watch` / `unwatch` frames.
 */
export function useFileTreeExpandedPaths(
  epicId: string,
  hostId: string | null,
  workspacePath: string | null,
): ReadonlyArray<string> {
  return useFileTreeStore((s) =>
    hostId === null || workspacePath === null
      ? EMPTY_EXPANDED_PATHS
      : (s.expandedPathsByScope[
          fileTreeExpansionScopeKey(epicId, hostId, workspacePath)
        ] ?? EMPTY_EXPANDED_PATHS),
  );
}
