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
      readonly indexWatches: () => {
        readonly levels: readonly {
          readonly key: {
            readonly position: { readonly kind: string };
            readonly sort: {
              readonly field: string;
              readonly direction: string;
            };
          };
          readonly ranges: readonly {
            readonly start: number;
            readonly count: number;
          }[];
        }[];
      }[];
      readonly answerTotal: () => void;
      readonly answerIndex: () => void;
      readonly confirmIndex: (confirmed: boolean) => void;
      readonly disconnect: () => void;
      readonly indexPins: () => number;
      readonly reconnect: () => void;
      readonly sourceId: string;
      readonly targetId: string;
      readonly nestedSourceId: string;
      readonly folderPath: string;
      readonly dragging: () => boolean;
      readonly reveal: (id: string) => void;
      readonly expandAllFolders: () => void;
      readonly collapseAllFolders: () => void;
      readonly parentOf: (id: string) => string | null | undefined;
      readonly reparentTarget: () => string | null;
    };
  }
}

/**
 * How far inside the region's edge the drag's pointer is held. The list scrolls
 * faster the nearer the pointer is to the edge, and each step is paid for in a
 * redraw, so a slow machine needs the steps to be long.
 */
const EDGE_HOLD_PX = 20;

/** The most rows the window may mount: a viewport, its overscan and the rows held for focus. */
const MOUNTED_ROW_LIMIT = 70;

/**
 * The checkout's files for the walk of the whole list: enough for it to be
 * over 50,000px of rows and take more than 50 stops, and no more, since each
 * stop is paid for in frames.
 */
const WALKED_FILE_COUNT = 1700;

async function open(page: Page, query: string): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 1400 });
  await page.goto(`${fixture("artifact-tree-windowing")}${query}`);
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

interface ScanReport {
  readonly problems: ReadonlyArray<string>;
  readonly stops: number;
  readonly mostMounted: number;
  readonly total: number;
}

/**
 * Scrolls the list to each stop and checks what is painted there: no two rows
 * overlap, and the rows cover the region with no gap. `fractions` are stops as
 * a share of the scroll range; `null` walks the whole list a viewport at a
 * time.
 */
async function scanList(
  page: Page,
  fractions: ReadonlyArray<number> | null,
): Promise<ScanReport> {
  return region(page).evaluate(async (scroller, plan) => {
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
    // What is wrong below the last shown row, `null` when nothing. At the end
    // it meets the content's end, above the region's own bottom padding; a
    // spacer after it would leave a gap.
    const blankBelow = (
      lastBottom: number,
      viewBottom: number,
      atEnd: boolean,
    ): string | null => {
      if (!atEnd) {
        return lastBottom < viewBottom - 1 ? "blank band below" : null;
      }
      const padding = Number.parseFloat(
        getComputedStyle(scroller).paddingBottom,
      );
      return lastBottom < viewBottom - padding - 1
        ? "blank band below the last row"
        : null;
    };
    const problems: string[] = [];
    let mostMounted = 0;
    let stops = 0;
    const inspect = async (top: number, fullScan: boolean): Promise<void> => {
      stops += 1;
      scroller.scrollTop = top;
      await frames(3);
      const at = String(scroller.scrollTop);
      // The full scan re-reads the extent: rows measured on the way can grow
      // it, and the end of the list is the one it has once layout settles.
      const atEnd =
        fullScan &&
        scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
      const view = scroller.getBoundingClientRect();
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-row-key]")]
        .map((element) => element.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      mostMounted = Math.max(mostMounted, rows.length);
      for (let index = 1; index < rows.length; index += 1) {
        if (rows[index].top < rows[index - 1].bottom - 0.5) {
          problems.push(`rows overlap at scrollTop ${at}`);
          break;
        }
      }
      const shown = rows.filter(
        (rect) => rect.bottom > view.top && rect.top < view.bottom,
      );
      const first = shown.at(0);
      const last = shown.at(-1);
      if (first === undefined || last === undefined) {
        problems.push(`no row in view at scrollTop ${at}`);
        return;
      }
      // The list sits inside the region's own 4px padding.
      if (first.top > view.top + 8) {
        problems.push(`blank band above at scrollTop ${at}`);
      }
      const below = blankBelow(last.bottom, view.bottom, atEnd);
      if (below !== null) problems.push(`${below} at scrollTop ${at}`);
      for (let index = 1; index < shown.length; index += 1) {
        if (shown[index].top > shown[index - 1].bottom + 1) {
          problems.push(`gap between rows at scrollTop ${at}`);
          break;
        }
      }
    };
    if (plan === null) {
      let top = 0;
      for (;;) {
        await inspect(top, true);
        const maxTop = scroller.scrollHeight - scroller.clientHeight;
        if (scroller.scrollTop >= maxTop - 1) break;
        top = Math.min(top + scroller.clientHeight, maxTop);
      }
    } else {
      const maxTop = scroller.scrollHeight - scroller.clientHeight;
      for (const fraction of plan) {
        await inspect(Math.round(fraction * maxTop), false);
      }
    }
    return {
      problems,
      stops,
      mostMounted,
      total: scroller.scrollHeight,
    };
  }, fractions);
}

