import { expect, type Locator, type Page } from "@playwright/test";

import { nextFrames } from "./fixtures.ts";

declare global {
  interface Window {
    /** The bubble-line fixture's handle (`courier-bubble-line-room.tsx`). */
    __courierBubbleLineRoom?: {
      readonly ready: true;
      readonly setTheme: (mode: "light" | "dark") => void;
      readonly appendSend: () => void;
      readonly replyText: () => string | null;
      readonly setEditable: (editable: boolean) => void;
      readonly finishStream: () => void;
      readonly setOwnActions: (mode: "copy-only" | "four" | "five") => void;
      readonly setComposerInset: (px: number) => void;
    };
  }
}

// What the bubble-actions specs share: finding a message's group, reading
// boxes and rows, and the keyboard and fade-in waits.

export const SCROLLER = '[data-testid="chat-messages-scroll"]';

/** A bubble's own box: a person's frame is a tab stop (0) on a phone, off it only focusable (-1). */
export const ANY_BUBBLE_IN_GROUP =
  '[data-courier-bubble], [tabindex="-1"], [tabindex="0"]';
/**
 * The element that holds a bubble and its actions. `text` is the bubble's
 * opening words; a short bubble whose words other bubbles contain is named by
 * its block (`block:<id>`, a bot's send) or its row (`row:<message id>`).
 */
export function groupOf(page: Page, text: string): Locator {
  const groups = page.locator(".group\\/courier-bubble");
  if (text.startsWith("block:")) {
    const id = text.slice("block:".length);
    return groups.filter({ has: page.locator(`[data-block-id="${id}"]`) });
  }
  if (text.startsWith("row:")) {
    const id = text.slice("row:".length);
    return page.locator(`[data-message-id="${id}"] .group\\/courier-bubble`);
  }
  return groups.filter({ hasText: text });
}

export interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return {
    top: box.y,
    bottom: box.y + box.height,
    left: box.x,
    right: box.x + box.width,
  };
}

/** Every drawn row's top and height, by its key. */
export async function rowBoxes(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const boxes: Record<string, string> = {};
    for (const row of document.querySelectorAll("[data-row-key]")) {
      const { top, height } = row.getBoundingClientRect();
      boxes[row.getAttribute("data-row-key") ?? ""] =
        `${String(top)}+${String(height)}`;
    }
    return boxes;
  });
}

/** Presses Tab, at most a few times, until the button named `name` holds focus. */
export async function tabUntilFocused(page: Page, name: string): Promise<void> {
  for (let press = 0; press < 4; press += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? null,
    );
    if (focused === name) return;
  }
  throw new Error(`Tab did not reach ${name} within 4 presses`);
}

