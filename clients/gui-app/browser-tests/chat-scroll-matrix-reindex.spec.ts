import { expect, test, type Page } from "@playwright/test";
import {
  expectAtRest,
  intentOf,
  readView,
  settle,
  type ChatScrollView,
  type ReaderIntent,
} from "./support/chat-scroll-oracle";
import {
  openAtRest,
  pointAtTranscript,
  readingOrdinal,
  restHydrated,
  wheel,
  withTimeline,
} from "./support/chat-scroll-windowed-line";
import { nextFrames } from "./support/fixtures";

/**
 * Records how a reader parked away from the tail fares when the host
 * re-indexes the transcript (a new epoch: the client voids its window and
 * resnapshots). The reading row must stay where the reader left it, and the
 * reader must never be flipped into following the tail on the way.
 */

const TAIL_MARGIN_ROWS = 20;
const MAX_WHEEL_STEPS = 80;

type AtIntent = Extract<ReaderIntent, { readonly kind: "at" }>;
type ParkPosition = "cold" | "near the tail" | "hydrated near the tail";

interface FollowWatch {
  readonly followingFrames: number;
  readonly maxDrift: number;
  readonly unmountedFrames: number;
}

interface OrdinalSpan {
  readonly fromOrdinal: number;
  readonly toOrdinal: number;
}

/** The hydrated spans, each `[fromOrdinal, toOrdinal)`. */
async function hydratedSpans(page: Page): Promise<readonly OrdinalSpan[]> {
  const spans = await page.evaluate(
    () => window.__chatScrollProbe.windowState()?.spans ?? null,
  );
  if (spans === null) throw new Error("no window state");
  return spans;
}

/** Wheels far up, in a few long steps, onto a row that was a placeholder
 *  when the wheel began. */
async function parkOnPlaceholderRow(page: Page): Promise<ChatScrollView> {
  const hydratedBefore = await hydratedSpans(page);
  await pointAtTranscript(page);
  await wheel(
    page,
    Array.from({ length: 8 }, () => -6000),
    0,
  );
  await nextFrames(page, 2);
  const view = await restHydrated(page);
  expect(view.mode).toBe("free-scrolling");
  const ordinal = await readingOrdinal(page);
  if (ordinal === null) throw new Error("no reading row");
  expect(
    hydratedBefore.filter(
      (span) => ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
    ),
    `spans hydrated before the wheel that hold the reading row (ordinal ${String(ordinal)})`,
  ).toEqual([]);
  return view;
}

async function parkNearTail(page: Page): Promise<ChatScrollView> {
  const rowCount = await page.evaluate(
    () => window.__chatScrollProbe.windowState()?.rowCount ?? null,
  );
  if (rowCount === null) throw new Error("no window state");
  await pointAtTranscript(page);
  let step = 0;
  for (; step < MAX_WHEEL_STEPS; step += 1) {
    const ordinal = await readingOrdinal(page);
    if (ordinal !== null && ordinal <= rowCount - TAIL_MARGIN_ROWS) break;
    await wheel(page, [-300], 0);
    await nextFrames(page, 2);
  }
  let view = await restHydrated(page);
  // The park is judged at rest: a read taken between a list task and its
  // deferred frame can show a row the view will not rest on.
  for (; step < MAX_WHEEL_STEPS; step += 1) {
    const ordinal = await readingOrdinal(page);
    if (ordinal !== null && ordinal <= rowCount - TAIL_MARGIN_ROWS) break;
    await wheel(page, [-300], 0);
    await nextFrames(page, 2);
    view = await restHydrated(page);
  }
  expect(view.mode).toBe("free-scrolling");
  expect(
    await readingOrdinal(page),
    "the reading row is at least the margin above the last row",
  ).toBeLessThanOrEqual(rowCount - TAIL_MARGIN_ROWS);
  return view;
}

