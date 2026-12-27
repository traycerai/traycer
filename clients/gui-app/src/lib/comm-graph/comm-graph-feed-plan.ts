/**
 * Which computers bring which of a task's feeds, and what that leaves missing.
 */
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  CommGraphFeedPlan,
  CommGraphFeedRelays,
} from "@/lib/comm-graph/comm-graph-cloud-feeds";
import type { CommGraphFeedSnapshot } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { UNDELIVERABLE_STATUSES } from "@/lib/comm-graph/comm-graph-events";
import {
  isPersonCommGraphFeed,
  PERSON_COMM_GRAPH_FEED,
  teamCommGraphFeed,
} from "@/lib/comm-graph/comm-graph-feed";
import type {
  EnvironmentArmGraphFeed,
  EnvironmentArmGraphFeeds,
} from "@/lib/comm-graph/compose-comm-graph-events";
import type { NewBotTaskTeam } from "@/lib/composer/new-bot-host";
import type { EnvironmentArmAnswer } from "@/lib/environment-arm/environment-arm-lanes";

export interface CommGraphFeedPlanInput {
  /** The computers that can relay a feed now, first choice first. */
  readonly relayHostIds: ReadonlyArray<string>;
  /** The feed that each computer reads (`commGraphFeedsOf`). */
  readonly feedByHostId: ReadonlyMap<string, string>;
  /** The first list of computers is still on its way. */
  readonly awaitsList: boolean;
  readonly arms: EnvironmentArmGraphFeeds;
  /** This build has a pool, which reads the person's feed when asked to. */
  readonly hasPool: boolean;
}

/**
 * The person's feed is read by the person's own computers, and by the pool
 * after them. A team's is read by the pool's arm of its environment, whose rows
 * the cloud filters for the viewer, and by the team's computers when the pool
 * cannot be reached or has no such arm.
 */
export function commGraphFeedPlan({
  relayHostIds,
  feedByHostId,
  awaitsList,
  arms,
  hasPool,
}: CommGraphFeedPlanInput): CommGraphFeedPlan {
  const hostIdsByFeed = new Map<string, string[]>();
  const add = (feed: string, hostId: string): void => {
    hostIdsByFeed.set(feed, [...(hostIdsByFeed.get(feed) ?? []), hostId]);
  };
  for (const hostId of relayHostIds) {
    const feed = feedByHostId.get(hostId);
    if (feed !== undefined) add(feed, hostId);
  }
  if (hasPool && !awaitsList && !relayHostIds.includes(POOL_HOST_ID)) {
    add(PERSON_COMM_GRAPH_FEED, POOL_HOST_ID);
  }
  const armByFeed = armsByFeed(arms);
  const feeds = new Map<string, CommGraphFeedRelays>();
  for (const feed of new Set([...hostIdsByFeed.keys(), ...armByFeed.keys()])) {
    const hostIds = hostIdsByFeed.get(feed) ?? [];
    feeds.set(
      feed,
      isPersonCommGraphFeed(feed)
        ? { hostIds, source: "computers" }
        : teamRelays(hostIds, armByFeed.get(feed), arms.pending),
    );
  }
  return { feeds, feedByHostId };
}

function teamRelays(
  hostIds: ReadonlyArray<string>,
  arm: EnvironmentArmGraphFeed | undefined,
  armsPending: boolean,
): CommGraphFeedRelays {
  switch (armAnswer(arm, armsPending)) {
    case "delivering":
      return { hostIds: [], source: "arm" };
    case "refused":
      return { hostIds: [], source: "none" };
    case "pending":
      return { hostIds: [], source: "computers" };
    case "down":
      return { hostIds, source: "computers" };
  }
}

/** What the pool answers for a team, `down` where it has no arm for it. */
function armAnswer(
  arm: EnvironmentArmGraphFeed | undefined,
  armsPending: boolean,
): EnvironmentArmAnswer {
  return arm?.answer ?? (armsPending ? "pending" : "down");
}

function armsByFeed({
  arms,
}: EnvironmentArmGraphFeeds): ReadonlyMap<string, EnvironmentArmGraphFeed> {
  return new Map(arms.map((arm) => [teamCommGraphFeed(arm.teamId), arm]));
}

/**
 * Where the task's history stands for a reader that must not draw from part
 * of it: `unavailable` while a feed that belongs to it cannot deliver, whatever
 * is held already; otherwise `complete` once every such feed's initial history
 * is in, `loading` before.
 */
