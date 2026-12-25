import type {
  GitModuleGroup,
  GitModuleGroupsModel,
} from "@/lib/git/git-repo-tree";
import { describe, expect, it } from "vitest";
import {
  changeRows,
  type ChangeRow,
  type ChangeView,
} from "../diff/change-rows";
import { coverageNote, type Unsearched } from "../diff/coverage";
import { fillGaps, parsePatch, type DiffLine } from "../diff/lines";

const patch = [
  "diff --git a/list.txt b/list.txt",
  "--- a/list.txt",
  "+++ b/list.txt",
  "@@ -3,3 +3,4 @@ section",
  " three",
  "--- old four",
  "+new four",
  "+new five",
  " five",
  "@@ -10 +11 @@",
  "-ten",
  "\\ No newline at end of file",
  "+eleven",
  "\\ No newline at end of file",
  "",
].join("\n");

const lines = (rows: readonly DiffLine[]) =>
  rows.map((row) => [row.kind, row.before, row.after, row.text]);
const note = ["note", null, null, "No newline at end of file"];

describe("patch rows", () => {
  const rows = parsePatch(patch);

  it("numbers both sides across two hunks and counts what each gap hides", () => {
    expect(lines(rows)).toEqual([
      ["hunk", 3, 3, "section"],
      ["context", 3, 3, "three"],
      ["delete", 4, null, "-- old four"],
      ["add", null, 4, "new four"],
      ["add", null, 5, "new five"],
      ["context", 5, 6, "five"],
      ["hunk", 10, 11, ""],
      ["delete", 10, null, "ten"],
      note,
      ["add", null, 11, "eleven"],
      note,
    ]);
    expect(
      rows.flatMap((row) => ("hidden" in row ? [row.hidden] : [])),
    ).toEqual([2, 4]);
  });

  const file = Array.from({ length: 13 }, (_, index) => `line ${index + 1}`);

  it("fills the gaps before, between and after the hunks from the new file", () => {
    const filled = fillGaps(rows, file, new Set([3, 11, 14]));
    const context = (before: number, after: number) => [
      "context",
      before,
      after,
      `line ${after}`,
    ];
    expect(lines(filled.slice(0, 2))).toEqual([context(1, 1), context(2, 2)]);
    expect(lines(filled.slice(7, 11))).toEqual([
      context(6, 7),
      context(7, 8),
      context(8, 9),
      context(9, 10),
    ]);
    expect(lines(filled.slice(-2))).toEqual([context(11, 12), context(12, 13)]);
    expect(filled.some((row) => row.kind === "hunk")).toBe(false);
  });

  it("adds a closed gap for the lines after the last hunk", () => {
    expect(fillGaps(rows, file, new Set()).at(-1)).toEqual({
      kind: "hunk",
      before: 13,
      after: 14,
      hidden: 2,
      text: "",
    });
  });
});

type File = GitModuleGroup["files"][number];
const file = (path: string, stage: File["stage"]): File => ({
  path,
  previousPath: null,
  status: "modified",
  stage,
  isBinary: false,
  insertions: 1,
  deletions: 0,
  sizeBytes: 1,
  stagedOid: null,
  worktreeOid: null,
  gitlink: null,
});
const module = (
  key: string,
  over: Partial<GitModuleGroup>,
): GitModuleGroup => ({
  kind: "root",
  key,
  label: key,
  repoRoot: `/work/${key}`,
  parentPath: null,
  headKind: "branch",
  headLabel: "main",
  files: [],
  repoState: null,
  repoMode: null,
  unavailable: false,
  clean: false,
  defaultExpanded: true,
  parentReference: null,
  searchText: key,
  ...over,
});
const view: ChangeView = {
  query: "",
  tree: true,
  showClean: false,
  toggled: new Map(),
};
const label = (row: ChangeRow) => {
  switch (row.kind) {
    case "file":
      return `file ${row.file.stage} ${row.file.path} ${row.depth}`;
    case "folder":
      return `folder ${row.name} ${row.depth}`;
    case "section":
      return `section ${row.group}`;
    case "module":
      return `module ${row.module.key}`;
    default:
      return row.kind;
  }
};

describe("changeRows", () => {
  const single: GitModuleGroupsModel = {
    modules: [
      module("app", {
        files: [
          file("lib/deep/zebra.ts", "unstaged"),
          file("lib/mango.ts", "unstaged"),
          file("apple.ts", "unstaged"),
        ],
      }),
    ],
    hiddenCleanModuleCount: 0,
  };

  it("draws one repository without a heading, as a tree or a list by name", () => {
    expect(changeRows(single, view).map(label)).toEqual([
      "section changes",
      "folder lib 0",
      "folder deep 1",
      "file unstaged lib/deep/zebra.ts 2",
      "file unstaged lib/mango.ts 1",
      "file unstaged apple.ts 0",
    ]);
    expect(changeRows(single, { ...view, tree: false }).map(label)).toEqual([
      "section changes",
      "file unstaged apple.ts null",
      "file unstaged lib/mango.ts null",
      "file unstaged lib/deep/zebra.ts null",
    ]);
  });

  it("folds only what is inside a closed folder", () => {
    const toggled = new Map([["app:changes/lib/deep/", false]]);
    expect(changeRows(single, { ...view, toggled }).map(label)).toEqual([
      "section changes",
      "folder lib 0",
      "folder deep 1",
      "file unstaged lib/mango.ts 1",
      "file unstaged apple.ts 0",
    ]);
  });

  it("opens folds for a search, and is empty when nothing is found", () => {
    const toggled = new Map([
      ["app:changes", false],
      ["app:changes/lib/", false],
    ]);
    expect(
      changeRows(single, { ...view, toggled, query: "zebra" }).map(label),
    ).toEqual([
      "section changes",
      "folder lib/deep 0",
      "file unstaged lib/deep/zebra.ts 1",
    ]);
    expect(changeRows(single, { ...view, query: "qqqq" })).toEqual([]);
  });

  const nested: GitModuleGroupsModel = {
    modules: [
      module("app", { files: [file("apple.ts", "staged")] }),
      module("vendor", {
        kind: "submodule",
        files: [file("mango.ts", "unstaged")],
      }),
      module("docs", {
        kind: "submodule",
        clean: true,
        defaultExpanded: false,
      }),
    ],
    hiddenCleanModuleCount: 0,
  };

  it("heads each module and shows a clean submodule only on request", () => {
    const rows = [
      "module app",
      "section staged",
      "file staged apple.ts 0",
      "module vendor",
      "section changes",
      "file unstaged mango.ts 0",
    ];
    expect(changeRows(nested, view).map(label)).toEqual(rows);
    expect(changeRows(nested, { ...view, showClean: true }).map(label)).toEqual(
      [...rows, "module docs"],
    );
  });

  it("shows all of a submodule found by its name", () => {
    expect(changeRows(nested, { ...view, query: "Vendor" }).map(label)).toEqual(
      ["module vendor", "section changes", "file unstaged mango.ts 0"],
    );
  });
});

describe("coverageNote", () => {
  it.each<readonly [readonly Unsearched[], string | null]>([
    [[], null],
    [["binary"], "Partial results: 1 binary file was not fully searched."],
    [
      ["large", "collapsed", "collapsed"],
      "Partial results: 2 collapsed files were and 1 large file was not fully searched.",
    ],
    [
      ["failed", "unloaded", "truncated"],
      "Partial results: 1 unloaded file was, 1 truncated file was, and 1 failed file was not fully searched.",
    ],
  ])("says why %j were not searched", (reasons, sentence) => {
    expect(coverageNote(reasons)).toBe(sentence);
  });
});
