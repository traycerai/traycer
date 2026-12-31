import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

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

/** One row of the long list, as it stands on screen. */
interface DrawnRow {
  readonly index: number;
  readonly title: string;
  readonly box: DOMRect;
}

/**
 * Scrolls `panel` down to the last of the list's `count` rows, and looks at
 * each view on the way: the drawn rows follow one another, each under its own
 * title, and leave no blank stretch in the panel. How many different titles
 * were drawn, the most rows drawn at once, and the first view that was wrong.
 */
function walkToTheLast(
  panel: Locator,
  count: number,
): Promise<{
  readonly titles: number;
  readonly mostDrawn: number;
  readonly fault: string | null;
}> {
  return panel.evaluate(async (node, total) => {
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    const rows = (): readonly DrawnRow[] =>
      [
        ...node.querySelectorAll<HTMLElement>(
          '[data-testid="dashboard-all-work"] tbody[data-index]',
        ),
      ].map((row) => ({
        index: Number(row.dataset.index),
        title:
          row.querySelector('[data-testid="factory-work-item-toggle"]')
            ?.textContent ?? "",
        box: row.getBoundingClientRect(),
      }));
    // The first fourteen rows are the fixture's own items; the long day's
    // deliveries follow them in order.
    const titles = new Map<number, string>();
    const faultOf = (drawn: readonly DrawnRow[]): string | null => {
      const first = drawn.at(0);
      const last = drawn.at(-1);
      if (first === undefined || last === undefined) return "no row drawn";
      const view = node.getBoundingClientRect();
      // Above the first row and under the last, the panel holds other things.
      let covered =
        first.index === 0 ? Math.max(view.top, first.box.top) : view.top;
      const end =
        last.index === total - 1
          ? Math.min(view.bottom, last.box.bottom)
          : view.bottom;
      for (const [at, { index, title, box }] of drawn.entries()) {
        if (index !== first.index + at)
          return `row ${String(index)} follows ${String(first.index + at - 1)}`;
        const expected =
          index < 14
            ? (titles.get(index) ?? title)
            : `Delivery ${String(index - 13)} of a long day`;
        if (title === "" || title !== expected)
          return `row ${String(index)} shows "${title}"`;
        if (box.bottom <= covered || box.top >= end) continue;
        if (box.top > covered + 1) return `blank above row ${String(index)}`;
        covered = box.bottom;
      }
      return covered < end - 1 ? `blank under row ${String(last.index)}` : null;
    };
    let mostDrawn = 0;
    let fault: string | null = null;
    for (let step = 0; step < total; step += 1) {
      let drawn = rows();
      fault = faultOf(drawn);
      // A view is drawn a frame or more after the scroll, and the next page of
      // the list arrives in its own time.
      for (let waited = 0; fault !== null && waited < 30; waited += 1) {
        await frame();
        drawn = rows();
        fault = faultOf(drawn);
      }
      if (fault !== null) break;
      mostDrawn = Math.max(mostDrawn, drawn.length);
      for (const { index, title } of drawn) titles.set(index, title);
      const from = node.scrollTop;
      node.scrollTop += node.clientHeight - 60;
      if (node.scrollTop === from && drawn.at(-1)?.index === total - 1) break;
      await frame();
    }
    return { titles: new Set(titles.values()).size, mostDrawn, fault };
  }, count);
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

  const rows = list.getByTestId("factory-work-item-toggle");
  const { titles, mostDrawn, fault } = await walkToTheLast(panel, 514);
  expect(fault).toBeNull();
  expect(titles).toBe(514);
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
