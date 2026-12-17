import { describe, expect, it } from "vitest";
import {
  flattenArtifactTree,
  groupArtifactRootsByFolder,
  type ArtifactTreeRow,
} from "@/components/epic-canvas/sidebar/artifact-tree-rows";
import {
  makeNodeComparator,
  SORT_DIRECTION,
  SORT_FIELD,
  sortNodeIds,
  type NodeComparator,
  type SortDirection,
  type SortField,
} from "@/lib/epic-sort";
import type { TreeNode } from "@/stores/epics/open-epic/types";

/**
 * The panel's flat row list from the inputs the panel hands it: the roots, the
 * children of the rows that are open, the filter's visible ids and the sort.
 * The roots arrive already filtered, as the panel hands them over.
 */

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

const NODE_BY_ID: Readonly<Record<string, TreeNode>> = {
  parent: node("parent", null, 10),
  "kid-old": node("kid-old", "parent", 1),
  "kid-mid": node("kid-mid", "parent", 2),
  "kid-new": node("kid-new", "parent", 3),
  other: node("other", null, 5),
};
/** The projector's own order: newest first. */
const CHILDREN: Readonly<Record<string, readonly string[]>> = {
  parent: ["kid-new", "kid-mid", "kid-old"],
};

function rowsOf(overrides: {
  readonly expandedIds: ReadonlySet<string>;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly comparator: NodeComparator | null;
  readonly treeFilter: (type: string | null | undefined) => boolean;
}): string[] {
  const { rows }: { readonly rows: readonly ArtifactTreeRow[] } =
    flattenArtifactTree({
      pendingRoots: [],
      rootIds: ["parent", "other"],
      grouping: groupArtifactRootsByFolder(["parent", "other"], {}),
      nodeById: NODE_BY_ID,
      childrenByParent: CHILDREN,
      pendingChildNames: new Map(),
      sortField: SORT_FIELD.Updated,
      folderDirection: SORT_DIRECTION.Asc,
      ...overrides,
    });
  return rows.map((row) => row.key);
}

const ANY_KIND = (): boolean => true;

describe("the artifact panel's flat row list", () => {
  it("draws the children of an open row only, in the projector's order", () => {
    expect(
      rowsOf({
        expandedIds: new Set(["parent"]),
        visibleIds: null,
        comparator: null,
        treeFilter: ANY_KIND,
      }),
    ).toEqual(["parent", "kid-new", "kid-mid", "kid-old", "other"]);
    expect(
      rowsOf({
        expandedIds: new Set(),
        visibleIds: null,
        comparator: null,
        treeFilter: ANY_KIND,
      }),
    ).toEqual(["parent", "other"]);
  });

  it("sorts an open row's children by the panel's comparator", () => {
    const oldestFirst = makeNodeComparator({
      field: SORT_FIELD.Updated,
      direction: SORT_DIRECTION.Asc,
    });

    expect(
      rowsOf({
        expandedIds: new Set(["parent"]),
        visibleIds: null,
        comparator: oldestFirst,
        treeFilter: ANY_KIND,
      }),
    ).toEqual(["parent", "kid-old", "kid-mid", "kid-new", "other"]);
  });

  it("keeps only the children the filter's visible ids and the panel's kinds allow", () => {
    expect(
      rowsOf({
        expandedIds: new Set(["parent"]),
        visibleIds: new Set(["parent", "kid-mid"]),
        comparator: null,
        treeFilter: ANY_KIND,
      }),
    ).toEqual(["parent", "kid-mid", "other"]);
    expect(
      rowsOf({
        expandedIds: new Set(["parent"]),
        visibleIds: null,
        comparator: null,
        treeFilter: (type) => type === "chat",
      }),
    ).toEqual(["parent", "other"]);
  });
});

