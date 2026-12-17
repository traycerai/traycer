import { foldSearchBaseline } from "./search-fold-baseline";
import {
  SEARCH_FOLD_BASELINE_RANGES,
  SEARCH_FOLD_SCALARS,
} from "./search-fold-data";

// The generated collation maps each scalar independently. Build the small
// ASCII table with the same rules once, so repeated ID comparisons need no
// range searches or per-character normalization. Whitespace padding is
// still handled after the complete string has been folded.
const ASCII_FOLD_KEYS = Array.from({ length: 128 }, (_, i) =>
  unicodeCiScalarKey(String.fromCharCode(i)),
);

function baselineApplies(char: string): boolean {
  const point = char.codePointAt(0);
  if (point === undefined) return false;
  let low = 0;
  let high = SEARCH_FOLD_BASELINE_RANGES.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const range = SEARCH_FOLD_BASELINE_RANGES[middle];
    if (range === undefined) return false;
    const [start, end] = range;
    if (point < start) high = middle - 1;
    else if (point > end) low = middle + 1;
    else return true;
  }
  return false;
}

export function foldUnicodeCi(
  text: string,
  supplementary: "collapse" | "preserve",
): string {
  let output = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < ASCII_FOLD_KEYS.length) {
      output += ASCII_FOLD_KEYS[code];
      continue;
    }
    // All supplementary scalars have primary FFFD in unicode_ci, distinct
    // from the BMP replacement character U+FFFD (primary 0DC6).
    if (char.length === 2) {
      output += supplementary === "collapse" ? "\u{10000}" : char;
      continue;
    }
    output += unicodeCiScalarKey(char);
  }
  return output.replace(/ +$/u, "");
}

export function unicodeCiScalarKey(char: string): string {
  return (
    SEARCH_FOLD_SCALARS.get(char) ??
    (baselineApplies(char) ? foldSearchBaseline(char) : char)
  );
}
