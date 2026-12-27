import {
  expect,
  test,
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

interface BubbleCase {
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

const ALL_CASES: ReadonlyArray<BubbleCase> = [...CASES, ...NEW_CASES];

/** In the group chat (`?group=1`): a teammate's bubble and the bot's answer beside its mascot. */
const GROUP_CASES: ReadonlyArray<BubbleCase> = [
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
 * Every row's height at rest without the pill, where a row takes 8px under it
 * and a row that follows a run's end has extra room above it (10px on desktop,
 * 7px on a phone): the pill takes no room, so no row may differ. Rows by their
 * key.
 */
const ROW_HEIGHTS: Record<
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
const RUNNING_ROW_INDEX = 20;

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
  readonly pillHeight: number;
  readonly topOffset: number;
  readonly sideGap: number;
  readonly firstLineOverlap: boolean;
  readonly authorElements: number;
  readonly authorIntersections: number;
  readonly footerMeasured: boolean;
  readonly footerOverlap: number;
}

/** Measures the pill against its bubble's first text line and nearby author/footer content. */
async function readPill(subject: Subject): Promise<PillReading> {
  return subject.group.evaluate((group) => {
    const pill = group.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-line"]',
    );
    const pillGroup =
      pill?.closest<HTMLElement>("[data-courier-bubble-group]") ?? null;
    const bubble =
      pillGroup?.querySelector<HTMLElement>("[data-courier-bubble-box]") ??
      null;
    if (pill === null || pillGroup === null || bubble === null)
      throw new Error("no pill or bubble");
    const p = pill.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    const groupRect = pillGroup.getBoundingClientRect();
    const bubbleStartsAtColumnStart =
      b.left - groupRect.left < groupRect.right - b.right;
    const fitsInside = b.width >= p.width + 40;
    const textRects = (root: Element, requireFirstLine: boolean): DOMRect[] => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const rects: DOMRect[] = [];
      let node = walker.nextNode();
      while (node !== null) {
        if (
          node.parentElement !== null &&
          node.parentElement.closest(".sr-only") === null
        ) {
          const range = document.createRange();
          range.selectNodeContents(node);
          rects.push(
            ...Array.from(range.getClientRects()).filter(
              (rect) => rect.width > 1 && rect.height > 1,
            ),
          );
        }
        node = walker.nextNode();
      }
      if (
        requireFirstLine &&
        root.textContent.trim().length > 0 &&
        rects.length === 0
      )
        throw new Error("text has no measurable first line");
      return rects;
    };
    const overlaps = (a: DOMRect, b: DOMRect): boolean =>
      a.right > b.left &&
      a.left < b.right &&
      a.bottom > b.top &&
      a.top < b.bottom;
    const text = bubble.querySelector("[data-courier-stamp-body]") ?? bubble;
    const rects = textRects(text, true);
    const firstTop = Math.min(...rects.map((rect) => rect.top));
    const firstLine = rects.filter((rect) => Math.abs(rect.top - firstTop) < 1);
    const firstLineOverlap = firstLine.some((rect) => overlaps(rect, p));
    const row = pillGroup.closest("[data-row-key]");
    const authors = Array.from(
      row?.querySelectorAll(
        '[data-testid^="bot-mascot-"], [data-testid="person-avatar"], [data-courier-author] span.truncate',
      ) ?? [],
    );
    const authorIntersections = authors.filter((element) => {
      return textRects(element, false).some(
        (rect) => rect.width > 0 && rect.height > 0 && overlaps(rect, p),
      );
    }).length;
    const footer = Array.from(pillGroup.children).find(
      (child) =>
        child !== bubble &&
        child !== pill &&
        child.textContent.includes("Ran on"),
    );
    const footerRects =
      footer === undefined ? [] : Array.from(footer.getClientRects());
    const footerMeasured = footerRects.some(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    const footerOverlap = footerMeasured
      ? p.bottom - Math.min(...footerRects.map((rect) => rect.top))
      : Number.NaN;
    return {
      pillHeight: p.height,
      topOffset: p.top - b.top,
      sideGap: bubbleStartsAtColumnStart
        ? b.right - (fitsInside ? p.right : p.left)
        : (fitsInside ? p.left : p.right) - b.left,
      firstLineOverlap,
      authorElements: authors.length,
      authorIntersections,
      footerMeasured,
      footerOverlap,
    };
  });
}