test("scrolling the whole list leaves no blank band and no overlapping rows", async ({
  page,
}) => {
  await open(page, `?files=${String(WALKED_FILE_COUNT)}`);
  await page.evaluate(() => {
    window.__artifactTreeProbe?.expandAllFolders();
  });
  // Every folder open: the list is now well over a thousand rows long.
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
  const report = await scanList(page, null);

  expect(report.problems).toEqual([]);
  // The list is over 50,000px long, and every stop mounted only a window.
  expect(report.total).toBeGreaterThan(50_000);
  expect(report.stops).toBeGreaterThan(50);
  expect(report.mostMounted).toBeLessThan(MOUNTED_ROW_LIMIT);
});

test("Tab walks from the last visible row onto the next one and scrolls it into view", async ({
  page,
}) => {
  await open(page, "");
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
            rect.bottom <= bounds.bottom + 2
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

for (const trigger of ["more", "add"]) {
  test(`the ${trigger} menu of a row scrolled out of the window closes onto its own button`, async ({
    page,
  }) => {
    await open(page, "");
    const button = page.getByTestId(`epic-sidebar-${trigger}-spec-0`);
    await row(page, "spec-0").hover();
    await button.click();
    await expect(page.getByRole("menu")).toBeVisible();

    // Far past the overscan: only the menu's hold keeps the row in the page.
    await region(page).evaluate((node) => {
      node.scrollTop = node.scrollHeight / 2;
    });
    await nextFrames(page, 4);
    await expect(row(page, "spec-0")).toHaveCount(1);

    await page.keyboard.press("Escape");

    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(button).toBeFocused();
  });
}

/** Scrolls a row to the region's top, so a drag from it has less left to scroll. */
async function bringToTop(page: Page, source: Locator): Promise<void> {
  await source.evaluate((element) => {
    element.scrollIntoView({ block: "start" });
  });
  await nextFrames(page, 4);
}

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
  await page.mouse.move(
    view.x + view.width / 2,
    view.y + view.height - EDGE_HOLD_PX,
    {
      steps: 8,
    },
  );
}

test("a drag keeps its source row mounted while auto-scroll carries it out of the window", async ({
  page,
}) => {
  await open(page, "");
  const source = row(page, "spec-3");
  // The nearest row nothing holds: the pressed row has focus, which also keeps
  // the rows directly above and below it.
  const neighbour = row(page, "spec-3-note-1");
  await bringToTop(page, source);
  await expect(neighbour).toHaveCount(1);
  await dragToBottomEdge(page, source);

  // Once the neighbour has left the window, so has the whole overscan around
  // the source's place: the source is still there only because the drag holds it.
  await expect(neighbour).toHaveCount(0, { timeout: 15_000 });
  await expect(source).toHaveCount(1);
  const view = await boxOf(region(page));
  const sourceBox = await boxOf(source);
  expect(sourceBox.y + sourceBox.height).toBeLessThan(view.y);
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
  await open(page, "");
  const targetId = await page.evaluate(
    () => window.__artifactTreeProbe?.targetId,
  );
  if (targetId === undefined) throw new Error("no probe");
  const target = row(page, targetId);
  const source = row(page, "spec-3");
  await bringToTop(page, source);
  await expect(target).toHaveCount(0);

  await dragToBottomEdge(page, source);
  await expect(target).toHaveCount(1, { timeout: 20_000 });

  // The outer fifth of the viewport keeps auto-scrolling. A highlight there
  // can move to the next row between pointer move and release. Wait for the
  // target to reach the interior before aiming, and check the release point.
  await expect
    .poll(
      async () => {
        const view = await boxOf(region(page));
        const rowBox = await target.boundingBox();
        if (
          rowBox === null ||
          rowBox.y + rowBox.height > view.y + view.height * 0.75
        ) {
          return null;
        }
        const x = rowBox.x + 60;
        const y = rowBox.y + rowBox.height / 2;
        await page.mouse.move(x, y);
        return target.evaluate((element, pointerY) => {
          const bounds = element.getBoundingClientRect();
          if (pointerY < bounds.top || pointerY >= bounds.bottom) return null;
          return window.__artifactTreeProbe?.reparentTarget();
        }, y);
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

test("a drag held still at the region's edge scrolls the list while no row is under it", async ({
  page,
}) => {
  await open(page, "?files=0");
  const source = await boxOf(row(page, "spec-3"));
  const view = await boxOf(region(page));
  // Inside the region's side padding, where no row reaches: the pointer is over
  // the panel's own drop area, which holds the region. A gap between two rows
  // is the same to a drag.
  const besideRows = view.x + 3;
  expect(source.x).toBeGreaterThan(besideRows);
  await page.mouse.move(source.x + 40, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(besideRows, view.y + view.height / 2, { steps: 8 });
  await page.mouse.move(besideRows, view.y + view.height - EDGE_HOLD_PX);

  await expect
    .poll(() => region(page).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(view.height);

  await page.keyboard.press("Escape");
  await page.mouse.up();
});

/** Presses on a row, drags past the activation distance, and moves onto `onto`. */
async function dragOnto(
  page: Page,
  source: Locator,
  onto: { readonly x: number; readonly y: number },
): Promise<void> {
  const from = await boxOf(source);
  const startX = from.x + 40;
  const startY = from.y + from.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(startX + step * 4, startY + step * 4);
  }
  await page.mouse.move(onto.x, onto.y, { steps: 6 });
}

test("a nested artifact dropped on a folder row stays under its parent", async ({
  page,
}) => {
  await open(page, "");
  const probe = await page.evaluate(() => ({
    sourceId: window.__artifactTreeProbe?.nestedSourceId,
    folder: window.__artifactTreeProbe?.folderPath,
  }));
  if (probe.sourceId === undefined || probe.folder === undefined) {
    throw new Error("no probe");
  }
  const folder = page.getByTestId(`epic-sidebar-folder-${probe.folder}`);
  const parentBefore = await page.evaluate(
    (id) => window.__artifactTreeProbe?.parentOf(id),
    probe.sourceId,
  );
  expect(parentBefore).toEqual(expect.any(String));
  const folderBox = await boxOf(folder);

  await dragOnto(page, row(page, probe.sourceId), {
    x: folderBox.x + 60,
    y: folderBox.y + folderBox.height / 2,
  });
  await expect
    .poll(() => page.evaluate(() => window.__artifactTreeProbe?.dragging()))
    .toBe(true);
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__artifactTreeProbe?.dragging()))
    .toBe(false);

  // The artifact did not reach the top of the tree, which is where a drop that
  // fell through to the panel behind the folder would have put it.
  expect(
    await page.evaluate(
      (id) => window.__artifactTreeProbe?.parentOf(id),
      probe.sourceId,
    ),
  ).toBe(parentBefore);
});

test("hovering a closed folder row during a drag opens it", async ({
  page,
}) => {
  await open(page, "");
  const probe = await page.evaluate(() => ({
    sourceId: window.__artifactTreeProbe?.nestedSourceId,
    folder: window.__artifactTreeProbe?.folderPath,
  }));
  if (probe.sourceId === undefined || probe.folder === undefined) {
    throw new Error("no probe");
  }
  const folder = page.getByTestId(`epic-sidebar-folder-${probe.folder}`);
  const folderItem = page.locator("[role=treeitem]").filter({ has: folder });
  await expect(folderItem).toHaveAttribute("aria-expanded", "false");
  const folderBox = await boxOf(folder);

  await dragOnto(page, row(page, probe.sourceId), {
    x: folderBox.x + 60,
    y: folderBox.y + folderBox.height / 2,
  });

  // Held over the folder, it opens on its own, so the drag can reach inside.
  await expect(folderItem).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("a drop on the panel's empty space still moves a nested artifact to the top level", async ({
  page,
}) => {
  await open(page, "?specs=3&files=0");
  const sourceId = await page.evaluate(
    () => window.__artifactTreeProbe?.nestedSourceId,
  );
  if (sourceId === undefined) throw new Error("no probe");
  expect(
    await page.evaluate(
      (id) => window.__artifactTreeProbe?.parentOf(id),
      sourceId,
    ),
  ).toEqual(expect.any(String));
  const view = await boxOf(region(page));

  await dragOnto(page, row(page, sourceId), {
    x: view.x + view.width / 2,
    y: view.y + view.height - 20,
  });
  await expect
    .poll(() => page.evaluate(() => window.__artifactTreeProbe?.dragging()))
    .toBe(true);
  await page.mouse.up();

  await expect
    .poll(() =>
      page.evaluate((id) => window.__artifactTreeProbe?.parentOf(id), sourceId),
    )
    .toBeNull();
});

test("at the largest UI font size a long jump into rows not yet measured leaves no gap or overlap", async ({
  page,
}) => {
  await open(page, "?fontSize=20");
  expect(
    await page.evaluate(
      () => getComputedStyle(document.documentElement).fontSize,
    ),
  ).toBe("20px");
  await page.evaluate(() => {
    window.__artifactTreeProbe?.expandAllFolders();
  });
  await expect
    .poll(() => region(page).evaluate((node) => node.scrollHeight))
    .toBeGreaterThan(80_000);

  const report = await scanList(page, [0.6, 0.15, 0.9]);

  expect(report.problems).toEqual([]);
});

test("at the largest UI font size a reveal of a far row lands on it", async ({
  page,
}) => {
  await open(page, "?fontSize=20");
  const targetId = "file-1900";
  await expect(row(page, targetId)).toHaveCount(0);

  await page.evaluate((id) => {
    window.__artifactTreeProbe?.reveal(id);
  }, targetId);

  const target = row(page, targetId);
  await expect(target).toHaveAttribute(
    "data-sidebar-reveal-highlighted",
    "true",
  );
  await nextFrames(page, 6);
  const view = await boxOf(region(page));
  const targetBox = await boxOf(target);
  expect(targetBox.y).toBeGreaterThanOrEqual(view.y);
  expect(targetBox.y + targetBox.height).toBeLessThanOrEqual(
    view.y + view.height,
  );
});

test("the lane-backed desktop panel keeps its DOM and range holds bounded while scrolling 24,000 artifacts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`${fixture("artifact-tree-windowing")}?index`);
  await page.waitForFunction(() => window.__artifactTreeProbe?.ready === true);
  const scroller = region(page);
  await expect(page.getByTestId("epic-sidebar-item-a00000")).toBeVisible();
  const box = await boxOf(scroller);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: 900 }], 0);
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight * 0.75;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const frames = window.__artifactTreeProbe?.indexWatches() ?? [];
        return (
          frames
            .at(-1)
            ?.levels.flatMap((level) => level.ranges)
            .some((range) => range.start > 10_000) ?? false
        );
      }),
    )
    .toBe(true);
  await expect
    .poll(() => scroller.locator('[data-testid^="epic-sidebar-item-"]').count())
    .toBeGreaterThan(0);
  expect(await scroller.locator('[role="treeitem"]').count()).toBeLessThan(70);
  const holds = await page.evaluate(() => {
    const frames = window.__artifactTreeProbe?.indexWatches() ?? [];
    return frames.at(-1)?.levels.flatMap((level) => level.ranges) ?? [];
  });
  expect(holds.reduce((total, range) => total + range.count, 0)).toBeLessThan(
    1000,
  );
  const watchCount = await page.evaluate(
    () => window.__artifactTreeProbe?.indexWatches().length ?? 0,
  );
  await page.evaluate(() => window.__artifactTreeProbe?.reconnect());
  await expect
    .poll(() =>
      page.evaluate((before) => {
        const frames = window.__artifactTreeProbe?.indexWatches() ?? [];
        return (
          frames.length > before &&
          (frames
            .at(-1)
            ?.levels.flatMap((level) => level.ranges)
            .some((range) => range.start > 10_000) ??
            false)
        );
      }, watchCount),
    )
    .toBe(true);
  await expect
    .poll(() => scroller.locator('[data-testid^="epic-sidebar-item-"]').count())
    .toBeGreaterThan(0);
});

