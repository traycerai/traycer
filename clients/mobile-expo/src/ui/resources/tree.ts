import { hasBlockingWorktreeSelectorReason } from "@traycer-clients/shared/worktree/worktree-row-state";
import type { WorktreeListBindingsForEpicResponseV12 } from "@traycer/protocol/host/worktree-schemas";
import type { WorkspaceFileTreeNode } from "@traycer/protocol/host/workspace/unary-schemas";

export interface Root {
  path: string;
  branch: string | null;
}

export function taskRoots(
  bindings: WorktreeListBindingsForEpicResponseV12,
  hostId: string,
  git: boolean,
): Root[] {
  const roots = new Map<string, Root>();
  for (const row of bindings.rows) {
    if (
      row.hostId !== hostId ||
      hasBlockingWorktreeSelectorReason(row) ||
      !row.runningDir ||
      (git && !row.isGitRepo)
    )
      continue;
    roots.set(row.runningDir, { path: row.runningDir, branch: row.branch });
  }
  if (!git && !bindings.rows.length && bindings.folderlessCwd)
    roots.set(bindings.folderlessCwd, {
      path: bindings.folderlessCwd,
      branch: null,
    });
  return [...roots.values()];
}

interface FileRow extends WorkspaceFileTreeNode {
  folder: boolean;
  depth: number;
}

export function fileRows(
  files: WorkspaceFileTreeNode[],
  expanded: Set<string>,
  query: string,
): FileRow[] {
  const rows: FileRow[] = [];
  const folders = new Set<string>();
  const needle = query.trim().toLowerCase();
  for (const file of files) {
    if (needle) {
      if (file.path.toLowerCase().includes(needle))
        rows.push({ ...file, folder: false, depth: 0 });
      continue;
    }
    const parts = file.path.split("/");
    let folder = "";
    let depth = 0;
    for (const name of parts.slice(0, -1)) {
      folder = folder ? folder + "/" + name : name;
      if (!folders.has(folder)) {
        folders.add(folder);
        rows.push({ path: folder, name, folder: true, depth });
      }
      if (!expanded.has(folder)) break;
      depth++;
    }
    if (depth === parts.length - 1)
      rows.push({ ...file, folder: false, depth });
  }
  return rows.sort((a, b) => {
    const left = a.path.split("/"),
      right = b.path.split("/");
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] === right[i]) continue;
      const folderFirst =
        Number(i < b.depth || b.folder) - Number(i < a.depth || a.folder);
      return folderFirst || left[i].localeCompare(right[i]);
    }
    return left.length - right.length;
  });
}

export function nestedRows<T extends { id: string; parentId: string | null }>(
  items: T[],
) {
  const known = new Set(items.map((item) => item.id));
  const children = new Map<string | null, T[]>();
  for (const item of items) {
    const parent =
      item.parentId && known.has(item.parentId) ? item.parentId : null;
    const group = children.get(parent);
    if (group) group.push(item);
    else children.set(parent, [item]);
  }
  const rows: { item: T; depth: number }[] = [];
  const seen = new Set<string>();
  // An orphan or a parent cycle must not hide the only way to open an artifact.
  for (const root of [...(children.get(null) ?? []), ...items]) {
    const stack = [{ item: root, depth: 0 }];
    while (stack.length) {
      const row = stack.pop();
      if (!row || seen.has(row.item.id)) continue;
      seen.add(row.item.id);
      rows.push(row);
      const descendants = children.get(row.item.id);
      if (descendants)
        for (let i = descendants.length - 1; i >= 0; i--)
          stack.push({ item: descendants[i], depth: row.depth + 1 });
    }
  }
  return rows;
}
