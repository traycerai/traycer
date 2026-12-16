import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProgram } from "../index";
const target = vi.hoisted(() => ({ environment: "dev" }));
vi.mock("../config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config")>();
  return {
    ...actual,
    config: {
      ...actual.config,
      get environment() {
        return target.environment;
      },
    },
  };
});
import * as relocation from "../host/cgroup-relocation";
import * as runner from "../runner/runner";
import * as check from "../commands/linux-image-check";
import { makeCtx } from "../commands/__tests__/command-test-helpers";

afterEach(() => {
  vi.restoreAllMocks();
  target.environment = "dev";
});

describe("CLI staging image selection", () => {
  it.each(["production", "dev"])(
    "keeps the command out of %s",
    (environment) => {
      target.environment = environment;
      const cli = buildProgram().commands.find((c) => c.name() === "cli");
      expect(cli?.commands.map((c) => c.name())).toContain("upgrade");
      expect(cli?.commands.map((c) => c.name())).not.toContain(
        "check-linux-image",
      );
    },
  );
  it("dispatches the staging action through Commander with a pinned receipt", async () => {
    target.environment = "staging";
    vi.spyOn(relocation, "acknowledgeRelocationEntry").mockImplementation(
      () => undefined,
    );
    vi.spyOn(relocation, "relocateOutOfHostCgroupIfNeeded").mockResolvedValue({
      kind: "not-needed",
    });
    vi.spyOn(runner, "runCommand").mockImplementation(async (fn) => {
      await fn(makeCtx());
    });
    const run = vi
      .fn()
      .mockResolvedValue({ data: null, human: null, exitCode: 0 });
    const command = vi
      .spyOn(check, "buildLinuxImageCheck")
      .mockReturnValue(run);
    await buildProgram()
      .exitOverride()
      .parseAsync(
        [
          "cli",
          "check-linux-image",
          "--task",
          "test-task",
          "--receipt",
          "approved.json",
          "--receipt-sha256",
          "a".repeat(64),
        ],
        { from: "user" },
      );
    expect(command).toHaveBeenCalledExactlyOnceWith({
      task: "test-task",
      receipt: "approved.json",
      receiptSha256: "a".repeat(64),
    });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
