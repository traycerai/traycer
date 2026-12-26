/**
 * Display-layer projection of the raw comm-graph event array.
 *
 * Everything here is DERIVED and disposable: the merged event array stays raw
 * and uncollapsed (it is also what the timeline consumes, unaggregated), and
 * these helpers fold it into what a canvas can actually draw. Aggregation lives
 * on this side of the line deliberately - the canvas would be unreadable with
 * one edge per message, but the record must not be rewritten to achieve that.
 *
 * Every function takes the event array as an argument, so a future time cursor
 * only has to pass a prefix (`events.filter(e => e.timestamp <= t)`) to get the
 * graph as of `t`; nothing here reads "now".
 */
import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import type {
  CommGraphEvent,
  CommGraphEventEnds,
} from "@/lib/comm-graph/comm-graph-events";

export type CommGraphAgentKind = "chat";

export interface CommGraphAgentNode {
  readonly id: string;
  readonly kind: CommGraphAgentKind;
  readonly name: string;
  /**
   * Host the agent lives on; decides which subscription covers its edges.
   *
   * `null` for a LEGACY chat record written before chats carried `hostId`.
   * That stays unresolved on purpose: the only "live" answer available is the
   * app's currently-active host, which is reactive global state - reading it
   * here would move the node (and tear down / re-open that host's
   * subscription, discarding its events and cursor) every time the user
   * switches hosts elsewhere in the app. An unattributed node rendered as
   * "host unknown" is honest; a node that flaps with a global selection is
   * not.
   */
  readonly hostId: string | null;
  /**
   * Creator, when known. A LAYOUT CONSTRAINT ONLY - lineage is never drawn as
   * an edge: it is mutable via reparent and already visualized by the sidebar,
   * so drawing it would duplicate the tree and imply a message that never
   * happened.
   */
  readonly parentId: string | null;
  /**
   * The harness running this agent - the chat's persisted run setting. `null`
   * when the record carries none, which means it has never been given run
   * settings.
   *
   * The office draws it. The node graph's icon does NOT read this - it
   * resolves through `EpicNodeTabIcon` by node id.
   */
  readonly harnessId: GuiHarnessId | null;
  /** The model slug the record carries, when it has one. Shown on hover only. */
  readonly model: string | null;
  /** Archived agents are ALWAYS shown, styled muted - the graph is historical. */
  readonly archived: boolean;
  /**
   * WHEN the record was archived, or `null` while live.
   *
   * Carried alongside the boolean rather than replacing it: the graph asks
   * "is this archived?" and the office asks "was it archived AS OF the
   * cursor?", and a timeline that can be scrubbed back before the archival
   * cannot answer the second from the first.
   */
  readonly archivedAt: number | null;
  readonly createdAt: number;
}

/**
 * One edge per UNORDERED pair {A, B}.
 *
 * Two directed edges between the same agents draw as two curves that cross and
 * fight each other; at three or four conversing agents the canvas becomes
 * unreadable spaghetti and the shape of the conversation - who is talking to
 * whom at all - is lost. Direction is not lost with it: it moves to the
 * click-through, which lists both directions interleaved and labels every row.
 */
export interface CommGraphAggregatedEdge {
  /** Order-independent pair id - see `commGraphPairId`. */
  readonly id: string;
  /**
   * The endpoints in the pair id's canonical (sorted) order: agents' ids, or
   * the graph's node ids (`commGraphAgentNodeId`) on the graph's own edges.
   */
  readonly agentAId: string;
  readonly agentBId: string;
  /**
   * True when EITHER direction has an unanswered `expectReply` send. Derived
   * purely from the log - the live broker is never consulted.
   */
  readonly hasOpenThread: boolean;
  /**
   * The contributing rows across BOTH directions, in the merged array's order,
   * for the click-through. Interleaved chronologically by construction: the
   * input array is already sorted, so one pass preserves it.
   */
  readonly events: ReadonlyArray<CommGraphEvent>;
}

/** A pair and its rows, without what only its drawn edge says. */
export type CommGraphPairRows = Omit<CommGraphAggregatedEdge, "hasOpenThread">;

/**
 * Two ids as one key. The first one's length says where it ends, so no two
 * pairs share a key whatever characters their ids hold.
 */
function tupleKey(first: string, second: string): string {
  return `${first.length}:${first}:${second}`;
}

/**
 * The canvas edge id: order-independent, so a row in either direction lands on
 * the same edge. Sorted rather than "first seen wins" so the id is a pure
 * function of the pair and cannot depend on which message happened to arrive
 * first.
 */
export function commGraphPairId(
  agentOneId: string,
  agentTwoId: string,
): string {
  return agentOneId < agentTwoId
    ? tupleKey(agentOneId, agentTwoId)
    : tupleKey(agentTwoId, agentOneId);
}

