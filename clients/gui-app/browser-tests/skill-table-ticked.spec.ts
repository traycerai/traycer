import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// What shows in a row of the skills table, and where, is a matter of hover,
// focus and scrolling. The `skill-table-long` fixture mounts the real
// `SkillListTab` over `skill-000` to `skill-299` in a 600px pane; its rows
// open nothing, so the opened skill is `skill-history-phone`'s, which mounts
// the whole page. Its store takes no write, so what the bar does to ticked
// rows is run on `skill-review-keyboard?many`, the whole page over 200 skills.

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

/** A row ticked far down the long list, `by` keys or the mouse. */
async function tickFarDown(page: Page, by: "keys" | "mouse") {
  await page.goto(`${fixture("skill-review-keyboard")}?many`);
  await expect(
    page.getByRole("button", { name: "alpha", exact: true }),
  ).toBeVisible();
  const pane = page.locator("[data-settings-panel-pane]");
  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });
  await nextFrames(page, 10);
  const name = await pane.evaluate((element) => {
    const boxes = [
      ...element.querySelectorAll(
        '[role="checkbox"][aria-label^="Select filler-"]',
      ),
    ].filter((box) => {
      const { top, bottom } = box.getBoundingClientRect();
      return top > 100 && bottom < window.innerHeight - 150;
    });
    return boxes[0]?.getAttribute("aria-label") ?? "";
  });
  expect(name).toMatch(/^Select filler-\d+$/);
  const press = async (control: Locator, key: "Enter" | "Space") => {
    if (by === "mouse") {
      await control.click();
      return;
    }
    await control.focus();
    await page.keyboard.press(key);
  };
  await press(page.getByRole("checkbox", { name }), "Space");
  const bar = page.getByTestId("skills-selection-action-bar");
  await expect(bar).toBeVisible();
  return { pane, bar, press: (control: Locator) => press(control, "Enter") };
}

for (const action of ["Turn off", "Set mode", "Delete"] as const) {
  for (const by of ["keys", "mouse"] as const) {
    const view =
      by === "keys" ? "brings it into view" : "leaves the view where it was";
    test(`hands the keyboard to the box over the table after ${action} in the bar, and with the ${by} ${view}`, async ({
      page,
    }) => {
      const { pane, bar, press } = await tickFarDown(page, by);
      const box = page.getByRole("checkbox", {
        name: "Select all skills shown",
      });
      await expect(box).not.toBeInViewport();
      const before = await pane.evaluate((element) => element.scrollTop);

      await press(bar.getByRole("button", { name: action }));
      if (action === "Set mode")
        await press(page.getByRole("menuitem", { name: /^Frozen/ }));
      if (action === "Delete")
        await press(
          page
            .getByRole("dialog", { name: /^Delete filler-/ })
            .getByRole("button", { name: "Delete" }),
        );

      await expect(bar).toHaveCount(0);
      await expect(box).toBeFocused();
      // The list is read again after the write.
      await nextFrames(page, 20);
      if (by === "keys") {
        await expect(box).toBeInViewport();
        return;
      }
      await expect(box).not.toBeInViewport();
      const after = await pane.evaluate((element) => element.scrollTop);
      // Within a row or two, for one that moved or went.
      expect(Math.abs(after - before)).toBeLessThan(150);
    });
  }
}

test("leaves the list where it is as the keyboard goes to the bar at its foot, and stops a row's box above the bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto(`${fixture("skill-review-keyboard")}?many`);
  await expect(
    page.getByRole("button", { name: "alpha", exact: true }),
  ).toBeVisible();
  const pane = page.locator("[data-settings-panel-pane]");
  // The way from a row into the bar leads through the rows after it, so it is
  // taken from the last one. At the end of the list the pane has next to
  // nothing left to scroll, and a scroll could not show: something tall after
  // the page gives it room. (Padding would lift the bar off its foot.)
  const room = 300;
  await pane.evaluate((element, height) => {
    const after = document.createElement("div");
    after.style.height = `${String(height)}px`;
    element.append(after);
  }, room);
  const scrollToTheEnd = () =>
    pane.evaluate((element, under) => {
      element.scrollTop = element.scrollHeight - element.clientHeight - under;
    }, room);
  const last = page.getByRole("checkbox", { name: "Select filler-199" });
  // Again once the rows at the end are drawn, which can change the height.
  await scrollToTheEnd();
  await nextFrames(page, 10);
  await scrollToTheEnd();
  await nextFrames(page, 10);
  await last.focus();
  await page.keyboard.press("Space");
  const bar = page.getByTestId("skills-selection-action-bar");
  await expect(bar).toBeInViewport({ ratio: 1 });
  const scrolled = () => pane.evaluate((element) => element.scrollTop);
  const clear = bar.getByRole("button", { name: "Clear" });

  // Through the row's own controls, which may move the list to show
  // themselves, and from the last of them into the bar.
  let before = await scrolled();
  for (let stops = 0; stops < 8; stops += 1) {
    await nextFrames(page, 3);
    before = await scrolled();
    await page.keyboard.press("Tab");
    if (await clear.evaluate((button) => button === document.activeElement))
      break;
  }
  await expect(clear).toBeFocused();
  await nextFrames(page, 3);
  expect(await scrolled()).toBe(before);
  // The list could have moved: it is not at its end.
  expect(
    await pane.evaluate(
      (element) =>
        element.scrollHeight - element.clientHeight - element.scrollTop,
    ),
  ).toBeGreaterThan(100);
  for (const name of ["Set mode", "Turn off", "Delete"]) {
    await page.keyboard.press("Tab");
    await expect(bar.getByRole("button", { name })).toBeFocused();
    await nextFrames(page, 3);
    expect(await scrolled()).toBe(before);
  }

  // A box that the bar covers, which the keyboard brings out above it.
  await pane.evaluate((element) => {
    element.scrollTop = 1500;
  });
  await nextFrames(page, 10);
  const boxes = page.getByRole("checkbox", { name: /^Select filler-/ });
  const { y: barTop } = await boxOf(bar);
  const covered = await boxes.evaluateAll(
    (all, top) =>
      all.find((box) => box.getBoundingClientRect().bottom > top)?.ariaLabel,
    barTop,
  );
  const box = page.getByRole("checkbox", { name: String(covered) });
  await box.focus();
  await expect(box).toBeFocused();
  await nextFrames(page, 3);
  const [under, above] = [await boxOf(box), await boxOf(bar)];
  expect(under.y + under.height).toBeLessThanOrEqual(above.y);
});
