import type { Locator, Page } from "@playwright/test";

/** What a press would pick, outlined under the pointer. */
export function hoverOutline(within: Page | Locator): Locator {
  return within.locator("[data-canvas-selection-outline]:not(.ring-1)");
}
