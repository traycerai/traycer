import {
  submittedJob,
  submittedJobCases,
} from "@traycer-clients/shared/test-fixtures/submitted-job";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

import { createMacosController, type ProcessRunner } from "../macos";
import { serviceLabelFor, smAppServiceAgentLabelId } from "../../label";
import { hostPidMetadataPath } from "../../../store/paths";
import { CLI_ERROR_CODES } from "../../../runner/errors";

// macOS uninstall controls jobs through launchd and never signals a foreground
// host directly. It must ignore leaveForegroundRun, complete uninstall and
// preserve the foreground pid.json byte for byte.
describe("macOS service uninstall - foreground-leave field is inert", () => {
  const label = serviceLabelFor("production");
  const guiDomain = `gui/${process.getuid?.() ?? 0}`;
  const serviceTarget = `${guiDomain}/${label.id}`;
  const agentTarget = `${guiDomain}/${smAppServiceAgentLabelId(label)}`;
  const pidMetadataPath = hostPidMetadataPath(label.environment);
  const pidMetadataBytes = JSON.stringify(
    {
      pid: 55555,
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

  it("completes uninstall with only launchctl print/bootout calls, and leaves pid.json untouched, when leaveForegroundRun is passed", async () => {
    const calls: Array<{
      readonly command: string;
      readonly args: readonly string[];
    }> = [];
    // The uninstall boots each loaded job out, then polls `launchctl print`
    // until launchd says it is gone; the print after a bootout answers
    // not-found. Drain state is tracked PER TARGET, not as one shared flag:
    // a shared flag would also let a bootout or poll against the wrong
    // label (agent vs. service) pass, since any bootout would make the
    // very next print - on either target - read as drained.
    const bootedOutTargets = new Set<string>();
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      const target = args[1] ?? "";
      if (args[0] === "bootout") {
        bootedOutTargets.add(target);
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "print" && bootedOutTargets.has(target)) {
        return {
          stdout: "",
          stderr: 'Could not find service "x" in domain for user gui: 501\n',
          exitCode: 113,
        };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    const controller = createMacosController(runner);

    await expect(
      controller.uninstall({
        label,
        leaveForegroundRun: { supervisorPid: 111, hostPid: 222 },
      }),
    ).resolves.toBeUndefined();

    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.command).toBe("launchctl");
    }
    // Verb AND target: the uninstall path drains two distinct labels (the
    // SMAppService agent, then the CLI service), each with its own
    // ownership probe, bootout and drain-poll - asserting the verb alone
    // would pass just as well on a regression that booted out or polled the
    // wrong label.
    expect(calls.map((call) => [call.args[0], call.args[1]])).toEqual([
      ["print", serviceTarget],
      ["print", agentTarget],
      ["bootout", agentTarget],
      ["print", agentTarget],
      ["bootout", serviceTarget],
      ["print", serviceTarget],
    ]);

    const afterBytes = await readFile(pidMetadataPath, "utf8");
    expect(afterBytes).toBe(pidMetadataBytes);
  });

  it("refuses removal when either launchd job cannot be checked, before the first bootout", async () => {
    const calls: Array<{
      readonly command: string;
      readonly args: readonly string[];
    }> = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      return {
        stdout: "",
        stderr: "permission denied",
        exitCode: args[0] === "print" ? 1 : 0,
      };
    };
    const controller = createMacosController(runner);

    await expect(
      controller.uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    });

    expect(calls.some((call) => call.args[0] === "bootout")).toBe(false);
    expect(
      new Set(
        calls
          .filter((call) => call.args[0] === "print")
          .map((call) => call.args[1]),
      ),
    ).toEqual(new Set([agentTarget, serviceTarget]));
  });

  it("refuses a running legacy CLI job with no published pid before either bootout", async () => {
    await rm(pidMetadataPath, { force: true });
    const calls: Array<{
      readonly command: string;
      readonly args: readonly string[];
    }> = [];
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (args[0] === "print" && args[1] === serviceTarget) {
        return {
          stdout: "state = running\npid = 55555\n",
          stderr: "",
          exitCode: 0,
        };
      }
      return {
        stdout: "",
        stderr: 'Could not find service "x" in domain for user gui: 501\n',
        exitCode: 113,
      };
    };
    const controller = createMacosController(runner);

    await expect(
      controller.uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    });

    expect(calls.some((call) => call.args[0] === "bootout")).toBe(false);
    expect(
      calls.some(
        (call) => call.args[0] === "print" && call.args[1] === serviceTarget,
      ),
    ).toBe(true);
  });

  it("rechecks both jobs after the first bootout and refuses a live successor", async () => {
    await rm(pidMetadataPath, { force: true });
    const calls: Array<{
      readonly command: string;
      readonly args: readonly string[];
    }> = [];
    let agentBootedOut = false;
    const runner: ProcessRunner = async (command, args) => {
      calls.push({ command, args });
      if (args[0] === "bootout" && args[1] === agentTarget) {
        agentBootedOut = true;
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "print" && args[1] === serviceTarget && agentBootedOut) {
        return {
          stdout: "state = running\npid = 55556\n",
          stderr: "",
          exitCode: 0,
        };
      }
      return {
        stdout: "",
        stderr: 'Could not find service "x" in domain for user gui: 501\n',
        exitCode: 113,
      };
    };
    const controller = createMacosController(runner);

    await expect(
      controller.uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
    });

    expect(
      calls
        .filter((call) => call.args[0] === "bootout")
        .map((call) => call.args[1]),
    ).toEqual([agentTarget]);
  });

  it.each([
    "pid = 9",
    "pid = ?",
    "pid = ",
    "active count = 1",
    "pending spawn = true",
    "pending launch = {\n\t}",
    "launch request = {\n\t}",
    "job state = running",
    "truncated",
    "wrong target",
    "timed out",
  ])("rejects spawn failure with %s", async (issue) => {
    await rm(pidMetadataPath, { force: true });
    const mutations: string[] = [];
    const runner: ProcessRunner = async (_command, args) => {
      if (args[0] !== "print") mutations.push(args.join(" "));
      if (args[1] !== serviceTarget)
        return { stdout: "", stderr: "Could not find service", exitCode: 113 };
      const header = issue === "wrong target" ? agentTarget : serviceTarget;
      return {
        stdout:
          header +
          " = {\n\tpath = /Library/LaunchAgents/" +
          label.id +
          ".plist\n\tstate = spawn failed\n" +
          (issue.includes("=") ? "\t" + issue + "\n" : "") +
          (issue === "truncated" ? "" : "}\n"),
        stderr: "",
        exitCode: 0,
        ...(issue === "timed out" ? { timedOut: true as const } : {}),
      };
    };
    await expect(
      createMacosController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      }),
    ).rejects.toThrow();
    expect(mutations).toEqual([]);
  });

  it.each([
    ["service", serviceTarget],
    ["agent", agentTarget],
  ] as const)(
    "refuses a path-only %s answer before the first bootout",
    async (_labelName, pathOnlyTarget) => {
      await rm(pidMetadataPath, { force: true });
      const calls: Array<{ readonly args: readonly string[] }> = [];
      const runner: ProcessRunner = async (_command, args) => {
        calls.push({ args });
        if (args[0] === "print" && args[1] === pathOnlyTarget) {
          return {
            stdout: "path = /some/job.plist\n",
            stderr: "",
            exitCode: 0,
          };
        }
        return {
          stdout: "",
          stderr: 'Could not find service "x" in domain for user gui: 501\n',
          exitCode: 113,
        };
      };

      await expect(
        createMacosController(runner).uninstall({
          label,
          leaveForegroundRun: null,
          removalStopped: true,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      });

      expect(calls.some((call) => call.args[0] === "bootout")).toBe(false);
    },
  );

  it.each([
    ["service", serviceTarget],
    ["agent", agentTarget],
  ] as const)(
    "rechecks a path-only %s answer after the first bootout and stops",
    async (_labelName, pathOnlyTarget) => {
      await rm(pidMetadataPath, { force: true });
      const calls: Array<{ readonly args: readonly string[] }> = [];
      let agentBootedOut = false;
      let agentDrainObservedAbsent = false;
      const runner: ProcessRunner = async (_command, args) => {
        calls.push({ args });
        if (args[0] === "bootout" && args[1] === agentTarget) {
          agentBootedOut = true;
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        if (
          args[0] === "print" &&
          args[1] === agentTarget &&
          agentBootedOut &&
          !agentDrainObservedAbsent
        ) {
          agentDrainObservedAbsent = true;
          return {
            stdout: "",
            stderr: 'Could not find service "x" in domain for user gui: 501\n',
            exitCode: 113,
          };
        }
        if (
          args[0] === "print" &&
          args[1] === pathOnlyTarget &&
          agentBootedOut
        ) {
          return {
            stdout: "path = /some/job.plist\n",
            stderr: "",
            exitCode: 0,
          };
        }
        return {
          stdout: "",
          stderr: 'Could not find service "x" in domain for user gui: 501\n',
          exitCode: 113,
        };
      };

      await expect(
        createMacosController(runner).uninstall({
          label,
          leaveForegroundRun: null,
          removalStopped: true,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
      });

      expect(
        calls
          .filter((call) => call.args[0] === "bootout")
          .map((call) => call.args[1]),
      ).toEqual([agentTarget]);
    },
  );

  it.each(submittedJobCases)(
    "checks a submitted job with %s and %s before bootout",
    async (first, second, idle) => {
      await rm(pidMetadataPath, { force: true });
      const unloaded: string[] = [];
      const runner: ProcessRunner = async (_command, args) => {
        const target = args[1] ?? "";
        if (args[0] === "bootout") {
          unloaded.push(target);
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        if (target === agentTarget && !unloaded.includes(target))
          return {
            stdout: submittedJob(target, first, second),
            stderr: "",
            exitCode: 0,
          };
        return { stdout: "", stderr: "Could not find service", exitCode: 113 };
      };
      const removal = createMacosController(runner).uninstall({
        label,
        leaveForegroundRun: null,
        removalStopped: true,
      });
      if (idle) await expect(removal).resolves.toBeUndefined();
      else
        await expect(removal).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        });
      expect(unloaded).toEqual(idle ? [agentTarget, serviceTarget] : []);
    },
  );

  it.each([
    [
      agentTarget + " = {",
      "\tactive count = 0",
      "\tpath = (submitted by smd.516)",
      "\ttype = Submitted",
      "\tmanaged_by = com.apple.xpc.ServiceManagement",
      "\tstate = spawn failed",
      "\tlast exit code = 78",
      "}",
      "",
    ].join("\n"),
    "state = not running\n",
    "state = exited\n",
    "state = waiting\n",
    "pid = 0\n",
  ])(
    "keeps removal available for a proven idle job: %s",
    async (idleEvidence) => {
      await rm(pidMetadataPath, { force: true });
      const calls: Array<{ readonly args: readonly string[] }> = [];
      const bootedOutTargets = new Set<string>();
      const runner: ProcessRunner = async (_command, args) => {
        calls.push({ args });
        const target = args[1] ?? "";
        if (args[0] === "bootout") {
          bootedOutTargets.add(target);
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        if (
          args[0] === "print" &&
          !bootedOutTargets.has(target) &&
          target === agentTarget
        ) {
          return { stdout: `${idleEvidence}`, stderr: "", exitCode: 0 };
        }
        return {
          stdout: "",
          stderr: 'Could not find service "x" in domain for user gui: 501\n',
          exitCode: 113,
        };
      };

      await expect(
        createMacosController(runner).uninstall({
          label,
          leaveForegroundRun: null,
          removalStopped: true,
        }),
      ).resolves.toBeUndefined();
      expect(calls.filter((call) => call.args[0] === "bootout")).toHaveLength(
        2,
      );
    },
  );
});
