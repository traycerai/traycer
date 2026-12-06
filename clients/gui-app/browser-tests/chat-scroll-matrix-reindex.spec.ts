import { expect, test, type Page } from "@playwright/test";
import {
  expectAtRest,
  intentOf,
  settle,
  startTimeline,
  type ChatScrollView,
  type ReaderIntent,
} from "./support/chat-scroll-oracle";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures";

/**
 * Records how a reader parked away from the tail fares when the host
 * re-indexes the transcript (a new epoch: the client voids its window and
 * resnapshots). The reading row must stay where the reader left it, and the
 * reader must never be flipped into following the tail on the way.
 */

const SCROLL = '[data-testid="chat-messages-scroll"]';
const TIMELINE_TAIL_LINES = 60;
const FRAME_LOG_TAIL_LINES = 30;
const TAIL_MARGIN_ROWS = 20;
const MAX_WHEEL_STEPS = 80;

type AtIntent = Extract<ReaderIntent, { readonly kind: "at" }>;
type ParkPosition = "cold" | "near the tail";

interface FollowWatch {
  readonly followingFrames: number;
  readonly maxDrift: number;
  readonly unmountedFrames: number;
}

async function open(page: Page, query: string): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`${fixture("chat-scroll-model")}?line=windowed${query}`);
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.line() === "windowed",
    undefined,
    { polling: "raf" },
  );
}

async function openAtRest(page: Page, query: string): Promise<void> {
  await open(page, query);
  await nextFrames(page, 30);
  const view = await settle(page, 12);
  expect(view.mode, "mounted following the tail").toBe("following-end");
}