test("under a finger the lane-backed panel spaces its rows, drawn or not, by their taller height", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto(`${fixture("artifact-tree-windowing")}?index&touch`);
  await expect(page.getByTestId("epic-sidebar-item-a00000")).toBeVisible();
  await nextFrames(page, 4);

  const drawn = await region(page)
    .locator("[data-row-key] > *")
    .evaluateAll((rows) =>
      rows
        .map((row) => row.getBoundingClientRect())
        .map(({ top, height }) => ({ top, height }))
        .sort((first, second) => first.top - second.top),
    );
  const rowHeight = (44 * 15) / 16;
  expect(drawn.length).toBeGreaterThan(10);
  for (const [index, row] of drawn.entries()) {
    expect(Math.abs(row.height - rowHeight)).toBeLessThanOrEqual(1);
    const next = drawn.at(index + 1);
    if (next === undefined) continue;
    // Each row starts where the one above it ends.
    expect(Math.abs(next.top - (row.top + row.height))).toBeLessThanOrEqual(
      0.5,
    );
  }
  // The list has room for all 24,000 artifacts at that height.
  const list = await boxOf(region(page).locator('[role="tree"] > div'));
  expect(list.height).toBeGreaterThanOrEqual(24_000 * rowHeight);
});

test("the lane-backed panel expands, sorts, reveals and selects without fetching every row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(`${fixture("artifact-tree-windowing")}?index`);
  await expect(page.getByTestId("epic-sidebar-item-a00000")).toBeVisible();
  const folder = page.getByTestId("epic-sidebar-folder-docs");
  await folder.click();
  await expect(page.getByTestId("epic-sidebar-item-folder-file")).toBeVisible();
  await folder.click();
  await expect(page.getByTestId("epic-sidebar-item-folder-file")).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: /Filter artifacts/ }).click();
  await page.getByRole("menuitem", { name: /Ordering/ }).click();
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const frames = window.__artifactTreeProbe?.indexWatches() ?? [];
        return (
          frames
            .at(-1)
            ?.levels.some(
              (level) =>
                level.key.position.kind === "root" &&
                level.key.sort.field === "name",
            ) ?? false
        );
      }),
    )
    .toBe(true);
  await page.evaluate(() => window.__artifactTreeProbe?.reveal("a18000"));
  await expect(page.getByTestId("epic-sidebar-item-a18000")).toBeVisible();
  await page.getByTestId("epic-sidebar-more-artifacts").click();
  await page.getByRole("menuitem", { name: "Select artifacts" }).click();
  const before = await page.evaluate(() => ({
    watches: window.__artifactTreeProbe?.indexWatches().length,
    pins: window.__artifactTreeProbe?.indexPins(),
  }));
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  await expect(
    page.getByTestId("epic-sidebar-artifact-selection-count"),
  ).toHaveText("24000 selected");
  const after = await page.evaluate(() => ({
    watches: window.__artifactTreeProbe?.indexWatches().length,
    pins: window.__artifactTreeProbe?.indexPins(),
  }));
  expect(after).toEqual(before);
});

