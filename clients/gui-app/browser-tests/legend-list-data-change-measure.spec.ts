import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The patched list holds a container measurement that arrives while new data
// is still to be laid out: its key and position caches describe the old rows
// until the data pass. The fixture is
// `src/__tests__/browser/legend-list-data-change-measure.tsx`.

declare global {
  interface Window {
    __shiftOnNextScroll?: () => void;
  }
}

/**
 * What is wrong with the painted list: a row drawn twice anywhere, and, down
 * the viewport, a place where the next row is not the one that follows, or
 * where the rows leave the view uncovered.
 */
async function paintedFaults(page: Page): Promise<string[]> {
  return page.getByTestId("list").evaluate((list) => {
    const view = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll<HTMLElement>("[data-row-key]")].map(
      (row) => {
        const box = row.getBoundingClientRect();
        const key = row.getAttribute("data-row-key") ?? "";
        return {
          key,
          index: Number(key.slice(key.indexOf("-") + 1)),
          top: box.top - view.top,
          bottom: box.bottom - view.top,
        };
      },
    );
    const keys = rows.map((row) => row.key);
    const faults = keys
      .filter((key, at) => keys.indexOf(key) !== at)
      .map((key) => `${key} is drawn twice`);
    const inView = rows
      .filter((row) => row.bottom > 0 && row.top < view.height)
      .sort((a, b) => a.top - b.top);
    inView.slice(1).forEach((row, at) => {
      const above = inView[at];
      if (
        row.index !== above.index + 1 ||
        Math.abs(row.top - above.bottom) > 1
      ) {
        faults.push(
          `${row.key} at ${row.top} follows ${above.key} ending at ${above.bottom}`,
        );
      }
    });
    if (inView.length === 0 || inView[0].top > 1) {
      faults.push("the top of the view has no row");
    }
    if (
      inView.length === 0 ||
      inView[inView.length - 1].bottom < view.height - 1
    ) {
      faults.push("the bottom of the view has no row");
    }
    return faults;
  });
}

test("a data change that lands with a container measurement draws every row once", async ({
  page,
}) => {
  await page.goto(fixture("legend-list-data-change-measure"));
  const list = page.getByTestId("list");
  await expect(list.locator("[data-row-key]").first()).toBeVisible();
  await nextFrames(page, 8);

  expect(await paintedFaults(page)).toEqual([]);

  // The first scroll since the load, so the list reads no scroll velocity and
  // its render range does not depend on timing: 600px down mounts unmeasured
  // rows, and the window moves in the same task.
  await list.evaluate((element) => {
    window.__shiftOnNextScroll?.();
    element.scrollTop = 600;
  });
  await expect(page.locator("[data-window-first]")).toHaveAttribute(
    "data-window-first",
    "88",
  );
  await nextFrames(page, 8);

  expect(await paintedFaults(page)).toEqual([]);
});