export type CommGraphHistoryState = "loading" | "complete" | "unavailable";

export interface CommGraphHistoryInput {
  readonly plan: CommGraphFeedPlan;
  /** What each feed that is shown says of itself. */
  readonly feeds: ReadonlyMap<string, CommGraphFeedSnapshot>;
  /** The first list of computers is still on its way. */
  readonly awaitsList: boolean;
  readonly arms: EnvironmentArmGraphFeeds;
}

/**
 * Whether there is a team whose feed nobody can be asked for, and of which
 * nothing is held: messages are missing if the task is that team's, and none are
 * if it is not. Without the list of the viewer's environments there may be one
 * that nothing names.
 */
export function hasUnreadCommGraphTeam(input: CommGraphHistoryInput): boolean {
  if (isArmListLost(input.arms)) return true;
  const arms = armsByFeed(input.arms);
  return Array.from(teamFeeds(input)).some(
    (feed) => teamHistory(feed, arms.get(feed), input) === "unread",
  );
}

export function commGraphHistoryState(
  input: CommGraphHistoryInput,
  taskTeam: NewBotTaskTeam,
): CommGraphHistoryState {
  const states = new Set<CommGraphHistoryState | null>();
  states.add(personHistory(input));
  const arms = armsByFeed(input.arms);
  const named = teamFeeds(input);
  for (const feed of named) {
    const state = teamHistory(feed, arms.get(feed), input);
    states.add(state === "unread" ? unreadHistory(feed, taskTeam) : state);
  }
  if (isArmListLost(input.arms)) states.add(unnamedHistory(named, taskTeam));
  if (input.arms.pending || awaitsComputers(input)) states.add("loading");
  if (states.has("unavailable")) return "unavailable";
  if (states.has("loading")) return "loading";
  return states.has("complete") ? "complete" : "unavailable";
}

/** How far one feed that can hold rows of the task is in. */
interface FeedProgress {
  /** None of its rows is on its way that is not here yet. */
  readonly caughtUp: boolean;
  /**
   * Its rows here run to the end of its history, as that was last read: also
   * while nobody can bring what has come since.
   */
  readonly read: boolean;
}

const NOT_IN: FeedProgress = { caughtUp: false, read: false };
const ALL_IN: FeedProgress = { caughtUp: true, read: true };

/**
 * Whether no row of the task is on its way that is not here yet: every feed that
 * could hold one is in. A team that nobody can be asked for leaves that open.
 */
export function isCommGraphHistoryComplete(
  input: CommGraphHistoryInput,
): boolean {
  const progress = feedProgress(input);
  return (
    !awaitsComputers(input) &&
    progress.length > 0 &&
    progress.every((feed) => feed !== "unread" && feed.caughtUp)
  );
}

/**
 * Whether the rows here run to the end of the history, as each feed was last
 * read. A team that nobody can be asked for is not known to have any.
 */
export function isCommGraphHistoryWhole(input: CommGraphHistoryInput): boolean {
  const known = feedProgress(input).filter((feed) => feed !== "unread");
  return known.length > 0 && known.every((feed) => feed.read);
}

/** Every feed that may hold rows of the task, `unread` as in `teamHistory`. */
function feedProgress(
  input: CommGraphHistoryInput,
): ReadonlyArray<FeedProgress | "unread"> {
  const arms = armsByFeed(input.arms);
  const teams = Array.from(teamFeeds(input)).flatMap((feed) => {
    const progress = teamProgress(feed, arms.get(feed), input);
    return progress === null ? [] : [progress];
  });
  if (input.arms.pending) teams.push(NOT_IN);
  if (isArmListLost(input.arms)) teams.push("unread");
  return personHistory(input) === null
    ? teams
    : [progressOf(input.feeds.get(PERSON_COMM_GRAPH_FEED)), ...teams];
}

function teamProgress(
  feed: string,
  arm: EnvironmentArmGraphFeed | undefined,
  input: CommGraphHistoryInput,
): FeedProgress | "unread" | null {
  const history = teamHistory(feed, arm, input);
  if (history === null || history === "unread") return history;
  // One that is down has brought what it holds, and goes on after that.
  if (arm?.historyRead === true) return ALL_IN;
  return progressOf(input.feeds.get(feed));
}

