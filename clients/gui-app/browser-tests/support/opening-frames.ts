import { expect, type Page } from "@playwright/test";
import { nextFrames } from "./fixtures";

/**
 * Records what each painted frame of an opening chat shows of its rows, and
 * says whether the text was there in all of them and stood still.
 */

/** What one painted frame showed of the chat's rows. */
export interface OpeningFrame {
  /** There are rows, and they can be seen: no transparent or hidden element around them. */
  readonly seen: boolean;
  /** The initial loading label is still on screen over an inert chat. */
  readonly preparing: boolean;
  /** The top of every built row in the view's own coordinates, by the row's key. */
  readonly tops: Readonly<Record<string, number>>;
  /** The keys of the rows in view, from the first one down. */
  readonly inView: readonly string[];
  /** The tallest part of the view, above its last row, that no row covers. */
  readonly uncovered: number;
  /** How far the view is from the end of the transcript. */
  readonly fromEnd: number;
  /** Every control around the rows: its name, its place and its look. */
  readonly controls: readonly string[];
}

declare global {
  interface Window {
    __firstOpen?: {
      readonly frames: OpeningFrame[];
      /** The keys of the rows the list built before the text was seen. */
      readonly built: string[];
      running: boolean;
    };
  }
}

/** The transcript of the chat tile in `courier-old-chat-eye.tsx`. */
export const TILE =
  '[data-testid="chat-tile"] [data-testid="chat-messages-scroll"]';

export const DEVICES = [
  { device: "desktop", query: "", size: { width: 1280, height: 800 } },
  { device: "phone", query: "&phone", size: { width: 412, height: 860 } },
] as const;

/** Frames in which the text must stay where it was first seen. */
export const WATCHED_FRAMES = 20;
/** Rounding of a scaled screen; a row that is moved is moved by more. */
export const SAME_PLACE_PX = 2;

/**
 * Reads the chat in a task posted from every animation frame: that runs after
 * the frame was painted, with the layout it was painted from. Runs in the page.
 */
