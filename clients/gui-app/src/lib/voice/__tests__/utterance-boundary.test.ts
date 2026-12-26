import { beforeEach, describe, expect, it } from "vitest";
import {
  LATE_WORD_WAIT_MS,
  createUtteranceBoundary,
  type UtteranceBoundary,
} from "../utterance-boundary";

let now: number;
/** The wait's timer, which fires only when a test runs it. */
let timers: Map<number, () => void>;
let closes: number[];
let boundary: UtteranceBoundary;

function runTimers(): void {
  const due = [...timers.values()];
  timers.clear();
  for (const fire of due) fire();
}

/** The person is heard up to 10, and the voice's line begins. */
function acknowledgedAtTen(): void {
  boundary.heard(10);
  boundary.acknowledged({ position: 10, at: now });
}

beforeEach(() => {
  now = 1_000;
  timers = new Map();
  closes = [];
  let handles = 0;
  let closedTo = 0;
  let heardTo = 0;
  const created = createUtteranceBoundary({
    hasOpenWordsTo: (position) => Math.min(position, heardTo) > closedTo,
    close: (position) => {
      closedTo = position;
      closes.push(position);
    },
    now: () => now,
    setTimer: (fn) => {
      handles += 1;
      timers.set(handles, fn);
      return handles;
    },
    clearTimer: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
  });
  boundary = {
    ...created,
    heard: (position) => {
      heardTo = position;
      created.heard(position);
    },
  };
});

describe("createUtteranceBoundary", () => {
  it("cuts at the deadline when the timer runs late, the next words already heard", () => {
    acknowledgedAtTen();
    now += 200;
    boundary.heard(12);
    now += LATE_WORD_WAIT_MS;
    boundary.heard(20);
    now += 1_000;
    runTimers();

    expect(closes).toEqual([12]);
  });

  it("takes a word heard exactly at the deadline, the timer not yet run", () => {
    acknowledgedAtTen();
    now += LATE_WORD_WAIT_MS;

    boundary.heard(12);

    expect(closes).toEqual([12]);
  });

  it("leaves a word heard just after the deadline to the next utterance", () => {
    acknowledgedAtTen();
    now += LATE_WORD_WAIT_MS + 1;
    boundary.heard(12);
    expect(closes).toEqual([10]);

    boundary.acknowledged({ position: 12, at: now });
    now += LATE_WORD_WAIT_MS;
    boundary.settle();

    expect(closes).toEqual([10, 12]);
  });

  it("closes on the first event after the deadline, without the timer", () => {
    acknowledgedAtTen();
    now += LATE_WORD_WAIT_MS - 1;
    boundary.settle();
    expect(closes).toEqual([]);

    now += 1;
    boundary.settle();

    expect(closes).toEqual([10]);
    expect(boundary.isWaiting()).toBe(false);
  });

  it("keeps one wait through a second line, which neither closes early nor starts another", () => {
    acknowledgedAtTen();
    now += 100;

    boundary.acknowledged({ position: 10, at: now });
    expect(closes).toEqual([]);
    now += LATE_WORD_WAIT_MS - 100;
    runTimers();

    expect(closes).toEqual([10]);
    expect(boundary.isWaiting()).toBe(false);
  });

  it("forgets a wait at reset", () => {
    acknowledgedAtTen();

    boundary.reset();
    expect(boundary.isWaiting()).toBe(false);
    now += LATE_WORD_WAIT_MS;
    runTimers();
    boundary.settle();

    expect(closes).toEqual([]);
  });
});
