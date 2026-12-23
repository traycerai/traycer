export interface TabSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * Where the strip scrolls to show `active`: the start of a tab, so the strip
 * never begins mid-word. Of the starts that show the active tab whole, the one
 * nearest `current` wins. A tab wider than the strip shows its own start.
 */
export function tabStripScrollTarget(input: {
  readonly tabs: ReadonlyArray<TabSpan>;
  readonly active: TabSpan;
  readonly viewport: number;
  readonly current: number;
}): number {
  const { active, viewport, current } = input;
  const distance = (start: number): number => Math.abs(start - current);
  return input.tabs
    .map((tab) => tab.start)
    .filter((start) => start >= active.end - viewport && start <= active.start)
    .reduce(
      (best, start) => (distance(start) < distance(best) ? start : best),
      active.start,
    );
}
