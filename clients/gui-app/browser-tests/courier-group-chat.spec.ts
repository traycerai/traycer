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
const PERSON_BUBBLE = `${PERSON_COLUMN} > [tabindex]`;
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
const FOCUS_MENU = '[data-testid="courier-focus-menu"]';

/** Opens a bubble's action line: by pointing at it, or by a tap where there is no hover. */
async function openActions(row: Locator, touch: boolean): Promise<void> {
  const bubble = row.locator(PERSON_BUBBLE);
  // On the bubble's last line of text, clear of a reply's quote strip above it.
  if (touch) {
    const page = row.page();
    if ((await page.locator(FOCUS_MENU).count()) > 0) {
      await page.keyboard.press("Escape");
      await expect(page.locator(FOCUS_MENU)).toHaveCount(0);
    }
    const box = await bubble.boundingBox();
    if (box === null) throw new Error("the bubble has no layout box");
    await bubble.tap({ position: { x: 24, y: box.height - 28 } });
  } else await bubble.hover();
}

/** A row's actions: in the row beside a mouse, in the focus menu for a tap. */
function actionsOf(row: Locator, touch: boolean): Locator {
  return touch ? row.page().locator(FOCUS_MENU) : row.locator(ACTIONS);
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
        await lefts(
          page,
          `${SCROLLER} [data-message-id="message-0"] ${PERSON_COLUMN}`,
        )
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

      const teammate = page.locator(
        `${SCROLLER} [data-message-id="message-7"]`,
      );
      const viewer = page.locator(`${SCROLLER} [data-message-id="message-8"]`);
      await openActions(teammate, layout.touch);
      const teammateActions = actionsOf(teammate, layout.touch);
      const teammateBubble = teammate.locator(PERSON_BUBBLE);
      const actionRole = layout.touch ? "menuitem" : "button";
      for (const name of [
        "Reply",
        "Create thread",
        "Message details",
        "Copy text",
      ]) {
        await expect(
          teammateActions.getByRole(actionRole, { name }),
        ).toBeVisible();
      }
      await expect(
        teammateActions.getByRole(actionRole, { name: "Edit" }),
      ).toHaveCount(0);
      // Beside a mouse the buttons stand off their bubble's side as the bot's
      // do, and the viewer's mirror them. On a phone the strip is docked over
      // the list's foot whichever message it is for, so only what each bubble
      // offers is read there.
      if (!layout.touch) {
        const bot = page.locator(`${SCROLLER} [data-message-id="message-6"]`);
        await bot.locator(BOT_BUBBLE).hover();
        const botIn =
          (await edges(bot.locator(ACTIONS))).left -
          (await edges(bot.locator(BOT_BUBBLE))).right;
        const teammateIn =
          (await edges(teammateActions)).left -
          (await edges(teammateBubble)).right;
        expect(
          teammateIn,
          "teammate buttons off their bubble",
        ).toBeGreaterThanOrEqual(0);
        expect(
          Math.abs(teammateIn - botIn),
          "teammate against bot",
        ).toBeLessThanOrEqual(1);

        await openActions(viewer, layout.touch);
        const viewerActions = actionsOf(viewer, layout.touch);
        await expect(
          viewerActions.getByRole("button", { name: "Edit" }),
        ).toBeVisible();
        const viewerIn =
          (await edges(viewer.locator(PERSON_BUBBLE))).left -
          (await edges(viewerActions)).right;
        expect(
          Math.abs(viewerIn - teammateIn),
          "viewer against teammate",
        ).toBeLessThanOrEqual(1);
      } else {
        await nextFrames(page, 12);
        expect(
          Math.abs(
            (await edges(teammateActions)).left -
              (await edges(teammateBubble)).left,
          ),
          "teammate menu left edge",
        ).toBeLessThanOrEqual(1);

        await openActions(viewer, layout.touch);
        const viewerActions = actionsOf(viewer, layout.touch);
        await expect(
          viewerActions.getByRole("menuitem", { name: "Edit" }),
        ).toBeVisible();
        await nextFrames(page, 12);
        expect(
          Math.abs(
            (await edges(viewerActions)).right -
              (await edges(viewer.locator(PERSON_BUBBLE))).right,
          ),
          "viewer menu right edge",
        ).toBeLessThanOrEqual(1);
      }

      // The viewer's earlier message has the teammate's below it.
      const earlier = page.locator(`${SCROLLER} [data-message-id="message-5"]`);
      await openActions(earlier, layout.touch);
      await expect(
        actionsOf(earlier, layout.touch).getByRole(actionRole, {
          name: "Reply",
        }),
      ).toBeVisible();
      await expect(
        actionsOf(earlier, layout.touch).getByRole(actionRole, {
          name: "Edit",
        }),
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

const SCROLLER = '[data-testid="chat-messages-scroll"]';
/** The long bot message of the fixture's last copy of the conversation. */
const LONG_ROW = `${SCROLLER} [data-message-id="row-5-6"]`;

const WRAP_LAYOUTS = [
  { name: "desktop", width: 1000, height: 800, touch: false },
  { name: "phone 390", width: 390, height: 844, touch: true },
] as const;

interface ReadingLine {
  /** The long message's paragraph at the list's reading line, by its label. */
  readonly label: string;
  readonly top: number;
}

for (const layout of WRAP_LAYOUTS) {
  test.describe(`${layout.name}, long wrapping text`, () => {
    test.use({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    async function openWrapped(page: Page): Promise<void> {
      await page.goto(`${fixture("courier-group-chat")}?wrap=1`);
      await expect(page.locator(LONG_ROW).first()).toBeAttached();
      await page.waitForFunction(() => window.__courierGroupChat !== undefined);
      await nextFrames(page, 20);
    }

    /** Reads the long message from its middle, with real wheel input, and lets the view settle. */
    async function readFromMiddle(page: Page): Promise<void> {
      await openWrapped(page);
      await page
        .locator(`${LONG_ROW} p`)
        .filter({ hasText: /^Paragraph 44 / })
        .first()
        .evaluate((node) => {
          node.scrollIntoView({ block: "center" });
        });
      await nextFrames(page, 16);
      await page.mouse.move(layout.width / 2, layout.height / 2);
      await page.mouse.wheel(0, -240);
      await nextFrames(page, 40);
    }

    /** The first paragraph of the long message whose bottom is below the scroller's top: the list's reading line. */
    async function readingLine(page: Page): Promise<ReadingLine> {
      return page.evaluate(
        ([scroller, row]) => {
          const top = document
            .querySelector(scroller)
            ?.getBoundingClientRect().top;
          if (top === undefined) throw new Error("no scroller");
          for (const paragraph of document.querySelectorAll(`${row} p`)) {
            const box = paragraph.getBoundingClientRect();
            if (box.bottom > top) {
              const label = /^Paragraph \d+/.exec(paragraph.textContent)?.[0];
              if (label === undefined) throw new Error("no label");
              return { label, top: box.top };
            }
          }
          throw new Error("no paragraph at the reading line");
        },
        [SCROLLER, LONG_ROW],
      );
    }

    async function topOf(page: Page, label: string): Promise<number> {
      const box = await page
        .locator(`${LONG_ROW} p`)
        .filter({ hasText: new RegExp(`^${label} `) })
        .first()
        .boundingBox();
      if (box === null) throw new Error(`${label} is not drawn`);
      return box.y;
    }

    /** The height of the long message as drawn: its rows, parts included. */
    async function longMessageHeight(page: Page): Promise<number> {
      return page
        .locator(LONG_ROW)
        .evaluateAll((rows) =>
          rows.reduce(
            (sum, row) => sum + row.getBoundingClientRect().height,
            0,
          ),
        );
    }

    test("keeps the paragraph at the reading line in place when a teammate's first message re-wraps the bot's text", async ({
      page,
    }) => {
      await readFromMiddle(page);
      const line = await readingLine(page);
      const heightBefore = await longMessageHeight(page);

      await page.evaluate(() =>
        window.__courierGroupChat?.addMessage("teammate"),
      );
      await expect(page.locator(BOT_COLUMN).first()).toBeAttached();
      await nextFrames(page, 60);

      // On a phone the text re-wraps in the narrower column. With a mouse the
      // bubble's width is the column less the room for its actions, and the
      // face column's 32px moves no paragraph this far down the message over a
      // line, so the height may stay: the reading line must hold either way.
      const heightAfter = await longMessageHeight(page);
      if (layout.touch) {
        expect(heightAfter, "the long message's height").toBeGreaterThan(
          heightBefore,
        );
      } else {
        expect(heightAfter, "the long message's height").toBeGreaterThanOrEqual(
          heightBefore,
        );
      }
      expect(
        Math.abs((await topOf(page, line.label)) - line.top),
        `${line.label} at the reading line`,
      ).toBeLessThanOrEqual(2);
    });

    test("keeps the paragraph at the reading line in place when the viewer's own message is appended", async ({
      page,
    }) => {
      await readFromMiddle(page);
      const line = await readingLine(page);

      await page.evaluate(() =>
        window.__courierGroupChat?.addMessage("viewer"),
      );
      await nextFrames(page, 60);

      expect(
        Math.abs((await topOf(page, line.label)) - line.top),
        `${line.label} at the reading line`,
      ).toBeLessThanOrEqual(2);
    });

    test("keeps a reader at the end of the chat there, with the newest message in view, when a teammate's first message arrives", async ({
      page,
    }) => {
      await openWrapped(page);
      const atEnd = (): Promise<number> =>
        page
          .locator(SCROLLER)
          .evaluate(
            (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
          );
      expect(await atEnd(), "before").toBeLessThanOrEqual(2);

      const id = await page.evaluate(
        () => window.__courierGroupChat?.addMessage("teammate") ?? "",
      );
      await expect(page.locator(BOT_COLUMN).first()).toBeAttached();
      await nextFrames(page, 60);

      expect(await atEnd(), "after").toBeLessThanOrEqual(2);
      await expect(
        page.locator(`${SCROLLER} [data-message-id="${id}"]`),
      ).toBeInViewport();
    });

    test("draws the bot's long bubble as wide as the column, less the room for its actions beside it with a mouse, in a chat only the viewer writes in", async ({
      page,
    }) => {
      await openWrapped(page);

      await expect(page.locator(AUTHOR)).toHaveCount(0);
      const column = await page
        .locator(
          `${SCROLLER} [data-message-id="row-5-8"] [data-user-message-display]`,
        )
        .boundingBox();
      const bubble = await page
        .locator(`${LONG_ROW} [data-courier-bubble]`)
        .first()
        .boundingBox();
      if (column === null || bubble === null) throw new Error("no layout box");
      // On a touch screen the bubble reaches the column's edge; with a mouse
      // it leaves 157px beside it for its actions.
      const room = layout.touch ? 0 : 157;
      expect(
        Math.abs(column.x + column.width - (bubble.x + bubble.width) - room),
      ).toBeLessThanOrEqual(1);
    });
  });
}
