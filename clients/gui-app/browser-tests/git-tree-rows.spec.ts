import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test("the Git tree keeps status, name and coloured counts in their own columns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const dark of [false, true]) {
    await page.goto(`${fixture("git-tree-rows")}?dark=${dark ? "1" : "0"}`);
    const row = page.locator('[data-item-path="src/retry.ts"]');
    await expect(row).toBeVisible();
    await nextFrames(page, 2);
    const status = row.locator('[data-item-section="git"]');
    const name = row.locator('[data-item-section="content"]');
    const stats = row.locator('[data-item-section="decoration"]');
    const statusBox = await status.boundingBox();
    const nameBox = await name.boundingBox();
    const statsBox = await stats.boundingBox();
    if (statusBox === null || nameBox === null || statsBox === null)
      throw new Error("Missing Git row boxes");
    expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(nameBox.x);
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(statsBox.x + 1);
    await expect(stats).toContainText("+2 -1");
    const colors = await stats
      .locator("span span")
      .evaluateAll((parts) =>
        parts.map((part) => getComputedStyle(part).color),
      );
    expect(new Set(colors).size).toBeGreaterThan(1);
    await page.screenshot({
      path: test.info().outputPath(`git-tree-${dark ? "dark" : "light"}.png`),
    });
  }
});
