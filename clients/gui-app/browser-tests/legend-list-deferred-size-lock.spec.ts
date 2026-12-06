import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A structural commit arms the list's anchor lock, and while it is held a row
// that changes size has its compensating pass left for an animation frame. A
// reader's scroll in between writes the new size into the positions, so only
// the lock's position still says where the anchor stood. The patched list
// keeps a lock that pass waits on until a pass has compensated against it:
// releasing it first - a content-only commit, its expiry, `cancelPendingScroll`
// - left the content under the reader moved by the size change. The fixture is
// `src/__tests__/browser/legend-list-deferred-size-lock.tsx`.

type Release =
  | "none"
  | "content-commit"
  | "expire-lock"
  | "cancel-pending-scroll"
  | "unmount"
  | "replace-all"
  | "remove-anchor-row"
  | "after-deferred-frame"
  | "two-reports";

interface ArmPlan {
  readonly rowIndex: number;
  readonly readerDelta: number;
  readonly release: Release;
}

interface ListView {
  readonly lock: { readonly id: string } | null;
  readonly framePending: boolean;
}

declare global {
  interface Window {
    __structural?: () => void;
    __structuralPrepend?: () => void;
    __scrollTops?: number[];
    __lockAtReader?: ListView | null;
    __scrollToIndex?: (index: number) => void;
    __commandInFlight?: () => boolean;
    __contentCommit?: () => void;
    __resizeRow?: (index: number, height: number) => void;
    __arm?: (plan: ArmPlan) => void;
    __readerScroll?: (delta: number) => Promise<void>;
    __listView?: () => ListView | null;
    __armed?: ListView | null;
    __released?: boolean;
  }
}

const SCROLLER = '[data-testid="list"]';
const ROW = 100;
// The view starts with row 30 at its top: the anchor the structural commit
// locks. Row 29, just above the view, is the row that shrinks.
const ANCHOR = "row-30";
const RESIZED = 29;
const SHRUNK_TO = 40;
const SHRINK = ROW - SHRUNK_TO;
const READER_DELTA = 60;

async function open(page: Page): Promise<void> {
  await page.goto(fixture("legend-list-deferred-size-lock"));
  await expect(page.locator('[data-row="row-0"]')).toBeAttached();
  await page.evaluate(
    ([selector, top]) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller === null) throw new Error("no scroller");
      scroller.scrollTop = top;
    },
    [SCROLLER, 30 * ROW] as const,
  );
  await expect.poll(() => anchorTop(page)).toBe(0);
  await nextFrames(page, 3);
}

/** Where the anchor row's top edge is, from the scroller's top. */
function anchorTop(page: Page): Promise<number | null> {
  return page.evaluate(
    ([selector, id]) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      const row = document.querySelector<HTMLElement>(`[data-row="${id}"]`);
      if (scroller === null || row === null) return null;
      return Math.round(
        row.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      );
    },
    [SCROLLER, ANCHOR] as const,
  );
}

function scrollTop(page: Page): Promise<number | null> {
  return page.evaluate(
    (selector) =>
      document.querySelector<HTMLElement>(selector)?.scrollTop ?? null,
    SCROLLER,
  );
}

/** The structural commit, the plan and the resize in one task, so the lock
 *  cannot lapse between them. */
function armAndResize(page: Page, plan: ArmPlan): Promise<void> {
  return page.evaluate(
    ([armed, index, height]) => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      window.__arm(armed);
      window.__resizeRow(index, height);
    },
    [plan, RESIZED, SHRUNK_TO] as const,
  );
}

/** The armed sequence released and the deferred frame no longer pending. */
async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      window.__released === true &&
      window.__listView?.()?.framePending === false,
  );
  await nextFrames(page, 3);
}

/** The release landed while the lock was held and its pass still deferred:
 *  without this the run would not exercise the deferral at all. */
async function expectDeferredUnderLock(page: Page): Promise<void> {
  const armed = await page.evaluate(() => window.__armed ?? null);
  expect(armed).toEqual({ lock: { id: ANCHOR }, framePending: true });
}

/** The shrink is compensated: the anchor moved by the reader's travel only. */
async function expectAnchorHeld(page: Page): Promise<void> {
  expect(await anchorTop(page)).toBe(READER_DELTA);
}

