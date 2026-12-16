/**
 * The rows stand through a write that stamps a node without moving any row, so
 * a body write does not walk and sort the tree again.
 */
import { describe, expect, it, vi } from "vitest";
import { useMemo } from "react";
import { renderHook } from "@testing-library/react";
import {
  groupArtifactRootsByFolder,
  useArtifactRootGrouping,
  useArtifactTreeRows,
  type ArtifactTreeRowsInput,
} from "@/components/epic-canvas/sidebar/artifact-tree-rows";
import {
  makeNodeComparator,
  SORT_DIRECTION,
  SORT_FIELD,
} from "@/lib/epic-sort";
import type { TreeNode } from "@/stores/epics/open-epic/types";

function node(
  id: string,
  parentId: string | null,
  updatedAt: number,
): TreeNode {
  return {
    id,
    parentId,
    title: id,
    type: "spec",
    status: null,
    createdAt: 1,
    updatedAt,
  };
}

const NODES: Readonly<Record<string, TreeNode>> = {
  parent: node("parent", null, 10),
  "kid-old": node("kid-old", "parent", 1),
  "kid-mid": node("kid-mid", "parent", 2),
  "kid-new": node("kid-new", "parent", 3),
  member: node("member", null, 5),
  // A spec the File filter excludes, with two tickets under it.
  hidden: node("hidden", null, 6),
  "ticket-old": node("ticket-old", "hidden", 1),
  "ticket-new": node("ticket-new", "hidden", 2),
};
const CHILDREN: Readonly<Record<string, readonly string[]>> = {
  parent: ["kid-new", "kid-mid", "kid-old"],
};

/** A fresh `nodeById`, as a write mints one, with `changes` replacing nodes. */
function written(changes: Readonly<Record<string, TreeNode>>) {
  return { ...NODES, ...changes };
}

/** The ids the filter shows: everything but the hidden spec and its tickets. */
function shownIds(): ReadonlySet<string> {
  return new Set(["parent", "member", "kid-old", "kid-mid", "kid-new"]);
}

function mountRows(
  sortField: typeof SORT_FIELD.Updated | typeof SORT_FIELD.Name,
  visibleIds: ReadonlySet<string> | null,
) {
  // Every walk asks the filter about each open row's children.
  const treeFilter = vi.fn((): boolean => true);
  const rootIds = ["parent", "member"];
  const grouping = groupArtifactRootsByFolder(rootIds, {
    member: "docs",
  });
  const folderKey = grouping.folders[0].key;
  const compare = makeNodeComparator({
    field: sortField,
    direction: SORT_DIRECTION.Asc,
  });
  const comparator = vi.fn(compare);
  const expandedIds = new Set(["parent", folderKey]);
  const pendingRoots: ArtifactTreeRowsInput["pendingRoots"] = [];
  const pendingChildNames = new Map<string, string>();
  const inputOf = (
    nodeById: Readonly<Record<string, TreeNode>>,
    childrenByParent: ArtifactTreeRowsInput["childrenByParent"],
  ): ArtifactTreeRowsInput => ({
    pendingRoots,
    rootIds,
    grouping,
    nodeById,
    childrenByParent,
    expandedIds,
    visibleIds,
    comparator,
    sortField,
    folderDirection: SORT_DIRECTION.Asc,
    treeFilter,
    pendingChildNames,
  });
  // One input object per tree, as the panel's memo hands it.
  const first = inputOf(NODES, CHILDREN);
  const view = renderHook(
    (input: ArtifactTreeRowsInput) => useArtifactTreeRows(input),
    { initialProps: first },
  );
  return {
    treeFilter,
    comparator,
    rows: () => view.result.current,
    /** Writes the tree, `children` replacing the table as the projector does. */
    write: (
      changes: Readonly<Record<string, TreeNode>>,
      children: Readonly<Record<string, readonly string[]>> | null,
    ) => {
      const rendersBefore = treeFilter.mock.calls.length;
      view.rerender(
        inputOf(written(changes), children === null ? CHILDREN : children),
      );
      return treeFilter.mock.calls.length - rendersBefore;
    },
  };
}

