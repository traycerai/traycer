/**
 * How the write queue settles a rename, status change or move admitted on an
 * index-lane session, whose server sends no artifact rows for the projection
 * overlay to judge it on. Its evidence is what main sends
 * (`observe-lane-pins`) under the current record mode's authority and cycle:
 * the artifact's row pin as main heard it, raw and numbered in the order main
 * first heard each answer, and a mark for each attempt main handed to the
 * transport. Nothing else decides.
 *
 * The rules are the projection overlay's chain rule, per field of one
 * artifact under one authority, with what the queue alone knows about each
 * attempt:
 * - **Sending** means the request went to main on this attempt. A command the
 *   queue has marked sending is still unsent at its guard, and an attempt
 *   refused before the request went out, or retried, is unsent again.
 * - **Anchors** of a write are the baselines of that write and of every
 *   earlier write of its chain, and the target of every write of its chain
 *   being sent, of unknown outcome, or committed, each only for the artifact
 *   it was made on: another artifact once under the same id anchors nothing.
 *   A pin at an anchor supersedes nothing.
 * - **Superseded:** the artifact deleted, another artifact under its id, or a
 *   pin off every anchor of a write once a baseline at or before it has shown
 *   a value of its artifact, settles it unless it is being sent or an answer
 *   has shown its attempt; a write being sent is judged again once it
 *   settles. A write whose intent names no artifact is judged on a deletion
 *   alone, and an id the lane does not know decides nothing.
 * - **Echo:** an answer main first heard after it marked an attempt, under
 *   the record mode the evidence carrying it was sent under, showing that
 *   attempt's target on the artifact it was made on, shows the attempt: a
 *   record of that attempt alone. A shown attempt of unknown outcome commits
 *   to the host it went to, under any record mode or none, whatever is
 *   queued behind it or heard since. A missing, older or mismatched mark
 *   shows nothing, and a retried attempt is shown afresh.
 * - **Expiry:** an unknown attempt never shown settles 30 s after it became
 *   unknown as {@link UNCONFIRMED_WRITE_EXPIRY}, which is never success; a
 *   retry ends that bound. A chain whose writes are all committed stops being
 *   judged, from 30 s after the last of them committed, on the authority it
 *   was admitted under whatever mode is current. Once an answer shows the
 *   attempt of its last write, the writes made on that write's artifact stop
 *   at once, and any on another artifact once under its id stay judged.
 * - **Handoff:** answers sent under another record mode judge nothing.
 *   Evidence main sent under the mode this side held just before its current
 *   one, arriving before any sent under the current one, was in transit at
 *   the handoff: it may still show an attempt, which settles that attempt
 *   alone. Main stamps evidence with the mode it holds as it sends, follows
 *   this side's modes in order, and the bridge keeps order, so nothing
 *   stamped with that mode can follow evidence stamped with the current one,
 *   and anything stamped with an older mode was sent before main took the
 *   previous one. Both are ignored.
 * A write is checked again at its send guard, so evidence already received
 * stops a stale write before its request goes out, and a move is abandoned
 * there once evidence contradicts a link of its destination path. A move is
 * refused admission where an earlier move from this device of a link's
 * artifact puts it elsewhere: any still pending, since its request names only
 * the id, or a committed one's veto (`lane-move-vetoes.ts`), which outlasts
 * its command. One made on another artifact than the link names counts
 * unless main's sighting at the reply showed its own artifact: a replacement
 * seen while its request was out may be what it moved. Main
 * checks once more as the request goes out. What was heard of an artifact is
 * forgotten when a write naming it is admitted, since nothing was heard of it
 * while no write named it, and until main's answer arrives nothing decides.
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
  CommandResolution,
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
  sameLaneIdentity,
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
    "list" | "resolveAll" | "subscribe"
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
   * At the send guard, before the request goes out: `null` to send it, or
   * the resolution it settles with instead.
   */
  beforeSend(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): CommandResolution | null;
  /**
   * Whether the queue may admit the lane write: a title that is not blank, a
   * status for the artifact's own kind, a move whose path no earlier move
   * from this device changes. Admitting it forgets what was
   * heard of the artifacts it names, and main sends their current answers
   * after the admission.
   */
  admit(command: CommandRecord<EpicWriteCommandIntent>): boolean;
  /**
   * A lane write carried unsent from a replaced pool session: it executes
   * under `authorityEpoch`, the authority this session bound it to, for every
   * judgement, guard and reply, never under the one it was made on, which
   * its intent keeps. Nothing heard before is judged against it. `confirmed`
   * is its proof's `confirmedTargets`: values its field may hold without a
   * peer's write.
   */
  adopt(
    command: CommandRecord<EpicWriteCommandIntent>,
    authorityEpoch: string,
    confirmed: readonly (string | number | null)[],
  ): void;
  /**
   * An earlier write of a lane write's field committed: `values`, its target
   * and the values it was confirmed on, join the write's confirmed values, so
   * they hold after the earlier write leaves the queue. The write keeps the
   * authority it executes under.
   */
  confirm(commandId: string, values: readonly (string | number | null)[]): void;
  /**
   * The authority a lane write executes under: its own, or the one this
   * session bound it to when it was carried here. `null` for any other write.
   */
  authorityOf(command: CommandRecord<EpicWriteCommandIntent>): string | null;
  /** The command's current attempt went to main. */
  sent(command: CommandRecord<EpicWriteCommandIntent>): void;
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

