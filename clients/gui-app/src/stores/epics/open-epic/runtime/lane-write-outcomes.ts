/**
 * What the write queue settles by itself of a rename, status change or move
 * admitted on an index-lane session, whose server sends no artifact rows for
 * the projection overlay to judge it on, and the facts main judges the rest
 * by. Its evidence is what main sends (`observe-lane-pins`) under the current
 * record mode's authority and cycle: the artifact's row pin as main heard it,
 * raw and numbered in the order main first heard each answer, and a mark for
 * each attempt the transport took.
 *
 * - **Not sent.** A write waits for its turn whatever the evidence says: this
 *   side can be behind the pin. Its request carries every value its field may
 *   show with no peer's edit (`fieldValues`), and main, which holds the pin's
 *   current answer, sends it or ends it.
 * - **May have run.** A write an attempt of which may have run is never ended
 *   as replaced or refused, whatever a pin shows since and however a retry of
 *   it ends: a commit stays one, and an unknown attempt ends by its echo, its
 *   bound or a retry's answer. One that did not run, as the host said or
 *   because it never left, leaves the write as it was before that attempt.
 * - **Ended.** A write that may have landed counts among those values for the
 *   writes of its field behind it, and for one begun in the 30 s after it
 *   ended, until an answer shows it: that one may have started from the field
 *   as it was before.
 * - **Echo:** an answer main first heard after it marked an attempt, under
 *   the record mode the evidence carrying it was sent under, showing that
 *   attempt's target on the artifact it was made on, shows the attempt: a
 *   record of that attempt alone. A shown attempt of unknown outcome commits
 *   to the host it went to, under any record mode or none, whatever is
 *   queued behind it or heard since. A missing, older or mismatched mark
 *   shows nothing, and a retried attempt is shown afresh.
 * - **Expiry:** a write never shown settles as
 *   {@link UNCONFIRMED_WRITE_EXPIRY}, which is never success, 30 s after the
 *   last loss of a reply to it. Nothing else moves that deadline: no retry,
 *   however it waits or ends unsent, and no answer that one did not run. It
 *   ends the write whatever its retry waits for, and one still on its way to
 *   the transport is never sent: main refuses a write that has ended. Two
 *   things put the end off. A retry the transport took waits for its answer.
 *   The person's own Retry, held while the records are not current, waits
 *   until they are and it is taken or fails. A write of unknown outcome that
 *   lost no reply, its replay window over, settles 30 s after it became
 *   unknown.
 * - **Mode change:** evidence main sent under the mode this side held just
 *   before its current one, arriving before any sent under the current one,
 *   was in transit at the change: it may still show an attempt, which settles
 *   that attempt alone. Main stamps evidence with the mode it holds as it
 *   sends, follows this side's modes in order, and the bridge keeps order, so
 *   nothing stamped with that mode can follow evidence stamped with the
 *   current one, and anything stamped with an older mode was sent before main
 *   took the previous one. Both are ignored.
 * A move is refused admission where an earlier move from this device of a
 * link's artifact puts it elsewhere: any still pending, since its request
 * names only the id, or a committed one's veto (`lane-move-vetoes.ts`), which
 * outlasts its command. One made on another artifact than the link names
 * counts unless main's sighting at the reply showed its own artifact: a
 * replacement seen while its request was out may be what it moved. Main
 * checks the destination path against its pins as the request goes out, and
 * abandons the move where they contradict it.
 *
 * A write carried unsent from a replaced pool session keeps its intent, the
 * evidence it was made on, as it was. It executes under the authority this
 * session bound it to as it was adopted, and "its authority" above means that
 * one: the session it came from answered under another, and nothing heard
 * there is heard here.
 */
