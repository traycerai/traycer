import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";

const line = hostRpcRegistry["worktree.setRepoScripts"][1];
const script = { default: "", macos: null, windows: null, linux: null };
const scripts = { setup: script, teardown: script };
const save = {
  epicId: "",
  workspacePath: "/work/repo",
  setup: script,
  teardown: script,
};

describe("worktree.setRepoScripts@1.1", () => {
  it.each([scripts, null])(
    "carries requireWorktreeRoot and openedWith %o, and 1.0 drops them",
    (openedWith) => {
      const checked = { ...save, requireWorktreeRoot: true, openedWith };
      expect(line.latestMinor).toBe(1);
      expect(line.versions[1].contract.requestSchema.parse(checked)).toEqual(
        checked,
      );
      expect(
        line.versions[0].contract.requestSchema.parse(checked),
      ).toStrictEqual(save);
    },
  );

  it("carries why a save was refused, and 1.0 drops it", () => {
    const refused = { updated: false, reason: "changed" };
    expect(line.versions[1].contract.responseSchema.parse(refused)).toEqual(
      refused,
    );
    expect(
      line.versions[0].contract.responseSchema.parse(refused),
    ).toStrictEqual({ updated: false });
  });
});

describe("worktree.getRepoScripts@1.0", () => {
  const read = hostRpcRegistry["worktree.getRepoScripts"];

  it("is a method that a host may lack", () => {
    expect(read.degrade).toEqual({ kind: "unsupported" });
  });

  it.each([null, scripts])("answers %o", (answer) => {
    expect(
      read[1].versions[0].contract.responseSchema.parse({ scripts: answer }),
    ).toEqual({ scripts: answer });
  });
});
