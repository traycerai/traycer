import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The turn minimap in a bot's bubble view (fixture
// `src/__tests__/browser/courier-turn-minimap.tsx`: the real list under the
// bubble skin over thirty exchanges). On a desktop width the rail is on
// screen, hovering it opens the list of the person's messages, a pick brings
// that bubble into view and leaves the reader there, and scrolling moves the
// current marker. On a phone width no rail is drawn. In a wide reading column
// (fixture `courier-group-chat`) the rail's hit strip stays clear of the
// actions on a person's bubble. Layout, hit testing and scroll position, so a
// real browser.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const RAIL = '[data-testid="chat-turn-minimap"]';
const TICK = '[data-testid="chat-turn-minimap-tick"]';
const HIT_STRIP = '[data-testid="chat-turn-minimap-hit-strip"]';
const CONTROLS = '[role="group"][aria-label="Message minimap controls"]';
const CARD = '[data-testid="chat-turn-minimap-card"]';
const ROW = "[data-minimap-list-row]";
const EXCHANGES = 30;
/** An early person message, far above the reader at the end of the chat. */
const PICKED = 3;
const PICKED_ID = `message-${String(PICKED * 2)}`;
const PICKED_SELECTOR = `${SCROLLER} [data-message-id="${PICKED_ID}"]`;
const PICKED_TEXT = `Question ${String(PICKED)}:`;
/** About a second of frames, the reader's wait before judging where they are. */
const HOLD_FRAMES = 60;

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-turn-minimap"));
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(
    page.getByText(`Question ${String(EXCHANGES - 1)}:`),
  ).toBeVisible();
  await nextFrames(page, 4);
}

async function inView(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    ([scroller, row]) => {
      const frame = document.querySelector(scroller)?.getBoundingClientRect();
      const box = document.querySelector(row)?.getBoundingClientRect();
      if (frame === undefined || box === undefined) return false;
      return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
    },
    [SCROLLER, selector],
  );
}

async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

function activeTick(page: Page) {
  return page.locator(`${TICK}[data-active="true"]`);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("shows the rail, and hovering it lists each of the person's messages", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    await expect(page.locator("html")).toHaveClass(/(^|\s)dark(\s|$)/u);
    await expect(page.locator(RAIL)).toBeVisible();

    await page.locator(CONTROLS).hover();

    await expect(page.locator(CARD)).toBeVisible();
    await expect(page.locator(`${CARD} ${ROW}`)).toHaveCount(EXCHANGES);
    await expect(page.locator(`${CARD} ${ROW}`).first()).toContainText(
      "Question 0:",
    );
    await testInfo.attach("desktop-1280-dark-rail-open", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("picking an early entry lands that message in view and leaves the reader there", async ({
    page,
  }) => {
    await openFixture(page);
    await expect.poll(() => inView(page, PICKED_SELECTOR)).toBe(false);

    await page.locator(CONTROLS).hover();
    await page
      .locator(`${CARD} ${ROW}`)
      .filter({ hasText: PICKED_TEXT })
      .click();

    await expect.poll(() => inView(page, PICKED_SELECTOR)).toBe(true);
    await expect(activeTick(page)).toHaveAttribute(
      "data-message-id",
      PICKED_ID,
    );
    // Free scrolling, not following the end: the landing holds.
    await nextFrames(page, HOLD_FRAMES);
    expect(await inView(page, PICKED_SELECTOR)).toBe(true);
    expect(await distanceFromEnd(page)).toBeGreaterThan(400);
  });

  test("scrolling the transcript moves the current marker to the first and last message", async ({
    page,
  }) => {
    await openFixture(page);
    await expect(activeTick(page)).toHaveAttribute(
      "data-message-id",
      `message-${String((EXCHANGES - 1) * 2)}`,
    );

    await page.locator(SCROLLER).evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(activeTick(page)).toHaveAttribute(
      "data-message-id",
      "message-0",
    );
  });
});

test.describe("phone 390", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("draws no rail and no tick", async ({ page }) => {
    await openFixture(page);

    await expect(page.locator(RAIL)).toHaveCount(0);
    await expect(page.locator(TICK)).toHaveCount(0);
  });
});

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function intersect(a: Box, b: Box): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

const READING_WIDTHS = [
  { name: "wide 1600", query: "?wrap=1&wide=1600" },
  { name: "comfortable", query: "?wrap=1" },
] as const;

