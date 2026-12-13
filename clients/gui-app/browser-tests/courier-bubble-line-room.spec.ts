import {
  expect,
  test,
  type ElementHandle,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import {
  ANY_BUBBLE_IN_GROUP,
  SCROLLER,
  boxOf,
  expectActionsShown,
  groupOf,
  rowBoxes,
  tabUntilFocused,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// A bubble's actions float on its bottom edge as a pill and cover nothing
// (fixture `src/__tests__/browser/courier-bubble-line-room.tsx`: the real list
// under the bubble view's skin, bubbles ending in each kind of content and
// followed by each kind of item). Off a phone the pill takes no room: no row
// moves when it shows, and it stays clear of its own bubble's content and of
// the content of what follows. On a phone a tap shows the actions over the
// list, in a layer outside the rows, so no row moves for them either. Boxes
// and real input, so a real browser.

declare global {
  interface Window {
    __linkTaps?: string[];
    __events?: string[];
  }
}

interface BubbleCase {
  readonly name: string;
  /** The words the bubble opens with, which no other bubble shares. */
  readonly text: string;
  /** What is drawn right after the bubble; `null` for the last thing in the list. */
  readonly next: ((page: Page) => Locator) | null;
  /**
   * How far the pill may reach into the next item's box. An item of the same
   * turn sits 8px below, which the pill's 8px hang just reaches; the rest
   * are a row away.
   */
  readonly maxBoxOverlap: number;
  /** How far the pill hangs below its bubble's bottom edge. */
  readonly hang: number;
  /** A "Ran on" footer stands under the bubble, which the pill must clear. */
  readonly footer: boolean;
  /** Sent and not yet taken by the bot: its bubble draws the thin bar. */
  readonly onItsWay: boolean;
}

const IN_TURN_OVERLAP = 0;
/** The pill hangs 8px under every bubble, running or completed. */
const PILL_HANG = 8;

/** A bot's bubble or a person's, found as {@link groupOf} finds its group. */
function bubbleBox(page: Page, text: string): Locator {
  return groupOf(page, text).locator(ANY_BUBBLE_IN_GROUP).first();
}

function nextBubble(text: string): (page: Page) => Locator {
  return (page) => bubbleBox(page, text);
}

const CASES: ReadonlyArray<BubbleCase> = [
  {
    name: "one line, then an answered question of the same turn",
    text: "Oneline:",
    next: (page) => page.getByTestId("courier-answered-question"),
    maxBoxOverlap: IN_TURN_OVERLAP,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text, then a decided approval of the same turn",
    text: "Answered:",
    next: (page) =>
      page.locator('[data-message-id="message-2"] [data-activity-group]'),
    maxBoxOverlap: IN_TURN_OVERLAP,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text, then the next bubble of the same turn",
    text: "Pair first:",
    next: nextBubble("Pair second:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text ending its row, then another bot row",
    text: "Pair second:",
    next: nextBubble("Next bot:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "wrapped text, then a bubble ending in code",
    text: "Next bot:",
    next: nextBubble("Code:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "code block",
    text: "Code:",
    next: nextBubble("Table:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "table",
    text: "Table:",
    next: nextBubble("Image:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "image",
    text: "Image:",
    next: nextBubble("Quote:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "a quote strip leading the message",
    text: "Quote:",
    next: nextBubble("List:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "list",
    text: "List:",
    next: nextBubble("Last bot:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "the last bot bubble of a run, then a person's bubble",
    text: "Last bot:",
    next: nextBubble("Person short:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's one line, then their long message",
    text: "Person short:",
    next: nextBubble("Line 0 of a long message"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's long message with Show more, then their next bubble",
    text: "Line 0 of a long message",
    next: nextBubble("Person wrapped:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's wrapped text, then the bot's row",
    text: "Person wrapped:",
    next: nextBubble("End:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's bubble, then a day label",
    text: "Person before day:",
    next: (page) =>
      page.locator('[data-message-id="message-16"] > span').first(),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's first bubble, then the bot's row",
    text: "Person one:",
    next: nextBubble("Oneline:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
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
    maxBoxOverlap: IN_TURN_OVERLAP,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's bubble with a 'Ran on' footer, then a running turn",
    text: "Person footer:",
    next: nextBubble("block:running-one"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: true,
    onItsWay: false,
  },
  {
    name: "a short bot bubble, its time right under the text",
    text: "block:short-bot",
    next: nextBubble("row:message-25"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "a short person bubble, then a bubble with a link",
    text: "row:message-25",
    next: nextBubble("Link:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "person's message sent and waiting for the bot, the last row",
    text: "Person waiting:",
    next: null,
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: true,
  },
  {
    name: "running turn, first send, then its second",
    text: "block:running-one",
    next: nextBubble("block:running-two"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "running turn, second send, then its third",
    text: "block:running-two",
    next: nextBubble("block:running-three"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "running turn, its last send so far, then a waiting message",
    text: "block:running-three",
    next: nextBubble("Person waiting:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
];

const ALL_CASES: ReadonlyArray<BubbleCase> = [...CASES, ...NEW_CASES];

/** In the group chat (`?group=1`): a teammate's bubble and the bot's answer beside its mascot. */
const GROUP_CASES: ReadonlyArray<BubbleCase> = [
  {
    name: "a teammate's bubble under their name, then the bot's answer",
    text: "Teammate one:",
    next: nextBubble("Reply to teammate:"),
    maxBoxOverlap: 0,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
  {
    name: "the bot's bubble beside its mascot, then its decided approval",
    text: "Reply to teammate:",
    next: (page) =>
      page.locator('[data-message-id="message-23"] [data-activity-group]'),
    maxBoxOverlap: IN_TURN_OVERLAP,
    hang: PILL_HANG,
    footer: false,
    onItsWay: false,
  },
];

function caseNamed(text: string): BubbleCase {
  const found = ALL_CASES.find((candidate) => candidate.text === text);
  if (found === undefined) throw new Error(`no case opens with ${text}`);
  return found;
}

const ANSWERED_CASE = caseNamed("Oneline:");
const PERSON_CASE = caseNamed("Person wrapped:");
const LINK_CASE = caseNamed("Link:");
const APPROVAL_CASE = caseNamed("Answered:");
const FOOTER_CASE = caseNamed("Person footer:");
const RUNNING_CASE = caseNamed("block:running-two");
/** The last row of the conversation: the list rests on it when it opens. */
const LAST_CASE = caseNamed("Person waiting:");

/**
 * Every row's height at rest, as `main` draws them without the pill (445434d45e
 * with only this fixture and spec on it, at the sandbox's and CI's fonts): the
 * pill takes no room, so no row may differ. Rows by their key.
 */
const ROW_HEIGHTS: Record<
  "desktop" | "phone" | "group",
  Record<string, number>
> = {
  desktop: {
    "message-0": 118,
    "message-1": 108,
    "message-2": 118,
    "message-3": 100,
    "message-3#pair-second": 100,
    "message-4": 100,
    "message-5": 206,
    "message-6": 280.6,
    "message-7": 188,
    "message-8": 133,
    "message-9": 148,
    "message-10": 100,
    "message-11": 76,
    "message-12": 216,
    "message-13": 100,
    "message-14": 100,
    "message-15": 76,
    "message-16": 118,
    "message-17": 100,
    "message-18": 128,
    "message-19": 96,
    "message-20": 58,
    "message-20#running-three": 68,
    "message-20#running-two": 58,
    "message-21": 76,
    "message-24": 76,
    "message-25": 76,
  },
  group: {
    "message-0": 118,
    "message-1": 108,
    "message-2": 118,
    "message-3": 100,
    "message-3#pair-second": 100,
    "message-4": 100,
    "message-5": 206,
    "message-6": 280.6,
    "message-7": 188,
    "message-8": 133,
    "message-9": 148,
    "message-10": 100,
    "message-11": 76,
    "message-12": 216,
    "message-13": 100,
    "message-14": 100,
    "message-15": 76,
    "message-16": 118,
    "message-17": 100,
    "message-18": 128,
    "message-19": 96,
    "message-20": 58,
    "message-20#running-three": 68,
    "message-20#running-two": 58,
    "message-21": 76,
    "message-22": 120,
    "message-23": 152,
    "message-24": 76,
    "message-25": 76,
  },
  phone: {
    "message-0": 131,
    "message-1": 108,
    "message-2": 166,
    "message-3": 106,
    "message-3#pair-second": 130,
    "message-4": 106,
    "message-5": 188,
    "message-6": 262.6,
    "message-7": 170,
    "message-8": 115,
    "message-9": 130,
    "message-10": 113,
    "message-11": 58,
    "message-12": 198,
    "message-13": 137,
    "message-14": 113,
    "message-15": 65,
    "message-16": 131,
    "message-17": 106,
    "message-18": 149,
    "message-19": 85,
    "message-20": 58,
    "message-20#running-three": 65,
    "message-20#running-two": 58,
    "message-21": 89,
    "message-24": 65,
    "message-25": 65,
  },
};

/** The fixture's running turn: its row's message id is `message-20`. */
const RUNNING_ROW_INDEX = 20;

async function openAt(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}${query}`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

async function openFixture(page: Page): Promise<void> {
  await openAt(page, "");
}

/** The same conversation with a teammate writing in it: a group chat. */
async function openGroupFixture(page: Page): Promise<void> {
  await openAt(page, "?group=1");
}

/** The drawn rows of one message by key, with their heights. */
async function heightsOfRowsOf(
  page: Page,
  messageId: string,
): Promise<Record<string, number>> {
  return page.evaluate((id) => {
    const heights: Record<string, number> = {};
    for (const row of document.querySelectorAll(
      `[data-message-id="${id}"][data-row-key]`,
    )) {
      heights[row.getAttribute("data-row-key") ?? ""] =
        row.getBoundingClientRect().height;
    }
    return heights;
  }, messageId);
}

/** Every row's height, read down the whole list a screen at a time. */
async function restingRowHeights(page: Page): Promise<Record<string, number>> {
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

interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
  readonly pill: Locator;
  readonly actions: Locator;
  /** What follows the bubble; `null` for the last thing in the list. */
  readonly next: Locator | null;
}

async function subjectOf(page: Page, bubbleCase: BubbleCase): Promise<Subject> {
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

function nextOf(subject: Subject): Locator {
  if (subject.next === null)
    throw new Error("this bubble has nothing after it");
  return subject.next;
}

interface PillReading {
  /** How far the pill's top is above the lowest painted content it overlaps sideways (negative: clear). */
  readonly ownContentOverlap: number;
  /** How far the pill's bottom is below the next item's first content (negative: clear). */
  readonly nextContentOverlap: number;
  /** How far the pill's bottom reaches into the next item's box. */
  readonly nextBoxOverlap: number;
  /** How far the pill's bottom is below its row's bottom. */
  readonly belowRow: number;
  /** How far the pill's bottom hangs below its bubble's bottom edge. */
  readonly hang: number;
  /** The row's face and name elements (mascot, avatar, name line) the pill was checked against. */
  readonly authorElements: number;
  /** How many of them the pill's box intersects. */
  readonly authorIntersections: number;
  /** The pill's left edge and right edge, from the bubble's left edge. */
  readonly pillLeftIn: number;
  readonly pillRightIn: number;
  readonly pillHeight: number;
  readonly bubbleWidth: number;
  /** `beside` (the strip standing off the bubble's side) or `edge` (the float on its bottom edge). */
  readonly placement: string | null;
  /** Beside: how far the strip's centre is from the bubble's centre, and the gap between them. */
  readonly centreOffset: number;
  readonly sideGap: number;
  /** How far the pill's bottom is below the top of a "Ran on" footer's text it overlaps sideways (negative: clear). */
  readonly footerOverlap: number;
}

/** Measures the shown pill against its bubble's content and what follows. */
async function readPill(
  subject: Subject,
  next: ElementHandle<Element> | null,
): Promise<PillReading> {
  return subject.group.evaluate((group, nextElement) => {
    const pill = group.querySelector('[data-testid="courier-bubble-line"]');
    const bubble =
      group.querySelector("[data-courier-bubble]") ??
      group.querySelector(':scope > [tabindex="-1"]');
    if (pill === null || bubble === null) throw new Error("no pill or bubble");
    const pillEl: Element = pill;
    const p = pill.getBoundingClientRect();
    const overlapsSideways = (r: DOMRect): boolean =>
      r.right > p.left && r.left < p.right;

    // The content boxes a text node or a block draws, less what a clamp cuts away.
    function clippedBottom(node: Element, rect: DOMRect): number {
      let bottom = rect.bottom;
      for (
        let el: Element | null = node;
        el !== null && el !== group;
        el = el.parentElement
      ) {
        if (getComputedStyle(el).overflowY !== "visible") {
          bottom = Math.min(bottom, el.getBoundingClientRect().bottom);
        }
      }
      return bottom;
    }
    function textRects(
      root: Element,
    ): Array<{ rect: DOMRect; bottom: number }> {
      const found: Array<{ rect: DOMRect; bottom: number }> = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t !== null; t = walker.nextNode()) {
        if ((t.textContent ?? "").trim() === "" || pillEl.contains(t)) continue;
        const range = document.createRange();
        range.selectNodeContents(t);
        const owner = t.parentElement;
        if (owner === null) continue;
        for (const rect of Array.from(range.getClientRects())) {
          const bottom = clippedBottom(owner, rect);
          // Text cut away entirely paints nothing.
          if (bottom <= rect.top + 0.5) continue;
          found.push({ rect, bottom });
        }
      }
      return found;
    }

    let ownBottomOverlap = Number.NEGATIVE_INFINITY;
    const own: Array<{ rect: DOMRect; bottom: number }> = textRects(bubble);
    for (const el of bubble.querySelectorAll(
      "img, table, pre, button, [data-courier-bubble-stamp]",
    )) {
      if (pill.contains(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) own.push({ rect, bottom: clippedBottom(el, rect) });
    }
    for (const { rect, bottom } of own) {
      if (!overlapsSideways(rect)) continue;
      ownBottomOverlap = Math.max(ownBottomOverlap, bottom - p.top);
    }

    // What follows the bubble: how far the pill reaches into its box and its content.
    function readNext(next: Element | null): {
      contentOverlap: number;
      boxOverlap: number;
    } {
      if (next === null) {
        return {
          contentOverlap: Number.NEGATIVE_INFINITY,
          boxOverlap: Number.NEGATIVE_INFINITY,
        };
      }
      const rects = textRects(next).map((t) => t.rect);
      for (const el of next.querySelectorAll("svg, img"))
        rects.push(el.getBoundingClientRect());
      const tops = rects
        .filter((r) => r.height > 0 && overlapsSideways(r))
        .map((r) => r.top);
      return {
        contentOverlap:
          tops.length > 0
            ? p.bottom - Math.min(...tops)
            : Number.NEGATIVE_INFINITY,
        boxOverlap: p.bottom - next.getBoundingClientRect().top,
      };
    }
    // Anything the group draws beside its bubble and the pill: the footer.
    function footerOverlapOf(): number {
      const tops: number[] = [];
      for (const child of Array.from(group.children)) {
        if (child === bubble || child.contains(pill)) continue;
        for (const { rect } of textRects(child)) {
          if (overlapsSideways(rect)) tops.push(rect.top);
        }
      }
      return tops.length === 0
        ? Number.NEGATIVE_INFINITY
        : p.bottom - Math.min(...tops);
    }
    const following = readNext(nextElement);
    // The face column's mascot or avatar and a teammate's name line.
    const rowEl = group.closest("[data-row-key]");
    const authorRects: DOMRect[] = [];
    if (rowEl !== null) {
      for (const el of rowEl.querySelectorAll(
        '[data-testid^="bot-mascot-"], [data-testid="person-avatar"], [data-courier-author] span.truncate',
      )) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) authorRects.push(rect);
      }
    }
    const bubbleRect = bubble.getBoundingClientRect();
    const row = group.closest("[data-row-key]");
    return {
      ownContentOverlap: ownBottomOverlap,
      nextContentOverlap: following.contentOverlap,
      nextBoxOverlap: following.boxOverlap,
      belowRow:
        row === null ? 0 : p.bottom - row.getBoundingClientRect().bottom,
      hang: p.bottom - bubbleRect.bottom,
      footerOverlap: footerOverlapOf(),
      authorElements: authorRects.length,
      authorIntersections: authorRects.filter(
        (r) =>
          r.right > p.left &&
          r.left < p.right &&
          r.bottom > p.top &&
          r.top < p.bottom,
      ).length,
      pillLeftIn: p.left - bubbleRect.left,
      pillRightIn: p.right - bubbleRect.left,
      pillHeight: p.height,
      bubbleWidth: bubbleRect.width,
      placement: pill.getAttribute("data-placement"),
      centreOffset:
        (p.top + p.bottom) / 2 - (bubbleRect.top + bubbleRect.bottom) / 2,
      sideGap: Math.min(
        Math.abs(p.left - bubbleRect.right),
        Math.abs(bubbleRect.left - p.right),
      ),
    };
  }, next);
}

async function expectPillClear(
  subject: Subject,
  bubbleCase: BubbleCase,
  testInfo: TestInfo,
): Promise<PillReading> {
  // A target that does not resolve throws here: it must fail, not pass unchecked.
  const next =
    subject.next === null ? null : await subject.next.elementHandle();
  const reading = await readPill(subject, next);
  testInfo.annotations.push({
    type: "pill",
    description: JSON.stringify(reading),
  });
  // Touching the content is allowed; covering any of it is not.
  expect(reading.ownContentOverlap).toBeLessThanOrEqual(0.5);
  expect(reading.nextContentOverlap).toBeLessThanOrEqual(0.5);
  expect(reading.nextBoxOverlap).toBeLessThanOrEqual(
    bubbleCase.maxBoxOverlap + 0.5,
  );
  // A row paints only inside its own box.
  expect(reading.belowRow).toBeLessThanOrEqual(0.5);
  if (reading.placement === "edge") {
    // A bubble that fills its column: the float hangs under it, 20px tall.
    expect(reading.hang).toBeCloseTo(bubbleCase.hang, 0);
    expect(reading.pillHeight).toBeCloseTo(20, 0);
  } else {
    // Otherwise the strip stands 8px off the bubble's side, centred on it.
    expect(reading.placement).toBe("beside");
    expect(Math.abs(reading.sideGap - 8)).toBeLessThanOrEqual(1);
    expect(Math.abs(reading.centreOffset)).toBeLessThanOrEqual(1);
    expect(reading.pillHeight).toBeCloseTo(28, 0);
  }
  if (bubbleCase.onItsWay) {
    // The corner reads the time, as any bubble's does, and no waiting label;
    // the bar is drawn over the bubble.
    const stamp = subject.group.locator("[data-courier-bubble-stamp]");
    await expect(stamp.locator("time")).toHaveCount(1);
    await expect(stamp).not.toContainText("waiting for");
    await expect(
      subject.group.locator('[data-testid="courier-sending-bar"]'),
    ).toHaveCount(1);
  }
  if (bubbleCase.footer) {
    // The footer's text is there to be cleared, not absent: the float on the
    // edge stands over it sideways; the strip beside the bubble does not.
    if (reading.placement === "edge") {
      expect(reading.footerOverlap).toBeGreaterThan(Number.NEGATIVE_INFINITY);
    }
    expect(reading.footerOverlap).toBeLessThanOrEqual(0.5);
  }
  return reading;
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: shot });
  await testInfo.attach(name, { path: shot, contentType: "image/png" });
}

async function setTheme(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate(
    (next) => window.__courierBubbleLineRoom?.setTheme(next),
    mode,
  );
  await expect(page.locator("html")).toHaveClass(
    mode === "dark" ? /\bdark\b/ : /\blight\b/,
  );
  await nextFrames(page, 4);
}

/** Hovers a bubble where its text is, away from the pill's corner. */
async function hoverBubble(subject: Subject): Promise<void> {
  await subject.bubble.hover({ position: { x: 30, y: 10 } });
}

test.describe("desktop 1000x900", () => {
  test.use({ viewport: { width: 1000, height: 900 } });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.desktop);
  });

  for (const bubbleCase of ALL_CASES) {
    test(`hover: ${bubbleCase.name}`, async ({ page }, testInfo) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      await expect(subject.pill).toHaveCSS("position", "absolute");
      const rowsBefore = await rowBoxes(page);

      await hoverBubble(subject);
      await expectActionsShown(subject.actions);
      await nextFrames(page, 4);

      await expectPillClear(subject, bubbleCase, testInfo);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
      if (bubbleCase === FOOTER_CASE) {
        await picture(page, testInfo, "pill-review-footer");
      }
      if (bubbleCase === RUNNING_CASE) {
        await picture(page, testInfo, "pill-review-running");
      }
    });
  }

  test("keyboard focus: the answered question's bubble opens its pill clear of the card", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const rowsBefore = await rowBoxes(page);

    // From the bubble, which is not in the tab order itself, real Tab presses
    // reach its first action: Reply.
    await subject.bubble.focus();
    await tabUntilFocused(page, "Reply");
    await expectActionsShown(subject.actions);
    await nextFrames(page, 4);

    await expectPillClear(subject, ANSWERED_CASE, testInfo);
    expect(await rowBoxes(page)).toEqual(rowsBefore);
  });

  for (const mode of ["light", "dark"] as const) {
    for (const [label, bubbleCase] of [
      ["answered", ANSWERED_CASE],
      ["person", PERSON_CASE],
    ] as const) {
      test(`${mode} theme: ${label} bubble`, async ({ page }, testInfo) => {
        await openFixture(page);
        await setTheme(page, mode);
        const subject = await subjectOf(page, bubbleCase);

        await hoverBubble(subject);
        await expectActionsShown(subject.actions);
        await nextFrames(page, 4);

        await expectPillClear(subject, bubbleCase, testInfo);
        await picture(page, testInfo, `pill-${label}-${mode}`);
      });
    }
  }

  test("a running turn that gains a send keeps its earlier rows' heights and their pills inside them", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const runningId = `message-${String(RUNNING_ROW_INDEX)}`;
    await subjectOf(page, RUNNING_CASE);
    const heightsBefore = await heightsOfRowsOf(page, runningId);
    // One row per send so far.
    expect(Object.keys(heightsBefore)).toHaveLength(3);

    await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
    await expect(bubbleBox(page, "block:running-four")).toBeVisible();
    await nextFrames(page, 10);

    const heightsAfter = await heightsOfRowsOf(page, runningId);
    expect(Object.keys(heightsAfter)).toHaveLength(4);
    // The send that was last drew 10px of room under it that a part with a
    // send after it does not (main's own layout), so it now matches the other
    // parts; every other earlier row keeps its height.
    const wasLastKey = `${runningId}#running-three`;
    for (const [key, height] of Object.entries(heightsBefore)) {
      expect(heightsAfter[key]).toBe(
        key === wasLastKey ? heightsAfter[`${runningId}#running-two`] : height,
      );
    }

    // Every part, the earlier ones and the new last, keeps its pill in its row.
    const afterCases: ReadonlyArray<BubbleCase> = [
      {
        ...RUNNING_CASE,
        text: "block:running-one",
        next: nextBubble("block:running-two"),
      },
      { ...RUNNING_CASE, next: nextBubble("block:running-three") },
      {
        ...caseNamed("block:running-three"),
        next: nextBubble("block:running-four"),
      },
      {
        ...caseNamed("block:running-three"),
        text: "block:running-four",
        next: nextBubble("Person waiting:"),
      },
    ];
    for (const bubbleCase of afterCases) {
      const part = await subjectOf(page, bubbleCase);
      await hoverBubble(part);
      await expectActionsShown(part.actions);
      await nextFrames(page, 4);
      await expectPillClear(part, bubbleCase, testInfo);
      await page.mouse.move(1, 1);
    }
  });

  test("a list following its end stays at the end while the last bubble is hovered or focused", async ({
    page,
  }) => {
    await openFixture(page);
    const scroller = page.locator(SCROLLER);
    const atEnd = (): Promise<number> =>
      scroller.evaluate((el) =>
        Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop),
      );
    const subject = await subjectOf(page, LAST_CASE);
    expect(await atEnd()).toBeLessThanOrEqual(1);

    await hoverBubble(subject);
    await expectActionsShown(subject.actions);
    for (let frame = 0; frame < 5; frame += 1) {
      await nextFrames(page, 6);
      expect(await atEnd()).toBeLessThanOrEqual(1);
    }

    await page.mouse.move(1, 1);
    await subject.actions.getByRole("button").first().focus();
    for (let frame = 0; frame < 5; frame += 1) {
      await nextFrames(page, 6);
      expect(await atEnd()).toBeLessThanOrEqual(1);
    }
  });
});

test.describe("group chat, desktop 1000x900", () => {
  test.use({ viewport: { width: 1000, height: 900 } });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openGroupFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.group);
  });

  for (const bubbleCase of GROUP_CASES) {
    test(`hover: ${bubbleCase.name}`, async ({ page }, testInfo) => {
      await openGroupFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      await expect(subject.pill).toHaveCSS("position", "absolute");
      const rowsBefore = await rowBoxes(page);

      await hoverBubble(subject);
      await expectActionsShown(subject.actions);
      await nextFrames(page, 4);

      const reading = await expectPillClear(subject, bubbleCase, testInfo);
      // By the bubble's left corner, inside its left half, clear of the face
      // column and the name line that stand beside and above the bubble.
      if (reading.placement === "edge") {
        expect(reading.pillLeftIn).toBeGreaterThanOrEqual(0);
        expect(reading.pillRightIn).toBeLessThanOrEqual(
          reading.bubbleWidth / 2,
        );
      } else {
        // The strip stands right of the bubble, away from the face column.
        expect(reading.pillLeftIn).toBeGreaterThanOrEqual(reading.bubbleWidth);
      }
      expect(reading.authorElements).toBeGreaterThan(0);
      expect(reading.authorIntersections).toBe(0);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
    });
  }
});

async function openLine(page: Page, subject: Subject): Promise<void> {
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  await subject.bubble.tap({ position: { x: 30, y: 10 } });
  await expectActionsShown(touchStrip(page));
  await nextFrames(page, 4);
}

/** The strip a tap shows: drawn over the list in the conversation's layer, not in a row. */
function touchStrip(page: Page): Locator {
  return page
    .locator('[data-testid="courier-touch-layer"]')
    .locator('[data-testid="courier-bubble-line"]');
}

/** A real touch at a point, which lands on whatever is there. */
async function touchAt(
  page: Page,
  x: number,
  y: number,
  testInfo: TestInfo,
): Promise<ReadonlyArray<string>> {
  await page.evaluate(() => {
    window.__events = [];
    for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
      document.addEventListener(
        type,
        (event) => {
          const hit = event.target instanceof Element ? event.target : null;
          // A press on a button's own text counts for the button.
          const t = hit?.closest("button, a") ?? hit;
          window.__events?.push(
            `${type}:${t?.tagName ?? "?"}:${t?.getAttribute("aria-label") ?? t?.getAttribute("data-slot") ?? ""}`,
          );
        },
        true,
      );
    }
  });
  await page.touchscreen.tap(x, y);
  const events = await page.evaluate(() => window.__events ?? []);
  testInfo.annotations.push({
    type: "events",
    description: JSON.stringify(events),
  });
  await nextFrames(page, 4);
  return events;
}

/**
 * How many px tall the hit area of a button is: from its centre, points up and
 * down in 1px steps while `elementFromPoint` still finds the button.
 */
async function hitSpanOf(button: Locator): Promise<number> {
  return button.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const x = (rect.left + rect.right) / 2;
    const middle = (rect.top + rect.bottom) / 2;
    const reaches = (y: number): boolean =>
      el.contains(document.elementFromPoint(x, y));
    let up = 0;
    while (up < 80 && reaches(middle - up - 1)) up += 1;
    let down = 0;
    while (down < 80 && reaches(middle + down + 1)) down += 1;
    return up + down + 1;
  });
}

/** What `elementFromPoint` finds at a point sits inside `locator`. */
async function hitIsIn(
  locator: Locator,
  x: number,
  y: number,
): Promise<boolean> {
  return locator.evaluate(
    (el, point) => el.contains(document.elementFromPoint(point.x, point.y)),
    { x, y },
  );
}

test.describe("phone 390x844", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.phone);
  });

  for (const bubbleCase of ALL_CASES.filter((c) => c.next !== null)) {
    // The coordinator is choosing the fallback for a message with no clear spot for its strip (tight stacks, an inline-link line, a top sliver): this case waits on it.
    test(`tap: ${bubbleCase.name}`, async ({ page }) => {
      test.fixme(
        bubbleCase === APPROVAL_CASE,
        "waits on the coordinator's choice of fallback for a message with no clear spot for its strip",
      );
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      const rowsBefore = await rowBoxes(page);

      await openLine(page, subject);

      // The actions are drawn over the list, not in the bubble's row, so no
      // row moves for them.
      await expect(touchStrip(page)).toHaveCount(1);
      await expect(
        subject.group.getByTestId("courier-bubble-line"),
      ).toHaveCount(0);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
    });
  }
  // The coordinator is choosing the fallback for a message with no clear spot for its strip (tight stacks, an inline-link line, a top sliver): this case waits on it.
  test.fixme("a tap on the decided approval under an opened line opens the approval", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    await openLine(page, subject);

    const box = await boxOf(trigger);
    const x = box.left + 30;
    // Its top edge: the strip never stands over a control, so a tap there
    // reaches the control.
    expect(await hitIsIn(trigger, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    // The press and the release both land on the approval's own button.
    expect(events).toEqual([
      "pointerdown:BUTTON:Approved 1 request",
      "mousedown:BUTTON:Approved 1 request",
      "mouseup:BUTTON:Approved 1 request",
      "click:BUTTON:Approved 1 request",
    ]);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
  });
});

test.describe("phone 390x844, a clipped tight stack", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("with the bubble's upper edge under the list's top, a tap at the approval's top edge fires the approval, not Reply", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    // The bubble's top 16px are above the list's top edge.
    const list = await boxOf(page.locator(SCROLLER));
    const bubble = await boxOf(subject.bubble);
    await page
      .locator(SCROLLER)
      .evaluate(
        (el, by) => el.scrollBy({ top: by }),
        bubble.top - (list.top - 16),
      );
    await nextFrames(page, 12);
    const now = await boxOf(subject.bubble);
    await page.touchscreen.tap(now.left + 24, list.top + 40);
    await nextFrames(page, 12);

    const box = await boxOf(trigger);
    const x = box.left + 30;
    expect(await hitIsIn(trigger, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    expect(events).toEqual([
      "pointerdown:BUTTON:Approved 1 request",
      "mousedown:BUTTON:Approved 1 request",
      "mouseup:BUTTON:Approved 1 request",
      "click:BUTTON:Approved 1 request",
    ]);
  });
});

test.describe("phone 390x844, a message with no clear spot for its actions", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  // The coordinator is choosing the fallback for a message with no clear spot for its strip (tight stacks, an inline-link line, a top sliver): this case waits on it.
  test.fixme("a tight stack with the bubble's upper edge clipped: the tap reaches the bubble and no strip shows", async ({
    page,
  }) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const list = await boxOf(page.locator(SCROLLER));
    const bubble = await boxOf(subject.bubble);
    await page
      .locator(SCROLLER)
      .evaluate(
        (el, by) => el.scrollBy({ top: by }),
        bubble.top - (list.top - 16),
      );
    await nextFrames(page, 12);
    const now = await boxOf(subject.bubble);
    await page.evaluate(() => {
      window.__events = [];
      document.addEventListener(
        "click",
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          window.__events?.push(
            target?.closest("[data-courier-bubble-box]") === null
              ? "elsewhere"
              : "bubble",
          );
        },
        true,
      );
    });

    await page.touchscreen.tap(now.left + 24, list.top + 40);
    await nextFrames(page, 12);

    // The tap was a tap on the bubble: the message let go because nowhere in
    // view is clear of the cards above and below it and of their words.
    expect(await page.evaluate(() => window.__events)).toEqual(["bubble"]);
    await expect(touchStrip(page)).toHaveCount(0);
  });
});

test.describe("tablet 820x1180, touch", () => {
  // Wide enough for the pill, but a finger drives it: Chrome reports a coarse
  // pointer only while it emulates a mobile device, so the actions are the
  // line under the bubble, as on a phone, and never the pill.
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test("the actions are drawn over the list: nothing at rest, and no row moves for a tap", async ({
    page,
  }) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    await expect(touchStrip(page)).toHaveCount(0);
    const rowsBefore = await rowBoxes(page);

    await openLine(page, subject);

    await expect(touchStrip(page)).toHaveCSS("position", "absolute");
    expect(await rowBoxes(page)).toEqual(rowsBefore);
  });

  // The coordinator is choosing the fallback for a message with no clear spot for its strip (tight stacks, an inline-link line, a top sliver): this case waits on it.
  test.fixme("a tap on the decided approval under an opened line opens the approval, not the details", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    await openLine(page, subject);
    await picture(page, testInfo, "pill-review-tablet-open");

    const box = await boxOf(trigger);
    const x = box.left + 30;
    expect(await hitIsIn(trigger, x, box.top + 2)).toBe(true);

    const events = await touchAt(page, x, box.top + 2, testInfo);

    // The press and the release both land on the approval's own button.
    expect(events).toEqual([
      "pointerdown:BUTTON:Approved 1 request",
      "mousedown:BUTTON:Approved 1 request",
      "mouseup:BUTTON:Approved 1 request",
      "click:BUTTON:Approved 1 request",
    ]);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
  });

  test("a tap on the answered question's toggle under an opened line opens the card, not the details", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const toggle = nextOf(subject).locator("button[aria-expanded]").first();
    await openLine(page, subject);

    const box = await boxOf(toggle);
    const x = box.left + 30;
    expect(await hitIsIn(toggle, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    // The press and the release both land on the toggle itself.
    expect(
      events.map((event) => event.split(":")[0] + ":" + event.split(":")[1]),
    ).toEqual([
      "pointerdown:BUTTON",
      "mousedown:BUTTON",
      "mouseup:BUTTON",
      "click:BUTTON",
    ]);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
  });

  test("a tap on a link in the bubble's last line reaches the link under an opened line", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, LINK_CASE);
    const link = subject.group.getByRole("link", { name: "the release notes" });
    await openLine(page, subject);
    await page.evaluate(() => {
      window.__linkTaps = [];
      document.addEventListener(
        "click",
        (event) => {
          // Staying on the page: the click is only recorded.
          event.preventDefault();
          const target = event.target instanceof Element ? event.target : null;
          window.__linkTaps?.push(
            target?.closest("a")?.textContent ??
              target?.closest("button")?.getAttribute("aria-label") ??
              "elsewhere",
          );
        },
        true,
      );
    });

    const box = await boxOf(link);
    // The link's own bottom edge, where the line used to reach over it.
    const x = (box.left + box.right) / 2;
    expect(await hitIsIn(link, x, box.bottom - 2)).toBe(true);
    await touchAt(page, x, box.bottom - 2, testInfo);

    expect(await page.evaluate(() => window.__linkTaps)).toEqual([
      "the release notes",
    ]);
  });

  for (const [label, bubbleCase] of [
    ["answered question", ANSWERED_CASE],
    ["decided approval", APPROVAL_CASE],
  ] as const) {
    // The coordinator is choosing the fallback for a message with no clear spot for its strip (tight stacks, an inline-link line, a top sliver): this case waits on it.
    test(`opened, its buttons keep 44px of height and leave what follows its own: ${label}`, async ({
      page,
    }) => {
      test.fixme(
        bubbleCase === APPROVAL_CASE,
        "waits on the coordinator's choice of fallback for a message with no clear spot",
      );
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      const next = nextOf(subject);
      await openLine(page, subject);

      // Details is the trigger the touch scope once left without a hit area:
      // it must be there to be measured.
      await expect(
        touchStrip(page).getByRole("button", { name: "Message details" }),
      ).toHaveCount(1);
      const buttons = touchStrip(page).getByRole("button");
      const count = await buttons.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        // The hit area is one run of points that reach the button, 44px or more.
        expect(await hitSpanOf(buttons.nth(i))).toBeGreaterThanOrEqual(44);
      }

      // What follows keeps its own controls: the strip covers none of them.
      const controls = next.getByRole("button");
      const controlCount = await controls.count();
      for (let i = 0; i < controlCount; i += 1) {
        const control = controls.nth(i);
        const at = await boxOf(control);
        expect(
          await hitIsIn(
            control,
            (at.left + at.right) / 2,
            (at.top + at.bottom) / 2,
          ),
        ).toBe(true);
      }
    });
  }
  for (const bubbleCase of GROUP_CASES) {
    test(`group chat: the strip a tap shows stays clear of its author: ${bubbleCase.name}`, async ({
      page,
    }) => {
      await openGroupFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      await openLine(page, subject);

      // The strip never reaches the face column or the name above the bubble.
      const line = await boxOf(touchStrip(page));
      const authors = await subject.group.evaluate((group, box) => {
        const row = group.closest("[data-row-key]");
        const rects: Array<{
          left: number;
          right: number;
          top: number;
          bottom: number;
        }> = [];
        for (const el of row?.querySelectorAll(
          '[data-testid^="bot-mascot-"], [data-testid="person-avatar"], [data-courier-author] span.truncate',
        ) ?? []) {
          const r = el.getBoundingClientRect();
          rects.push({
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
          });
        }
        return {
          count: rects.length,
          hits: rects.filter(
            (r) =>
              r.right > box.left &&
              r.left < box.right &&
              r.bottom > box.top &&
              r.top < box.bottom,
          ).length,
        };
      }, line);
      expect(authors.count).toBeGreaterThan(0);
      expect(authors.hits).toBe(0);
    });
  }
});