async function park(page: Page, position: ParkPosition): Promise<AtIntent> {
  let view =
    position === "cold"
      ? await parkOnPlaceholderRow(page)
      : await parkNearTail(page);
  if (position === "hydrated near the tail") {
    // The preceding wheel may have parked on a placeholder. Take the
    // reading point on the loaded text before probing a no-motion wheel.
    await wheel(page, [-60], 0);
    view = await restHydrated(page);
  }
  const intent = intentOf(view);
  if (intent.kind !== "at") throw new Error("the reader is not parked");
  return intent;
}

/** Counts painted frames that follow the tail and how far `messageId` strays
 *  from `offset`; a frame where the row is not mounted counts only as
 *  unmounted. */
async function watchFollow(
  page: Page,
  messageId: string,
  offset: number,
): Promise<() => Promise<FollowWatch>> {
  await page.evaluate(
    ({ id, wanted }) => {
      const watch = { followingFrames: 0, maxDrift: 0, unmountedFrames: 0 };
      let running = true;
      const tick = (): void => {
        if (!running) return;
        const probe = window.__chatScrollProbe;
        if (probe.mode() === "following-end") watch.followingFrames += 1;
        const top = probe.rowTop(id);
        if (top === null) watch.unmountedFrames += 1;
        else watch.maxDrift = Math.max(watch.maxDrift, Math.abs(top - wanted));
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      Reflect.set(window, "__followWatchStop", () => {
        running = false;
        return watch;
      });
    },
    { id: messageId, wanted: offset },
  );
  return async () => {
    const result = await page.evaluate(() => {
      const stop: unknown = Reflect.get(window, "__followWatchStop");
      if (typeof stop !== "function") return null;
      const watch: unknown = Reflect.apply(stop, window, []);
      if (typeof watch !== "object" || watch === null) return null;
      return {
        followingFrames: Number(Reflect.get(watch, "followingFrames")),
        maxDrift: Number(Reflect.get(watch, "maxDrift")),
        unmountedFrames: Number(Reflect.get(watch, "unmountedFrames")),
      };
    });
    if (result === null) throw new Error("no follow watch was running");
    return result;
  };
}

async function expectRecovered(
  page: Page,
  epoch: number,
  timeout: number,
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const state = window.__chatScrollProbe.windowState();
          return state === null
            ? null
            : {
                epoch: state.epoch,
                invalidated: state.invalidated,
                skeletonComplete: state.skeletonComplete,
              };
        }),
      { message: `the window recovers at epoch ${String(epoch)}`, timeout },
    )
    .toEqual({ epoch, invalidated: false, skeletonComplete: true });
}

type AtRestCheck = (
  page: Page,
  intent: AtIntent,
  label: string,
) => Promise<unknown>;

interface ParkedCase {
  readonly position: ParkPosition;
  readonly label: string;
  /** Appended to the fixture URL. */
  readonly query: string;
  readonly events: (page: Page) => Promise<void>;
  readonly assertsNoFollow: boolean;
  /** The at-rest claim about the reading row, or `null` to make none. */
  readonly check: AtRestCheck | null;
}

/** Parks, takes the intent, and runs `events` under a follow watch; then
 *  makes the case's claims. */
async function parkedCase(page: Page, options: ParkedCase): Promise<void> {
  await openAtRest(page, options.query);
  const intent = await park(page, options.position);
  const label = options.label;
  await withTimeline(page, async () => {
    const stopWatch = await watchFollow(page, intent.messageId, intent.offset);
    await options.events(page);
    const watch = await stopWatch();
    test.info().annotations.push({
      type: `${label} follow watch`,
      description: JSON.stringify(watch),
    });
    if (options.assertsNoFollow) {
      expect(
        watch.followingFrames,
        `${label}: frames the reader spent following the tail (max drift ${watch.maxDrift.toFixed(1)}px, ${String(watch.unmountedFrames)} unmounted frames)`,
      ).toBe(0);
    }
    if (options.check !== null) await options.check(page, intent, label);
  });
}

const POSITIONS: readonly ParkPosition[] = ["cold", "near the tail"];

