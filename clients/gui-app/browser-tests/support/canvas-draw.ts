import { expect, type Locator, type Page } from "@playwright/test";

import type { Point } from "./fixtures.ts";

export type Mark = "rect" | "oval" | "line" | "arrow" | "pen";

const MARK_KEYS: Readonly<Record<Mark, string>> = {
  rect: "r",
  oval: "o",
  line: "l",
  arrow: "a",
  pen: "p",
};

export function markNode(page: Page, mark: Mark): Locator {
  return page.locator(`.react-flow__node-${mark}`);
}

/** Presses at the first point, moves through the rest and lets go. */
export async function drag(page: Page, path: readonly Point[]): Promise<void> {
  const [from, ...through] = path;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const to of through) await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** Draws a mark with the canvas's own tool, along points of the screen. */
export async function draw(
  page: Page,
  mark: Mark,
  path: readonly Point[],
): Promise<void> {
  await page.getByRole("application", { name: "Canvas", exact: true }).focus();
  await page.keyboard.press(MARK_KEYS[mark]);
  await expect(page.getByLabel(`Draw ${mark}`)).toBeVisible();
  await drag(page, path);
  await expect(markNode(page, mark)).toBeVisible();
  // The pen stays in hand after a stroke.
  await page.keyboard.press("v");
  await expect(page.getByLabel(`Draw ${mark}`)).toBeHidden();
}