/**
 * The far end of a cross-task message, drawn as a stand-in node.
 *
 * A cross-task message is recorded in BOTH tasks' logs, each row naming the
 * other task in `peerEpicId`. Seen from this task, one endpoint is an agent
 * that lives in the other task and so has no node here; without a stand-in the
 * exchange would be skipped by `aggregateCommGraphEdges` exactly like an edge
 * to an unknown id.
 */
export interface CommGraphPeerTaskStub {
  /**
   * Task and agent together: two tasks can each hold an agent with the same
   * id, so the agent id alone would draw both as one.
   */
  readonly nodeId: string;
  /** The task that agent lives in. */
  readonly peerEpicId: string;
}

/** What tells this task's agents apart; a map keyed by their ids serves too. */
type CommGraphAgentIds = Pick<ReadonlySet<string>, "has">;

/**
 * The graph node of one of this task's agents. Its prefix and a stand-in's
 * differ, so no agent's id, which can be any string, names a stand-in.
 */
export function commGraphAgentNodeId(agentId: string): string {
  return `agent:${agentId}`;
}

/**
 * Which end of a cross-task row lives in the other task, and its stand-in.
 *
 * A cross-task row has exactly one foreign end BY CONSTRUCTION - it sits in
 * one task's feed, and `peerEpicId` names where the other end lives - so that
 * is the shape this reads, rather than "every endpoint the agent list does not
 * contain". The distinction is the whole correctness of the function: absence
 * from `agentIds` is not evidence of foreignness. A local agent that has since
 * been deleted is missing from it, and so is one the record feed has not caught
 * up on while the event feed already carries its messages. Treating every
 * missing id as foreign drew a LOCAL agent as living in the other task,
 * labelled with that task's title and wired to a button that opens it.
 *
 * So: exactly one end missing means that end is the foreign one; both ends
 * missing means this row cannot say which is which, and it gets no stand-in at
 * all (the exchange is skipped as an edge to nowhere - the honest outcome for a
 * row we cannot place). Both ends present is a row that draws locally.
 */
function foreignEnd(
  event: CommGraphEvent,
  agentIds: CommGraphAgentIds,
): {
  readonly side: keyof CommGraphEventEnds;
  readonly agentId: string;
  readonly stub: CommGraphPeerTaskStub;
} | null {
  const { peerEpicId, receiverAgentId, senderAgentId } = event;
  if (peerEpicId === null) return null;
  // A row missing an endpoint entirely cannot establish which side is foreign
  // either. No cross-task row has one: `peerEpicId` is only ever set on an
  // a2a_message.
  if (senderAgentId === null || receiverAgentId === null) return null;
  const senderIsLocal = agentIds.has(senderAgentId);
  if (senderIsLocal === agentIds.has(receiverAgentId)) return null;
  const foreignAgentId = senderIsLocal ? receiverAgentId : senderAgentId;
  return {
    side: senderIsLocal ? "receiverAgentId" : "senderAgentId",
    agentId: foreignAgentId,
    stub: {
      nodeId: `peer:${tupleKey(peerEpicId, foreignAgentId)}`,
      peerEpicId,
    },
  };
}

/**
 * The graph nodes a row runs between: its own agents', or for a cross-task row
 * its local agent's and the other one's stand-in. `agentIds` holds this task's
 * agents.
 */
export function commGraphEventNodes(
  event: CommGraphEvent,
  agentIds: CommGraphAgentIds,
): CommGraphEventEnds {
  const { receiverAgentId, senderAgentId } = event;
  const nodes = {
    senderAgentId:
      senderAgentId === null ? null : commGraphAgentNodeId(senderAgentId),
    receiverAgentId:
      receiverAgentId === null ? null : commGraphAgentNodeId(receiverAgentId),
  };
  const foreign = foreignEnd(event, agentIds);
  return foreign === null
    ? nodes
    : { ...nodes, [foreign.side]: foreign.stub.nodeId };
}

/** The end of a row that lives in another task, or `null` without one. */
export function commGraphEventForeignAgent(
  event: CommGraphEvent,
  agentIds: CommGraphAgentIds,
): { readonly agentId: string; readonly peerEpicId: string } | null {
  const foreign = foreignEnd(event, agentIds);
  if (foreign === null) return null;
  return { agentId: foreign.agentId, peerEpicId: foreign.stub.peerEpicId };
}

/**
 * Thread key: `responseId` scoped to its HOST.
 *
 * Response ids are host-local, so two hosts can hand out the same one for
 * unrelated threads. Scoping the key here is also what makes the row-id
 * ordering below sound: ids are monotonic PER HOST and meaningless across
 * hosts, so they may only ever be compared inside one of these buckets.
 */
