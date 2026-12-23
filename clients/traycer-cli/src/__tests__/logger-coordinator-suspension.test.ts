import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ path: "" }));
vi.mock("../store/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../store/paths")>()),
  cliLogPath: () => log.path,
}));
vi.mock("@traycer/protocol/config/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@traycer/protocol/config/store")>()),
  readLogLevelsSync: () => ({ cliLogLevel: "debug" }),
}));

import { createCliLogger, suspendCliLogFile } from "../logger";

let directory = "";
afterEach(() => {
  if (directory !== "") rmSync(directory, { recursive: true, force: true });
});

describe("coordinator logging", () => {
  it("does not create the CLI log at any level after suspension", () => {
    directory = mkdtempSync(join(tmpdir(), "traycer-coordinator-log-"));
    log.path = join(directory, "cli.log");
    const logger = createCliLogger("dev");
    suspendCliLogFile();
    logger.debug("debug", {});
    logger.info("info", {});
    logger.error("error", {}, new Error("error"));
    expect(existsSync(log.path)).toBe(false);
  });
});
