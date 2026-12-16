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
  type NodeComparator,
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
  const rows: readonly ArtifactTreeRow[] = flattenArtifactTree({
    pendingRoots: [],
    grouping: groupArtifactRootsByFolder(["parent", "other"], {}),
    nodeById: NODE_BY_ID,
    childrenByParent: CHILDREN,
    pendingChildNames: new Map(),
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
