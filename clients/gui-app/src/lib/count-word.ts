const COUNT_WORDS = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
];

/** A count that opens a sentence: a word up to nine, then digits. */
export function countWord(count: number): string {
  return COUNT_WORDS.at(count) ?? String(count);
}
