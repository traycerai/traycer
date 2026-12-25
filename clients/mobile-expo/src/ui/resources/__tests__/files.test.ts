import type { WorkspaceSubscribeFileListClientFrame } from "@traycer/protocol/host/workspace/subscribe";
import type { WorktreeListBindingsForEpicResponseV12 } from "@traycer/protocol/host/worktree-schemas";
import { describe, expect, it } from "vitest";
import { caretAt } from "../files/caret";
import { FileListCoverage } from "../files/file-list-coverage";
import {
  chunkSpans,
  findMatches,
  markSpans,
  type MarkedSpan,
} from "../files/find";
import { pickRoot, taskRoots, type Root } from "../files/roots";
import { fileTree, foldersHolding, treeRows } from "../files/rows";
import { plainTyping } from "../files/typing";

describe("plainTyping", () => {
  it.each([
    ["a typed curly quote", "say ", "say \u201c", 'say "'],
    ["a second dash iOS joined", "i-", "i\u2014", "i--"],
    ["a third dot iOS joined", "a..", "a\u2026", "a..."],
    ["a dash joined before later text", "-b", "\u2014b", "--b"],
    ["dots joined between equal letters", "x..x", "x\u2026x", "x...x"],
    // Which of the equal quotes is new cannot be told; the last one is taken.
    [
      "a quote typed in a run",
      "\u2019\u2019",
      "\u2019\u2019\u2019",
      "\u2019\u2019'",
    ],
  ])("undoes %s", (_name, before, after, expected) => {
    expect(plainTyping(before, after)).toBe(expected);
  });

  it("leaves pasted and deleted text as it was", () => {
    expect(plainTyping("", "\u201chi\u201d")).toBe("\u201chi\u201d");
    expect(plainTyping("a\u2019b", "ab")).toBe("ab");
    expect(plainTyping("\u2019\u2019", "\u2019")).toBe("\u2019");
  });
});

describe("find in a file", () => {
  const spans = [
    { text: "con", color: "red" },
    { text: "st co", color: undefined },
    { text: "nst", color: "blue" },
  ];
  const marks = (rows: readonly MarkedSpan[]) =>
    rows.map(({ text, color, mark }) => [text, color, mark]);

  it("marks matches that cross colours, and only the current one as current", () => {
    const all = findMatches(["const const"], "CONST");
    expect(marks(markSpans(spans, all, all[1]))).toEqual([
      ["con", "red", "match"],
      ["st", undefined, "match"],
      [" ", undefined, null],
      ["co", undefined, "current"],
      ["nst", "blue", "current"],
    ]);
  });

  it("splits at chunk boundaries inside a span and drops text past the limit", () => {
    const marked = markSpans(spans, [], null);
    const chunks = chunkSpans(marked, 4, 10);
    expect(chunks.map((chunk) => chunk.map((span) => span.text))).toEqual([
      ["con", "s"],
      ["t co"],
      ["ns"],
    ]);
    expect(chunks[2][0].color).toBe("blue");
  });

  it("starts no empty chunk when the line ends on a boundary", () => {
    const marked = markSpans(
      [{ text: "abcdefgh", color: undefined }],
      [],
      null,
    );
    expect(chunkSpans(marked, 4, 100)).toHaveLength(2);
  });
});

describe("treeRows", () => {
  const paths = ["b.ts", "src/file10.ts", "src/file2.ts", "src/lib/a.ts"];
  const lines = (rows: ReturnType<typeof treeRows>) =>
    rows.map((row) => [row.path, row.depth]);

  it("puts folders first, orders numbers by value and nests by depth", () => {
    expect(lines(treeRows(fileTree(paths), "all", false))).toEqual([
      ["src/", 0],
      ["src/lib/", 1],
      ["src/lib/a.ts", 2],
      ["src/file2.ts", 1],
      ["src/file10.ts", 1],
      ["b.ts", 0],
    ]);
  });

  it("hides what a closed folder holds, even under an open child", () => {
    expect(
      lines(treeRows(fileTree(paths), new Set(["src/lib/"]), false)),
    ).toEqual([
      ["src/", 0],
      ["b.ts", 0],
    ]);
  });

  it("joins a chain of lone folders into the deepest one's line", () => {
    const rows = treeRows(fileTree(["a/b/c/d.ts"]), new Set(["a/b/c/"]), true);
    expect(rows.map((row) => [row.name, row.path, row.depth])).toEqual([
      ["a/b/c", "a/b/c/", 0],
      ["d.ts", "a/b/c/d.ts", 1],
    ]);
  });

  it("walks one tree twice as it walks two new ones", () => {
    const tree = fileTree(paths);
    for (const expanded of [new Set(["src/"]), new Set(["src/", "src/lib/"])])
      expect(treeRows(tree, expanded, false)).toEqual(
        treeRows(fileTree(paths), expanded, false),
      );
  });

  it("names every folder above a file or folder", () => {
    expect([...foldersHolding(["a/b/c.ts", "a/d/", "e.ts"])]).toEqual([
      "a/",
      "a/b/",
    ]);
  });
});

