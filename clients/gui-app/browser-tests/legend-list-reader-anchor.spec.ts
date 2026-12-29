import { expect, test, type Page } from "@playwright/test";

import {
  chromeLaunchOptions,
  fixture,
  nextFrames,
} from "./support/fixtures.ts";

// The patched list holds a reader anchor: every layout pass that can place a
// candidate puts that candidate's reading element back at its screen offset,
// and says so in a `legend-list-reader-anchor-held` report. The fixture is
// `src/__tests__/browser/legend-list-reader-anchor.tsx`; it places no anchor
// of its own, so each test captures one from where the reader stands.

interface HeldDetail {
  readonly generation: number;
  readonly candidate: number;
  readonly key: string | null;
  readonly remainder: number;
  readonly pending: boolean;
  readonly refused: boolean | undefined;
}

type LogEntry =
  | {
      readonly kind: "held";
      readonly frame: number;
      readonly scrollTop: number;
      readonly detail: HeldDetail;
    }
  | {
      readonly kind: "moved";
      readonly frame: number;
      readonly scrollTop: number;
      readonly from: number;
      readonly to: number;
    }
  | {
      readonly kind: "scroll" | "wheel";
      readonly frame: number;
      readonly scrollTop: number;
    };

interface BlockResize {
  readonly contentId: string;
  readonly block: "media" | "tail";
  readonly height: number;
}

interface AnchorSpec {
  readonly generation: number;
  readonly contentIds: readonly string[];
  readonly withNode: boolean;
}

interface UnderLockPlan {
  readonly anchor: AnchorSpec | null;
  readonly resize: BlockResize;
  readonly step: "recheck" | "retire-and-scroll";
}

interface ViewableEntry {
  readonly start: number;
  readonly end: number;
  readonly startBuffered: number;
  readonly endBuffered: number;
}

interface ScrollToOffsetResult {
  readonly lockBeforePosition: number | null;
  readonly commandIssued: boolean;
  readonly shrinks: ReadonlyArray<{
    readonly previous: number;
    readonly size: number;
    readonly inCommand: boolean;
  }>;
}

interface Metrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

declare global {
  interface Window {
    __jumpedFrom?: number;
    __capture?: (spec: AnchorSpec) => unknown;
    __retire?: () => boolean;
    __setPaneHeight?: (height: number) => void;
    __setHeaderHeight?: (height: number) => void;
    __scrollToEnd?: () => void;
    __retireOnRead?: () => void;
    __scrollToEndOnRead?: () => void;
    __retireOnViewable?: () => void;
    __scrollToOffset?: (offset: number) => void;
    __scrollToOffsetAsync?: (
      offset: number,
      observedContentId: string,
      minDrop: number,
    ) => Promise<ScrollToOffsetResult>;
    __recheck?: () => boolean;
    __setOverflow?: (extent: number) => void;
    __reindexWithoutHeader?: () => void;
    __refill?: () => void;
    __refillWithCommand?: (index: number) => void;
    __measureRow?: (contentId: string) => void;
    __refuseHold?: () => void;
    __makePlaceholder?: (contentId: string, height: number) => void;
    __loadRow?: (contentId: string) => void;
    __rowTop?: (contentId: string) => number | null;
    __retireGeneration?: (generation: number) => boolean;
    __setAnchorKeys?: (generation: number, keys: readonly string[]) => void;
    __resizeBlock?: (resize: BlockResize) => void;
    __reindex?: () => void;
    __setPaneWidth?: (width: number) => void;
    __reading?: (contentId: string) => number | null;
    __metrics?: () => Metrics;
    __armUnderLock?: (plan: UnderLockPlan) => void;
    __readerAnchorArmed?: { frame: number; framePending: boolean } | null;
    __log?: LogEntry[];
    __viewableLog?: ViewableEntry[];
    __bufferedRange?: () => {
      readonly startBuffered: number;
      readonly endBuffered: number;
    };
    __prependRows?: () => void;
    __prependRowsAndLoad?: (contentId: string, last: string | null) => void;
    __wheelPlan?: { retire: boolean; resize: BlockResize | null } | null;
  }
}

// Chrome's smooth wheel scrolling would spread a wheel over several frames;
// the wheel tests need its whole travel in the one frame they measure.
test.use({
  launchOptions: chromeLaunchOptions(["--disable-smooth-scrolling"]),
});

const POSITION_TOLERANCE = 1;

async function open(page: Page): Promise<void> {
  await page.goto(fixture("legend-list-reader-anchor"));
  await expect(page.locator('[data-reading="c0"]')).toBeAttached();
  await nextFrames(page, 10);
}

/** Scrolls the list until the content's reading element stands `offset` px
 *  below the scroller's top and has held there for a few frames. */
async function place(
  page: Page,
  contentId: string,
  offset: number,
): Promise<void> {
  await page.evaluate(
    async ([id, target]) => {
      const reading = window.__reading;
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (reading === undefined || scroller === null)
        throw new Error("no fixture");
      const frames = (count: number): Promise<void> =>
        new Promise((resolve) => {
          let left = count;
          const tick = (): void => {
            left -= 1;
            if (left <= 0) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      const wanted = Number(id.slice(1));
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const at = reading(id);
        if (at === null) {
          const mounted = [
            ...document.querySelectorAll<HTMLElement>("[data-reading]"),
          ].map((element) => Number(element.dataset.reading?.slice(1)));
          scroller.scrollTop += wanted > Math.max(...mounted) ? 1500 : -1500;
        } else if (Math.abs(at - target) <= 0.5) {
          await frames(6);
          const settled = reading(id);
          if (settled !== null && Math.abs(settled - target) <= 0.5) return;
          continue;
        } else {
          scroller.scrollTop += at - target;
        }
        await frames(4);
      }
      throw new Error(`could not place ${id}`);
    },
    [contentId, offset] as const,
  );
}

function capture(page: Page, spec: AnchorSpec): Promise<void> {
  return page.evaluate((anchor) => {
    if (window.__capture === undefined) throw new Error("no fixture");
    window.__capture(anchor);
  }, spec);
}

function resize(page: Page, resizes: readonly BlockResize[]): Promise<void> {
  return page.evaluate((blocks) => {
    if (window.__resizeBlock === undefined) throw new Error("no fixture");
    for (const block of blocks) window.__resizeBlock(block);
  }, resizes);
}

function reading(page: Page, contentId: string): Promise<number | null> {
  return page.evaluate((id) => {
    if (window.__reading === undefined) throw new Error("no fixture");
    return window.__reading(id);
  }, contentId);
}

/** The top of a content's row, down from the scroller's. */
function rowTop(page: Page, contentId: string): Promise<number> {
  return page.evaluate((id) => {
    const top = window.__rowTop?.(id);
    if (top === undefined || top === null) throw new Error(`no row ${id}`);
    return top;
  }, contentId);
}

function metrics(page: Page): Promise<Metrics> {
  return page.evaluate(() => {
    if (window.__metrics === undefined) throw new Error("no fixture");
    return window.__metrics();
  });
}

function logLength(page: Page): Promise<number> {
  return page.evaluate(() => window.__log?.length ?? 0);
}

function logSince(page: Page, start: number): Promise<LogEntry[]> {
  return page.evaluate((from) => (window.__log ?? []).slice(from), start);
}

async function heldSince(page: Page, start: number): Promise<HeldDetail[]> {
  const entries = await logSince(page, start);
  return entries.flatMap((entry) =>
    entry.kind === "held" ? [entry.detail] : [],
  );
}

/** Runs once a report since `start` satisfies `matches`; the wait for the
 *  positive event before any negative reading. */
async function waitForHeld(
  page: Page,
  start: number,
  matches: (detail: HeldDetail) => boolean,
): Promise<void> {
  await expect
    .poll(async () => (await heldSince(page, start)).some(matches))
    .toBe(true);
}

async function expectReadingAt(
  page: Page,
  contentId: string,
  offset: number,
): Promise<void> {
  const at = await reading(page, contentId);
  if (at === null) throw new Error(`${contentId} is not mounted`);
  expect(Math.abs(at - offset)).toBeLessThanOrEqual(POSITION_TOLERANCE);
}

/** The list's last report since `start` settled the hold: nothing owed, nothing
 *  short. */
async function expectSettled(page: Page, start: number): Promise<void> {
  const reports = await heldSince(page, start);
  const last = reports.at(-1);
  expect(last).toMatchObject({ remainder: 0, pending: false });
}

async function writesSince(
  page: Page,
  start: number,
): Promise<Extract<LogEntry, { kind: "moved" }>[]> {
  const entries = await logSince(page, start);
  return entries.flatMap((entry) => (entry.kind === "moved" ? [entry] : []));
}

/** The wait for a write the list made since `start`: the positive event that
 *  comes before any negative reading. */
async function waitForWrite(page: Page, start: number): Promise<void> {
  await expect
    .poll(async () => (await writesSince(page, start)).length)
    .toBeGreaterThan(0);
}

function blocks(
  ids: readonly number[],
  block: "media" | "tail",
  height: (index: number) => number,
): BlockResize[] {
  return ids.map((index) => ({
    contentId: `c${String(index)}`,
    block,
    height: height(index),
  }));
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from }, (_, offset) => from + offset);
}

