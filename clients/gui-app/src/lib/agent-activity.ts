import { weakMapMemoize } from "reselect";
import type {
  AgentActivityByEpic,
  AgentActivityEpicBucket,
} from "@traycer/protocol/host/agent/activity";

export type AgentActivityTier = "turn" | "background";

/**
 * What the served activity plane can say about ONE host's entities.
 *
 * The tier vocabulary above only ever describes an agent the union CONTAINS;
 * absence from it is read as idleness by every consumer. That reading is a
 * CLAIM, and the renderer only has standing to make it when the union it is
 * reading actually reaches the host the entity lives on. A local-served plane
 * (free tier, cloud sync off, the room unreachable) carries one host's agents,
 * so an agent working on another machine was rendering as nothing happening -
 * the exact defect `renderer-unserved-plane-assertions` describes, and the one
 * this type exists to make un-representable.
 *
 * - `covered` - an answering union reaches this host, so absence IS idleness.
 * - `unserved` - the plane ANSWERS and its union does not reach this host. No
 *   claim is available: render unknown, never idle.
 * - `indeterminate` - no answering union at all (pre-boot, the stream down, a
 *   shell that opens none), or the surface named no host to ask about. Keeps
 *   today's reading deliberately: "the activity plane is not vouching" is the
 *   Epic connection pill's sentence to say once
 *   (`useAgentActivityPresenceDegraded`), and repeating it per row would flash
 *   an unknown glyph on every icon in the window through every cold start and
 *   every socket flap.
 *
 * The two negative states are separate for that reason alone - they differ in
 * WHO reports the absence, and collapsing them would make the honest state the
 * noisy one.
 */
export type AgentActivityCoverage = "covered" | "unserved" | "indeterminate";