function progressOf(feed: CommGraphFeedSnapshot | undefined): FeedProgress {
  return feed === undefined
    ? NOT_IN
    : { caughtUp: feed.historyCaughtUp, read: feed.historyRead };
}

/**
 * Whether a computer that is not known yet may be the only one to bring a feed.
 * While the list is on its way only the pool is asked, and its arms name every
 * team, so with each of those answered nothing is left for a computer. A list
 * that could not be read brings no computer to wait for.
 */
function awaitsComputers({
  awaitsList,
  plan,
  arms,
}: CommGraphHistoryInput): boolean {
  return (
    awaitsList &&
    (!plan.feeds.has(PERSON_COMM_GRAPH_FEED) ||
      arms.unread ||
      arms.arms.some(({ answer }) => answer === "down"))
  );
}

/** The list that names the arms is not in, and nobody is bringing it. */
function isArmListLost({ pending, unread }: EnvironmentArmGraphFeeds): boolean {
  return unread && !pending;
}

/** Every team that a computer or an arm of the task could read for. */
function teamFeeds({
  plan,
  feeds,
}: CommGraphHistoryInput): ReadonlySet<string> {
  return new Set(
    [
      ...plan.feedByHostId.values(),
      ...plan.feeds.keys(),
      ...feeds.keys(),
    ].filter((feed) => !isPersonCommGraphFeed(feed)),
  );
}

/** What a feed whose computers are asked has come to. */
function historyOf(
  feed: CommGraphFeedSnapshot | undefined,
): CommGraphHistoryState {
  if (feed === undefined) return "loading";
  if (UNDELIVERABLE_STATUSES.has(feed.status)) return "unavailable";
  return feed.historyCaughtUp ? "complete" : "loading";
}

/** `null` while the person's feed is not part of what is missing. */
function personHistory({
  plan,
  feeds,
}: CommGraphHistoryInput): CommGraphHistoryState | null {
  const held = feeds.get(PERSON_COMM_GRAPH_FEED);
  const relays = plan.feeds.get(PERSON_COMM_GRAPH_FEED);
  if (relays !== undefined) return historyOf(held);
  // Without a computer of their own a person has nothing in this feed: a team's
  // task is worked on in the team's environment alone.
  const hasOwnComputer = Array.from(plan.feedByHostId).some(
    ([hostId, feed]) => hostId !== POOL_HOST_ID && isPersonCommGraphFeed(feed),
  );
  return hasOwnComputer || holdsRows(held) ? "unavailable" : null;
}

/**
 * `null` for a team that the task turns out not to belong to, and `unread`
 * where nobody can be asked whether it does.
 */
function teamHistory(
  feed: string,
  arm: EnvironmentArmGraphFeed | undefined,
  { plan, feeds, arms }: CommGraphHistoryInput,
): CommGraphHistoryState | "unread" | null {
  switch (armAnswer(arm, arms.pending)) {
    case "refused":
      return null;
    case "delivering":
      return "complete";
    case "pending":
      return "loading";
    case "down": {
      const held = feeds.get(feed);
      if ((plan.feeds.get(feed)?.hostIds.length ?? 0) > 0) {
        return held?.refused === true && !holdsRows(held)
          ? null
          : historyOf(held);
      }
      return holdsRows(held) || holdsRows(arm) ? "unavailable" : "unread";
    }
  }
}

function holdsRows(
  feed: CommGraphFeedSnapshot | EnvironmentArmGraphFeed | undefined,
): boolean {
  return feed !== undefined && feed.events.length > 0;
}

/** What is missing of `feed`, a team's that nobody can be asked for. */
function unreadHistory(
  feed: string,
  taskTeam: NewBotTaskTeam,
): CommGraphHistoryState | null {
  if (taskTeam.kind === "pending") return "loading";
  return taskTeamFeed(taskTeam) === feed ? "unavailable" : null;
}

/** What is missing if the task's team is none of those in `named`. */
function unnamedHistory(
  named: ReadonlySet<string>,
  taskTeam: NewBotTaskTeam,
): CommGraphHistoryState | null {
  if (taskTeam.kind === "pending") return "loading";
  const feed = taskTeamFeed(taskTeam);
  return feed === null || named.has(feed) ? null : "unavailable";
}

function taskTeamFeed(taskTeam: NewBotTaskTeam): string | null {
  return taskTeam.kind === "read" && taskTeam.teamId !== null
    ? teamCommGraphFeed(taskTeam.teamId)
    : null;
}
