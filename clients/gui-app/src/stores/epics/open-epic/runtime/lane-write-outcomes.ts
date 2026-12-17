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
 *   pin off every anchor of a write settles it unless it is being sent; a
 *   write being sent is judged again once it settles. A write with no
 *   baseline at or before it is judged on a deletion alone, and an id the
 *   lane does not know decides nothing.
 * - **Echo:** an answer equal to an unknown attempt's target, on the same
 *   artifact, commits that attempt to the host it went to, whatever is queued
 *   behind it, once main has marked that very attempt and numbered the answer
 *   after the mark. A missing, older or mismatched mark confirms nothing.
 * - **Expiry:** an unknown attempt with no echo settles 30 s after it became
 *   unknown as {@link UNCONFIRMED_WRITE_EXPIRY}, which is never success; a
 *   retry ends that bound. A chain whose writes are all committed stops being
 *   judged once the pin shows its last value, or 30 s after the last of them
 *   committed. An earlier answer main sends again as a committed write's
 *   echo, after a new record mode, may end that write's chain and decides
 *   nothing else.
 * A write is checked again at its send guard, so evidence already received
 * stops a stale write before its request goes out, and a move is abandoned
 * there once evidence contradicts a link of its destination path. A move is
 * refused admission where the latest earlier move from this device of a
 * link's artifact, still judged, puts it elsewhere. Main checks once more as
 * the request goes out. What was heard of an artifact is
 * forgotten when a write naming it is admitted, since nothing was heard of it
 * while no write named it, and until main's answer arrives nothing decides.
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
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  sameLaneIdentity,
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteIntent,
} from "./epic-write-command";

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
  /** The command's current attempt went to main. */
  sent(command: CommandRecord<EpicWriteCommandIntent>): void;
  dispose(): void;
}

type Phase = "unsent" | "sending" | "unknown" | "committed";

interface HeardAnswer {
  readonly answer: LanePinObservation["answer"];
  /** Main's number for the answer, against which a mark is placed. */
  readonly seq: number;
}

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

type LiveAnswer = Extract<LanePinObservation["answer"], { state: "live" }>;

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

/**
 * Each write's artifact: its own baseline's, else the nearest earlier one's;
 * `null` where no baseline is at or before it.
 */
function judgedIdentities(
  chain: readonly AdmittedCommand[],
): readonly (LaneArtifactIdentity | null)[] {
  let identity: LaneArtifactIdentity | null = null;
  return chain.map((command) => {
    identity = command.intent.lane.baseline?.identity ?? identity;
    return identity;
  });
}

