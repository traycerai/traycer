import { test, expect } from "@playwright/test";
import { fixture, settledLayer } from "./support/fixtures";

test.use({ deviceScaleFactor: 2, colorScheme: "light" });
for (const width of [1280, 390]) {
  test(
    "chooses threads by keyboard without horizontal scrolling at " + width,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await page.goto(fixture("move-dialog") + "?threads");
      const dialog = await settledLayer(
        page,
        page.getByRole("dialog", { name: "Move bot" }),
      );
      const first = dialog.getByRole("checkbox", { name: "Release checklist" });
      await expect(first).not.toBeChecked({ timeout: 2000 });
      await page.screenshot({ path: testInfo.outputPath("choose.png") });
      await first.focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Space");
      await expect(
        dialog.getByRole("button", { name: "Move bot and 2 threads" }),
      ).toBeEnabled();
      await expect(
        dialog.getByRole("button", { name: "Move bot and 2 threads" }),
      ).toBeInViewport();
      await dialog
        .getByRole("button", { name: "Change" })
        .last()
        .scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("selected.png") });
      await dialog.getByRole("button", { name: /archived/ }).press("Enter");
      await expect(dialog.getByRole("checkbox")).toHaveCount(44);
      await dialog.getByRole("checkbox").last().focus();
      expect(
        await dialog.evaluate((d) => d.scrollWidth - d.clientWidth),
      ).toBeLessThanOrEqual(1);
      await dialog.getByRole("button", { name: /archived/ }).press("Enter");
      await dialog
        .getByRole("button", { name: "Move bot and 2 threads" })
        .press("Enter");
      await settledLayer(page, page.getByText("Moving", { exact: true }));
      await page.screenshot({ path: testInfo.outputPath("moving.png") });
      await page.evaluate(() =>
        window.dispatchEvent(new Event("move-finished")),
      );
      await settledLayer(page, page.getByRole("button", { name: "Try again" }));
      await page.screenshot({ path: testInfo.outputPath("partial.png") });
      await page.getByRole("button", { name: "Try again" }).press("Enter");
      await expect(page.getByText("Moved", { exact: true })).toHaveCount(3);
    },
  );
}
