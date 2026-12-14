import { expect, type Locator, type Page } from "@playwright/test";

declare global {
  interface Window {
    /** The bubble-line fixture's handle (`courier-bubble-line-room.tsx`). */
    __courierBubbleLineRoom?: {
      readonly ready: true;
      readonly setTheme: (mode: "light" | "dark") => void;
      readonly appendSend: () => void;
      readonly replyText: () => string | null;
      readonly setEditable: (editable: boolean) => void;
      readonly finishStream: () => void;
    };
  }
}

// What the bubble-actions specs share: finding a message's group, reading
// boxes and rows, and the keyboard and fade-in waits.

export const SCROLLER = '[data-testid="chat-messages-scroll"]';

export const ANY_BUBBLE_IN_GROUP = '[data-courier-bubble], [tabindex="-1"]';
/**
 * The element that holds a bubble and its actions. `text` is the bubble's
 * opening words; a short bubble whose words other bubbles contain is named by
 * its block (`block:<id>`, a bot's send) or its row (`row:<message id>`).
 */
export function groupOf(page: Page, text: string): Locator {
  const groups = page.locator(".group\\/courier-bubble");
  if (text.startsWith("block:")) {
    const id = text.slice("block:".length);
    return groups.filter({ has: page.locator(`[data-block-id="${id}"]`) });
  }
  if (text.startsWith("row:")) {
    const id = text.slice("row:".length);
    return page.locator(`[data-message-id="${id}"] .group\\/courier-bubble`);
  }
  return groups.filter({ hasText: text });
}

export interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return {
    top: box.y,
    bottom: box.y + box.height,
    left: box.x,
    right: box.x + box.width,
  };
}

/** Every drawn row's top and height, by its key. */
export async function rowBoxes(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const boxes: Record<string, string> = {};
    for (const row of document.querySelectorAll("[data-row-key]")) {
      const { top, height } = row.getBoundingClientRect();
      boxes[row.getAttribute("data-row-key") ?? ""] =
        `${String(top)}+${String(height)}`;
    }
    return boxes;
  });
}

/** Presses Tab, at most a few times, until the button named `name` holds focus. */
export async function tabUntilFocused(page: Page, name: string): Promise<void> {
  for (let press = 0; press < 4; press += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? null,
    );
    if (focused === name) return;
  }
  throw new Error(`Tab did not reach ${name} within 4 presses`);
}

/** The actions have faded in: the pill is what the reader sees. */
export async function expectActionsShown(actions: Locator): Promise<void> {
  await expect
    .poll(() => actions.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
}
