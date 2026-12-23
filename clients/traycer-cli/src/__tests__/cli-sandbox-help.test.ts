import { describe, expect, it } from "vitest";
import type { Command } from "commander";
import { buildProgram } from "../index";

function subcommand(parent: Command, name: string): Command {
  const found = parent.commands.find((command) => command.name() === name);
  if (found === undefined) throw new Error(`no ${name} command`);
  return found;
}

describe("traycer sandbox help", () => {
  it("lists the sandbox group in the top-level help as managing sandboxes waiting for room", () => {
    const help = buildProgram().helpInformation();

    expect(help).toMatch(/\bsandbox\s+Manage sandboxes waiting for room\n/);
  });

  it("lists cancel-wake in the sandbox help as cancelling a start or resume still waiting for room", () => {
    const help = subcommand(buildProgram(), "sandbox").helpInformation();

    expect(help).toMatch(
      /cancel-wake\b.*\s+Cancel a start or resume that is still waiting for room\n/,
    );
  });
});