describe("a level's folder rows", () => {
  // Loose artifacts `alpha` (oldest) and `zulu` (newest), and two folders
  // whose members are newer and older than both.
  const NODES: Readonly<Record<string, TreeNode>> = {
    alpha: { ...node("alpha", null, 2), title: "alpha", createdAt: 2 },
    zulu: { ...node("zulu", null, 3), title: "zulu", createdAt: 3 },
    "in-docs": { ...node("in-docs", null, 100), createdAt: 100 },
    "in-assets": { ...node("in-assets", null, 1), createdAt: 1 },
  };

  function levelOf(
    sortField: SortField,
    direction: SortDirection,
    nodeById: Readonly<Record<string, TreeNode>>,
  ): string[] {
    const comparator = makeNodeComparator({ field: sortField, direction });
    // The panel hands the roots over already in the sort's order.
    const roots = sortNodeIds(
      ["zulu", "alpha", "in-docs", "in-assets"],
      nodeById,
      comparator,
    );
    const { rows } = flattenArtifactTree({
      pendingRoots: [],
      rootIds: roots,
      grouping: groupArtifactRootsByFolder(roots, {
        "in-docs": "docs",
        "in-assets": "assets",
      }),
      nodeById,
      childrenByParent: {},
      expandedIds: new Set(),
      visibleIds: null,
      comparator,
      sortField,
      folderDirection:
        sortField === SORT_FIELD.Name ? direction : SORT_DIRECTION.Asc,
      treeFilter: ANY_KIND,
      pendingChildNames: new Map(),
    });
    return rows.map((row) => row.key);
  }

  it("come before the artifacts, by name", () => {
    expect(levelOf(SORT_FIELD.Name, SORT_DIRECTION.Asc, NODES)).toEqual([
      "artifact-folder:assets",
      "artifact-folder:docs",
      "alpha",
      "zulu",
    ]);
  });

  it("go Z to A under Name descending, and the artifacts reverse with them", () => {
    expect(levelOf(SORT_FIELD.Name, SORT_DIRECTION.Desc, NODES)).toEqual([
      "artifact-folder:docs",
      "artifact-folder:assets",
      "zulu",
      "alpha",
    ]);
  });

  it.each([SORT_FIELD.Updated, SORT_FIELD.Created])(
    "stay A to Z under a %s sort in either direction, with the artifacts in the sort's order",
    (field) => {
      expect(levelOf(field, SORT_DIRECTION.Desc, NODES)).toEqual([
        "artifact-folder:assets",
        "artifact-folder:docs",
        "zulu",
        "alpha",
      ]);
      expect(levelOf(field, SORT_DIRECTION.Asc, NODES)).toEqual([
        "artifact-folder:assets",
        "artifact-folder:docs",
        "alpha",
        "zulu",
      ]);
    },
  );

  it("do not move for activity inside them", () => {
    const stamped = {
      ...NODES,
      "in-assets": { ...node("in-assets", null, 1_000), createdAt: 1 },
    };

    expect(levelOf(SORT_FIELD.Updated, SORT_DIRECTION.Desc, stamped)).toEqual(
      levelOf(SORT_FIELD.Updated, SORT_DIRECTION.Desc, NODES),
    );
  });

  it("keep one order, whichever saw activity last, when their names collate equal", () => {
    // `é` as one code point and as `e` plus a combining accent.
    const precomposed = "\u00e9";
    const decomposed = "e\u0301";
    const levelWith = (roots: readonly string[]): string[] => {
      const { rows } = flattenArtifactTree({
        pendingRoots: [],
        rootIds: roots,
        grouping: groupArtifactRootsByFolder(roots, {
          one: precomposed,
          two: decomposed,
        }),
        nodeById: { one: node("one", null, 1), two: node("two", null, 2) },
        childrenByParent: {},
        expandedIds: new Set(),
        visibleIds: null,
        comparator: null,
        sortField: SORT_FIELD.Updated,
        folderDirection: SORT_DIRECTION.Asc,
        treeFilter: ANY_KIND,
        pendingChildNames: new Map(),
      });
      return rows.map((row) => row.key);
    };

    expect(levelWith(["one", "two"])).toEqual(levelWith(["two", "one"]));
  });
});
