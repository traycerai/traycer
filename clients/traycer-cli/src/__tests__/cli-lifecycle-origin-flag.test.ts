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
import { Command, CommanderError } from "commander";
import { buildProgram } from "../index";
import * as hostApplyModule from "../commands/host-apply";
import * as hostEnsureModule from "../commands/host-ensure";
import * as hostFreePortAndRestartModule from "../commands/host-free-port-and-restart";
import * as hostInstallModule from "../commands/host-install";
import * as hostRestartModule from "../commands/host-restart";
import * as hostStopModule from "../commands/host-stop";
import * as serviceInstallModule from "../commands/service-install";
import * as serviceStartModule from "../commands/service-start";
import { hostHomeDir } from "../store/paths";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

// This test exercises the real runner through Commander. Its logger is not
// part of the `--lifecycle-origin` contract, and must not append to a live
// per-environment CLI log as a side effect.
vi.mock("../logger", () => ({
  createCliLogger: () => loggerMock,
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
}));

// These cases exercise Commander flag wiring in an already isolated CLI.
vi.mock("../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host/cgroup-relocation")>()),
  relocateOutOfHostCgroupIfNeeded: async () => ({ kind: "not-needed" }),
  acknowledgeRelocationEntry: () => undefined,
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
      joinPath(actual.tmpdir(), "traycer-cli-lifecycle-origin-flag-test-home-"),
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

// `--lifecycle-origin` (`host/lifecycle-origin.ts`) is registered on exactly
// the eight start-capable commands. On five of them it reaches the command
// builder's `lifecycleOrigin` as `hostStartOriginFromOption(opts.
// lifecycleOrigin)`: the flag's value, or `DEFAULT_HOST_START_ORIGIN`
// ("terminal") when omitted. On `restart`, `stop` and `free-port-and-restart`
// it is accepted and inert (their relaunch legs record `maintenance`), so
// Traycer Desktop can pass it on every start-capable call. Everywhere,
// `.choices(HOST_START_ORIGINS)` makes an unrecognised value a Commander parse
// error rather than a silently mislabelled start. Pinned end-to-end through
// `buildProgram()` with the spy pattern `cli-with-runner-positionals.test.ts`
// uses for `host install`.

interface OriginFlagCase {
  readonly path: readonly string[];
  /** Whether the builder receives `lifecycleOrigin` (false: accepted, inert). */
  readonly forwards: boolean;
  readonly spy: () => MockInstance;
}

function stubCommand(): () => Promise<{
  readonly data: { readonly ok: true };
  readonly human: string;
  readonly exitCode: number;
}> {
  return async () => ({ data: { ok: true }, human: "ok", exitCode: 0 });
}

