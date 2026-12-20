import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const MIN_TITLE_WIDTH = 48;

function threadRow(page: Page, id: string): Locator {
  return page.locator(
    `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
  );
}

async function hitAtCentre(row: Locator): Promise<boolean> {
  return row.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return hit !== null && (hit === button || button.contains(hit));
  });
}

test("deep thread rows keep usable titles, hit targets and bounded indentation", async ({
  page,
}) => {
  await page.goto(
    `${fixture("task-panel-bot-row")}?nested=deep&col=256&theme=dark`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await expect(
    page.getByText("Sign-off follow-up at depth 10", { exact: true }),
  ).toBeVisible();
  await nextFrames(page, 3);

  const column = page.getByTestId("panel-column");
  const columnBox = await column.boundingBox();
  if (columnBox === null) throw new Error("thread column has no layout box");

  const depthRows: Array<{ readonly id: string; readonly level: number }> = [
    { id: "thread-billing", level: 1 },
    { id: "thread-rollback", level: 2 },
    { id: "thread-signoff", level: 3 },
    { id: "thread-flags", level: 2 },
    { id: "thread-invoice", level: 1 },
    ...Array.from({ length: 7 }, (_, index) => ({
      id: `thread-depth-${String(index + 4)}`,
      level: index + 4,
    })),
  ];
  const starts: number[] = [];

  for (const { id, level } of depthRows) {
    const row = threadRow(page, id);
    await expect(row).toBeVisible();
    const title = row.locator("span.truncate").first();
    const titleBox = await title.boundingBox();
    if (titleBox === null) throw new Error(`${id} title has no layout box`);
    expect(
      titleBox.width,
      `${id} needs room for at least three 16px title characters`,
    ).toBeGreaterThanOrEqual(MIN_TITLE_WIDTH);

    expect(await hitAtCentre(row), `${id} at rest`).toBe(true);
    await row.hover();
    await expect(
      row.locator("..").getByTestId(`epic-sidebar-more-${id}`),
    ).toBeVisible();
    expect(await hitAtCentre(row), `${id} while hovered`).toBe(true);

    const rowBox = await row.boundingBox();
    if (rowBox === null) throw new Error(`${id} has no layout box`);
    const rowRight = rowBox.x + rowBox.width;
    expect(
      rowRight <= columnBox.x + columnBox.width + 0.5,
      `${id} row right=${String(rowRight)}, column right=${String(columnBox.x + columnBox.width)}`,
    ).toBe(true);

    if (level >= 4) {
      const start = await row.evaluate((button) => {
        let element = button.parentElement;
        while (
          element !== null &&
          !element.classList.contains("before:-start-3")
        )
          element = element.parentElement;
        if (element === null)
          throw new Error("thread row has no elbow wrapper");
        return element.getBoundingClientRect().left;
      });
      starts.push(start);
    }
  }

  expect(starts).toHaveLength(7);
  expect(
    starts.every((start) => Math.abs(start - (starts[0] ?? start)) <= 0.5),
  ).toBe(true);
  for (const { id, level } of depthRows) {
    if (level < 4) continue;
    const row = threadRow(page, id);
    const place = row
      .locator("xpath=ancestor::div[contains(@class, 'ms-5.5')]")
      .first();
    expect(await place.getAttribute("style")).toContain(
      "--thread-indent: calc(var(--spacing) * 20.25)",
    );
    const rails = await place
      .locator('span[aria-hidden][class*="border-s"]')
      .count();
    expect(rails).toBeLessThanOrEqual(3);
  }
});
