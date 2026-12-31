import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  boxOf,
  expectFixtureMessageButtonsPosition,
  fixture,
  nextFrames,
} from "./support/fixtures.ts";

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

async function openFixture(
  page: Page,
  query: "" | "?solo=1" | "?messageButtons=beside",
): Promise<void> {
  await page.goto(`${fixture("courier-group-chat")}${query}`);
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

/** The row's capsule on desktop, or its touch menu. */
function actionsOf(row: Locator, touch: boolean): Locator {
  return touch ? row.page().locator(FOCUS_MENU) : row.locator(ACTIONS);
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
      await openFixture(page, "");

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
      await openFixture(page, "");

      await expect(page.locator(MASCOT)).toHaveCount(4);
      await expect(page.locator(AVATAR)).toHaveCount(2);
      await expect(page.locator(STRIP)).toContainText("Dana Okafor");
    });

    for (const position of layout.touch ? ["touch"] : ["above", "beside"]) {
      test(`offers Edit on the viewer's message but not the teammate's (${position})`, async ({
        page,
      }) => {
        if (position === "beside") {
          await page.setViewportSize({ width: 1440, height: layout.height });
          await openFixture(page, "?messageButtons=beside");
          await expectFixtureMessageButtonsPosition(page, "beside");
        } else await openFixture(page, "");

        const teammate = page.locator(
          `${SCROLLER} [data-message-id="message-7"]`,
        );
        const viewer = page.locator(
          `${SCROLLER} [data-message-id="message-8"]`,
        );
        await openActions(teammate, layout.touch);
        const teammateActions = actionsOf(teammate, layout.touch);
        const actionRole = layout.touch ? "menuitem" : "button";
        if (layout.touch) {
          const boxes = await Promise.all([
            teammate.locator(PERSON_BUBBLE).boundingBox(),
            teammateActions.boundingBox(),
          ]);
          const bubbleBox = boxes[0];
          const menuBox = boxes[1];
          if (bubbleBox === null || menuBox === null)
            throw new Error("expected teammate bubble and menu boxes");
          expect(Math.abs(menuBox.x - bubbleBox.x)).toBeLessThanOrEqual(2);
        }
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
        await openActions(viewer, layout.touch);
        const viewerActions = actionsOf(viewer, layout.touch);
        if (position === "beside") {
          const line = viewer.getByTestId("courier-bubble-line");
          await expect(line).toHaveCSS("opacity", "1");
          const bubble = await boxOf(viewer.locator(PERSON_BUBBLE));
          expect((await boxOf(line)).x - bubble.x - bubble.width).toBeCloseTo(
            6,
            0,
          );
        }
        if (layout.touch) {
          const boxes = await Promise.all([
            viewer.locator(PERSON_BUBBLE).boundingBox(),
            viewerActions.boundingBox(),
          ]);
          const bubbleBox = boxes[0];
          const menuBox = boxes[1];
          if (bubbleBox === null || menuBox === null)
            throw new Error("expected viewer bubble and menu boxes");
          expect(
            Math.abs(
              menuBox.x + menuBox.width - (bubbleBox.x + bubbleBox.width),
            ),
          ).toBeLessThanOrEqual(2);
        }
        await expect(
          viewerActions.getByRole(actionRole, { name: "Edit" }),
        ).toBeVisible();

        // The viewer's earlier message has the teammate's below it.
        const earlier = page.locator(
          `${SCROLLER} [data-message-id="message-5"]`,
        );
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
    }
    test("fits the width", async ({ page }) => {
      await openFixture(page, "");

      const overflow = await page
        .locator('[data-testid="chat-messages-scroll"]')
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("a team's chat only the viewer has written in draws the bot's mascot and no other face, and the quote says You", async ({
      page,
    }) => {
      await openFixture(page, "?solo=1");

      await expect(page.locator(MASCOT).first()).toBeVisible();
      await expect(page.locator('[data-courier-author="person"]')).toHaveCount(
        0,
      );
      await expect(page.locator(AVATAR)).toHaveCount(0);
      await expect(page.locator(STRIP)).toContainText("You");
      await expect(page.locator(STRIP)).not.toContainText("Dana Okafor");
    });
  });
}

test.describe("desktop author clearance", () => {
  test.use({ viewport: { width: 1000, height: 1200 } });

  test("the Ship it pill clears the teammate's author name", async ({
    page,
  }) => {
    await openFixture(page, "");
    const row = page.locator(`${SCROLLER} [data-message-id="message-7"]`);
    const bubble = row.locator(PERSON_BUBBLE);
    const pill = row.locator('[data-testid="courier-bubble-line"]');
    await bubble.hover();
    await expect(pill).toHaveCSS("opacity", "1");
    const clearance = await row.evaluate((element) => {
      const author = element.querySelector<HTMLElement>(
        "[data-courier-author-name]",
      );
      const line = element.querySelector<HTMLElement>(
        '[data-testid="courier-bubble-line"]',
      );
      if (author === null || line === null)
        throw new Error("expected the author label and action pill");
      const range = document.createRange();
      range.selectNodeContents(author);
      const pillRect = line.getBoundingClientRect();
      return Array.from(range.getClientRects()).some(
        (rect) =>
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left < pillRect.right &&
          pillRect.left < rect.right &&
          rect.top < pillRect.bottom &&
          pillRect.top < rect.bottom,
      );
    });
    expect(clearance).toBe(false);
  });
});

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
        await expect(page.locator(BOT_COLUMN).first()).toBeAttached();
      }
      await nextFrames(page, 60);
      return (await paragraphTop(page, "Paragraph 12")) - before;
    }

    test("keeps the paragraph being read in place when a teammate's message comes as the chat turns out to be a team's", async ({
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

    test("keeps the paragraph at the reading line in place when the chat turns out to be a team's and re-wraps the bot's text", async ({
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
      // bubble ends 3rem before the edge of its column, and the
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

    test("caps a long bot bubble at 3rem from the column edge with a pointer and at the edge on touch", async ({
      page,
    }) => {
      await openWrapped(page);

      const botRow = page.locator(LONG_ROW);
      const column = await botRow
        .locator("[data-courier-bubble-group]")
        .boundingBox();
      const bubble = await botRow.locator(BOT_BUBBLE).first().boundingBox();
      if (column === null || bubble === null) throw new Error("no layout box");
      const rightGap = column.x + column.width - (bubble.x + bubble.width);
      const room = layout.touch ? 0 : 48;
      expect(Math.abs(rightGap - room)).toBeLessThanOrEqual(1);
    });
  });
}
