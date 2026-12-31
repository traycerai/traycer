import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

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
  | "two-reports"
  | "own-write-first"
  | "queued-zero-report"
  | "layout-pass-first"
  | "layout-pass-cancel"
  | "layout-pass-queued-report"
  | "structural-first";

interface ArmPlan {
  readonly rowIndex: number;
  readonly readerDelta: number;
  readonly release: Release;
}

interface RowChange {
  readonly index: number;
  readonly height: number;
}

interface Hydration {
  readonly index: number;
  readonly height: number;
  readonly parts: readonly number[];
}

interface LockSample {
  readonly id: string | null;
  readonly ttl: number | null;
  readonly framePending: boolean;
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
    __lateResize?: { index: number; height: number } | null;
    __scrollLocks?: LockSample[];
    __afterReports?: ListView[];
    __makePlaceholders?: (changes: readonly RowChange[]) => void;
    __loadRows?: (changes: readonly RowChange[]) => void;
    __hydrate?: (hydration: Hydration) => void;
    __sizeLog?: { key: string; size: number }[];
    __scrollToIndex?: (
      target:
        | number
        | { index: number; viewPosition: number; viewOffset: number },
    ) => Promise<void>;
    __commandInFlight?: () => boolean;
    __contentCommit?: () => void;
    __cancelRangeProjection?: () => void;
    __edgeNode?: () => Element | null;
    __armLockedWiden?: (layoutFirst: boolean, discardLock: boolean) => void;
    __abandonedWidthWasUnlocked?: boolean;
    __releaseLockedWiden?: () => void;
    __lockedWidenObserved?: { id: string; live: boolean };
    __watchRowReports?: (key: string) => void;
    __rowReports?: {
      size: number;
      containerWidth: number;
      listWidth: number;
    }[];
    __setContainerWidth?: (index: number, width: number | null) => void;
    __edgePair?: () => {
      key: string;
      extent: number | null;
      cross: number | null;
      unverified: boolean;
    } | null;
    __lastListLabel?: () => string | null;
    __resizeRow?: (index: number, height: number) => void;
    __plainListLayout?: () => void;
    __expireListLock?: () => void;
    __publicOffsets?: number[];
    __cancelListCommand?: () => void;
    __measureRowNow?: (index: number, height: number) => void;
    __endMeasuredFrameInHeader?: () => Promise<{
      waiting: ListView | null;
      afterReport: ListView | null;
      afterFrame: ListView | null;
      cached: boolean;
    }>;
    __handoffAfterInnerShift?: () => {
      waiting: ListView | null;
      afterReport: ListView | null;
      adjustment: number;
    };
    __listAdjustLanding?: () => number | null;
    __firstVisibleIndex?: () => number | null;
    __scrollToOffset?: (offset: number) => void;
    __scrollVisibleIndexIntoView?: () => void;
    __setVisibleAnchorOffset?: (offset: number) => void;
    __applyOrdinarySizeDelta?: (delta: number) => void;
    __arm?: (plan: ArmPlan) => void;
    __zeroReportTrusted?: boolean;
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
  await openAt(page, "");
}

