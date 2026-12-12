import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __courierGroupChat?: {
      readonly addMessage: (who: "viewer" | "teammate") => string;
    };
  }
}

// A bot's chat in the bubbles view when more than one person writes in it
// (fixture `src/__tests__/browser/courier-group-chat.tsx`: the real list over
// the viewer, a teammate and the bot; `?solo=1` is the same conversation with
// only the viewer writing). Where the bot's and the teammate's bubbles stand
// beside their face column, how many faces the chat draws, and whom the
// viewer's reply quote names: layout and paint, so a real browser.

const BOT_BUBBLE = "[data-courier-bubble]";
const MASCOT = '[data-testid^="bot-mascot-"]';
const AVATAR = '[data-testid="person-avatar"]';
const AUTHOR = "[data-courier-author]";
const STRIP = '[data-testid="courier-bubble-quote"]';
/** The column a person's message stands in, whoever wrote it. */
const PERSON_COLUMN = "[data-user-message-display]";
/** The bubble's frame inside that column. */
const PERSON_BUBBLE = `${PERSON_COLUMN} > [tabindex="-1"]`;
/** The face column, 24px, and the gap before the bubble, 8px. */
const FACE_COLUMN_AND_GAP_PX = 32;
const LAST_ACTIONS = "Published. The notes";

const LAYOUTS = [
  { name: "desktop", width: 1000, height: 1200, touch: false },
  { name: "phone 390", width: 390, height: 1400, touch: true },
] as const;

async function openFixture(page: Page, solo: boolean): Promise<void> {
  await page.goto(`${fixture("courier-group-chat")}${solo ? "?solo=1" : ""}`);
  await expect(page.getByText(LAST_ACTIONS)).toBeVisible();
  await expect(page.locator(STRIP)).toHaveCount(1);
  await nextFrames(page, 4);
}

async function lefts(page: Page, selector: string): Promise<number[]> {
  return page
    .locator(selector)
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().left),
    );
}

/** A bubble's buttons: its edges, not the line's, say which way they run. */
/** A bot row of a group chat. */
const BOT_COLUMN = '[data-courier-author="bot"]';
const ACTIONS = '[data-testid="courier-bubble-actions"]';

/** Opens a bubble's action line: by pointing at it, or by focus where there is no hover. */
async function openActions(row: Locator, touch: boolean): Promise<void> {
  const bubble = row.locator(PERSON_BUBBLE);
  if (touch) await bubble.focus();
  else await bubble.hover();
}

