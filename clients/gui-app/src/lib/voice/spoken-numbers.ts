export const ONES = [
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
export const TENS = [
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

/** The spellings of a whole number from 0 to 99: hyphenated and spaced. */
export function spokenInteger(value: number): ReadonlyArray<string> {
  if (value < 20) return [ONES[value]];
  const tens = TENS[Math.floor(value / 10)];
  const one = value % 10;
  if (one === 0) return [tens];
  return [`${tens}-${ONES[one]}`, `${tens} ${ONES[one]}`];
}
