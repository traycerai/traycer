import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { TreeSlice } from "@/stores/epics/open-epic/types";

/** Artifacts never nest under agents, so only chats count. */
function isAgentNode(tree: TreeSlice, nodeId: string): boolean {
  if (!Object.hasOwn(tree.nodeById, nodeId)) return false;
  const { type } = tree.nodeById[nodeId];
  return type === "chat";
}

/**
 * How many agents a whole SELECTION promotes to the top level: the agents
 * whose parent is being deleted and which are not being deleted themselves.
 *
 * That exclusion is the reason this is not a per-row sum of direct agent
 * children. A child selected alongside its parent is deleted, not promoted, so
 * counting it would overstate what survives; and a grandchild whose parent is
 * selected IS promoted, which the same rule gives for free, since its parent is
 * the one going away. `nodeIds` is read as a set, so a repeated id cannot count
 * a child twice.
 *
 * One selected row is the same rule with a one-element set, which is why a
 * row's own menu asks this too rather than keeping a single-node twin.
 */
function countPromotedAgentChildren(
  tree: TreeSlice,
  nodeIds: readonly string[],
): number {
  const deleted = new Set(nodeIds);
  let count = 0;
  for (const nodeId of deleted) {
    if (!Object.hasOwn(tree.childrenByParent, nodeId)) continue;
    for (const childId of tree.childrenByParent[nodeId]) {
      if (deleted.has(childId)) continue;
      if (isAgentNode(tree, childId)) count += 1;
    }
  }
  return count;
}

/** Full agent subtree in deletion order, with every child before its parent. */
export function agentSubtreeDeleteIds(
  tree: TreeSlice,
  nodeId: string,
): readonly string[] {
  const visited = new Set<string>();
  const preorder: string[] = [];
  const pending = [nodeId];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || visited.has(id) || !isAgentNode(tree, id)) continue;
    visited.add(id);
    preorder.push(id);
    if (Object.hasOwn(tree.childrenByParent, id)) {
      pending.push(...tree.childrenByParent[id]);
    }
  }
  return preorder.reverse();
}

/** Both halves of what a delete dialog says about nested rows. */
export interface TreeDeleteDisclosure {
  /** The dialog's description paragraph. */
  readonly description: string;
  /**
   * The dialog's cascade paragraph - what is destroyed BEYOND the rows picked
   * - or null when no count is owed.
   */
  readonly cascadeSummary: string | null;
  /** Whether that paragraph addresses one row or a selection. */
  readonly cascadeNestedUnder: "it" | "them";
}

export interface TreeDeleteDisclosureInput {
  readonly tree: TreeSlice;
  /**
   * `thread` and `worker` name a row deleted with the workers under it;
   * `agent` is every other row.
   */
  readonly kind: "agent" | "thread" | "worker";
  readonly includeNestedAgents: boolean;
  readonly nodeIds: readonly string[];
  readonly nestedAgentsKnown: boolean;
}

/**
 * Whether the chat record list the agent tree is built from has answered, the
 * one reading of {@link TreeDeleteDisclosureInput}'s `nestedAgentsKnown`.
 */
export function selectNestedAgentsKnown(
  state: Pick<OpenEpicState, "chatRecordListAuthoritative">,
): boolean {
  return state.chatRecordListAuthoritative;
}

/** A delete's effects on agents and threads, including rows hidden by a filter. */
export function describeTreeDeleteDisclosure(
  input: TreeDeleteDisclosureInput,
): TreeDeleteDisclosure {
  const selectedCount = new Set(input.nodeIds).size;
  const nestedUnder = selectedCount === 1 ? "it" : "them";
  if (input.includeNestedAgents && input.nestedAgentsKnown) {
    const nodeIds = new Set(input.nodeIds);
    const allIds = new Set(
      [...nodeIds].flatMap((id) => agentSubtreeDeleteIds(input.tree, id)),
    );
    const nestedIds = [...allIds].filter((id) => !nodeIds.has(id));
    const nestedCount = nestedIds.length;
    return {
      description:
        input.kind === "thread" || input.kind === "worker"
          ? describeDeletionWithWorkers(input.kind, input.tree, nestedIds)
          : `This will delete ${nodeIds.size} ${nodeIds.size === 1 ? "agent" : "agents"} and ${nestedCount} nested ${nestedCount === 1 ? "agent" : "agents"}. ${DELETE_UNDONE}`,
      cascadeSummary: null,
      cascadeNestedUnder: nestedUnder,
    };
  }
  const nested = describeNestedRows(input, selectedCount, nestedUnder);
  return {
    description: nested === null ? DELETE_UNDONE : `${DELETE_UNDONE} ${nested}`,
    cascadeSummary: null,
    cascadeNestedUnder: nestedUnder,
  };
}

const DELETE_UNDONE = "This action cannot be undone.";

function describeDeletionWithWorkers(
  root: "thread" | "worker",
  tree: TreeSlice,
  workerIds: readonly string[],
): string {
  if (workerIds.length === 1) {
    const name = tree.nodeById[workerIds[0]].title.trim();
    if (name)
      return root === "thread"
        ? `This will delete the thread and the worker "${name}". ${DELETE_UNDONE}`
        : `This will delete the worker and the worker it started, "${name}". ${DELETE_UNDONE}`;
    return root === "thread"
      ? `This will delete 1 thread and 1 worker. ${DELETE_UNDONE}`
      : `This will delete 1 worker and the 1 worker it started. ${DELETE_UNDONE}`;
  }
  return root === "thread"
    ? `This will delete 1 thread and ${workerIds.length} workers. ${DELETE_UNDONE}`
    : `This will delete 1 worker and the ${workerIds.length} workers it started. ${DELETE_UNDONE}`;
}

function describeNestedRows(
  input: TreeDeleteDisclosureInput,
  selectedCount: number,
  nestedUnder: "it" | "them",
): string | null {
  if (selectedCount === 0) return null;
  if (!input.nestedAgentsKnown)
    return `Any agents nested under ${nestedUnder} will be kept and moved to the top level.`;
  const promoted = countPromotedAgentChildren(input.tree, input.nodeIds);
  if (promoted === 0) return null;
  const agents = promoted === 1 ? "agent" : "agents";
  return `${promoted} ${agents} nested under ${nestedUnder} will be kept and moved to the top level.`;
}
