/** The characters GFM leaves off the end of an autolink literal. */
const TRAILING_PUNCTUATION = "?!.,:;*_~'\"";

/**
 * GFM's rule for where a literal ends: trailing punctuation belongs to the
 * sentence, and so does a `)` the URL did not open. Each step looks at one
 * character, so a tail of any length is trimmed in one pass.
 */
export function trimUrlPunctuation(candidate: string): string {
  // `(` minus `)` before `end`: below zero, the `)` at `end - 1` is one the
  // URL did not open.
  let depth = 0;
  for (const char of candidate) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
  }
  let end = candidate.length;
  for (;;) {
    const last = candidate.charAt(end - 1);
    if (last !== "" && TRAILING_PUNCTUATION.includes(last)) {
      end -= 1;
    } else if (last === ")" && depth < 0) {
      end -= 1;
      depth += 1;
    } else {
      return candidate.slice(0, end);
    }
  }
}
