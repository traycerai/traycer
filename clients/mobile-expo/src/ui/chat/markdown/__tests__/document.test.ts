import { beforeEach, describe, expect, it } from "vitest";
import { markdownBlocks, parse } from "../../parse-markdown";
import { documentBlocks, forgetDocuments, markdownDocument } from "../document";
import { line, paragraph, plain, words } from "./build";

describe("top-level blocks", () => {
  beforeEach(forgetDocuments);

  it("keeps finished blocks and their keys while text is appended", () => {
    const before = markdownDocument("# Plan\n\nFirst part.\n\nSecond", true);
    const after = markdownDocument(
      "# Plan\n\nFirst part.\n\nSecond part.\n\nThird",
      true,
    );

    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after.slice(0, before.length).map((block) => block.key)).toEqual(
      before.map((block) => block.key),
    );
    expect(after.at(-1)?.text.trim()).toBe("Third");
  });

  it("returns the same parsed blocks for the same block text", () => {
    const [block] = markdownDocument("Same **words**\n\ntail", false);

    expect(documentBlocks(block)).toBe(documentBlocks(block));
  });

  it("resolves a reference whose definition is in a later block", () => {
    const source =
      "See [Guide].\n\nMore.\n\n[guide]: https://example.com/guide";
    const linked = line([
      plain("See "),
      words("Guide", 0, "https://example.com/guide"),
      plain("."),
    ]);

    expect(parse(source, false)).toEqual([linked, paragraph("More.")]);

    const [first] = markdownBlocks(source, false);
    forgetDocuments();
    expect(parse(first.text, false)).toEqual([linked]);
  });
});
