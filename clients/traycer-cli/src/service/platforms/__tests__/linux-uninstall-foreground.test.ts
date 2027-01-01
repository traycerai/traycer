import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

import { createLinuxController, type ProcessRunner } from "../linux";
import { serviceLabelFor, serviceManifestPath } from "../../label";
import { hostHomeDir, hostPidMetadataPath } from "../../../store/paths";

// Linux uninstall operates through systemd-user alone. `leaveForegroundRun`
// must have no effect on the host or its pid metadata.
//
// A real `pid.json` is written before the call (using the real path
// mechanism, `hostPidMetadataPath`) and compared byte-for-byte afterwards:
// Linux uninstall has no reason to touch it, and this proves it doesn't.
describe("Linux service uninstall - foreground-leave field is inert", () => {
  const label = serviceLabelFor("production");
  const pidMetadataPath = hostPidMetadataPath(label.environment);
  const holderPath = join(hostHomeDir(label.environment), "holder.json");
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
    await rm(pidMetadataPath, { force: true });
    await rm(holderPath, { force: true });
  });

  afterEach(async () => {
    await rm(pidMetadataPath, { force: true });
    await rm(holderPath, { force: true });
    await rm(serviceManifestPath(label), { force: true });
  });

  function systemdState(
    activeState: string,
    subState: string,
    mainPid: string,
    controlPid: string,
    job: string,
    loadState: string,
    unitFileState: string,
  ): string {
    return [
      `ActiveState=${activeState}`,
      `SubState=${subState}`,
      `MainPID=${mainPid}`,
      `ControlPID=${controlPid}`,
      `Job=${job}`,
      `LoadState=${loadState}`,
      `UnitFileState=${unitFileState}`,
    ].join("\n");
  }

  async function writeManifest(): Promise<void> {
    const path = serviceManifestPath(label);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "unit fixture", "utf8");
  }

  it.each([
    ["active", "running"],
    ["activating", "start"],
  ])(
    "refuses a registered unit in %s state before removal",
    async (active, sub) => {
      await writeManifest();
      const calls: string[] = [];
      let removalStarted = false;
      const runner: ProcessRunner = async (_command, args) => {
        calls.push(args.join(" "));
        return {
          stdout: systemdState(active, sub, "0", "0", "", "loaded", "enabled"),
          stderr: "",
          exitCode: 0,
        };
      };

      await expect(
        createLinuxController(runner).uninstall({
          label,
          leaveForegroundRun: null,
          removalStopped: true,
          onRemovalStarted: () => {
            removalStarted = true;
          },
        }),
      ).rejects.toMatchObject({ code: "E_HOST_UNINSTALL_HOST_RUNNING" });

      expect(removalStarted).toBe(false);
      expect(
        calls.some(
          (call) => call.includes("disable") || call.includes("--now"),
        ),
      ).toBe(false);
      expect(await readFile(serviceManifestPath(label), "utf8")).toBe(
        "unit fixture",
      );
    },
  );

  it("refuses when the systemd user manager does not answer", async () => {
    await writeManifest();
    const calls: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      calls.push(args.join(" "));
      return { stdout: "", stderr: "manager unavailable", exitCode: 1 };
    };

    await expect(
      createLinuxController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_UNINSTALL_HOST_RUNNING" });

    expect(
      calls.some((call) => call.includes("disable") || call.includes("--now")),
    ).toBe(false);
    expect(await readFile(serviceManifestPath(label), "utf8")).toBe(
      "unit fixture",
    );
  });

  it("refuses a live holder with an idle unit before any disable", async () => {
    await writeManifest();
    await mkdir(dirname(holderPath), { recursive: true });
    await writeFile(
      holderPath,
      JSON.stringify({ pid: process.pid, processStartIdentity: null }),
      "utf8",
    );
    const calls: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      calls.push(args.join(" "));
      return {
        stdout: systemdState(
          "inactive",
          "dead",
          "0",
          "0",
          "",
          "loaded",
          "enabled",
        ),
        stderr: "",
        exitCode: 0,
      };
    };

    await expect(
      createLinuxController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_UNINSTALL_HOST_RUNNING" });

    expect(
      calls.some((call) => call.includes("disable") || call.includes("--now")),
    ).toBe(false);
    expect(await readFile(serviceManifestPath(label), "utf8")).toBe(
      "unit fixture",
    );
  });

  it("allows a registered idle unit and calls onRemovalStarted before disable", async () => {
    await writeManifest();
    const events: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      events.push(args[1] ?? "");
      if (args.includes("show"))
        return {
          stdout: systemdState(
            "inactive",
            "dead",
            "0",
            "0",
            "",
            "loaded",
            "enabled",
          ),
          stderr: "",
          exitCode: 0,
        };
      if (args[1] === "disable")
        return { stdout: "", stderr: "disable failed", exitCode: 1 };
      return { stdout: "", stderr: "", exitCode: 0 };
    };

    await expect(
      createLinuxController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
        onRemovalStarted: () => events.push("removal-started"),
      }),
    ).rejects.toThrow("disable");

    expect(events.indexOf("removal-started")).toBeGreaterThan(-1);
    expect(events.indexOf("removal-started")).toBeLessThan(
      events.indexOf("disable"),
    );
    expect(await readFile(serviceManifestPath(label), "utf8")).toBe(
      "unit fixture",
    );
  });

  it("refuses if a registered unit becomes active after disable and keeps its manifest", async () => {
    await writeManifest();
    let showCount = 0;
    const calls: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      calls.push(args.join(" "));
      if (args.includes("show")) {
        showCount += 1;
        return {
          stdout:
            showCount === 1
              ? systemdState(
                  "inactive",
                  "dead",
                  "0",
                  "0",
                  "",
                  "loaded",
                  "enabled",
                )
              : systemdState(
                  "active",
                  "running",
                  "0",
                  "0",
                  "",
                  "loaded",
                  "enabled",
                ),
          stderr: "",
          exitCode: 0,
        };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    };

    await expect(
      createLinuxController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toMatchObject({ code: "E_HOST_UNINSTALL_HOST_RUNNING" });

    expect(showCount).toBe(2);
    expect(calls.some((call) => call.includes("disable --now"))).toBe(true);
    expect(await readFile(serviceManifestPath(label), "utf8")).toBe(
      "unit fixture",
    );
  });

  it("uninstalls a registered idle unit after successful disable", async () => {
    await writeManifest();
    const calls: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      calls.push(args.join(" "));
      if (args.includes("show"))
        return {
          stdout: systemdState(
            "inactive",
            "dead",
            "0",
            "0",
            "",
            "loaded",
            "enabled",
          ),
          stderr: "",
          exitCode: 0,
        };
      return { stdout: "", stderr: "", exitCode: 0 };
    };

    await expect(
      createLinuxController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).resolves.toBeUndefined();

    expect(calls.some((call) => call.includes("disable --now"))).toBe(true);
    await expect(
      readFile(serviceManifestPath(label), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows an absent unit when systemd proves it is not loaded", async () => {
    const calls: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      calls.push(args.join(" "));
      return {
        stdout: systemdState("inactive", "dead", "0", "0", "", "not-found", ""),
        stderr: "",
        exitCode: 0,
      };
    };

    await expect(
      createLinuxController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).resolves.toBeUndefined();

    expect(calls.some((call) => call.includes("disable --now"))).toBe(false);
  });

  it("completes uninstall with only systemctl --user calls, and leaves pid.json untouched, when leaveForegroundRun is passed", async () => {
    await mkdir(dirname(pidMetadataPath), { recursive: true });
    await writeFile(pidMetadataPath, pidMetadataBytes, "utf8");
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
