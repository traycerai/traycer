import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// A few hundred skills in a 600px pane: only the rows near the screen are
// drawn. The `skill-table-long` fixture mounts the real `SkillListTab` over
// `skill-000` to `skill-299`, in that order.

/** The heads, what a screen and a screen each way hold, and a block of 40 rows that reaches over at each end. */
const MOST_ROWS_DRAWN = 121;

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
    await page.keyboard.press("PageDown");
    await expect.poll(() => scrolledBy(pane)).toBeGreaterThan(before);
  }

  expect(await scrolledBy(pane)).toBeGreaterThan(3000);
  await expect(first).toBeFocused();
  await expect(first).not.toBeInViewport();
});
