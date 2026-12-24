import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// A few hundred skills in a 600px pane: only the rows near the screen are
// drawn. The `skill-table-long` fixture mounts the real `SkillListTab` over
// `skill-000` to `skill-299`, in that order.

/** Three blocks of rows and the heads: what a screen and a screen each way hold. */
const MOST_ROWS_DRAWN = 81;

function skillName(index: number): string {
  return `skill-${String(index).padStart(3, "0")}`;
}

async function openTable(page: Page, query: string) {
  await page.goto(`${fixture("skill-table-long")}${query}`);
  const table = page.getByRole("table", { name: "Skills" });
  const first = table.getByRole("button", { name: /^skill-000/ });
  await expect(first).toBeVisible();
  const pane = page.locator("[data-settings-panel-pane]");
  return { table, first, pane };
}

function scrolledBy(pane: Locator): Promise<number> {
  return pane.evaluate((element) => element.scrollTop);
}

test("draws only the rows near the screen, and says how many there are", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");

  await expect(table).toHaveAttribute("aria-rowcount", "301");
  await expect
    .poll(() => table.getByRole("row").count())
    .toBeLessThanOrEqual(MOST_ROWS_DRAWN);

  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  await expect(
    table.getByRole("button", { name: /^skill-299/ }),
  ).toBeInViewport();
  await expect
    .poll(() => table.getByRole("row").count())
    .toBeLessThanOrEqual(MOST_ROWS_DRAWN);
});

test("keeps the heading of the rows on screen at the top, far down the list", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "?group=who");

  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });

  const heading = table.getByRole("button", { name: /^All of Acme/ });
  await expect
    .poll(async () => (await boxOf(heading)).y - (await boxOf(pane)).y)
    .toBeCloseTo(0, -1);
});

test("keeps the heading in view when its long group is folded from the middle", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "?group=who");
  await pane.evaluate((element) => {
    element.scrollTop = 5000;
  });
  const heading = table.getByRole("button", { name: /^All of Acme/ });

  await heading.click();

  await expect(heading).toHaveAttribute("aria-expanded", "false");
  await expect(heading).toBeInViewport();
});

test("is as long in a narrow pane as its rows are high there, before the far ones are drawn", async ({
  page,
}) => {
  const { table, pane } = await openTable(page, "");
  await pane.evaluate((element) => {
    element.style.width = "360px";
  });

  // Within five rows of the 300. A row is higher here than in a wide pane.
  const firstRow = table.getByRole("row").nth(1);
  await expect
    .poll(
      async () => (await boxOf(table)).height / (await boxOf(firstRow)).height,
    )
    .toBeCloseTo(300, -1);
  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    table.getByRole("button", { name: /^skill-299/ }),
  ).toBeInViewport();
});

test("passes no row over as Tab goes from one to the next", async ({
  page,
}) => {
  const { first } = await openTable(page, "");
  await first.focus();

  for (let index = 1; index <= 90; index += 1) {
    await page.keyboard.press("Tab");
    await expect(page.locator(":focus")).toContainText(skillName(index));
  }
});

test("goes on with PageDown after the focused row has left the screen", async ({
  page,
}) => {
  const { first, pane } = await openTable(page, "");
  await first.focus();

  for (let press = 0; press < 8; press += 1) {
    const before = await scrolledBy(pane);
    // A press while the list still moves can be lost in the browser.
    const atRest = pane.evaluate(
      (element) =>
        new Promise((resolve) => {
          element.addEventListener("scrollend", resolve, { once: true });
        }),
    );
    await page.keyboard.press("PageDown");
    await atRest;
    expect(await scrolledBy(pane)).toBeGreaterThan(before);
  }

  expect(await scrolledBy(pane)).toBeGreaterThan(3000);
  await expect(first).toBeFocused();
  await expect(first).not.toBeInViewport();
});

for (const { reader, focuses } of [
  { reader: "with nothing focused", focuses: false },
  { reader: "with the keyboard on it", focuses: true },
]) {
  test(`keeps a row in its place as skills come in above it, ${reader}`, async ({
    page,
  }) => {
    const { table, pane } = await openTable(page, "");
    await pane.evaluate((element) => {
      element.scrollTop = 5400;
    });
    // One of the last rows of a block of 25: three more rows above it would
    // push it into the next block, were the blocks counted from the top.
    const row = table.getByRole("button", { name: /^skill-123/ });
    await row.evaluate((element) => element.scrollIntoView());
    if (focuses) await row.focus();
    const before = await boxOf(row);

    // Pressed by script, because a click would take the focus.
    await page
      .getByRole("button", { name: "Add three skills" })
      .evaluate((button: HTMLButtonElement) => button.click());

    await expect(table).toHaveAttribute("aria-rowcount", "304");
    await expect
      .poll(async () => (await boxOf(row)).y)
      .toBeCloseTo(before.y, 0);
    if (focuses) await expect(row).toBeFocused();
  });
}
