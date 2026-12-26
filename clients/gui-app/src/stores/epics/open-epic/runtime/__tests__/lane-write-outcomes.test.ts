import { describe, expect, it } from "vitest";
import {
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
  EpicWriteCommandTransportUnavailableError,
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
  type LaneChainLink,
  type LaneWriteAdmission,
  type LaneWriteBaseline,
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
  return error instanceof UnknownOutcomeError
    ? { kind: "unknown-outcome", reason: "dropped" }
    : {
        kind: "queued",
        reason: "offline",
        boundedRetry: false,
        retryAfterMs: null,
      };
}

/** A pin answer before main numbers it. */
type HeardPin = Omit<LanePinObservation, "seq" | "heardUnder">;

interface Harness {
  readonly queue: CommandQueue<EpicWriteCommandIntent>;
  readonly outcomes: LaneWriteOutcomes;
  readonly scope: { current: LaneRecordScope | null };
  /** Commands whose request went out, as `commandId#attempt`, in order. */
  readonly sent: string[];
  /** Fails the next send of the command before its request is handed out. */
  refuseBeforeDispatch(commandId: string): void;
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
  /** Main does not mark the command's next attempt: it never handed it over. */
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
  const gates = new Map<string, Deferred>();
  const refusals = new Set<string>();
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
    onResolved: () => undefined,
    // Async, as the runtime's send is: a refusal is a rejection, not a throw.
    send: async (command) => {
      // Main ends a superseded write only on the answer it still holds.
      const supersededBy = outcomes?.supersededBy(command) ?? null;
      if (
        supersededBy !== null &&
        "artifactId" in command.intent &&
        heardPins.get(command.intent.artifactId)?.seq === supersededBy
      ) {
        return {
          kind: "superseded",
          observedAtMs: now,
          via: "authoritative-projection",
        };
      }
      if (refusals.delete(command.commandId)) {
        throw new EpicWriteCommandTransportUnavailableError();
      }
      hosts.set(command.commandId, `host-${command.attempts}`);
      outcomes?.sent(command);
      if (!unmarked.delete(command.commandId)) {
        owedMarks.push({
          commandId: command.commandId,
          attempt: command.attempts,
          observedThrough: numbered,
        });
      }
      sent.push(`${command.commandId}#${command.attempts}`);
      const gate = deferred();
      gates.set(command.commandId, gate);
      return gate.promise;
    },
  });
  const created = createLaneWriteOutcomes({
    environment,
    queue,
    scope: () => scope.current,
    attemptedHost: (commandId) => hosts.get(commandId) ?? null,
  });
  outcomes = created;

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
    refuseBeforeDispatch: (commandId) => {
      refusals.add(commandId);
    },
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
    settle: async () => {
      await nextMacrotask();
      // Main delivers the marks it owes as soon as it hands a request over.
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

const SUPERSEDED_BY_PIN: CommandResolution = {
  kind: "superseded",
  observedAtMs: expect.any(Number) as number,
  via: "authoritative-projection",
};

describe("createLaneWriteOutcomes", () => {
  describe("supersession", () => {
    it("ends a queued tail behind a sending head on a third value at its turn, unsent, and judges the head again once it settles", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.settle();

      h.observe([titled("a", "third")]);
      await h.settle();

      expect(h.command(tail.commandId).state).toBe("pending");
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });

      // The third value stays heard: once the head is no longer sending it is
      // judged against it.
      await h.commit(head.commandId);
      await h.settle();
      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.command(tail.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([`${head.commandId}#1`]);
    });

    it("settles nothing while the only command is sending, whatever the pin shows", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      await h.settle();

      h.observe([titled("a", "peer")]);
      await h.settle();
      h.observe([titled("a", "head")]);
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "sending",
      });
    });

    it("moves a committed write to superseded on a later peer value until the pin shows the chain's last value", async () => {
      const h = makeHarness();
      const first = h.enqueueRename("a", "first", baselineAt("base"));
      await h.commit(first.commandId);
      await h.settle();

      h.observe([titled("a", "peer")]);
      await h.settle();
      expect(h.command(first.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });

      const second = h.enqueueRename("a", "second", baselineAt("first"));
      await h.commit(second.commandId);
      await h.settle();
      h.observe([titled("a", "second")]);
      await h.settle();
      h.observe([titled("a", "peer")]);
      await h.settle();
      expect(h.command(second.commandId).state).toBe("committed");
    });

    it("stops judging a committed chain 30 s after its last commit when no echo came", async () => {
      const h = makeHarness();
      const write = h.enqueueRename("a", "mine", baselineAt("base"));
      await h.commit(write.commandId);
      await h.settle();

      await h.advance(SETTLE_MS);
      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(write.commandId).state).toBe("committed");
    });

    it("ends every member not sending on a deletion, each at its turn, and settles nothing on an unknown id or no answer", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.settle();

      h.observe([answered("a", { state: "unknownId" })]);
      await h.settle();
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();
      h.observe([answered("a", { state: "unanswered" })]);
      await h.settle();
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();
      expect(h.command(tail.commandId).state).toBe("pending");

      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();
      expect(h.command(tail.commandId).state).toBe("pending");
      expect(h.command(head.commandId).state).toBe("pending");

      await h.commit(head.commandId);
      await h.settle();
      expect(h.command(tail.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([`${head.commandId}#1`]);
    });

    it("supersedes a write whose artifact id now holds another artifact: a different createdAt, or a different kind", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt(null));
      const sameKind = h.enqueueRename("a", "x", baselineAt("base"));
      const otherKind = h.enqueueRename("b", "y", baselineAt("base"));
      await h.settle();

      h.observe([
        answered("a", {
          state: "live",
          identity: { kind: "ticket", createdAt: 101 },
          title: "base",
          status: null,
          parentId: null,
        }),
      ]);
      await h.settle();
      expect(
        h.outcomes.supersededBy(h.command(otherKind.commandId)),
      ).toBeNull();

      h.observe([
        answered("b", {
          state: "live",
          identity: { kind: "story", createdAt: 100 },
          title: "base",
          status: null,
          parentId: null,
        }),
      ]);
      await h.settle();
      expect(h.command(sameKind.commandId).state).toBe("pending");
      expect(h.command(otherKind.commandId).state).toBe("pending");
      expect(h.command(blocker.commandId).state).toBe("pending");

      await h.commit(blocker.commandId);
      await h.settle();
      expect(h.command(sameKind.commandId).state).toBe("superseded");
      expect(h.command(otherKind.commandId).state).toBe("superseded");
      expect(h.sent).toEqual([`${blocker.commandId}#1`]);
    });

    it("settles an unknown head at once and ends its queued tail at its turn, unsent", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();

      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("superseded");
      expect(h.command(tail.commandId).state).toBe("superseded");
      expect(h.sent).toEqual([`${head.commandId}#1`]);
    });

    it("judges a chain with no baseline on a deletion alone", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt(null));
      const write = h.enqueueReparent("a", "p2", null, null);
      await h.settle();

      h.observe([parentedUnder("a", "p1")]);
      await h.settle();
      expect(h.outcomes.supersededBy(h.command(write.commandId))).toBeNull();

      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();
      expect(h.command(write.commandId).state).toBe("pending");
      expect(h.command(blocker.commandId).state).toBe("pending");

      await h.commit(blocker.commandId);
      await h.settle();
      expect(h.command(write.commandId).state).toBe("superseded");
      expect(h.sent).toEqual([`${blocker.commandId}#1`]);
    });

    it("ends a retried head at its turn on evidence already received, then the rest of its chain at theirs, and sends the next chain's command", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      const other = h.enqueueRename("b", "other", baselineAt("base"));
      await h.settle();
      // The head's value is an anchor while it is sent.
      h.observe([titled("a", "head")]);
      await h.settle();
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();

      // The attempt fails after its request went out; the retry reaches its
      // turn before the queue's publish is followed.
      await h.failAfterSend(head.commandId);
      h.queue.retry(head.commandId);
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.command(tail.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([`${head.commandId}#1`, `${other.commandId}#1`]);
    });

    it("sends a write superseded by an answer main has since replaced, though this side has not been told", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const write = h.enqueueRename("a", "mine", baselineAt("base"));
      await h.settle();
      h.observe([titled("a", "peer")]);
      await h.settle();

      h.hear([answered("a", { state: "unanswered" })]);
      await h.commit(blocker.commandId);
      await h.settle();

      expect(h.command(write.commandId).state).toBe("pending");
      expect(h.sent).toEqual([
        `${blocker.commandId}#1`,
        `${write.commandId}#1`,
      ]);
    });

    it("sends a write superseded by one answer and heard back at its baseline before its turn", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const write = h.enqueueRename("a", "mine", baselineAt("base"));
      await h.settle();
      h.observe([titled("a", "peer")]);
      await h.settle();
      h.observe([titled("a", "base")]);
      await h.settle();

      await h.commit(blocker.commandId);
      await h.settle();

      expect(h.command(write.commandId).state).toBe("pending");
      expect(h.sent).toEqual([
        `${blocker.commandId}#1`,
        `${write.commandId}#1`,
      ]);
    });

    it("ends a tail with no baseline of its own that an unknown head's baseline judged, though the head has settled by its turn", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.tryEnqueue({
        kind: "rename-artifact",
        artifactId: "a",
        title: "t2",
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline: null,
          identity: IDENTITY,
          destinationChain: null,
        },
      });
      if (tail === null) throw new Error("the rename was refused");
      await h.loseOutcome(head.commandId);
      await h.settle();

      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("superseded");
      expect(h.command(tail.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([`${head.commandId}#1`]);
    });
  });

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
      // A write to the title the artifact already has: its target is an anchor.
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

    it("ends the first attempt's bound on a retry and starts the next attempt's own when it goes unknown", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();
      await h.advance(10_000);

      // The retry's attempt is lost before the queue's publishes are
      // followed, so the first attempt's bound is still armed.
      h.queue.retry(head.commandId);
      await h.loseOutcome(head.commandId);
      await h.settle();
      expect(h.command(head.commandId).attempts).toBe(2);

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
    });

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

    it("treats an attempt refused before dispatch as unsent: evidence at its target supersedes it", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const head = h.enqueueRename("a", "mine", baselineAt("base"));
      h.refuseBeforeDispatch(head.commandId);
      await h.commit(blocker.commandId);
      await h.settle();
      expect(h.command(head.commandId)).toMatchObject({
        state: "pending",
        delivery: "queued",
      });
      expect(h.sent).toEqual([`${blocker.commandId}#1`]);

      h.observe([titled("a", "mine")]);
      await h.settle();
      expect(h.command(head.commandId).state).toBe("pending");

      h.queue.retry(head.commandId);
      await h.settle();

      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([`${blocker.commandId}#1`]);
    });
  });

  describe("scope", () => {
    it("ignores evidence under another epoch or cycle", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      // Main holds the answer the evidence below carries, under its number.
      h.hear([titled("a", "peer")]);
      const peer = [{ ...titled("a", "peer"), seq: 1, heardUnder: null }];

      h.outcomes.observe({
        authorityEpoch: "epoch-2",
        cycle: 1,
        pins: peer,
        dispatches: [],
      });
      h.outcomes.observe({
        authorityEpoch: EPOCH,
        cycle: 2,
        pins: peer,
        dispatches: [],
      });
      await h.settle();
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();

      h.outcomes.observe({
        authorityEpoch: EPOCH,
        cycle: 1,
        pins: peer,
        dispatches: [],
      });
      await h.settle();
      await h.commit(head.commandId);
      await h.settle();
      expect(h.command(tail.commandId).state).toBe("superseded");
      expect(h.sent).toEqual([`${head.commandId}#1`]);
    });

    it("lets an answer held from one cycle decide nothing under the next, with no new evidence", async () => {
      const h = makeHarness();
      const write = h.enqueueRename("a", "mine", baselineAt("base"));
      h.observe([titled("a", "peer")]);
      await h.settle();
      expect(h.command(write.commandId).delivery).toBe("sending");

      h.scope.current = { authorityEpoch: EPOCH, cycle: 2 };
      await h.commit(write.commandId);
      await h.settle();

      expect(h.command(write.commandId).state).toBe("committed");
    });

    it("does nothing with evidence while no record mode is current", async () => {
      const h = makeHarness();
      h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      h.scope.current = null;

      h.observe([titled("a", "peer")]);
      h.scope.current = { authorityEpoch: EPOCH, cycle: 1 };
      await h.settle();

      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();
      expect(h.command(tail.commandId).state).toBe("pending");
    });

    it("forgets what was heard of an artifact when a write on it is admitted", async () => {
      const stale = makeHarness();
      const first = stale.enqueueRename("a", "first", baselineAt("base"));
      stale.observe([titled("a", "peer")]);
      const second = stale.enqueueRename("a", "second", baselineAt("base"));
      await stale.commit(first.commandId);
      await stale.settle();
      expect(stale.sent).toEqual([
        `${first.commandId}#1`,
        `${second.commandId}#1`,
      ]);

      const fresh = makeHarness();
      const ahead = fresh.enqueueRename("a", "first", baselineAt("base"));
      fresh.observe([titled("a", "peer")]);
      const next = fresh.enqueueRename("a", "second", baselineAt("base"));
      fresh.observe([titled("a", "peer")]);
      await fresh.settle();
      await fresh.commit(ahead.commandId);
      await fresh.settle();
      expect(fresh.command(next.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(fresh.sent).toEqual([`${ahead.commandId}#1`]);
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
    it("never settles a write admitted under the old epoch on evidence under the new one, and still expires it", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "t1", baselineAt("base"));
      const tail = h.enqueueRename("a", "t2", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();

      h.scope.current = { authorityEpoch: "epoch-2", cycle: 1 };
      h.observe([titled("a", "peer")]);
      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("pending");
      expect(h.command(tail.commandId).state).toBe("pending");
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();
      await h.advance(SETTLE_MS);
      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: { via: UNCONFIRMED_WRITE_EXPIRY },
      });
    });
  });

  describe("each write's own anchors", () => {
    it("supersedes a later write that has a baseline when the pin leaves its anchors, though the first write has none", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const first = h.enqueueRename("a", "t1", null);
      const second = h.enqueueRename("a", "t2", baselineAt("base"));
      await h.settle();

      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.outcomes.supersededBy(h.command(first.commandId))).toBeNull();
      expect(h.command(second.commandId).state).toBe("pending");
      expect(h.command(blocker.commandId).state).toBe("pending");

      await h.commit(blocker.commandId);
      await h.settle();
      expect(h.command(first.commandId).state).toBe("pending");

      await h.commit(first.commandId);
      await h.settle();
      expect(h.command(second.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([
        `${blocker.commandId}#1`,
        `${first.commandId}#1`,
      ]);
    });

    it("anchors a write on its own baseline, and not an earlier write", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const first = h.enqueueRename("a", "t1", baselineAt("A"));
      const second = h.enqueueRename("a", "t2", baselineAt("B"));
      await h.settle();

      h.observe([titled("a", "B")]);
      await h.settle();
      await h.commit(blocker.commandId);
      await h.settle();

      expect(h.command(first.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.command(second.commandId).state).toBe("pending");
      expect(h.sent).toEqual([
        `${blocker.commandId}#1`,
        `${second.commandId}#1`,
      ]);
    });

    it("judges a write on the identity of its own baseline, and an earlier write on its own", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const first = h.enqueueRename("a", "t1", baselineAt("A"));
      const second = h.enqueueRename("a", "t2", {
        identity: { kind: "ticket", createdAt: 101 },
        value: "B",
      });
      await h.settle();

      h.observe([
        answered("a", {
          state: "live",
          identity: { kind: "ticket", createdAt: 101 },
          title: "B",
          status: null,
          parentId: null,
        }),
      ]);
      await h.settle();
      await h.commit(blocker.commandId);
      await h.settle();

      expect(h.command(first.commandId).state).toBe("superseded");
      expect(h.command(second.commandId).state).toBe("pending");
      expect(h.sent).toEqual([
        `${blocker.commandId}#1`,
        `${second.commandId}#1`,
      ]);
    });

    it("keeps a committed write when the pin shows the target of this device's later write", async () => {
      const h = makeHarness();
      const first = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.commit(first.commandId);
      const second = h.enqueueRename("a", "t2", baselineAt("t1"));
      await h.commit(second.commandId);
      await h.settle();

      h.observe([titled("a", "t2")]);
      await h.settle();

      expect(h.command(first.commandId).state).toBe("committed");
      expect(h.command(second.commandId).state).toBe("committed");
    });
  });

  describe("an artifact replaced under the same id", () => {
    it("never anchors the new artifact's write on a value the old artifact's write was sent with", async () => {
      const h = makeHarness();
      const sentOnOld = h.enqueueRename("a", "t1", baselineAt("base"));
      const onReplacement = h.enqueueRename("a", "t2", {
        identity: { kind: "ticket", createdAt: 101 },
        value: "other",
      });
      await h.settle();

      // A peer sets the replacement to the value the old write carried, and
      // only then does the old write's delayed ACK arrive.
      h.observe([
        answered("a", {
          state: "live",
          identity: { kind: "ticket", createdAt: 101 },
          title: "t1",
          status: null,
          parentId: null,
        }),
      ]);
      await h.commit(sentOnOld.commandId);
      await h.settle();

      expect(h.command(onReplacement.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([`${sentOnOld.commandId}#1`]);
    });
  });

  describe("a write with no baseline", () => {
    it("never anchors a replacement on the value it was sent with", async () => {
      const h = makeHarness();
      const noBaseline = h.enqueueRename("a", "t1", null);
      await h.commit(noBaseline.commandId);
      await h.settle();
      // The artifact is replaced under the same id, and a write with a
      // baseline of the replacement queues behind a sending one.
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const onReplacement = h.enqueueRename("a", "t2", {
        identity: { kind: "ticket", createdAt: 101 },
        value: "other",
      });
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
      await h.commit(blocker.commandId);
      await h.settle();

      expect(h.command(onReplacement.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.sent).toEqual([
        `${noBaseline.commandId}#1`,
        `${blocker.commandId}#1`,
      ]);
    });
  });

  describe("a committed chain whose tail names no artifact", () => {
    it("is not finished by an answer at its target: its move still counts against an admission until the bound", async () => {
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

  describe("what shows a write's attempt", () => {
    async function committedPair() {
      const h = makeHarness();
      const renamed = h.enqueueRename("a", "new", baselineAt("base"));
      await h.commit(renamed.commandId);
      const status = h.tryEnqueue(statusIntent("a", 2, 0));
      if (status === null) throw new Error("the status change was refused");
      await h.settle();
      await h.commit(status.commandId);
      await h.settle();
      return { h, renamed, status };
    }

    it("shows a rename and a status change on one artifact by one answer, so a later peer value supersedes neither", async () => {
      const { h, renamed, status } = await committedPair();

      h.observe([live("new", 2)]);
      h.observe([live("new", 1)]);
      await h.settle();

      expect(h.command(renamed.commandId).state).toBe("committed");
      expect(h.command(status.commandId).state).toBe("committed");
    });

    it("shows both from an answer still in transit at a handoff, and the peer value that follows supersedes neither", async () => {
      const { h, renamed, status } = await committedPair();

      h.scope.current = REOPENED;
      h.observeTagged(OLD_MODE, [live("new", 2)]);
      h.observe([live("new", 1)]);
      await h.settle();

      expect(h.command(renamed.commandId).state).toBe("committed");
      expect(h.command(status.commandId).state).toBe("committed");
    });

    it("lets an older answer of the same value end nothing of a later tail", async () => {
      const h = makeHarness();
      const first = h.enqueueRename("a", "B", baselineAt("base"));
      const second = h.enqueueRename("a", "C", baselineAt("B"));
      const third = h.enqueueRename("a", "B", baselineAt("C"));
      await h.settle();
      await h.commit(first.commandId);
      await h.settle();
      // The first B shows up while the second write is sending.
      h.observe([live("B", null)]);
      await h.commit(second.commandId);
      await h.settle();
      await h.commit(third.commandId);
      await h.settle();

      h.scope.current = REOPENED;
      h.observe([titled("a", "peer")]);
      await h.settle();

      // The first B shows the first write's own attempt, which stays history.
      expect(h.command(first.commandId).state).toBe("committed");
      for (const write of [second, third]) {
        expect(h.command(write.commandId).state).toBe("superseded");
      }
    });

    it("ends that chain when a fresh answer of the value comes after the tail's mark", async () => {
      const h = makeHarness();
      const first = h.enqueueRename("a", "B", baselineAt("base"));
      const second = h.enqueueRename("a", "C", baselineAt("B"));
      const third = h.enqueueRename("a", "B", baselineAt("C"));
      await h.settle();
      await h.commit(first.commandId);
      await h.settle();
      h.observe([live("B", null)]);
      await h.commit(second.commandId);
      await h.settle();
      await h.commit(third.commandId);
      await h.settle();
      h.observe([live("B", 0)]);

      h.scope.current = REOPENED;
      h.observe([titled("a", "peer")]);
      await h.settle();

      for (const write of [first, second, third]) {
        expect(h.command(write.commandId).state).toBe("committed");
      }
    });

    it("ends a chain on the answer that shows it, whether or not anything else has seen the commit, and a later peer value supersedes nothing", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.settle();
      h.observe([titled("a", "new")]);
      await h.commit(written.commandId);
      await h.settle();
      h.observe([titled("a", "new")]);
      h.scope.current = REOPENED;
      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("committed");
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

    it("does not end the chain when the second attempt is acknowledged: a peer value within 30 s supersedes it", async () => {
      const { h, written } = await retried();

      await h.commit(written.commandId);
      await h.settle();
      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("superseded");
    });
  });

  describe("a committed write that nothing shows", () => {
    it("is judged until its 30 s bound: a peer value before it supersedes, one after it does not", async () => {
      const before = makeHarness();
      const early = before.enqueueRename("a", "new", baselineAt("base"));
      await before.commit(early.commandId);
      await before.advance(SETTLE_MS - 1);
      before.observe([titled("a", "peer")]);
      await before.settle();
      expect(before.command(early.commandId).state).toBe("superseded");

      const after = makeHarness();
      const late = after.enqueueRename("a", "new", baselineAt("base"));
      await after.commit(late.commandId);
      await after.advance(SETTLE_MS);
      after.observe([titled("a", "peer")]);
      await after.settle();
      expect(after.command(late.commandId).state).toBe("committed");
    });
  });

  describe("an answer main heard while it had no scope", () => {
    async function unknownMarked() {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.settle();
      await h.loseOutcome(written.commandId);
      await h.settle();
      return { h, written };
    }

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

    it("does not end an all-committed chain either", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.commit(written.commandId);
      await h.settle();

      h.scope.current = null;
      h.hear([titled("a", "new")]);
      h.moveTo(REOPENED);
      h.resend();
      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("superseded");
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

    it("accepts an observation of the second mode in flight before any of the third, and judges nothing else from it", async () => {
      const { h, written } = await passed();
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));

      h.observeTagged(SECOND, [titled("a", "new"), live("peer", null)]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("committed");
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();
      expect(h.command(tail.commandId).state).toBe("pending");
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
    async function unknownWithTail() {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.settle();
      await h.loseOutcome(written.commandId);
      await h.settle();
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.settle();
      return { h, written, tail };
    }

    it("lets a message tagged with the mode just left show an unknown attempt before any current message, and hears nothing of its other answers", async () => {
      const { h, written, tail } = await unknownWithTail();

      h.scope.current = REOPENED;
      h.observeTagged(OLD_MODE, [titled("a", "new"), live("peer", null)]);
      await h.settle();

      expect(h.command(written.commandId)).toMatchObject({
        state: "committed",
        resolution: { kind: "committed", hostId: "host-1" },
      });
      expect(h.outcomes.supersededBy(h.command(tail.commandId))).toBeNull();
      expect(h.command(tail.commandId).state).toBe("pending");
    });

    it("lets that message end an all-committed chain whose tail it shows", async () => {
      const h = makeHarness();
      const written = h.enqueueRename("a", "new", baselineAt("base"));
      await h.commit(written.commandId);
      await h.settle();

      h.scope.current = REOPENED;
      h.observeTagged(OLD_MODE, [titled("a", "new")]);
      h.observe([titled("a", "peer")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("committed");
    });

    it("ignores the same message once a message of the current mode has arrived", async () => {
      const { h, written } = await unknownWithTail();

      h.scope.current = REOPENED;
      h.observe([]);
      h.observeTagged(OLD_MODE, [titled("a", "new")]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });

    it("ignores a message tagged with a mode the worker never held", async () => {
      const { h, written } = await unknownWithTail();

      h.scope.current = REOPENED;
      h.observeTagged({ authorityEpoch: EPOCH, cycle: 7 }, [
        titled("a", "new"),
      ]);
      await h.settle();

      expect(h.command(written.commandId).state).toBe("pending");
    });

    it("shows nothing of this authority's commands from a message of another authority", async () => {
      const { h, written } = await unknownWithTail();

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

    it("does not take an answer heard before the dispatch for an echo, though it is sent again after a cycle change", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      // A write whose target is already a value the pin holds: an anchor.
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

    it("never confirms a refused retry, on a late mark of the first attempt and an answer heard after it", async () => {
      const { h, head } = echoRig();
      await h.loseOutcome(head.commandId);
      await h.settle();
      // Main refuses attempt 2: it never hands it over, so it has no mark.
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

    describe.each([
      ["the reply arrives", "commit"],
      ["the reply is lost", "loseOutcome"],
    ] as const)(
      "then a deletion while the request is out, when %s",
      (_, end) => {
        it("ends the rename committed and supersedes an unshown sibling of its chain", async () => {
          const h = makeHarness();
          const shown = h.enqueueRename("a", "t1", baselineAt("base"));
          const sibling = h.enqueueRename("a", "t2", baselineAt("t1"));
          await h.settle();
          h.observe([titled("a", "t1")]);
          h.observe([answered("a", { state: "deleted" })]);
          await h.settle();
          expect(h.command(shown.commandId).state).toBe("pending");

          await h[end](shown.commandId);
          await h.settle();

          expect(h.command(shown.commandId).state).toBe("committed");
          expect(h.command(sibling.commandId).state).toBe("superseded");
        });
      },
    );

    it("keeps a committed shown write committed on a deletion while a sibling behind it is superseded", async () => {
      const h = makeHarness();
      const shown = h.enqueueRename("a", "t1", baselineAt("base"));
      const sibling = h.enqueueRename("a", "t2", baselineAt("t1"));
      await h.settle();
      h.observe([titled("a", "t1")]);
      await h.commit(shown.commandId);
      await h.settle();
      expect(h.command(sibling.commandId).state).toBe("pending");

      h.observe([answered("a", { state: "deleted" })]);
      await h.commit(sibling.commandId);
      await h.settle();

      expect(h.command(shown.commandId).state).toBe("committed");
      expect(h.command(sibling.commandId).state).toBe("superseded");
    });

    it("ends the lone rename committed on a deletion, whether its reply arrives or is lost", async () => {
      for (const end of ["commit", "loseOutcome"] as const) {
        const h = makeHarness();
        const written = h.enqueueRename("a", "new", baselineAt("base"));
        await h.settle();
        h.observe([titled("a", "new")]);
        h.observe([answered("a", { state: "deleted" })]);
        await h[end](written.commandId);
        await h.settle();

        expect(h.command(written.commandId).state).toBe("committed");
      }
    });

    it("closes only its own incarnation's writes: a replacement's confirmation leaves the old artifact's write superseded", async () => {
      const replacement = { kind: "ticket", createdAt: 101 } as const;
      const h = makeHarness();
      const onOld = h.enqueueRename("a", "t1", baselineAt("base"));
      await h.settle();
      await h.commit(onOld.commandId);
      const onNew = h.enqueueRename("a", "t2", {
        identity: replacement,
        value: "other",
      });
      await h.settle();
      await h.commit(onNew.commandId);
      await h.settle();

      h.observe([
        answered("a", {
          state: "live",
          identity: replacement,
          title: "t2",
          status: null,
          parentId: null,
        }),
      ]);
      await h.settle();

      expect(h.command(onNew.commandId).state).toBe("committed");
      expect(h.command(onOld.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
    });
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

  describe("a rename with an inherited identity and no baseline of its own", () => {
    /** a→B shown and finished, then B→C queued behind a write on another artifact, and the pin of `a` returns. */
    async function afterFinished(returning: HeardPin) {
      const h = makeHarness();
      const first = h.enqueueRename("a", "B", baselineAt("base"));
      await h.settle();
      h.observe([titled("a", "B")]);
      await h.commit(first.commandId);
      await h.settle();
      const blocker = h.enqueueRename("other", "x", baselineAt("base"));
      const inherited = h.tryEnqueue({
        kind: "rename-artifact",
        artifactId: "a",
        title: "C",
        lane: {
          pair: "state2Index1",
          authorityEpoch: EPOCH,
          baseline: null,
          identity: IDENTITY,
          destinationChain: null,
        },
      });
      if (inherited === null) throw new Error("the rename was refused");
      await h.settle();
      h.observe([returning]);
      await h.commit(blocker.commandId);
      await h.settle();
      return { h, inherited };
    }

    it("is not superseded by the unchanged pin returning at the first value, and goes out once", async () => {
      const { h, inherited } = await afterFinished(titled("a", "B"));

      expect(
        h.sent.filter((id) => id === `${inherited.commandId}#1`),
      ).toHaveLength(1);
      expect(h.command(inherited.commandId).state).not.toBe("superseded");
    });

    it("is superseded by the same value from another incarnation", async () => {
      const { h, inherited } = await afterFinished(
        answered("a", {
          state: "live",
          identity: { kind: "ticket", createdAt: 101 },
          title: "B",
          status: null,
          parentId: null,
        }),
      );

      expect(h.command(inherited.commandId).state).toBe("superseded");
      expect(h.sent).not.toContain(`${inherited.commandId}#1`);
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

      it("is not touched by an admission naming x in between, which forgets what the worker heard of it", async () => {
        const h = makeHarness();
        const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
        await h.settle();
        h.applied(toP.commandId, sighting(OWN, CURRENT, 1));
        expect(
          h.tryEnqueue({
            kind: "rename-artifact",
            artifactId: "x",
            title: "later",
            lane: {
              pair: "state2Index1",
              authorityEpoch: EPOCH,
              baseline: baselineAt("same"),
              identity: IDENTITY,
              destinationChain: null,
            },
          }),
        ).not.toBeNull();
        await h.commit(toP.commandId);
        await h.settle();

        expect(h.tryEnqueue(throughX(REPLACEMENT))).not.toBeNull();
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
      return { h, toP };
    }

    it("stands after the queue supersedes the move on the replacement, until 30 s from its commit", async () => {
      const { h, toP } = await replacedAtReply();
      expect(h.command(toP.commandId).state).toBe("superseded");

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
      expect(h.command(toP.commandId).state).toBe("superseded");

      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).toBeNull();
      h.observe([parentedUnder("x", "p")]);
      await h.settle();
      expect(h.tryEnqueue(throughX(IDENTITY, "q"))).not.toBeNull();
    });

    it("is not lifted by an answer of its own parent that main heard before the mark", async () => {
      const h = makeHarness();
      h.hear([parentedUnder("x", "p")]);
      const toP = h.enqueueReparent("x", "p", baselineAt("o"), ancestor("p"));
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

  describe("a superseded head and its tail", () => {
    it("ends each at its turn, and sends neither", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt("base"));
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.settle();
      h.observe([titled("a", "peer")]);
      await h.settle();

      await h.commit(blocker.commandId);
      await h.settle();

      for (const write of [head, tail]) {
        expect(h.command(write.commandId)).toMatchObject({
          state: "superseded",
          resolution: SUPERSEDED_BY_PIN,
        });
      }
      expect(h.sent).toEqual([`${blocker.commandId}#1`]);
    });
  });
});
