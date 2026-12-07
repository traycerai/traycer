// Counting tests (never times) for the held-edit running pass at the sizes a
// push run can afford; the same cases at 300 keys run nightly in
// held-edit-pass-counts.measure.ts. The cases and their bounds are in
// held-edit-pass-harness.ts.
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

defineHeldEditPassCases([20, 100]);
