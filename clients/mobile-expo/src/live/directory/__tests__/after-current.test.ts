import { describe, expect, it } from "vitest";
import { afterCurrent } from "../after-current";

function runs() {
  const finish: (() => void)[] = [];
  const next = afterCurrent(
    () => new Promise<void>((resolve) => finish.push(resolve)),
  );
  return {
    next,
    started: () => finish.length,
    async end() {
      finish.at(-1)?.();
      await Promise.resolve();
    },
  };
}

describe("afterCurrent", () => {
  it("turns the calls made during a run into one more run after it", async () => {
    const { next, started, end } = runs();
    next();
    next();
    next();
    expect(started()).toBe(1);
    await end();
    expect(started()).toBe(2);
    await end();
    expect(started()).toBe(2);
  });

  it("runs at once again when idle", async () => {
    const { next, started, end } = runs();
    next();
    await end();
    next();
    expect(started()).toBe(2);
  });
});
