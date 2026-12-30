import { type Page } from "@playwright/test";
import {
  settle,
  startTimeline,
  transcriptMounted,
  type ChatScrollView,
} from "./chat-scroll-oracle";
import { fixture, nextFrames, wheelsDelivered } from "./fixtures";

/**
 * The reader's place in the transcript across hide/show and close/reopen:
 * "it's not holding the last open position". Each scenario leaves the reader
 * detached (wheeled into the middle) or following, changes the tile's life,
 * and asks the model's at-rest questions against what the reader left.
 */

export type HideKind = "intact" | "collapse";

export const HIDE_KINDS: readonly HideKind[] = ["intact", "collapse"];

const TIMELINE_TAIL_LINES = 60;

export type Line = "legacy" | "windowed";

export const LINES: readonly Line[] = ["legacy", "windowed"];

export async function open(page: Page, line: Line): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}${line === "windowed" ? "?line=windowed" : ""}`,
  );
  await transcriptMounted(page);
}

/** Runs a scenario with a frame timeline, and appends its tail to a failure. */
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

/** Wheels over the transcript by each of `deltaYs`, back to back, and
 *  returns once the page has received them all. */
export async function wheel(
  page: Page,
  deltaYs: readonly number[],
): Promise<void> {
  const box = await page
    .locator('[data-testid="chat-messages-scroll"]')
    .boundingBox();
  if (box === null) throw new Error("no scroll node");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelsDelivered(
    page,
    deltaYs.map((deltaY) => ({ deltaX: 0, deltaY })),
    0,
  );
}

/** The reader wheels up into the middle of the transcript and rests there. */
export async function detach(page: Page): Promise<ChatScrollView> {
  await wheel(page, [-1500]);
  const view = await settle(page, 12);
  if (view.mode !== "free-scrolling") {
    throw new Error(
      `could not detach: mode=${String(view.mode)} fromEnd=${String(view.fromEnd)}`,
    );
  }
  return view;
}

export const hide = (page: Page, kind: HideKind): Promise<void> =>
  page.evaluate((k) => window.__chatScrollProbe.hide(k), kind);

export const show = (page: Page): Promise<void> =>
  page.evaluate(() => window.__chatScrollProbe.show());

/**
 * How a tile comes back in production. `evict`: it unmounts in one commit and
 * mounts again in a later one; `reopen`: the tab closes and a new tab opens the
 * chat; `move`: a structural move flushes the live capture and remounts. The
 * fixtures' `remount` (a bare key change, the old cleanup running after the new
 * render) is not a production path and is not used here.
 */
export type Reopen = "evict" | "reopen" | "move";

export const REOPENS: readonly Reopen[] = ["evict", "reopen", "move"];

/** `remountLater` / `remountMoved`: the fixtures' production remount paths,
 *  which the shared probe type does not carry. Resolves on the first frame the
 *  new tile's scroll node exists, so a caller that acts "immediately" acts
 *  while the restore is still converging. */
export const reopen = (page: Page, how: Reopen): Promise<void> =>
  page.evaluate(
    (h) =>
      new Promise<void>((resolve, reject) => {
        const selector = '[data-testid="chat-messages-scroll"]';
        const old = document.querySelector(selector);
        const name = h === "move" ? "remountMoved" : "remountLater";
        const method: unknown = Reflect.get(window.__chatScrollProbe, name);
        if (typeof method !== "function") {
          reject(new Error(`probe has no ${name}`));
          return;
        }
        Reflect.apply(
          method,
          window.__chatScrollProbe,
          h === "move" ? [] : [h === "evict"],
        );
        const startedAt = performance.now();
        const poll = (): void => {
          const node = document.querySelector(selector);
          if (node !== null && node !== old) {
            resolve();
          } else if (performance.now() - startedAt > 3000) {
            reject(new Error("the tile did not mount again"));
          } else {
            requestAnimationFrame(poll);
          }
        };
        requestAnimationFrame(poll);
      }),
    how,
  );

export const appendTurn = (page: Page): Promise<void> =>
  page.evaluate(() => window.__chatScrollProbe.appendTurn());

export const startStream = (page: Page, ms: number): Promise<void> =>
  page.evaluate((m) => window.__chatScrollProbe.startStream(m), ms);

export const stopStream = (page: Page): Promise<void> =>
  page.evaluate(() => window.__chatScrollProbe.stopStream());

export async function streamFor(page: Page, frames: number): Promise<void> {
  await startStream(page, 50);
  await nextFrames(page, frames);
  await stopStream(page);
}
