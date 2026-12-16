import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

test("native browser controls stay reachable down to 150px with and without Release", async ({
  page,
}) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(fixture("browser-native-toolbar"));
  const tile = page.getByTestId("tile");
  const address = tile.getByRole("textbox", { name: "Browser address" });
  const release = tile.getByRole("button", { name: "Release" });
  const more = tile.getByRole("button", { name: "More browser controls" });
  await expect(release).toBeVisible();
  await nextFrames(page, 2);
  const wideHeight = (await boxOf(tile)).height;
  await expect(tile.getByText("Controlling")).toBeVisible();

  // Check every width and exercise More for every distinct row layout.
  const { smallest, widths } = await tile.evaluate((root) => {
    const input = root.querySelector("input");
    if (!input) throw new Error("Missing address field");
    const layouts = new Map<string, number>();
    const buttons = Array.from(root.querySelectorAll("button"));
    let minimum = Infinity;
    for (let width = 150; width <= 640; width++) {
      root.style.width = String(width) + "px";
      minimum = Math.min(minimum, input.getBoundingClientRect().width);
      const layout = buttons
        .map((button) => Number(button.offsetWidth > 0))
        .join("");
      if (!layouts.has(layout)) layouts.set(layout, width);
    }
    return { smallest: minimum, widths: [...layouts.values()] };
  });
  expect.soft(smallest).toBeGreaterThanOrEqual(60);
  const controls = [
    "Back",
    "Forward",
    "Reload",
    "Open in default browser",
    "Responsive viewport",
    "Annotate page",
    "Convert to picture-in-picture",
    "More browser controls",
    "Release",
  ];
  const heldWidths = new Set([400, 340, 240, 640, ...widths, 156.6, 160]);
  const cases = Array.from(heldWidths, (width) => ({ width, held: true }));
  cases.push({ width: 160, held: false });
  for (const { width, held } of cases) {
    await tile.evaluate((el, w) => {
      el.style.width = String(w) + "px";
    }, width);
    await nextFrames(page, 2);
    if (!held) {
      const releasePoint = await centreOf(release);
      await page.mouse.click(releasePoint.x, releasePoint.y);
      await expect(release).toHaveCount(0);
    }
    const box = await boxOf(tile);
    const context = held ? String(width) : "160 after Release";
    expect(box.height).toBe(wideHeight);
    expect
      .soft((await boxOf(address)).width, context)
      .toBeGreaterThanOrEqual(60);
    if (held) {
      const end = await boxOf(release);
      if (width <= 160) {
        await expect(release.locator("svg")).toBeVisible();
        await expect(release).toHaveAccessibleName("Release");
      } else if (width >= 240) {
        await expect(release.locator("svg")).toBeHidden();
      }
      expect
        .soft(box.x + width - end.x - end.width, context)
        .toBeGreaterThanOrEqual(3);
    }
    const point = await centreOf(address);
    await page.mouse.click(point.x, point.y);
    await nextFrames(page, 2);
    expect
      .soft(await address.evaluate((el) => document.activeElement === el))
      .toBe(true);

    const clipped = await tile.evaluate((root) => {
      const { left, right } = root.getBoundingClientRect();
      return Array.from(root.querySelectorAll("button")).flatMap((button) => {
        const rect = button.getBoundingClientRect();
        if (!rect.width || !rect.height) return [];
        const hit = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        );
        return rect.left >= left && rect.right <= right && button.contains(hit)
          ? []
          : [button.getAttribute("aria-label") ?? button.textContent];
      });
    });
    expect.soft(clipped, context).toEqual([]);
    // Opening the modal menu hides the toolbar from accessibility queries.
    const row = await tile
      .getByRole("button")
      .evaluateAll((buttons) =>
        buttons.map(
          (button) =>
            button.getAttribute("aria-label") ?? button.textContent.trim(),
        ),
      );
    if (width === 340) {
      expect(row).toEqual(
        expect.arrayContaining(["Back", "Forward", "Reload"]),
      );
      expect(row).not.toContain("Responsive viewport");
    }
    if (width === 400) expect(row).toContain("Responsive viewport");
    const menu = await centreOf(more);
    await page.mouse.click(menu.x, menu.y);
    const popup = page.getByRole("menu");
    await expect(popup).toBeVisible();
    const items = await popup
      .getByRole("menuitem")
      .evaluateAll((entries) =>
        entries.map(
          (entry) =>
            entry.getAttribute("aria-label") ?? entry.textContent.trim(),
        ),
      );
    for (const name of controls) {
      const occurrences = [...row, ...items].filter((label) => label === name);
      expect(occurrences, `${name} at ${context}`).toHaveLength(
        !held && name === "Release" ? 0 : 1,
      );
    }
    if (width === 160) expect(items).toContain("Open in default browser");
    if (width === 240)
      expect(items).toEqual(
        expect.arrayContaining([
          "Back",
          "Forward",
          "Reload",
          "Responsive viewport",
        ]),
      );
    if ([240, 340, 400].includes(width))
      expect(items).toEqual(
        expect.arrayContaining([
          "Annotate page",
          "Convert to picture-in-picture",
        ]),
      );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
  }
});

