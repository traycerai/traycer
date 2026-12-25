import { describe, expect, it } from "vitest";
import {
  continueList,
  toggleLines,
  toggleSign,
  type Typed,
} from "../document/format";

/** Text with its selection between `[` and `]`. */
function typed(marked: string): Typed {
  const start = marked.indexOf("[");
  const end = marked.indexOf("]") - 1;
  return { text: marked.replace("[", "").replace("]", ""), start, end };
}

function shown({ text, start, end }: Typed): string {
  return `${text.slice(0, start)}[${text.slice(start, end)}]${text.slice(end)}`;
}

describe("toggleSign", () => {
  it.each([
    ["a [word] b", "**", "a **[word]** b"],
    ["a **[word]** b", "**", "a [word] b"],
    ["**[word]**", "*", "***[word]***"],
    ["***[word]***", "*", "**[word]**"],
    ["a[ word ]b", "**", "a **[word]** b"],
  ])("turns %s with %s into %s", (before, sign, after) => {
    expect(shown(toggleSign(typed(before), sign))).toBe(after);
  });
});

describe("toggleLines", () => {
  it("signs every selected line and no other", () => {
    const next = toggleLines(typed("o[ne\ntw]o\nthree"), "numbers");
    expect(next.text).toBe("1. one\n2. two\nthree");
    expect(shown(next)).toBe("1. o[ne\n2. tw]o\nthree");
  });

  it("takes the sign away only when every line has it", () => {
    expect(toggleLines(typed("[- one\ntwo]"), "bullets").text).toBe(
      "- one\n- two",
    );
    expect(toggleLines(typed("[- one\n- two]"), "bullets").text).toBe(
      "one\ntwo",
    );
  });

  it("takes a heading one level down each time, then back to text", () => {
    let value = typed("Title[]");
    const seen = [1, 2, 3, 4].map(() => {
      value = toggleLines(value, "heading");
      return value.text;
    });
    expect(seen).toEqual(["# Title", "## Title", "### Title", "Title"]);
  });
});

describe("continueList", () => {
  it.each([
    ["starts the next item", "- one", "- one\n", "- one\n- "],
    ["counts on", "9. one", "9. one\n", "9. one\n10. "],
    [
      "starts an unticked task",
      "- [x] one",
      "- [x] one\n",
      "- [x] one\n- [ ] ",
    ],
    ["ends the list at an empty item", "- one\n- ", "- one\n- \n", "- one\n\n"],
    [
      "moves an empty nested item out",
      "- one\n  - ",
      "- one\n  - \n",
      "- one\n- ",
    ],
    ["works mid list", "- one\n- two", "- one\n\n- two", "- one\n- \n- two"],
  ])("%s", (_, before, after, expected) => {
    expect(continueList(before, after)).toBe(expected);
  });

  it("leaves any other change alone", () => {
    expect(continueList("- one", "- one!")).toBeNull();
    expect(continueList("- one", "- one\n- two")).toBeNull();
  });
});
