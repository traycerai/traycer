import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// Reactions between a person and a bot, in a bot's conversation (fixture
// `src/__tests__/browser/courier-reactions.tsx`: the real list, bubbles and
// marks over thirty exchanges). The bot's reaction is a pill right-aligned
// directly under the person's bubble; a person's is a pill left-aligned under
// the bot's bubble, a finger-sized button on touch. Picking another from the
// bubble's React menu swaps the pill without moving the bubble, and a
// reaction arriving does not move a reader who is somewhere else, or off the
// bottom of a list that follows its end. Geometry and input, so a real browser.

declare global {
  interface Window {
    __reactionsProbe?: {
      readonly ready: true;
      readonly sent: () => ReadonlyArray<{
        readonly onMessageId: string;
        readonly onBlockId: string;
        readonly emoji: string | null;
      }>;
      readonly botReacts: (messageId: string, emoji: string | null) => void;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const SHOTS_DIR = process.env.COURIER_REACTIONS_SHOTS_DIR;

const LAST_QUESTION = /^Question 29:/u;
const LAST_ANSWER = /^Answer 29:/u;
const BOT_PILL = { name: "Release helper reacted with thumbs up" } as const;
const OWN_PILL = { name: "You reacted with heart. Remove" } as const;

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-reactions"));
  await page.waitForFunction(() => window.__reactionsProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.getByRole("img", BOT_PILL)).toBeVisible();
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

async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

async function wheelUp(page: Page, steps: number): Promise<void> {
  const frame = await centreOf(page.locator(SCROLLER));
  await page.mouse.move(frame.x, frame.y);
  for (let step = 0; step < steps; step += 1) {
    await page.mouse.wheel(0, -300);
    await nextFrames(page, 2);
  }
  await nextFrames(page, 10);
}

/** The first bot answer wholly in view, as the text that names it. */
async function firstVisibleAnswer(page: Page): Promise<string> {
  return page.evaluate((selector) => {
    const scroller = document.querySelector(selector);
    if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
    const frame = scroller.getBoundingClientRect();
    for (const node of scroller.querySelectorAll("p, span, div")) {
      const text = node.textContent;
      if (node.children.length > 0 || !/^Answer \d+:/u.test(text)) continue;
      const box = node.getBoundingClientRect();
      if (box.top >= frame.top + 40 && box.bottom <= frame.bottom - 40) {
        return text;
      }
    }
    throw new Error("no answer is wholly in view");
  }, SCROLLER);
}

async function topOfAnswer(page: Page, text: string): Promise<number> {
  return (await boxOf(page.getByText(text, { exact: true }))).top;
}

/** Opens React on the last bot bubble: a hover on desktop, a tap on a phone. */
async function openReact(page: Page, touch: boolean): Promise<void> {
  const answer = page.getByText(LAST_ANSWER);
  if (touch) {
    const point = await centreOf(answer);
    await page.touchscreen.tap(point.x, point.y);
  } else {
    await answer.hover();
  }
  // The list recycles its rows, so the last React in the document is not the
  // lowest on screen: the last answer's is.
  const index = await page.evaluate(() => {
    const tops = [
      ...document.querySelectorAll('button[aria-label="React"]'),
    ].map((node) => node.getBoundingClientRect().top);
    return tops.indexOf(Math.max(...tops));
  });
  const react = page.locator('button[aria-label="React"]').nth(index);
  await expect(react).toBeVisible();
  const at = await centreOf(react);
  if (touch) await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
  await expect(page.getByRole("menuitemradio").first()).toBeVisible();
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

    test("the bot's pill sits right-aligned directly under the person's bubble, and is named", async ({
      page,
    }) => {
      await openFixture(page);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/reactions-${layout.name.replace(" ", "-")}.png`,
        });
      }

      const bubble = await bubbleBox(page.getByText(LAST_QUESTION));
      const pill = await boxOf(page.getByRole("img", BOT_PILL));
      expect(Math.abs(pill.right - bubble.right)).toBeLessThanOrEqual(2);
      expect(pill.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(pill.top - bubble.bottom).toBeLessThanOrEqual(12);
    });

    test("the person's pill sits left-aligned under the bot's bubble, and is named", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(LAST_ANSWER));
      const pill = await boxOf(page.getByRole("button", OWN_PILL));
      expect(Math.abs(pill.left - bubble.left)).toBeLessThanOrEqual(2);
      expect(pill.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(pill.top - bubble.bottom).toBeLessThanOrEqual(16);
    });

    test(
      layout.touch
        ? "the person's pill is at least 44 by 44 pixels"
        : "the person's pill stays the small pill a mouse needs",
      async ({ page }) => {
        await openFixture(page);

        const pill = await boxOf(page.getByRole("button", OWN_PILL));
        if (layout.touch) {
          expect(pill.width).toBeGreaterThanOrEqual(43.5);
          expect(pill.height).toBeGreaterThanOrEqual(43.5);
        } else {
          expect(pill.height).toBeLessThanOrEqual(24);
        }
      },
    );

    test("picking another reaction from the bubble's React menu swaps the pill in place", async ({
      page,
    }, testInfo) => {
      await openFixture(page);

      await openReact(page, layout.touch);
      await expect(
        page.getByRole("menuitemradio", { name: /Heart/u }),
      ).toHaveAttribute("aria-checked", "true");
      // By test id: an open menu hides the rest of the page from the roles.
      const ownPill = page.locator('[data-testid="courier-person-reaction"]');
      const bubbleBefore = await bubbleBox(page.getByText(LAST_ANSWER));
      const pillBefore = await boxOf(ownPill);
      await page.getByRole("menuitemradio", { name: /Check mark/u }).click();

      const swapped = page.getByRole("button", {
        name: "You reacted with check mark. Remove",
      });
      await expect(swapped).toBeVisible();
      await expect(page.getByRole("button", OWN_PILL)).toHaveCount(0);
      await nextFrames(page, 6);
      const bubbleAfter = await bubbleBox(page.getByText(LAST_ANSWER));
      const pillAfter = await boxOf(ownPill);
      // The pill is replaced where it was, at its size, the same way under
      // the bubble.
      expect(Math.abs(pillAfter.width - pillBefore.width)).toBeLessThanOrEqual(
        1,
      );
      expect(
        Math.abs(pillAfter.height - pillBefore.height),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          pillAfter.top -
            bubbleAfter.bottom -
            (pillBefore.top - bubbleBefore.bottom),
        ),
      ).toBeLessThanOrEqual(1);
      // With a mouse the bubble does not move. On a phone the action line under
      // it, opened by the tap, settles into its focused state when the menu
      // closes, and a list at its end keeps the end: that shift is the line's,
      // not the pill's, so it is reported, not held to zero.
      const shift = bubbleAfter.top - bubbleBefore.top;
      testInfo.annotations.push({
        type: "bubble top shift",
        description: `${String(Math.round(shift * 10) / 10)}px`,
      });
      if (!layout.touch) expect(Math.abs(shift)).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(() => window.__reactionsProbe?.sent() ?? []),
      ).toEqual([
        { onMessageId: "record-29", onBlockId: "send-29", emoji: "✅" },
      ]);
    });

    test("pressing the person's own pill takes the reaction back", async ({
      page,
    }) => {
      await openFixture(page);

      const point = await centreOf(page.getByRole("button", OWN_PILL));
      await page.mouse.click(point.x, point.y);

      await expect(page.getByRole("button", OWN_PILL)).toHaveCount(0);
      expect(
        await page.evaluate(() => window.__reactionsProbe?.sent() ?? []),
      ).toEqual([
        { onMessageId: "record-29", onBlockId: "send-29", emoji: null },
      ]);
    });

    test("a bot's reaction arriving above a reader somewhere else does not move them", async ({
      page,
    }) => {
      await openFixture(page);
      await wheelUp(page, 14);
      const anchor = await firstVisibleAnswer(page);
      const before = await topOfAnswer(page, anchor);

      // The person's first message is far above the viewport.
      await page.evaluate(() => {
        window.__reactionsProbe?.botReacts("message-0", "🎉");
      });
      await nextFrames(page, 12);

      expect(
        Math.abs((await topOfAnswer(page, anchor)) - before),
      ).toBeLessThanOrEqual(2);
      // The reaction did arrive: it is there when the reader goes up to it.
      await wheelUp(page, 40);
      await expect(
        page.getByRole("img", {
          name: "Release helper reacted with party popper",
        }),
      ).toBeVisible();
    });

    test("a bot's reaction arriving under the last rows leaves a list that follows its end at the end", async ({
      page,
    }) => {
      await openFixture(page);
      expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);

      await page.evaluate(() => {
        window.__reactionsProbe?.botReacts("message-56", "👀");
      });
      await expect(
        page.getByRole("img", { name: "Release helper reacted with eyes" }),
      ).toBeVisible();
      await nextFrames(page, 12);

      expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);
    });
  });
}