test.describe("R1: a reader parked through a re-index", () => {
  for (const position of POSITIONS) {
    test(`a bare re-index holds the reading row (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R1 ${position} a bare re-index`,
        query: "",
        assertsNoFollow: true,
        check: expectAtRest,
        events: async () => {
          await page.evaluate(() => window.__chatScrollProbe.reindex());
          await expectRecovered(page, 2, 8_000);
          await nextFrames(page, 30);
        },
      });
    });

    test(`a turn another agent starts holds the reading row (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R1 ${position} a turn another agent starts`,
        query: "",
        assertsNoFollow: true,
        check: expectAtRest,
        events: async () => {
          await page.evaluate(() =>
            window.__chatScrollProbe.startForeignTurn(),
          );
          await expectRecovered(page, 2, 8_000);
          await page.evaluate(() =>
            window.__chatScrollProbe.startParagraphStream(100),
          );
          await nextFrames(page, 60);
          await page.evaluate(() => window.__chatScrollProbe.stopStream());
          await page.evaluate(() =>
            window.__chatScrollProbe.finishTurnReindexed(),
          );
          await expectRecovered(page, 3, 8_000);
          await nextFrames(page, 30);
        },
      });
    });

    test(`a re-index whose resnapshot is slow holds the reading row (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R1 ${position} a slow resnapshot`,
        query: "",
        assertsNoFollow: true,
        check: expectAtRest,
        events: async () => {
          await page.evaluate(() => window.__chatScrollProbe.holdResnapshots());
          await page.evaluate(() => window.__chatScrollProbe.reindex());
          await expect
            .poll(
              () =>
                page.evaluate(
                  () => window.__chatScrollProbe.windowState()?.invalidated,
                ),
              { message: "the window is voided", timeout: 8_000 },
            )
            .toBe(true);
          await nextFrames(page, 60);
          await page.evaluate(() =>
            window.__chatScrollProbe.releaseResnapshots(),
          );
          await expectRecovered(page, 2, 8_000);
          await nextFrames(page, 30);
        },
      });
    });

    test(`a re-index whose index streams back slowly holds the reading row (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R1 ${position} a slow index stream`,
        query: "&skeletonChunkMs=80",
        assertsNoFollow: true,
        check: expectAtRest,
        events: async () => {
          await page.evaluate(() => window.__chatScrollProbe.reindex());
          await expectRecovered(page, 2, 15_000);
          await nextFrames(page, 30);
        },
      });
    });
  }
});

async function setPane(
  page: Page,
  width: number,
  height: number,
  frames: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  await nextFrames(page, frames);
}

async function hideAndShow(
  page: Page,
  kind: "intact" | "collapse",
): Promise<void> {
  await page.evaluate((how) => window.__chatScrollProbe.hide(how), kind);
  await nextFrames(page, 20);
  await page.evaluate(() => window.__chatScrollProbe.show());
  await nextFrames(page, 40);
}

async function turnRunning(page: Page): Promise<void> {
  await page.evaluate(() => window.__chatScrollProbe.startForeignTurn());
  await expectRecovered(page, 2, 8_000);
  await startStream(page);
}

async function startStream(page: Page): Promise<void> {
  await page.evaluate(() => window.__chatScrollProbe.startParagraphStream(100));
  await nextFrames(page, 20);
}

async function turnEnds(page: Page): Promise<void> {
  await page.evaluate(() => window.__chatScrollProbe.stopStream());
  await page.evaluate(() => window.__chatScrollProbe.finishTurnReindexed());
  await expectRecovered(page, 3, 8_000);
  await nextFrames(page, 30);
}

async function narrowWhileIndexIsVoid(page: Page): Promise<void> {
  await page.evaluate(() => window.__chatScrollProbe.holdResnapshots());
  await page.evaluate(() => window.__chatScrollProbe.startForeignTurn());
  await expect
    .poll(
      () =>
        page.evaluate(
          () => window.__chatScrollProbe.windowState()?.invalidated,
        ),
      { message: "the window is voided", timeout: 8_000 },
    )
    .toBe(true);
  await setPane(page, 600, 700, 40);
  await page.evaluate(() => window.__chatScrollProbe.releaseResnapshots());
  await expectRecovered(page, 2, 8_000);
  await startStream(page);
}