function threadKey(hostId: string, responseId: string): string {
  return `${hostId} ${responseId}`;
}

/**
 * Thread key to the latest reply seen on it.
 *
 * Host-local rows use their monotonic row id as causal order. Cloud rows use
 * their canonical `(ingestVersion, eventId)` cursor instead: a restored host
 * can reuse an origin row id, while cloud ingestion remains append-only. The
 * wall clock is never causal order: a request, its reply and a re-opening
 * request routinely land in the same millisecond, and clocks can step backward.
 *
 * The merged array's DISPLAY sort is a separate concern and stays
 * `(timestamp, hostId, id)`: it orders unrelated events across hosts, where ids
 * genuinely are not comparable.
 *
 * A `responseId` is reused across a directed pair, so a thread can be answered,
 * reopened, and answered again; tracking the LATEST reply rather than mere
 * existence is what keeps a re-opened thread showing as open.
 */
function compareThreadCausalOrder(
  left: CommGraphEvent,
  right: CommGraphEvent,
): number {
  if (
    left.ingestVersion !== undefined &&
    left.eventId !== undefined &&
    right.ingestVersion !== undefined &&
    right.eventId !== undefined
  ) {
    if (left.ingestVersion !== right.ingestVersion) {
      return left.ingestVersion - right.ingestVersion;
    }
    return left.eventId.localeCompare(right.eventId);
  }
  return left.id - right.id;
}

function latestReplyByThread(
  events: ReadonlyArray<CommGraphEvent>,
): ReadonlyMap<string, CommGraphEvent> {
  const latest = new Map<string, CommGraphEvent>();
  for (const event of events) {
    if (event.inReplyTo === null) continue;
    const key = threadKey(event.hostId, event.inReplyTo);
    const current = latest.get(key);
    if (current === undefined || compareThreadCausalOrder(current, event) < 0) {
      latest.set(key, event);
    }
  }
  return latest;
}

function isOpenRequest(
  event: CommGraphEvent,
  latestReply: ReadonlyMap<string, CommGraphEvent>,
): boolean {
  if (event.kind !== "a2a_message") return false;
  if (event.expectReply !== true) return false;
  if (event.responseId === null) return false;
  const reply = latestReply.get(threadKey(event.hostId, event.responseId));
  if (reply === undefined) return true;
  return compareThreadCausalOrder(reply, event) < 0;
}

/**
 * The `expectReply` sends that still have no reply on their thread.
 *
 * Exactly the openness rule `hasOpenThread` reports below, exposed as ROWS
 * rather than as a flag on a pair. A consumer that needs the WAITING SENDER
 * cannot recover direction from an undirected edge, and a second hand-rolled
 * pass over thread causality would drift from this one the first time the
 * ordering rules move - so there is one implementation and two views of it.
 */
export function openCommGraphRequests(
  events: ReadonlyArray<CommGraphEvent>,
): ReadonlyArray<CommGraphEvent> {
  const latestReply = latestReplyByThread(events);
  return events.filter((event) => isOpenRequest(event, latestReply));
}

interface MutablePairEntry {
  readonly agentAId: string;
  readonly agentBId: string;
  hasOpenThread: boolean;
  readonly events: CommGraphEvent[];
}

/** One edge per pair of this task's agents that has talked. */
export function aggregateCommGraphEdges(
  events: ReadonlyArray<CommGraphEvent>,
  agentIds: ReadonlySet<string>,
): ReadonlyArray<CommGraphAggregatedEdge> {
  return aggregateEdges(events, agentIds, (event) => event);
}

/**
 * One edge per pair of the graph's nodes that has talked, stand-ins included.
 * `nodeIds` holds the nodes that are drawn.
 */
export function aggregateCommGraphNodeEdges(
  events: ReadonlyArray<CommGraphEvent>,
  epicAgentIds: ReadonlySet<string>,
  nodeIds: ReadonlySet<string>,
): ReadonlyArray<CommGraphAggregatedEdge> {
  return aggregateEdges(events, nodeIds, nodeEndsOf(epicAgentIds));
}

/** Reads the graph nodes a row runs between, `null` for an unknown agent. */
function nodeEndsOf(
  epicAgentIds: ReadonlySet<string>,
): (event: CommGraphEvent) => CommGraphEventEnds {
  // Made once per agent, not per row: a play step folds every row again.
  const nodeIdByAgentId = new Map<string | null, string>();
  for (const agentId of epicAgentIds) {
    nodeIdByAgentId.set(agentId, commGraphAgentNodeId(agentId));
  }
  return (event) =>
    event.peerEpicId === null
      ? {
          senderAgentId: nodeIdByAgentId.get(event.senderAgentId) ?? null,
          receiverAgentId: nodeIdByAgentId.get(event.receiverAgentId) ?? null,
        }
      : commGraphEventNodes(event, epicAgentIds);
}

