import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// What shows in a row of the skills table, and where, is a matter of hover,
// focus and scrolling. The `skill-table-long` fixture mounts the real
// `SkillListTab` over `skill-000` to `skill-299` in a 600px pane; its rows
// open nothing, so the opened skill is `skill-history-phone`'s, which mounts
// the whole page.

async function openTable(page: Page) {
  await page.goto(fixture("skill-table-long"));
  const table = page.getByRole("table", { name: "Skills" });
  const first = table.getByRole("button", { name: /^skill-000/ });
  await expect(first).toBeVisible();
  return { table, first, pane: page.locator("[data-settings-panel-pane]") };
}

async function openSkill(page: Page): Promise<Locator> {
  await page.goto(fixture("skill-history-phone"));
  await page.getByRole("button", { name: /^one-file/ }).click();
  const dialog = page.getByRole("dialog", { name: "one-file" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Whether `control` is painted, and whether a press at its middle lands on it. */
function reach(control: Locator) {
  return control.evaluate((element) => {
    let opacity = 1;
    for (
      let node: Element | null = element;
      node !== null;
      node = node.parentElement
    )
      opacity *= Number(getComputedStyle(node).opacity);
    const { x, y, width, height } = element.getBoundingClientRect();
    const under = document.elementFromPoint(x + width / 2, y + height / 2);
    return {
      painted: opacity > 0,
      pressable: under !== null && element.contains(under),
    };
  });
}

const HIDDEN = { painted: false, pressable: false };
const SHOWN = { painted: true, pressable: true };

test("shows a row's bin while the row is hovered or has the keyboard, and not at rest", async ({
  page,
}) => {
  const { table, first } = await openTable(page);
  const bin = table.getByRole("button", { name: "Delete skill-000" });
  await expect.poll(() => reach(bin)).toEqual(HIDDEN);

  await first.hover();
  await expect.poll(() => reach(bin)).toEqual(SHOWN);

  // Off the pane, which leaves no row hovered.
  await page.mouse.move(1000, 700);
  await expect.poll(() => reach(bin)).toEqual(HIDDEN);

  // By a key, to another control of the row than the bin.
  await first.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(
    table.getByRole("checkbox", { name: "Select skill-000" }),
  ).toBeFocused();
  await expect.poll(() => reach(bin)).toEqual(SHOWN);
});

test("has the bin in the opened skill without a hover", async ({ page }) => {
  const dialog = await openSkill(page);
  const bin = dialog.getByRole("button", { name: "Delete one-file" });

  await page.mouse.move(0, 0);

  await expect.poll(() => reach(bin)).toEqual(SHOWN);
});

test.describe("where nothing can hover", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("has no bin in a row, and has it in the opened skill", async ({
    page,
  }) => {
    const { table } = await openTable(page);
    expect(
      await page.evaluate(() => window.matchMedia("(hover: none)").matches),
    ).toBe(true);
    await expect(
      table.getByRole("button", { name: "Delete skill-000" }),
    ).toHaveCount(0);

    const dialog = await openSkill(page);
    await expect(
      dialog.getByRole("button", { name: "Delete one-file" }),
    ).toBeVisible();
  });
});

test("moves no row as one is ticked, and keeps the bar in view however far the list is scrolled", async ({
  page,
}) => {
  const { table, pane } = await openTable(page);
  const later = table.getByRole("button", { name: /^skill-004/ });
  const before = await boxOf(later);

  await table.getByRole("checkbox", { name: "Select skill-000" }).click();

  const bar = page.getByTestId("skills-selection-action-bar");
  await expect(bar).toBeInViewport({ ratio: 1 });
  await nextFrames(page, 3);
  expect((await boxOf(later)).y).toBeCloseTo(before.y, 0);

  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });
  await nextFrames(page, 3);
  await expect(bar).toBeInViewport({ ratio: 1 });
  const [barBox, paneBox] = [await boxOf(bar), await boxOf(pane)];
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(
    paneBox.y + paneBox.height,
  );
  expect(barBox.y).toBeGreaterThanOrEqual(paneBox.y);
});

for (const way of ["Clear", "Escape"] as const) {
  test(`brings the box over the table into view as ${way} takes the ticks off`, async ({
    page,
  }) => {
    const { table, pane } = await openTable(page);
    await table.getByRole("checkbox", { name: "Select skill-000" }).click();
    await pane.evaluate((element) => {
      element.scrollTop = 3000;
    });
    await nextFrames(page, 3);
    await expect(
      table.getByRole("checkbox", { name: "Clear selection" }),
    ).not.toBeInViewport();
    const clear = page
      .getByTestId("skills-selection-action-bar")
      .getByRole("button", { name: "Clear" });

    if (way === "Clear") await clear.click();
    else {
      await clear.focus();
      await page.keyboard.press("Escape");
    }

    const box = table.getByRole("checkbox", {
      name: "Select all skills shown",
    });
    await expect(box).toBeFocused();
    await expect(box).toBeInViewport();
  });
}
