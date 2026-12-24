import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __tileStripMenuProbe: {
      survivors: () => string[];
      split: () => { axis: "horizontal" | "vertical"; leading: boolean } | null;
    };
  }
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

// Measured from the real production menu and fixture at parent 20cc79e25d,
// with a middle tab in free space. Coordinates are relative to the menu top.
const PARENT = { closeY: 153, splitUpBottomY: 142, closeRightCentreY: 223 };

async function openMenu(page: Page, kind: string): Promise<string[]> {
  await page.goto(
    `${fixture("canvas-tab-strip-overflow")}?tabs=3&kind=${kind}`,
  );
  const tabs = page.locator('[data-testid="tab-strip"] [role="tab"]');
  await expect(tabs).toHaveCount(3);
  await nextFrames(page, 3);
  const ids = await page.evaluate(() =>
    window.__tileStripMenuProbe.survivors(),
  );
  await tabs.nth(1).click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await nextFrames(page, 30);
  return ids;
}

async function clickOldPosition(page: Page, y: number): Promise<void> {
  const box = await page.getByRole("menu").boundingBox();
  if (box === null) throw new Error("Menu did not lay out");
  await page.mouse.click(box.x + 30, box.y + y);
}

for (const kind of ["diff", "chat"] as const) {
  test(`${kind}: first close never rises above the parent position`, async ({
    page,
  }) => {
    await openMenu(page, kind);
    const menu = await page.getByRole("menu").boundingBox();
    const close = await page
      .getByRole("menuitem", { name: "Close", exact: true })
      .boundingBox();
    if (menu === null || close === null)
      throw new Error("Menu did not lay out");
    expect(close.y - menu.y).toBeGreaterThanOrEqual(PARENT.closeY);
    await page.screenshot({ path: test.info().outputPath(`new-${kind}.png`) });
  });

  test(`${kind}: clicking the old Split up position preserves all tabs`, async ({
    page,
  }) => {
    const ids = await openMenu(page, kind);
    await clickOldPosition(page, PARENT.splitUpBottomY);
    await expect
      .poll(() => page.evaluate(() => window.__tileStripMenuProbe.survivors()))
      .toEqual(ids);
  });

  test(`${kind}: clicking the old Close to the right position preserves left and current tabs`, async ({
    page,
  }) => {
    const ids = await openMenu(page, kind);
    await clickOldPosition(page, PARENT.closeRightCentreY);
    await expect
      .poll(() => page.evaluate(() => window.__tileStripMenuProbe.survivors()))
      .toEqual(ids.slice(0, 2));
  });
}

for (const [label, axis, leading] of [
  ["Split right", "horizontal", false],
  ["Split down", "vertical", false],
  ["Split left", "horizontal", true],
  ["Split up", "vertical", true],
] as const) {
  test(`${label} reaches the selected tab without closing any tabs`, async ({
    page,
  }) => {
    const ids = await openMenu(page, "diff");
    await page.getByRole("menuitem", { name: label }).click();
    expect(
      await page.evaluate(() => window.__tileStripMenuProbe.split()),
    ).toEqual({ axis, leading });
    expect(
      await page.evaluate(() => window.__tileStripMenuProbe.survivors()),
    ).toEqual(ids);
    await expect(
      page.locator('[data-testid="tab-strip"] [role="tab"]'),
    ).toHaveCount(2);
  });
}
