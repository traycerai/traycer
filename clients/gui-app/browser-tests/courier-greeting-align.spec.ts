import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A new bot keeps its greeting above its first message (fixture
// `src/__tests__/browser/courier-greeting-align.tsx`: the real list in the
// courier skin under the real `ChatGreetingHeader`, with the greeting recorded
// in the real store). The greeting's bubble starts where the bot's ordinary
// bubbles start and is no wider than their cap, on a desktop and a phone. Real
// boxes, so a real browser.

const SHOTS_DIR = process.env.GREETING_ALIGN_SHOTS_DIR;
const SIDE = process.env.GREETING_ALIGN_SIDE ?? "after";
const TOLERANCE = 0.5;

async function openFixture(page: Page, group: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-greeting-align")}${group ? "?group=1" : ""}`,
  );
  await expect(page.getByTestId("chat-greeting-intro")).toBeVisible();
  await expect(
    page.locator("[data-message-id] [data-courier-bubble]"),
  ).toHaveCount(1);
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

/** The greeting's bubble, which a group chat draws inside the bot's face column. */
function greetingBubble(page: Page): Locator {
  return page.locator(
    '[data-testid="chat-greeting-intro"] [data-courier-bubble]',
  );
}

function ordinaryBubble(page: Page): Locator {
  return page.locator("[data-message-id] [data-courier-bubble]");
}

async function expectAligned(
  page: Page,
  name: string,
  group: boolean,
): Promise<void> {
  await openFixture(page, group);
  const greeting = await box(greetingBubble(page));
  const ordinary = await box(ordinaryBubble(page));
  if (SHOTS_DIR !== undefined) {
    await page.screenshot({
      path: `${SHOTS_DIR}/greeting-${SIDE}-${name}.png`,
    });
  }
  expect(Math.abs(greeting.x - ordinary.x)).toBeLessThanOrEqual(TOLERANCE);
  expect(greeting.width).toBeLessThanOrEqual(ordinary.width + TOLERANCE);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the greeting starts where the bot's other bubbles start and is no wider", async ({
    page,
  }) => {
    await expectAligned(page, "desktop", false);
  });
});

test.describe("phone 390 wide", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("the greeting starts where the bot's other bubbles start and is no wider", async ({
    page,
  }) => {
    await expectAligned(page, "390", false);
  });
});

/** In a chat another person writes in, the greeting sits beside the bot's mascot. */
async function expectGroupGreeting(page: Page, name: string): Promise<void> {
  await expectAligned(page, `${name}-group`, true);
  const greeting = await box(greetingBubble(page));
  const mascot = await box(
    page.locator(
      '[data-testid="chat-greeting-intro"] [data-testid^="bot-mascot-"]',
    ),
  );
  expect(mascot.x + mascot.width).toBeLessThanOrEqual(greeting.x);
  expect(Math.abs(mascot.y - greeting.y)).toBeLessThanOrEqual(greeting.height);
}

test.describe("group chat", () => {
  test.describe("desktop", () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test("the greeting starts where the bot's other bubbles start, beside the mascot", async ({
      page,
    }) => {
      await expectGroupGreeting(page, "desktop");
    });
  });

  test.describe("phone 390 wide", () => {
    test.use({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the greeting starts where the bot's other bubbles start, beside the mascot", async ({
      page,
    }) => {
      await expectGroupGreeting(page, "390");
    });
  });
});
