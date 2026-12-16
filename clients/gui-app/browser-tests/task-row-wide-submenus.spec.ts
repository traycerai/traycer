import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Representative checks for the wide "Add to group" submenu
// (`use-wide-submenu.ts`), exercised on the live left side strip at a narrow
// 360px viewport where a press near the left edge leaves the least room. At
// this width Labels is not a submenu but a row that opens a sheet.

const NARROW = { width: 360, height: 780 } as const;
const STRIP_URL = `${fixture("side-tab-strip")}?edge=left`;

async function openStrip(page: Page): Promise<void> {
  await page.goto(STRIP_URL);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
}

/** Right-clicks an ungrouped task row near its left edge, where a submenu has the least room. */
async function openRowMenuAtEdge(page: Page): Promise<void> {
  const row = page.getByTestId("tab-epic-fixture-delta");
  const box = await row.boundingBox();
  if (box === null) throw new Error("no task row");
  await page.mouse.click(box.x + 24, box.y + box.height / 2, {
    button: "right",
  });
  await expect(page.getByRole("menu").first()).toBeVisible();
}

function expectOnScreen(
  box: { x: number; y: number; width: number; height: number } | null,
): void {
  expect(box).not.toBeNull();
  if (box === null) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(NARROW.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(NARROW.height);
}

async function expectOneLine(text: Locator): Promise<void> {
  await expect(text).toBeVisible();
  const lines = await text.evaluate((element) => {
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    const tolerance = Number.isFinite(lineHeight) ? lineHeight / 2 : 8;
    const tops: number[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      if ((node.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects()))
        tops.push(rect.top);
    }
    tops.sort((a, b) => a - b);
    let count = 0;
    let previous = Number.NEGATIVE_INFINITY;
    for (const top of tops) {
      if (top - previous > tolerance) count += 1;
      previous = top;
    }
    return count;
  });
  expect(lines).toBe(1);
}

async function expectSubmenuReadable(
  page: Page,
  oneLineTexts: readonly string[],
): Promise<void> {
  await expect(page.getByRole("menu")).toHaveCount(2);
  await nextFrames(page, 4);
  const submenu = page.getByRole("menu").last();
  expectOnScreen(await submenu.boundingBox());
  const { width, natural, screen } = await submenu.evaluate((element) => {
    const clone = element.cloneNode(true);
    if (!(clone instanceof HTMLElement)) throw new Error("not an element");
    clone.removeAttribute("id");
    clone.style.cssText =
      "position:fixed;left:0;top:0;width:max-content;max-width:none;translate:none;transform:none;visibility:hidden";
    document.body.append(clone);
    const naturalWidth = clone.getBoundingClientRect().width;
    clone.remove();
    return {
      width: element.getBoundingClientRect().width,
      natural: naturalWidth,
      screen: window.innerWidth,
    };
  });
  expect(natural).toBeGreaterThan(0);
  expect(width).toBeGreaterThanOrEqual(Math.min(natural, screen) - 1);
  for (const label of oneLineTexts) {
    await expectOneLine(submenu.getByText(label, { exact: true }));
  }
}

test.use({ viewport: NARROW, deviceScaleFactor: 1 });

test("Add to group submenu opened near the left edge stays readable, on screen, and open under the pointer", async ({
  page,
}) => {
  await page.clock.install();
  await openStrip(page);
  await openRowMenuAtEdge(page);

  await page.getByRole("menuitem", { name: "Add to group" }).hover();
  await expectSubmenuReadable(page, ["New group…", "Work"]);
  // Radix's submenu timers (100 ms to open, 300 ms of pointer grace) run on
  // the installed clock: advancing past them proves the submenu stays open.
  await page.clock.runFor(600);
  await expect(page.getByRole("menu")).toHaveCount(2);
});

test("the keyboard moving to another row closes a submenu a resting pointer held open, leaving one submenu", async ({
  page,
}) => {
  await page.clock.install();
  await openStrip(page);
  await openRowMenuAtEdge(page);
  const menu = page.getByRole("menu").first();
  const appearance = page.getByRole("menuitem", {
    name: "Task appearance",
    exact: true,
  });
  await appearance.hover();
  await expect(page.getByRole("menu")).toHaveCount(2);
  await nextFrames(page, 10);

  // The mouse stays where it is: only the keyboard moves from here.
  await page.keyboard.press("ArrowDown");
  await nextFrames(page, 4);
  await page.keyboard.press("ArrowRight");
  await nextFrames(page, 10);
  // Past Radix's 300 ms of pointer grace, so a late close would have landed.
  await page.clock.runFor(600);

  await expect(appearance).not.toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("menu")).toHaveCount(2);
  await expect(
    menu.locator('[role="menuitem"][aria-expanded="true"]'),
  ).toHaveCount(1);
});

