import { applyPatch, formatPatch, structuredPatch } from "diff";
import { describe, expect, it } from "vitest";
import { filePatch } from "@/lib/diff/file-patch";

function compare(before: string, after: string, context: number): void {
  const expected = structuredPatch("a/f", "b/f", before, after, "", "", {
    context,
  });
  const patch = filePatch({
    oldFileName: "a/f",
    newFileName: "b/f",
    before,
    after,
    context,
    ignoreWhitespace: false,
  });
  expect(patch).toEqual(expected);
  expect(
    applyPatch(before, formatPatch(patch), { autoConvertLineEndings: false }),
  ).toBe(after);
}

describe("filePatch", () => {
  // Force the search past the small-edit limit even for short tails.
  const oldBlock = "old\n".repeat(65);
  const newBlock = "new\n".repeat(65);

  it("anchors a repeated suffix to the first match and merges touching context", () => {
    for (const gap of [6, 7]) {
      const common = "keep\n".repeat(gap);
      const before = "top\n" + oldBlock + common + "remove\nb\n";
      const after = "top\n" + newBlock + common + "b\na\nb\n";
      compare(before, after, 3);
      compare(before, after, Number.POSITIVE_INFINITY);
    }
  });

  it("preserves line endings, whitespace and missing newline markers", () => {
    compare("a\r\n".repeat(80), "a\n".repeat(80), 3);
    compare(" \n".repeat(80), "\t\n".repeat(80), 3);
    compare(oldBlock + "same\r\nend", newBlock + "same\r\nend\n", 3);
    compare(oldBlock + "end", newBlock + "end", 3);
    compare("", newBlock, 3);
    compare(oldBlock, "", 3);
  });

  it("matches the original hunks on seeded edits with moves and duplicates", () => {
    let seed = 471276;
    const pick = (n: number): number => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return (seed >>> 8) % n;
    };
    const tokens = ["a", "b", "a", " b", "  ", "\t", "😀", ""];
    const lines = (): string[] =>
      Array.from(
        { length: pick(32) },
        () => tokens[pick(tokens.length)] + (pick(4) ? "\n" : "\r\n"),
      );
    for (let i = 0; i < 80; i++) {
      const oldLines = lines();
      const newLines =
        i % 2 === 0 ? lines() : oldLines.slice(3).concat(oldLines.slice(0, 3));
      compare(
        oldBlock + oldLines.join("").slice(0, pick(2) ? -1 : undefined),
        newBlock + newLines.join("").slice(0, pick(2) ? -1 : undefined),
        3,
      );
    }
  });
});
