import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A reply's quote takes the reader to the message it answers (fixture
// `src/__tests__/browser/courier-quote-jump.tsx`: the real list, bubbles and
// strips over thirty-two exchanges, the tile's jump parked in the real store
// and resolved by the tile's own resolvers). Late in the chat the person's
// reply quotes an early bot message and the bot's reply quotes an early person
// message. Pressing the strip, or Enter with it focused, brings that message
// into view and flashes it; the reader then stays where they landed, and the
// strip keeps its size on hover and focus. Scroll position, a flash and real
// input, so a real browser.

declare global {
  interface Window {
    __quoteJumpProbe?: {
      readonly ready: true;
      readonly jumps: () => ReadonlyArray<{
        readonly kind: string;
        readonly messageId?: string;
        readonly receiverAgentId?: string;
        readonly messageText?: string;
      }>;
      readonly landings: () => ReadonlyArray<string>;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const STRIP = '[data-testid="courier-bubble-quote"]';
const STRIP_NAME = "Go to the message this replies to";
/** The person's strip quotes bot answer 2 (row `message-5`). */
const PERSON_STRIP_TEXT = "Release helper";
const BOT_ANSWER_ROW = "message-5";
const BOT_ANSWER_TEXT = /^Answer 2:/u;
/** The bot's strip quotes person question 3 (row `message-6`). */
const BOT_STRIP_TEXT = "You";
const PERSON_QUESTION_ROW = "message-6";
const PERSON_QUESTION_TEXT = /^Question 3:/u;
/**
 * The flash's classes, as `COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME` spells them
 * (`chat-navigation-highlight.tsx`, which this project's specs cannot import).
 */
const FLASH_CLASSES = [
  "bg-info/6",
  "ring-2",
  "ring-inset",
  "ring-info-foreground/80",
  "motion-safe:animate-pulse",
];
const SETTLE_FRAMES = 40;
/** About a second of frames, the reader's wait before judging where they are. */
const HOLD_FRAMES = 60;

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-quote-jump"));
  await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.locator(STRIP)).toHaveCount(2);
  await nextFrames(page, 4);
}

/** The strip that names `author` as the writer of the message it quotes. */
function stripOf(page: Page, author: string): Locator {
  return page
    .locator(STRIP)
    .filter({ has: page.locator(`b:text-is("${author}")`) });
}

function rowOf(page: Page, messageId: string): Locator {
  return page.locator(`[data-message-id="${messageId}"]`);
}

async function topOf(target: Locator): Promise<number> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no layout box");
  return box.y;
}

async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

/** Whether the row is wholly inside the list's own frame. */
async function inView(page: Page, row: Locator): Promise<boolean> {
  const frame = await page.locator(SCROLLER).boundingBox();
  const box = await row.boundingBox();
  if (frame === null || box === null) return false;
  return (
    box.y >= frame.y - 1 && box.y + box.height <= frame.y + frame.height + 1
  );
}

async function press(
  page: Page,
  strip: Locator,
  touch: boolean,
): Promise<void> {
  if (touch) {
    const at = await centreOf(strip);
    await page.touchscreen.tap(at.x, at.y);
  } else {
    await strip.click();
  }
}

/**
 * The row is flashed in the product's own classes, then, once the list has
 * settled, held where it landed: its top does not move over about a second,
 * and the list is not taken back to its end.
 */
async function expectLandedAndHeld(page: Page, row: Locator): Promise<void> {
  await expect(row).toHaveAttribute("data-navigation-highlighted", "true");
  for (const name of FLASH_CLASSES) {
    await expect(row).toHaveClass(
      new RegExp(`(^|\\s)${escapeRegExp(name)}(\\s|$)`, "u"),
    );
  }
  await expect.poll(() => inView(page, row)).toBe(true);
  await nextFrames(page, SETTLE_FRAMES);
  const landedTop = await topOf(row);
  const landedDistance = await distanceFromEnd(page);
  expect(landedDistance).toBeGreaterThan(400);

  await nextFrames(page, HOLD_FRAMES);

  expect(Math.abs((await topOf(row)) - landedTop)).toBeLessThanOrEqual(1);
  expect(await distanceFromEnd(page)).toBeGreaterThan(400);
  expect(await inView(page, row)).toBe(true);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
}

