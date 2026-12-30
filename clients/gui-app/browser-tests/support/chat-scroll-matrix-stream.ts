import { expect, type Page } from "@playwright/test";
import {
  intentOf,
  settle,
  startTimeline,
  transcriptMounted,
  type ReaderIntent,
} from "./chat-scroll-oracle";
import { fixture, wheelsDelivered } from "./fixtures";

/**
 * STREAM + READER-SCROLL family of the scroll scenario matrix: a reply grows
 * while the reader follows, wheels, drags the scrollbar, clicks a card or
 * resizes the window. Each scenario stops any stream and asks the model's
 * at-rest questions after every step (`expectAtRest`); a failure carries the
 * frame timeline. The cells at the bottom are the stream-wheel
 * counterexample of `formal/ChatScroll.tla`: a wheel superseding a pending
 * end correction must not write the pre-wheel scrollTop back.
 */

declare global {
  interface Window {
    /** Written by `monitorFromEnd`. */
    __fromEndMonitorStop?: () => number;
    /** Written by `watchModeFlips`. */
    __modeFlipsStop?: () => string[];
    /** Written by `installReaderView`. */
    __readerView?: (pin: boolean) => ReaderView;
    /** The element the reader saw at the viewport's top as a wheel landed,
     *  pinned by `__readerView`. */
    __wheelReference?: { readonly element: HTMLElement; readonly id: string };
    /** The reader's view as the first wheel of a burst landed, written by
     *  `armWheelPin`. */
    __preWheel?: ReaderView;
  }
}

export interface ReaderView {
  readonly scrollTop: number;
  readonly row: string | null;
  readonly offset: number | null;
  readonly mode: string | null;
  /** Where the element at the viewport's top as the wheel landed is now,
   *  from the viewport's top; null when it is no longer drawn. */
  readonly refTop: number | null;
}

const TIMELINE_TAIL_LINES = 60;

/** The reasoning card `appendCardTurn` adds. Its id and the activity-group
 *  header's duration text ("Thought for Ns") are both specific to the legacy
 *  line's seeded history and timestamps, so B4 matches the header by content
 *  instead: the fixture has only this one reasoning card at that point. */
export const CARD = 'button[aria-label^="Thought for "]';

export const SCROLL = '[data-testid="chat-messages-scroll"]';

/** The line the current describe block runs against. */
let currentLine: "legacy" | "windowed" = "legacy";

export function open(page: Page): Promise<void> {
  return openWithWindowedOptions(page, "");
}

export async function openWithWindowedOptions(
  page: Page,
  windowedOptions: string,
): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  const query =
    currentLine === "windowed" ? `?line=windowed${windowedOptions}` : "";
  await page.goto(fixture("chat-scroll-model") + query);
  await transcriptMounted(page);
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
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${message}\n  TIMELINE (last ${String(lines.length)} changes)\n${lines.join("\n")}`,
    );
  }
}

export async function scrollBox(
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(SCROLL).boundingBox();
  if (box === null) throw new Error("no scroll node");
  return box;
}

/** Wheels over the transcript by each of `deltaYs`, back to back, and
 *  returns once the page has received them all. */
export async function wheel(
  page: Page,
  deltaYs: readonly number[],
): Promise<void> {
  const box = await scrollBox(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelsDelivered(
    page,
    deltaYs.map((deltaY) => ({ deltaX: 0, deltaY })),
    0,
  );
}

export const stopStream = (page: Page): Promise<void> =>
  page.evaluate(() => window.__chatScrollProbe.stopStream());

export const TAIL: ReaderIntent = { kind: "tail" };

/** The reader wheels up from where they are and rests there; no stream. */
export async function detach(
  page: Page,
  deltaY: number,
): Promise<ReaderIntent> {
  await wheel(page, [deltaY]);
  const view = await settle(page, 12);
  expect(view.mode, "detached by the wheel").toBe("free-scrolling");
  return intentOf(view);
}

export function setCurrentLine(line: "legacy" | "windowed"): void {
  currentLine = line;
}
