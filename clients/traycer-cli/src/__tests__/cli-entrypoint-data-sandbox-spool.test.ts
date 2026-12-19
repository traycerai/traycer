import { existsSync } from "node:fs";
import { join } from "node:path";
import * as Sentry from "@sentry/node";
import { afterEach, expect, it, vi } from "vitest";
import { config } from "../config";
import * as exit from "../runner/exit";
import { hostHomeDir } from "../store/paths";

// `traycer data ...` is not admitted to the data root, and nothing it does
// may write under it: inside a sandbox its reports are dropped, never kept.

const selected = vi.hoisted(() => ({
  dirs: [] as (string | null)[],
}));
vi.mock("../sentry-transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sentry-transport")>();
  return {
    ...actual,
    spoolSentryEnvelopesTo: (dir: string | null) => {
      selected.dirs.push(dir);
      actual.spoolSentryEnvelopesTo(dir);
    },
  };
});

const originalArgv = process.argv;
const originalListeners = [
  ...process.listeners("uncaughtException"),
  ...process.listeners("unhandledRejection"),
  ...process.listeners("SIGINT"),
];

afterEach(async () => {
  process.argv = originalArgv;
  for (const event of [
    "uncaughtException",
    "unhandledRejection",
    "SIGINT",
  ] as const) {
    for (const listener of process.listeners(event)) {
      if (!originalListeners.includes(listener)) {
        process.removeListener(event, listener);
      }
    }
  }
  await Sentry.close(2_000);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("a sandbox's data command keeps no report and creates no spool folder", async () => {
  vi.stubEnv("TRAYCER_SANDBOX", "1");
  vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const finished = Promise.withResolvers<void>();
  vi.spyOn(exit, "finishAndExit").mockImplementation(async () => {
    finished.resolve();
  });
  process.argv = [process.execPath, "traycer", "data", "status", "--json"];

  await import("../index");
  await finished.promise;
  expect(Sentry.getClient()).toBeDefined();
  Sentry.captureMessage("a report made by a data command");
  await Sentry.flush(5_000);

  const spool = await import("@traycer/protocol/config/crash-report-spool");
  const folder = join(
    hostHomeDir(config.environment),
    spool.CRASH_REPORT_SPOOL_DIRNAME,
  );
  expect(existsSync(folder)).toBe(false);
  expect(selected.dirs).toEqual([]);
}, 30_000);
