import { describe, expect, it } from "vitest";
import { indentedJson, openingOf, previewOf, tailOf } from "../output";

describe("previewOf", () => {
  it("stops at the line limit", () => {
    expect(
      previewOf("one\ntwo\nthree\nfour", { lines: 2, characters: 100 }),
    ).toEqual({ text: "one\ntwo", cut: true });
  });

  it("stops at the character limit inside one very long line", () => {
    expect(previewOf("x".repeat(10_000), { lines: 3, characters: 10 })).toEqual(
      { text: "x".repeat(10), cut: true },
    );
  });

  it("does not count blank text left out as a cut", () => {
    expect(
      previewOf("one\ntwo\n\n  \n", { lines: 2, characters: 100 }),
    ).toEqual({ text: "one\ntwo", cut: false });
  });
});

describe("openingOf", () => {
  it("never cuts inside a fence, even one holding a shorter fence", () => {
    const fence =
      "````md\n```\nfirst\n\nsecond\n```\n\nstill in the outer fence\n````";

    expect(openingOf(`${fence}\n\nAfter the fence.`, 10)).toEqual({
      text: fence,
      cut: true,
    });
  });

  it("cuts between two blocks", () => {
    const first = "a".repeat(30);
    const markdown = [first, "b".repeat(30), "c".repeat(30)].join("\n\n");

    expect(openingOf(markdown, 40)).toEqual({ text: first, cut: true });
  });

  it("keeps a text of 1.5 times the limit whole", () => {
    const markdown = `${"a".repeat(14)}\n\n${"b".repeat(14)}`;

    expect(openingOf(markdown, 20)).toEqual({ text: markdown, cut: false });
  });

  it("returns one unbroken block whole", () => {
    const markdown = "word ".repeat(30);

    expect(openingOf(markdown, 20)).toEqual({ text: markdown, cut: false });
  });
});

describe("indentedJson", () => {
  it.each([
    ['{"count":1}', '{\n  "count": 1\n}'],
    ["[1,2]", "[\n  1,\n  2\n]"],
  ])("indents %s", (text, indented) => {
    expect(indentedJson(text)).toBe(indented);
  });

  it.each(["42", '{"count":', "plain text"])("leaves %s as it is", (text) => {
    expect(indentedJson(text)).toBe(text);
  });
});

describe("tailOf", () => {
  it("starts at a paragraph when one is near enough", () => {
    const newest = "b".repeat(20);

    expect(tailOf(`${"a".repeat(40)}\n\n${newest}`, 30)).toBe(newest);
  });

  it("starts at a whole word when no paragraph is near enough", () => {
    expect(tailOf("one two three four five six seven", 22)).toBe(
      "four five six seven",
    );
  });

  it("starts at the limit when the next paragraph would leave too little", () => {
    expect(tailOf(`${"a".repeat(60)}\n\nbb`, 20)).toBe(
      `${"a".repeat(16)}\n\nbb`,
    );
  });
});
