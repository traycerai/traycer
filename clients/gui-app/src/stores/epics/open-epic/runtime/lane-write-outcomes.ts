/**
 * How the write queue settles a rename, status change or move admitted on an
 * index-lane session, whose server sends no artifact rows for the projection
 * overlay to judge it on. Its evidence is the artifact's row pin as main
 * heard it (`observe-lane-pins`), raw, from the current record mode's
 * authority and cycle; nothing else decides.
 *
 * The rules are the projection overlay's chain rule, per field of one
 * artifact, with what the queue alone knows about each attempt:
 * - **Sent** means the request was handed to the transport on this attempt.
 *   A command the queue has marked sending is still unsent at its guard, and
 *   an attempt refused before the request went out or retried is unsent
 *   again.
 * - **Anchors** are the chain's baseline, the targets of its committed
 *   writes, and the target of a write being sent or whose outcome is unknown.
 *   A pin at an anchor supersedes nothing.
 * - **Superseded:** the artifact deleted, another artifact under its id, or
 *   a pin off every anchor settles every write of the chain that is not being
 *   sent, together; a write being sent is judged again once it settles. A
 *   chain with no baseline is judged on a deletion alone, and an id the lane
 *   does not know decides nothing.
 * - **Echo:** an answer received after an unknown attempt was sent, equal to
 *   its target, on the same artifact, commits that attempt to the host it
 *   went to, whatever is queued behind it.
 * - **Expiry:** an unknown attempt with no echo settles 30 s after it became
 *   unknown as {@link UNCONFIRMED_WRITE_EXPIRY}, which is never success; a
 *   retry ends that bound. A chain whose writes are all committed stops being
 *   judged once the pin shows its last value, or 30 s after the last of them
 *   committed.
 * A write is checked once more at its send guard, so evidence already
 * received stops a stale write before its request goes out. Evidence still on
 * its way, and a request already sent, are beyond reach: that window is
 * accepted. What was heard of an artifact is forgotten when a write on it is
 * admitted, since nothing was heard of it while no write named it, and until
 * main's answer arrives nothing decides.
 */
import type {
  CommandQueue,
  CommandRecord,
  CommandResolution,
  RuntimeEnvironment,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type {
  LanePinEvidence,
  LanePinObservation,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
  type LaneWriteAdmission,
} from "./epic-write-command";

const LANE_WRITE_SETTLE_MS = 30_000;

type LaneIntent = Extract<
  EpicWriteCommandIntent,
  {
    readonly kind:
      | "rename-artifact"
      | "update-artifact-status"
      | "reparent-artifact";
  }
>;

type AdmittedCommand = CommandRecord<
  LaneIntent & { readonly lane: LaneWriteAdmission }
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
  /** Takes main's pin answers in, and settles what they decide. */
  observe(evidence: LanePinEvidence): void;
  /**
   * At the send guard, before the request goes out: `null` to send it, or
   * the resolution it settles with instead.
   */
  beforeSend(
    command: CommandRecord<EpicWriteCommandIntent>,
  ): CommandResolution | null;
  /**
   * The queue admitted the command: what was heard of its artifact before
   * may be stale, and main sends its current answer after the admission.
   */
  admitted(command: CommandRecord<EpicWriteCommandIntent>): void;
  /** The command's current attempt was handed to the transport. */
  sent(command: CommandRecord<EpicWriteCommandIntent>): void;
  dispose(): void;
}

type Phase = "unsent" | "sending" | "unknown" | "committed";

interface HeardAnswer {
  readonly answer: LanePinObservation["answer"];
  /** Receipt order, against which an attempt's send is placed. */
  readonly seq: number;
}

