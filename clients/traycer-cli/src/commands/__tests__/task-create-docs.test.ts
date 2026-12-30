import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { buildProgram } from "../../index";
import { addRunnerFlags } from "../../runner/commander-flags";

// The published CLI reference, read as shipped. A person scheduling a Task
// from cron reads this page, not `--help`, so every option the command
// accepts has to be on it.
const COMMANDS_MDX = readFileSync(
  join(import.meta.dirname, "../../../../../mintlify/cli/commands.mdx"),
  "utf8",
);

// The runner's own switches, documented once under Global Flags.
const RUNNER_FLAGS: ReadonlySet<string | undefined> = new Set(
  addRunnerFlags(new Command("probe")).options.map((option) => option.long),
);

function optionsUnder(heading: string): string {
  const [, after] = COMMANDS_MDX.split(`\n### ${heading}\n`);
  if (after === undefined) throw new Error(`No "${heading}" on the page`);
  return after.split("\n## ")[0].split("\n### ")[0];
}

beforeEach(() => {
  vi.stubEnv("TRAYCER_AGENT_ID", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cli/commands.mdx: traycer task create", () => {
  it("shows the command and names every option it registers", () => {
    expect(COMMANDS_MDX).toContain(
      "`traycer task create --message <text> --harness <id>`",
    );

    const program = buildProgram();
    const task = program.commands.find((child) => child.name() === "task");
    const create = task?.commands.find((child) => child.name() === "create");
    if (create === undefined)
      throw new Error("traycer task create is not registered");
    const own = create.options.filter(({ long }) => !RUNNER_FLAGS.has(long));
    expect(own.length).toBeGreaterThan(0);
    const documented = optionsUnder("Task create options");
    const missing = own
      .map(({ long, required }) => `${long}${required ? " <" : "`"}`)
      .filter((flag) => !documented.includes(`\n| \`${flag}`));
    expect(
      missing,
      `undocumented task create options: ${missing.join(", ")}`,
    ).toEqual([]);
    expect(documented).toContain("\n| `--model <id>` |");
  });

  it("documents that task create is refused inside an agent session", () => {
    expect(COMMANDS_MDX).toMatch(
      /^\| Refused in an agent session \|[^|]*`task create`/m,
    );
  });

  it("documents the host option for listing a harness's models", () => {
    expect(COMMANDS_MDX).toMatch(
      /^\| `traycer agent list-harness-models <harness>` \|[^|]* Takes `--host <name-or-id>`/m,
    );
  });
});

describe("cli/commands.mdx: traycer agent create", () => {
  it("documents the registered host option among the create options", () => {
    const program = buildProgram();
    const agent = program.commands.find((child) => child.name() === "agent");
    const create = agent?.commands.find((child) => child.name() === "create");
    const host = create?.options.find((option) => option.long === "--host");
    if (host === undefined)
      throw new Error("agent create --host is not registered");

    expect(optionsUnder("Create, fork, and configure options")).toContain(
      `| \`${host.flags}\` | \`create\` |`,
    );
  });
});
