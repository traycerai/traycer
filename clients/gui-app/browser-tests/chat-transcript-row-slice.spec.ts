import { expect, test, type Page } from "@playwright/test";
import {
  expectPositionKept,
  readView,
  settle,
  STRICT_BOTTOM_PX,
  type ChatScrollView,
} from "./support/chat-scroll-oracle";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";

/**
 * The transcript list is given a bounded slice of the chat's rows
 * (`transcript-row-slice.ts`), so a chat taller than the browser's element
 * height cap still scrolls end to end. The fixture's `heightCap` is lowered so
 * a short chat is "taller than the cap".
 */

const SCROLL = '[data-testid="chat-messages-scroll"]';
const HEIGHT_CAP = 20_000;
const WALL_HEIGHT_CAP = 15_000;
/** About 18,750px of fixture content; still taller than the wall test's cap. */
const WALL_TURNS = 30;
/** About 50,000px of chat: well over the cap, and some ten slices from end to
 *  end. Every step of a walk costs frames, so more turns only add time. */
const TURNS = 80;
const FIRST_ROW = "message-0";
const WHEEL_STEP = 8_000;
const MAX_WHEEL_STEPS = 200;
const WHEEL_BATCH = 3;

/** Mounts the chat following its tail; resolves with the row the reading line
 *  crosses there, which is the row at the bottom of the chat. */
