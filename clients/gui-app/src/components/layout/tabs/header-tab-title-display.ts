const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type Visible = (title: string, ending: string | null) => string;

// Use the same start for every member, including a name that is the entire
// prefix of another ("build 1", "build 10", "build 11").
function sharedStart(group: readonly string[]): number {
  const first = group[0];
  let n = first.length;
  for (const title of group.slice(1)) {
    let i = 0;
    while (i < n && title[i] === first[i]) i++;
    n = i;
  }
  if (n && group.some((title) => n === title.length || /\s/u.test(title[n]))) {
    const word = first.slice(0, n).match(/[\p{L}\p{N}]+$/u)?.[0];
    n -= word && word.length <= 3 ? word.length : 1;
  }
  return n;
}

// Split again when the cap cuts off a later difference. A smaller group
// can start further into the title, e.g. at the numbers after "Europe ...".
function choose(group: string[], visible: Visible, ends: Map<string, string>) {
  const start = sharedStart(group);
  const byText = Map.groupBy(group, (title) => {
    const offset = letters.segment(title).containing(start)?.index ?? start;
    const end = title.slice(offset);
    ends.set(title, end);
    return visible(title, end).normalize();
  });
  if (byText.size === 1) return;
  for (const part of byText.values()) {
    if (part.length > 1) choose(part, visible, ends);
  }
}

function* alternatives(title: string, preferred: string) {
  yield preferred;
  const offsets = Array.from(letters.segment(title), (letter) => letter.index);
  const start = title.length - preferred.length;
  // Try the preceding word first, then any other complete grapheme.
  for (const offset of offsets.toReversed()) {
    if (offset < start && /\s/u.test(title[offset - 1]))
      yield title.slice(offset);
  }
  for (const offset of offsets.toReversed()) {
    if (offset !== start) yield title.slice(offset);
  }
}

// A subgroup's "1" might already be in use elsewhere. Reserve each visible
// ending once, moving an earlier choice only if no free ending will fit.
function reserveEndings(ends: Map<string, string>, visible: Visible) {
  const owner = new Map<string, string>();
  function reserve(title: string, visited: Set<string>): boolean {
    const preferred = ends.get(title);
    if (!preferred || visited.has(title)) return false;
    visited.add(title);
    const occupied = new Map<string, string>();
    for (const candidate of alternatives(title, preferred)) {
      const text = visible(title, candidate).normalize();
      if (!owner.has(text)) {
        owner.set(text, title);
        ends.set(title, candidate);
        return true;
      }
      if (!occupied.has(text)) occupied.set(text, candidate);
    }
    for (const [text, candidate] of occupied) {
      const previous = owner.get(text);
      if (previous !== undefined && reserve(previous, visited)) {
        owner.set(text, title);
        ends.set(title, candidate);
        return true;
      }
    }
    return false;
  }
  for (const title of ends.keys()) reserve(title, new Set());
}

// Only split names that the strip would otherwise draw alike. Identical
// full titles intentionally keep the same label.
export function distinctTabEndings(
  titles: readonly string[],
  visible: Visible,
): ReadonlyMap<string, string> {
  const ordered = Array.from(new Set(titles)).sort();
  const byPrefix = Map.groupBy(ordered, (title) =>
    visible(title, null).normalize().replace(/…$/u, ""),
  );
  // The active tab uses a heavier weight. It can show one fewer letter
  // even though neither tab reveals the difference. Keep those together.
  const groups: { prefix: string; titles: string[] }[] = [];
  for (const [prefix, titles] of byPrefix) {
    const previous = groups.at(-1);
    if (
      previous &&
      titles[0].normalize().startsWith(previous.prefix) &&
      previous.titles[0].normalize().startsWith(prefix)
    ) {
      previous.titles.push(...titles);
    } else groups.push({ prefix, titles });
  }
  const endings = new Map<string, string>();
  for (const group of groups) {
    if (group.titles.length > 1) choose(group.titles, visible, endings);
  }
  reserveEndings(endings, visible);
  return endings;
}
