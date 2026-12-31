import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

import { createLinuxController, type ProcessRunner } from "../linux";
import { serviceLabelFor } from "../../label";
import { hostPidMetadataPath } from "../../../store/paths";

// Linux uninstall operates through systemd-user alone. `leaveForegroundRun`
// must have no effect on the host or its pid metadata.
//
// A real `pid.json` is written before the call (using the real path
// mechanism, `hostPidMetadataPath`) and compared byte-for-byte afterwards:
// Linux uninstall has no reason to touch it, and this proves it doesn't.
describe("Linux service uninstall - foreground-leave field is inert", () => {
  const label = serviceLabelFor("production");
  const pidMetadataPath = hostPidMetadataPath(label.environment);
  const pidMetadataBytes = JSON.stringify(
    {
      pid: 66666,
      hostId: "foreground-pin-test-host",
      version: "9.9.9",
      websocketUrl: "ws://127.0.0.1:9999/rpc",
      startedAt: "2026-09-26T00:00:00.000Z",
    },
    null,
    2,
  );

  beforeEach(async () => {
    await mkdir(dirname(pidMetadataPath), { recursive: true });
    await writeFile(pidMetadataPath, pidMetadataBytes, "utf8");
  });

  afterEach(async () => {
    await rm(pidMetadataPath, { force: true });
  });

  it("completes uninstall with only systemctl --user calls, and leaves pid.json untouched, when leaveForegroundRun is passed", async () => {
    const calls: Array<{
      readonly command: string;
      readonly args: readonly string[];
    }> = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    const controller = createLinuxController(runner);

    await expect(
      controller.uninstall({
        label,
        leaveForegroundRun: { supervisorPid: 111, hostPid: 222 },
      }),
    ).resolves.toBeUndefined();

    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.command).toBe("systemctl");
      expect(call.args[0]).toBe("--user");
    }
    const verbs = calls.map((call) => call.args[1]);
    expect(verbs).toEqual(["disable", "daemon-reload", "reset-failed"]);

    const afterBytes = await readFile(pidMetadataPath, "utf8");
    expect(afterBytes).toBe(pidMetadataBytes);
  });
});
