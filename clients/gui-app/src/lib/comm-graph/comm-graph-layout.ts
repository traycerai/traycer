/**
 * Layered auto-layout for the agents-only communication graph, via dagre.
 *
 * Replaces a hand-rolled "one row per lineage depth, columns in order" pass that
 * placed nodes without ever considering who talks to whom: conversing agents
 * landed at opposite ends of a row and read as unrelated, while the drawn edges
 * had to cross the whole canvas to reach them.
 *
 * TWO EDGE SETS GO IN, ONLY ONE COMES OUT ON SCREEN:
 *
 * - LINEAGE (`parentId` → child) is a layout constraint, never a drawn edge. It
 *   is what gives the graph its depth ranking - creators above what they
 *   created. It stays undrawn because it is mutable via reparent and already
 *   visualized by the sidebar tree, so drawing it would duplicate the tree and
 *   imply a message that never happened.
 * - PAIR edges (the undirected A2A folds) are fed in so dagre pulls agents that
 *   actually talk to each other close together. These ARE the drawn edges.
 *
 * dagre resolves any cycle between the two sets itself (it reverses edges
 * internally for ranking), so a child messaging its own parent is fine.
 *
 * Positions are recomputed when a node or a pair is new, or a node has changed
 * its parent. One that leaves keeps its place free, so the rest stay where they
 * are. Positions are never persisted. Only the viewport is remembered (see
 * `CommGraphTileViewState`).
 *
 * Coordinates are React Flow FLOW-space units, not CSS layout - the canvas
 * surface itself stays fluid.
 */
import dagre, {
  type EdgeLabel,
  type GraphLabel,
  type NodeLabel,
} from "@dagrejs/dagre";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphAgentNodeId,
  commGraphEventNodes,
  commGraphPairId,
  type CommGraphAgentNode,
  type CommGraphForeignEndOf,
  type CommGraphPeerTaskStub,
} from "@/lib/comm-graph/comm-graph-model";

export const COMM_GRAPH_NODE_WIDTH = 208;
export const COMM_GRAPH_NODE_HEIGHT = 60;
/** Gap between siblings in a rank, and between ranks. */
const NODE_SEPARATION = 56;
const RANK_SEPARATION = 96;

export interface CommGraphNodePosition {
  readonly x: number;
  readonly y: number;
}

/** The drawn pair edges, as layout input. Only the endpoints matter here. */
export interface CommGraphLayoutEdge {
  readonly agentAId: string;
  readonly agentBId: string;
}

/**
 * What the layout reads off a node. Narrower than `CommGraphAgentNode` so a
 * peer-task stand-in (see `commGraphPeerTaskStubs`) is laid out beside the
 * agents without pretending to be one.
 */
export type CommGraphLayoutNode = Pick<
  CommGraphAgentNode,
  "id" | "parentId" | "createdAt"
>;

/** Everything the layout is a function of, by the graph's node ids. */
export interface CommGraphTopology {
  readonly nodes: ReadonlyArray<CommGraphLayoutNode>;
  /** One entry per pair that has talked, by `commGraphPairId`. */
  readonly pairs: ReadonlyMap<string, CommGraphLayoutEdge>;
}

export function commGraphTopology(
  agents: ReadonlyArray<CommGraphLayoutNode>,
  standIns: ReadonlyArray<CommGraphPeerTaskStub>,
  events: ReadonlyArray<CommGraphEvent>,
  foreignEndOf: CommGraphForeignEndOf,
): CommGraphTopology {
  const nodes = [
    ...agents.map(({ createdAt, id, parentId }): CommGraphLayoutNode => ({
      id: commGraphAgentNodeId(id),
      parentId: parentId === null ? null : commGraphAgentNodeId(parentId),
      createdAt,
    })),
    ...standIns.map(({ nodeId }): CommGraphLayoutNode => ({
      id: nodeId,
      parentId: null,
      // After every agent. Its first message is no date to order it by: which
      // one that is changes as rows come and go.
      createdAt: Number.POSITIVE_INFINITY,
    })),
  ];
  const known = new Set(nodes.map((node) => node.id));
  const pairs = new Map<string, CommGraphLayoutEdge>();
  for (const event of events) {
    const { receiverAgentId, senderAgentId } = commGraphEventNodes(
      event,
      foreignEndOf,
    );
    if (senderAgentId === null || receiverAgentId === null) continue;
    if (!known.has(senderAgentId) || !known.has(receiverAgentId)) continue;
    const id = commGraphPairId(senderAgentId, receiverAgentId);
    if (pairs.has(id)) continue;
    // The endpoints in the id's own order: dagre ranks by direction, and which
    // side spoke first must not decide a position.
    const inOrder = senderAgentId < receiverAgentId;
    pairs.set(id, {
      agentAId: inOrder ? senderAgentId : receiverAgentId,
      agentBId: inOrder ? receiverAgentId : senderAgentId,
    });
  }
  return { nodes, pairs };
}

