import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type { PublishedGraph } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type {
  CommGraphArrival,
  CommGraphHostState,
  CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  commGraphRowsAround,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  failedGraphFeed,
  graphFeedRules,
  type GraphFeedState,
} from "@/lib/comm-graph/comm-graph-feed-state";
import type { GraphArmRange } from "@/lib/comm-graph/comm-graph-environment-arm";
import type { GraphArmRanges } from "@/lib/comm-graph/comm-graph-paged-arms";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import {
  mergeHeldRanges,
  type HeldRange,
} from "@/lib/comm-graph/held-feed-merge";
import {
  withDeletedBelow,
  type HeldStretch,
} from "@/lib/comm-graph/held-stretch";

export const COMM_GRAPH_ARRIVAL_MS = 1_400;

/** A team environment's arm that the graph is drawn from. */
export interface CommGraphDrawnArm {
  readonly environmentId: string;
  /** Another object once the arm has started again. */
  readonly lifetime: object | null;
  /** How far the graph has taken in the arm's feed, `null` before its first row. */
  readonly appliedThrough: HostCommunicationGraphCloudFeedCursor | null;
  readonly readScope: object | null;
}

interface Picture {
  readonly position: CommGraphTimeCursor | null;
  readonly asked: CommGraphTimeCursor | null;
  readonly person: HeldStretch | null;
  readonly feedScope: object | null;
  readonly arms: ReadonlyArray<GraphArmRange>;
  readonly range: HeldRange;
}

export interface CommGraphCompositionSources {
  readonly arm: GraphArmRanges;
  readonly armsPending: boolean;
  readonly armsDiscoveryFailed: boolean;
  readonly unavailable: boolean;
  readonly authorized: boolean;
}

export interface ComposedGraph {
  readonly picture: Picture | null;
  readonly state: CommGraphHeldState;
  readonly arrival: CommGraphArrival | null;
  readonly hosts: ReadonlyArray<CommGraphHostState>;
  readonly isMissingArms: boolean;
  readonly hasReadFailure: boolean;
  readonly pendingEdges: PublishedGraph["pendingEdges"];
  readonly relayHostId: string | null;
  readonly readScope: object | null;
  readonly selectionScope: object | null;
}

export const EMPTY_COMPOSED_GRAPH: ComposedGraph = {
  picture: null,
  state: "loading",
  arrival: null,
  hosts: [],
  isMissingArms: false,
  hasReadFailure: false,
  pendingEdges: null,
  relayHostId: null,
  readScope: null,
  selectionScope: null,
};

const UNREAD_ARM_EDGES = { older: "more", newer: "more" } as const;

interface Recovery {
  readonly asked: CommGraphTimeCursor;
  readonly window: HeldRange;
  readonly arms: ReadonlyArray<GraphArmRange>;
  readonly beforeFirst: boolean;
  readonly canGiveUp: boolean;
}

export const UNDELIVERABLE_STATUSES: ReadonlySet<CommGraphHostStatus> = new Set(
  ["failed", "reconnecting", "unreachable", "unsupported"],
);

/** The complete picture belongs to the retained feed, even between tiles. */
export class CommGraphComposer {
  private selectionFeed: object | null = null;
  private selectionScope = {};
  private published = EMPTY_COMPOSED_GRAPH;
  private recovery: Recovery | null = null;
  private lastArrivalOrder = 0;

  releaseSources(cloud: PublishedGraph): void {
    this.recovery = null;
    const previous = this.published;
    this.published = {
      ...previous,
      picture: keepPicture(previous.picture, [], cloud),
      arrival: null,
      state: "loading",
    };
  }

  get snapshot(): ComposedGraph {
    return this.published;
  }

  get missingPlace(): Recovery | null {
    return this.recovery;
  }

