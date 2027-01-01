import { expect, type Locator, type Page } from "@playwright/test";

import type { CountingWindow } from "./place-answers.ts";

// The first line of a comment's box: what the comment is on, and, while that
// cannot be seen, why, with which way it is.

/** What the line says: its notice, and the turn of the arrow that is drawn. */
export interface LineSays {
  readonly notice: string | null;
  /** In degrees, 0 up and 90 right; `null` with no arrow drawn. */
  readonly arrow: number | null;
}

export const IN_VIEW: LineSays = { notice: null, arrow: null };
/**
 * Out of view with nowhere to point: there, and not drawn, as behind another
 * board in full view or in a closed fold.
 */
export const NOT_SHOWN: LineSays = { notice: "Out of view", arrow: null };
export const ANOTHER_PAGE: LineSays = {
  notice: "On another page",
  arrow: null,
};
export const PAGE_CHANGED: LineSays = { notice: "Page changed", arrow: null };
export const NOT_FOUND: LineSays = { notice: "Not found", arrow: null };

// The red text of a comment that found no element to be saved on.
export const GO_BACK =
  "Go back to the element to send this. Your text is kept.";
export const SELECT_AGAIN =
  "The page changed. Select the element again. Your text is kept.";
export const NOT_SAVED = "The comment could not be saved. Try again.";

const NOTICE = /^(Out of view|On another page|Page changed|Not found) ·$/;

export async function lineSays(box: Locator): Promise<LineSays> {
  const line = box.locator(":scope > button").first();
  // A box that is not there shows no notice and no arrow, which would read as
  // one in view.
  await line.waitFor();
  const arrow = line.locator(".lucide-arrow-up");
  const shown = await line
    .getByText(NOTICE)
    .filter({ visible: true })
    .allInnerTexts();
  return {
    notice:
      shown.length === 0
        ? null
        : shown.map((text) => text.replace(" ·", "")).join(", "),
    arrow: (await arrow.isVisible())
      ? await arrow.evaluate((e) =>
          Number.parseFloat(getComputedStyle(e).rotate),
        )
      : null,
  };
}

/**
 * Waits until a comment's box says `line` above its field and `error` in red
 * under it, `null` for no red text. Read together, so that two that contradict
 * each other fail.
 */
export async function expectSays(
  box: Locator,
  line: LineSays,
  error: string | null,
): Promise<void> {
  await expect
    .poll(async () => {
      const red = await box.getByRole("alert").allInnerTexts();
      return {
        line: await lineSays(box),
        error: red.length === 0 ? null : red.join(" "),
      };
    })
    .toEqual({ line, error });
}

/** How many degrees lie between two turns. */
export function apart(one: number, other: number): number {
  return Math.abs(((((one - other) % 360) + 540) % 360) - 180);
}

/** Waits until the line says out of view, its arrow within 30 degrees of `way`. */
export async function expectPointing(box: Locator, way: number): Promise<void> {
  await expect
    .poll(async () => {
      const { notice, arrow } = await lineSays(box);
      return notice === "Out of view" && arrow !== null
        ? apart(arrow, way)
        : Number.NaN;
    })
    .toBeLessThan(30);
}

/** What is recorded as the notice of a painted frame without a comment's box. */
export const NO_BOX = "No comment box";

/** What one painted frame has of a comment's box. */
export interface PaintedBox {
  readonly x: number;
  readonly y: number;
  /** The notice its line shows, "" for none, or `NO_BOX`. */
  readonly notice: string;
  /**
   * How many messages the recorders of `place-answers.ts` had counted when it
   * was read: an answer with a `receipt` no higher had arrived by then.
   */
  readonly received: number;
}

interface FrameWindow extends Window {
  __paintedSoFar?: () => number;
  __stopPainted?: () => readonly PaintedBox[];
}

/**
 * Records a comment's box after each frame the browser paints until the answer
 * is called. It resolves with two frames of the box recorded. A frame without
 * the box is recorded too: left out, a box that was gone for a while would pass
 * for one that was there and said nothing.
 */
export async function recordBox(
  page: Page,
): Promise<() => Promise<readonly PaintedBox[]>> {
  await page.evaluate(
    ([notice, noBox]) => {
      const frames: PaintedBox[] = [];
      let stopped = false;
      const read = (): PaintedBox => {
        const box = document.querySelector(
          '[data-slot="anchored-draft-popover"]',
        );
        const received = (window as CountingWindow).__receipts ?? 0;
        if (box === null)
          return { x: Number.NaN, y: Number.NaN, notice: noBox, received };
        const { x, y } = box.getBoundingClientRect();
        const spans = box.querySelectorAll(":scope > button span");
        return {
          x,
          y,
          received,
          notice: Array.from(spans)
            .filter(
              (span) =>
                span.getClientRects().length > 0 &&
                new RegExp(notice).test(span.textContent),
            )
            .map((span) => span.textContent.replace(" ·", ""))
            .join(", "),
        };
      };
      const channel = new MessageChannel();
      const frame = (): void => channel.port2.postMessage(null);
      channel.port1.onmessage = () => {
        frames.push(read());
        if (!stopped) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      Object.assign(window, {
        __paintedSoFar: () =>
          frames.filter((painted) => painted.notice !== noBox).length,
        __stopPainted: () => {
          stopped = true;
          return frames;
        },
      });
    },
    [NOTICE.source, NO_BOX] as const,
  );
  await page.waitForFunction(
    () => ((window as FrameWindow).__paintedSoFar?.() ?? 0) >= 2,
  );
  return () =>
    page.evaluate(() => (window as FrameWindow).__stopPainted?.() ?? []);
}

/** The notice of each painted frame from now until the answer is called. */
export async function recordNotices(
  page: Page,
): Promise<() => Promise<readonly string[]>> {
  const stop = await recordBox(page);
  return async () => (await stop()).map((frame) => frame.notice);
}
