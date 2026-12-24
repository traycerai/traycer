// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Command } from "commander";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunHostStartOptions } from "../commands/host-start";
import { registerHostStartCommand } from "../commands/host-start-registration";
import { addRunnerFlags } from "../runner/commander-flags";
import {
  buildCompatibleHostStartScript,
  buildHostStartLauncherScript,
} from "../service/platforms/host-start-script";

const started = vi.hoisted((): RunHostStartOptions[] => []);

vi.mock("../commands/host-start-command", () => ({
  runHostStartCommand: async (
    _ctx: unknown,
    options: RunHostStartOptions,
  ): Promise<void> => {
    started.push(options);
  },
}));
vi.mock("../host/host-start-adoption", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host/host-start-adoption")>()),
  findHostStartAdoptionNonce: async () => "found",
}));
vi.mock("../logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../logger")>()),
  createCliLogger: () => ({
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  }),
}));

const require = createRequire(import.meta.url);
const choice: unknown = require("../../scripts/cli-sea-choice.cjs");

function isChoice(
  value: unknown,
): value is { startsSupervisor: (args: readonly string[]) => boolean } {
  return (
    typeof value === "object" &&
    value !== null &&
    "startsSupervisor" in value &&
    typeof value.startsSupervisor === "function"
  );
}

if (!isChoice(choice)) {
  throw new Error("cli-sea-choice.cjs has an unexpected export shape");
}
const { startsSupervisor } = choice;

