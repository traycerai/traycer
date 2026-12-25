import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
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
