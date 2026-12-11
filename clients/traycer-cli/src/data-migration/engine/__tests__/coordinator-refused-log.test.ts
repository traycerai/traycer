import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { acquireMigrationCoordinatorLock } from "@traycer/protocol/config/data-migration-admission";

const log = vi.hoisted(() => ({ path: "" }));
vi.mock("../../../store/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../store/paths")>()),
  cliLogPath: () => log.path,
}));
vi.mock("@traycer/protocol/config/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@traycer/protocol/config/store")>()),
  readLogLevelsSync: () => ({ cliLogLevel: "debug" }),
}));

import { createCliLogger } from "../../../logger";
import { startMigration } from "../migration-engine";
import { harnessScope } from "./engine-fixtures";

describe.skipIf(process.platform === "win32")("refused coordinator", () => {
  const scope = harnessScope();
  it("continues writing the CLI log if acquiring the coordinator lock fails", async () => {
    const harness = await scope.create();
    log.path = join(harness.sourceRoot, "cli.log");
    const held = await acquireMigrationCoordinatorLock({
      bootstrapDir: harness.bootstrapDir,
      probe: harness.probe,
    });
    if (!held.acquired) throw new Error("fixture could not acquire lock");
    try {
      const result = await startMigration(harness.makeDeps({}), {
        destination: harness.destinationRoot,
        acceptedSessionImpactDigest: null,
        reviewImpact: false,
      });
      expect(result.kind).toBe("stopped");
      if (result.kind !== "stopped") throw new Error("expected refusal");
      expect(result.blockers[0]?.code).toBe("coordinator-held");
      createCliLogger("dev").info("still logging", {});
      expect(existsSync(log.path)).toBe(true);
    } finally {
      await held.lock.release();
    }
  });
});
