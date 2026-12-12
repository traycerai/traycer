import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The list of workers a bot's workers chip opens names each worker and what
// it is doing. What it is doing was cut off with an ellipsis and the rest held in a
// tooltip, which a touch screen cannot open: on touch it now wraps. With a
// mouse it stays one truncated line with its tooltip. The line's wrapping is
// the claim, so a real browser, with touch on or off (`pointer: coarse`).

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const DOING_START = "Running the full integration suite";

async function openList(page: Page): Promise<Locator> {
  await page.goto(fixture("courier-working-line"));
  const doing = page.getByText(DOING_START);
  await expect(doing).toBeVisible();
  await nextFrames(page, 3);
  return doing;
}

function isCut(target: Locator): Promise<boolean> {
  return target.evaluate((node) => node.scrollWidth > node.clientWidth);
}

async function heightOf(target: Locator): Promise<number> {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found.height;
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("what an agent is doing wraps instead of being cut off", async ({
      page,
    }) => {
      const doing = await openList(page);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix12-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 340, width, height: 300 },
        });
      }

      expect(await isCut(doing)).toBe(false);
      // More than one line of 12px text.
      expect(await heightOf(doing)).toBeGreaterThan(24);
    });
  });
}

test.describe("narrow window with a mouse", () => {
  test.use({ viewport: { width: 390, height: 640 } });

  test("what an agent is doing stays one truncated line", async ({ page }) => {
    const doing = await openList(page);

    expect(await isCut(doing)).toBe(true);
    expect(await heightOf(doing)).toBeLessThanOrEqual(20);
  });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("what an agent is doing keeps its one line", async ({ page }) => {
    const doing = await openList(page);

    expect(await heightOf(doing)).toBeLessThanOrEqual(20);
  });
});
