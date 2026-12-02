import { HELD_PREVIOUS_ACCOUNT } from "@traycer-clients/shared/test-fixtures/previous-account";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removePreviousOutcomeLine } from "../../host/previous-account";
import { hostRemovePreviousCommand } from "../host-remove-previous";
import { makeCtx, restoreStdin, stubStdin } from "./hook-test-helpers";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  remove: vi.fn(),
  question: vi.fn(),
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    callHostRpcWithDispatch: mocks.read,
    callHostRpc: mocks.remove,
  };
});

vi.mock("node:readline/promises", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("node:readline/promises")>();
  return {
    ...actual,
    createInterface: () => ({
      question: mocks.question,
      close: () => undefined,
    }),
  };
});

beforeEach(() => {
  stubStdin({ isTTY: true, chunks: [] });
  mocks.read.mockReset().mockResolvedValue(HELD_PREVIOUS_ACCOUNT);
  mocks.remove.mockReset().mockResolvedValue({ outcome: "removed" });
  mocks.question.mockReset();
});

afterEach(() => {
  restoreStdin();
});

describe("traycer host remove-previous", () => {
  it("says what goes and what stays, asks once, and on yes sends one remove", async () => {
    mocks.question.mockResolvedValue("yes");
    const ctx = makeCtx();

    const result = await hostRemovePreviousCommand(ctx);

    expect(vi.mocked(ctx.output.humanRequired).mock.calls).toEqual([
      [
        "Removes: 4 settings in Claude Code; 1 sign-in; changes made only on this computer by the previous account.\nKeeps: your projects and their files; settings Traycer didn't add.",
      ],
    ]);
    expect(mocks.question.mock.calls).toEqual([["Remove? [y/N] "]]);
    expect(mocks.remove.mock.calls).toEqual([
      ["host.previousAccount.remove", {}],
    ]);
    expect(result).toMatchObject({
      data: { outcome: "removed" },
      human: removePreviousOutcomeLine("removed"),
      exitCode: 0,
    });
  });

  it("sends no remove on no", async () => {
    mocks.question.mockResolvedValue("n");

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.question).toHaveBeenCalledTimes(1);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      data: { outcome: "declined" },
      human: removePreviousOutcomeLine("declined"),
      exitCode: 1,
    });
  });

  it("says a remove the host could not finish failed, and exits non-zero", async () => {
    mocks.question.mockResolvedValue("yes");
    mocks.remove.mockResolvedValue({ outcome: "failed" });

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(result).toMatchObject({
      data: { outcome: "failed" },
      human: removePreviousOutcomeLine("failed"),
      exitCode: 1,
    });
  });

  it("says there is nothing to remove on a computer that holds nothing, without asking", async () => {
    mocks.read.mockResolvedValue({ held: false });

    const result = await hostRemovePreviousCommand(makeCtx());

    expect(mocks.question).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      data: { outcome: "not_held" },
      human: removePreviousOutcomeLine("not_held"),
      exitCode: 0,
    });
  });
});
