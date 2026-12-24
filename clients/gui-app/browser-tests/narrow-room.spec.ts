import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

/** That `surface` is on the screen from its left edge to its right one. */
async function expectOnScreen(page: Page, surface: Locator): Promise<void> {
  const width = await page.evaluate(() => window.innerWidth);
  await expect
    .poll(async () => {
      const box = await boxOf(surface);
      return box.x >= 0 && box.x + box.width <= width;
    })
    .toBe(true);
}

for (const appearance of ["", "?touch"]) {
  test(`a menu fits a window narrower than its minimum${appearance}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 110, height: 500 });
    await page.goto(fixture("narrow-room") + appearance);
    await page.getByRole("button", { name: "Open" }).click();

    await expectOnScreen(page, page.getByRole("menu"));
  });
}

test("a menu with a long item fits a window at whose edge it opens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 340, height: 500 });
  await page.goto(`${fixture("narrow-room")}?end`);
  await page.getByRole("button", { name: "Open" }).click();

  await expectOnScreen(page, page.getByRole("menu"));
});

test("a submenu fits in the room beside its menu", async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 500 });
  await page.goto(fixture("narrow-room"));
  await page.getByRole("button", { name: "Open" }).click();
  await page.getByRole("menuitem", { name: "Move to" }).focus();
  await page.keyboard.press("ArrowRight");

  await expectOnScreen(page, page.getByTestId("submenu"));
});

/** The width the field's words have: the input without its padding. */
function wordsRoom(page: Page): Promise<number> {
  return page.getByRole("combobox").evaluate((input) => {
    const { paddingLeft, paddingRight } = getComputedStyle(input);
    return (
      input.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
    );
  });
}

/** How wide the field's hint is, in the field's own type. */
function hintWidth(page: Page): Promise<number> {
  return page.getByRole("combobox").evaluate((input) => {
    const probe = document.createElement("span");
    probe.style.font = getComputedStyle(input).font;
    probe.style.position = "absolute";
    probe.textContent = input.getAttribute("placeholder");
    document.body.append(probe);
    const { width } = probe.getBoundingClientRect();
    probe.remove();
    return width;
  });
}

for (const { where, width, hint } of [
  { where: "a tablet window's dock", width: 169, hint: "Search folders" },
  {
    where: "the narrowest split",
    width: 240,
    hint: "Search folders and hosts…",
  },
]) {
  test(`a Back field keeps room for its hint in ${where}`, async ({ page }) => {
    await page.goto(
      `${fixture("narrow-room")}?back=${width}&hint=${encodeURIComponent(hint)}`,
    );
    expect(await wordsRoom(page)).toBeGreaterThanOrEqual(await hintWidth(page));
  });
}

test("a Back field in the narrowest dock there is gives its icon's room to the words", async ({
  page,
}) => {
  await page.goto(`${fixture("narrow-room")}?back=119`);
  expect(await wordsRoom(page)).toBeGreaterThan(70);
  await page.getByRole("combobox").fill("one");
  await expect(
    page.getByRole("button", { name: "Clear search" }),
  ).toBeVisible();
  expect(await wordsRoom(page)).toBeGreaterThan(40);
});

test("a Back field with room keeps its search icon", async ({ page }) => {
  await page.goto(`${fixture("narrow-room")}?back=320`);
  await expect(page.locator(".lucide-search")).toBeVisible();
});

for (const forcedColors of ["none", "active"] as const) {
  test(`the clear button shows its own focus inside the field (forced colors: ${forcedColors})`, async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors });
    await page.setViewportSize({ width: 1200, height: 500 });
    await page.goto(`${fixture("narrow-room")}?back=320`);
    const field = page.getByRole("combobox");
    await field.fill("one");
    const clear = page.getByRole("button", { name: "Clear search" });
    const edge = () =>
      clear.evaluate((button) => {
        const { boxShadow, outlineStyle, outlineWidth } =
          getComputedStyle(button);
        return { boxShadow, outline: `${outlineStyle} ${outlineWidth}` };
      });
    const rest = await edge();

    // Past Back.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(clear).toBeFocused();
    await expect.poll(edge).not.toEqual(rest);

    await page.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
  });
}
