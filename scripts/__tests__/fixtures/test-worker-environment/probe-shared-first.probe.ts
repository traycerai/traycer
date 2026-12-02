import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const scratch = tmpdir();
const home = process.env.HOME;
if (home === undefined) throw new Error("missing probe home");
writeFileSync(join(scratch, "shared-litter"), "");
writeFileSync(join(home, "shared-temp"), scratch);

const absentAtModuleEvaluation =
  process.env.TRAYCER_ENV_GUARD_PROBE === undefined;
if (!absentAtModuleEvaluation) {
  throw new Error(
    "synthetic worker probe was present during module evaluation",
  );
}

it("starts the first shared file without the synthetic probe", () => {
  expect(absentAtModuleEvaluation).toBe(true);
  expect(process.env.TRAYCER_ENV_GUARD_PROBE === undefined).toBe(true);
  process.env.TRAYCER_ENV_GUARD_PROBE = "first-file-contamination";
});