async function edges(
  target: Locator,
): Promise<{ readonly left: number; readonly right: number }> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no layout box");
  return { left: box.x, right: box.x + box.width };
}

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    test("the bot's and the teammate's bubbles share one left edge, a face column in from the viewer's column", async ({
      page,
    }) => {
      await openFixture(page, false);

      const columnLeft = (
        await lefts(page, `[data-message-id="message-0"] ${PERSON_COLUMN}`)
      )[0];
      const botLefts = await lefts(page, BOT_BUBBLE);
      const teammateLefts = await lefts(
        page,
        `[data-courier-author="person"] ${PERSON_BUBBLE}`,
      );

      expect(botLefts.length).toBeGreaterThan(0);
      expect(teammateLefts).toHaveLength(3);
      for (const left of [...botLefts, ...teammateLefts]) {
        expect(
          Math.abs(left - (columnLeft + FACE_COLUMN_AND_GAP_PX)),
        ).toBeLessThanOrEqual(1);
      }
    });

    test("draws the mascot once per bot run, an avatar for each teammate run, and the quote names the teammate", async ({
      page,
    }) => {
      await openFixture(page, false);

      await expect(page.locator(MASCOT)).toHaveCount(4);
      await expect(page.locator(AVATAR)).toHaveCount(2);
      await expect(page.locator(STRIP)).toContainText("Dana Okafor");
    });

    test("puts the teammate's buttons at their bubble's left edge and the viewer's at theirs on the right, and offers Edit only on the viewer's message after the teammate's", async ({
      page,
    }) => {
      await openFixture(page, false);

      const teammate = page.locator('[data-message-id="message-7"]');
      const viewer = page.locator('[data-message-id="message-8"]');
      await openActions(teammate, layout.touch);
      const teammateActions = teammate.locator(ACTIONS);
      const teammateBubble = teammate.locator(PERSON_BUBBLE);
      for (const name of [
        "Reply",
        "Create thread",
        "Message details",
        "Copy text",
      ]) {
        await expect(
          teammateActions.getByRole("button", { name }),
        ).toBeVisible();
      }
      await expect(
        teammateActions.getByRole("button", { name: "Edit" }),
      ).toHaveCount(0);
      // The buttons sit the same way in from their bubble's edge as the bot's
      // do from its own, and the viewer's mirror them at the right.
      const bot = page.locator('[data-message-id="message-6"]');
      await bot.locator(BOT_BUBBLE).hover();
      const botIn =
        (await edges(bot.locator(ACTIONS))).left -
        (await edges(bot.locator(BOT_BUBBLE))).left;
      const teammateIn =
        (await edges(teammateActions)).left -
        (await edges(teammateBubble)).left;
      expect(
        teammateIn,
        "teammate buttons in from their bubble",
      ).toBeGreaterThanOrEqual(0);
      expect(
        Math.abs(teammateIn - botIn),
        "teammate against bot",
      ).toBeLessThanOrEqual(1);

      await openActions(viewer, layout.touch);
      const viewerActions = viewer.locator(ACTIONS);
      await expect(
        viewerActions.getByRole("button", { name: "Edit" }),
      ).toBeVisible();
      const viewerIn =
        (await edges(viewer.locator(PERSON_BUBBLE))).right -
        (await edges(viewerActions)).right;
      expect(
        Math.abs(viewerIn - teammateIn),
        "viewer against teammate",
      ).toBeLessThanOrEqual(1);

      // The viewer's earlier message has the teammate's below it.
      const earlier = page.locator('[data-message-id="message-5"]');
      await openActions(earlier, layout.touch);
      await expect(
        earlier.locator(ACTIONS).getByRole("button", { name: "Reply" }),
      ).toBeVisible();
      await expect(
        earlier.locator(ACTIONS).getByRole("button", { name: "Edit" }),
      ).toHaveCount(0);
    });

    test("fits the width", async ({ page }) => {
      await openFixture(page, false);

      const overflow = await page
        .locator('[data-testid="chat-messages-scroll"]')
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("a chat only the viewer writes in draws no faces, and the quote says You", async ({
      page,
    }) => {
      await openFixture(page, true);

      await expect(page.locator(AUTHOR)).toHaveCount(0);
      await expect(page.locator(MASCOT)).toHaveCount(0);
      await expect(page.locator(AVATAR)).toHaveCount(0);
      await expect(page.locator(STRIP)).toContainText("You");
      await expect(page.locator(STRIP)).not.toContainText("Dana Okafor");
    });
  });
}

/** The top of the paragraph of the long message that starts with `label`. */
async function paragraphTop(page: Page, label: string): Promise<number> {
  const box = await page
    .locator("p", { hasText: new RegExp(`^${label}:`) })
    .boundingBox();
  if (box === null) throw new Error(`${label} is not drawn`);
  return box.y;
}

