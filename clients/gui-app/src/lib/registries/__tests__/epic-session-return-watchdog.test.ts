import { describe, expect, it } from "vitest";
import {
  createReturnWatchdog,
  type ReturnProof,
  type ReturnRetry,
  type ReturnWatchdog,
  type WatchedCandidate,
} from "@/lib/registries/epic-session-return-watchdog";

interface ScheduledTimer {
  readonly at: number;
  readonly action: () => void;
}

class FakeClock {
  private time = 0;
  private nextTimerId = 0;
  private readonly timers = new Map<number, ScheduledTimer>();

  now = (): number => this.time;

  setTimer = (action: () => void, delayMs: number): number => {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.timers.set(id, { at: this.time + delayMs, action });
    return id;
  };

  clearTimer = (id: number): void => {
    this.timers.delete(id);
  };

  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      let nextId: number | null = null;
      let nextTimer: ScheduledTimer | null = null;
      for (const [id, timer] of this.timers) {
        if (
          timer.at <= target &&
          (nextTimer === null || timer.at < nextTimer.at)
        ) {
          nextId = id;
          nextTimer = timer;
        }
      }
      if (nextId === null || nextTimer === null) break;
      this.timers.delete(nextId);
      this.time = nextTimer.at;
      nextTimer.action();
    }
    this.time = target;
  }
}

interface Verdict {
  readonly at: number;
  readonly retry: ReturnRetry;
}

interface RetryCall {
  readonly at: number;
  readonly retry: ReturnRetry;
}

interface Checkpoint {
  readonly at: number;
  readonly verdicts: number;
  readonly wakes: number;
  readonly attempts: number;
  readonly holdsRedial: boolean;
}

type ScriptStep =
  | { readonly kind: "advance"; readonly ms: number }
  | { readonly kind: "progress"; readonly proof: ReturnProof }
  | { readonly kind: "flap" }
  | { readonly kind: "detach" }
  | { readonly kind: "attach" }
  | { readonly kind: "pool-blocker" }
  | { readonly kind: "eligible"; readonly value: boolean }
  | { readonly kind: "retry" }
  | { readonly kind: "await-wake"; readonly count: number }
  | { readonly kind: "dispose" }
  | { readonly kind: "checkpoint"; readonly value: Checkpoint };

interface Scenario {
  readonly name: string;
  readonly steps: readonly ScriptStep[];
  readonly verdicts: readonly Verdict[];
  readonly retryCalls: readonly RetryCall[];
  readonly wakes: readonly number[];
}

interface Harness {
  readonly clock: FakeClock;
  readonly watchdog: ReturnWatchdog;
  readonly verdicts: Verdict[];
  readonly retryCalls: RetryCall[];
  readonly wakes: number[];
  setProof(proof: ReturnProof): void;
  setEligible(value: boolean): void;
  flap(): void;
  detachCandidate(): void;
  attachCandidate(): void;
  waitForWakeCount(count: number): Promise<void>;
}

function proof(input: {
  readonly snapshot: boolean;
  readonly transportOpen: boolean;
  readonly cloudConnected: boolean;
  readonly served: readonly string[];
  readonly documents: ReturnProof["documents"];
}): ReturnProof {
  return input;
}

function createHarness(initialProof: ReturnProof): Harness {
  const clock = new FakeClock();
  const verdicts: Verdict[] = [];
  const retryCalls: RetryCall[] = [];
  const wakes: number[] = [];
  const wakeWaiters = new Map<number, () => void>();
  let currentProof = initialProof;
  let eligible = true;
  let detach: (() => void) | null = null;
  const watchdog = createReturnWatchdog({
    timers: {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    },
    wake: () => {
      wakes.push(clock.now());
      const waiter = wakeWaiters.get(wakes.length);
      if (waiter !== undefined) {
        wakeWaiters.delete(wakes.length);
        waiter();
      }
    },
  });
  const attachCandidate = (): void => {
    const candidate: WatchedCandidate = {
      readProof: () => currentProof,
      eligible: () => eligible,
      discard: (retry) => {
        verdicts.push({ at: clock.now(), retry });
        detach?.();
        detach = null;
      },
    };
    detach = watchdog.attach(candidate);
  };
  attachCandidate();
  return {
    clock,
    watchdog,
    verdicts,
    retryCalls,
    wakes,
    setProof(nextProof) {
      currentProof = nextProof;
      watchdog.observe();
    },
    setEligible(value) {
      eligible = value;
      watchdog.observe();
    },
    flap() {
      const detachCurrent = detach;
      detach = null;
      detachCurrent?.();
      attachCandidate();
    },
    detachCandidate() {
      const detachCurrent = detach;
      detach = null;
      detachCurrent?.();
    },
    attachCandidate,
    async waitForWakeCount(count) {
      if (wakes.length >= count) return;
      await new Promise<void>((resolve) => wakeWaiters.set(count, resolve));
    },
  };
}

