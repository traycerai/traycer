import { expect, type Locator, type Page } from "@playwright/test";

import {
  ANY_BUBBLE_IN_GROUP,
  SCROLLER,
  boxOf,
  groupOf,
} from "./courier-bubble-line.ts";
import { fixture, nextFrames } from "./fixtures.ts";

// A bubble's actions stand on its top edge without covering its first text
// line (fixture `src/__tests__/browser/courier-bubble-line-room.tsx`: the
// real list under the bubble view's skin, bubbles ending in each kind of
// content and followed by each kind of item). Off a phone the capsule takes
// no room: no row moves when it shows, and it stays clear of its own bubble's
// content. On a phone a tap shows the
// actions over the list, in a layer outside the rows, so no row moves for
// them either. Boxes and real input, so a real browser.

declare global {
  interface Window {
    __linkTaps?: string[];
    __events?: string[];
  }
}

export interface BubbleCase {
  readonly name: string;
  /** The words the bubble opens with, which no other bubble shares. */
  readonly text: string;
  /** What is drawn right after the bubble; `null` for the last thing in the list. */
  readonly next: ((page: Page) => Locator) | null;
  /** A "Ran on" footer stands under the bubble, which the capsule must clear. */
  readonly footer: boolean;
  /** Sent and not yet taken by the bot: its bubble draws the thin bar. */
  readonly onItsWay: boolean;
}

/** A bot's bubble or a person's, found as {@link groupOf} finds its group. */
export function bubbleBox(page: Page, text: string): Locator {
  return groupOf(page, text).locator(ANY_BUBBLE_IN_GROUP).first();
}

export function nextBubble(text: string): (page: Page) => Locator {
  return (page) => bubbleBox(page, text);
}

