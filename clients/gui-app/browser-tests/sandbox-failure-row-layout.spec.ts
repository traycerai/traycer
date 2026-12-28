import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

async function openPanel(page: Page, search: string): Promise<void> {
  await page.goto(`${fixture("sandbox-failure-row-layout")}${search}`);
  await expect(page.locator("html")).toHaveCSS("font-size", "16px");
  await expect(page.getByTestId("sandboxes-row")).toHaveCount(2);
  await nextFrames(page, 2);
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error("Expected a sandbox row element box");
  return result;
}

/** Where an element's words are drawn, which its own box need not show. */
async function textBox(locator: Locator) {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right } = range.getBoundingClientRect();
    return { left, right };
  });
}

test("at 1280px the sandbox rows share their columns and each keeps its actions behind one menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPanel(page, "");
  const columns = [];
  for (const row of await page.getByTestId("sandboxes-row").all()) {
    const name = await box(row.getByTestId("sandboxes-row-name"));
    const state = await box(row.getByTestId("sandboxes-row-state"));
    const cost = row.getByTestId("sandboxes-row-cost");
    const costText = await textBox(cost);
    for (const line of await row
      .locator(
        '[data-testid="sandboxes-row-state"], [data-testid="sandboxes-row-next"]',
      )
      .all()) {
      const drawn = await box(line);
      expect(drawn.x).toBeGreaterThanOrEqual(name.x + name.width);
      expect(drawn.x + drawn.width).toBeLessThanOrEqual((await box(cost)).x);
    }
    expect(
      await row.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    columns.push({
      name: name.x,
      state: state.x,
      costEnd: costText.right,
      costWidth: costText.right - costText.left,
      menu: (await box(row.getByTestId("sandbox-row-menu"))).x,
    });
  }
  const [first, second] = columns;
  // The two costs differ in width, so a shared end is the column's doing.
  expect(Math.abs(first.costWidth - second.costWidth)).toBeGreaterThan(8);
  expect(second.name).toBeCloseTo(first.name, 0);
  expect(second.state).toBeCloseTo(first.state, 0);
  expect(second.costEnd).toBeCloseTo(first.costEnd, 0);
  expect(second.menu).toBeCloseTo(first.menu, 0);

  const failed = page.locator('[data-sandbox-row="settings-failure"]');
  const trigger = failed.getByTestId("sandbox-row-menu");
  await expect(trigger).toHaveAccessibleName(
    "Actions for Sandbox — environment settings could not be applied",
  );
  await trigger.click();
  const menu = page.getByTestId("sandbox-row-menu-content");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Retry applying",
    "Open terminal",
    "Stop",
    "Choose another host",
    "Rename",
    "Destroy",
  ]);
  await expect(menu).toBeInViewport({ ratio: 1 });
});

test("at 1280px a cost wider than its share is cut at 24% of the list, and leaves the name and the status their room", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPanel(page, "?rows=wide-cost");
  const row = page.getByTestId("sandboxes-row").first();
  const cost = row.getByTestId("sandboxes-row-cost");
  const listWidth = (await box(page.getByRole("list").filter({ has: row })))
    .width;
  expect((await box(cost)).width).toBeLessThanOrEqual(listWidth * 0.24);
  expect(
    await cost.evaluate((element) => ({
      cut: element.scrollWidth > element.clientWidth,
      textOverflow: getComputedStyle(element).textOverflow,
    })),
  ).toEqual({ cut: true, textOverflow: "ellipsis" });
  const name = await box(row.getByTestId("sandboxes-row-name"));
  const state = await box(row.getByTestId("sandboxes-row-state"));
  expect(name.width).toBeGreaterThan((await box(cost)).width);
  expect(state.width).toBeGreaterThan(0);
  expect(state.x + state.width).toBeLessThanOrEqual((await box(cost)).x);
});