async function narrowThroughVoidIndex(page: Page): Promise<void> {
  await narrowWhileIndexIsVoid(page);
  await turnEnds(page);
}

/** A wheel of a few hundredths of a pixel: the browser carries the fraction
 *  over to the next wheel and moves the view not at all. */
async function wheelThatMovesNothing(page: Page): Promise<void> {
  const scrollTop = (): Promise<number | null> =>
    page.evaluate(() => window.__chatScrollProbe.geometry()?.scrollTop ?? null);
  const before = await scrollTop();
  await wheel(page, [0.04], 0);
  await nextFrames(page, 2);
  expect(await scrollTop(), "the wheel moved the view").toBe(before);
}

interface ReadingParagraph {
  readonly messageId: string;
  readonly text: string;
  readonly top: number;
}

/** Find the paragraph crossing the reading line, or that same text after reflow. */
function readingParagraph(
  page: Page,
  saved: ReadingParagraph | null,
): Promise<ReadingParagraph | null> {
  return page.evaluate((target) => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    const messageId =
      target?.messageId ?? window.__chatScrollProbe.readingRow()?.messageId;
    if (node === null || messageId === null || messageId === undefined)
      return null;
    const top = node.getBoundingClientRect().top;
    const row = node.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(messageId)}"]`,
    );
    for (const paragraph of row?.querySelectorAll<HTMLElement>("p, li") ?? []) {
      const rect = paragraph.getBoundingClientRect();
      if (
        target === null
          ? rect.top <= top && rect.bottom > top
          : paragraph.textContent === target.text
      ) {
        return { messageId, text: paragraph.textContent, top: rect.top - top };
      }
    }
    return null;
  }, saved);
}

async function expectStillAway(
  page: Page,
  intent: AtIntent,
  label: string,
): Promise<void> {
  const view = await settle(page, 12);
  const rowTop = await page.evaluate(
    (id) => window.__chatScrollProbe.rowTop(id),
    intent.messageId,
  );
  const broken: string[] = [];
  if (view.mode !== "free-scrolling") broken.push("mode is not free-scrolling");
  if (!view.pill) broken.push("pill is not shown");
  if (view.fromEnd <= 1) broken.push("the reader is at the tail");
  // A reading row taller than the pane has its top far above it, so the row
  // the reading line crosses is the test, not where that row starts.
  if (view.reading?.messageId !== intent.messageId) {
    broken.push(
      `the reading row is ${String(view.reading?.messageId)}, the reader left ${intent.messageId}`,
    );
  }
  expect(
    broken,
    `${label}: scrollTop ${view.scrollTop.toFixed(1)}, fromEnd ${view.fromEnd.toFixed(1)}, mode ${String(view.mode)}, pill ${String(view.pill)}, rowTop ${String(rowTop)}`,
  ).toEqual([]);
}

async function narrowAndWidenBack(page: Page): Promise<void> {
  await runningTurn(page, async (p) => {
    await setPane(p, 600, 700, 20);
    await setPane(p, 900, 700, 40);
  });
}

async function runningTurn(
  page: Page,
  middle: (page: Page) => Promise<void>,
): Promise<void> {
  await turnRunning(page);
  await middle(page);
  await turnEnds(page);
}

