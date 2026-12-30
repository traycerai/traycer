import { expect, type Page } from "@playwright/test";
import { settle } from "./chat-scroll-oracle";
import { fixture } from "./fixtures";
import { installFrameReader } from "./painted-frames";

export const OPEN_NEW_LINE_USE = { viewport: { width: 900, height: 700 } };

/** A bot opens at its newest reply unless the reader has a saved place.
 * The chip, when pressed, takes the reader to New. */

/** `CHAT_TIMELINE_UNREAD_LINE_PEEK_PX`: the New line lands this far under the
 *  top of the transcript. */
export const PEEK_PX = 72;

export const SLACK_PX = 2;

/** Five new replies of six paragraphs each: far taller than the transcript. */
export const TALL = "exactUnread=1&botSends=8&botSendLines=6&unseenSends=5";

/** Two new one-line replies: both fit on the screen at the end. */
export const SHORT = "botSends=3&botSendLines=1&unseenSends=2";

/** 25 new replies under a tail snapshot that holds less than a screen. */
export const PAST_THE_TAIL =
  "botSends=30&botSendLines=6&unseenSends=25&tailBytes=3000";

export const PAST_THE_TAIL_UNSEEN = { first: 5, last: 29 };

export const FIRST_UNSEEN_ROW = "assistant:turn-bot-send-5";

/** The person's message the saved place names, and its top under the view's. */
export const SAVED_ROW = "message-20";

export const SAVED_OFFSET = 40;

