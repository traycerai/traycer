/**
 * What main gives the write queue to settle this device's lane writes on: the
 * row pins of the artifacts a pending lane write names, heard and forwarded
 * raw, and a mark for each attempt main hands to the transport. The queue
 * judges; main never settles a write from here.
 *
 * - **Holds.** A write holds its artifact's pin, and a move each pin on its
 *   destination path, from the moment it goes to the queue while the queue
 *   may still judge it: while it is pending, and once committed for 30 s, the
 *   queue's own bound for a committed chain, since sending the queue an
 *   answer is no proof it took it. Any other outcome, or the queue no longer
 *   listing it, releases them, after what was heard last has been sent.
 *   A committed move's veto that an answer may yet show (made on a known
 *   artifact, marked, and not shown) holds its artifact's pin, and keeps
 *   what main heard of it and that answer's number, past its hold and its
 *   command, so a later write naming the artifact cannot number an answer
 *   heard before the move went out as newer than its mark. Drawing holds pins
 *   of its own.
 * - **Order.** Main numbers each answer when it first hears it, and notes
 *   the record mode current then. A resend keeps both, across record-mode
 *   cycles too, so an answer heard before an attempt went out never reads as
 *   newer than that attempt's mark, and one heard while no mode was current,
 *   or under an earlier one, never reads as heard under the current one.
 * - **Marks.** An attempt is marked once it passes main's last check, just
 *   before its request goes out, with the newest number main had heard then.
 *   An attempt refused before that has no mark.
 * - **Coverage.** Answers go only under the current state@2 record mode;
 *   while the pins answer for another authority, every named artifact is sent
 *   as unanswered.
 * - **The path.** A move's destination path is taken when it begins from raw
 *   rows: a live pin, else a current listed row, for each link. A link is not
 *   taken where an earlier move from this device on the same authority puts
 *   its artifact elsewhere, since the rows may not show that move yet: any
 *   not yet answered, whichever artifact holds the id when its request lands,
 *   or a committed one's veto (`runtime/lane-move-vetoes.ts`), which outlasts
 *   its command and its hold. One made on another artifact than the row
 *   shows counts unless main's sighting as the host's reply came back showed
 *   its own artifact live. That sighting rides the reply, so the queue judges
 *   the move on it too. A move not yet answered cannot undo one already
 *   committed.
 * - **The last check.** A move goes out only while current raw rows still
 *   show every link of its path: a live pin that matches, or, while the pin
 *   has no answer, a current listed row that matches. A write whose artifact
 *   is deleted or replaced, or whose authority the pins no longer answer for,
 *   does not go out either. The request names only the artifact's id, so the
 *   host applies it to whatever artifact holds the id when it lands: one
 *   that replaced the write's artifact after this check is renamed, restated
 *   or moved on the host, not just drawn so.
 * - **Standing.** A request can wait after that check: behind another in the
 *   host coordinator, on a dial, or before a transport retry. `standing` is
 *   read again as it leaves each of them. While the record mode or the index
 *   lane is not current the write is held, unsent. Once they are, it goes out
 *   only on an answer that came under the confirmation then current, or a
 *   current listed row where the pin has not answered yet, showing each
 *   artifact it names as it was: the same id, kind and creation time. An
 *   artifact deleted and restored with those unchanged reads as the same one.
 *   A write made on no known artifact has nothing to compare a row with, so it
 *   waits for its pin's own live answer. An answer that the id is deleted, or
 *   is no artifact's, refuses either write.
 * - **Carried writes.** A write carried unsent from a replaced pool session
 *   keeps the evidence it was made on, in its intent, and executes under the
 *   authority this session bound it to as it was adopted: its hold, marks
 *   and reply sighting use that one. Each of its attempts goes out only once
 *   this session's live pins prove that evidence again (`carriedProofs`): its
 *   artifact, of the identity it was made on, with the field at a value its
 *   chain anchors, and for a move each link of its path as it was. A listed
 *   row proves nothing for it, and neither does an earlier carried write it
 *   depends on that ended uncommitted.
 *
 * The server does not say who wrote a value. An answer equal to a write's
 * target, heard after the write went out, may be a peer's write of the same
 * value, and the queue takes it as the write's echo.
 */
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type {
  CommandRecord,
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type {
  LaneArtifactIdentity,
  LaneDispatchMark,
  LanePinEvidence,
  LanePinObservation,
  LaneReplySighting,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ArtifactRecordPort } from "./artifact-record";
import {
  carriedLaneAdmission,
  laneWriteTarget,
  laneWriteTouches,
  sameLaneIdentity,
  sightingShowsOwnArtifact,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteIntent,
  type LaneWriteStanding,
} from "./runtime/epic-write-command";
import { createMoveVetoes, type MoveVeto } from "./runtime/lane-move-vetoes";

type PinAnswer = LanePinObservation["answer"];

export function statusOf(artifact: EpicIndexArtifact): number | null {
  return artifact.kind === "ticket" || artifact.kind === "story"
    ? artifact.status
    : null;
}

export function identityOf(artifact: EpicIndexArtifact): LaneArtifactIdentity {
  return { kind: artifact.kind, createdAt: artifact.createdAt };
}

function sameAnswer(a: PinAnswer, b: PinAnswer): boolean {
  if (a.state === "live" && b.state === "live") {
    return (
      sameLaneIdentity(a.identity, b.identity) &&
      a.title === b.title &&
      a.status === b.status &&
      a.parentId === b.parentId
    );
  }
  return a.state === b.state;
}

type LiveAnswer = Extract<PinAnswer, { state: "live" }>;

function answerField(
  intent: LaneWriteIntent,
  answer: LiveAnswer,
): string | number | null {
  switch (intent.kind) {
    case "rename-artifact":
      return answer.title;
    case "update-artifact-status":
      return answer.status;
    case "reparent-artifact":
      return answer.parentId;
  }
}

type RecordScope = NonNullable<LanePinObservation["heardUnder"]>;

/** What main heard last of one artifact, numbered when it first heard it. */
interface Heard {
  /** The authority the pins answered for. */
  readonly authorityEpoch: string | null;
  readonly answer: PinAnswer;
  readonly seq: number;
  /** The record mode current when main first heard it. */
  readonly heardUnder: RecordScope | null;
}

/** What was sent under one record mode. */
interface SentEvidence {
  readonly authorityEpoch: string;
  readonly cycle: number;
  /** By artifact, the number and state last sent. */
  readonly pins: Map<string, string>;
  /** By write, the attempt last sent. */
  readonly marks: Map<string, number>;
}

/**
 * How long a committed write keeps its evidence while the pin has not shown
 * its value: the write queue's own bound for judging a committed chain.
 */
const COMMITTED_EVIDENCE_MS = 30_000;

/** The pins one write holds for evidence. */
interface EvidenceHold {
  readonly intent: LaneWriteIntent;
  /** The authority the pins answered for when the write began. */
  readonly authorityEpoch: string | null;
  /** See `LaneWriteAdmission.identity`. */
  readonly identity: LaneArtifactIdentity | null;
  readonly artifactIds: readonly string[];
  readonly releases: readonly (() => void)[];
  /** Whether the queue's records have listed the write. */
  listed: boolean;
  /** Armed once the write is committed: its evidence then ends. */
  timer: RuntimeTimer | null;
  expired: boolean;
  /**
   * Carried unsent from a replaced pool session (`adopt`): `authorityEpoch`
   * is the one this session bound it to, and each of its attempts is proven
   * again on this session's live pins before it goes out.
   */
  readonly carried: boolean;
}

/**
 * Whether a carried write's enqueue evidence holds on this session's live
 * pins now: `pending` while a pin it needs has not answered yet.
 */
export type CarriedProof = "proven" | "refuted" | "pending";

/** A write carried from a replaced pool session, as its intent was made. */
interface CarriedWrite {
  readonly commandId: string;
  readonly intent: LaneWriteIntent;
  readonly lane: LaneWriteAdmission;
  /** The field's value its enqueue evidence holds. */
  readonly baseline: string | number | null;
  /** See `LaneAdoptionProof.confirmedTargets`. */
  readonly confirmed: readonly (string | number | null)[];
}

/** The attempt of a write main last handed to the transport. */
interface MarkedWrite {
  readonly mark: LaneDispatchMark;
  readonly intent: LaneWriteIntent;
  readonly lane: LaneWriteAdmission;
  /**
   * An answer heard after the mark, under the record mode current then, has
   * shown this attempt's value: the rows have shown it. Noted from the mark
   * on, before the queue's answer names the write's hold too.
   */
  shown: boolean;
  /**
   * Main's sighting as the host's reply to this attempt came back showed the
   * artifact the write was made on (`sightingShowsOwnArtifact`), as the
   * queue judges the same sighting.
   */
  ownAtReply: boolean;
}

/** A write on its way to the queue, before the queue names it. */
interface LaneEvidenceStart {
  /** For the write's intent: see `LaneWriteAdmission.destinationChain`. */
  readonly destinationChain: readonly LaneChainLink[] | null;
  /** For the write's intent: see `LaneWriteAdmission.identity`. */
  readonly identity: LaneArtifactIdentity | null;
  /** The queue took it as `commandId`. */
  stamp(commandId: string): void;
  /** The queue refused it. */
  cancel(): void;
}

interface LaneWriteEvidence {
  /**
   * Holds the pins the write names and hears them, now. `null` for a move
   * whose destination path current raw rows do not show up to the root, or
   * that runs through the moved artifact.
   */
  begin(
    intent: LaneWriteIntent,
    baselineIdentity: LaneArtifactIdentity | null,
  ): LaneEvidenceStart | null;
  /**
   * Holds and hears the pins a write carried unsent from a replaced pool
   * session names, under `authorityEpoch`, the authority this session bound
   * it to. `confirmed` is its proof's `confirmedTargets`. `false` where its
   * enqueue evidence is not complete, or the queue has already settled it.
   */
  adopt(
    commandId: string,
    intent: LaneWriteIntent,
    authorityEpoch: string,
    confirmed: readonly (string | number | null)[],
  ): boolean;
  /**
   * By command, whether each carried write's evidence holds on this
   * session's pins now. A write not carried here is not listed.
   */
  carriedProofs(): ReadonlyMap<string, CarriedProof>;
  /** Releases the pins of writes the queue has settled or no longer lists. */
  followCommands(
    commands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void;
  /** Whether the lane write may go out now. It marks nothing. */
  standing(
    commandId: string,
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): LaneWriteStanding;
  /**
   * The last check before `attempt` of a lane write goes out: `true` marks
   * the attempt and lets it go, `false` sends nothing.
   */
  dispatch(
    commandId: string,
    attempt: number,
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): boolean;
  /**
   * The host applied `attempt` of a lane write: what main's pin shows of its
   * artifact now, for the reply to carry to the queue. `null` for an attempt
   * main did not mark.
   */
  applied(commandId: string, attempt: number): LaneReplySighting | null;
  /** Hears the pins again and sends what the queue has not been sent. */
  flush(): void;
  dispose(): void;
}

interface LaneWriteEvidenceSources {
  readonly records: ArtifactRecordPort;
  readonly scheduler: RuntimeScheduler;
  /**
   * The current state@2 record mode's authority and cycle, `null` while none
   * is current: evidence is sent only under it.
   */
  readonly scope: () => RecordScope | null;
  readonly observe: (evidence: LanePinEvidence) => void;
}

export function createLaneWriteEvidence(
  sources: LaneWriteEvidenceSources,
): LaneWriteEvidence {
  const { records } = sources;
  const starting = new Set<EvidenceHold>();
  const holds = new Map<string, EvidenceHold>();
  const heard = new Map<string, Heard>();
  let heardThrough = 0;
  /** Each write's last marked attempt. */
  const marks = new Map<string, MarkedWrite>();
  let commandsById: ReadonlyMap<
    string,
    CommandRecord<EpicWriteCommandIntent>
  > = new Map();
  let sent: SentEvidence | null = null;
  // A veto ending at its bound releases the pin it held.
  const moveVetoes = createMoveVetoes(sources.scheduler, () => {
    flush();
  });
  /** The pin each standing veto not yet shown holds, by artifact. */
  const vetoPins = new Map<string, () => void>();
  /**
   * The writes carried here, in queue order, kept while any of them may still
   * go out, and how each that ended, ended.
   */
  let carried: readonly CarriedWrite[] = [];
  const carriedEnds = new Map<string, "committed" | "failed">();
  let disposed = false;

  /**
   * Whether an earlier move from this device on the current authority puts
   * `row`'s artifact under another parent than the row shows: any not yet
   * answered, stamped or still on its way to the queue, since its request
   * names only the id, or the latest committed one's veto.
   */
  function earlierMovesConflict(row: EpicIndexArtifact): boolean {
    const authorityEpoch = records.authorityEpoch();
    const movesAway = (hold: EvidenceHold): boolean =>
      hold.intent.kind === "reparent-artifact" &&
      hold.intent.artifactId === row.id &&
      hold.authorityEpoch === authorityEpoch &&
      hold.intent.parentId !== row.parentId;
    for (const [commandId, hold] of holds) {
      if (
        commandsById.get(commandId)?.state !== "committed" &&
        movesAway(hold)
      ) {
        return true;
      }
    }
    for (const hold of starting) {
      if (movesAway(hold)) return true;
    }
    return (
      authorityEpoch !== null &&
      moveVetoes.conflicts(authorityEpoch, {
        artifactId: row.id,
        identity: identityOf(row),
        parentId: row.parentId,
      })
    );
  }

  /**
   * Takes each held move the queue has committed as a path veto, once. Main
   * always holds a move by then: the queue answers the enqueue in the task
   * that admits the move, and main stamps the hold as that answer arrives,
   * while the commit needs main's later reply from the host, so the queue
   * publishes it after its answer on the same ordered channel.
   */
  function noteCommittedMoves(
    commands: readonly CommandRecord<EpicWriteCommandIntent>[],
  ): void {
    moveVetoes.follow(commands.map((command) => command.commandId));
    for (const [commandId, hold] of holds) {
      const { intent } = hold;
      const command = commandsById.get(commandId);
      if (
        intent.kind !== "reparent-artifact" ||
        command?.state !== "committed" ||
        moveVetoes.has(commandId)
      ) {
        continue;
      }
      const marked = marks.get(commandId);
      const ofAttempt =
        marked?.mark.attempt === command.attempts ? marked : undefined;
      moveVetoes.take(commandId, {
        artifactId: intent.artifactId,
        authorityEpoch: hold.authorityEpoch,
        identity: hold.identity,
        parentId: intent.parentId,
        observedThrough: ofAttempt?.mark.observedThrough ?? null,
        ownAtReply: ofAttempt?.ownAtReply === true,
        shown: ofAttempt?.shown === true,
      });
    }
    // Here, ahead of the flush that may release the move's hold, and outside
    // it: holding a pin can notify the records' listeners, which flush.
    for (const veto of moveVetoes.standing()) {
      if (awaitsShow(veto) && !vetoPins.has(veto.artifactId)) {
        vetoPins.set(veto.artifactId, records.hold(veto.artifactId));
      }
    }
  }

  /**
   * Whether an answer may still show the veto's move: not yet shown, made on
   * a known artifact, and marked. Only such a veto holds its artifact's pin.
   */
  function awaitsShow(veto: MoveVeto): boolean {
    return (
      !veto.shown && veto.identity !== null && veto.observedThrough !== null
    );
  }

  /**
   * Notes each veto whose move an answer shows that main heard after its
   * mark, under the record mode still current, as the queue does from the
   * same answer.
   */
  function noteMovesShown(): void {
    const scope = sources.scope();
    if (scope === null) return;
    for (const veto of moveVetoes.standing()) {
      if (!veto.shown && veto.authorityEpoch === scope.authorityEpoch) {
        veto.shown = heardShows(veto, scope);
      }
    }
  }

  /**
   * Releases the pin of each artifact no standing veto still waits to see
   * shown: `true` when one was released.
   */
  function releaseVetoPins(): boolean {
    const unshown = new Set(
      moveVetoes
        .standing()
        .filter(awaitsShow)
        .map((veto) => veto.artifactId),
    );
    let released = false;
    for (const [artifactId, releaseOne] of [...vetoPins]) {
      if (unshown.has(artifactId)) continue;
      vetoPins.delete(artifactId);
      releaseOne();
      released = true;
    }
    return released;
  }

  /**
   * Whether what main heard last of the veto's artifact, after its mark and
   * under `scope`, shows the move's parent on the artifact it was made on.
   */
  function heardShows(veto: MoveVeto, scope: RecordScope): boolean {
    const { identity, observedThrough } = veto;
    const last = heard.get(veto.artifactId);
    if (identity === null || observedThrough === null || last === undefined) {
      return false;
    }
    const { answer } = last;
    return (
      last.authorityEpoch === scope.authorityEpoch &&
      last.heardUnder?.authorityEpoch === scope.authorityEpoch &&
      last.heardUnder.cycle === scope.cycle &&
      last.seq > observedThrough &&
      answer.state === "live" &&
      sameLaneIdentity(answer.identity, identity) &&
      answer.parentId === veto.parentId
    );
  }

  /**
   * The artifact the latest earlier write of the same field on
   * `intent.artifactId`, on the current authority and still held, was made
   * on: the queue takes it from the write's intent, so both judge the same.
   */
  function inheritedIdentity(
    intent: LaneWriteIntent,
  ): LaneArtifactIdentity | null {
    let identity: LaneArtifactIdentity | null = null;
    // Stamped in queue order, and every write still on its way is behind them.
    for (const hold of [...holds.values(), ...starting]) {
      if (
        hold.identity !== null &&
        hold.intent.kind === intent.kind &&
        hold.intent.artifactId === intent.artifactId &&
        hold.authorityEpoch === records.authorityEpoch()
      ) {
        identity = hold.identity;
      }
    }
    return identity;
  }

  /** A link's raw row for a path being taken, `null` where it cannot be. */
  function rawRowForPath(artifactId: string): EpicIndexArtifact | null {
    const row = rawRowOf(artifactId);
    return row === null || earlierMovesConflict(row) ? null : row;
  }

  /** The artifact as its live pin shows it, else as a current level lists it. */
  function rawRowOf(artifactId: string): EpicIndexArtifact | null {
    const pinned = records.pinnedRow(artifactId);
    if (pinned !== null) return pinned.artifact;
    const state = records.read(artifactId)?.state;
    return state === "deleted" || state === "unknown"
      ? null
      : records.listedArtifact(artifactId);
  }

  function destinationChainOf(
    intent: LaneWriteIntent,
  ): readonly LaneChainLink[] | null | "unproven" {
    if (intent.kind !== "reparent-artifact") return null;
    const chain: LaneChainLink[] = [];
    const visited = new Set([intent.artifactId]);
    let next = intent.parentId;
    while (next !== null) {
      if (visited.has(next)) return "unproven";
      visited.add(next);
      const row = rawRowForPath(next);
      if (row === null) return "unproven";
      chain.push({
        artifactId: next,
        identity: identityOf(row),
        parentId: row.parentId,
      });
      next = row.parentId;
    }
    return chain;
  }

  function linkStands(link: LaneChainLink): boolean {
    const row = rawRowOf(link.artifactId);
    return (
      row !== null &&
      sameLaneIdentity(identityOf(row), link.identity) &&
      row.parentId === link.parentId
    );
  }

  /**
   * Each carried write's verdict, judged once in queue order, so each write
   * reads its predecessors' verdicts rather than judging them again: up to
   * and including `through`, or every one for `null`.
   */
  function carriedVerdicts(through: string | null): Map<string, CarriedProof> {
    const verdicts = new Map<string, CarriedProof>();
    for (const [index, write] of carried.entries()) {
      verdicts.set(write.commandId, judgeCarried(index, verdicts));
      if (write.commandId === through) break;
    }
    return verdicts;
  }

  /**
   * Whether the carried write's enqueue evidence holds on this session's
   * live pins now, under the authority it was bound to: its artifact's pin
   * live, of the identity it was made on, with the field at a value its chain
   * anchors; for a move, each link of its destination path live as it was;
   * and no earlier carried write it depends on ended uncommitted, or is
   * refuted before it went out, which the worker abandons it with. A listed
   * row proves nothing here, and a pin with no answer yet leaves it pending.
   * `earlier` holds the verdicts of the writes before it.
   */
  function judgeCarried(
    index: number,
    earlier: ReadonlyMap<string, CarriedProof>,
  ): CarriedProof {
    const write = carried[index];
    const hold = holds.get(write.commandId);
    if (
      hold?.carried !== true ||
      records.authorityEpoch() !== hold.authorityEpoch ||
      dependsOnFailure(index, earlier)
    ) {
      return "refuted";
    }
    // Every known refutation counts before a missing answer can keep it
    // pending.
    const own = liveAnswerOf(write.intent.artifactId, write.lane.identity);
    if (own === "refuted") return "refuted";
    if (
      own !== "pending" &&
      !carriedAnchors(index).includes(answerField(write.intent, own))
    ) {
      return "refuted";
    }
    let pending = own === "pending";
    for (const link of write.lane.destinationChain ?? []) {
      const answer = liveAnswerOf(link.artifactId, link.identity);
      if (answer === "refuted") return "refuted";
      if (answer === "pending") pending = true;
      else if (answer.parentId !== link.parentId) return "refuted";
    }
    return pending ? "pending" : "proven";
  }

  /**
   * Whether a carried write before the one at `index` that it depends on
   * ended uncommitted, or is refuted (`verdicts`) while it has not gone out.
   * One that ended counts by its end alone, after the person dismisses it as
   * well.
   */
  function dependsOnFailure(
    index: number,
    verdicts: ReadonlyMap<string, CarriedProof>,
  ): boolean {
    const write = carried[index];
    return carried.slice(0, index).some((earlier) => {
      if (!laneWriteTouches(earlier.intent, write.intent, write.lane, false)) {
        return false;
      }
      const ended = carriedEnds.get(earlier.commandId);
      return ended === undefined
        ? awaitsSend(earlier.commandId) &&
            verdicts.get(earlier.commandId) === "refuted"
        : ended === "failed";
    });
  }

  /** Whether the queue lists the command pending and not yet out, or not yet. */
  function awaitsSend(commandId: string): boolean {
    const listed = commandsById.get(commandId);
    return (
      listed === undefined ||
      (listed.state === "pending" && listed.delivery === "queued")
    );
  }

  /**
   * The artifact's live pin answer, where it shows `identity`: `pending`
   * while the pin has no answer, `refuted` for any other answer.
   */
  function liveAnswerOf(
    artifactId: string,
    identity: LaneArtifactIdentity | null,
  ): LiveAnswer | "pending" | "refuted" {
    const answer = answerOf(artifactId);
    if (answer.state === "unanswered") return "pending";
    return answer.state === "live" &&
      identity !== null &&
      sameLaneIdentity(answer.identity, identity)
      ? answer
      : "refuted";
  }

  /**
   * The field values the carried write at `index` may find its artifact at:
   * its own enqueue baseline, the targets earlier writes of the field had
   * committed before it was carried here, and each earlier carried write's of
   * the same field on the same artifact, with that write's target once it
   * went out. An earlier write's committed targets came before the later one
   * too.
   */
  function carriedAnchors(index: number): (string | number | null)[] {
    const write = carried[index];
    const anchors = [write.baseline, ...write.confirmed];
    for (const earlier of carried.slice(0, index)) {
      if (
        earlier.intent.kind !== write.intent.kind ||
        earlier.intent.artifactId !== write.intent.artifactId ||
        earlier.lane.identity === null ||
        write.lane.identity === null ||
        !sameLaneIdentity(earlier.lane.identity, write.lane.identity)
      ) {
        continue;
      }
      anchors.push(earlier.baseline);
      for (const value of earlier.confirmed) anchors.push(value);
      const command = commandsById.get(earlier.commandId);
      if (
        carriedEnds.get(earlier.commandId) === "committed" ||
        (command?.state === "pending" && command.delivery !== "queued")
      ) {
        anchors.push(laneWriteTarget(earlier.intent));
      }
    }
    return anchors;
  }

  /**
   * Notes how each carried write ended, and forgets them all once none can
   * still go out. One the queue no longer lists before it committed ended
   * uncommitted.
   */
  function noteCarriedEnds(): void {
    for (const { commandId } of carried) {
      if (carriedEnds.has(commandId)) continue;
      const state = commandsById.get(commandId)?.state;
      if (state === "pending") continue;
      carriedEnds.set(
        commandId,
        state === "committed" ? "committed" : "failed",
      );
    }
    if (carried.every(({ commandId }) => carriedEnds.has(commandId))) {
      carried = [];
      carriedEnds.clear();
    }
  }

  /** Main's last check of a write made in this session. */
  function passesLastCheck(
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): boolean {
    if (records.authorityEpoch() !== lane.authorityEpoch) return false;
    if (records.read(intent.artifactId)?.state === "deleted") return false;
    // Another artifact under the id, as any current row shows it, whether
    // the write's artifact came from its baseline or an earlier write.
    const row = rawRowOf(intent.artifactId);
    if (
      row !== null &&
      lane.identity !== null &&
      !sameLaneIdentity(identityOf(row), lane.identity)
    ) {
      return false;
    }
    return (
      lane.destinationChain === null || lane.destinationChain.every(linkStands)
    );
  }

  /** Whether the artifact's pin has no answer, whatever a level lists. */
  function isUnanswered(artifactId: string): boolean {
    return (records.read(artifactId)?.state ?? "pending") === "pending";
  }

  /**
   * Whether the lane still owes an answer for an artifact a write names: its
   * pin's answer came under an earlier confirmation, or it has none and no
   * current level lists the artifact.
   */
  function awaitsAnswer(artifactId: string): boolean {
    return isUnanswered(artifactId)
      ? records.listedArtifact(artifactId) === null
      : !records.answerConfirmed(artifactId);
  }

  function awaitsWriteWitness(
    artifactId: string,
    lane: LaneWriteAdmission,
  ): boolean {
    const awaitsOwn =
      lane.identity === null
        ? !records.answerConfirmed(artifactId)
        : awaitsAnswer(artifactId);
    return (
      awaitsOwn ||
      lane.destinationChain?.some((link) => awaitsAnswer(link.artifactId)) ===
        true
    );
  }

  /**
   * The verdict on a write made in this session once nothing it names is owed
   * an answer. The last check alone reads an answer from before a reconnect as
   * well, and an old `unknown` does not refute the write.
   */
  function verdictOnWitness(
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): LaneWriteStanding {
    return records.read(intent.artifactId)?.state !== "unknown" &&
      passesLastCheck(intent, lane)
      ? "send"
      : "refuse";
  }

  function standingOf(
    commandId: string,
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): LaneWriteStanding {
    const listed = commandsById.get(commandId);
    // The queue can settle the write while its request waits.
    if (disposed || (listed !== undefined && listed.state !== "pending")) {
      return "refuse";
    }
    const hold = holds.get(commandId);
    const isCarried = hold?.carried === true;
    const executesOn = isCarried ? hold.authorityEpoch : lane.authorityEpoch;
    const answersFor = records.authorityEpoch();
    if (answersFor === null) return "hold";
    if (answersFor !== executesOn) return "refuse";
    // The queue settles a write whose record mode is gone for good.
    if (sources.scope()?.authorityEpoch !== executesOn) return "hold";
    if (awaitsWriteWitness(intent.artifactId, lane)) return "hold";
    if (!isCarried) return verdictOnWitness(intent, lane);
    const proof = carriedVerdicts(commandId).get(commandId);
    if (proof === "pending") return "hold";
    return proof === "proven" ? "send" : "refuse";
  }

  function answerOf(artifactId: string): PinAnswer {
    const record = records.read(artifactId);
    if (record?.state === "deleted") return { state: "deleted" };
    if (record?.state === "unknown") return { state: "unknownId" };
    const pinned = records.pinnedRow(artifactId);
    if (pinned === null) return { state: "unanswered" };
    const { artifact } = pinned;
    return {
      state: "live",
      identity: identityOf(artifact),
      title: artifact.title,
      status: statusOf(artifact),
      parentId: artifact.parentId,
    };
  }

  /**
   * Numbers each named artifact's answer that changed since main heard it:
   * named by a hold, or by a veto not yet shown.
   */
  function hear(): void {
    const named = new Set([
      ...[...starting, ...holds.values()].flatMap((hold) => hold.artifactIds),
      ...vetoPins.keys(),
    ]);
    for (const artifactId of [...heard.keys()]) {
      if (!named.has(artifactId)) heard.delete(artifactId);
    }
    const authorityEpoch = records.authorityEpoch();
    for (const artifactId of named) {
      const answer: PinAnswer =
        authorityEpoch === null
          ? { state: "unanswered" }
          : answerOf(artifactId);
      const last = heard.get(artifactId);
      if (
        last?.authorityEpoch === authorityEpoch &&
        sameAnswer(last.answer, answer)
      ) {
        continue;
      }
      heardThrough += 1;
      heard.set(artifactId, {
        authorityEpoch,
        answer,
        seq: heardThrough,
        heardUnder: sources.scope(),
      });
    }
  }

  /** Sends the answers and marks not yet sent under the current record mode. */
  function send(): void {
    const scope = sources.scope();
    if (disposed || scope === null) return;
    if (
      sent?.authorityEpoch !== scope.authorityEpoch ||
      sent.cycle !== scope.cycle
    ) {
      sent = { ...scope, pins: new Map(), marks: new Map() };
    }
    const pins = unsentPins(sent);
    const dispatches = unsentMarks(sent);
    if (pins.length > 0 || dispatches.length > 0) {
      sources.observe({ ...scope, pins, dispatches });
    }
  }

  function unsentPins(to: SentEvidence): LanePinObservation[] {
    for (const artifactId of [...to.pins.keys()]) {
      if (!heard.has(artifactId)) to.pins.delete(artifactId);
    }
    const pins: LanePinObservation[] = [];
    for (const [artifactId, last] of heard) {
      const answer: PinAnswer =
        last.authorityEpoch === to.authorityEpoch
          ? last.answer
          : { state: "unanswered" };
      const key = `${last.seq}:${answer.state}`;
      if (to.pins.get(artifactId) === key) continue;
      to.pins.set(artifactId, key);
      pins.push({
        artifactId,
        seq: last.seq,
        heardUnder: last.heardUnder,
        answer,
      });
    }
    return pins;
  }

  function unsentMarks(to: SentEvidence): LaneDispatchMark[] {
    const dispatches: LaneDispatchMark[] = [];
    for (const { mark } of marks.values()) {
      if (to.marks.get(mark.commandId) === mark.attempt) continue;
      to.marks.set(mark.commandId, mark.attempt);
      dispatches.push(mark);
    }
    return dispatches;
  }

  function flush(): void {
    if (disposed) return;
    hear();
    noteShown();
    noteMovesShown();
    // What was heard last reaches the queue before a release stops hearing
    // the artifact.
    send();
    const releasedHold = releaseSettled();
    if (!releaseVetoPins() && !releasedHold) return;
    hear();
    send();
  }

  function release(commandId: string, hold: EvidenceHold): void {
    holds.delete(commandId);
    marks.delete(commandId);
    sent?.marks.delete(commandId);
    hold.timer?.cancel();
    for (const releaseOne of hold.releases) releaseOne();
  }

  /**
   * Whether the pin shows the write's value, on the artifact and authority
   * the write was made on.
   */
  function showsValue(
    intent: LaneWriteIntent,
    lane: LaneWriteAdmission,
  ): boolean {
    const last = heard.get(intent.artifactId);
    if (
      last === undefined ||
      last.authorityEpoch !== lane.authorityEpoch ||
      lane.identity === null
    ) {
      return false;
    }
    const { answer } = last;
    return (
      answer.state === "live" &&
      sameLaneIdentity(answer.identity, lane.identity) &&
      answerField(intent, answer) === laneWriteTarget(intent)
    );
  }

  /**
   * Notes each marked attempt whose value an answer shows that main heard
   * after the mark, under the record mode still current. An answer heard
   * while none was current, or under an earlier one, shows nothing.
   */
  function noteShown(): void {
    const scope = sources.scope();
    if (scope === null) return;
    for (const marked of marks.values()) {
      const last = heard.get(marked.intent.artifactId);
      if (
        last !== undefined &&
        last.heardUnder?.authorityEpoch === scope.authorityEpoch &&
        last.heardUnder.cycle === scope.cycle &&
        last.seq > marked.mark.observedThrough &&
        showsValue(marked.intent, marked.lane)
      ) {
        marked.shown = true;
      }
    }
  }

  /** Whether the queue may still judge the write. */
  function stillJudged(
    commandId: string,
    hold: EvidenceHold,
    command: CommandRecord<EpicWriteCommandIntent> | undefined,
  ): boolean {
    // Not listed yet: the queue's records have not caught up with it.
    if (command === undefined) return !hold.listed;
    hold.listed = true;
    if (command.state === "pending") return true;
    if (command.state !== "committed" || hold.expired) return false;
    hold.timer ??= sources.scheduler.schedule(COMMITTED_EVIDENCE_MS, () => {
      if (disposed || holds.get(commandId) !== hold) return;
      hold.expired = true;
      flush();
    });
    return true;
  }

  /** `true` when a hold was released. */
  function releaseSettled(): boolean {
    let released = false;
    for (const [commandId, hold] of [...holds]) {
      if (stillJudged(commandId, hold, commandsById.get(commandId))) continue;
      release(commandId, hold);
      released = true;
    }
    return released;
  }

  return {
    begin(intent, baselineIdentity) {
      if (disposed) return null;
      const destinationChain = destinationChainOf(intent);
      if (destinationChain === "unproven") return null;
      const artifactIds = [
        intent.artifactId,
        ...(destinationChain ?? []).map((link) => link.artifactId),
      ];
      const identity = baselineIdentity ?? inheritedIdentity(intent);
      const hold: EvidenceHold = {
        intent,
        authorityEpoch: records.authorityEpoch(),
        identity,
        artifactIds,
        releases: artifactIds.map((artifactId) => records.hold(artifactId)),
        listed: false,
        timer: null,
        expired: false,
        carried: false,
      };
      starting.add(hold);
      // Numbered now, so an attempt sent before the queue's answer arrives
      // is marked after what was already showing.
      hear();
      // Settled once: a late call, after the other or after disposal, is
      // ignored, and each pin is released once.
      return {
        destinationChain,
        identity,
        stamp(commandId) {
          if (!starting.delete(hold)) return;
          holds.set(commandId, hold);
          // The queue forgot what it heard of these artifacts when it
          // admitted the write, so their answers go again.
          for (const artifactId of artifactIds) sent?.pins.delete(artifactId);
          flush();
        },
        cancel() {
          if (!starting.delete(hold)) return;
          for (const releaseOne of hold.releases) releaseOne();
          flush();
        },
      };
    },
    adopt(commandId, intent, authorityEpoch, confirmed) {
      const lane = carriedLaneAdmission(intent);
      // The worker can settle a carried write as it prepares the prefix,
      // before main hears that the prefix was taken.
      const settled =
        (commandsById.get(commandId)?.state ?? "pending") !== "pending";
      if (
        disposed ||
        lane === null ||
        lane.baseline === null ||
        holds.has(commandId) ||
        settled
      ) {
        return false;
      }
      const artifactIds = [
        intent.artifactId,
        ...(lane.destinationChain ?? []).map((link) => link.artifactId),
      ];
      // Held before the hold is known: holding can notify the records'
      // listeners, which flush.
      const releases = artifactIds.map((artifactId) =>
        records.hold(artifactId),
      );
      holds.set(commandId, {
        intent,
        authorityEpoch,
        identity: lane.identity,
        artifactIds,
        releases,
        listed: false,
        timer: null,
        expired: false,
        carried: true,
      });
      carried = [
        ...carried,
        {
          commandId,
          intent,
          lane,
          baseline: lane.baseline.value,
          confirmed,
        },
      ];
      // The queue forgot what it heard of these artifacts as it adopted the
      // write, so their answers go again.
      for (const artifactId of artifactIds) sent?.pins.delete(artifactId);
      flush();
      return true;
    },
    carriedProofs: () => carriedVerdicts(null),
    followCommands(commands) {
      commandsById = new Map(
        commands.map((command) => [command.commandId, command]),
      );
      noteCommittedMoves(commands);
      noteCarriedEnds();
      flush();
    },
    standing: standingOf,
    dispatch(commandId, attempt, intent, lane) {
      const hold = holds.get(commandId);
      // A carried write executes under the authority this session bound it
      // to; its intent keeps the one it was made on.
      const bound = hold?.carried === true ? hold.authorityEpoch : null;
      if (
        disposed ||
        (hold?.carried === true
          ? bound === null ||
            carriedVerdicts(commandId).get(commandId) !== "proven"
          : !passesLastCheck(intent, lane))
      ) {
        return false;
      }
      hear();
      marks.set(commandId, {
        mark: { commandId, attempt, observedThrough: heardThrough },
        intent,
        lane: bound === null ? lane : { ...lane, authorityEpoch: bound },
        shown: false,
        ownAtReply: false,
      });
      send();
      return true;
    },
    applied(commandId, attempt) {
      const marked = marks.get(commandId);
      if (disposed || marked?.mark.attempt !== attempt) return null;
      const sighting: LaneReplySighting = {
        attempt,
        heardUnder: sources.scope(),
        answer:
          records.authorityEpoch() === marked.lane.authorityEpoch
            ? answerOf(marked.intent.artifactId)
            : { state: "unanswered" },
      };
      marked.ownAtReply = sightingShowsOwnArtifact(
        sighting,
        marked.lane.authorityEpoch,
        marked.lane.identity,
      );
      return sighting;
    },
    flush,
    dispose() {
      disposed = true;
      for (const hold of starting) {
        for (const releaseOne of hold.releases) releaseOne();
      }
      starting.clear();
      for (const [commandId, hold] of [...holds]) release(commandId, hold);
      for (const releaseOne of vetoPins.values()) releaseOne();
      vetoPins.clear();
      moveVetoes.dispose();
      heard.clear();
      marks.clear();
    },
  };
}
