import { describe, expect, it } from "vitest";
import {
  normalizeSearchableText,
  searchableLine,
  searchableLineOffsets,
} from "../searchable-text";

describe("normalizeSearchableText", () => {
  it("keeps one trimmed line for each line that holds words", () => {
    expect(
      normalizeSearchableText("  A[Save  now] \t\r\n\r\n\n\t b  \rc\n  "),
    ).toBe("A[Save now]\nb\nc");
  });
});

describe("searchableLineOffsets", () => {
  it("points each character of the line at where it sits in the text", () => {
    const text = "  one \t two\n three  ";
    const line = searchableLine(text);
    const offsets = searchableLineOffsets(text);

    expect(line).toBe("one two three");
    // A run of spaces reads as one, which sits where the run begins.
    expect(Array.from(line, (_, index) => text[offsets[index]]).join("")).toBe(
      "one two\nthree",
    );
    expect(offsets[line.indexOf("two")]).toBe(text.indexOf("two"));
    expect(offsets[line.indexOf("three")]).toBe(text.indexOf("three"));
  });
});
