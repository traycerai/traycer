import { expect, type Locator, type Page } from "@playwright/test";

import { nextFrames } from "./fixtures.ts";

/** The last archived bot of the `task-panel-bots-resize` fixture. */
const LAST_ARCHIVED_BOT_ID = "task-panel-resize-archived-089";

export function lastArchivedBot(page: Page): Locator {
  return page.locator(
    `[data-testid="task-panel-archived-bot-row"][data-chat-id="${LAST_ARCHIVED_BOT_ID}"]`,
  );
}

/**
 * The Bots tab pages archived bots in as the scrollport nears its end, so the
 * last bot mounts only after repeated scrolls to the bottom.
 */
export async function scrollToLastArchivedBot(
  page: Page,
  scrollport: Locator,
): Promise<void> {
  const last = lastArchivedBot(page);
  for (
    let attempt = 0;
    attempt < 120 && (await last.count()) === 0;
    attempt++
  ) {
    await scrollport.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await nextFrames(page, 2);
  }
  await expect(last).toHaveCount(1);
}
