/**
 * The `epic.index.subscribe@1.0` adapter: the client half of the index lane's
 * coverage.
 *
 * The lane is coverage-shaped. The client says what it is showing (levels by
 * row range, pinned ids at a grade), and the server keeps exactly that live.
 * This adapter owns the bookkeeping that makes the answers safe to apply and
 * nothing else: it holds no rows, decides no ranges and renders nothing.
 *
 * ## What it owns
 *
 * - **Coverage.** The levels and pins the consumer asked for, as the server
 *   should hold them. Each change goes out as one coverage frame and is kept
 *   here, so a fresh connection can declare all of it again.
 * - **Generations.** Every coverage frame carries a generation, strictly
 *   increasing over the adapter's life (and so over every connection it
 *   opens). Each covered handle (a `levelId`, a pinned id) remembers the
 *   generation of the frame that last changed it, and a server frame for that
 *   handle with a lower generation is dropped: it answers coverage the client
 *   has since replaced. A frame for a handle that is not covered is dropped
 *   too.
 * - **Re-declare.** A fresh subscription (a reconnect that did not continue the
 *   old one) starts with no coverage on the server. On its first `standing`
 *   the adapter declares every level with the revisions the consumer still
 *   holds (read through {@link EpicIndexLaneAdapterSources.heldRevision}),
 *   every pin at its grade, and every `locate` still unanswered. Waiting for
 *   the `standing` tells it whether read state is in force before it names a
 *   level filtered by read state, which the server would refuse.
 * - **Refusals.** A refused coverage frame leaves every handle it named
 *   uncovered on the server. The adapter keeps which handles each `watch` and
 *   `pin` frame named for as long as one of them is still at that frame's
 *   generation, and on a refusal uncovers those. A `generationNotIncreasing`
 *   refusal is a client defect after which the two sides no longer agree on
 *   coverage, so the adapter replaces the subscription rather than guess.
 * - **Budgets.** The client never sends coverage over a budget. A request that
 *   would exceed one is refused here, whole, and changes nothing.
 *
 * Read-filtered levels travel in their own `watch` frame, apart from the rest,
 * so a refusal for read state never takes other levels with it. Of the two
 * frames, the one the server can take within its budgets first goes first.
 */
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  type EpicIndexActivity,
  type EpicIndexBudget,
  type EpicIndexFilter,
  type EpicIndexLevelKey,
  type EpicIndexLevelRow,
  type EpicIndexLocatedAnswer,
  type EpicIndexMarkAllOutcome,
  type EpicIndexPinAnswer,
  type EpicIndexPinGrade,
  type EpicIndexReadMarks,
  type EpicIndexReadStanding,
  type EpicIndexRevision,
  type EpicIndexSort,
  type epicIndexRefusalReasonSchema,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { z } from "zod";
