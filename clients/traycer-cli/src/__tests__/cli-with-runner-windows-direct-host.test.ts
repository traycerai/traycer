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
import * as hostUpdateModule from "../commands/host-update";
import * as serviceUninstallModule from "../commands/service-uninstall";
import * as processRunnerModule from "../service/process-runner";
import * as windowsModule from "../service/platforms/windows";
import * as windowsJobModule from "../service/windows-job-process";
import * as handoffModule from "../service/windows-host-stop";
import * as pidMetadataModule from "../host/pid-metadata";
import type { HostPidMetadata } from "../host/pid-metadata";

// The host's own dispatches are direct, detached children of the host in no
// job: Windows does not end them with the host, and the host owns their ACK,
// exit and claim. Driven through the real entry and the real hand-off decision,
// with only the process table, the job probe and the command bodies faked.

const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../logger", () => ({
  createCliLogger: () => loggerMock,
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
}));

const exitMocks = vi.hoisted(() => ({ calls: [] as number[] }));
vi.mock("../runner/exit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../runner/exit")>();
  return {
    ...actual,
    finishAndExit: async (exitCode: number) => {
      exitMocks.calls.push(exitCode);
    },
  };
});

function routeExits(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) routeExits(child);
}

const BODY_RESULT = {
  data: { ran: "locally" },
  human: "the local body ran",
  exitCode: 0,
};

describe("withRunner - a host's own dispatch on Windows", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let originalArgv: string[];
  let stdout: string[];
  let targetSpy: MockInstance;
  let runCommandSpy: MockInstance;
  let updateSpy: MockInstance;
  let serviceUninstallSpy: MockInstance;
  let handoffSpy: MockInstance;
  let jobProbeSpy: MockInstance;

  beforeEach(() => {
    exitMocks.calls.length = 0;
    stdout = [];
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    originalArgv = [...process.argv];
    if (originalPlatform === undefined) throw new Error("no platform");
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: "win32",
    });
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    });
    handoffSpy = vi.spyOn(handoffModule, "handoffWindowsHostStop");
    // A verified direct host parent, and a command that is in no job.
    targetSpy = vi
      .spyOn(windowsModule, "windowsHostStopTarget")
      .mockResolvedValue({
        ancestry: "direct",
        callerStartIdentity: null,
        slotObserved: true,
      });
    jobProbeSpy = vi
      .spyOn(windowsJobModule, "probeWindowsJobProcess")
      .mockResolvedValue({
        inJob: false,
        startIdentity: "133500000000000000",
      });
    // Any Task Scheduler or probe process would be a hand-off in progress.
    runCommandSpy = vi
      .spyOn(processRunnerModule, "runCommand")
      .mockRejectedValue(new Error("no process may be started"));
    updateSpy = vi
      .spyOn(hostUpdateModule, "buildHostUpdateCommand")
      .mockImplementation(() => async () => BODY_RESULT);
    serviceUninstallSpy = vi
      .spyOn(serviceUninstallModule, "serviceUninstallCommand")
      .mockImplementation(async () => BODY_RESULT);
  });

  afterEach(() => {
    process.exitCode = undefined;
    process.argv = originalArgv;
    if (originalPlatform !== undefined)
      Object.defineProperty(process, "platform", originalPlatform);
    vi.restoreAllMocks();
  });

  async function run(argv: readonly string[]): Promise<void> {
    process.argv = ["node", "traycer", ...argv];
    const program = buildProgramWithAgentRoles(false);
    routeExits(program);
    await program.parseAsync([...argv], { from: "user" });
  }

  async function expectLocal(argv: readonly string[]): Promise<void> {
    expect(handoffSpy).toHaveBeenCalledTimes(1);
    expect(handoffSpy).toHaveBeenCalledWith(
      expect.objectContaining({ args: [...argv] }),
      expect.any(Function),
    );
    await expect(handoffSpy.mock.results[0]?.value).resolves.toBeNull();
    expect(targetSpy).toHaveBeenCalled();
    expect(runCommandSpy).not.toHaveBeenCalled();
    expect(jobProbeSpy).not.toHaveBeenCalled();
    expect(process.argv.slice(2)).toEqual([...argv]);
    expect(stdout.join("")).not.toContain("This terminal will close");
    expect(stdout.join("")).not.toContain("handedOff");
    expect(exitMocks.calls).toEqual([0]);
  }

  it("the automatic update's command line runs the ordinary update, arguments untouched", async () => {
    const argv = ["host", "update", "--version", "1.2.3"];

    await run(argv);

    await expectLocal(argv);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(stdout.join("")).toContain("the local body ran");
  });

  it("the app's update with --ack-nonce runs the ordinary update with the same nonce", async () => {
    const argv = [
      "host",
      "update",
      "--version",
      "1.2.3",
      "--ack-nonce",
      "nonce-7",
    ];

    await run(argv);

    await expectLocal(argv);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0]?.[0]).toMatchObject({
      ackNonce: "nonce-7",
    });
    expect(stdout.join("")).toContain("the local body ran");
  });

  it("the app's service deregistration runs the local uninstall and its result reaches the caller", async () => {
    const argv = ["host", "service", "uninstall"];

    await run(argv);

    await expectLocal(argv);
    expect(serviceUninstallSpy).toHaveBeenCalledTimes(1);
    expect(stdout.join("")).toContain("the local body ran");
  });

  describe("when no slot was observed the command runs locally, whatever the job", () => {
    // The scan cannot run (no process may be started), and the published host
    // is absent or gone. A job that would refuse breakaway changes nothing.
    const GONE: HostPidMetadata = {
      pid: 4_000_001,
      hostId: "host-1",
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:1",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    };

    it.each([
      { name: "no published host", metadata: null, gone: false },
      { name: "a published host that is gone", metadata: GONE, gone: true },
    ])(
      "an unreadable scan and $name: the local body runs, with no job probe, no process and no task",
      async ({ metadata, gone }) => {
        targetSpy.mockRestore();
        vi.spyOn(pidMetadataModule, "readHostPidMetadata").mockResolvedValue(
          metadata,
        );
        vi.spyOn(pidMetadataModule, "publishedHostProcessGone").mockReturnValue(
          gone,
        );
        jobProbeSpy.mockResolvedValue({ inJob: true, startIdentity: "1" });
        const refuses = vi
          .spyOn(windowsJobModule, "windowsJobRefusesBreakaway")
          .mockResolvedValue(true);
        const argv = ["host", "update", "--version", "1.2.3"];

        await run(argv);

        await expect(handoffSpy.mock.results[0]?.value).resolves.toBeNull();
        expect(jobProbeSpy).not.toHaveBeenCalled();
        expect(refuses).not.toHaveBeenCalled();
        // Only the process-table scan was attempted; it started nothing.
        expect(
          runCommandSpy.mock.calls.filter(
            ([command]) => command !== "powershell.exe",
          ),
        ).toEqual([]);
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(process.argv.slice(2)).toEqual(argv);
        expect(stdout.join("")).toContain("the local body ran");
        expect(stdout.join("")).not.toContain("handedOff");
        expect(exitMocks.calls).toEqual([0]);
      },
    );
  });
});
