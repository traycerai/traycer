import { describe, expect, test, vi } from "vitest";

import { createLocks } from "../locks";

/** A task that stays running until the test releases it. */
function held() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { task: () => promise, release: () => resolve() };
}

describe("createLocks", () => {
  test("runs the callers of one name one at a time, in order", async () => {
    const locks = createLocks();
    const events: string[] = [];
    await Promise.all(
      ["first", "second", "third"].map((caller) =>
        locks.request("name", async () => {
          events.push(`${caller} starts`);
          await Promise.resolve();
          events.push(`${caller} ends`);
        }),
      ),
    );
    expect(events).toEqual([
      "first starts",
      "first ends",
      "second starts",
      "second ends",
      "third starts",
      "third ends",
    ]);
  });

  test("does not make one name wait for another", async () => {
    const locks = createLocks();
    const holder = held();
    const first = locks.request("one", holder.task);
    await expect(locks.request("two", () => "ran")).resolves.toBe("ran");
    holder.release();
    await first;
  });

  test("gives null to an ifAvailable caller while the lock is held", async () => {
    const locks = createLocks();
    const holder = held();
    const first = locks.request("name", holder.task);
    await expect(
      locks.request("name", { ifAvailable: true }, (lock) => lock),
    ).resolves.toBeNull();
    holder.release();
    await first;
  });

  test("gives an ifAvailable caller the lock when it is free", async () => {
    const locks = createLocks();
    await expect(
      locks.request("name", { ifAvailable: true }, (lock) => lock),
    ).resolves.toEqual({ name: "name", mode: "exclusive" });
  });

  test("releases the lock when a task throws", async () => {
    const locks = createLocks();
    const failed = locks.request("name", () => {
      throw new Error("task failed");
    });
    const next = locks.request("name", () => "ran");
    await expect(failed).rejects.toThrow("task failed");
    await expect(next).resolves.toBe("ran");
  });

  test("never runs the task of a waiter that aborts, and keeps the queue", async () => {
    const locks = createLocks();
    const holder = held();
    const controller = new AbortController();
    const task = vi.fn();
    const events: string[] = [];
    const first = locks.request("name", async () => {
      await holder.task();
      events.push("holder ends");
    });
    const waiter = locks.request("name", { signal: controller.signal }, task);
    const behind = locks.request("name", () => {
      events.push("next runs");
    });
    controller.abort(new Error("gave up"));
    // Rejects while the lock is still held.
    await expect(waiter).rejects.toThrow("gave up");
    holder.release();
    await Promise.all([first, behind]);
    expect(events).toEqual(["holder ends", "next runs"]);
    expect(task).not.toHaveBeenCalled();
  });
});
