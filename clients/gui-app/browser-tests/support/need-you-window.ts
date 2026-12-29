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

const utcHour = new Date().getUTCHours();

/**
 * For `test.use`: a time zone in which it is between 6:00 and 18:00 now. The
 * window's messages go back 25 minutes from the moment it opens, and over
 * midnight a day line stands among them and moves every question under it.
 */
export const DAYTIME = {
  timezoneId: utcHour >= 6 && utcHour < 18 ? "UTC" : "Etc/GMT-12",
};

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
  await waitForLanding(page);
}

/**
 * Waits until the current card stands where its jump leaves it: centred above
 * the dock, or as near to that as the conversation scrolls. The jump gets
 * there in two steps some frames apart, and between them the card is in view
 * already: a wheel measured there lands on top of the second step.
 */
export async function waitForLanding(page: Page): Promise<void> {
  await waitForCurrentInPane(page);
  await page.waitForFunction(
    () => {
      const card = document.querySelector("[data-current-request]");
      const scroller = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      const dock = document.querySelector("[data-chat-lower-surfaces-overlay]");
      if (card === null || scroller === null || dock === null) return false;
      // A worker's card stands above the message box, where no jump goes.
      if (!scroller.contains(card)) return true;
      const box = card.getBoundingClientRect();
      const top = scroller.getBoundingClientRect().top;
      const off =
        (box.top + box.bottom) / 2 -
        (top + dock.getBoundingClientRect().top) / 2;
      const above = scroller.scrollTop;
      const under = scroller.scrollHeight - scroller.clientHeight - above;
      return (
        Math.abs(off) <= 1 || (off < 0 && above <= 1) || (off > 0 && under <= 1)
      );
    },
    undefined,
    { polling: "raf", timeout: 10_000 },
  );
}

export async function waitForCurrentInPane(page: Page): Promise<void> {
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
  await waitForLanding(page);
  return page.locator(`[data-block-id="block-${requestId}"]`);
}

export interface QuestionGeometry {
  readonly paneTop: number;
  readonly overlayTop: number;
  readonly numberTop: number;
  readonly numberBottom: number;
  readonly questionTop: number;
}

export async function questionGeometry(
  page: Page,
  question: number,
  number: number,
): Promise<QuestionGeometry> {
  return page.evaluate(
    ({ questionNumber, choiceNumber }) => {
      const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
      const tile =
        pane?.closest<HTMLElement>("[data-hosted-tile-instance-id]") ?? pane;
      const overlay = tile?.querySelector<HTMLElement>(
        "[data-chat-lower-surfaces-overlay]",
      );
      const card = document.querySelector<HTMLElement>(
        `[data-block-id="block-question-${String(questionNumber)}"]`,
      );
      const question = card?.querySelector<HTMLElement>("[data-open-question]");
      const hint = card?.querySelector<HTMLElement>(
        `[data-question-number="${String(choiceNumber)}"]`,
      );
      if (pane === null) throw new Error("chat pane is missing");
      if (overlay === null || overlay === undefined)
        throw new Error("chat lower surfaces are missing");
      if (question === null || question === undefined)
        throw new Error("question page is missing");
      if (hint === null || hint === undefined)
        throw new Error("question number is missing");
      const number = hint.getBoundingClientRect();
      return {
        paneTop: pane.getBoundingClientRect().top,
        overlayTop: overlay.getBoundingClientRect().top,
        numberTop: number.top,
        numberBottom: number.bottom,
        questionTop: question.getBoundingClientRect().top,
      };
    },
    { questionNumber: question, choiceNumber: number },
  );
}

/** Waits until the number stands, or does not stand, between the pane's top and
 *  the dock's: being inside the window is not enough. */
export async function expectNumberInSight(
  page: Page,
  question: number,
  number: number,
  inSight: boolean,
): Promise<void> {
  await expect
    .poll(async () => {
      const at = await questionGeometry(page, question, number);
      return at.numberTop >= at.paneTop && at.numberBottom <= at.overlayTop;
    })
    .toBe(inSight);
}
