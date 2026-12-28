const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Only adjacent distinct names in sorted order need comparing. If a third
// name shares more of the beginning, keep the earlier difference too.
export function distinctTabEndings(
  titles: readonly string[],
  clippedAt: (title: string, end: number) => boolean,
): ReadonlyMap<string, string> {
  const ordered = Array.from(new Set(titles)).sort();
  const endings = new Map<string, string>();
  // The first differing grapheme must fit in full before the cut.
  function hidden(title: string, offset: number) {
    const letter = letters.segment(title).containing(offset);
    return clippedAt(
      title,
      letter ? letter.index + letter.segment.length : offset,
    );
  }
  function keep(title: string, offset: number) {
    const start = letters.segment(title).containing(offset)?.index ?? offset;
    const end = title.slice(start);
    if (end.length > (endings.get(title)?.length ?? 0)) endings.set(title, end);
  }
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1],
      b = ordered[i];
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    if (!n || !hidden(a, n) || !hidden(b, n)) continue;
    // A prefix pair such as "build 1" and "build 11" must start both
    // endings at the same place. Keep short words and numbers intact,
    // but don't bury the difference behind a long common word.
    if (n === a.length || /\s/u.test(a[n]) || /\s/u.test(b[n])) {
      const word = a.slice(0, n).match(/[\p{L}\p{N}]+$/u)?.[0];
      n -= word && word.length <= 3 ? word.length : 1;
    }
    keep(a, n);
    keep(b, n);
  }
  return endings;
}
