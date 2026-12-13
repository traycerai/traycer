import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Reactions between a person and a bot, drawn in a bot's conversation (fixture
// `src/__tests__/browser/courier-reactions.tsx`: the real list, bubbles and
// marks). The bot's reaction is a mark right-aligned directly under the
// person's bubble; the people's are marks left-aligned under the bot's bubble,
// the viewer's own first. In the Detailed view each is one plain line.
// Geometry and hover, so a real browser.

declare global {
  interface Window {
    __reactionsProbe?: {
      readonly ready: true;
      readonly botReacts: (messageId: string, emoji: string | null) => void;
      readonly personReacts: (reaction: {
        readonly person: "viewer" | "ada";
        readonly emoji: string | null;
        readonly sending: boolean;
      }) => void;
      readonly setDetailed: (detailed: boolean) => void;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';

const LAST_QUESTION = /^Question 4:/u;
const LAST_ANSWER = /^Answer 4:/u;
const LAST_PERSON_ROW = "message-8";
const BOT_MARK = { name: "Release helper reacted with thumbs up" } as const;
const OWN_MARK = { name: "You reacted with heart" } as const;
const TEAMMATE_QUESTION = /^Ada asks:/u;
const TEAMMATE_MARK = { name: "Release helper reacted with smile" } as const;
const ADA_MARK = { name: "Ada reacted with party popper" } as const;

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-reactions"));
  await page.waitForFunction(() => window.__reactionsProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.getByRole("img", BOT_MARK)).toBeVisible();
  await nextFrames(page, 4);
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(target: Locator): Promise<Box> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no layout box");
  return {
    left: box.x,
    right: box.x + box.width,
    top: box.y,
    bottom: box.y + box.height,
    width: box.width,
    height: box.height,
  };
}

/** The bubble a line of text sits in: its nearest ancestor with rounded corners. */
async function bubbleBox(text: Locator): Promise<Box> {
  const handle = await text.elementHandle();
  const box = await handle.evaluate((node) => {
    for (
      let current: Element | null = node;
      current !== null;
      current = current.parentElement
    ) {
      const radius = parseFloat(getComputedStyle(current).borderTopLeftRadius);
      if (radius >= 12) {
        const rect = current.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
      }
    }
    throw new Error("the text is in no bubble");
  });
  return box;
}

const LAYOUTS = [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone 360", width: 360, height: 780, touch: true },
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

    test("the bot's mark sits right-aligned directly under the person's bubble, and is named", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(LAST_QUESTION));
      const mark = await boxOf(page.getByRole("img", BOT_MARK));
      expect(Math.abs(mark.right - bubble.right)).toBeLessThanOrEqual(2);
      expect(mark.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(mark.top - bubble.bottom).toBeLessThanOrEqual(12);
    });

    test("the bot's mark sits on the left under a teammate's bubble", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(TEAMMATE_QUESTION));
      const mark = await boxOf(page.getByRole("img", TEAMMATE_MARK));
      expect(Math.abs(mark.left - bubble.left)).toBeLessThanOrEqual(2);
      expect(mark.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(mark.top - bubble.bottom).toBeLessThanOrEqual(12);
    });

    test("the people's marks sit left-aligned under the bot's bubble, the viewer's first", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(LAST_ANSWER));
      const own = await boxOf(page.getByRole("img", OWN_MARK));
      const ada = await boxOf(page.getByRole("img", ADA_MARK));
      expect(Math.abs(own.left - bubble.left)).toBeLessThanOrEqual(2);
      expect(own.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(own.top - bubble.bottom).toBeLessThanOrEqual(16);
      expect(ada.left).toBeGreaterThanOrEqual(own.right);
      expect(Math.abs(ada.top - own.top)).toBeLessThanOrEqual(2);
    });

    test("the marks are pictures, not controls", async ({ page }) => {
      await openFixture(page);

      await expect(page.getByRole("button", { name: /reacted/u })).toHaveCount(
        0,
      );
    });

    test("another person's mark names who reacted when it is focused", async ({
      page,
    }) => {
      await openFixture(page);

      await page.getByRole("img", ADA_MARK).focus();

      await expect(page.getByRole("tooltip")).toHaveText(
        "Ada reacted with party popper",
      );
    });

    test("the viewer's reaction on its way is faded, and stored once it lands", async ({
      page,
    }) => {
      await openFixture(page);
      const stored = page.getByRole("img", OWN_MARK);
      await expect(stored).toHaveCSS("opacity", "1");

      await page.evaluate(() =>
        window.__reactionsProbe?.personReacts({
          person: "viewer",
          emoji: "✅",
          sending: true,
        }),
      );

      const sending = page.getByRole("img", {
        name: "You reacted with check mark, sending",
      });
      await expect(sending).toBeVisible();
      expect(
        Number(await sending.evaluate((n) => getComputedStyle(n).opacity)),
      ).toBeLessThan(1);
      await expect(page.getByRole("img", OWN_MARK)).toHaveCount(0);

      await page.evaluate(() =>
        window.__reactionsProbe?.personReacts({
          person: "viewer",
          emoji: "✅",
          sending: false,
        }),
      );

      const landed = page.getByRole("img", {
        name: "You reacted with check mark",
        exact: true,
      });
      await expect(landed).toBeVisible();
      await expect(landed).toHaveCSS("opacity", "1");
    });

    test("a reaction taken back leaves no mark and no gap", async ({
      page,
    }) => {
      await openFixture(page);

      await page.evaluate((messageId) => {
        window.__reactionsProbe?.botReacts(messageId, null);
        window.__reactionsProbe?.personReacts({
          person: "viewer",
          emoji: null,
          sending: false,
        });
      }, LAST_PERSON_ROW);

      await expect(page.getByRole("img", BOT_MARK)).toHaveCount(0);
      await expect(page.getByRole("img", OWN_MARK)).toHaveCount(0);
      // Only the mark under Ada's message is left.
      await expect(page.getByTestId("courier-bot-reactions")).toHaveCount(1);
      // Ada's stays, now first.
      const bubble = await bubbleBox(page.getByText(LAST_ANSWER));
      const ada = await boxOf(page.getByRole("img", ADA_MARK));
      expect(Math.abs(ada.left - bubble.left)).toBeLessThanOrEqual(2);
    });

    test("the Detailed view says each reaction on a plain line", async ({
      page,
    }) => {
      await openFixture(page);

      await page.evaluate(() => window.__reactionsProbe?.setDetailed(true));

      const lines = page.getByTestId("courier-reaction-line");
      await expect(lines).toHaveText([
        "Reacted to your message with👍",
        "Reacted to Ada's message with😄",
        "You reacted with❤️",
        "Ada reacted with🎉",
      ]);
      await expect(page.getByTestId("courier-bot-reactions")).toHaveCount(0);
      await expect(page.getByTestId("courier-person-reactions")).toHaveCount(0);
    });
  });
}
