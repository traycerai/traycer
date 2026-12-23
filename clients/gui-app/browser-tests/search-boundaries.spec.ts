import { expect, test } from "@playwright/test";
import { THEME_PRESETS, type ThemePreset } from "../src/lib/theme-presets";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { paintedContrast } from "./support/color-contrast.ts";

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
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  for (const { id: preset } of THEME_PRESETS) {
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
        const colors = await group.evaluate((element) => {
          const main = element.closest("main");
          if (!(main instanceof HTMLElement))
            throw new Error("Missing search surface");
          const style = getComputedStyle(element);
          return {
            border: style.borderBottomColor,
            fill: style.backgroundColor,
            surface: getComputedStyle(main).backgroundColor,
          };
        });
        expect(
          paintedContrast(colors.border, colors.fill, colors.surface),
          `${preset} ${mode} ${name} ${JSON.stringify(colors)}`,
        ).toBeGreaterThanOrEqual(3);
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

test("wide installed phone keeps its existing search border", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(fixture("search-boundaries"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.evaluate(() =>
    document.documentElement.classList.add("traycer-phone-layout-only"),
  );
  await nextFrames(page, 2);
  const group = page
    .getByRole("textbox", { name: "Panel search" })
    .locator("xpath=ancestor::fieldset");
  const colors = await group.evaluate((element) => ({
    top: getComputedStyle(element).borderTopColor,
    bottom: getComputedStyle(element).borderBottomColor,
  }));
  expect(colors.top).toBe(colors.bottom);
  expect(colors.top).not.toBe("rgba(0, 0, 0, 0)");
});
