import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A thread's chip under a bubble ends with a line naming who wrote last, what,
// and when. The writer's name never shrank, so a bot named by its generated
// title pushed the line past the chip's border on a phone. It now truncates
// at half the line. A normal name keeps its natural width. Widths are the
// claim, so a real browser.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const CHIP = '[data-testid="courier-thread-chip"]';

// Keep 12-hour AM/PM clock formatting deterministic regardless of host locale.
test.use({ locale: "en-US" });

async function openChip(page: Page, name: "long" | "short"): Promise<void> {
  // Keep the January fixture's date in the same year as the clock.
  await page.clock.setFixedTime(new Date("2026-07-01T12:00:00Z"));
  await page.goto(`${fixture("courier-thread-chip")}?name=${name}`);
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(
    page.locator(CHIP).getByText("The rollout plan looks right"),
  ).toBeAttached();
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("a long bot name truncates and the line stays inside the chip", async ({
      page,
    }) => {
      await openChip(page, "long");
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix10-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 140 },
        });
      }

      const chip = await box(page.locator(CHIP));
      const name = page.locator(CHIP).locator("b");
      const nameBox = await box(name);
      const time = await box(
        page.locator(CHIP).getByText(/\d{1,2}:\d{2}\s?(AM|PM)/u),
      );
      expect(chip.x + chip.width).toBeLessThanOrEqual(width);
      // The writer's name is cut, to no more than half the line, and the time
      // at the line's end is still inside the chip's border.
      expect(
        await name.evaluate((node) => node.scrollWidth > node.clientWidth),
      ).toBe(true);
      expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(
        chip.x + chip.width,
      );
      expect(time.x + time.width).toBeLessThanOrEqual(chip.x + chip.width);
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a normal bot name keeps its natural width", async ({ page }) => {
    await openChip(page, "short");

    const chip = await box(page.locator(CHIP));
    const name = await box(page.locator(CHIP).locator("b"));
    // Measured before the name could shrink: its natural width, in a chip
    // as wide as its content.
    expect(Math.abs(name.width - 79.5)).toBeLessThanOrEqual(2);
    expect(Math.abs(chip.width - 420.4)).toBeLessThanOrEqual(2);
  });
});
