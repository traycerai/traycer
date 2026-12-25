import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addRunnerFlags } from "../../runner/commander-flags";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { CommandFn } from "../../runner/runner";
import type { RawRunnerFlags } from "../../runner/runtime";
import type { RunHostStartOptions } from "../host-start";
import { registerHostStartCommand } from "../host-start-registration";
import type { ServiceStartArgs } from "../service-start";

const seen = vi.hoisted(() => ({
  outside: true,
  supervised: [] as RunHostStartOptions[],
  serviceStarts: [] as {
    readonly args: ServiceStartArgs | undefined;
    readonly json: boolean;
  }[],
}));

vi.mock("../../host/sandbox-service-cgroup", () => ({
  startsOutsideSandboxService: () => seen.outside,
}));
vi.mock("../host-start-command", () => ({
  runHostStartCommand: async (
    _ctx: unknown,
    options: RunHostStartOptions,
  ): Promise<void> => {
    seen.supervised.push(options);
  },
}));
// The real runner ends the process, and the real command asks systemd.
const built = vi.hoisted(() => new Map<CommandFn, ServiceStartArgs>());
vi.mock("../service-start", () => ({
  buildServiceStartCommand: (args: ServiceStartArgs): CommandFn => {
    const command: CommandFn = async () => {
      throw new Error("only the runner may run it");
    };
    built.set(command, args);
    return command;
  },
}));
vi.mock("../../runner/runner", () => ({
  runCommand: async (fn: CommandFn, flags: RawRunnerFlags): Promise<void> => {
    seen.serviceStarts.push({
      args: built.get(fn),
      json: flags.json === true,
    });
  },
}));
vi.mock("../../logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../logger")>()),
  createCliLogger: () => ({
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  }),
}));

async function hostStart(args: readonly string[]): Promise<void> {
  const program = new Command().exitOverride();
  addRunnerFlags(program);
  registerHostStartCommand(program.command("host"), "cli");
  await program.parseAsync(["host", "start", "--quiet", ...args], {
    from: "user",
  });
}

describe("`traycer host start` on a sandbox", () => {
  beforeEach(() => {
    seen.outside = true;
    seen.supervised.length = 0;
    seen.serviceStarts.length = 0;
  });

  it("starts the service, and supervises nothing, when somebody types it outside the service", async () => {
    await hostStart(["--json"]);

    expect(seen.serviceStarts).toEqual([
      { args: { lifecycleOrigin: "terminal" }, json: true },
    ]);
    expect(seen.supervised).toEqual([]);
  });

  it("supervises inside the service, for a definition that passes no label", async () => {
    seen.outside = false;
    await hostStart([]);

    expect(seen.supervised).toEqual([expect.objectContaining({ cwd: null })]);
    expect(seen.serviceStarts).toEqual([]);
  });

  it("supervises outside the service for a definition that passes its label", async () => {
    await hostStart(["--service-label", "ai.traycer.host"]);

    expect(seen.supervised).toEqual([
      expect.objectContaining({ serviceLabel: "ai.traycer.host" }),
    ]);
    expect(seen.serviceStarts).toEqual([]);
  });

  it.each(["--transition-id", "--probe-nonce", "--adoption-nonce"])(
    "refuses a start that carries only %s, and starts no service for it",
    async (flag) => {
      await expect(hostStart([flag, "value-1"])).rejects.toMatchObject({
        code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      });
      expect(seen.serviceStarts).toEqual([]);
    },
  );
});
