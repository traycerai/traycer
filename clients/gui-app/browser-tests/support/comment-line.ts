import { expect, type Locator, type Page } from "@playwright/test";

// The first line of a comment's box: what the comment is on, and, while that
// cannot be seen, why, with which way it is.

/** What the line says: its notice, and the turn of the arrow that is drawn. */
export interface LineSays {
  readonly notice: string | null;
  /** In degrees, 0 up and 90 right; `null` with no arrow drawn. */
  readonly arrow: number | null;
}

export const IN_VIEW: LineSays = { notice: null, arrow: null };
/** Out of view with nowhere to point: something else is shown in its place. */
export const COVERED: LineSays = { notice: "Out of view", arrow: null };
export const ANOTHER_PAGE: LineSays = {
  notice: "On another page",
  arrow: null,
};
export const NOT_FOUND: LineSays = { notice: "Not found", arrow: null };

const NOTICE = /^(Out of view|On another page|Not found) ·$/;

export async function lineSays(box: Locator): Promise<LineSays> {
  const line = box.locator(":scope > button").first();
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

interface FrameWindow extends Window {
  __noticesSoFar?: () => number;
  __stopNotices?: () => readonly string[];
}

/**
 * Records, after each frame the browser paints until the answer is called, the
 * notice a comment box's line shows in it, "" for none. It resolves with two
 * frames recorded.
 */
export async function recordNotices(
  page: Page,
): Promise<() => Promise<readonly string[]>> {
  await page.evaluate((notice) => {
    const frames: string[] = [];
    let stopped = false;
    const channel = new MessageChannel();
    const frame = (): void => channel.port2.postMessage(null);
    channel.port1.onmessage = () => {
      const spans = document.querySelectorAll(
        '[data-slot="anchored-draft-popover"] > button span',
      );
      frames.push(
        Array.from(spans)
          .filter(
            (span) =>
              span.getClientRects().length > 0 &&
              new RegExp(notice).test(span.textContent),
          )
          .map((span) => span.textContent.replace(" ·", ""))
          .join(", "),
      );
      if (!stopped) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    Object.assign(window, {
      __noticesSoFar: () => frames.length,
      __stopNotices: () => {
        stopped = true;
        return frames;
      },
    });
  }, NOTICE.source);
  await page.waitForFunction(
    () => ((window as FrameWindow).__noticesSoFar?.() ?? 0) >= 2,
  );
  return () =>
    page.evaluate(() => (window as FrameWindow).__stopNotices?.() ?? []);
}