async function expectTopPill(
  subject: Subject,
  bubbleCase: BubbleCase,
  testInfo: TestInfo,
): Promise<PillReading> {
  const reading = await readPill(subject);
  testInfo.annotations.push({
    type: "pill",
    description: JSON.stringify(reading),
  });
  expect(reading.firstLineOverlap, JSON.stringify(reading)).toBe(false);
  expect(Math.abs(reading.pillHeight - 32)).toBeLessThanOrEqual(1);
  expect(Math.abs(reading.topOffset + 19)).toBeLessThanOrEqual(1);
  expect(Math.abs(reading.sideGap - 20)).toBeLessThanOrEqual(1);
  if (bubbleCase.onItsWay) {
    // While held by the host, the corner shows the waiting bar in place of the time
    // (no "waiting for" text); the bar is drawn over the bubble.
    const stamp = subject.group.locator("[data-courier-bubble-stamp]");
    await expect(stamp.locator("time")).toHaveCount(0);
    await expect(stamp.getByTestId("courier-waiting-bar")).toBeVisible();
    await expect(stamp).not.toContainText("waiting for");
    await expect(
      subject.group.locator('[data-testid="courier-sending-bar"]'),
    ).toHaveCount(1);
  }
  if (bubbleCase.footer) {
    expect(reading.footerMeasured).toBe(true);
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

/** Makes room for the pill to rise into view without covering the bubble. */
async function makeRoomAbove(subject: Subject): Promise<void> {
  await subject.bubble.evaluate((bubble) => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("the transcript list is missing");
    const room =
      bubble.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (room < 24)
      scroller.scrollTop -= Math.min(scroller.scrollTop, 24 - room);
  });
  await nextFrames(subject.group.page(), 4);
}

/** Hovers the bubble's text area below the top pill. */
async function hoverBubble(subject: Subject): Promise<void> {
  await subject.bubble.hover({ position: { x: 30, y: 20 } });
}

test.describe("desktop 1000x900", () => {
  test.use({ viewport: { width: 1000, height: 900 } });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.desktop);
  });

  test("bubbles of one sender stand 8px apart, and a change of sender 18px", async ({
    page,
  }) => {
    await openFixture(page);
    // Walk bottom-to-top so each `subjectOf` call matches its upward scan from
    // the list's end instead of leaving later rows below the mounted window.
    for (const [from, to, expected] of [
      ["Person wrapped:", "End:", 18],
      ["Person short:", "Line 0 of a long message", 8],
      ["Last bot:", "Person short:", 18],
      ["Pair first:", "Pair second:", 8],
    ] as const) {
      const subject = await subjectOf(page, caseNamed(from));
      const upper = await subject.bubble.boundingBox();
      const lower = await bubbleBox(page, to).boundingBox();
      if (upper === null || lower === null) {
        throw new Error(`${from} and ${to} are not both drawn`);
      }
      const gap = lower.y - (upper.y + upper.height);
      expect(
        Math.abs(gap - expected),
        `${from} stands ${gap}px above ${to}, not ${expected}px`,
      ).toBeLessThanOrEqual(0.5);
    }
  });

  for (const bubbleCase of ALL_CASES) {
    test(`hover: ${bubbleCase.name}`, async ({ page }, testInfo) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      await expect(subject.pill).toHaveCSS("position", "sticky");
      await makeRoomAbove(subject);
      const rowsBefore = await rowBoxes(page);

      await hoverBubble(subject);
      await expectActionsShown(subject.actions);
      await nextFrames(page, 4);

      await expectTopPill(subject, bubbleCase, testInfo);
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
    await makeRoomAbove(subject);
    const rowsBefore = await rowBoxes(page);

    // From the bubble, which is not in the tab order itself, real Tab presses
    // reach its first action: Reply.
    await subject.bubble.focus();
    await tabUntilFocused(page, "Reply");
    await expectActionsShown(subject.actions);
    await nextFrames(page, 4);

    await expectTopPill(subject, ANSWERED_CASE, testInfo);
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

        await makeRoomAbove(subject);
        await hoverBubble(subject);
        await expectActionsShown(subject.actions);
        await nextFrames(page, 4);

        await expectTopPill(subject, bubbleCase, testInfo);
        await picture(page, testInfo, `pill-${label}-${mode}`);
      });
    }
  }

  test("a running turn that gains a send keeps every earlier row's height and their pills inside them", async ({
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
    for (const [key, height] of Object.entries(heightsBefore)) {
      expect(heightsAfter[key], key).toBe(height);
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
      await makeRoomAbove(part);
      await hoverBubble(part);
      await expectActionsShown(part.actions);
      await nextFrames(page, 4);
      await expectTopPill(part, bubbleCase, testInfo);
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
      await expect(subject.pill).toHaveCSS("position", "sticky");
      const rowsBefore = await rowBoxes(page);

      await hoverBubble(subject);
      await expectActionsShown(subject.actions);
      await nextFrames(page, 4);

      const reading = await expectTopPill(subject, bubbleCase, testInfo);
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
  await expect(focusOverlay(page)).toHaveCount(1);
  await expect(focusMenu(page)).toBeVisible();
  await nextFrames(page, 12);
}

/** The focus overlay a tap opens over the list, outside the rows. */
function focusOverlay(page: Page): Locator {
  return page.getByRole("dialog", { name: "Message actions" });
}

function focusMenu(page: Page): Locator {
  return page.getByTestId("courier-focus-menu");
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
    test(`tap: ${bubbleCase.name}`, async ({ page }) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      const rowsBefore = await rowBoxes(page);

      await openLine(page, subject);

      // Touch actions are in the focus overlay, not in the bubble's row.
      await expect(focusOverlay(page)).toHaveCount(1);
      await expect(
        subject.group.getByTestId("courier-bubble-line"),
      ).toHaveCount(0);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
    });
  }

  test("closing the overlay restores taps on the decided approval under the message", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    await openLine(page, subject);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);
    await expect(subject.pill).toHaveCount(0);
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
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(focusOverlay(page)).toHaveCount(0);
  });

  test("a dim tap over an answered card dismisses without opening it", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const toggle = nextOf(subject).locator("button[aria-expanded]").first();
    await openLine(page, subject);
    const box = await boxOf(toggle);
    const menu = await boxOf(focusMenu(page));
    const x = Math.max(box.left + 30, menu.right + 8);
    const y = box.top + 2;
    expect(x).toBeLessThan(box.right);
    expect(await hitIsIn(page.getByTestId("courier-focus-dim"), x, y)).toBe(
      true,
    );
    const events = await touchAt(page, x, y, testInfo);

    expect(events.every((event) => !event.includes(":BUTTON:"))).toBe(true);
    await expect(focusOverlay(page)).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

test.describe("phone 390x844, a message with a card right under it", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("with the bubble's upper edge clipped, a tap opens the overlay, and closing it leaves the approval's top edge hittable", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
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
    await expect(focusOverlay(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);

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
    await expect(focusOverlay(page)).toHaveCount(0);
  });
});

