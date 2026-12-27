import type { Page } from "@playwright/test";

/**
 * How far, in px, the heading over a group of rows reaches down onto what has
 * the keyboard in one of them: 0 or less where that is clear of it.
 */
export function underItsHeading(page: Page): Promise<number> {
  return page.evaluate(() => {
    const focused = document.activeElement;
    const heading = focused?.closest("[role=rowgroup]")?.firstElementChild;
    if (focused === null || heading === null || heading === undefined)
      throw new Error("nothing under a heading is focused");
    return (
      heading.getBoundingClientRect().bottom -
      focused.getBoundingClientRect().top
    );
  });
}
