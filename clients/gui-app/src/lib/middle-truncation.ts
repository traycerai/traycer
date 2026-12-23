const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Fewer characters than this before the ellipsis say nothing. */
const SHORTEST_HEAD = 4;

/**
 * `text` shortened in its middle to fit `width`: "feature/carrier-w…-deliveries".
 * The tail starts at a separator, so it reads as whole words: the longest one
 * inside half the width, else the shortest one that fits. The head takes the
 * rest, cut between graphemes; with no tail that fits, it is all head.
 *
 * `measure` is the drawn width of `text.slice(start, end)`.
 */
export function truncateMiddle(input: {
  readonly text: string;
  readonly width: number;
  readonly ellipsisWidth: number;
  readonly measure: (start: number, end: number) => number;
}): string {
  const { text, measure } = input;
  const room = input.width - input.ellipsisWidth;
  const tails = Array.from(
    text.matchAll(/[/\\\-_.]+(?=[^/\\\-_.])/g),
    (match) => ({
      start: match.index,
      width: measure(match.index, text.length),
    }),
  ).filter((tail) => tail.start > 0 && tail.width <= room);
  const tail = tails.find(({ width }) => width <= room / 2) ?? tails.at(-1);
  const headRoom = room - (tail?.width ?? 0);
  const starts = Array.from(graphemes.segment(text), (part) => part.index);
  const headEnd =
    starts.findLast(
      (end) =>
        end <= (tail?.start ?? text.length) && measure(0, end) <= headRoom,
    ) ?? 0;
  const head =
    tail !== undefined && starts.indexOf(headEnd) < SHORTEST_HEAD
      ? ""
      : text.slice(0, headEnd);
  return `${head}…${tail === undefined ? "" : text.slice(tail.start)}`;
}