async function runScenario(scenario: Scenario): Promise<void> {
  const harness = createHarness(
    proof({
      snapshot: false,
      transportOpen: false,
      cloudConnected: false,
      served: [],
      documents: [],
    }),
  );
  for (const step of scenario.steps) {
    switch (step.kind) {
      case "advance":
        harness.clock.advance(step.ms);
        break;
      case "progress":
        harness.setProof(step.proof);
        break;
      case "flap":
        harness.flap();
        break;
      case "detach":
        harness.detachCandidate();
        break;
      case "attach":
        harness.attachCandidate();
        break;
      case "pool-blocker":
        harness.watchdog.observe();
        break;
      case "eligible":
        harness.setEligible(step.value);
        break;
      case "retry":
        harness.retryCalls.push({
          at: harness.clock.now(),
          retry: harness.watchdog.retry(),
        });
        break;
      case "await-wake":
        await harness.waitForWakeCount(step.count);
        break;
      case "dispose":
        harness.watchdog.dispose();
        break;
      case "checkpoint":
        expect(harness.clock.now()).toBe(step.value.at);
        expect(harness.verdicts).toHaveLength(step.value.verdicts);
        expect(harness.wakes).toHaveLength(step.value.wakes);
        expect(harness.watchdog.attempts()).toBe(step.value.attempts);
        expect(harness.watchdog.holdsRedial()).toBe(step.value.holdsRedial);
        break;
    }
  }
  expect(harness.verdicts).toEqual(scenario.verdicts);
  expect(harness.retryCalls).toEqual(scenario.retryCalls);
  expect(harness.wakes).toEqual(scenario.wakes);
}

function loadedDocumentProof(documents: ReturnProof["documents"]): ReturnProof {
  return proof({
    snapshot: true,
    transportOpen: true,
    cloudConnected: true,
    served: documents.map((document) => document.artifactId),
    documents,
  });
}

const noSnapshotProof = proof({
  snapshot: false,
  transportOpen: false,
  cloudConnected: true,
  served: [],
  documents: [],
});

const loadedProof = loadedDocumentProof([
  { artifactId: "doc-a", position: 5, required: 10 },
]);

