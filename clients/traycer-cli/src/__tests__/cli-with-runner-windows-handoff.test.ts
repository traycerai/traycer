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
import { config } from "../config";
import { makeMldsaKey } from "../registry/__tests__/mldsa-test-helpers";
import * as cgroupRelocationModule from "../host/cgroup-relocation";
import {
  assertWindowsEnsureCanMutate,
  windowsHostStopInputRequired,
} from "../host/windows-host-stop-handoff";
import * as hostApplyModule from "../commands/host-apply";
import * as hostEnsureModule from "../commands/host-ensure";
import * as hostFreePortModule from "../commands/host-free-port-and-restart";
import * as hostInstallModule from "../commands/host-install";
import * as hostRestartModule from "../commands/host-restart";
import * as hostStopModule from "../commands/host-stop";
import * as hostUninstallModule from "../commands/host-uninstall";
import * as hostUpdateModule from "../commands/host-update";
import * as hostMaintenanceLeaseModule from "../commands/host-maintenance-lease";
import * as serviceUninstallModule from "../commands/service-uninstall";
import * as windowsHandoffModule from "../service/windows-host-stop";
import * as hostAuthModule from "../internal/host-auth";
import * as managedHostAuthModule from "../internal/managed-host-auth";
import * as cliLockModule from "../store/cli-lock";
import * as updateContenderModule from "../host/update-contender";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { WindowsHandoffOutcome } from "../service/windows-handoff-record";

// On Windows a command that stops the host, run inside a Traycer shell or
// terminal, is handed to a worker outside it. The decision sits in
// `withRunner`, BEFORE the command body: the body is where the CLI lock, the
// update-contender claim, the dispatch ACK and the shutdown claim are all
// taken, and the foreground must own none of them when the worker will. These
// tests drive real Commander parsing through `buildProgram()`; only the
// hand-off, the command bodies and process teardown are faked.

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

function findSubcommand(parent: Command, name: string): Command | null {
  for (const child of parent.commands) {
    if (child.name() === name) return child;
  }
  return null;
}

function routeExits(command: Command): void {
  command.exitOverride();
  for (const child of command.commands) routeExits(child);
}

type Bodies = {
  readonly restart: MockInstance;
  readonly stop: MockInstance;
  readonly update: MockInstance;
  readonly freePort: MockInstance;
  readonly uninstall: MockInstance;
  readonly serviceUninstall: MockInstance;
  readonly install: MockInstance;
  readonly ensure: MockInstance;
  readonly apply: MockInstance;
};
type BodyName = keyof Bodies;

const BODY_RESULT = {
  data: { ran: "in the foreground" },
  human: "the command body ran",
  exitCode: 0,
};

