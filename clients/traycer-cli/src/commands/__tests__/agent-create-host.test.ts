import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const agentCreate = vi.hoisted(() => ({
  build: vi.fn(() => async () => ({
    data: { agentId: "agent-child" },
    human: "agent-child",
    exitCode: 0,
  })),
}));

vi.mock("../agent-create", () => ({
  buildAgentCreateCommand: agentCreate.build,
}));

import { buildProgram } from "../../index";

function findCommand(parent: Command, name: string): Command {
  const command = parent.commands.find(
    (candidate) => candidate.name() === name,
  );
  if (command === undefined) throw new Error(`missing command ${name}`);
  return command;
}

beforeEach(() => {
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  agentCreate.build.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("agent create --host", () => {
  it("accepts the host selector and forwards it to the real command builder", async () => {
    const program = buildProgram();
    program.exitOverride();
    const agent = findCommand(program, "agent");
    agent.exitOverride();
    findCommand(agent, "create").exitOverride();

    await program.parseAsync(["agent", "create", "--host", "host-a"], {
      from: "user",
    });

    expect(agentCreate.build).toHaveBeenCalledWith(
      expect.objectContaining({ host: "host-a" }),
    );
  });
});
