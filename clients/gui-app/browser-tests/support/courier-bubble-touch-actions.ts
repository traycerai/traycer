import { expect, type Locator, type Page } from "@playwright/test";

import { SCROLLER, settledBubble } from "./courier-bubble-line.ts";
import { fixture, nextFrames } from "./fixtures.ts";

declare global {
  interface Window {
    __touchClicks?: string[];
    __focusAnimateKeyframes?: Array<ReadonlyArray<string>>;
  }
}

export const PHONES = [
  { name: "phone 390", width: 390, height: 844 },
  { name: "phone 360", width: 360, height: 780 },
] as const;

export interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
}

export async function openTouchWith(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=side&extra=1${query}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

export async function openTouch(page: Page, query: string): Promise<void> {
  await openTouchWith(page, query);
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
}

export async function subjectOf(page: Page, text: string): Promise<Subject> {
  return settledBubble(page, text);
}

export function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Message actions" });
}

export function menuOf(page: Page): Locator {
  return page.getByTestId("courier-focus-menu");
}

export function reactionsOf(page: Page): Locator {
  return page.getByTestId("courier-focus-reactions");
}

export async function bodyPoint(
  subject: Subject,
): Promise<{ x: number; y: number }> {
  return subject.bubble.evaluate((bubble) => {
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    let text: Text | null;
    while ((text = walker.nextNode() as Text | null) !== null) {
      if (!text.textContent.trim()) continue;
      if (
        text.parentElement?.closest("a, button, [data-courier-thread-chip]")
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(text);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
    }
    throw new Error("bubble has no tappable body text");
  });
}

export async function tapBubble(subject: Subject): Promise<void> {
  const point = await bodyPoint(subject);
  await subject.bubble.page().touchscreen.tap(point.x, point.y);
}

/** Taps the message and waits for the overlay to open and settle its opening animation. */
export async function openOverlay(
  page: Page,
  subject: Subject,
): Promise<Locator> {
  await tapBubble(subject);
  const dialog = dialogOf(page);
  await expect(dialog).toHaveCount(1);
  await expect(menuOf(page)).toBeVisible();
  await nextFrames(page, 14);
  return dialog;
}

export async function expectNoOverlay(page: Page): Promise<void> {
  await expect(dialogOf(page)).toHaveCount(0);
}

export async function scrollTopOf(page: Page): Promise<number> {
  return page.locator(SCROLLER).evaluate((el) => el.scrollTop);
}

/** The part of the list in view: above the message box over the list's foot. */
export async function visibleTranscript(page: Page): Promise<{
  readonly top: number;
  readonly bottom: number;
}> {
  return page.evaluate((scroller) => {
    const el = document.querySelector(scroller);
    if (el === null) throw new Error("no list");
    const rect = el.getBoundingClientRect();
    const inset = Number.parseFloat(
      getComputedStyle(el).getPropertyValue("--transcript-end-inset"),
    );
    return {
      top: rect.top,
      bottom: rect.bottom - (Number.isFinite(inset) ? inset : 0),
    };
  }, SCROLLER);
}
