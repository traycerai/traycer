import { useHome } from "../../../../scripts/test-home";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCliLogger } from "../logger";

describe("createCliLogger with an unusable data location record", () => {
  let home: string;
  let restoreHome: (() => void) | undefined;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cli-logger-lazy-root-"));
    restoreHome = useHome(home);
    const bootstrap = join(home, ".traycer-bootstrap");
    mkdirSync(bootstrap, { mode: 0o700 });
    writeFileSync(join(bootstrap, "location.json"), "{ not valid json");
  });

  afterEach(() => {
    restoreHome?.();
    rmSync(home, { recursive: true, force: true });
  });

  it("does not throw at construction", () => {
    expect(() => createCliLogger("dev")).not.toThrow();
  });

  it("does not throw when logging at any level, and writes no log under a default folder", () => {
    const logger = createCliLogger("dev");
    expect(() => {
      logger.info("info line", { key: "value" });
      logger.warn("warn line", {});
      logger.error("error line", {}, new Error("boom"));
    }).not.toThrow();
    expect(existsSync(join(home, ".traycer"))).toBe(false);
  });
});

it("writes only in the private home when the default os export is spied on", () => {
  const home = mkdtempSync(join(tmpdir(), "cli-logger-spy-"));
  const spy = vi.spyOn(os, "homedir").mockReturnValue(home); // home-use homedir fixture simulate a misleading OS lookup
  let restoreHome: (() => void) | undefined;
  try {
    restoreHome = useHome(home);
    createCliLogger("production").info("private log", {});
    expect(existsSync(join(home, ".traycer", "cli", "cli.log"))).toBe(true);
  } finally {
    restoreHome?.();
    spy.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});
