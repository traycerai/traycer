import { usePrivateHome } from "../vitest-private-home";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { createVitest } from "vitest/node";

// A nested Vitest instance stores its API token in the user data directory.
usePrivateHome();

const repoRoot = resolve(import.meta.dirname, "../..");

it("refuses a run started from the repository root, where no package's setup would load", async () => {
  await expect(
    createVitest("test", { root: repoRoot, watch: false }),
  ).rejects.toThrow("Run Vitest from inside a package");
});

it("collects only protocol tests when its config is selected from another package", async () => {
  const runner = await createVitest("test", {
    config: resolve(repoRoot, "protocol/vitest.config.ts"),
    watch: false,
  });
  try {
    const specs = await runner.globTestSpecifications([
      "vitest-root-run-refused.test.ts",
      "linux-install-ending-run.test.ts",
      "src/config/__tests__/store.test.ts",
    ]);
    expect(specs.map((spec) => resolve(spec.moduleId))).toEqual([
      resolve(repoRoot, "protocol/src/config/__tests__/store.test.ts"),
    ]);
  } finally {
    await runner.close();
  }
});

it("keeps the caller home empty when unconfigured threads run a home-writing suite", () => {
  const scratch = mkdtempSync(resolve(tmpdir(), "traycer-threads-"));
  const home = resolve(scratch, "home");
  try {
    mkdirSync(home);
    const result = spawnSync(
      process.execPath,
      [
        resolve(repoRoot, "node_modules/vitest/vitest.mjs"),
        "run",
        "--root",
        "src",
        "--pool",
        "threads",
        "--maxWorkers=1",
        "--fsModuleCachePath",
        resolve(scratch, "cache"),
        "src/__tests__/logger-lazy-data-root.test.ts",
      ],
      {
        cwd: resolve(repoRoot, "clients/traycer-cli"),
        env: {
          HOME: home, // home-use HOME child threaded logger probe
          USERPROFILE: home, // home-use USERPROFILE child threaded logger probe
          TMPDIR: scratch,
          TEMP: scratch,
          TMP: scratch,
          XDG_CACHE_HOME: resolve(scratch, "xdg-cache"),
          XDG_DATA_HOME: resolve(scratch, "xdg-data"),
          NO_COLOR: "1",
        },
        encoding: "utf8",
        timeout: 45_000,
        windowsHide: true,
      },
    );
    expect(readdirSync(home)).toEqual([]);
    expect(result.error).toBeUndefined();
    const output = result.stdout + result.stderr;
    if (result.status === 0) {
      expect(output).toContain("3 passed");
    } else {
      expect(result.status).toBe(1);
      expect(output).toContain("3 failed");
      expect(output).toContain("The test home did not take effect");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 60_000);
