import { expect, type Locator, type Page } from "@playwright/test";

import { nextFrames } from "./fixtures.ts";

declare global {
  interface Window {
    /** The bubble-line fixture's handle (`courier-bubble-line-room.tsx`). */
    __courierBubbleLineRoom?: {
      readonly ready: true;
      readonly setTheme: (mode: "light" | "dark") => void;
      readonly reactions: () => ReadonlyArray<{
        readonly onMessageId: string;
        readonly onBlockId: string;
        readonly emoji: string | null;
      }>;
      readonly appendSend: () => void;
      /** Replaces the running turn's latest send while its row stays mounted. */
      readonly setRunningText: (text: string) => void;
      /** Appends a bot row while the test keeps focus on a prior action. */
      readonly appendBotMessage: () => void;
      readonly replyText: () => string | null;
      readonly setEditable: (editable: boolean) => void;
      readonly bindScope: () => void;
      /** Removes the chat scope while leaving the transcript mounted. */
      readonly unbindScope: () => void;
      readonly setOwnActions: (mode: "copy-only" | "four" | "five") => void;
      readonly setOwnText: (text: string) => void;
      readonly setComposerInset: (px: number) => void;
      readonly hasThreadTab: () => boolean;
      readonly hasThreadDraftTab: () => boolean;
      readonly threadTabInstanceIds: () => ReadonlyArray<string>;
      readonly threadDraftAnchors: () => ReadonlyArray<string | null>;
    };
  }
}

// What the bubble-actions specs share: finding a message's group, reading
// boxes and rows, and the keyboard and fade-in waits.

export const SCROLLER = '[data-testid="chat-messages-scroll"]';

/** A bubble's own box: a bot's bubble, or a person's frame, which carries `data-courier-bubble-box` whether or not it is focusable. */
export const ANY_BUBBLE_IN_GROUP =
  "[data-courier-bubble], [data-courier-bubble-box]";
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

/** The actions line belonging to this message. */
export function capsuleOf(group: Locator): Locator {
  return group.locator('[data-testid="courier-bubble-line"]');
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
  const seen: string[] = [];
  for (let press = 0; press < 4; press += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      if (element === null) return { label: null, description: "none" };
      return {
        label: element.getAttribute("aria-label"),
        description: `${element.tagName.toLowerCase()}[${element.getAttribute("aria-label") ?? ""}]:${element.textContent?.trim().slice(0, 40) ?? ""}`,
      };
    });
    seen.push(focused.description);
    if (focused.label === name) return;
  }
  throw new Error(
    `Tab did not reach ${name} within 4 presses: ${seen.join(" → ")}`,
  );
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
  await expect(async () => {
    // Each time: rows above it that this draws first are measured after it,
    // which can move the message out of view again.
    await bubble.scrollIntoViewIfNeeded();
    const before = await boxOf(bubble);
    await nextFrames(page, 20);
    const after = await boxOf(bubble);
    expect(after.top).toBe(before.top);
    // All of it, or as much as the view holds: a sliver under the header is in
    // the viewport too, and a tap on it can reach the header.
    const viewHeight = await scroller.evaluate((el) => el.clientHeight);
    const most = Math.min(1, viewHeight / (after.bottom - after.top));
    await expect(bubble).toBeInViewport({ ratio: most * 0.99, timeout: 1 });
  }).toPass();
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
  return contentUnderRoot(group, box);
}

async function contentUnderRoot(
  target: Locator,
  box: Box,
): Promise<ContentUnder> {
  return target.evaluate(
    (el, args) => {
      const { l } = args;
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
    },
    { l: box },
  );
}
