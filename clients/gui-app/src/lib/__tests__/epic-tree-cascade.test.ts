import { describe, expect, it } from "vitest";
import {
  agentSubtreeDeleteIds,
  describeTreeDeleteDisclosure,
  selectNestedAgentsKnown,
  type TreeDeleteDisclosure,
} from "@/lib/epic-tree-cascade";
import type { EpicTreeRecord } from "@/lib/epic-selectors";
import type { TreeNode, TreeSlice } from "@/stores/epics/open-epic/types";

function makeRecord(
  id: string,
  type: EpicTreeRecord["type"],
  parentId: string | null,
): EpicTreeRecord {
  return {
    id,
    type,
    name: id,
    parentId,
    status: null,
    hostId: "test-host",
  };
}

/**
 * Build a `TreeSlice` from a flat record list, as the projector would.
 *
 * REFUSES a cross-family pairing instead of building it. `resolveEffectiveParent`
 * promotes an agent under an artifact (or the reverse) to the root, so a tree
 * holding one is a tree production cannot emit - and a fixture built from one
 * makes the sidebar's walk agree with something it will never be asked about.
 * Throwing here keeps that trap disarmed for every future fixture, rather than
 * leaving each one to remember.
 */
function treeFromRecords(records: ReadonlyArray<EpicTreeRecord>): TreeSlice {
  const isAgent = (type: EpicTreeRecord["type"]): boolean => type === "chat";
  const typeById = new Map(records.map((r) => [r.id, r.type]));
  const nodeById: Record<string, TreeNode> = {};
  const childrenByParent: Record<string, string[]> = {};
  for (const r of records) {
    nodeById[r.id] = {
      id: r.id,
      parentId: r.parentId,
      title: r.name,
      type: r.type,
      status: r.status,
      createdAt: 0,
      updatedAt: 0,
    };
    if (r.parentId === null) continue;
    const parentType = typeById.get(r.parentId);
    if (parentType !== undefined && isAgent(parentType) !== isAgent(r.type)) {
      throw new Error(
        `${r.id} (${r.type}) under ${r.parentId} (${parentType}) is cross-family; the projector promotes that to the root`,
      );
    }
    (childrenByParent[r.parentId] ??= []).push(r.id);
  }
  const rootIds = records.flatMap((r) => (r.parentId === null ? [r.id] : []));
  return { rootIds, childrenByParent, nodeById };
}

describe("describeTreeDeleteDisclosure", () => {
  const UNDONE = "This action cannot be undone.";

  /** The one function, for agent rows whose nested agents have all arrived. */
  function agentDelete(
    tree: TreeSlice,
    nodeIds: readonly string[],
  ): TreeDeleteDisclosure {
    return describeTreeDeleteDisclosure({
      tree,
      kind: "agent",
      includeNestedAgents: false,
      nodeIds,
      nestedAgentsKnown: true,
    });
  }

  function promotionSentence(nested: string, under: string): string {
    return `${UNDONE} ${nested} nested under ${under} will be kept and moved to the top level.`;
  }

  describe("agents a delete promotes to the top level", () => {
    it("leaves out a child that is itself being deleted", () => {
      const tree = treeFromRecords([
        makeRecord("a", "chat", null),
        makeRecord("b", "chat", "a"),
        makeRecord("c", "chat", "a"),
      ]);
      expect(agentDelete(tree, ["a"]).description).toBe(
        promotionSentence("2 agents", "it"),
      );
      expect(agentDelete(tree, ["a", "b"]).description).toBe(
        promotionSentence("1 agent", "them"),
      );
      expect(agentDelete(tree, ["a", "b", "c"]).description).toBe(UNDONE);
    });

    /** Depth comes out of the same rule: the parent is the one going away. */
    it("counts a grandchild once its own parent is selected too", () => {
      const tree = treeFromRecords([
        makeRecord("a", "chat", null),
        makeRecord("b", "chat", "a"),
        makeRecord("c", "chat", "b"),
      ]);
      expect(agentDelete(tree, ["a"]).description).toBe(
        promotionSentence("1 agent", "it"),
      );
      expect(agentDelete(tree, ["a", "b"]).description).toBe(
        promotionSentence("1 agent", "them"),
      );
    });

    it("adds up across several selected parents", () => {
      const tree = treeFromRecords([
        makeRecord("a", "chat", null),
        makeRecord("b", "chat", "a"),
        makeRecord("t", "chat", null),
        makeRecord("u", "chat", "t"),
      ]);
      expect(agentDelete(tree, ["a", "t"]).description).toBe(
        promotionSentence("2 agents", "them"),
      );
    });

    it("counts the agents nested under a chat", () => {
      const tree = treeFromRecords([
        makeRecord("t", "chat", null),
        makeRecord("u", "chat", "t"),
        makeRecord("v", "chat", "t"),
      ]);
      expect(agentDelete(tree, ["t"]).description).toBe(
        promotionSentence("2 agents", "it"),
      );
    });

    /** A repeated id is one row: one child, and still addressed as "it". */
    it("reads the selection as a set", () => {
      const tree = treeFromRecords([
        makeRecord("a", "chat", null),
        makeRecord("b", "chat", "a"),
      ]);
      expect(agentDelete(tree, ["a", "a"]).description).toBe(
        promotionSentence("1 agent", "it"),
      );
    });

    /**
     * The promotion is a description, never a count paragraph: nothing is
     * destroyed beyond the rows picked, so "This will also delete" would be a
     * false claim about an agent that survives.
     */
    it("never carries a cascade count", () => {
      const tree = treeFromRecords([
        makeRecord("a", "chat", null),
        makeRecord("b", "chat", "a"),
      ]);
      expect(agentDelete(tree, ["a"]).cascadeSummary).toBeNull();
    });

    it("says only that the delete cannot be undone for a leaf, an empty selection and an unknown id", () => {
      const tree = treeFromRecords([makeRecord("a", "chat", null)]);
      expect(agentDelete(tree, ["a"]).description).toBe(UNDONE);
      expect(agentDelete(tree, []).description).toBe(UNDONE);
      expect(agentDelete(tree, ["missing"]).description).toBe(UNDONE);
    });
  });

  describe("while the nested agents have not all arrived", () => {
    function pendingAgentDelete(
      tree: TreeSlice,
      nodeIds: readonly string[],
    ): TreeDeleteDisclosure {
      return describeTreeDeleteDisclosure({
        tree,
        kind: "agent",
        includeNestedAgents: false,
        nodeIds,
        nestedAgentsKnown: false,
      });
    }

    it("names the promotion without a count, even for a row the tree shows as a leaf", () => {
      const tree = treeFromRecords([makeRecord("a", "chat", null)]);
      expect(pendingAgentDelete(tree, ["a"])).toEqual({
        description: `${UNDONE} Any agents nested under it will be kept and moved to the top level.`,
        cascadeSummary: null,
        cascadeNestedUnder: "it",
      });
    });

    it("addresses a selection as them", () => {
      const tree = treeFromRecords([
        makeRecord("a", "chat", null),
        makeRecord("t", "chat", null),
      ]);
      expect(pendingAgentDelete(tree, ["a", "t"]).description).toBe(
        `${UNDONE} Any agents nested under them will be kept and moved to the top level.`,
      );
    });

    /** Nothing is selected, so there is nothing for anything to be nested in. */
    it("says only that the delete cannot be undone for an empty selection", () => {
      const tree = treeFromRecords([makeRecord("a", "chat", null)]);
      expect(pendingAgentDelete(tree, []).description).toBe(UNDONE);
    });
  });
});