test.describe("R2: a reader parked while the pane changes under a running turn", () => {
  for (const position of POSITIONS) {
    test(`the pane narrows (${position})`, async ({ page }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane narrows`,
        query: "",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => setPane(q, 600, 700, 40)),
        check: expectStillAway,
      });
    });

    test(`the pane narrows and widens back: never follows the tail (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane narrows and widens back`,
        query: "",
        assertsNoFollow: true,
        events: narrowAndWidenBack,
        check: null,
      });
    });

    test(`the pane narrows and widens back: the reading row is held (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane narrows and widens back`,
        query: "",
        assertsNoFollow: false,
        events: narrowAndWidenBack,
        check: expectAtRest,
      });
    });

    test(`the pane gets shorter (${position})`, async ({ page }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane gets shorter`,
        query: "",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => setPane(q, 900, 450, 40)),
        check: expectStillAway,
      });
    });

    test(`the pane is hidden and shown, collapse (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane is hidden and shown (collapse)`,
        query: "",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => hideAndShow(q, "collapse")),
        check: expectAtRest,
      });
    });

    test(`the pane is hidden and shown, intact (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane is hidden and shown (intact)`,
        query: "",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => hideAndShow(q, "intact")),
        check: expectAtRest,
      });
    });

    test(`the pane narrows while the index is void: never follows the tail (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane narrows while the index is void`,
        query: "",
        assertsNoFollow: true,
        events: narrowThroughVoidIndex,
        check: null,
      });
    });

    test(`the pane narrows while the index is void: the reading row is held (${position})`, async ({
      page,
    }) => {
      await parkedCase(page, {
        position,
        label: `R2 ${position} the pane narrows while the index is void`,
        query: "",
        assertsNoFollow: false,
        events: narrowThroughVoidIndex,
        check: expectStillAway,
      });
    });
  }

  // A wheel that moves nothing leaves the reader where they are, so it leaves
  // their anchor in force for the narrow that follows.
  test("a wheel that moves nothing, then the pane narrows while the index is void: the reading row is held (near the tail)", async ({
    page,
  }) => {
    let paragraph: ReadingParagraph | null = null;
    await parkedCase(page, {
      position: "hydrated near the tail",
      label:
        "R2 near the tail a wheel that moves nothing, then the pane narrows while the index is void",
      query: "",
      assertsNoFollow: true,
      events: async (p) => {
        paragraph = await readingParagraph(p, null);
        await wheelThatMovesNothing(p);
        await narrowThroughVoidIndex(p);
      },
      check: async (p, intent, label) => {
        await expectStillAway(p, intent, label);
        // Narrowing wraps preceding paragraphs. The start of the row can
        // move even while the exact paragraph being read stays put.
        if (paragraph === null) {
          await expectAtRest(p, intent, label);
          return;
        }
        expect(paragraph.messageId).toBe(intent.messageId);
        const after = await readingParagraph(p, paragraph);
        if (after === null)
          throw new Error(`${label}: reading paragraph disappeared`);
        expect(
          Math.abs(after.top - paragraph.top),
          `${label}: reading paragraph drift`,
        ).toBeLessThanOrEqual(2);
      },
    });
  });

  test("the reader stays on the same row when a turn above disappears while collapsed", async ({
    page,
  }) => {
    await parkedCase(page, {
      position: "near the tail",
      label: "a turn above the reader disappears during collapse",
      query: "",
      assertsNoFollow: true,
      events: async (p) => {
        const before = await readingOrdinal(p);
        if (before === null || before < 2) throw new Error("no earlier turn");
        await p.evaluate(() => window.__chatScrollProbe.hide("collapse"));
        await nextFrames(p, 10);
        await p.evaluate(() => window.__chatScrollProbe.dropTurn(0));
        await nextFrames(p, 10);
        await p.evaluate(() => window.__chatScrollProbe.show());
        await expectRecovered(p, 2, 8_000);
        await restHydrated(p);
        expect(await readingOrdinal(p)).toBe(before - 2);
      },
      check: expectAtRest,
    });
  });

  test("the pane narrows and widens back with no turn running (near the tail)", async ({
    page,
  }) => {
    await parkedCase(page, {
      position: "near the tail",
      label: "R2 near the tail the pane narrows and widens back, no turn",
      query: "",
      assertsNoFollow: true,
      events: async (p) => {
        await setPane(p, 600, 700, 20);
        await setPane(p, 900, 700, 40);
      },
      check: expectAtRest,
    });
  });
});

