import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Sentry from "@sentry/node";
import { listSpooledCrashReports } from "@traycer/protocol/config/crash-report-spool";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  sandboxSentryTransport,
  spoolSentryEnvelopesTo,
} from "../../sentry-transport";
import { runCommandWithExit } from "../runner";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Inside a sandbox the repeat gate and the spool work together: a command
// that fails the same way every run reports once, and the host finds one
// record, not one per run.

let spoolDir: string;
let priorExitCode: number | string | null | undefined;

beforeEach(async () => {
  spoolDir = await mkdtemp(join(tmpdir(), "cli-repeat-spool-"));
  priorExitCode = process.exitCode;
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  Sentry.init({
    dsn: "https://public@sentry.invalid/1",
    defaultIntegrations: false,
    integrations: [],
    tracesSampleRate: 0,
    transport: sandboxSentryTransport,
  });
  spoolSentryEnvelopesTo(spoolDir);
});

afterEach(async () => {
  await Sentry.close(2_000);
  spoolSentryEnvelopesTo(null);
  vi.restoreAllMocks();
  process.exitCode = priorExitCode;
  await rm(spoolDir, { recursive: true, force: true });
});

describe("a command that fails the same way in a sandbox", () => {
  it("leaves one spool record however many times it is run", async () => {
    // A new error object per run, as a new process would make, each with the
    // same stack: the gate keys a failure by where it was thrown, and the SDK
    // skips an object it has already captured.
    const template = new Error("repeat gate probe failure");
    const runFailing = (): Promise<void> => {
      const failure = new Error(template.message);
      failure.stack = template.stack;
      return runCommandWithExit(
        async () => {
          throw failure;
        },
        { json: true, quiet: null, noProgress: null, noBootstrap: null },
        async () => undefined,
      );
    };

    for (let run = 0; run < 4; run += 1) {
      await runFailing();
    }
    await Sentry.flush(5_000);

    expect(await listSpooledCrashReports(spoolDir, Date.now())).toHaveLength(1);
  });
});
