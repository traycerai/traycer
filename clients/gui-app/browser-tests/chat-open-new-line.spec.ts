import { expect, test, type Page } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import { fixture } from "./support/fixtures";

/**
 * A bot's chat that comes on screen with replies the person has not seen: the
 * view goes to the New line when the line is above it at the end, stays where
 * it is otherwise, and a chip says how many are new while the line is off
 * screen.
 */

/** `CHAT_TIMELINE_UNREAD_LINE_PEEK_PX`: the New line lands this far under the
 *  top of the transcript. */
const PEEK_PX = 72;
const SLACK_PX = 2;
/** Five new replies of six paragraphs each: far taller than the transcript. */
const TALL = "botSends=8&botSendLines=6&unseenSends=5";
/** Two new one-line replies: both fit on the screen at the end. */
const SHORT = "botSends=3&botSendLines=1&unseenSends=2";
/** The person's message the saved place names, and its top under the view's. */
const SAVED_ROW = "message-20";
const SAVED_OFFSET = 40;

test.use({ viewport: { width: 900, height: 700 } });

async function open(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=bots&turns=20&${query}`,
  );
}

interface NewLine {
  readonly top: number;
  readonly bottom: number;
  readonly viewHeight: number;
}

/** The New line against the top of the transcript; `null` while either is
 *  not drawn. */
function readNewLine(page: Page): Promise<NewLine | null> {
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

async function expectLandedOnNewLine(page: Page): Promise<void> {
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

const chip = (page: Page) => page.locator("[data-chat-unread-chip]");

test("new replies taller than the screen open on the New line", async ({
  page,
}) => {
  await open(page, TALL);

  await expectLandedOnNewLine(page);
  await expect(chip(page)).toHaveCount(0);
});

test("new replies that fit on one screen leave the view at the end", async ({
  page,
}) => {
  await open(page, SHORT);
  await expect.poll(() => readNewLine(page)).not.toBeNull();

  const view = await settle(page, 12);
  expect(view.mode).toBe("following-end");
  expect(view.fromEnd).toBeLessThanOrEqual(1);
  const line = await readNewLine(page);
  expect(line?.top).toBeGreaterThanOrEqual(0);
  expect(line?.bottom).toBeLessThanOrEqual(line?.viewHeight ?? 0);
  await expect(chip(page)).toHaveCount(0);
});

test("after a jump to the latest, the chip takes the reader back to the New line", async ({
  page,
}) => {
  await open(page, TALL);
  await expectLandedOnNewLine(page);

  await page.locator("[data-chat-scroll-pill]").click();
  await expect
    .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
    .toBe("following-end");
  const atEnd = await settle(page, 12);
  expect(atEnd.fromEnd).toBeLessThanOrEqual(1);
  const above = page.locator('[data-chat-unread-chip="above"]');
  await expect(above).toBeVisible();
  await expect(above).toHaveText("5 new");

  await above.click();

  await expectLandedOnNewLine(page);
  await expect(chip(page)).toHaveCount(0);
});

test("a saved scrolled-up place is kept, with the chip pointing down to the New line", async ({
  page,
}) => {
  await open(page, `${TALL}&mountLater=1`);
  await page.waitForFunction(() => "__chatScrollProbe" in window);
  await page.evaluate(
    ({ row, offset }) => {
      window.__chatScrollProbe.seedSaved({
        mode: "free-scrolling",
        anchorMessageId: row,
        anchorIndex: null,
        offset,
      });
      window.__chatScrollProbe.mountNow();
    },
    { row: SAVED_ROW, offset: SAVED_OFFSET },
  );

  const below = page.locator('[data-chat-unread-chip="below"]');
  await expect(below).toBeVisible();
  await expect(below).toHaveText("5 new");
  const view = await settle(page, 12);
  expect(view.mode).toBe("free-scrolling");
  const rowTop = await page.evaluate(
    (row) => window.__chatScrollProbe.rowTop(row),
    SAVED_ROW,
  );
  expect(Math.abs((rowTop ?? Number.NaN) - SAVED_OFFSET)).toBeLessThanOrEqual(
    SLACK_PX,
  );

  await below.click();

  await expectLandedOnNewLine(page);
  await expect(chip(page)).toHaveCount(0);
});