// The desktop theme sets this root size. A keyboard nudge can shrink a
// split below the pixel floor used during a pointer drag.
const ROOT_FONT_PX = 15;

async function loadHeldTile(page: Page, width: number): Promise<Locator> {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto(fixture("browser-native-toolbar"));
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${String(size)}px`;
  }, ROOT_FONT_PX);
  const tile = page.getByTestId("tile");
  await expect(tile.getByRole("button", { name: "Release" })).toBeVisible();
  await setWidth(page, tile, width);
  return tile;
}

async function setWidth(
  page: Page,
  tile: Locator,
  width: number,
): Promise<void> {
  await tile.evaluate((el, w) => {
    el.style.width = `${String(w)}px`;
  }, width);
  await nextFrames(page, 2);
}

async function clickCentre(page: Page, target: Locator): Promise<void> {
  const { x, y } = await centreOf(target);
  await page.mouse.click(x, y);
}

for (const width of [55.3, 156.625]) {
  test(`real centre clicks reach More and Release at ${String(width)}px`, async ({
    page,
  }) => {
    const tile = await loadHeldTile(page, width);
    const more = tile.getByRole("button", { name: "More browser controls" });
    const release = tile.getByRole("button", { name: "Release" });
    const menu = page.getByRole("menu");

    await clickCentre(page, more);
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Release" })).toHaveCount(
      0,
    );
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();
    await expect(release).toBeVisible();

    await clickCentre(page, release);
    await expect(release).toHaveCount(0);

    await clickCentre(page, more);
    await expect(menu).toBeVisible();
  });
}

test("keeps narrow rows from overlapping and from changing height", async ({
  page,
}) => {
  const tile = await loadHeldTile(page, 400);

  for (const rootFontPx of [ROOT_FONT_PX, 16, 20]) {
    const violation = await tile.evaluate((root, size) => {
      document.documentElement.style.fontSize = String(size) + "px";
      root.style.width = "400px";
      const baseline = root.getBoundingClientRect().height;
      const controls = root.querySelectorAll("button, input");
      for (let width = 24; width <= 200; width += 0.5) {
        root.style.width = String(width) + "px";
        const row = root.getBoundingClientRect();
        if (row.height !== baseline) return { width, error: "height" };
        let right = row.left;
        for (const control of controls) {
          const box = control.getBoundingClientRect();
          if (
            !box.width ||
            !box.height ||
            getComputedStyle(control).opacity === "0"
          )
            continue;
          if (box.left < right || box.right > row.right)
            return {
              width,
              error: "clipped or overlapping",
              control: control.outerHTML,
            };
          right = box.right;
        }
      }
      return null;
    }, rootFontPx);
    expect(violation, `root ${String(rootFontPx)}px`).toBeNull();
  }
});

test("fits More alone at 40px, with Release inside it", async ({ page }) => {
  const tile = await loadHeldTile(page, 40);
  const more = tile.getByRole("button", { name: "More browser controls" });
  const menu = page.getByRole("menu");

  await expect(tile.getByRole("button")).toHaveCount(1);
  await clickCentre(page, more);
  await menu.getByRole("menuitem", { name: "Release" }).click();
  await expect(menu).toBeHidden();

  await clickCentre(page, more);
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Release" })).toHaveCount(0);
});

test("keeps the open menu in sync as the row shrinks and grows", async ({
  page,
}) => {
  const tile = await loadHeldTile(page, 400);
  await clickCentre(
    page,
    tile.getByRole("button", { name: "More browser controls" }),
  );
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  for (const width of [40, 400]) {
    await setWidth(page, tile, width);
    for (const name of ["Back", "Browser address", "Release"]) {
      await expect(
        menu.getByRole("menuitem", { name, exact: true }),
      ).toHaveCount(width === 40 ? 1 : 0);
    }
  }
});

test.describe("an address too narrow for the row", () => {
  const typed = "example.org/path";

  async function expectEditor(address: Locator) {
    await expect(address).toBeFocused();
    expect((await boxOf(address)).width).toBeGreaterThanOrEqual(60);
    expect(
      await address.evaluate((input) => {
        const rect = input.getBoundingClientRect();
        return (
          document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          ) === input
        );
      }),
    ).toBe(true);
  }

  /** Opens the folded address through More and returns its input. */
  async function openAddressFromMore(page: Page, tile: Locator) {
    await clickCentre(
      page,
      tile.getByRole("button", { name: "More browser controls" }),
    );
    const item = page.getByRole("menuitem", { name: "Browser address" });
    await expect(item).toBeVisible();
    await item.click();
    const address = page.getByRole("textbox", { name: "Browser address" });
    await expectEditor(address);
    return address;
  }

  test("opens from More with focus, then types, navigates and escapes", async ({
    page,
  }) => {
    const tile = await loadHeldTile(page, 55.3);
    const address = await openAddressFromMore(page, tile);

    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type(typed);
    await expect(address).toHaveValue(typed);
    await page.keyboard.press("Escape");
    await expect(address).toHaveValue("https://example.com/");

    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type(typed);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("navigations")).toHaveText(
      JSON.stringify([`https://${typed}`]),
    );
  });

  test("keeps the selection, draft and focus when editing across both folds", async ({
    page,
  }) => {
    const tile = await loadHeldTile(page, 400);
    const address = tile.getByRole("textbox", { name: "Browser address" });
    await address.fill(typed);
    await page.keyboard.press("Shift+ArrowLeft");
    for (const width of [55.3, 400]) {
      await setWidth(page, tile, width);
      await expectEditor(address);
      await expect(address).toHaveValue(typed);
      expect(
        await address.evaluate((input) =>
          input instanceof HTMLInputElement
            ? [input.selectionStart, input.selectionEnd]
            : null,
        ),
      ).toEqual([typed.length - 1, typed.length]);
    }
  });

  test("keeps the folded address inside all four safe gutters while editing", async ({
    page,
  }) => {
    const tile = await loadHeldTile(page, 55.3);
    const left = { top: 47, right: 21, bottom: 34, left: 44 };
    const right = { top: 0, right: 47, bottom: 28, left: 4 };
    const zero = { top: 0, right: 0, bottom: 0, left: 0 };
    const steps = [
      { width: 960, height: 600, insets: left, x: 44, y: 47 },
      { width: 320, height: 480, insets: left, x: 0, y: 0 },
      { width: 320, height: 480, insets: right, x: 300, y: 450 },
      { width: 320, height: 480, insets: zero, x: 0, y: 440 },
      { width: 960, height: 600, insets: zero, x: 900, y: 0 },
      { width: 960, height: 600, insets: zero, x: 400, y: 260 },
    ] as const;
    for (const step of steps) {
      const { width, height, insets, x, y } = step;
      await page.setViewportSize({ width, height });
      await tile.evaluate((el, placement) => {
        const root = document.documentElement;
        root.style.overflow = "hidden";
        for (const [side, value] of Object.entries(placement.insets))
          root.style.setProperty(
            `--safe-area-inset-${side}`,
            `${String(value)}px`,
          );
        el.style.position = "absolute";
        el.style.left = `${String(placement.x)}px`;
        el.style.top = `${String(placement.y)}px`;
        window.dispatchEvent(new Event("resize"));
      }, step);
      await nextFrames(page, 2);
      if (step === steps[0]) {
        const editor = await openAddressFromMore(page, tile);
        await editor.fill(typed);
      }
      const address = tile.getByRole("textbox", { name: "Browser address" });
      await expectEditor(address);
      await expect(address).toHaveValue(typed);
      const form = tile.locator("form:popover-open");
      // Verify the properties on the rendered form, including after a resize.
      const missing = await form.evaluate((el) => {
        const style = getComputedStyle(el);
        const tokens = ["top", "right", "bottom", "left"].map(
          (edge) => `--safe-area-gutter-${edge}`,
        );
        return [...tokens, "--safe-area-width"].filter(
          (token) => !style.getPropertyValue(token).trim(),
        );
      });
      const context = JSON.stringify(step);
      expect.soft(missing, context).toEqual([]);
      const box = await boxOf(form);
      const gutter = (inset: number) => Math.max(ROOT_FONT_PX, inset);
      expect(box.x, context).toBeGreaterThanOrEqual(gutter(insets.left) - 0.5);
      expect(box.y, context).toBeGreaterThanOrEqual(gutter(insets.top) - 0.5);
      expect(box.x + box.width, context).toBeLessThanOrEqual(
        width - gutter(insets.right) + 0.5,
      );
      expect(box.y + box.height, context).toBeLessThanOrEqual(
        height - gutter(insets.bottom) + 0.5,
      );
      if (step === steps.at(-1)) {
        expect(box.x).toBeCloseTo(x, 0);
        expect(box.y).toBeCloseTo(y + (await boxOf(tile)).height - 1, 0);
      }
    }
  });

  for (const [width, chord] of [
    [55.3, "Control+L"],
    [55.3, "Meta+L"],
    [40, "Control+L"],
  ] as const) {
    test(`${chord} puts the caret in the address at ${String(width)}px`, async ({
      page,
    }) => {
      await loadHeldTile(page, width);
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
      });

      await page.keyboard.press(chord);

      const address = page.getByRole("textbox", { name: "Browser address" });
      await expectEditor(address);
      expect(
        await address.evaluate(
          (input) =>
            input instanceof HTMLInputElement &&
            input.selectionStart === 0 &&
            input.selectionEnd === input.value.length,
        ),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("button", { name: "More browser controls" }),
      ).toBeFocused();
    });
  }
});
