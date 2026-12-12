import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The line over a thread: the thread's bot (a button that opens the bot's
// chat), the thread's title, and at its right end the Detailed view eye. A bot
// named by its generated title can be long: its name truncates, capped at half
// the row, and the eye stays on the screen with the title keeping room. A wide
// tile with a normal name draws the eye at the row's right end. Widths are the
// claim, so a real browser.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const HEADER = '[data-testid="courier-thread-header"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';
/** The row's horizontal padding (`px-4`). */
const ROW_PADDING_PX = 16;

async function openHeader(
  page: Page,
  name: "long" | "short",
  extra: string,
): Promise<void> {
  await page.goto(`${fixture("courier-thread-header")}?name=${name}${extra}`);
  await expect(page.locator(HEADER)).toBeVisible();
  await expect(page.locator(HEADER).locator(EYE)).toBeVisible();
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

function botButton(page: Page): Locator {
  return page.locator(HEADER).getByRole("button", { name: /^Open / });
}

function titleOf(page: Page): Locator {
  return page.locator(HEADER).locator("b");
}

/** Whether the element's text is cut by an ellipsis. */
function isTruncated(target: Locator): Promise<boolean> {
  return target.evaluate((node) => node.scrollWidth > node.clientWidth);
}

/** The eye (or pill) sits inside the row, on screen, right of the title. */
async function expectEyeInRow(page: Page, width: number): Promise<void> {
  const header = await box(page.locator(HEADER));
  const eye = await box(page.locator(HEADER).locator(EYE));
  const title = await box(titleOf(page));
  expect(eye.x).toBeGreaterThanOrEqual(title.x + title.width - 0.5);
  expect(eye.x + eye.width).toBeLessThanOrEqual(
    Math.min(header.x + header.width, width) + 0.5,
  );
  expect(eye.y).toBeGreaterThanOrEqual(header.y - 0.5);
  expect(eye.y + eye.height).toBeLessThanOrEqual(
    header.y + header.height + 0.5,
  );
  await expect(page.getByTestId("courier-thread-follow")).toHaveCount(0);
  await expect(page.getByTestId("courier-thread-more")).toHaveCount(0);
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("a long bot name truncates and the eye stays on screen", async ({
      page,
    }) => {
      await openHeader(page, "long", "");
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix3-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 120 },
        });
      }

      await expectEyeInRow(page, width);
      const header = await box(page.locator(HEADER));
      const bot = await box(botButton(page));
      // The bot's name is cut, to no more than half the row.
      expect(bot.width).toBeLessThanOrEqual(header.width / 2 + 1);
      expect(await isTruncated(botButton(page).locator("span.truncate"))).toBe(
        true,
      );
      // The thread's title keeps room.
      expect((await box(titleOf(page))).width).toBeGreaterThan(40);
    });

    test("the pill in Detailed view fits the row with a long bot name", async ({
      page,
    }) => {
      await openHeader(page, "long", "&detailed=1");

      await expect(page.locator(HEADER).locator(EYE)).toContainText(
        "Detailed view",
      );
      await expectEyeInRow(page, width);
      const header = await box(page.locator(HEADER));
      const bot = await box(botButton(page));
      expect(bot.width).toBeLessThanOrEqual(header.width / 2 + 1);
      expect((await box(titleOf(page))).width).toBeGreaterThan(40);
    });
  });
}

/** In a header 240px wide the pill is the round eye, pressed, with no words. */
async function expectRoundPillInRow(page: Page): Promise<void> {
  const pill = page.locator(HEADER).locator(EYE);
  await expect(pill).toHaveAttribute("aria-label", "Leave detailed view");
  await expect(pill).toHaveAttribute("aria-pressed", "true");
  await expect(pill.getByText("Detailed view")).toBeHidden();
  const header = await box(page.locator(HEADER));
  const pillBox = await box(pill);
  expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(
    header.x + header.width + 0.5,
  );
  expect(Math.abs(pillBox.width - 30)).toBeLessThanOrEqual(2);
  expect((await box(titleOf(page))).width).toBeGreaterThan(0);
  await expect(botButton(page)).toBeVisible();
}

for (const [label, viewport, touch] of [
  ["desktop", { width: 1280, height: 800 }, false],
  ["phone 390", { width: 390, height: 640 }, true],
] as const) {
  test.describe(`a 240px header on ${label}`, () => {
    test.use({ viewport, isMobile: touch, hasTouch: touch });

    test("the pill is the round eye, and the row keeps its title and bot", async ({
      page,
    }) => {
      await openHeader(page, "long", "&detailed=1&width=240");
      await expectRoundPillInRow(page);
    });

    test("the pill stays in the row at a root font size of 20px", async ({
      page,
    }) => {
      await openHeader(page, "long", "&detailed=1&width=240");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "20px";
      });
      await nextFrames(page, 3);

      const header = await box(page.locator(HEADER));
      const pill = await box(page.locator(HEADER).locator(EYE));
      expect(pill.x + pill.width).toBeLessThanOrEqual(
        header.x + header.width + 0.5,
      );
    });
  });
}

test.describe("phone 390 without a width", () => {
  test.use({
    viewport: { width: 390, height: 640 },
    isMobile: true,
    hasTouch: true,
  });

  test("the pill still shows its words", async ({ page }) => {
    await openHeader(page, "long", "&detailed=1");
    await expect(
      page.locator(HEADER).locator(EYE).getByText("Detailed view"),
    ).toBeVisible();
  });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the eye sits at the row's right end", async ({ page }) => {
    await openHeader(page, "short", "");

    await expectEyeInRow(page, 1280);
    const header = await box(page.locator(HEADER));
    const eye = await box(page.locator(HEADER).locator(EYE));
    expect(
      Math.abs(eye.x + eye.width - (header.x + header.width - ROW_PADDING_PX)),
    ).toBeLessThanOrEqual(2);
  });

  test("the pill sits at the row's right end too", async ({ page }) => {
    await openHeader(page, "short", "&detailed=1");

    const header = await box(page.locator(HEADER));
    const eye = await box(page.locator(HEADER).locator(EYE));
    expect(
      Math.abs(eye.x + eye.width - (header.x + header.width - ROW_PADDING_PX)),
    ).toBeLessThanOrEqual(2);
  });

  test("the row is as tall with the eye as with the pill", async ({ page }) => {
    await openHeader(page, "short", "");
    const withEye = (await box(page.locator(HEADER))).height;
    await openHeader(page, "short", "&detailed=1");
    const withPill = (await box(page.locator(HEADER))).height;

    expect(Math.abs(withEye - withPill)).toBeLessThanOrEqual(1);
  });
});