for (const layout of LAYOUTS) {
  test.describe(`${layout.name}, a message appended below a long one being read`, () => {
    test.use({
      viewport: { width: layout.width, height: 844 },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    /** Reads the long message's 12th paragraph at mid-viewport, then appends. */
    async function moveAfterAppending(
      page: Page,
      who: "viewer" | "teammate",
    ): Promise<number> {
      await page.goto(`${fixture("courier-group-chat")}?reflow=1`);
      await expect(page.getByText("Thanks.")).toBeVisible();
      await page.waitForFunction(() => window.__courierGroupChat !== undefined);
      await page.mouse.move(layout.width / 2, 422);
      // Real wheel input, up from the end, until the paragraph is mid-viewport.
      for (let step = 0; step < 40; step += 1) {
        const top = await page
          .locator("p", { hasText: /^Paragraph 12:/ })
          .boundingBox()
          .then((box) => box?.y ?? null)
          .catch(() => null);
        if (top !== null && top > 300 && top < 500) break;
        await page.mouse.wheel(0, -200);
        await nextFrames(page, 3);
      }
      await nextFrames(page, 40);
      const before = await paragraphTop(page, "Paragraph 12");
      expect(before).toBeGreaterThan(300);
      expect(before).toBeLessThan(500);

      const id = await page.evaluate(
        (sender) => window.__courierGroupChat?.addMessage(sender) ?? "",
        who,
      );
      expect(id).not.toBe("");
      if (who === "teammate") {
        // The bot's rows now sit beside the face column: the appended row
        // itself is below what is drawn, so it is not what shows the change.
        await expect(page.locator(BOT_COLUMN).first()).toBeAttached();
      }
      await nextFrames(page, 60);
      return (await paragraphTop(page, "Paragraph 12")) - before;
    }

    test("keeps the paragraph being read in place when a teammate's first message makes the chat a group chat", async ({
      page,
    }) => {
      expect(
        Math.abs(await moveAfterAppending(page, "teammate")),
      ).toBeLessThanOrEqual(2);
    });

    test("keeps it in place when the viewer's own message is appended", async ({
      page,
    }) => {
      expect(
        Math.abs(await moveAfterAppending(page, "viewer")),
      ).toBeLessThanOrEqual(2);
    });
  });
}

const PHONE = { width: 390, height: 844 } as const;

test.describe("phone 390, long wrapping text being read", () => {
  test.use({
    viewport: PHONE,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  /** The paragraph being read, in the last copy's long message. */
  function reading(page: Page): Locator {
    return page
      .locator('[data-message-id="row-5-6"] p')
      .filter({ hasText: /^Paragraph 44 / });
  }

  async function paragraphBox(page: Page) {
    const box = await reading(page).boundingBox();
    if (box === null) throw new Error("the paragraph is not drawn");
    return box;
  }

  /** The paragraph's height were its column 32px wider: the width it had before the face column's room was kept. */
  async function heightIfWider(page: Page): Promise<number> {
    return reading(page).evaluate((paragraph) => {
      const clone = paragraph.cloneNode(true);
      if (!(clone instanceof HTMLElement)) throw new Error("not an element");
      clone.style.cssText = `position:absolute;visibility:hidden;width:${String(
        paragraph.getBoundingClientRect().width + 32,
      )}px`;
      paragraph.parentElement?.append(clone);
      const height = clone.getBoundingClientRect().height;
      clone.remove();
      return height;
    });
  }

  async function readFromMiddle(page: Page): Promise<void> {
    await page.goto(`${fixture("courier-group-chat")}?wrap=1`);
    await expect(page.locator('[data-message-id="row-5-6"]')).toBeAttached();
    await page.waitForFunction(() => window.__courierGroupChat !== undefined);
    await nextFrames(page, 20);
    await reading(page).evaluate((node) => {
      node.scrollIntoView({ block: "center" });
    });
    await nextFrames(page, 16);
    await page.mouse.move(195, 410);
    await page.mouse.wheel(0, -240);
    await nextFrames(page, 40);
  }

  for (const who of ["teammate", "viewer"] as const) {
    test(`keeps the line being read in place, and its wrapping, when a ${who}'s message is appended`, async ({
      page,
    }) => {
      await readFromMiddle(page);
      const before = await paragraphBox(page);
      const widerHeight = await heightIfWider(page);

      await page.evaluate(
        (sender) => window.__courierGroupChat?.addMessage(sender),
        who,
      );
      if (who === "teammate") {
        await expect(page.locator(BOT_COLUMN).first()).toBeAttached();
      }
      await nextFrames(page, 60);
      const after = await paragraphBox(page);

      expect(after.height, "the paragraph's height").toBe(before.height);
      expect(
        Math.abs(after.y - before.y),
        "the paragraph's move",
      ).toBeLessThanOrEqual(2);
      // Not vacuous: the paragraph takes more lines in the column it has than
      // it did 32px wider, so a column that narrowed by that much when the
      // chat became a group chat would have moved the reader.
      expect(widerHeight, "its height 32px wider").toBeLessThan(before.height);
    });
  }

  test("ends a long bubble 32px short of the column's end in a chat only the viewer writes in", async ({
    page,
  }) => {
    await readFromMiddle(page);

    const column = await page
      .locator('[data-message-id="row-5-8"] [data-user-message-display]')
      .boundingBox();
    const bubble = await page
      .locator('[data-message-id="row-5-6"] [data-courier-bubble]')
      .first()
      .boundingBox();
    if (column === null || bubble === null) throw new Error("no layout box");

    expect(
      Math.abs(column.x + column.width - (bubble.x + bubble.width) - 32),
    ).toBeLessThanOrEqual(1);
  });
});
