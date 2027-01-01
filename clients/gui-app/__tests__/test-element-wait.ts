import { configure, type Config } from "@testing-library/react";
import {
  DEFAULT_TIMEOUT_MS,
  remainingTestWaitMs,
} from "../../../scripts/test-poll-lasts-its-test";

// Testing Library's waits (`waitFor`, `findBy`) give up after one second unless
// told otherwise. A worker that has run many files can stand still for longer
// than that while it collects garbage, and then the wait's own deadline is the
// first thing that runs. So they get what `test-poll-lasts-its-test.ts` gives
// Vitest's polls: a wait that names no timeout and starts under real timers
// lasts for the rest of its test.

/** False for a test that fakes the date alone: its waits end in real time. */
function timeoutsAreFake(): boolean {
  return "clock" in globalThis.setTimeout;
}

function elementWaitMs(): number {
  if (timeoutsAreFake()) return DEFAULT_TIMEOUT_MS;
  return Math.max(remainingTestWaitMs() ?? 0, DEFAULT_TIMEOUT_MS);
}

configure((existing) => {
  // Every wait goes through this wrapper and reads the setting right after it.
  const waitLastingItsTest: Config["asyncWrapper"] = (wait) => {
    configure((current) => ({
      asyncUtilTimeout: elementWaitMs(),
      reactStrictMode: current.reactStrictMode,
    }));
    return existing.asyncWrapper(wait);
  };
  // Files that share a worker share Testing Library's settings and run this
  // file each, so a later run finds the wrapper by its name and keeps it.
  if (existing.asyncWrapper.name === waitLastingItsTest.name) return existing;
  return {
    asyncWrapper: waitLastingItsTest,
    reactStrictMode: existing.reactStrictMode,
  };
});