describe("FileListCoverage", () => {
  function coverage() {
    const sent: (readonly [string, readonly string[]])[] = [];
    const subject = new FileListCoverage(
      (frame: WorkspaceSubscribeFileListClientFrame) => {
        if (frame.kind !== "ping")
          sent.push([frame.kind, frame.directoryPaths]);
      },
    );
    const listing = { entries: [], truncated: false };
    return { subject, sent, listing };
  }

  it("asks ancestors first, then only for changes, dropping closed listings", () => {
    const { subject, sent, listing } = coverage();
    subject.request(["a/b/", "a/"], false);
    expect(sent).toEqual([]);
    subject.reopened(false);
    subject.listed("", listing);
    subject.listed("a/b/", listing);
    subject.request(["a/", "c/"], true);
    expect(sent).toEqual([
      ["watch", ["a/", "a/b/"]],
      ["watch", ["c/"]],
      ["unwatch", ["a/b/"]],
    ]);
    expect([...subject.snapshot().keys()]).toEqual([""]);
  });

  it("asks for everything again only after a reopen that did not continue", () => {
    const { subject, sent } = coverage();
    subject.request(["a/"], false);
    subject.reopened(false);
    subject.reopened(true);
    expect(sent).toHaveLength(1);
    subject.reopened(false);
    expect(sent).toEqual([
      ["watch", ["a/"]],
      ["watch", ["a/"]],
    ]);
  });

  it("forgets a pruned folder and all below it, and asks again if wanted", () => {
    const { subject, sent, listing } = coverage();
    subject.request(["a/", "a/b/", "ab/"], true);
    for (const path of ["a/", "a/b/", "ab/"]) subject.listed(path, listing);
    subject.pruned(["a/"]);
    expect([...subject.snapshot().keys()]).toEqual(["ab/"]);
    subject.request(["a/", "ab/"], true);
    expect(sent.slice(1)).toEqual([["watch", ["a/"]]]);
  });
});

describe("caretAt", () => {
  it.each([
    ["counts a tab as four drawn characters", "\t\tab", 1, 9, 3],
    ["stops at a line's end, before its CRLF", "ab\r\ncd", 1, 99, 2],
    ["counts from the line's start", "ab\r\ncd", 2, 1, 5],
    ["takes a line past the end as the last one", "ab\ncd", 9, 1, 4],
    ["steps over an emoji it would split", "a\u{1F600}b", 1, 2, 3],
  ])("%s", (_name, text, line, column, expected) => {
    expect(caretAt(text, { line, column })).toBe(expected);
  });
});

describe("task folders", () => {
  type Row = WorktreeListBindingsForEpicResponseV12["rows"][number];
  const row = (runningDir: string, over: Partial<Row>): Row => ({
    hostId: "host-1",
    runningDir,
    workspacePath: runningDir,
    worktreePath: null,
    mode: "local",
    isGitRepo: true,
    repoIdentifier: null,
    branch: "main",
    isPrimary: false,
    isImported: false,
    setupState: "not_required",
    disabledReason: null,
    sources: [],
    isGitResolvePending: false,
    ...over,
  });
  const gone = { disabledReason: "missing_worktree_path" } as const;

  it("lists this computer's folders, keeping a missing one only while selected", () => {
    const bindings = {
      rows: [
        row("/work/app", {}),
        row("/work/old", gone),
        row("/work/elsewhere", { hostId: "host-2" }),
      ],
      folderlessCwd: "/work/task",
    };
    expect(taskRoots(bindings, "host-1", null).map((r) => r.path)).toEqual([
      "/work/app",
    ]);
    expect(
      taskRoots(bindings, "host-1", "/work/old").map((r) => [r.name, r.state]),
    ).toEqual([
      ["app", "ready"],
      ["old", "missing"],
    ]);
  });

  it("uses the task's own folder only when no folder is bound at all", () => {
    const roots = taskRoots(
      { rows: [], folderlessCwd: "/work/task" },
      "host-1",
      null,
    );
    expect(roots.map((r) => [r.path, r.isGitRepo])).toEqual([
      ["/work/task", false],
    ]);
  });

  const root = (name: string, over: Partial<Root>): Root => ({
    path: `/work/${name}`,
    name,
    branch: null,
    isGitRepo: true,
    isPrimary: false,
    state: "ready",
    ...over,
  });
  const main = root("main", { isPrimary: true });
  const busy = root("busy", {});
  const lost = root("lost", { state: "missing" });
  const unsure = root("unsure", { state: "checking" });
  const roots = [lost, unsure, main, busy];
  const changes = new Map([
    ["/work/busy", 3],
    ["/work/lost", 9],
    ["/work/unsure", 9],
  ]);

  it("keeps the saved folder over one with more changes", () => {
    expect(pickRoot(roots, main.path, changes)).toBe(main);
  });

  it("replaces a gone or unusable saved folder with the most changed usable one", () => {
    expect(pickRoot(roots, "/work/deleted", changes)).toBe(busy);
    expect(pickRoot(roots, lost.path, changes)).toBe(busy);
  });

  it("falls back to the primary folder, and to none when nothing is usable", () => {
    expect(pickRoot(roots, null, new Map())).toBe(main);
    expect(pickRoot([lost, unsure], lost.path, changes)).toBeNull();
  });
});