test.describe("tablet 820x1180, touch", () => {
  // Wide enough for the pill, but a finger drives it: Chrome reports a coarse
  // pointer only while it emulates a mobile device, so the actions open in the
  // focus overlay, as on a phone, and never the pill.
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test("the touch overlay opens without drawing a top pill or moving the rows", async ({
    page,
  }) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    await expect(focusOverlay(page)).toHaveCount(0);
    const rowsBefore = await rowBoxes(page);

    await openLine(page, subject);

    await expect(focusMenu(page)).toHaveCSS("position", "absolute");
    await expect(subject.pill).toHaveCount(0);
    expect(await rowBoxes(page)).toEqual(rowsBefore);
  });

  test("a dim tap over an approval dismisses without opening it", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const approval = nextOf(subject).locator("button").first();
    await approval.evaluate((element) => {
      element.style.transform = "translateX(260px)";
    });
    await openLine(page, subject);
    const box = await boxOf(approval);
    const menu = await boxOf(focusMenu(page));
    const x = Math.max(box.left + 30, menu.right + 8);
    const y = box.top + 2;
    expect(x).toBeLessThan(box.right);
    expect(await hitIsIn(page.getByTestId("courier-focus-dim"), x, y)).toBe(
      true,
    );
    const events = await touchAt(page, x, y, testInfo);

    expect(events.every((event) => !event.includes(":BUTTON:"))).toBe(true);
    await expect(focusOverlay(page)).toHaveCount(0);
    await expect(approval).toHaveAttribute("aria-expanded", "false");
  });

  test("after closing the overlay, a tap on the decided approval opens the approval, not the overlay", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    await openLine(page, subject);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);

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
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(focusOverlay(page)).toHaveCount(0);
  });

  test("after closing the overlay, a tap on the answered question's toggle opens the card, not the overlay", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const toggle = nextOf(subject).locator("button[aria-expanded]").first();
    await openLine(page, subject);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);

    const box = await boxOf(toggle);
    const x = box.left + 30;
    expect(await hitIsIn(toggle, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    expect(
      events.map((event) => event.split(":")[0] + ":" + event.split(":")[1]),
    ).toEqual([
      "pointerdown:BUTTON",
      "mousedown:BUTTON",
      "mouseup:BUTTON",
      "click:BUTTON",
    ]);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(focusOverlay(page)).toHaveCount(0);
  });

  test("a tap on a link in the bubble's last line reaches the link under an opened overlay", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, LINK_CASE);
    const link = subject.group
      .locator("a")
      .filter({ hasText: "the release notes" });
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
    test(`opened, its menu rows keep 44px of height: ${label}`, async ({
      page,
    }) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      await openLine(page, subject);

      const menu = focusMenu(page);
      await expect(
        menu.getByRole("menuitem", { name: "Message details" }),
      ).toHaveCount(1);
      const items = menu.getByRole("menuitem");
      const count = await items.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        expect(await hitSpanOf(items.nth(i))).toBeGreaterThanOrEqual(44);
      }
    });
  }
});
