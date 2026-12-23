import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command } from "commander";
import { buildProgram } from "../../index";

// `worktree create` is hidden for an agent session whose user turned
// agent-created worktrees off. This suite runs inside a live Traycer agent
// session, which already has `TRAYCER_AGENT_ID` set, so pin it to "" (a
// person): the registration checks below then neither depend on the session
// running them nor read the user's real `~/.traycer/cli/config.json`. The
// agent-session help is covered in `rendered-help.test.ts`.
beforeEach(() => {
  vi.stubEnv("TRAYCER_AGENT_ID", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function findSubcommand(parent: Command, name: string): Command | null {
  for (const child of parent.commands) {
    if (child.name() === name) return child;
  }
  return null;
}

function expectCommand(program: Command, path: readonly string[]): Command {
  let cursor: Command = program;
  for (const segment of path) {
    const next = findSubcommand(cursor, segment);
    expect(
      next,
      `expected command '${path.join(" ")}' to be registered`,
    ).not.toBeNull();
    if (next === null) {
      throw new Error(`unreachable: command '${path.join(" ")}' not found`);
    }
    cursor = next;
  }
  return cursor;
}

describe("worktree list / delete registration", () => {
  it("registers `worktree list` with paging, activity, and runner flags", () => {
    const program = buildProgram();
    const cmd = expectCommand(program, ["worktree", "list"]);
    const flags = cmd.options.map((o) => o.long);
    expect(flags).toContain("--include-activity");
    expect(flags).toContain("--cursor");
    expect(flags).toContain("--limit");
    expect(flags).toContain("--json");
    expect(flags).toContain("--no-progress");
  });

  it("registers `worktree delete` with a required --path and the runner flags", () => {
    const program = buildProgram();
    const cmd = expectCommand(program, ["worktree", "delete"]);
    const flags = cmd.options.map((o) => o.long);
    expect(flags).toContain("--path");
    expect(flags).toContain("--json");
    expect(flags).toContain("--no-progress");
  });

  it("shows list, create, and delete in worktree help", () => {
    const program = buildProgram();
    const worktree = expectCommand(program, ["worktree"]);
    const help = worktree.helpInformation();
    expect(help).toContain("list");
    expect(help).toContain("delete");
    expect(help).toContain("create");
  });
});
