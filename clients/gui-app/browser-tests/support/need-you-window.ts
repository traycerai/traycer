import { expect, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./fixtures.ts";

declare global {
  interface Window {
    __needYou: {
      ask: () => string;
      askFromWorker: (chatId: string, requestId: string) => void;
      reply: (text: string) => void;
      settleElsewhere: (requestId: string) => void;
      settleSent: () => void;
    };
  }
}

export const CHIP = '[data-testid="chat-dock-requests-chip"]';
export const PANE = "[data-chat-pane]";
export const LIST = '[data-testid="open-requests-list"]';
export const CURRENT = "[data-current-request]";

export async function openWindow(
  page: Page,
  count: 1 | 5 | 23,
  answers: "held" | "timed",
): Promise<void> {
  await page.goto(
    `${fixture("need-you-window")}?open=${String(count)}&answers=${answers}`,
  );
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator(PANE)).toBeVisible();
  await nextFrames(page, 3);
}

export async function next(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Next request" }).click();
  await expect(page.locator(LIST)).toHaveCount(0);
  await waitForCurrentInPane(page);
}

async function waitForCurrentInPane(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const current = document.querySelectorAll("[data-current-request]");
      if (current.length !== 1) return false;
      const card = current[0];
      const pane = card.closest("[data-chat-pane]");
      if (pane === null) return false;
      const cardBounds = card.getBoundingClientRect();
      const paneBounds = pane.getBoundingClientRect();
      return (
        cardBounds.top >= paneBounds.top &&
        cardBounds.bottom <= paneBounds.bottom
      );
    },
    undefined,
    { polling: "raf" },
  );
}

/** Waits until the card a jump went to has been marked and is no longer. */
export async function jumpEnded(page: Page): Promise<void> {
  const highlight = page.locator(
    `${PANE} [data-navigation-highlighted="true"]`,
  );
  await expect(highlight).toHaveCount(1);
  await expect(highlight).toHaveCount(0);
}

/**
 * Expects the chat to go on by itself from the request `answered` to the
 * request `following`. It waits for the answered card to stop being current,
 * not for a length of time: on a busy machine the page can stand still for
 * seconds while that card is shown. `open-requests-steps.test.tsx` checks how
 * long it is shown, on a clock it controls.
 */
export async function expectToGoOn(
  page: Page,
  answered: string,
  following: string,
): Promise<void> {
  await expect(
    page.locator(`[data-block-id="block-${answered}"]${CURRENT}`),
  ).toHaveCount(0);
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    `block-${following}`,
  );
}

export async function wheelConversation(
  page: Page,
  deltaY: number,
): Promise<void> {
  const pane = await page.locator(PANE).boundingBox();
  if (pane === null) throw new Error("chat pane has no box");
  await page.mouse.move(pane.x + pane.width / 2, pane.y + 100);
  await page.mouse.wheel(0, deltaY);
}

export function firstChoice(page: Page, question: number): Locator {
  return page
    .locator(`[data-block-id="block-question-${String(question)}"]`)
    .locator("button[aria-label]")
    .first();
}

export async function selectRequestFromList(
  page: Page,
  requestId: string,
): Promise<Locator> {
  await page.locator(CHIP).locator("[data-segment-words]").click();
  const row = page.locator(`${LIST} [data-request-row="${requestId}"]`);
  await row.click();
  await expect(page.locator(LIST)).toHaveCount(0);
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    `block-${requestId}`,
  );
  await waitForCurrentInPane(page);
  return page.locator(`[data-block-id="block-${requestId}"]`);
}