/** The actions have faded in: the pill is what the reader sees. */
export async function expectActionsShown(actions: Locator): Promise<void> {
  await expect
    .poll(() => actions.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
}

export interface Layout {
  readonly rows: Record<string, string>;
  readonly bubbles: string[];
  readonly scrollTop: number;
  readonly scrollHeight: number;
}

/** Every drawn row and bubble box, and where the list is scrolled to. */
export async function layoutOf(page: Page): Promise<Layout> {
  const rows = await rowBoxes(page);
  const rest = await page.evaluate((scroller) => {
    const bubbles = Array.from(
      document.querySelectorAll(
        "[data-courier-bubble], [data-user-message-display] > [tabindex]",
      ),
    ).map((el) => {
      const r = el.getBoundingClientRect();
      return `${String(r.left)},${String(r.top)}+${String(r.width)}x${String(r.height)}`;
    });
    return {
      bubbles,
      scrollTop: document.querySelector(scroller)?.scrollTop ?? Number.NaN,
      scrollHeight:
        document.querySelector(scroller)?.scrollHeight ?? Number.NaN,
    };
  }, SCROLLER);
  return { rows, ...rest };
}

/** Scrolls the list until the message is drawn and in view, and has settled. */
export async function settledBubble(
  page: Page,
  text: string,
): Promise<{ readonly group: Locator; readonly bubble: Locator }> {
  const group = groupOf(page, text);
  const scroller = page.locator(SCROLLER);
  await expect
    .poll(async () => {
      if ((await group.count()) > 0) return true;
      const top = await scroller.evaluate((el) => el.scrollTop);
      await scroller.evaluate((el) =>
        el.scrollBy({ top: -el.clientHeight / 2 }),
      );
      await nextFrames(page, 4);
      return top === 0 && (await group.count()) > 0;
    })
    .toBe(true);
  const bubble = group.locator(ANY_BUBBLE_IN_GROUP).first();
  await bubble.scrollIntoViewIfNeeded();
  await expect(bubble).toBeVisible();
  await expect
    .poll(async () => {
      const before = await boxOf(bubble);
      await nextFrames(page, 20);
      return before.top === (await boxOf(bubble)).top;
    })
    .toBe(true);
  return { group, bubble };
}

export interface ContentUnder {
  readonly textBoxes: number;
  readonly timeBoxes: number;
  /** The text and time of the message's row that `box` meets, for a failure to name. */
  readonly hits: string[];
}

/**
 * The text and time boxes of a message's row (what an ancestor's overflow cuts
 * away paints nothing and is left out) and which of them `box` meets.
 */
export async function contentUnder(
  group: Locator,
  box: Box,
): Promise<ContentUnder> {
  return group.evaluate((el, l) => {
    const meets = (r: DOMRect): boolean =>
      r.width > 0 &&
      r.height > 0 &&
      r.right > l.left + 0.5 &&
      r.left < l.right - 0.5 &&
      r.bottom > l.top + 0.5 &&
      r.top < l.bottom - 0.5;
    const row = el.closest("[data-row-key]") ?? el;
    const strips = Array.from(
      document.querySelectorAll('[data-testid="courier-bubble-line"]'),
    );
    const texts: DOMRect[] = [];
    const hits: string[] = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t !== null; t = walker.nextNode()) {
      if (
        (t.textContent ?? "").trim() === "" ||
        strips.some((strip) => strip.contains(t))
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(t);
      const cut = (rect: DOMRect): DOMRect | null => {
        let bottom = rect.bottom;
        let top = rect.top;
        for (
          let up: Element | null = t.parentElement;
          up !== null && up !== row;
          up = up.parentElement
        ) {
          if (getComputedStyle(up).overflowY === "visible") continue;
          const clip = up.getBoundingClientRect();
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
        return bottom - top > 0.5
          ? new DOMRect(rect.x, top, rect.width, bottom - top)
          : null;
      };
      for (const raw of Array.from(range.getClientRects())) {
        const rect = cut(raw);
        if (rect === null) continue;
        texts.push(rect);
        if (meets(rect)) {
          hits.push(`text "${(t.textContent ?? "").trim().slice(0, 30)}"`);
        }
      }
    }
    const times = Array.from(
      row.querySelectorAll("[data-courier-bubble-stamp], time"),
    ).map((time) => time.getBoundingClientRect());
    for (const rect of times) {
      if (meets(rect)) hits.push("time");
    }
    return { textBoxes: texts.length, timeBoxes: times.length, hits };
  }, box);
}

/**
 * The text of any message in the list that `box` meets: every text node's
 * line rects (what a clip of an ancestor cuts away paints nothing and is left
 * out), outside the strips drawn in the touch layer.
 */
export async function textLinesUnder(page: Page, box: Box): Promise<string[]> {
  return page.evaluate(
    ({ scroller, l }) => {
      const root = document.querySelector(scroller);
      if (root === null) throw new Error("no list");
      const view = root.getBoundingClientRect();
      const hits: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t !== null; t = walker.nextNode()) {
        if ((t.textContent ?? "").trim() === "") continue;
        const range = document.createRange();
        range.selectNodeContents(t);
        for (const r of Array.from(range.getClientRects())) {
          const top = Math.max(r.top, view.top);
          const bottom = Math.min(r.bottom, view.bottom);
          if (
            r.width > 0 &&
            bottom - top > 0.5 &&
            r.right > l.left + 0.5 &&
            r.left < l.right - 0.5 &&
            bottom > l.top + 0.5 &&
            top < l.bottom - 0.5
          ) {
            hits.push((t.textContent ?? "").trim().slice(0, 30));
          }
        }
      }
      return hits;
    },
    { scroller: SCROLLER, l: box },
  );
}