/** The release still happens once the owed pass has compensated. */
async function expectLockReleased(page: Page): Promise<void> {
  expect(await page.evaluate(() => window.__listView?.() ?? null)).toEqual({
    lock: null,
    framePending: false,
  });
}

test.describe("a deferred size pass when its anchor lock is released", () => {
  test("a content commit before the frame ends where the frame first does", async ({
    page,
  }) => {
    // The frame first: the deferred pass compensates under the lock, then
    // the reader scrolls and the content commit follows.
    await open(page);
    const start = await scrollTop(page);
    if (start === null) throw new Error("no scroller");
    await armAndResize(page, {
      rowIndex: RESIZED,
      readerDelta: 0,
      release: "none",
    });
    await page.waitForFunction(
      ([selector, target]) =>
        window.__released === true &&
        window.__listView?.()?.framePending === false &&
        document.querySelector<HTMLElement>(selector)?.scrollTop === target,
      [SCROLLER, start - SHRINK] as const,
    );
    await expectDeferredUnderLock(page);
    await page.evaluate(async (delta) => {
      if (
        window.__readerScroll === undefined ||
        window.__contentCommit === undefined
      ) {
        throw new Error("no fixture");
      }
      await window.__readerScroll(delta);
      window.__contentCommit();
    }, READER_DELTA);
    await nextFrames(page, 3);
    await expectAnchorHeld(page);
    const frameFirst = await scrollTop(page);

    // The content commit first: it lands after the reader's scroll and
    // before the deferred frame.
    await open(page);
    await armAndResize(page, {
      rowIndex: RESIZED,
      readerDelta: READER_DELTA,
      release: "content-commit",
    });
    await settle(page);
    await expectDeferredUnderLock(page);
    await expectAnchorHeld(page);
    await expectLockReleased(page);
    expect(await scrollTop(page)).toBe(frameFirst);
  });

  test("the lock expiring before the frame still compensates", async ({
    page,
  }) => {
    await open(page);
    await armAndResize(page, {
      rowIndex: RESIZED,
      readerDelta: READER_DELTA,
      release: "expire-lock",
    });
    await settle(page);
    await expectDeferredUnderLock(page);
    await expectAnchorHeld(page);
    await expectLockReleased(page);
  });

  test("cancelPendingScroll before the frame still compensates", async ({
    page,
  }) => {
    await open(page);
    await armAndResize(page, {
      rowIndex: RESIZED,
      readerDelta: READER_DELTA,
      release: "cancel-pending-scroll",
    });
    await settle(page);
    await expectDeferredUnderLock(page);
    await expectAnchorHeld(page);
    await expectLockReleased(page);
  });

  // The kept lock ends with its list and with its anchor row. These hold on
  // the unpatched list too: they pin that the patch never holds a lock past
  // either.
  test("unmounting with the pass deferred throws nothing", async ({ page }) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await open(page);
    await armAndResize(page, {
      rowIndex: RESIZED,
      readerDelta: 0,
      release: "unmount",
    });
    await page.waitForFunction(() => window.__released === true);
    await expectDeferredUnderLock(page);
    await expect(page.locator(SCROLLER)).toHaveCount(0);
    await nextFrames(page, 5);
    expect(errors).toEqual([]);
  });

  for (const release of ["replace-all", "remove-anchor-row"] as const) {
    test(`${release} with the pass deferred leaves no lock on the old anchor`, async ({
      page,
    }) => {
      const errors: Error[] = [];
      page.on("pageerror", (error) => errors.push(error));
      await open(page);
      await armAndResize(page, { rowIndex: RESIZED, readerDelta: 0, release });
      await settle(page);
      await expectDeferredUnderLock(page);
      const view = await page.evaluate(() => window.__listView?.() ?? null);
      // The new rows may arm a lock of their own; the old anchor's is gone.
      expect(view?.lock?.id).not.toBe(ANCHOR);
      expect(view?.framePending).toBe(false);
      expect(errors).toEqual([]);
    });
  }
});

function rowTop(page: Page, id: string): Promise<number | null> {
  return page.evaluate(
    ([selector, rowId]) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      const row = document.querySelector<HTMLElement>(`[data-row="${rowId}"]`);
      if (scroller === null || row === null) return null;
      return (
        row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      );
    },
    [SCROLLER, id] as const,
  );
}