test.describe("a reader anchor held by the list", () => {
  test("growth above the reading element in its row holds it where it stood", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 380 }]);
    await waitForHeld(page, start, () => true);
    await nextFrames(page, 4);
    await expectReadingAt(page, "c45", 300);
    expect(await heldSince(page, start)).toEqual([
      {
        generation: 1,
        candidate: 0,
        key: "g0-45",
        remainder: 0,
        pending: false,
        refused: false,
      },
    ]);
  });

  test("a candidate without its node holds the captured row offset only", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, {
      generation: 1,
      contentIds: ["c45"],
      withNode: false,
    });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 380 }]);
    await waitForHeld(
      page,
      start,
      (report) => report.candidate === 0 && report.key === "g0-45",
    );
    await nextFrames(page, 4);
    // The row's own top is held, so the reader drifts by the growth above it.
    await expectReadingAt(page, "c45", 600);
  });

  test("a collapse past a viewport then regrowth returns the reader to its screen offset", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c58", 150);
    await capture(page, { generation: 1, contentIds: ["c58"], withNode: true });
    await nextFrames(page, 4);
    const before = await metrics(page);
    const collapseStart = await logLength(page);
    const media = range(30, 60);
    const originalMedia = (index: number): number => (index % 3 === 0 ? 80 : 0);
    await resize(page, [
      ...blocks(media, "media", () => 0),
      ...blocks(media, "tail", () => 0),
    ]);
    await waitForHeld(page, collapseStart, (held) => held.remainder > 0);
    await nextFrames(page, 4);
    const collapsed = await metrics(page);
    // The premise: the view travelled further than a viewport.
    expect(before.scrollTop - collapsed.scrollTop).toBeGreaterThan(
      before.clientHeight,
    );
    const shortReports = await heldSince(page, collapseStart);
    expect(shortReports.at(-1)?.remainder).toBeGreaterThan(0);

    const regrowStart = await logLength(page);
    await resize(page, [
      ...blocks(media, "media", originalMedia),
      ...blocks(media, "tail", () => 200),
    ]);
    await waitForHeld(
      page,
      regrowStart,
      (held) => held.remainder === 0 && !held.pending,
    );
    await nextFrames(page, 4);
    await expectSettled(page, regrowStart);
    await expectReadingAt(page, "c58", 150);
  });

  test("a clamp with no row moving then regrowth returns the reader to its screen offset", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c58", 150);
    await capture(page, { generation: 1, contentIds: ["c58"], withNode: true });
    await nextFrames(page, 4);
    const collapseStart = await logLength(page);
    const tails = [58, 59];
    await resize(
      page,
      blocks(tails, "tail", () => 0),
    );
    await waitForHeld(page, collapseStart, (held) => held.remainder > 0);
    await nextFrames(page, 4);
    expect(
      (await heldSince(page, collapseStart)).at(-1)?.remainder,
    ).toBeGreaterThan(0);

    const regrowStart = await logLength(page);
    await resize(
      page,
      blocks(tails, "tail", () => 200),
    );
    await waitForHeld(
      page,
      regrowStart,
      (held) => held.remainder === 0 && !held.pending,
    );
    await nextFrames(page, 4);
    await expectSettled(page, regrowStart);
    await expectReadingAt(page, "c58", 150);
  });

  for (const retire of [true, false]) {
    test(
      retire
        ? "a wheel whose frame carries a size pass keeps its travel when the handler retires the anchor"
        : "a wheel whose frame carries a size pass is written back when the anchor is not retired",
      async ({ page }) => {
        await open(page);
        await place(page, "c40", 300);
        await capture(page, {
          generation: 1,
          contentIds: ["c40"],
          withNode: true,
        });
        await nextFrames(page, 4);
        // The highest mounted row lying wholly above the view grows.
        const resized = await page.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>(
            '[data-testid="list"]',
          );
          if (scroller === null) throw new Error("no scroller");
          const top = scroller.getBoundingClientRect().top;
          let best: number | null = null;
          for (const element of document.querySelectorAll<HTMLElement>(
            "[data-reading]",
          )) {
            const row = element.closest("[data-row]");
            if (row === null) continue;
            if (row.getBoundingClientRect().bottom < top - 1) {
              const index = Number(element.dataset.reading?.slice(1));
              if (best === null || index > best) best = index;
            }
          }
          return best;
        });
        if (resized === null) throw new Error("no row above the view");
        await page.evaluate(
          ([shouldRetire, contentId]) => {
            window.__wheelPlan = {
              retire: shouldRetire,
              resize: { contentId, block: "tail", height: 500 },
            };
          },
          [retire, `c${String(resized)}`] as const,
        );
        const box = await page.locator('[data-testid="list"]').boundingBox();
        if (box === null) throw new Error("no layout box");
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        const start = await logLength(page);
        await page.mouse.wheel(0, -120);
        // The list's own write for the size pass is the last event of the
        // frame the wheel scrolled in.
        await expect
          .poll(async () => {
            const entries = await logSince(page, start);
            const wheel = entries.findIndex((entry) => entry.kind === "wheel");
            return (
              wheel !== -1 &&
              entries.slice(wheel).some((entry) => entry.kind === "moved")
            );
          })
          .toBe(true);
        await nextFrames(page, 4);
        const entries = await logSince(page, start);
        const wheel = entries.find((entry) => entry.kind === "wheel");
        const scroll = entries.find((entry) => entry.kind === "scroll");
        if (wheel === undefined || scroll === undefined) {
          throw new Error("no wheel or scroll event");
        }
        // The premise: the wheel travelled its whole 120px in one step.
        expect(wheel.scrollTop - scroll.scrollTop).toBe(120);
        const reports = await heldSince(page, start);
        if (retire) {
          expect(reports).toEqual([]);
          await expectReadingAt(page, "c40", 420);
        } else {
          expect(reports).toHaveLength(1);
          expect(reports[0]).toMatchObject({ candidate: 0, remainder: 0 });
          await expectReadingAt(page, "c40", 300);
        }
      },
    );
  }

  test("a width change between two re-indexes holds the reader and names the remapped keys", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, {
      generation: 1,
      contentIds: ["c40", "c41", "c39"],
      withNode: true,
    });
    await nextFrames(page, 4);
    const steps: ReadonlyArray<{
      readonly key: string;
      readonly act: () => Promise<void>;
    }> = [
      {
        key: "g1-40",
        act: () =>
          page.evaluate(() => {
            if (window.__reindex === undefined) throw new Error("no fixture");
            window.__reindex();
          }),
      },
      {
        key: "g1-40",
        act: () =>
          page.evaluate(() => {
            if (window.__setPaneWidth === undefined) {
              throw new Error("no fixture");
            }
            window.__setPaneWidth(900);
          }),
      },
      {
        key: "g2-40",
        act: () =>
          page.evaluate(() => {
            if (window.__reindex === undefined) throw new Error("no fixture");
            window.__reindex();
          }),
      },
    ];
    for (const { key, act } of steps) {
      const start = await logLength(page);
      await act();
      await waitForHeld(page, start, () => true);
      await nextFrames(page, 4);
      const reports = await heldSince(page, start);
      for (const report of reports) {
        expect(report).toMatchObject({ candidate: 0, key });
      }
      await expectSettled(page, start);
      await expectReadingAt(page, "c40", 300);
    }
  });

  test("a width change alone holds the reader both ways", async ({ page }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, {
      generation: 1,
      contentIds: ["c40", "c41", "c39"],
      withNode: true,
    });
    await nextFrames(page, 4);
    for (const width of [900, 600]) {
      const start = await logLength(page);
      await page.evaluate((next) => {
        if (window.__setPaneWidth === undefined) throw new Error("no fixture");
        window.__setPaneWidth(next);
      }, width);
      await waitForHeld(page, start, () => true);
      await nextFrames(page, 4);
      const reports = await heldSince(page, start);
      for (const report of reports) {
        expect(report).toMatchObject({ candidate: 0, key: "g0-40" });
      }
      await expectSettled(page, start);
      await expectReadingAt(page, "c40", 300);
    }
  });

  test("a retired generation is not held and a new generation is held again", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    await page.evaluate(() => {
      if (window.__retire === undefined) throw new Error("no fixture");
      window.__retire();
    });

    const retiredStart = await logLength(page);
    const heightBefore = (await metrics(page)).scrollHeight;
    await resize(page, [{ contentId: "c45", block: "media", height: 380 }]);
    // The list measured the growth; a retired generation was not held for it.
    await expect
      .poll(async () => (await metrics(page)).scrollHeight)
      .toBeGreaterThan(heightBefore);
    await nextFrames(page, 4);
    expect(await heldSince(page, retiredStart)).toEqual([]);
    await expectReadingAt(page, "c45", 600);

    await capture(page, { generation: 2, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const newStart = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 480 }]);
    await waitForHeld(page, newStart, () => true);
    await nextFrames(page, 4);
    for (const report of await heldSince(page, newStart)) {
      expect(report.generation).toBe(2);
    }
    await expectReadingAt(page, "c45", 600);
  });

  test("an anchor none of whose keys is in the data holds nothing and reports no candidate", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await page.evaluate(() => {
      if (window.__setAnchorKeys === undefined) throw new Error("no fixture");
      window.__setAnchorKeys(1, ["absent"]);
    });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 380 }]);
    await waitForHeld(page, start, () => true);
    await nextFrames(page, 4);
    for (const report of await heldSince(page, start)) {
      expect(report).toEqual({
        generation: 1,
        candidate: -1,
        key: null,
        remainder: 0,
        pending: false,
        refused: false,
      });
    }
    // What the list does with no anchor at all: the reader drifts by the growth.
    await expectReadingAt(page, "c45", 600);
  });
});