test.describe("at a desktop width", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a diagonal move from Labels down toward the panel, across the rows under it, keeps the panel open with its search field focused", async ({
    page,
  }) => {
    await page.clock.install();
    await openStrip(page);
    await openRowMenuAtEdge(page);
    const menu = page.getByRole("menu").first();
    const labels = menu.getByRole("menuitem", { name: "Labels", exact: true });
    const taskAppearance = menu.getByRole("menuitem", {
      name: "Task appearance",
      exact: true,
    });
    await labels.hover();
    await expect(page.getByRole("menu")).toHaveCount(2);
    const search = page.getByRole("textbox", { name: "Search labels" });
    await expect(search).toBeFocused();
    await nextFrames(page, 4);

    // From the left of the Labels row to the lower part of the panel: the
    // path leaves the menu across "Task appearance" and the rows after it, in
    // a few steps, as a hand makes it within Radix's 300 ms of pointer grace.
    const from = await labels.boundingBox();
    const panel = await page.getByRole("menu").last().boundingBox();
    if (from === null || panel === null) throw new Error("nothing to move on");
    await page.mouse.move(from.x + 24, from.y + from.height / 2);
    await page.mouse.move(panel.x + 40, panel.y + panel.height * 0.9, {
      steps: 10,
    });
    await nextFrames(page, 10);
    // Past Radix's 300 ms of pointer grace, so a late close would have landed.
    await page.clock.runFor(600);

    await expect(page.getByRole("menu")).toHaveCount(2);
    await expect(search).toBeFocused();
    await expect(taskAppearance).not.toHaveAttribute("aria-expanded", "true");
  });
});

test.describe("at a desktop width, in a task's own menu", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a label being typed keeps the keyboard while the pointer rests on a row of the menu beside the panel, and Enter creates it instead of running the row", async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto(fixture("task-labels-menu"));
    await page.waitForFunction("window.__taskLabelsMenuProbe?.ready === true");
    await nextFrames(page, 4);
    await page.getByRole("button", { name: "Task row" }).click({
      button: "right",
    });
    const menu = page.getByRole("menu").first();
    await menu.getByRole("menuitem", { name: "Labels", exact: true }).hover();
    await expect(page.getByRole("menu")).toHaveCount(2);
    await page.getByRole("button", { name: "New label" }).click();
    const name = page.getByRole("textbox", { name: "Name of the new label" });
    await expect(name).toBeFocused();
    await page.keyboard.type("Park");

    // The pointer comes to rest on "Close Tab". Radix focuses each row the
    // pointer rests on, which would take the keyboard: the typing would land
    // in the menu, and Enter would close the tab.
    const closeTab = await menu
      .getByRole("menuitem", { name: "Close Tab" })
      .boundingBox();
    if (closeTab === null) throw new Error("no Close Tab row");
    await page.mouse.move(
      closeTab.x + closeTab.width / 2,
      closeTab.y + closeTab.height / 2,
      { steps: 8 },
    );
    await nextFrames(page, 4);
    await page.clock.runFor(600);
    await expect(name).toBeFocused();
    await page.keyboard.type("ed draft");
    await page.keyboard.press("Enter");

    // What Enter on Create leaves: the editor closed, the search focused.
    await expect(
      page.getByRole("textbox", { name: "Search labels" }),
    ).toBeFocused();
    await expect(name).toBeHidden();
    expect(
      await page.evaluate("window.__taskLabelsMenuProbe.ranCommands()"),
    ).toEqual([]);
    const sent = await page.evaluate(
      "window.__taskLabelsMenuProbe.organizationCommands()",
    );
    expect(sent).toEqual([
      {
        kind: "catalog",
        command: expect.objectContaining({
          operation: "create",
          name: "Parked draft",
        }),
      },
      {
        kind: "labels",
        taskId: "fixture-task",
        operations: [expect.objectContaining({ operation: "attach" })],
      },
    ]);
  });

  test("a label being edited keeps the panel, its draft and the keyboard while the pointer crosses the menu beside it, and again on the way back", async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto(fixture("task-labels-menu"));
    await page.waitForFunction("window.__taskLabelsMenuProbe?.ready === true");
    await nextFrames(page, 4);
    await page.getByRole("button", { name: "Task row" }).click({
      button: "right",
    });
    const menu = page.getByRole("menu").first();
    await menu.getByRole("menuitem", { name: "Labels", exact: true }).hover();
    await expect(page.getByRole("menu")).toHaveCount(2);
    await page.getByRole("button", { name: "New label" }).click();
    const name = page.getByRole("textbox", { name: "Name of the new label" });
    const panel = page.getByRole("menu", { name: "Labels" });
    await expect(name).toBeFocused();
    await page.keyboard.type("Chor");

    // Radix focuses each row of the menu the pointer crosses: left there, the
    // keyboard would be in the menu, and the panel would close on the focus
    // that left it.
    const form = await name.boundingBox();
    const taskAppearance = await menu
      .getByRole("menuitem", { name: "Task appearance" })
      .boundingBox();
    if (form === null || taskAppearance === null)
      throw new Error("no name field or Task appearance row");
    await page.mouse.move(form.x + form.width / 2, form.y + form.height / 2);
    await page.mouse.move(
      taskAppearance.x + taskAppearance.width / 2,
      taskAppearance.y + taskAppearance.height / 2,
      { steps: 8 },
    );
    await nextFrames(page, 4);
    await page.clock.runFor(600);
    await expect(panel).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("Chor");

    await page.mouse.move(form.x + form.width / 2, form.y + form.height / 2, {
      steps: 8,
    });
    await nextFrames(page, 4);
    await page.clock.runFor(600);
    await expect(panel).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("Chor");
  });
});