test("holding the index never reveals Add child on an idle row", async ({
  page,
}) => {
  await page.goto(fixture("artifact-tree-windowing") + "?index&add-child");
  const add = page.getByTestId("epic-sidebar-add-a00000");
  await page.locator("main").hover();
  await expect(add).toBeEnabled();
  await expect(add).toHaveCSS("opacity", "0");
  await page.evaluate(() => window.__artifactTreeProbe?.confirmIndex(false));
  await expect(add).toBeDisabled();
  // An opacity transition can still start at zero on the first disabled frame.
  const settledOpacity = () =>
    add.evaluate(async (button) => {
      await Promise.all(button.getAnimations().map((run) => run.finished));
      return getComputedStyle(button).opacity;
    });
  expect.soft(await settledOpacity()).toBe("0");
  await add.hover();
  await expect(add).toHaveCSS("opacity", "0.5");
  await page.evaluate(() => window.__artifactTreeProbe?.confirmIndex(true));
  await expect(add).toBeEnabled();
  await expect(add).toHaveCSS("opacity", "1");

  await add.click();
  const item = page.getByTestId("epic-sidebar-add-spec-a00000");
  await item.hover();
  await page.evaluate(() => window.__artifactTreeProbe?.confirmIndex(false));
  await expect(item).toBeDisabled();
  await expect(add).toHaveAttribute("aria-expanded", "true");
  await expect(add).toHaveAttribute("aria-disabled", "true");
  expect.soft(await settledOpacity()).toBe("1");
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  expect(await add.evaluate((button) => button.matches(":focus-visible"))).toBe(
    true,
  );
  expect.soft(await settledOpacity()).toBe("0.5");

  await page.evaluate(() => window.__artifactTreeProbe?.disconnect());
  await add.hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Reconnect to make changes.",
  );
});

