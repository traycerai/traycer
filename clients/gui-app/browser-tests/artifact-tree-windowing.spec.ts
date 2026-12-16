import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  boxOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures.ts";

// The task's artifact tree in real Chrome, over a task of 60 specs and a
// source checkout of a few thousand files under `scratch/`. The tree mounts
// only the rows in and near its scroll region, so what jsdom cannot decide is
// here: that scrolling it never shows a blank band or two rows on top of each
// other, that Tab walks across the edge of the mounted rows, and that a drag
// with auto-scroll can leave the rows it started on and land on rows that were
// not mounted when it began.

declare global {
  interface Window {
    __artifactTreeProbe?: {
      readonly ready: true;
      readonly sourceId: string;
      readonly targetId: string;
      readonly unreadIds: ReadonlyArray<string>;
      readonly expandAllFolders: () => void;
      readonly collapseAllFolders: () => void;
      readonly parentOf: (id: string) => string | null;
      readonly reparentTarget: () => string | null;
      readonly enterSelection: () => void;
      readonly selectedCount: () => number;
    };
  }
}

/** The most rows the window may mount: a viewport, its overscan and the rows held for focus. */
const MOUNTED_ROW_LIMIT = 60;

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(fixture("artifact-tree-windowing"));
  await page.waitForFunction(() => window.__artifactTreeProbe?.ready === true);
  await expect(page.getByTestId("epic-sidebar-item-spec-0")).toBeVisible();
  await nextFrames(page, 4);
}

function region(page: Page): Locator {
  return page.getByTestId("epic-artifact-tree-region");
}

function row(page: Page, id: string): Locator {
  return page.getByTestId(`epic-sidebar-item-${id}`);
}

test("scrolling the whole list leaves no blank band and no overlapping rows", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    window.__artifactTreeProbe?.expandAllFolders();
  });
  // Every folder open: the list is now thousands of rows long.
  await expect
    .poll(() => region(page).evaluate((node) => node.scrollHeight))
    .toBeGreaterThan(50_000);

  // A real wheel first: the browser's own scrolling moves the offset.
  const box = await boxOf(region(page));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 900 }], 0);
  await expect
    .poll(() => region(page).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);

  // Then the whole list, a viewport at a time, checking each stop.
  const report = await region(page).evaluate(async (scroller) => {
    const frames = (count: number): Promise<void> =>
      new Promise((resolve) => {
        let seen = 0;
        const tick = (): void => {
          seen += 1;
          if (seen >= count) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    const problems: string[] = [];
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    let stops = 0;
    let mostMounted = 0;
    for (let top = 0; ; top = Math.min(top + scroller.clientHeight, maxTop)) {
      scroller.scrollTop = top;
      await frames(3);
      stops += 1;
      const view = scroller.getBoundingClientRect();
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-row-key]")]
        .map((element) => element.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      mostMounted = Math.max(mostMounted, rows.length);
      for (let index = 1; index < rows.length; index += 1) {
        if (rows[index].top < rows[index - 1].bottom - 0.5) {
          problems.push(
            `rows overlap at scrollTop ${String(scroller.scrollTop)}`,
          );
          break;
        }
      }
      const shown = rows.filter(
        (rect) => rect.bottom > view.top && rect.top < view.bottom,
      );
      const first = shown.at(0);
      const last = shown.at(-1);
      if (first === undefined || last === undefined) {
        problems.push(
          `no row in view at scrollTop ${String(scroller.scrollTop)}`,
        );
      } else {
        // The list sits inside the region's own 4px padding.
        if (first.top > view.top + 8) {
          problems.push(
            `blank band above at scrollTop ${String(scroller.scrollTop)}`,
          );
        }
        if (top < maxTop && last.bottom < view.bottom - 1) {
          problems.push(
            `blank band below at scrollTop ${String(scroller.scrollTop)}`,
          );
        }
        for (let index = 1; index < shown.length; index += 1) {
          if (shown[index].top > shown[index - 1].bottom + 1) {
            problems.push(
              `gap between rows at scrollTop ${String(scroller.scrollTop)}`,
            );
            break;
          }
        }
      }
      if (top >= maxTop) break;
    }
    return { problems, stops, mostMounted, total: scroller.scrollHeight };
  });

  expect(report.problems).toEqual([]);
  // The task is thousands of rows long, and every stop mounted only a window.
  expect(report.total).toBeGreaterThan(50_000);
  expect(report.stops).toBeGreaterThan(50);
  expect(report.mostMounted).toBeLessThan(MOUNTED_ROW_LIMIT);
});

test("Tab walks from the last visible row onto the next one and scrolls it into view", async ({
  page,
}) => {
  await open(page);
  const scroller = region(page);
  const start = await scroller.evaluate((node) => {
    const view = node.getBoundingClientRect();
    const visible = [...node.querySelectorAll<HTMLElement>("[data-index]")]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.top >= view.top && rect.bottom <= view.bottom;
      })
      .map((element) => Number(element.dataset.index));
    return Math.max(...visible);
  });
  const lastVisible = scroller.locator(`[data-index="${String(start)}"]`);
  await lastVisible.locator("button").first().focus();
  const focusedIndex = (): Promise<number | null> =>
    page.evaluate(() => {
      const shell =
        document.activeElement?.closest<HTMLElement>("[data-index]");
      return shell === null || shell === undefined
        ? null
        : Number(shell.dataset.index);
    });
  await expect.poll(focusedIndex).toBe(start);

  // The row after the window's last visible one is mounted before it is focused.
  await expect(
    scroller.locator(`[data-index="${String(start + 1)}"]`),
  ).toHaveCount(1);
  for (
    let presses = 0;
    presses < 6 && (await focusedIndex()) === start;
    presses += 1
  ) {
    await page.keyboard.press("Tab");
  }
  await expect.poll(focusedIndex).toBe(start + 1);

  // The focused control, not the row around it, is what the browser scrolls
  // into view.
  await expect
    .poll(async () => {
      const view = await boxOf(scroller);
      return page.evaluate(
        (bounds) => {
          const rect = document.activeElement?.getBoundingClientRect();
          return (
            rect !== undefined &&
            rect.top >= bounds.top &&
            rect.bottom <= bounds.bottom
          );
        },
        { top: view.y, bottom: view.y + view.height },
      );
    })
    .toBe(true);
  // And the rows after it are mounted, so Tab can keep going.
  await expect(
    scroller.locator(`[data-index="${String(start + 2)}"]`),
  ).toHaveCount(1);
});

