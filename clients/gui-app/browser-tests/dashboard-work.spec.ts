import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

/** Noon of the fixture's last day, its `DASHBOARD_NOW`. */
const NOW = new Date("2026-12-21T12:00:00Z");

test.use({ timezoneId: "UTC" });

async function openWork(page: Page, query: string): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.goto(`${fixture("task-dashboard")}?open=work${query}`);
  await page.getByRole("button", { name: "Open dashboard" }).click();
  await expect(
    page.getByTestId("factory-recent-work-row").first(),
  ).toBeVisible();
}

test("a list of 500 items draws the rows on screen, reaches the last one and goes back where it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 840, height: 700 });
  await openWork(page, "&answers=long");
  const panel = page.getByRole("tabpanel");
  const showAll = page.getByRole("button", { name: "Show all 514" });
  await panel.evaluate((node) => {
    node.scrollTop = 120;
  });
  await showAll.click();
  const list = page.getByTestId("dashboard-all-work");
  await expect(list.getByRole("button", { name: "All 514" })).toBeVisible();
  expect(await panel.evaluate((node) => node.scrollTop)).toBe(0);

  const titles = new Set<string>();
  const rows = list.getByTestId("factory-work-item-toggle");
  let mostDrawn = 0;
  await expect
    .poll(
      async () => {
        const drawn = await rows.allTextContents();
        mostDrawn = Math.max(mostDrawn, drawn.length);
        for (const title of drawn) titles.add(title);
        await panel.evaluate((node) => {
          node.scrollTop += node.clientHeight - 60;
        });
        await nextFrames(page, 2);
        return titles.size;
      },
      { intervals: [0], timeout: 20_000 },
    )
    .toBe(514);
  expect(mostDrawn).toBeLessThan(60);
  await expect(rows.filter({ hasText: "Delivery 500 of" })).toBeInViewport();

  await panel.evaluate((node) => {
    node.scrollTop = 0;
  });
  await list.getByRole("button", { name: "Back to Work" }).click();
  await expect(showAll).toBeFocused();
  expect(await panel.evaluate((node) => node.scrollTop)).toBe(120);
});

test("a very long reason wraps in the history on a phone and scrolls with the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWork(page, "&answers=longReason");
  await page.getByRole("button", { name: "Open defects: 1" }).click();
  const list = page.getByTestId("dashboard-all-work");
  await list.getByRole("button", { name: /^1 open/ }).click();
  const reason = list.getByTestId("factory-work-item-reason");
  await expect(reason).toBeVisible();
  const panel = page.getByRole("tabpanel");
  const fits = await panel.evaluate((node) => ({
    across: node.scrollWidth <= node.clientWidth,
    scrolls: node.scrollHeight > node.clientHeight,
  }));
  expect(fits).toEqual({ across: true, scrolls: true });
  const now = list.getByTestId("factory-work-item-now");
  await now.scrollIntoViewIfNeeded();
  await expect(now).toHaveText(/Not fixed yet\./);
  await expect(now).toBeInViewport();
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });
  for (const width of [390, 840]) {
    test(`a title opens its history, not what stands under it, at ${String(width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await openWork(page, "");
      const title = "Canvas comments stay fast as they build up";
      await page.getByRole("button", { name: title }).tap();
      await expect(
        page.getByRole("region", { name: `History of ${title}` }),
      ).toBeVisible();
    });
  }
});

test("keys page through the long list from a row, which keeps its focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 840, height: 700 });
  await openWork(page, "&answers=long");
  await page.getByRole("button", { name: "Show all 514" }).click();
  const panel = page.getByRole("tabpanel");
  const row = page
    .getByTestId("dashboard-all-work")
    .getByTestId("factory-work-item-toggle")
    .nth(4);
  const title = await row.textContent();
  await row.focus();
  let before = await panel.evaluate((node) => node.scrollTop);
  for (let press = 0; press < 6; press++) {
    await page.keyboard.press("PageDown");
    await expect
      .poll(() => panel.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(before);
    before = await panel.evaluate((node) => node.scrollTop);
  }
  await expect(page.locator(":focus")).toHaveText(title ?? "");
});

{
  test("a title or label of one long word stays in its column", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 840, height: 844 });
    await openWork(page, "&answers=longWords");
    await page.getByRole("button", { name: /^Show all/ }).click();
    const list = page.getByTestId("dashboard-all-work");
    await expect(list.getByTestId("dashboard-all-work-table")).toBeVisible();
    const over = await list.evaluate((node) =>
      [
        ...node.querySelectorAll(
          "[data-testid=factory-work-item-toggle], [data-testid=factory-work-item-label]",
        ),
      ].flatMap((element) => {
        const box = element.getBoundingClientRect();
        const cell = element.closest("th, td")?.getBoundingClientRect();
        if (box.width === 0 || cell === undefined) return [];
        return box.right > cell.right + 1 ? [element.textContent] : [];
      }),
    );
    expect(over).toEqual([]);
  });
}