function watchOpening(selector: string): void {
  const opening = {
    frames: [] as OpeningFrame[],
    built: [] as string[],
    running: true,
  };
  window.__firstOpen = opening;
  const empty: OpeningFrame = {
    seen: false,
    preparing: false,
    tops: {},
    inView: [],
    uncovered: Infinity,
    fromEnd: Infinity,
    controls: [],
  };
  const controlsAround = (scroller: Element): string[] =>
    Array.from(
      scroller
        .closest('[data-testid="chat-tile"]')
        ?.querySelectorAll("button, [data-composer-editor]") ?? [],
    )
      .filter(
        (control) => !scroller.contains(control) && control.checkVisibility(),
      )
      .map((control) => {
        const { x, y, width, height } = control.getBoundingClientRect();
        const { color, backgroundColor, opacity } = getComputedStyle(control);
        const name =
          control.getAttribute("aria-label") ?? control.textContent.trim();
        return JSON.stringify([
          name,
          [x, y, width, height].map(Math.round),
          [color, backgroundColor, opacity],
        ]);
      });
  const keyOf = new Map<Element, string>();
  const building = new MutationObserver((changes) => {
    for (const { type, target, addedNodes } of changes)
      for (const node of type === "attributes" ? [target] : addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        const rows = node.matches("[data-row-key]")
          ? [node]
          : node.querySelectorAll<HTMLElement>("[data-row-key]");
        for (const row of rows) {
          const key = row.dataset.rowKey ?? "";
          // One commit reports a row with each element around it that is new.
          if (keyOf.get(row) === key) continue;
          keyOf.set(row, key);
          opening.built.push(key);
        }
      }
  });
  building.observe(document, {
    subtree: true,
    childList: true,
    attributeFilter: ["data-row-key"],
  });
  const read = (): void => {
    const scroller = document.querySelector<HTMLElement>(selector);
    if (scroller === null) {
      if (opening.frames.length > 0) opening.frames.push(empty);
      return;
    }
    const view = scroller.getBoundingClientRect();
    const built = Array.from(
      scroller.querySelectorAll<HTMLElement>("[data-row-key]"),
      (row) => ({
        row,
        key: row.dataset.rowKey ?? "",
        box: row.getBoundingClientRect(),
      }),
    );
    const rows = built
      .filter(({ box }) => box.bottom > view.top && box.top < view.bottom)
      .sort((a, b) => a.box.top - b.box.top);
    // Before the first row is built there is nothing to show. From then on a
    // frame with no row in the view is a blank one: the rows can stand outside
    // it, or be gone again.
    if (built.length === 0 && opening.frames.length === 0) return;
    let covered = view.top;
    let uncovered = 0;
    for (const { box } of rows) {
      uncovered = Math.max(uncovered, box.top - covered);
      covered = Math.max(covered, box.bottom);
    }
    const seen =
      rows.length > 0 &&
      rows.every(({ row }) =>
        row.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }),
      );
    if (seen) building.disconnect();
    // The tile's own wait, or the task's over its first chat.
    const wait = document
      .elementFromPoint(view.left + view.width / 2, view.top + view.height / 2)
      ?.closest('[role="status"]');
    const headline = wait?.querySelector("p") ?? wait;
    const preparing =
      headline?.textContent === "Loading conversation…" &&
      (
        headline.querySelector(".working-text-shimmer") ?? headline
      ).checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) &&
      scroller.closest("[inert]") !== null;
    opening.frames.push({
      seen,
      preparing,
      tops: Object.fromEntries(
        built.map(({ key, box }) => [key, box.top - view.top]),
      ),
      inView: rows.map(({ key }) => key),
      uncovered,
      fromEnd:
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
      controls: controlsAround(scroller),
    });
  };
  const channel = new MessageChannel();
  channel.port1.onmessage = read;
  const tick = (): void => {
    channel.port2.postMessage(null);
    if (opening.running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Every frame from the first one with rows on, until the text was seen long enough. */
export async function framesOfOpening(
  page: Page,
  selector: string,
  open: () => Promise<void>,
): Promise<readonly OpeningFrame[]> {
  await page.evaluate(watchOpening, selector);
  await open();
  await page.waitForFunction(
    (count) =>
      (window.__firstOpen?.frames.filter((frame) => frame.seen).length ?? 0) >
      count,
    WATCHED_FRAMES,
    { polling: "raf" },
  );
  return page.evaluate(() => {
    if (window.__firstOpen === undefined)
      throw new Error("nothing was watched");
    window.__firstOpen.running = false;
    return window.__firstOpen.frames;
  });
}

/**
 * Only the initial measurement can show the loading label. Threads have no such
 * label. A blank frame or a return to loading always fails.
 */
export function expectNoBlankFrame(frames: readonly OpeningFrame[]): void {
  const first = frames.findIndex((frame) => frame.seen);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(
    frames.flatMap((frame, index) =>
      frame.seen || (index < first && frame.preparing) ? [] : [index],
    ),
    "frames without visible text or the initial loading label",
  ).toEqual([]);
}

/** Every row of the first picture stays where that picture showed it. */
export function expectTextStays(frames: readonly OpeningFrame[]): void {
  const seen = frames.filter((frame) => frame.seen);
  const moved = seen.flatMap((frame, index) =>
    seen[0].inView
      .map((key) => ({
        frame: index,
        key,
        top: seen[0].tops[key],
        now: frame.tops[key],
      }))
      .filter(({ top, now }) => !(Math.abs(now - top) < SAME_PLACE_PX)),
  );
  expect(moved, "rows that moved after they were first seen").toEqual([]);
}

/** The controls around the rows come with them, and stay as they came. */
export function expectControlsStay(frames: readonly OpeningFrame[]): void {
  const seen = frames.filter((frame) => frame.seen);
  expect(seen[0].controls.length).toBeGreaterThan(0);
  for (const frame of seen) expect(frame.controls).toEqual(seen[0].controls);
}

/** The app has its fonts before a chat is opened; a font that arrives later moves text. */
export async function fontsLoaded(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(Array.from(document.fonts, (font) => font.load())),
  );
  await nextFrames(page, 3);
}