  publish(
    cloud: PublishedGraph,
    sources: CommGraphCompositionSources,
    personArrival: CommGraphArrival | null,
    now: number,
  ): void {
    const { authorized, arm, armsDiscoveryFailed } = sources;
    const { asked } = cloud;
    const { ranges: arms } = arm;
    const { state, recovery } = readinessOf(cloud, sources);
    this.recovery = recovery;
    const previous = this.published;
    if (previous.picture?.arms.some((drawn) => !hasArmLifetime(arms, drawn))) {
      this.selectionScope = {};
    }
    const picture =
      state === "ready"
        ? nextPicture(previous.picture, {
            asked,
            person: settledWindow(cloud),
            arms,
            feedScope: cloud.feedScope,
          })
        : keepPicture(previous.picture, arms, cloud);
    const readScope = authorized ? cloud.readScope : null;
    const feed = authorized ? cloud.feedScope : null;
    if (feed !== this.selectionFeed) {
      this.selectionFeed = feed;
      this.selectionScope = {};
    }
    const arrival = newestArrival([personArrival, ...arm.arrivals]);
    if (arrival !== null)
      this.lastArrivalOrder = Math.max(this.lastArrivalOrder, arrival.order);
    const personPendingEdges =
      picture === null
        ? stableEdges(previous.pendingEdges, cloud.pendingEdges)
        : null;
    const next: ComposedGraph = {
      picture,
      state,
      arrival:
        arrival?.order === this.lastArrivalOrder
          ? activeArrival(picture, arrival, now)
          : null,
      hosts: stableHosts(previous.hosts, cloud.snapshot.hosts),
      isMissingArms: armsDiscoveryFailed,
      hasReadFailure: arm.failed || (cloud.exhausted && !cloud.unsupported),
      pendingEdges:
        sources.armsPending || !arm.ready
          ? UNREAD_ARM_EDGES
          : personPendingEdges,
      relayHostId: cloud.relayHostId,
      readScope,
      selectionScope: this.selectionScope,
    };
    if (!sameComposedGraph(next, previous)) this.published = next;
  }
}

function readinessOf(
  cloud: PublishedGraph,
  sources: CommGraphCompositionSources,
): { readonly state: CommGraphHeldState; readonly recovery: Recovery | null } {
  const { authorized, arm, armsPending, unavailable, armsDiscoveryFailed } =
    sources;
  const window = settledWindow(cloud);
  const person = personFeedState(cloud, sources, window);
  const personRules = graphFeedRules[person];
  const replayed = authorized && cloud.snapshot.initialHistoryCaughtUp;
  const armsReady = arm.ready && !armsPending;
  const canGiveUp =
    armsReady &&
    arm.caughtUp &&
    !arm.mayOwnMissingPlace &&
    !armsDiscoveryFailed &&
    !personRules.mayOwnMissingPlace;
  const place =
    window === null
      ? null
      : knownPlace(cloud.asked, window, arm.ranges, canGiveUp);
  const recovery = replayed ? place : null;
  if (arm.failedAfterPage || person === "failed-after-page")
    return { state: "failed", recovery };
  if (!armsReady) {
    return { state: authorized ? "loading" : "unavailable", recovery };
  }
  if (personRules.waits)
    return { state: stateOf(cloud, unavailable, false), recovery };
  const ready =
    person === "ready"
      ? mayDrawBeforeFirst(place, sources, replayed, canGiveUp)
      : arm.ranges.some(({ stretch }) => stretch.rows.length > 0);
  return { recovery, state: stateOf(cloud, unavailable, ready) };
}

function personFeedState(
  cloud: PublishedGraph,
  sources: CommGraphCompositionSources,
  window: HeldStretch | null,
): GraphFeedState {
  if (cloud.exhausted) return failedGraphFeed(cloud.supplied);
  if (cloud.awaitingReplay && sources.authorized) return "loading";
  if (window !== null) return "ready";
  return sources.unavailable ? "withdrawn" : "loading";
}

function mayDrawBeforeFirst(
  place: Recovery | null,
  sources: CommGraphCompositionSources,
  replayed: boolean,
  canGiveUp: boolean,
): boolean {
  return (
    place?.beforeFirst !== true ||
    sources.armsDiscoveryFailed ||
    sources.arm.failed ||
    (replayed && canGiveUp)
  );
}

/** A retained window may still belong to the position before the seek. */
function settledWindow(cloud: PublishedGraph): HeldStretch | null {
  const { window } = cloud;
  return cloud.settled && window !== null && window.asked === cloud.asked
    ? window.stretch
    : null;
}

function knownPlace(
  asked: CommGraphTimeCursor | null,
  window: HeldStretch,
  arms: ReadonlyArray<GraphArmRange>,
  canGiveUp: boolean,
): Recovery | null {
  if (asked === null || asked === COMM_GRAPH_FIRST_POSITION) return null;
  return {
    asked,
    window,
    arms,
    canGiveUp,
    beforeFirst:
      precedes(window, asked) &&
      arms.every(({ stretch }) => precedes(stretch, asked)),
  };
}

