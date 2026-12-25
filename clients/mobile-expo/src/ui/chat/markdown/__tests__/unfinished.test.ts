import { beforeEach, describe, expect, it } from "vitest";
import { markdownBlocks, parse, plainText } from "../../parse-markdown";
import { forgetDocuments } from "../document";
import { BOLD, CODE, ITALIC, STRIKE } from "../types";
import { INCOMPLETE_LINK } from "../unfinished";
import { line, paragraph, plain, words } from "./build";

beforeEach(forgetDocuments);

describe("finished text gains nothing", () => {
  it.each([
    ["Use `src/**` and **bold** words.", "Use src/** and bold words."],
    ["An **unclosed bold", "An **unclosed bold"],
    ["An `unclosed tick", "An `unclosed tick"],
    ["See [half a link", "See [half a link"],
  ])("reads %s as written", (text, read) => {
    expect(markdownBlocks(text, false).map((block) => block.text)).toEqual([
      text,
    ]);
    expect(plainText(text)).toBe(read);
  });
});

describe("text still arriving", () => {
  it.each([
    ["bold", "**", BOLD],
    ["italic", "*", ITALIC],
    ["strike", "~~", STRIKE],
    ["code", "`", CODE],
  ])("draws open %s in its style without the marker", (_, marker, marks) => {
    expect(parse("say " + marker + "this", true)).toEqual([
      line([plain("say "), words("this", marks, null)]),
    ]);
  });

  it("opens nothing for bold stars inside a code span", () => {
    expect(parse("`src/**` then", true)).toEqual([
      line([words("src/**", CODE, null), plain(" then")]),
    ]);
  });

  it("shows the label of an unfinished link and not its address", () => {
    expect(parse("see [Docs](https://exam", true)).toEqual([
      line([plain("see "), words("Docs", 0, INCOMPLETE_LINK)]),
    ]);
  });

  it.each(["about ~30 files", "read a[0"])("keeps %s as text", (text) => {
    expect(parse(text, true)).toEqual([paragraph(text)]);
  });

  it.each(["\n\n--", "\n--", "\n\n#", "\n\n1.", " \\"])(
    "hides %j at the very end",
    (end) => {
      expect(parse("done" + end, true)).toEqual([paragraph("done")]);
    },
  );
});