describe("the artifact tree's rows through a write to a node", () => {
  it("are not walked again for a stamp that leaves the order as it was", () => {
    const tree = mountRows(SORT_FIELD.Updated, null);
    const before = tree.rows();
    expect(before.map((row) => row.key)).toEqual([
      "artifact-folder:docs",
      "member",
      "parent",
      "kid-old",
      "kid-mid",
      "kid-new",
    ]);

    // The newest child stays the newest.
    const walks = tree.write({ "kid-new": node("kid-new", "parent", 4) }, null);

    expect(walks).toBe(0);
    expect(tree.rows()).toBe(before);
  });

  it("are walked again when a stamp moves a node in the order", () => {
    const tree = mountRows(SORT_FIELD.Updated, null);

    const walks = tree.write(
      { "kid-old": node("kid-old", "parent", 100) },
      null,
    );

    expect(walks).toBeGreaterThan(0);
    expect(tree.rows().map((row) => row.key)).toEqual([
      "artifact-folder:docs",
      "member",
      "parent",
      "kid-mid",
      "kid-new",
      "kid-old",
    ]);
  });

  it("are not walked again for a stamp under a name sort, the projector's reordered child list included", () => {
    const tree = mountRows(SORT_FIELD.Name, null);
    const before = tree.rows();

    // The oldest child becomes the newest, so the projector hands the open
    // row's list back as kid-old, kid-new, kid-mid: the name sort draws the
    // same children in the same order.
    const walks = tree.write(
      { "kid-old": node("kid-old", "parent", 100) },
      { ...CHILDREN, parent: ["kid-old", "kid-new", "kid-mid"] },
    );

    expect(walks).toBe(0);
    expect(tree.rows()).toBe(before);
  });

  it("are not walked again for a stamp on a file inside a folder, which never moves it", () => {
    const tree = mountRows(SORT_FIELD.Updated, null);
    const before = tree.rows();

    const walks = tree.write({ member: node("member", null, 200) }, null);

    expect(walks).toBe(0);
    expect(tree.rows()).toBe(before);
  });

  it("are walked again when a rename moves a node under a name sort", () => {
    const tree = mountRows(SORT_FIELD.Name, null);

    const walks = tree.write(
      {
        "kid-mid": { ...node("kid-mid", "parent", 2), title: "zzz" },
      },
      null,
    );

    expect(walks).toBeGreaterThan(0);
    expect(tree.rows().map((row) => row.key)).toEqual([
      "artifact-folder:docs",
      "member",
      "parent",
      "kid-new",
      "kid-old",
      "kid-mid",
    ]);
  });

  it("are not walked again when a branch the filter hides reorders", () => {
    const tree = mountRows(SORT_FIELD.Updated, shownIds());
    const before = tree.rows();

    // The older ticket becomes the newer sibling: the projector hands the
    // hidden spec's list back reordered, in a new table.
    const walks = tree.write(
      { "ticket-old": node("ticket-old", "hidden", 50) },
      { ...CHILDREN, hidden: ["ticket-old", "ticket-new"] },
    );

    expect(walks).toBe(0);
    expect(tree.rows()).toBe(before);
  });

  it("do not check the sorted levels again for a write after a stamp that moved nothing", () => {
    const tree = mountRows(SORT_FIELD.Updated, null);

    tree.write({ "kid-new": node("kid-new", "parent", 4) }, null);
    const checked = tree.comparator.mock.calls.length;
    expect(checked).toBeGreaterThan(0);

    // Unrelated to every node the rows read, and compared with the stamped tree.
    tree.write(
      {
        "kid-new": node("kid-new", "parent", 4),
        hidden: node("hidden", null, 9),
      },
      null,
    );

    expect(tree.comparator.mock.calls.length).toBe(checked);
  });
});

describe("the artifact tree's rows through a reorder of the roots in a folder", () => {
  // `parent` is the walk probe: open, with children. `docs` holds `file-a` and
  // `file-b`, which the projector swaps as writes stamp each in turn.
  const nodes: Readonly<Record<string, TreeNode>> = {
    parent: node("parent", null, 10),
    "kid-new": node("kid-new", "parent", 3),
    "kid-old": node("kid-old", "parent", 1),
    "file-a": node("file-a", null, 5),
    "file-b": node("file-b", null, 4),
  };
  const children = { parent: ["kid-new", "kid-old"] };
  const paths = { "file-a": "docs", "file-b": "docs" };

  const INITIAL_ROOTS: readonly string[] = ["parent", "file-a", "file-b"];

  function mountRoots(folderOpen: boolean) {
    const treeFilter = vi.fn((): boolean => true);
    const comparator = makeNodeComparator({
      field: SORT_FIELD.Updated,
      direction: SORT_DIRECTION.Desc,
    });
    const pendingRoots: ArtifactTreeRowsInput["pendingRoots"] = [];
    const pendingChildNames = new Map<string, string>();
    const expandedIds = new Set(["parent"]);
    const view = renderHook(
      (rootIds: readonly string[]) => {
        const grouping = useArtifactRootGrouping(rootIds, paths);
        if (folderOpen) expandedIds.add(grouping.folders[0].key);
        // One input object per change of its parts, as the panel's memo.
        const input = useMemo(
          (): ArtifactTreeRowsInput => ({
            pendingRoots,
            rootIds,
            grouping,
            nodeById: nodes,
            childrenByParent: children,
            expandedIds,
            visibleIds: null,
            comparator,
            sortField: SORT_FIELD.Updated,
            folderDirection: SORT_DIRECTION.Asc,
            treeFilter,
            pendingChildNames,
          }),
          [grouping, rootIds],
        );
        const rows = useArtifactTreeRows(input);
        return { grouping, rows };
      },
      { initialProps: INITIAL_ROOTS },
    );
    return {
      now: () => view.result.current,
      /** The roots as the projector orders them after a write. */
      reorder: (rootIds: readonly string[]): number => {
        const before = treeFilter.mock.calls.length;
        view.rerender(rootIds);
        return treeFilter.mock.calls.length - before;
      },
    };
  }

  it("does not walk again, or move the folder's members, while the folder is closed", () => {
    const tree = mountRoots(false);
    const before = tree.now();

    expect(tree.reorder(["parent", "file-b", "file-a"])).toBe(0);
    expect(tree.reorder(["parent", "file-a", "file-b"])).toBe(0);

    expect(tree.now().rows).toBe(before.rows);
    expect(tree.now().grouping).toBe(before.grouping);
    expect(tree.now().grouping.folders[0].memberIds).toBe(
      before.grouping.folders[0].memberIds,
    );
  });

  it("walks again, and draws the new order, while the folder is open", () => {
    const tree = mountRoots(true);
    expect(tree.now().rows.map((row) => row.key)).toContain("file-a");

    expect(tree.reorder(["parent", "file-b", "file-a"])).toBeGreaterThan(0);

    expect(tree.now().rows.map((row) => row.key)).toEqual([
      "artifact-folder:docs",
      "file-b",
      "file-a",
      "parent",
      "kid-new",
      "kid-old",
    ]);
  });
});