/**
 * The pair of this task's agents that `pairId` names, with every row of
 * `events` between them, or `null` when there is none.
 */
export function commGraphPairRows(
  events: ReadonlyArray<CommGraphEvent>,
  epicAgentIds: ReadonlySet<string>,
  pairId: string,
): CommGraphPairRows | null {
  const known = (id: string | null) =>
    id !== null && epicAgentIds.has(id) ? id : null;
  return pairRows(events, pairId, (event) => ({
    senderAgentId: known(event.senderAgentId),
    receiverAgentId: known(event.receiverAgentId),
  }));
}

/** `commGraphPairRows` for a pair of the graph's nodes, stand-ins included. */
export function commGraphNodePairRows(
  events: ReadonlyArray<CommGraphEvent>,
  epicAgentIds: ReadonlySet<string>,
  pairId: string,
): CommGraphPairRows | null {
  return pairRows(events, pairId, nodeEndsOf(epicAgentIds));
}

function pairRows(
  events: ReadonlyArray<CommGraphEvent>,
  pairId: string,
  endsOf: (event: CommGraphEvent) => CommGraphEventEnds,
): CommGraphPairRows | null {
  let ends: Pick<CommGraphPairRows, "agentAId" | "agentBId"> | null = null;
  const rows: CommGraphEvent[] = [];
  for (const event of events) {
    const { receiverAgentId: receiver, senderAgentId: sender } = endsOf(event);
    if (sender === null || receiver === null) continue;
    if (commGraphPairId(sender, receiver) !== pairId) continue;
    ends ??=
      sender < receiver
        ? { agentAId: sender, agentBId: receiver }
        : { agentAId: receiver, agentBId: sender };
    rows.push(event);
  }
  if (ends === null) return null;
  return { id: pairId, ...ends, events: rows };
}

/**
 * Fold A2A rows into one edge per UNORDERED pair.
 *
 * Rows whose endpoints are not both in `ids` are skipped: the canvas draws
 * agents from the epic's projection, so an edge to an id with no node has
 * nothing to attach to. That is a rendering limit, not a filter on the record -
 * the event array itself keeps every row.
 */
function aggregateEdges(
  events: ReadonlyArray<CommGraphEvent>,
  ids: ReadonlySet<string>,
  endsOf: (event: CommGraphEvent) => CommGraphEventEnds,
): ReadonlyArray<CommGraphAggregatedEdge> {
  const latestReply = latestReplyByThread(events);
  const byPair = new Map<string, MutablePairEntry>();
  for (const event of events) {
    const { receiverAgentId: receiver, senderAgentId: sender } = endsOf(event);
    if (sender === null || receiver === null) continue;
    if (!ids.has(sender) || !ids.has(receiver)) continue;
    const id = commGraphPairId(sender, receiver);
    const existing = byPair.get(id);
    const entry: MutablePairEntry = existing ?? {
      // Canonical order, matching the id, so the endpoints a consumer reads
      // do not depend on which direction spoke first.
      agentAId: sender < receiver ? sender : receiver,
      agentBId: sender < receiver ? receiver : sender,
      hasOpenThread: false,
      events: [],
    };
    if (existing === undefined) byPair.set(id, entry);
    // The canvas dashes the pair when EITHER direction is waiting - the edge
    // says "this conversation has an unanswered ask", and which way it points is
    // the detail view's job (it labels every row).
    if (isOpenRequest(event, latestReply)) entry.hasOpenThread = true;
    entry.events.push(event);
  }
  return Array.from(byPair.entries(), ([id, entry]) => ({
    id,
    agentAId: entry.agentAId,
    agentBId: entry.agentBId,
    hasOpenThread: entry.hasOpenThread,
    events: entry.events,
  }));
}

/**
 * The stand-in of every foreign endpoint in `events`, in the order of their
 * ids: which message came first changes as rows come and go, and must not
 * reorder the same stand-ins.
 */
export function commGraphPeerTaskStubs(
  events: ReadonlyArray<CommGraphEvent>,
  epicAgentIds: ReadonlySet<string>,
): ReadonlyArray<CommGraphPeerTaskStub> {
  const byNodeId = new Map<string, CommGraphPeerTaskStub>();
  for (const event of events) {
    const foreign = foreignEnd(event, epicAgentIds);
    if (foreign === null) continue;
    byNodeId.set(foreign.stub.nodeId, foreign.stub);
  }
  return Array.from(byNodeId.values()).sort((left, right) =>
    left.nodeId < right.nodeId ? -1 : 1,
  );
}

/** Label for a peer task whose title this client does not know. */
export function commGraphPeerTaskFallbackLabel(peerEpicId: string): string {
  return `Task ${peerEpicId.slice(0, 8)}`;
}
