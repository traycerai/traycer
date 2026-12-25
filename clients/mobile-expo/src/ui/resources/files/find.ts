/** A stretch of one line that carries one colour. */
export interface TextSpan {
  readonly text: string;
  readonly color: string | undefined;
}
export interface Match {
  readonly line: number;
  readonly start: number;
  readonly end: number;
}
export interface MarkedSpan extends TextSpan {
  readonly mark: "match" | "current" | null;
}

export const MATCH_LIMIT = 5_000;

export function findMatches(
  lines: readonly string[],
  query: string,
): readonly Match[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const matches: Match[] = [];
  for (let line = 0; line < lines.length; line++) {
    const text = lines[line].toLowerCase();
    let start = text.indexOf(needle);
    while (start !== -1) {
      matches.push({ line, start, end: start + needle.length });
      if (matches.length === MATCH_LIMIT) return matches;
      start = text.indexOf(needle, start + needle.length);
    }
  }
  return matches;
}

/** Matches by line, so a row takes only its own. */
export function matchesByLine(matches: readonly Match[]) {
  const lines = new Map<number, Match[]>();
  for (const match of matches) {
    const line = lines.get(match.line);
    if (line) line.push(match);
    else lines.set(match.line, [match]);
  }
  return lines;
}

/** Splits coloured spans at the edges of the matches in the same line. */
export function markSpans(
  spans: readonly TextSpan[],
  matches: readonly Match[],
  current: Match | null,
): readonly MarkedSpan[] {
  const marked: MarkedSpan[] = [];
  let offset = 0;
  let next = 0;
  for (const span of spans) {
    let from = 0;
    while (from < span.text.length) {
      const at = offset + from;
      while (next < matches.length && matches[next].end <= at) next++;
      const match = next < matches.length ? matches[next] : null;
      const inside = match !== null && match.start <= at;
      const edge = match === null ? Infinity : inside ? match.end : match.start;
      const to = Math.min(span.text.length, edge - offset);
      marked.push({
        text: span.text.slice(from, to),
        color: span.color,
        mark: !inside ? null : match === current ? "current" : "match",
      });
      from = to;
    }
    offset += span.text.length;
  }
  return marked;
}

/**
 * Splits a line into runs of at most `size` characters, and drops what is past
 * `limit`.
 */
export function chunkSpans(
  spans: readonly MarkedSpan[],
  size: number,
  limit: number,
): readonly (readonly MarkedSpan[])[] {
  const chunks: MarkedSpan[][] = [[]];
  let taken = 0;
  for (const span of spans) {
    let from = 0;
    while (from < span.text.length && taken < limit) {
      const room = size - (taken % size);
      if (room === size && taken > 0) chunks.push([]);
      const to = Math.min(span.text.length, from + room, from + limit - taken);
      chunks[chunks.length - 1].push({
        ...span,
        text: span.text.slice(from, to),
      });
      taken += to - from;
      from = to;
    }
  }
  return chunks;
}
