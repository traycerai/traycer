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
  createArmRowIndex,
  type EnvironmentArmGraph,
} from "@/lib/comm-graph/compose-comm-graph-events";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import {
  heldRangeFromMemory,
  mergeHeldRanges,
  type HeldRange,
} from "@/lib/comm-graph/held-feed-merge";
import {
  sameStretchEdge,
  withDeletedBelow,
  type HeldStretch,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";

export const COMM_GRAPH_ARRIVAL_MS = 1_400;

/** A team environment's arm that the graph is drawn from. */
export interface CommGraphDrawnArm {
  readonly environmentId: string;
  /** Another object once the arm has started again. */
  readonly lifetime: object | null;
  /** How far the graph has taken in the arm's feed, `null` before its first row. */
  readonly appliedThrough: HostCommunicationGraphCloudFeedCursor | null;
}

interface ArmHistory {
  readonly key: string;
  readonly environmentId: string;
  readonly lifetime: object | null;
  readonly rows: ReadonlyArray<StretchRow>;
}

interface ArmWindow {
  readonly key: string;
  readonly environmentId: string;
  readonly lifetime: object | null;
  readonly range: HeldRange;
}

interface Picture {
  readonly position: CommGraphTimeCursor | null;
  readonly asked: CommGraphTimeCursor | null;
  readonly person: HeldStretch | null;
  readonly feedScope: object | null;
  readonly arms: ReadonlyArray<ArmWindow>;
  readonly range: HeldRange;
}

export interface CommGraphCompositionSources {
  readonly arm: EnvironmentArmGraph;
  readonly unavailable: boolean;
  readonly authorized: boolean;
}

export interface ComposedGraph {
  readonly picture: Picture | null;
  readonly state: CommGraphHeldState;
  readonly arrival: CommGraphArrival | null;
  readonly hosts: ReadonlyArray<CommGraphHostState>;
  readonly isMissingArms: boolean;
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
  pendingEdges: null,
  relayHostId: null,
  readScope: null,
  selectionScope: null,
};

interface Recovery {
  readonly asked: CommGraphTimeCursor;
  readonly window: HeldRange;
  readonly arms: ReadonlyArray<ArmWindow>;
  readonly beforeFirst: boolean;
  readonly armsSettled: boolean;
}

export const UNDELIVERABLE_STATUSES: ReadonlySet<CommGraphHostStatus> = new Set(
  ["failed", "reconnecting", "unreachable", "unsupported"],
);

/** The complete picture belongs to the retained feed, even between tiles. */
export class CommGraphComposer {
  private indexArm = createArmRowIndex();
  private sources: CommGraphCompositionSources | null = null;
  private histories: EnvironmentArmGraph["histories"] = [];
  private arms: ReadonlyArray<ArmHistory> = [];
  private windowedAt: CommGraphTimeCursor | null | undefined;
  private windows: ReadonlyArray<ArmWindow> = [];
  private selectionFeed: object | null = null;
  private selectionScope = {};
  private published = EMPTY_COMPOSED_GRAPH;
  private recovery: Recovery | null = null;
  private lastArrivalOrder = 0;

  /** Returns what the drawn arms have brought since, in no order. */
  setSources(sources: CommGraphCompositionSources): ReadonlyArray<StretchRow> {
    this.sources = sources;
    const { histories } = sources.arm;
    if (sameHistories(this.histories, histories)) {
      // A cursor can go on with no message that the person may read.
      this.histories = histories;
      return [];
    }
    const arrived = this.arrivedSince(histories);
    // An arm without a lifetime has brought nothing that could be selected.
    const isWithdrawn = this.histories.some(
      (arm) => arm.lifetime !== null && !hasArmLifetime(histories, arm),
    );
    if (isWithdrawn) this.selectionScope = {};
    this.histories = histories;
    this.arms = histories.map(({ key, environmentId, lifetime, events }) => ({
      key,
      environmentId,
      lifetime,
      rows: this.indexArm(events, environmentId),
    }));
    this.windowedAt = undefined;
    return arrived;
  }

  private arrivedSince(
    histories: EnvironmentArmGraph["histories"],
  ): ReadonlyArray<StretchRow> {
    return histories.filter(this.isDrawnArm).flatMap((arm) => {
      const before = this.histories.find(({ key }) => key === arm.key);
      // An arm only ever adds to its events.
      return this.indexArm(
        arm.events.slice(before?.events.length),
        arm.environmentId,
      );
    });
  }

  private readonly isDrawnArm = (
    arm: Pick<ArmWindow, "key" | "lifetime">,
  ): boolean => hasArmLifetime(this.published.picture?.arms ?? [], arm);

  get drawnArms(): ReadonlyArray<CommGraphDrawnArm> {
    return this.histories
      .filter(this.isDrawnArm)
      .map(({ environmentId, lifetime, cursor }) => ({
        environmentId,
        lifetime,
        appliedThrough: cursor,
      }));
  }

  releaseSources(cloud: PublishedGraph): void {
    this.sources = null;
    this.histories = [];
    this.arms = [];
    this.windows = [];
    this.windowedAt = undefined;
    this.indexArm = createArmRowIndex();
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
    personArrival: CommGraphArrival | null,
    now: number,
  ): void {
    if (this.sources === null) return;
    const { authorized, arm } = this.sources;
    const { asked, window } = cloud;
    const arms = this.windowsAt(asked);
    const { state, recovery } = readinessOf(cloud, arms, this.sources);
    this.recovery = recovery;
    const previous = this.published;
    const picture =
      state === "ready"
        ? nextPicture(previous.picture, {
            asked,
            person: window?.stretch ?? null,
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
    const next: ComposedGraph = {
      picture,
      state,
      arrival:
        arrival?.order === this.lastArrivalOrder
          ? activeArrival(picture, arrival, now)
          : null,
      hosts: stableHosts(previous.hosts, cloud.snapshot.hosts),
      isMissingArms: arm.failed,
      pendingEdges:
        picture === null
          ? stableEdges(previous.pendingEdges, cloud.pendingEdges)
          : null,
      relayHostId: cloud.relayHostId,
      readScope,
      selectionScope: this.selectionScope,
    };
    if (!sameComposedGraph(next, previous)) this.published = next;
  }

  private windowsAt(
    asked: CommGraphTimeCursor | null,
  ): ReadonlyArray<ArmWindow> {
    if (asked === this.windowedAt) return this.windows;
    this.windows = this.arms.map((arm) => {
      const { key, environmentId, lifetime, rows } = arm;
      const prior = this.windows.find(
        (window) => window.key === key && window.lifetime === lifetime,
      );
      const range = heldRangeFromMemory(rows, asked);
      return prior !== undefined && sameRange(prior.range, range)
        ? prior
        : { key, environmentId, lifetime, range };
    });
    this.windowedAt = asked;
    return this.windows;
  }
}

function readinessOf(
  cloud: PublishedGraph,
  arms: ReadonlyArray<ArmWindow>,
  sources: CommGraphCompositionSources,
) {
  const { authorized, arm, unavailable } = sources;
  const { asked, window } = cloud;
  const armsSettled = arm.historySettled && !arm.pending;
  const replayed = authorized && cloud.snapshot.initialHistoryCaughtUp;
  const settled = cloud.settled && window !== null && window.asked === asked;
  const place = settled ? knownPlace(asked, window.stretch, arms) : null;
  const beforeFirst = place?.beforeFirst === true;
  const onlyArms = armsSettled && canDrawOnlyArms(cloud, arms, unavailable);
  const canDraw = arm.failed || (armsSettled && (!beforeFirst || replayed));
  const recovery =
    replayed && place !== null ? { ...place, arms, armsSettled } : null;
  return {
    recovery,
    state: stateOf(cloud, unavailable, onlyArms || (settled && canDraw)),
  };
}

function knownPlace(
  asked: CommGraphTimeCursor | null,
  window: HeldStretch,
  arms: ReadonlyArray<ArmWindow>,
): Omit<Recovery, "arms" | "armsSettled"> | null {
  if (asked === null || asked === COMM_GRAPH_FIRST_POSITION) return null;
  return {
    asked,
    window,
    beforeFirst:
      precedes(window, asked) &&
      arms.every(({ range }) => precedes(range, asked)),
  };
}

function canDrawOnlyArms(
  cloud: PublishedGraph,
  arms: ReadonlyArray<ArmWindow>,
  unavailable: boolean,
): boolean {
  return (
    !cloud.supplied &&
    (cloud.exhausted || unavailable) &&
    arms.some(({ range }) => range.rows.length > 0)
  );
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

function sameHistories(
  a: EnvironmentArmGraph["histories"],
  b: EnvironmentArmGraph["histories"],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.key === b[index].key &&
        entry.lifetime === b[index].lifetime &&
        entry.events === b[index].events,
    )
  );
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
  const ranges = arms.map(({ range }) => range);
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
  arms: ReadonlyArray<ArmWindow>,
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
  arms: ReadonlyArray<Pick<ArmWindow, "key" | "lifetime">>,
  arm: Pick<ArmWindow, "key" | "lifetime">,
): boolean {
  return arms.some(
    ({ key, lifetime }) => key === arm.key && lifetime === arm.lifetime,
  );
}

function sameRange(a: HeldRange, b: HeldRange): boolean {
  return (
    sameStretchEdge(a.older, b.older) &&
    sameStretchEdge(a.newer, b.newer) &&
    (a.rows === b.rows ||
      (a.rows.length === b.rows.length &&
        a.rows.every((row, index) => row === b.rows[index])))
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
    a.pendingEdges === b.pendingEdges &&
    a.relayHostId === b.relayHostId &&
    a.readScope === b.readScope &&
    a.selectionScope === b.selectionScope
  );
}
