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
    // the 3, API spelled 9, key 3.
    { text: "the API key", letters: 15 },
    // API 9 and its "s" 1, and 3, ID 6 and its "s" 1.
    { text: "APIs and IDs", letters: 20 },
    // Capitals that only stress: 2 + 3 + 4 + 2 + 3.
    { text: "Do NOT turn it OFF", letters: 14 },
    { text: "NO", letters: 2 },
    { text: "ID", letters: 6 },
    // Five capitals are initials, spelled; six are a word.
    { text: "AUDIO", letters: 15 },
    { text: "SCHEMA", letters: 6 },
    // Nor is it five and the "s" of several.
    { text: "STATUS", letters: 6 },
    // API 9, and two kana at 1.5.
    { text: "APIキー", letters: 12 },
    { text: "ＡＰＩ", letters: 9 },
    // the 3, choices 7, are 3, one 3, yes 3, two 3, no 2, which 5, one 3,
    // and 4 for each number of an option.
    { text: "The choices are: 1. Yes; 2. No. Which one?", letters: 40 },
    // the 3, choices 7, are 3, yes 3, no 2, which 5, one 3.
    { text: "The choices are: Yes; No. Which one?", letters: 26 },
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
    { said: "src slash lib", text: "src/lib", letters: 21.5 },
    { said: "src slash lib", text: "src slash lib", letters: 17 },
    // the 3, API 9 and its "s" 1, key 3.
    { said: "the API's key", text: "the API key", letters: 16 },
    // Letters that stand alone, 3 at 3.
    { said: "a p i", text: "API", letters: 9 },
    { said: "a-p-i", text: "API", letters: 9 },
    { said: "api", text: "the api", letters: 3 },
    // With no text, what is said counts as it is written.
    { said: "API", text: "", letters: 9 },
  ])(
    'counts $letters for "$said" said of "$text"',
    ({ said, text, letters }) => {
      expect(lettersSaid(said, text)).toBe(letters);
    },
  );
});
