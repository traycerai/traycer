import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advanceFeedingHost } from "./reauth-test-support";

describe("advanceFeedingHost", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { stage: "before the first heartbeat", finishesAtMs: 60_000 },
    { stage: "between two heartbeats", finishesAtMs: 7 * 60 * 1_000 },
    // The five-minute steps end at 35 minutes; the one-second steps that
    // follow reach their first heartbeat at 40.
    {
      stage: "on the first heartbeat of the one-second steps",
      finishesAtMs: 40 * 60 * 1_000,
    },
  ])(
    "feeds no heartbeat to a host that is gone once the timer step finished the condition $stage",
    async ({ finishesAtMs }) => {
      let finished = false;
      let fedAfterFinish = 0;
      setTimeout(() => {
        finished = true;
      }, finishesAtMs);
      const sendSignOfLife = (): Promise<void> => {
        if (!finished) return Promise.resolve();
        fedAfterFinish += 1;
        return Promise.reject(new Error("no live connection"));
      };

      await advanceFeedingHost(() => finished, sendSignOfLife);

      expect(finished).toBe(true);
      expect(fedAfterFinish).toBe(0);
    },
  );
});