describe("withRunner - Windows host-stop hand-off", () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let originalArgv: string[];
  let handoffSpy: MockInstance;
  let clearSpy: MockInstance;
  let relocationSpy: MockInstance;
  let cliLockSpy: MockInstance;
  let updateContenderSpy: MockInstance;
  let stdout: string[];
  let bodies: Bodies;

  function setPlatform(platform: NodeJS.Platform): void {
    if (originalPlatform === undefined) throw new Error("no platform");
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: platform,
    });
  }

  beforeEach(() => {
    exitMocks.calls.length = 0;
    stdout = [];
    originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    originalArgv = [...process.argv];
    setPlatform("win32");
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    });
    handoffSpy = vi.spyOn(windowsHandoffModule, "handoffWindowsHostStop");
    clearSpy = vi
      .spyOn(windowsHandoffModule, "clearWindowsHostHandoffFailure")
      .mockResolvedValue(undefined);
    relocationSpy = vi
      .spyOn(cgroupRelocationModule, "relocateOutOfHostCgroupIfNeeded")
      .mockResolvedValue({ kind: "not-needed" });
    vi.spyOn(
      cgroupRelocationModule,
      "acknowledgeRelocationEntry",
    ).mockImplementation(() => undefined);
    cliLockSpy = vi.spyOn(cliLockModule, "withCliLock");
    updateContenderSpy = vi.spyOn(
      updateContenderModule,
      "withCliUpdateContender",
    );
    const body = (spy: MockInstance): MockInstance =>
      spy.mockImplementation(() => async () => BODY_RESULT);
    bodies = {
      restart: body(vi.spyOn(hostRestartModule, "buildHostRestartCommand")),
      stop: body(vi.spyOn(hostStopModule, "buildHostStopCommand")),
      update: body(vi.spyOn(hostUpdateModule, "buildHostUpdateCommand")),
      freePort: body(
        vi.spyOn(hostFreePortModule, "buildHostFreePortAndRestartCommand"),
      ),
      uninstall: body(
        vi.spyOn(hostUninstallModule, "buildHostUninstallCommand"),
      ),
      serviceUninstall: vi
        .spyOn(serviceUninstallModule, "serviceUninstallCommand")
        .mockImplementation(async () => BODY_RESULT),
      install: body(vi.spyOn(hostInstallModule, "buildHostInstallCommand")),
      ensure: body(vi.spyOn(hostEnsureModule, "buildHostEnsureCommand")),
      apply: body(vi.spyOn(hostApplyModule, "buildHostApplyCommand")),
    };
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
    // `buildProgramWithAgentRoles` rather than `buildProgram`: the latter reads
    // the developer's real `~/.traycer/cli/config.json`.
    const program = buildProgramWithAgentRoles(false);
    routeExits(program);
    await program.parseAsync([...argv], { from: "user" });
  }

  const ranBodies = (): BodyName[] =>
    (Object.keys(bodies) as BodyName[]).filter(
      (name) => bodies[name].mock.calls.length > 0,
    );

  const written = (): string => stdout.join("");

  /** The NDJSON `result` lines written under --json. */
  function results(): { status: string; [key: string]: unknown }[] {
    return written()
      .split("\n")
      .filter((line) => line.includes('"type":"result"'))
      .map((line) => JSON.parse(line) as { status: string });
  }

  const HOST_COMMANDS: readonly {
    readonly argv: readonly string[];
    readonly command: string;
    readonly body: BodyName;
  }[] = [
    {
      argv: ["host", "restart"],
      command: "host restart",
      body: "restart",
    },
    {
      argv: ["host", "restart", "--force"],
      command: "host restart",
      body: "restart",
    },
    {
      argv: ["host", "stop"],
      command: "host stop",
      body: "stop",
    },
    {
      argv: ["host", "stop", "--force"],
      command: "host stop",
      body: "stop",
    },
    {
      argv: ["host", "update"],
      command: "host update",
      body: "update",
    },
    {
      argv: ["host", "update", "--force"],
      command: "host update",
      body: "update",
    },
    {
      argv: ["host", "free-port-and-restart"],
      command: "host free-port-and-restart",
      body: "freePort",
    },
    {
      argv: ["host", "uninstall"],
      command: "host uninstall",
      body: "uninstall",
    },
    {
      argv: ["host", "uninstall", "--all"],
      command: "host uninstall",
      body: "uninstall",
    },
    {
      argv: ["host", "service", "uninstall"],
      command: "host service uninstall",
      body: "serviceUninstall",
    },
    {
      argv: ["host", "install"],
      command: "host install",
      body: "install",
    },
    {
      argv: ["host", "ensure"],
      command: "host ensure",
      body: "ensure",
    },
    {
      argv: ["host", "ensure", "--no-service-register"],
      command: "host ensure",
      body: "ensure",
    },
    {
      argv: ["host", "apply"],
      command: "host apply",
      body: "apply",
    },
    {
      argv: ["host", "apply", "--force"],
      command: "host apply",
      body: "apply",
    },
  ];

  describe.each(HOST_COMMANDS)("traycer $argv", ({ argv, command, body }) => {
    const message = (): string =>
      `Traycer will run \`traycer ${command}\` outside this terminal. This terminal may close if Traycer stops. Check the result with \`traycer host status\`.`;

    it("asks for the hand-off with the typed command before anything else, and never runs the body when it is granted", async () => {
      handoffSpy.mockResolvedValue({ wait: null });

      await run(argv);

      expect(handoffSpy).toHaveBeenCalledTimes(1);
      expect(handoffSpy).toHaveBeenCalledWith(
        {
          kind: "host",
          command,
          args: [...argv],
          cwd: process.cwd(),
        },
        expect.any(Function),
      );
      expect(ranBodies()).toEqual([]);
      expect(cliLockSpy).not.toHaveBeenCalled();
      expect(updateContenderSpy).not.toHaveBeenCalled();
      expect(relocationSpy).not.toHaveBeenCalled();
      expect(exitMocks.calls).toEqual([0]);
      expect(written()).toContain(message());
    });

    it("runs the body here, once, after the hand-off was asked and declined", async () => {
      handoffSpy.mockResolvedValue(null);

      await run(argv);

      expect(ranBodies()).toEqual([body]);
      expect(bodies[body].mock.calls).toHaveLength(1);
      expect(handoffSpy.mock.invocationCallOrder[0]).toBeLessThan(
        bodies[body].mock.invocationCallOrder[0] ?? 0,
      );
      expect(exitMocks.calls).toEqual([0]);
      expect(written()).toContain("the command body ran");
    });

    if (body === "restart" && argv.length === 2) {
      it("refuses without running the body when the hand-off cannot be made", async () => {
        handoffSpy.mockRejectedValue(
          cliError({
            code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
            message: "Traycer could not continue this command.",
            details: null,
            exitCode: 1,
          }),
        );

        await run([...argv, "--json"]);

        expect(ranBodies()).toEqual([]);
        expect(exitMocks.calls).toEqual([1]);
        expect(results()).toMatchObject([
          {
            status: "error",
            error: {
              code: "E_SERVICE_CONTROL_FAILED",
              message: "Traycer could not continue this command.",
            },
          },
        ]);
      });

      it("under --json reports a granted hand-off as one truthful result, not two", async () => {
        handoffSpy.mockResolvedValue({ wait: null });

        await run([...argv, "--json"]);

        expect(results()).toMatchObject([
          {
            status: "ok",
            data: { handedOff: true, command },
          },
        ]);
        expect(exitMocks.calls).toEqual([0]);
      });
    }
  });

  describe("the hidden ML-DSA requirement for host updates", () => {
    it("refuses an empty baked policy before hand-off, relocation or update work", async () => {
      const originalMldsaKeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = [];
      handoffSpy.mockResolvedValue(null);
      try {
        await run([
          "host",
          "update",
          "--force",
          "--require-mldsa-host-update",
          "--json",
        ]);

        expect(exitMocks.calls).toEqual([1]);
        expect(results()).toMatchObject([
          {
            status: "error",
            error: {
              code: "E_HOST_VERIFY_FAILED",
              message:
                "This CLI cannot verify the host update. Update the Traycer CLI and try again.",
            },
          },
        ]);
        expect(ranBodies()).toEqual([]);
        expect(handoffSpy).not.toHaveBeenCalled();
        expect(relocationSpy).not.toHaveBeenCalled();
        expect(cliLockSpy).not.toHaveBeenCalled();
        expect(updateContenderSpy).not.toHaveBeenCalled();
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaKeys;
      }
    });

    it("allows the required update through when this CLI has a baked ML-DSA key", async () => {
      const originalMldsaKeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = [makeMldsaKey().publicKeyText];
      handoffSpy.mockResolvedValue(null);
      try {
        await run([
          "host",
          "update",
          "--force",
          "--require-mldsa-host-update",
          "--json",
        ]);

        expect(handoffSpy).toHaveBeenCalledTimes(1);
        expect(relocationSpy).toHaveBeenCalledTimes(1);
        expect(ranBodies()).toEqual(["update"]);
        expect(exitMocks.calls).toEqual([0]);
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaKeys;
      }
    });

    it("keeps an ordinary update available when the hidden requirement flag is absent", async () => {
      const originalMldsaKeys = config.hostTrustedMldsaPubkeys;
      config.hostTrustedMldsaPubkeys = [];
      handoffSpy.mockResolvedValue(null);
      try {
        await run(["host", "update", "--json"]);

        expect(handoffSpy).toHaveBeenCalledTimes(1);
        expect(relocationSpy).toHaveBeenCalledTimes(1);
        expect(ranBodies()).toEqual(["update"]);
        expect(exitMocks.calls).toEqual([0]);
      } finally {
        config.hostTrustedMldsaPubkeys = originalMldsaKeys;
      }
    });
  });

  describe("clearing local command status", () => {
    it("clears the prior status after a successful local host command", async () => {
      handoffSpy.mockResolvedValue(null);
      await run(["host", "restart"]);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(exitMocks.calls).toEqual([0]);
    });

    it("leaves status after a local command fails", async () => {
      handoffSpy.mockResolvedValue(null);
      bodies.restart.mockImplementation(() => async () => ({
        ...BODY_RESULT,
        exitCode: 3,
      }));
      await run(["host", "restart"]);
      expect(clearSpy).not.toHaveBeenCalled();
      expect(exitMocks.calls).toEqual([3]);
    });

    it("keeps the successful exit if clearing fails", async () => {
      handoffSpy.mockResolvedValue(null);
      clearSpy.mockRejectedValue(new Error("cannot clear"));
      await run(["host", "restart"]);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(exitMocks.calls).toEqual([0]);
    });

    it("does not clear for an apply without service registration", async () => {
      await run(["host", "apply", "--no-service"]);
      expect(clearSpy).not.toHaveBeenCalled();
      expect(exitMocks.calls).toEqual([0]);
    });
  });

  describe("a command waiting for its worker's result", () => {
    const success: WindowsHandoffOutcome = {
      exitCode: 0,
      error: null,
      data: { restarted: true },
      text: ["restarted", "all good"],
    };

    it("never runs the body, and prints and exits as the worker did", async () => {
      handoffSpy.mockResolvedValue({ wait: () => Promise.resolve(success) });

      await run(["host", "restart"]);

      expect(ranBodies()).toEqual([]);
      expect(exitMocks.calls).toEqual([0]);
      expect(written()).toContain("restarted\nall good");
      expect(written()).not.toContain("Traycer will run");
    });

    it("mirrors the worker's data under --json", async () => {
      handoffSpy.mockResolvedValue({ wait: () => Promise.resolve(success) });

      await run(["host", "restart", "--json"]);

      expect(results()).toMatchObject([
        { status: "ok", data: { restarted: true } },
      ]);
    });

    it("mirrors a failing worker's exit code and error", async () => {
      handoffSpy.mockResolvedValue({
        wait: () =>
          Promise.resolve({
            exitCode: 3,
            error: {
              code: CLI_ERROR_CODES.HOST_BUSY,
              message: "The host has work in progress.",
              details: null,
            },
            data: null,
            text: [],
          }),
      });

      await run(["host", "restart", "--json"]);

      expect(ranBodies()).toEqual([]);
      expect(exitMocks.calls).toEqual([3]);
      expect(results()).toMatchObject([
        {
          status: "error",
          error: {
            code: CLI_ERROR_CODES.HOST_BUSY,
            message: "The host has work in progress.",
          },
        },
      ]);
    });

    it("reports a result that cannot be read as an error, never as success", async () => {
      handoffSpy.mockResolvedValue({
        wait: () =>
          Promise.reject(
            cliError({
              code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
              message: "Check Traycer's status before trying again.",
              details: null,
              exitCode: 1,
            }),
          ),
      });

      await run(["host", "restart", "--json"]);

      expect(exitMocks.calls).toEqual([1]);
      expect(results()).toMatchObject([{ status: "error" }]);
    });
  });

  describe("a command that needs the terminal's input", () => {
    const CREDENTIAL = {
      token: "t",
      authnBaseUrl: "https://authn.invalid",
      userId: "u",
    };
    let authSpy: MockInstance;
    let modeSpy: MockInstance;

    beforeEach(() => {
      authSpy = vi
        .spyOn(hostAuthModule, "resolveHostAuth")
        .mockResolvedValue(null);
      modeSpy = vi
        .spyOn(managedHostAuthModule, "currentCliAuthMode")
        .mockReturnValue("interactive");
    });

    /** What the hand-off is told: whether the command would need a person. */
    async function needsInput(argv: readonly string[]): Promise<boolean> {
      handoffSpy.mockResolvedValue(null);
      await run(argv);
      expect(handoffSpy).toHaveBeenCalledTimes(1);
      const predicate: unknown = handoffSpy.mock.calls[0]?.[1];
      if (typeof predicate !== "function") throw new Error("not asked");
      return (await predicate()) === true;
    }

    it.each([
      { argv: ["host", "install", "--team", "acme"], input: true },
      { argv: ["host", "ensure", "--team", "acme"], input: true },
      { argv: ["host", "install"], input: true },
      { argv: ["host", "ensure"], input: true },
      { argv: ["host", "update", "--force"], input: false },
      { argv: ["host", "restart"], input: false },
      { argv: ["host", "uninstall"], input: false },
    ])(
      "with no host credential and an interactive slot, $argv needs input: $input",
      async ({ argv, input }) => {
        await expect(needsInput(argv)).resolves.toBe(input);
      },
    );

    it.each([["install"], ["ensure"]])(
      "host %s with a resolvable host credential needs no sign-in",
      async (name) => {
        authSpy.mockResolvedValue(CREDENTIAL);

        await expect(needsInput(["host", name])).resolves.toBe(false);
      },
    );

    it.each([["install"], ["ensure"]])(
      "host %s in a managed slot needs no sign-in, and the credential is not even looked up",
      async (name) => {
        modeSpy.mockReturnValue("managed");

        await expect(needsInput(["host", name])).resolves.toBe(false);
        expect(authSpy).not.toHaveBeenCalled();
      },
    );

    it("a credential lookup that fails counts as no credential", async () => {
      authSpy.mockRejectedValue(new Error("the credential store is locked"));

      await expect(needsInput(["host", "install"])).resolves.toBe(true);
    });

    it("the team form needs input whatever the credential and the mode", async () => {
      authSpy.mockResolvedValue(CREDENTIAL);
      modeSpy.mockReturnValue("managed");

      await expect(
        needsInput(["host", "install", "--team", "acme"]),
      ).resolves.toBe(true);
    });

    it.each([false, true])(
      "signed-out ensure in an exit hand-off context: mutation %s",
      async (mutates) => {
        modeSpy.mockReturnValue("interactive");
        authSpy.mockResolvedValue(null);
        handoffSpy.mockImplementation(
          async (_request: unknown, needsInput: () => Promise<boolean>) => {
            if (await needsInput()) throw windowsHostStopInputRequired();
            return { wait: null };
          },
        );
        bodies.ensure.mockImplementation(() => async () => {
          if (mutates) assertWindowsEnsureCanMutate();
          return BODY_RESULT;
        });

        await run(["host", "ensure", "--json"]);
        expect(bodies.ensure).toHaveBeenCalledTimes(1);
        expect(exitMocks.calls).toEqual([mutates ? 1 : 0]);
        if (mutates)
          expect(results()).toMatchObject([
            {
              status: "error",
              error: { code: CLI_ERROR_CODES.INVALID_ARGUMENT },
            },
          ]);
      },
    );

    it("wait-mode fallback disarms the ensure mutation refusal", async () => {
      modeSpy.mockReturnValue("interactive");
      authSpy.mockResolvedValue(null);
      handoffSpy.mockImplementation(
        async (_request: unknown, needsInput: () => Promise<boolean>) => {
          expect(await needsInput()).toBe(true);
          return null;
        },
      );
      bodies.ensure.mockImplementation(() => async () => {
        assertWindowsEnsureCanMutate();
        return BODY_RESULT;
      });
      await run(["host", "ensure"]);
      expect(exitMocks.calls).toEqual([0]);
    });

    it("is refused by the foreground when the hand-off refuses, before any body", async () => {
      handoffSpy.mockRejectedValue(
        cliError({
          code: CLI_ERROR_CODES.INVALID_ARGUMENT,
          message:
            "This command needs input and must be run from a terminal outside Traycer.",
          details: null,
          exitCode: 1,
        }),
      );

      await run(["host", "install", "--team", "acme", "--json"]);

      expect(ranBodies()).toEqual([]);
      expect(exitMocks.calls).toEqual([1]);
      expect(results()).toMatchObject([
        {
          status: "error",
          error: {
            code: CLI_ERROR_CODES.INVALID_ARGUMENT,
            message:
              "This command needs input and must be run from a terminal outside Traycer.",
          },
        },
      ]);
    });
  });

  describe("commands that never reach the hand-off", () => {
    it("host install --no-service-register runs locally", async () => {
      handoffSpy.mockResolvedValue({ wait: null });
      await run(["host", "install", "--no-service-register"]);
      expect(handoffSpy).not.toHaveBeenCalled();
      expect(ranBodies()).toEqual(["install"]);
      expect(bodies.install.mock.calls[0]?.[0]).toMatchObject({
        noServiceRegister: true,
      });
      expect(exitMocks.calls).toEqual([0]);
    });

    it("host apply --no-service stops no service, so it is never handed off", async () => {
      handoffSpy.mockResolvedValue({ wait: null });

      await run(["host", "apply", "--no-service"]);

      expect(handoffSpy).not.toHaveBeenCalled();
      expect(ranBodies()).toEqual(["apply"]);
    });

    it.each(["linux", "darwin"] as const)(
      "on %s a host-stopping command never asks, and runs its body",
      async (platform) => {
        setPlatform(platform);
        handoffSpy.mockResolvedValue({ wait: null });

        await run(["host", "restart"]);

        expect(handoffSpy).not.toHaveBeenCalled();
        expect(ranBodies()).toEqual(["restart"]);
        expect(relocationSpy).toHaveBeenCalledTimes(1);
      },
    );
  });
});

