import "../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mulberry32 } from "@/lib/soundtrack/__tests__/fakes";
import { parseDiffFromFile } from "@pierre/diffs";
import { Editor } from "@pierre/diffs/edit";
import {
  focusDiffEditor,
  isDiffEditActivationGesture,
  registerDiffEditor,
  resolveLineCaretCharacter,
  resolveTokenCaretCharacter,
} from "@/components/diff/diff-click-to-edit";
import {
  useDiffClickToEdit,
  type DiffEditActivationRequest,
  type DiffEditActivationResult,
} from "@/components/diff/use-diff-click-to-edit";

const preloadState = vi.hoisted(() => ({
  preload: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/components/diff/diff-edit-provider-loader", () => ({
  preloadDiffEditProvider: () => preloadState.preload(),
}));

const displayed = parseDiffFromFile(null, {
  name: "example.ts",
  contents: "before\nclicked row\n3\n4\n5\n6\ntest",
});

type Activate = (
  request: DiffEditActivationRequest,
) => Promise<DiffEditActivationResult>;

// Each declaration has 16 characters. A retained name shares the first
// 14, while the inserted F and G declarations share only the initializer.
// Enumerate every ordered subset of pairs, including gaps.
function bestPairings(before: string[], after: string[]): number[][] {
  let bestScore = -1;
  let bestDistance = Infinity;
  let best: number[][] = [];
  const visit = (
    j: number,
    rows: number[],
    score: number,
    distance: number,
  ) => {
    const i = rows.length;
    if (i === before.length) {
      if (
        score > bestScore ||
        (score === bestScore && distance < bestDistance)
      ) {
        bestScore = score;
        bestDistance = distance;
        best = [];
      }
      if (score === bestScore && distance === bestDistance) best.push(rows);
      return;
    }
    visit(j, [...rows, -1], score, distance);
    for (let k = j; k < after.length; k++) {
      const inserted = after[k] === "F" || after[k] === "G";
      if (!inserted && before[i] !== after[k]) continue;
      const weight = inserted ? 1 : 2 + 14 / 16;
      visit(k + 1, [...rows, k], score + weight, distance + Math.abs(i - k));
    }
  };
  visit(0, [], 0, 0);
  return best.map((rows) =>
    rows.map((row, i) => {
      if (row !== -1) return row;
      if (before.length === after.length) return i;
      const nearest = rows.reduce(
        (prev, n, k) =>
          n >= 0 && Math.abs(i - k) <= Math.abs(i - prev) ? k : prev,
        Infinity,
      );
      return Math.max(
        0,
        Math.min(after.length - 1, rows[nearest] + i - nearest),
      );
    }),
  );
}