const PERSON_BUBBLE = '[data-user-message-display] > [tabindex="-1"]';
const ACTION_BUTTONS = '[data-testid="courier-bubble-actions"] button';

/**
 * Scrolls a person's bubble to the height of the rail's hit strip, which is
 * the one place the strip and a bubble's actions can meet, and returns the
 * bubble's message id.
 */
async function scrollBubbleToRail(page: Page): Promise<string> {
  const scroller = page.locator(SCROLLER);
  await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight / 2;
  });
  await nextFrames(page, 4);
  const id = await page.evaluate(
    ([scrollerSelector, stripSelector, bubbleSelector]) => {
      const strip = document.querySelector(stripSelector);
      const node = document.querySelector(scrollerSelector);
      if (strip === null || !(node instanceof HTMLElement))
        throw new Error("no strip or scroller");
      const stripRect = strip.getBoundingClientRect();
      const target = (stripRect.top + stripRect.bottom) / 2;
      let best: { id: string; bottom: number } | null = null;
      for (const row of node.querySelectorAll("[data-message-id]")) {
        const bubble = row.querySelector(bubbleSelector);
        const id = row.getAttribute("data-message-id");
        if (bubble === null || id === null) continue;
        const bottom = bubble.getBoundingClientRect().bottom;
        if (
          best === null ||
          Math.abs(bottom - target) < Math.abs(best.bottom - target)
        ) {
          best = { id, bottom };
        }
      }
      if (best === null) throw new Error("no person's bubble mounted");
      node.scrollTop += best.bottom - target;
      return best.id;
    },
    [SCROLLER, HIT_STRIP, PERSON_BUBBLE],
  );
  await nextFrames(page, 8);
  return id;
}

test.describe("beside a person's bubble actions, 1280", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const width of READING_WIDTHS) {
    test(`${width.name}: the rail's hit strip leaves the bubble and its actions alone`, async ({
      page,
    }) => {
      await page.goto(`${fixture("courier-group-chat")}${width.query}`);
      await expect(page.locator(HIT_STRIP)).toBeAttached();
      await nextFrames(page, 4);
      const id = await scrollBubbleToRail(page);
      const row = page.locator(`${SCROLLER} [data-message-id="${id}"]`);

      await row.locator(PERSON_BUBBLE).hover();
      await expect(row.locator(ACTION_BUTTONS).first()).toBeVisible();

      const reading = await page.evaluate(
        ([stripSelector, rowSelector, bubbleSelector, buttonsSelector]) => {
          const box = (node: Element): Box => {
            const rect = node.getBoundingClientRect();
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            };
          };
          const strip = document.querySelector(stripSelector);
          const rowNode = document.querySelector(rowSelector);
          const bubble = rowNode?.querySelector(bubbleSelector);
          const buttons = [
            ...(rowNode?.querySelectorAll(buttonsSelector) ?? []),
          ];
          if (strip === null || !bubble || buttons.length === 0)
            throw new Error("no strip, bubble or actions");
          const rightmost = buttons.reduce((best, node) =>
            node.getBoundingClientRect().right >
            best.getBoundingClientRect().right
              ? node
              : best,
          );
          const rightmostBox = box(rightmost);
          const centreY = (rightmostBox.top + rightmostBox.bottom) / 2;
          const hit = (x: number): boolean => {
            const found = document.elementFromPoint(x, centreY);
            return found !== null && rightmost.contains(found);
          };
          return {
            strip: box(strip),
            bubble: box(bubble),
            buttons: buttons.map(box),
            hitAtCentre: hit((rightmostBox.left + rightmostBox.right) / 2),
            hitNearRightEdge: hit(rightmostBox.right - 2),
          };
        },
        [
          HIT_STRIP,
          `${SCROLLER} [data-message-id="${id}"]`,
          PERSON_BUBBLE,
          ACTION_BUTTONS,
        ],
      );

      // The premise: the actions are at the strip's height, where it could cover them.
      const heightOverlap = (a: Box, b: Box): boolean =>
        a.top < b.bottom && b.top < a.bottom;
      expect(heightOverlap(reading.strip, reading.buttons[0])).toBe(true);
      expect(intersect(reading.strip, reading.bubble), "bubble").toBe(false);
      for (const button of reading.buttons) {
        expect(intersect(reading.strip, button), "action button").toBe(false);
      }
      expect(reading.hitAtCentre, "centre of the rightmost button").toBe(true);
      expect(reading.hitNearRightEdge, "2px inside its right edge").toBe(true);
    });
  }
});
