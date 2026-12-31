import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  advanceSweepTime,
  holdClocksStill,
  stopSweep,
} from "@/components/layout-editor/__tests__/layout-sweep-fixtures";

describe("layout sweep act cancellation", () => {
  it("waits for a held clock advance before allowing the next render", async () => {
    const releaseAdvance = Promise.withResolvers<void>();
    const advanceStarted = Promise.withResolvers<void>();
    const releaseClocks = holdClocksStill();
    const advanceTimersByTimeAsync = vi.advanceTimersByTimeAsync.bind(vi);
    const advanceSpy = vi
      .spyOn(vi, "advanceTimersByTimeAsync")
      .mockImplementation(async (ms) => {
        advanceStarted.resolve();
        await releaseAdvance.promise;
        return advanceTimersByTimeAsync(ms);
      });
    const continuation = vi.fn();

    try {
      const advancing = advanceSweepTime(16);
      void advancing.then(continuation, () => undefined);
      await advanceStarted.promise;

      const stopping = stopSweep();
      releaseAdvance.resolve();
      await stopping;

      render(<output>fresh render committed</output>);
      expect(screen.getByRole("status").textContent).toBe(
        "fresh render committed",
      );

      await expect(advancing).rejects.toThrow("the sweep was stopped");
      expect(continuation).not.toHaveBeenCalled();
    } finally {
      releaseAdvance.resolve();
      advanceSpy.mockRestore();
      releaseClocks();
    }
  });
});