test.describe("the hold and the list's other writes", () => {
  test("with no anchor a growth above the view at the end lands where the list's own anchoring puts it", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (scroller === null) throw new Error("no scroller");
      // The end moves as the rows near it are measured; two settled passes.
      for (let pass = 0; pass < 2; pass += 1) {
        scroller.scrollTop = scroller.scrollHeight;
        await new Promise<void>((resolve) => {
          let left = 12;
          const tick = (): void => {
            left -= 1;
            if (left <= 0) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
    });
    const before = await reading(page, "c59");
    if (before === null) throw new Error("c59 is not mounted");
    const start = await logLength(page);
    // c55 lies above the view at the end.
    await resize(page, [{ contentId: "c55", block: "tail", height: 500 }]);
    await waitForWrite(page, start);
    await nextFrames(page, 4);
    await expectReadingAt(page, "c59", before);
    expect(await heldSince(page, start)).toEqual([]);
  });

  test("a viewport-only change that clamps the view is undone when the viewport shrinks back", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c57", 150);
    await capture(page, { generation: 1, contentIds: ["c57"], withNode: true });
    await nextFrames(page, 4);
    const grownStart = await logLength(page);
    const setHeight = (height: number): Promise<void> =>
      page.evaluate((next) => {
        if (window.__setPaneHeight === undefined) throw new Error("no fixture");
        window.__setPaneHeight(next);
      }, height);
    // The content below the reader is shorter than the extra viewport, so the
    // browser clamps the view and the reader cannot be held where it was.
    await setHeight(1300);
    await waitForHeld(page, grownStart, (held) => held.remainder > 0);
    await nextFrames(page, 4);
    const displaced = await reading(page, "c57");
    if (displaced === null) throw new Error("c57 is not mounted");
    expect(displaced).toBeGreaterThan(150 + POSITION_TOLERANCE);

    const restoredStart = await logLength(page);
    await setHeight(700);
    await waitForWrite(page, restoredStart);
    await waitForHeld(
      page,
      restoredStart,
      (held) => held.remainder === 0 && !held.pending,
    );
    await nextFrames(page, 4);
    await expectSettled(page, restoredStart);
    await expectReadingAt(page, "c57", 150);
  });

  test("a header size change under an anchor is compensated by the hold's one write", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 1, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (window.__setHeaderHeight === undefined) throw new Error("no fixture");
      window.__setHeaderHeight(140);
    });
    await waitForHeld(page, start, () => true);
    await nextFrames(page, 4);
    await expectReadingAt(page, "c40", 300);
    expect(await writesSince(page, start)).toHaveLength(1);
    expect(await heldSince(page, start)).toEqual([
      {
        generation: 1,
        candidate: 0,
        key: "g0-40",
        remainder: 0,
        pending: false,
        refused: false,
      },
    ]);
  });

  test("a scrollToEnd queued before the reader's input retires never writes", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 1, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    const before = await metrics(page);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (window.__scrollToEnd === undefined || window.__retire === undefined) {
        throw new Error("no fixture");
      }
      window.__scrollToEnd();
      window.__retire();
    });
    await nextFrames(page, 20);
    expect(await writesSince(page, start)).toEqual([]);
    expect((await metrics(page)).scrollTop).toBe(before.scrollTop);
    await expectReadingAt(page, "c40", 300);

    // The same command, not retired, does take the view to the end.
    await page.evaluate(() => {
      if (window.__scrollToEnd === undefined) throw new Error("no fixture");
      window.__scrollToEnd();
    });
    await expect
      .poll(async () => (await metrics(page)).scrollTop)
      .toBeGreaterThan(before.scrollTop + before.clientHeight);
  });

  test("recheck declines when the resolver retires the anchor", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);

    const accepted = await page.evaluate(() => {
      if (!window.__retireOnRead || !window.__recheck)
        throw new Error("no fixture");
      window.__retireOnRead();
      return window.__recheck();
    });

    expect(accepted).toBe(false);
  });

  test("an anchor retired from inside the resolver that reads it is neither written nor reported, and a new generation is held", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const retiredStart = await logLength(page);
    const heightBefore = (await metrics(page)).scrollHeight;
    await page.evaluate(() => {
      if (
        window.__retireOnRead === undefined ||
        window.__resizeBlock === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__retireOnRead();
      window.__resizeBlock({ contentId: "c45", block: "media", height: 380 });
    });
    await expect
      .poll(async () => (await metrics(page)).scrollHeight)
      .toBeGreaterThan(heightBefore);
    await nextFrames(page, 4);
    expect(await writesSince(page, retiredStart)).toEqual([]);
    expect(await heldSince(page, retiredStart)).toEqual([]);
    await expectReadingAt(page, "c45", 600);

    // Retired for good: more growth is not held either.
    const laterHeight = (await metrics(page)).scrollHeight;
    await resize(page, [{ contentId: "c45", block: "media", height: 480 }]);
    await expect
      .poll(async () => (await metrics(page)).scrollHeight)
      .toBeGreaterThan(laterHeight);
    await nextFrames(page, 4);
    expect(await heldSince(page, retiredStart)).toEqual([]);

    await capture(page, { generation: 2, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const newStart = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 580 }]);
    await waitForHeld(page, newStart, () => true);
    await nextFrames(page, 4);
    for (const report of await heldSince(page, newStart)) {
      expect(report.generation).toBe(2);
    }
    await expectReadingAt(page, "c45", 700);
  });

  test("an anchor with a stable short range reports a remainder, nothing pending and nothing refused", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c58", 150);
    await capture(page, { generation: 1, contentIds: ["c58"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await resize(
      page,
      blocks([58, 59], "tail", () => 0),
    );
    await waitForHeld(page, start, (held) => held.remainder > 0);
    await nextFrames(page, 4);
    const last = (await heldSince(page, start)).at(-1);
    expect(last).toMatchObject({
      candidate: 0,
      key: "g0-58",
      pending: false,
      refused: false,
    });
    expect(last?.remainder).toBeGreaterThan(0);
  });

  /** Re-keys the list with the anchor held, through the handle named, and
   *  resolves with every report and write it made. */
  async function rekey(
    page: Page,
    handle: "plain" | "without-header",
  ): Promise<{
    readonly reports: HeldDetail[];
    readonly writes: number;
    readonly start: number;
  }> {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, {
      generation: 1,
      contentIds: ["c40", "c41", "c39"],
      withNode: true,
    });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await page.evaluate((which) => {
      const reindex =
        which === "plain" ? window.__reindex : window.__reindexWithoutHeader;
      if (reindex === undefined) throw new Error("no fixture");
      reindex();
    }, handle);
    await waitForHeld(page, start, () => true);
    await nextFrames(page, 4);
    return {
      reports: await heldSince(page, start),
      writes: (await writesSince(page, start)).length,
      start,
    };
  }

  test("a header removed in the commit that re-keys leaves the reader held by the remapped keys only, with no write of its own", async ({
    page,
  }) => {
    // What the re-key makes by itself.
    const plain = await rekey(page, "plain");
    expect(plain.writes).toBeGreaterThan(0);

    const removed = await rekey(page, "without-header");
    // A hold from the header's size change that read the anchor before the
    // commit published its keys would name the keys the commit replaced.
    for (const report of removed.reports) {
      expect(report).toMatchObject({ candidate: 0, key: "g1-40" });
    }
    await expectSettled(page, removed.start);
    await expectReadingAt(page, "c40", 300);
    // The header's removal adds no write to the re-key's own: the anchor's
    // hold takes it, not a separate header adjust.
    expect(removed.writes).toBe(plain.writes);
  });

  test("a command retired from a callback while it is issued never writes", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const before = await metrics(page);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (
        window.__retireOnViewable === undefined ||
        window.__scrollToOffset === undefined
      ) {
        throw new Error("no fixture");
      }
      // The list reports the rows the command's target makes viewable while
      // the command is being issued; the app retires from that callback.
      window.__retireOnViewable();
      window.__scrollToOffset(0);
    });
    await nextFrames(page, 20);
    expect(await writesSince(page, start)).toEqual([]);
    expect((await metrics(page)).scrollTop).toBe(before.scrollTop);
    // The rows around the reader are still laid out, not the target's.
    await expectReadingAt(page, "c45", 300);

    // The same command, with nothing retiring it, does move the view.
    await page.evaluate(() => {
      if (window.__scrollToOffset === undefined) throw new Error("no fixture");
      window.__scrollToOffset(0);
    });
    await expect.poll(async () => (await metrics(page)).scrollTop).toBe(0);
  });

  test("an overflow-only range change under an anchor is held again when the app names it", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (scroller === null || window.__setOverflow === undefined) {
        throw new Error("no fixture");
      }
      scroller.scrollTop = scroller.scrollHeight;
    });
    await nextFrames(page, 12);
    const setOverflow = (extent: number): Promise<void> =>
      page.evaluate((next) => {
        if (window.__setOverflow === undefined) throw new Error("no fixture");
        window.__setOverflow(next);
      }, extent);
    // The overflow lets the reader stand past the end of the content.
    await setOverflow(1200);
    await nextFrames(page, 4);
    await place(page, "c59", 150);
    await capture(page, { generation: 1, contentIds: ["c59"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await setOverflow(0);
    // The browser clamps the view; no box the list observes changed.
    await expect
      .poll(() => reading(page, "c59"))
      .toBeGreaterThan(150 + POSITION_TOLERANCE);
    await setOverflow(1200);
    await nextFrames(page, 10);
    expect(await heldSince(page, start)).toEqual([]);
    const displaced = await reading(page, "c59");
    if (displaced === null) throw new Error("c59 is not mounted");
    expect(displaced).toBeGreaterThan(150 + POSITION_TOLERANCE);

    const recheck = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="list"]');
      if (scroller === null || window.__recheck === undefined) {
        throw new Error("no fixture");
      }
      const pads = (): string[] =>
        Array.from(scroller.children, (child) =>
          child instanceof HTMLElement ? child.style.paddingBottom : "",
        );
      const before = pads();
      return { held: window.__recheck(), before, after: pads() };
    });
    expect(recheck.held).toBe(true);
    // The scroller reaches that far, so the write pads the content by nothing.
    expect(recheck.after).toEqual(recheck.before);
    await waitForWrite(page, start);
    await waitForHeld(
      page,
      start,
      (held) => held.remainder === 0 && !held.pending,
    );
    await nextFrames(page, 4);
    await expectReadingAt(page, "c59", 150);
  });

  test("an anchor is held again once the command that blocked it completes, and by later resizes", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (
        window.__scrollToOffset === undefined ||
        window.__metrics === undefined ||
        window.__resizeBlock === undefined
      ) {
        throw new Error("no fixture");
      }
      // A command in flight blocks the anchor; the growth lands under it.
      window.__scrollToOffset(window.__metrics().scrollTop);
      window.__resizeBlock({ contentId: "c45", block: "media", height: 380 });
    });
    await waitForHeld(
      page,
      start,
      (held) => held.remainder === 0 && !held.pending,
    );
    await nextFrames(page, 4);
    await expectReadingAt(page, "c45", 300);

    const laterStart = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 480 }]);
    await waitForHeld(page, laterStart, () => true);
    await nextFrames(page, 4);
    await expectReadingAt(page, "c45", 300);
  });

  test("a stale retire returns false and leaves a queued scrollToEnd to run", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 2, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    const retired = await page.evaluate(() => {
      if (
        window.__scrollToEnd === undefined ||
        window.__retireGeneration === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__scrollToEnd();
      // Generation 1 is older than the anchor committed: it retires nothing.
      return window.__retireGeneration(1);
    });
    expect(retired).toBe(false);
    // The command's own write takes the view most of a list's length.
    await expect
      .poll(async () =>
        (await writesSince(page, start)).some(
          (write) => write.to - write.from > 1000,
        ),
      )
      .toBe(true);
  });

  test("fresh data under a committed anchor keeps the reader where they are and does not take the view to the end", async ({
    page,
  }) => {
    await page.goto(`${fixture("legend-list-reader-anchor")}?initial=end`);
    await expect(page.locator("[data-reading]").first()).toBeAttached();
    await nextFrames(page, 30);
    await place(page, "c30", 300);
    await capture(page, { generation: 1, contentIds: ["c30"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (window.__refill === undefined) throw new Error("no fixture");
      window.__refill();
    });
    await waitForHeld(page, start, (held) => held.candidate === 0);
    await nextFrames(page, 10);
    await expectReadingAt(page, "c30", 300);
    const view = await metrics(page);
    expect(view.scrollTop).toBeLessThan(
      view.scrollHeight - view.clientHeight - 1000,
    );
  });

  test("fresh data with no anchor takes the view to the end", async ({
    page,
  }) => {
    await page.goto(`${fixture("legend-list-reader-anchor")}?initial=end`);
    await expect(page.locator("[data-reading]").first()).toBeAttached();
    await nextFrames(page, 30);
    await place(page, "c30", 300);
    await nextFrames(page, 4);
    await page.evaluate(() => {
      if (window.__refill === undefined) throw new Error("no fixture");
      window.__refill();
    });
    await expect
      .poll(async () => {
        const view = await metrics(page);
        return view.scrollTop >= view.scrollHeight - view.clientHeight - 5;
      })
      .toBe(true);
  });

  test("a command from canHold supersedes the initial end on refill", async ({
    page,
  }) => {
    await page.goto(`${fixture("legend-list-reader-anchor")}?initial=end`);
    await expectAtEnd(page);
    await place(page, "c30", 300);
    await capture(page, { generation: 1, contentIds: ["c30"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    const { scrollHeight, clientHeight } = await metrics(page);
    const end = scrollHeight - clientHeight;
    await page.evaluate(() => {
      if (window.__refillWithCommand === undefined)
        throw new Error("no fixture");
      window.__refillWithCommand(10);
    });
    const actualMoves = async () =>
      (await writesSince(page, start)).filter(
        (write) => Math.abs(write.to - write.from) > POSITION_TOLERANCE,
      );
    await expect
      .poll(async () => (await actualMoves()).length)
      .toBeGreaterThan(0);
    const first = (await actualMoves())[0];
    expect(first.to).toBeLessThan(end - 1000);
    await expect
      .poll(() => page.evaluate(() => window.__rowTop?.("c10") ?? null))
      .toBeCloseTo(0, 0);
    await nextFrames(page, 10);
    await expect
      .poll(() => page.evaluate(() => window.__rowTop?.("c10") ?? null))
      .toBeCloseTo(0, 0);
    for (const write of await actualMoves()) {
      expect(write.to).toBeLessThan(end - 1000);
    }
  });

  async function expectAtEnd(page: Page): Promise<void> {
    await expect
      .poll(async () => {
        const view = await metrics(page);
        return view.scrollTop >= view.scrollHeight - view.clientHeight - 5;
      })
      .toBe(true);
  }

  for (const { anchor, name } of [
    { anchor: "missing", name: "no candidate in the data" },
    { anchor: "refused", name: "a canHold that says no" },
  ] as const) {
    test(`a first paint to the end under an anchor with ${name} reaches the end`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("legend-list-reader-anchor")}?initial=end&anchor=${anchor}`,
      );
      await expect(page.locator("[data-reading]").first()).toBeAttached();
      await expectAtEnd(page);
    });

    test(`fresh data under an anchor with ${name} takes the view to the end`, async ({
      page,
    }) => {
      await page.goto(`${fixture("legend-list-reader-anchor")}?initial=end`);
      await expect(page.locator("[data-reading]").first()).toBeAttached();
      await nextFrames(page, 30);
      await place(page, "c30", 300);
      if (anchor === "missing") {
        await page.evaluate(() => window.__setAnchorKeys?.(1, ["absent"]));
      } else {
        await capture(page, {
          generation: 1,
          contentIds: ["c30"],
          withNode: true,
        });
        await page.evaluate(() => window.__refuseHold?.());
      }
      await nextFrames(page, 4);
      await page.evaluate(() => window.__refill?.());
      await expectAtEnd(page);
    });
  }

  test("a jump to the start the app makes while the first paint to the end is finishing keeps the view there", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("legend-list-reader-anchor")}?initial=end&estimate=90&jump=0`,
    );
    await expect(page.locator("[data-reading]").first()).toBeAttached();
    await nextFrames(page, 20);

    // A list that never left the start stands there without the jump, too.
    const jumpedFrom = await page.evaluate(() => window.__jumpedFrom ?? 0);
    expect(jumpedFrom).toBeGreaterThan(0);
    expect((await metrics(page)).scrollTop).toBe(0);
    // The first row stands under the 40px header.
    expect(await page.evaluate(() => window.__rowTop?.("c0") ?? null)).toBe(40);
  });

  test("a reader who takes the view before a first paint to the end has run stays where they are", async ({
    page,
  }) => {
    await page.goto(`${fixture("legend-list-reader-anchor")}?initial=end`);
    await expectAtEnd(page);
    await place(page, "c30", 300);
    await capture(page, { generation: 1, contentIds: ["c30"], withNode: true });
    await page.evaluate(() => window.__refuseHold?.());
    await nextFrames(page, 4);
    const { scrollTop } = await metrics(page);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (window.__refill === undefined || window.__retire === undefined)
        throw new Error("no fixture");
      // Fresh data arms the first paint to the end; the reader's input comes
      // before it has written.
      window.__refill();
      window.__retire();
    });
    await nextFrames(page, 20);
    const view = await metrics(page);
    const end = view.scrollHeight - view.clientHeight;
    // The offset, not the row under it: fresh data drops the measured heights,
    // so the rows above are laid out anew and nothing is anchored for a reader.
    expect(view.scrollTop).toBe(scrollTop);
    for (const write of await writesSince(page, start)) {
      expect(write.to).toBeLessThan(end - 1000);
    }
  });

  test("a generation retired before any anchor of it is supplied is never held, and the next generation is", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await page.evaluate(() => {
      if (window.__retireGeneration === undefined)
        throw new Error("no fixture");
      window.__retireGeneration(1);
    });
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const fencedStart = await logLength(page);
    const heightBefore = (await metrics(page)).scrollHeight;
    await resize(page, [{ contentId: "c45", block: "media", height: 380 }]);
    await expect
      .poll(async () => (await metrics(page)).scrollHeight)
      .toBeGreaterThan(heightBefore);
    await nextFrames(page, 4);
    expect(await writesSince(page, fencedStart)).toEqual([]);
    expect(await heldSince(page, fencedStart)).toEqual([]);
    await expectReadingAt(page, "c45", 600);

    await capture(page, { generation: 2, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const newStart = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 480 }]);
    await waitForWrite(page, newStart);
    await waitForHeld(page, newStart, () => true);
    await nextFrames(page, 4);
    for (const report of await heldSince(page, newStart)) {
      expect(report.generation).toBe(2);
    }
    await expectReadingAt(page, "c45", 600);
  });
});