import type {
  EpicIndexClientFrame,
  EpicIndexServerFrame,
  EpicIndexStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-index-stream-client";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";

export type EpicIndexRefusalReason = z.infer<
  typeof epicIndexRefusalReasonSchema
>;

/** The subset of the index lane's stream client this adapter drives. */
export interface EpicIndexLaneStreamClient {
  send(frame: EpicIndexClientFrame): void;
  close(): void;
}

/**
 * Production wires this to `new EpicIndexStreamClient(...)`; a test passes a
 * stream client over a fake lane.
 */
export type EpicIndexStreamClientFactory = (
  epicId: string,
  callbacks: EpicIndexStreamCallbacks,
  /** Re-read before every wire subscribe: a live read, never a captured value. */
  readMarksProvider: () => EpicIndexReadMarks | null,
) => EpicIndexLaneStreamClient;

/** One row range of a level, by offset under the level's order. */
export interface EpicIndexRange {
  readonly start: number;
  readonly count: number;
}

/** A level the consumer covers, under a handle of its choosing. */
export interface EpicIndexLevelCoverage {
  readonly levelId: string;
  readonly key: EpicIndexLevelKey;
  readonly ranges: readonly EpicIndexRange[];
}

export interface EpicIndexPinCoverage {
  readonly artifactId: string;
  readonly grade: EpicIndexPinGrade;
}

export interface EpicIndexLocateRequest {
  readonly requestId: string;
  readonly artifactId: string;
  readonly sort: EpicIndexSort;
  readonly filter: EpicIndexFilter;
}

/** The connection as the consumer should present it. */
export interface EpicIndexLaneStatus {
  readonly connection: StreamConnectionStatus;
  readonly continuity: StreamContinuity;
  /** Non-null only on a `"closed"` transition. */
  readonly closeReason: StreamCloseReason | null;
}

/**
 * What the adapter tells its consumer. Every level and pin event has passed
 * the generation fence: it answers the coverage the consumer holds now.
 */
export type EpicIndexLaneEvent =
  | { readonly kind: "status"; readonly status: EpicIndexLaneStatus }
  | {
      readonly kind: "standing";
      readonly authorityEpoch: string;
      readonly readMarks: EpicIndexReadStanding;
      /** Whether the serving computer holds the task's index as confirmed. */
      readonly indexConfirmed: boolean;
    }
  /**
   * This subscription's coverage is declared: what is sent from here goes out
   * at once, and the server answers everything covered afresh.
   */
  | { readonly kind: "declared" }
  /**
   * The subscription that had a `standing` is gone. Nothing it answered is
   * confirmed any more; the next one declares the coverage again.
   */
  | { readonly kind: "subscription-ended" }
  | { readonly kind: "deletions-changed"; readonly revision: string }
  | {
      readonly kind: "range";
      readonly levelId: string;
      readonly key: EpicIndexLevelKey;
      readonly revision: EpicIndexRevision;
      readonly total: number;
      readonly range: EpicIndexRange;
      readonly rows: readonly EpicIndexLevelRow[];
    }
  | {
      readonly kind: "range-unchanged";
      readonly levelId: string;
      readonly key: EpicIndexLevelKey;
      readonly revision: EpicIndexRevision;
      readonly range: EpicIndexRange;
    }
  | {
      readonly kind: "level-changed";
      readonly levelId: string;
      readonly key: EpicIndexLevelKey;
      readonly revision: EpicIndexRevision;
      readonly total: number;
    }
  | {
      /** The server no longer covers this level; the consumer may cover it again. */
      readonly kind: "level-uncovered";
      readonly levelId: string;
      readonly key: EpicIndexLevelKey;
      readonly reason: EpicIndexRefusalReason;
    }
  | {
      readonly kind: "pin-answer";
      readonly artifactId: string;
      readonly grade: EpicIndexPinGrade;
      readonly answer: EpicIndexPinAnswer;
    }
  | {
      readonly kind: "pin-uncovered";
      readonly artifactId: string;
      readonly reason: EpicIndexRefusalReason;
    }
  | {
      readonly kind: "located";
      readonly requestId: string;
      readonly answer: EpicIndexLocatedAnswer;
    }
  | {
      readonly kind: "locate-refused";
      readonly requestId: string;
      readonly reason: EpicIndexRefusalReason;
    }
  | {
      readonly kind: "mark-refused";
      /** The artifact of the refused `markRead`. */
      readonly artifactId: string;
      readonly reason: EpicIndexRefusalReason;
    }
  /** The answer to the `markAllRead` sent with `requestId`. */
  | {
      readonly kind: "mark-all-answered";
      readonly requestId: string;
      readonly outcome: EpicIndexMarkAllOutcome;
    };

export interface EpicIndexLaneHost {
  emit(event: EpicIndexLaneEvent): void;
}

export interface EpicIndexLaneAdapterSources {
  readonly epicId: string;
  readonly streamClientFactory: EpicIndexStreamClientFactory;
  /** The device's marks for the open request. Pure and synchronous. */
  readonly readMarks: () => EpicIndexReadMarks | null;
  /**
   * The revision of rows the consumer received for exactly this key, `start`
   * and `count` and has kept whole since, or `null`. Read whenever a range is
   * declared, so a reconnect or a re-read can be answered `rangeUnchanged`.
   */
  readonly heldRevision: (
    key: EpicIndexLevelKey,
    range: EpicIndexRange,
  ) => EpicIndexRevision | null;
}

/** Why a coverage request was refused before it was sent. */
export type EpicIndexCoverageRefusal =
  | { readonly reason: "budget"; readonly budget: EpicIndexBudget }
  | { readonly reason: "malformed"; readonly detail: string }
  | { readonly reason: "readStateUnavailable" };

export type EpicIndexCoverageResult =
  | { readonly kind: "accepted" }
  | ({ readonly kind: "refused" } & EpicIndexCoverageRefusal);

/**
 * `sent`: on the wire. `deferred`: the lane is between connections; the
 * device's marks go up with the next open request. `withheld`: no read state
 * is in force, so there is nothing to mark.
 */
export type EpicIndexMarkOutcome = "sent" | "deferred" | "withheld";

export interface EpicIndexLaneAdapter {
  attach(host: EpicIndexLaneHost): void;
  detach(): void;
  /**
   * Cover levels, replacing what each `levelId` covered. Naming a covered
   * level again with the same ranges re-reads them.
   */
  watch(levels: readonly EpicIndexLevelCoverage[]): EpicIndexCoverageResult;
  unwatch(levelIds: readonly string[]): void;
  /** Pin ids, or set the grade of a pinned id; a pinned id is answered again. */
  pin(pins: readonly EpicIndexPinCoverage[]): EpicIndexCoverageResult;
  unpin(artifactIds: readonly string[]): void;
  locate(request: EpicIndexLocateRequest): void;
  /** Forget a `locate` the consumer no longer wants answered. */
  cancelLocate(requestId: string): void;
  markRead(
    artifactId: string,
    activity: EpicIndexActivity,
  ): EpicIndexMarkOutcome;
  /** Everything read, asked as `requestId`; see the `mark-all-answered` event. */
  markAllRead(requestId: string): EpicIndexMarkOutcome;
  /**
   * Replace the subscription with a fresh one, which opens with the device's
   * marks as they are now. Coverage is declared again on its first `standing`.
   */
  resubscribe(): void;
  /** The latest `standing`'s read state, `null` before the first. */
  readStanding(): EpicIndexReadStanding | null;
  /** Whether this subscription's coverage is declared (see the `declared` event). */
  isDeclared(): boolean;
  isLevelCovered(levelId: string): boolean;
  isPinned(artifactId: string): boolean;
}

interface CoveredLevel {
  readonly key: EpicIndexLevelKey;
  readonly ranges: readonly EpicIndexRange[];
  /** The generation of the coverage frame that last changed this handle. */
  generation: number;
}

interface CoveredPin {
  readonly grade: EpicIndexPinGrade;
  generation: number;
}

/**
 * What one `watch` or `pin` frame named, kept while a refusal of it could
 * still uncover something: while one of its handles is at its generation.
 */
type SentCoverage =
  | {
      readonly names: "levels";
      readonly levelIds: readonly string[];
    }
  | {
      readonly names: "pins";
      readonly artifactIds: readonly string[];
    };

function isReadFiltered(key: EpicIndexLevelKey): boolean {
  return key.filter.read !== "all";
}

function checkRanges(
  ranges: readonly EpicIndexRange[],
): EpicIndexCoverageRefusal | null {
  if (ranges.length === 0) {
    return { reason: "malformed", detail: "A level holds at least one range." };
  }
  if (ranges.length > EPIC_INDEX_MAX_RANGES_PER_LEVEL) {
    return { reason: "budget", budget: "rangesPerLevel" };
  }
  let end = 0;
  for (const range of ranges) {
    if (
      !Number.isInteger(range.start) ||
      !Number.isInteger(range.count) ||
      range.start < end ||
      range.count < 1
    ) {
      return {
        reason: "malformed",
        detail: "A level's ranges are ascending, disjoint and nonempty.",
      };
    }
    if (range.count > EPIC_INDEX_MAX_ROWS_PER_RANGE) {
      return { reason: "budget", budget: "rowsPerRange" };
    }
    end = range.start + range.count;
  }
  return null;
}

/** Levels and ranges held, as the server counts them against its budgets. */
interface CoverageCount {
  readonly levels: number;
  readonly ranges: number;
}

const NO_COVERAGE: CoverageCount = { levels: 0, ranges: 0 };

export function createEpicIndexLaneAdapter(
  sources: EpicIndexLaneAdapterSources,
): EpicIndexLaneAdapter {
  const { epicId, streamClientFactory, readMarks, heldRevision } = sources;

  let host: EpicIndexLaneHost | null = null;
  let client: EpicIndexLaneStreamClient | null = null;
  /** Bumped on attach and detach so a retired client's callbacks are inert. */
  let attachment = 0;
  let lastGeneration = 0;
  const levels = new Map<string, CoveredLevel>();
  const pins = new Map<string, CoveredPin>();
  const pendingLocates = new Map<string, EpicIndexLocateRequest>();
  const sentCoverage = new Map<number, SentCoverage>();
  /**
   * Whether this subscription has delivered its first `standing`, and whether
   * its coverage has been declared since. Until both, nothing is sent: the
   * server holds no coverage for a new subscription, and the declaration of
   * all of it waits for the `standing` that says whether read state is in
   * force.
   */
  let standingThisCycle = false;
  let declared = false;
  /**
   * Bumped each time a subscription ends. A transport reconnect keeps the
   * attachment, so this is what tells an ended subscription's callback from
   * the next one's.
   */
  let cycle = 0;
  /** A held stream queues sends; a stream reconnecting otherwise drops them. */
  let connection: StreamConnectionStatus = "connecting";
  let held = false;
  let standing: EpicIndexReadStanding | null = null;
  let authorityEpoch: string | null = null;
  /**
   * The attachment whose callback is running, `null` outside one. A consumer
   * may replace the subscription from inside an event; what the replaced
   * one's callback would do after that, emit or change coverage, it must not.
   */
  let handling: number | null = null;

  function within(current: number, run: () => void): void {
    const outer = handling;
    handling = current;
    try {
      run();
    } finally {
      handling = outer;
    }
  }

  /** Whether the running callback still belongs to the live subscription. */
  function live(): boolean {
    return handling === null || handling === attachment;
  }

  function emit(event: EpicIndexLaneEvent): void {
    if (live()) host?.emit(event);
  }

  function sendable(): boolean {
    if (client === null) return false;
    return connection === "open" || (connection === "reconnecting" && held);
  }

  function canSend(): boolean {
    return declared && sendable();
  }

  /** Whether the subscription counted as `ownCycle` is still the live one. */
  function stillCurrent(ownCycle: number): boolean {
    return live() && cycle === ownCycle;
  }

  function maybeDeclare(): void {
    if (declared || !standingThisCycle || !sendable()) return;
    const ownCycle = cycle;
    declared = true;
    // A consumer may end this subscription from a callback part way, and the
    // next one begin: that one is declared on its own first `standing`, so
    // nothing more goes out, or is said, for this one.
    if (!redeclare(ownCycle)) return;
    emit({ kind: "declared" });
  }

  /** The subscription is gone, or replaced; the next one starts with nothing. */
  function endCycle(): void {
    cycle += 1;
    const hadStanding = standingThisCycle;
    standingThisCycle = false;
    declared = false;
    sentCoverage.clear();
    if (hadStanding) emit({ kind: "subscription-ended" });
  }

  function openClient(): void {
    const owner = attachment;
    within(owner, () => {
      const created = streamClientFactory(
        epicId,
        buildCallbacks(owner),
        readMarks,
      );
      // Replaced while it was being built (its first `standing` arrived
      // inside the factory and a consumer replaced it): the replacement owns
      // the lane, and this one is closed unused.
      if (owner !== attachment) {
        created.close();
        return;
      }
      client = created;
      // A transport may open, and the lane lead with `standing`, while the
      // client is still being built, before there was a client to send on.
      maybeDeclare();
    });
  }

  function coverageCount(): CoverageCount {
    let ranges = 0;
    for (const level of levels.values()) ranges += level.ranges.length;
    return { levels: levels.size, ranges };
  }

  /**
   * Whether the server stays within its level and range budgets after taking
   * the watch of `levelIds` alone, from `before`, where `previous` is how many
   * ranges each of them held then (`null`: not covered).
   */
  function fitsAfter(
    before: CoverageCount,
    levelIds: readonly string[],
    previous: ReadonlyMap<string, number | null>,
  ): boolean {
    let levelCount = before.levels;
    let rangeCount = before.ranges;
    for (const levelId of levelIds) {
      const had = previous.get(levelId) ?? null;
      if (had === null) levelCount += 1;
      rangeCount += (levels.get(levelId)?.ranges.length ?? 0) - (had ?? 0);
    }
    return (
      levelCount <= EPIC_INDEX_MAX_LEVELS && rangeCount <= EPIC_INDEX_MAX_RANGES
    );
  }

  /** Forget frames none of whose handles is still at the frame's generation. */
  function pruneSentCoverage(): void {
    for (const [generation, sent] of sentCoverage) {
      const live =
        sent.names === "levels"
          ? sent.levelIds.some(
              (levelId) => levels.get(levelId)?.generation === generation,
            )
          : sent.artifactIds.some(
              (artifactId) => pins.get(artifactId)?.generation === generation,
            );
      if (!live) sentCoverage.delete(generation);
    }
  }

  function nextGeneration(): number {
    lastGeneration += 1;
    return lastGeneration;
  }

  function readStateWithheld(): boolean {
    return standing !== null && standing.state === "withheld";
  }

  function sendWatch(levelIds: readonly string[]): void {
    if (levelIds.length === 0 || client === null) return;
    const generation = nextGeneration();
    const wireLevels = levelIds.map((levelId) => {
      const level = levels.get(levelId);
      if (level === undefined) {
        throw new Error(`Index level ${levelId} is not covered.`);
      }
      level.generation = generation;
      return {
        levelId,
        key: level.key,
        ranges: level.ranges.map((range) => ({
          start: range.start,
          count: range.count,
          heldRevision: heldRevision(level.key, range),
        })),
      };
    });
    sentCoverage.set(generation, { names: "levels", levelIds });
    client.send({ kind: "watch", generation, levels: wireLevels });
  }

  /**
   * Read-filtered levels go in a frame of their own; see the module doc. The
   * server takes the two frames one at a time, so the one that fits its
   * budgets alone goes first: a batch that shrinks one level and grows
   * another must not exceed a budget halfway.
   */
  function sendWatchSplit(
    levelIds: readonly string[],
    before: CoverageCount,
    previous: ReadonlyMap<string, number | null>,
  ): void {
    const plain: string[] = [];
    const readFiltered: string[] = [];
    for (const levelId of levelIds) {
      const level = levels.get(levelId);
      if (level === undefined) continue;
      (isReadFiltered(level.key) ? readFiltered : plain).push(levelId);
    }
    const [first, second] = fitsAfter(before, plain, previous)
      ? [plain, readFiltered]
      : [readFiltered, plain];
    // The subscription this split began on, whatever callback is running: a
    // watch made after a replacement belongs to the replacement.
    const ownAttachment = attachment;
    const ownCycle = cycle;
    sendWatch(first);
    // Ended meanwhile: the levels stay held, and the next subscription
    // declares them afresh.
    if (attachment !== ownAttachment || cycle !== ownCycle) return;
    sendWatch(second);
    pruneSentCoverage();
  }

  function sendPin(artifactIds: readonly string[]): void {
    if (artifactIds.length === 0 || client === null) return;
    const generation = nextGeneration();
    const wirePins = artifactIds.map((artifactId) => {
      const pin = pins.get(artifactId);
      if (pin === undefined) {
        throw new Error(`Artifact ${artifactId} is not pinned.`);
      }
      pin.generation = generation;
      return { artifactId, grade: pin.grade };
    });
    sentCoverage.set(generation, { names: "pins", artifactIds });
    client.send({ kind: "pin", generation, pins: wirePins });
    pruneSentCoverage();
  }

  /**
   * Uncover read-filtered levels while read state is withheld: the server
   * would refuse them, and saying so here keeps the rest of the coverage.
   */
  function dropReadFilteredLevels(ownCycle: number): boolean {
    for (const [levelId, level] of [...levels]) {
      if (!isReadFiltered(level.key)) continue;
      levels.delete(levelId);
      emit({
        kind: "level-uncovered",
        levelId,
        key: level.key,
        reason: { reason: "readStateUnavailable" },
      });
      if (!stillCurrent(ownCycle)) return false;
    }
    return true;
  }

  /**
   * Send all the coverage held to the subscription counted as `ownCycle`;
   * `false` once it ended part way, from a consumer's callback.
   */
  function redeclare(ownCycle: number): boolean {
    sentCoverage.clear();
    if (readStateWithheld() && !dropReadFilteredLevels(ownCycle)) return false;
    sendWatchSplit([...levels.keys()], NO_COVERAGE, new Map());
    if (!stillCurrent(ownCycle)) return false;
    sendPin([...pins.keys()]);
    if (!stillCurrent(ownCycle)) return false;
    for (const request of pendingLocates.values()) {
      sendLocate(request);
      if (!stillCurrent(ownCycle)) return false;
    }
    return true;
  }

  function sendLocate(request: EpicIndexLocateRequest): void {
    client?.send({
      kind: "locate",
      requestId: request.requestId,
      artifactId: request.artifactId,
      sort: request.sort,
      filter: request.filter,
    });
  }

  function acceptsLevel(
    levelId: string,
    generation: number,
  ): CoveredLevel | null {
    const level = levels.get(levelId);
    if (level === undefined || generation < level.generation) return null;
    return level;
  }

  /**
   * Into `withheld`, the server refuses each read-filtered level itself (a
   * `level` refusal per handle). Out of it, the consumer covers the
   * read-filtered levels it still wants again.
   */
  function handleStanding(
    frame: Extract<EpicIndexServerFrame, { kind: "standing" }>,
  ): void {
    const ownCycle = cycle;
    standing = frame.readMarks;
    authorityEpoch = frame.authorityEpoch;
    emit({
      kind: "standing",
      authorityEpoch: frame.authorityEpoch,
      readMarks: frame.readMarks,
      indexConfirmed: frame.indexConfirmed,
    });
    // The consumer may have ended this subscription from inside the event,
    // and the next one begun: that one is declared on its own first
    // `standing`, never on this one's.
    if (!live() || ownCycle !== cycle) return;
    // A `standing` re-sent within this subscription changes no coverage: the
    // server still holds what was declared, so nothing is declared again.
    standingThisCycle = true;
    maybeDeclare();
  }

  function handleRefused(
    frame: Extract<EpicIndexServerFrame, { kind: "refused" }>,
  ): void {
    const { refusal, reason } = frame;
    switch (refusal.target) {
      case "coverage": {
        if (reason.reason === "generationNotIncreasing") {
          // The two sides no longer agree on coverage. A reconnect may
          // continue the same subscription, so replace it.
          resubscribe();
          return;
        }
        const sent = sentCoverage.get(refusal.generation);
        sentCoverage.delete(refusal.generation);
        if (sent === undefined) return;
        if (sent.names === "levels") {
          for (const levelId of sent.levelIds) {
            if (!live()) return;
            const level = levels.get(levelId);
            if (level === undefined || level.generation !== refusal.generation)
              continue;
            levels.delete(levelId);
            emit({ kind: "level-uncovered", levelId, key: level.key, reason });
          }
          return;
        }
        for (const artifactId of sent.artifactIds) {
          if (!live()) return;
          const pin = pins.get(artifactId);
          if (pin === undefined || pin.generation !== refusal.generation)
            continue;
          pins.delete(artifactId);
          emit({ kind: "pin-uncovered", artifactId, reason });
        }
        return;
      }
      case "level": {
        const level = levels.get(refusal.levelId);
        if (level === undefined || level.generation !== refusal.generation)
          return;
        levels.delete(refusal.levelId);
        pruneSentCoverage();
        emit({
          kind: "level-uncovered",
          levelId: refusal.levelId,
          key: level.key,
          reason,
        });
        return;
      }
      case "locate":
        if (!pendingLocates.delete(refusal.requestId)) return;
        emit({ kind: "locate-refused", requestId: refusal.requestId, reason });
        return;
      case "markRead":
        emit({ kind: "mark-refused", artifactId: refusal.artifactId, reason });
        return;
    }
  }

  function handleFrame(frame: EpicIndexServerFrame): void {
    if (frame.kind === "standing") {
      handleStanding(frame);
      return;
    }
    // Every other frame belongs to the epoch the latest `standing` named.
    if (frame.authorityEpoch !== authorityEpoch) return;
    switch (frame.kind) {
      case "deletionsChanged":
        emit({ kind: "deletions-changed", revision: frame.revision });
        return;
      case "range": {
        const level = acceptsLevel(frame.levelId, frame.generation);
        if (level === null) return;
        const range = level.ranges.find((held) => held.start === frame.start);
        if (range === undefined) return;
        // A range answer holds the declared range's rows and never more.
        emit({
          kind: "range",
          levelId: frame.levelId,
          key: level.key,
          revision: frame.revision,
          total: frame.total,
          range,
          rows:
            frame.rows.length > range.count
              ? frame.rows.slice(0, range.count)
              : frame.rows,
        });
        return;
      }
      case "rangeUnchanged": {
        const level = acceptsLevel(frame.levelId, frame.generation);
        if (level === null) return;
        const range = level.ranges.find((held) => held.start === frame.start);
        if (range === undefined) return;
        emit({
          kind: "range-unchanged",
          levelId: frame.levelId,
          key: level.key,
          revision: frame.revision,
          range,
        });
        return;
      }
      case "levelsChanged":
        for (const changed of frame.levels) {
          if (!live()) return;
          const level = acceptsLevel(changed.levelId, frame.generation);
          if (level === null) continue;
          emit({
            kind: "level-changed",
            levelId: changed.levelId,
            key: level.key,
            revision: changed.revision,
            total: changed.total,
          });
        }
        return;
      case "pins":
        for (const entry of frame.answers) {
          if (!live()) return;
          const pin = pins.get(entry.artifactId);
          if (pin === undefined || frame.generation < pin.generation) continue;
          if (entry.grade !== pin.grade) continue;
          emit({
            kind: "pin-answer",
            artifactId: entry.artifactId,
            grade: entry.grade,
            answer: entry.answer,
          });
        }
        return;
      case "located":
        if (!pendingLocates.delete(frame.requestId)) return;
        emit({
          kind: "located",
          requestId: frame.requestId,
          answer: frame.answer,
        });
        return;
      case "markAllAnswered":
        emit({
          kind: "mark-all-answered",
          requestId: frame.requestId,
          outcome: frame.outcome,
        });
        return;
      case "refused":
        handleRefused(frame);
        return;
    }
  }

  function buildCallbacks(current: number): EpicIndexStreamCallbacks {
    return {
      onFrame: (frame) => {
        if (current !== attachment) return;
        within(current, () => handleFrame(frame));
      },
      onConnectionStatus: (status, reason, _retryCause, continuity) => {
        if (current !== attachment) return;
        within(current, () => onStatus(status, reason, continuity));
      },
    };
  }

  function onStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ): void {
    connection = status;
    held = status === "reconnecting" && continuity === "held";
    // Not held: the subscription is gone (or not yet made), and the next one
    // starts with no coverage and is declared on its first `standing`.
    if (status !== "open" && !held) endCycle();
    emit({
      kind: "status",
      status: {
        connection: status,
        continuity,
        closeReason: status === "closed" ? reason : null,
      },
    });
    if (live()) maybeDeclare();
  }

  function checkLevels(
    next: ReadonlyMap<string, { readonly ranges: readonly EpicIndexRange[] }>,
  ): EpicIndexCoverageRefusal | null {
    if (next.size > EPIC_INDEX_MAX_LEVELS) {
      return { reason: "budget", budget: "levels" };
    }
    let total = 0;
    for (const level of next.values()) total += level.ranges.length;
    if (total > EPIC_INDEX_MAX_RANGES) {
      return { reason: "budget", budget: "ranges" };
    }
    return null;
  }

  function resubscribe(): void {
    if (host === null) return;
    endCycle();
    connection = "connecting";
    held = false;
    emit({
      kind: "status",
      status: { connection, continuity: null, closeReason: null },
    });
    attachment += 1;
    const retired = client;
    client = null;
    retired?.close();
    openClient();
  }

  return {
    attach(nextHost) {
      host = nextHost;
      attachment += 1;
      standingThisCycle = false;
      declared = false;
      connection = "connecting";
      held = false;
      openClient();
    },

    detach() {
      attachment += 1;
      host = null;
      standingThisCycle = false;
      declared = false;
      sentCoverage.clear();
      const active = client;
      client = null;
      active?.close();
    },

    watch(requested) {
      const seen = new Set<string>();
      for (const level of requested) {
        if (seen.has(level.levelId)) {
          return {
            kind: "refused",
            reason: "malformed",
            detail: "A watch names each level once.",
          };
        }
        seen.add(level.levelId);
        const malformed = checkRanges(level.ranges);
        if (malformed !== null) return { kind: "refused", ...malformed };
        if (isReadFiltered(level.key) && readStateWithheld()) {
          return { kind: "refused", reason: "readStateUnavailable" };
        }
      }
      const next = new Map<
        string,
        { readonly ranges: readonly EpicIndexRange[] }
      >(levels);
      for (const level of requested) next.set(level.levelId, level);
      const overBudget = checkLevels(next);
      if (overBudget !== null) return { kind: "refused", ...overBudget };
      const before = coverageCount();
      const previous = new Map<string, number | null>(
        requested.map((level): [string, number | null] => [
          level.levelId,
          levels.get(level.levelId)?.ranges.length ?? null,
        ]),
      );
      for (const level of requested) {
        levels.set(level.levelId, {
          key: level.key,
          ranges: level.ranges.map((range) => ({
            start: range.start,
            count: range.count,
          })),
          generation: lastGeneration,
        });
      }
      if (canSend()) {
        sendWatchSplit(
          requested.map((level) => level.levelId),
          before,
          previous,
        );
      }
      return { kind: "accepted" };
    },

    unwatch(levelIds) {
      const covered = levelIds.filter((levelId) => levels.delete(levelId));
      if (covered.length === 0) return;
      pruneSentCoverage();
      if (!canSend() || client === null) return;
      client.send({
        kind: "unwatch",
        generation: nextGeneration(),
        levelIds: covered,
      });
    },

    pin(requested) {
      const seen = new Set<string>();
      let added = 0;
      for (const pin of requested) {
        if (seen.has(pin.artifactId)) {
          return {
            kind: "refused",
            reason: "malformed",
            detail: "A pin names each id once.",
          };
        }
        seen.add(pin.artifactId);
        if (!pins.has(pin.artifactId)) added += 1;
      }
      if (pins.size + added > EPIC_INDEX_MAX_PINS) {
        return { kind: "refused", reason: "budget", budget: "pins" };
      }
      for (const pin of requested) {
        pins.set(pin.artifactId, {
          grade: pin.grade,
          generation: lastGeneration,
        });
      }
      if (canSend()) sendPin(requested.map((pin) => pin.artifactId));
      return { kind: "accepted" };
    },

    unpin(artifactIds) {
      const pinned = artifactIds.filter((artifactId) =>
        pins.delete(artifactId),
      );
      if (pinned.length === 0) return;
      pruneSentCoverage();
      if (!canSend() || client === null) return;
      client.send({
        kind: "unpin",
        generation: nextGeneration(),
        artifactIds: pinned,
      });
    },

    locate(request) {
      pendingLocates.set(request.requestId, request);
      if (canSend()) sendLocate(request);
    },

    cancelLocate(requestId) {
      pendingLocates.delete(requestId);
    },

    markRead(artifactId, activity) {
      if (standing === null || standing.state === "withheld") {
        return standing === null ? "deferred" : "withheld";
      }
      if (!canSend() || client === null) return "deferred";
      client.send({
        kind: "markRead",
        history: standing.history,
        artifactId,
        activity,
      });
      return "sent";
    },

    markAllRead(requestId) {
      if (standing === null || standing.state === "withheld") {
        return standing === null ? "deferred" : "withheld";
      }
      if (!canSend() || client === null) return "deferred";
      client.send({
        kind: "markAllRead",
        requestId,
        history: standing.history,
      });
      return "sent";
    },

    resubscribe,

    readStanding: () => standing,

    isDeclared: () => declared,

    isLevelCovered: (levelId) => levels.has(levelId),

    isPinned: (artifactId) => pins.has(artifactId),
  };
}
