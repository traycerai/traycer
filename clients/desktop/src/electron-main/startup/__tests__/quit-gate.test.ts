import { describe, expect, it, vi } from "vitest";
import { QuitGate } from "../quit-gate";

async function turn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe("QuitGate", () => {
  it("quits once, only after a held state flush resolves", async () => {
    const held: { release: (() => void) | null } = { release: null };
    const flush = new Promise<void>((resolve) => {
      held.release = () => {
        resolve();
      };
    });
    const quit = vi.fn();
    const gate = new QuitGate({
      flushState: () => flush,
      quit,
    });

    expect(gate.isAuthorized()).toBe(false);
    gate.release(Promise.resolve());
    await turn();
    expect(quit).not.toHaveBeenCalled();
    expect(gate.isAuthorized()).toBe(false);

    gate.release(Promise.resolve());
    await turn();
    expect(quit).not.toHaveBeenCalled();
    expect(gate.isAuthorized()).toBe(false);

    const releaseFlush = held.release;
    if (releaseFlush === null) throw new Error("flush did not start");
    releaseFlush();
    await turn();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(gate.isAuthorized()).toBe(true);
  });
});
