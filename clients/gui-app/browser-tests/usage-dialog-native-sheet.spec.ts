import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { waitForFiniteAnimations } from "./support/layout-editor/waits.ts";

// The installed app caps every `[data-slot="dialog-content"]` at
// min(100% - 2rem, the safe width, 32rem) in unlayered CSS, which beat a
// usage dialog's own phone-sheet width and left the sheet flush left and short
// of the right edge. Below 28rem a dialog carrying `data-phone-sheet` is now
// exempt from the cap, so the sheet spans the phone's width as it does in a
// browser; an ordinary centred dialog keeps the cap, and at 28rem and wider
// the usage dialog is capped again.
//
// That stylesheet loads only in the app's bundle, so the fixture
// (`sandbox-usage-flow.tsx?native=1`) reads its dialog rules from the file and
// adopts them as the app does. What is tested is their effect on the dialogs
// the product draws.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const REM_PX = 16;

async function openNative(page: Page): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      if (url.port === "9") await route.abort();
      else await route.continue();
    } else await route.abort();
  });
  await page.goto(`${fixture("sandbox-usage-flow")}?native=1`);
  await expect(page.getByTestId("open-usage")).toBeVisible();
  await nextFrames(page, 3);
}

async function widthOf(page: Page, testId: string) {
  const dialog = page.getByTestId(testId);
  await expect(dialog).toBeVisible();
  // The dialog zooms in from 95%: measure it at rest, not mid-zoom.
  await waitForFiniteAnimations(page);
  const box = await dialog.boundingBox();
  if (box === null) throw new Error(`${testId} has no box`);
  return box;
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the task's Usage sheet spans the width of the phone", async ({
      page,
    }) => {
      await openNative(page);
      await page.getByTestId("open-usage").click();

      const box = await widthOf(page, "epic-usage-dialog");
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix6-${SIDE}-${String(width)}.png`,
        });
      }
      expect(box.x).toBeCloseTo(0, 0);
      expect(box.width).toBeCloseTo(width, 0);
    });

    test("an ordinary centred dialog is still capped", async ({ page }) => {
      await openNative(page);
      await page.getByTestId("open-plain").click();

      const box = await widthOf(page, "plain-dialog");
      expect(box.width).toBeLessThanOrEqual(width - 2 * REM_PX + 1);
      expect(box.x).toBeGreaterThanOrEqual(REM_PX - 1);
    });
  });
}

test.describe("600 wide", () => {
  test.use({ viewport: { width: 600, height: 800 } });

  test("the usage dialog is capped again, as any dialog is", async ({
    page,
  }) => {
    await openNative(page);
    await page.getByTestId("open-usage").click();

    const box = await widthOf(page, "epic-usage-dialog");
    expect(box.width).toBeLessThanOrEqual(32 * REM_PX + 1);
    expect(box.width).toBeLessThan(600 - 2 * REM_PX);
  });
});
