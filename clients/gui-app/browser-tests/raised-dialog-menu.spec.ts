import { expect, test } from "@playwright/test";
import { THEME_PRESETS, type ThemePreset } from "../src/lib/theme-presets";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { paintedContrast } from "./support/color-contrast.ts";

declare global {
  interface Window {
    __setRaisedPreset: (preset: ThemePreset, mode: "light" | "dark") => void;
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
    await page.evaluate(
      (preset) => window.__setRaisedPreset(preset, "dark"),
      id,
    );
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

test("a list's heading is on its popover's own ground in every built-in dark theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.getByRole("button", { name: "Font" }).click();
  await expect(page.getByText("Installed")).toBeVisible();
  for (const { id } of THEME_PRESETS) {
    await page.evaluate(
      (preset) => window.__setRaisedPreset(preset, "dark"),
      id,
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    // Polled: the popover fades from one theme's fill to the next.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const [heading, ground] = [
              "[cmdk-group-heading]",
              '[data-slot="popover-content"]',
            ].map((selector) => {
              const element = document.querySelector(selector);
              if (element === null) throw new Error(`Missing ${selector}`);
              return getComputedStyle(element).backgroundColor;
            });
            return heading === ground ? "same" : `${heading} on ${ground}`;
          }),
        { message: id, timeout: 2_000 },
      )
      .toBe("same");
  }
});

test("installed phone layout keeps its menu surface on a wide screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.evaluate(() =>
    document.documentElement.classList.add("traycer-phone-layout-only"),
  );
  await page.getByRole("combobox", { name: "Notification level" }).click();
  const fills = await page.evaluate(() => {
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    const menu = document.querySelector('[data-slot="select-content"]');
    if (!(dialog instanceof HTMLElement) || !(menu instanceof HTMLElement))
      throw new Error("Missing surfaces");
    return [
      getComputedStyle(dialog).backgroundColor,
      getComputedStyle(menu).backgroundColor,
    ];
  });
  expect(fills[1]).toBe(fills[0]);
});

test("destructive text and keyboard outlines remain readable in every built-in theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.getByRole("button", { name: "Account actions" }).click();
  const menu = page.locator('[data-slot="dropdown-menu-content"]');
  const danger = page.getByRole("menuitem", { name: "Sign out" });
  const measured: Record<
    string,
    { rest: number; focused: number; outline: number }
  > = {};
  for (const mode of ["light", "dark"] as const) {
    for (const { id } of THEME_PRESETS) {
      await page.evaluate(
        ([preset, scheme]) => window.__setRaisedPreset(preset, scheme),
        [id, mode] as const,
      );
      await expect(page.locator("html")).toHaveAttribute("data-theme", id);
      await expect(page.locator("html")).toHaveClass(
        new RegExp(`\\b${mode}\\b`),
      );
      await nextFrames(page, 3);
      const read = () =>
        danger.evaluate((item) => {
          const plate = item.closest('[data-slot="dropdown-menu-content"]');
          if (!(plate instanceof HTMLElement)) throw new Error("Missing menu");
          const style = getComputedStyle(item);
          return {
            ink: style.color,
            fill: style.backgroundColor,
            outline: style.outlineColor,
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
            plate: getComputedStyle(plate).backgroundColor,
          };
        });
      await page.getByRole("menuitem", { name: "Settings" }).focus();
      const rest = await read();
      const ordinary = await page
        .getByRole("menuitem", { name: "Settings" })
        .evaluate((item) => {
          const plate = item.closest('[data-slot="dropdown-menu-content"]');
          if (!(plate instanceof HTMLElement)) throw new Error("Missing menu");
          const style = getComputedStyle(item);
          return {
            ink: style.color,
            fill: style.backgroundColor,
            outline: style.outlineColor,
            plate: getComputedStyle(plate).backgroundColor,
          };
        });
      expect(
        paintedContrast(ordinary.ink, ordinary.fill, ordinary.plate),
        `${mode}/${id} ordinary focused`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        paintedContrast(ordinary.outline, ordinary.fill, ordinary.plate),
        `${mode}/${id} ordinary outline inside`,
      ).toBeGreaterThanOrEqual(3);
      await page.keyboard.press("End");
      await expect(danger).toBeFocused();
      const focus = await read();
      const entry = {
        rest: paintedContrast(rest.ink, rest.fill, rest.plate),
        focused: paintedContrast(focus.ink, focus.fill, focus.plate),
        outline: paintedContrast(focus.outline, focus.plate, focus.plate),
      };
      measured[`${mode}/${id}`] = entry;
      expect(entry.rest, `${mode}/${id} rest`).toBeGreaterThanOrEqual(4.5);
      expect(entry.focused, `${mode}/${id} focus`).toBeGreaterThanOrEqual(4.5);
      expect(entry.outline, `${mode}/${id} outline`).toBeGreaterThanOrEqual(3);
      expect(
        paintedContrast(focus.outline, focus.fill, focus.plate),
        `${mode}/${id} destructive outline inside`,
      ).toBeGreaterThanOrEqual(3);
      expect(focus.outlineStyle).toBe("solid");
      expect(Number.parseFloat(focus.outlineWidth)).toBeGreaterThanOrEqual(2);
    }
  }
  console.warn(`PAINTED_MENU_CONTRAST ${JSON.stringify(measured)}`);
  await page.emulateMedia({ forcedColors: "active" });
  await page.keyboard.press("Home");
  await page.keyboard.press("End");
  await expect(danger).toBeFocused();
  const forced = await danger.evaluate((item) => ({
    style: getComputedStyle(item).outlineStyle,
    width: getComputedStyle(item).outlineWidth,
  }));
  expect(forced.style).toBe("solid");
  expect(Number.parseFloat(forced.width)).toBeGreaterThanOrEqual(2);
  await expect(menu).toBeVisible();
});

test("normal focused Select options stay readable in built-in themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.getByRole("combobox", { name: "Notification level" }).click();
  await page.keyboard.press("Home");
  const option = page.getByRole("option", { name: "Automatic" });
  for (const mode of ["light", "dark"] as const) {
    for (const { id } of THEME_PRESETS) {
      await page.evaluate(
        ([preset, scheme]) => window.__setRaisedPreset(preset, scheme),
        [id, mode] as const,
      );
      await nextFrames(page, 2);
      const colors = await option.evaluate((item) => {
        const menu = item.closest('[data-slot="select-content"]');
        if (!(menu instanceof HTMLElement))
          throw new Error("Missing select menu");
        const style = getComputedStyle(item);
        return {
          ink: getComputedStyle(item.lastElementChild ?? item).color,
          fill: style.backgroundColor,
          outline: style.outlineColor,
          plate: getComputedStyle(menu).backgroundColor,
        };
      });
      expect(
        paintedContrast(colors.ink, colors.fill, colors.plate),
        `${mode}/${id} select ink`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        paintedContrast(colors.outline, colors.fill, colors.plate),
        `${mode}/${id} select outline`,
      ).toBeGreaterThanOrEqual(3);
    }
  }
});
