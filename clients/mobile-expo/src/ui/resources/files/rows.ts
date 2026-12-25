import { ancestorDirectoryPathsOf } from "@/lib/workspace/workspace-file-list-tree";

/** One line of a file tree. A folder's path ends in "/". */
export interface TreeRow {
  path: string;
  name: string;
  folder: boolean;
  depth: number;
}

interface Node {
  readonly name: string;
  readonly path: string;
  readonly children: Level | null;
}
interface Level {
  readonly byName: Map<string, Node>;
  /** Folders before files, once the level has been drawn. */
  sorted: readonly Node[] | null;
}
/** Folders and files nested. Made once for a list of paths, then only walked. */
export type FileTree = Level;

const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const emptyLevel = (): Level => ({ byName: new Map(), sorted: null });

export function fileTree(paths: Iterable<string>): FileTree {
  const top = emptyLevel();
  for (const path of paths) {
    const folder = path.endsWith("/");
    const parts = (folder ? path.slice(0, -1) : path).split("/");
    let level = top;
    let prefix = "";
    parts.forEach((name, index) => {
      const isFolder = index < parts.length - 1 || folder;
      prefix += isFolder ? `${name}/` : name;
      let node = level.byName.get(name);
      if (!node) {
        node = { name, path: prefix, children: isFolder ? emptyLevel() : null };
        level.byName.set(name, node);
      }
      if (node.children) level = node.children;
    });
  }
  return top;
}

function sorted(level: Level): readonly Node[] {
  level.sorted ??= [...level.byName.values()].sort(
    (a, b) =>
      Number(b.children !== null) - Number(a.children !== null) ||
      byName.compare(a.name, b.name),
  );
  return level.sorted;
}

/**
 * The visible lines of a tree. `expanded` is the open folders, or `"all"`. With
 * `joined`, a folder that holds one folder and nothing else shares its line, as
 * "src/checkout" does.
 */
export function treeRows(
  tree: FileTree,
  expanded: ReadonlySet<string> | "all",
  joined: boolean,
): TreeRow[] {
  const rows: TreeRow[] = [];
  function visit(level: Level, depth: number) {
    for (const first of sorted(level)) {
      let node = first;
      let { name } = first;
      while (joined && node.children?.byName.size === 1) {
        const [only] = sorted(node.children);
        if (!only.children) break;
        node = only;
        name += `/${only.name}`;
      }
      rows.push({
        path: node.path,
        name,
        folder: node.children !== null,
        depth,
      });
      if (
        node.children?.byName.size &&
        (expanded === "all" || expanded.has(node.path))
      )
        visit(node.children, depth + 1);
    }
  }
  visit(tree, 0);
  return rows;
}

/** Every folder that holds one of these paths, at any depth. */
export function foldersHolding(paths: Iterable<string>): ReadonlySet<string> {
  const folders = new Set<string>();
  for (const path of paths)
    for (const folder of ancestorDirectoryPathsOf(path)) folders.add(folder);
  return folders;
}
