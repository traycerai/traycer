import "../../../../clients/traycer-cli/src/commands/__tests__/host-apply-desktop-launch-rerun.test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, inject } from "vitest";

afterEach(() => {
  writeFileSync(join(inject("roots").shared, "worker"), String(process.pid), {
    flag: "wx",
  });
});
