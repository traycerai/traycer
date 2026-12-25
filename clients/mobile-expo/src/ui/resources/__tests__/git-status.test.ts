import { describe, expect, it, vi } from "vitest";
import { keepSnapshot, type GitSnapshot } from "../files/git-status";

// The live half of the module draws from the navigation stack.
vi.mock("../files/live", () => ({ closeMessage: () => null }));

type File = GitSnapshot["files"][number];
const file = (path: string, insertions: number): File => ({
  path,
  previousPath: null,
  status: "modified",
  stage: "unstaged",
  isBinary: false,
  insertions,
  deletions: 0,
  sizeBytes: 1,
  stagedOid: null,
  worktreeOid: null,
  gitlink: null,
});
const snapshot = (files: File[]): GitSnapshot => ({
  files,
  branch: "main",
  headSha: "0".repeat(40),
  repoMode: "normal",
  repoState: { kind: "clean" },
  submodules: [],
});

describe("keepSnapshot", () => {
  const held = snapshot([file("a", 1), file("b", 1), file("c", 1)]);

  it("gives an equal answer back as the object already held", () => {
    expect(
      keepSnapshot(held, snapshot([file("a", 1), file("b", 1), file("c", 1)])),
    ).toBe(held);
  });

  it("keeps the files that did not change, wherever they moved to", () => {
    const next = keepSnapshot(
      held,
      snapshot([file("new", 1), file("a", 1), file("b", 2), file("c", 1)]),
    );
    expect(next).not.toBe(held);
    expect(next.files[1]).toBe(held.files[0]);
    expect(next.files[2]).not.toBe(held.files[1]);
    expect(next.files[3]).toBe(held.files[2]);
  });
});