/** How much of the parked row's end stays in view, inside the (1, 4) asserted. */
const SLIVER_PX = 2.5;

/** Real wheels from the tail to `messageId`'s placeholder, seated so that only
 *  its last `SLIVER_PX` are in view. Ranges must be held. */
async function wheelToPlaceholderEnd(
  page: Page,
  messageId: string,
): Promise<void> {
  const read = () =>
    page.evaluate((id) => {
      const probe = window.__chatScrollProbe;
      const reading = probe.readingRow()?.messageId ?? null;
      return {
        top: probe.rowTop(id),
        row: probe.rowHeight?.(id) ?? null,
        ordinal: probe.ordinalOf(id),
        readingOrdinal: reading === null ? null : probe.ordinalOf(reading),
      };
    }, messageId);

  await pointAtTranscript(page);
  let at = await read();
  // Long steps while far away, short ones once close enough not to overshoot.
  for (let step = 0; step < MAX_WHEEL_STEPS && at.top === null; step += 1) {
    if (at.ordinal === null || at.readingOrdinal === null)
      throw new Error(`no ordinal on the way to ${messageId}`);
    const rows = at.readingOrdinal - at.ordinal;
    let size = 300;
    if (Math.abs(rows) > 38) size = 6000;
    else if (Math.abs(rows) > 6) size = 1500;
    await wheel(page, [-Math.sign(rows) * size], 0);
    await nextFrames(page, 2);
    at = await read();
  }
  // One wheel by the measured error; a second takes up any re-measurement.
  for (let step = 0; step < 2; step += 1) {
    await settle(page, 4);
    at = await read();
    if (at.top === null || at.row === null)
      throw new Error(`${messageId} is not mounted`);
    const error = at.top + at.row.height - SLIVER_PX;
    if (Math.abs(error) <= 1) return;
    await wheel(page, [error], 0);
    await nextFrames(page, 2);
  }
}

/** The part of `messageId`'s row below the top of the pane, and its state. */
async function rowEnd(
  page: Page,
  messageId: string,
): Promise<{ readonly visible: number; readonly placeholder: boolean }> {
  const end = await page.evaluate((id) => {
    const probe = window.__chatScrollProbe;
    const top = probe.rowTop(id);
    const row = probe.rowHeight?.(id) ?? null;
    return top === null || row === null
      ? null
      : { visible: top + row.height, placeholder: row.placeholder };
  }, messageId);
  if (end === null) throw new Error(`${messageId} is not mounted`);
  return end;
}

test("R2: a row read by its last pixels, hydrated in place, is held through a narrow and widen", async ({
  page,
}) => {
  const messageId = "assistant:turn-25";
  // With 42 turns the snapshot starts at ordinal 71. The first held range
  // (51–70) loads this reply and the rows below it together. Wheeling through
  // a longer history can fill the request slots before reaching the reply,
  // so its neighbors can resize in a separate pass and move the reading edge.
  await openAtRest(page, "&turns=42");
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  await wheelToPlaceholderEnd(page, messageId);

  const parked = await settle(page, 12);
  expect(parked.reading?.messageId).toBe(messageId);
  const cold = await rowEnd(page, messageId);
  expect(cold.placeholder, "parked on the placeholder").toBe(true);
  expect(cold.visible).toBeGreaterThan(1);
  expect(cold.visible).toBeLessThan(4);

  // No wheel from here on: the row hydrates under a reader who is not moving.
  await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  const landed = await restHydrated(page);
  const warm = await rowEnd(page, messageId);
  expect(warm.placeholder, "the parked row hydrated").toBe(false);
  expect(warm.visible).toBeGreaterThan(1);
  expect(warm.visible).toBeLessThan(4);
  expect(landed.reading?.messageId).toBe(messageId);
  const intent = intentOf(landed);

  await withTimeline(page, async () => {
    await narrowAndWidenBack(page);
    await expectAtRest(
      page,
      intent,
      "R2 hydrated by its end, narrow then wide",
    );
  });
});

