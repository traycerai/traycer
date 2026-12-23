import { describe, expect, it, vi } from "vitest";
import { waitForInputBudget } from "../browser-input-turn";

describe("waitForInputBudget", () => {
  it("propagates work rejected before the deadline", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    const failure = new Error("read failed");

    try {
      const work = Promise.reject(failure);
      await expect(waitForInputBudget({}, null, () => work)).rejects.toBe(
        failure,
      );
    } finally {
      clock.mockRestore();
    }
  });

  it("expires when work fulfills at the deadline before the timer callback", async () => {
    let now = 100;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    let finishWork!: () => void;
    const work = new Promise<void>((resolve) => {
      finishWork = resolve;
    });

    try {
      const pending = waitForInputBudget({}, null, () => work);
      now = 10_100;
      finishWork();

      await expect(pending).resolves.toEqual({ kind: "expired" });
    } finally {
      clock.mockRestore();
    }
  });

  it("expires when work rejects at the deadline before the timer callback", async () => {
    let now = 100;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    let rejectWork!: (reason: Error) => void;
    const work = new Promise<never>((_resolve, reject) => {
      rejectWork = reject;
    });

    try {
      const pending = waitForInputBudget({}, null, () => work);
      now = 10_100;
      rejectWork(new Error("read failed"));

      await expect(pending).resolves.toEqual({ kind: "expired" });
    } finally {
      clock.mockRestore();
    }
  });

  it("expires when work throws synchronously at the deadline", async () => {
    let now = 100;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);

    try {
      const pending = waitForInputBudget({}, null, () => {
        now = 10_100;
        throw new Error("read failed");
      });

      await expect(pending).resolves.toEqual({ kind: "expired" });
    } finally {
      clock.mockRestore();
    }
  });
});
