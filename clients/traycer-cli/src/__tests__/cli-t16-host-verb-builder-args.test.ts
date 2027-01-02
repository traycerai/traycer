import { rmSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { Command } from "commander";
import { buildProgram } from "../index";
import * as environmentModule from "../commands/environment";
import * as cgroupRelocationModule from "../host/cgroup-relocation";
import * as hostEnsureModule from "../commands/host-ensure";
import * as hostInstallModule from "../commands/host-install";
import * as hostLifecycleModule from "../commands/host-lifecycle";
import * as hostRemovalCheckModule from "../commands/host-removal-check";
import * as hostRestartModule from "../commands/host-restart";
import * as hostStatusModule from "../commands/host-status";
import * as hostStopModule from "../commands/host-stop";
import { refreshServiceDefinitionUnderContender } from "../commands/service-refresh";
import { hostHomeDir } from "../store/paths";

const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

// This test exercises the real runner through Commander. Its logger is not
// part of the flag-forwarding contract, and must not append to a live
// per-environment CLI log as a side effect.
vi.mock("../logger", () => ({
  createCliLogger: () => loggerMock,
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
}));

// HOME is redirected to a private temp dir BEFORE anything reads it:
// `store/paths` binds `homedir()` at module load, so without this the suite
// would resolve this machine's REAL `~/.traycer`.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-cli-t16-verb-builder-args-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

function findSubcommand(parent: Command, name: string): Command | null {
  for (const child of parent.commands) {
    if (child.name() === name) return child;
  }
  return null;
}

async function parseCommand(
  path: readonly string[],
  argv: readonly string[],
): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  let cursor: Command = program;
  for (const segment of path) {
    const next = findSubcommand(cursor, segment);
    if (next === null) {
      throw new Error(`command '${path.join(" ")}' not found`);
    }
    next.exitOverride();
    cursor = next;
  }
  await program.parseAsync([...path, ...argv, "--json"], { from: "user" });
}

function stubCommand(): () => Promise<{
  readonly data: { readonly ok: true };
  readonly human: string;
  readonly exitCode: number;
}> {
  return async () => ({ data: { ok: true }, human: "ok", exitCode: 0 });
}

describe("host verb --if-idle / mode builder arguments", () => {
  let exitSpy: MockInstance;
  beforeEach(() => {
    vi.spyOn(
      cgroupRelocationModule,
      "relocateOutOfHostCgroupIfNeeded",
    ).mockResolvedValue({ kind: "not-needed" });
    vi.spyOn(
      cgroupRelocationModule,
      "acknowledgeRelocationEntry",
    ).mockImplementation(() => undefined);
    exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((code: string | number | null | undefined): never => {
        throw new Error(`__test_exit_${code ?? 0}`);
      });
  });
  afterEach(() => {
    process.exitCode = undefined;
    exitSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it("keeps the receiving host separate from both environment selectors on task move", async () => {
    const command = vi
      .spyOn(environmentModule, "buildEnvironmentCommand")
      .mockImplementation(stubCommand);
    await parseCommand(
      ["task", "move"],
      [
        "task_42",
        "--from",
        "Acme / Production",
        "--to",
        "env_01",
        "--host",
        "host_17",
      ],
    );
    expect(command).toHaveBeenCalledWith({
      kind: "move",
      resource: "task",
      id: "task_42",
      from: "Acme / Production",
      to: "env_01",
      host: "host_17",
    });
  });
  it.each(["host", "task"])(
    "routes %s move confirmation without a second ID or selectors",
    async (resource) => {
      const command = vi
        .spyOn(environmentModule, "buildEnvironmentCommand")
        .mockImplementation(stubCommand);
      await parseCommand([resource, "move"], ["--confirm", "op_31"]);
      expect(command).toHaveBeenCalledWith({
        kind: "confirmMove",
        resource,
        operationId: "op_31",
      });
    },
  );

  it("`host stop --if-idle` reaches buildHostStopCommand as { ifIdle: true, force: false }", async () => {
    const spy = vi
      .spyOn(hostStopModule, "buildHostStopCommand")
      .mockImplementation(stubCommand);
    await parseCommand(["host", "stop"], ["--if-idle"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      ifIdle: true,
      force: false,
    });
  });

  it("`host restart --if-idle` reaches buildHostRestartCommand as { ifIdle: true }", async () => {
    const spy = vi
      .spyOn(hostRestartModule, "buildHostRestartCommand")
      .mockImplementation(stubCommand);
    await parseCommand(["host", "restart"], ["--if-idle"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({ ifIdle: true });
  });

  it("`host status --removal-check` runs the removal check in place of the status", async () => {
    const check = vi
      .spyOn(hostRemovalCheckModule, "hostRemovalCheckCommand")
      .mockImplementation(stubCommand());
    const status = vi
      .spyOn(hostStatusModule, "hostStatusCommand")
      .mockImplementation(stubCommand());
    await parseCommand(["host", "status"], ["--removal-check"]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("`host install --if-idle` reaches buildHostInstallCommand with team null by default", async () => {
    const spy = vi
      .spyOn(hostInstallModule, "buildHostInstallCommand")
      .mockImplementation(() => async () => ({
        data: { ok: true },
        human: "ok",
        exitCode: 0,
      }));
    await parseCommand(["host", "install"], ["--if-idle"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      team: null,
      ifIdle: true,
    });
  });

  it("`host install --team` forwards the selected team to buildHostInstallCommand", async () => {
    const spy = vi
      .spyOn(hostInstallModule, "buildHostInstallCommand")
      .mockImplementation(stubCommand);
    await parseCommand(["host", "install"], ["--team", "acme"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({ team: "acme" });
  });

  it("`host ensure --team` forwards the selected team to buildHostEnsureCommand", async () => {
    const spy = vi
      .spyOn(hostEnsureModule, "buildHostEnsureCommand")
      .mockImplementation(stubCommand);
    await parseCommand(["host", "ensure"], ["--team", "acme"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({ team: "acme" });
  });

  it("`host lifecycle set linked` reaches buildHostLifecycleSetCommand as { mode: 'linked', refreshServiceDefinition: refreshServiceDefinitionUnderContender }", async () => {
    const spy = vi
      .spyOn(hostLifecycleModule, "buildHostLifecycleSetCommand")
      .mockImplementation(stubCommand);
    await parseCommand(["host", "lifecycle", "set"], ["linked"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]?.mode).toBe("linked");
    // Identity, not just equality: the real refresher, not a lookalike.
    expect(spy.mock.calls[0]?.[0]?.refreshServiceDefinition).toBe(
      refreshServiceDefinitionUnderContender,
    );
  });
});
