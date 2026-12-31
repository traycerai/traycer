import { expect, type Disposable, type Page } from "@playwright/test";

/** The Message queue's chip in the row above the message box. */
export const QUEUE_CHIP = '[data-testid="chat-dock-chip-queue"]';

/** Opens the list behind the queue's chip, if it is not open yet. */
export async function openQueue(page: Page): Promise<void> {
  const chip = page.locator(QUEUE_CHIP);
  await expect(chip).toHaveCount(1);
  if ((await chip.getAttribute("aria-pressed")) !== "true") await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
}

/** Waits until the queue's chip counts `count` messages from people. */
export async function expectQueued(page: Page, count: number): Promise<void> {
  await expect(page.locator(QUEUE_CHIP)).toHaveAccessibleName(
    `Message queue. ${count === 1 ? "1 message" : `${String(count)} messages`}.`,
  );
}

/** Each page's script from `chooseQueueSize`. */
const queueSizeScripts = new WeakMap<Page, Disposable>();

/**
 * Stores the person's choice for the Message queue before each page `page`
 * loads. A later call replaces the script of an earlier one, because
 * Playwright runs several init scripts in no defined order.
 */
export async function chooseQueueSize(
  page: Page,
  size: "chip" | "full",
): Promise<void> {
  await queueSizeScripts.get(page)?.dispose();
  const script = await page.addInitScript((picked) => {
    window.localStorage.setItem(
      "traycer-gui-app:layout",
      JSON.stringify({
        state: {
          basePreset: "default",
          overrides: { messageQueue: { size: picked } },
          arrangement: {},
        },
        version: 11,
      }),
    );
  }, size);
  queueSizeScripts.set(page, script);
}
