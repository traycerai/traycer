import { expect, test } from "@playwright/test";
import { THEME_PRESETS, type ThemePreset } from "../src/lib/theme-presets";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __setRaisedPreset: (preset: ThemePreset) => void;
  }
}

test("dark menus stand above a dialog in every built-in theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.getByRole("combobox", { name: "Notification level" }).click();
  const dialog = page.locator('[data-slot="dialog-content"]');
  const menu = page.locator('[data-slot="select-content"]');
  await expect(menu).toBeVisible();
  for (const { id } of THEME_PRESETS) {
    await page.evaluate((preset) => window.__setRaisedPreset(preset), id);
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    await nextFrames(page, 2);
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const dialog = document.querySelector(
              '[data-slot="dialog-content"]',
            );
            const menu = document.querySelector('[data-slot="select-content"]');
            if (
              !(dialog instanceof HTMLElement) ||
              !(menu instanceof HTMLElement)
            )
              throw new Error("Missing surfaces");
            return (
              getComputedStyle(dialog).backgroundColor !==
              getComputedStyle(menu).backgroundColor
            );
          }),
        { message: id },
      )
      .toBe(true);
    if (id === "traycer-green" || id === "everforest") {
      await page.screenshot({
        path: test.info().outputPath(`dialog-menu-${id}.png`),
      });
    }
  }
  await expect(dialog).toBeVisible();
});