/** `query` sets the fixture's scroller height and draw distance. */
async function openAt(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("legend-list-deferred-size-lock")}${query}`);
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
async function expectDeferredUnderLock(
  page: Page,
  lockId: string,
): Promise<void> {
  const armed = await page.evaluate(() => window.__armed ?? null);
  expect(armed).toEqual({ lock: { id: lockId }, framePending: true });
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

test("size compensation preserves native wheel travel before the list's scroll listener", async ({
  page,
}) => {
  await open(page);
  const point = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(point.x, point.y);
  const probe = await page.evaluateHandle((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    const measure = window.__measureRowNow;
    if (!node || !measure) throw new Error("no list fixture");
    const start = node.scrollTop;
    let result: {
      native: number;
      after: number;
      firstVisibleIndex: number | null;
      secondVisibleIndex: number | null;
      secondWriteCount: number;
      writes: string[];
    } | null = null;
    node.addEventListener(
      "scroll",
      () => {
        const native = node.scrollTop;
        const writes: string[] = [];
        const record = (): void => {
          writes.push(new Error().stack ?? "");
        };
        node.addEventListener("legend-list-scroller-moved", record);
        try {
          // Capture runs before the list's own listener delivers this offset.
          // Row 28 is above both the old view and the wheel's landing.
          measure(28, 140);
          const after = node.scrollTop - native;
          const firstVisibleIndex = window.__firstVisibleIndex?.() ?? null;
          const firstWriteCount = writes.length;
          // The row below the anchor changes size without moving the scroller.
          measure(31, 140);
          result = {
            native: native - start,
            after,
            firstVisibleIndex,
            secondVisibleIndex: window.__firstVisibleIndex?.() ?? null,
            secondWriteCount: writes.length - firstWriteCount,
            writes,
          };
        } finally {
          node.removeEventListener("legend-list-scroller-moved", record);
        }
      },
      { capture: true, once: true },
    );
    return () => result;
  }, SCROLLER);
  await page.mouse.wheel(0, -100);
  await expect.poll(() => probe.evaluate((read) => read())).not.toBeNull();
  const result = await probe.evaluate((read) => read());
  await probe.dispose();
  await test.info().attach("native travel and adjustment writer", {
    body: JSON.stringify(result),
    contentType: "application/json",
  });
  expect(result).toMatchObject({
    native: -100,
    after: 40,
    firstVisibleIndex: 29,
    secondVisibleIndex: 29,
    secondWriteCount: 0,
  });
  await nextFrames(page, 3);
  await expectRowTopAt(page, "row-29", 0);
});

test("successive size corrections carry only the actual movement of a clamped write", async ({
  page,
}) => {
  await page.goto(
    `${fixture("legend-list-deferred-size-lock")}?height=400&draw=1000`,
  );
  await expect(page.locator('[data-row="row-0"]')).toBeAttached();
  await page.evaluate(() => window.__measureRowNow?.(0, 500));
  await nextFrames(page, 3);
  await page.locator(SCROLLER).evaluate((element) => {
    element.scrollTop = 500;
  });
  await expect.poll(() => rowTop(page, "row-1")).toBe(0);
  await nextFrames(page, 3);
  const point = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(point.x, point.y);
  const probe = await page.evaluateHandle((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    const measure = window.__measureRowNow;
    const landing = window.__listAdjustLanding;
    const adjust = window.__applyOrdinarySizeDelta;
    const command = window.__scrollToOffset;
    const noop = window.__scrollVisibleIndexIntoView;
    const setOffset = window.__setVisibleAnchorOffset;
    if (
      !node ||
      !measure ||
      !landing ||
      !adjust ||
      !command ||
      !noop ||
      !setOffset
    )
      throw new Error("no list fixture");
    let result: {
      native: number;
      first: number;
      firstAccounted: number | null;
      second: number;
      secondAccounted: number | null;
      afterNoop: number;
      afterNoopMarker: number | null;
      afterRelativeWrite: number;
      afterRelativeMarker: number | null;
      afterCommandMarker: number | null;
    } | null = null;
    node.addEventListener(
      "scroll",
      () => {
        const native = node.scrollTop;
        measure(0, 1);
        const first = node.scrollTop;
        const firstAccounted = landing();
        // Model an independent +100 layout delta before the report. The
        // reader is now at the top, where growing row 0 cannot produce it.
        adjust(100);
        const second = node.scrollTop;
        const secondAccounted = landing();
        noop();
        const afterNoop = node.scrollTop;
        const afterNoopMarker = landing();
        setOffset(10);
        const afterRelativeWrite = node.scrollTop;
        const afterRelativeMarker = landing();
        if (afterRelativeMarker !== null) command(afterRelativeMarker);
        result = {
          native,
          first,
          firstAccounted,
          second,
          secondAccounted,
          afterNoop,
          afterNoopMarker,
          afterRelativeWrite,
          afterRelativeMarker,
          afterCommandMarker: landing(),
        };
      },
      { capture: true, once: true },
    );
    return () => result;
  }, SCROLLER);
  await page.mouse.wheel(0, -450);
  await expect.poll(() => probe.evaluate((read) => read())).not.toBeNull();
  const result = await probe.evaluate((read) => read());
  await probe.dispose();
  expect(result).toEqual({
    native: 50,
    first: 0,
    firstAccounted: 450,
    second: 100,
    secondAccounted: 550,
    afterNoop: 100,
    afterNoopMarker: 550,
    afterRelativeWrite: 110,
    afterRelativeMarker: 560,
    afterCommandMarker: null,
  });
});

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
    await expectDeferredUnderLock(page, ANCHOR);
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
    await expectDeferredUnderLock(page, ANCHOR);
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
    await expectDeferredUnderLock(page, ANCHOR);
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
    await expectDeferredUnderLock(page, ANCHOR);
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
    await expectDeferredUnderLock(page, ANCHOR);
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
      await expectDeferredUnderLock(page, ANCHOR);
      const view = await page.evaluate(() => window.__listView?.() ?? null);
      // The new rows may arm a lock of their own; the old anchor's is gone.
      expect(view?.lock?.id).not.toBe(ANCHOR);
      expect(view?.framePending).toBe(false);
      expect(errors).toEqual([]);
    });
  }
});

interface DrawnFrame {
  readonly view: ListView | null;
  /** Each mounted row, by index: its edges from the scroller's top. */
  readonly rows: Readonly<Record<number, readonly [number, number]>>;
}

test.describe("the frame a deferred size pass leaves on screen", () => {
  /** Resizes rows under the lock and reads the rows twice: as they were drawn
   *  while the pass waits, and once it has run. */
  function drawnFrames(
    page: Page,
    resizes: readonly RowChange[],
  ): Promise<{ readonly waiting: DrawnFrame; readonly settled: DrawnFrame }> {
    return page.evaluate(
      async ([selector, changes]) => {
        const nextFrame = (): Promise<void> =>
          new Promise((resolve) => {
            requestAnimationFrame(() => resolve());
          });
        const read = (): DrawnFrame => {
          const scroller = document.querySelector<HTMLElement>(selector);
          if (scroller === null) throw new Error("no scroller");
          const from = scroller.getBoundingClientRect().top;
          const rows: Record<number, [number, number]> = {};
          for (const row of document.querySelectorAll<HTMLElement>(
            "[data-row]",
          )) {
            const index = Number(row.dataset.row?.slice("row-".length));
            const { top, bottom } = row.getBoundingClientRect();
            rows[index] = [Math.round(top - from), Math.round(bottom - from)];
          }
          return { view: window.__listView?.() ?? null, rows };
        };
        await nextFrame();
        window.__structural?.();
        for (const { index, height } of changes) {
          window.__resizeRow?.(index, height);
        }
        // Registered before the list's observer puts its pass off to the same
        // frame, so this reads what was painted without that pass.
        const waiting = await new Promise<DrawnFrame>((resolve) => {
          requestAnimationFrame(() => resolve(read()));
        });
        while (window.__listView?.()?.framePending === true) await nextFrame();
        for (let frame = 0; frame < 3; frame++) await nextFrame();
        return { waiting, settled: read() };
      },
      [SCROLLER, resizes] as const,
    );
  }

  for (const { name, resizes } of [
    { name: "a row in view grew", resizes: [{ index: 31, height: 160 }] },
    { name: "a row in view shrank", resizes: [{ index: 31, height: 40 }] },
    {
      name: "the row above the view grew",
      resizes: [{ index: 29, height: 160 }],
    },
    {
      name: "rows above and in the view grew",
      resizes: [
        { index: 29, height: 180 },
        { index: 30, height: 130 },
        { index: 32, height: 70 },
      ],
    },
  ]) {
    test(`${name}: no row covers another or leaves its place`, async ({
      page,
    }) => {
      await open(page);
      const { waiting, settled } = await drawnFrames(page, resizes);
      expect(waiting.view).toEqual({
        lock: { id: ANCHOR },
        framePending: true,
      });
      expect(waiting.rows[30]?.[0]).toBe(0);
      for (const index of [29, 30, 31, 32]) {
        expect(waiting.rows[index + 1]?.[0]).toBe(waiting.rows[index]?.[1]);
      }
      for (const index of [29, 30, 31, 32, 33]) {
        expect(settled.rows[index]).toEqual(waiting.rows[index]);
      }
    });
  }

  for (const [scrolled, height] of [
    [0, 175],
    [8, 40],
  ] as const) {
    test(`with ${String(16 - scrolled)}px of the header in view, a row resized to ${String(height)}px meets the next`, async ({
      page,
    }) => {
      await page.goto(`${fixture("legend-list-deferred-size-lock")}?header=16`);
      await expect(page.locator('[data-row="row-0"]')).toBeAttached();
      await writeScrollTop(page, scrolled);
      await nextFrames(page, 3);
      const { waiting, settled } = await drawnFrames(page, [
        { index: 1, height },
      ]);
      expect(waiting.view?.framePending).toBe(true);
      expect(waiting.rows[0]?.[0]).toBe(16 - scrolled);
      for (const index of [0, 1, 2]) {
        expect(waiting.rows[index + 1]?.[0]).toBe(waiting.rows[index]?.[1]);
        expect(settled.rows[index]).toEqual(waiting.rows[index]);
      }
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

/** The anchor lock at each scroll event's delivery since sample `from`: before
 *  the list has taken that report. */
function lockSamples(page: Page, from: number): Promise<LockSample[]> {
  return page.evaluate(
    (start) => (window.__scrollLocks ?? []).slice(start),
    from,
  );
}

/** The lock sampled at the `index`th scroll event since sample `from`. */
async function deliveredLock(
  page: Page,
  from: number,
  index: number,
): Promise<LockSample> {
  await expect
    .poll(async () => (await lockSamples(page, from)).length)
    .toBeGreaterThan(index);
  return (await lockSamples(page, from))[index];
}

/** Sets the scroller's offset (a number, or the end of its range) and resolves
 *  once the scroll event for it has been delivered. A write that leaves the
 *  offset where it was makes no scroll event, so it resolves at once. */
async function writeScrollTop(
  page: Page,
  target: number | "end",
): Promise<void> {
  const from = await sampleCount(page);
  const changed = await page.evaluate(
    ([selector, wanted]) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (scroller === null) throw new Error("no scroller");
      const before = scroller.scrollTop;
      scroller.scrollTop =
        wanted === "end" ? scroller.scrollHeight : Number(wanted);
      return scroller.scrollTop !== before;
    },
    [SCROLLER, String(target)] as const,
  );
  if (changed) {
    await expect.poll(() => sampleCount(page)).toBeGreaterThan(from);
  }
}

function sampleCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__scrollLocks?.length ?? 0);
}

/** The lock stood on a row with time to spare when the report arrived, so what
 *  the report did to it was the report's doing and not its lifetime's end. */
function expectLiveAtDelivery(sample: LockSample): void {
  expect(sample.id).not.toBeNull();
  expect(sample.ttl).toBeGreaterThan(0);
}

/** The lock was live and the size pass still deferred when the report
 *  arrived: the report met the state the claim is about. */
function expectDeferredAtDelivery(sample: LockSample): void {
  expectLiveAtDelivery(sample);
  expect(sample.framePending).toBe(true);
}

/** Resolves once the list has reported `rowId` at `size` since `from`, the
 *  signal that its measure of a size change has run. */
async function waitForRowSize(
  page: Page,
  rowId: string,
  size: number,
  from: number,
): Promise<void> {
  await page.waitForFunction(
    ([id, height, start]) =>
      (window.__sizeLog ?? [])
        .slice(start)
        .some((entry) => entry.key === id && Math.abs(entry.size - height) < 1),
    [rowId, size, from] as const,
  );
}

/** Resolves once no size pass waits for its frame and the scroller has stood
 *  still for a frame. */
function viewSettled(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const scroller = document.querySelector<HTMLElement>(
          '[data-testid="list"]',
        );
        if (scroller === null) throw new Error("no scroller");
        let last = Number.NaN;
        const tick = (): void => {
          const top = scroller.scrollTop;
          const pending = window.__listView?.()?.framePending ?? true;
          if (!pending && top === last) {
            resolve();
            return;
          }
          last = top;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

function sizeLogLength(page: Page): Promise<number> {
  return page.evaluate(() => window.__sizeLog?.length ?? 0);
}

async function indexedLandingSurvivesGrowth(
  page: Page,
  destinationIndex: number,
): Promise<void> {
  const resizedIndex = destinationIndex + 5;
  await openAt(page, "?draw=4000");
  const landing = await page.evaluate(
    async ([selector, anchorId, destination, resized]) => {
      const scroller = document.querySelector<HTMLElement>(selector);
      if (
        scroller === null ||
        window.__structural === undefined ||
        window.__scrollToIndex === undefined ||
        window.__afterReports === undefined ||
        window.__resizeRow === undefined ||
        window.__sizeLog === undefined
      ) {
        throw new Error("missing indexed landing fixture");
      }

      window.__structural();
      if (window.__listView?.()?.lock?.id !== anchorId) {
        throw new Error("source row is not locked before the indexed jump");
      }
      const reportsFrom = window.__afterReports.length;
      await window.__scrollToIndex(destination);
      const scrollerTop = scroller.getBoundingClientRect().top;
      const mountedTop = (id: string): number => {
        const row = document.querySelector(`[data-row="${id}"]`);
        if (row === null) throw new Error(`missing ${id} after indexed jump`);
        return row.getBoundingClientRect().top - scrollerTop;
      };
      const targetTop = Math.round(mountedTop(`row-${String(destination)}`));
      const rowTop = mountedTop(`row-${String(resized)}`);
      if (rowTop <= scroller.clientHeight || rowTop >= mountedTop(anchorId)) {
        throw new Error("resized row is not between the landing and old lock");
      }
      const scrollTopAtLanding = scroller.scrollTop;
      const landingLock = window.__afterReports[reportsFrom]?.lock?.id;
      const sizesFrom = window.__sizeLog.length;

      window.__resizeRow(resized, 200);
      return { targetTop, scrollTopAtLanding, landingLock, sizesFrom };
    },
    [SCROLLER, ANCHOR, destinationIndex, resizedIndex] as const,
  );

  const targetId = `row-${String(destinationIndex)}`;
  const resizedId = `row-${String(resizedIndex)}`;
  expect(landing.landingLock).toBe(ANCHOR);
  expect(landing.targetTop).toBe(0);
  await waitForRowSize(page, resizedId, 200, landing.sizesFrom);
  await viewSettled(page);
  await nextFrames(page, 3);

  expect(await scrollTop(page)).toBe(landing.scrollTopAtLanding);
  await expectRowTopAt(page, targetId, landing.targetTop);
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
    const samplesFrom = await sampleCount(page);
    const sizesFrom = await sizeLogLength(page);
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
      await window.__readerScroll(delta);
      const after = window.__listView()?.lock?.id ?? null;
      // Below the reader's row, above the old lock row.
      window.__resizeRow(28, 250);
      return { after };
    }, LEFT_BEHIND);
    // Live when the scroll event was delivered, so its release is the
    // report's and not the lifetime's end.
    const delivered = await deliveredLock(page, samplesFrom, 0);
    expect(delivered.id).toBe(ANCHOR);
    expectLiveAtDelivery(delivered);
    await waitForRowSize(page, "row-28", 250, sizesFrom);
    await viewSettled(page);
    await expectRowTopAt(page, READ, 0);
    expect(locks.after).toBeNull();
  });

  test("a deferred size pass does not place the row a reader has just left", async ({
    page,
  }) => {
    await open(page);
    const samplesFrom = await sampleCount(page);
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
    await expectDeferredUnderLock(page, ANCHOR);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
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

test.describe("a hydrated row at the view edge", () => {
  for (const sameType of [false, true]) {
    test(`holds the next visible row when ${sameType ? "a detached loaded row shrinks at the same width" : "an edge placeholder loads shorter"}`, async ({
      page,
    }) => {
      await openAt(page, "?shrinkHydration");
      const placeholderFrom = await sizeLogLength(page);
      await page.evaluate(() => {
        if (window.__makePlaceholders === undefined)
          throw new Error("no fixture");
        window.__makePlaceholders([{ index: 30, height: 240 }]);
      });
      await waitForRowSize(page, "row-30", 240, placeholderFrom);
      await viewSettled(page);
      const top = await rowTop(page, "row-30");
      const scroll = await scrollTop(page);
      if (top === null || scroll === null) throw new Error("no reading row");
      await writeScrollTop(page, scroll + top + 80);
      await viewSettled(page);
      await expectRowTopAt(page, "row-30", -80);
      await expectRowTopAt(page, "row-31", 160);

      const edge = await page.evaluateHandle(
        () => window.__edgeNode?.() ?? null,
      );
      expect(
        await edge.evaluate(
          (node) =>
            node instanceof Element &&
            node.matches('[data-shrink-kind="placeholder"]'),
        ),
      ).toBe(true);
      expect(
        await page.evaluate(() => window.__listView?.()?.lock ?? null),
      ).toBeNull();
      const shrinkFrom = await sizeLogLength(page);
      const loaded = await page.evaluate((sameType) => {
        if (window.__loadRows === undefined) throw new Error("no fixture");
        const old = window.__edgeNode?.();
        if (sameType) {
          // Let the same-height load commit before the shrink and before the
          // pending re-take has a frame to replace the detached child.
          window.__loadRows([{ index: 30, height: 240 }]);
          if (
            !(old instanceof Element) ||
            old.isConnected ||
            window.__edgeNode?.() !== old
          ) {
            return false;
          }
          if ((window.__listView?.()?.lock ?? null) !== null) return false;
        }
        window.__loadRows([{ index: 30, height: 150 }]);
        return true;
      }, sameType);
      expect(loaded).toBe(true);
      await expect(page.locator('[data-shrink-kind="row"]')).toBeAttached();
      expect(
        await edge.evaluate(
          (node) => node instanceof Element && node.isConnected,
        ),
      ).toBe(false);
      await edge.dispose();
      await waitForRowSize(page, "row-30", 150, shrinkFrom);
      await viewSettled(page);
      await expectRowTopAt(page, "row-31", 160);
    });
  }

  for (const stream of [false, true]) {
    test(`holds the row through a width round trip ${stream ? "with content commits" : "without content commits"}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 900, height: 700 });
      await openAt(page, "?wrapHydration");
      await page.evaluate(() => {
        if (window.__makePlaceholders === undefined)
          throw new Error("no fixture");
        window.__makePlaceholders([{ index: 30, height: 100 }]);
      });
      await expect(
        page.locator('[data-wrap-kind="placeholder"]'),
      ).toBeAttached();
      await viewSettled(page);
      const top = await rowTop(page, "row-30");
      const scroll = await scrollTop(page);
      if (top === null || scroll === null) throw new Error("no reading row");
      await writeScrollTop(page, scroll + top + 80);
      await viewSettled(page);
      await expectRowTopAt(page, "row-30", -80);

      const edge = await page.evaluateHandle(
        () => window.__edgeNode?.() ?? null,
      );
      expect(
        await edge.evaluate(
          (node) =>
            node instanceof Element &&
            node.matches('[data-wrap-kind="placeholder"]'),
        ),
      ).toBe(true);
      await page.evaluate(() => {
        if (window.__loadRows === undefined) throw new Error("no fixture");
        window.__loadRows([{ index: 30, height: 100 }]);
      });
      await expect(page.locator('[data-wrap-kind="row"]')).toBeAttached();
      await expect
        .poll(() =>
          edge.evaluate((node) => node instanceof Element && node.isConnected),
        )
        .toBe(false);
      await viewSettled(page);
      await expectRowTopAt(page, "row-30", -80);

      const row = page.locator('[data-row="row-30"]');
      const wideHeight = await row.evaluate(
        (element) => element.getBoundingClientRect().height,
      );
      const narrowFrom = await sizeLogLength(page);
      await page.setViewportSize({ width: 600, height: 700 });
      await expect
        .poll(() =>
          row.evaluate((element) => element.getBoundingClientRect().height),
        )
        .toBeGreaterThan(wideHeight);
      const narrowHeight = await row.evaluate(
        (element) => element.getBoundingClientRect().height,
      );
      await waitForRowSize(page, "row-30", narrowHeight, narrowFrom);
      await viewSettled(page);
      await expectRowTopAt(page, "row-30", -80);
      if (stream) {
        const label = await page.evaluate(
          () => window.__lastListLabel?.() ?? null,
        );
        if (label === null) throw new Error("no list data");
        for (let count = 1; count <= 3; count += 1) {
          await page.evaluate(() => {
            if (window.__contentCommit === undefined)
              throw new Error("no fixture");
            window.__contentCommit();
          });
          await expect
            .poll(() => page.evaluate(() => window.__lastListLabel?.() ?? null))
            .toBe(label + "!".repeat(count));
          await viewSettled(page);
        }
      }
      const widenFrom = await sizeLogLength(page);
      await page.setViewportSize({ width: 900, height: 700 });
      await waitForRowSize(page, "row-30", wideHeight, widenFrom);
      await viewSettled(page);
      await expectRowTopAt(page, "row-30", -80);
      await edge.dispose();
    });
  }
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
    const from = await sizeLogLength(page);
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
    await waitForRowSize(page, HELD_ROW, row, from);
    await viewSettled(page);
  }

  test("a list adjust between two reflows of the held row leaves the reader where they were", async ({
    page,
  }) => {
    await page.goto(fixture("legend-list-deferred-size-lock"));
    await expect(page.locator('[data-row="row-0"]')).toBeAttached();
    await writeScrollTop(page, 30 * ROW);
    await expect.poll(() => rowTop(page, HELD_ROW)).toBe(0);
    await viewSettled(page);
    const blocksFrom = await sizeLogLength(page);
    await addBlocks(page);
    await waitForRowSize(page, HELD_ROW, 300, blocksFrom);
    await viewSettled(page);

    // Past both blocks: the edge is on the row itself.
    const reportsFrom = await sampleCount(page);
    await page.evaluate(
      ([selector, delta]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        if (scroller === null) throw new Error("no scroller");
        scroller.scrollTop += delta;
      },
      [SCROLLER, SCROLLED_DOWN] as const,
    );
    await expect.poll(() => sampleCount(page)).toBeGreaterThan(reportsFrom);
    await viewSettled(page);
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
    await viewSettled(page);
    await expectRowTopAt(page, HELD_ROW, -SCROLLED_DOWN);

    await reflow(page, 100, 300);
    await expectRowTopAt(page, HELD_ROW, -SCROLLED_DOWN);
  });
});