async function openMounted(
  page: Page,
  observeIntegrity: boolean,
  turns: number,
  heightCap: number,
): Promise<string> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&turns=${String(turns)}&heightCap=${String(heightCap)}${observeIntegrity ? "&sliceIntegrity=1" : ""}`,
  );
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.line() === "windowed",
    undefined,
    { polling: "raf" },
  );
  await nextFrames(page, 30);
  const view = await settle(page, 12);
  expect(view.mode, "mounted following the tail").toBe("following-end");
  const lastRow = view.reading?.messageId;
  if (lastRow === null || lastRow === undefined) throw new Error("no tail row");
  return lastRow;
}

async function pointAtTranscript(page: Page): Promise<void> {
  const centre = await centreOf(page.locator(SCROLL));
  await page.mouse.move(centre.x, centre.y);
}

/** Wheel in bursts, then sample after the delivered input has had three frames
 *  to move and update the transcript. Track the tallest sampled scroll node. */
async function wheelUntil(
  page: Page,
  deltaY: number,
  done: (view: ChatScrollView) => boolean,
): Promise<{ view: ChatScrollView; tallest: number }> {
  let view = await readView(page);
  let tallest = view.scrollHeight;
  for (
    let sent = 0;
    sent < MAX_WHEEL_STEPS && !done(view);
    sent += WHEEL_BATCH
  ) {
    const count = Math.min(WHEEL_BATCH, MAX_WHEEL_STEPS - sent);
    await wheelsDelivered(
      page,
      Array.from({ length: count }, () => ({ deltaX: 0, deltaY })),
      0,
    );
    await nextFrames(page, 3);
    view = await readView(page);
    tallest = Math.max(tallest, view.scrollHeight);
  }
  return { view, tallest };
}

const readingRowIs =
  (messageId: string) =>
  (view: ChatScrollView): boolean =>
    view.reading?.messageId === messageId;

const atBottom = (view: ChatScrollView): boolean =>
  view.fromEnd <= STRICT_BOTTOM_PX;

/** Wheels up until the slice no longer reaches the chat's last row. */
async function wheelIntoHistory(page: Page, rowId: string): Promise<void> {
  await pointAtTranscript(page);
  const { view } = await wheelUntil(page, -WHEEL_STEP, readingRowIs(rowId));
  expect(view.reading?.messageId, "reached the row").toBe(rowId);
}

async function expectAtLatest(page: Page, lastRow: string): Promise<void> {
  await expect
    .poll(async () => {
      const view = await readView(page);
      return {
        row: view.reading?.messageId,
        mode: view.mode,
        pill: view.pill,
        bottom: atBottom(view),
      };
    })
    .toEqual({
      row: lastRow,
      mode: "following-end",
      pill: false,
      bottom: true,
    });
}

async function watchSliceIntegrity(page: Page) {
  const stop = await page.evaluateHandle(() => {
    const watch = window.__chatScrollProbe.watchSliceIntegrity;
    if (!watch) throw new Error("slice integrity probe is unavailable");
    return watch();
  });
  return async (): Promise<void> => {
    const integrity = await stop.evaluate((read) => read());
    await stop.dispose();
    expect(integrity.frames).toBeGreaterThan(0);
    expect({
      emptyHydratedRows: integrity.emptyHydratedRows,
      followWithZeroRows: integrity.followWithZeroRows,
      followAwayFromEnd: integrity.followAwayFromEnd,
    }).toEqual({
      emptyHydratedRows: [],
      followWithZeroRows: [],
      followAwayFromEnd: [],
    });
  };
}

async function watchWallWalk(page: Page) {
  const observer = await page.evaluateHandle(() => {
    const probe = window.__chatScrollProbe;
    const { listHoldsLastRow } = probe;
    if (!listHoldsLastRow) throw new Error("slice probe is unavailable");
    let frames = 0;
    let maxScrollHeight = probe.geometry()?.scrollHeight ?? 0;
    let watchingDescent = false;
    const prematureFollow = new Set<string>();
    let frame = 0;
    const sample = (): void => {
      frames += 1;
      const geometry = probe.geometry();
      if (geometry !== null) {
        maxScrollHeight = Math.max(maxScrollHeight, geometry.scrollHeight);
        const reading = probe.readingRow();
        const mode = probe.mode();
        // Where in the last slice the chat may begin to follow is read as it
        // begins (`followAwayFromEnd`): in the frames after that, the rows
        // and the view can still be settling.
        const follows = mode === "following-end" && listHoldsLastRow();
        const pill = probe.pillShown();
        if (
          watchingDescent &&
          !follows &&
          (mode !== "free-scrolling" || !pill)
        ) {
          prematureFollow.add(
            `${String(reading?.messageId)} mode=${String(mode)} pill=${String(pill)}`,
          );
        }
      }
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    return {
      armDescent: (): void => {
        watchingDescent = true;
      },
      stop: () => {
        cancelAnimationFrame(frame);
        return {
          frames,
          maxScrollHeight,
          prematureFollow: [...prematureFollow],
        };
      },
    };
  });
  return {
    armDescent: async (): Promise<void> => {
      await observer.evaluate((read) => read.armDescent());
    },
    finish: async (): Promise<{
      frames: number;
      maxScrollHeight: number;
      prematureFollow: string[];
    }> => {
      const report = await observer.evaluate((read) => read.stop());
      await observer.dispose();
      return report;
    },
  };
}

test("the wall: the first row and the last row are both reachable by wheel", async ({
  page,
}) => {
  const lastRow = await openMounted(page, true, WALL_TURNS, WALL_HEIGHT_CAP);
  const checkSliceIntegrity = await watchSliceIntegrity(page);
  const mounted = await readView(page);
  const wallWalk = await watchWallWalk(page);
  await pointAtTranscript(page);

  const up = await wheelUntil(page, -WHEEL_STEP, readingRowIs(FIRST_ROW));
  expect(up.view.reading?.messageId, "wheeled up to the first row").toBe(
    FIRST_ROW,
  );
  expect(up.tallest, "the list never grew past the cap").toBeLessThanOrEqual(
    WALL_HEIGHT_CAP,
  );

  await wallWalk.armDescent();
  const down = await wheelUntil(
    page,
    WHEEL_STEP,
    (view) => atBottom(view) && readingRowIs(lastRow)(view),
  );
  const walk = await wallWalk.finish();
  await checkSliceIntegrity();
  expect(down.view.reading?.messageId, "wheeled down to the last row").toBe(
    lastRow,
  );
  expect(atBottom(down.view), "at the bottom").toBe(true);
  expect(down.tallest).toBeLessThanOrEqual(WALL_HEIGHT_CAP);
  expect(mounted.scrollHeight).toBeLessThan(WALL_HEIGHT_CAP);
  expect(walk.frames).toBeGreaterThan(0);
  expect(
    walk.maxScrollHeight,
    "the list never grew past the cap between samples",
  ).toBeLessThanOrEqual(WALL_HEIGHT_CAP);
  expect(
    walk.prematureFollow,
    "following or pill hidden before the chat's end",
  ).toEqual([]);
});

test("a reader at the bottom of a slice that is not the chat's tail is not made to follow", async ({
  page,
}) => {
  const lastRow = await openMounted(page, true, TURNS, HEIGHT_CAP);
  const checkSliceIntegrity = await watchSliceIntegrity(page);
  const rowWalk = await watchWallWalk(page);
  await wheelIntoHistory(page, FIRST_ROW);
  await settle(page, 12);

  // From the head, every view on the way down, a slice's bottom edge
  // included, is free-scrolling with the pill shown until the chat's last row.
  await rowWalk.armDescent();
  let walked = 0;
  const { view } = await wheelUntil(page, WHEEL_STEP / 4, (sample) => {
    const atChatEnd = readingRowIs(lastRow)(sample) && atBottom(sample);
    walked += 1;
    return atChatEnd;
  });
  const walk = await rowWalk.finish();
  await checkSliceIntegrity();
  expect(
    walk.prematureFollow,
    "following or pill hidden before the chat's end",
  ).toEqual([]);
  expect(walked, "the walk crossed several views").toBeGreaterThan(5);
  expect(view.reading?.messageId).toBe(lastRow);
});

test("End from deep in history goes to the latest and follows", async ({
  page,
}) => {
  const lastRow = await openMounted(page, false, TURNS, HEIGHT_CAP);
  await wheelIntoHistory(page, FIRST_ROW);
  await page.keyboard.press("End");
  await expectAtLatest(page, lastRow);
});

test("the Scroll to end pill goes to the latest and follows", async ({
  page,
}) => {
  const lastRow = await openMounted(page, false, TURNS, HEIGHT_CAP);
  await wheelIntoHistory(page, FIRST_ROW);
  const pill = page.locator('[aria-label="Scroll to end"]');
  await expect(pill).toBeVisible();
  await pill.click();
  await expectAtLatest(page, lastRow);
});

test("a turn pick of the first turn from the tail lands on it", async ({
  page,
}) => {
  await openMounted(page, false, TURNS, HEIGHT_CAP);
  const first = await page.evaluate(
    () => window.__chatScrollProbe.pickItems()[0] ?? null,
  );
  expect(first, "the outline lists the first turn").not.toBeNull();
  await page.evaluate(() => {
    window.__chatScrollProbe.pick(0);
  });
  await expect
    .poll(async () => (await readView(page)).reading?.messageId)
    .toBe(first);
  const view = await settle(page, 12);
  expect(view.mode).toBe("free-scrolling");
  expect(view.pill).toBe(true);
});

test("a remount deep in history keeps the reading row", async ({ page }) => {
  await openMounted(page, false, TURNS, HEIGHT_CAP);
  await pointAtTranscript(page);
  // Wheel up to the middle of the chat: ordinal TURNS of its TURNS * 2 rows.
  for (let step = 0; step < MAX_WHEEL_STEPS; step += 1) {
    const ordinal = await page.evaluate(() => {
      const probe = window.__chatScrollProbe;
      const id = probe.readingRow()?.messageId ?? null;
      return id === null ? null : probe.ordinalOf(id);
    });
    if (ordinal !== null && ordinal <= TURNS) break;
    await page.mouse.wheel(0, -WHEEL_STEP / 4);
    await nextFrames(page, 3);
  }
  const before = await settle(page, 12);
  expect(before.mode, "parked in history").toBe("free-scrolling");
  // The tile unmounts in one commit and mounts in a later one, as eviction does.
  await page.evaluate(() => {
    Reflect.apply(
      Reflect.get(window.__chatScrollProbe, "remountLater"),
      window.__chatScrollProbe,
      [true],
    );
  });
  await nextFrames(page, 30);
  await expectPositionKept(page, before, "remount in history");
});