test("Add child stays visible on touch when the index is held", async ({
  page,
}) => {
  await page.goto(
    fixture("artifact-tree-windowing") + "?index&add-child&touch",
  );
  const add = page.getByTestId("epic-sidebar-add-a00000");
  await expect(add).toBeEnabled();
  await expect(add).toHaveCSS("opacity", "1");
  await page.evaluate(() => window.__artifactTreeProbe?.confirmIndex(false));
  await expect(add).toBeDisabled();
  await expect(add).toHaveCSS("opacity", "0.5");
});

test("the index keeps the same waiting tree until the first page, even after the count", async ({
  page,
}) => {
  await page.goto(fixture("artifact-tree-windowing") + "?index&held");
  await page.waitForFunction(() => window.__artifactTreeProbe?.ready === true);
  const waiting = page.getByTestId("artifacts-panel-skeleton");
  const empty = page.getByTestId("epic-artifact-sidebar-empty");
  await page.waitForFunction(
    () => window.__artifactTreeProbe?.indexWatches().length,
  );
  await nextFrames(page, 3);
  expect.soft(await waiting.isVisible()).toBe(true);
  await expect(empty).toHaveCount(0);
  await page.evaluate(() => window.__artifactTreeProbe?.answerTotal());
  await expect(
    page.locator('[role="tree"][aria-label="Task artifacts tree"]'),
  ).toHaveCount(1);
  await expect(page.getByTestId("epic-sidebar-item-a00000")).toHaveCount(0);
  await page.waitForFunction(() =>
    window.__artifactTreeProbe
      ?.indexWatches()
      .some((watch) => watch.levels.some((level) => level.ranges.length > 0)),
  );
  await nextFrames(page, 3);
  expect.soft(await waiting.isVisible()).toBe(true);
  await expect(empty).toHaveCount(0);
  await page.evaluate(() => window.__artifactTreeProbe?.answerIndex());
  await expect(page.getByTestId("epic-sidebar-item-a00000")).toBeVisible();
  await expect(waiting).toHaveCount(0);
});