function stableHosts(
  a: ReadonlyArray<CommGraphHostState>,
  b: ReadonlyArray<CommGraphHostState>,
): ReadonlyArray<CommGraphHostState> {
  return a.length === b.length &&
    a.every(
      (host, index) =>
        host.hostId === b[index].hostId && host.status === b[index].status,
    )
    ? a
    : b;
}

function precedes(range: HeldRange, asked: CommGraphTimeCursor): boolean {
  return (
    range.older.kind === "end" &&
    commGraphRowsAround(range.rows, asked).after === 0
  );
}

function stateOf(
  cloud: PublishedGraph,
  unavailable: boolean,
  ready: boolean,
): CommGraphHeldState {
  if (ready) return "ready";
  if (unavailable) return "unavailable";
  if (cloud.exhausted) return cloud.unsupported ? "unsupported" : "failed";
  if (cloud.awaitingReplay) return "loading";
  return UNDELIVERABLE_STATUSES.has(cloud.relayStatus)
    ? "unavailable"
    : "loading";
}

type PictureParts = Omit<Picture, "range" | "position">;

function nextPicture(previous: Picture | null, parts: PictureParts): Picture {
  if (
    previous?.asked === parts.asked &&
    previous.person === parts.person &&
    previous.feedScope === parts.feedScope &&
    previous.arms.length === parts.arms.length &&
    previous.arms.every((arm, index) => arm === parts.arms[index])
  )
    return previous;
  return pictureOf(parts, parts.asked);
}

function pictureOf(
  parts: PictureParts,
  position: CommGraphTimeCursor | null,
): Picture {
  const { person, arms } = parts;
  const ranges = arms.map(({ stretch }) => stretch);
  if (person !== null) ranges.unshift(person);
  const range = mergeHeldRanges(ranges);
  if (position === COMM_GRAPH_FIRST_POSITION) {
    const first = range.rows.at(0);
    position = first === undefined ? null : commGraphCursorForEvent(first);
  }
  return { ...parts, position, range };
}

/** Withdrawals still apply while the next complete picture is being read. */
function keepPicture(
  previous: Picture | null,
  arms: ReadonlyArray<GraphArmRange>,
  cloud: PublishedGraph,
): Picture | null {
  if (previous === null) return null;
  const kept = previous.arms.filter((arm) => hasArmLifetime(arms, arm));
  const person =
    previous.feedScope !== cloud.feedScope || previous.person === null
      ? null
      : withDeletedBelow(previous.person, cloud.deletedBelow);
  if (person === previous.person && kept.length === previous.arms.length)
    return previous;
  if (person === null && kept.length === 0) return null;
  return pictureOf(
    { ...previous, person, arms: kept, feedScope: cloud.feedScope },
    previous.position,
  );
}

function hasArmLifetime(
  arms: ReadonlyArray<GraphArmRange>,
  arm: GraphArmRange,
): boolean {
  return arms.some(
    ({ environmentId, lifetime }) =>
      environmentId === arm.environmentId && lifetime === arm.lifetime,
  );
}

function newestArrival(
  arrivals: ReadonlyArray<CommGraphArrival | null>,
): CommGraphArrival | null {
  let newest: CommGraphArrival | null = null;
  for (const arrival of arrivals) {
    if (arrival !== null && (newest === null || arrival.order > newest.order))
      newest = arrival;
  }
  return newest;
}

function activeArrival(
  picture: Picture | null,
  newest: CommGraphArrival,
  now: number,
): CommGraphArrival | null {
  if (
    picture === null ||
    picture.position !== null ||
    now - newest.receivedAt >= COMM_GRAPH_ARRIVAL_MS
  )
    return null;
  const { event } = newest;
  const at = commGraphRowsAround(
    picture.range.rows,
    commGraphCursorForEvent(event),
  );
  return at.before < at.after ? newest : null;
}

function stableEdges(
  a: PublishedGraph["pendingEdges"],
  b: PublishedGraph["pendingEdges"],
): PublishedGraph["pendingEdges"] {
  return a?.older === b?.older && a?.newer === b?.newer ? a : b;
}

function sameComposedGraph(a: ComposedGraph, b: ComposedGraph): boolean {
  return (
    a.picture === b.picture &&
    a.state === b.state &&
    a.arrival === b.arrival &&
    a.hosts === b.hosts &&
    a.isMissingArms === b.isMissingArms &&
    a.hasReadFailure === b.hasReadFailure &&
    a.pendingEdges === b.pendingEdges &&
    a.relayHostId === b.relayHostId &&
    a.readScope === b.readScope &&
    a.selectionScope === b.selectionScope
  );
}
