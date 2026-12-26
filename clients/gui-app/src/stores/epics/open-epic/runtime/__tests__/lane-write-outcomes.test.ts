import { describe, expect, it } from "vitest";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  COMMAND_AUTO_RETRY_WINDOW_MS,
  createCommandQueue,
  type CommandQueue,
  type CommandRecord,
  type CommandResolution,
  type CommandSendFailure,
  type RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import type {
  LaneDispatchMark,
  LanePinObservation,
  LaneReplySighting,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  attemptDidNotRun,
  classifyEpicWriteCommandFailure,
  isLaneWriteIntent,
  isUnconfirmedWriteExpiry,
  REFUSED_RETRY_IN_DOUBT,
  UNCONFIRMED_WRITE_EXPIRY,
  writeMayHaveRun,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteBaseline,
  type LaneWriteIntent,
} from "../epic-write-command";
import {
  createLaneWriteOutcomes,
  type LaneRecordScope,
  type LaneWriteOutcomes,
} from "../lane-write-outcomes";

type LaneWriteIntentIdentity = LaneWriteAdmission["identity"];

const EPOCH = "epoch-1";
const IDENTITY = { kind: "ticket", createdAt: 100 } as const;
const SETTLE_MS = 30_000;

class UnknownOutcomeError extends Error {}
class RejectedError extends Error {}
/** An attempt that fails as exactly this. */
class SendFailureError extends Error {
  readonly failure: CommandSendFailure;

  constructor(failure: CommandSendFailure) {
    super(failure.kind);
    this.failure = failure;
  }
}

/** A keyed attempt that may have run, which the queue replays itself. */
const REPLAYABLE: CommandSendFailure = {
  kind: "queued",
  reason: "dropped",
  boundedRetry: true,
  retryAfterMs: null,
};

interface Deferred {
  readonly promise: Promise<CommandResolution>;
  readonly resolve: (resolution: CommandResolution) => void;
  readonly reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve: (resolution: CommandResolution) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<CommandResolution>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function classifyFailure(error: unknown): CommandSendFailure {
  if (error instanceof SendFailureError) return error.failure;
  if (error instanceof HostRpcError) {
    return classifyEpicWriteCommandFailure(error);
  }
  if (error instanceof UnknownOutcomeError) {
    return { kind: "unknown-outcome", reason: "dropped" };
  }
  if (error instanceof RejectedError) {
    return {
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "PRECONDITION_FAILED",
        reason: "The artifact changed on the host",
        retryable: false,
      },
    };
  }
  return {
    kind: "queued",
    reason: "offline",
    boundedRetry: false,
    retryAfterMs: null,
  };
}

