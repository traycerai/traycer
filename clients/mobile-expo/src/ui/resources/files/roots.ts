import { getBasename } from "@/lib/path/cross-platform-path";
import { withoutResolvedMissingRows } from "@/lib/worktree/worktree-row-resolved-missing";
import {
  worktreeRowState,
  type WorktreeRowState,
} from "@traycer-clients/shared/worktree/worktree-row-state";
import type { WorktreeListBindingsForEpicResponseV12 } from "@traycer/protocol/host/worktree-schemas";

/** A folder or worktree the task uses on one computer. */
export interface Root {
  path: string;
  /** Its repository, or the folder's name. */
  name: string;
  branch: string | null;
  isGitRepo: boolean;
  isPrimary: boolean;
  state: WorktreeRowState;
}

export function taskRoots(
  bindings: WorktreeListBindingsForEpicResponseV12,
  hostId: string,
  selected: string | null,
): Root[] {
  const roots = new Map<string, Root>();
  const rows = withoutResolvedMissingRows(
    bindings.rows,
    selected === null ? null : { hostId, runningDir: selected },
  );
  for (const row of rows) {
    if (row.hostId !== hostId || !row.runningDir) continue;
    roots.set(row.runningDir, {
      path: row.runningDir,
      name: row.repoIdentifier?.repo ?? getBasename(row.runningDir),
      branch: row.branch,
      isGitRepo: row.isGitRepo,
      isPrimary: row.isPrimary,
      state: worktreeRowState(row),
    });
  }
  if (!bindings.rows.length && bindings.folderlessCwd)
    roots.set(bindings.folderlessCwd, {
      path: bindings.folderlessCwd,
      name: getBasename(bindings.folderlessCwd),
      branch: null,
      isGitRepo: false,
      isPrimary: true,
      state: "ready",
    });
  return [...roots.values()];
}

export function rootLabel(root: Root) {
  return root.branch === null ? root.name : `${root.name} · ${root.branch}`;
}

export function rootUsable(root: Root) {
  return root.state !== "missing" && root.state !== "checking";
}

export const rootStateLabel: Record<WorktreeRowState, string | null> = {
  ready: null,
  checking: "Checking…",
  missing: "Missing",
  "setup-pending": "Setup pending",
  "setting-up": "Setting up…",
  "setup-failed": "Setup failed",
  "setup-cancelled": "Setup cancelled",
};

/** The saved folder, else the one with most changes, else the main one. */
export function pickRoot(
  roots: readonly Root[],
  saved: string | null,
  changes: ReadonlyMap<string, number | null>,
): Root | null {
  const usable = roots.filter(rootUsable);
  const kept = usable.find((root) => root.path === saved);
  if (kept) return kept;
  return (
    usable.toSorted(
      (a, b) =>
        (changes.get(b.path) ?? 0) - (changes.get(a.path) ?? 0) ||
        Number(b.isPrimary) - Number(a.isPrimary) ||
        rootLabel(a).localeCompare(rootLabel(b)),
    )[0] ?? null
  );
}

export function matchRoots(roots: readonly Root[], query: string) {
  const needle = query.trim().toLowerCase();
  return needle
    ? roots.filter((root) =>
        `${rootLabel(root)} ${root.path}`.toLowerCase().includes(needle),
      )
    : roots;
}