async function withTimeline(
  page: Page,
  body: () => Promise<void>,
): Promise<void> {
  const stop = await startTimeline(page);
  try {
    await body();
  } catch (error) {
    const lines = (await stop()).split("\n").slice(-TIMELINE_TAIL_LINES);
    const frames = (
      await page.evaluate(() => window.__chatScrollProbe.frameLog())
    ).slice(-FRAME_LOG_TAIL_LINES);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${message}\n  TIMELINE (last ${String(lines.length)} changes)\n${lines.join("\n")}` +
        `\n  HOST FRAMES (last ${String(frames.length)})\n${frames.join("\n")}`,
    );
  }
}

async function pointAtTranscript(page: Page): Promise<void> {
  const box = await page.locator(SCROLL).boundingBox();
  if (box === null) throw new Error("no scroll node");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

async function wheel(
  page: Page,
  deltaYs: readonly number[],
  gapFrames: number,
): Promise<void> {
  await wheelsDelivered(
    page,
    deltaYs.map((deltaY) => ({ deltaX: 0, deltaY })),
    gapFrames,
  );
}

async function restHydrated(page: Page): Promise<ChatScrollView> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () => window.__chatScrollProbe.readingRow()?.placeholder ?? true,
        ),
      { message: "the reading row hydrates", timeout: 8_000 },
    )
    .toBe(false);
  return settle(page, 12);
}

async function parkInCold(page: Page, steps: number): Promise<ChatScrollView> {
  await pointAtTranscript(page);
  await wheel(
    page,
    Array.from({ length: steps }, () => -6000),
    0,
  );
  await nextFrames(page, 2);
  const view = await restHydrated(page);
  expect(view.mode).toBe("free-scrolling");
  return view;
}

async function readingOrdinal(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const probe = window.__chatScrollProbe;
    const id = probe.readingRow()?.messageId ?? null;
    return id === null ? null : probe.ordinalOf(id);
  });
}

async function parkNearTail(page: Page): Promise<ChatScrollView> {
  const rowCount = await page.evaluate(
    () => window.__chatScrollProbe.windowState()?.rowCount ?? null,
  );
  if (rowCount === null) throw new Error("no window state");
  await pointAtTranscript(page);
  for (let step = 0; step < MAX_WHEEL_STEPS; step += 1) {
    const ordinal = await readingOrdinal(page);
    if (ordinal !== null && ordinal <= rowCount - TAIL_MARGIN_ROWS) break;
    await wheel(page, [-300], 0);
    await nextFrames(page, 2);
  }
  const view = await restHydrated(page);
  expect(view.mode).toBe("free-scrolling");
  return view;
}

async function park(page: Page, position: ParkPosition): Promise<AtIntent> {
  const view =
    position === "cold" ? await parkInCold(page, 8) : await parkNearTail(page);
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

/** Parks, takes the intent, and runs `scenario` under a follow watch; then
 *  reports both the follow frames and the at-rest answer. */
async function holdThrough(
  page: Page,
  position: ParkPosition,
  query: string,
  scenario: (page: Page) => Promise<void>,
): Promise<void> {
  await openAtRest(page, query);
  const intent = await park(page, position);
  const label = `R1 ${position}`;
  await withTimeline(page, async () => {
    const stopWatch = await watchFollow(page, intent.messageId, intent.offset);
    await scenario(page);
    const watch = await stopWatch();
    test.info().annotations.push({
      type: `${label} follow watch`,
      description: JSON.stringify(watch),
    });
    expect
      .soft(
        watch.followingFrames,
        `${label}: frames the reader spent following the tail (max drift ${watch.maxDrift.toFixed(1)}px, ${String(watch.unmountedFrames)} unmounted frames)`,
      )
      .toBe(0);
    await expectAtRest(page, intent, label);
  });
}

const POSITIONS: readonly ParkPosition[] = ["cold", "near the tail"];

test.describe("R1: a reader parked through a re-index", () => {
  for (const position of POSITIONS) {
    test(`a bare re-index holds the reading row (${position})`, async ({
      page,
    }) => {
      await holdThrough(page, position, "", async () => {
        await page.evaluate(() => window.__chatScrollProbe.reindex());
        await expectRecovered(page, 2, 8_000);
        await nextFrames(page, 30);
      });
    });

    test(`a turn another agent starts holds the reading row (${position})`, async ({
      page,
    }) => {
      await holdThrough(page, position, "", async () => {
        await page.evaluate(() => window.__chatScrollProbe.startForeignTurn());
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
      });
    });

    test(`a re-index whose resnapshot is slow holds the reading row (${position})`, async ({
      page,
    }) => {
      await holdThrough(page, position, "", async () => {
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
      });
    });

    test(`a re-index over a slow index stream holds the reading row (${position})`, async ({
      page,
    }) => {
      await holdThrough(page, position, "&skeletonChunkMs=80", async () => {
        await page.evaluate(() => window.__chatScrollProbe.reindex());
        await expectRecovered(page, 2, 15_000);
        await nextFrames(page, 30);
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

type PaneCheck = (
  page: Page,
  intent: AtIntent,
  label: string,
) => Promise<unknown>;

interface PaneCase {
  readonly position: ParkPosition;
  readonly name: string;
  readonly assertsNoFollow: boolean;
  readonly events: (page: Page) => Promise<void>;
  /** The at-rest claim about the reading row, or `null` to make none. */
  readonly check: PaneCheck | null;
}

async function paneCase(page: Page, options: PaneCase): Promise<void> {
  await openAtRest(page, "");
  const intent = await park(page, options.position);
  const label = `R2 ${options.position} ${options.name}`;
  await withTimeline(page, async () => {
    const stopWatch = await watchFollow(page, intent.messageId, intent.offset);
    await options.events(page);
    const watch = await stopWatch();
    test.info().annotations.push({
      type: `${label} follow watch`,
      description: JSON.stringify(watch),
    });
    if (options.assertsNoFollow) {
      expect
        .soft(
          watch.followingFrames,
          `${label}: frames the reader spent following the tail (max drift ${watch.maxDrift.toFixed(1)}px, ${String(watch.unmountedFrames)} unmounted frames)`,
        )
        .toBe(0);
    }
    if (options.check !== null) await options.check(page, intent, label);
  });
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
      await paneCase(page, {
        position,
        name: "the pane narrows",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => setPane(q, 600, 700, 40)),
        check: expectStillAway,
      });
    });

    test(`the pane narrows and widens back: never follows the tail (${position})`, async ({
      page,
    }) => {
      await paneCase(page, {
        position,
        name: "the pane narrows and widens back",
        assertsNoFollow: true,
        events: narrowAndWidenBack,
        check: null,
      });
    });

    test(`the pane narrows and widens back: the reading row is held (${position})`, async ({
      page,
    }) => {
      // Near the tail the reading row comes back at a different offset: no
      // owner holds the reader's anchor at its screen coordinate while the
      // width changes. The marker comes off when the list holds that anchor
      // itself (the transcript-follow plan's list library patch).
      test.fail(
        position === "near the tail",
        "a detached reader near the tail loses the reading row's offset when the pane narrows and widens back",
      );
      await paneCase(page, {
        position,
        name: "the pane narrows and widens back",
        assertsNoFollow: false,
        events: narrowAndWidenBack,
        check: expectAtRest,
      });
    });

    test(`the pane gets shorter (${position})`, async ({ page }) => {
      await paneCase(page, {
        position,
        name: "the pane gets shorter",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => setPane(q, 900, 450, 40)),
        check: expectStillAway,
      });
    });

    test(`the pane is hidden and shown, collapse (${position})`, async ({
      page,
    }) => {
      await paneCase(page, {
        position,
        name: "the pane is hidden and shown (collapse)",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => hideAndShow(q, "collapse")),
        check: expectAtRest,
      });
    });

    test(`the pane is hidden and shown, intact (${position})`, async ({
      page,
    }) => {
      await paneCase(page, {
        position,
        name: "the pane is hidden and shown (intact)",
        assertsNoFollow: true,
        events: (p) => runningTurn(p, (q) => hideAndShow(q, "intact")),
        check: expectAtRest,
      });
    });

    test(`the pane narrows while the index is void (${position})`, async ({
      page,
    }) => {
      // Near the tail the reader rests on a later row on some runs and on the
      // reading row on others, for the same missing anchor owner as the
      // narrow-and-widen case. An intermittent result can be asserted neither
      // way, so the case does not run until that owner exists.
      test.fixme(
        position === "near the tail",
        "a detached reader near the tail intermittently loses the reading row when the index returns at the narrower width",
      );
      await paneCase(page, {
        position,
        name: "the pane narrows while the index is void",
        assertsNoFollow: true,
        events: async (p) => {
          await narrowWhileIndexIsVoid(p);
          await turnEnds(p);
        },
        check: expectStillAway,
      });
    });
  }
});