describe("click-to-edit adapter", () => {
  beforeEach(() => {
    preloadState.preload.mockReset();
    preloadState.preload.mockImplementation(() => Promise.resolve());
  });

  it("only registers interactive line handlers when editing is available", () => {
    const { result } = renderHook(() =>
      useDiffClickToEdit({
        surfaceId: "read-only-surface",
        enabled: false,
        active: false,
        onActivate: vi.fn(),
        onActivationError: vi.fn(),
        onChange: vi.fn(),
        onBlur: vi.fn(),
        onSaveShortcut: vi.fn(),
      }),
    );

    expect(result.current.fileOptions.onLineClick).toBeUndefined();
    expect(result.current.fileOptions.onTokenClick).toBeUndefined();
    expect(result.current.diffOptions(displayed).onLineClick).toBeUndefined();
    expect(result.current.diffOptions(displayed).onTokenClick).toBeUndefined();
  });

  it("maps a token click to the nearest UTF-16 caret and deduplicates its line callback", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());
    const token = document.createElement("span");
    vi.spyOn(token, "getBoundingClientRect").mockReturnValue(rect(10, 50));
    const event = new PointerEvent("click", {
      button: 0,
      clientX: 30,
    });

    act(() => {
      result.current.diffOptions(displayed).onTokenClick?.(
        {
          type: "token",
          side: "additions",
          lineNumber: 7,
          lineCharStart: 4,
          lineCharEnd: 8,
          tokenText: "test",
          tokenElement: token,
        },
        event,
      );
      result.current.diffOptions(displayed).onLineClick?.({
        type: "diff-line",
        annotationSide: "additions",
        lineType: "change-addition",
        lineNumber: 7,
        lineElement: document.createElement("div"),
        numberElement: document.createElement("div"),
        numberColumn: false,
        event,
      });
    });

    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate.mock.calls[0]?.[0].caret).toEqual({
      lineNumber: 7,
      character: 6,
      rows: { index: 6, lines: displayed.additionLines },
    });
  });

  it("maps the same X on different rows of a wrapped token to separate carets", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());
    const tokenElement = document.createElement("span");
    tokenElement.textContent = "abcdef";
    const rows = [new DOMRect(0, 0, 30, 10), new DOMRect(0, 10, 30, 10)];
    vi.spyOn(tokenElement, "getClientRects").mockReturnValue(
      Object.assign(rows, { item: (index: number) => rows[index] ?? null }),
    );
    const bounds = new DOMRect(0, 0, 30, 20);
    vi.spyOn(tokenElement, "getBoundingClientRect").mockReturnValue(bounds);
    const measure = vi
      .spyOn(Range.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Range) {
        if (this.endOffset - this.startOffset > 1) return bounds;
        return new DOMRect(
          (this.startOffset % 3) * 10,
          this.startOffset < 3 ? 0 : 10,
          10,
          10,
        );
      });
    const token = {
      type: "token" as const,
      lineNumber: 7,
      lineCharStart: 4,
      lineCharEnd: 10,
      tokenText: tokenElement.textContent,
      tokenElement,
    };
    try {
      act(() => {
        result.current.fileOptions.onTokenClick?.(
          token,
          new PointerEvent("click", { clientX: 10, clientY: 5 }),
        );
        result.current
          .diffOptions(displayed)
          .onTokenClick?.(
            { ...token, side: "additions" },
            new PointerEvent("click", { clientX: 10, clientY: 15 }),
          );
      });
      expect(
        activate.mock.calls.map(([request]) => request.caret.character),
      ).toEqual([5, 8]);
    } finally {
      measure.mockRestore();
    }
  });

  it("skips token measurements for modified clicks in files and diffs", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());
    const tokenElement = document.createElement("span");
    tokenElement.textContent = "abc";
    const measure = vi.spyOn(tokenElement, "getClientRects");
    const token = {
      type: "token" as const,
      lineNumber: 1,
      lineCharStart: 0,
      lineCharEnd: 3,
      tokenText: tokenElement.textContent,
      tokenElement,
    };
    act(() => {
      result.current.fileOptions.onTokenClick?.(
        token,
        new PointerEvent("click", { metaKey: true }),
      );
      result.current
        .diffOptions(displayed)
        .onTokenClick?.(
          { ...token, side: "additions" },
          new PointerEvent("click", { ctrlKey: true }),
        );
    });
    expect(measure).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it("keeps old-side, gutter, modified, and non-primary clicks read-only", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());
    const base = {
      type: "diff-line" as const,
      lineType: "change-deletion" as const,
      lineNumber: 2,
      lineElement: document.createElement("div"),
      numberElement: document.createElement("div"),
    };

    act(() => {
      result.current.diffOptions(displayed).onLineClick?.({
        ...base,
        annotationSide: "deletions",
        numberColumn: false,
        event: new PointerEvent("click", { button: 0 }),
      });
      result.current.diffOptions(displayed).onLineClick?.({
        ...base,
        annotationSide: "additions",
        numberColumn: true,
        event: new PointerEvent("click", { button: 0 }),
      });
      result.current.diffOptions(displayed).onLineClick?.({
        ...base,
        annotationSide: "additions",
        numberColumn: false,
        event: new PointerEvent("click", { button: 0, metaKey: true }),
      });
      result.current.diffOptions(displayed).onLineClick?.({
        ...base,
        annotationSide: "additions",
        numberColumn: false,
        event: new PointerEvent("click", { button: 1 }),
      });
    });

    expect(activate).not.toHaveBeenCalled();
  });

  it("suppresses an error from an activation superseded by a newer click", async () => {
    let rejectFirst: ((error: Error) => void) | null = null;
    const activate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(() => new Promise(() => undefined));
    const onActivationError = vi.fn();
    const { result } = renderAdapter(activate, onActivationError);

    act(() => {
      result.current.fileOptions.onLineClick?.(fileLine(1));
      result.current.fileOptions.onLineClick?.(fileLine(2));
      rejectFirst?.(new Error("stale"));
    });
    await act(async () => Promise.resolve());

    expect(onActivationError).not.toHaveBeenCalled();
  });

  it("focuses the existing owner when a duplicate surface cannot take ownership", async () => {
    const editor = new Editor("file", {});
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    const unregister = registerDiffEditor("owner-surface", editor);
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "focus-owner", ownerSurfaceId: "owner-surface" }),
    );
    const { result } = renderAdapter(activate, vi.fn());

    act(() => {
      result.current.fileOptions.onLineClick?.(fileLine(9));
    });
    await act(async () => Promise.resolve());

    expect(focus).toHaveBeenCalledWith({
      lineNumber: 9,
      character: 0,
      preventScroll: true,
    });
    unregister();
  });

  it.each([
    {
      name: "insertion immediately before a duplicated line",
      before: ["a", "target", "c"],
      after: ["a", "insert", "target", "c", "target"],
      expected: 3,
    },
    {
      name: "insertion after the first line",
      before: ["target", "b", "c"],
      after: ["target", "insert", "b", "c", "target"],
      expected: 1,
    },
    {
      name: "reordered preceding context",
      before: ["a", "b", "target", "c"],
      after: ["b", "a", "target", "c", "target"],
      expected: 3,
    },
    {
      name: "repeated preceding context",
      before: ["a", "b", "target", "c"],
      after: ["a", "b", "b", "target", "c", "target"],
      expected: 4,
    },
    {
      name: "edited line after an insertion",
      before: ["a", "b", "target", "c"],
      after: ["new", "a", "b", "edited", "c"],
      expected: 4,
    },
    {
      name: "duplicate after a deletion",
      before: ["drop", "b", "target", "c"],
      after: ["b", "target", "c", "target"],
      expected: 2,
    },
    {
      name: "deleted line",
      before: ["a", "b", "target", "c"],
      after: ["new", "a", "b", "c"],
      expected: 4,
    },
    {
      name: "middle of a replaced block",
      before: ["a", "b", "target", "c"],
      after: ["x", "y", "a", "p", "q", "c"],
      expected: 5,
    },
    {
      name: "reordered anchors",
      before: ["a", "b", "target", "c"],
      after: ["c", "x", "y", "a", "b"],
      expected: 1,
    },
    {
      name: "only repeated neighbors survive",
      before: ["a", "b", "target", "c"],
      after: ["b", "b", "new", "other"],
      expected: 2,
    },
    {
      name: "rewrite without a shared line",
      before: ["a", "b", "target", "c"],
      after: ["w", "x", "y", "z"],
      expected: 3,
    },
  ])("maps the caret for $name", async ({ before, after, expected }) => {
    const { result } = renderHook(() =>
      useDiffClickToEdit({
        surfaceId: "rewritten",
        enabled: true,
        active: true,
        onActivate: () => Promise.resolve({ kind: "activated" }),
        onActivationError: vi.fn(),
        onChange: vi.fn(),
        onBlur: vi.fn(),
        onSaveShortcut: vi.fn(),
      }),
    );
    const editor = new Editor("file-diff", {});
    vi.spyOn(editor, "getText").mockReturnValue(after.join("\r\n"));
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    const file = parseDiffFromFile(null, {
      name: "example.ts",
      contents: before.join("\n"),
    });
    const row = document.createElement("div");
    row.textContent = "target";
    act(() => {
      result.current.diffOptions(file).onLineClick?.({
        ...fileLine(before.indexOf("target") + 1),
        type: "diff-line",
        annotationSide: "additions",
        lineType: "change-addition",
        lineElement: row,
      });
      result.current.editorOptions.onAttach?.(editor);
    });
    await act(async () => Promise.resolve());
    expect(focus).toHaveBeenCalledWith(
      expect.objectContaining({ lineNumber: expected }),
    );
  });

  it("follows surviving rows through ordered edits with repeated text", () => {
    const random = mulberry32(9561);
    const editor = new Editor("file-diff", {});
    const getText = vi.spyOn(editor, "getText");
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    for (let trial = 0; trial < 500; trial++) {
      const index = Math.floor(random() * 12);
      const before = Array.from({ length: 12 }, (_, i) =>
        random() < 0.4 ? "repeat" : String(i),
      );
      // Retain the original indices as the reference alignment. Inserted
      // copies have the same text but no original index.
      const after: { text: string; source: number | null }[] = [];
      for (const [i, text] of before.entries()) {
        if (trial % 2 === 0 || i > index) {
          if (random() < 0.4)
            after.push({
              text: random() < 0.5 ? before[index] : "insert",
              source: null,
            });
          if (i !== index && random() < 0.3) continue;
        }
        after.push({ text, source: i });
      }
      after.push({ text: before[index], source: null });
      const expected = after.findIndex((row) => row.source === index);
      getText.mockReturnValue(after.map((row) => row.text).join("\n"));
      focusDiffEditor(editor, {
        lineNumber: index + 1,
        character: 0,
        rows: { lines: before, index },
      });
      const actual = focus.mock.lastCall?.[0]?.lineNumber;
      if (typeof actual !== "number") throw new Error("Missing caret");
      expect(after[actual - 1].text).toBe(after[expected].text);
      if (trial % 2 === 1) expect(actual).toBe(expected + 1);
    }
  });

  it("follows edits on either side of an inserted sibling or a removed row", () => {
    // Each row gives the displayed line, its replacement, and a competing insertion.
    const edits = [
      ["const count = 100;", "let count = 100;", "const limit = 200;"],
      ["const count = 100;", "let count = 100;", "const limit = 100;"],
      ["let count = 100;", "const count = 100;", "let limit = 200;"],
      ["var count = 100;", "let count = 100;", "var limit = 100;"],
      ["const i = 0;", "let i = 0;", "const j = 0;"],
      [
        "const count: number = 0;",
        "let count: number = items.length;",
        "const limit: number = 0;",
      ],
      [
        "export const count = 0;",
        "export let count = 0;",
        "export const limit = 0;",
      ],
      [
        "const { count } = src;",
        "let { count } = src;",
        "const { limit } = src;",
      ],
      ["const count = 0;", "let count = 1;", "// const count = 0;"],
      ["obj.count = 0;", "obj.count = items.length;", "obj.limit = 0;"],
      ["count: 100,", "count: users.length,", "limit: 100,"],
      ["function load() {", "async function load() {", "function save() {}"],
      ["const count = 0;", "const count: number = 0;", "const limit = 0;"],
      ["const count = 100;", "const total = 100;", "const limit = 200;"],
      ['"count": 100,', '"count": 200,', '"limit": 100,'],
      ["margin-left: 10px;", "margin-left: 1rem;", "margin-right: 10px;"],
      ["- Update the count", "- Update the count daily", "- Update the limit"],
      ["count = 0", "count = len(items)", "limit = 0"],
      ["def load():", "async def load():", "def save():"],
      ["color: red;", "color: blue;", "/* color: red; */"],
      [
        "// Update the count",
        "// Update the count daily",
        "// Update the limit",
      ],
      ["count = 0", "count: int = 1", "# count = 0"],
    ];
    const editor = new Editor("file-diff", {});
    const getText = vi.spyOn(editor, "getText");
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    const check = (before: string[], after: string[], targets: number[]) => {
      getText.mockReturnValue(["start", ...after, "end"].join("\n"));
      const lines = ["start", ...before, "end"];
      for (const [index, target] of targets.entries()) {
        if (target < 0) continue;
        focusDiffEditor(editor, {
          lineNumber: index + 2,
          character: 1,
          rows: { lines, index: index + 1 },
        });
        expect(
          focus.mock.lastCall?.[0]?.lineNumber,
          JSON.stringify({ before, after, index }),
        ).toBe(target + 2);
      }
    };
    for (const [shown, edited, sibling] of edits) {
      check([shown], [shown], [0]);
      for (const position of [0, 1]) {
        const after = position === 0 ? [edited, sibling] : [sibling, edited];
        check([shown], after, [position]);
        check(["obsolete", shown], after, [-1, position]);
      }
    }
    check(
      ["const count = 100;"],
      ["const total = 100;", "const limit = 100;"],
      [0],
    );
    check(["a", "target", "b"], ["b", "replacement", "a"], [2, 1, 0]);
    check(
      ["const min = 0;", "const max = 10;"],
      ["let min = 0;", "const max = 20;"],
      [0, 1],
    );
    check(
      ["const count = 1;", "const offset = 0;"],
      ["const count = users.length;", "const offset = 1;"],
      [0, 1],
    );
    check(
      ["const count = 1;"],
      ["const count = users.length;", "const limit = 1;"],
      [0],
    );
    check(["count = 1"], ["if ready:", "    count = 2"], [1]);
    check(['"items": [1, 2]'], ['"items": [', "  1, 2", "]"], [0]);
    check(
      ["color: red;", "width: 1em;"],
      ["width: 1em;", "color: red;"],
      [1, 0],
    );

    // Click both original lines around each insertion, including when
    // a deletion above them compensates for the added line.
    for (const [a, b, editA, editB, sibling, rename, wrapped, split] of [
      [
        "const count = 100;",
        "const cost = 1;",
        "let count = items.length;",
        "let cost = 2;",
        "const limit = 200;",
        "const total = 100;",
        "if (ready) {\n  let count = 5;\n}",
        "const count =\n  items.length;",
      ],
      [
        '"count": 100,',
        '"cost": 1,',
        '"count": 300,',
        '"cost": 2,',
        '"limit": 200,',
        '"total": 100,',
        '"data": {\n  "count": 5\n},',
        '"count":\n  5,',
      ],
      [
        "width: 100px;",
        "height: 1px;",
        "width: 1em;",
        "height: 2px;",
        "padding: 200px;",
        "margin: 100px;",
        ".card {\n  width: auto;\n}",
        "width:\n  5%;",
      ],
      [
        "- Count: 100",
        "- Cost: 1",
        "- Count: 300",
        "- Cost: 2",
        "- Limit: 200",
        "- Total: 100",
        "## Metrics\n- Count: 5\n",
        "- Count:\n  5",
      ],
      [
        "count = 100",
        "cost = 1",
        "count: int = len(items)",
        "cost = 2",
        "limit = 200",
        "total = 100",
        "if ready:\n    count = 5",
        "count = (\n    5\n)",
      ],
    ]) {
      const before = [a, b];
      check(before, before, [0, 1]);
      check(before, [b, a], [1, 0]);
      check(before, [editA, editB], [0, 1]);
      for (const [text, target] of [
        [wrapped, 1],
        [split, 0],
      ] as const) {
        const lines = text.split("\n");
        check(before, [...lines, editB], [target, lines.length]);
      }
      for (const pair of [
        [editA, editB],
        [rename, editB],
        [a, editB],
        [editA, b],
      ]) {
        for (const index of [0, 1, 2]) {
          const next = [...pair];
          next.splice(index, 0, sibling);
          const targets = [index === 0 ? 1 : 0, index < 2 ? 2 : 1];
          check(before, next, targets);
          check(["obsolete", ...before], next, [-1, ...targets]);
        }
      }
    }
  });

  it("follows a final bare CR line even without surrounding rows", () => {
    const editor = new Editor("file-diff", {});
    vi.spyOn(editor, "getText").mockReturnValue("insert\nfoo\r");
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    focusDiffEditor(editor, {
      lineNumber: 1,
      character: 1,
      rows: { lines: ["foo\r"], index: 0 },
    });
    expect(focus.mock.lastCall?.[0]?.lineNumber).toBe(2);
  });

  it("agrees with exhaustive ordered pairings of short edited blocks", () => {
    const random = mulberry32(956104);
    const editor = new Editor("file-diff", {});
    const getText = vi.spyOn(editor, "getText");
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    for (let trial = 0; trial < 200; trial++) {
      const count = () => 2 + Math.floor(random() * 4);
      const before = Array.from({ length: count() }, (_, i) => "ABCDE"[i]);
      const after = before.filter(() => random() > 0.25);
      after.splice(Math.floor(random() * (after.length + 1)), 0, "F");
      if (random() < 0.5) after.splice(0, 0, "G");
      const lines = [
        "{",
        ...before.map((name) => "const item" + name + " = 0;"),
        "}",
      ];
      getText.mockReturnValue(
        [
          "{",
          ...after.map(
            (name) =>
              "const item" + name + (before.includes(name) ? " = 1;" : " = 0;"),
          ),
          "}",
        ].join("\n"),
      );
      const optimal = bestPairings(before, after);
      for (let index = 0; index < before.length; index++) {
        focusDiffEditor(editor, {
          lineNumber: index + 2,
          character: 9,
          rows: { lines, index: index + 1 },
        });
        expect(optimal.map((pairs) => pairs[index] + 2)).toContain(
          focus.mock.lastCall?.[0]?.lineNumber,
        );
      }
    }
  });

  it("keeps the edited declaration through comment changes and reindentation", () => {
    const random = mulberry32(657315);
    const editor = new Editor("file-diff", {});
    const getText = vi.spyOn(editor, "getText");
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    for (let trial = 0; trial < 500; trial++) {
      const removed = Array.from(
        { length: Math.floor(random() * 4) },
        (_, i) => "  // old note " + String(i),
      );
      const indent = random() < 0.5 ? "    " : "\t";
      const declaration = "const count = 1;";
      const before = ["function f() {", ...removed, "  " + declaration, "}"];
      const edited = indent + "const count = " + String(2 + trial) + ";";
      const block = [edited];
      if (random() < 0.7)
        block.splice(Math.floor(random() * 2), 0, indent + "// " + declaration);
      if (random() < 0.5) block.unshift(indent + "// updated");
      const after = ["function f() {", ...block, "}"];
      if (random() < 0.5) after.unshift("// new header");
      getText.mockReturnValue(after.join("\n"));
      const index = removed.length + 1;
      focusDiffEditor(editor, {
        lineNumber: index + 1,
        character: 9,
        rows: { lines: before, index },
      });
      expect(focus.mock.lastCall?.[0]?.lineNumber).toBe(
        after.indexOf(edited) + 1,
      );
    }
  });

  it.each([
    {
      name: "lone CR",
      clicked: "target",
      text: "a\rtarget\rc",
      lineNumber: 2,
      expected: 2,
    },
    {
      name: "mixed line breaks",
      clicked: "target",
      text: "header\ra\ntarget\nc",
      lineNumber: 2,
      expected: 3,
    },
    {
      name: "CRLF",
      clicked: "target",
      text: "header\r\na\r\ntarget\r\nc",
      lineNumber: 2,
      expected: 3,
    },
    {
      name: "a blank line",
      clicked: "",
      text: "a\ninsert\n\nc",
      lineNumber: 2,
      expected: 3,
    },
    {
      name: "an edited declaration after a comment",
      clicked: "const editedValue = 'new value';",
      text: "a\n// added here\nconst editedValue = 12;\nc",
      lineNumber: 2,
      expected: 3,
    },
    {
      name: "a commented copy before the declaration",
      clicked: "const count = 1;",
      text: "a\n// const count = 1;\nconst count = 2;\nc",
      lineNumber: 2,
      expected: 3,
    },
    {
      name: "a commented copy after a longer replacement",
      clicked: "const count = 1;",
      text: "a\nconst count = currentSession.getVisibleItems().length;\n// const count = 1;\nc",
      lineNumber: 2,
      expected: 2,
    },
    {
      name: "two declarations with the same shared ends but different lengths",
      clicked: "const count = 1;",
      text: "a\nconst count = total;\nconst count = 2;\nc",
      lineNumber: 2,
      expected: 3,
    },
    {
      name: "weak similarity",
      clicked: "const name = 5;",
      text: "a\nreplacement\nconst unrelated = 0;\nc",
      lineNumber: 2,
      expected: 2,
    },
    {
      name: "equal matches",
      clicked: "const name = 5;",
      text: "a\nconst name = 1;\nconst name = 2;\nc",
      lineNumber: 2,
      expected: 2,
    },
    {
      name: "a copy preceding a partial hunk",
      clicked: "target",
      text: "target\nx\nb\ntarget\nc",
      lineNumber: 4,
      expected: 4,
    },
  ])(
    "maps the clicked line with $name",
    ({ clicked, text, lineNumber, expected }) => {
      const editor = new Editor("file-diff", {});
      vi.spyOn(editor, "getText").mockReturnValue(text);
      const focus = vi
        .spyOn(editor, "focus")
        .mockImplementation(() => undefined);
      focusDiffEditor(editor, {
        lineNumber,
        character: 0,
        rows: { lines: ["a\n", clicked + "\n", "c"], index: 1 },
      });
      expect(focus).toHaveBeenCalledWith(
        expect.objectContaining({ lineNumber: expected }),
      );
    },
  );

  it("follows a uniquely moved diff line when the file changes before attach", async () => {
    const { result } = renderHook(() =>
      useDiffClickToEdit({
        surfaceId: "shifted",
        enabled: true,
        active: true,
        onActivate: () => Promise.resolve({ kind: "activated" }),
        onActivationError: vi.fn(),
        onChange: vi.fn(),
        onBlur: vi.fn(),
        onSaveShortcut: vi.fn(),
      }),
    );
    const editor = new Editor("file-diff", {});
    vi.spyOn(editor, "getText").mockReturnValue(
      "inserted\r\nbefore\r\nclicked row\r\n",
    );
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);
    const row = document.createElement("div");
    row.dataset.line = "2";
    const token = document.createElement("span");
    token.textContent = "row";
    row.append("clicked ", token);
    act(() => {
      result.current.diffOptions(displayed).onTokenClick?.(
        {
          type: "token",
          side: "additions",
          lineNumber: 2,
          lineCharStart: 8,
          lineCharEnd: 11,
          tokenText: "row",
          tokenElement: token,
        },
        new PointerEvent("click", { button: 0 }),
      );
      result.current.editorOptions.onAttach?.(editor);
    });
    await act(async () => Promise.resolve());
    expect(focus).toHaveBeenCalledWith({
      lineNumber: 3,
      character: 8,
      preventScroll: true,
    });
  });

  it("focuses the latest serial click without scrolling once attach completes", async () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderHook(() =>
      useDiffClickToEdit({
        surfaceId: "serial-attach-surface",
        enabled: true,
        active: true,
        onActivate: activate,
        onActivationError: vi.fn(),
        onChange: vi.fn(),
        onBlur: vi.fn(),
        onSaveShortcut: vi.fn(),
      }),
    );
    const editor = new Editor("file", {});
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);

    act(() => {
      result.current.fileOptions.onLineClick?.(fileLine(3));
      result.current.fileOptions.onLineClick?.(fileLine(9));
      result.current.editorOptions.onAttach?.(editor);
    });
    await act(async () => Promise.resolve());

    expect(activate).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith({
      lineNumber: 9,
      character: 0,
      preventScroll: true,
    });
  });

  it("does not let a late attach focus an inactive kept-alive surface", async () => {
    const { result, rerender } = renderHook(
      (active: boolean) =>
        useDiffClickToEdit({
          surfaceId: "late-attach-surface",
          enabled: true,
          active,
          onActivate: () => Promise.resolve({ kind: "activated" }),
          onActivationError: vi.fn(),
          onChange: vi.fn(),
          onBlur: vi.fn(),
          onSaveShortcut: vi.fn(),
        }),
      { initialProps: true },
    );
    const editor = new Editor("file", {});
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);

    act(() => {
      result.current.fileOptions.onLineClick?.(fileLine(4));
      result.current.editorOptions.onAttach?.(editor);
      rerender(false);
    });
    await act(async () => Promise.resolve());

    expect(focus).not.toHaveBeenCalled();
  });

  it("focuses automatic recovery at the first visible line without scrolling", async () => {
    const { result } = renderHook(() =>
      useDiffClickToEdit({
        surfaceId: "recovery-attach-surface",
        enabled: true,
        active: true,
        onActivate: () => Promise.resolve({ kind: "activated" }),
        onActivationError: vi.fn(),
        onChange: vi.fn(),
        onBlur: vi.fn(),
        onSaveShortcut: vi.fn(),
      }),
    );
    const editor = new Editor("file", {});
    const focus = vi.spyOn(editor, "focus").mockImplementation(() => undefined);

    act(() => {
      result.current.editorOptions.onAttach?.(editor);
    });
    await act(async () => Promise.resolve());

    expect(focus).toHaveBeenCalledWith({
      lineNumber: "first-visible",
      preventScroll: true,
    });
  });

  it("flushes Cmd-S but leaves native Cmd-F untouched", () => {
    const flush = vi.fn();
    render(<KeyboardHarness onFlush={flush} />);
    const editor = screen.getByTestId("editor");

    expect(fireEvent.keyDown(editor, { key: "s", metaKey: true })).toBe(false);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(fireEvent.keyDown(editor, { key: "f", metaKey: true })).toBe(true);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("accepts touch taps and rejects an active selection gesture", () => {
    const target = document.createElement("div");
    target.textContent = "selected";
    document.body.append(target);
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const selectionEvent = new PointerEvent("click", { button: 0 });
    Object.defineProperty(selectionEvent, "composedPath", {
      value: () => [target, document.body, document, window],
    });

    expect(isDiffEditActivationGesture(selectionEvent)).toBe(false);
    selection?.removeAllRanges();
    expect(
      isDiffEditActivationGesture(
        new PointerEvent("click", { button: 0, pointerType: "touch" }),
      ),
    ).toBe(true);
    target.remove();
  });

  it("resolves clamped token caret positions", () => {
    const token = document.createElement("span");
    vi.spyOn(token, "getBoundingClientRect").mockReturnValue(rect(20, 40));
    expect(
      resolveTokenCaretCharacter({
        lineCharStart: 3,
        lineCharEnd: 7,
        tokenElement: token,
        clientX: 100,
        clientY: 0,
      }),
    ).toBe(7);
    expect(
      isDiffEditActivationGesture(
        new MouseEvent("click", { button: 0, shiftKey: true }),
      ),
    ).toBe(false);
  });

  it("resolves pre-edit line-only clicks from measured text ranges, not character 0", () => {
    const line = document.createElement("div");
    line.append("hello");
    document.body.append(line);

    const rangeRect = vi
      .spyOn(Range.prototype, "getBoundingClientRect")
      .mockImplementation(function mockedRect(this: Range): DOMRect {
        // Each glyph is 10px wide starting at x=0. The optimized caret walk
        // measures the WHOLE node (startOffset 0, endOffset text.length)
        // before falling back to per-character ranges, so the mock must
        // size itself off both offsets, not just startOffset.
        return rect(
          this.startOffset * 10,
          (this.endOffset - this.startOffset) * 10,
        );
      });

    try {
      // Click near the midpoint of the 4th character ("l" at index 3).
      expect(
        resolveLineCaretCharacter({
          lineElement: line,
          clientX: 35,
        }),
      ).toBe(3);
      // Past the final glyph → end of line.
      expect(
        resolveLineCaretCharacter({
          lineElement: line,
          clientX: 1000,
        }),
      ).toBe(5);
    } finally {
      rangeRect.mockRestore();
      line.remove();
    }
  });

  it("skips whole text nodes left of the click instead of measuring every character", () => {
    // Regression for the click-to-edit hot path doing one Range +
    // getBoundingClientRect per UTF-16 code unit: a long, highlighted line
    // (many small token text nodes) must skip nodes entirely left of the
    // click in ~O(1) instead of walking every character of every node.
    const GLYPH_WIDTH = 10;
    const BEFORE_LENGTH = 3000;
    const line = document.createElement("div");
    const before = document.createElement("span");
    before.textContent = "x".repeat(BEFORE_LENGTH);
    const after = document.createElement("span");
    after.textContent = "abc";
    line.append(before, after);
    document.body.append(line);

    const beforeTextNode = before.firstChild;
    const beforeWidth = BEFORE_LENGTH * GLYPH_WIDTH;
    let callCount = 0;
    const rangeRect = vi
      .spyOn(Range.prototype, "getBoundingClientRect")
      .mockImplementation(function mockedRect(this: Range): DOMRect {
        callCount += 1;
        const base = this.startContainer === beforeTextNode ? 0 : beforeWidth;
        return rect(
          base + this.startOffset * GLYPH_WIDTH,
          (this.endOffset - this.startOffset) * GLYPH_WIDTH,
        );
      });

    try {
      // Click on the "b" in "abc", well past `before`'s span.
      const clientX = beforeWidth + 15;
      expect(resolveLineCaretCharacter({ lineElement: line, clientX })).toBe(
        BEFORE_LENGTH + 1,
      );
      // A per-character walk of `before` alone would need BEFORE_LENGTH
      // calls; skipping it whole plus a handful of calls for `after` stays
      // far below that.
      expect(callCount).toBeLessThan(20);
    } finally {
      rangeRect.mockRestore();
      line.remove();
    }
  });

  it("maps a line-only click through measured caret resolution", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());
    const line = document.createElement("div");
    line.append("abcd");
    document.body.append(line);
    const rangeRect = vi
      .spyOn(Range.prototype, "getBoundingClientRect")
      .mockImplementation(function mockedRect(this: Range): DOMRect {
        return rect(
          this.startOffset * 10,
          (this.endOffset - this.startOffset) * 10,
        );
      });

    try {
      act(() => {
        result.current.fileOptions.onLineClick?.({
          type: "line",
          lineNumber: 4,
          lineElement: line,
          numberElement: document.createElement("div"),
          numberColumn: false,
          event: new PointerEvent("click", { button: 0, clientX: 25 }),
        });
      });
    } finally {
      rangeRect.mockRestore();
      line.remove();
    }

    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate.mock.calls[0]?.[0].caret).toEqual({
      lineNumber: 4,
      character: 2,
    });
  });

  it("exposes editorReady as the preload promise so surfaces can wait before attach", async () => {
    let resolvePreload: (() => void) | null = null;
    const preloadPromise = new Promise<void>((resolve) => {
      resolvePreload = resolve;
    });
    preloadState.preload.mockReturnValue(preloadPromise);

    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());

    act(() => {
      result.current.fileOptions.onLineClick?.(fileLine(1));
    });

    expect(activate).toHaveBeenCalledTimes(1);
    const request = activate.mock.calls[0]?.[0];
    expect(request).toBeDefined();

    let editorReadySettled = false;
    void request.editorReady.then(() => {
      editorReadySettled = true;
    });
    await Promise.resolve();
    expect(editorReadySettled).toBe(false);
    expect(preloadState.preload).toHaveBeenCalled();

    await act(async () => {
      resolvePreload?.();
      await preloadPromise;
    });
    await request.editorReady;
    expect(editorReadySettled).toBe(true);
  });

  it("does not leave opportunistic preload rejections unhandled", () => {
    // Regression: `preloadIfEnabled` (hover) and `onPointerDownCapture`
    // (pointerdown) both fire-and-forget `preloadDiffEditProvider()`, which
    // rethrows a failed dynamic import. Without a `.catch`, a failed
    // opportunistic preload leaks an unhandled rejection - unlike the
    // activation path, which awaits the same promise through `editorReady`
    // and reports failures via `onActivationError`. Spying on `.catch` of
    // the returned promise proves a handler is actually attached, rather
    // than relying on the timing of process-level rejection tracking.
    const rejection = Promise.reject(new Error("preload chunk failed"));
    const catchSpy = vi.spyOn(rejection, "catch");
    preloadState.preload.mockReturnValue(rejection);

    const { result } = renderAdapter(vi.fn(), vi.fn());
    act(() => {
      result.current.fileOptions.onLineEnter?.(fileLine(1));
    });
    expect(catchSpy).toHaveBeenCalledTimes(1);

    render(<PointerHarness />);
    fireEvent.pointerDown(screen.getByTestId("pointer-target"), {
      button: 0,
    });
    expect(catchSpy).toHaveBeenCalledTimes(2);

    // The shared test-suite rejection tracker (test-browser-apis.ts) only
    // *logs* a leaked rejection rather than failing the run, but attach a
    // real handler anyway so this deliberately-rejected fixture promise
    // never reaches it.
    return rejection.catch(() => undefined);
  });

  it("activateEmptyOrigin routes through the same onActivate as a line click, at the origin caret", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderAdapter(activate, vi.fn());

    act(() => {
      result.current.activateEmptyOrigin();
    });

    expect(activate).toHaveBeenCalledTimes(1);
    expect(activate.mock.calls[0]?.[0].caret).toEqual({
      lineNumber: 1,
      character: 0,
    });
  });

  it("activateEmptyOrigin does nothing while the adapter is disabled", () => {
    const activate = vi.fn<Activate>(() =>
      Promise.resolve({ kind: "activated" }),
    );
    const { result } = renderHook(() =>
      useDiffClickToEdit({
        surfaceId: "surface-disabled",
        enabled: false,
        active: false,
        onActivate: activate,
        onActivationError: vi.fn(),
        onChange: vi.fn(),
        onBlur: vi.fn(),
        onSaveShortcut: vi.fn(),
      }),
    );

    act(() => {
      result.current.activateEmptyOrigin();
    });

    expect(activate).not.toHaveBeenCalled();
  });

  it("reports attached only once editorOptions.onAttach fires, and resets it the moment active goes false", () => {
    const { result, rerender } = renderHook(
      (active: boolean) =>
        useDiffClickToEdit({
          surfaceId: "surface-attach",
          enabled: true,
          active,
          onActivate: () => Promise.resolve({ kind: "activated" }),
          onActivationError: vi.fn(),
          onChange: vi.fn(),
          onBlur: vi.fn(),
          onSaveShortcut: vi.fn(),
        }),
      { initialProps: true },
    );

    expect(result.current.attached).toBe(false);

    const editor = new Editor("file", {});
    act(() => {
      result.current.editorOptions.onAttach?.(editor);
    });
    expect(result.current.attached).toBe(true);

    // Deactivating (e.g. another surface claims ownership) must clear
    // `attached` immediately - a fresh activation cycle can start again
    // before any real editor has attached for it.
    rerender(false);
    expect(result.current.attached).toBe(false);
  });
});

