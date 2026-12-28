import { TestRunner } from "vitest";

// Vitest's own default wait timeout and margin before the test deadline.
export const DEFAULT_TEST_WAIT_MS = 1_000;
const BEFORE_TEST_TIMEOUT_MS = 100;

// The runner stamps the test's start on this clock, even if the test fakes it.
const wallClock = Date.now;

export function remainingTestWaitMs(): number | undefined {
  const test = TestRunner.getCurrentTest();
  const startTime = test?.result?.startTime;
  if (test === undefined || startTime === undefined) return undefined;
  if (!(test.timeout > 0) || !Number.isFinite(test.timeout)) return undefined;
  return startTime + test.timeout - BEFORE_TEST_TIMEOUT_MS - wallClock();
}
