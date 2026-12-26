/**
 * What each character on the floor is DOING, folded from the same three
 * sources the graph mode already reads: the event prefix as of the time
 * cursor, the live activity tiers, and whatever the app considers to need a
 * person.
 *
 * Pure, and derived from a PREFIX - so scrubbing the cursor backwards recovers
 * exactly the statuses that were true at that moment, with no "now" leaking in.
 */
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphLocalEnds,
  openCommGraphRequests,
  type CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import type { OfficeAgentStatus } from "@/lib/comm-graph/office/office-types";
import type { AgentActivityTier } from "@/lib/agent-activity";

/**
 * Whether each status means SOMETHING IS HAPPENING to this agent - every one
 * of them, spelled out.
 *
 * A TABLE OVER THE WHOLE UNION, not a list of the hot ones, because a list is
 * satisfiable by a partial answer. Adding a member to `OfficeAgentStatus` and
 * not coming back here compiles perfectly and quietly reads the new status as
 * cold - in the partition, the seat book, the scene, the directory and the
 * painter at once, with nothing to notice it. A `Record` keyed by the union
 * cannot be answered halfway: the member has to be classified before anything
 * builds. The class of mistake is not hypothetical - a bench case in this repo
 * counted `archived` as hot, from a list read off memory, and nothing typed
 * stopped it.
 *
 * Five readers have to agree about this or the floor contradicts itself: the
 * population partition calls a team live when any member is hot, the seat book
 * wakes a cubby agent into a reserve seat, the directory lights the same rows,
 * the scene decides who is drawn awake and the isometric painter picks the
 * sprite. All five reach it through `isOfficeHotStatus`.
 *
 * Listed in the union's own order, so a member missing from one is missing at
 * the same place in the other. `archived` and `idle` are the cold ones - an
 * archived desk has nothing left to do, and an idle one has nothing to do yet.
 */
export const OFFICE_STATUS_IS_HOT: Readonly<
  Record<OfficeAgentStatus, boolean>
> = {
  failure: true,
  attention: true,
  awaiting: true,
  working: true,
  archived: false,
  background: true,
  idle: false,
};

/** Whether this status is one of the hot ones; `undefined` is not. */
export function isOfficeHotStatus(
  status: OfficeAgentStatus | undefined,
): boolean {
  return status !== undefined && OFFICE_STATUS_IS_HOT[status];
}

/**
 * Whether a record is archived AS OF a cursor.
 *
 * `archivedAt` is a moment on the same timeline the cursor sits on, so a
 * record archived AFTER the cursor is still at its desk in that view. The
 * present-day boolean cannot answer this: it is true from the moment the
 * archive happens, for every point in history the person scrubs back to.
 *
 * Shared with the scene rather than restated there, so the desk a floor draws
 * and the status the floor reads cannot disagree about the same agent.
 */
export function officeArchivedAsOf(
  archivedAt: number | null,
  cursorMs: number | null,
): boolean {
  if (archivedAt === null) return false;
  return cursorMs === null || archivedAt <= cursorMs;
}

export interface OfficeAgentStatusInput {
  readonly agents: ReadonlyArray<{
    readonly id: string;
    /** `null` for a live record; a timeline moment for an archived one. */
    readonly archivedAt: number | null;
  }>;
  /** Where the transport bar is; `null` means live. */
  readonly cursorMs: number | null;
  /** The as-of-cursor prefix, already sliced by the timeline. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly foreignEndOf: CommGraphForeignEndOf;
  readonly visibleAgentIds: ReadonlySet<string>;
  readonly activityTiers: ReadonlyMap<string, AgentActivityTier>;
  readonly attentionAgentIds: ReadonlySet<string>;
  /** Agents carrying an unread failure notification. */
  readonly failureAgentIds: ReadonlySet<string>;
}

/**
 * How many unanswered requests are sitting on each RECEIVER's desk, which is
 * the pile of envelopes the office draws there.
 *
 * The mirror image of `awaitingSenderIds`: the same open-request set read from
 * the other end. Only receivers on the floor are counted - a pile belongs to a
 * desk, and an id this epic does not project has none.
 */
