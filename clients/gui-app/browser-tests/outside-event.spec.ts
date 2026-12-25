import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

const SHOTS_DIR = process.env.OUTSIDE_EVENT_SHOTS_DIR;
const WIDTHS = [390, 1152] as const;

async function saveShot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name), fullPage: true });
}

async function open(page: Page, width: number, query: string): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`${fixture("outside-event")}?${query}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function pageWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

for (const scene of ["incident", "worker"] as const) {
  for (const detailed of ["0", "1"] as const) {
    test(`${scene}, detailed=${detailed}: the event's card fits its column`, async ({
      page,
    }) => {
      for (const width of WIDTHS) {
        await open(page, width, `scene=${scene}&detailed=${detailed}`);
        const card = page.getByTestId("external-event");
        await expect(card).toBeVisible();
        await nextFrames(page, 2);

        const box = await card.evaluate((element) => {
          const column = element.closest("[data-user-message-display]");
          if (column === null) throw new Error("Missing message column");
          const bounds = element.getBoundingClientRect();
          return {
            left: bounds.left,
            columnLeft: column.getBoundingClientRect().left,
            width: bounds.width,
            overflow: element.scrollWidth - element.clientWidth,
          };
        });
        expect(Math.abs(box.left - box.columnLeft)).toBeLessThanOrEqual(0.5);
        expect(box.width).toBeLessThanOrEqual(640);
        expect(box.overflow).toBeLessThanOrEqual(0);
        expect(await pageWidth(page)).toBeLessThanOrEqual(width);

        const title = await card
          .getByText(/^TypeError/)
          .evaluate((element) => ({
            height: element.getBoundingClientRect().height,
            lineHeight: parseFloat(getComputedStyle(element).lineHeight),
            textOverflow: getComputedStyle(element).textOverflow,
            cut: element.scrollWidth > element.clientWidth,
          }));
        expect(title.height).toBeLessThan(title.lineHeight * 1.5);
        expect(title.textOverflow).toBe("ellipsis");
        if (width === 390) expect(title.cut).toBe(true);

        const link = card.getByRole("button", { name: "Open in Sentry" });
        const cardBox = await card.boundingBox();
        const linkBox = await link.boundingBox();
        if (cardBox === null || linkBox === null)
          throw new Error("Missing card or button box");
        expect(linkBox.x).toBeGreaterThanOrEqual(cardBox.x);
        expect(linkBox.y).toBeGreaterThanOrEqual(cardBox.y);
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(
          cardBox.x + cardBox.width,
        );
        expect(linkBox.y + linkBox.height).toBeLessThanOrEqual(
          cardBox.y + cardBox.height,
        );
        if (width === 390) expect(linkBox.height).toBeGreaterThanOrEqual(44);

        await saveShot(page, `${scene}-${detailed}-${String(width)}.png`);
      }
    });
  }
}

test("the line of several events is cut where it doesn't fit", async ({
  page,
}) => {
  await open(page, 200, "scene=missed&detailed=0");
  const words = await page
    .getByRole("button", { name: /^4 issues/ })
    .getByText(/^4 issues/)
    .evaluate((element) => ({
      textOverflow: getComputedStyle(element).textOverflow,
      cut: element.scrollWidth > element.clientWidth,
    }));
  expect(words).toEqual({ textOverflow: "ellipsis", cut: true });
});

test("several events stand as one line that opens on a press", async ({
  page,
}) => {
  for (const width of WIDTHS) {
    await open(page, width, "scene=missed&detailed=0");
    const line = page.getByRole("button", { name: /^4 issues/ });
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await nextFrames(page, 2);

    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await saveShot(page, `missed-closed-${String(width)}.png`);

    await line.click();
    await expect(line).toHaveAttribute("aria-expanded", "true");
    const links = page.getByRole("link");
    await expect(links).toHaveCount(4);
    await expect(page.locator("p").filter({ has: links })).toHaveCount(4);
    const last = page.getByText(/CHECKOUT-45/);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await expect(
      page.getByRole("button", { name: /^Show (more|less)$/ }),
    ).toHaveCount(0);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await saveShot(page, `missed-open-${String(width)}.png`);
  }
});