const scenarios: readonly Scenario[] = [
  {
    name: "the no-snapshot limit is measured from attempt start",
    steps: [
      { kind: "advance", ms: 14_999 },
      {
        kind: "checkpoint",
        value: {
          at: 14_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
      {
        kind: "checkpoint",
        value: {
          at: 15_000,
          verdicts: 1,
          wakes: 1,
          attempts: 1,
          holdsRedial: false,
        },
      },
    ],
    verdicts: [{ at: 15_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [15_000],
  },
  {
    name: "a replacement without its own snapshot gets 15 seconds after reattach",
    steps: [
      { kind: "progress", proof: loadedProof },
      { kind: "advance", ms: 5_000 },
      { kind: "detach" },
      { kind: "progress", proof: noSnapshotProof },
      { kind: "attach" },
      { kind: "advance", ms: 14_999 },
      { kind: "detach" },
      { kind: "attach" },
      {
        kind: "checkpoint",
        value: {
          at: 19_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 20_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [20_000],
  },
  {
    name: "a lost loaded candidate cannot seed the next attempt snapshot or progress",
    steps: [
      { kind: "progress", proof: loadedProof },
      { kind: "advance", ms: 5_000 },
      { kind: "retry" },
      // The store listener that retired the old handle can still observe it
      // before the queued wake starts a new candidate.
      { kind: "progress", proof: loadedProof },
      { kind: "await-wake", count: 1 },
      { kind: "progress", proof: noSnapshotProof },
      { kind: "attach" },
      { kind: "advance", ms: 14_999 },
      {
        kind: "checkpoint",
        value: {
          at: 19_999,
          verdicts: 0,
          wakes: 1,
          attempts: 1,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
    ],
    verdicts: [{ at: 20_000, retry: { attempt: 2, delayMs: 5_000 } }],
    retryCalls: [{ at: 5_000, retry: { attempt: 1, delayMs: 0 } }],
    wakes: [5_000],
  },
  {
    name: "a replacement snapshot does not extend the task progress deadline",
    steps: [
      { kind: "progress", proof: loadedProof },
      { kind: "advance", ms: 89_999 },
      { kind: "detach" },
      { kind: "advance", ms: 1 },
      { kind: "progress", proof: loadedProof },
      { kind: "attach" },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 90_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [90_000],
  },
  {
    name: "a detached deadline gets one grace window and no second one",
    steps: [
      { kind: "advance", ms: 1 },
      { kind: "detach" },
      { kind: "advance", ms: 14_999 },
      {
        kind: "checkpoint",
        value: {
          at: 15_000,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "attach" },
      { kind: "advance", ms: 1 },
      { kind: "detach" },
      { kind: "advance", ms: 14_998 },
      {
        kind: "checkpoint",
        value: {
          at: 29_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "attach" },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 30_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [30_000],
  },
  {
    name: "two advances toward a new requirement count after the earlier one was met",
    steps: [
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 5, required: 5 },
          { artifactId: "doc-b", position: 2, required: 10 },
        ]),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 7, required: 10 },
          { artifactId: "doc-b", position: 2, required: 10 },
        ]),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 9, required: 10 },
          { artifactId: "doc-b", position: 2, required: 10 },
        ]),
      },
      { kind: "advance", ms: 89_999 },
      {
        kind: "checkpoint",
        value: {
          at: 209_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 210_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [210_000],
  },
  {
    name: "reaching a fixed required position counts once but edits above it do not",
    steps: [
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 5, required: 10 },
        ]),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 10, required: 10 },
        ]),
      },
      { kind: "advance", ms: 20_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 12, required: 10 },
        ]),
      },
      { kind: "advance", ms: 69_999 },
      {
        kind: "checkpoint",
        value: {
          at: 149_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 150_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [150_000],
  },
  {
    name: "pool blockers and candidate flaps preserve the task deadline",
    steps: [
      { kind: "progress", proof: loadedProof },
      { kind: "advance", ms: 45_000 },
      { kind: "pool-blocker" },
      { kind: "flap" },
      { kind: "advance", ms: 44_999 },
      {
        kind: "checkpoint",
        value: {
          at: 89_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 90_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [90_000],
  },
  {
    name: "a changed requirement floor alone is not progress",
    steps: [
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 5, required: 10 },
        ]),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 5, required: 12 },
        ]),
      },
      { kind: "advance", ms: 29_999 },
      {
        kind: "checkpoint",
        value: {
          at: 89_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 90_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [90_000],
  },
  {
    name: "a null position cannot make progress toward a requirement",
    steps: [
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: null, required: 10 },
        ]),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: null, required: 10 },
        ]),
      },
      { kind: "advance", ms: 29_999 },
      {
        kind: "checkpoint",
        value: {
          at: 89_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 90_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [90_000],
  },
  {
    name: "position changes on a read-only document do not make progress",
    steps: [
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 5, required: null },
        ]),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: loadedDocumentProof([
          { artifactId: "doc-a", position: 7, required: null },
        ]),
      },
      { kind: "advance", ms: 29_999 },
      {
        kind: "checkpoint",
        value: {
          at: 89_999,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 90_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [90_000],
  },
  {
    name: "a verdict waits for eligibility then settles without moving its bound",
    steps: [
      { kind: "progress", proof: loadedProof },
      { kind: "eligible", value: false },
      { kind: "advance", ms: 90_000 },
      {
        kind: "checkpoint",
        value: {
          at: 90_000,
          verdicts: 0,
          wakes: 0,
          attempts: 0,
          holdsRedial: false,
        },
      },
      { kind: "eligible", value: true },
      { kind: "await-wake", count: 1 },
    ],
    verdicts: [{ at: 90_000, retry: { attempt: 1, delayMs: 0 } }],
    retryCalls: [],
    wakes: [90_000],
  },
  {
    name: "retries use the capped 0, 5, 15, 30 second ladder",
    steps: [
      { kind: "retry" },
      { kind: "await-wake", count: 1 },
      { kind: "retry" },
      {
        kind: "checkpoint",
        value: {
          at: 0,
          verdicts: 0,
          wakes: 1,
          attempts: 2,
          holdsRedial: true,
        },
      },
      { kind: "advance", ms: 4_999 },
      {
        kind: "checkpoint",
        value: {
          at: 4_999,
          verdicts: 0,
          wakes: 1,
          attempts: 2,
          holdsRedial: true,
        },
      },
      { kind: "advance", ms: 1 },
      { kind: "retry" },
      { kind: "advance", ms: 15_000 },
      { kind: "retry" },
      { kind: "advance", ms: 30_000 },
      { kind: "retry" },
      { kind: "dispose" },
      { kind: "advance", ms: 30_000 },
    ],
    verdicts: [],
    retryCalls: [
      { at: 0, retry: { attempt: 1, delayMs: 0 } },
      { at: 0, retry: { attempt: 2, delayMs: 5_000 } },
      { at: 5_000, retry: { attempt: 3, delayMs: 15_000 } },
      { at: 20_000, retry: { attempt: 4, delayMs: 30_000 } },
      { at: 50_000, retry: { attempt: 5, delayMs: 30_000 } },
    ],
    wakes: [0, 5_000, 20_000, 50_000],
  },
];

describe("automatic return watchdog", () => {
  it.each(scenarios)("$name", async (scenario) => {
    await runScenario(scenario);
  });
});
