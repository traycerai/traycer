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

describe("worktree.setRepoScripts@1.1", () => {
  it("carries requireWorktreeRoot, and 1.0 drops it", () => {
    const guarded = { ...save, requireWorktreeRoot: true };
    expect(line.latestMinor).toBe(1);
    expect(line.versions[1].contract.requestSchema.parse(guarded)).toEqual(
      guarded,
    );
    expect(line.versions[0].contract.requestSchema.parse(guarded)).toEqual(
      save,
    );
  });
});