import type {
  CommandQueue,
  CommandRecord,
  RuntimeEnvironment,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type {
  LaneArtifactIdentity,
  LaneDispatchMark,
  LanePinEvidence,
  LanePinObservation,
  LaneReplySighting,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  laneWriteTarget,
  sameLaneIdentity,
  setsSameLaneField,
  sightingShowsOwnArtifact,
  withConfirmed,
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteIntent,
} from "./epic-write-command";
import { createMoveVetoes } from "./lane-move-vetoes";

const LANE_WRITE_SETTLE_MS = 30_000;

type AdmittedCommand = CommandRecord<
  LaneWriteIntent & { readonly lane: LaneWriteAdmission }
>;

/** The record mode a lane observation must have been heard under. */
export interface LaneRecordScope {
  readonly authorityEpoch: string;
  readonly cycle: number;
}

export interface LaneWriteOutcomeSources {
  readonly environment: RuntimeEnvironment;
  readonly queue: Pick<
    CommandQueue<EpicWriteCommandIntent>,
    "list" | "pending" | "resolveAll" | "subscribe"
  >;
  /** The current state@2 record mode's scope, `null` while none is current. */
  readonly scope: () => LaneRecordScope | null;
  /** The host the command's current attempt was sent to. */
  readonly attemptedHost: (commandId: string) => string | null;
}

export interface LaneWriteOutcomes {
  /** Takes main's evidence in, and settles what it decides. */
  observe(evidence: LanePinEvidence): void;
  /**
   * As a lane write's turn comes: every value its field may show with no
   * peer's edit, which are the one the person started from and those this
   * device's earlier writes of the field may have set. `null` where nobody
   * knows what the person started from, and for any other write.
   */
  fieldValues(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): readonly LaneFieldValue[] | null;
  /**
   * Whether the queue may admit the lane write: a title that is not blank, a
   * status for the artifact's own kind, a move whose path no earlier move
   * from this device changes.
   */
  admit(command: CommandRecord<EpicWriteCommandIntent>): boolean;
  /**
   * A lane write carried unsent from a replaced pool session: it executes
   * under `authorityEpoch`, the authority this session bound it to, for every
   * judgement, guard and reply, never under the one it was made on, which
   * its intent keeps. `confirmed` is its proof's `confirmedTargets`: values
   * its field may hold without a peer's write.
   */
  adopt(
    command: CommandRecord<EpicWriteCommandIntent>,
    authorityEpoch: string,
    confirmed: readonly LaneFieldValue[],
  ): void;
  /**
   * The authority a lane write executes under: its own, or the one this
   * session bound it to when it was carried here. `null` for any other write.
   */
  authorityOf(command: CommandRecord<EpicWriteCommandIntent>): string | null;
  /**
   * The command's current attempt may have run, and its reply is lost: taken
   * before the queue lists the write as unknown or waiting.
   */
  replyLost(command: CommandRecord<EpicWriteCommandIntent>): void;
  /**
   * The command's current attempt is known not to have run, and the write
   * waits to go again: taken before the queue lists it so. What was noted of
   * that attempt is forgotten. One the transport never took was held until
   * the records and the connection are current, unless `dialFailed`.
   */
  didNotRun(
    command: CommandRecord<EpicWriteCommandIntent>,
    dialFailed: boolean,
  ): void;
  /**
   * The host applied the command's current attempt, and main's pin showed
   * `sighting` then: taken before the queue commits it.
   */
  applied(
    command: CommandRecord<EpicWriteCommandIntent>,
    sighting: LaneReplySighting | null,
  ): void;
  /** The record mode may have changed: the one left is noted at once. */
  followRecordMode(): void;
  dispose(): void;
}

type LaneFieldValue = string | number | null;

type LiveAnswer = Extract<LanePinObservation["answer"], { state: "live" }>;

/** What a write's field may show with no peer's edit. */
interface FieldFacts {
  /**
   * What the person started from: the baseline's value, else what the write
   * ahead of it on the field started from. `null` where neither is known.
   */
  readonly start: { readonly value: LaneFieldValue } | null;
  /** The values this device's earlier writes of the field may have set. */
  readonly own: readonly LaneFieldValue[];
}

/** A write that ended committed, or after an attempt that may have run. */
interface EndedWrite {
  readonly command: AdmittedCommand;
  /**
   * Runs while a write begun now may still have started from the field as it
   * was before this one landed: for 30 s, or until an answer shows it.
   */
  timer: RuntimeTimer | null;
}

function isAdmitted(
  command: CommandRecord<EpicWriteCommandIntent>,
): command is AdmittedCommand {
  const { intent } = command;
  return (
    (intent.kind === "rename-artifact" ||
      intent.kind === "update-artifact-status" ||
      intent.kind === "reparent-artifact") &&
    intent.lane !== undefined
  );
}

function heldValue(
  intent: LaneWriteIntent,
  answer: LiveAnswer,
): LaneFieldValue {
  switch (intent.kind) {
    case "rename-artifact":
      return answer.title;
    case "update-artifact-status":
      return answer.status;
    case "reparent-artifact":
      return answer.parentId;
  }
}

function sameScope(
  held: LaneRecordScope | null,
  scope: LaneRecordScope,
): boolean {
  return (
    held !== null &&
    held.authorityEpoch === scope.authorityEpoch &&
    held.cycle === scope.cycle
  );
}

function isWellFormed(command: AdmittedCommand): boolean {
  const { intent } = command;
  switch (intent.kind) {
    case "rename-artifact":
      return intent.title.trim().length > 0;
    case "update-artifact-status":
      return (
        intent.lane.baseline === null ||
        intent.lane.baseline.identity.kind === intent.artifactType
      );
    case "reparent-artifact":
      // Its destination path was checked when the intent was read.
      return true;
  }
}

/** Whether the command is pending with an unknown outcome. */
function isUnknown(command: CommandRecord<EpicWriteCommandIntent>): boolean {
  return command.state === "pending" && command.delivery === "unknown-outcome";
}

export function createLaneWriteOutcomes(
  sources: LaneWriteOutcomeSources,
): LaneWriteOutcomes {
  const { environment, queue } = sources;
  let heardScope: LaneRecordScope | null = null;
  /** Each command's latest attempt main marked as taken by the transport. */
  const marks = new Map<string, LaneDispatchMark>();
  /** When each pending write's deadline is: 30 s after its last lost reply. */
  const deadlines = new Map<string, number>();
  /** The end of each write that its deadline may end now, armed. */
  const expiries = new Map<
    string,
    { readonly endsAtMs: number; readonly timer: RuntimeTimer }
  >();
  /**
   * The writes left to the person since their last lost reply. The queue sends
   * one again only once they press Retry, so each attempt since is that Retry,
   * also where the queue repeats one that did not run.
   */
  const leftToPerson = new Set<string>();
  /** The writes whose Retry is held, until an attempt of it goes further. */
  const heldRetries = new Set<string>();
  /** Each command's attempt an answer has shown. */
  const shown = new Map<string, number>();
  /**
   * The record mode this side held just before its current one, until main
   * sends evidence under the current one.
   */
  let left: LaneRecordScope | null = null;
  /** By command, kept while the queue lists it or its timer runs. */
  const ended = new Map<string, EndedWrite>();
  /**
   * The attempt of each write whose reply main's sighting showed on the
   * artifact it was made on, as main judged that same sighting.
   */
  const ownAtReply = new Map<string, number>();
  /** Each carried write's authority in this session, by its command. */
  const boundAuthority = new Map<string, string>();
  const facts = new Map<string, FieldFacts>();
  // The queue judges a path when it is asked, so an ending veto owes nothing.
  const moveVetoes = createMoveVetoes(environment.scheduler, null);
  let followScheduled: RuntimeTimer | null = null;
  let disposed = false;
  const unsubscribe = queue.subscribe(() => {
    // Taken as the queue publishes the end, before a dismissal can take the
    // write out of the list or the next one's turn comes; it settles nothing.
    noteLeftToPerson();
    noteEnds();
    noteCommittedMoves();
    // The queue publishes inside its own transitions; settling there would
    // resolve, and pump, from inside one.
    followScheduled ??= environment.scheduler.schedule(0, () => {
      followScheduled = null;
      if (!disposed) follow();
    });
  });

  /**
   * Whether main marked this very attempt, and heard `pin` after it. Main
   * marks only an attempt this side sent it.
   */
  function heardAfterDispatch(
    command: AdmittedCommand,
    pin: LanePinObservation,
  ): boolean {
    const mark = marks.get(command.commandId);
    return mark?.attempt === command.attempts && pin.seq > mark.observedThrough;
  }

  /** Whether an answer has shown the command's current attempt. */
  function isShown(command: AdmittedCommand): boolean {
    return shown.get(command.commandId) === command.attempts;
  }

  /** Takes the current record mode, and notes the one it replaces. */
  function refreshScope(): void {
    const scope = sources.scope();
    if (scope !== null && sameScope(heardScope, scope)) return;
    if (heardScope !== null) left = heardScope;
    heardScope = scope;
  }

  /** An attempt of unknown outcome that an answer has shown. */
  function isShownUnknown(command: AdmittedCommand): boolean {
    return isUnknown(command) && isShown(command);
  }

  /** The writes that ended in the last 30 s and no answer has shown since. */
  function unshownEnds(): AdmittedCommand[] {
    return [...ended.values()].flatMap(({ command, timer }) =>
      timer === null ? [] : [command],
    );
  }

  /** Whether `earlier` writes `later`'s field, on its artifact and authority. */
  function writesFieldOf(
    earlier: AdmittedCommand,
    later: AdmittedCommand,
  ): boolean {
    return (
      authorityOf(earlier) === authorityOf(later) &&
      setsSameLaneField(earlier.intent, later.intent)
    );
  }

  /** The writes of `field` issued before it on its artifact and authority. */
  function earlierOfField(field: AdmittedCommand): AdmittedCommand[] {
    const listed = queue.list().filter(isAdmitted);
    const at = listed.findIndex(
      ({ commandId }) => commandId === field.commandId,
    );
    const ahead = at < 0 ? listed : listed.slice(0, at);
    return [
      ...unshownEnds(),
      ...ahead.filter((command) => command.state === "pending"),
    ].filter((command) => writesFieldOf(command, field));
  }

  /** What an admitted write's field may show, as things stand at its enqueue. */
  function factsAtAdmission(command: AdmittedCommand): FieldFacts {
    const { baseline } = command.intent.lane;
    const earlier = earlierOfField(command);
    const previous = earlier.at(-1);
    return {
      start:
        baseline ??
        (previous === undefined
          ? null
          : (facts.get(previous.commandId)?.start ?? null)),
      own: earlier.reduce<readonly LaneFieldValue[]>(
        (values, { commandId, state, intent }) =>
          withConfirmed(values, [
            ...(facts.get(commandId)?.own ?? []),
            // One still pending adds its target as it ends, if it went out.
            ...(state === "pending" ? [] : [laneWriteTarget(intent)]),
          ]),
        [],
      ),
    };
  }

  /**
   * Notes each write that has just ended and may have landed, and gives its
   * value to the writes of its field behind it.
   */
  function noteEnds(): void {
    for (const command of queue.list()) {
      if (
        !isAdmitted(command) ||
        ended.has(command.commandId) ||
        command.state === "pending" ||
        (command.state !== "committed" && command.mayHaveRun !== true)
      ) {
        continue;
      }
      const { commandId } = command;
      const entry: EndedWrite = {
        command,
        timer: isShown(command)
          ? null
          : environment.scheduler.schedule(LANE_WRITE_SETTLE_MS, () => {
              entry.timer = null;
            }),
      };
      ended.set(commandId, entry);
      const values = [
        ...(facts.get(commandId)?.own ?? []),
        laneWriteTarget(command.intent),
      ];
      for (const later of queue.pending()) {
        const held = facts.get(later.commandId);
        if (
          held !== undefined &&
          isAdmitted(later) &&
          writesFieldOf(command, later)
        ) {
          facts.set(later.commandId, {
            start: held.start,
            own: withConfirmed(held.own, values),
          });
        }
      }
    }
  }

  /**
   * Notes each attempt an answer of `evidence` shows: first heard under the
   * record mode `evidence` was sent under, on the artifact the write was made
   * on, under the authority it was admitted under, numbered after main
   * marked that very attempt.
   */
  function noteShown(evidence: LanePinEvidence): void {
    for (const command of [
      ...queue.pending().filter(isAdmitted),
      ...unshownEnds(),
    ]) {
      const { identity } = command.intent.lane;
      if (
        identity === null ||
        authorityOf(command) !== evidence.authorityEpoch ||
        !evidence.pins.some(
          (pin) =>
            sameScope(pin.heardUnder, evidence) &&
            showsAttempt(command, identity, pin),
        )
      ) {
        continue;
      }
      shown.set(command.commandId, command.attempts);
      const entry = ended.get(command.commandId);
      entry?.timer?.cancel();
      if (entry !== undefined) entry.timer = null;
    }
  }

  function showsAttempt(
    command: AdmittedCommand,
    identity: LaneArtifactIdentity,
    pin: LanePinObservation,
  ): boolean {
    const { answer } = pin;
    return (
      pin.artifactId === command.intent.artifactId &&
      answer.state === "live" &&
      sameLaneIdentity(identity, answer.identity) &&
      laneWriteTarget(command.intent) === heldValue(command.intent, answer) &&
      heardAfterDispatch(command, pin)
    );
  }

  /**
   * Whether an earlier move from this device on the same authority puts
   * `link`'s artifact under another parent: any still pending, whichever
   * artifact holds the id when its request lands, or the latest committed
   * one's veto. A pending move cannot undo a committed one until it commits
   * too.
   */
  function earlierMovesConflict(
    command: AdmittedCommand,
    link: LaneChainLink,
  ): boolean {
    const authorityEpoch = authorityOf(command);
    for (const earlier of queue.list()) {
      if (earlier.commandId === command.commandId) break;
      if (
        isAdmitted(earlier) &&
        earlier.state === "pending" &&
        earlier.intent.kind === "reparent-artifact" &&
        earlier.intent.artifactId === link.artifactId &&
        authorityOf(earlier) === authorityEpoch &&
        earlier.intent.parentId !== link.parentId
      ) {
        return true;
      }
    }
    return moveVetoes.conflicts(authorityEpoch, link);
  }

  /** The authority the write executes under; see `LaneWriteOutcomes.adopt`. */
  function authorityOf(command: AdmittedCommand): string {
    return (
      boundAuthority.get(command.commandId) ??
      command.intent.lane.authorityEpoch
    );
  }

  /**
   * Whether an earlier move from this device puts a link of the move's
   * destination path under another parent, which the rows may not show yet.
   * Every earlier move is known when the move is admitted, so this is judged
   * then, and a later dismissal of that move from the queue's history
   * cannot hide it.
   */
  function conflictsWithEarlierMove(command: AdmittedCommand): boolean {
    const path = command.intent.lane.destinationChain;
    return (
      path !== null && path.some((link) => earlierMovesConflict(command, link))
    );
  }

  /**
   * Commits every unknown attempt an answer has shown, on any authority and
   * while no mode is current too.
   */
  function settleShown(): void {
    const resolutions = queue
      .list()
      .filter(isAdmitted)
      .filter(isShownUnknown)
      .flatMap(({ commandId }) => {
        const hostId = sources.attemptedHost(commandId);
        return hostId === null
          ? []
          : [
              {
                commandId,
                resolution: {
                  kind: "committed",
                  hostId,
                  entityVersion: null,
                } as const,
              },
            ];
      });
    if (resolutions.length > 0) queue.resolveAll(resolutions);
  }

  /** Takes each move the queue has just committed as a path veto. */
  function noteCommittedMoves(): void {
    const listed = queue.list();
    moveVetoes.follow(listed.map((command) => command.commandId));
    for (const command of listed) {
      if (
        !isAdmitted(command) ||
        command.intent.kind !== "reparent-artifact" ||
        command.state !== "committed" ||
        moveVetoes.has(command.commandId)
      ) {
        continue;
      }
      const { commandId, attempts, intent } = command;
      const mark = marks.get(commandId);
      moveVetoes.take(commandId, {
        artifactId: intent.artifactId,
        authorityEpoch: authorityOf(command),
        identity: intent.lane.identity,
        parentId: intent.parentId,
        observedThrough:
          mark?.attempt === attempts ? mark.observedThrough : null,
        ownAtReply: ownAtReply.get(commandId) === attempts,
        shown: isShown(command),
      });
    }
  }

  /**
   * Notes each veto whose move an answer of `evidence` shows: first heard
   * under the record mode `evidence` was sent under, after the move's mark,
   * with its parent on the artifact it was made on.
   */
  function noteMovesShown(evidence: LanePinEvidence): void {
    for (const veto of moveVetoes.standing()) {
      const { identity, observedThrough } = veto;
      if (
        veto.shown ||
        identity === null ||
        observedThrough === null ||
        veto.authorityEpoch !== evidence.authorityEpoch
      ) {
        continue;
      }
      veto.shown = evidence.pins.some(
        ({ artifactId, seq, heardUnder, answer }) =>
          artifactId === veto.artifactId &&
          seq > observedThrough &&
          sameScope(heardUnder, evidence) &&
          answer.state === "live" &&
          sameLaneIdentity(answer.identity, identity) &&
          answer.parentId === veto.parentId,
      );
    }
  }

  /** Notes each write that now waits for the person to decide on it. */
  function noteLeftToPerson(): void {
    for (const command of queue.pending()) {
      if (!isAdmitted(command) || !isUnknown(command)) continue;
      leftToPerson.add(command.commandId);
      heldRetries.delete(command.commandId);
    }
  }

  /** Whether the write's deadline ends it as it stands. */
  function endsAtDeadline(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): boolean {
    const { commandId, state, delivery, attempts } = command;
    if (isUnknown(command)) return true;
    if (
      state !== "pending" ||
      !deadlines.has(commandId) ||
      heldRetries.has(commandId)
    ) {
      return false;
    }
    const isTaken =
      delivery === "sending" && marks.get(commandId)?.attempt === attempts;
    return !isTaken;
  }

  function armExpiry(commandId: string): void {
    const armed = expiries.get(commandId);
    const now = environment.clock.now();
    const endsAtMs =
      deadlines.get(commandId) ?? armed?.endsAtMs ?? now + LANE_WRITE_SETTLE_MS;
    if (armed?.endsAtMs === endsAtMs) return;
    armed?.timer.cancel();
    const leftMs = Math.max(0, endsAtMs - now);
    const timer = environment.scheduler.schedule(leftMs, () => {
      if (disposed || expiries.get(commandId)?.timer !== timer) return;
      expiries.delete(commandId);
      const current = queue
        .list()
        .find((candidate) => candidate.commandId === commandId);
      if (current === undefined || !endsAtDeadline(current)) return;
      queue.resolveAll([
        {
          commandId,
          resolution: {
            kind: "superseded",
            observedAtMs: environment.clock.now(),
            via: UNCONFIRMED_WRITE_EXPIRY,
          },
        },
      ]);
    });
    expiries.set(commandId, { endsAtMs, timer });
  }

  /** Forgets attempts, marks, deadlines and facts the queue has moved past. */
  function forgetSettled(): void {
    const listed = new Map(
      queue.list().map((command) => [command.commandId, command]),
    );
    for (const [commandId, { timer }] of [...ended]) {
      if (timer === null && !listed.has(commandId)) ended.delete(commandId);
    }
    for (const commandId of [
      ...marks.keys(),
      ...shown.keys(),
      ...deadlines.keys(),
      ...leftToPerson,
      ...facts.keys(),
    ]) {
      if (listed.get(commandId)?.state === "pending") continue;
      deadlines.delete(commandId);
      leftToPerson.delete(commandId);
      heldRetries.delete(commandId);
      // An answer may still show a write that ended a moment ago, and one
      // begun meanwhile takes its values.
      if ((ended.get(commandId)?.timer ?? null) !== null) continue;
      marks.delete(commandId);
      shown.delete(commandId);
      facts.delete(commandId);
    }
    for (const [commandId, { timer }] of [...expiries]) {
      const command = listed.get(commandId);
      if (command !== undefined && endsAtDeadline(command)) continue;
      timer.cancel();
      expiries.delete(commandId);
    }
    for (const commandId of [...ownAtReply.keys(), ...boundAuthority.keys()]) {
      if (listed.has(commandId) || ended.has(commandId)) continue;
      ownAtReply.delete(commandId);
      boundAuthority.delete(commandId);
    }
  }

  /** Brings attempts and deadlines up to the queue. */
  function follow(): void {
    forgetSettled();
    for (const command of queue.list()) {
      if (isAdmitted(command) && endsAtDeadline(command)) {
        armExpiry(command.commandId);
      }
    }
    settleShown();
  }

  return {
    observe(evidence) {
      if (disposed) return;
      refreshScope();
      if (sameScope(heardScope, evidence)) {
        left = null;
      } else if (!sameScope(left, evidence)) {
        // Sent under an older mode, or under the one left after main had sent
        // under the current one: no ordered delivery yields either.
        return;
      }
      for (const mark of evidence.dispatches) {
        const known = marks.get(mark.commandId);
        if (known === undefined || known.attempt <= mark.attempt) {
          marks.set(mark.commandId, mark);
        }
      }
      noteShown(evidence);
      noteMovesShown(evidence);
      settleShown();
    },
    fieldValues(command) {
      const held = facts.get(command.commandId);
      return held === undefined || held.start === null
        ? null
        : withConfirmed([held.start.value], held.own);
    },
    admit(command) {
      if (
        !isAdmitted(command) ||
        !isWellFormed(command) ||
        conflictsWithEarlierMove(command)
      ) {
        return false;
      }
      facts.set(command.commandId, factsAtAdmission(command));
      return true;
    },
    adopt(command, authorityEpoch, confirmed) {
      if (!isAdmitted(command)) return;
      boundAuthority.set(command.commandId, authorityEpoch);
      facts.set(command.commandId, {
        start: command.intent.lane.baseline,
        own: confirmed,
      });
    },
    authorityOf: (command) =>
      isAdmitted(command) ? authorityOf(command) : null,
    replyLost({ commandId }) {
      leftToPerson.delete(commandId);
      heldRetries.delete(commandId);
      deadlines.set(commandId, environment.clock.now() + LANE_WRITE_SETTLE_MS);
    },
    didNotRun({ commandId, attempts }, dialFailed) {
      const wasTaken = marks.get(commandId)?.attempt === attempts;
      if (!wasTaken && !dialFailed && leftToPerson.has(commandId)) {
        heldRetries.add(commandId);
      } else {
        heldRetries.delete(commandId);
      }
      if (!wasTaken) return;
      marks.delete(commandId);
      if (shown.get(commandId) === attempts) shown.delete(commandId);
    },
    applied(command, sighting) {
      if (!isAdmitted(command)) return;
      if (
        sighting?.attempt === command.attempts &&
        sightingShowsOwnArtifact(
          sighting,
          authorityOf(command),
          command.intent.lane.identity,
        )
      ) {
        ownAtReply.set(command.commandId, command.attempts);
      } else {
        ownAtReply.delete(command.commandId);
      }
    },
    followRecordMode() {
      if (!disposed) refreshScope();
    },
    dispose() {
      disposed = true;
      unsubscribe();
      followScheduled?.cancel();
      for (const { timer } of expiries.values()) timer.cancel();
      for (const { timer } of ended.values()) timer?.cancel();
      moveVetoes.dispose();
      expiries.clear();
      deadlines.clear();
      ended.clear();
      marks.clear();
    },
  };
}
