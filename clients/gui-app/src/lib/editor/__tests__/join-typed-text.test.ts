import { describe, expect, it } from "vitest";
import { joinTypedText, keepsWordsOf, textChanges } from "../join-typed-text";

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

describe("two people type and delete in one paragraph", () => {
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
      "one has just begun a word that is a word of the line already",
      "Base line O uno d",
      "Base line O uno dos tre",
      "Base line OLIV uno dE O",
      "Base line OLIV uno dEos O tre",
    ],
    [
      "the same, saved in the other order",
      "Base line O uno d",
      "Base line OLIV uno dE O",
      "Base line O uno dos tre",
      "Base line OLIV uno dosE tre O",
    ],
    [
      "one has split a word whose first letters are a word of the line",
      "we we w",
      "we w e w",
      "we w se w go",
      "we w s e w go",
    ],
    [
      "both changed two places: both versions stay",
      "we do go go",
      "we do g o go t",
      "we do g i o g Io",
      "we do g o g i o g Io t",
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

  // Also in markdown-body-merge.test.ts: base, one, other, merged. Whoever
  // saves first, the text is the same.
  describe.each([
    [
      "both delete a letter of one word",
      "the harbour wall",
      "the hrbour wall",
      "the harbur wall",
      "the hrbur wall",
    ],
    [
      "one deletes a letter, the other types in the same word",
      "the harbour wall",
      "the hrbour wall",
      "the harboYur wall",
      "the hrboYur wall",
    ],
    [
      "one deletes the last letter, the other types after it",
      "x word y",
      "x wor y",
      "x words y",
      "x wors y",
    ],
    [
      "one deletes the last letter, the other types before it",
      "x word y",
      "x wor y",
      "x worXd y",
      "x worX y",
    ],
    [
      "both delete from the end of one word",
      "x word y",
      "x wo y",
      "x wor y",
      "x wo y",
    ],
    [
      "both delete the same letter, one of them another one too",
      "the harbour wall",
      "the hrbour wall",
      "the hrbur wall",
      "the hrbur wall",
    ],
    [
      "both delete letters that partly are the same",
      "the harbour wall",
      "the hbour wall",
      "the haour wall",
      "the hour wall",
    ],
    [
      "both delete, one across a word boundary",
      "one two three",
      "onwo three",
      "one t three",
      "on three",
    ],
    [
      "both delete across the same word boundary",
      "one two three",
      "onwo three",
      "ontwo three",
      "onwo three",
    ],
    [
      "one joins two words, the other types in the second",
      "one two three",
      "onetwo three",
      "one twoX three",
      "onetwoX three",
    ],
    [
      "one types inside the letters the other deletes",
      "the harbour wall",
      "the hr wall",
      "the harXbour wall",
      "the hXr wall",
    ],
    [
      "one replaces the letter the other deletes",
      "the harbour wall",
      "the hrbour wall",
      "the hirbour wall",
      "the hirbour wall",
    ],
    [
      "one replaces the word the other deletes a letter of",
      "start fox end",
      "start wolf end",
      "start ox end",
      "start wolf end",
    ],
    [
      "one removes the word the other deletes a letter of",
      "one two three",
      "one three",
      "one to three",
      "one three",
    ],
    [
      "one removes the word the other types on in",
      "one two three",
      "one three",
      "one twox three",
      "one twox three",
    ],
  ])("%s", (...[, base, one, other, merged]) => {
    it.each([
      ["one saves first", other, one],
      ["the other saves first", one, other],
    ])("%s", (...[, local, saved]) => {
      expect(join(base, local, saved)).toBe(merged);
    });
  });

  // One replaced "two" with "tomato". Its last letter may be the old one or a
  // new one, so the other's deletion of an "o" must not remove it.
  it.each([
    ["one tomato three", "one t three", "one t tomato three"],
    ["one t three", "one tomato three", "one tomato t three"],
    ["one tomato three", "one tw three", "one tw tomato three"],
    ["one tw three", "one tomato three", "one tomato tw three"],
  ])(
    "keeps every letter of a new word: local %j, saved %j",
    (local, saved, merged) => {
      expect(join("one two three", local, saved)).toBe(merged);
    },
  );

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
      "keeps letters both typed at one place, even where they begin alike",
      "Draft notes",
      "Draft notesabcdefgh",
      "Draft notesabcd",
      "Draft notesabcdabcdefgh",
    ],
    [
      "keeps words both typed at one place, even where they begin alike",
      "Draft notes",
      "Draft notes one two three",
      "Draft notes one tw",
      "Draft notes one tw one two three",
    ],
    [
      "keeps the word of each where both put the same one in place of another",
      "start fox end",
      "start wolf end",
      "start wolf end now",
      "start wolf wolf end now",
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

it("reads each unrelated middle once after cutting common edges", () => {
  let reads = 0;
  const counted = (letter: string) =>
    new Proxy(
      ["prefix", ...Array.from({ length: 8192 }, () => letter), "end"],
      {
        get(target, key, receiver) {
          if (typeof key === "string" && /^\d+$/u.test(key)) reads++;
          const value: unknown = Reflect.get(target, key, receiver);
          return value;
        },
      },
    );
  expect(textChanges(counted("a"), counted("b"))).toEqual([
    { baseFrom: 1, baseTo: 8193, from: 1, to: 8193 },
  ]);
  expect(reads).toBeLessThan(2 * 8192 + 16);
});
