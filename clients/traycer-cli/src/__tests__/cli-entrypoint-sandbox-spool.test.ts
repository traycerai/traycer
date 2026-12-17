import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { crashReportSpoolDir } from "@traycer/protocol/config/crash-report-spool";
import { config } from "../config";
import * as admission from "../data-migration-admission";
import * as exit from "../runner/exit";
import * as stdio from "../runner/std-write";
import * as transport from "../sentry-transport";
import { hostHomeDir } from "../store/paths";
import * as slot from "../store/well-known-cli";

it("arms the sandbox spool after admission and before the supervised slot check", async () => {
  const originalArgv = process.argv;
  const listeners = [
    ...process.listeners("uncaughtException"),
    ...process.listeners("unhandledRejection"),
  ];
  const finished = Promise.withResolvers<void>();
  const hostHome = hostHomeDir(config.environment);
  // The suite's private home gets its marker only at admission.
  vi.spyOn(admission, "admitCliInvocation").mockImplementation(async () => {
    await mkdir(hostHome, { recursive: true });
    await writeFile(join(hostHome, "host-kind"), "sandbox\n");
    return { kind: "admitted" as const };
  });
  const arm = vi.spyOn(transport, "spoolSentryEnvelopesTo");
  const check = vi
    .spyOn(slot, "isRunningFromWellKnownSlot")
    .mockRejectedValue(new Error("early supervised startup failure"));
  vi.spyOn(stdio, "installStdioErrorGuards").mockImplementation(() => {});
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(exit, "finishAndExit").mockImplementation(async () => {
    finished.resolve();
  });
  try {
    process.argv = [process.execPath, "traycer", "host", "start", "--help"];
    await import("../index");
    await finished.promise;
    expect(check).toHaveBeenCalled();
    expect(arm).toHaveBeenCalledWith(crashReportSpoolDir(hostHome));
    expect(arm).toHaveBeenCalledBefore(check);
  } finally {
    process.argv = originalArgv;
    for (const event of ["uncaughtException", "unhandledRejection"] as const) {
      for (const listener of process.listeners(event))
        if (!listeners.includes(listener))
          process.removeListener(event, listener);
    }
    vi.restoreAllMocks();
    transport.spoolSentryEnvelopesTo(null);
  }
}, 30_000);
