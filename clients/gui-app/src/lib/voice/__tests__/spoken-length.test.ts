import { describe, expect, it } from "vitest";
import { spokenLength } from "../spoken-length";

/** In letters of plain English words, to a tenth; `null` where it is not known. */
function lettersSaid(said: string, text: string): number | null {
  const { letters, isKnown } = spokenLength(said, text);
  return isKnown ? Number(letters.toFixed(1)) : null;
}

describe("how long a text is as it is said", () => {
  it.each([
    // 4 + 3 + 4.
    { text: "read the file", letters: 11 },
    // über, señor, straße, café: 4 + 5 + 6 + 4.
    { text: "Über señor straße café", letters: 19 },
    // "call" 4, "dot" 3 at 1.9, "ts" spelled, 2 at 3.
    { text: "call.ts", letters: 15.7 },
    // "dash" 4 at 1.9 for each dash, and "force" 5.
    { text: "--force", letters: 20.2 },
    // onemillion 10, twohundredseventyfivethousand 29, threehundredfifty 17.
    { text: "1,275,350", letters: 56 },
    // two 3, four 4, one 3, and "dot" twice at 1.9.
    { text: "2.4.1", letters: 21.4 },
    // zero zero seven.
    { text: "007", letters: 13 },
    // three 5, and "rd" 2, which is not spelled after a number.
    { text: "3rd", letters: 7 },
    // minus 5, five 4.
    { text: "-5", letters: 9 },
    // forty 5, percent 7.
    { text: "40%", letters: 12 },
    // fivehundred 11, dollars 7.
    { text: "$500", letters: 18 },
    // one 3, dollar 6.
    { text: "$1", letters: 9 },
    // 設 3, 定 3, を 1.5, 変 3, え 1.5, る 1.5.
    { text: "設定を変える", letters: 13.5 },
    // "ship"; a picture has no sound.
    { text: "ship 🚀", letters: 4 },
    // Kanji with no kana near them, other scripts, and signs with no name.
    { text: "設定", letters: null },
    { text: "설정", letters: null },
    { text: "да", letters: null },
    { text: "a → b", letters: null },
    { text: "½", letters: null },
    { text: "¥5", letters: null },
  ])("counts $letters for $text", ({ text, letters }) => {
    expect(lettersSaid(text, text)).toBe(letters);
  });

  // "src" is spelled, 3 at 3, and "lib" is 3.
  it.each([
    // "slash" is the name of a sign here, 5 at 1.9.
    { text: "src/lib", letters: 21.5 },
    { text: "src slash lib", letters: 17 },
  ])(
    'counts $letters for "src slash lib" said of $text',
    ({ text, letters }) => {
      expect(lettersSaid("src slash lib", text)).toBe(letters);
    },
  );
});
