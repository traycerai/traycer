import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";

const line = hostRpcRegistry["worktree.setRepoScripts"][1];
const script = { default: "", macos: null, windows: null, linux: null };
const save = {
  epicId: "",
  workspacePath: "/work/repo",
  setup: script,
  teardown: script,
};

describe("worktree.setRepoScripts minors", () => {
  it("carries requireWorktreeRoot, and 1.0 drops it", () => {
    const guarded = { ...save, requireWorktreeRoot: true };
    expect(line.versions[1].contract.requestSchema.parse(guarded)).toEqual(
      guarded,
    );
    expect(line.versions[0].contract.requestSchema.parse(guarded)).toEqual(
      save,
    );
  });

  it("carries openedWith and its answer from 1.2 on, and drops both before", () => {
    const opened = { ...save, openedWith: null };
    const changed = { updated: false, reason: "changed" };
    const { 0: first, 1: second, 2: third } = line.versions;
    expect(line.latestMinor).toBe(2);
    expect(third.contract.requestSchema.parse(opened)).toEqual(opened);
    expect(third.contract.responseSchema.parse(changed)).toEqual(changed);
    for (const { contract } of [first, second]) {
      expect(contract.requestSchema.parse(opened)).toEqual(save);
      expect(contract.responseSchema.parse(changed)).toEqual({
        updated: false,
      });
    }
  });
});
