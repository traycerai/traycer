import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * Where the app says what a payer owes for sandbox usage, at the narrow tile
 * and a wide window: the Costs rows on the grid of the rows around them, the
 * amount beside `Add credits ↗`, and every line that says it inside its row.
 */
const WIDTHS = [390, 1280] as const;

const LINES = [
  "refusal-personal",
  "refusal-team-member",
  "new-task-refused",
  "new-task-check",
  "transcript-team",
  "transcript-personal",
  "bot-failed-request",
] as const;

async function openFixture(
  page: Page,
  width: number,
  query: string,
): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture("sandbox-amount-due")}?${query}`);
  await expect(page.locator("html")).toHaveCSS("font-size", "16px");
  await expect(
    page
      .getByTestId("shot-costs-personal")
      .getByTestId("sandbox-card-payer-due-add-credits"),
  ).toBeVisible();
  await expect(
    page.getByTestId("shot-costs-team-member").getByTestId("sandbox-card-due"),
  ).toBeVisible();
  await nextFrames(page, 2);
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error("Expected an element box");
  return result;
}

async function lefts(cells: Locator): Promise<ReadonlySet<number>> {
  const all = await cells.all();
  const xs = await Promise.all(
    all.map(async (cell) => Math.round((await box(cell)).x)),
  );
  return new Set(xs);
}

async function fitsItsRow(locator: Locator): Promise<boolean> {
  return locator.evaluate(
    (element) => element.scrollWidth <= element.clientWidth,
  );
}

for (const width of WIDTHS) {
  test(`at ${String(width)}px what is owed sits on the Costs grid, the amount beside Add credits`, async ({
    page,
  }) => {
    await openFixture(page, width, "");
    // Every group of the tab, rates and ledger alike, shares one label
    // column and one value column.
    for (const name of ["costs-personal", "costs-team-member"]) {
      const panel = page
        .getByTestId(`shot-${name}`)
        .getByTestId("sandbox-card-cost");
      await expect(panel.getByTestId("sandbox-card-payer-due")).toBeVisible();
      expect((await lefts(panel.locator("dt"))).size).toBe(1);
      expect((await lefts(panel.locator("dd"))).size).toBe(1);
      expect(await fitsItsRow(panel)).toBe(true);
    }

    const owed = page
      .getByTestId("shot-costs-personal")
      .getByTestId("sandbox-card-payer-due");
    const amount = await box(owed.locator("span").first());
    const link = await box(
      owed.getByTestId("sandbox-card-payer-due-add-credits"),
    );
    expect(link.x).toBeGreaterThan(amount.x + amount.width);
    expect(link.y).toBeLessThan(amount.y + amount.height);
    expect(link.y + link.height).toBeGreaterThan(amount.y);
    // A member sees the team's amount with nothing to buy.
    await expect(
      page
        .getByTestId("shot-costs-team-member")
        .getByTestId("sandbox-card-payer-due-add-credits"),
    ).toHaveCount(0);
  });

  test(`at ${String(width)}px every line that says what is owed wraps inside its row`, async ({
    page,
  }) => {
    await openFixture(page, width, "");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    for (const name of LINES) {
      const section = page.getByTestId(`shot-${name}`);
      await expect(section).toBeVisible();
      expect(await fitsItsRow(section)).toBe(true);
    }
    await page.getByTestId("fixture-wake").click();
    const toast = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "You owe $12.34 for sandbox usage." });
    await expect(toast).toBeVisible();
    expect(await fitsItsRow(toast)).toBe(true);
    // A host's refusal names the team from what the app has read.
    await page.getByTestId("fixture-host-toast").click();
    const hostToast = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "acme owes $6.14 for sandbox usage." });
    await expect(hostToast).toBeVisible();
    expect(await fitsItsRow(hostToast)).toBe(true);
  });
}

test("at 390px a long team name wraps in the label column and leaves the values their room", async ({
  page,
}) => {
  await openFixture(page, 390, "team=northwind-platform-infrastructure");
  const panel = page
    .getByTestId("shot-costs-team-member")
    .getByTestId("sandbox-card-cost");
  const label = panel.locator("dt").filter({ hasText: "owes" });
  await expect(label).toHaveText("northwind-platform-infrastructure owes");
  expect((await box(label)).width).toBeLessThanOrEqual(
    (await box(panel)).width * 0.4 + 1,
  );
  expect((await lefts(panel.locator("dd"))).size).toBe(1);
  expect(await fitsItsRow(panel)).toBe(true);
});

test("at 1280px the card's refusal line keeps the sentence on one line", async ({
  page,
}) => {
  await openFixture(page, 1280, "");
  const sentence = page
    .getByTestId("shot-refusal-personal")
    .getByRole("alert")
    .locator(".text-destructive");
  await expect(sentence).toHaveText(
    "Couldn't resume api · you owe $12.34 for sandbox usage.",
  );
  expect(
    await sentence.evaluate((element) => element.getClientRects().length),
  ).toBe(1);
});