export interface EpicAgentActivity {
  readonly awaitingReplies?: ReadonlySet<string>;
  readonly working: ReadonlySet<string>;
  readonly turn: ReadonlySet<string>;
  /** When each working agent's run started, epoch ms, where its host says. */
  readonly since?: ReadonlyMap<string, number>;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set<string>();
const EMPTY_SINCE: ReadonlyMap<string, number> = new Map<string, number>();

export const EMPTY_EPIC_AGENT_ACTIVITY: EpicAgentActivity = Object.freeze({
  working: EMPTY_ID_SET,
  turn: EMPTY_ID_SET,
});

export const EMPTY_AGENT_ACTIVITY_BY_EPIC: ReadonlyMap<
  string,
  EpicAgentActivity
> = new Map<string, EpicAgentActivity>();

export const EMPTY_AGENT_ACTIVITY_TIERS: ReadonlyMap<
  string,
  AgentActivityTier
> = new Map<string, AgentActivityTier>();

/**
 * Converts a host-served replacement into selector-friendly sets, preserving
 * each unchanged field independently of the other fields in its bucket.
 */
export function reconcileAgentActivityByEpic(
  byEpic: AgentActivityByEpic,
  previous: ReadonlyMap<string, EpicAgentActivity>,
): ReadonlyMap<string, EpicAgentActivity> {
  const epicIds = Object.keys(byEpic);
  if (epicIds.length === 0) {
    return previous.size === 0 ? previous : EMPTY_AGENT_ACTIVITY_BY_EPIC;
  }
  const next = new Map<string, EpicAgentActivity>();
  let changed = epicIds.length !== previous.size;
  for (const epicId of epicIds) {
    const prior = previous.get(epicId);
    const bucket = reconcileEpicActivity(prior, byEpic[epicId]);
    if (bucket !== prior) changed = true;
    next.set(epicId, bucket);
  }
  return changed ? next : previous;
}

function reconcileEpicActivity(
  prior: EpicAgentActivity | undefined,
  bucket: AgentActivityEpicBucket,
): EpicAgentActivity {
  const working = reconcileIds(prior?.working, bucket.working);
  const turn = reconcileIds(prior?.turn, bucket.turn);
  const awaitingReplies = reconcileIds(
    prior?.awaitingReplies,
    bucket.awaitingReplies,
  );
  const since = reconcileSince(prior?.since, bucket.since);
  if (
    prior !== undefined &&
    prior.working === working &&
    prior.turn === turn &&
    (prior.awaitingReplies ?? EMPTY_ID_SET) === awaitingReplies &&
    (prior.since ?? EMPTY_SINCE) === since
  ) {
    return prior;
  }
  return activityFromSets(working, turn, awaitingReplies, since);
}

function reconcileSince(
  previous: ReadonlyMap<string, number> | undefined,
  since: Readonly<Record<string, number>> | undefined,
): ReadonlyMap<string, number> {
  const starts = Object.entries(since ?? {});
  if (starts.length === 0) return EMPTY_SINCE;
  const unchanged =
    previous?.size === starts.length &&
    starts.every(([id, startedAt]) => previous.get(id) === startedAt);
  return unchanged ? previous : new Map(starts);
}

function reconcileIds(
  previous: ReadonlySet<string> | undefined,
  ids: readonly string[] | undefined,
): ReadonlySet<string> {
  if (ids === undefined || ids.length === 0) {
    return previous?.size === 0 ? previous : EMPTY_ID_SET;
  }
  // Matching iteration order proves equality without building a temporary
  // set. Reordered or repeated wire ids still compare by membership.
  if (previous !== undefined && previous.size === ids.length) {
    let index = 0;
    for (const id of previous) {
      if (id !== ids[index]) break;
      index += 1;
    }
    if (index === ids.length) return previous;
  }
  const next = new Set(ids);
  return previous !== undefined && sameIdSet(previous, next) ? previous : next;
}

// One host can start or stop reporting an id another host still reports.
// The unchanged contributor can find the last union, but cannot keep a
// departed host's ids alive. Reuse requires equality of the entire set.
const lastUnion = new WeakMap<
  ReadonlySet<string>,
  WeakRef<ReadonlySet<string>>
>();

const unionIdSets = weakMapMemoize(
  (
    left: ReadonlySet<string>,
    right: ReadonlySet<string>,
  ): ReadonlySet<string> => {
    if (left === right) return left;
    let result = left;
    if (left.size === 0) result = right;
    else if (right.size > 0) {
      const next = new Set(left);
      for (const id of right) next.add(id);
      if (next.size > left.size) result = next;
    }
    for (const input of [left, right]) {
      const previous = lastUnion.get(input)?.deref();
      if (previous !== undefined && sameIdSet(previous, result)) {
        result = previous;
        break;
      }
    }
    const reference = new WeakRef(result);
    if (left.size > 0) lastUnion.set(left, reference);
    if (right.size > 0) lastUnion.set(right, reference);
    return result;
  },
);

// Every host that serves the task says the same start for one run; a run two
// hosts disagree about started at the earlier of the two.
const unionSince = weakMapMemoize(
  (
    left: ReadonlyMap<string, number>,
    right: ReadonlyMap<string, number>,
  ): ReadonlyMap<string, number> => {
    if (left === right || right.size === 0) return left;
    if (left.size === 0) return right;
    const next = new Map(left);
    for (const [id, startedAt] of right) {
      next.set(id, Math.min(startedAt, left.get(id) ?? startedAt));
    }
    return next;
  },
);

const activityFromSets = weakMapMemoize(
  (
    working: ReadonlySet<string>,
    turn: ReadonlySet<string>,
    awaitingReplies: ReadonlySet<string>,
    since: ReadonlyMap<string, number>,
  ): EpicAgentActivity => ({
    working,
    turn,
    ...(awaitingReplies.size > 0 ? { awaitingReplies } : {}),
    ...(since.size > 0 ? { since } : {}),
  }),
);

/** Unions the hosts' reports for one task, preserving each unchanged field. */
export function mergeEpicAgentActivity(
  left: EpicAgentActivity,
  right: EpicAgentActivity,
): EpicAgentActivity {
  const working = unionIdSets(left.working, right.working);
  const turn = unionIdSets(left.turn, right.turn);
  const awaitingReplies = unionIdSets(
    left.awaitingReplies ?? EMPTY_ID_SET,
    right.awaitingReplies ?? EMPTY_ID_SET,
  );
  const since = unionSince(
    left.since ?? EMPTY_SINCE,
    right.since ?? EMPTY_SINCE,
  );
  return activityFromSets(working, turn, awaitingReplies, since);
}

function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

// Expected replies affect notification text but do not change a bot's
// running state. All summary readers share the same pair of sets.
export function epicAgentRuns(activity: EpicAgentActivity): EpicAgentActivity {
  return activityFromSets(
    activity.working,
    activity.turn,
    EMPTY_ID_SET,
    EMPTY_SINCE,
  );
}

const tiersCache = new WeakMap<
  EpicAgentActivity,
  ReadonlyMap<string, AgentActivityTier>
>();

export function agentActivityTiers(
  activity: EpicAgentActivity,
): ReadonlyMap<string, AgentActivityTier> {
  if (activity.working.size === 0) return EMPTY_AGENT_ACTIVITY_TIERS;
  const cached = tiersCache.get(activity);
  if (cached !== undefined) return cached;
  const tiers = new Map<string, AgentActivityTier>();
  for (const id of activity.working) {
    tiers.set(id, activity.turn.has(id) ? "turn" : "background");
  }
  tiersCache.set(activity, tiers);
  return tiers;
}
