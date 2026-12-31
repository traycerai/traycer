import * as Sentry from "@sentry/node";
import {
  crashReportSpoolDir,
  listSpooledCrashReports,
  readSpooledCrashReport,
} from "@traycer/protocol/config/crash-report-spool";
import { afterEach, expect, it, vi } from "vitest";
import type {
  WindowsHandoffOutcome,
  WindowsHandoffRequest,
} from "../service/windows-handoff-record";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const DSN = "https://public@sentry.invalid/1";
const WORKER_ID = "77777777-7777-4777-8777-777777777777";

const state = vi.hoisted(() => ({
  outcome: Promise.withResolvers<unknown>(),
}));
vi.mock("../service/windows-host-stop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../service/windows-host-stop")>()),
  selectWindowsHostStopWorker: () => "77777777-7777-4777-8777-777777777777",
  runWindowsHostStopWorker: async (
    _id: string,
    execute: (request: WindowsHandoffRequest) => Promise<WindowsHandoffOutcome>,
  ) => {
    try {
      const worker = await import("../host/windows-host-stop-handoff");
      const outcome = await worker.asWindowsHostStopWorker(() =>
        execute({
          kind: "host",
          command: "host restart",
          args: ["host", "restart"],
          cwd: process.cwd(),
        }),
      );
      state.outcome.resolve(outcome);
      return outcome.exitCode;
    } catch (error) {
      state.outcome.reject(error);
      return 1;
    }
  },
}));
vi.mock("../data-migration-admission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data-migration-admission")>()),
  admitCliInvocation: () => Promise.resolve({ kind: "admitted" }),
}));
vi.mock("../runner/exit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runner/exit")>()),
  finishAndExit: () => Promise.resolve(),
  finishAfterProcessFatal: () => Promise.resolve(),
}));
vi.mock("../commands/host-restart", () => ({
  buildHostRestartCommand: () => () =>
    Promise.reject(new Error("handed-off restart failure")),
}));

const originalArgv = [...process.argv];
const originalExit = process.exitCode;
const originalListeners = [
  ...process.listeners("uncaughtException"),
  ...process.listeners("unhandledRejection"),
];

afterEach(async () => {
  process.argv = originalArgv;
  process.exitCode = originalExit;
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    for (const listener of process.listeners(event)) {
      if (!originalListeners.includes(listener)) {
        process.removeListener(event, listener);
      }
    }
  }
  await Sentry.close(2_000);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  const transport = await import("../sentry-transport");
  transport.spoolSentryEnvelopesTo(null);
});

it("a sandbox's handed-off command keeps its failure report in the host's spool", async () => {
  vi.stubEnv("TRAYCER_SANDBOX", "1");
  vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", DSN);
  process.argv = [
    process.execPath,
    "traycer",
    "--windows-host-stop-worker",
    WORKER_ID,
  ];
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);

  await import("../index");
  await expect(state.outcome.promise).resolves.toMatchObject({ exitCode: 1 });
  await Sentry.flush(5_000);

  const { config } = await import("../config");
  const { hostHomeDir } = await import("../store/paths");
  const folder = crashReportSpoolDir(hostHomeDir(config.environment));
  const entries = await listSpooledCrashReports(folder, Date.now());
  expect(entries).toHaveLength(1);
  const [entry] = entries;
  if (entry === undefined) throw new Error("expected one spooled record");
  const record = await readSpooledCrashReport(folder, entry, [DSN]);
  if (record?.kind !== "deliver") {
    throw new Error("expected a record the host would deliver");
  }
  expect(Buffer.from(record.body).toString("utf8")).toContain(
    "handed-off restart failure",
  );
}, 30_000);