const LAYOUTS = [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone 390", width: 390, height: 844, touch: true },
] as const;

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    test("both strips are buttons that say where they go", async ({ page }) => {
      await openFixture(page);

      const person = stripOf(page, PERSON_STRIP_TEXT);
      const bot = stripOf(page, BOT_STRIP_TEXT);

      await expect(person).toHaveAttribute("aria-label", STRIP_NAME);
      await expect(bot).toHaveAttribute("aria-label", STRIP_NAME);
      await expect(page.getByRole("button", { name: STRIP_NAME })).toHaveCount(
        2,
      );
      await expect(person).toContainText(/^Release helperAnswer 2:/u);
      await expect(bot).toContainText(/^YouQuestion 3:/u);
    });

    test("pressing the person's strip brings the bot message it quotes into view, flashed, and leaves the reader there", async ({
      page,
    }) => {
      await openFixture(page);
      // The quoted message is far above the reader, not on screen.
      await expect(rowOf(page, BOT_ANSWER_ROW)).toHaveCount(0);

      await press(page, stripOf(page, PERSON_STRIP_TEXT), layout.touch);

      await expect(page.getByText(BOT_ANSWER_TEXT).first()).toBeVisible();
      await expectLandedAndHeld(page, rowOf(page, BOT_ANSWER_ROW));
      const jumps = await page.evaluate(() => window.__quoteJumpProbe?.jumps());
      expect(jumps).toHaveLength(1);
      expect(jumps?.[0]).toMatchObject({
        kind: "sent-message",
        receiverAgentId: "person",
      });
      expect(jumps?.[0].messageText).toMatch(/^Answer 2:/u);
      expect(
        await page.evaluate(() => window.__quoteJumpProbe?.landings()),
      ).toEqual([BOT_ANSWER_ROW]);
    });

    test("pressing the bot's strip brings the person's message it answers into view, flashed, and leaves the reader there", async ({
      page,
    }) => {
      await openFixture(page);
      await expect(rowOf(page, PERSON_QUESTION_ROW)).toHaveCount(0);

      await press(page, stripOf(page, BOT_STRIP_TEXT), layout.touch);

      await expect(page.getByText(PERSON_QUESTION_TEXT).first()).toBeVisible();
      await expectLandedAndHeld(page, rowOf(page, PERSON_QUESTION_ROW));
      const jumps = await page.evaluate(() => window.__quoteJumpProbe?.jumps());
      expect(jumps).toEqual([
        { kind: "message", messageId: PERSON_QUESTION_ROW },
      ]);
    });

    test("Enter on a focused strip does the same", async ({ page }) => {
      await openFixture(page);
      const strip = stripOf(page, PERSON_STRIP_TEXT);
      await strip.focus();
      await expect(strip).toBeFocused();

      await page.keyboard.press("Enter");

      await expectLandedAndHeld(page, rowOf(page, BOT_ANSWER_ROW));
    });

    test("Enter on the bot's focused strip lands on the person's message", async ({
      page,
    }) => {
      await openFixture(page);
      const strip = stripOf(page, BOT_STRIP_TEXT);
      await strip.focus();
      await expect(strip).toBeFocused();

      await page.keyboard.press("Enter");

      await expectLandedAndHeld(page, rowOf(page, PERSON_QUESTION_ROW));
    });

    test("a strip keeps the same size at rest, on hover and with focus", async ({
      page,
    }, testInfo) => {
      await openFixture(page);
      for (const author of [PERSON_STRIP_TEXT, BOT_STRIP_TEXT]) {
        const strip = stripOf(page, author);
        const rest = await strip.boundingBox();
        if (rest === null) throw new Error("the strip has no layout box");

        if (!layout.touch) {
          await strip.hover();
          await nextFrames(page, 20);
          expect(await strip.boundingBox()).toEqual(rest);
        }

        await strip.focus();
        await expect(strip).toBeFocused();
        await nextFrames(page, 20);
        const focused = await strip.boundingBox();
        if (focused === null) throw new Error("the strip has no layout box");
        expect(focused.width).toBe(rest.width);
        expect(focused.height).toBe(rest.height);
        expect(focused.x).toBe(rest.x);
        if (layout.touch) {
          // On a phone a bubble with focus in it opens its action line, which
          // grows the list under a reader at its end: the strip moves up by
          // that much, and does not change size. Recorded, not asserted.
          testInfo.annotations.push({
            type: `${author} strip moved on focus`,
            description: `${String(focused.y - rest.y)}px`,
          });
        } else {
          expect(focused.y).toBe(rest.y);
        }
        await strip.blur();
        await nextFrames(page, 10);
      }
    });
  });
}
