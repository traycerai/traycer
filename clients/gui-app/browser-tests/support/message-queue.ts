import { expect, type Page } from "@playwright/test";

/** The Message queue's chip in the row above the message box. */
export const QUEUE_CHIP = '[data-testid="chat-dock-chip-queue"]';

/** Opens the list behind the queue's chip, if it is not open yet. */
export async function openQueue(page: Page): Promise<void> {
  const chip = page.locator(QUEUE_CHIP);
  await expect(chip).toHaveCount(1);
  if ((await chip.getAttribute("aria-pressed")) !== "true") await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
}

/**
 * Stores the person's choice for the Message queue before each page `page`
 * loads. A later call wins.
 */
export async function chooseQueueSize(
  page: Page,
  size: "chip" | "full",
): Promise<void> {
  await page.addInitScript((picked) => {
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
}
