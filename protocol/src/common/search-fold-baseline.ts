/** Compression baseline for the generated search fold. Not a collation by itself. */
export function foldSearchBaseline(text: string): string {
  return expandCollationLetters(
    text
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase(),
  );
}

/**
 * The resolver's original expansions, retained as a compression baseline.
 * Only sharp s / ss and oe ligature / oe are unicode_ci equality expansions.
 * Generated exceptions intercept the other historical rows before this helper.
 * Never use this helper as a predicate: the public equality/LIKE functions
 * apply the measured residue and their distinct position/space semantics.
 */
const COLLATION_LETTER_EXPANSIONS: ReadonlyMap<string, string> = new Map([
  ["ß", "ss"],
  ["æ", "ae"],
  ["œ", "oe"],
  ["ø", "o"],
  ["đ", "d"],
  ["ð", "d"],
  ["ł", "l"],
  ["ħ", "h"],
  ["ŧ", "t"],
  ["þ", "th"],
  ["ı", "i"],
  ["ĸ", "k"],
  ["ŋ", "n"],
  ["ẞ", "ss"],
]);

function expandCollationLetters(folded: string): string {
  let out = "";
  for (const char of folded) {
    out += COLLATION_LETTER_EXPANSIONS.get(char) ?? char;
  }
  return out;
}
