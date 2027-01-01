import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, inject, it } from "vitest";

const scratch = tmpdir();
writeFileSync(join(scratch, "isolated-litter"), "");
writeFileSync(join(inject("probeOutput"), "isolated-temp"), scratch, {
  flag: "wx",
});

const absentAtModuleEvaluation =
  process.env.TRAYCER_ENV_GUARD_PROBE === undefined;
if (!absentAtModuleEvaluation) {
  throw new Error(
    "synthetic worker probe was present during module evaluation",
  );
}

it("starts an isolated worker without the synthetic probe", () => {
  expect(absentAtModuleEvaluation).toBe(true);
  expect(process.env.TRAYCER_ENV_GUARD_PROBE === undefined).toBe(true);
});
