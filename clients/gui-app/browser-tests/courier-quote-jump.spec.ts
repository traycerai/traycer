import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A reply's quote takes the reader to the message it answers (fixture
// `src/__tests__/browser/courier-quote-jump.tsx`: the real list, bubbles and
// strips over thirty-two exchanges, the tile's jump parked in the real store
// and resolved by the tile's own resolvers). Early in the chat the bot sends
// three messages in one turn; late in the chat the person's reply quotes the
// MIDDLE one by its id, and the bot's reply quotes an early person message.
// Pressing the strip, or Enter with it focused, brings that message into view
// and flashes it, not the turn's first message; the reader then stays where
// they landed, and the strip keeps its size on hover and focus. Scroll
// position, a flash and real input, so a real browser.

declare global {
  interface Window {
    __quoteJumpProbe?: {
      readonly ready: true;
      readonly jumps: () => ReadonlyArray<{
        readonly kind: string;
        readonly messageId?: string;
        readonly blockId?: string;
      }>;
      readonly landings: () => ReadonlyArray<string>;
      readonly requestJump: (target: {
        readonly kind: string;
        readonly messageId?: string;
        readonly blockId?: string;
        readonly snippet?: string;
        readonly at?: number;
      }) => void;
    };
    __highlightReplayCapture?: {
      readonly rewindsPerOverlay: ReadonlyArray<ReadonlyArray<number | null>>;
      readonly playStates: () => ReadonlyArray<AnimationPlayState>;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const STRIP = '[data-testid="courier-bubble-quote"]';
/** A strip's name reads what it shows, then where it goes. */
const STRIP_NAME = /,\s*go to message$/u;
/** The person's strip quotes the middle of the bot's three sends in `message-5`. */
const PERSON_STRIP_TEXT = "Release helper";
const BOT_TURN_ROW = "message-5";
const MIDDLE_SEND_ID = "send-2-b";
const FIRST_SEND_ID = "send-2-a";
const MIDDLE_TEXT = /^Answer 2b:/u;
/** The bot's strip quotes person question 3 (row `message-6`). */
const BOT_STRIP_TEXT = "You";
const PERSON_QUESTION_ROW = "message-6";
const PERSON_QUESTION_TEXT = /^Question 3:/u;
/**
 * The flash's class, as `COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME` spells it
 * (`chat-navigation-highlight.tsx`, which this project's specs cannot import).
 */
const FLASH_CLASSES = ["courier-navigation-highlight"];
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

/** One send's own bubble within a turn that holds several. */
function blockOf(page: Page, blockId: string): Locator {
  return page.locator(`[data-block-id="${blockId}"]`);
}

function rowOf(page: Page, messageId: string): Locator {
  return page.locator(`${SCROLLER} [data-message-id="${messageId}"]`);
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

async function scrollTopOf(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollTop;
  }, SCROLLER);
}

/**
 * A keyboard jump hands focus to the bubble it landed on, so the next Tab
 * goes to that bubble's own Reply, not to the top of the conversation (on a
 * phone, Enter on the bubble opens its actions with Reply focused), and the
 * list does not move under the reader.
 */
async function expectFocusLandedOn(
  page: Page,
  root: Locator,
  touch: boolean,
): Promise<void> {
  const bubble = root.locator('[tabindex="-1"], [tabindex="0"]').first();
  await expect(bubble).toBeFocused();
  const before = await scrollTopOf(page);

  await page.keyboard.press(touch ? "Enter" : "Tab");
  await nextFrames(page, 10);

  if (touch) {
    // On a phone its actions are the strip over the list: Reply is in it.
    const onReply = await page.evaluate(() => {
      const active = document.activeElement;
      return (
        active?.getAttribute("aria-label") === "Reply" &&
        document
          .querySelector('[data-testid="courier-touch-layer"]')
          ?.contains(active) === true
      );
    });
    expect(onReply).toBe(true);
    expect(Math.abs((await scrollTopOf(page)) - before)).toBeLessThanOrEqual(1);
    return;
  }
  const onItsReply = await bubble.evaluate((node, selector) => {
    const scroller = node.closest(selector);
    if (scroller === null) throw new Error("no scroller");
    const replies = [...scroller.querySelectorAll("button")].filter(
      (button) =>
        button.getAttribute("aria-label") === "Reply" ||
        button.textContent.trim() === "Reply",
    );
    const next = replies.find(
      (button) =>
        (node.compareDocumentPosition(button) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
    );
    return next !== undefined && next === document.activeElement;
  }, SCROLLER);
  expect(onItsReply).toBe(true);
  expect(Math.abs((await scrollTopOf(page)) - before)).toBeLessThanOrEqual(1);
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

      await expect(page.getByRole("button", { name: STRIP_NAME })).toHaveCount(
        2,
      );
      await expect(person).toHaveAccessibleName(
        /^Release helper\s*:\s*Answer 2b:.*,\s*go to message$/u,
      );
      await expect(bot).toHaveAccessibleName(
        /^You\s*:\s*Question 3:.*,\s*go to message$/u,
      );
      await expect(person).toContainText(/^Release helper: Answer 2b:/u);
      await expect(bot).toContainText(/^You: Question 3:/u);
    });

    test("pressing the person's strip brings the middle of the bot's three sends into view, flashed, and leaves the reader there", async ({
      page,
    }) => {
      await openFixture(page);
      // The quoted turn is far above the reader, not on screen.
      await expect(rowOf(page, BOT_TURN_ROW)).toHaveCount(0);

      await press(page, stripOf(page, PERSON_STRIP_TEXT), layout.touch);

      await expect(page.getByText(MIDDLE_TEXT).first()).toBeVisible();
      const targetBlock = blockOf(page, MIDDLE_SEND_ID);
      await expect(targetBlock).toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      const overlayLayers = await targetBlock.evaluate((node) => {
        const host = getComputedStyle(node);
        const before = getComputedStyle(node, "::before");
        const after = getComputedStyle(node, "::after");
        return {
          isolation: host.isolation,
          beforeZIndex: before.zIndex,
          beforeBg: before.backgroundColor,
          afterBg: after.backgroundColor,
          afterShadow: after.boxShadow,
        };
      });
      expect(overlayLayers.isolation).toBe("isolate");
      expect(overlayLayers.beforeZIndex).toBe("-1");
      expect(overlayLayers.beforeBg).not.toBe("rgba(0, 0, 0, 0)");
      expect(overlayLayers.afterBg).toBe("rgba(0, 0, 0, 0)");
      expect(overlayLayers.afterShadow).not.toBe("none");
      await expectLandedAndHeld(page, targetBlock);
      // The highlight hugs the bubble itself rather than stretching into the
      // empty beside-action strip lane, and keeps the message text at full
      // opacity instead of dimming it.
      const [blockBox, bubbleBox] = await Promise.all([
        targetBlock.boundingBox(),
        targetBlock.locator("[data-courier-bubble-box]").boundingBox(),
      ]);
      if (blockBox === null || bubbleBox === null) {
        throw new Error(
          "expected layout boxes for highlighted block and bubble",
        );
      }
      expect(Math.abs(blockBox.width - bubbleBox.width)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(blockBox.x + blockBox.width - (bubbleBox.x + bubbleBox.width)),
      ).toBeLessThanOrEqual(1);
      expect(
        await targetBlock.evaluate((node) => getComputedStyle(node).opacity),
      ).toBe("1");
      // Not the first message of the turn it is in.
      await expect(blockOf(page, FIRST_SEND_ID)).not.toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      const jumps = await page.evaluate(() => window.__quoteJumpProbe?.jumps());
      expect(jumps).toEqual([{ kind: "block", blockId: MIDDLE_SEND_ID }]);
      expect(
        await page.evaluate(() => window.__quoteJumpProbe?.landings()),
      ).toEqual([BOT_TURN_ROW]);
    });

    test("pressing the bot's strip brings the person's message it answers into view, flashed, and leaves the reader there", async ({
      page,
    }) => {
      await openFixture(page);
      await expect(rowOf(page, PERSON_QUESTION_ROW)).toHaveCount(0);

      await press(page, stripOf(page, BOT_STRIP_TEXT), layout.touch);

      await expect(page.getByText(PERSON_QUESTION_TEXT).first()).toBeVisible();
      const personRow = rowOf(page, PERSON_QUESTION_ROW);
      await expect(personRow).toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      const personSurfaceLayers = await personRow
        .locator('[data-courier-highlight-surface="person"]')
        .evaluate((node) => ({
          beforeContent: getComputedStyle(node, "::before").content,
          afterShadow: getComputedStyle(node, "::after").boxShadow,
        }));
      expect(personSurfaceLayers.beforeContent).toBe("none");
      expect(personSurfaceLayers.afterShadow).not.toBe("none");
      await expectLandedAndHeld(page, personRow);
      const jumps = await page.evaluate(() => window.__quoteJumpProbe?.jumps());
      expect(jumps).toEqual([
        { kind: "message", messageId: PERSON_QUESTION_ROW },
      ]);
    });

    test("Enter on a focused strip does the same, and focus lands on the middle send", async ({
      page,
    }) => {
      await openFixture(page);
      const strip = stripOf(page, PERSON_STRIP_TEXT);
      await strip.focus();
      await expect(strip).toBeFocused();

      await page.keyboard.press("Enter");

      await expectLandedAndHeld(page, blockOf(page, MIDDLE_SEND_ID));
      await expectFocusLandedOn(
        page,
        blockOf(page, MIDDLE_SEND_ID),
        layout.touch,
      );
    });

    test("Enter on the bot's focused strip lands on the person's message, and focus with it", async ({
      page,
    }) => {
      await openFixture(page);
      const strip = stripOf(page, BOT_STRIP_TEXT);
      await strip.focus();
      await expect(strip).toBeFocused();

      await page.keyboard.press("Enter");

      await expectLandedAndHeld(page, rowOf(page, PERSON_QUESTION_ROW));
      await expectFocusLandedOn(
        page,
        rowOf(page, PERSON_QUESTION_ROW),
        layout.touch,
      );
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

// A bot's record drawn as two rows around work the bots view does not draw
// (`?split=1`): the first holds the send to the person, the trailing one only
// private prose. Opening a search hit on the send must land on the send.
test.describe("a jump to a bot's message in a record drawn as two rows", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const SPLIT_SEND_ROW = "message-11";
  const SPLIT_TRAILING_ROW = "message-900";
  const SPLIT_SEND_ID = "send-split";
  const SPLIT_RECORD = "record-split";

  async function openSplit(page: Page, mode: string): Promise<void> {
    await page.goto(`${fixture("courier-quote-jump")}?split=${mode}`);
    await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
    await expect(page.locator(SCROLLER)).toBeVisible();
    await nextFrames(page, 4);
  }

  test("a person-reply jump lands on the send, with the prose not drawn", async ({
    page,
  }) => {
    await openSplit(page, "1");
    await page.evaluate(
      ([messageId, snippet]) => {
        window.__quoteJumpProbe?.requestJump({
          kind: "person-reply",
          messageId,
          snippet,
          at: snippet.indexOf("shipped"),
        });
      },
      [SPLIT_RECORD, "The release shipped to every region"],
    );
    await page.waitForFunction(
      () => (window.__quoteJumpProbe?.landings().length ?? 0) > 0,
    );
    await nextFrames(page, SETTLE_FRAMES);

    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([SPLIT_SEND_ROW]);
    await expect(blockOf(page, SPLIT_SEND_ID)).toBeInViewport();
    await expect(
      blockOf(page, SPLIT_SEND_ID).getByText(
        "The release shipped to every region",
      ),
    ).toBeVisible();
    await expect(page.getByText("Private working notes")).toHaveCount(0);
  });

  test("a person-reply jump lands on the completed retry after a steer, and the refused send is not drawn", async ({
    page,
  }) => {
    await openSplit(page, "retry");
    await page.evaluate(
      ([messageId, snippet]) => {
        window.__quoteJumpProbe?.requestJump({
          kind: "person-reply",
          messageId,
          snippet,
          at: snippet.indexOf("shipped"),
        });
      },
      [SPLIT_RECORD, "The release shipped to every region"],
    );
    await page.waitForFunction(
      () => (window.__quoteJumpProbe?.landings().length ?? 0) > 0,
    );
    await nextFrames(page, SETTLE_FRAMES);

    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([SPLIT_TRAILING_ROW]);
    await expect(blockOf(page, "send-retry")).toBeInViewport();
    await expect(blockOf(page, "send-errored")).toHaveCount(0);
  });

  test("a plain message jump to the same record lands on its trailing row", async ({
    page,
  }) => {
    await openSplit(page, "1");
    await page.evaluate((messageId) => {
      window.__quoteJumpProbe?.requestJump({ kind: "message", messageId });
    }, SPLIT_RECORD);
    await page.waitForFunction(
      () => (window.__quoteJumpProbe?.landings().length ?? 0) > 0,
    );

    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([SPLIT_TRAILING_ROW]);
  });
});

test.describe("a reply to a bot message starting with bold markdown", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("shows clean text in the reply strip and reply bar and still jumps to the answered message", async ({
    page,
  }) => {
    await page.goto(`${fixture("courier-quote-jump")}?markdown=bold`);
    await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
    await expect(page.locator(SCROLLER)).toBeVisible();
    await expect(page.locator(STRIP)).toHaveCount(2);
    await nextFrames(page, 4);

    const personStrip = stripOf(page, PERSON_STRIP_TEXT);
    const replyBar = page.getByTestId("courier-reply-bar");

    await expect(personStrip).toBeVisible();
    await expect(personStrip).toContainText(
      "The database change (cloud, staging first):",
    );
    await expect(personStrip).not.toContainText("*");

    await expect(replyBar).toBeVisible();
    await expect(replyBar).toContainText(
      "The database change (cloud, staging first):",
    );
    await expect(replyBar).not.toContainText("*");

    // The quoted turn is far above the reader, not on screen.
    await expect(rowOf(page, BOT_TURN_ROW)).toHaveCount(0);

    await personStrip.click();

    await expect(
      page.getByText("The database change", { exact: false }).first(),
    ).toBeVisible();
    await expectLandedAndHeld(page, blockOf(page, MIDDLE_SEND_ID));
    expect(await page.evaluate(() => window.__quoteJumpProbe?.jumps())).toEqual(
      [{ kind: "block", blockId: MIDDLE_SEND_ID }],
    );
    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([BOT_TURN_ROW]);
  });
});

test.describe("repeated jumps to an already-highlighted target", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("replays the highlight overlay animation from the start when jumping to the same send again", async ({
    page,
  }) => {
    await openFixture(page);
    await stripOf(page, PERSON_STRIP_TEXT).click();

    const targetBlock = blockOf(page, MIDDLE_SEND_ID);
    await expect(targetBlock).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    await expect.poll(() => inView(page, targetBlock)).toBe(true);

    const beforeTimes = await targetBlock.evaluate((node, blockId) => {
      const overlays = node
        .getAnimations({ subtree: true })
        .filter(
          (animation): animation is CSSAnimation =>
            "animationName" in animation &&
            animation.animationName === "navigation-highlight-overlay",
        );
      const rewindsPerOverlay: Array<Array<number | null>> = [];
      for (const animation of overlays) {
        animation.pause();
        animation.currentTime = 1_400;
        const recorded: Array<number | null> = [];
        rewindsPerOverlay.push(recorded);
        const originalPlay = animation.play.bind(animation);
        animation.play = (): void => {
          const time = animation.currentTime;
          recorded.push(typeof time === "number" ? time : null);
          originalPlay();
        };
      }
      const pinned = overlays.map((animation) => {
        const time = animation.currentTime;
        return typeof time === "number" ? time : null;
      });
      window.__highlightReplayCapture = {
        rewindsPerOverlay,
        playStates: () => overlays.map((animation) => animation.playState),
      };
      window.__quoteJumpProbe?.requestJump({ kind: "block", blockId });
      return pinned;
    }, MIDDLE_SEND_ID);
    expect(beforeTimes).toEqual([1_400, 1_400]);

    await expect
      .poll(() =>
        page.evaluate(() => {
          const capture = window.__highlightReplayCapture;
          return (
            (window.__quoteJumpProbe?.landings().length ?? 0) === 2 &&
            capture !== undefined &&
            capture.rewindsPerOverlay.length === 2 &&
            capture.rewindsPerOverlay.every((rewinds) => rewinds.length >= 1)
          );
        }),
      )
      .toBe(true);

    const replaySnapshot = await page.evaluate(() => {
      const capture = window.__highlightReplayCapture;
      if (capture === undefined) return null;
      return {
        rewindsPerOverlay: capture.rewindsPerOverlay,
        playStates: capture.playStates(),
      };
    });
    if (replaySnapshot === null) {
      throw new Error("expected highlight replay capture");
    }
    expect(replaySnapshot.rewindsPerOverlay).toHaveLength(2);
    for (const rewinds of replaySnapshot.rewindsPerOverlay) {
      expect(rewinds.length).toBeGreaterThanOrEqual(1);
      for (const rewoundTo of rewinds) {
        expect(rewoundTo).toBe(0);
      }
    }
    expect(replaySnapshot.playStates).toEqual(["running", "running"]);
  });
});
