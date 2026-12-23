import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostRemovePreviousCommand } from "../host-remove-previous";
import { makeCtx } from "./command-test-helpers";

const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  remove: vi.fn(),
  question: vi.fn(),
  wait: vi.fn(),
}));
vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcWithDispatch: (...args: ReadonlyArray<unknown>) =>
    mocks.remove(...args),
  PLAIN_DISPATCH: {},
}));
vi.mock("../../host/previous-account", () => ({
  readPreviousAccount: () => mocks.read(),
  previousAccountRemoveLines: () =>
    "Removes: 2 settings; 1 sign-in; changes made only on this computer by the previous account.\nKeeps: your projects and their files.",
  REMOVE_PREVIOUS_COMMAND: "traycer host remove-previous",
  waitForPreviousAccountPurge: () => mocks.wait(),
}));
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question: mocks.question, close: vi.fn() }),
}));

const held = {
  held: true,
  planRef: "plan-a",
  settings: [{ providerId: "claude-code", count: 2 }],
  signIns: 1,
};
const failureLine =
  "✗ Couldn't remove them. Try again: traycer host remove-previous";

beforeEach(() => {
  Object.defineProperty(process.stdin, "isTTY", {
    configurable: true,
    value: true,
  });
  mocks.read.mockReset().mockResolvedValue(held);
  mocks.remove.mockReset().mockResolvedValue({ outcome: "removed" });
  mocks.question.mockReset().mockResolvedValue("yes");
  mocks.wait.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  if (stdinTty === undefined) Reflect.deleteProperty(process.stdin, "isTTY");
  else Object.defineProperty(process.stdin, "isTTY", stdinTty);
});

describe("host remove-previous", () => {
  it("prints the Removed line after a successful removal and wait", async () => {
    const result = await hostRemovePreviousCommand(makeCtx());
    expect(result.human).toBe("✓ Removed.");
    expect(mocks.remove).toHaveBeenCalledWith(
      "host.previousAccount.remove",
      { planRef: "plan-a" },
      { failFast: true },
    );
  });

  it("prints the failure line when removal fails", async () => {
    mocks.remove.mockResolvedValue({ outcome: "failed" });
    expect((await hostRemovePreviousCommand(makeCtx())).human).toBe(
      failureLine,
    );
  });

  it("prints the failure line when the bounded wait fails", async () => {
    mocks.wait.mockResolvedValue(false);
    expect((await hostRemovePreviousCommand(makeCtx())).human).toBe(
      failureLine,
    );
  });

  it("prints Nothing was removed for the negative default", async () => {
    mocks.question.mockResolvedValue("");
    expect((await hostRemovePreviousCommand(makeCtx())).human).toBe(
      "Nothing was removed.",
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("prints Nothing to remove when the read is clear", async () => {
    mocks.read.mockResolvedValue({ held: false });
    expect((await hostRemovePreviousCommand(makeCtx())).human).toBe(
      "Nothing to remove.",
    );
    expect(mocks.question).not.toHaveBeenCalled();
  });

  it("asks again after stale with a fresh plan without removing again", async () => {
    mocks.read
      .mockResolvedValueOnce(held)
      .mockResolvedValueOnce({ ...held, planRef: "plan-b" });
    mocks.remove
      .mockResolvedValueOnce({ outcome: "stale" })
      .mockResolvedValueOnce({ outcome: "removed" });
    mocks.question.mockResolvedValueOnce("yes").mockResolvedValueOnce("no");
    expect((await hostRemovePreviousCommand(makeCtx())).human).toBe(
      "Nothing was removed.",
    );
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });

  it("asks for a terminal without claiming removal failed", async () => {
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: false,
    });
    const result = await hostRemovePreviousCommand(makeCtx());
    expect(result.human).toBe(
      "Open a terminal and run traycer host remove-previous to confirm removal.",
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("reports the read failure to the caller", async () => {
    mocks.read.mockRejectedValue(new Error("Sign in with traycer login"));
    await expect(hostRemovePreviousCommand(makeCtx())).rejects.toThrow(
      "Sign in with traycer login",
    );
  });
});