test.describe("a hold the layout absorbs under a touch", () => {
  test.use({ hasTouch: true });

  test("an anchor retired before the finger lifts leaves the reader still and commits the correction once at release", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const box = await page.locator('[data-testid="list"]').boundingBox();
    if (box === null) throw new Error("no layout box");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    const start = await logLength(page);
    await resize(page, [{ contentId: "c45", block: "media", height: 380 }]);
    // The correction is held in the layout: reported owed, nothing written.
    await waitForHeld(page, start, (held) => held.pending);
    await expectReadingAt(page, "c45", 300);
    expect(await writesSince(page, start)).toEqual([]);

    const retiredAt = await logLength(page);
    await page.evaluate(() => {
      if (window.__retire === undefined) throw new Error("no fixture");
      window.__retire();
    });
    await nextFrames(page, 4);
    await expectReadingAt(page, "c45", 300);

    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await waitForWrite(page, retiredAt);
    await nextFrames(page, 4);
    await cdp.detach();
    await expectReadingAt(page, "c45", 300);
    expect(await writesSince(page, retiredAt)).toHaveLength(1);
    expect(await heldSince(page, retiredAt)).toEqual([]);
  });

  test("a header growing under a finger is absorbed in the layout and committed once at release", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c45", 300);
    await capture(page, { generation: 1, contentIds: ["c45"], withNode: true });
    await nextFrames(page, 4);
    const box = await page.locator('[data-testid="list"]').boundingBox();
    if (box === null) throw new Error("no layout box");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    const start = await logLength(page);
    await page.evaluate(() => {
      if (window.__setHeaderHeight === undefined) throw new Error("no fixture");
      window.__setHeaderHeight(140);
    });
    await waitForHeld(page, start, (held) => held.pending);
    // Under the finger the rows moved with the absorbed correction.
    await expectReadingAt(page, "c45", 300);
    expect(await writesSince(page, start)).toEqual([]);

    const releasedAt = await logLength(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await waitForWrite(page, releasedAt);
    await waitForHeld(page, releasedAt, (held) => !held.pending);
    await nextFrames(page, 4);
    await cdp.detach();
    await expectReadingAt(page, "c45", 300);
    expect(await writesSince(page, releasedAt)).toHaveLength(1);
    // The release is settled, not refused, and reported after the write
    // landed and the layout followed.
    const reports = await heldSince(page, releasedAt);
    expect(reports.at(-1)).toMatchObject({
      candidate: 0,
      remainder: 0,
      pending: false,
      refused: false,
    });
    const entries = await logSince(page, releasedAt);
    const lastWrite = entries.map((entry) => entry.kind).lastIndexOf("moved");
    const lastReport = entries.map((entry) => entry.kind).lastIndexOf("held");
    expect(lastReport).toBeGreaterThan(lastWrite);
  });
});