test("the trigger's row stands in the card, and a press pauses it", async ({
  page,
}) => {
  const line = "All projects · Issue created · All levels";
  for (const width of WIDTHS) {
    await open(page, width, "scene=incident&detailed=0");
    const card = page.getByTestId("external-event");
    const pause = card.getByRole("button", { name: "Pause" });
    await expect(pause).toBeVisible();
    await expect(card.getByText(`Trigger · ${line}`)).toBeVisible();
    await nextFrames(page, 2);

    const cardBox = await card.boundingBox();
    const buttonBox = await pause.boundingBox();
    if (cardBox === null || buttonBox === null)
      throw new Error("Missing card or button box");
    expect(buttonBox.x).toBeGreaterThanOrEqual(cardBox.x);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(
      cardBox.x + cardBox.width,
    );
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(
      cardBox.y + cardBox.height,
    );
    if (width === 390) expect(buttonBox.height).toBeGreaterThanOrEqual(44);
    expect(
      await card.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);

    await pause.click();
    await expect(card.getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(card.getByText(`Trigger paused · ${line}`)).toBeVisible();
    await saveShot(page, `paused-${String(width)}.png`);
  }
});

test("a worker's chat draws no trigger row on the card", async ({ page }) => {
  await open(page, 1152, "scene=worker&detailed=0");
  const card = page.getByTestId("external-event");
  await expect(card).toBeVisible();
  await nextFrames(page, 2);
  await expect(card.getByText(/^Trigger/)).toHaveCount(0);
  await expect(
    card.getByRole("button", { name: /^(Pause|Resume)$/ }),
  ).toHaveCount(0);
});

const BUSY_DAY_DIVIDERS = [
  "Sentry · API-118",
  "Sentry · CHECKOUT-42",
  "Sentry · PAYMENTS-9",
  "Sentry · API-121",
];
const BUSY_DAY_QUESTION = "Which of these is worst?";
const BUSY_DAY_REPLY = "CHECKOUT-42. 96 people couldn’t pay today.";

async function top(locator: Locator): Promise<number> {
  return (await boxOf(locator)).y;
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Missing box");
  return box;
}

for (const theme of ["dark", "light"] as const) {
  test(`a day of issues folds, and one opens in place, ${theme}`, async ({
    page,
  }) => {
    for (const width of WIDTHS) {
      await open(page, width, `scene=busy-day&theme=${theme}`);
      const dividers = page.getByTestId("outside-fold");
      await expect(dividers).toHaveText(BUSY_DAY_DIVIDERS);
      await expect(page.getByTestId("external-event")).toHaveCount(0);
      const question = page.getByText(BUSY_DAY_QUESTION);
      const reply = page.getByText(BUSY_DAY_REPLY);
      await expect(question).toBeVisible();
      await expect(reply).toBeVisible();
      await nextFrames(page, 2);
      expect(await top(question)).toBeGreaterThan(await top(dividers.nth(3)));
      expect(await top(reply)).toBeGreaterThan(await top(question));
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      await saveShot(page, `busy-day-${theme}-${String(width)}.png`);

      const toggles = dividers.getByRole("button");
      await toggles.nth(1).click();
      await expect(toggles.nth(1)).toHaveAttribute("aria-expanded", "true");
      for (const closed of [0, 2, 3]) {
        await expect(toggles.nth(closed)).toHaveAttribute(
          "aria-expanded",
          "false",
        );
      }
      const card = page.getByTestId("external-event");
      await expect(card).toHaveCount(1);
      const answer = page.getByText(/^Carts with a removed coupon/);
      await expect(answer).toBeVisible();
      await nextFrames(page, 2);
      const toggleBox = await boxOf(toggles.nth(1));
      const cardBox = await boxOf(card);
      const answerBox = await boxOf(answer);
      const nextTop = await top(dividers.nth(2));
      expect(
        cardBox.y - (toggleBox.y + toggleBox.height),
      ).toBeGreaterThanOrEqual(8);
      expect(answerBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
      expect(answerBox.y + answerBox.height).toBeLessThanOrEqual(nextTop);
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      await saveShot(page, `busy-day-open-${theme}-${String(width)}.png`);

      await toggles.nth(1).click();
      await expect(toggles.nth(1)).toHaveAttribute("aria-expanded", "false");
      await expect(card).toHaveCount(0);
    }
  });
}

test("the Detailed view folds no issue", async ({ page }) => {
  for (const width of WIDTHS) {
    await open(page, width, "scene=busy-day&detailed=1");
    await expect(page.getByTestId("external-event")).toHaveCount(4);
    await expect(page.getByTestId("outside-fold")).toHaveCount(0);
  }
});