async function expectRowTopAt(
  page: Page,
  id: string,
  top: number,
): Promise<void> {
  const at = await rowTop(page, id);
  if (at === null) throw new Error(`${id} is not mounted`);
  expect(Math.abs(at - top)).toBeLessThanOrEqual(1);
}

// The lock is the row that was at the view top when the commit landed. A
// reader who scrolls on from it is no longer anchored to it: the reader's own
// scroll releases the lock, and growth between their view and that row must
// not carry them.
test.describe("a reader leaving the row an anchor lock holds", () => {
  // Under the 400px scroller's height: a longer scroll is a jump the list
  // already answers by dropping the lock, which would pass without the fix.
  const LEFT_BEHIND = 300;
  /** The row at the view top once the reader has scrolled LEFT_BEHIND up. */
  const READ = "row-27";

  test("a reader who scrolls away from a live anchor lock is not carried by growth beneath them", async ({
    page,
  }) => {
    await open(page);
    // One task, so the lock's lifetime cannot lapse between the steps.
    const locks = await page.evaluate(async (delta) => {
      if (
        window.__structural === undefined ||
        window.__readerScroll === undefined ||
        window.__resizeRow === undefined ||
        window.__listView === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // Live when the reader scrolls, so its release is the scroll's.
      const before = window.__listView()?.lock?.id ?? null;
      await window.__readerScroll(delta);
      const after = window.__listView()?.lock?.id ?? null;
      // Below the reader's row, above the old lock row.
      window.__resizeRow(28, 250);
      return { before, after };
    }, LEFT_BEHIND);
    expect(locks.before).toBe(ANCHOR);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>('[data-row="row-28"]')
          ?.offsetHeight === 250 &&
        window.__listView?.()?.framePending === false,
    );
    await nextFrames(page, 3);
    await expectRowTopAt(page, READ, 0);
    expect(locks.after).toBeNull();
  });

  test("a deferred size pass does not place the row a reader has just left", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate((delta) => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      window.__arm({ rowIndex: 28, readerDelta: delta, release: "none" });
      window.__resizeRow(28, 250);
    }, LEFT_BEHIND);
    await settle(page);
    await expectDeferredUnderLock(page);
    await expectRowTopAt(page, READ, 0);
  });

  test("the list's own compensating write does not release the lock", async ({
    page,
  }) => {
    await open(page);
    // One task: the write's scroll event, then the reads, before the lock's
    // lifetime could lapse.
    const held = await page.evaluate(async () => {
      if (
        window.__structural === undefined ||
        window.__resizeRow === undefined ||
        window.__listView === undefined
      ) {
        throw new Error("no fixture");
      }
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (scroller === null) throw new Error("no scroller");
      window.__structural();
      const before = scroller.scrollTop;
      await new Promise<void>((resolve) => {
        scroller.addEventListener("scroll", () => resolve(), { once: true });
        // Above the view: the list writes its own adjust for the growth.
        window.__resizeRow?.(29, 160);
      });
      return {
        moved: scroller.scrollTop - before,
        lock: window.__listView()?.lock ?? null,
      };
    });
    expect(held.moved).toBe(60);
    expect(held.lock).toEqual({ id: ANCHOR });
    await expectRowTopAt(page, ANCHOR, 0);
  });
});