function heldValue(
  intent: LaneWriteIntent,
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

/** A pin answer before main numbers it. */
type HeardPin = Omit<LanePinObservation, "seq" | "heardUnder">;

interface Harness {
  readonly queue: CommandQueue<EpicWriteCommandIntent>;
  readonly outcomes: LaneWriteOutcomes;
  readonly scope: { current: LaneRecordScope | null };
  /** Commands whose request went out, as `commandId#attempt`, in order. */
  readonly sent: string[];
  /** What each request that went out carried, in order. */
  readonly requests: {
    readonly commandId: string;
    readonly attempt: number;
    readonly fieldValues: readonly (string | number | null)[] | null;
  }[];
  commit(commandId: string): Promise<void>;
  /** Main's sighting of the pin as the host's reply to the attempt came back. */
  applied(commandId: string, sighting: LaneReplySighting | null): void;
  /** The host applied the attempt, main saw `sighting`, and the reply is acknowledged. */
  commitSeeing(
    commandId: string,
    sighting: LaneReplySighting | null,
  ): Promise<void>;
  loseOutcome(commandId: string): Promise<void>;
  /** The attempt fails after its request went out, and waits to be retried. */
  failAfterSend(commandId: string): Promise<void>;
  /** The host refuses the attempt. */
  reject(commandId: string): Promise<void>;
  /** The attempt may have run, and the queue is to replay it. */
  failReplayable(commandId: string): Promise<void>;
  /** The next attempt is held back before anything of it leaves. */
  holdNext(): void;
  /** The next attempt's dial runs out: it never leaves. */
  failNextDial(): void;
  /** The host takes the attempt and answers that it did not run. */
  answerUnrun(commandId: string): Promise<void>;
  /** Lets the queue's promises and every due zero-delay timer run. */
  settle(): Promise<void>;
  advance(ms: number): Promise<void>;
  command(commandId: string): CommandRecord<EpicWriteCommandIntent>;
  enqueueRename(
    artifactId: string,
    title: string,
    baseline: LaneWriteBaseline | null,
  ): CommandRecord<EpicWriteCommandIntent>;
  /** `chain` is the destination path, or `null` for the path through a lone parent. */
  enqueueReparent(
    artifactId: string,
    parentId: string | null,
    baseline: LaneWriteBaseline | null,
    chain: readonly LaneChainLink[] | null,
  ): CommandRecord<EpicWriteCommandIntent>;
  /** The queue's answer to an intent, `null` when it refused to admit it. */
  tryEnqueue(
    intent: EpicWriteCommandIntent,
  ): CommandRecord<EpicWriteCommandIntent> | null;
  /** Main hears the answers, numbers them, and delivers the marks it owes. */
  observe(pins: readonly HeardPin[]): void;
  /** Main sends every answer it holds again, under the scope's cycle, with its marks. */
  resend(): void;
  /**
   * Main's answers, tagged with a record mode the test names: one the worker
   * has left, one it never held, or another authority's.
   */
  observeTagged(tag: LaneRecordScope, pins: readonly HeardPin[]): void;
  /** Main hears and numbers the answers under its current mode, and sends nothing. */
  hear(pins: readonly HeardPin[]): void;
  /** The worker moves to `next`, as the runtime reports every record-mode change. */
  moveTo(next: LaneRecordScope): void;
  /** Main delivers a mark it gave earlier again, after later ones. */
  replayMark(commandId: string, attempt: number): void;
  /** The transport never takes the command's next attempt: it has no mark. */
  skipMark(commandId: string): void;
}

async function nextMacrotask(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function makeHarness(): Harness {
  let now = 1_000;
  let nextTimer = 0;
  const timers = new Map<
    number,
    { readonly dueAt: number; readonly run: () => void }
  >();
  const environment: RuntimeEnvironment = {
    clock: { now: () => now },
    scheduler: {
      schedule: (delayMs, callback) => {
        const handle = ++nextTimer;
        timers.set(handle, { dueAt: now + delayMs, run: callback });
        return {
          cancel: () => {
            timers.delete(handle);
          },
        };
      },
      scheduleMicrotask: (callback) => callback(),
    },
    logger: {
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  };
  const scope: { current: LaneRecordScope | null } = {
    current: { authorityEpoch: EPOCH, cycle: 1 },
  };
  const sent: string[] = [];
  const requests: Harness["requests"] = [];
  let holding = false;
  let dialFails = false;
  const gates = new Map<string, Deferred>();
  const hosts = new Map<string, string>();
  /** What main holds: each artifact's newest answer, numbered when first heard. */
  const heardPins = new Map<string, LanePinObservation>();
  const marks = new Map<string, LaneDispatchMark>();
  const markLog: LaneDispatchMark[] = [];
  const owedMarks: LaneDispatchMark[] = [];
  const unmarked = new Set<string>();
  let numbered = 0;
  let outcomes: LaneWriteOutcomes | null = null;
  let nextId = 0;
  const queue = createCommandQueue<EpicWriteCommandIntent>({
    environment,
    idFactory: { next: () => `command-${++nextId}` },
    classifyFailure,
    accept: () => true,
    onEnqueued: (command) => outcomes?.admit(command) ?? true,
    onUnknownOutcome: () => undefined,
    // An expired write's request is no longer waited for.
    onResolved: (command) => {
      if (!isUnconfirmedWriteExpiry(command.resolution)) return;
      gates.get(command.commandId)?.resolve({ kind: "abandoned" });
      gates.delete(command.commandId);
    },
    // Async, as the runtime's send is: a refusal is a rejection, not a throw.
    send: async (command) => {
      const values = outcomes?.fieldValues(command) ?? null;
      const refusal = refusalByMain(command, values);
      if (refusal !== null) {
        if (command.mayHaveRun !== true) return refusal;
        throw new SendFailureError(REFUSED_RETRY_IN_DOUBT);
      }
      if (dialFails) {
        dialFails = false;
        const error = new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "dial failed",
          requestId: "request-1",
          method: "epic.renameArtifact",
          fatalDetails: null,
        });
        attemptEnded(command, error);
        throw error;
      }
      if (holding) {
        holding = false;
        outcomes?.didNotRun(command, false);
        // Waits as queued, with no replay deadline.
        throw new Error("held");
      }
      hosts.set(command.commandId, `host-${command.attempts}`);
      if (!unmarked.delete(command.commandId)) {
        owedMarks.push({
          commandId: command.commandId,
          attempt: command.attempts,
          observedThrough: numbered,
        });
      }
      sent.push(`${command.commandId}#${command.attempts}`);
      requests.push({
        commandId: command.commandId,
        attempt: command.attempts,
        fieldValues: values,
      });
      const gate = deferred();
      gates.set(command.commandId, gate);
      return gate.promise.catch((error: unknown) => {
        attemptEnded(command, error);
        throw error;
      });
    },
  });
  const created = createLaneWriteOutcomes({
    environment,
    queue,
    scope: () => scope.current,
    attemptedHost: (commandId) => hosts.get(commandId) ?? null,
  });
  outcomes = created;

  /** What the runtime tells of a failed attempt before the queue hears. */
  function attemptEnded(
    command: CommandRecord<EpicWriteCommandIntent>,
    error: unknown,
  ): void {
    const fromHost = error instanceof HostRpcError;
    const mayHaveRun = fromHost
      ? writeMayHaveRun(error)
      : error instanceof UnknownOutcomeError ||
        (error instanceof SendFailureError && error.failure === REPLAYABLE);
    if (mayHaveRun) {
      queue.noteMayHaveRun(command.commandId);
      outcomes?.replyLost(command);
    } else if (fromHost && attemptDidNotRun(error)) {
      const failure = classifyEpicWriteCommandFailure(error);
      outcomes?.didNotRun(
        command,
        failure.kind === "queued" && failure.boundedRetry,
      );
    }
  }

  /** How main ends a request it will not send, on the answer it holds. */
  function refusalByMain(
    command: CommandRecord<EpicWriteCommandIntent>,
    values: readonly (string | number | null)[] | null,
  ): CommandResolution | null {
    const { intent } = command;
    if (!isLaneWriteIntent(intent) || intent.lane === undefined) return null;
    const answer = heardPins.get(intent.artifactId)?.answer;
    if (answer?.state === "deleted") return { kind: "abandoned" };
    if (answer?.state !== "live") return null;
    const { identity } = intent.lane;
    if (
      identity !== null &&
      (identity.kind !== answer.identity.kind ||
        identity.createdAt !== answer.identity.createdAt)
    ) {
      return { kind: "abandoned" };
    }
    const value = heldValue(intent, answer);
    if (values === null || values.includes(value)) return null;
    return {
      kind: "superseded",
      observedAtMs: now,
      via: "authoritative-projection",
    };
  }

  function evidence(pins: readonly LanePinObservation[]) {
    const dispatches = owedMarks.splice(0);
    for (const mark of dispatches) marks.set(mark.commandId, mark);
    markLog.push(...dispatches);
    return {
      authorityEpoch: scope.current?.authorityEpoch ?? EPOCH,
      cycle: scope.current?.cycle ?? 1,
      pins,
      dispatches,
    };
  }

  async function advance(ms: number): Promise<void> {
    const target = now + ms;
    for (;;) {
      let nextHandle: number | null = null;
      for (const [handle, timer] of timers) {
        if (
          timer.dueAt <= target &&
          (nextHandle === null ||
            timer.dueAt < (timers.get(nextHandle)?.dueAt ?? Infinity))
        ) {
          nextHandle = handle;
        }
      }
      if (nextHandle === null) break;
      const due = timers.get(nextHandle);
      timers.delete(nextHandle);
      if (due === undefined) break;
      now = Math.max(now, due.dueAt);
      due.run();
      await nextMacrotask();
    }
    now = target;
  }

  function command(commandId: string): CommandRecord<EpicWriteCommandIntent> {
    const found = queue.list().find((entry) => entry.commandId === commandId);
    if (found === undefined) throw new Error(`no command ${commandId}`);
    return found;
  }

  async function commitReply(commandId: string): Promise<void> {
    gateOf(commandId).resolve({
      kind: "committed",
      hostId: hosts.get(commandId) ?? "none",
      entityVersion: null,
    });
    await nextMacrotask();
  }

  function gateOf(commandId: string): Deferred {
    const gate = gates.get(commandId);
    if (gate === undefined) throw new Error(`${commandId} is not sending`);
    gates.delete(commandId);
    return gate;
  }

  return {
    queue,
    outcomes: created,
    scope,
    sent,
    requests,
    commit: (commandId) => commitReply(commandId),
    applied: (commandId, sighting) => {
      created.applied(command(commandId), sighting);
    },
    commitSeeing: (commandId, sighting) => {
      created.applied(command(commandId), sighting);
      return commitReply(commandId);
    },
    loseOutcome: async (commandId) => {
      gateOf(commandId).reject(new UnknownOutcomeError());
      await nextMacrotask();
    },
    failAfterSend: async (commandId) => {
      gateOf(commandId).reject(new Error("offline"));
      await nextMacrotask();
    },
    reject: async (commandId) => {
      gateOf(commandId).reject(new RejectedError());
      await nextMacrotask();
    },
    failReplayable: async (commandId) => {
      gateOf(commandId).reject(new SendFailureError(REPLAYABLE));
      await nextMacrotask();
    },
    holdNext: () => {
      holding = true;
    },
    failNextDial: () => {
      dialFails = true;
    },
    answerUnrun: async (commandId) => {
      gateOf(commandId).reject(
        HostRpcError.fromWireEnvelope(
          { code: "E_IDEMPOTENCY_CACHE_SATURATED", message: "Full" },
          "request-1",
          "epic.renameArtifact",
        ),
      );
      await nextMacrotask();
    },
    settle: async () => {
      await nextMacrotask();
      // Main delivers the marks it owes as the transport takes a request.
      if (owedMarks.length > 0) created.observe(evidence([]));
      await advance(0);
    },
    advance,
    command,
    enqueueRename: (artifactId, title, baseline) =>
      enqueue({
        kind: "rename-artifact",
        artifactId,
        title,
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline,
          identity: baseline?.identity ?? null,
          destinationChain: null,
        },
      }),
    enqueueReparent: (artifactId, parentId, baseline, chain) =>
      enqueue({
        kind: "reparent-artifact",
        artifactId,
        parentId,
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline,
          identity: baseline?.identity ?? null,
          destinationChain: chain ?? pathThrough(parentId),
        },
      }),
    tryEnqueue: (intent) =>
      queue.enqueue({ intent, expectedEntityVersion: null }),
    observe: (pins) => {
      const numberedPins = pins.map((pin) => {
        const known = heardPins.get(pin.artifactId);
        if (known !== undefined && sameAnswer(known.answer, pin.answer)) {
          return known;
        }
        numbered += 1;
        const next = { ...pin, seq: numbered, heardUnder: scope.current };
        heardPins.set(pin.artifactId, next);
        return next;
      });
      created.observe(evidence(numberedPins));
    },
    resend: () => {
      created.observe({
        ...evidence([...heardPins.values()]),
        dispatches: [...marks.values()],
      });
    },
    hear: (pins) => {
      for (const pin of pins) {
        numbered += 1;
        heardPins.set(pin.artifactId, {
          ...pin,
          seq: numbered,
          heardUnder: scope.current,
        });
      }
    },
    moveTo: (next) => {
      scope.current = next;
      created.followRecordMode();
    },
    observeTagged: (tag, pins) => {
      const numberedPins = pins.map((pin) => {
        numbered += 1;
        return { ...pin, seq: numbered, heardUnder: tag };
      });
      created.observe({ ...evidence(numberedPins), ...tag });
    },
    replayMark: (commandId, attempt) => {
      const mark = markLog.find(
        (entry) => entry.commandId === commandId && entry.attempt === attempt,
      );
      if (mark === undefined)
        throw new Error(`no mark ${commandId}#${attempt}`);
      created.observe({ ...evidence([]), dispatches: [mark] });
    },
    skipMark: (commandId) => {
      unmarked.add(commandId);
    },
  };

  function enqueue(
    intent: EpicWriteCommandIntent,
  ): CommandRecord<EpicWriteCommandIntent> {
    const record = queue.enqueue({ intent, expectedEntityVersion: null });
    if (record === null) throw new Error("the queue refused the command");
    return record;
  }
}