export async function open(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=bots&turns=20&${query}`,
  );
}

export interface NewLine {
  readonly top: number;
  readonly bottom: number;
  readonly viewHeight: number;
}

/** The New line against the top of the transcript; `null` while either is
 *  not drawn. */
export function readNewLine(page: Page): Promise<NewLine | null> {
  return page.evaluate(() => {
    const view = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    const line = view?.querySelector<HTMLElement>("[data-unread-divider]");
    if (!view || !line) return null;
    const viewBox = view.getBoundingClientRect();
    const box = line.getBoundingClientRect();
    return {
      top: box.top - viewBox.top,
      bottom: box.bottom - viewBox.top,
      viewHeight: viewBox.height,
    };
  });
}

export async function expectLandedOnNewLine(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const line = await readNewLine(page);
      return line === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(line.top - PEEK_PX);
    })
    .toBeLessThanOrEqual(SLACK_PX);
  // Still there once the list has stopped measuring.
  const view = await settle(page, 12);
  expect(view.mode).toBe("free-scrolling");
  const line = await readNewLine(page);
  expect(Math.abs((line?.top ?? Number.NaN) - PEEK_PX)).toBeLessThanOrEqual(
    SLACK_PX,
  );
}

export function unreadDividerRowKey(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document
        .querySelector("[data-unread-divider]")
        ?.closest("[data-row-key]")
        ?.getAttribute("data-row-key") ?? null,
  );
}

/** Wheels until the New line is in view, clear of the message box, and names
 * its row. */
export async function scrollToNewLine(
  page: Page,
  toward: "above" | "below",
): Promise<string | null> {
  await expect
    .poll(
      async () => {
        const line = await readNewLine(page);
        if (
          line !== null &&
          line.top >= 0 &&
          line.bottom <= line.viewHeight / 2
        )
          return true;
        const blind = toward === "below" ? 300 : -300;
        await page.mouse.wheel(
          0,
          line === null ? blind : line.top - line.viewHeight / 4,
        );
        await settle(page, 2);
        return false;
      },
      { intervals: [0], timeout: 15_000 },
    )
    .toBe(true);
  return unreadDividerRowKey(page);
}

export function isRowLoaded(page: Page, rowKey: string): Promise<boolean> {
  return page.evaluate((key) => {
    const probe = window.__chatScrollProbe;
    const at = probe.ordinalOf(key);
    if (at === null) throw new Error(`${key} has no place in the chat`);
    return (probe.hydratedRange()?.spans ?? []).some(
      (span) => at >= span.fromOrdinal && at < span.toOrdinal,
    );
  }, rowKey);
}

/** With ranges held, loads the page around one row without moving the view. */
export async function loadRowsAround(
  page: Page,
  rowKey: string,
): Promise<void> {
  await page.evaluate((key) => {
    const probe = window.__chatScrollProbe;
    probe.holdOrdinal(probe.ordinalOf(key));
    probe.releaseRanges();
    probe.holdRanges();
    probe.holdOrdinal(null);
  }, rowKey);
  await expect.poll(() => isRowLoaded(page, rowKey)).toBe(true);
  await settle(page, 12);
}

export async function goToEnd(page: Page): Promise<void> {
  await page.keyboard.press("End");
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
}

/** To the end, with the rows far from it unloaded. */
export async function leaveForTheEnd(
  page: Page,
  unloaded: string,
): Promise<void> {
  await goToEnd(page);
  await page.evaluate(() => window.__chatScrollProbe.evictCold());
  expect(await isRowLoaded(page, unloaded)).toBe(false);
}

export const chip = (page: Page) => page.locator("[data-chat-unread-chip]");

export interface Sends {
  readonly first: number;
  readonly last: number;
}

/** What the chip says, the new replies that are loaded, and whether every row
 *  of the conversation is. */
export function readChip(page: Page, sends: Sends) {
  return page.evaluate(({ first, last }) => {
    const probe = window.__chatScrollProbe;
    const range = probe.hydratedRange();
    const loaded = (at: number | null): boolean =>
      at !== null &&
      (range?.spans ?? []).some(
        (span) => at >= span.fromOrdinal && at < span.toOrdinal,
      );
    return {
      label: document.querySelector("[data-chat-unread-chip]")?.textContent,
      loadedRows: Array.from(
        { length: last - first + 1 },
        (_unused, offset) =>
          `assistant:turn-bot-send-${String(first + offset)}`,
      ).filter((row) => loaded(probe.ordinalOf(row))),
      everyRow:
        range !== null &&
        Array.from({ length: range.rowCount }, (_unused, at) => at).every(
          loaded,
        ),
    };
  }, sends);
}

/**
 * The chip counts the new replies that are loaded. While any row is not
 * loaded it says there may be more, wherever that row stands: an earlier
 * turn can hold a later send.
 */
export async function expectChipCountsLoaded(
  page: Page,
  sends: Sends,
): Promise<void> {
  await expect(async () => {
    const { label, loadedRows, everyRow } = await readChip(page, sends);
    expect(label).toBe(
      `${String(loadedRows.length)}${everyRow ? "" : "+"} new`,
    );
  }).toPass({ timeout: 10_000 });
}

/** Gives the held answer, and waits until the chat has drawn what it changes. */
export async function answerUnread(page: Page): Promise<void> {
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await settle(page, 12);
}

export const LONG_CHAT =
  "focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000&mountLater=1";

/**
 * Hold the reply's actual text, since its day heading and New divider can
 * both leave its row. Every range is answered on its own, after the landing.
 * Once the viewport stops fetching older rows, ask for the preceding ordinal
 * through the store just as a pending jump would, without moving the view.
 */
export async function loadEarlierReplies(
  page: Page,
  deliveries: number,
): Promise<string> {
  await installFrameReader(page);
  const recording = await page.evaluateHandle((peek) => {
    const probe = window.__chatScrollProbe;
    const divider = () => document.querySelector("[data-unread-divider]");
    const landed = divider()
      ?.closest("[data-row-key]")
      ?.getAttribute("data-row-key");
    if (!landed)
      throw new Error("Expected the New divider on the landed reply");
    const top = () =>
      document
        .querySelector(`[data-row-key="${landed}"] p`)
        ?.getBoundingClientRect().top;
    const initial = top();
    if (initial === undefined) throw new Error("Missing reply body");
    const view = document.querySelector('[data-testid="chat-messages-scroll"]');
    if (!view) throw new Error("Missing transcript");
    const frames: { drift: number; atEnd: boolean; line: string | null }[] = [];
    const stop = window.__inEveryFrame((frame) => {
      const y = top();
      const line = divider();
      frames[frame] = {
        drift: y === undefined ? Infinity : Math.abs(y - initial),
        atEnd: probe.mode() === "following-end",
        line:
          line &&
          Math.abs(
            line.getBoundingClientRect().top -
              view.getBoundingClientRect().top -
              peek,
          ) <= 2
            ? (line.closest("[data-row-key]")?.getAttribute("data-row-key") ??
              null)
            : null,
      };
    });
    return () => {
      stop();
      return { landed, frames: frames.slice(1) };
    };
  }, PEEK_PX);
  for (let pageIndex = 0; pageIndex < deliveries; pageIndex++) {
    const before = await page.evaluate(() => {
      const probe = window.__chatScrollProbe;
      const first = probe.hydratedRange()?.spans[0]?.fromOrdinal;
      if (first === undefined) throw new Error("Missing loaded replies");
      probe.holdOrdinal(first - 1);
      probe.releaseRanges();
      probe.holdRanges();
      probe.holdOrdinal(null);
      return first;
    });
    await page.waitForFunction(
      (ordinal) =>
        (window.__chatScrollProbe.hydratedRange()?.spans[0]?.fromOrdinal ??
          Infinity) < ordinal,
      before,
    );
    await settle(page, 12);
  }
  const { landed, frames } = await recording.evaluate((finish) => finish());
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.some((frame) => frame.atEnd)).toBe(false);
  expect(
    frames.every((frame) => frame.line === null || frame.line === landed),
  ).toBe(true);
  expect(Math.max(...frames.map((frame) => frame.drift))).toBeLessThanOrEqual(
    1,
  );
  await expect(page.locator('[data-chat-unread-chip="above"]')).toHaveText(
    /^\d+\+ new$/,
  );
  return page.evaluate(() => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf("assistant:turn-bot-send-0");
    const first = probe.hydratedRange()?.spans[0]?.fromOrdinal;
    if (ordinal === null || first === undefined)
      throw new Error("Missing bot sends");
    return `assistant:turn-bot-send-${String(first - ordinal)}`;
  });
}

declare global {
  interface Window {
    readonly __unreadProbe: {
      appendArrival(): void;
      holdFinalChunk(): void;
      pendingFinalChunk(): boolean;
      finishIndex(): void;
      reconnect(): void;
      queued(): number;
      finishList(): void;
      answer(offset: number): void;
      held(): readonly number[];
      unavailable(): readonly string[];
    };
  }
}

export const COLD_UNREAD =
  "exactUnread=1&focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000";

export const COLD_ROW = "assistant:turn-bot-send-50";