test("at the width the list has in the Settings window of a 1100px app window, a row keeps a 20-character name, its idle rule and its cost whole on two lines", async ({
  page,
}) => {
  await page.setViewportSize({ width: 684, height: 800 });
  await openPanel(page, "?rows=idle");
  expect((await box(page.getByRole("tabpanel"))).width).toBe(620);
  const columns = [];
  for (const row of await page.getByTestId("sandboxes-row").all()) {
    const name = row.getByTestId("sandboxes-row-name");
    const state = row.getByTestId("sandboxes-row-state");
    const next = row.getByTestId("sandboxes-row-next");
    const cost = row.getByTestId("sandboxes-row-cost");
    await expect(name).toHaveText("stale-command-checks");
    await expect(next).toHaveText("Suspends after 1 h 30 min idle");
    await expect(cost).toContainText("–");
    // The name and the idle rule truncate inside their line; the cost, itself.
    for (const words of [name.locator("span"), next.locator("span"), cost]) {
      expect(
        await words.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    }
    const nameBox = await box(name);
    const stateBox = await box(state);
    expect(stateBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
    expect(stateBox.y).toBeLessThan(nameBox.y + nameBox.height);
    const costText = await textBox(cost);
    const tick = row.getByTestId("sandboxes-row-select");
    await expect(tick).toBeVisible();
    columns.push({
      tick: (await box(tick)).x,
      state: stateBox.x,
      costEnd: costText.right,
      costWidth: costText.right - costText.left,
      menu: (await box(row.getByTestId("sandbox-row-menu"))).x,
    });
  }
  const [first, second] = columns;
  expect(Math.abs(first.costWidth - second.costWidth)).toBeGreaterThan(8);
  expect(second.tick).toBeCloseTo(first.tick, 0);
  expect(second.state).toBeCloseTo(first.state, 0);
  expect(second.costEnd).toBeCloseTo(first.costEnd, 0);
  expect(second.menu).toBeCloseTo(first.menu, 0);
});

test("at 390px a sandbox row puts its status under the name and cuts a long name short", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPanel(page, "");
  for (const row of await page.getByTestId("sandboxes-row").all()) {
    const bounds = await box(row);
    const name = await box(row.getByTestId("sandboxes-row-name"));
    // What it is for takes a whole line, as far as the menu, so it is not cut
    // at the name's column.
    const purposeLine = row.getByTestId("sandboxes-row-purpose");
    const purpose = await box(purposeLine);
    const trigger = await box(row.getByTestId("sandbox-row-menu"));
    expect(purpose.x).toBeCloseTo(name.x, 0);
    expect(purpose.y).toBeGreaterThanOrEqual(name.y + name.height);
    expect(purpose.x + purpose.width).toBeCloseTo(trigger.x + trigger.width, 0);
    expect(
      await purposeLine
        .locator("span")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    const padding = await row
      .locator(":scope > div")
      .evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).paddingLeft),
      );
    // The first cell, which the tick box leads, starts at the row's padding.
    const tick = await box(row.getByTestId("sandboxes-row-select"));
    expect(tick.x - bounds.x).toBeCloseTo(padding, 0);
    for (const line of await row
      .locator(
        '[data-testid="sandboxes-row-state"], [data-testid="sandboxes-row-next"]',
      )
      .all()) {
      const drawn = await box(line);
      expect(drawn.y).toBeGreaterThanOrEqual(purpose.y + purpose.height);
      expect(drawn.y + drawn.height).toBeLessThanOrEqual(
        bounds.y + bounds.height,
      );
      expect(drawn.x).toBeGreaterThanOrEqual(bounds.x);
      expect(drawn.x + drawn.width).toBeLessThanOrEqual(
        bounds.x + bounds.width,
      );
    }
    for (const beside of [
      row.getByTestId("sandboxes-row-cost"),
      row.getByTestId("sandbox-row-menu"),
    ]) {
      await expect(beside).toBeInViewport({ ratio: 1 });
      const drawn = await box(beside);
      const middle = drawn.y + drawn.height / 2;
      expect(middle).toBeGreaterThan(name.y);
      expect(middle).toBeLessThan(name.y + name.height);
    }
  }
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  const longName = page
    .locator('[data-sandbox-row="settings-failure"]')
    .getByTestId("sandboxes-row-name")
    .locator("span");
  expect(
    await longName.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        overflows: element.scrollWidth > element.clientWidth,
        textOverflow: style.textOverflow,
        lines: Math.round(
          element.getBoundingClientRect().height /
            Number.parseFloat(style.lineHeight),
        ),
      };
    }),
  ).toEqual({ overflows: true, textOverflow: "ellipsis", lines: 1 });
});

test("at 390px ticking a row brings the Destroy bar into view without moving the rows, and it ends up below them", async ({
  page,
}) => {
  // Short enough that the place after the rows is below the fold.
  await page.setViewportSize({ width: 390, height: 600 });
  await openPanel(page, "");
  const rows = page.getByTestId("sandboxes-row");
  // Bring the first row into view while keeping the place after the rows below
  // the fold, so clicking its checkbox tests sticky bar layout rather than
  // scrolling past the cost card above the list.
  await rows.first().evaluate((element) => {
    element.scrollIntoView({ block: "end" });
  });
  await nextFrames(page, 2);
  const before = await box(rows.first());
  const lastBefore = await box(rows.last());
  expect(lastBefore.y + lastBefore.height).toBeGreaterThan(600);

  await page
    .getByRole("checkbox", {
      name: "Select Sandbox — environment settings could not be applied",
    })
    .click();
  const bar = page.getByTestId("sandboxes-selection-action-bar");
  await expect(bar).toBeInViewport({ ratio: 1 });
  expect((await box(rows.first())).y).toBeCloseTo(before.y, 0);

  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await nextFrames(page, 2);
  const last = await box(rows.last());
  expect((await box(bar)).y).toBeGreaterThanOrEqual(last.y + last.height);
  await expect(bar).toBeInViewport({ ratio: 1 });
});

test("at 390px a row folds out under its name, and what it scrolls to stops above the Destroy bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await openPanel(page, "");
  const last = page.getByTestId("sandboxes-row").last();
  await last.getByRole("checkbox").click();
  await last.getByTestId("sandboxes-row-state").click();
  const foldOut = last.getByTestId("sandboxes-row-quick-look");
  const link = foldOut.getByRole("button", { name: "More in Hosts" });
  const bar = page.getByTestId("sandboxes-selection-action-bar");
  await expect(link).toBeVisible();
  expect((await box(foldOut.locator(":scope > div"))).x).toBeCloseTo(
    (await box(last.getByTestId("sandboxes-row-name"))).x,
    0,
  );

  // Scrolled so that the bar is over the link.
  await link.evaluate((element) => {
    const { bottom } = element.getBoundingClientRect();
    window.scrollBy(0, bottom - window.innerHeight + 30);
  });
  await nextFrames(page, 2);
  const covered = await box(link);
  expect(covered.y + covered.height).toBeGreaterThan((await box(bar)).y);
  await last.getByTestId("sandbox-row-menu").focus();
  await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  await nextFrames(page, 2);

  const clear = await box(link);
  expect(clear.y + clear.height).toBeLessThanOrEqual((await box(bar)).y);
});
