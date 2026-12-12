import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bubble's actions float on its bottom edge as a pill and cover nothing
// (fixture `src/__tests__/browser/courier-bubble-line-room.tsx`: the real list
// under the bubble view's skin, bubbles ending in each kind of content and
// followed by each kind of item). Off a phone the pill takes no room: no row
// moves when it shows, and it stays clear of its own bubble's content and of
// the content of what follows. On a phone the line opens in place under the
// bubble and grows its row. Boxes and real input, so a real browser.

declare global {
  interface Window {
    __courierBubbleLineRoom?: {
      readonly ready: true;
      readonly setTheme: (mode: "light" | "dark") => void;
    };
  }
}

interface BubbleCase {
  readonly name: string;
  /** The words the bubble opens with, which no other bubble shares. */
  readonly text: string;
  /** What is drawn right after the bubble. */
  readonly next: (page: Page) => Locator;
  /**
   * How far the pill may reach into the next item's box. An item of the same
   * turn sits 8px below, so the pill hangs 12px and reaches 4px into its empty top; the rest
   * are a row away.
   */
  readonly maxBoxOverlap: number;
}

const ANY_BUBBLE =
  '[data-courier-bubble], [data-user-message-display] > [tabindex="-1"]';
const IN_TURN_OVERLAP = 4;

function bubbleBox(page: Page, text: string): Locator {
  return page.locator(ANY_BUBBLE).filter({ hasText: text });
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
  },
  {
    name: "wrapped text, then a decided approval of the same turn",
    text: "Answered:",
    next: (page) => page.locator("[data-activity-group]"),
    maxBoxOverlap: IN_TURN_OVERLAP,
  },
  {
    name: "wrapped text, then the next bubble of the same turn",
    text: "Pair first:",
    next: nextBubble("Pair second:"),
    maxBoxOverlap: 0,
  },
  {
    name: "wrapped text ending its row, then another bot row",
    text: "Pair second:",
    next: nextBubble("Next bot:"),
    maxBoxOverlap: 0,
  },
  {
    name: "wrapped text, then a bubble ending in code",
    text: "Next bot:",
    next: nextBubble("Code:"),
    maxBoxOverlap: 0,
  },
  {
    name: "code block",
    text: "Code:",
    next: nextBubble("Table:"),
    maxBoxOverlap: 0,
  },
  {
    name: "table",
    text: "Table:",
    next: nextBubble("Image:"),
    maxBoxOverlap: 0,
  },
  {
    name: "image",
    text: "Image:",
    next: nextBubble("Quote:"),
    maxBoxOverlap: 0,
  },
  {
    name: "a quote strip leading the message",
    text: "Quote:",
    next: nextBubble("List:"),
    maxBoxOverlap: 0,
  },
  {
    name: "list",
    text: "List:",
    next: nextBubble("Last bot:"),
    maxBoxOverlap: 0,
  },
  {
    name: "the last bot bubble of a run, then a person's bubble",
    text: "Last bot:",
    next: nextBubble("Person short:"),
    maxBoxOverlap: 0,
  },
  {
    name: "person's one line, then their long message",
    text: "Person short:",
    next: nextBubble("Line 0 of a long message"),
    maxBoxOverlap: 0,
  },
  {
    name: "person's long message with Show more, then their next bubble",
    text: "Line 0 of a long message",
    next: nextBubble("Person wrapped:"),
    maxBoxOverlap: 0,
  },
  {
    name: "person's wrapped text, then the bot's row",
    text: "Person wrapped:",
    next: nextBubble("End:"),
    maxBoxOverlap: 0,
  },
  {
    name: "person's bubble, then a day label",
    text: "Person before day:",
    next: (page) =>
      page.locator('[data-message-id="message-16"] > span').first(),
    maxBoxOverlap: 0,
  },
  {
    name: "person's first bubble, then the bot's row",
    text: "Person one:",
    next: nextBubble("Oneline:"),
    maxBoxOverlap: 0,
  },
];

const ANSWERED_CASE = CASES[0];
const PERSON_CASE = CASES[13];
/** The last row of the conversation, where the list rests when it opens. */
const LAST_CASE: BubbleCase = {
  name: "the last bubble",
  text: "Later:",
  next: nextBubble("Later:"),
  maxBoxOverlap: 0,
};

/**
 * Every row's height at rest, as `main` draws them before the pill (7b4b89f0a0
 * with only this fixture and spec on it, at the sandbox's and CI's fonts): the
 * pill takes no room, so no row may differ. Rows by their key.
 */
const ROW_HEIGHTS: Record<"desktop" | "phone", Record<string, number>> = {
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
    "message-17": 113,
  },
};

const SCROLLER = '[data-testid="chat-messages-scroll"]';

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-bubble-line-room"));
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

