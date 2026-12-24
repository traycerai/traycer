import { expect, type Locator, type Page } from "@playwright/test";

import { nextFrames } from "./fixtures.ts";

/**
 * Types into the comment box just opened, leaving the caret before the last
 * letter. The letter typed there is what makes the editor's own caret current:
 * it hears of an arrow key a moment late, and a press can beat it.
 */
export async function typeAndStepBack(
  page: Page,
  field: Locator,
): Promise<void> {
  await expect(field).toBeFocused();
  // The field's focus on mount puts the caret at the end, a timer and a frame
  // after it mounts, which a busy machine can leave until after the arrow key.
  await nextFrames(page, 2);
  await page.keyboard.type("clk");
  await expect(field).toHaveText("clk");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("i");
  await expect(field).toHaveText("clik");
}

/** The letter typed now goes where `typeAndStepBack` left the caret. */
export async function expectTypingAtCaret(
  page: Page,
  field: Locator,
): Promise<void> {
  await expect(field).toBeFocused();
  await page.keyboard.type("c");
  await expect(field).toHaveText("click");
}