/**
 * Whether the layout of `held` has a place for all of `next`: every node with
 * the parent and the date it was placed by, and every pair.
 */
export function commGraphLayoutCovers(
  held: CommGraphTopology,
  next: CommGraphTopology,
): boolean {
  const heldById = new Map(held.nodes.map((node) => [node.id, node]));
  return (
    next.nodes.every((node) => {
      const previous = heldById.get(node.id);
      return (
        previous !== undefined &&
        previous.parentId === node.parentId &&
        previous.createdAt === node.createdAt
      );
    }) && Array.from(next.pairs.keys()).every((id) => held.pairs.has(id))
  );
}

/**
 * Insertion order decides dagre's tie-breaks, so it is pinned to
 * `(createdAt, id)` rather than left to the projection's iteration order - two
 * renders of the same graph must not shuffle.
 */
function orderedForLayout(
  nodes: ReadonlyArray<CommGraphLayoutNode>,
): ReadonlyArray<CommGraphLayoutNode> {
  return [...nodes].sort((left, right) => {
    if (left.createdAt !== right.createdAt) {
      return left.createdAt - right.createdAt;
    }
    return left.id < right.id ? -1 : 1;
  });
}

export function layoutCommGraphNodes(
  nodes: ReadonlyArray<CommGraphLayoutNode>,
  edges: ReadonlyArray<CommGraphLayoutEdge>,
): ReadonlyMap<string, CommGraphNodePosition> {
  const positions = new Map<string, CommGraphNodePosition>();
  if (nodes.length === 0) return positions;

  const graph = new dagre.graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>({
    directed: true,
  });
  graph.setGraph({
    rankdir: "TB",
    nodesep: NODE_SEPARATION,
    ranksep: RANK_SEPARATION,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  const ordered = orderedForLayout(nodes);
  const known = new Set(ordered.map((node) => node.id));
  for (const node of ordered) {
    graph.setNode(node.id, {
      width: COMM_GRAPH_NODE_WIDTH,
      height: COMM_GRAPH_NODE_HEIGHT,
    });
  }

  // Lineage first and weighted heavier: depth is the graph's backbone, and a
  // busy conversation should bend the layout rather than flatten the tree.
  for (const node of ordered) {
    if (node.parentId === null) continue;
    if (!known.has(node.parentId)) continue;
    graph.setEdge(node.parentId, node.id, { weight: 2 });
  }
  // Sorted by the CANONICAL PAIR ID, a topology-only key. The aggregation hands
  // these over in Map insertion order, which is "whichever pair spoke first" -
  // so a late row on an existing pair can reorder an otherwise IDENTICAL
  // topology and swap two nodes' positions under the user. Insertion order is a
  // dagre tie-break, so the same graph must always be inserted the same way.
  const orderedEdges = [...edges].sort((left, right) => {
    const leftKey = commGraphPairId(left.agentAId, left.agentBId);
    const rightKey = commGraphPairId(right.agentAId, right.agentBId);
    if (leftKey === rightKey) return 0;
    return leftKey < rightKey ? -1 : 1;
  });
  for (const edge of orderedEdges) {
    if (!known.has(edge.agentAId) || !known.has(edge.agentBId)) continue;
    if (edge.agentAId === edge.agentBId) continue;
    // `setEdge` is idempotent per (v, w) on a non-multigraph, so a pair that
    // also has a lineage edge simply keeps the heavier lineage weight.
    if (graph.hasEdge(edge.agentAId, edge.agentBId)) continue;
    if (graph.hasEdge(edge.agentBId, edge.agentAId)) continue;
    graph.setEdge(edge.agentAId, edge.agentBId, { weight: 1 });
  }

  dagre.layout(graph);

  for (const node of ordered) {
    const { x, y } = graph.node(node.id);
    if (x === undefined || y === undefined) {
      throw new Error("Dagre did not position a communication graph node");
    }
    // dagre reports CENTRES; React Flow positions from the top-left corner.
    positions.set(node.id, {
      x: x - COMM_GRAPH_NODE_WIDTH / 2,
      y: y - COMM_GRAPH_NODE_HEIGHT / 2,
    });
  }
  return positions;
}