/** Presses on `source`, drags past the activation distance, then holds at the region's bottom edge. */
async function dragToBottomEdge(page: Page, source: Locator): Promise<void> {
  const from = await boxOf(source);
  const view = await boxOf(region(page));
  const startX = from.x + 40;
  const startY = from.y + from.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(startX + step * 4, startY + step * 10);
  }
  await page.mouse.move(view.x + view.width / 2, view.y + view.height - 6, {
    steps: 8,
  });
}

test("a drag keeps its source row mounted while auto-scroll carries it out of the window", async ({
  page,
}) => {
  await open(page);
  const source = row(page, "spec-3");
  await dragToBottomEdge(page, source);

  await expect
    .poll(
      async () => {
        const view = await boxOf(region(page));
        const rowBox = await source.boundingBox();
        return rowBox !== null && rowBox.y + rowBox.height < view.y;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  // Scrolled far from where the drag began, and the row it carries is still there.
  await expect(source).toHaveCount(1);
  expect(
    await region(page).evaluate(
      (node) => node.querySelectorAll("[data-row-key]").length,
    ),
  ).toBeLessThan(MOUNTED_ROW_LIMIT);

  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => window.__artifactTreeProbe?.parentOf("spec-3")),
    )
    .toBeNull();
});

test("a drag with auto-scroll drops onto a row that was not mounted when it began", async ({
  page,
}) => {
  await open(page);
  const targetId = await page.evaluate(
    () => window.__artifactTreeProbe?.targetId,
  );
  if (targetId === undefined) throw new Error("no probe");
  const target = row(page, targetId);
  await expect(target).toHaveCount(0);

  await dragToBottomEdge(page, row(page, "spec-3"));
  await expect(target).toHaveCount(1, { timeout: 15_000 });

  // The target scrolls under the pointer: keep aiming at it until the drag
  // names it as the row it would reparent onto.
  await expect
    .poll(
      async () => {
        const view = await boxOf(region(page));
        const rowBox = await target.boundingBox();
        if (
          rowBox !== null &&
          rowBox.y >= view.y &&
          rowBox.y + rowBox.height <= view.y + view.height
        ) {
          await page.mouse.move(rowBox.x + 60, rowBox.y + rowBox.height / 2);
        }
        return page.evaluate(() =>
          window.__artifactTreeProbe?.reparentTarget(),
        );
      },
      { timeout: 15_000, intervals: [50] },
    )
    .toBe(targetId);
  await page.mouse.up();

  await expect
    .poll(() =>
      page.evaluate(() => window.__artifactTreeProbe?.parentOf("spec-3")),
    )
    .toBe(targetId);
});
