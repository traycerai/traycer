import { expect, test, type Locator } from "@playwright/test";
import { THEME_PRESETS, type ThemePreset } from "../src/lib/theme-presets";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { paintedContrast } from "./support/color-contrast.ts";

declare global {
  interface Window {
    __setSearchTheme: (preset: ThemePreset, mode: "light" | "dark") => void;
  }
}

interface BoundaryColors {
  readonly border: string;
  readonly fill: string;
  readonly surface: string;
}

function readBoundary(group: Locator): Promise<BoundaryColors> {
  return group.evaluate((element) => {
    const surface =
      element.closest('[data-slot="popover-content"]') ??
      element.closest("main");
    if (!(surface instanceof HTMLElement))
      throw new Error("Missing search surface");
    const style = getComputedStyle(element);
    return {
      border: style.borderBottomColor,
      fill: style.backgroundColor,
      surface: getComputedStyle(surface).backgroundColor,
    };
  });
}

function expectBoundary(
  colors: BoundaryColors,
  label: string,
  outer: boolean,
): void {
  expect(
    paintedContrast(colors.border, colors.fill, colors.surface),
    `${label} inner`,
  ).toBeGreaterThanOrEqual(3);
  if (outer)
    expect(
      paintedContrast(colors.border, colors.surface, colors.surface),
      `${label} outer`,
    ).toBeGreaterThanOrEqual(3);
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
      for (const name of [
        "Panel search",
        "Folder search",
        "Raised search",
        "Form field",
      ]) {
        const input = page.getByRole(
          name === "Folder search" || name === "Raised search"
            ? "combobox"
            : "textbox",
          { name },
        );
        const group = input.locator("xpath=ancestor::fieldset");
        await page.mouse.move(0, 0);
        const colors = await readBoundary(group);
        expectBoundary(
          colors,
          `${preset} ${mode} ${name} rest`,
          name === "Raised search",
        );
        if (name !== "Form field") {
          await input.hover();
          expectBoundary(
            await readBoundary(group),
            `${preset} ${mode} ${name} hover`,
            name === "Raised search",
          );
        }
        await input.focus();
        await expect(input).toBeFocused();
        if (name !== "Form field") {
          expectBoundary(
            await readBoundary(group),
            `${preset} ${mode} ${name} focus`,
            name === "Raised search",
          );
        }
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