async function boxOf(locator: Locator): Promise<Box> {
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
async function rowBoxes(page: Page): Promise<Record<string, string>> {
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
  readonly next: Locator;
}

async function subjectOf(page: Page, bubbleCase: BubbleCase): Promise<Subject> {
  // The group is the bubble's own element for a person's message, so the
  // bubble is found inside it.
  const group = page
    .locator(".group\\/courier-bubble")
    .filter({ hasText: bubbleCase.text });
  const bubble = group
    .locator('[data-courier-bubble], [tabindex="-1"]')
    .first();
  const next = bubbleCase.next(page);
  // The list opens at its end, where only the last rows are mounted.
  const scroller = page.locator(SCROLLER);
  await expect
    .poll(async () => {
      if ((await group.count()) > 0 && (await next.count()) > 0) return true;
      const top = await scroller.evaluate((el) => el.scrollTop);
      await scroller.evaluate((el) =>
        el.scrollBy({ top: -el.clientHeight / 2 }),
      );
      await nextFrames(page, 4);
      return top === 0 && (await group.count()) > 0;
    })
    .toBe(true);
  await bubble.scrollIntoViewIfNeeded();
  await expect(next).toBeVisible();
  // Rows that mounted on the way settle their heights before the reading.
  await expect
    .poll(async () => {
      const before = await boxOf(next);
      await nextFrames(page, 20);
      return before.top === (await boxOf(next)).top;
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

/** The actions have faded in: the pill is what the reader sees. */
async function expectActionsShown(actions: Locator): Promise<void> {
  await expect
    .poll(() => actions.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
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
}

/** Measures the shown pill against its bubble's content and what follows. */
async function readPill(subject: Subject): Promise<PillReading> {
  return subject.group.evaluate(
    (group, nextHandle) => {
      const pill = group.querySelector('[data-testid="courier-bubble-line"]');
      const bubble =
        group.querySelector("[data-courier-bubble]") ??
        group.querySelector(':scope > [tabindex="-1"]');
      if (pill === null || bubble === null)
        throw new Error("no pill or bubble");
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
          if ((t.textContent ?? "").trim() === "" || pillEl.contains(t))
            continue;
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
        if (rect.height > 0)
          own.push({ rect, bottom: clippedBottom(el, rect) });
      }
      for (const { rect, bottom } of own) {
        if (!overlapsSideways(rect)) continue;
        ownBottomOverlap = Math.max(ownBottomOverlap, bottom - p.top);
      }

      const next =
        nextHandle === null ? null : document.querySelector(nextHandle);
      let nextContentOverlap = Number.NEGATIVE_INFINITY;
      let nextBoxOverlap = Number.NEGATIVE_INFINITY;
      if (next !== null) {
        nextBoxOverlap = p.bottom - next.getBoundingClientRect().top;
        const rects = textRects(next).map((t) => t.rect);
        for (const el of next.querySelectorAll("svg, img"))
          rects.push(el.getBoundingClientRect());
        const tops = rects
          .filter((r) => r.height > 0 && overlapsSideways(r))
          .map((r) => r.top);
        if (tops.length > 0) nextContentOverlap = p.bottom - Math.min(...tops);
      }
      const row = group.closest("[data-row-key]");
      return {
        ownContentOverlap: ownBottomOverlap,
        nextContentOverlap,
        nextBoxOverlap,
        belowRow:
          row === null ? 0 : p.bottom - row.getBoundingClientRect().bottom,
      };
    },
    await subject.next.evaluate((el) => {
      el.setAttribute("data-line-room-next", "");
      return "[data-line-room-next]";
    }),
  );
}

async function expectPillClear(
  subject: Subject,
  bubbleCase: BubbleCase,
  testInfo: TestInfo,
): Promise<void> {
  const reading = await readPill(subject);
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

  for (const bubbleCase of CASES) {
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
    });
  }

  test("keyboard focus: the answered question's bubble opens its pill clear of the card", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const rowsBefore = await rowBoxes(page);

    await subject.group.getByRole("button", { name: "Reply" }).focus();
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
    await subject.group.getByRole("button", { name: "Reply" }).focus();
    for (let frame = 0; frame < 5; frame += 1) {
      await nextFrames(page, 6);
      expect(await atEnd()).toBeLessThanOrEqual(1);
    }
  });
});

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

  for (const bubbleCase of CASES) {
    test(`tap: ${bubbleCase.name}`, async ({ page }) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      const room = async (): Promise<number> =>
        (await boxOf(subject.next)).top - (await boxOf(subject.bubble)).bottom;
      const roomBefore = await room();

      await subject.bubble.tap();
      await expectActionsShown(subject.actions);
      await nextFrames(page, 4);

      // The line opens in place under the bubble: it takes room, and what
      // follows moves down for it instead of the line covering it.
      expect((await boxOf(subject.pill)).bottom).toBeLessThanOrEqual(
        (await boxOf(subject.next)).top + 0.01,
      );
      expect(await room()).toBeGreaterThan(roomBefore);
    });
  }
});

test.describe("tablet 820x1180, touch", () => {
  // Wide enough for the pill; Chrome reports a coarse pointer, which gives the
  // buttons their 44px hit area, only while it emulates a mobile device.
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test("a tap on a bubble shows its pill, whose buttons keep a 44px hit area", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    await expect(subject.pill).toHaveCSS("position", "absolute");
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);

    await subject.bubble.tap({ position: { x: 30, y: 10 } });
    await expectActionsShown(subject.actions);
    await nextFrames(page, 4);
    await expectPillClear(subject, ANSWERED_CASE, testInfo);
    await picture(page, testInfo, "pill-tablet-tap");

    // The touch scope gives each button an invisible box 44px tall and as wide
    // as the button around its icon: points 9px past the icon's top and bottom
    // edge still hit it (its width, 24px, is not widened).
    const buttons = subject.pill.getByRole("button");
    const count = await buttons.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      const button = buttons.nth(i);
      const box = await boxOf(button);
      const x = (box.left + box.right) / 2;
      for (const y of [box.top - 9, box.bottom + 9]) {
        const hit = await page.evaluate(
          ([px, py]) =>
            document
              .elementFromPoint(px, py)
              ?.closest("button")
              ?.getAttribute("aria-label") ?? null,
          [x, y],
        );
        expect(hit).toBe(await button.getAttribute("aria-label"));
      }
    }
  });
});