type Phase = "unsent" | "sending" | "unknown" | "committed";

type PinAnswer = LanePinObservation["answer"];

interface Judgement {
  readonly superseded: readonly AdmittedCommand[];
  readonly echoed: readonly AdmittedCommand[];
  /** The pin shows the committed chain's last value: it is judged no more. */
  readonly finished: readonly AdmittedCommand[];
}

const NO_JUDGEMENT: Judgement = { superseded: [], echoed: [], finished: [] };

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

function targetOf(intent: LaneWriteIntent): string | number | null {
  switch (intent.kind) {
    case "rename-artifact":
      return intent.title;
    case "update-artifact-status":
      return intent.status;
    case "reparent-artifact":
      return intent.parentId;
  }
}

type LiveAnswer = Extract<PinAnswer, { state: "live" }>;

function heldValue(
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

/** A value a write may hold without a peer's write, on the artifact it is of. */
interface LaneAnchor {
  readonly identity: LaneArtifactIdentity | null;
  readonly value: string | number | null;
}

function isAnchored(
  anchors: readonly LaneAnchor[],
  identity: LaneArtifactIdentity,
  value: string | number | null,
): boolean {
  return anchors.some(
    (anchor) =>
      anchor.identity !== null &&
      sameLaneIdentity(anchor.identity, identity) &&
      anchor.value === value,
  );
}

function chainKeyOf(command: AdmittedCommand): string {
  return JSON.stringify([command.intent.kind, command.intent.artifactId]);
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

/** The artifacts whose pins the write is judged on. */
function namedBy(command: AdmittedCommand): readonly string[] {
  const { artifactId, lane } = command.intent;
  return [
    artifactId,
    ...(lane.destinationChain ?? []).map((link) => link.artifactId),
  ];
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

/** Whether the command is still pending on this attempt. */
function isPendingAttempt(
  command: CommandRecord<EpicWriteCommandIntent> | undefined,
  attempt: number,
): command is CommandRecord<EpicWriteCommandIntent> {
  return command?.state === "pending" && command.attempts === attempt;
}

/** Whether this attempt of the command is pending with an unknown outcome. */
function isUnknownAttempt(
  command: CommandRecord<EpicWriteCommandIntent> | undefined,
  attempt: number,
): boolean {
  return (
    isPendingAttempt(command, attempt) && command.delivery === "unknown-outcome"
  );
}

export function createLaneWriteOutcomes(
  sources: LaneWriteOutcomeSources,
): LaneWriteOutcomes {
  const { environment, queue } = sources;
  let heardScope: LaneRecordScope | null = null;
  /** Each named artifact's current answer, under the current record mode. */
  const heard = new Map<string, PinAnswer>();
  /** Each command's attempt that went to main. */
  const sentAttempts = new Map<string, number>();
  /** Each command's latest attempt main marked as handed to the transport. */
  const marks = new Map<string, LaneDispatchMark>();
  /** Each unknown attempt's bound. */
  const expiries = new Map<
    string,
    { readonly attempt: number; readonly timer: RuntimeTimer }
  >();
  /** Each command's attempt an answer has shown. */
  const shown = new Map<string, number>();
  /**
   * The record mode this side held just before its current one, until main
   * sends evidence under the current one.
   */
  let left: LaneRecordScope | null = null;
  /** Committed chains no longer judged, by their last write's id. */
  const finished = new Set<string>();
  /**
   * The attempt of each write whose reply main's sighting showed on the
   * artifact it was made on, as main judged that same sighting.
   */
  const ownAtReply = new Map<string, number>();
  /** Each carried write's authority in this session, by its command. */
  const boundAuthority = new Map<string, string>();
  /**
   * The targets earlier writes of a write's field committed, by its command:
   * a carried write's before it was carried, and any lane write's since
   * (`confirm`). Each anchors its chain as its baseline does.
   */
  const confirmedOf = new Map<string, readonly (string | number | null)[]>();
  // The queue judges a path when it is asked, so an ending veto owes nothing.
  const moveVetoes = createMoveVetoes(environment.scheduler, null);
  const chainTimers = new Map<string, RuntimeTimer>();
  let followScheduled: RuntimeTimer | null = null;
  let disposed = false;
  const unsubscribe = queue.subscribe(() => {
    // Taken as the queue publishes the commit, before a dismissal can take
    // the move out of the list; it settles nothing.
    noteCommittedMoves();
    // The queue publishes inside its own transitions; judging there would
    // resolve, and pump, from inside one.
    followScheduled ??= environment.scheduler.schedule(0, () => {
      followScheduled = null;
      if (!disposed) follow();
    });
  });

  function phaseOf(command: AdmittedCommand): Phase {
    if (command.state === "committed") return "committed";
    if (command.delivery === "unknown-outcome") return "unknown";
    return command.delivery === "sending" &&
      sentAttempts.get(command.commandId) === command.attempts
      ? "sending"
      : "unsent";
  }

  /** A committed write too: a later peer value supersedes it. */
  function isSettleable(command: AdmittedCommand): boolean {
    return phaseOf(command) !== "sending";
  }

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

  /**
   * Forgets what was heard under any other record mode than the current
   * one, and notes the one left; `true` when what is held was heard under
   * the current one.
   */
  function refreshScope(): boolean {
    const scope = sources.scope();
    if (scope !== null && sameScope(heardScope, scope)) return true;
    if (heardScope !== null) left = heardScope;
    heard.clear();
    heardScope = scope;
    return false;
  }

  /**
   * The commands still judged, by chain, in issue order: only those admitted
   * on the authority the current record mode answers for, so evidence from a
   * later authority never settles an earlier one's write.
   */
  function chains(): Map<string, AdmittedCommand[]> {
    return chainsOn(sources.scope()?.authorityEpoch);
  }

  function chainsOn(
    authorityEpoch: string | undefined,
  ): Map<string, AdmittedCommand[]> {
    const byChain = new Map<string, AdmittedCommand[]>();
    for (const command of queue.list()) {
      if (!isAdmitted(command) || finished.has(command.commandId)) continue;
      if (command.state !== "pending" && command.state !== "committed") {
        continue;
      }
      if (authorityOf(command) !== authorityEpoch) continue;
      const key = chainKeyOf(command);
      byChain.set(key, [...(byChain.get(key) ?? []), command]);
    }
    return byChain;
  }

  function judge(chain: readonly AdmittedCommand[]): Judgement {
    const first = chain.at(0);
    if (first === undefined) return NO_JUDGEMENT;
    const ended = endedBy(chain);
    if (ended.length > 0) {
      const rest = judge(chain.filter((command) => !ended.includes(command)));
      return { ...rest, finished: [...ended, ...rest.finished] };
    }
    const shownUnknown = chain.filter(isShownUnknown);
    const answer = refreshScope()
      ? heard.get(first.intent.artifactId)
      : undefined;
    if (answer?.state === "live") return judgeLive(first, chain, answer);
    // A deletion settles every write but those an answer has shown.
    const superseded =
      answer?.state === "deleted"
        ? chain.filter((command) => isSettleable(command) && !isShown(command))
        : [];
    return { ...NO_JUDGEMENT, superseded, echoed: shownUnknown };
  }

  /** An attempt of unknown outcome that an answer has shown. */
  function isShownUnknown(command: AdmittedCommand): boolean {
    return phaseOf(command) === "unknown" && isShown(command);
  }

  /**
   * Each write judged on its own anchors: the baselines up to it, the
   * targets a carried write's earlier writes committed before it was carried,
   * and the target of every write of the chain that went out, each only for
   * the artifact it was made on. A shown attempt of unknown outcome commits.
   */
  function judgeLive(
    first: AdmittedCommand,
    chain: readonly AdmittedCommand[],
    answer: LiveAnswer,
  ): Judgement {
    const value = heldValue(first.intent, answer);
    // A write naming no artifact anchors nothing with its target.
    const anchors: LaneAnchor[] = chain.flatMap((command) =>
      phaseOf(command) === "unsent"
        ? []
        : [
            {
              identity: command.intent.lane.identity,
              value: targetOf(command.intent),
            },
          ],
    );
    const superseded: AdmittedCommand[] = [];
    const echoed: AdmittedCommand[] = [];
    /** The artifacts a baseline at or before the write has shown a value of. */
    const witnessed: LaneArtifactIdentity[] = [];
    for (const command of chain) {
      const { baseline, identity } = command.intent.lane;
      if (baseline !== null) {
        anchors.push(baseline);
        witnessed.push(baseline.identity);
      }
      for (const confirmed of confirmedOf.get(command.commandId) ?? []) {
        anchors.push({ identity, value: confirmed });
      }
      if (isShownUnknown(command)) {
        echoed.push(command);
        continue;
      }
      if (isShown(command) || identity === null || !isSettleable(command)) {
        continue;
      }
      // A value says nothing of a peer until a baseline has shown what the
      // write's artifact held.
      const valueKnown = witnessed.some((known) =>
        sameLaneIdentity(known, identity),
      );
      if (
        !sameLaneIdentity(identity, answer.identity) ||
        (valueKnown && !isAnchored(anchors, identity, value))
      ) {
        superseded.push(command);
      }
    }
    return { superseded, echoed, finished: [] };
  }

  /**
   * The writes a chain's end settles once an answer has shown the attempt of
   * its last write, with every write committed: those made on that write's
   * artifact, and those naming none. A write on another artifact once under
   * the same id stays judged.
   */
  function endedBy(chain: readonly AdmittedCommand[]): AdmittedCommand[] {
    const tail = chain.at(-1);
    const identity = tail?.intent.lane.identity ?? null;
    if (
      tail === undefined ||
      identity === null ||
      !isShown(tail) ||
      chain.some((command) => command.state !== "committed")
    ) {
      return [];
    }
    return chain.filter((command) => madeOn(command, identity));
  }

  /**
   * Notes each attempt an answer of `evidence` shows: first heard under the
   * record mode `evidence` was sent under, on the artifact the write was made
   * on, under the authority it was admitted under, numbered after main
   * marked that very attempt.
   */
  function noteShown(evidence: LanePinEvidence): void {
    for (const chain of chainsOn(evidence.authorityEpoch).values()) {
      for (const command of chain) {
        const { identity } = command.intent.lane;
        if (
          identity !== null &&
          evidence.pins.some(
            (pin) =>
              sameScope(pin.heardUnder, evidence) &&
              showsAttempt(command, identity, pin),
          )
        ) {
          shown.set(command.commandId, command.attempts);
        }
      }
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
      targetOf(command.intent) === heldValue(command.intent, answer) &&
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

  /** Whether the write was made on `identity`, or on no artifact known. */
  function madeOn(
    command: AdmittedCommand,
    identity: LaneArtifactIdentity,
  ): boolean {
    const own = command.intent.lane.identity;
    return own === null || sameLaneIdentity(own, identity);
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

  /** Whether evidence heard contradicts a link of the move's destination path. */
  function contradictsPath(command: AdmittedCommand): boolean {
    const path = command.intent.lane.destinationChain;
    if (path === null || !refreshScope()) return false;
    return path.some(heardContradicts);
  }

  function heardContradicts(link: LaneChainLink): boolean {
    const answer = heard.get(link.artifactId);
    if (answer === undefined || answer.state === "unanswered") return false;
    return (
      answer.state !== "live" ||
      !sameLaneIdentity(answer.identity, link.identity) ||
      answer.parentId !== link.parentId
    );
  }

  /** Settles every judgement's writes in one batch, each write once. */
  function settle(judgements: readonly Judgement[]): void {
    const now = environment.clock.now();
    const resolutions = new Map<string, CommandResolution>();
    for (const { superseded, echoed, finished: done } of judgements) {
      for (const command of done) finished.add(command.commandId);
      for (const command of echoed) {
        const hostId = sources.attemptedHost(command.commandId);
        if (hostId === null || resolutions.has(command.commandId)) continue;
        resolutions.set(command.commandId, {
          kind: "committed",
          hostId,
          entityVersion: null,
        });
      }
      for (const command of superseded) {
        if (resolutions.has(command.commandId)) continue;
        resolutions.set(command.commandId, {
          kind: "superseded",
          observedAtMs: now,
          via: "authoritative-projection",
        });
      }
    }
    if (resolutions.size > 0) {
      queue.resolveAll(
        [...resolutions].map(([commandId, resolution]) => ({
          commandId,
          resolution,
        })),
      );
    }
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

  /** Every chain still judged, on whichever authority it was admitted under. */
  function everyChain(): AdmittedCommand[][] {
    const authorities = new Set(
      queue.list().filter(isAdmitted).map(authorityOf),
    );
    return [...authorities].flatMap((authorityEpoch) => [
      ...chainsOn(authorityEpoch).values(),
    ]);
  }

  /**
   * Every chain under the current record mode, after the attempts an answer
   * has shown on any authority: a shown attempt settles while no mode is
   * current too.
   */
  function judgeAll(): Judgement[] {
    const shownUnknown = queue
      .list()
      .filter(isAdmitted)
      .filter((command) => !finished.has(command.commandId))
      .filter(isShownUnknown);
    return [
      { ...NO_JUDGEMENT, echoed: shownUnknown },
      ...[...chains().values()].map(judge),
    ];
  }

  function armExpiry(command: AdmittedCommand): void {
    const armed = expiries.get(command.commandId);
    if (armed?.attempt === command.attempts) return;
    armed?.timer.cancel();
    const { commandId, attempts } = command;
    const timer = environment.scheduler.schedule(LANE_WRITE_SETTLE_MS, () => {
      if (disposed || expiries.get(commandId)?.timer !== timer) return;
      expiries.delete(commandId);
      const current = queue
        .list()
        .find((candidate) => candidate.commandId === commandId);
      if (!isUnknownAttempt(current, attempts)) return;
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
    expiries.set(commandId, { attempt: attempts, timer });
  }

  /** A chain whose writes are all committed is judged for one more bound. */
  function armChainEnd(chain: readonly AdmittedCommand[]): void {
    const tail = chain.at(-1);
    if (tail === undefined || chainTimers.has(tail.commandId)) return;
    const ids = chain.map((command) => command.commandId);
    const timer = environment.scheduler.schedule(LANE_WRITE_SETTLE_MS, () => {
      chainTimers.delete(tail.commandId);
      if (disposed) return;
      const current = chainsOn(authorityOf(tail)).get(chainKeyOf(tail)) ?? [];
      if (
        current.at(-1)?.commandId !== tail.commandId ||
        current.some((command) => command.state !== "committed")
      ) {
        return;
      }
      for (const id of ids) finished.add(id);
    });
    chainTimers.set(tail.commandId, timer);
  }

  /** Forgets attempts, marks, bounds and chains the queue has moved past. */
  function forgetSettled(): void {
    const listed = new Map(
      queue.list().map((command) => [command.commandId, command]),
    );
    for (const [commandId, attempt] of [...sentAttempts]) {
      const command = listed.get(commandId);
      const stillSent =
        isPendingAttempt(command, attempt) &&
        (command.delivery === "sending" ||
          command.delivery === "unknown-outcome");
      if (!stillSent) sentAttempts.delete(commandId);
    }
    // A committed write keeps its mark and what was shown of it: its chain
    // ends on an answer shown after that mark.
    for (const commandId of [...marks.keys(), ...shown.keys()]) {
      const state = listed.get(commandId)?.state;
      if (state !== "pending" && state !== "committed") {
        marks.delete(commandId);
        shown.delete(commandId);
      }
    }
    for (const [commandId, armed] of [...expiries]) {
      if (!isUnknownAttempt(listed.get(commandId), armed.attempt)) {
        armed.timer.cancel();
        expiries.delete(commandId);
      }
    }
    for (const commandId of [
      ...finished,
      ...ownAtReply.keys(),
      ...boundAuthority.keys(),
      ...confirmedOf.keys(),
    ]) {
      if (!listed.has(commandId)) {
        finished.delete(commandId);
        ownAtReply.delete(commandId);
        boundAuthority.delete(commandId);
        confirmedOf.delete(commandId);
      }
    }
  }

  /** Brings attempts, bounds and chains up to the queue, then judges. */
  function follow(): void {
    forgetSettled();
    for (const command of queue.list()) {
      if (isAdmitted(command) && phaseOf(command) === "unknown") {
        armExpiry(command);
      }
    }
    const judged = chains();
    const named = new Set(
      [...judged.values()].flatMap((chain) => chain.flatMap(namedBy)),
    );
    for (const artifactId of [...heard.keys()]) {
      if (!named.has(artifactId)) heard.delete(artifactId);
    }
    // Bounded on each chain's own authority, whatever mode is current.
    for (const chain of everyChain()) {
      if (chain.every((command) => command.state === "committed")) {
        armChainEnd(chain);
      }
    }
    settle(judgeAll());
  }

  return {
    observe(evidence) {
      if (disposed) return;
      refreshScope();
      const current = sameScope(heardScope, evidence);
      if (current) {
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
      // Only answers under the current mode judge; one in transit at the
      // handoff shows an attempt and nothing more.
      if (current) {
        for (const { artifactId, answer } of evidence.pins) {
          heard.set(artifactId, answer);
        }
      }
      settle(judgeAll());
    },
    beforeSend(command) {
      if (!isAdmitted(command)) return null;
      if (contradictsPath(command)) return { kind: "abandoned" };
      const { superseded } = judge(chains().get(chainKeyOf(command)) ?? []);
      if (!superseded.some((other) => other.commandId === command.commandId)) {
        return null;
      }
      // One batch with the rest of its chain. The queue ignores the verdict
      // returned below for a command this has already settled.
      settle([{ ...NO_JUDGEMENT, superseded }]);
      return {
        kind: "superseded",
        observedAtMs: environment.clock.now(),
        via: "authoritative-projection",
      };
    },
    admit(command) {
      if (
        !isAdmitted(command) ||
        !isWellFormed(command) ||
        conflictsWithEarlierMove(command)
      ) {
        return false;
      }
      for (const artifactId of namedBy(command)) heard.delete(artifactId);
      return true;
    },
    adopt(command, authorityEpoch, confirmed) {
      if (!isAdmitted(command)) return;
      boundAuthority.set(command.commandId, authorityEpoch);
      confirmedOf.set(command.commandId, confirmed);
      for (const artifactId of namedBy(command)) heard.delete(artifactId);
    },
    confirm(commandId, values) {
      confirmedOf.set(
        commandId,
        withConfirmed(confirmedOf.get(commandId) ?? [], values),
      );
    },
    authorityOf: (command) =>
      isAdmitted(command) ? authorityOf(command) : null,
    sent(command) {
      if (isAdmitted(command)) {
        sentAttempts.set(command.commandId, command.attempts);
      }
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
      for (const timer of chainTimers.values()) timer.cancel();
      moveVetoes.dispose();
      expiries.clear();
      chainTimers.clear();
      heard.clear();
      marks.clear();
    },
  };
}