// Keep resizing below the reader through the hide. A growing reply changes
// the scroll extent, while two rows trading height leave the extent fixed.
async function resizeBelowReader(page: Page, growing: boolean) {
  return page.evaluateHandle((grow) => {
    let frames = 0;
    const resize = (): void => {
      if (!window.__chatScrollProbe.geometry()?.clientHeight) return;
      const first = document.querySelector<HTMLElement>(
        '[data-row-key][data-message-id="message-54"]',
      );
      const second = document.querySelector<HTMLElement>(
        '[data-row-key][data-message-id="message-56"]',
      );
      if (first && second) {
        frames += 1;
        const alternating = frames % 2 === 0 ? 2 : -2;
        const delta = grow ? frames * 2 : alternating;
        first.style.setProperty(
          "height",
          `${String(88 + delta)}px`,
          "important",
        );
        if (!grow)
          second.style.setProperty(
            "height",
            `${String(88 - delta)}px`,
            "important",
          );
      }
      requestAnimationFrame(resize);
    };
    requestAnimationFrame(resize);
    return () => frames;
  }, growing);
}

async function pressTranscript(
  page: Page,
  contact: "scrollbar" | "touch",
): Promise<() => Promise<void>> {
  const cdp =
    contact === "touch" ? await page.context().newCDPSession(page) : null;
  if (cdp)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: 180, y: 350 }],
    });
  else await page.mouse.down();
  return async () => {
    if (cdp) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
    } else await page.mouse.up();
  };
}

// Hide without giving a release-time measurement a chance to run.
async function hideAtRelease(
  page: Page,
  release: () => Promise<void>,
  stillPressed: boolean,
): Promise<void> {
  if (!stillPressed) await release();
  await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
  if (stillPressed) await release();
  await nextFrames(page, 20);
  await page.evaluate(() => window.__chatScrollProbe.show());
  await nextFrames(page, 40);
}

async function revealIntact(
  page: Page,
  hiddenLoad: boolean,
  parked: ChatScrollView,
  rowTop: () => Promise<number | null>,
): Promise<void> {
  await nextFrames(page, 12);
  await page.evaluate(() => window.__chatScrollProbe.hide("intact"));
  if (hiddenLoad)
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  await nextFrames(page, hiddenLoad ? 24 : 6);
  await page.evaluate(() => window.__chatScrollProbe.show());
  await nextFrames(page, 10);
  if (!hiddenLoad) {
    expect(await rowTop()).toBe(-20);
    expect((await readView(page)).scrollTop).toBe(parked.scrollTop);
  }
}