/** At most one write in any animation frame: a pass has one writer. */
async function expectOneWritePerFrame(
  page: Page,
  start: number,
): Promise<void> {
  const frames = (await writesSince(page, start)).map((write) => write.frame);
  expect(frames).toEqual([...new Set(frames)]);
}

/** The highest mounted row lying wholly above the view. */
function rowAboveView(page: Page): Promise<string> {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="list"]',
    );
    if (scroller === null) throw new Error("no scroller");
    const top = scroller.getBoundingClientRect().top;
    let best = -1;
    for (const element of document.querySelectorAll<HTMLElement>(
      "[data-reading]",
    )) {
      const row = element.closest("[data-row]");
      if (row === null || row.getBoundingClientRect().bottom >= top - 1) {
        continue;
      }
      best = Math.max(best, Number(element.dataset.reading?.slice(1)));
    }
    if (best === -1) throw new Error("no row above the view");
    return `c${String(best)}`;
  });
}

/** Places c40 and arms the plan: a row above the view resized under a fresh
 *  anchor lock, and the anchor committed while that pass waits. */
async function armUnderLock(
  page: Page,
  step: UnderLockPlan["step"],
  anchored: boolean,
): Promise<{
  readonly start: number;
  readonly armedFrame: number;
  readonly heightBefore: number;
}> {
  await open(page);
  await place(page, "c40", 300);
  await nextFrames(page, 4);
  const contentId = await rowAboveView(page);
  const start = await logLength(page);
  const heightBefore = (await metrics(page)).scrollHeight;
  await page.evaluate(
    (plan) => {
      if (window.__armUnderLock === undefined) throw new Error("no fixture");
      window.__armUnderLock(plan);
    },
    {
      step,
      anchor: anchored
        ? { generation: 1, contentIds: ["c40"], withNode: true }
        : null,
      resize: { contentId, block: "tail" as const, height: 500 },
    },
  );
  await expect
    .poll(() => page.evaluate(() => window.__readerAnchorArmed ?? null))
    .not.toBeNull();
  const armed = await page.evaluate(() => window.__readerAnchorArmed);
  if (armed === undefined || armed === null) throw new Error("not armed");
  // The premise: the step ran while the size pass waited.
  expect(armed.framePending).toBe(true);
  return { start, armedFrame: armed.frame, heightBefore };
}

