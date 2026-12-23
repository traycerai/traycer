import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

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

describe.skipIf(process.platform === "win32")(
  "coordinator log and inventory",
  () => {
    const scope = harnessScope();

    it("leaves the source log unchanged throughout a real locked move, including service planning diagnostics", async () => {
      const harness = await scope.create();
      log.path = join(harness.sourceRoot, "cli.log");
      const logger = createCliLogger("dev");
      logger.info("before lock", {});
      const original = readFileSync(log.path, "utf8");
      let planningCalls = 0;
      let checkpoints = 0;
      const services = {
        ...harness.services,
        planQuiesce: harness.services.planQuiesce.bind(harness.services),
        stopRunningHosts: harness.services.stopRunningHosts.bind(
          harness.services,
        ),
        startHosts: harness.services.startHosts.bind(harness.services),
        planRelocation: async (
          ...args: Parameters<typeof harness.services.planRelocation>
        ) => {
          planningCalls += 1;
          logger.debug("manifest prediction", {});
          expect(readFileSync(log.path, "utf8")).toBe(original);
          return harness.services.planRelocation(...args);
        },
      };
      const result = await startMigration(
        harness.makeDeps({
          services,
          checkpoint: () => {
            checkpoints += 1;
            logger.error("during move", {}, new Error("diagnostic"));
            expect(readFileSync(log.path, "utf8")).toBe(original);
            return Promise.resolve();
          },
        }),
        {
          destination: harness.destinationRoot,
          acceptedSessionImpactDigest: null,
          reviewImpact: false,
        },
      );

      expect(result.kind).toBe("done");
      expect(planningCalls).toBeGreaterThan(0);
      expect(checkpoints).toBeGreaterThan(0);
      expect(readFileSync(log.path, "utf8")).toBe(original);
    });
  },
);
