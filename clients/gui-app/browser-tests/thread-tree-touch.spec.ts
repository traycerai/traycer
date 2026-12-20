import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { hitAreaOf } from "./support/hit-area.ts";

test.use({
  viewport: { width: 800, height: 900 },
  isMobile: true,
  hasTouch: true,
});

interface VerticalSegment {
  readonly top: number;
  readonly bottom: number;
}

interface ThreadLineMeasurement {
  readonly rows: ReadonlyArray<{
    readonly id: string;
    readonly level: number;
    readonly elbow: VerticalSegment;
    readonly elbowStart: number;
    readonly elbowX: number;
    readonly middle: number;
    readonly rails: ReadonlyArray<{
      readonly level: number;
      readonly x: number;
      readonly segment: VerticalSegment;
    }>;
  }>;
}

async function measureTree(page: Page): Promise<ThreadLineMeasurement> {
  return page.evaluate(() => {
    const rows = [
      { id: "thread-billing", level: 1 },
      { id: "thread-rollback", level: 2 },
      { id: "thread-signoff", level: 3 },
      { id: "thread-flags", level: 2 },
      { id: "thread-invoice", level: 1 },
    ];
    return {
      rows: rows.map(({ id, level }) => {
        const button = document.querySelector<HTMLElement>(
          `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
        );
        if (button === null) throw new Error(`no row ${id}`);
        let elbow = button.parentElement;
        while (elbow !== null && !elbow.classList.contains("before:-start-3"))
          elbow = elbow.parentElement;
        if (elbow === null) throw new Error(`no elbow for ${id}`);
        let place = elbow.parentElement;
        while (place !== null && !place.classList.contains("ms-5.5"))
          place = place.parentElement;
        if (place === null) throw new Error(`no place for ${id}`);

        const rect = elbow.getBoundingClientRect();
        const style = getComputedStyle(elbow, "::before");
        const top = rect.top + Number.parseFloat(style.top);
        const height = Number.parseFloat(style.height);
        const rowRect = button.getBoundingClientRect();
        return {
          id,
          level,
          elbow: { top, bottom: top + height },
          elbowStart: top,
          elbowX: rect.left + Number.parseFloat(style.left),
          middle: rowRect.top + rowRect.height / 2,
          rails: Array.from(
            place.querySelectorAll<HTMLElement>(
              'span[aria-hidden][class*="border-s"]',
            ),
            (rail) => {
              const railRect = rail.getBoundingClientRect();
              const value = rail.style.getPropertyValue("--thread-rail");
              const amount = Number.parseFloat(
                value.match(/([0-9.]+)\)/)?.[1] ?? "NaN",
              );
              return {
                level: Math.round(amount / 6.75) + 1,
                x: railRect.left,
                segment: { top: railRect.top, bottom: railRect.bottom },
              };
            },
          ),
        };
      }),
    };
  });
}

function expectContinuous(segments: ReadonlyArray<VerticalSegment>): void {
  const ordered = [...segments].sort((left, right) => left.top - right.top);
  expect(ordered.length).toBeGreaterThan(0);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    expect(current.top - previous.bottom <= 1).toBe(true);
  }
}

test("coarse pointer thread rails meet each elbow across 44px rows", async ({
  page,
}) => {
  await page.goto(`${fixture("task-panel-bot-row")}?nested=tree&col=384`);
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await expect(
    page.getByText("Invoice email wording", { exact: true }),
  ).toBeVisible();
  await nextFrames(page, 3);

  const tree = await measureTree(page);
  for (const row of tree.rows) {
    const element = page.locator(
      `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${row.id}"]`,
    );
    const box = await element.boundingBox();
    if (box === null) throw new Error(`${row.id} has no layout box`);
    expect(box.height).toBeGreaterThanOrEqual(43.5);
  }

  for (const level of [1, 2]) {
    const lineRows = tree.rows.filter((row) => row.level === level);
    const segments = [
      ...lineRows.map((row) => row.elbow),
      ...tree.rows.flatMap((row) =>
        row.rails
          .filter((rail) => rail.level === level)
          .map((rail) => rail.segment),
      ),
    ];
    expectContinuous(segments);
    const firstId = level === 1 ? "thread-billing" : "thread-rollback";
    const lastId = level === 1 ? "thread-invoice" : "thread-flags";
    const firstRow = lineRows.find((row) => row.id === firstId);
    const lastRow = lineRows.find((row) => row.id === lastId);
    if (firstRow === undefined || lastRow === undefined)
      throw new Error(`line level ${level} has no endpoint rows`);
    for (const row of tree.rows) {
      for (const rail of row.rails.filter((item) => item.level === level)) {
        expect(Math.abs(rail.x - firstRow.elbowX)).toBeLessThanOrEqual(0.5);
      }
    }
    const touchesElbowStart = segments.some(
      (segment) =>
        segment.top <= firstRow.elbowStart + 1 &&
        segment.bottom >= firstRow.elbowStart - 1,
    );
    expect(touchesElbowStart).toBe(true);
    expect(
      Math.abs(
        Math.max(...segments.map((segment) => segment.bottom)) - lastRow.middle,
      ),
    ).toBeLessThanOrEqual(1);
  }
});

test.describe("phone drawer at the level-two indent cap", () => {
  test.use({
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("keeps the capped rows and their touch controls inside the drawer", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?nested=deep&depth=4&drawer=1&col=262.4`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await expect(
      page.getByText("Sign-off follow-up at depth 4", { exact: true }),
    ).toBeVisible();
    await nextFrames(page, 3);

    const column = page.getByTestId("panel-column");
    const columnBox = await column.boundingBox();
    if (columnBox === null) throw new Error("drawer thread column has no box");
    const rows = page.getByTestId("task-panel-thread-row");
    const rowIds = await rows.evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("data-sidebar-node-id")),
    );
    expect(rowIds).toContain("thread-signoff");
    expect(rowIds).toContain("thread-depth-4");

    for (const row of await rows.all()) {
      const box = await row.boundingBox();
      if (box === null) throw new Error("drawer thread row has no box");
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(columnBox.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(
        columnBox.x + columnBox.width + 0.5,
      );
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);

    const rowStart = async (id: string): Promise<number> => {
      const row = page.locator(
        `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
      );
      return row.evaluate((button) => {
        let elbow = button.parentElement;
        while (elbow !== null && !elbow.classList.contains("before:-start-3"))
          elbow = elbow.parentElement;
        if (elbow === null) throw new Error("thread row has no elbow");
        return elbow.getBoundingClientRect().left;
      });
    };
    expect(
      Math.abs(
        (await rowStart("thread-signoff")) - (await rowStart("thread-depth-4")),
      ),
    ).toBeLessThanOrEqual(0.5);

    const depthFour = page.locator(
      '[data-testid="task-panel-thread-row"][data-sidebar-node-id="thread-depth-4"]',
    );
    const title = depthFour.locator("span.truncate").first();
    const titleBox = await title.boundingBox();
    if (titleBox === null) throw new Error("depth-four title has no box");
    expect(titleBox.width).toBeGreaterThanOrEqual(120);
    await expect(depthFour).toHaveClass(/\bpe-10\b/u);

    const more = page.getByTestId("epic-sidebar-more-thread-depth-4");
    const menuArea = await hitAreaOf(more);
    expect(menuArea.width).toBe(36);
    expect(menuArea.height).toBe(26);

    const box = await depthFour.boundingBox();
    if (box === null) throw new Error("depth-four row has no box");
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await depthFour.dispatchEvent("pointerdown", {
      pointerType: "touch",
      pointerId: 8,
      isPrimary: true,
      clientX: point.x,
      clientY: point.y,
    });
    await expect(page.getByRole("menu")).toBeVisible();
    await depthFour.dispatchEvent("pointerup", {
      pointerType: "touch",
      pointerId: 8,
      isPrimary: true,
      clientX: point.x,
      clientY: point.y,
    });
  });
});
