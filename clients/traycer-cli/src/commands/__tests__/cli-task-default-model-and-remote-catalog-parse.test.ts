import { describe, expect, it, vi } from "vitest";

vi.mock("../../runner/runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../runner/runner")>();
  return {
    ...actual,
    runCommand: vi.fn(async () => undefined),
  };
});

import { buildProgram } from "../../index";

async function parse(argv: string[]): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  await program.parseAsync(argv, { from: "user" });
}

describe("task create and remote harness catalog Commander parsing", () => {
  it.each([
    ["local", ["task", "create"]],
    ["existing host", ["task", "create", "--host", "workstation"]],
    ["sandbox", ["task", "create", "--sandbox"]],
  ])(
    "accepts task create without --model for %s placement",
    async (_, placement) => {
      await expect(
        parse([...placement, "--message", "first task", "--harness", "codex"]),
      ).resolves.toBeUndefined();
    },
  );

  it("accepts a remote host when listing harness models", async () => {
    await expect(
      parse(["agent", "list-harness-models", "codex", "--host", "workstation"]),
    ).resolves.toBeUndefined();
  });
});
