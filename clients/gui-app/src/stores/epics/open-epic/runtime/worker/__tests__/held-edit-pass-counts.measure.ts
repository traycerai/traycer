// The held-edit running pass's counting cases at 20, 100 and 300 keys, run
// nightly: the 300-key size is too long for the push run's per-file budget.
// The cases and their bounds are in held-edit-pass-harness.ts.
import { vi } from "vitest";
import { defineHeldEditPassCases } from "./held-edit-pass-harness";

vi.mock("yjs", async (importOriginal) => {
  const { countingYjs } = await import("./held-edit-pass-counters");
  return countingYjs(await importOriginal<typeof import("yjs")>());
});

vi.mock("../../body-update-coverage", async (importOriginal) => {
  const { countingCoverage } = await import("./held-edit-pass-counters");
  return countingCoverage(
    await importOriginal<typeof import("../../body-update-coverage")>(),
  );
});

defineHeldEditPassCases([20, 100, 300]);
