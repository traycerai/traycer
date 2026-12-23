export interface TextMatchSegment {
  /** Offset of `text` in the whole string; unique, so it serves as a key. */
  readonly start: number;
  readonly text: string;
  readonly match: boolean;
}

/**
 * Lower case a character at a time, keeping any character whose lower case
 * has a different length, so an offset into the result is an offset into
 * `text`. Matching and highlighting both fold through this, so a row the
 * search keeps always has the title runs that made it match.
 */
export function foldSearchText(text: string): string {
  return Array.from(text, (character) => {
    const lower = character.toLowerCase();
    return lower.length === character.length ? lower : character;
  }).join("");
}

/** A search query split into folded words. Empty for a blank query. */
export function textSearchTerms(query: string): readonly string[] {
  return foldSearchText(query)
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

/**
 * `text` cut into runs that do and do not hold one of `terms`
 * (`textSearchTerms`), for highlighting. Overlapping hits merge into one run.
 */
export function textMatchSegments(
  text: string,
  terms: readonly string[],
): readonly TextMatchSegment[] {
  if (terms.length === 0) return [{ start: 0, text, match: false }];
  const folded = foldSearchText(text);
  const marked = new Array<boolean>(text.length).fill(false);
  for (const word of terms) {
    let from = folded.indexOf(word);
    while (from !== -1) {
      marked.fill(true, from, from + word.length);
      from = folded.indexOf(word, from + 1);
    }
  }
  const segments: TextMatchSegment[] = [];
  let start = 0;
  for (let index = 1; index <= text.length; index += 1) {
    if (index === text.length || marked[index] !== marked[start]) {
      segments.push({
        start,
        text: text.slice(start, index),
        match: marked[start],
      });
      start = index;
    }
  }
  return segments;
}
