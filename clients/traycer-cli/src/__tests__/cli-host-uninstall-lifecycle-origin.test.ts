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
import * as hostUninstallModule from "../commands/host-uninstall";
import { hostHomeDir } from "../store/paths";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Exercise the real uninstall command wiring without the Linux service manager.
vi.mock("../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host/cgroup-relocation")>()),
  relocateOutOfHostCgroupIfNeeded: async () => ({ kind: "not-needed" }),
  acknowledgeRelocationEntry: () => undefined,
}));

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
      joinPath(
        actual.tmpdir(),
        "traycer-cli-host-uninstall-lifecycle-origin-test-home-",
      ),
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

function stubCommand(): () => Promise<{
  readonly data: { readonly ok: true };
  readonly human: string;
  readonly exitCode: number;
}> {
  return async () => ({ data: { ok: true }, human: "ok", exitCode: 0 });
}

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

describe("host uninstall --lifecycle-origin", () => {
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

  it("`host uninstall --all --lifecycle-origin desktop` reaches the builder as { all: true, lifecycleOrigin: 'desktop' }", async () => {
    const spy = vi
      .spyOn(hostUninstallModule, "buildHostUninstallCommand")
      .mockImplementation(stubCommand);

    await parseCommand(
      ["host", "uninstall"],
      ["--all", "--lifecycle-origin", "desktop"],
    );

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      all: true,
      lifecycleOrigin: "desktop",
    });
  });

  // Test 2 (control): with no `--lifecycle-origin` flag at all, it reaches
  // the builder with `lifecycleOrigin: "terminal"` (the default).
  it("`host uninstall --all` with no --lifecycle-origin reaches the builder as lifecycleOrigin: 'terminal'", async () => {
    const spy = vi
      .spyOn(hostUninstallModule, "buildHostUninstallCommand")
      .mockImplementation(stubCommand);

    await parseCommand(["host", "uninstall"], ["--all"]);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({
      all: true,
      lifecycleOrigin: "terminal",
    });
  });
});
