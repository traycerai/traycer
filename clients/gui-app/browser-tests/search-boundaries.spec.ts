import { expect, test } from "@playwright/test";
import type { ThemePreset } from "../src/lib/theme-presets";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __setSearchTheme: (preset: ThemePreset, mode: "light" | "dark") => void;
  }
}

test("searches keep a resting edge and keyboard focus, including forced colors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto(fixture("search-boundaries"));
  for (const preset of [
    "traycer-green",
    "gruvbox",
    "github",
    "tokyo-night",
    "nord",
    "everforest",
  ] as const) {
    for (const mode of ["light", "dark"] as const) {
      await page.evaluate(
        ([theme, scheme]) => window.__setSearchTheme(theme, scheme),
        [preset, mode] as const,
      );
      await expect(page.locator("html")).toHaveAttribute("data-theme", preset);
      await expect(page.locator("html")).toHaveClass(
        new RegExp(`\\b${mode}\\b`),
      );
      await nextFrames(page, 2);
      for (const name of ["Panel search", "Folder search", "Form field"]) {
        const input = page.getByRole(
          name === "Folder search" ? "combobox" : "textbox",
          { name },
        );
        const group = input.locator("xpath=ancestor::fieldset");
        const border = await group.evaluate(
          (element) => getComputedStyle(element).borderColor,
        );
        expect(border, `${preset} ${mode} ${name}`).not.toMatch(
          /rgba\([^)]*,\s*0\)/,
        );
        await input.focus();
        await expect(input).toBeFocused();
        const shadow = await group.evaluate(
          (element) => getComputedStyle(element).boxShadow,
        );
        expect(shadow, `${preset} ${mode} ${name}`).not.toBe("none");
        await input.blur();
      }
    }
  }
  await page.emulateMedia({ forcedColors: "active" });
  for (const name of ["Panel search", "Folder search"]) {
    const input = page.getByRole(
      name === "Folder search" ? "combobox" : "textbox",
      { name },
    );
    await input.focus();
    const group = input.locator("xpath=ancestor::fieldset");
    const outline = await group.evaluate((element) => ({
      style: getComputedStyle(element).outlineStyle,
      width: getComputedStyle(element).outlineWidth,
    }));
    expect(outline.style).not.toBe("none");
    expect(Number.parseFloat(outline.width)).toBeGreaterThanOrEqual(2);
  }
  await page.screenshot({
    path: test.info().outputPath("search-forced-colors.png"),
  });
});
