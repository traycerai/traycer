import { expect, type Locator } from "@playwright/test";

// The first line of a comment's box: what the comment is on, and, once that is
// out of view, that it is and which way.

/** What the line says: the words, and the turn of the arrow that is drawn. */
export interface LineSays {
  readonly words: boolean;
  /** In degrees, 0 up and 90 right; `null` with no arrow drawn. */
  readonly arrow: number | null;
}

export const IN_VIEW: LineSays = { words: false, arrow: null };
/** Out of view with nowhere to point: something else is shown in its place. */
export const ELSEWHERE: LineSays = { words: true, arrow: null };

export async function lineSays(box: Locator): Promise<LineSays> {
  const line = box.locator(":scope > button").first();
  return {
    words: await line.getByText("Out of view ·").isVisible(),
    arrow: await line.locator("svg").evaluate((arrow) => {
      const { opacity, rotate } = getComputedStyle(arrow);
      return opacity === "0" ? null : Number.parseFloat(rotate);
    }),
  };
}

/** How many degrees lie between two turns. */
export function apart(one: number, other: number): number {
  return Math.abs(((((one - other) % 360) + 540) % 360) - 180);
}

/** Waits until the line says out of view, its arrow within 30 degrees of `way`. */
export async function expectPointing(box: Locator, way: number): Promise<void> {
  await expect
    .poll(async () => {
      const { words, arrow } = await lineSays(box);
      return words && arrow !== null ? apart(arrow, way) : Number.NaN;
    })
    .toBeLessThan(30);
}