function PointerHarness() {
  const adapter = useDiffClickToEdit({
    surfaceId: "pointer-surface",
    enabled: true,
    active: false,
    onActivate: () => Promise.resolve({ kind: "activated" }),
    onActivationError: vi.fn(),
    onChange: vi.fn(),
    onBlur: vi.fn(),
    onSaveShortcut: vi.fn(),
  });
  return (
    <div
      data-testid="pointer-target"
      onPointerDownCapture={adapter.onPointerDownCapture}
    />
  );
}

function KeyboardHarness(props: { readonly onFlush: () => void }) {
  const adapter = useDiffClickToEdit({
    surfaceId: "keyboard-surface",
    enabled: true,
    active: true,
    onActivate: () => Promise.resolve({ kind: "activated" }),
    onActivationError: vi.fn(),
    onChange: vi.fn(),
    onBlur: vi.fn(),
    onSaveShortcut: props.onFlush,
  });
  return (
    <div
      data-diffs-editor-boundary=""
      onKeyDownCapture={adapter.onKeyDownCapture}
    >
      <div contentEditable suppressContentEditableWarning data-testid="editor">
        draft
      </div>
    </div>
  );
}

function renderAdapter(
  onActivate: Activate,
  onActivationError: (error: unknown) => void,
) {
  return renderHook(() =>
    useDiffClickToEdit({
      surfaceId: "surface-a",
      enabled: true,
      active: false,
      onActivate,
      onActivationError,
      onChange: vi.fn(),
      onBlur: vi.fn(),
      onSaveShortcut: vi.fn(),
    }),
  );
}

function fileLine(lineNumber: number) {
  return {
    type: "line" as const,
    lineNumber,
    lineElement: document.createElement("div"),
    numberElement: document.createElement("div"),
    numberColumn: false,
    event: new PointerEvent("click", { button: 0 }),
  };
}

function rect(left: number, width: number): DOMRect {
  return {
    x: left,
    y: 0,
    left,
    right: left + width,
    top: 0,
    bottom: 10,
    width,
    height: 10,
    toJSON: () => ({}),
  };
}
