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
  waitForWakeCount(count: number): Promise<void>;
}

function proof(input: {
  readonly snapshot: boolean;
  readonly transportOpen: boolean;
  readonly cloudConnected: boolean;
  readonly served: readonly string[];
  readonly behindPositions: ReadonlyMap<string, number>;
  readonly caughtUp: readonly string[];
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
      detach?.();
      detach = null;
      attachCandidate();
    },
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
      behindPositions: new Map(),
      caughtUp: [],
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

const loadedProof = proof({
  snapshot: true,
  transportOpen: true,
  cloudConnected: true,
  served: ["doc-a"],
  behindPositions: new Map([["doc-a", 10]]),
  caughtUp: [],
});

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
    name: "a resumed candidate and pool blockers do not recount old progress",
    steps: [
      { kind: "progress", proof: loadedProof },
      { kind: "advance", ms: 89_000 },
      { kind: "flap" },
      { kind: "pool-blocker" },
      { kind: "advance", ms: 999 },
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
    name: "movement on a caught-up document cannot keep another stalled document alive",
    steps: [
      {
        kind: "progress",
        proof: proof({
          snapshot: true,
          transportOpen: true,
          cloudConnected: true,
          served: ["doc-a", "doc-b"],
          behindPositions: new Map([["doc-b", 3]]),
          caughtUp: ["doc-a"],
        }),
      },
      { kind: "advance", ms: 60_000 },
      {
        // Another editor has advanced doc-a again. The proof exposes no raw
        // position for a document already caught up, so this is no new mark.
        kind: "progress",
        proof: proof({
          snapshot: true,
          transportOpen: true,
          cloudConnected: true,
          served: ["doc-a", "doc-b"],
          behindPositions: new Map([["doc-b", 3]]),
          caughtUp: ["doc-a"],
        }),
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
    name: "reaching a required position extends the deadline once",
    steps: [
      {
        kind: "progress",
        proof: proof({
          snapshot: true,
          transportOpen: true,
          cloudConnected: true,
          served: ["doc-a", "doc-b"],
          behindPositions: new Map([["doc-b", 3]]),
          caughtUp: ["doc-a"],
        }),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: proof({
          snapshot: true,
          transportOpen: true,
          cloudConnected: true,
          served: ["doc-a", "doc-b"],
          behindPositions: new Map(),
          caughtUp: ["doc-a", "doc-b"],
        }),
      },
      { kind: "advance", ms: 60_000 },
      {
        kind: "progress",
        proof: proof({
          snapshot: true,
          transportOpen: true,
          cloudConnected: true,
          served: ["doc-a", "doc-b"],
          behindPositions: new Map(),
          caughtUp: ["doc-a", "doc-b"],
        }),
      },
      { kind: "advance", ms: 29_999 },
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
