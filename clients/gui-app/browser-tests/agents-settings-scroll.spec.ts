import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// SETTINGS > AGENTS, IN REAL CHROME: the wheel reaches the guide's last line.
//
// The fixture mounts the REAL panel over a host whose guide is longer than the
// window. The panel body clips whatever the guide does not scroll itself, and
// only real layout and a real wheel show that.

const QUERY =
  "settings=1&pane=full&panel=agents&account=1&hosts=1&readings=both";
const BODY = "[data-settings-panel-body]";

test.use({ viewport: { width: 900, height: 600 } });

test.beforeEach(async ({ page }) => {
  await page.goto(`${fixture("layout-editor-canvas")}?${QUERY}`);
  await page.waitForFunction("window.__layoutCanvasProbe?.ready === true");
});

/** Wheels over the panel body until `target` is wholly inside it. */
async function wheelTo(page: Page, target: Locator): Promise<void> {
  const body = page.locator(BODY);
  const { x, y } = await centreOf(body);
  await page.mouse.move(x, y);
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 400);
      await nextFrames(page, 2);
      if ((await target.count()) === 0) return false;
      const box = await target.boundingBox();
      const frame = await body.boundingBox();
      return (
        box !== null &&
        frame !== null &&
        box.y >= frame.y &&
        box.y + box.height <= frame.y + frame.height
      );
    })
    .toBe(true);
}

test("the selection guide scrolls to its last line under its caption", async ({
  page,
}) => {
  const line = (text: string) =>
    page.locator(".cm-line").filter({ hasText: new RegExp(`^${text}$`) });
  await expect(line("Guide line 1")).toBeVisible();
  await wheelTo(page, line("Guide line 120"));
  await expect(page.getByTestId("agents-guide-caption")).toBeInViewport();
});
