import { expect, test, type Page } from "@playwright/test";

import { waitForFiniteAnimations } from "./support/layout-editor/waits.ts";
import { fixture } from "./support/fixtures.ts";

// A sandbox's own usage detail, opened from its card in the task's Usage
// dialog. Stacked (the phone's sheet) the chosen sandbox's numbers come before
// the list of the task's sandboxes, so the person who tapped a sandbox does
// not scroll past the list to see it; in the wide, two-column layout the list
// is the left column and the detail the right, side by side as before. The
// fixture is `sandbox-usage-flow`: two sandboxes, opened from their cards; the detail
// is located by its heading, "Alpha".

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const DETAIL = "Alpha";

async function openDetail(page: Page): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      if (url.port === "9") await route.abort();
      else await route.continue();
    } else await route.abort();
  });
  await page.goto(fixture("sandbox-usage-flow"));
  const selection = page
    .getByTestId("card-alpha")
    .getByRole("button", { name: "View usage for Alpha" });
  await expect(selection).toBeVisible();
  await selection.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: DETAIL, exact: true }),
  ).toBeVisible();
  // The dialog zooms in from 95%: measure it at rest, not mid-zoom.
  await waitForFiniteAnimations(page);
}

async function positions(page: Page) {
  const dialog = page.getByRole("dialog");
  const list = await dialog
    .getByRole("heading", { name: "Sandboxes in this task" })
    .boundingBox();
  const detail = await dialog
    .getByRole("heading", { name: DETAIL, exact: true })
    .boundingBox();
  if (list === null || detail === null) throw new Error("no boxes");
  return { list, detail };
}

for (const width of [360, 390] as const) {
  test.describe(`phone sheet, ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the chosen sandbox's numbers come before the list of sandboxes", async ({
      page,
    }) => {
      await openDetail(page);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix13-${SIDE}-${String(width)}.png`,
        });
      }

      const { list, detail } = await positions(page);
      expect(detail.y).toBeLessThan(list.y);
    });
  });
}

test.describe("wide dialog", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the list is the left column and the detail the right, at the top of the same row", async ({
    page,
  }) => {
    await openDetail(page);

    const { list, detail } = await positions(page);
    expect(list.x).toBeLessThan(detail.x);
    expect(Math.abs(list.y - detail.y)).toBeLessThanOrEqual(24);
  });
});