// Keep the scroll position fixed so no scroll event can repair a stale save.
// The row at the 49px reading line starts at -20. It moves to -9 in one
// pass or to +16 then +28 in two passes. Track it by id even when the
// preceding row is visible.
for (const contact of ["scrollbar", "touch"] as const) {
  test.describe(contact, () => {
    test.use({ hasTouch: contact === "touch" });
    for (const passes of [
      "one size pass",
      "hide while pressed",
      "hide on release",
      "two size passes",
      "a growing reply",
      "load after intact reveal",
      "load while hidden",
      "alternating heights",
    ]) {
      const intact =
        passes === "load after intact reveal" || passes === "load while hidden";
      const twoPasses = passes === "two size passes";
      // In two passes, grow message-50 by 108px to put turn-25 at the top.
      // Trading 12px between turn-25 and message-52 then leaves both possible
      // list anchors (turn-25 and turn-26) in place when the lock expires.
      const heights = twoPasses
        ? { message50: 196, turn25: 16, message52: 52 }
        : { message50: 88, turn25: 99, message52: 77 };
      const hydratedTop = twoPasses ? 16 : -9;
      const growing = passes === "a growing reply";
      const resizing = growing || passes === "alternating heights";
      const hiddenLoad = passes === "load while hidden";
      const earlyHide = passes.startsWith("hide ");
      const title =
        intact || earlyHide ? passes : `held through hydration with ${passes}`;
      test(`${title}, then collapse`, async ({ page }) => {
        await openAtRest(page, "&turns=42");
        if (contact === "touch") await setPane(page, 360, 700, 20);
        await page.evaluate(() => window.__chatScrollProbe.holdRanges());
        // Send the press to the scroll node itself, as a scrollbar drag does.
        await page.addStyleTag({
          content: `
          [data-testid="chat-messages-scroll"] * { pointer-events: none !important }
          [data-testid="chat-transcript-placeholder-row"], [data-row-key] {
            height: 88px !important; padding: 0 !important; overflow: hidden;
          }
          [data-row-key][data-message-id="message-50"] { height: ${heights.message50}px !important }
          [data-row-key][data-message-id="assistant:turn-25"] { height: ${heights.turn25}px !important }
          [data-row-key][data-message-id="message-52"] { height: ${heights.message52}px !important }
        `,
        });
        const id = "message-52";
        const rowTop = () =>
          page.evaluate((key) => window.__chatScrollProbe.rowTop(key), id);
        await wheelToPlaceholderEnd(page, id);
        await settle(page, 10);
        const release = await pressTranscript(page, contact);
        await page.getByTestId("chat-messages-scroll").evaluate((node, key) => {
          const top = window.__chatScrollProbe.rowTop(key);
          if (top === null) throw new Error("reading row missing");
          node.scrollTop += top + 20;
        }, id);
        const parked = await settle(page, 10);
        expect(await rowTop()).toBe(-20);
        expect(
          await page.evaluate(
            (key) => window.__chatScrollProbe.isPlaceholder(key),
            id,
          ),
        ).toBe(true);
        if (intact) {
          await release();
          await revealIntact(page, hiddenLoad, parked, rowTop);
        }
        const frames = resizing ? await resizeBelowReader(page, growing) : null;
        if (!hiddenLoad)
          await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
        if (frames) {
          await page.waitForFunction((count) => count() >= 12, frames);
        } else await restHydrated(page);
        if (!hiddenLoad) expect(await rowTop()).toBe(hydratedTop);

        if (twoPasses) {
          await page.addStyleTag({
            content: `
            [data-row-key][data-message-id="assistant:turn-25"] { height: 28px !important }
            [data-row-key][data-message-id="message-52"] { height: 40px !important }
          `,
          });
          await nextFrames(page, 12);
          expect(await rowTop()).toBe(28);
        }
        const measured = await rowTop();
        // When the row loads while hidden the list can compensate before
        // reveal. Keep whichever offset the reader actually sees on return.
        if (hiddenLoad) expect([-20, -9]).toContain(measured);
        if (earlyHide) {
          expect((await readView(page)).scrollTop).toBe(parked.scrollTop);
          await hideAtRelease(page, release, passes === "hide while pressed");
        } else {
          if (!intact) await release();
          await nextFrames(page, 24);
          const released = frames
            ? await readView(page)
            : await settle(page, 4);
          if (frames)
            expect(
              await frames.evaluate((count) => count()),
            ).toBeGreaterThanOrEqual(36);
          expect(released.scrollTop).toBe(
            parked.scrollTop + (hiddenLoad && measured === -20 ? 11 : 0),
          );
          if (growing)
            expect(released.scrollHeight).toBeGreaterThan(parked.scrollHeight);
          else expect(released.scrollHeight).toBe(parked.scrollHeight);
          expect(await rowTop()).toBe(measured);
          await hideAndShow(page, "collapse");
        }
        await restHydrated(page);
        expect(await rowTop()).toBe(measured);
        expect(
          await page.evaluate(() => window.__chatScrollProbe.saved()),
        ).toMatchObject({ anchorMessageId: id, offset: measured });
      });
    }
  });
}