const CASES: ReadonlyArray<BubbleCase> = [
  {
    name: "one line, then an answered question of the same turn",
    text: "Oneline:",
    next: (page) => page.getByTestId("courier-answered-question"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text, then a decided approval of the same turn",
    text: "Answered:",
    next: (page) =>
      page.locator('[data-message-id="message-2"] [data-activity-group]'),
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text, then the next bubble of the same turn",
    text: "Pair first:",
    next: nextBubble("Pair second:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text ending its row, then another bot row",
    text: "Pair second:",
    next: nextBubble("Next bot:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text, then a bubble ending in code",
    text: "Next bot:",
    next: nextBubble("Code:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "code block",
    text: "Code:",
    next: nextBubble("Table:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "table",
    text: "Table:",
    next: nextBubble("Image:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "image",
    text: "Image:",
    next: nextBubble("Quote:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "a quote strip leading the message",
    text: "Quote:",
    next: nextBubble("List:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "list",
    text: "List:",
    next: nextBubble("Last bot:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "the last bot bubble of a run, then a person's bubble",
    text: "Last bot:",
    next: nextBubble("Person short:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's one line, then their long message",
    text: "Person short:",
    next: nextBubble("Line 0 of a long message"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's long message with Show more, then their next bubble",
    text: "Line 0 of a long message",
    next: nextBubble("Person wrapped:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's wrapped text, then the bot's row",
    text: "Person wrapped:",
    next: nextBubble("End:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's bubble, then a day label",
    text: "Person before day:",
    next: (page) =>
      page.locator('[data-message-id="message-16"] > span').first(),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's first bubble, then the bot's row",
    text: "Person one:",
    next: nextBubble("Oneline:"),
    footer: false,
    onItsWay: false,
  },
];

const NEW_CASES: ReadonlyArray<BubbleCase> = [
  {
    name: "a link in its last line, then a decided approval of the same turn",
    text: "Link:",
    next: (page) =>
      page.locator('[data-message-id="message-18"] [data-activity-group]'),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's bubble with a 'Ran on' footer, then a running turn",
    text: "Person footer:",
    next: nextBubble("block:running-one"),
    footer: true,
    onItsWay: false,
  },
  {
    name: "a short bot bubble, its time right under the text",
    text: "block:short-bot",
    next: nextBubble("row:message-25"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "a short person bubble, then a bubble with a link",
    text: "row:message-25",
    next: nextBubble("Link:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's message sent and waiting for the bot, the last row",
    text: "Person waiting:",
    next: null,
    footer: false,
    onItsWay: true,
  },
  {
    name: "running turn, first send, then its second",
    text: "block:running-one",
    next: nextBubble("block:running-two"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "running turn, second send, then its third",
    text: "block:running-two",
    next: nextBubble("block:running-three"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "running turn, its last send so far, then a waiting message",
    text: "block:running-three",
    next: nextBubble("Person waiting:"),
    footer: false,
    onItsWay: false,
  },
];

export const ALL_CASES: ReadonlyArray<BubbleCase> = [...CASES, ...NEW_CASES];

/** In the group chat (`?group=1`): a teammate's bubble and the bot's answer beside its mascot. */
export const GROUP_CASES: ReadonlyArray<BubbleCase> = [
  {
    name: "a teammate's bubble under their name, then the bot's answer",
    text: "Teammate one:",
    next: nextBubble("Reply to teammate:"),
    footer: false,
    onItsWay: false,
  },
  {
    name: "the bot's bubble beside its mascot, then its decided approval",
    text: "Reply to teammate:",
    next: (page) =>
      page.locator('[data-message-id="message-23"] [data-activity-group]'),
    footer: false,
    onItsWay: false,
  },
];

export function caseNamed(text: string): BubbleCase {
  const found = ALL_CASES.find((candidate) => candidate.text === text);
  if (found === undefined) throw new Error(`no case opens with ${text}`);
  return found;
}

export const ANSWERED_CASE = caseNamed("Oneline:");

export const PERSON_CASE = caseNamed("Person wrapped:");

export const LINK_CASE = caseNamed("Link:");

export const APPROVAL_CASE = caseNamed("Answered:");

export const FOOTER_CASE = caseNamed("Person footer:");

export const RUNNING_CASE = caseNamed("block:running-two");

/** The last row of the conversation: the list rests on it when it opens. */
export const LAST_CASE = caseNamed("Person waiting:");

/**
 * Every row's height at rest without the pill, where a row takes 8px under it
 * and a row that follows a run's end has extra room above it (10px on desktop,
 * 7px on a phone): the pill takes no room, so no row may differ. Rows by their
 * key.
 */
export const ROW_HEIGHTS: Record<
  "desktop" | "phone" | "group",
  Record<string, number>
> = {
  desktop: {
    "message-0": 100,
    "message-1": 68,
    "message-1#answered-question": 50,
    "message-2": 118,
    "message-3": 82,
    "message-3#pair-second": 82,
    "message-4": 82,
    "message-5": 193.6,
    "message-6": 262.6,
    "message-7": 170,
    "message-8": 115,
    "message-9": 130,
    "message-10": 82,
    "message-11": 68,
    "message-12": 198,
    "message-13": 82,
    "message-14": 92,
    "message-15": 68,
    "message-16": 110,
    "message-17": 92,
    "message-18": 128,
    "message-19": 88,
    "message-20": 68,
    "message-20#running-three": 58,
    "message-20#running-two": 58,
    "message-21": 68,
    "message-24": 58,
    "message-25": 68,
  },
  group: {
    "message-0": 100,
    "message-1": 68,
    "message-1#answered-question": 50,
    "message-2": 118,
    "message-3": 82,
    "message-3#pair-second": 82,
    "message-4": 82,
    "message-5": 193.6,
    "message-6": 262.6,
    "message-7": 170,
    "message-8": 115,
    "message-9": 130,
    "message-10": 82,
    "message-11": 68,
    "message-12": 198,
    "message-13": 82,
    "message-14": 92,
    "message-15": 68,
    "message-16": 110,
    "message-17": 92,
    "message-18": 128,
    "message-19": 88,
    "message-20": 68,
    "message-20#running-three": 58,
    "message-20#running-two": 58,
    "message-21": 68,
    "message-22": 112,
    "message-23": 244,
    "message-24": 58,
    "message-25": 68,
  },
  phone: {
    "message-0": 124,
    "message-1": 65,
    "message-1#answered-question": 50,
    "message-2": 166,
    "message-3": 130,
    "message-3#pair-second": 130,
    "message-4": 130,
    "message-5": 193.6,
    "message-6": 262.6,
    "message-7": 170,
    "message-8": 139,
    "message-9": 130,
    "message-10": 130,
    "message-11": 65,
    "message-12": 198,
    "message-13": 130,
    "message-14": 137,
    "message-15": 89,
    "message-16": 131,
    "message-17": 137,
    "message-18": 149,
    "message-19": 109,
    "message-20": 65,
    "message-20#running-three": 58,
    "message-20#running-two": 58,
    "message-21": 89,
    "message-24": 58,
    "message-25": 65,
  },
};

/** The fixture's running turn: its row's message id is `message-20`. */
export const RUNNING_ROW_INDEX = 20;

async function openAt(page: Page, query: string): Promise<void> {
  // June messages have a month and day, with no year, on this date.
  await page.clock.setFixedTime(new Date("2026-07-01T12:00:00Z"));
  await page.goto(`${fixture("courier-bubble-line-room")}${query}`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

export async function openFixture(page: Page): Promise<void> {
  await openAt(page, "");
}

/** The same conversation with a teammate writing in it: a group chat. */
export async function openGroupFixture(page: Page): Promise<void> {
  await openAt(page, "?group=1");
}

/** Every row's height, read down the whole list a screen at a time. */
export async function restingRowHeights(
  page: Page,
): Promise<Record<string, number>> {
  const scroller = page.locator(SCROLLER);
  const heights: Record<string, number> = {};
  await scroller.evaluate((el) => el.scrollTo({ top: 0 }));
  for (;;) {
    await nextFrames(page, 10);
    const seen = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-row-key]")).map(
        (row) =>
          [
            row.getAttribute("data-row-key") ?? "",
            Math.round(row.getBoundingClientRect().height * 10) / 10,
          ] as const,
      ),
    );
    for (const [key, height] of seen) heights[key] = height;
    const atEnd = await scroller.evaluate((el) => {
      const before = el.scrollTop;
      el.scrollBy({ top: el.clientHeight / 2 });
      return el.scrollTop === before;
    });
    if (atEnd) return heights;
  }
}

export interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
  readonly pill: Locator;
  readonly actions: Locator;
  /** What follows the bubble; `null` for the last thing in the list. */
  readonly next: Locator | null;
}

export async function subjectOf(
  page: Page,
  bubbleCase: BubbleCase,
): Promise<Subject> {
  // The group is the bubble's own element for a person's message, so the
  // bubble is found inside it.
  const group = groupOf(page, bubbleCase.text);
  const bubble = group.locator(ANY_BUBBLE_IN_GROUP).first();
  const next = bubbleCase.next === null ? null : bubbleCase.next(page);
  // The list opens at its end, where only the last rows are mounted.
  const scroller = page.locator(SCROLLER);
  await expect
    .poll(async () => {
      if (
        (await group.count()) > 0 &&
        (next === null || (await next.count()) > 0)
      ) {
        return true;
      }
      const top = await scroller.evaluate((el) => el.scrollTop);
      await scroller.evaluate((el) =>
        el.scrollBy({ top: -el.clientHeight / 2 }),
      );
      await nextFrames(page, 4);
      return top === 0 && (await group.count()) > 0;
    })
    .toBe(true);
  await bubble.scrollIntoViewIfNeeded();
  // Rows that mounted on the way settle their heights before the reading.
  const settling = next ?? bubble;
  await expect(settling).toBeVisible();
  await expect
    .poll(async () => {
      const before = await boxOf(settling);
      await nextFrames(page, 20);
      return before.top === (await boxOf(settling)).top;
    })
    .toBe(true);
  return {
    group,
    bubble,
    pill: group.getByTestId("courier-bubble-line"),
    actions: group.getByTestId("courier-bubble-actions"),
    next,
  };
}

export function nextOf(subject: Subject): Locator {
  if (subject.next === null)
    throw new Error("this bubble has nothing after it");
  return subject.next;
}