const LABEL = "ai.traycer.host";
const NONCE = "00000000-0000-4000-8000-000000000001";
const FIND = "--find-adoption-nonce";
const tempDir = mkdtempSync(join(tmpdir(), "cli-sea-choice-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/**
 * The arguments `script` really starts the host with, run by a shell. A program
 * that does not find the adoption itself is asked for it: `nonce`.
 */
async function argumentsOf(
  name: string,
  shellArgs: (cli: string) => readonly string[],
  findsAdoption: boolean,
  nonce: string,
): Promise<readonly string[]> {
  const cli = join(tempDir, `${name}-cli`);
  const started = join(tempDir, `${name}-args`);
  writeFileSync(
    cli,
    `#!/bin/sh\ncase "$2" in\n  capabilities) case "$*" in *finds-adoption*) exit ${findsAdoption ? 0 : 1} ;; esac ;;\n  adoption-nonce) printf '%s' '${nonce}' ;;\n  start) printf '%s\\n' "$@" > '${started}' ;;\nesac\n`,
    { mode: 0o755 },
  );
  await promisify(execFile)("/bin/sh", [...shellArgs(cli)]);
  return readFileSync(started, "utf8").trimEnd().split("\n");
}

describe("which program `traycer` runs", () => {
  it.each([
    { name: "new", findsAdoption: true, nonce: "", rest: [FIND] },
    { name: "old", findsAdoption: false, nonce: "", rest: [] },
    {
      name: "old-nonce",
      findsAdoption: false,
      nonce: NONCE,
      rest: ["--adoption-nonce", NONCE],
    },
  ])(
    "runs the supervisor for what the service scripts start ($name)",
    async ({ name, findsAdoption, nonce, rest }) => {
      const expected = ["host", "start", "--service-label", LABEL, ...rest];
      const unit = await argumentsOf(
        `unit-${name}`,
        (cli) => ["-c", buildCompatibleHostStartScript(LABEL), cli],
        findsAdoption,
        nonce,
      );
      const launcher = join(tempDir, "launcher.sh");
      writeFileSync(launcher, buildHostStartLauncherScript(LABEL));
      const agent = await argumentsOf(
        `agent-${name}`,
        (cli) => [launcher, cli],
        findsAdoption,
        nonce,
      );

      expect(unit).toEqual(expected);
      expect(agent).toEqual(expected);
      expect(startsSupervisor(expected)).toBe(true);
    },
  );

  it("runs the supervisor for the Windows launcher's retry", () => {
    expect(
      startsSupervisor([
        "host",
        "start",
        "--service-label",
        LABEL,
        "--launcher-retry",
      ]),
    ).toBe(true);
  });

  it.each([
    { args: [] },
    { args: ["host"] },
    { args: ["host", "start"] },
    { args: ["host", "stop", "--service-label", LABEL] },
    { args: ["host", "start", "--help"] },
    { args: ["host", "start", "--json", "--service-label", LABEL] },
    { args: ["--json", "host", "start", "--service-label", LABEL] },
    { args: ["host", "start", "--service-label"] },
    { args: ["host", "start", "--service-label", "--help"] },
    { args: ["host", "start", `--service-label=${LABEL}`] },
    { args: ["host", "start", "--service-label", LABEL, "--help"] },
    { args: ["host", "start", "--service-label", LABEL, "--cwd", "/tmp"] },
    {
      args: ["host", "start", "--service-label", LABEL, "--adoption-nonce"],
    },
    { args: ["host", "start", FIND] },
    {
      args: [
        "host",
        "start",
        "--service-label",
        LABEL,
        FIND,
        "--adoption-nonce",
        NONCE,
      ],
    },
    {
      args: [
        "host",
        "start",
        "--service-label",
        LABEL,
        "--transition-id",
        "t",
        "--probe-nonce",
        "n",
      ],
    },
  ])("runs the whole CLI for `traycer $args`", ({ args }) => {
    expect(startsSupervisor(args)).toBe(false);
  });
});

/**
 * Every option `host start` has, and what the supervisor's own program hands
 * on for it. `null`: only the whole CLI runs it. An option a service starts the
 * host with belongs in `scripts/cli-sea-choice.cjs` too, or that start silently
 * holds the whole CLI for as long as the host runs.
 */
const START_OPTIONS: Readonly<
  Record<
    string,
    { readonly value: readonly string[]; readonly handsOn: object } | null
  >
> = {
  "--service-label": { value: [], handsOn: { adoptionNonce: null } },
  "--adoption-nonce": { value: [NONCE], handsOn: { adoptionNonce: NONCE } },
  [FIND]: { value: [], handsOn: { adoptionNonce: "found" } },
  "--launcher-retry": {
    value: [],
    handsOn: { adoptionNonce: null, launcherRetry: true },
  },
  "--cwd": null,
  "--transition-id": null,
  "--probe-nonce": null,
};

function supervisorProgram(): { program: Command; start: Command } {
  const program = new Command().exitOverride();
  addRunnerFlags(program);
  const host = program.command("host");
  registerHostStartCommand(host, "supervisor");
  const start = host.commands[0];
  if (start === undefined) throw new Error("`host start` is not registered");
  return { program, start };
}

describe("the options of `host start`", () => {
  beforeEach(() => {
    started.length = 0;
  });

  it("are all listed above, so a new one can't be lost", () => {
    const shared = addRunnerFlags(new Command()).options.map((o) => o.long);
    const own = supervisorProgram()
      .start.options.map((option) => option.long)
      .filter((long) => !shared.includes(long));

    expect(own.toSorted()).toEqual(Object.keys(START_OPTIONS).toSorted());
  });

  it("include every one the service scripts start the host with", () => {
    const written = [
      buildCompatibleHostStartScript(LABEL),
      buildHostStartLauncherScript(LABEL),
    ]
      .flatMap((script) => script.match(/host start[^|&\n]*/g) ?? [])
      .flatMap((start) => start.match(/--[a-z-]+/g) ?? []);

    expect(written).toContain("--service-label");
    for (const flag of written) expect(START_OPTIONS[flag]).toBeTruthy();
  });

  it.each(Object.entries(START_OPTIONS))(
    "%s reaches the host's start, or runs the whole CLI",
    async (flag, option) => {
      const args = ["host", "start", "--service-label", LABEL];
      if (option === null) {
        expect(startsSupervisor([...args, flag, "value"])).toBe(false);
        return;
      }
      if (flag !== "--service-label") args.push(flag, ...option.value);
      expect(startsSupervisor(args)).toBe(true);

      await supervisorProgram().program.parseAsync(args, { from: "user" });

      expect(started).toEqual([
        expect.objectContaining({ serviceLabel: LABEL, ...option.handsOn }),
      ]);
    },
  );
});