// A row re-measured under a reader is held by the element on the view's top
// edge, and the list's own compensating adjust does not change which element
// that is: it reports the scroll it wrote, not a reader's scroll.
test.describe("the element the view's top edge holds across a list adjust", () => {
  const HELD_ROW = "row-30";
  const SCROLLED_DOWN = 260;

  /** Row-30 as two 100px blocks, 300px in all: DOM writes, no React commit. */
  function addBlocks(page: Page): Promise<void> {
    return page.evaluate((id) => {
      const row = document.querySelector<HTMLElement>(`[data-row="${id}"]`);
      if (row === null) throw new Error(`${id} is not mounted`);
      for (const name of ["1", "2"]) {
        const block = document.createElement("div");
        block.dataset.block = name;
        block.style.height = "100px";
        row.appendChild(block);
      }
      row.style.height = "300px";
    }, HELD_ROW);
  }

  /** Reflows row-30: the first block and the row change by the same amount. */
  async function reflow(page: Page, block: number, row: number): Promise<void> {
    await page.evaluate(
      ([id, blockHeight, rowHeight]) => {
        const rowElement = document.querySelector<HTMLElement>(
          `[data-row="${id}"]`,
        );
        const first =
          rowElement?.querySelector<HTMLElement>('[data-block="1"]');
        if (rowElement === null || first === null || first === undefined) {
          throw new Error("no blocks");
        }
        first.style.height = `${String(blockHeight)}px`;
        rowElement.style.height = `${String(rowHeight)}px`;
      },
      [HELD_ROW, block, row] as const,
    );
    await page.waitForFunction(
      ([id, height]) =>
        document.querySelector<HTMLElement>(`[data-row="${id}"]`)
          ?.offsetHeight === height &&
        window.__listView?.()?.framePending === false,
      [HELD_ROW, row] as const,
    );
    await nextFrames(page, 8);
  }

  test("a list adjust between two reflows of the held row leaves the reader where they were", async ({
    page,
  }) => {
    await page.goto(fixture("legend-list-deferred-size-lock"));
    await expect(page.locator('[data-row="row-0"]')).toBeAttached();
    await page.evaluate(
      ([selector, top]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller === null) throw new Error("no scroller");
        scroller.scrollTop = top;
      },
      [SCROLLER, 30 * ROW] as const,
    );
    await nextFrames(page, 6);
    await addBlocks(page);
    await nextFrames(page, 8);

    // Past both blocks: the edge is on the row itself.
    await page.evaluate(
      ([selector, delta]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller === null) throw new Error("no scroller");
        scroller.scrollTop += delta;
      },
      [SCROLLER, SCROLLED_DOWN] as const,
    );
    await nextFrames(page, 8);
    await expectRowTopAt(page, HELD_ROW, -SCROLLED_DOWN);

    await reflow(page, 150, 350);
    await expectRowTopAt(page, HELD_ROW, -SCROLLED_DOWN);

    // The row above grows 40px; the list writes +40 to keep the view still.
    await page.evaluate(() => {
      if (window.__resizeRow === undefined) throw new Error("no fixture");
      window.__resizeRow(29, 140);
    });
    await expect
      .poll(() => scrollTop(page))
      .toBe(30 * ROW + SCROLLED_DOWN + 40);
    await nextFrames(page, 8);
    await expectRowTopAt(page, HELD_ROW, -SCROLLED_DOWN);

    await reflow(page, 100, 300);
    await expectRowTopAt(page, HELD_ROW, -SCROLLED_DOWN);
  });
});

