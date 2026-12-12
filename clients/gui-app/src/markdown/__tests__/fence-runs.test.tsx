import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  getOrCreateHighlighter,
  type CuratedHighlighter,
  resolveActiveShikiTheme,
} from "@/markdown/shiki-highlighter";
import { drawShikiTree } from "@/markdown/test-support/draw-shiki-tree";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";
import { createCodeBlockHighlighter } from "@/markdown/traycer-streaming-highlighter";

/** The highlighter cuts a fence into runs of this many lines. */
const RUN_LINES = 100;

let core: CuratedHighlighter;

beforeAll(async () => {
  core = await getOrCreateHighlighter();
  await waitForHighlighterReady();
});

/** `count` filler lines, so whatever follows starts at line `count + 1`. */
function filler(count: number): string {
  return Array.from({ length: count }, (_, i) => `x${i} = ${i}`).join("\n");
}

/** Text that opens a construct on line 100 and closes it on line 101. */
function acrossTheCut(open: string, close: string): string {
  return `${filler(RUN_LINES - 1)}\n${open}\n${close}\nafter = 1\n`;
}

const FENCES: readonly { name: string; lang: string; code: string }[] = [
  {
    name: "block comment",
    lang: "typescript",
    code: acrossTheCut("/* opens", "closes */ const a = 1;"),
  },
  {
    name: "template string",
    lang: "typescript",
    code: acrossTheCut("const t = `opens ${", "1} closes`;"),
  },
  {
    name: "triple-quoted string",
    lang: "python",
    code: acrossTheCut('s = """opens', 'closes"""'),
  },
  {
    name: "heredoc",
    lang: "bash",
    code: acrossTheCut("cat <<EOF", "inside $HOME\nEOF"),
  },
  {
    name: "#! as a run's first line",
    lang: "typescript",
    code: `${filler(RUN_LINES)}\n#!/usr/bin/env node\nconst hi = "hi";\n`,
  },
  {
    name: "no trailing newline",
    lang: "typescript",
    code: `${filler(RUN_LINES + 5)}\nconst last = 1;`,
  },
  { name: "ends on a cut", lang: "typescript", code: `${filler(RUN_LINES)}\n` },
  {
    name: "three runs",
    lang: "python",
    code: `${filler(2 * RUN_LINES + 50)}\n`,
  },
];

afterEach(() => {
  vi.restoreAllMocks();
});

function wholeFence(code: string, lang: string): string {
  expect(core.ensureLanguage(lang), `oracle grammar ${lang}`).toBe(true);
  const tree = core.codeToHast(code, {
    lang,
    theme: resolveActiveShikiTheme(),
  });
  return renderToStaticMarkup(<>{drawShikiTree(tree).node}</>);
}

function inRuns(code: string, lang: string): ReactNode {
  const output = createCodeBlockHighlighter().highlight(code, lang);
  expect(output).not.toBe(null);
  return output?.node ?? null;
}

function isNodeList(node: ReactNode): node is readonly ReactNode[] {
  return Array.isArray(node);
}

/** The children of the fence's `code`, as drawn. */
function codeChildren(node: ReactNode): readonly ReactNode[] {
  if (!isNodeList(node)) return [];
  const [pre] = node;
  if (!isValidElement<{ children: ReactNode }>(pre)) return [];
  const code = pre.props.children;
  if (!isValidElement<{ children: ReactNode }>(code)) return [];
  const children = code.props.children;
  return isNodeList(children) ? children : [children];
}

describe("a fence highlighted in runs", () => {
  it.each(FENCES)(
    "draws what the whole fence draws: $name",
    ({ lang, code }) => {
      // Shiki can tokenize a grammar's first call differently from later ones;
      // this compares the cut, so both sides see a warm grammar.
      wholeFence(code, lang);

      expect(renderToStaticMarkup(<>{inRuns(code, lang)}</>)).toBe(
        wholeFence(code, lang),
      );
    },
  );

  it("re-highlights from the run an edit lands in, and draws the edited fence whole", () => {
    const code = `${filler(2 * RUN_LINES + 20)}\n`;
    const edited = code.replace("x150 = 150", "/* x150 */ const x150 = `150`");
    wholeFence(edited, "typescript");
    const highlighter = createCodeBlockHighlighter();

    const first = highlighter.highlight(code, "typescript");
    const second = highlighter.highlight(edited, "typescript");

    expect(renderToStaticMarkup(<>{second?.node}</>)).toBe(
      wholeFence(edited, "typescript"),
    );
    const before = codeChildren(first?.node);
    const after = codeChildren(second?.node);
    // The first run's 100 lines and the 99 newlines between them.
    const firstRun = 2 * RUN_LINES - 1;
    for (let i = 0; i < firstRun; i += 1) expect(after[i]).toBe(before[i]);
    // Line 150, in the second run, which starts after the newline between runs.
    const edit = firstRun + 1 + 2 * 50;
    expect(after[edit]).not.toBe(before[edit]);
  });

  it("keeps the elements of the runs before a streaming tail", () => {
    const highlighter = createCodeBlockHighlighter();
    const streamed = `${filler(2 * RUN_LINES + 10)}\nconst tail = `;

    const before = codeChildren(
      highlighter.highlight(streamed, "typescript")?.node,
    );
    const after = codeChildren(
      highlighter.highlight(`${streamed}"grown";\nnext()`, "typescript")?.node,
    );

    const settled = 2 * (2 * RUN_LINES);
    for (let i = 0; i < settled; i += 1) expect(after[i]).toBe(before[i]);
    expect(after.length).toBeGreaterThan(before.length);
  });

  it("highlights a run again when a line of it may have been cut short", () => {
    const opened = `/* opens\ncloses */ const a = 1;\n${filler(RUN_LINES)}\n`;
    const grown = `${opened}const tail = 1;\n`;
    wholeFence(grown, "typescript");
    const highlighter = createCodeBlockHighlighter();

    // Shiki stops a line once 500 ms have passed on `Date.now()`: the clock
    // jumps once the run's timer and Shiki's start of line 1 have read it, so
    // line 1 is cut before the comment opens.
    const realNow = Date.now.bind(Date);
    let reads = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => {
      reads += 1;
      return reads < 3 ? realNow() : realNow() + 600;
    });
    const cut = renderToStaticMarkup(
      <>{highlighter.highlight(opened, "typescript")?.node}</>,
    );
    clock.mockRestore();

    expect(cut).not.toBe(wholeFence(opened, "typescript"));
    expect(
      renderToStaticMarkup(
        <>{highlighter.highlight(grown, "typescript")?.node}</>,
      ),
    ).toBe(wholeFence(grown, "typescript"));
  });
});