test.describe("on touch", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Add to group submenu rows meet the menu's touch floor, match Labels on one line, and have no horizontal overflow", async ({
    page,
  }) => {
    await openStrip(page);
    await openRowMenuAtEdge(page);
    const menu = page.getByRole("menu").first();
    const readTouchRow = (row: Locator) =>
      row.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const rootFontSize = Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        const minHeight = Number.parseFloat(
          getComputedStyle(element).minHeight,
        );
        let overflow = element.scrollWidth - element.clientWidth;
        for (const child of element.querySelectorAll("*")) {
          overflow = Math.max(
            overflow,
            child.getBoundingClientRect().right - box.right,
          );
        }
        let lines = 1;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (
          let node = walker.nextNode();
          node !== null;
          node = walker.nextNode()
        ) {
          const range = document.createRange();
          range.selectNodeContents(node);
          overflow = Math.max(
            overflow,
            range.getBoundingClientRect().right - box.right,
          );
          lines = Math.max(
            lines,
            new Set(
              [...range.getClientRects()].map((rect) => Math.round(rect.top)),
            ).size,
          );
        }
        return {
          height: box.height,
          minHeight,
          expectedFloor: 2.75 * rootFontSize,
          overflow: Math.max(0, overflow),
          lines,
        };
      });

    const menuSettled = (target: Locator) =>
      target.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );

    await menuSettled(menu);
    const labels = await readTouchRow(
      menu.getByRole("menuitem", { name: "Labels", exact: true }),
    );
    expect(labels.minHeight).toBeCloseTo(labels.expectedFloor, 1);
    expect(labels.height).toBeGreaterThanOrEqual(labels.minHeight - 0.5);

    await menu
      .getByRole("menuitem", { name: "Add to group", exact: true })
      .hover();
    await expect(page.getByRole("menu")).toHaveCount(2);
    const submenu = page.getByRole("menu").last();
    await menuSettled(submenu);
    const rows = submenu.getByRole("menuitem");
    const count = await rows.count();
    expect(count).toBeGreaterThanOrEqual(2);
    for (let index = 0; index < count; index += 1) {
      const reading = await readTouchRow(rows.nth(index));
      expect(reading.minHeight).toBeCloseTo(reading.expectedFloor, 1);
      expect(reading.height).toBeGreaterThanOrEqual(reading.minHeight - 0.5);
      if (reading.lines === 1) {
        expect(reading.height).toBeCloseTo(labels.height, 0);
      }
      expect(reading.overflow).toBeLessThanOrEqual(0.5);
    }
  });
});
