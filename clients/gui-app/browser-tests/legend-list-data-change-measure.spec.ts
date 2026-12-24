import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The patched list holds a container measurement that arrives while new data
// is still to be laid out: its key and position caches describe the old rows
// until the data pass, which then applies it and lays it out in the same
// commit. The fixture is
// `src/__tests__/browser/legend-list-data-change-measure.tsx`.

declare global {
  interface Window {
    __shiftOnNextScroll?: () => void;
    __sizesInShiftCommit?: () => number;
    __growDrawnRow?: (index: number) => void;
    __paintedFaults?: (list: Element) => string[];
    /** The faults of the first layout seen with the new window. */
    __faultsAtShift?: string[];
    /** Where the list put the view when the new window arrived. */
    __heldAt?: number;
  }
}

/**
 * Defines `__paintedFaults` in the page: what is wrong with the painted list,
 * a row drawn twice anywhere, and, down the viewport, a place where the next
 * row is not the one that follows, or where the rows leave the view uncovered.
 */
function definePaintedFaults(): void {
  window.__paintedFaults = (list) => {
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
  };
}

async function paintedFaults(page: Page): Promise<string[] | undefined> {
  return page
    .getByTestId("list")
    .evaluate((list) => window.__paintedFaults?.(list));
}

/** Loads the fixture and waits for a laid-out list with nothing wrong. */
async function openList(page: Page, query: string): Promise<void> {
  await page.addInitScript(definePaintedFaults);
  await page.goto(`${fixture("legend-list-data-change-measure")}${query}`);
  await expect(
    page.getByTestId("list").locator("[data-row-key]").first(),
  ).toBeVisible();
  await nextFrames(page, 8);
  expect(await paintedFaults(page)).toEqual([]);
}

/**
 * The first scroll since the load, so the list reads no scroll velocity and
 * its render range does not depend on timing: scrolling down mounts unmeasured
 * rows, and the window moves in the same task. Resolves with the window at
 * `windowFirst` and a size applied in the commit that brought it, without
 * which the two did not land together.
 */
async function scrollAndShift(
  page: Page,
  windowFirst: number,
  offset: number,
): Promise<void> {
  await page.getByTestId("list").evaluate((list, scrollOffset) => {
    window.__shiftOnNextScroll?.();
    list.scrollTop = scrollOffset;
  }, offset);
  await expect(page.locator("[data-window-first]")).toHaveAttribute(
    "data-window-first",
    String(windowFirst),
  );
  expect(
    await page.evaluate(() => window.__sizesInShiftCommit?.()),
  ).toBeGreaterThan(0);
}

test("a data change that lands with a container measurement draws every row once", async ({
  page,
}) => {
  await openList(page, "?duplicate");

  await scrollAndShift(page, 104, 690);
  await nextFrames(page, 8);

  expect(await paintedFaults(page)).toEqual([]);
});

test("the commit that brings a window lays out the sizes measured in it", async ({
  page,
}) => {
  // Three rows on, the window keeps the rows the scroll mounted.
  await openList(page, "");

  // A mutation observer reports once the commit is over and before any frame.
  await page.getByTestId("list").evaluate((list) => {
    new MutationObserver((_records, observer) => {
      const first = document
        .querySelector("[data-window-first]")
        ?.getAttribute("data-window-first");
      if (first === "100") return;
      window.__faultsAtShift = window.__paintedFaults?.(list);
      observer.disconnect();
    }).observe(list, { subtree: true, childList: true, attributes: true });
  });
  await scrollAndShift(page, 103, 600);

  expect(await page.evaluate(() => window.__faultsAtShift)).toEqual([]);
});

test("a reader back at the top before the list's own move is reported still sees rows", async ({
  page,
}) => {
  await openList(page, "?prepend");
  const list = page.getByTestId("list");

  // The first scroll since the load reads no scroll velocity, so no later pass
  // for a scroll that settled redraws the rows. At the top the earlier rows
  // arrive and the list moves the view down with the row in it. The observer
  // runs once that commit is over and before the frame that reports the move,
  // where a wheel on a busy page can take the view back.
  await list.evaluate((node) => {
    const pane = node.closest("[data-window-first]");
    if (pane === null) throw new Error("the list has no window pane");
    new MutationObserver((_records, observer) => {
      observer.disconnect();
      window.__heldAt = node.scrollTop;
      node.scrollTop = 0;
    }).observe(pane, { attributeFilter: ["data-window-first"] });
    window.__shiftOnNextScroll?.();
    node.scrollTop = 0;
  });
  await expect(page.locator("[data-window-first]")).toHaveAttribute(
    "data-window-first",
    "80",
  );
  await nextFrames(page, 8);

  expect(await page.evaluate(() => window.__heldAt)).toBeGreaterThan(700);
  expect(await list.evaluate((node) => node.scrollTop)).toBe(0);
  expect(await paintedFaults(page)).toEqual([]);
});

test("a reader who goes to the top and back while a row above grows still sees rows", async ({
  page,
}) => {
  await openList(page, "?prepend");
  const list = page.getByTestId("list");
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await nextFrames(page, 8);
  expect(await paintedFaults(page)).toEqual([]);

  // Home, a row above the view growing with it, then End, all before the frame
  // that reports a scroll: the list lays its rows out for the top, and the only
  // offset it is then told of is a pixel from the last one it was told of.
  await list.evaluate((node) => {
    node.scrollTop = 0;
    window.__growDrawnRow?.(150);
    node.scrollTop = node.scrollHeight;
  });
  await nextFrames(page, 8);

  expect(
    await list.evaluate(
      (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
    ),
  ).toBeLessThan(1);
  expect(await paintedFaults(page)).toEqual([]);
});