test.describe("the hold beside the list's own anchoring", () => {
  test("a recheck while a size pass waits for its frame writes nothing ahead of it", async ({
    page,
  }) => {
    const { start, armedFrame } = await armUnderLock(page, "recheck", true);
    await waitForWrite(page, start);
    await waitForHeld(page, start, (held) => !held.pending);
    await nextFrames(page, 4);
    for (const write of await writesSince(page, start)) {
      expect(write.frame).toBeGreaterThan(armedFrame);
    }
    await expectOneWritePerFrame(page, start);
    await expectReadingAt(page, "c40", 300);
  });

  test("a reader who retires and scrolls while a size pass waits lands as a reader with no anchor", async ({
    page,
  }) => {
    const run = async (
      anchored: boolean,
    ): Promise<{ readonly at: number; readonly writes: number }> => {
      const { start, heightBefore } = await armUnderLock(
        page,
        "retire-and-scroll",
        anchored,
      );
      await expect
        .poll(async () => (await metrics(page)).scrollHeight)
        .toBeGreaterThan(heightBefore);
      await nextFrames(page, 10);
      expect(await heldSince(page, start)).toEqual([]);
      const at = await reading(page, "c40");
      if (at === null) throw new Error("c40 is not mounted");
      return {
        at,
        writes: (await writesSince(page, start)).length,
      };
    };
    const plain = await run(false);
    const retired = await run(true);
    expect(retired.writes).toBe(plain.writes);
    // Each placement can round by half a CSS pixel. A whole pixel of drift fails.
    expect(Math.abs(retired.at - plain.at)).toBeLessThan(POSITION_TOLERANCE);
  });

  test("a width round trip writes once a frame, and after a retirement the list holds the view from where the hold left it", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 1, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    for (const width of [400, 600]) {
      const start = await logLength(page);
      await page.evaluate((next) => {
        if (window.__setPaneWidth === undefined) throw new Error("no fixture");
        window.__setPaneWidth(next);
      }, width);
      await waitForHeld(page, start, () => true);
      await nextFrames(page, 10);
      await expectOneWritePerFrame(page, start);
      await expectReadingAt(page, "c40", 300);
    }
    await page.evaluate(() => {
      if (window.__retire === undefined) throw new Error("no fixture");
      window.__retire();
    });
    const contentId = await rowAboveView(page);
    const start = await logLength(page);
    await resize(page, [{ contentId, block: "tail", height: 500 }]);
    await waitForWrite(page, start);
    await nextFrames(page, 4);
    expect(await writesSince(page, start)).toHaveLength(1);
    expect(await heldSince(page, start)).toEqual([]);
    await expectReadingAt(page, "c40", 300);
  });

  test("a hold the live range cuts short is not followed by another write", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c58", 150);
    await capture(page, { generation: 1, contentIds: ["c58"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await resize(
      page,
      blocks([58, 59], "tail", () => 0),
    );
    await waitForHeld(page, start, (held) => held.remainder > 0);
    await nextFrames(page, 10);
    expect((await writesSince(page, start)).length).toBeLessThanOrEqual(1);
  });

  test("an anchor with no candidate in the data leaves a growth above the view to land as with no anchor", async ({
    page,
  }) => {
    const grow = async (
      anchored: boolean,
    ): Promise<{ readonly at: number | null; readonly writes: number }> => {
      await open(page);
      await place(page, "c40", 300);
      if (anchored) {
        await page.evaluate(() => {
          if (window.__setAnchorKeys === undefined) {
            throw new Error("no fixture");
          }
          window.__setAnchorKeys(1, ["absent"]);
        });
      }
      await nextFrames(page, 4);
      const contentId = await rowAboveView(page);
      const start = await logLength(page);
      await resize(page, [{ contentId, block: "tail", height: 500 }]);
      await waitForWrite(page, start);
      await nextFrames(page, 4);
      return {
        at: await reading(page, "c40"),
        writes: (await writesSince(page, start)).length,
      };
    };
    const plain = await grow(false);
    expect(await grow(true)).toEqual(plain);
  });

  test("ordinary compensation runs when the reader anchor retires during resolution", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 1, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    const contentId = await rowAboveView(page);
    const start = await logLength(page);
    await page.evaluate(() => window.__retireOnRead?.());
    await resize(page, [{ contentId, block: "tail", height: 500 }]);
    await waitForWrite(page, start);
    await nextFrames(page, 4);
    expect(await writesSince(page, start)).toHaveLength(1);
    expect(await heldSince(page, start)).toEqual([]);
    await expectReadingAt(page, "c40", 300);
  });

  test("a command queued by the resolver takes over before ordinary compensation", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 1, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    const contentId = await rowAboveView(page);
    const start = await logLength(page);
    const before = await metrics(page);
    await page.evaluate((row) => {
      if (
        window.__scrollToEndOnRead === undefined ||
        window.__resizeBlock === undefined ||
        window.__measureRow === undefined
      )
        throw new Error("no fixture");
      window.__scrollToEndOnRead();
      window.__resizeBlock({ contentId: row, block: "tail", height: 500 });
      window.__measureRow(row);
    }, contentId);
    await waitForWrite(page, start);
    const writes = await writesSince(page, start);
    expect(writes[0]?.to).toBeGreaterThan(
      before.scrollTop + before.clientHeight,
    );
    const reports = await logSince(page, start);
    const firstWrite = reports.findIndex((entry) => entry.kind === "moved");
    expect(
      reports.slice(0, firstWrite).some((entry) => entry.kind === "held"),
    ).toBe(false);
  });

  test("a header that grows as the anchor is retired is paid once", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 300);
    await capture(page, { generation: 1, contentIds: ["c40"], withNode: true });
    await nextFrames(page, 4);
    const start = await logLength(page);
    await page.evaluate(() => {
      if (
        window.__setHeaderHeight === undefined ||
        window.__retire === undefined
      ) {
        throw new Error("no fixture");
      }
      window.__setHeaderHeight(140);
      window.__retire();
    });
    await waitForWrite(page, start);
    await nextFrames(page, 10);
    expect(await writesSince(page, start)).toHaveLength(1);
    expect(await heldSince(page, start)).toEqual([]);
    await expectReadingAt(page, "c40", 300);
  });
});