function chainKeyOf(command: AdmittedCommand): string {
  return JSON.stringify([command.intent.kind, command.intent.artifactId]);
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
  const heard = new Map<string, HeardAnswer>();
  /** Each command's attempt that went to main. */
  const sentAttempts = new Map<string, number>();
  /** Each command's latest attempt main marked as handed to the transport. */
  const marks = new Map<string, LaneDispatchMark>();
  /** Each unknown attempt's bound. */
  const expiries = new Map<
    string,
    { readonly attempt: number; readonly timer: RuntimeTimer }
  >();
  /** Committed chains no longer judged, by their last write's id. */
  const finished = new Set<string>();
  const chainTimers = new Map<string, RuntimeTimer>();
  let followScheduled: RuntimeTimer | null = null;
  let disposed = false;
  const unsubscribe = queue.subscribe(() => {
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
   * Whether main marked this very attempt, and heard `seen` after it. Main
   * marks only an attempt this side sent it.
   */
  function heardAfterDispatch(
    command: AdmittedCommand,
    seen: HeardAnswer,
  ): boolean {
    const mark = marks.get(command.commandId);
    return (
      mark?.attempt === command.attempts && seen.seq > mark.observedThrough
    );
  }

  /**
   * Forgets what was heard under any other record mode than the current
   * one; `true` when what is held was heard under the current one.
   */
  function refreshScope(): boolean {
    const scope = sources.scope();
    if (
      scope === null ||
      heardScope === null ||
      scope.authorityEpoch !== heardScope.authorityEpoch ||
      scope.cycle !== heardScope.cycle
    ) {
      heard.clear();
      heardScope = scope;
      return false;
    }
    return true;
  }

  /**
   * The commands still judged, by chain, in issue order: only those admitted
   * on the authority the current record mode answers for, so evidence from a
   * later authority never settles an earlier one's write.
   */
  function chains(): Map<string, AdmittedCommand[]> {
    const authorityEpoch = sources.scope()?.authorityEpoch;
    const byChain = new Map<string, AdmittedCommand[]>();
    for (const command of queue.list()) {
      if (!isAdmitted(command) || finished.has(command.commandId)) continue;
      if (command.state !== "pending" && command.state !== "committed") {
        continue;
      }
      if (command.intent.lane.authorityEpoch !== authorityEpoch) continue;
      const key = chainKeyOf(command);
      byChain.set(key, [...(byChain.get(key) ?? []), command]);
    }
    return byChain;
  }

  function judge(chain: readonly AdmittedCommand[]): Judgement {
    const first = chain.at(0);
    if (first === undefined || !refreshScope()) return NO_JUDGEMENT;
    const seen = heard.get(first.intent.artifactId);
    if (seen === undefined) return NO_JUDGEMENT;
    const { answer, seq } = seen;
    if (answer.state === "unanswered" || answer.state === "unknownId") {
      return NO_JUDGEMENT;
    }
    if (answer.state === "deleted") {
      return { ...NO_JUDGEMENT, superseded: chain.filter(isSettleable) };
    }
    return judgeLive(first, chain, { answer, seq });
  }

  /**
   * Each write judged on its own anchors: the baselines up to it, and the
   * target of every write of the chain that went out, each only for the
   * artifact it was made on.
   */
  function judgeLive(
    first: AdmittedCommand,
    chain: readonly AdmittedCommand[],
    seen: HeardAnswer & { readonly answer: LiveAnswer },
  ): Judgement {
    const value = heldValue(first.intent, seen.answer);
    const judged = judgedIdentities(chain);
    // A write with no baseline at or before it names no artifact, so its
    // target anchors nothing.
    const anchors: LaneAnchor[] = chain.flatMap((command, index) =>
      phaseOf(command) === "unsent"
        ? []
        : [{ identity: judged[index], value: targetOf(command.intent) }],
    );
    const superseded: AdmittedCommand[] = [];
    const echoed: AdmittedCommand[] = [];
    chain.forEach((command, index) => {
      const { baseline } = command.intent.lane;
      if (baseline !== null) anchors.push(baseline);
      const identity = judged[index];
      if (identity === null) return;
      if (
        !sameLaneIdentity(identity, seen.answer.identity) ||
        !isAnchored(anchors, identity, value)
      ) {
        if (isSettleable(command)) superseded.push(command);
      } else if (
        phaseOf(command) === "unknown" &&
        targetOf(command.intent) === value &&
        heardAfterDispatch(command, seen)
      ) {
        echoed.push(command);
      }
    });
    return {
      superseded,
      echoed,
      finished: endsChain(chain, seen.answer) ? chain : [],
    };
  }

  /**
   * Whether `answer` shows the value of the chain's last write, on its
   * artifact, with every write of the chain committed.
   */
  function endsChain(
    chain: readonly AdmittedCommand[],
    answer: LiveAnswer,
  ): boolean {
    const tail = chain.at(-1);
    const identity = judgedIdentities(chain).at(-1) ?? null;
    return (
      tail !== undefined &&
      identity !== null &&
      sameLaneIdentity(identity, answer.identity) &&
      targetOf(tail.intent) === heldValue(tail.intent, answer) &&
      chain.every((command) => command.state === "committed")
    );
  }

  /**
   * Whether an earlier move from this device on the same authority, still
   * judged, puts `link`'s artifact under another parent: the latest committed
   * one not yet shown by the pin nor past its bound, or any still pending. A
   * pending move cannot undo a committed one until it commits too.
   */
  function earlierMovesConflict(
    command: AdmittedCommand,
    link: LaneChainLink,
  ): boolean {
    let committed: string | null | undefined = undefined;
    for (const earlier of queue.list()) {
      if (earlier.commandId === command.commandId) break;
      if (
        !isAdmitted(earlier) ||
        earlier.intent.kind !== "reparent-artifact" ||
        earlier.intent.artifactId !== link.artifactId ||
        earlier.intent.lane.authorityEpoch !==
          command.intent.lane.authorityEpoch
      ) {
        continue;
      }
      if (earlier.state === "pending") {
        if (earlier.intent.parentId !== link.parentId) return true;
      } else if (
        earlier.state === "committed" &&
        !finished.has(earlier.commandId)
      ) {
        committed = earlier.intent.parentId;
      }
    }
    return committed !== undefined && committed !== link.parentId;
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
    const answer = heard.get(link.artifactId)?.answer;
    if (answer === undefined || answer.state === "unanswered") return false;
    return (
      answer.state !== "live" ||
      !sameLaneIdentity(answer.identity, link.identity) ||
      answer.parentId !== link.parentId
    );
  }

  /** Settles every judgement's writes in one batch. */
  function settle(judgements: readonly Judgement[]): void {
    const now = environment.clock.now();
    const resolutions: {
      commandId: string;
      resolution: CommandResolution;
    }[] = [];
    for (const { superseded, echoed, finished: done } of judgements) {
      for (const command of done) finished.add(command.commandId);
      for (const command of echoed) {
        const hostId = sources.attemptedHost(command.commandId);
        if (hostId === null) continue;
        resolutions.push({
          commandId: command.commandId,
          resolution: { kind: "committed", hostId, entityVersion: null },
        });
      }
      for (const command of superseded) {
        resolutions.push({
          commandId: command.commandId,
          resolution: {
            kind: "superseded",
            observedAtMs: now,
            via: "authoritative-projection",
          },
        });
      }
    }
    if (resolutions.length > 0) queue.resolveAll(resolutions);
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
      const current = chains().get(chainKeyOf(tail)) ?? [];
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
    for (const commandId of [...marks.keys()]) {
      if (listed.get(commandId)?.state !== "pending") marks.delete(commandId);
    }
    for (const [commandId, armed] of [...expiries]) {
      if (!isUnknownAttempt(listed.get(commandId), armed.attempt)) {
        armed.timer.cancel();
        expiries.delete(commandId);
      }
    }
    for (const commandId of [...finished]) {
      if (!listed.has(commandId)) finished.delete(commandId);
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
    const judgements: Judgement[] = [];
    for (const chain of judged.values()) {
      if (chain.every((command) => command.state === "committed")) {
        armChainEnd(chain);
      }
      judgements.push(judge(chain));
    }
    settle(judgements);
  }

  return {
    observe(evidence) {
      if (disposed) return;
      const scope = sources.scope();
      if (
        scope === null ||
        scope.authorityEpoch !== evidence.authorityEpoch ||
        scope.cycle !== evidence.cycle
      ) {
        return;
      }
      refreshScope();
      // A replayed echo may end its own write's chain, and decides nothing
      // else: only current answers judge other writes.
      for (const { commandId, answer } of evidence.echoes) {
        const chain = [...chains().values()].find((candidate) =>
          candidate.some((command) => command.commandId === commandId),
        );
        if (chain !== undefined && endsChain(chain, answer)) {
          for (const command of chain) finished.add(command.commandId);
        }
      }
      for (const mark of evidence.dispatches) {
        const known = marks.get(mark.commandId);
        if (known === undefined || known.attempt <= mark.attempt) {
          marks.set(mark.commandId, mark);
        }
      }
      for (const { artifactId, answer, seq } of evidence.pins) {
        heard.set(artifactId, { answer, seq });
      }
      settle([...chains().values()].map(judge));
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
    sent(command) {
      if (isAdmitted(command)) {
        sentAttempts.set(command.commandId, command.attempts);
      }
    },
    dispose() {
      disposed = true;
      unsubscribe();
      followScheduled?.cancel();
      for (const { timer } of expiries.values()) timer.cancel();
      for (const timer of chainTimers.values()) timer.cancel();
      expiries.clear();
      chainTimers.clear();
      heard.clear();
      marks.clear();
    },
  };
}
