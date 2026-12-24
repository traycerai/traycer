import { expect, test, type Locator } from "@playwright/test";
import { THEME_PRESETS, type ThemePreset } from "../src/lib/theme-presets";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { paintedContrast } from "./support/color-contrast.ts";

/** How far a highlighted row's fill stands off the surface it is on: 1.35,
 * less what rounding a painted colour to 8 bits can take. */
const MIN_ROW_FILL = 1.34;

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

test("desktop editor floating surfaces use the raised menu fill", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.evaluate(() => {
    for (const slot of [
      "artifact-link-popover",
      "floating-draft-popover",
      "thread-hover-popover",
      "tile-find-bar",
    ]) {
      const surface = document.createElement("div");
      surface.dataset.slot = slot;
      surface.dataset.surfaceProbe = slot;
      surface.className = "bg-popover text-popover-foreground";
      document.body.append(surface);
    }
    const outline = document.createElement("div");
    outline.dataset.testid = "artifact-heading-minimap";
    const card = document.createElement("div");
    card.dataset.minimapListCard = "";
    card.dataset.surfaceProbe = "outline";
    card.className = "bg-popover text-popover-foreground";
    outline.append(card);
    document.body.append(outline);
  });
  await page.getByRole("combobox", { name: "Notification level" }).click();
  for (const { id } of THEME_PRESETS) {
    await page.evaluate(
      (preset) => window.__setRaisedPreset(preset, "dark"),
      id,
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    await nextFrames(page, 2);
    const { menu, surfaces } = await page.evaluate(() => {
      const menu = document.querySelector('[data-slot="select-content"]');
      if (!(menu instanceof HTMLElement)) throw new Error("Missing menu");
      return {
        menu: getComputedStyle(menu).backgroundColor,
        surfaces: [
          ...document.querySelectorAll<HTMLElement>("[data-surface-probe]"),
        ].map((surface) => ({
          name: surface.dataset.surfaceProbe,
          fill: getComputedStyle(surface).backgroundColor,
          text: getComputedStyle(surface).color,
        })),
      };
    });
    expect(surfaces).toHaveLength(5);
    for (const surface of surfaces) {
      expect(surface.fill, `${id}: ${surface.name}`).toBe(menu);
      expect(
        paintedContrast(surface.text, surface.fill, surface.fill),
        `${id}: ${surface.name}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
});

for (const mode of ["light", "dark"] as const) {
  test(`one row fill in real controls, ${mode}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(fixture("raised-dialog-menu"));
    await page.addStyleTag({
      content:
        "*, *::before, *::after { transition: none !important; animation: none !important; }",
    });
    await page.evaluate(
      (scheme) => window.__setRaisedPreset("traycer-green", scheme),
      mode,
    );
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${mode}\\b`));

    const verify = async (row: Locator, surface: Locator, name: string) => {
      const colors = await row.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          outline: style.outlineStyle,
          edge: style.boxShadow,
          fill: style.backgroundColor,
          text: style.color,
        };
      });
      const plate = await surface.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      expect(colors.outline, name).toBe("none");
      expect(colors.edge, name).not.toMatch(/1px.*inset/);
      expect(
        paintedContrast(colors.fill, plate, plate),
        name,
      ).toBeGreaterThanOrEqual(MIN_ROW_FILL);
      expect(
        paintedContrast(colors.text, colors.fill, plate),
        name,
      ).toBeGreaterThanOrEqual(4.5);
      await surface.screenshot({
        path: test.info().outputPath(`${mode}-${name}.png`),
        animations: "disabled",
      });
      return colors.fill;
    };

    await page.getByRole("combobox", { name: "Notification level" }).click();
    const option = page.getByRole("option", { name: "Watch" });
    await option.hover();
    const select = page.locator('[data-slot="select-content"]');
    const pointerSelect = await verify(option, select, "select");
    await page.keyboard.press("Home");
    await expect(page.getByRole("option", { name: "Automatic" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(option).toHaveAttribute("data-highlighted", "");
    expect(
      await option.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).toBe(pointerSelect);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Account actions" }).click();
    const dropdown = page.locator('[data-slot="dropdown-menu-content"]');
    const item = page.getByRole("menuitem", { name: "Settings" });
    await item.hover();
    const pointerDropdown = await verify(item, dropdown, "dropdown");
    await page.keyboard.press("Home");
    expect(
      await item.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).toBe(pointerDropdown);
    await page.keyboard.press("Escape");

    await page
      .getByRole("button", { name: "Context actions" })
      .click({ button: "right" });
    const context = page.locator('[data-slot="context-menu-content"]');
    const contextItem = page.getByRole("menuitem", {
      name: "Open",
      exact: true,
    });
    await contextItem.hover();
    const pointerContext = await verify(contextItem, context, "context");
    await page.keyboard.press("Home");
    expect(
      await contextItem.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).toBe(pointerContext);
    await page.keyboard.press("Escape");

    const folderPicker = page.getByTestId("new-terminal-picker-scroller");
    const folder = folderPicker.locator(
      '[data-slot="command-item"][data-selected="true"]',
    );
    await expect(folder).toBeVisible();
    await folder.hover();
    const pointerFolder = await verify(folder, folderPicker, "terminal-folder");
    await folderPicker.getByRole("combobox").focus();
    await page.keyboard.press("ArrowDown");
    expect(
      await folder.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).toBe(pointerFolder);
    await page.emulateMedia({ forcedColors: "active" });
    await expect(folder).toHaveCSS("outline-style", "solid");
  });
}

test("selected terminal text remains readable across themes and phone keeps its selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  const probe = page.locator("[data-terminal-theme-probe]");
  for (const mode of ["light", "dark"] as const) {
    for (const { id } of THEME_PRESETS) {
      await page.evaluate(
        ([preset, scheme]) => window.__setRaisedPreset(preset, scheme),
        [id, mode] as const,
      );
      await expect(page.locator("html")).toHaveAttribute("data-theme", id);
      await expect(probe).toHaveAttribute("data-preset", id);
      await expect(probe).toHaveAttribute("data-mode", mode);
      await nextFrames(page, 2);
      const colors = await probe.evaluate((element) => ({
        background: element.getAttribute("data-selection-background"),
        foreground: element.getAttribute("data-selection-foreground"),
      }));
      if (colors.foreground === null || colors.background === null)
        throw new Error(`Missing terminal selection colors for ${mode}/${id}`);
      expect(
        paintedContrast(
          colors.foreground,
          colors.background,
          colors.background,
        ),
        `${mode}/${id}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(probe).not.toHaveAttribute("data-selection-foreground");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture("raised-dialog-menu")}?phone=1`);
  await expect(probe).not.toHaveAttribute("data-selection-foreground");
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
    { rest: number; focused: number; fill: number }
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
            outlineStyle: style.outlineStyle,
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
            plate: getComputedStyle(plate).backgroundColor,
          };
        });
      expect(
        paintedContrast(ordinary.ink, ordinary.fill, ordinary.plate),
        `${mode}/${id} ordinary focused`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        paintedContrast(ordinary.fill, ordinary.plate, ordinary.plate),
        `${mode}/${id} ordinary fill`,
      ).toBeGreaterThanOrEqual(MIN_ROW_FILL);
      await page.keyboard.press("ArrowDown");
      await expect(danger).toBeFocused();
      const focus = await read();
      const entry = {
        rest: paintedContrast(rest.ink, rest.fill, rest.plate),
        focused: paintedContrast(focus.ink, focus.fill, focus.plate),
        fill: paintedContrast(focus.fill, focus.plate, focus.plate),
      };
      measured[`${mode}/${id}`] = entry;
      expect(entry.rest, `${mode}/${id} rest`).toBeGreaterThanOrEqual(4.5);
      expect(entry.focused, `${mode}/${id} focus`).toBeGreaterThanOrEqual(4.5);
      expect(entry.fill, `${mode}/${id} fill`).toBeGreaterThanOrEqual(
        MIN_ROW_FILL,
      );
      expect(focus.outlineStyle).toBe("none");
    }
  }
  console.warn(`PAINTED_MENU_CONTRAST ${JSON.stringify(measured)}`);
  await page.emulateMedia({ forcedColors: "active" });
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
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
          plate: getComputedStyle(menu).backgroundColor,
        };
      });
      expect(
        paintedContrast(colors.ink, colors.fill, colors.plate),
        `${mode}/${id} select ink`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        paintedContrast(colors.fill, colors.plate, colors.plate),
        `${mode}/${id} select fill`,
      ).toBeGreaterThanOrEqual(MIN_ROW_FILL);
    }
  }
});

test("dark highlighted menu rows have a visible cue in every built-in theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.getByRole("button", { name: "Account actions" }).click();
  const row = page.getByRole("menuitem", { name: "Settings" });
  await row.hover();
  const measured: Record<string, { cue: number; text: number }> = {};
  for (const { id } of THEME_PRESETS) {
    await page.evaluate(
      (preset) => window.__setRaisedPreset(preset, "dark"),
      id,
    );
    await nextFrames(page, 2);
    const colors = await row.evaluate((item) => {
      const menu = item.closest('[data-slot="dropdown-menu-content"]');
      if (!(menu instanceof HTMLElement)) throw new Error("Missing menu");
      const style = getComputedStyle(item);
      return {
        ink: getComputedStyle(item.querySelector("span") ?? item).color,
        fill: style.backgroundColor,
        outline: style.outlineStyle,
        plate: getComputedStyle(menu).backgroundColor,
      };
    });
    const result = {
      cue: paintedContrast(colors.fill, colors.plate, colors.plate),
      text: paintedContrast(colors.ink, colors.fill, colors.plate),
    };
    measured[id] = result;
    const disabled = await page
      .getByRole("menuitem", { name: "Unavailable" })
      .evaluate((item) => {
        const menu = item.closest('[data-slot="dropdown-menu-content"]');
        if (!(menu instanceof HTMLElement)) throw new Error("Missing menu");
        const style = getComputedStyle(item);
        return {
          ink: style.color,
          opacity: style.opacity,
          plate: getComputedStyle(menu).backgroundColor,
        };
      });
    expect(Number(disabled.opacity), `${id} disabled opacity`).toBe(1);
    expect(
      paintedContrast(disabled.ink, disabled.plate, disabled.plate),
      `${id} disabled text`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(result.cue, `${id} cue`).toBeGreaterThanOrEqual(MIN_ROW_FILL);
    expect(result.text, `${id} text`).toBeGreaterThanOrEqual(4.5);
    expect(colors.outline).toBe("none");
  }
  console.warn(`DARK_MENU_ROW_CONTRAST ${JSON.stringify(measured)}`);
});

test("hidden tab search and selection remain legible in every dark theme", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  const input = page.getByRole("combobox", { name: "Search hidden tabs" });
  const item = page.locator(
    '[data-hidden-tabs-picker] [data-slot="command-item"][data-selected="true"]',
  );
  await expect(item).toBeVisible();
  const measured: Record<
    string,
    {
      cue: number;
      text: number;
      placeholder: number;
      taskCue: number;
    }
  > = {};
  for (const { id } of THEME_PRESETS) {
    await page.evaluate(
      (preset) => window.__setRaisedPreset(preset, "dark"),
      id,
    );
    await nextFrames(page, 2);
    const row = await item.evaluate((element) => {
      const surface = element.closest("[data-hidden-tabs-picker]");
      if (!(surface instanceof HTMLElement))
        throw new Error("Missing picker surface");
      const style = getComputedStyle(element);
      return {
        ink: style.color,
        fill: style.backgroundColor,
        surface: getComputedStyle(surface).backgroundColor,
        outline: style.outlineStyle,
      };
    });
    const search = await input.evaluate((element) => {
      const group = element.closest('[data-slot="input-group"]');
      const surface = element.closest("[data-hidden-tabs-picker]");
      if (!(group instanceof HTMLElement) || !(surface instanceof HTMLElement))
        throw new Error("Missing search surface");
      return {
        ink: getComputedStyle(element, "::placeholder").color,
        fill: getComputedStyle(group).backgroundColor,
        surface: getComputedStyle(surface).backgroundColor,
      };
    });
    const task = await page
      .locator('[data-task-list-row][data-card-open="true"]')
      .evaluate((element) => {
        const parent = element.parentElement;
        if (!(parent instanceof HTMLElement))
          throw new Error("Missing task surface");
        const style = getComputedStyle(element);
        return {
          fill: style.backgroundColor,
          surface: getComputedStyle(parent).backgroundColor,
        };
      });
    const entry = {
      cue: paintedContrast(row.fill, row.surface, row.surface),
      text: paintedContrast(row.ink, row.fill, row.surface),
      placeholder: paintedContrast(search.ink, search.fill, search.surface),
      taskCue: paintedContrast(task.fill, task.surface, task.surface),
    };
    expect(entry.taskCue, id).toBeGreaterThanOrEqual(MIN_ROW_FILL);
    measured[id] = entry;
    expect(row.outline, id).toBe("none");
    expect(entry.cue, id).toBeGreaterThanOrEqual(MIN_ROW_FILL);
    expect(entry.text, id).toBeGreaterThanOrEqual(4.5);
    expect(entry.placeholder, id).toBeGreaterThanOrEqual(4.5);
  }
  console.warn("HIDDEN_TABS_CONTRAST", JSON.stringify(measured));
});

test("submenu cues stay on rows without painting the labels search field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.getByRole("button", { name: "Account actions" }).click();
  const parent = page.getByRole("menuitem", { name: "More options" });
  await parent.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("menuitem", { name: "Nested option" }),
  ).toBeVisible();
  await expect(parent).toHaveAttribute("data-state", "open");
  await expect(parent).toHaveCSS("background-color", /0\.14\)$/);
  await page.emulateMedia({ forcedColors: "active" });
  await expect(parent).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.emulateMedia({ forcedColors: "none" });
  const search = page.getByRole("textbox", { name: "Search fixture labels" });
  await search.focus();
  const normal = await search.evaluate(
    (element) => getComputedStyle(element).boxShadow,
  );
  await search.evaluate((element) => element.setAttribute("data-active", ""));
  expect(
    await search.evaluate((element) => getComputedStyle(element).boxShadow),
  ).toBe(normal);
});

test("desktop-width touch menus retain their own appearance", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.getByRole("button", { name: "Touch actions" }).click();
  const row = page.getByRole("menuitem", { name: "Touch option" });
  await row.focus();
  await expect(row).toHaveAttribute("data-highlighted", "");
  expect(
    await row.evaluate((element) => getComputedStyle(element).boxShadow),
  ).not.toMatch(/1px.*inset/);
});

for (const width of [390, 1440]) {
  test(`native phone keeps its menu appearance at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${fixture("raised-dialog-menu")}?phone=1`);
    await page.getByRole("button", { name: "Account actions" }).click();
    const row = page.getByRole("menuitem", { name: "Settings" });
    await row.focus();
    await expect(row).toHaveAttribute("data-highlighted", "");
    expect(
      await row.evaluate((element) => getComputedStyle(element).boxShadow),
    ).not.toMatch(/1px.*inset/);
  });
}

test("picker details and unavailable rows stay readable in all themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("raised-dialog-menu"));
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  const hidden = page.locator(
    '[data-hidden-tabs-picker] [data-slot="command-item"][data-selected="true"]',
  );
  const folder = page.locator(
    '[data-testid="new-terminal-picker-scroller"] [data-slot="command-item"][data-selected="true"]',
  );
  const disabledFolder = page.locator(
    '[data-testid="new-terminal-picker-scroller"] [data-slot="command-item"][aria-disabled="true"]',
  );
  await page.getByRole("button", { name: "Account actions" }).click();
  const unavailable = page.getByRole("menuitem", { name: "Rename fixture" });
  await unavailable.focus();
  await expect(unavailable).toHaveAttribute("aria-disabled", "true");
  await expect(unavailable).toBeFocused();
  for (const mode of ["light", "dark"] as const) {
    for (const { id } of THEME_PRESETS) {
      await page.evaluate(
        ([preset, scheme]) => window.__setRaisedPreset(preset, scheme),
        [id, mode] as const,
      );
      await nextFrames(page, 2);
      for (const [row, surfaceSelector, details] of [
        [hidden, "[data-hidden-tabs-picker]", "[data-picker-detail]"],
        [
          folder,
          '[data-testid="new-terminal-picker-scroller"]',
          'span[dir="ltr"]',
        ],
        [
          disabledFolder,
          '[data-testid="new-terminal-picker-scroller"]',
          'span[dir="ltr"]',
        ],
        [unavailable, '[data-slot="dropdown-menu-content"]', null],
      ] as const) {
        const colors = await row.evaluate(
          (element, input) => {
            const surface = element.closest(input.surfaceSelector);
            if (!(surface instanceof HTMLElement))
              throw new Error("Missing picker surface");
            const style = getComputedStyle(element);
            const detail =
              input.details === null
                ? element
                : element.querySelector(input.details);
            if (!(detail instanceof Element)) throw new Error("Missing detail");
            return {
              ink: getComputedStyle(detail).color,
              fill: style.backgroundColor,
              plate: getComputedStyle(surface).backgroundColor,
              opacity: style.opacity,
            };
          },
          { surfaceSelector, details },
        );
        expect(Number(colors.opacity), `${mode}/${id} opacity`).toBe(1);
        expect(
          paintedContrast(colors.ink, colors.fill, colors.plate),
          `${mode}/${id} ${surfaceSelector}`,
        ).toBeGreaterThanOrEqual(4.5);
        if (row === hidden || row === folder) {
          expect(
            paintedContrast(colors.fill, colors.plate, colors.plate),
            `${mode}/${id} fill`,
          ).toBeGreaterThanOrEqual(MIN_ROW_FILL);
        }
      }
    }
  }
});