test.describe("a candidate whose row is replaced", () => {
  /** Stands c40 in a placeholder `height` tall, with the view 100px into it,
   *  and captures it ahead of the row below. */
  async function parkInPlaceholder(page: Page, height: number): Promise<void> {
    await open(page);
    await place(page, "c40", 0);
    await page.evaluate(
      (next) => window.__makePlaceholder?.("c40", next),
      height,
    );
    await nextFrames(page, 10);
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      const top = window.__rowTop?.("c40");
      if (scroller === null || top === undefined || top === null) {
        throw new Error("no placeholder row");
      }
      scroller.scrollTop += top + 100;
    });
    await nextFrames(page, 10);
  }

  async function captureBoth(page: Page): Promise<void> {
    await capture(page, {
      generation: 1,
      contentIds: ["c40", "c41"],
      withNode: true,
    });
    await nextFrames(page, 4);
  }

  function load(page: Page): Promise<void> {
    return page.evaluate(() => window.__loadRow?.("c40"));
  }

  test("a placeholder replaced by a shorter row leaves the row below where it stood, through a recheck too", async ({
    page,
  }) => {
    await parkInPlaceholder(page, 800);
    await captureBoth(page);
    const survivor = await rowTop(page, "c41");
    const start = await logLength(page);
    await load(page);
    await waitForHeld(page, start, (held) => held.candidate === 1);
    expect(
      (await heldSince(page, start)).find((held) => held.candidate === 1)?.key,
    ).toBe("g0-41");
    await nextFrames(page, 10);
    expect(
      Math.abs((await rowTop(page, "c41")) - survivor),
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);

    // Once the load's hold has landed, the loaded row is held again at the
    // point that hold left it, so the row below stays where it stood.
    expect(await page.evaluate(() => window.__recheck?.())).toBe(true);
    await nextFrames(page, 10);
    expect(
      Math.abs((await rowTop(page, "c41")) - survivor),
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);
    expect((await heldSince(page, start)).at(-1)).toMatchObject({
      generation: 1,
      candidate: 0,
      key: "g0-40",
    });

    const rekeyStart = await logLength(page);
    await page.evaluate(() => window.__reindex?.());
    await waitForHeld(page, rekeyStart, (held) => held.candidate === 0);
    expect((await heldSince(page, rekeyStart)).at(-1)?.key).toBe("g1-40");
  });

  test("a placeholder replaced by a shorter row is held through a later width change where the load left it", async ({
    page,
  }) => {
    await parkInPlaceholder(page, 800);
    await captureBoth(page);
    const start = await logLength(page);
    await load(page);
    await waitForHeld(page, start, (held) => held.candidate === 1);
    await nextFrames(page, 10);
    const loaded = await rowTop(page, "c40");
    const widthStart = await logLength(page);
    await page.evaluate(() => window.__setPaneWidth?.(400));
    await waitForHeld(page, widthStart, () => true);
    await nextFrames(page, 10);
    expect(Math.abs((await rowTop(page, "c40")) - loaded)).toBeLessThanOrEqual(
      POSITION_TOLERANCE,
    );
    expect((await heldSince(page, widthStart)).at(-1)).toMatchObject({
      candidate: 0,
      key: "g0-40",
    });
  });

  test("with no anchor the list's own anchoring leaves the row below where it stood", async ({
    page,
  }) => {
    await parkInPlaceholder(page, 800);
    const survivor = await rowTop(page, "c41");
    const start = await logLength(page);
    await load(page);
    await nextFrames(page, 20);
    expect(await writesSince(page, start)).toHaveLength(1);
    expect(
      Math.abs((await rowTop(page, "c41")) - survivor),
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);
    expect(await heldSince(page, start)).toEqual([]);
  });

  test("a placeholder replaced at its own height is held again through a later width change", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c40", 0);
    const height = await page.evaluate(
      () =>
        document.querySelector('[data-content="c40"]')?.getBoundingClientRect()
          .height ?? 0,
    );
    await parkInPlaceholder(page, height);
    await captureBoth(page);
    const first = await rowTop(page, "c40");
    await load(page);
    await nextFrames(page, 10);
    const start = await logLength(page);
    await page.evaluate(() => window.__setPaneWidth?.(400));
    await waitForHeld(page, start, () => true);
    await nextFrames(page, 10);
    expect((await heldSince(page, start)).at(-1)).toMatchObject({
      candidate: 0,
      key: "g0-40",
    });
    expect(Math.abs((await rowTop(page, "c40")) - first)).toBeLessThanOrEqual(
      POSITION_TOLERANCE,
    );
  });
});

test.describe("a reader anchor waiting for container height to commit", () => {
  const PREPENDED_C51_INDEX = 35 + 51;
  const MIN_EXPECTED_INDEX = 35 + 45;

  async function placeClippedC51(page: Page): Promise<void> {
    await open(page);
    await place(page, "c51", 42);
    const start = await logLength(page);
    await capture(page, {
      generation: 1,
      contentIds: ["c51", "c52"],
      withNode: true,
    });
    await expectSettled(page, start);
    const top = await page.evaluate(() => window.__rowTop?.("c51") ?? null);
    // Clip above the -10px fully-on-screen boundary so protectedContainerKeys
    // excludes c51 when a data update runs.
    expect(top).not.toBeNull();
    expect(top ?? 0).toBeLessThan(-10);
  }

  function watchC51Attachment(page: Page) {
    return page.evaluateHandle(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      const readingEl = document.querySelector<HTMLElement>(
        '[data-reading="c51"]',
      );
      if (scroller === null || readingEl === null) {
        throw new Error("missing clipped c51 reading element");
      }
      let detached = false;
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const removed of record.removedNodes) {
            if (
              removed === readingEl ||
              (removed instanceof Element && removed.contains(readingEl))
            ) {
              detached = true;
            }
          }
        }
      });
      observer.observe(scroller, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        return (
          !detached &&
          readingEl.isConnected &&
          document.querySelector('[data-reading="c51"]') === readingEl
        );
      };
    });
  }

  function viewableLength(page: Page): Promise<number> {
    return page.evaluate(() => window.__viewableLog?.length ?? 0);
  }

  async function expectBufferedC51AndNoEarlyViewable(
    page: Page,
    viewableStart: number,
  ): Promise<void> {
    const [range, entries] = await page.evaluate((from) => {
      return [
        window.__bufferedRange?.() ?? null,
        (window.__viewableLog ?? []).slice(from),
      ] as const;
    }, viewableStart);
    expect(range).not.toBeNull();
    expect(range?.startBuffered).toBeGreaterThanOrEqual(MIN_EXPECTED_INDEX);
    expect(range?.startBuffered).toBeLessThanOrEqual(PREPENDED_C51_INDEX);
    expect(range?.endBuffered).toBeGreaterThanOrEqual(PREPENDED_C51_INDEX);
    for (const entry of entries) {
      if (entry.start >= 0) {
        expect(entry.start).toBeGreaterThanOrEqual(MIN_EXPECTED_INDEX);
      }
      if (entry.startBuffered >= 0) {
        expect(entry.startBuffered).toBeGreaterThanOrEqual(MIN_EXPECTED_INDEX);
      }
    }
  }

  test("keeps clipped c51 attached and covers its buffered range across a large prepend", async ({
    page,
  }) => {
    await placeClippedC51(page);
    const attached = await watchC51Attachment(page);
    try {
      const start = await logLength(page);
      const viewableStart = await viewableLength(page);
      await page.evaluate(() => {
        window.__prependRows?.();
      });
      await waitForHeld(page, start, (held) => held.pending);
      await waitForHeld(
        page,
        start,
        (held) => !held.pending && held.remainder === 0,
      );
      await expectBufferedC51AndNoEarlyViewable(page, viewableStart);
      expect(await attached.evaluate((finish) => finish())).toBe(true);
      await expectReadingAt(page, "c51", 42);
      expect((await heldSince(page, start)).at(-1)).toMatchObject({
        candidate: 0,
        generation: 1,
        key: "g0-51",
        pending: false,
        refused: false,
        remainder: 0,
      });
    } finally {
      await attached.dispose();
    }
  });

  test("retains clipped c51 attachment and buffered range when touch debt accompanies an uncommitted prepend", async ({
    page,
  }) => {
    await placeClippedC51(page);
    const attached = await watchC51Attachment(page);
    const initialMetrics = await metrics(page);
    const box = await page.locator('[data-testid="list"]').boundingBox();
    if (box === null) throw new Error("no scroller box");
    const cdp = await page.context().newCDPSession(page);
    const touchStartLog = await logLength(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    let releasedAt = touchStartLog;
    try {
      await resize(page, [{ contentId: "c50", block: "tail", height: 700 }]);
      await waitForHeld(page, touchStartLog, (held) => held.pending);
      const viewableStart = await viewableLength(page);
      const prependStart = await logLength(page);
      await page.evaluate(() => {
        window.__prependRows?.();
      });
      // The layout takes in the whole move, though the scroller can't reach
      // that far before the prepended rows' height commits.
      await waitForHeld(
        page,
        prependStart,
        (held) => held.pending && held.remainder === 0,
      );
      await expect
        .poll(async () => (await metrics(page)).scrollHeight)
        .toBeGreaterThan(initialMetrics.scrollHeight + 8000);
      await expectBufferedC51AndNoEarlyViewable(page, viewableStart);
      await nextFrames(page, 2);
      expect(await writesSince(page, touchStartLog)).toEqual([]);
      expect((await metrics(page)).scrollTop).toBe(initialMetrics.scrollTop);
      expect(await attached.evaluate((finish) => finish())).toBe(true);
    } finally {
      releasedAt = await logLength(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
      await attached.dispose();
    }
    await waitForWrite(page, releasedAt);
    await waitForHeld(
      page,
      releasedAt,
      (held) => !held.pending && held.remainder === 0,
    );
    await expectReadingAt(page, "c51", 42);
  });

  test("a held callback that retires the anchor and scrolls to the end leaves the view at the end", async ({
    page,
  }) => {
    await placeClippedC51(page);
    const start = await logLength(page);
    const retired = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (scroller === null) throw new Error("no scroller");
      let ran = false;
      scroller.addEventListener(
        "legend-list-reader-anchor-held",
        () => {
          window.__retire?.();
          window.__scrollToEnd?.();
          ran = true;
        },
        { once: true },
      );
      window.__prependRows?.();
      return ran;
    });
    expect(retired, "the hold reported before the prepend returned").toBe(true);
    await expect
      .poll(async () => {
        const current = await metrics(page);
        return (
          current.scrollHeight > 25000 &&
          Math.abs(
            current.scrollHeight - current.clientHeight - current.scrollTop,
          ) <= POSITION_TOLERANCE
        );
      })
      .toBe(true);
    await nextFrames(page, 2);
    const endMetrics = await metrics(page);
    expect(
      Math.abs(
        endMetrics.scrollHeight -
          endMetrics.clientHeight -
          endMetrics.scrollTop,
      ),
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);
    // Retiring inside the Commit 1 report prevents Commit 2's recheck from
    // firing another hold or pulling the scroller away from the end.
    expect(await heldSince(page, start)).toHaveLength(1);
  });

  /** `held` near the top of the view, held by its row; `placeholder` stands
   *  for itself, 200 px shorter: the list measures a row that grew in the
   *  commit that loaded it, and one that shrank a frame later. */
  async function holdRow(
    page: Page,
    held: string,
    placeholder: string,
  ): Promise<number> {
    await place(page, held, 42);
    const height = await page.evaluate(
      (id) =>
        document
          .querySelector(`[data-content="${id}"]`)
          ?.getBoundingClientRect().height ?? 0,
      placeholder,
    );
    expect(height).toBeGreaterThan(300);
    await page.evaluate(
      ([id, short]) => window.__makePlaceholder?.(id, short),
      [placeholder, height - 200] as const,
    );
    await nextFrames(page, 10);
    await capture(page, {
      generation: 1,
      contentIds: [held],
      withNode: false,
    });
    await nextFrames(page, 4);
    return rowTop(page, held);
  }

  test("a move into height still to commit lands though the row it holds loads with that height", async ({
    page,
  }) => {
    await open(page);
    const before = await holdRow(page, "c51", "c51");
    const start = await logLength(page);
    await page.evaluate(() => window.__prependRowsAndLoad?.("c51", null));
    await waitForHeld(page, start, (held) => held.key === "g0-51");
    await nextFrames(page, 10);
    expect(Math.abs((await rowTop(page, "c51")) - before)).toBeLessThanOrEqual(
      POSITION_TOLERANCE,
    );
  });

  test("a hold inside the commit counts the height that commit brought once", async ({
    page,
  }) => {
    await open(page);
    await resize(page, [{ contentId: "c55", block: "tail", height: 0 }]);
    const before = await holdRow(page, "c55", "c54");
    // The rows below c55 go, so it can't keep its place: the view ends where
    // the content does. The row above it grows in the commit, and the list
    // holds c55 again before that commit is through.
    const past = await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="list"]');
      if (scroller === null) throw new Error("no scroller");
      window.__prependRowsAndLoad?.("c54", "c55");
      const pad = Array.from(scroller.children).reduce(
        (sum, child) =>
          child instanceof HTMLElement
            ? sum + (Number.parseFloat(child.style.paddingBottom) || 0)
            : sum,
        0,
      );
      return (
        scroller.scrollTop +
        scroller.clientHeight -
        (scroller.scrollHeight - pad)
      );
    });
    expect(
      past,
      "how far the view stands past the content's end",
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);
    await nextFrames(page, 10);
    // The premise: c55 could not keep its place.
    expect((await rowTop(page, "c55")) - before).toBeGreaterThan(50);
    const { scrollTop, scrollHeight, clientHeight } = await metrics(page);
    expect(
      Math.abs(scrollHeight - clientHeight - scrollTop),
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);
  });
});