describe("host maintenance-lease inside a job", () => {
  const leaseArgv: readonly string[] = [
    "host",
    "maintenance-lease",
    "--admission",
    "host-uninstall-maintenance",
    "--host-home",
    "/home/alice/.traycer/host",
    "--service-uid",
    "1000",
  ];
  let leaseSpy: MockInstance;
  let refuseSpy: MockInstance;
  let stdout: string[];

  beforeEach(() => {
    exitMocks.calls.length = 0;
    stdout = [];
    leaseSpy = vi
      .spyOn(hostMaintenanceLeaseModule, "runHostMaintenanceLease")
      .mockResolvedValue(undefined);
    refuseSpy = vi.spyOn(windowsHandoffModule, "refuseWindowsMaintenanceInJob");
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  async function runLease(): Promise<void> {
    const program = buildProgramWithAgentRoles(false);
    routeExits(program);
    await program.parseAsync([...leaseArgv], { from: "user" });
  }

  it("asks the job question before serving the lease, and serves it when the answer is no", async () => {
    refuseSpy.mockResolvedValue(undefined);

    await runLease();

    expect(refuseSpy).toHaveBeenCalledTimes(1);
    expect(leaseSpy).toHaveBeenCalledTimes(1);
    expect(refuseSpy.mock.invocationCallOrder[0]).toBeLessThan(
      leaseSpy.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("refuses with the lease's own message, and never serves it, inside a job", async () => {
    refuseSpy.mockRejectedValue(
      cliError({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message: "Run maintenance from a terminal outside Traycer.",
        details: null,
        exitCode: 1,
      }),
    );

    await runLease();

    expect(leaseSpy).not.toHaveBeenCalled();
    expect(stdout.join("")).toContain("Run maintenance from a terminal");
  });

  it("is not routed through the host-stop hand-off", async () => {
    const handoff = vi.spyOn(windowsHandoffModule, "handoffWindowsHostStop");
    refuseSpy.mockResolvedValue(undefined);

    await runLease();

    expect(handoff).not.toHaveBeenCalled();
    expect(
      findSubcommand(buildProgramWithAgentRoles(false), "host"),
    ).not.toBeNull();
  });
});
