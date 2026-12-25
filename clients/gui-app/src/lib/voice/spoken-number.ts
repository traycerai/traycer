export const ONES: ReadonlyArray<string> = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
export const TENS: ReadonlyArray<string> = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];
const SCALES: ReadonlyMap<string, number> = new Map([
  ["thousand", 1_000],
  ["million", 1_000_000],
  ["billion", 1_000_000_000],
]);

/** Every word a whole number can be said with, and "and" inside one. */
const VOCABULARY: ReadonlySet<string> = new Set([
  ...ONES,
  ...TENS.slice(2),
  ...SCALES.keys(),
  "hundred",
  "and",
]);

export function canBeInNumber(word: string): boolean {
  return VOCABULARY.has(word);
}

/** A number in digits, and how many of the words say it. */
export interface SaidNumber {
  readonly digits: string;
  readonly used: number;
}

/**
 * The whole number that `words` begin with, taken as far as it goes: "five
 * hundred" is 500 and never 5. `null` where they begin with none, or with one
 * that nobody would say.
 */
export function spokenNumber(words: ReadonlyArray<string>): SaidNumber | null {
  let value = 0;
  let used = 0;
  let below = Infinity;
  for (;;) {
    const group = groupAt(words, used + (words[used] === "and" ? 1 : 0));
    if (group === null) break;
    if (used > 0 && group.value === 0) break;
    const scale = SCALES.get(words[group.end]) ?? null;
    if (group.value >= below || (scale !== null && scale >= below)) return null;
    value += group.value * (scale ?? 1);
    used = group.end + (scale === null ? 0 : 1);
    if (scale === null) break;
    below = scale;
  }
  return used === 0 ? null : { digits: String(value), used };
}

interface Group {
  readonly value: number;
  readonly end: number;
}

/** A number without its thousands: "two hundred and fourteen", "twelve hundred". */
function groupAt(words: ReadonlyArray<string>, at: number): Group | null {
  const first = belowHundredAt(words, at);
  if (first?.value === 0 || words[first?.end ?? at] !== "hundred") return first;
  if (first === null) return null;
  const end = first.end + 1;
  const rest = belowHundredAt(words, end + (words[end] === "and" ? 1 : 0));
  return rest === null || rest.value === 0
    ? { value: first.value * 100, end }
    : { value: first.value * 100 + rest.value, end: rest.end };
}

function belowHundredAt(
  words: ReadonlyArray<string>,
  at: number,
): Group | null {
  const tens = TENS.indexOf(words[at], 2);
  if (tens !== -1) {
    const one = ONES.indexOf(words[at + 1]);
    return one > 0 && one < 10
      ? { value: tens * 10 + one, end: at + 2 }
      : { value: tens * 10, end: at + 1 };
  }
  const one = ONES.indexOf(words[at]);
  return one === -1 ? null : { value: one, end: at + 1 };
}

/** The digits that `words` begin with, said one by one: "zero five" is 05. */
export function spokenDigits(words: ReadonlyArray<string>): SaidNumber | null {
  const digits: number[] = [];
  for (const word of words) {
    const digit = ONES.indexOf(word);
    if (digit === -1 || digit > 9) break;
    digits.push(digit);
  }
  return digits.length === 0
    ? null
    : { digits: digits.join(""), used: digits.length };
}
