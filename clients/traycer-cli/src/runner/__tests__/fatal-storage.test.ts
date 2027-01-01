import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSpooledCrashReports } from "@traycer/protocol/config/crash-report-spool";
import { expect, it } from "vitest";

it.each([
  ["unhandledRejection", "ENOSPC", "json"],
  ["uncaughtException", "ENOSPC", "json"],
  ["unhandledRejection", "EDQUOT", "human"],
  ["uncaughtException", "EIO", "json"],
] as const)(
  "settles %s with %s in %s mode using the real SDK",
  async (event, code, mode) => {
    const home = mkdtempSync(join(tmpdir(), "cli-fatal-"));
    const dir = join(home, "spool");
    try {
      const child = spawnSync(
        "bun",
        [
          join(import.meta.dirname, "fixtures/fatal-storage-worker.ts"),
          event,
          code,
          dir,
          mode,
        ],
        {
          cwd: home,
          encoding: "utf8",
          timeout: 25_000,
          env: {
            ...process.env,
            HOME: home, // home-use HOME isolated CLI worker
            USERPROFILE: home, // home-use USERPROFILE isolated CLI worker
            TRAYCER_SANDBOX: "1",
            TRAYCER_CLI_SENTRY_DSN: "https://public@sentry.invalid/1",
          },
        },
      );
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(1);
      const diskFull = code !== "EIO";
      expect
        .soft(await listSpooledCrashReports(dir, Date.now()))
        .toHaveLength(diskFull ? 0 : 1);
      if (diskFull)
        expect
          .soft(child.stderr + child.stdout)
          .not.toContain("private-path-marker");
      // The Bun test runtime warns about missing span instrumentation on startup.
      const stderr = child.stderr.replace(
        /^\[Sentry\] No diagnostics-channel injection detected\.[^\n]*\n/u,
        "",
      );
      if (mode === "json") {
        if (diskFull) expect.soft(stderr).toBe("");
        expect(JSON.parse(child.stdout)).toMatchObject({
          type: "result",
          status: "error",
          error: {
            code: diskFull ? "E_HOST_DISK_FULL" : "E_UNEXPECTED",
            details: { commandExitCode: 0, commandResult: { completed: true } },
          },
        });
      } else {
        expect(child.stdout).toBe("");
        expect(stderr.trim().split("\n")).toEqual([
          expect.stringContaining("Free disk space and try again."),
        ]);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  30_000,
);
