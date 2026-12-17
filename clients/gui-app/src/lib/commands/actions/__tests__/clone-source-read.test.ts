import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLONE_SOURCE_READ_BUDGET_MS,
  readWithinCloneSourceBudget,
} from "../clone-source-read";

describe("readWithinCloneSourceBudget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers what the read answers when it settles within the budget", async () => {
    const answer = await readWithinCloneSourceBudget(
      Promise.resolve("answer"),
      new AbortController().signal,
    );
    expect(answer).toBe("answer");
  });

  it("answers null once the budget has passed, and ignores a later answer", async () => {
    let answerLate: (value: string) => void = () => undefined;
    const late = new Promise<string>((resolve) => {
      answerLate = resolve;
    });
    let settled = false;
    const pending = readWithinCloneSourceBudget(
      late,
      new AbortController().signal,
    ).then((answer) => {
      settled = true;
      return answer;
    });

    await vi.advanceTimersByTimeAsync(CLONE_SOURCE_READ_BUDGET_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    answerLate("too late");

    expect(await pending).toBeNull();
  });

  it("answers null, without waiting for the budget, when the read fails", async () => {
    const answer = await readWithinCloneSourceBudget(
      Promise.reject(new Error("source is gone")),
      new AbortController().signal,
    );
    expect(answer).toBeNull();
  });

  it("answers null as soon as the clone is cancelled", async () => {
    const abort = new AbortController();
    const pending = readWithinCloneSourceBudget(
      new Promise<string>(() => undefined),
      abort.signal,
    );
    abort.abort();
    expect(await pending).toBeNull();
  });

  it("answers null at once for a clone already cancelled", async () => {
    const abort = new AbortController();
    abort.abort();
    const answer = await readWithinCloneSourceBudget(
      Promise.resolve("answer"),
      abort.signal,
    );
    expect(answer).toBeNull();
  });
});
