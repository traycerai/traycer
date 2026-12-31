import { existsSync, readdirSync } from "node:fs";
import * as Sentry from "@sentry/node";
import { afterEach, expect, it, vi } from "vitest";
import { config } from "../config";
import * as admission from "../data-migration-admission";
import { NO_REPORT_MEMORY } from "../host/crash-diagnostics";
import * as crashTelemetry from "../host/crash-telemetry";
import * as exit from "../runner/exit";
import * as stdio from "../runner/std-write";
import * as transport from "../sentry-transport";
import { hostHomeDir } from "../store/paths";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const DSN = "https://public@sentry.invalid/1";
const originalArgv = process.argv;
const originalStderrIsTTY = Object.getOwnPropertyDescriptor(
  process.stderr,
  "isTTY",
);
const originalListeners = [
  ...process.listeners("uncaughtException"),
  ...process.listeners("unhandledRejection"),
];

afterEach(async () => {
  process.argv = originalArgv;
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    for (const listener of process.listeners(event)) {
      if (!originalListeners.includes(listener)) {
        process.removeListener(event, listener);
      }
    }
  }
  if (originalStderrIsTTY === undefined) {
    Reflect.deleteProperty(process.stderr, "isTTY");
  } else {
    Object.defineProperty(process.stderr, "isTTY", originalStderrIsTTY);
  }
  await Sentry.close(2_000);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  transport.spoolSentryEnvelopesTo(null);
});

const hostCrash: crashTelemetry.HostCrashTelemetry = {
  environment: config.environment,
  attemptId: "attempt-1",
  supervisorPid: 4242,
  childPid: 4243,
  hostVersion: "1.5.1",
  exitCode: 1,
  signal: null,
  exitMeaning: null,
  hasDiagnosticReport: false,
  uptimeMs: 800,
  stopRequested: false,
  stderrEmpty: true,
  stderrFatal: "none",
  hostLastLine: "none",
  errorClass: "none",
  errorCode: "none",
  stopIntentState: "none",
  reportMemory: NO_REPORT_MEMORY,
};

it("keeps a sandbox's early supervised failure and its host crash reports in the spool and dials nothing", async () => {
  vi.stubEnv("TRAYCER_SANDBOX", "1");
  vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", DSN);
  const dials = vi.spyOn(transport.trackingHttpModule, "request");
  vi.spyOn(admission, "admitCliInvocation").mockResolvedValue({
    kind: "admitted",
  });
  // The first step after admission that is not swallowed: a person at a
  // terminal gets the data-folder warning, and a failure there reaches the
  // entry's own capture.
  Object.defineProperty(process.stderr, "isTTY", { value: true });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.spyOn(admission, "unexpectedDefaultDataRootWarning").mockImplementation(
    () => {
      throw new Error("early supervised startup failure");
    },
  );
  vi.spyOn(stdio, "installStdioErrorGuards").mockImplementation(() => {});
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const finished = Promise.withResolvers<void>();
  vi.spyOn(exit, "finishAndExit").mockImplementation(async () => {
    finished.resolve();
  });
  process.argv = [process.execPath, "traycer", "host", "start", "--help"];

  await import("../index");
  await finished.promise;
  await Sentry.flush(5_000);

  const folder = `${hostHomeDir(config.environment)}/crash-spool`;
  expect(existsSync(folder) ? readdirSync(folder) : []).toHaveLength(1);
  const spool = await import("@traycer/protocol/config/crash-report-spool");
  const readBodies = async (): Promise<string[]> => {
    const entries = await spool.listSpooledCrashReports(folder, Date.now());
    const records = await Promise.all(
      entries.map((entry) =>
        spool.readSpooledCrashReport(folder, entry, [DSN]),
      ),
    );
    return records.map((record) => {
      if (record?.kind !== "deliver") {
        throw new Error("expected a record the host would deliver");
      }
      return Buffer.from(record.body).toString("utf8");
    });
  };
  const [early, ...rest] = await readBodies();
  expect(rest).toEqual([]);
  expect(early).toContain("early supervised startup failure");

  // `host/crash-telemetry.ts` is unchanged: its report reaches the spool
  // through the selection the entry made.
  await crashTelemetry.reportHostCrashToSentry(hostCrash);
  await Sentry.flush(5_000);

  const bodies = await readBodies();
  expect(bodies).toHaveLength(2);
  expect(bodies.some((body) => body.includes("Host crashed:"))).toBe(true);
  expect(dials).not.toHaveBeenCalled();
}, 30_000);
