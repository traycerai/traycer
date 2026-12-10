import { expect, type Page } from "@playwright/test";
import {
  settle,
  startTimeline,
  type ChatScrollView,
} from "./chat-scroll-oracle";
import { fixture, nextFrames, wheelsDelivered } from "./fixtures";

/**
 * Steps the scroll scenario specs share on the windowed transcript line
 * (`chat-scroll-model.html?line=windowed`): opening it, wheeling it, waiting
 * for the reading row, and attaching the frame timeline to a failure.
 */

const SCROLL = '[data-testid="chat-messages-scroll"]';
const TIMELINE_TAIL_LINES = 60;
const FRAME_LOG_TAIL_LINES = 30;

/** Opens the windowed line; resolves with the time the transcript mounted
 *  (the probe is written in its first layout effect). */
export async function open(page: Page, query: string): Promise<number> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`${fixture("chat-scroll-model")}?line=windowed${query}`);
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.line() === "windowed",
    undefined,
    { polling: "raf" },
  );
  return Date.now();
}

export async function openAtRest(page: Page, query: string): Promise<void> {
  await open(page, query);
  await nextFrames(page, 30);
  const view = await settle(page, 12);
  expect(view.mode, "mounted following the tail").toBe("following-end");
}

export async function withTimeline(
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

export async function pointAtTranscript(page: Page): Promise<void> {
  const box = await page.locator(SCROLL).boundingBox();
  if (box === null) throw new Error("no scroll node");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

/** Wheels by each of `deltaYs`, `gapFrames` frames apart, and returns once
 *  the page has received them all. */
export async function wheel(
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

/** Waits until the row at the top of the viewport is hydrated, then rests. */
export async function restHydrated(page: Page): Promise<ChatScrollView> {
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

export async function readingOrdinal(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const probe = window.__chatScrollProbe;
    const id = probe.readingRow()?.messageId ?? null;
    return id === null ? null : probe.ordinalOf(id);
  });
}