test.describe("a moving scrollToOffset clears an old data lock", () => {
  test("keeps the destination in view when a row below it shrinks", async ({
    page,
  }) => {
    await open(page);
    await place(page, "c10", 0);
    const destScrollTop = (await metrics(page)).scrollTop;

    await place(page, "c57", 100);

    // Lock the tail row with a data update, immediately jump to `c10` via
    // non-animated `scrollToOffset`, shrink and measure `c12` (below `c10`,
    // above the old tail) as soon as `c12` mounts during that command, and
    // verify the shrink ran while that exact command still owned `scrollingTo`.
    const tailMetrics = await metrics(page);
    const shrinkInfo = await page.evaluate(async (targetOffset) => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="list"]',
      );
      if (
        scroller === null ||
        window.__makePlaceholder === undefined ||
        window.__scrollToOffsetAsync === undefined ||
        window.__resizeBlock === undefined ||
        window.__measureRow === undefined ||
        window.__log === undefined
      ) {
        throw new Error("no fixture");
      }
      const nextRow = document.querySelector<HTMLElement>(
        '[data-content="c58"]',
      );
      const nextHeight = nextRow?.parentElement?.getBoundingClientRect().height;
      if (nextHeight === undefined) throw new Error("missing c58 row");

      const waitForElement = (selector: string): Promise<HTMLElement> => {
        const existing = document.querySelector<HTMLElement>(selector);
        if (existing !== null) return Promise.resolve(existing);
        return new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            const match = document.querySelector<HTMLElement>(selector);
            if (match === null) return;
            observer.disconnect();
            clearTimeout(timeout);
            resolve(match);
          });
          const timeout = setTimeout(() => {
            observer.disconnect();
            reject(new Error(`timed out waiting for ${selector}`));
          }, 2000);
          observer.observe(scroller, { childList: true, subtree: true });
        });
      };

      window.__makePlaceholder("c58", nextHeight);
      const scrollState = { settled: false };
      const scrollDone = window
        .__scrollToOffsetAsync(targetOffset, "c12", 140)
        .then((result) => {
          scrollState.settled = true;
          return result;
        });
      const tail12 = await waitForElement('[data-tail="c12"]');
      const row12 = document.querySelector<HTMLElement>('[data-content="c12"]');
      if (row12 === null) throw new Error("missing c12 row after jump");

      const tailBefore = tail12.getBoundingClientRect().height;
      const rowBefore = row12.getBoundingClientRect().height;
      if (tailBefore <= 100) {
        throw new Error(`expected c12 tail > 100, got ${String(tailBefore)}`);
      }
      if (scrollState.settled) {
        throw new Error("scroll command settled before c12 resized");
      }
      const scrollHeightBefore = scroller.scrollHeight;
      const shrinkStart = window.__log.length;
      window.__resizeBlock({ contentId: "c12", block: "tail", height: 40 });
      window.__measureRow("c12");
      const commandResult = await scrollDone;
      return {
        commandResult,
        shrinkStart,
        rowBefore,
        scrollHeightBefore,
      };
    }, destScrollTop);

    expect(shrinkInfo.commandResult.commandIssued).toBe(true);
    expect(shrinkInfo.commandResult.lockBeforePosition).not.toBeNull();
    expect(shrinkInfo.commandResult.lockBeforePosition).toBeGreaterThanOrEqual(
      tailMetrics.scrollTop - tailMetrics.clientHeight,
    );
    expect(shrinkInfo.commandResult.shrinks).toHaveLength(1);
    expect(shrinkInfo.commandResult.shrinks[0].inCommand).toBe(true);

    await expect
      .poll(async () => (await metrics(page)).scrollHeight)
      .toBeLessThanOrEqual(shrinkInfo.scrollHeightBefore - 140);
    await nextFrames(page, 4);

    const c12After = await page.evaluate(() => {
      const tail12 = document.querySelector<HTMLElement>('[data-tail="c12"]');
      const row12 = document.querySelector<HTMLElement>('[data-content="c12"]');
      if (tail12 === null || row12 === null) {
        throw new Error("missing c12 at completion");
      }
      return {
        tailHeight: tail12.getBoundingClientRect().height,
        rowHeight: row12.getBoundingClientRect().height,
      };
    });
    expect(c12After.tailHeight).toBe(40);
    expect(shrinkInfo.rowBefore - c12After.rowHeight).toBeGreaterThanOrEqual(
      150,
    );
    expect(await writesSince(page, shrinkInfo.shrinkStart)).toEqual([]);
    expect(
      Math.abs((await metrics(page)).scrollTop - destScrollTop),
    ).toBeLessThanOrEqual(POSITION_TOLERANCE);
    await expectReadingAt(page, "c10", 0);

    // Shrinking a row above `c10` still compensates once and keeps `c10` at 0.
    const aboveScrollHeightBefore = (await metrics(page)).scrollHeight;
    const aboveStart = await logLength(page);
    await resize(page, [{ contentId: "c9", block: "tail", height: 60 }]);
    await waitForWrite(page, aboveStart);
    await expect
      .poll(async () => (await metrics(page)).scrollHeight)
      .toBeLessThanOrEqual(aboveScrollHeightBefore - 120);
    await nextFrames(page, 4);
    expect(await writesSince(page, aboveStart)).toHaveLength(1);
    await expectReadingAt(page, "c10", 0);
  });
});
