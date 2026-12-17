import { describe, expect, it } from "vitest";
import {
  createCommandQueue,
  type CommandQueue,
  type CommandRecord,
  type CommandResolution,
  type CommandSendFailure,
  type RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import type { LanePinObservation } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  EpicWriteCommandTransportUnavailableError,
  UNCONFIRMED_WRITE_EXPIRY,
  type EpicWriteCommandIntent,
  type LaneWriteBaseline,
} from "../epic-write-command";
import {
  createLaneWriteOutcomes,
  type LaneRecordScope,
  type LaneWriteOutcomes,
} from "../lane-write-outcomes";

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

interface Harness {
  readonly queue: CommandQueue<EpicWriteCommandIntent>;
  readonly outcomes: LaneWriteOutcomes;
  readonly scope: { current: LaneRecordScope | null };
  /** Commands whose request went out, as `commandId#attempt`, in order. */
  readonly sent: string[];
  /** Fails the next send of the command before its request is handed out. */
  refuseBeforeDispatch(commandId: string): void;
  commit(commandId: string): Promise<void>;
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
  enqueueReparent(
    artifactId: string,
    parentId: string | null,
    baseline: LaneWriteBaseline | null,
  ): CommandRecord<EpicWriteCommandIntent>;
  observe(pins: readonly LanePinObservation[]): void;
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
  let outcomes: LaneWriteOutcomes | null = null;
  let nextId = 0;
  const queue = createCommandQueue<EpicWriteCommandIntent>({
    environment,
    idFactory: { next: () => `command-${++nextId}` },
    classifyFailure,
    accept: () => true,
    onEnqueued: (command) => {
      outcomes?.admitted(command);
      return true;
    },
    onUnknownOutcome: () => undefined,
    onResolved: () => undefined,
    // Async, as the runtime's send is: a refusal is a rejection, not a throw.
    send: async (command) => {
      const verdict = outcomes?.beforeSend(command) ?? null;
      if (verdict !== null) return verdict;
      if (refusals.delete(command.commandId)) {
        throw new EpicWriteCommandTransportUnavailableError();
      }
      hosts.set(command.commandId, `host-${command.attempts}`);
      outcomes?.sent(command);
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
    commit: async (commandId) => {
      gateOf(commandId).resolve({
        kind: "committed",
        hostId: hosts.get(commandId) ?? "none",
        entityVersion: null,
      });
      await nextMacrotask();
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
      await advance(0);
    },
    advance,
    command,
    enqueueRename: (artifactId, title, baseline) =>
      enqueue({
        kind: "rename-artifact",
        artifactId,
        title,
        lane: { pair: "state2Index1", authorityEpoch: EPOCH, baseline },
      }),
    enqueueReparent: (artifactId, parentId, baseline) =>
      enqueue({
        kind: "reparent-artifact",
        artifactId,
        parentId,
        lane: { pair: "state2Index1", authorityEpoch: EPOCH, baseline },
      }),
    observe: (pins) => {
      created.observe({ authorityEpoch: EPOCH, cycle: 1, pins });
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

function baselineAt(value: string | null): LaneWriteBaseline {
  return { identity: IDENTITY, value };
}

function titled(artifactId: string, title: string): LanePinObservation {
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

function parentedUnder(
  artifactId: string,
  parentId: string | null,
): LanePinObservation {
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
): LanePinObservation {
  return { artifactId, answer };
}

const SUPERSEDED_BY_PIN: CommandResolution = {
  kind: "superseded",
  observedAtMs: expect.any(Number) as number,
  via: "authoritative-projection",
};

describe("createLaneWriteOutcomes", () => {
  describe("supersession", () => {
    it("settles a queued tail behind a sending head on a third value and judges again once the head settles", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.settle();

      h.observe([titled("a", "third")]);
      await h.settle();

      expect(h.command(tail.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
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

    it("supersedes every member not sending on a deletion, a replaced artifact or a changed kind, and settles nothing on an unknown id or no answer", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.settle();

      h.observe([answered("a", { state: "unknownId" })]);
      await h.settle();
      h.observe([answered("a", { state: "unanswered" })]);
      await h.settle();
      expect(h.command(tail.commandId).state).toBe("pending");

      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();
      expect(h.command(tail.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
      expect(h.command(head.commandId).state).toBe("pending");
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
      expect(h.command(sameKind.commandId).state).toBe("superseded");
      expect(h.command(otherKind.commandId).state).toBe("pending");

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
      expect(h.command(otherKind.commandId).state).toBe("superseded");
      expect(h.command(blocker.commandId).state).toBe("pending");
    });

    it("settles an unknown head and its queued tail together, before the tail's turn to send", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      await h.loseOutcome(head.commandId);
      await h.settle();

      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();

      expect(h.command(head.commandId).state).toBe("superseded");
      expect(h.command(tail.commandId).state).toBe("superseded");
      expect(h.command(tail.commandId).attempts).toBe(0);
    });

    it("judges a chain with no baseline on a deletion alone", async () => {
      const h = makeHarness();
      const blocker = h.enqueueRename("z", "blocker", baselineAt(null));
      const write = h.enqueueReparent("a", "p2", null);
      await h.settle();

      h.observe([parentedUnder("a", "p1")]);
      await h.settle();
      expect(h.command(write.commandId).state).toBe("pending");

      h.observe([answered("a", { state: "deleted" })]);
      await h.settle();
      expect(h.command(write.commandId).state).toBe("superseded");
      expect(h.command(blocker.commandId).state).toBe("pending");
    });

    it("stops a head at its send guard on evidence already received, settles the rest of its chain with it and sends the next chain's command", async () => {
      const h = makeHarness();
      const head = h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      const other = h.enqueueRename("b", "other", baselineAt("base"));
      await h.settle();
      // The head's value is an anchor while it is sent.
      h.observe([titled("a", "head")]);
      await h.settle();
      expect(h.command(tail.commandId).state).toBe("pending");

      // The attempt fails after its request went out; the retry reaches its
      // guard before the queue's publish is followed.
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
      expect(h.command(tail.commandId).attempts).toBe(0);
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

      expect(h.command(head.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
    });
  });

  describe("scope", () => {
    it("ignores evidence under another epoch or cycle", async () => {
      const h = makeHarness();
      h.enqueueRename("a", "head", baselineAt("base"));
      const tail = h.enqueueRename("a", "tail", baselineAt("base"));
      const peer = [titled("a", "peer")];

      h.outcomes.observe({ authorityEpoch: "epoch-2", cycle: 1, pins: peer });
      h.outcomes.observe({ authorityEpoch: EPOCH, cycle: 2, pins: peer });
      await h.settle();
      expect(h.command(tail.commandId).state).toBe("pending");

      h.outcomes.observe({ authorityEpoch: EPOCH, cycle: 1, pins: peer });
      await h.settle();
      expect(h.command(tail.commandId).state).toBe("superseded");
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
      fresh.enqueueRename("a", "first", baselineAt("base"));
      fresh.observe([titled("a", "peer")]);
      const next = fresh.enqueueRename("a", "second", baselineAt("base"));
      fresh.observe([titled("a", "peer")]);
      await fresh.settle();
      expect(fresh.command(next.commandId)).toMatchObject({
        state: "superseded",
        resolution: SUPERSEDED_BY_PIN,
      });
    });
  });
});
