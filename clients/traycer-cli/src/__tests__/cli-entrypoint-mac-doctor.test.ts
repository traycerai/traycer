import { expect, it, vi } from "vitest";
import * as admission from "../data-migration-admission";
import * as exit from "../runner/exit";
import * as stdio from "../runner/std-write";
import * as runner from "../service/process-runner";
import * as slot from "../store/well-known-cli";

it("reports launchd state on a refused Mac doctor without starting the ordinary CLI", async () => {
  const saved = process.argv;
  const platform = process.platform;
  const events = ["uncaughtException", "unhandledRejection"] as const;
  const existing = events.flatMap((event) => process.listeners(event));
  const finished = Promise.withResolvers<number>();
  const output: string[] = [];
  try {
    vi.spyOn(admission, "admitCliInvocation").mockResolvedValue({
      kind: "refused",
      message: "Cannot register the CLI.",
    });
    const refresh = vi.spyOn(slot, "refreshWellKnownSlotIfStale");
    vi.spyOn(stdio, "installStdioErrorGuards").mockImplementation(() => {});
    vi.spyOn(stdio, "writeStdout").mockImplementation((line) => {
      output.push(line);
    });
    vi.spyOn(exit, "finishAndExit").mockImplementation(async (code) => {
      finished.resolve(code);
    });
    const run = vi
      .spyOn(runner, "runCommand")
      .mockImplementation(async (_, args) => {
        if (args[0] === "print-disabled") {
          return {
            exitCode: 0,
            stdout:
              'disabled services = {\n "ai.traycer.host.dev" => disabled\n}\n',
            stderr: "",
          };
        }
        return {
          exitCode: 113,
          stdout: "",
          stderr: "Could not find service (private details)",
        };
      });
    vi.stubEnv("DEV_DESKTOP_SLOT", undefined);
    Object.defineProperty(process, "platform", { value: "darwin" });
    process.argv = [process.execPath, "traycer", "host", "doctor", "--json"];
    await import("../index");
    expect(await finished.promise).toBe(1);
    expect(output).toHaveLength(1);
    expect(JSON.parse(output[0] ?? "")).toMatchObject({
      type: "result",
      status: "error",
      error: {
        code: "E_DATA_MIGRATION_BLOCKED",
        details: {
          launchd: {
            desktopJob: "absent",
            fallbackJob: "absent",
            fallbackOverride: "disabled",
          },
        },
      },
    });
    expect(output[0]).not.toContain("private details");
    expect(refresh).not.toHaveBeenCalled();
    expect(run.mock.calls.map(([cmd, args]) => [cmd, args[0]]).sort()).toEqual([
      ["/bin/launchctl", "print"],
      ["/bin/launchctl", "print"],
      ["/bin/launchctl", "print-disabled"],
    ]);
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    process.argv = saved;
    for (const event of events) {
      for (const listener of process.listeners(event)) {
        if (!existing.includes(listener))
          process.removeListener(event, listener);
      }
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
}, 30_000);

it("leaves other blocked commands alone and never diagnoses a missing job from permission errors", async () => {
  const { readBlockedDoctorStatus } = await import("../doctor/blocked-macos");
  const run = vi.spyOn(runner, "runCommand").mockResolvedValue({
    exitCode: 1,
    stderr: "Permission denied",
    stdout: "",
  });
  const platform = process.platform;
  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    for (const args of [
      ["host", "stop"],
      ["host", "doctor", "--help"],
      ["--message", "host", "doctor"],
    ]) {
      expect(
        await readBlockedDoctorStatus(["node", "traycer", ...args]),
      ).toBeNull();
    }
    expect(run).not.toHaveBeenCalled();
    const report = await readBlockedDoctorStatus([
      "node",
      "traycer",
      "host",
      "doctor",
    ]);
    expect(report?.details.launchd).toEqual({
      desktopJob: "indeterminate",
      fallbackJob: "indeterminate",
      fallbackOverride: "unknown",
    });
    expect(report?.message).toContain("Limited macOS checks");
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    vi.restoreAllMocks();
  }
});
