import { expect, test } from "@playwright/test";

import { fixture, pinFixtureDate } from "./support/fixtures";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

test("wide reports scroll inside the reply and compact tables fit", async ({
  page,
}) => {
  await page.goto(`${fixture("courier-bubble-line-room")}?scene=tables`);
  const bubble = page.locator("[data-courier-bubble]").filter({
    hasText: "traycer-internal#14045",
  });
  const tables = bubble.locator(".traycer-md-table-wrap");
  await expect(tables).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const report = tables.first();
  const summary = tables.last();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(report).toHaveCSS("mask-image", /linear-gradient/);
    await expect(summary).toHaveCSS("mask-image", "none");
    for (const name of ["traycer-internal#14045", "traycer-internal#14050"]) {
      const link = report.getByRole("link", { name });
      await expect(link).toHaveCSS("white-space", "nowrap");
      expect(await link.evaluate((el) => el.getClientRects().length)).toBe(1);
    }
    const prose = report.getByRole("link", {
      name: "Darwin census and Linux smoke passed",
    });
    expect(
      await prose.evaluate((el) => el.getClientRects().length),
    ).toBeGreaterThan(1);
    expect(
      await report.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeGreaterThan(0);
    expect(
      await summary.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBe(0);
    expect(
      await bubble.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
});
