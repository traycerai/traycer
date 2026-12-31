import { CrossFamilyParentError } from "@/lib/errors/cross-family-parent-error";
import { MissingNodeError } from "@/lib/errors/missing-node-error";
import { ReparentCycleError } from "@/lib/errors/reparent-cycle-error";
import type { NodeFamily, ReparentRejectionReason } from "@/lib/reparent-rules";
import type {
  EpicTreeNodeType,
  TreeSlice,
} from "@/stores/epics/open-epic/types";

/**
 * The reparent rules, evaluated against the PROJECTED tree. That `TreeSlice` is
 * the union the sidebar actually renders, pending creations included, so it can
 * say whether a drop is legal for every node the user can grab. The DnD
 * preview, the DnD commit and the store's write path all ask here.
 *
 *   - `missing-node`  - the node, or the named parent, is not in the tree
 *   - `cross-panel`   - artifact <-> agent in either direction
 *   - `cycle`         - the parent is the node or one of its descendants
 *   - `same-parent`   - the node already has that parent (a silent no-op)
 */
export interface ProjectedReparentNode {
  readonly id: string;
  readonly family: NodeFamily;
  readonly type: EpicTreeNodeType;
  readonly parentId: string | null;
}

export type ProjectedReparentEvaluation =
  | {
      readonly ok: true;
      readonly node: ProjectedReparentNode;
      readonly parent: ProjectedReparentNode | null;
    }
  | {
      readonly ok: false;
      readonly reason: ReparentRejectionReason;
    };

export function nodeFamilyOf(type: EpicTreeNodeType): NodeFamily {
  return type === "chat" ? "agent" : "artifact";
}

export function resolveProjectedReparentNode(
  tree: TreeSlice,
  nodeId: string,
): ProjectedReparentNode | null {
  if (!Object.hasOwn(tree.nodeById, nodeId)) return null;
  const node = tree.nodeById[nodeId];
  return {
    id: node.id,
    family: nodeFamilyOf(node.type),
    type: node.type,
    parentId: node.parentId,
  };
}

export function evaluateProjectedReparent(
  tree: TreeSlice,
  nodeId: string,
  newParentId: string | null,
): ProjectedReparentEvaluation {
  const node = resolveProjectedReparentNode(tree, nodeId);
  if (node === null) return { ok: false, reason: "missing-node" };

  // Validate the proposed parent BEFORE the same-parent short-circuit:
  // re-dropping onto a corrupt parent must surface the real reason, not hide
  // behind a silent no-op.
  let parent: ProjectedReparentNode | null = null;
  if (newParentId !== null) {
    if (newParentId === nodeId) return { ok: false, reason: "cycle" };
    parent = resolveProjectedReparentNode(tree, newParentId);
    if (parent === null) return { ok: false, reason: "missing-node" };
    if (parent.family !== node.family) {
      return { ok: false, reason: "cross-panel" };
    }
    if (isProjectedDescendantOf(tree, parent.id, nodeId)) {
      return { ok: false, reason: "cycle" };
    }
  }

  if (node.parentId === newParentId) {
    return { ok: false, reason: "same-parent" };
  }
  return { ok: true, node, parent };
}

export function canReparentProjected(
  tree: TreeSlice,
  nodeId: string,
  newParentId: string | null,
): ProjectedReparentEvaluation {
  return evaluateProjectedReparent(tree, nodeId, newParentId);
}

/**
 * Describes a rejection from the SAME tree that judged it. `same-parent` is
 * never routed here; it is a silent no-op at every call site.
 */
export function projectedReparentRejectionError(
  tree: TreeSlice,
  reason: ReparentRejectionReason,
  nodeId: string,
  newParentId: string | null,
): Error {
  if (reason === "missing-node") {
    const missingRole =
      resolveProjectedReparentNode(tree, nodeId) === null ? "node" : "parent";
    return new MissingNodeError(
      missingRole === "node" ? nodeId : (newParentId ?? ""),
      missingRole,
    );
  }
  if (reason === "cycle") {
    return new ReparentCycleError(nodeId, newParentId ?? nodeId);
  }
  if (reason === "cross-panel") {
    return new CrossFamilyParentError(nodeId, newParentId ?? "");
  }
  return new Error(`Cannot reparent ${nodeId}: node already has that parent.`);
}

/**
 * Whether `candidateId` is `ancestorId` or sits below it, walking the
 * PROJECTED parent pointers. The projector already promotes unknown and
 * cross-family parents to root, so a walk here terminates at `null` or at a
 * revisit - the visited set is belt-and-braces against a pointer cycle that
 * arrived from a peer's doc before the projector had a say.
 */
function isProjectedDescendantOf(
  tree: TreeSlice,
  candidateId: string,
  ancestorId: string,
): boolean {
  let currentId: string | null = candidateId;
  const visited = new Set<string>();
  while (currentId !== null) {
    if (currentId === ancestorId) return true;
    if (visited.has(currentId)) return false;
    visited.add(currentId);
    currentId = Object.hasOwn(tree.nodeById, currentId)
      ? tree.nodeById[currentId].parentId
      : null;
  }
  return false;
}