function sameAnswer(
  a: LanePinObservation["answer"],
  b: LanePinObservation["answer"],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A lone parent standing at the root, as a move into it shows its path. */
function pathThrough(parentId: string | null): readonly LaneChainLink[] {
  return parentId === null
    ? []
    : [{ artifactId: parentId, identity: IDENTITY, parentId: null }];
}

function baselineAt(value: string | null): LaneWriteBaseline {
  return { identity: IDENTITY, value };
}

function titled(artifactId: string, title: string): HeardPin {
  return {
    artifactId,
    answer: {
      state: "live",
      identity: IDENTITY,
      title,
      status: null,
      parentId: null,
    },
  };
}

function parentedUnder(artifactId: string, parentId: string | null): HeardPin {
  return {
    artifactId,
    answer: {
      state: "live",
      identity: IDENTITY,
      title: "same",
      status: null,
      parentId,
    },
  };
}

function answered(
  artifactId: string,
  answer: LanePinObservation["answer"],
): HeardPin {
  return { artifactId, answer };
}

/** A rename that knows its artifact and not the title it started from. */
function inheritedRename(title: string): EpicWriteCommandIntent {
  return {
    kind: "rename-artifact",
    artifactId: "a",
    title,
    lane: {
      pair: "state2Index1",
      authorityEpoch: EPOCH,
      baseline: null,
      identity: IDENTITY,
      destinationChain: null,
    },
  };
}

/** What each request of the command carried as its field's values. */
function valuesSent(
  h: Harness,
  commandId: string,
): readonly (readonly (string | number | null)[] | null)[] {
  return h.requests
    .filter((request) => request.commandId === commandId)
    .map((request) => request.fieldValues);
}

/** A rename sent, its outcome lost. */
async function unknownMarked() {
  const h = makeHarness();
  const written = h.enqueueRename("a", "new", baselineAt("base"));
  await h.settle();
  await h.loseOutcome(written.commandId);
  await h.settle();
  return { h, written };
}

function renameOf(
  authorityEpoch: string,
  identity: LaneWriteIntentIdentity,
): EpicWriteCommandIntent {
  return {
    kind: "rename-artifact",
    artifactId: "a",
    title: "t1",
    lane: {
      pair: "state2Index1",
      authorityEpoch,
      baseline: { identity: IDENTITY, value: "base" },
      identity,
      destinationChain: null,
    },
  };
}

const REOPENED: LaneRecordScope = { authorityEpoch: EPOCH, cycle: 2 };
const OLD_MODE: LaneRecordScope = { authorityEpoch: EPOCH, cycle: 1 };

function statusIntent(
  artifactId: string,
  status: 0 | 1 | 2,
  from: number,
): EpicWriteCommandIntent {
  return {
    kind: "update-artifact-status",
    artifactId,
    artifactType: "ticket",
    status,
    lane: {
      pair: "state2Index1",
      authorityEpoch: EPOCH,
      baseline: { identity: IDENTITY, value: from },
      identity: IDENTITY,
      destinationChain: null,
    },
  };
}

function live(title: string, status: number | null): HeardPin {
  return answered("a", {
    state: "live",
    identity: IDENTITY,
    title,
    status,
    parentId: null,
  });
}

describe("createLaneWriteOutcomes", () => {
  describe("echo and expiry", () => {
    it("commits an unknown head on an echo of its target to the attempted host, then sends the queued tail", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("a", "t2", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();
      expect(h.command(head.commandId).delivery).toBe("unknown-outcome");

      h.observe([titled("a", "t1")]);
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject({
        state: "committed",
        resolution: { kind: "committed", hostId: "host-1" },
      });
      expect(h.sent).toEqual([`${head.commandId}#1`, `${tail.commandId}#1`]);
    });

    it("settles an unknown head with no echo 30 s after it became unknown, then sends the queued tail", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("a", "t2", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();

      await h.advance(SETTLE_MS - 1);
      expect(h.command(head.commandId).state).toBe("pending");
      expect(h.sent).toEqual([`${head.commandId}#1`]);

      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: { kind: "superseded", via: UNCONFIRMED_WRITE_EXPIRY },
      });
      expect(h.sent).toEqual([`${head.commandId}#1`, `${tail.commandId}#1`]);
    });

    it("never takes evidence received before the send for an echo", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      // A write to the title the artifact already has.
      const head = h.enqueueRename("a", "same", baselineAt("same"));
      h.observe([titled("a", "same")]);
      await h.commit(blocker.commandId);
      await h.settle();
      expect(h.sent).toContain(`${head.commandId}#1`);

      await h.loseOutcome(head.commandId);
      await h.settle();
      await h.advance(SETTLE_MS - 1);
      expect(h.command(head.commandId).state).toBe("pending");

      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });

    it.each([
      ["a retry", false, 2],
      ["a retry after one held back unsent", true, 3],
    ] as const)(
      "ends the first attempt's bound on %s and starts the next attempt's own when it goes unknown",
      async (_label, heldFirst, attempts) => {
        const h = makeHarness();
        const head = h.enqueueRename("a", "t1", baselineAt("base"));
        await h.loseOutcome(head.commandId);
        await h.settle();
        await h.advance(10_000);
        if (heldFirst) {
          h.holdNext();
          h.queue.retry(head.commandId);
          await h.settle();
        }

        // The attempt that goes out is lost before the queue's publishes are
        // followed.
        if (heldFirst) h.queue.retryPending();
        else h.queue.retry(head.commandId);
        await h.loseOutcome(head.commandId);
        await h.settle();
        expect(h.command(head.commandId).attempts).toBe(attempts);

        // The first attempt's 30 s mark.
        await h.advance(20_000);
        expect(h.command(head.commandId).state).toBe("pending");
        await h.advance(9_999);
        expect(h.command(head.commandId).state).toBe("pending");
        await h.advance(1);
        expect(h.command(head.commandId)).toMatchObject({
          state: "superseded",
          resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
        });
      },
    );

    it("never echoes a retried attempt on evidence heard before it was sent", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "same", baselineAt("same"));
      h.observe([titled("a", "same")]);
      await h.loseOutcome(head.commandId);
      h.queue.retry(head.commandId);
      await h.settle();
      expect(h.command(head.commandId).attempts).toBe(2);

      await h.loseOutcome(head.commandId);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(SETTLE_MS);
      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });

    it("does not take a replacement's answer at the target for an echo", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();

      h.observe([
        answered("a", {
          state: "live",
          identity: { kind: "ticket", createdAt: 101 },
          title: "t1",
          status: null,
          parentId: null,
        }),
      ]);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("pending");
    });
  });

  describe("an attempt held back or refused before it leaves", () => {
    it("keeps a held retry queued past the first 30 s, sends it once when the hold ends, then the queued tail", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("a", "t2", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();
      await h.advance(10_000);
      h.holdNext();
      h.queue.retry(head.commandId);
      await h.settle();

      await h.advance(SETTLE_MS * 2);
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 2,
      });
      expect(h.sent).toEqual([`${head.commandId}#1`]);

      h.queue.retryPending();
      await h.settle();
      expect(h.sent).toEqual([`${head.commandId}#1`, `${head.commandId}#3`]);
      await h.commit(head.commandId);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("committed");
      expect(h.sent).toEqual([
        `${head.commandId}#1`,
        `${head.commandId}#3`,
        `${tail.commandId}#1`,
      ]);
    });

    it("leaves a refused retry unknown, and settles it 30 s after it first became unknown", async () => {
      const { h, written } = await unknownMarked();
      await h.advance(10_000);
      h.observe([titled("a", "peer")]);

      h.queue.retry(written.commandId);
      await h.settle();
      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
        attempts: 2,
      });

      await h.advance(SETTLE_MS - 10_000 - 1);
      expect(h.command(written.commandId).state).toBe("pending");
      await h.advance(1);
      expect(h.command(written.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
      expect(h.sent).toEqual([`${written.commandId}#1`]);
    });

    it("settles at once a retry held past the first 30 s and then refused, then sends the queued tail", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("b", "t2", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();
      h.holdNext();
      h.queue.retry(head.commandId);
      await h.settle();
      await h.advance(SETTLE_MS);
      h.observe([titled("a", "peer")]);

      h.queue.retryPending();
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
      expect(h.sent).toEqual([`${head.commandId}#1`, `${tail.commandId}#1`]);
    });

    it("counts 30 s from a taken retry's lost reply when its replay is then refused", async () => {
      const { h, written } = await unknownMarked();
      await h.advance(10_000);
      h.queue.retry(written.commandId);
      // Main delivers the second attempt's mark.
      await h.settle();
      await h.failReplayable(written.commandId);
      h.observe([titled("a", "peer")]);

      h.queue.retryPending();
      await h.settle();
      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
        attempts: 3,
      });

      await h.advance(SETTLE_MS - 1);
      expect(h.command(written.commandId).state).toBe("pending");
      await h.advance(1);
      expect(h.command(written.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });

    it("keeps a first attempt queued, with no bound", async () => {
      const h = makeHarness();
      h.holdNext();
      const written = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.settle();

      await h.advance(SETTLE_MS);
      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 1,
      });
      expect(h.sent).toEqual([]);
    });
  });

  describe("the 30 s a lost reply leaves a write", () => {
    /** A rename whose reply was lost at once, with another write behind it. */
    async function lostWithTail() {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("b", "t2", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();
      return { h, head, tail };
    }

    const EXPIRED = {
      state: "superseded",
      resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
    } as const;

    it.each([
      ["its first attempt", false, 0],
      ["a retry of an attempt of unknown outcome", true, 10_000],
    ] as const)(
      "ends the queue's own held replay of %s 30 s after that lost reply, then sends the queued tail",
      async (_label, lostFirst, lostAt) => {
        const h = makeHarness();
        const head = h.enqueueRename("a", "t1", baselineAt("base"));
        const tail = h.enqueueRename("b", "t2", baselineAt("base"));
        if (lostFirst) {
          await h.loseOutcome(head.commandId);
          await h.settle();
          await h.advance(lostAt);
          h.queue.retry(head.commandId);
          await h.settle();
        }
        await h.failReplayable(head.commandId);
        h.holdNext();
        h.queue.retryPending();
        await h.settle();

        await h.advance(SETTLE_MS - 1);
        expect(h.command(head.commandId).state).toBe("pending");
        await h.advance(1);
        expect(h.command(head.commandId)).toMatchObject(EXPIRED);
        expect(h.sent.at(-1)).toBe(`${tail.commandId}#1`);
      },
    );

    it("keeps the latest lost reply's 30 s when a later attempt did not run and the next is refused", async () => {
      const { h, head, tail } = await lostWithTail();
      await h.advance(10_000);
      h.queue.retry(head.commandId);
      await h.settle();
      await h.failReplayable(head.commandId);
      await h.advance(20_000);
      h.queue.retryPending();
      await h.settle();
      await h.answerUnrun(head.commandId);
      h.observe([titled("a", "peer")]);
      h.queue.retryPending();
      await h.settle();
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
        mayHaveRun: true,
      });

      await h.advance(10_000 - 1);
      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      expect(h.sent.at(-1)).toBe(`${tail.commandId}#1`);
    });

    it("lets the queued tail go at the lost reply's 30 s when every retry since did not run", async () => {
      const { h, head, tail } = await lostWithTail();
      await h.advance(25_000);
      h.queue.retry(head.commandId);
      await h.settle();
      await h.answerUnrun(head.commandId);
      // The queue asks again on its own timer.
      await h.advance(4_000);
      await h.settle();
      await h.answerUnrun(head.commandId);

      await h.advance(999);
      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      expect(h.sent).toEqual([
        `${head.commandId}#1`,
        `${head.commandId}#2`,
        `${head.commandId}#3`,
        `${tail.commandId}#1`,
      ]);
    });

    it("ends a write whose retry cannot dial at 30 s, and never sends it afterwards", async () => {
      const { h, head, tail } = await lostWithTail();
      await h.advance(25_000);
      h.failNextDial();
      h.queue.retry(head.commandId);
      await h.settle();
      // The queue's own next dial runs out too.
      h.failNextDial();
      await h.advance(4_000);

      await h.advance(999);
      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      await h.advance(SETTLE_MS * 2);
      expect(h.sent).toEqual([`${head.commandId}#1`, `${tail.commandId}#1`]);
    });

    it("ends a retry the transport has not taken at 30 s, then sends the queued tail", async () => {
      const { h, head, tail } = await lostWithTail();
      await h.advance(25_000);
      h.skipMark(head.commandId);
      h.queue.retry(head.commandId);
      await h.settle();

      await h.advance(4_999);
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      expect(h.sent.at(-1)).toBe(`${tail.commandId}#1`);
    });

    it("waits past 30 s for the answer to a retry the transport took", async () => {
      const { h, head } = await lostWithTail();
      await h.advance(25_000);
      h.queue.retry(head.commandId);
      await h.settle();

      await h.advance(SETTLE_MS);
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
      await h.commit(head.commandId);
      expect(h.command(head.commandId).state).toBe("committed");
    });

    it("holds the end for the queue's repeat of a person's retry, and ends at once when that repeat is refused", async () => {
      const { h, head, tail } = await lostWithTail();
      await h.advance(10_000);
      h.queue.retry(head.commandId);
      await h.settle();
      await h.answerUnrun(head.commandId);
      h.holdNext();
      // The queue asks again on its own timer.
      await h.advance(4_000);
      await h.settle();

      await h.advance(SETTLE_MS * 2);
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
        attempts: 3,
      });
      expect(h.sent).toEqual([`${head.commandId}#1`, `${head.commandId}#2`]);

      h.observe([titled("a", "peer")]);
      h.queue.retryPending();
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      expect(h.sent).toEqual([
        `${head.commandId}#1`,
        `${head.commandId}#2`,
        `${tail.commandId}#1`,
      ]);
    });

    it.each([
      [
        "its dial fails",
        async (h: Harness) => {
          h.failNextDial();
          h.queue.retryPending();
          await h.settle();
        },
      ],
      [
        "it is answered as not run",
        async (h: Harness, commandId: string) => {
          h.queue.retryPending();
          await h.settle();
          await h.answerUnrun(commandId);
          await h.settle();
        },
      ],
    ] as const)(
      "ends a person's retry held past 30 s at once when %s, then sends the queued tail",
      async (_label, letGo) => {
        const { h, head, tail } = await lostWithTail();
        h.holdNext();
        h.queue.retry(head.commandId);
        await h.settle();
        await h.advance(SETTLE_MS * 2);
        expect(h.command(head.commandId).state).toBe("pending");

        await letGo(h, head.commandId);

        expect(h.command(head.commandId)).toMatchObject(EXPIRED);
        expect(h.sent.at(-1)).toBe(`${tail.commandId}#1`);
      },
    );

    it("keeps a write that never lost a reply queued however long the host answers that it did not run", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "t1", baselineAt("base"));
      for (const delayMs of [2_000, 4_000, 8_000, 16_000, 30_000]) {
        await h.settle();
        await h.answerUnrun(written.commandId);
        await h.advance(delayMs);
      }

      expect(h.sent).toHaveLength(6);
      await h.answerUnrun(written.commandId);
      await h.advance(20_000);
      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
      });
    });

    /** A first dial failed, and the replay window it began has ended. */
    async function windowEndedWithTail() {
      const h = makeHarness();
      h.failNextDial();
      const written = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("b", "t2", baselineAt("base"));
      await h.settle();
      h.holdNext();
      await h.advance(2_000);
      await h.advance(COMMAND_AUTO_RETRY_WINDOW_MS - 2_000);
      h.queue.retryPending();
      await h.settle();
      expect(h.command(written.commandId).delivery).toBe("unknown-outcome");
      return { h, written, tail };
    }

    it("ends a write that lost no reply 30 s after its replay window leaves it unknown, then sends the queued tail", async () => {
      const { h, written, tail } = await windowEndedWithTail();

      await h.advance(SETTLE_MS - 1);
      expect(h.command(written.commandId).state).toBe("pending");
      await h.advance(1);

      expect(h.command(written.commandId)).toMatchObject(EXPIRED);
      expect(h.sent).toEqual([`${tail.commandId}#1`]);
    });

    it("ends an untaken retry at 30 s after an earlier held retry was refused", async () => {
      const { h, head, tail } = await lostWithTail();
      h.holdNext();
      h.queue.retry(head.commandId);
      await h.settle();
      h.observe([titled("a", "peer")]);
      h.queue.retryPending();
      await h.settle();
      expect(h.command(head.commandId).delivery).toBe("unknown-outcome");

      h.observe([titled("a", "base")]);
      await h.advance(25_000);
      h.skipMark(head.commandId);
      h.queue.retry(head.commandId);
      await h.settle();

      await h.advance(4_999);
      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      expect(h.sent).toEqual([
        `${head.commandId}#1`,
        `${head.commandId}#4`,
        `${tail.commandId}#1`,
      ]);
    });

    it("counts 30 s from the reply a held retry loses once it goes out, then sends the queued tail", async () => {
      const { h, head, tail } = await lostWithTail();
      h.holdNext();
      h.queue.retry(head.commandId);
      await h.settle();
      await h.advance(17_000);
      h.queue.retryPending();
      await h.settle();
      await h.failReplayable(head.commandId);

      await h.advance(SETTLE_MS - 1);
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
      });
      await h.advance(1);
      expect(h.command(head.commandId)).toMatchObject(EXPIRED);
      expect(h.sent.at(-1)).toBe(`${tail.commandId}#1`);
    });

    it("keeps a retry pressed after the replay window queued when it is answered as not run", async () => {
      const { h, written } = await windowEndedWithTail();
      await h.advance(10_000);
      h.queue.retry(written.commandId);

      for (const delayMs of [8_000, 16_000]) {
        await h.settle();
        await h.answerUnrun(written.commandId);
        await h.advance(delayMs);
      }
      await h.settle();
      await h.answerUnrun(written.commandId);
      // 44 s after the window ended.
      await h.advance(10_000);

      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
      });
    });
  });

  describe("an attempt the host took and answered as not run", () => {
    it("never commits on that attempt's echo, and Retry sends the same command again", async () => {
      const h = makeHarness();
      h.failNextDial();
      const written = h.enqueueRename("a", "replacement", baselineAt("base"));
      await h.settle();
      // The queue asks again on its own timer, and is held back.
      h.holdNext();
      await h.advance(2_000);
      await h.advance(COMMAND_AUTO_RETRY_WINDOW_MS - 2_001);
      h.queue.retryPending();
      await h.settle();
      expect(h.sent).toEqual([`${written.commandId}#3`]);
      h.observe([titled("a", "replacement")]);
      h.observe([titled("a", "peer")]);

      await h.answerUnrun(written.commandId);
      // The queue's next timer, past the end of its replay window.
      await h.advance(8_000);
      await h.settle();
      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
      });
      h.observe([titled("a", "replacement")]);
      await h.settle();
      expect(h.command(written.commandId).state).toBe("pending");
      expect(h.sent).toEqual([`${written.commandId}#3`]);

      h.observe([titled("a", "base")]);
      h.queue.retry(written.commandId);
      await h.settle();
      expect(h.sent).toEqual([
        `${written.commandId}#3`,
        `${written.commandId}#4`,
      ]);
    });
  });

  describe("a write that may have run and a pin that shows something else", () => {
    it("leaves an unknown attempt pending on a peer's value and on a deletion, until its 30 s bound", async () => {
      const { h, written } = await unknownMarked();

      h.observe([titled("a", "peer")]);
      await h.settle();
      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();

      await h.advance(SETTLE_MS - 1);
      expect(h.command(written.commandId)).toMatchObject({
        state: "pending",
        delivery: "unknown-outcome",
      });
      await h.advance(1);
      expect(h.command(written.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });

    it("keeps a committed write committed on a later peer value", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.commit(written.commandId);
      await h.settle();

      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("committed");
    });
  });

  describe("the values a write's field may show with no peer's edit", () => {
    it("sends the value the person started from alone when nothing is ahead", async () => {
      const h = makeHarness();
      const write = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.settle();

      expect(h.requests).toEqual([
        { commandId: write.commandId, attempt: 1, fieldValues: ["base"] },
      ]);
    });

    it.each([
      [
        "committed",
        async (h: Harness, commandId: string) => {
          await h.commit(commandId);
        },
        ["base", "t1"],
      ],
      [
        "expired unconfirmed",
        async (h: Harness, commandId: string) => {
          await h.loseOutcome(commandId);
          await h.settle();
          await h.advance(SETTLE_MS);
        },
        ["base", "t1"],
      ],
      [
        "was rejected after an attempt that may have run",
        async (h: Harness, commandId: string) => {
          await h.loseOutcome(commandId);
          await h.settle();
          h.queue.retry(commandId);
          await h.reject(commandId);
        },
        ["base", "t1"],
      ],
      [
        "was rejected on its first attempt",
        async (h: Harness, commandId: string) => {
          await h.reject(commandId);
        },
        ["base"],
      ],
    ] as const)(
      "sends the write behind one that %s with what that one may have set",
      async (_label, end, expected) => {
        const h = makeHarness();
        const ahead = h.enqueueRename("a", "t1", baselineAt("base"));
        const behind = h.enqueueRename("a", "t2", baselineAt("base"));

        await end(h, ahead.commandId);
        await h.settle();

        expect(valuesSent(h, behind.commandId)).toEqual([expected]);
      },
    );

    it.each([
      [
        "takes its target 1 ms before 30 s have passed",
        async (h: Harness, commandId: string) => {
          await h.commit(commandId);
          await h.settle();
          await h.advance(SETTLE_MS - 1);
        },
        ["base", "t1"],
      ],
      [
        "does not once 30 s have passed",
        async (h: Harness, commandId: string) => {
          await h.commit(commandId);
          await h.settle();
          await h.advance(SETTLE_MS);
        },
        ["base"],
      ],
      [
        "does not once an answer has shown the commit",
        async (h: Harness, commandId: string) => {
          await h.commit(commandId);
          await h.settle();
          h.observe([titled("a", "t1")]);
          h.observe([answered("a", { state: "unanswered" })]);
          await h.settle();
        },
        ["base"],
      ],
      [
        "does not when an answer showed it before the reply",
        async (h: Harness, commandId: string) => {
          await h.settle();
          h.observe([titled("a", "t1")]);
          h.observe([answered("a", { state: "unanswered" })]);
          await h.commit(commandId);
          await h.settle();
        },
        ["base"],
      ],
    ] as const)(
      "a write admitted after an earlier commit %s",
      async (_label, pass, expected) => {
        const h = makeHarness();
        const ahead = h.enqueueRename("a", "t1", baselineAt("base"));
        await pass(h, ahead.commandId);

        const later = h.enqueueRename("a", "t2", baselineAt("base"));
        await h.settle();

        expect(valuesSent(h, later.commandId)).toEqual([expected]);
      },
    );

    it("still counts an earlier write dismissed right after it committed", async () => {
      const h = makeHarness();
      const ahead = h.enqueueRename("a", "t1", baselineAt("base"));
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const behind = h.enqueueRename("a", "t2", baselineAt("base"));

      await h.commit(ahead.commandId);
      h.queue.discard(ahead.commandId);
      await h.settle();
      await h.commit(blocker.commandId);
      await h.settle();

      expect(valuesSent(h, behind.commandId)).toEqual([["base", "t1"]]);
    });

    it("takes the start of the earlier write of its field when it has none, and judges nothing with no earlier write", async () => {
      const h = makeHarness();
      const ahead = h.enqueueRename("a", "t1", baselineAt("base"));
      const behind = h.tryEnqueue(inheritedRename("t2"));
      if (behind === null) throw new Error("the rename was refused");
      await h.commit(ahead.commandId);
      await h.settle();
      expect(valuesSent(h, behind.commandId)).toEqual([["base", "t1"]]);

      const lone = makeHarness();
      const only = lone.tryEnqueue(inheritedRename("t1"));
      if (only === null) throw new Error("the rename was refused");
      await lone.settle();
      expect(valuesSent(lone, only.commandId)).toEqual([null]);
    });

    it.each([
      ["another field", statusIntent("a", 2, 0), renameOf(EPOCH, IDENTITY)],
      [
        "another artifact under the same id",
        renameOf(EPOCH, IDENTITY),
        renameOf(EPOCH, { kind: "ticket", createdAt: 101 }),
      ],
      [
        "another authority",
        renameOf(EPOCH, IDENTITY),
        renameOf("epoch-2", IDENTITY),
      ],
    ] as const)(
      "takes nothing from an earlier write of %s",
      async (_label, earlier, later) => {
        const h = makeHarness();
        const ahead = h.tryEnqueue(earlier);
        const behind = h.tryEnqueue(later);
        if (ahead === null || behind === null) {
          throw new Error("a write was refused");
        }

        await h.commit(ahead.commandId);
        await h.settle();

        expect(valuesSent(h, behind.commandId)).toEqual([["base"]]);
      },
    );

    it("sends a carried write with its baseline and the values it was confirmed on", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const carried = h.enqueueRename("a", "t1", baselineAt("base"));
      const behind = h.enqueueRename("a", "t2", baselineAt("base"));
      h.outcomes.adopt(h.command(carried.commandId), "epoch-2", ["t0"]);
      h.outcomes.adopt(h.command(behind.commandId), "epoch-2", []);

      await h.commit(blocker.commandId);
      await h.settle();
      expect(valuesSent(h, carried.commandId)).toEqual([["base", "t0"]]);

      await h.commit(carried.commandId);
      await h.settle();
      expect(valuesSent(h, behind.commandId)).toEqual([["base", "t0", "t1"]]);
    });
  });

  describe("admission", () => {
    // The baseline's artifact is a ticket.
    const lane = {
      pair: "state2Index1" as const,
      authorityEpoch: EPOCH,
      baseline: { identity: IDENTITY, value: 1 },
      identity: IDENTITY,
      destinationChain: null,
    };

    it.each([
      [
        "a blank title",
        { kind: "rename-artifact", artifactId: "a", title: "  \n", lane },
      ],
      [
        "a status for another kind than the baseline's artifact",
        {
          kind: "update-artifact-status",
          artifactId: "a",
          artifactType: "story",
          status: 2,
          lane,
        },
      ],
    ] as const)("refuses %s, and sends nothing", async (_label, intent) => {
      const h = makeHarness();

      expect(h.tryEnqueue(intent)).toBeNull();
      await h.settle();

      expect(h.queue.list()).toEqual([]);
      expect(h.sent).toEqual([]);
    });

    it("admits a status for the kind of the baseline's artifact", async () => {
      const h = makeHarness();

      const record = h.tryEnqueue({
        kind: "update-artifact-status",
        artifactId: "a",
        artifactType: "ticket",
        status: 2,
        lane,
      });
      await h.settle();

      expect(record).not.toBeNull();
      expect(h.sent).toHaveLength(1);
    });
  });

  describe("authority epochs", () => {
    it("never echoes a write admitted under the old epoch on evidence under the new one, and still expires it", async () => {
      const { h, written } = await unknownMarked();

      h.scope.current = { authorityEpoch: "epoch-2", cycle: 1 };
      h.observe([titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
      await h.advance(SETTLE_MS);
      expect(h.command(written.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });
  });

  describe("an echo before the request's result, then a retry", () => {
    async function retried() {
      const h = makeHarness();
      const written = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.settle();
      // The echo is in transit at a handoff while the request is out.
      h.scope.current = REOPENED;
      h.observeTagged(OLD_MODE, [titled("a", "t1")]);
      await h.failAfterSend(written.commandId);
      h.queue.retry(written.commandId);
      await h.settle();
      expect(h.command(written.commandId).attempts).toBe(2);
      return { h, written };
    }

    it("does not commit the second attempt on the first attempt's echo when its outcome is unknown", async () => {
      const { h, written } = await retried();

      await h.loseOutcome(written.commandId);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });

    it("does not count the second attempt's commit as shown by the first attempt's echo", async () => {
      const { h, written } = await retried();
      await h.commit(written.commandId);
      await h.settle();

      const later = h.enqueueRename("a", "t2", baselineAt("base"));
      await h.settle();

      expect(valuesSent(h, later.commandId)).toEqual([["base", "t1"]]);
    });
  });

  describe("an answer main heard while it had no scope", () => {
    it("is sent again under the new cycle unchanged and shows no attempt, while a fresh answer heard under it does", async () => {
      const { h, written } = await unknownMarked();

      h.scope.current = null;
      h.hear([titled("a", "new")]);
      h.moveTo(REOPENED);
      h.resend();
      await h.settle();
      expect(h.command(written.commandId).state).toBe("pending");

      h.observe([live("new", 0)]);
      await h.settle();
      expect(h.command(written.commandId).state).toBe("committed");
    });

    it("does not show a committed write either", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.commit(written.commandId);
      await h.settle();

      h.scope.current = null;
      h.hear([titled("a", "new")]);
      h.moveTo(REOPENED);
      h.resend();
      const later = h.enqueueRename("a", "later", baselineAt("base"));
      await h.settle();

      expect(valuesSent(h, later.commandId)).toEqual([["base", "new"]]);
    });
  });

  describe("record modes passing with no evidence between", () => {
    const FIRST = OLD_MODE;
    const SECOND: LaneRecordScope = { authorityEpoch: EPOCH, cycle: 2 };
    const THIRD: LaneRecordScope = { authorityEpoch: EPOCH, cycle: 3 };

    async function passed() {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.settle();
      await h.loseOutcome(written.commandId);
      await h.settle();
      h.moveTo(SECOND);
      h.moveTo(THIRD);
      return { h, written };
    }

    it("ignores evidence of the first mode before any of the third", async () => {
      const { h, written } = await passed();

      h.observeTagged(FIRST, [titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });

    it("accepts an observation of the second mode in flight before any of the third", async () => {
      const { h, written } = await passed();

      h.observeTagged(SECOND, [titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("committed");
    });

    it("ignores a late observation of the second mode once the third has sent", async () => {
      const { h, written } = await passed();

      h.observe([]);
      h.observeTagged(SECOND, [titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });
  });

  describe("a record-mode handoff", () => {
    it("lets a message tagged with the mode just left show an unknown attempt before any current message", async () => {
      const { h, written } = await unknownMarked();

      h.scope.current = REOPENED;
      h.observeTagged(OLD_MODE, [titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId)).toMatchObject({
        state: "committed",
        resolution: { kind: "committed", hostId: "host-1" },
      });
    });

    it("lets that message show a committed write", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.commit(written.commandId);
      await h.settle();

      h.scope.current = REOPENED;
      h.observeTagged(OLD_MODE, [titled("a", "new")]);
      const later = h.enqueueRename("a", "later", baselineAt("base"));
      await h.settle();

      expect(valuesSent(h, later.commandId)).toEqual([["base"]]);
    });

    it("ignores the same message once a message of the current mode has arrived", async () => {
      const { h, written } = await unknownMarked();

      h.scope.current = REOPENED;
      h.observe([]);
      h.observeTagged(OLD_MODE, [titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });

    it("ignores a message tagged with a mode the worker never held", async () => {
      const { h, written } = await unknownMarked();

      h.scope.current = REOPENED;
      h.observeTagged({ authorityEpoch: EPOCH, cycle: 7 }, [
        titled("a", "new"),
      ]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });

    it("shows nothing of this authority's commands from a message of another authority", async () => {
      const { h, written } = await unknownMarked();

      h.scope.current = { authorityEpoch: "epoch-2", cycle: 1 };
      h.observe([]);
      h.scope.current = { authorityEpoch: EPOCH, cycle: 1 };
      h.observe([]);
      h.observeTagged({ authorityEpoch: "epoch-2", cycle: 1 }, [
        titled("a", "new"),
      ]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });
  });

  describe("main's marks", () => {
    function echoRig() {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      return { h, head };
    }

    it("does not take an answer heard before the transport took the attempt for an echo, though it is sent again after a cycle change", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      // A write whose target is already the value the pin holds.
      const head = h.enqueueRename("a", "same", baselineAt("same"));
      h.observe([titled("a", "same")]);
      await h.commit(blocker.commandId);
      await h.loseOutcome(head.commandId);
      await h.settle();
      h.resend();
      await h.settle();

      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(SETTLE_MS);
      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });

    it("never confirms a retry the transport did not take, on a late mark of the first attempt and an answer heard after it", async () => {
      const { h, head } = echoRig();
      await h.loseOutcome(head.commandId);
      await h.settle();
      // Attempt 2 is never taken, so it has no mark.
      h.skipMark(head.commandId);
      h.queue.retry(head.commandId);
      await h.settle();
      expect(h.command(head.commandId).attempts).toBe(2);

      h.resend();
      h.observe([titled("a", "t1")]);
      await h.loseOutcome(head.commandId);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("pending");
      await h.advance(SETTLE_MS);
      expect(h.command(head.commandId).state).toBe("superseded");
    });

    it("keeps the newer attempt's mark when the first attempt's arrives later", async () => {
      const { h, head } = echoRig();
      await h.loseOutcome(head.commandId);
      await h.settle();
      h.queue.retry(head.commandId);
      await h.settle();
      await h.loseOutcome(head.commandId);
      await h.settle();

      // The old mark arrives again, after attempt 2's, then the echo.
      h.replayMark(head.commandId, 1);
      h.observe([titled("a", "t1")]);
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject({
        state: "committed",
        resolution: { hostId: "host-2" },
      });
    });
  });

  describe("a path changed by this device's own earlier move", () => {
    const ancestor = (artifactId: string, parentId: string | null) =>
      [{ artifactId, identity: IDENTITY, parentId }] as const;

    it("refuses to admit a move whose path link an earlier move puts elsewhere, pending or committed and not yet shown, and sends nothing for it", async () => {
      const h = makeHarness();
      const first = h.enqueueReparent(
        "b",
        "a",
        { identity: IDENTITY, value: null },
        ancestor("a", null),
      );
      const intent: EpicWriteCommandIntent = {
        kind: "reparent-artifact",
        artifactId: "a",
        parentId: "b",
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline: { identity: IDENTITY, value: null },
          identity: IDENTITY,
          destinationChain: ancestor("b", null),
        },
      };
      await h.settle();

      expect(h.tryEnqueue(intent)).toBeNull();
      await h.commit(first.commandId);
      await h.settle();
      expect(h.tryEnqueue(intent)).toBeNull();
      expect(h.sent).toEqual([`${first.commandId}#1`]);
    });

    function moveIntent(
      artifactId: string,
      parentId: string,
      pathParent: string | null,
      chain: readonly LaneChainLink[],
    ): EpicWriteCommandIntent {
      return {
        kind: "reparent-artifact",
        artifactId,
        parentId,
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline: { identity: IDENTITY, value: pathParent },
          identity: IDENTITY,
          destinationChain: chain,
        },
      };
    }

    it("judges a path against the latest committed earlier move of a link's artifact", async () => {
      const h = makeHarness();
      const first = h.enqueueReparent(
        "b",
        "x",
        { identity: IDENTITY, value: null },
        ancestor("x", null),
      );
      await h.commit(first.commandId);
      const second = h.enqueueReparent(
        "b",
        "a",
        { identity: IDENTITY, value: null },
        ancestor("a", null),
      );
      await h.settle();
      await h.commit(second.commandId);
      await h.settle();

      // The path names `b` under `a`, where its latest committed move put it.
      expect(
        h.enqueueReparent("c", "b", { identity: IDENTITY, value: null }, [
          { artifactId: "b", identity: IDENTITY, parentId: "a" },
          { artifactId: "a", identity: IDENTITY, parentId: null },
        ]),
      ).toBeTruthy();
    });

    it("admits a path through a link a peer moved on, once an answer has shown the committed move, and refuses it while none has", async () => {
      const through = (h: Harness) =>
        h.tryEnqueue(
          moveIntent("z", "x", null, [
            { artifactId: "x", identity: IDENTITY, parentId: "q" },
            { artifactId: "q", identity: IDENTITY, parentId: null },
          ]),
        );
      const shownFirst = makeHarness();
      const moved = shownFirst.enqueueReparent(
        "x",
        "p",
        { identity: IDENTITY, value: null },
        ancestor("p", null),
      );
      await shownFirst.settle();
      await shownFirst.commit(moved.commandId);
      await shownFirst.settle();
      shownFirst.observe([parentedUnder("x", "p")]);
      shownFirst.observe([parentedUnder("x", "q")]);
      await shownFirst.settle();

      const unshown = makeHarness();
      const ahead = unshown.enqueueReparent(
        "x",
        "p",
        { identity: IDENTITY, value: null },
        ancestor("p", null),
      );
      await unshown.settle();
      await unshown.commit(ahead.commandId);
      await unshown.settle();

      expect(through(shownFirst)).not.toBeNull();
      expect(through(unshown)).toBeNull();
    });

    it("admits a path through a link whose committed move an answer has shown, while a later move of the same chain is still sending and its own echo has arrived", async () => {
      const h = makeHarness();
      const toP = h.enqueueReparent(
        "x",
        "p",
        { identity: IDENTITY, value: null },
        ancestor("p", null),
      );
      h.enqueueReparent(
        "x",
        "r",
        { identity: IDENTITY, value: null },
        ancestor("r", null),
      );
      await h.settle();
      await h.commit(toP.commandId);
      await h.settle();
      h.observe([parentedUnder("x", "p")]);
      await h.settle();
      h.observe([parentedUnder("x", "r")]);
      await h.settle();

      expect(
        h.tryEnqueue(
          moveIntent("z", "x", null, [
            { artifactId: "x", identity: IDENTITY, parentId: "r" },
            { artifactId: "r", identity: IDENTITY, parentId: null },
          ]),
        ),
      ).not.toBeNull();
    });

    it("refuses a path through a committed move while a pending corrective move to the row's parent waits, and sends nothing for it", async () => {
      const h = makeHarness();
      const committed = h.enqueueReparent(
        "b",
        "a",
        { identity: IDENTITY, value: null },
        ancestor("a", null),
      );
      await h.commit(committed.commandId);
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const corrective = h.tryEnqueue(moveIntent("b", "a", null, []));
      await h.settle();

      // `b`'s row still shows the root, which the pending move to it names.
      expect(
        h.tryEnqueue(moveIntent("a", "b", null, ancestor("b", null))),
      ).toBeNull();
      expect(corrective).not.toBeNull();
      await h.commit(blocker.commandId);
      await h.settle();
      expect(h.sent).toEqual([
        `${committed.commandId}#1`,
        `${blocker.commandId}#1`,
        `${corrective?.commandId}#1`,
      ]);
    });

    it("refuses a path through a link whose artifact any pending earlier move puts elsewhere", async () => {
      const h = makeHarness();
      h.enqueueReparent(
        "x",
        "p",
        { identity: IDENTITY, value: null },
        ancestor("p", null),
      );
      h.enqueueReparent(
        "x",
        "q",
        { identity: IDENTITY, value: null },
        ancestor("q", null),
      );
      await h.settle();

      expect(
        h.tryEnqueue(
          moveIntent("z", "x", null, [
            { artifactId: "x", identity: IDENTITY, parentId: "q" },
            { artifactId: "q", identity: IDENTITY, parentId: null },
          ]),
        ),
      ).toBeNull();
    });

    it("sends a move whose path link the earlier move put where the path names it", async () => {
      const h = makeHarness();
      const first = h.enqueueReparent(
        "b",
        "a",
        { identity: IDENTITY, value: null },
        ancestor("a", null),
      );
      const second = h.enqueueReparent(
        "c",
        "b",
        { identity: IDENTITY, value: null },
        [
          { artifactId: "b", identity: IDENTITY, parentId: "a" },
          { artifactId: "a", identity: IDENTITY, parentId: null },
        ],
      );
      await h.settle();

      await h.commit(first.commandId);
      await h.settle();

      expect(h.sent).toContain(`${second.commandId}#1`);
    });

    it("keeps a committed move with no identity counting against admission, though an answer shows its target", async () => {
      const h = makeHarness();
      const first = h.enqueueReparent("b", "a", null, pathThrough("a"));
      await h.commit(first.commandId);
      await h.settle();
      h.observe([parentedUnder("b", "a")]);
      await h.settle();

      expect(
        h.tryEnqueue({
          kind: "reparent-artifact",
          artifactId: "a",
          parentId: "b",
          lane: {
            pair: "state2Index1",
            authorityEpoch: EPOCH,
            baseline: baselineAt(null),
            identity: IDENTITY,
            destinationChain: pathThrough("b"),
          },
        }),
      ).toBeNull();
    });
  });

  describe("an attempt an answer has shown", () => {
    it("commits on an answer in transit under the mode just left while no mode is current, and is never settled unconfirmed", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.settle();
      await h.loseOutcome(written.commandId);
      await h.settle();
      expect(h.command(written.commandId).state).toBe("pending");

      h.scope.current = null;
      h.outcomes.followRecordMode();
      h.observeTagged(OLD_MODE, [titled("a", "new")]);
      await h.settle();
      expect(h.command(written.commandId).state).toBe("committed");

      await h.advance(SETTLE_MS + 1);
      expect(h.command(written.commandId).state).toBe("committed");
    });

    it.each([
      ["the reply arrives", "commit"],
      ["the reply is lost", "loseOutcome"],
    ] as const)(
      "ends committed on a deletion that follows it, when %s",
      async (_label, end) => {
        const h = makeHarness();
        const written = h.enqueueRename("a", "new", baselineAt("base"));
        await h.settle();
        h.observe([titled("a", "new")]);
        h.observe([answered("a", { state: "deleted" })]);

        await h[end](written.commandId);
        await h.settle();

        expect(h.command(written.commandId).state).toBe("committed");
      },
    );
  });

  describe("a move begun with no raw row, in the window after the worker finished an earlier one", () => {
    const ancestor = (artifactId: string) =>
      [{ artifactId, identity: IDENTITY, parentId: null }] as const;
    const toR = (
      identity: LaneWriteIntentIdentity,
    ): EpicWriteCommandIntent => ({
      kind: "reparent-artifact",
      artifactId: "x",
      parentId: "r",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: null,
        identity,
        destinationChain: ancestor("r"),
      },
    });
    const throughX: EpicWriteCommandIntent = {
      kind: "reparent-artifact",
      artifactId: "z",
      parentId: "x",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: baselineAt(null),
        identity: IDENTITY,
        destinationChain: [
          { artifactId: "x", identity: IDENTITY, parentId: "q" },
          { artifactId: "q", identity: IDENTITY, parentId: null },
        ],
      },
    };

    /** x→p shown and finished, x→r sent with its reply lost, then a peer moves x to q. */
    async function afterPeerMove(identity: LaneWriteIntentIdentity) {
      const h = makeHarness();
      const first = h.enqueueReparent(
        "x",
        "p",
        baselineAt(null),
        ancestor("p"),
      );
      await h.settle();
      h.observe([parentedUnder("x", "p")]);
      await h.commit(first.commandId);
      await h.settle();
      expect(h.command(first.commandId).state).toBe("committed");

      const second = h.tryEnqueue(toR(identity));
      if (second === null) throw new Error("the second move was refused");
      await h.settle();
      await h.loseOutcome(second.commandId);
      await h.settle();
      h.observe([parentedUnder("x", "r")]);
      h.observe([parentedUnder("x", "q")]);
      await h.settle();
      return { h, second };
    }

    it("takes the inherited identity from its intent, shows the move on the answer under r, and admits a path through x under q", async () => {
      const { h, second } = await afterPeerMove(IDENTITY);

      expect(h.command(second.commandId).state).toBe("committed");
      expect(h.tryEnqueue(throughX)).not.toBeNull();
    });

    it("has no identity to show the move by when the intent carries none, and keeps the veto until its bound", async () => {
      const { h, second } = await afterPeerMove(null);

      expect(h.command(second.commandId).state).toBe("pending");
      expect(h.tryEnqueue(throughX)).toBeNull();

      await h.advance(SETTLE_MS + 1);
      expect(h.tryEnqueue(throughX)).not.toBeNull();
    });
  });

  describe("a move acknowledged with no show, then passed by a later one that an answer shows", () => {
    const ancestor = (artifactId: string) =>
      [{ artifactId, identity: IDENTITY, parentId: null }] as const;
    const throughX: EpicWriteCommandIntent = {
      kind: "reparent-artifact",
      artifactId: "z",
      parentId: "x",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: baselineAt(null),
        identity: IDENTITY,
        destinationChain: [
          { artifactId: "x", identity: IDENTITY, parentId: "q" },
          { artifactId: "q", identity: IDENTITY, parentId: null },
        ],
      },
    };

    async function shownBehindAcknowledged(pendingBehind: boolean) {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt(null), ancestor("p"));
      const toR = h.enqueueReparent("x", "r", baselineAt(null), ancestor("r"));
      if (pendingBehind) {
        h.enqueueReparent("x", "q", baselineAt(null), ancestor("q"));
      }
      await h.settle();
      await h.commit(toP.commandId);
      await h.settle();
      h.observe([parentedUnder("x", "r")]);
      await h.commit(toR.commandId);
      await h.settle();
      h.observe([parentedUnder("x", "q")]);
      await h.settle();
      return { h, toP, toR };
    }

    it("keeps the earlier move passed when a move of the chain is still pending and the shown one is dismissed", async () => {
      const { h, toR } = await shownBehindAcknowledged(true);
      expect(h.tryEnqueue(throughX)).not.toBeNull();

      h.queue.discard(toR.commandId);
      await h.settle();

      expect(h.tryEnqueue(throughX)).not.toBeNull();
    });

    it("admits a path through x under q, and still does once the shown move is dismissed", async () => {
      const { h, toR } = await shownBehindAcknowledged(false);
      expect(h.tryEnqueue(throughX)).not.toBeNull();

      h.queue.discard(toR.commandId);
      await h.settle();

      expect(h.tryEnqueue(throughX)).not.toBeNull();
    });
  });

  describe("a move passed by a later shown one, dismissed before the queue's follow runs", () => {
    const ancestor = (artifactId: string) =>
      [{ artifactId, identity: IDENTITY, parentId: null }] as const;
    const throughXUnderO: EpicWriteCommandIntent = {
      kind: "reparent-artifact",
      artifactId: "z",
      parentId: "x",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: baselineAt(null),
        identity: IDENTITY,
        destinationChain: [
          { artifactId: "x", identity: IDENTITY, parentId: "o" },
          { artifactId: "o", identity: IDENTITY, parentId: null },
        ],
      },
    };

    async function dismissedAt(settleBefore: boolean) {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      const toR = h.enqueueReparent("x", "r", baselineAt("o"), ancestor("r"));
      h.enqueueReparent("x", "o", baselineAt("o"), ancestor("o"));
      await h.settle();
      await h.commit(toP.commandId);
      await h.settle();
      h.observe([parentedUnder("x", "r")]);
      h.observe([parentedUnder("x", "o")]);
      await h.commit(toR.commandId);
      if (settleBefore) await h.settle();
      h.queue.discard(toR.commandId);
      return h;
    }

    it("is still passed when the dismissal comes before the scheduled follow, so a path with x under o is admitted", async () => {
      const h = await dismissedAt(false);

      expect(h.tryEnqueue(throughXUnderO)).not.toBeNull();
    });

    it("is passed when the follow runs first", async () => {
      const h = await dismissedAt(true);

      expect(h.tryEnqueue(throughXUnderO)).not.toBeNull();
    });
  });

  describe("an earlier committed move on another incarnation of the id", () => {
    const REPLACEMENT = { kind: "ticket", createdAt: 101 } as const;
    const ancestor = (artifactId: string) =>
      [{ artifactId, identity: IDENTITY, parentId: null }] as const;
    const throughX = (
      identity: LaneChainLink["identity"],
    ): EpicWriteCommandIntent => ({
      kind: "reparent-artifact",
      artifactId: "y",
      parentId: "x",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: baselineAt(null),
        identity: IDENTITY,
        destinationChain: [
          { artifactId: "x", identity, parentId: "q" },
          { artifactId: "q", identity: IDENTITY, parentId: null },
        ],
      },
    });
    /** The pin of x as main showed it as the reply came back: the artifact the move was made on. */
    const OWN: LaneReplySighting["answer"] = {
      state: "live",
      identity: IDENTITY,
      title: "same",
      status: null,
      parentId: "o",
    };
    const sighting = (
      answer: LaneReplySighting["answer"],
      heardUnder: LaneReplySighting["heardUnder"],
      attempt: number,
    ): LaneReplySighting => ({ attempt, heardUnder, answer });
    const CURRENT = { authorityEpoch: EPOCH, cycle: 1 };

    /** x→p is sent and acknowledged with main's `seen`; `null` is a reply carrying none. */
    async function movedSeeing(seen: LaneReplySighting | null) {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      await h.settle();
      await h.commitSeeing(toP.commandId, seen);
      await h.settle();
      return { h, toP };
    }

    it("does not veto a path through the replacement when main saw the artifact the move was made on at the reply, though it would that artifact", async () => {
      const { h } = await movedSeeing(sighting(OWN, CURRENT, 1));

      expect(h.tryEnqueue(throughX(REPLACEMENT))).not.toBeNull();
      expect(h.tryEnqueue(throughX(IDENTITY))).toBeNull();
    });

    it("still vetoes a path through the replacement while the move is pending, since its request names only the id", async () => {
      const h = makeHarness();
      h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      await h.settle();

      expect(h.tryEnqueue(throughX(REPLACEMENT))).toBeNull();
    });

    it("keeps the veto until the bound when main's pin was pending at the reply, since the request may have landed on the replacement", async () => {
      const { h } = await movedSeeing(
        sighting({ state: "unanswered" }, CURRENT, 1),
      );

      expect(h.tryEnqueue(throughX(REPLACEMENT))).toBeNull();
      await h.advance(SETTLE_MS + 1);
      expect(h.tryEnqueue(throughX(REPLACEMENT))).not.toBeNull();
    });

    it.each([
      ["a reply carrying no sighting", null],
      ["a sighting of another attempt", sighting(OWN, CURRENT, 2)],
      ["a sighting taken under no record mode", sighting(OWN, null, 1)],
      [
        "a sighting taken under another authority",
        sighting(OWN, { authorityEpoch: "epoch-2", cycle: 1 }, 1),
      ],
      ["a deleted answer", sighting({ state: "deleted" }, CURRENT, 1)],
      ["an unknown id", sighting({ state: "unknownId" }, CURRENT, 1)],
      [
        "another artifact's live answer",
        sighting({ ...OWN, identity: REPLACEMENT }, CURRENT, 1),
      ],
    ] as const)("never exempts the move on %s", async (_label, seen) => {
      const { h } = await movedSeeing(seen);

      expect(h.tryEnqueue(throughX(REPLACEMENT))).toBeNull();
    });

    describe("a pin change between main's sighting and the reply's delivery", () => {
      it("is judged by the sighting: a pin that went pending after it still exempts", async () => {
        const h = makeHarness();
        const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
        await h.settle();
        h.observe([parentedUnder("x", "o")]);
        h.applied(toP.commandId, sighting(OWN, CURRENT, 1));
        h.observe([answered("x", { state: "unanswered" })]);
        await h.commit(toP.commandId);
        await h.settle();

        expect(h.tryEnqueue(throughX(REPLACEMENT))).not.toBeNull();
      });

      it("is judged by the sighting: a pin that is live again after it still vetoes", async () => {
        const h = makeHarness();
        const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
        await h.settle();
        h.observe([answered("x", { state: "unanswered" })]);
        h.applied(toP.commandId, sighting({ state: "unanswered" }, CURRENT, 1));
        h.observe([parentedUnder("x", "o")]);
        await h.commit(toP.commandId);
        await h.settle();

        expect(h.tryEnqueue(throughX(REPLACEMENT))).toBeNull();
      });
    });
  });

  describe("a committed move's path veto, kept apart from its command", () => {
    const REPLACEMENT = { kind: "ticket", createdAt: 101 } as const;
    const ancestor = (artifactId: string) =>
      [{ artifactId, identity: IDENTITY, parentId: null }] as const;
    /** A move of y through x, which stands under `parentId` as `identity`. */
    const throughX = (
      identity: LaneChainLink["identity"],
      parentId: string | null,
    ): EpicWriteCommandIntent => ({
      kind: "reparent-artifact",
      artifactId: "y",
      parentId: "x",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: baselineAt(null),
        identity: IDENTITY,
        destinationChain: [
          { artifactId: "x", identity, parentId },
          ...(parentId === null
            ? []
            : [{ artifactId: parentId, identity: IDENTITY, parentId: null }]),
        ],
      },
    });
    const live = (
      identity: LaneChainLink["identity"],
      parentId: string | null,
    ): LaneReplySighting["answer"] => ({
      state: "live",
      identity,
      title: "same",
      status: null,
      parentId,
    });
    const CURRENT = { authorityEpoch: EPOCH, cycle: 1 };

    /** x→p is sent while the replacement answers live at the root; its reply comes back. */
    async function replacedAtReply() {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      await h.settle();
      h.observe([answered("x", live(REPLACEMENT, null))]);
      await h.commitSeeing(toP.commandId, {
        attempt: 1,
        heardUnder: CURRENT,
        answer: live(REPLACEMENT, null),
      });
      await h.settle();
      return h;
    }

    it("stands on a move whose reply main saw on the replacement, until 30 s from its commit", async () => {
      const h = await replacedAtReply();

      expect(h.tryEnqueue(throughX(REPLACEMENT, null))).toBeNull();
      await h.advance(SETTLE_MS - 1);
      expect(h.tryEnqueue(throughX(REPLACEMENT, null))).toBeNull();
      await h.advance(1);
      expect(h.tryEnqueue(throughX(REPLACEMENT, null))).not.toBeNull();
    });

    it("stands after the person dismisses the move, while the pin is pending, until its bound", async () => {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      await h.settle();
      h.observe([answered("x", { state: "unanswered" })]);
      await h.commitSeeing(toP.commandId, {
        attempt: 1,
        heardUnder: CURRENT,
        answer: { state: "unanswered" },
      });
      h.queue.discard(toP.commandId);
      await h.settle();

      expect(h.tryEnqueue(throughX(REPLACEMENT, null))).toBeNull();
      await h.advance(SETTLE_MS - 1);
      expect(h.tryEnqueue(throughX(REPLACEMENT, null))).toBeNull();
      await h.advance(1);
      expect(h.tryEnqueue(throughX(REPLACEMENT, null))).not.toBeNull();
    });

    it("is not lifted by a peer's parent, but by an answer that shows the move's own", async () => {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      await h.settle();
      await h.commit(toP.commandId);
      await h.settle();
      h.observe([parentedUnder("x", "q")]);
      await h.settle();

      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).toBeNull();
      h.observe([parentedUnder("x", "p")]);
      await h.settle();
      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).not.toBeNull();
    });

    it("is not lifted by an answer of its own parent that main heard before the mark", async () => {
      const h = makeHarness();
      h.hear([parentedUnder("x", "p")]);
      const toP = h.enqueueReparent("x", "p", baselineAt("p"), ancestor("p"));
      await h.settle();
      await h.commit(toP.commandId);
      await h.settle();
      h.resend();
      await h.settle();

      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).toBeNull();
    });

    it("is not taken again when its command stays listed past the bound and the queue publishes later", async () => {
      const h = makeHarness();
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
      await h.settle();
      await h.commit(toP.commandId);
      await h.settle();
      await h.advance(SETTLE_MS + 1);
      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).not.toBeNull();

      h.enqueueRename("other", "later", baselineAt("base"));
      await h.settle();

      expect(h.command(toP.commandId).state).not.toBe("pending");
      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).not.toBeNull();
    });

    it("is decided by the latest committed move: a shown one lifts the earlier unshown one, whether it is dismissed or not", async () => {
      for (const dismiss of [false, true]) {
        const h = makeHarness();
        const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
        await h.advance(1);
        const toR = h.enqueueReparent("x", "r", baselineAt("o"), ancestor("r"));
        await h.settle();
        await h.commit(toP.commandId);
        await h.settle();
        h.observe([parentedUnder("x", "r")]);
        await h.commit(toR.commandId);
        await h.settle();
        if (dismiss) h.queue.discard(toR.commandId);
        await h.settle();

        expect(h.tryEnqueue(throughX(IDENTITY, "r"))).not.toBeNull();
        await h.advance(SETTLE_MS + 1);
        expect(h.tryEnqueue(throughX(IDENTITY, "r"))).not.toBeNull();
      }
    });
  });

  describe("a move committed while no mode is current", () => {
    const path = (parentId: string | null): readonly LaneChainLink[] => [
      { artifactId: "x", identity: IDENTITY, parentId },
      { artifactId: "q", identity: IDENTITY, parentId: null },
    ];
    const throughX = (parentId: string | null): EpicWriteCommandIntent => ({
      kind: "reparent-artifact",
      artifactId: "z",
      parentId: "x",
      lane: {
        pair: "state2Index1",
        authorityEpoch: EPOCH,
        baseline: baselineAt(null),
        identity: IDENTITY,
        destinationChain: path(parentId),
      },
    });

    async function committedInTheGap() {
      const h = makeHarness();
      const moved = h.enqueueReparent(
        "x",
        "p",
        baselineAt(null),
        pathThrough("p"),
      );
      await h.settle();
      h.scope.current = null;
      h.outcomes.followRecordMode();
      await h.commit(moved.commandId);
      await h.settle();
      return h;
    }

    it("is bounded 30 s from its commit even though no mode returns until later, and is then never held again", async () => {
      const h = await committedInTheGap();

      await h.advance(SETTLE_MS + 1);
      h.moveTo(REOPENED);
      await h.settle();

      expect(h.tryEnqueue(throughX("q"))).not.toBeNull();
    });

    it("still ends 30 s from the commit when a mode returns before then", async () => {
      const h = await committedInTheGap();

      await h.advance(10_000);
      h.moveTo(REOPENED);
      await h.settle();
      expect(h.tryEnqueue(throughX("q"))).toBeNull();

      await h.advance(SETTLE_MS - 10_000);
      expect(h.tryEnqueue(throughX("q"))).not.toBeNull();
    });
  });
});
