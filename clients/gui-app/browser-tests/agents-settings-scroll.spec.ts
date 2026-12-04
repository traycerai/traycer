import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// SETTINGS > AGENTS, IN REAL CHROME: the wheel reaches the end of both tabs.
//
// The fixture mounts the REAL panel over a host whose guide and definitions
// are longer than the window. The panel body clips whatever its tabs do not
// scroll themselves, and only real layout and a real wheel show that.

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

test("the selection guide scrolls to its last line under its tabs", async ({
  page,
}) => {
  const line = (text: string) =>
    page.locator(".cm-line").filter({ hasText: new RegExp(`^${text}$`) });
  await expect(line("Guide line 1")).toBeVisible();
  await wheelTo(page, line("Guide line 120"));
  await expect(page.getByTestId("agents-tab-guide")).toBeInViewport();
});

test("the definitions scroll to the last one under their tabs", async ({
  page,
}) => {
  await page.getByTestId("agents-tab-definitions").click();
  const heading = (name: string) =>
    page.getByRole("heading", { name, exact: true });
  await expect(heading("definition-1")).toBeVisible();
  await wheelTo(page, heading("definition-12"));
  await expect(page.getByTestId("agents-tab-definitions")).toBeInViewport();
});