export function officeOpenRequestCounts(
  events: ReadonlyArray<CommGraphEvent>,
  visibleAgentIds: ReadonlySet<string>,
  foreignEndOf: CommGraphForeignEndOf,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const request of openCommGraphRequests(events)) {
    const receiver = commGraphLocalEnds(request, foreignEndOf).receiverAgentId;
    if (receiver === null) continue;
    if (!visibleAgentIds.has(receiver)) continue;
    counts.set(receiver, (counts.get(receiver) ?? 0) + 1);
  }
  return counts;
}

/**
 * Agents that are the SENDER of a request still waiting on its reply.
 *
 * The receiver is deliberately not required to be on the floor: waiting is a
 * fact about the sender alone, and a half-edge to an agent this epic does not
 * project does not make the wait less real.
 */
function awaitingSenderIds(
  events: ReadonlyArray<CommGraphEvent>,
  visibleAgentIds: ReadonlySet<string>,
  foreignEndOf: CommGraphForeignEndOf,
): ReadonlySet<string> {
  const awaiting = new Set<string>();
  for (const request of openCommGraphRequests(events)) {
    const sender = commGraphLocalEnds(request, foreignEndOf).senderAgentId;
    if (sender === null) continue;
    if (!visibleAgentIds.has(sender)) continue;
    awaiting.add(sender);
  }
  return awaiting;
}

/** Everything `statusFor` folds, as one argument - the lint caps parameters. */
interface OfficeStatusSources {
  readonly awaiting: ReadonlySet<string>;
  readonly activityTiers: ReadonlyMap<string, AgentActivityTier>;
  readonly attentionAgentIds: ReadonlySet<string>;
  readonly failureAgentIds: ReadonlySet<string>;
}

/**
 * Precedence, highest first: `failure`, `attention`, `awaiting`, `working`,
 * `archived`, `background`, `idle`.
 *
 * `failure` tops the list because it is the one reading that says the agent
 * cannot continue on its own. Everything below it describes work in some state
 * of progress; a crashed screen says there is none.
 *
 * `archived` sits in the MIDDLE rather than at the bottom on purpose. It
 * outranks `background` and `idle` because a ghosted desk is the more
 * informative reading of a quiet archived agent. It loses to the ones above it
 * because those describe the record actually saying something is happening -
 * an archived agent should not be mid-turn, but if the data says it is, the
 * floor shows what the data says instead of hiding it behind the archive flag.
 */
function statusFor(
  agent: { readonly id: string; readonly archivedAt: number | null },
  sources: OfficeStatusSources,
  cursorMs: number | null,
): OfficeAgentStatus {
  if (sources.failureAgentIds.has(agent.id)) return "failure";
  if (sources.attentionAgentIds.has(agent.id)) return "attention";
  if (sources.awaiting.has(agent.id)) return "awaiting";
  const tier = sources.activityTiers.get(agent.id);
  if (tier === "turn") return "working";
  if (officeArchivedAsOf(agent.archivedAt, cursorMs)) return "archived";
  if (tier === "background") return "background";
  return "idle";
}

const NO_TIERS: ReadonlyMap<string, AgentActivityTier> = new Map();
const NO_AGENT_IDS: ReadonlySet<string> = new Set();

/**
 * Statuses for the agents that exist as of the cursor; nobody else has one.
 *
 * The activity tiers, the attention set and the failure set are LIVE-ONLY
 * sources: they describe this moment, and nothing records what they said at
 * any earlier one. On a historical cursor they are left out entirely rather
 * than applied to the past, or a crash that happened this morning would be
 * painted on every frame of last week's replay. What survives a historical
 * cursor is what the event prefix and the archive moment can answer.
 */
export function officeAgentStatuses(
  args: OfficeAgentStatusInput,
): ReadonlyMap<string, OfficeAgentStatus> {
  const live = args.cursorMs === null;
  const sources: OfficeStatusSources = {
    awaiting: awaitingSenderIds(
      args.events,
      args.visibleAgentIds,
      args.foreignEndOf,
    ),
    activityTiers: live ? args.activityTiers : NO_TIERS,
    attentionAgentIds: live ? args.attentionAgentIds : NO_AGENT_IDS,
    failureAgentIds: live ? args.failureAgentIds : NO_AGENT_IDS,
  };
  const statuses = new Map<string, OfficeAgentStatus>();
  for (const agent of args.agents) {
    if (!args.visibleAgentIds.has(agent.id)) continue;
    statuses.set(agent.id, statusFor(agent, sources, args.cursorMs));
  }
  return statuses;
}
