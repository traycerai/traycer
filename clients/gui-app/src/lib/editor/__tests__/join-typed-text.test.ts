import { describe, expect, it } from "vitest";
import { joinTypedText, keepsWordsOf } from "../join-typed-text";

function join(base: string, local: string, saved: string): string {
  const ours = Array.from(local);
  const theirs = Array.from(saved);
  return joinTypedText(Array.from(base), ours, theirs)
    .map((step) => {
      switch (step.kind) {
        case "keep":
          return theirs[step.saved];
        case "add":
          return ours[step.local];
        case "space":
          return " ";
        case "remove":
          return "";
      }
    })
    .join("");
}

describe("two people type into one paragraph", () => {
  // The host and the server run the same cases against their own merge, in
  // markdown-body-merge.test.ts: base, local, saved, merged.
  it.each([
    [
      "both type at the end of one word",
      "x word y",
      "x wordxy y",
      "x wordab y",
      "x wordabxy y",
    ],
    [
      "both type inside one word",
      "x 0123456789 y",
      "x 012A3456789 y",
      "x 012345a6789 y",
      "x 012A345a6789 y",
    ],
    [
      "both type on in one word and add words after it",
      "x abcd ef ABCD EFGH",
      "x abcd ef ABCD EFGHI JKLMN",
      "x abcd efgh ABCD EFGHi jklm",
      "x abcd efgh ABCD EFGHiI jklm JKLMN",
    ],
    [
      "one finishes a word with a space, the other types on in it",
      "Base line O",
      "Base line OLIVE ",
      "Base line uno Odos",
      "Base line uno OdosLIVE ",
    ],
    [
      "both type into different words",
      "one two three",
      "one dos two three",
      "one two OLIVE three",
      "one dos two OLIVE three",
    ],
    [
      "both type on in a word in the middle and add words after it",
      "one two three",
      "one twoy dos three",
      "one twox uno three",
      "one twoxy uno dos three",
    ],
    [
      "both replace one word",
      "start fox end",
      "start lynx end",
      "start wolf end",
      "start wolf lynx end",
    ],
    [
      "one replaces the word the other types on in",
      "start fox end",
      "start foxes end",
      "start wolf end",
      "start wolf foxes end",
    ],
  ])("%s", (...[, base, local, saved, merged]) => {
    expect(join(base, local, saved)).toBe(merged);
  });

  // Only here: the host takes one letter both typed for its own text coming back.
  it.each([
    [
      "keeps the same letter twice where both typed it",
      "x word y",
      "x words y",
      "x wordsa y",
      "x wordsas y",
    ],
    [
      "takes back a letter of a word the other typed on in",
      "x wordxy y",
      "x wordx y",
      "x wordabxy y",
      "x wordabx y",
    ],
    [
      "adds only the rest where the saved text has the start of what was typed",
      "Draft notes",
      "Draft notesabcdefgh",
      "Draft notesabcd",
      "Draft notesabcdefgh",
    ],
    [
      "adds only the rest where the saved text has the first words of what was typed",
      "Draft notes",
      "Draft notes one two three",
      "Draft notes one tw",
      "Draft notes one two three",
    ],
    [
      "keeps a word once that both put in place of another",
      "start fox end",
      "start wolf end",
      "start wolf end now",
      "start wolf end now",
    ],
    [
      "puts new words at the same place one after the other",
      "one two",
      "one dos two",
      "one uno two",
      "one uno dos two",
    ],
    [
      "puts a space between new words both start after the same space",
      "Base line ",
      "Base line OLIVE",
      "Base line uno dos",
      "Base line uno dos OLIVE",
    ],
    [
      "removes a word the saved text still has",
      "one two three",
      "one three",
      "one two three four",
      "one three four",
    ],
    [
      "keeps a word the other typed on in where the writer removed it",
      "one two three",
      "one three",
      "one twox three",
      "one twox three",
    ],
  ])("%s", (...[, base, local, saved, merged]) => {
    expect(join(base, local, saved)).toBe(merged);
  });

  it("keeps every letter once, one typed character after another", () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      let state = seed * 7919;
      const random = (below: number): number => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * below);
      };
      const start = "Base line of text";
      const place = random(start.length + 1);
      const typed = " uno dos s tres".slice(random(2));
      const other = " olive s one two".slice(random(2));
      const saved = start.slice(0, place) + other + start.slice(place);
      let shown = saved;
      for (let count = 1; count <= typed.length; count++)
        shown = join(
          start.slice(0, place) +
            typed.slice(0, count - 1) +
            start.slice(place),
          start.slice(0, place) + typed.slice(0, count) + start.slice(place),
          shown,
        );
      const letters = (text: string): string =>
        text.replaceAll(" ", "").split("").sort().join("");
      if (letters(shown) !== letters(saved + typed))
        failures.push(`${String(seed)}: ${shown}`);
    }
    expect(failures).toEqual([]);
  });
});

it.each([
  ["Draft notes and more", "Draft notes", true],
  ["oneX two threeX", "one two three", true],
  ["012345a6789", "0123456789", true],
  ["start wolf end", "start fox end", true],
  ["A different sentence", "Draft notes", false],
  ["axxxxxxxxxxxx", "a substantial", false],
  ["s", "substantial", false],
  ["", "Draft notes", false],
  ["anything", "", false],
])("tells whether %j is an edit of %j: %s", (text, base, edit) => {
  expect(keepsWordsOf(text, base)).toBe(edit);
});
