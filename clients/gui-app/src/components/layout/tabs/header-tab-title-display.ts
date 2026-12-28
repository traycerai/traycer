const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Only adjacent distinct names in sorted order need comparing. If a third
// name shares more of the beginning, keep the earlier difference too.
export function distinctTabEndings(
  titles: readonly string[],
  clippedAt: (title: string, end: number) => boolean,
): ReadonlyMap<string, string> {
  const ordered = Array.from(new Set(titles)).sort();
  const endings = new Map<string, string>();
  function keep(title: string, offset: number) {
    const start = letters.segment(title).containing(offset)?.index ?? offset;
    const end = title.slice(start).trimStart();
    if (end.length > (endings.get(title)?.length ?? 0)) endings.set(title, end);
  }
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1],
      b = ordered[i];
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    if (!n || !clippedAt(a, n) || !clippedAt(b, n)) continue;
    keep(a, Math.min(a.length - 1, n));
    keep(b, n);
  }
  return endings;
}
