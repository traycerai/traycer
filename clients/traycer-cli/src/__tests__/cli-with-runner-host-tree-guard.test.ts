import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { Command } from "commander";
import { buildProgramWithAgentRoles } from "../index";
import * as cgroupRelocationModule from "../host/cgroup-relocation";
import * as hostRestartModule from "../commands/host-restart";
import * as hostStopModule from "../commands/host-stop";
import * as hostUpdateModule from "../commands/host-update";
import * as hostTreeModule from "../host/host-process-tree";
import * as cliLockModule from "../store/cli-lock";
import * as updateContenderModule from "../host/update-contender";

const exitCodes = vi.hoisted(() => ({ calls: [] as number[] }));

vi.mock("../runner/exit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../runner/exit")>();
  return {
    ...actual,
    finishAndExit: async (exitCode: number) => {
      exitCodes.calls.push(exitCode);
    },
  };
});

const result = {
  data: { accepted: true },
  human: "command body ran",
  exitCode: 0,
};

function routeExits(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) routeExits(child);
}

describe("withRunner - forced commands from the host process tree", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let stdout: string[];
  let stderr: string[];
  let updateSpy: MockInstance;
  let restartSpy: MockInstance;
  let stopSpy: MockInstance;
  let relocationSpy: MockInstance;
  let treeSpy: MockInstance;
  let lockSpy: MockInstance;
  let contenderSpy: MockInstance;

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: "linux",
    });
    stdout = [];
    stderr = [];
    exitCodes.calls.length = 0;
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    });
    treeSpy = vi
      .spyOn(hostTreeModule, "insideHostTree")
      .mockResolvedValue(true);
    relocationSpy = vi
      .spyOn(cgroupRelocationModule, "relocateOutOfHostCgroupIfNeeded")
      .mockResolvedValue({ kind: "not-needed" });
    vi.spyOn(
      cgroupRelocationModule,
      "acknowledgeRelocationEntry",
    ).mockImplementation(() => undefined);
    updateSpy = vi
      .spyOn(hostUpdateModule, "buildHostUpdateCommand")
      .mockImplementation(() => async () => result);
    restartSpy = vi
      .spyOn(hostRestartModule, "buildHostRestartCommand")
      .mockImplementation(() => async () => result);
    stopSpy = vi
      .spyOn(hostStopModule, "buildHostStopCommand")
      .mockImplementation(() => async () => result);
    lockSpy = vi.spyOn(cliLockModule, "withCliLock");
    contenderSpy = vi.spyOn(updateContenderModule, "withCliUpdateContender");
  });

  afterEach(() => {
    process.exitCode = undefined;
    if (originalPlatform !== undefined)
      Object.defineProperty(process, "platform", originalPlatform);
    vi.restoreAllMocks();
  });

  async function run(argv: readonly string[]): Promise<void> {
    const program = buildProgramWithAgentRoles(false);
    routeExits(program);
    await program.parseAsync([...argv], { from: "user" });
  }

  it.each([
    ["host", "update", "--force"],
    ["host", "restart", "--force"],
  ])(
    "refuses %s %s --force before relocation or command work",
    async (...argv) => {
      await run(argv);

      expect(stderr.join("")).toContain("E_HOST_FORCE_INSIDE_HOST_TREE");
      expect(stderr.join("")).toContain("Settings → this host → Updates");
      expect(stderr.join("")).toContain("shell outside Traycer");
      expect(exitCodes.calls).toEqual([1]);
      expect(relocationSpy).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
      expect(restartSpy).not.toHaveBeenCalled();
      expect(lockSpy).not.toHaveBeenCalled();
      expect(contenderSpy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["--ack-nonce", "dispatch-nonce"],
    ["--intent", "continue"],
  ])(
    "lets a host-dispatched forced update with %s proceed",
    async (flag, value) => {
      await run(["host", "update", "--force", flag, value]);

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(treeSpy).not.toHaveBeenCalled();
    },
  );

  it.each(["outside the host tree", "unreadable ancestry"])(
    "keeps the forced update path when ancestry says %s",
    async () => {
      treeSpy.mockResolvedValue(false);

      await run(["host", "update", "--force"]);

      expect(treeSpy).toHaveBeenCalledTimes(1);
      expect(relocationSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(stderr.join("")).not.toContain("E_HOST_FORCE_INSIDE_HOST_TREE");
    },
  );

  it("keeps a forced stop inside the host tree allowed", async () => {
    await run(["host", "stop", "--force"]);

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(treeSpy).not.toHaveBeenCalled();
  });
});