describe("agentSubtreeDeleteIds", () => {
  it("returns every nested chat deepest first, then the requested row", () => {
    const tree = treeFromRecords([
      makeRecord("root", "chat", null),
      makeRecord("child-chat", "chat", "root"),
      makeRecord("child-terminal", "chat", "root"),
      makeRecord("grandchild", "chat", "child-terminal"),
      makeRecord("great-grandchild", "chat", "grandchild"),
      makeRecord("outside", "chat", null),
    ]);

    const ids = agentSubtreeDeleteIds(tree, "root");
    expect([...ids].sort()).toEqual(
      [
        "root",
        "child-chat",
        "child-terminal",
        "grandchild",
        "great-grandchild",
      ].sort(),
    );
    const position = new Map(ids.map((id, index) => [id, index]));
    for (const [parent, children] of Object.entries(tree.childrenByParent)) {
      for (const child of children) {
        const childPosition = position.get(child);
        const parentPosition = position.get(parent);
        if (childPosition === undefined || parentPosition === undefined)
          continue;
        expect(childPosition).toBeLessThan(parentPosition);
      }
    }
  });

  it("counts every level in the canonical tree", () => {
    const tree = treeFromRecords([
      makeRecord("root", "chat", null),
      makeRecord("child-chat", "chat", "root"),
      makeRecord("grandchild-terminal", "chat", "child-chat"),
    ]);

    expect(agentSubtreeDeleteIds(tree, "root")).toEqual([
      "grandchild-terminal",
      "child-chat",
      "root",
    ]);
    expect(
      describeTreeDeleteDisclosure({
        tree,
        kind: "agent",
        nodeIds: ["root"],
        nestedAgentsKnown: true,
        includeNestedAgents: true,
      }).description,
    ).toBe(
      "This will delete 1 agent and 2 nested agents. This action cannot be undone.",
    );
  });

  it("returns the selected row alone when it has no descendants", () => {
    const tree = treeFromRecords([makeRecord("leaf", "chat", null)]);
    expect(agentSubtreeDeleteIds(tree, "leaf")).toEqual(["leaf"]);
  });
});

describe("selectNestedAgentsKnown", () => {
  it("is true only when the chat record list is authoritative", () => {
    expect(
      selectNestedAgentsKnown({
        chatRecordListAuthoritative: true,
      }),
    ).toBe(true);
    expect(
      selectNestedAgentsKnown({
        chatRecordListAuthoritative: false,
      }),
    ).toBe(false);
  });
});