interface Judgement {
  readonly superseded: readonly AdmittedCommand[];
  readonly echoed: readonly AdmittedCommand[];
  /** The pin shows the committed chain's last value: it is judged no more. */
  readonly finished: readonly AdmittedCommand[];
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

function targetOf(intent: LaneIntent): string | number | null {
  switch (intent.kind) {
    case "rename-artifact":
      return intent.title;
    case "update-artifact-status":
      return intent.status;
    case "reparent-artifact":
      return intent.parentId;
  }
}

function heldValue(
  intent: LaneIntent,
  answer: Extract<LanePinObservation["answer"], { state: "live" }>,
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

function chainKeyOf(intent: LaneIntent): string {
  return JSON.stringify([intent.kind, intent.artifactId]);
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
  let receipts = 0;
  /** Each command's sent attempt: its number, and the receipts before it. */
  const sentAttempts = new Map<
    string,
    { readonly attempt: number; readonly after: number }
  >();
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
    const sent = sentAttempts.get(command.commandId);
    return command.delivery === "sending" && sent?.attempt === command.attempts
      ? "sending"
      : "unsent";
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

  /** The commands still judged, by chain, in issue order. */
  function chains(): Map<string, AdmittedCommand[]> {
    const byChain = new Map<string, AdmittedCommand[]>();
    for (const command of queue.list()) {
      if (!isAdmitted(command) || finished.has(command.commandId)) continue;
      if (command.state !== "pending" && command.state !== "committed") {
        continue;
      }
      const key = chainKeyOf(command.intent);
      byChain.set(key, [...(byChain.get(key) ?? []), command]);
    }
    return byChain;
  }

  function judge(chain: readonly AdmittedCommand[]): Judgement {
    const none: Judgement = { superseded: [], echoed: [], finished: [] };
    const first = chain.at(0);
    if (first === undefined || !refreshScope()) return none;
    const seen = heard.get(first.intent.artifactId);
    if (seen === undefined) return none;
    const settleable = chain.filter(
      (command) => phaseOf(command) !== "sending",
    );
    const baseline = first.intent.lane.baseline;
    const { answer } = seen;
    if (answer.state === "unanswered" || answer.state === "unknownId") {
      return none;
    }
    if (
      answer.state === "deleted" ||
      (baseline !== null &&
        (answer.identity.kind !== baseline.identity.kind ||
          answer.identity.createdAt !== baseline.identity.createdAt))
    ) {
      return { superseded: settleable, echoed: [], finished: [] };
    }
    const value = heldValue(first.intent, answer);
    const echoed = chain.filter((command) => {
      const sent = sentAttempts.get(command.commandId);
      return (
        phaseOf(command) === "unknown" &&
        baseline !== null &&
        sent?.attempt === command.attempts &&
        seen.seq > sent.after &&
        targetOf(command.intent) === value
      );
    });
    const tail = chain.at(-1);
    const finished =
      tail !== undefined &&
      targetOf(tail.intent) === value &&
      chain.every((command) => command.state === "committed")
        ? chain
        : [];
    if (baseline === null) return { superseded: [], echoed, finished };
    const anchored =
      baseline.value === value ||
      chain.some(
        (command) =>
          phaseOf(command) !== "unsent" && targetOf(command.intent) === value,
      );
    return anchored
      ? { superseded: [], echoed, finished }
      : { superseded: settleable, echoed: [], finished: [] };
  }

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
      const current = chains().get(chainKeyOf(tail.intent)) ?? [];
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

  /** Forgets attempts, bounds and finished chains the queue has moved past. */
  function forgetSettled(): void {
    const listed = new Map(
      queue.list().map((command) => [command.commandId, command]),
    );
    for (const [commandId, sent] of [...sentAttempts]) {
      const command = listed.get(commandId);
      const stillSent =
        isPendingAttempt(command, sent.attempt) &&
        (command.delivery === "sending" ||
          command.delivery === "unknown-outcome");
      if (!stillSent) sentAttempts.delete(commandId);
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
    const judged = chains();
    const named = new Set(
      [...judged.values()].map((chain) => chain[0].intent.artifactId),
    );
    for (const artifactId of [...heard.keys()]) {
      if (!named.has(artifactId)) heard.delete(artifactId);
    }
    const judgements: Judgement[] = [];
    for (const chain of judged.values()) {
      for (const command of chain) {
        if (phaseOf(command) === "unknown") armExpiry(command);
      }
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
      for (const { artifactId, answer } of evidence.pins) {
        receipts += 1;
        heard.set(artifactId, { answer, seq: receipts });
      }
      const named = new Set(evidence.pins.map((pin) => pin.artifactId));
      const judgements = [...chains().values()]
        .filter((chain) => named.has(chain[0].intent.artifactId))
        .map(judge);
      settle(judgements);
    },
    beforeSend(command) {
      if (!isAdmitted(command)) return null;
      const chain = chains().get(chainKeyOf(command.intent)) ?? [];
      const { superseded } = judge(chain);
      if (!superseded.some((other) => other.commandId === command.commandId)) {
        return null;
      }
      // This command is the queue's head, so settling the rest of its chain
      // here starts no other send.
      settle([
        {
          superseded: superseded.filter(
            (other) => other.commandId !== command.commandId,
          ),
          echoed: [],
          finished: [],
        },
      ]);
      return {
        kind: "superseded",
        observedAtMs: environment.clock.now(),
        via: "authoritative-projection",
      };
    },
    admitted(command) {
      if (isAdmitted(command)) heard.delete(command.intent.artifactId);
    },
    sent(command) {
      if (!isAdmitted(command)) return;
      sentAttempts.set(command.commandId, {
        attempt: command.attempts,
        after: receipts,
      });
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
    },
  };
}
