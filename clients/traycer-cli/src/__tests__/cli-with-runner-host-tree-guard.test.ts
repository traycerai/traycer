import { mkdir, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../index";
import { config } from "../config";
import * as relocation from "../host/cgroup-relocation";
import * as foreground from "../host/foreground-host-run";
import * as pidMetadata from "../host/pid-metadata";
import * as contender from "../host/update-contender";
import * as serviceCheck from "../host/update-service-unstartable";
import * as installer from "../installer/download-stage";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import * as runner from "../runner/runner";
import * as macos from "../service/platforms/macos";
import * as processes from "../service/process-runner";
import { hostHomeDir, hostPidMetadataPath } from "../store/paths";
import * as processIdentity from "../store/process-identity";
import { makeCtx } from "../commands/__tests__/command-test-helpers";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

async function run(...argv: string[]): Promise<void> {
  const program = buildProgram();
  await program.exitOverride().parseAsync(["host", ...argv], { from: "user" });
}

describe("withRunner - commands from the host process tree", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const pid = process.pid + 100;
  const startIdentity = "darwin:Thu Jan 1 00:00:00 2026";
  const channelArgs = ["update", "--version", "2.0.0", "--force"];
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
    vi.stubEnv("TRAYCER_HOST_UPDATE_TRIGGER", undefined);
    await mkdir(hostHomeDir(config.environment), { recursive: true });
    await writeFile(
      hostPidMetadataPath(config.environment),
      JSON.stringify({
        pid,
        processStartIdentity: startIdentity,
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
    // Channel updates check their published origin's service after planning.
    // Keep that path local and stop it before it can claim an attempt.
    vi.spyOn(installer, "resolveUpdatePlan").mockResolvedValue({
      kind: "not-installed",
    });
    vi.spyOn(
      processIdentity,
      "getPublishedProcessIdentityVerdict",
    ).mockResolvedValue("current");
    vi.spyOn(foreground, "findForegroundHostRun").mockResolvedValue(null);
    vi.spyOn(macos, "macosServiceIsStartable").mockResolvedValue(false);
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
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    {
      command: "update",
      argv: channelArgs,
      advice:
        "Choose Force update… in the Traycer app under Settings → this host → Updates, or run the same command from a shell outside Traycer.",
    },
    {
      command: "restart",
      argv: ["restart", "--force"],
      advice:
        "Run the same command from a shell outside Traycer, or restart the host in the Traycer app once its work finishes.",
    },
  ])(
    "refuses a direct child's forced $command without a trigger before relocation, claim, stage or stop",
    async ({ argv, advice }) => {
      await expect(run(...argv)).rejects.toMatchObject({
        code: "E_HOST_FORCE_INSIDE_HOST_TREE",
        exitCode: 1,
        message: `Stopping the host would end this command before it finishes. ${advice}`,
      });
      expect(relocation.relocateOutOfHostCgroupIfNeeded).not.toHaveBeenCalled();
      expect(installer.resolveUpdatePlan).not.toHaveBeenCalled();
      expect(
        serviceCheck.refuseUpdateOverUnstartableService,
      ).not.toHaveBeenCalled();
      expect(contender.withCliUpdateContenderContext).not.toHaveBeenCalled();
    },
  );

  it.each([
    { trigger: "automatic", origin: [] },
    {
      trigger: "support-floor",
      origin: [
        "--expect-origin-pid",
        String(pid),
        "--expect-origin-start-identity",
        startIdentity,
      ],
    },
  ])(
    "lets the reconciler's forced $trigger update reach the origin service check",
    async ({ trigger, origin }) => {
      vi.stubEnv("TRAYCER_HOST_UPDATE_TRIGGER", trigger);
      await expect(run(...channelArgs, ...origin)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_REGISTRATION_DISABLED,
        details: { reason: "refused-origin-service-unstartable" },
      });
      expect(macos.macosServiceIsStartable).toHaveBeenCalledOnce();
    },
  );

  it("refuses a forced update that inherited the trigger through a shell", async () => {
    vi.stubEnv("TRAYCER_HOST_UPDATE_TRIGGER", "automatic");
    vi.mocked(processes.runCommand).mockResolvedValueOnce({
      stdout: String(process.pid + 1),
      stderr: "",
      exitCode: 0,
    });
    await expect(run(...channelArgs)).rejects.toMatchObject({
      code: "E_HOST_FORCE_INSIDE_HOST_TREE",
    });
    expect(installer.resolveUpdatePlan).not.toHaveBeenCalled();
  });

  it("does not exempt a direct child's forced restart with an update trigger", async () => {
    vi.stubEnv("TRAYCER_HOST_UPDATE_TRIGGER", "automatic");
    await expect(run("restart", "--force")).rejects.toMatchObject({
      code: "E_HOST_FORCE_INSIDE_HOST_TREE",
    });
  });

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
