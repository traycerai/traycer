import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLONE_SETTINGS_READ_BUDGET_MS,
  cloneReadDeadline,
  readBeforeDeadline,
} from "../clone-settings-read";

describe("cloneReadDeadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends at the budget, and not a moment before", async () => {
    const deadline = cloneReadDeadline(new AbortController().signal);

    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(deadline.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(deadline.signal.aborted).toBe(true);
  });

  it("ends as soon as the clone is cancelled", () => {
    const cancel = new AbortController();
    const deadline = cloneReadDeadline(cancel.signal);

    cancel.abort();

    expect(deadline.signal.aborted).toBe(true);
  });

  it("is already over for a clone already cancelled", () => {
    const cancel = new AbortController();
    cancel.abort();

    expect(cloneReadDeadline(cancel.signal).signal.aborted).toBe(true);
  });
});

describe("readBeforeDeadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers what the read answers when it settles before the deadline", async () => {
    const answer = await readBeforeDeadline(
      Promise.resolve("answer"),
      cloneReadDeadline(new AbortController().signal),
    );
    expect(answer).toBe("answer");
  });

  it("answers null once the deadline has ended, and ignores a later answer", async () => {
    let answerLate: (value: string) => void = () => undefined;
    const late = new Promise<string>((resolve) => {
      answerLate = resolve;
    });
    let settled = false;
    const pending = readBeforeDeadline(
      late,
      cloneReadDeadline(new AbortController().signal),
    ).then((answer) => {
      settled = true;
      return answer;
    });

    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    answerLate("too late");

    expect(await pending).toBeNull();
  });

  it("answers null, without waiting for the deadline, when the read fails", async () => {
    const answer = await readBeforeDeadline(
      Promise.reject(new Error("source is gone")),
      cloneReadDeadline(new AbortController().signal),
    );
    expect(answer).toBeNull();
  });

  it("answers null as soon as the clone is cancelled", async () => {
    const cancel = new AbortController();
    const pending = readBeforeDeadline(
      new Promise<string>(() => undefined),
      cloneReadDeadline(cancel.signal),
    );
    cancel.abort();
    expect(await pending).toBeNull();
  });

  it("answers null at once for a deadline already over, and leaves a read that rejects afterwards handled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const cancel = new AbortController();
      cancel.abort();
      let failRead: (error: Error) => void = () => undefined;
      const read = new Promise<string>((_resolve, reject) => {
        failRead = reject;
      });

      const answer = await readBeforeDeadline(
        read,
        cloneReadDeadline(cancel.signal),
      );
      failRead(new Error("source is gone"));
      // Node reports an unhandled rejection after the microtask queue drains,
      // which is the next turn of the event loop, not a clock: a fake clock
      // cannot reach it.
      await nextEventLoopTurn();

      expect(answer).toBeNull();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
