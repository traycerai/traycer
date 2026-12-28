const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function fittingLength(length: number, fits: (n: number) => boolean) {
  let low = 0,
    high = length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

interface ClippedTitle {
  readonly index: number;
  readonly chars: readonly string[];
  readonly fits: (text: string) => boolean;
}

function commonLength(first: readonly string[], other: readonly string[]) {
  let n = 0;
  while (n < first.length && first[n] === other[n]) n++;
  return n;
}

// Reserve the differing part first, including a shared extension such as .pdf.
function withEnding({ chars, fits }: ClippedTitle, common: number): string {
  const end = chars.slice(Math.min(common, chars.length - 1)).join("");
  if (fits("…" + end)) {
    const n = fittingLength(common, (k) =>
      fits(chars.slice(0, k).join("") + "…" + end),
    );
    return chars.slice(0, n).join("").trimEnd() + "…" + end;
  }
  // A long shared suffix could hide the difference again. Start at the
  // first different character and show as much as fits from there.
  const n = fittingLength(chars.length - common, (k) =>
    fits("…" + chars.slice(common, common + k).join("") + "…"),
  );
  return n > 0
    ? "…" +
        chars
          .slice(common, common + n)
          .join("")
          .trimEnd() +
        "…"
    : chars.join("");
}

// Keep the ordinary fade unless two different names actually clip to the
// same text. A tab can narrow independently when its close button appears.
export function headerTabTitleForAvailableWidth(
  titles: readonly string[],
  availableWidth: number | readonly number[],
  measureText: (text: string, index: number) => number,
): readonly string[] {
  const result = [...titles];
  const clipped = new Map<string, ClippedTitle[]>();
  titles.forEach((title, index) => {
    const width =
      typeof availableWidth === "number"
        ? availableWidth
        : availableWidth[index];
    const fits = (text: string) => measureText(text, index) <= width;
    if (width <= 0 || fits(title)) return;
    const chars = Array.from(letters.segment(title), (s) => s.segment);
    const n = fittingLength(chars.length, (k) =>
      fits(chars.slice(0, k).join("")),
    );
    const prefix = chars.slice(0, n).join("");
    const group = clipped.get(prefix) ?? [];
    group.push({ index, chars, fits });
    clipped.set(prefix, group);
  });
  for (const group of clipped.values()) {
    const first = group[0];
    if (group.every((item) => titles[item.index] === titles[first.index]))
      continue;
    const common = group.reduce(
      (length, item) => Math.min(length, commonLength(first.chars, item.chars)),
      first.chars.length,
    );
    for (const item of group) result[item.index] = withEnding(item, common);
  }
  return result;
}
