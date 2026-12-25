import { beforeEach, describe, expect, it } from "vitest";
import { parse } from "../../parse-markdown";
import { forgetDocuments } from "../document";
import { BOLD, CODE, type Block } from "../types";
import { line, paragraph, words } from "./build";

interface Step {
  readonly prefix: string;
  readonly blocks: readonly Block[];
}

/** Feeds `text` as a reply arrives, one character longer each time. */
function stream(text: string): readonly Step[] {
  return Array.from({ length: text.length }, (_, index) => {
    const prefix = text.slice(0, index + 1);
    return { prefix, blocks: parse(prefix, true) };
  });
}

function visibleText(blocks: readonly Block[]): string {
  return blocks
    .flatMap((block) =>
      block.kind === "paragraph" ? block.inlines.map((part) => part.text) : [],
    )
    .join("");
}

describe("a reply that is still arriving", () => {
  beforeEach(forgetDocuments);

  it("draws an unclosed fence as one open code block until it closes", () => {
    const sample = "Run this:\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```";
    const steps = stream(sample);
    const fenced = steps.filter(
      (step) => step.prefix.includes("```") && step.prefix !== sample,
    );

    for (const step of fenced) {
      expect(step.blocks, step.prefix).toHaveLength(2);
      expect(step.blocks[0], step.prefix).toEqual(paragraph("Run this:"));
      expect(step.blocks[1], step.prefix).toMatchObject({
        kind: "code",
        open: true,
      });
    }
    expect(steps.at(-1)?.blocks).toEqual([
      paragraph("Run this:"),
      {
        kind: "code",
        language: "ts",
        text: "const a = 1;\n\nconst b = 2;",
        open: false,
      },
    ]);
    expect(steps.at(-1)?.blocks).toEqual(parse(sample, false));
  });

  it("draws a table as a table from its first pipe", () => {
    const sample =
      "| Name | Count |\n|:-----|------:|\n| pear | 2 |\n| fig | 10 |";
    const steps = stream(sample);

    for (const step of steps)
      expect(
        step.blocks.map((block) => block.kind),
        step.prefix,
      ).toEqual(["table"]);
    expect(steps.at(-1)?.blocks).toEqual(parse(sample, false));
  });

  it.each(["-", "1.", "#"])(
    "does not draw a trailing %s that has no words yet",
    (marker) => {
      expect(parse("Before\n\n" + marker, true)).toEqual([paragraph("Before")]);
    },
  );

  it("does not start a list item for a lone dash under an item", () => {
    const blocks = parse("- kept\n-", true);

    expect(blocks).toEqual([
      {
        kind: "list",
        start: null,
        loose: false,
        rtl: false,
        items: [{ checked: null, blocks: [paragraph("kept")] }],
      },
    ]);
  });

  it("hides the marker of unclosed bold, italic, strike, code and links", () => {
    const sample =
      "a **bold** *it* ~~old~~ `code` [text](https://example.com/page) d **end**";
    const steps = stream(sample);
    // Brackets with no "(" after them yet are plain text.
    const marked = steps.filter((step) => !step.prefix.endsWith("]"));

    for (const step of marked)
      expect(visibleText(step.blocks), step.prefix).not.toMatch(/[*~`[\]()]/);
    expect(steps.at(-1)?.blocks).toEqual(parse(sample, false));
  });

  it("shows no raw bold marker around code inside unclosed bold", () => {
    expect(parse("**a `b", true)).toEqual([
      line([words("a ", BOLD, null), words("b", BOLD | CODE, null)]),
    ]);
  });

  it.each(["`", "``"])("does not show a closing fence of %s", (partial) => {
    expect(parse("```ts\nrun()\n" + partial, true)).toEqual([
      { kind: "code", language: "ts", text: "run()", open: true },
    ]);
  });

  it("draws underscores inside a word as typed", () => {
    for (const step of stream("set a__b now"))
      expect(step.blocks, step.prefix).toEqual([
        paragraph(step.prefix.trimEnd()),
      ]);
  });

  it("never changes the kind of a block already on screen", () => {
    const sample =
      "# Title\n\nSome **bold** words\n\n- one\n- [x] two\n\n1. first\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> said\n\n---\n\nDone.";
    let shown: readonly Block["kind"][] = [];

    // Two dashes are words until the third makes them a rule.
    const steps = stream(sample).filter(
      (step) => !step.prefix.endsWith("\n\n--"),
    );

    for (const step of steps) {
      const kinds = step.blocks.map((block) => block.kind);
      expect(kinds.slice(0, shown.length), step.prefix).toEqual(
        shown.slice(0, kinds.length),
      );
      shown = kinds;
    }
    expect(shown).toEqual([
      "heading",
      "paragraph",
      "list",
      "list",
      "code",
      "table",
      "quote",
      "rule",
      "paragraph",
    ]);
  });

  it("ends a mixed reply exactly as the finished text reads", () => {
    const sample =
      "# Title\n\nIntro ~~old~~ *new*.\n\n- one\n- two\n\n1. first\n2. second\n\n> said\n\n---\n\nSee [ref].\n\n[ref]: https://example.com/ref";

    expect(stream(sample).at(-1)?.blocks).toEqual(parse(sample, false));
  });
});
