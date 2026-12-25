import type { Page } from "@playwright/test";

/**
 * How far, in px, the heading over the focused row's group reaches down onto
 * that row: 0 or less where the row is clear of it.
 */
export function underItsHeading(page: Page): Promise<number> {
  return page.evaluate(() => {
    const row = document.activeElement;
    const heading = row?.closest("[role=rowgroup]")?.firstElementChild;
    if (row === null || heading === null || heading === undefined)
      throw new Error("no row under a heading is focused");
    return (
      heading.getBoundingClientRect().bottom - row.getBoundingClientRect().top
    );
  });
}
