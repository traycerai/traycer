const PLAIN: Readonly<Record<string, string>> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u2014": "--",
  "\u2026": "...",
};
const TYPOGRAPHIC = Object.keys(PLAIN);

/**
 * iOS turns typed quotes, dashes and dots into typographic ones, which breaks
 * code, and React Native has no switch for it. Undoes that for a single typed
 * character. Text that is pasted keeps what it had.
 */
export function plainTyping(before: string, after: string): string {
  // Most files hold none, and the walk below reads the whole text.
  if (!TYPOGRAPHIC.some((mark) => after.includes(mark))) return after;
  let start = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end += 1;
  const typed = after.slice(start, after.length - end);
  const plain = PLAIN[typed];
  if (plain === undefined) return after;
  return after.slice(0, start) + plain + after.slice(after.length - end);
}