test.describe("a resize under a command at the end of the list", () => {
  for (const height of [450, 500]) {
    test(`a placed end command holds a ${String(height)}px last row past its unaligned top`, async ({
      page,
    }) => {
      await open(page);
      await writeScrollTop(page, "end");
      await viewSettled(page);
      await page.evaluate(
        (size) => window.__loadRows?.([{ index: 59, height: size }]),
        height,
      );
      await viewSettled(page);
      await writeScrollTop(page, "end");
      await viewSettled(page);
      const seen = await page.locator(SCROLLER).evaluate(async (node) => {
        const {
          __structuralPrepend: prepend,
          __scrollToIndex: scroll,
          __measureRowNow: measure,
          __plainListLayout: plain,
          __structural: append,
        } = window;
        if (!prepend || !scroll || !measure || !plain || !append)
          throw new Error("missing end fixture");
        const limit = () => node.scrollHeight - node.clientHeight;
        prepend();
        while (limit() !== node.scrollTop)
          await new Promise(requestAnimationFrame);
        const done = scroll(60);
        const placed = node.scrollTop;
        measure(58, 130);
        measure(57, 40);
        plain();
        const pending = window.__listView?.()?.framePending;
        window.__publicOffsets = [];
        await done;
        const landed = node.scrollTop;
        const physicalEnd = limit();
        append();
        return {
          placed,
          landed,
          pending,
          physicalEnd,
          reports: window.__publicOffsets,
        };
      });
      expect(seen.pending).toBe(true);
      expect(seen.physicalEnd).toBe(seen.placed - 30);
      expect(seen.landed).toBe(seen.physicalEnd);
      expect(seen.reports).toContain(seen.physicalEnd);
      await viewSettled(page);
      expect(await scrollTop(page)).toBe(seen.physicalEnd);
      await expectRowTopAt(page, "row-59", 400 - height);
    });
  }

  // Row 55 always shrinks by 60 above the lock. Growth below the lock
  // can leave the end above, at, or below its old position. Append after
  // settlement to make a stale lock visible even if the landing was right.
  const orders = [
    "plain first",
    "frame first",
    "data first",
    "report first",
  ] as const;
  const movements = [-60, -30, -1, 0, 1, 30].flatMap((delta) =>
    orders.map((order) => [delta, order, 5700 + delta, 300] as const),
  );
  for (const [resize, order, offset, top] of [
    ...movements,
    [30, "plain layout then content commit", 5730, 300],
    [30, "plain layout then lock expiry", 5730, 300],
    [-30, "plain layout with pad", 5670, 300],
    [-30, "data pass then another shrink", 5650, 300],
    [-30, "browser clamp then shrink again", 5650, 300],
    [-30, "browser clamp then shrink another row", 5650, 300],
    [-30, "browser clamp at lock expiry", 5670, 300],
    [-30, "reader returns to the end", 5670, 300],
    [-30, "cancel", 5670, 300],
    [-30, "replacement command", 4000, 0],
    [-30, "reader takeover", 5610, 360],
    [-30, "synchronous reader takeover", 5610, 360],
    [-30, "changed end data", 5670, 300],
    [-60, "cancel", 5640, 300],
    [-60, "second shrink", 5620, 300],
    [-60, "plain layout with pad", 5640, 300],
    ["shrink below the lock", "report first", 5640, 300],
    ["shrink below the lock", "plain layout with pad", 5640, 300],
    ["grow last row", "report first", 5670, 270],
    ["grow last row", "plain layout with pad", 5670, 270],
  ] as const) {
    const browser =
      order === "plain first" ||
      order.startsWith("plain layout then") ||
      order.startsWith("browser clamp") ||
      order === "reader returns to the end";
    const dataPass =
      order === "data first" || order === "data pass then another shrink";
    const frame = order === "frame first";
    const plan = {
      order,
      height: typeof resize === "number" ? 160 + resize : 100,
      growLast: resize === "grow last row",
      dataPass,
      shrink: resize === "shrink below the lock" ? 58 : 55,
      plain: browser || order === "plain layout with pad",
      unpad: browser || dataPass || frame,
      appendAfter: ![
        "cancel",
        "replacement command",
        "reader takeover",
        "synchronous reader takeover",
        "changed end data",
      ].includes(order),
    };
    const label =
      typeof resize === "number" ? `delta ${String(resize)}` : resize;
    test(`a placed end command compensates once through ${order} (${label})`, async ({
      page,
    }) => {
      await open(page);
      await writeScrollTop(page, "end");
      await viewSettled(page);
      expect(await scrollTop(page)).toBe(5600);
      const seen = await page
        .locator(SCROLLER)
        .evaluate(async (node, scenario) => {
          const need = <T>(fn: T | undefined): T => {
            if (fn === undefined) throw new Error("missing end fixture");
            return fn;
          };
          const scroll = need(window.__scrollToIndex);
          const measure = need(window.__measureRowNow);
          const append = need(window.__structural);
          const view = need(window.__listView);
          const active = need(window.__commandInFlight);
          const limit = () => node.scrollHeight - node.clientHeight;
          need(window.__structuralPrepend)();
          // With the prepend's temporary pad still on, the command's report
          // reaches the list before Chrome or the size frame can clamp it.
          if (scenario.unpad)
            while (limit() > 5700) await new Promise(requestAnimationFrame);
          // The setup scroll can still project its render range. That plain
          // layout would race the first event this case is meant to exercise.
          need(window.__cancelRangeProjection)();
          const done = scroll(60);
          const issued = {
            active: active(),
            lock: view()?.lock?.id,
            scroll: node.scrollTop,
          };
          const writes: number[] = [];
          let replacement: Promise<void> | undefined;
          let released = false;
          let cancelled = false;
          let report:
            | {
                live: number;
                end: number;
                waiting: boolean | undefined;
              }
            | undefined;
          const capture = () => {
            report = {
              live: node.scrollTop,
              end: limit(),
              waiting: view()?.framePending,
            };
            // Measure in capture so Chrome has reached its first limit
            // and the list receives the report with a newer model.
            if (scenario.order === "browser clamp then shrink again")
              measure(55, 20);
            if (scenario.order === "browser clamp then shrink another row")
              measure(54, 80);
          };
          const moved = () => {
            writes.push(node.scrollTop);
            if (writes.length !== 1) return;
            if (scenario.order === "synchronous reader takeover") {
              node.scrollTop -= 60;
              node.dispatchEvent(new Event("scroll"));
            }
            queueMicrotask(() => {
              if (scenario.order === "cancel") {
                const held = active();
                need(window.__cancelListCommand)();
                cancelled = held && !active();
              }
              if (scenario.order === "reader takeover") node.scrollTop -= 60;
              if (scenario.order === "second shrink") measure(55, 20);
              if (scenario.order === "replacement command")
                replacement = scroll(40);
            });
          };
          node.addEventListener("legend-list-scroller-moved", moved);
          window.__publicOffsets = [];
          const resizeRows = () => {
            // Without the pad a lone shrink can run synchronously. Arm the
            // frame with a growth and undo it for the full 60px shrink.
            if (scenario.unpad && scenario.height === 100) measure(58, 110);
            if (scenario.unpad || scenario.height !== 100)
              measure(58, scenario.height);
            measure(scenario.shrink, 40);
            if (scenario.plain) need(window.__plainListLayout)();
            if (scenario.order === "browser clamp at lock expiry")
              need(window.__expireListLock)();
            if (scenario.growLast) measure(59, 130);
          };
          resizeRows();
          const pending = view()?.framePending;
          if (scenario.order === "plain layout then content commit")
            need(window.__contentCommit)();
          if (scenario.order === "plain layout then lock expiry")
            need(window.__expireListLock)();
          if (scenario.dataPass) {
            need(window.__loadRows)([
              { index: 58, height: scenario.height },
              { index: 55, height: 40 },
            ]);
            if (scenario.order === "data pass then another shrink")
              measure(55, 20);
          }
          if (scenario.order === "reader returns to the end") {
            node.scrollTop = 5500;
            node.dispatchEvent(new Event("scroll"));
            released = view()?.lock === null && active();
            node.scrollTop = 5670;
          }
          node.addEventListener("scroll", capture, {
            capture: true,
            once: true,
          });
          if (scenario.order === "changed end data") append();
          await done;
          await replacement;
          node.removeEventListener("legend-list-scroller-moved", moved);
          node.removeEventListener("scroll", capture, true);
          if (scenario.appendAfter) append();
          return {
            issued,
            pending,
            writes,
            report,
            released,
            cancelled,
            publicOffsets: window.__publicOffsets,
          };
        }, plan);
      expect(seen.issued).toEqual({
        active: true,
        lock: "row-56",
        scroll: 5700,
      });
      expect(seen.pending).toBe(true);
      expect(seen.cancelled).toBe(order === "cancel");
      await viewSettled(page);
      await expectRowTopAt(
        page,
        order === "replacement command" ? "row-39" : "row-59",
        top,
      );
      expect(await scrollTop(page)).toBe(offset);
      if (order === "browser clamp at lock expiry")
        expect(seen.publicOffsets).toEqual([offset]);
      if (browser && offset < 5700) {
        const physicalEnd = order.startsWith("browser clamp then")
          ? 5670
          : offset;
        expect(seen.writes).toEqual(offset < physicalEnd ? [offset] : []);
        expect(seen.released).toBe(order === "reader returns to the end");
        expect(seen.report).toEqual({
          live: physicalEnd,
          end: physicalEnd,
          waiting: !seen.released,
        });
      } else {
        const first = typeof resize === "number" ? 5700 + resize : offset;
        if (first === 5700) expect(seen.writes).toEqual([]);
        else expect(seen.writes[0]).toBe(first);
        if (frame && first !== 5700)
          expect(seen.report).toMatchObject({ waiting: false });
        if (order === "report first")
          expect(seen.report).toMatchObject({ live: 5700, waiting: true });
      }
    });
  }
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
    const samplesFrom = await sampleCount(page);
    const sizesFrom = await sizeLogLength(page);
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
    await waitForRowSize(page, "row-28", 250, sizesFrom);
    await viewSettled(page);
    // The lock was live when the reader scrolled, in the frame after the
    // list's own write.
    expectLiveAtDelivery(await deliveredLock(page, samplesFrom, 0));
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
    const samplesFrom = await sampleCount(page);
    const sizesFrom = await sizeLogLength(page);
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
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    await waitForRowSize(page, "row-26", 150, sizesFrom);
    await viewSettled(page);
    // Row-27 starts the view the reader ended on: the 50px growth above it
    // is compensated, not carried into the view.
    await expectRowTopAt(page, READ, 0);
  });

  test("a view top inside the final row holds that row, not the one the reader left", async ({
    page,
  }) => {
    await open(page);
    const tallFrom = await sizeLogLength(page);
    const toEndFrom = await sampleCount(page);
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
    await expect.poll(() => sampleCount(page)).toBeGreaterThan(toEndFrom);
    await waitForRowSize(page, "row-59", 900, tallFrom);
    await viewSettled(page);
    // The view top at row-58: the row the structural commit locks.
    await writeScrollTop(page, 58 * ROW);
    await expect.poll(() => rowTop(page, "row-58")).toBe(0);
    await viewSettled(page);
    const samplesFrom = await sampleCount(page);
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
    // A lock is live, on a row above the final one, with the pass still
    // deferred, when the reader's scroll is delivered: the second scroll
    // event, after the one the prepend's own compensation reports.
    const delivered = await deliveredLock(page, samplesFrom, 1);
    expectDeferredAtDelivery(delivered);
    expect(delivered.id).not.toBe("row-59");
    await viewSettled(page);
    // Row-59 started 100px below the view top, and the reader moved 200px
    // down: its top is 100px above the view's.
    await expectRowTopAt(page, "row-59", -100);
  });

  test("a view top inside a tall row that fills the view holds that row, not the row below the view", async ({
    page,
  }) => {
    await open(page);
    const tallFrom = await sizeLogLength(page);
    const toRowFrom = await sampleCount(page);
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
    await expect.poll(() => sampleCount(page)).toBeGreaterThan(toRowFrom);
    await waitForRowSize(page, "row-40", 900, tallFrom);
    await viewSettled(page);
    // The view top 100px into row-40: the 400px view ends inside it, and
    // row-41 starts 400px past the view's bottom.
    await writeScrollTop(page, 40 * ROW + 100);
    await expect.poll(() => rowTop(page, "row-40")).toBe(-100);
    await viewSettled(page);
    const samplesFrom = await sampleCount(page);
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
    const tall = await deliveredLock(page, samplesFrom, 0);
    expect(tall.id).toBe("row-40");
    expectDeferredAtDelivery(tall);
    await viewSettled(page);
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
      void window.__scrollToIndex(20);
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

  test("after a reader's scroll away from a placed command's target the lock is gone while the command is still in flight", async ({
    page,
  }) => {
    await open(page);
    const samplesFrom = await sampleCount(page);
    const seen = await commandThenReader(page, 150);
    // The command's own landing leaves the lock live, and after the reader's
    // scroll, with the command still in flight, no lock remains. Which step
    // ends it is not isolated here: the reader's report is delivered after
    // the lock is already gone.
    expect(seen).toEqual({
      landing: ANCHOR,
      afterReader: null,
      commandAtReader: true,
    });
    expectLiveAtDelivery(await deliveredLock(page, samplesFrom, 0));
  });

  // An instant command can start exactly where the view stands and still
  // compensate for rows loading. A plain layout pass can also move the rows
  // without moving the scroller, leaving that compensation to the lock.
  for (const { command, prepend, release } of [
    { command: "index", prepend: true, release: null },
    { command: "offset", prepend: true, release: null },
    { command: "index", prepend: false, release: "none" },
    { command: "index", prepend: false, release: "layout-pass-first" },
    { command: "index", prepend: false, release: "layout-pass-cancel" },
    { command: "index", prepend: true, release: "layout-pass-first" },
  ] as const) {
    const change = [
      prepend ? "a prepend" : null,
      release === null ? null : "a shrink above the view",
      release === "layout-pass-first"
        ? "a plain layout before the size pass"
        : null,
      release === "layout-pass-cancel"
        ? "cancellation after a plain layout"
        : null,
    ]
      .filter(Boolean)
      .join(" and ");
    test(`an ${command} command at the same offset compensates once for ${change}`, async ({
      page,
    }) => {
      await open(page);
      const travel = release === "layout-pass-cancel" ? READER_DELTA : 0;
      const plan: ArmPlan | null =
        release === null
          ? null
          : { rowIndex: RESIZED, readerDelta: travel, release };
      const during = await page.locator(SCROLLER).evaluate(
        (node, params) => {
          const {
            __structural: armLock,
            __scrollToIndex: byIndex,
            __scrollToOffset: byOffset,
            __commandInFlight: active,
            __listView: view,
            __structuralPrepend: prependRow,
            __measureRowNow: measure,
            __arm: arm,
          } = window;
          if (
            !armLock ||
            !byIndex ||
            !byOffset ||
            !active ||
            !view ||
            !prependRow ||
            !measure ||
            !arm
          )
            throw new Error("missing scroll command fixture");
          const start = node.scrollTop;
          armLock();
          if (params.command === "offset") byOffset(start);
          else void byIndex(30);
          const issued = {
            active: active(),
            lock: view()?.lock?.id,
            movement: node.scrollTop - start,
          };
          if (params.prepend) prependRow();
          if (params.plan) {
            arm(params.plan);
            measure(params.plan.rowIndex, params.height);
          }
          return { issued, active: active(), movement: node.scrollTop - start };
        },
        { command, prepend, plan, height: SHRUNK_TO },
      );
      expect(during).toEqual({
        issued: { active: true, lock: ANCHOR, movement: 0 },
        active: true,
        movement: prepend ? ROW : 0,
      });
      await page.waitForFunction(() => window.__commandInFlight?.() === false);
      if (plan) {
        await settle(page);
        await expectDeferredUnderLock(page, ANCHOR);
      }
      // A size pass can also refresh estimates above the view. The
      // scroller's offset alone cannot tell us where the row was painted.
      await expectRowTopAt(page, ANCHOR, travel);
    });
  }

  for (const { target, resized, top } of [
    {
      target: { index: 31, viewPosition: 0, viewOffset: 100 },
      resized: 30,
      top: 100,
    },
    {
      target: { index: 33, viewPosition: 1, viewOffset: 0 },
      resized: 31,
      top: 300,
    },
  ]) {
    for (const twoPasses of [false, true]) {
      const change = twoPasses
        ? "the lock moves back while its target stays put"
        : "growth moves only its target";
      test(`an aligned command holds row-${String(target.index)} when ${change}`, async ({
        page,
      }) => {
        await open(page);
        const seen = await page.locator(SCROLLER).evaluate(
          async (node, params) => {
            const {
              __structural: append,
              __scrollToIndex: scroll,
              __measureRowNow: measure,
              __commandInFlight: active,
            } = window;
            if (!append || !scroll || !measure || !active)
              throw new Error("missing alignment fixture");
            append();
            const done = scroll(params.target);
            const issued = {
              active: active(),
              lock: window.__listView?.()?.lock?.id,
              scroll: node.scrollTop,
            };
            if (params.twoPasses) {
              // The first pass moves both rows down. In the second, the shrink
              // above the lock offsets the growth below it only for the target.
              measure(28, 150);
              append();
            }
            const first = node.scrollTop;
            if (params.twoPasses) measure(29, 50);
            measure(params.resized, 150);
            if (params.twoPasses) append();
            const second = node.scrollTop;
            const held = active();
            await done;
            return { issued, first, second, held };
          },
          { target, resized, twoPasses },
        );
        expect(seen.issued).toEqual({
          active: true,
          lock: ANCHOR,
          scroll: 3000,
        });
        expect(seen.held).toBe(true);
        if (twoPasses) {
          expect(seen.first).toBe(3050);
          expect(seen.second).toBe(3050);
        }
        await viewSettled(page);
        await expectRowTopAt(page, `row-${String(target.index)}`, top);
        expect(await scrollTop(page)).toBe(3050);
      });
    }
  }

  test("an end command keeps its landing when the next append follows growth below the lock", async ({
    page,
  }) => {
    await open(page);
    await writeScrollTop(page, "end");
    await viewSettled(page);
    expect(await scrollTop(page)).toBe(5600);
    const issued = await page.locator(SCROLLER).evaluate(async (node) => {
      const {
        __structuralPrepend: prepend,
        __structural: append,
        __scrollToIndex: scroll,
        __measureRowNow: measure,
      } = window;
      if (!prepend || !append || !scroll || !measure)
        throw new Error("missing end fixture");
      prepend();
      const done = scroll(60);
      const before = {
        active: window.__commandInFlight?.(),
        lock: window.__listView?.()?.lock?.id,
        scroll: node.scrollTop,
      };
      measure(58, 150);
      await done;
      append();
      return before;
    });
    expect(issued).toEqual({ active: true, lock: "row-56", scroll: 5700 });
    await viewSettled(page);
    await expectRowTopAt(page, "row-59", 300);
    expect(await scrollTop(page)).toBe(5750);
  });

  test("a replacement command for the same row after a prepend keeps the first correction", async ({
    page,
  }) => {
    await open(page);
    const seen = await page.locator(SCROLLER).evaluate(async (node) => {
      const {
        __structural: append,
        __structuralPrepend: prepend,
        __scrollToIndex: scroll,
        __commandInFlight: active,
      } = window;
      if (!append || !prepend || !scroll || !active)
        throw new Error("missing replacement fixture");
      append();
      const first = scroll(30);
      prepend();
      const before = {
        active: active(),
        lock: window.__listView?.()?.lock?.id,
        scroll: node.scrollTop,
      };
      const second = scroll(31);
      await first;
      const replaced = active();
      await second;
      return { before, replaced };
    });
    expect(seen).toEqual({
      before: { active: true, lock: ANCHOR, scroll: 3100 },
      replaced: true,
    });
    await expectRowTopAt(page, ANCHOR, 0);
    expect(await scrollTop(page)).toBe(3100);
  });

  for (const destinationIndex of [20, 0]) {
    test(`row-${String(destinationIndex)} stays landed when a row below it grows above the old lock`, async ({
      page,
    }) => {
      await indexedLandingSurvivesGrowth(page, destinationIndex);
    });
  }

  /** The view at the end of the list, with row-56 holding two blocks of the
   *  given heights and the given height of its own. */
  async function endRow(
    page: Page,
    first: number,
    second: number,
    row: number,
  ): Promise<void> {
    const toEnd = (): Promise<void> => writeScrollTop(page, "end");
    await toEnd();
    await expect
      .poll(() => page.locator('[data-row="row-59"]').count())
      .toBe(1);
    await viewSettled(page);
    await toEnd();
    await viewSettled(page);
    const from = await sizeLogLength(page);
    await page.evaluate(
      ([firstHeight, secondHeight, rowHeight]) => {
        const rowElement = document.querySelector<HTMLElement>(
          '[data-row="row-56"]',
        );
        if (rowElement === null) throw new Error("row-56 is not mounted");
        for (const [name, height] of [
          ["1", firstHeight],
          ["2", secondHeight],
        ] as const) {
          const block = document.createElement("div");
          block.dataset.block = name;
          block.style.height = `${String(height)}px`;
          rowElement.appendChild(block);
        }
        rowElement.style.height = `${String(rowHeight)}px`;
      },
      [first, second, row] as const,
    );
    await waitForRowSize(page, "row-56", row, from);
    await viewSettled(page);
    await toEnd();
    await viewSettled(page);
  }

  /** Row-52 above the view grows while a row in the view shrinks by less: the
   *  list pads the end for its +60 write, and taking the pad off clamps the
   *  view by 50. Resolves with row-56's resting top. */
  async function clampAtEnd(page: Page): Promise<number> {
    // The row above the view is laid out only once the end's render range is.
    await expect
      .poll(() => page.locator('[data-row="row-52"]').count())
      .toBe(1);
    const before = await scrollTop(page);
    await page.evaluate(() => {
      if (window.__resizeRow === undefined) throw new Error("no fixture");
      window.__resizeRow(52, 160);
      window.__resizeRow(58, 50);
    });
    await expect
      .poll(async () => (await scrollTop(page)) === (before ?? 0) + 10)
      .toBe(true);
    await viewSettled(page);
    const resting = await rowTop(page, "row-56");
    if (resting === null) throw new Error("row-56 is not mounted");
    return resting;
  }

  /** Row-56's first block and the row itself take new heights. */
  async function reflowEndRow(
    page: Page,
    block: number,
    row: number,
  ): Promise<void> {
    const from = await sizeLogLength(page);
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
    await waitForRowSize(page, "row-56", row, from);
    await viewSettled(page);
  }

  test("the list's own clamp after an end pad leaves the held row where the reader has it through its reflows", async ({
    page,
  }) => {
    await open(page);
    // Two 100px blocks and 300px of the row's own below them: at the end the
    // view top is 400px into row-56, well past both blocks, and the edge is
    // the row. The clamp's 50px leaves it past them.
    await endRow(page, 100, 100, 500);
    await expectRowTopAt(page, "row-56", -400);
    const resting = await clampAtEnd(page);
    expect(resting).toBeCloseTo(-350, 0);
    await reflowEndRow(page, 150, 550);
    await expectRowTopAt(page, "row-56", resting);
    await reflowEndRow(page, 100, 500);
    await expectRowTopAt(page, "row-56", resting);
  });

  test("a clamp that moves the edge from the row into a block holds that block through growth above it", async ({
    page,
  }) => {
    await open(page);
    // At the end the view top is 250px into row-56, below both 100px blocks;
    // the clamp's 50px puts it inside the second.
    await endRow(page, 100, 100, 350);
    await expectRowTopAt(page, "row-56", -250);
    const resting = await clampAtEnd(page);
    expect(resting).toBeCloseTo(-200, 0);
    const second = await blockTop(page, "row-56", "2");
    if (second === null) throw new Error("no second block");
    // The first block grows 50: the second moves down in the row. The reader
    // is reading the second block, so it stays and the row moves up.
    await reflowEndRow(page, 150, 400);
    const after = await blockTop(page, "row-56", "2");
    if (after === null) throw new Error("no second block");
    expect(Math.abs(after - second)).toBeLessThanOrEqual(1);
    await expectRowTopAt(page, "row-56", resting - 50);
  });

  test("an end-pad clamp after a width change records the newly exposed block", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await open(page);
    await endRow(page, 100, 100, 350);
    await expectRowTopAt(page, "row-56", -250);
    await page.setViewportSize({ width: 600, height: 700 });
    await viewSettled(page);
    await expectRowTopAt(page, "row-56", -250);

    const resting = await clampAtEnd(page);
    expect(resting).toBeCloseTo(-200, 0);
    const before = await blockTop(page, "row-56", "2");
    if (before === null) throw new Error("no second block");
    await reflowEndRow(page, 150, 400);
    const after = await blockTop(page, "row-56", "2");
    if (after === null) throw new Error("no second block");
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });

  test("a clamp that moves the view from one block to the one above it in a row is not undone by the row's next reflow", async ({
    page,
  }) => {
    await open(page);
    // At the end the view top is in the second block; taking the end pad off
    // clamps it up into the first.
    await endRow(page, 150, 120, 270);
    const resting = await clampAtEnd(page);
    // The first block grows: the second moves down 50px, the reader's block
    // does not.
    await reflowEndRow(page, 200, 320);
    await expectRowTopAt(page, "row-56", resting);
  });

  test("a reader who moves into the next row while its pass waits is not carried by that row's growth below their text", async ({
    page,
  }) => {
    await open(page);
    const samplesFrom = await sampleCount(page);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // From row-30 to 50px into row-31, which then grows 150 at its bottom.
      window.__arm({ rowIndex: 31, readerDelta: -150, release: "none" });
      window.__resizeRow(31, 250);
    });
    await settle(page);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    await viewSettled(page);
    await expectRowTopAt(page, "row-31", -50);
  });

  test("a structural pass that compensated a size change before the deferred frame is not compensated again after the reader scrolls", async ({
    page,
  }) => {
    await open(page);
    const samplesFrom = await sampleCount(page);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // Row-26 grows 50; a structural commit in the same measure compensates
      // it (3000 to 3050) before the deferred frame, and the reader then
      // scrolls up 300, to the top of row-27.
      window.__arm({
        rowIndex: 26,
        readerDelta: 300,
        release: "structural-first",
      });
      window.__resizeRow(26, 150);
    });
    await settle(page);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    await viewSettled(page);
    await expectRowTopAt(page, "row-27", 0);
  });

  test("a long write of the list's own with a small reader move in its report keeps the deferred compensation", async ({
    page,
  }) => {
    await open(page);
    const samplesFrom = await sampleCount(page);
    const sizesFrom = await sizeLogLength(page);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // Row-29 grows 500, more than the view: the list writes +500, the
      // reader moves 10px up before that report arrives, and row-28, above
      // them, grows 100 in the frame the list's write was made.
      window.__lateResize = { index: 28, height: 200 };
      window.__arm({
        rowIndex: 29,
        readerDelta: 10,
        release: "after-deferred-frame",
      });
      window.__resizeRow(29, 600);
    });
    await settle(page);
    await waitForRowSize(page, "row-28", 200, sizesFrom);
    await viewSettled(page);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    // The view top is 590px into row-29 once the reader has moved; the 100
    // above it is compensated.
    await expectRowTopAt(page, "row-29", -590);
  });

  /** Row-30 as three blocks: P2 (120), a gap (60) and P1 (300), 480 in all,
   *  with the view top 250px into the row, in P1. The scroll puts P1 on the
   *  edge as the record. */
  async function tallRowAtP1(page: Page): Promise<number> {
    const sizesFrom = await sizeLogLength(page);
    await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-row="row-30"]');
      if (row === null) throw new Error("row-30 is not mounted");
      for (const [name, height] of [
        ["p2", 120],
        ["gap", 60],
        ["p1", 300],
      ] as const) {
        const block = document.createElement("div");
        block.dataset.block = name;
        block.style.height = `${String(height)}px`;
        row.appendChild(block);
      }
      row.style.height = "480px";
    });
    await waitForRowSize(page, "row-30", 480, sizesFrom);
    await viewSettled(page);
    await writeScrollTop(page, 30 * ROW + 250);
    await expect.poll(() => rowTop(page, "row-30")).toBe(-250);
    await viewSettled(page);
    // Where P1 starts in the row: the row's own text sits above the blocks.
    const offset = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-row="row-30"]');
      const p1 = row?.querySelector<HTMLElement>('[data-block="p1"]');
      if (row === null || p1 === null || p1 === undefined) {
        throw new Error("no P1");
      }
      return p1.getBoundingClientRect().top - row.getBoundingClientRect().top;
    });
    return offset;
  }

  /** The reader scrolls up `readerDelta` within row-30 while its pass waits,
   *  and the gap between P2 and P1 grows 100. */
  async function gapGrowsUnderReader(
    page: Page,
    readerDelta: number,
    release:
      | "none"
      | "own-write-first"
      | "queued-zero-report"
      | "layout-pass-first"
      | "layout-pass-queued-report",
  ): Promise<void> {
    const samplesFrom = await sampleCount(page);
    await page.evaluate(
      ({ delta, release }) => {
        const row = document.querySelector<HTMLElement>('[data-row="row-30"]');
        const gap = row?.querySelector<HTMLElement>('[data-block="gap"]');
        if (
          row === null ||
          gap === null ||
          gap === undefined ||
          window.__structural === undefined ||
          window.__arm === undefined
        ) {
          throw new Error("no fixture");
        }
        window.__structural();
        window.__arm({ rowIndex: 30, readerDelta: delta, release });
        gap.style.height = "160px";
        row.style.height = "580px";
      },
      { delta: readerDelta, release },
    );
    await settle(page);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    await viewSettled(page);
  }

  function blockTop(
    page: Page,
    rowId: string,
    name: string,
  ): Promise<number | null> {
    return page.evaluate(
      ([selector, row, block]) => {
        const scroller = document.querySelector<HTMLElement>(selector);
        const element = document.querySelector<HTMLElement>(
          `[data-row="${row}"] [data-block="${block}"]`,
        );
        if (scroller === null || element === null) return null;
        return (
          element.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top
        );
      },
      [SCROLLER, rowId, name] as const,
    );
  }

  /** Row-30 as blocks A and B (100px each, 400 in all), the view top 1px above
   *  B's top, and then the list's own write (row-29 growing 60) landing the
   *  view 60px further down. Resolves with where the view landed. */
  async function landOneAboveB(page: Page): Promise<number> {
    await open(page);
    const rowSized = await sizeLogLength(page);
    await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-row="row-30"]');
      if (row === null) throw new Error("row-30 is not mounted");
      for (const name of ["a", "b"]) {
        const block = document.createElement("div");
        block.dataset.block = name;
        block.style.height = "100px";
        row.appendChild(block);
      }
      row.style.height = "400px";
    });
    await waitForRowSize(page, "row-30", 400, rowSized);
    await viewSettled(page);
    const bOffset = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-row="row-30"]');
      const b = row?.querySelector<HTMLElement>('[data-block="b"]');
      if (row === null || b === null || b === undefined) {
        throw new Error("no blocks");
      }
      return b.getBoundingClientRect().top - row.getBoundingClientRect().top;
    });
    const edge = 30 * ROW + Math.round(bOffset) - 1;
    await writeScrollTop(page, edge);
    await expect.poll(() => scrollTop(page)).toBe(edge);
    await viewSettled(page);
    // The list's own write: row-29 above the view grows 60.
    const grown = await sizeLogLength(page);
    await page.evaluate(() => {
      if (window.__resizeRow === undefined) throw new Error("no fixture");
      window.__resizeRow(29, 160);
    });
    await waitForRowSize(page, "row-29", 160, grown);
    await expect.poll(() => scrollTop(page)).toBe(edge + 60);
    await viewSettled(page);
    return edge + 60;
  }

  /** Block A takes a new height at its bottom, and the row with it. */
  async function resizeBlockA(
    page: Page,
    block: number,
    row: number,
  ): Promise<void> {
    const from = await sizeLogLength(page);
    await page.evaluate(
      ([blockHeight, rowHeight]) => {
        const rowElement = document.querySelector<HTMLElement>(
          '[data-row="row-30"]',
        );
        const a = rowElement?.querySelector<HTMLElement>('[data-block="a"]');
        if (rowElement === null || a === null || a === undefined) {
          throw new Error("no blocks");
        }
        a.style.height = `${String(blockHeight)}px`;
        rowElement.style.height = `${String(rowHeight)}px`;
      },
      [block, row] as const,
    );
    await waitForRowSize(page, "row-30", row, from);
    await viewSettled(page);
  }

  test("a repeat report of the list's own landing keeps the record: the block it names is held when the block below it moves", async ({
    page,
  }) => {
    await landOneAboveB(page);
    // A shrinks 2px, so the edge now falls inside B, though the record is A.
    await resizeBlockA(page, 98, 398);
    const before = await blockTop(page, "row-30", "a");
    if (before === null) throw new Error("no block A");
    // The scroller reports the landing once more: no offset change. A report
    // that took the record again would name B.
    const samplesFrom = await sampleCount(page);
    await page.evaluate(() => {
      document
        .querySelector<HTMLElement>('[data-testid="list"]')
        ?.dispatchEvent(new Event("scroll"));
    });
    await expect.poll(() => sampleCount(page)).toBeGreaterThan(samplesFrom);
    await viewSettled(page);
    // A grows at its bottom: B moves down. Held by A, A stays; held by B,
    // the view would follow B and A would move up.
    await resizeBlockA(page, 150, 450);
    const after = await blockTop(page, "row-30", "a");
    if (after === null) throw new Error("no block A");
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });

  test("a reader move of 1px from the list's landing that crosses the edge into the next block holds that block", async ({
    page,
  }) => {
    const landed = await landOneAboveB(page);
    // The reader moves 1px: the edge is now at B's top.
    await writeScrollTop(page, landed + 1);
    await viewSettled(page);
    const before = await blockTop(page, "row-30", "b");
    if (before === null) throw new Error("no block B");
    // A grows 50 at its bottom: B moves down in the row, and B is what the
    // reader is on.
    await resizeBlockA(page, 150, 450);
    const after = await blockTop(page, "row-30", "b");
    if (after === null) throw new Error("no block B");
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });

  test("a reader who moves up within a tall row to an element above the growth is not carried by the growth below it", async ({
    page,
  }) => {
    await open(page);
    await tallRowAtP1(page);
    // The edge record is P1. The reader scrolls 200px up, to P2, while the
    // gap between them grows: P1's offset in the row changes, P2's does not.
    await gapGrowsUnderReader(page, 200, "none");
    await expectRowTopAt(page, "row-30", -50);
  });

  test("a reader who stays on the same element in a tall row while the row reflows above it keeps that element where it was", async ({
    page,
  }) => {
    await open(page);
    const p1Offset = await tallRowAtP1(page);
    // The reader scrolls 150 down while the gap above P1 grows 100: P1 is
    // still at the view top after the reflow, so the pass follows it. The
    // view moves with the growth and P1 stays where the reader put it.
    await gapGrowsUnderReader(page, -150, "none");
    await expectRowTopAt(page, "row-30", -500);
    const p1 = await blockTop(page, "row-30", "p1");
    if (p1 === null) throw new Error("no P1");
    // P1 stood at (offset - 250) with the view at 3250, and 150 lower in the
    // view's travel: (offset - 400).
    expect(Math.abs(p1 - (p1Offset - 400))).toBeLessThanOrEqual(1);
  });

  test("a same-offset report before the reader scroll keeps the pre-resize element", async ({
    page,
  }) => {
    await open(page);
    const p1Offset = await tallRowAtP1(page);
    await gapGrowsUnderReader(page, -150, "own-write-first");
    await expectRowTopAt(page, "row-30", -500);
    const p1 = await blockTop(page, "row-30", "p1");
    if (p1 === null) throw new Error("no P1");
    expect(Math.abs(p1 - (p1Offset - 400))).toBeLessThanOrEqual(1);
  });

  test("a queued browser report at the same offset keeps the pre-resize element", async ({
    page,
  }) => {
    await open(page);
    const p1Offset = await tallRowAtP1(page);
    await gapGrowsUnderReader(page, -150, "queued-zero-report");
    expect(await page.evaluate(() => window.__zeroReportTrusted)).toBe(true);
    await expectRowTopAt(page, "row-30", -500);
    const p1 = await blockTop(page, "row-30", "p1");
    if (p1 === null) throw new Error("no P1");
    expect(Math.abs(p1 - (p1Offset - 400))).toBeLessThanOrEqual(1);
  });

  test("a list layout pass between the measure and the reader's scroll keeps the pre-resize element", async ({
    page,
  }) => {
    await open(page);
    const p1Offset = await tallRowAtP1(page);
    await gapGrowsUnderReader(page, -150, "layout-pass-first");
    await expectRowTopAt(page, "row-30", -500);
    const p1 = await blockTop(page, "row-30", "p1");
    if (p1 === null) throw new Error("no P1");
    expect(Math.abs(p1 - (p1Offset - 400))).toBeLessThanOrEqual(1);
  });

  test("a list layout pass before a queued browser report at the same offset keeps the pre-resize element", async ({
    page,
  }) => {
    await open(page);
    const p1Offset = await tallRowAtP1(page);
    await gapGrowsUnderReader(page, -150, "layout-pass-queued-report");
    expect(await page.evaluate(() => window.__zeroReportTrusted)).toBe(true);
    await expectRowTopAt(page, "row-30", -500);
    const p1 = await blockTop(page, "row-30", "p1");
    if (p1 === null) throw new Error("no P1");
    expect(Math.abs(p1 - (p1Offset - 400))).toBeLessThanOrEqual(1);
  });

  test("a fresh handoff ignores a measurement retired before a cached header return", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("legend-list-deferred-size-lock")}?header=100&draw=1000`,
    );
    await expect(page.locator('[data-row="row-0"]')).toBeAttached();
    const sizesFrom = await sizeLogLength(page);
    await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-row="row-0"]');
      if (row === null) throw new Error("no reading row");
      for (const [name, height] of [
        ["p2", 120],
        ["gap", 60],
        ["p1", 300],
      ] as const) {
        const block = document.createElement("div");
        block.dataset.block = name;
        block.style.height = `${String(height)}px`;
        row.append(block);
      }
      row.style.height = "480px";
    });
    await waitForRowSize(page, "row-0", 480, sizesFrom);
    await writeScrollTop(page, 350);
    await expectRowTopAt(page, "row-0", -250);

    const first = await page.evaluate(() =>
      window.__endMeasuredFrameInHeader?.(),
    );
    expect(first?.waiting).toEqual({
      lock: { id: "row-1" },
      framePending: true,
    });
    expect(first?.afterReport).toEqual({ lock: null, framePending: true });
    expect(first?.afterFrame).toEqual({ lock: null, framePending: false });
    expect(first?.cached).toBe(true);

    const next = await page.evaluate(() => window.__handoffAfterInnerShift?.());
    expect(next).toEqual({
      waiting: { lock: { id: "row-1" }, framePending: true },
      afterReport: { lock: null, framePending: false },
      adjustment: 0,
    });
  });

  test("a reader who scrolls further than the view from where the list's own write landed resets the lock and the deferred frame", async ({
    page,
  }) => {
    await open(page);
    const samplesFrom = await sampleCount(page);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // The list writes +500 for row-29's growth and the reader scrolls 480 up
      // from where it landed: the report is 20px from where the view stood
      // before, and 480 from the list's own write. Row-28's growth in the
      // same frame leaves a deferred frame waiting for that report.
      window.__lateResize = { index: 28, height: 200 };
      window.__arm({
        rowIndex: 29,
        readerDelta: 480,
        release: "after-deferred-frame",
      });
      window.__resizeRow(29, 600);
    });
    await settle(page);
    await viewSettled(page);
    // One scroll event carried the list's write and the reader's move; the
    // lock was live and the frame deferred when it was delivered, and neither
    // is left once the list has taken it.
    expect(await lockSamples(page, samplesFrom)).toHaveLength(1);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    // The two sample arrays stay aligned: one after-report for the one event.
    const afterReports = await page.evaluate(
      (from) => (window.__afterReports ?? []).slice(from),
      samplesFrom,
    );
    expect(afterReports).toHaveLength(1);
    expect(afterReports[0]).toEqual({ lock: null, framePending: false });
  });

  test("a reader who reverses further than the render buffer while the pass waits is still compensated from the right row", async ({
    page,
  }) => {
    await openAt(page, "?height=700&draw=250");
    const samplesFrom = await sampleCount(page);
    await page.evaluate(() => {
      if (
        window.__structural === undefined ||
        window.__arm === undefined ||
        window.__resizeRow === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structural();
      // The 700px view is taller than the 250px render buffer above it: the
      // reader's row after a 300px reversal starts outside that buffer.
      window.__arm({ rowIndex: 28, readerDelta: 300, release: "none" });
      window.__resizeRow(28, 250);
    });
    await settle(page);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    await viewSettled(page);
    await expectRowTopAt(page, "row-27", 0);
  });
});

// A row that loads replaces the content under the reader: its own size change
// is not where the reader is. When one straddles the view's top as the lock's
// deferred pass is released, the pass holds the first row that starts inside
// the view and did not just load.
test.describe("a row that loads while the anchor lock waits", () => {
  /** The rows become placeholders at the given heights, and the list has
   *  measured them as such: it counts a row's type when it measures it. */
  async function becomePlaceholders(
    page: Page,
    changes: readonly RowChange[],
  ): Promise<void> {
    const from = await sizeLogLength(page);
    await page.evaluate((rows) => {
      if (window.__makePlaceholders === undefined)
        throw new Error("no fixture");
      window.__makePlaceholders(rows);
    }, changes);
    for (const change of changes) {
      await waitForRowSize(
        page,
        `row-${String(change.index)}`,
        change.height,
        from,
      );
    }
    await viewSettled(page);
  }

  interface LoadUnderLock {
    readonly changes: readonly RowChange[];
    /** Up from where the view stands; negative scrolls down. */
    readonly readerDelta: number;
    /** What takes the lock: a row appended, or one added above the rest. */
    readonly structural: "append" | "prepend";
    readonly release: "none" | "own-write-first";
    /** The row the lock is on. */
    readonly lockId: string;
  }

  /** A structural commit takes the lock, the rows load in one content commit
   *  whose size batch defers the pass, and the reader scrolls before that
   *  frame. Resolves once the pass has run and the view has rested. */
  async function loadUnderLock(page: Page, plan: LoadUnderLock): Promise<void> {
    const samplesFrom = await sampleCount(page);
    await page.evaluate((load) => {
      const commit =
        load.structural === "append"
          ? window.__structural
          : window.__structuralPrepend;
      if (
        commit === undefined ||
        window.__arm === undefined ||
        window.__loadRows === undefined
      ) {
        throw new Error("no fixture");
      }
      commit();
      window.__arm({
        rowIndex: load.changes[0].index,
        readerDelta: load.readerDelta,
        release: load.release,
      });
      window.__loadRows(load.changes);
    }, plan);
    await settle(page);
    await expectDeferredUnderLock(page, plan.lockId);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 0));
    if (plan.release === "own-write-first") {
      // The reader's report is the second: it too arrives under the live lock
      // with the pass still deferred, so it is a release.
      expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 1));
    }
    await viewSettled(page);
  }

  function loadUnderLockWithReaderScroll(
    page: Page,
    changes: readonly RowChange[],
    readerDelta: number,
  ): Promise<void> {
    return loadUnderLock(page, {
      changes,
      readerDelta,
      structural: "append",
      release: "none",
      lockId: ANCHOR,
    });
  }

  test("a row above the edge that loads smaller moves the row below it by the reader's scroll only", async ({
    page,
  }) => {
    await open(page);
    await becomePlaceholders(page, [{ index: 29, height: 200 }]);
    await expectRowTopAt(page, ANCHOR, 0);

    // The reader scrolls 150, further than the row shrinks by, so the view's
    // top still stands inside the row that loaded.
    await loadUnderLockWithReaderScroll(
      page,
      [{ index: 29, height: 100 }],
      150,
    );

    // The loaded row shrank by 100 above it; the first row inside the view
    // moved by the 150px the reader scrolled.
    await expectRowTopAt(page, ANCHOR, 150);
  });

  test("a scroll up from the row below into a row that loads holds the row below", async ({
    page,
  }) => {
    await open(page);
    await becomePlaceholders(page, [{ index: 29, height: 200 }]);
    const parked = await scrollTop(page);
    if (parked === null) throw new Error("no scroller");
    await writeScrollTop(page, parked + 30);
    await expectRowTopAt(page, ANCHOR, -30);

    // The lock still lands on row-30: the 30px move's pass stays in the list's
    // cached range and returns before recomputing which rows are in view.
    await loadUnderLockWithReaderScroll(
      page,
      [{ index: 29, height: 100 }],
      180,
    );

    await expectRowTopAt(page, ANCHOR, 150);
  });

  test("when every row inside the view loaded, the row under the view's top is held", async ({
    page,
  }) => {
    await open(page);
    await becomePlaceholders(page, [
      { index: 29, height: 200 },
      { index: 30, height: 200 },
      { index: 31, height: 200 },
    ]);
    const before = await rowTop(page, "row-29");
    if (before === null) throw new Error("row-29 is not mounted");

    await loadUnderLockWithReaderScroll(
      page,
      [
        { index: 29, height: 100 },
        { index: 30, height: 100 },
        { index: 31, height: 100 },
      ],
      150,
    );

    // No row inside the view is left that did not load: the row under the
    // top stays where the reader's scroll put it.
    await expectRowTopAt(page, "row-29", before + 150);
  });

  test("a row whose place from before the load is exactly a view below the reader's top is not held", async ({
    page,
  }) => {
    await open(page);
    // Four placeholders that add up to 400, so row-30, the first row that
    // will not load, is 400 below row-26's top.
    await becomePlaceholders(
      page,
      [110, 90, 110, 90].map((height, place) => ({
        index: 26 + place,
        height,
      })),
    );
    await writeScrollTop(page, 26 * ROW + 60);
    await expectRowTopAt(page, "row-26", -60);
    await expectRowTopAt(page, "row-30", 340);

    // No write of the list's own lands first, so the positions the release
    // reads are the ones from before the load. The reader's scroll up of 60
    // takes the view's top to row-26's, and row-30 stands exactly one view
    // (400) below it: outside the rows the release may hold.
    await loadUnderLock(page, {
      changes: [26, 27, 28, 29].map((index) => ({ index, height: 70 })),
      readerDelta: 60,
      structural: "append",
      release: "none",
      lockId: "row-27",
    });

    // Holding row-30 would make up the four rows' shrinks above it, 120 in
    // all, and push row-26 down by them; it stays where the reader's scroll
    // put it.
    await expectRowTopAt(page, "row-26", 0);
  });

  test("a row below the captured viewport does not absorb the shrink above it", async ({
    page,
  }) => {
    await open(page);
    const loading = [26, 27, 28, 29, 30];
    await becomePlaceholders(
      page,
      loading.map((index) => ({ index, height: 150 })),
    );
    await writeScrollTop(page, 26 * ROW);
    await expectRowTopAt(page, "row-26", 0);
    // Row-31, the first row that will not load, starts 750 below the view's
    // top: past the row after the one standing a view below it.
    await expectRowTopAt(page, "row-31", 750);

    // The list's own write is reported, and writes the shrinks into the
    // positions, before the reader's scroll down a view arrives.
    await loadUnderLock(page, {
      changes: loading.map((index) => ({ index, height: 100 })),
      readerDelta: -400,
      structural: "prepend",
      release: "own-write-first",
      lockId: "row-26",
    });

    // Row-31 was outside the old view. Its position after the shrinks and
    // the reader's scroll matches the position painted by the list.
    await expectRowTopAt(page, "row-31", 100);
  });

  test("a measured final row overlapping the old view holds its painted position", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== "chromium",
      "Chromium scroll delivery regression",
    );
    await open(page);
    await writeScrollTop(page, "end");
    const from = await sizeLogLength(page);
    await page.evaluate(() => {
      if (window.__loadRows === undefined) throw new Error("no fixture");
      window.__loadRows([{ index: 59, height: 600 }]);
    });
    await waitForRowSize(page, "row-59", 600, from);
    await becomePlaceholders(page, [{ index: 58, height: 110 }]);
    await writeScrollTop(page, 5960);
    await viewSettled(page);
    await expectRowTopAt(page, "row-59", -50);

    const samplesFrom = await sampleCount(page);
    await page.evaluate(() => {
      if (
        window.__structuralPrepend === undefined ||
        window.__arm === undefined ||
        window.__loadRows === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__structuralPrepend();
      window.__arm({
        rowIndex: 58,
        readerDelta: 100,
        release: "own-write-first",
      });
      window.__loadRows([{ index: 58, height: 80 }]);
    });
    await settle(page);
    expectDeferredAtDelivery(await deliveredLock(page, samplesFrom, 1));
    await viewSettled(page);

    // The final row was visible before the 30px shrink and moves only by the
    // reader's 100px scroll.
    await expectRowTopAt(page, "row-59", 50);
  });

  test("a row the reader never had in view is not placed at its place from before the load", async ({
    page,
  }) => {
    await open(page);
    const loading = [26, 27, 28, 29, 30];
    await becomePlaceholders(
      page,
      loading.map((index) => ({ index, height: 300 })),
    );
    await writeScrollTop(page, 26 * ROW);
    await expectRowTopAt(page, "row-26", 0);
    // Row-31 starts 1500 below the view's top, a long way outside the view.
    await expectRowTopAt(page, "row-31", 1500);

    await loadUnderLock(page, {
      changes: loading.map((index) => ({ index, height: 100 })),
      readerDelta: -400,
      structural: "prepend",
      release: "own-write-first",
      lockId: "row-26",
    });

    // The rows above it shrank by 1000 in all and the reader scrolled 400:
    // it ends where the scroll left it, not where it stood before the load.
    await expectRowTopAt(page, "row-31", 100);
  });

  test("a row with no height that did not load is not the row the pass holds", async ({
    page,
  }) => {
    await open(page);
    // Row-26 is the row under the view's top and grows by 50 when it loads.
    // Row-27, the only row inside the view that does not load, has no height.
    // Rows 28-31 fill the rest of the view and load too; row-32 starts below
    // it.
    await becomePlaceholders(page, [
      { index: 26, height: 80 },
      { index: 27, height: 0 },
      ...[28, 29, 30, 31].map((index) => ({ index, height: 90 })),
    ]);
    await writeScrollTop(page, 26 * ROW + 60);
    await expectRowTopAt(page, "row-26", -60);
    await expectRowTopAt(page, "row-27", 20);

    await loadUnderLock(page, {
      changes: [
        { index: 26, height: 130 },
        ...[28, 29, 30, 31].map((index) => ({ index, height: 140 })),
      ],
      readerDelta: 60,
      structural: "append",
      release: "none",
      lockId: "row-27",
    });

    // Holding the row with no height writes row-26's growth into the view: it
    // would end 50 above where the reader's scroll left it.
    await expectRowTopAt(page, "row-26", 0);
  });

  test("a row with no height directly above the row under the view's top does not stand in for it", async ({
    page,
  }) => {
    await open(page);
    // Row-25 has no height and does not load, so it starts where row-26 does.
    // Row-26 shrinks by 50 when it loads; row-27, below it, does not load.
    await becomePlaceholders(page, [
      { index: 25, height: 0 },
      { index: 26, height: 130 },
    ]);
    await writeScrollTop(page, 25 * ROW + 60);
    await expectRowTopAt(page, "row-26", -60);
    await expectRowTopAt(page, "row-27", 70);

    await loadUnderLock(page, {
      changes: [{ index: 26, height: 80 }],
      readerDelta: 60,
      structural: "append",
      release: "none",
      lockId: "row-27",
    });

    // Row-27 is the first row with height that did not load: it moved by the
    // reader's scroll only. Holding row-26's top instead would let the
    // shrink pull it up 50.
    await expectRowTopAt(page, "row-27", 130);
  });

  /** Rows 26-31 are placeholders of 200 and the view's top is at row-26; they
   *  load to 100 each under a prepend whose own write lands first, and the
   *  reader scrolls down by `down`. */
  async function loadSixAndScrollDown(page: Page, down: number): Promise<void> {
    await open(page);
    const six = [26, 27, 28, 29, 30, 31];
    await becomePlaceholders(
      page,
      six.map((index) => ({ index, height: 200 })),
    );
    await writeScrollTop(page, 26 * ROW);
    await expectRowTopAt(page, "row-26", 0);

    await loadUnderLock(page, {
      changes: six.map((index) => ({ index, height: 100 })),
      readerDelta: -down,
      structural: "prepend",
      release: "own-write-first",
      lockId: "row-26",
    });
  }

  test("six rows that load smaller than a view's worth leave the view moved by the reader's scroll down a view only", async ({
    page,
  }) => {
    await loadSixAndScrollDown(page, 400);

    // Row-30 stood 400 below row-26's top after the prepend; the reader's 400
    // is the whole move.
    await expectRowTopAt(page, "row-30", 0);
  });

  test("six rows that load smaller than a view's worth hold the row under the top where it was when the reader scrolls half a view", async ({
    page,
  }) => {
    await loadSixAndScrollDown(page, 200);

    await expectRowTopAt(page, "row-26", 0);
  });

  test("a row measured at a place the capture does not reach is held live, not at its place from before the load", async ({
    page,
  }) => {
    await open(page);
    // Row-27 is a row of 50 that stays; rows 26 and 28 are placeholders of 200
    // and 300 that load to 50 each; row-29 stays at 100.
    const fromRow = await sizeLogLength(page);
    await page.evaluate(() => {
      if (window.__loadRows === undefined) throw new Error("no fixture");
      window.__loadRows([{ index: 27, height: 50 }]);
    });
    await waitForRowSize(page, "row-27", 50, fromRow);
    await becomePlaceholders(page, [
      { index: 26, height: 200 },
      { index: 28, height: 300 },
    ]);
    // The view's top is 200 above row-26's when the pass is deferred.
    await writeScrollTop(page, 26 * ROW - 200);
    await expectRowTopAt(page, "row-26", 200);
    await expectRowTopAt(page, "row-29", 750);

    // Both load to 50 and the list's own write lays the new sizes down. The
    // reader's report then puts the view's top 160 below row-26's top, inside
    // row-29, the first row after the two that loaded.
    await loadUnderLock(page, {
      changes: [
        { index: 26, height: 50 },
        { index: 28, height: 50 },
      ],
      readerDelta: -360,
      structural: "prepend",
      release: "own-write-first",
      lockId: "row-24",
    });

    // Row-29 moved by the reader's scroll only: row-26's top is 160 above the
    // view's, and 50 + 50 + 50 = 150 puts row-29's top 10 above it.
    await expectRowTopAt(page, "row-29", -10);
  });

  test("a row that shares its top with a row of no height at the end of the capture is not held at its place from before the load", async ({
    page,
  }) => {
    await open(page);
    // Row-29 has no height and stays. Rows 26-28, 30 and 31 are placeholders
    // of 200 that load to 100: row-30 starts where row-29 does.
    const loading = [26, 27, 28, 30, 31];
    await becomePlaceholders(page, [
      ...loading.map((index) => ({ index, height: 200 })),
      { index: 29, height: 0 },
    ]);
    // The view's top is 50 into row-26, off the row boundary.
    await writeScrollTop(page, 26 * ROW + 50);
    await expectRowTopAt(page, "row-26", -50);
    await expectRowTopAt(page, "row-29", 550);
    await expectRowTopAt(page, "row-30", 550);

    await loadUnderLock(page, {
      changes: loading.map((index) => ({ index, height: 100 })),
      readerDelta: -300,
      structural: "prepend",
      release: "own-write-first",
      lockId: "row-27",
    });

    // The view's top is 50 into row-30, which moved by the reader's scroll
    // only.
    await expectRowTopAt(page, "row-30", -50);
  });

  /** A structural commit loads a placeholder and inserts rows after it, and
   *  the reader scrolls down `down` before the pass that commit deferred.
   *  Resolves once the pass has run and the view has rested. */
  async function hydrateUnderLock(
    page: Page,
    hydration: Hydration,
    down: number,
    lockId: string,
  ): Promise<void> {
    const samplesFrom = await sampleCount(page);
    await page.evaluate(
      ([plan, delta]) => {
        if (window.__arm === undefined || window.__hydrate === undefined) {
          throw new Error("no fixture");
        }
        window.__arm({
          rowIndex: plan.index,
          readerDelta: -delta,
          release: "none",
        });
        window.__hydrate(plan);
      },
      [hydration, down] as const,
    );
    await settle(page);
    await expectDeferredUnderLock(page, lockId);
    const delivered = await deliveredLock(page, samplesFrom, 0);
    expect(delivered.id).toBe(lockId);
    expectDeferredAtDelivery(delivered);
    await viewSettled(page);
  }

  test("a row that loads with rows inserted after it holds the measured row below them, not the first inserted row", async ({
    page,
  }) => {
    await open(page);
    await becomePlaceholders(page, [{ index: 30, height: 60 }]);
    await expectRowTopAt(page, "row-30", 0);
    await expectRowTopAt(page, "row-31", 60);

    // Row-30 loads to 120 and two rows of 40 follow it, laid out at 100 each
    // until they are measured. The reader scrolls down 50.
    await hydrateUnderLock(
      page,
      { index: 30, height: 120, parts: [40, 40] },
      50,
      "row-30",
    );

    // Row-31, measured before and not loaded, stays where the layout put it
    // less the reader's scroll. Holding the first inserted row would carry
    // the 120 its two parts were laid out too tall by.
    await expectRowTopAt(page, "row-31", 210);
  });

  test("a row that loads with rows inserted after it all through the view is held where it stands", async ({
    page,
  }) => {
    await open(page);
    await becomePlaceholders(page, [{ index: 30, height: 60 }]);
    await expectRowTopAt(page, "row-30", 0);

    // Every row that starts in the view after row-30 is one inserted with it.
    await hydrateUnderLock(
      page,
      { index: 30, height: 120, parts: [40, 40, 40, 40, 40, 40] },
      50,
      "row-30",
    );

    // Row-30, with no row after it to hold, is held at the top it had less
    // the reader's scroll.
    await expectRowTopAt(page, "row-30", -50);
  });
});

test("width reflow holds the reading row above a neighboring hydration lock", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 700 });
  await openAt(page, "?shrinkHydration");
  const initial = await sizeLogLength(page);
  await page.addStyleTag({
    content: `
      [data-row="row-30"] { height: 380px !important; }
      @media (min-width: 800px) {
        [data-row="row-30"] { height: 240px !important; }
      }
    `,
  });
  await waitForRowSize(page, "row-30", 380, initial);
  await viewSettled(page);
  await page.evaluate(() => window.__structural?.());
  await viewSettled(page);
  const top = await rowTop(page, "row-30");
  const offset = await scrollTop(page);
  if (top === null || offset === null) throw new Error("missing reading row");
  await writeScrollTop(page, offset + top + 80);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);

  const beforeWiden = await sizeLogLength(page);
  await page.evaluate(() => window.__armLockedWiden?.(false, false));
  await page.setViewportSize({ width: 900, height: 700 });
  await waitForRowSize(page, "row-30", 240, beforeWiden);
  await viewSettled(page);
  expect(await page.evaluate(() => window.__lockedWidenObserved)).toEqual({
    id: "row-31",
    live: true,
  });
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 160);

  const beforeNarrow = await sizeLogLength(page);
  await page.setViewportSize({ width: 600, height: 700 });
  await waitForRowSize(page, "row-30", 380, beforeNarrow);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);
});

test("forced width-only observer report before locked shrink", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 700 });
  await openAt(page, "?shrinkHydration");
  const initial = await sizeLogLength(page);
  await page.addStyleTag({
    content: `
      [data-row="row-30"] { height: 380px !important; }
      @media (min-width: 800px) {
        html[data-allow-shrink] [data-row="row-30"] { height: 240px !important; }
      }
    `,
  });
  await waitForRowSize(page, "row-30", 380, initial);
  await viewSettled(page);
  await page.evaluate(() => window.__structural?.());
  await viewSettled(page);
  const top = await rowTop(page, "row-30");
  const offset = await scrollTop(page);
  if (top === null || offset === null) throw new Error("missing reading row");
  await writeScrollTop(page, offset + top + 80);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);

  const beforeWiden = await sizeLogLength(page);
  await page.evaluate(() => window.__armLockedWiden?.(false, false));
  await page.evaluate(() => window.__watchRowReports?.("row-30"));
  await page.setViewportSize({ width: 900, height: 700 });
  // The list has taken the row's unchanged height at the new width before
  // the shrink is allowed.
  await page.waitForFunction(() =>
    (window.__rowReports ?? []).some(
      (report) => report.size === 380 && report.containerWidth > 800,
    ),
  );
  await viewSettled(page);
  await expectRowTopAt(page, "row-31", 300);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-allow-shrink", ""),
  );
  await waitForRowSize(page, "row-30", 240, beforeWiden);
  await viewSettled(page);
  expect(await page.evaluate(() => window.__lockedWidenObserved)).toEqual({
    id: "row-31",
    live: true,
  });
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 160);

  const beforeNarrow = await sizeLogLength(page);
  await page.setViewportSize({ width: 600, height: 700 });
  await waitForRowSize(page, "row-30", 380, beforeNarrow);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);
});

test("verified same-size report restores the width pairing before locked shrink", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 700 });
  await openAt(page, "?shrinkHydration");
  const initial = await sizeLogLength(page);
  await page.addStyleTag({
    content: `
      [data-row="row-30"] { height: 380px !important; }
      @media (min-width: 800px) {
        [data-row="row-30"] { height: 240px !important; }
      }
    `,
  });
  await waitForRowSize(page, "row-30", 380, initial);
  await viewSettled(page);
  await page.evaluate(() => window.__structural?.());
  await viewSettled(page);
  const top = await rowTop(page, "row-30");
  const offset = await scrollTop(page);
  if (top === null || offset === null) throw new Error("missing reading row");
  await writeScrollTop(page, offset + top + 80);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);

  // An unverified report of the same 380px suspends the 380@600 pair.
  await page.evaluate(() => window.__watchRowReports?.("row-30"));
  await page.evaluate(() => window.__measureRowNow?.(30, 380));
  expect(await page.evaluate(() => window.__edgePair?.())).toMatchObject({
    key: "row-30",
    extent: 380,
    unverified: true,
  });
  // The row's observer then reports the same 380px at the same list width.
  const width = await page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-row="row-30"]')?.parentElement
        ?.offsetWidth ?? null,
  );
  if (width === null) throw new Error("missing reading row container");
  // Each wait takes only reports from after its own nudge.
  const restoreWidthPair = async (): Promise<void> => {
    for (const next of [width - 1, null]) {
      const from = await page.evaluate(() => window.__rowReports?.length ?? 0);
      await page.evaluate(
        (target) => window.__setContainerWidth?.(30, target),
        next,
      );
      await page.waitForFunction(
        ([start, containerWidth]) =>
          (window.__rowReports ?? [])
            .slice(start)
            .some(
              (report) =>
                report.size === 380 &&
                report.containerWidth === containerWidth &&
                report.listWidth < 800,
            ),
        [from, next ?? width] as const,
      );
    }
  };
  await restoreWidthPair();
  await page.evaluate(() => window.__measureRowNow?.(30, 380));
  expect(await page.evaluate(() => window.__edgePair?.())).toMatchObject({
    key: "row-30",
    extent: 380,
    unverified: true,
  });
  await restoreWidthPair();
  expect(await page.evaluate(() => window.__edgePair?.())).toMatchObject({
    unverified: false,
  });
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);

  const beforeWiden = await sizeLogLength(page);
  await page.evaluate(() => window.__armLockedWiden?.(false, false));
  await page.setViewportSize({ width: 900, height: 700 });
  await waitForRowSize(page, "row-30", 240, beforeWiden);
  await viewSettled(page);
  expect(await page.evaluate(() => window.__lockedWidenObserved)).toEqual({
    id: "row-31",
    live: true,
  });
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 160);

  const beforeNarrow = await sizeLogLength(page);
  await page.setViewportSize({ width: 600, height: 700 });
  await waitForRowSize(page, "row-30", 380, beforeNarrow);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);
});

test("width reflow holds the reading row after a layout-only pass", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 700 });
  await openAt(page, "?shrinkHydration");
  const initial = await sizeLogLength(page);
  await page.addStyleTag({
    content: `
      [data-row="row-30"] { height: 380px !important; }
      @media (min-width: 800px) {
        [data-row="row-30"] { height: 240px !important; }
      }
    `,
  });
  await waitForRowSize(page, "row-30", 380, initial);
  await viewSettled(page);
  await page.evaluate(() => window.__structural?.());
  await viewSettled(page);
  const top = await rowTop(page, "row-30");
  const offset = await scrollTop(page);
  if (top === null || offset === null) throw new Error("missing reading row");
  await writeScrollTop(page, offset + top + 80);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);

  const beforeWiden = await sizeLogLength(page);
  await page.evaluate(() => window.__armLockedWiden?.(true, false));
  await page.setViewportSize({ width: 900, height: 700 });
  await waitForRowSize(page, "row-30", 240, beforeWiden);
  await viewSettled(page);
  expect(await page.evaluate(() => window.__lockedWidenObserved)).toEqual({
    id: "row-31",
    live: true,
  });
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 160);

  await page.evaluate(() => window.__releaseLockedWiden?.());
  const beforeNarrow = await sizeLogLength(page);
  await page.setViewportSize({ width: 600, height: 700 });
  await waitForRowSize(page, "row-30", 380, beforeNarrow);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);
});

test("an abandoned width transition cannot move a later unlocked reflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 700 });
  await openAt(page, "?shrinkHydration");
  const initial = await sizeLogLength(page);
  await page.addStyleTag({
    content: `
      [data-row="row-30"] { height: 380px !important; }
      @media (min-width: 800px) {
        [data-row="row-30"] { height: 240px !important; }
      }
    `,
  });
  await waitForRowSize(page, "row-30", 380, initial);
  await viewSettled(page);
  await page.evaluate(() => window.__structural?.());
  await viewSettled(page);
  const top = await rowTop(page, "row-30");
  const offset = await scrollTop(page);
  if (top === null || offset === null) throw new Error("missing reading row");
  await writeScrollTop(page, offset + top + 80);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);

  const beforeWiden = await sizeLogLength(page);
  await page.evaluate(() => window.__armLockedWiden?.(true, true));
  await page.setViewportSize({ width: 900, height: 700 });
  await waitForRowSize(page, "row-30", 240, beforeWiden);
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 160);

  const beforeNarrow = await sizeLogLength(page);
  await page.setViewportSize({ width: 600, height: 700 });
  await waitForRowSize(page, "row-30", 380, beforeNarrow);
  expect(await page.evaluate(() => window.__abandonedWidthWasUnlocked)).toBe(
    true,
  );
  await viewSettled(page);
  await expectRowTopAt(page, "row-30", -80);
  await expectRowTopAt(page, "row-31", 300);
});

test("a deferred measurement above an already followed end adds no second step", async ({
  page,
}) => {
  await openAt(page, "?height=600&draw=500");
  const list = page.locator(SCROLLER);
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(page.locator('[data-row="row-59"]')).toBeInViewport();
  await nextFrames(page, 3);
  const result = await list.evaluate(async (node) => {
    const measure = window.__measureRowNow;
    const prepend = window.__structuralPrepend;
    const last = node.querySelector('[data-row="row-59"]');
    if (!measure || !prepend || !last) throw new Error("no fixture");
    prepend();
    await new Promise(requestAnimationFrame);
    const before = node.scrollTop;
    const top = last.getBoundingClientRect().top;
    // The chat follows the growing content before the locked pass runs.
    let followed = 0;
    const watcher = new MutationObserver(() => {
      if (node.scrollHeight - node.clientHeight <= before) return;
      node.scrollTop = node.scrollHeight;
      followed = node.scrollTop - before;
      watcher.disconnect();
    });
    watcher.observe(node, {
      attributes: true,
      attributeFilter: ["style"],
      subtree: true,
    });
    measure(52, 112);
    const pending = window.__listView?.()?.framePending;
    await new Promise(requestAnimationFrame);
    const step = last.getBoundingClientRect().top - top;
    await new Promise(requestAnimationFrame);
    return {
      pending,
      followed,
      step,
      settled: last.getBoundingClientRect().top - top,
    };
  });
  expect(result).toEqual({ pending: true, followed: 12, step: 0, settled: 0 });
});
