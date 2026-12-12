import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's question card with described choices is a list card at the foot of
// the chat, and it grows up from the message box. Its question, choices and
// "Something else" scroll inside a box capped at min(55dvh, 36rem) while Skip
// stays outside it, so a long list never covers the chat or pushes the
// question under the header. Heights are the claim, so a real browser.

declare global {
  interface Window {
    __questionProbe?: { readonly answers: string[]; skips: number };
  }
}

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const CARD = 'section[aria-label="Question from the agent"]';
const SCROLL_BOX = `${CARD} [data-native-scrollbar="true"]`;

async function openCard(page: Page, options: number): Promise<void> {
  await page.goto(
    `${fixture("courier-question-card")}?options=${String(options)}`,
  );
  await expect(page.locator(CARD)).toBeVisible();
  await nextFrames(page, 3);
}

interface BoxMetrics {
  readonly clientHeight: number;
  readonly scrollHeight: number;
}

async function scrollBoxMetrics(page: Page): Promise<BoxMetrics> {
  return page.evaluate((selector) => {
    const box = document.querySelector(selector);
    if (!(box instanceof HTMLElement))
      return { clientHeight: -1, scrollHeight: -1 };
    return { clientHeight: box.clientHeight, scrollHeight: box.scrollHeight };
  }, SCROLL_BOX);
}

async function cardHeight(page: Page): Promise<number> {
  const box = await page.locator(CARD).boundingBox();
  if (box === null) throw new Error("the card has no box");
  return box.height;
}

function skip(page: Page): Locator {
  return page.locator(CARD).getByRole("button", { name: "Skip" });
}

for (const [width, height] of [
  [360, 640],
  [390, 844],
] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("eight described choices scroll inside the cap, with the question and Skip in view", async ({
      page,
    }) => {
      await openCard(page, 8);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix5-${SIDE}-${String(width)}.png`,
        });
      }

      const cap = Math.min(0.55 * height, 36 * 16);
      const metrics = await scrollBoxMetrics(page);
      expect(metrics.clientHeight).toBeLessThanOrEqual(cap + 1);
      expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
      await expect(
        page.locator(CARD).getByText("Which of these should the bot"),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        page.locator(CARD).getByRole("button", { name: /Option 1\b/u }),
      ).toBeInViewport({ ratio: 1 });
      await expect(skip(page)).toBeInViewport({ ratio: 1 });
      // Skip is outside the scrolling box.
      expect(
        await page.evaluate(
          (selector) =>
            document
              .querySelector(selector)
              ?.contains(
                [...document.querySelectorAll("button")].find(
                  (button) => button.textContent === "Skip",
                ) ?? null,
              ),
          SCROLL_BOX,
        ),
      ).toBe(false);
    });

    test("scrolling the card reaches the last choice, with Skip still in view", async ({
      page,
    }) => {
      await openCard(page, 8);

      const last = page
        .locator(CARD)
        .getByRole("button", { name: /Option 8\b/u });
      await last.scrollIntoViewIfNeeded();

      await expect(last).toBeInViewport({ ratio: 1 });
      await expect(skip(page)).toBeInViewport({ ratio: 1 });
      expect(
        (await page.locator(CARD).boundingBox())?.y ?? -1,
      ).toBeGreaterThanOrEqual(0);
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("three described choices do not scroll, and the card keeps its height", async ({
    page,
  }) => {
    await openCard(page, 3);

    const metrics = await scrollBoxMetrics(page);
    expect(metrics.scrollHeight).toBe(metrics.clientHeight);
    // Measured with the request card, which draws the same list in a scroll box.
    expect(Math.abs((await cardHeight(page)) - 292)).toBeLessThanOrEqual(2);
  });
});
