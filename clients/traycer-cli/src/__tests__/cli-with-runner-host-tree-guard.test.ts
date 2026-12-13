import { mkdir, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProgramWithAgentRoles } from "../index";
import { config } from "../config";
import * as relocation from "../host/cgroup-relocation";
import * as pidMetadata from "../host/pid-metadata";
import * as contender from "../host/update-contender";
import * as serviceCheck from "../host/update-service-unstartable";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import * as runner from "../runner/runner";
import * as processes from "../service/process-runner";
import { hostHomeDir, hostPidMetadataPath } from "../store/paths";
import { makeCtx } from "../commands/__tests__/command-test-helpers";

async function run(...argv: string[]): Promise<void> {
  const program = buildProgramWithAgentRoles(false);
  await program.exitOverride().parseAsync(["host", ...argv], { from: "user" });
}

describe("withRunner - commands from the host process tree", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const busy = cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: "The host is busy. Re-run with --force.",
    details: null,
    exitCode: 1,
  });

  beforeEach(async () => {
    Object.defineProperty(process, "platform", {
      ...platform,
      value: "darwin",
    });
    const pid = process.pid + 100;
    await mkdir(hostHomeDir(config.environment), { recursive: true });
    await writeFile(
      hostPidMetadataPath(config.environment),
      JSON.stringify({
        pid,
        hostId: "test-host",
        version: "1.0.0",
        startedAt: "2026-01-01T00:00:00.000Z",
        websocketUrl: "ws://127.0.0.1:54321/rpc",
      }),
    );
    vi.spyOn(pidMetadata, "publishedHostProcessGoneAsync").mockResolvedValue(
      false,
    );
    vi.spyOn(processes, "runCommand").mockResolvedValue({
      stdout: `  ${pid}\n`,
      stderr: "",
      exitCode: 0,
    });
    vi.spyOn(relocation, "acknowledgeRelocationEntry").mockImplementation(
      () => undefined,
    );
    vi.spyOn(relocation, "relocateOutOfHostCgroupIfNeeded").mockResolvedValue({
      kind: "not-needed",
    });
    vi.spyOn(runner, "runCommand").mockImplementation(async (fn) => {
      const ctx = makeCtx();
      await fn({
        ...ctx,
        runtime: { ...ctx.runtime, environment: config.environment },
      });
    });
    // Stop admitted commands at the service preflight or lock boundary,
    // before the update can plan a transfer or a service can be stopped.
    vi.spyOn(
      serviceCheck,
      "refuseUpdateOverUnstartableService",
    ).mockRejectedValue(busy);
    vi.spyOn(contender, "withCliUpdateContenderContext").mockRejectedValue(
      busy,
    );
    vi.spyOn(contender, "withCliLifecycleTeardownSegment").mockResolvedValue(
      "test-service",
    );
  });

  afterEach(() => {
    if (platform !== undefined)
      Object.defineProperty(process, "platform", platform);
    vi.restoreAllMocks();
  });

  it.each([
    ["update", "Force update…"],
    ["restart", "Force restart…"],
  ])(
    "refuses a forced %s before relocation, claim, stage or stop",
    async (command, action) => {
      await expect(run(command, "--force")).rejects.toMatchObject({
        code: "E_HOST_FORCE_INSIDE_HOST_TREE",
        exitCode: 1,
        message: expect.stringContaining(
          `Choose ${action} in the Traycer app under Settings → this host → Updates, or run the same command from a shell outside Traycer.`,
        ),
      });
      expect(relocation.relocateOutOfHostCgroupIfNeeded).not.toHaveBeenCalled();
      expect(
        serviceCheck.refuseUpdateOverUnstartableService,
      ).not.toHaveBeenCalled();
      expect(contender.withCliUpdateContenderContext).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["--ack-nonce", "nonce-abcdefgh"],
    ["--intent", "continue", "--expect-attempt", "attempt-1"],
  ])(
    "lets a host-dispatched update with %s reach the service check",
    async (...args) => {
      await expect(run("update", "--force", ...args)).rejects.toBe(busy);
      expect(
        serviceCheck.refuseUpdateOverUnstartableService,
      ).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["outside the host tree", "1", 0],
    ["with an unreadable parent", "", 1],
  ] as const)("allows a forced update %s", async (_name, stdout, exitCode) => {
    vi.mocked(processes.runCommand).mockResolvedValue({
      stdout,
      stderr: "",
      exitCode,
    });
    await expect(run("update", "--force")).rejects.toBe(busy);
    expect(
      serviceCheck.refuseUpdateOverUnstartableService,
    ).toHaveBeenCalledOnce();
  });

  it("allows a forced stop to enter teardown", async () => {
    await run("stop", "--force");
    expect(contender.withCliLifecycleTeardownSegment).toHaveBeenCalledOnce();
  });

  it("preserves ordinary busy restart advice outside the host tree", async () => {
    vi.mocked(processes.runCommand).mockResolvedValue({
      stdout: "1",
      stderr: "",
      exitCode: 0,
    });
    await expect(run("restart")).rejects.toBe(busy);
  });

  it("keeps the busy restart code and directs the caller to the app instead of --force", async () => {
    await expect(run("restart")).rejects.toMatchObject({
      code: "E_HOST_BUSY",
      exitCode: 1,
      message:
        "The host isn't ready to restart. Try again when its work finishes, or restart it in the Traycer app under Settings → this host → Updates.",
    });
  });
});