// The reader's scroll reaches the list as a report, and what the list does
// with the lock it holds depends on which writes that report carries.
test.describe("reports the lock's release reads", () => {
  /** Row-27 is the row the reader's view top is in after a 300px scroll up
   *  from row-30, and the one this block reads. */
  const READ = "row-27";

  async function startAt(page: Page): Promise<void> {
    await open(page);
  }

  test("a list write and the reader's scroll in one report still release the lock", async ({
    page,
  }) => {
    await startAt(page);
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (
        scroller === null ||
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      const tops: number[] = [];
      window.__scrollTops = tops;
      // After the list's own listener has taken the report: the growth
      // beneath the reader, in the task that handled it.
      scroller.addEventListener("scroll", () => {
        tops.push(scroller.scrollTop);
        if (tops.length === 1) window.__resizeRow?.(28, 250);
      });
      window.__structural();
      window.__arm({
        rowIndex: 29,
        readerDelta: 300,
        release: "after-deferred-frame",
      });
      // Above the view: the list writes +60 in its deferred frame.
      window.__resizeRow(29, 160);
    });
    await settle(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>('[data-row="row-28"]')
          ?.offsetHeight === 250 &&
        window.__listView?.()?.framePending === false,
    );
    await nextFrames(page, 4);
    // The lock was live when the reader scrolled, in the frame after the
    // list's own write.
    expect(
      (await page.evaluate(() => window.__lockAtReader ?? null))?.lock,
    ).toEqual({ id: ANCHOR });
    // One report carried the list's +60 and the reader's -300.
    expect(
      (await page.evaluate(() => window.__scrollTops ?? [])).slice(0, 1),
    ).toEqual([30 * ROW + 60 - 300]);
    // The view top is 60px into row-27; growth below it moves nothing.
    await expectRowTopAt(page, READ, -60);
  });

  test("two reports before the deferred pass compensate keep the growth above the reader's new top row", async ({
    page,
  }) => {
    await startAt(page);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      window.__arm({ rowIndex: 26, readerDelta: 300, release: "two-reports" });
      // Above the reader's final top row.
      window.__resizeRow(26, 150);
    });
    await settle(page);
    await expectDeferredUnderLock(page);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>('[data-row="row-26"]')
          ?.offsetHeight === 150,
    );
    await nextFrames(page, 4);
    // Row-27 starts the view the reader ended on: the 50px growth above it
    // is compensated, not carried into the view.
    await expectRowTopAt(page, READ, 0);
  });

  test("a view top inside the final row holds that row, not the one the reader left", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (scroller === null || window.__resizeRow === undefined) {
        throw new Error("no fixture");
      }
      scroller.scrollTop = scroller.scrollHeight;
      await new Promise<void>((resolve) => {
        const check = (): void => {
          if (document.querySelector('[data-row="row-59"]') !== null) {
            resolve();
          } else requestAnimationFrame(check);
        };
        check();
      });
      window.__resizeRow(59, 900);
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>('[data-row="row-59"]')
          ?.offsetHeight === 900 &&
        window.__listView?.()?.framePending === false,
    );
    await nextFrames(page, 4);
    // The view top at row-58: the row the structural commit locks.
    await page.evaluate(
      ([selector, top]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller === null) throw new Error("no scroller");
        scroller.scrollTop = top;
      },
      [SCROLLER, 58 * ROW] as const,
    );
    await expect.poll(() => rowTop(page, "row-58")).toBe(0);
    await nextFrames(page, 4);
    await page.evaluate(() => {
      if (
        window.__structuralPrepend === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structuralPrepend();
      // The reader scrolls 200px down, into the final row, while the pass
      // for the growth above the view waits.
      window.__arm({ rowIndex: 57, readerDelta: -200, release: "none" });
      window.__resizeRow(57, 250);
    });
    await settle(page);
    // A lock is live, on a row above the final one, when the reader scrolls.
    const armed = await page.evaluate(() => window.__armed ?? null);
    expect(armed?.framePending).toBe(true);
    expect(armed?.lock).not.toBeNull();
    expect(armed?.lock?.id).not.toBe("row-59");
    await nextFrames(page, 4);
    // Row-59 started 100px below the view top, and the reader moved 200px
    // down: its top is 100px above the view's.
    await expectRowTopAt(page, "row-59", -100);
  });

  test("a view top inside a tall row that fills the view holds that row, not the row below the view", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (scroller === null || window.__resizeRow === undefined) {
        throw new Error("no fixture");
      }
      scroller.scrollTop = 40 * 100;
      await new Promise<void>((resolve) => {
        const check = (): void => {
          if (document.querySelector('[data-row="row-40"]') !== null) {
            resolve();
          } else requestAnimationFrame(check);
        };
        check();
      });
      window.__resizeRow(40, 900);
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>('[data-row="row-40"]')
          ?.offsetHeight === 900 &&
        window.__listView?.()?.framePending === false,
    );
    // The view top 100px into row-40: the 400px view ends inside it, and
    // row-41 starts 400px past the view's bottom.
    await page.evaluate(
      ([selector, top]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller === null) throw new Error("no scroller");
        scroller.scrollTop = top;
      },
      [SCROLLER, 40 * ROW + 100] as const,
    );
    await expect.poll(() => rowTop(page, "row-40")).toBe(-100);
    await nextFrames(page, 4);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // The reader scrolls 50px down inside the row while the pass for its
      // growth waits.
      window.__arm({ rowIndex: 40, readerDelta: -50, release: "none" });
      window.__resizeRow(40, 1000);
    });
    await settle(page);
    expect(await page.evaluate(() => window.__armed ?? null)).toEqual({
      lock: { id: "row-40" },
      framePending: true,
    });
    await nextFrames(page, 4);
    // The row grew below the reader: nothing under them moves.
    await expectRowTopAt(page, "row-40", -150);
  });

  /** The list's landing report for `scrollToIndex`, then optionally a reader's
   *  scroll before the command completes; both reports are read once the list
   *  has taken them. */
  async function commandThenReader(
    page: Page,
    readerDelta: number,
  ): Promise<{
    readonly landing: string | null;
    readonly afterReader: string | null;
    readonly commandAtReader: boolean;
  }> {
    return page.evaluate(async (delta) => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (
        scroller === null ||
        window.__structural === undefined ||
        window.__scrollToIndex === undefined ||
        window.__listView === undefined ||
        window.__commandInFlight === undefined
      ) {
        throw new Error("no fixture");
      }
      const lock = (): string | null => window.__listView?.()?.lock?.id ?? null;
      const inFlight = window.__commandInFlight;
      const nextScroll = (): Promise<void> =>
        new Promise((resolve) => {
          scroller.addEventListener("scroll", () => resolve(), { once: true });
        });
      window.__structural();
      const landed = nextScroll();
      window.__scrollToIndex(20);
      await landed;
      const landing = lock();
      if (delta === 0)
        return { landing, afterReader: landing, commandAtReader: false };
      const reported = nextScroll();
      scroller.scrollTop -= delta;
      await reported;
      return { landing, afterReader: lock(), commandAtReader: inFlight() };
    }, readerDelta);
  }

  test("a command's own landing report does not release the lock", async ({
    page,
  }) => {
    await open(page);
    const seen = await commandThenReader(page, 0);
    expect(seen.landing).toBe(ANCHOR);
  });

  test("a reader's scroll away from a placed command's target releases the lock before the command completes", async ({
    page,
  }) => {
    await open(page);
    const seen = await commandThenReader(page, 150);
    // The command's own landing left the lock; the reader's report, with the
    // command still in flight, is what released it.
    expect(seen).toEqual({
      landing: ANCHOR,
      afterReader: null,
      commandAtReader: true,
    });
  });

  test("the list's own clamp after an end pad leaves the held row where the reader has it through its reflows", async ({
    page,
  }) => {
    await open(page);
    const frames = (count: number): Promise<void> => nextFrames(page, count);
    const toEnd = (): Promise<void> =>
      page.evaluate(
        ([selector]) => {
          const scroller = document.querySelector<HTMLElement>(selector);
          if (scroller === null) throw new Error("no scroller");
          scroller.scrollTop = scroller.scrollHeight;
        },
        [SCROLLER] as const,
      );
    await toEnd();
    await expect
      .poll(() => page.locator('[data-row="row-59"]').count())
      .toBe(1);
    await frames(8);
    await toEnd();
    await frames(8);
    // Row-56 gets two blocks and 200px of its own below them: at the end the
    // view top is 300px into it, past both blocks, and the edge is the row.
    await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-row="row-56"]');
      if (row === null) throw new Error("row-56 is not mounted");
      for (const name of ["1", "2"]) {
        const block = document.createElement("div");
        block.dataset.block = name;
        block.style.height = "100px";
        row.appendChild(block);
      }
      row.style.height = "400px";
    });
    await frames(8);
    await toEnd();
    await frames(8);
    await expectRowTopAt(page, "row-56", -300);

    // Row-52 above the view grows while a row in the view shrinks by less:
    // the list pads the end for its +60 write, and taking the pad off clamps
    // the view by 50.
    const before = await scrollTop(page);
    await page.evaluate(() => {
      if (window.__resizeRow === undefined) throw new Error("no fixture");
      window.__resizeRow(52, 160);
      window.__resizeRow(58, 50);
    });
    await expect
      .poll(async () => (await scrollTop(page)) === (before ?? 0) + 10)
      .toBe(true);
    await frames(8);
    const resting = await rowTop(page, "row-56");
    if (resting === null) throw new Error("row-56 is not mounted");
    expect(resting).toBeCloseTo(-250, 0);

    const reflow = async (block: number, row: number): Promise<void> => {
      await page.evaluate(
        ([blockHeight, rowHeight]) => {
          const rowElement = document.querySelector<HTMLElement>(
            '[data-row="row-56"]',
          );
          const first =
            rowElement?.querySelector<HTMLElement>('[data-block="1"]');
          if (rowElement === null || first === null || first === undefined) {
            throw new Error("no blocks");
          }
          first.style.height = `${String(blockHeight)}px`;
          rowElement.style.height = `${String(rowHeight)}px`;
        },
        [block, row] as const,
      );
      await page.waitForFunction(
        (height) =>
          document.querySelector<HTMLElement>('[data-row="row-56"]')
            ?.offsetHeight === height &&
          window.__listView?.()?.framePending === false,
        row,
      );
      await frames(8);
    };
    await reflow(150, 450);
    await expectRowTopAt(page, "row-56", resting);
    await reflow(100, 400);
    await expectRowTopAt(page, "row-56", resting);
  });
});