const ORIGIN_FLAG_CASES: readonly OriginFlagCase[] = [
  {
    path: ["host", "ensure"],
    forwards: true,
    spy: () =>
      vi
        .spyOn(hostEnsureModule, "buildHostEnsureCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "install"],
    forwards: true,
    spy: () =>
      vi
        .spyOn(hostInstallModule, "buildHostInstallCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "apply"],
    forwards: true,
    spy: () =>
      vi
        .spyOn(hostApplyModule, "buildHostApplyCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "service", "install"],
    forwards: true,
    spy: () =>
      vi
        .spyOn(serviceInstallModule, "buildServiceInstallCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "service", "start"],
    forwards: true,
    spy: () =>
      vi
        .spyOn(serviceStartModule, "buildServiceStartCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "restart"],
    forwards: false,
    spy: () =>
      vi
        .spyOn(hostRestartModule, "buildHostRestartCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "stop"],
    forwards: false,
    spy: () =>
      vi
        .spyOn(hostStopModule, "buildHostStopCommand")
        .mockImplementation(stubCommand),
  },
  {
    path: ["host", "free-port-and-restart"],
    forwards: false,
    spy: () =>
      vi
        .spyOn(
          hostFreePortAndRestartModule,
          "buildHostFreePortAndRestartCommand",
        )
        .mockImplementation(stubCommand),
  },
];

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

describe("--lifecycle-origin on the eight start-capable commands", () => {
  let exitSpy: MockInstance;
  beforeEach(() => {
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

  it("forwards one-shot fallback consent only with its own flag", async () => {
    const spy = vi
      .spyOn(serviceInstallModule, "buildServiceInstallCommand")
      .mockImplementation(stubCommand);
    const path = ["host", "service", "install"];
    const args = [
      "--lifecycle-origin",
      "desktop",
      "--takeover",
      "--only-if-host-down",
    ];
    await parseCommand(path, args);
    await parseCommand(path, [
      ...args,
      "--enable-disabled-fallback",
      "--expect-install-generation",
      "id:repair-generation",
    ]);
    expect(spy.mock.calls.map(([call]) => call.enableDisabledFallback)).toEqual(
      [false, true],
    );
    expect(spy.mock.calls[1]?.[0]).toMatchObject({
      takeover: true,
      expectedHost: "down",
      expectedInstallGeneration: "id:repair-generation",
    });
  });

  for (const flagCase of ORIGIN_FLAG_CASES) {
    const name = flagCase.path.join(" ");

    it(`\`${name} --lifecycle-origin desktop\` is accepted${flagCase.forwards ? " and reaches the builder as lifecycleOrigin: 'desktop'" : " (inert)"}`, async () => {
      const spy = flagCase.spy();
      await parseCommand(flagCase.path, ["--lifecycle-origin", "desktop"]);
      expect(spy).toHaveBeenCalledTimes(1);
      if (flagCase.forwards) {
        expect(spy.mock.calls[0]?.[0]).toMatchObject({
          lifecycleOrigin: "desktop",
        });
      }
    });

    if (flagCase.forwards) {
      it(`\`${name}\` with no --lifecycle-origin defaults to lifecycleOrigin: 'terminal'`, async () => {
        const spy = flagCase.spy();
        await parseCommand(flagCase.path, []);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]?.[0]).toMatchObject({
          lifecycleOrigin: "terminal",
        });
      });
    }

    it(`\`${name} --lifecycle-origin bogus\` is refused by Commander before the builder runs`, async () => {
      const spy = flagCase.spy();
      const err = await parseCommand(flagCase.path, [
        "--lifecycle-origin",
        "bogus",
      ]).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(err).toBeInstanceOf(CommanderError);
      if (err instanceof CommanderError) {
        expect(err.code).toBe("commander.invalidArgument");
      }
      expect(spy).not.toHaveBeenCalled();
    });
  }
});

// `maintenance` is an INTERNAL classification the relaunch legs of
// `host update` / `host restart` stamp themselves - never something an
// external caller (a person, a script, Desktop) is entitled to assert
// through the flag. `HOST_START_ORIGINS` today backs both the wire
// vocabulary AND `.choices()` for this flag, so `maintenance` is currently
// accepted from argv on every command in `ORIGIN_FLAG_CASES`. The fix drops
// it from the flag's own choices, leaving it reachable only from the
// internal relaunch legs that set it without going through this option.
describe("--lifecycle-origin maintenance is not a legal external value", () => {
  let exitSpy: MockInstance;
  beforeEach(() => {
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

  it("`host ensure --lifecycle-origin maintenance` is refused by Commander before the builder runs", async () => {
    const spy = vi
      .spyOn(hostEnsureModule, "buildHostEnsureCommand")
      .mockImplementation(stubCommand);
    const err = await parseCommand(
      ["host", "ensure"],
      ["--lifecycle-origin", "maintenance"],
    ).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(err).toBeInstanceOf(CommanderError);
    if (err instanceof CommanderError) {
      expect(err.code).toBe("commander.invalidArgument");
    }
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("`host stop` forwards --lifecycle-origin to buildHostStopCommand", () => {
  let exitSpy: MockInstance;
  beforeEach(() => {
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

  // `host stop --if-idle --lifecycle-origin desktop` must reach
  // `buildHostStopCommand` as `lifecycleOrigin: "desktop"`. Head never
  // forwards the flag to this builder, so the test is red.
  it("`host stop --if-idle --lifecycle-origin desktop` reaches the builder as lifecycleOrigin: 'desktop'", async () => {
    const spy = vi
      .spyOn(hostStopModule, "buildHostStopCommand")
      .mockImplementation(stubCommand);
    await parseCommand(
      ["host", "stop"],
      ["--if-idle", "--lifecycle-origin", "desktop"],
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      lifecycleOrigin: "desktop",
    });
  });

  // Plain `host stop --force`, with no --lifecycle-origin, must reach
  // the builder as lifecycleOrigin: "terminal" (DEFAULT_HOST_START_ORIGIN).
  // Head never forwards the flag, so the test is red.
  it("`host stop --force` with no --lifecycle-origin reaches the builder as lifecycleOrigin: 'terminal'", async () => {
    const spy = vi
      .spyOn(hostStopModule, "buildHostStopCommand")
      .mockImplementation(stubCommand);
    await parseCommand(["host", "stop"], ["--force"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      lifecycleOrigin: "terminal",
    });
  });
});
