import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
  capsuleOf,
  contentUnder,
  expectActionsShown,
  groupOf,
  layoutOf,
  rowBoxes,
  settledBubble,
  tabUntilFocused,
  type Box,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// On a computer a message's actions are a raised capsule beside the bubble's
// top corner (`beside`), folded into two rows beside it (`fold`) when one row
// does not fit, or the original float on the bubble's bottom edge (`edge`) when neither fits beside it. Showing, hiding or moving them
// moves nothing, and a click on a message leaves nothing showing. Fixture
// `src/__tests__/browser/courier-bubble-line-room.tsx` with `?scene=side`: the
// real list in a pane with a header and a message box. Boxes, hit testing and
// real input, so a real browser.

declare global {
  interface Window {
    __clickedActions?: string[];
  }
}

const LINE = '[data-testid="courier-bubble-line"]';
const PANE = '[data-testid="chat-tile"]';
const HEADER_CONTROL = '[data-testid="fixture-header-control"]';
const COMPOSER = '[data-testid="fixture-composer"]';
const CHIP = '[data-testid="courier-thread-chip"]';
const MINIMAP = '[data-testid="chat-turn-minimap-hit-strip"]';
const NAMES = ["Reply", "Create thread", "Message details", "Copy text"];
/** The gap between a bubble and its capsule, and the capsule's sizes at 16px rem. */
const GAP_PX = 8;
const CAPSULE_ROW_HEIGHT_PX = 36;
const CAPSULE_FOLD_WIDTH_PX = 92;
const CAPSULE_FOLD_HEIGHT_PX = 64;
/** What `ease-in` and the capsule's show easing compute to. */
const EASE_IN = "cubic-bezier(0.4, 0, 1, 1)";
const CAPSULE_SHOW_EASE = "cubic-bezier(0.2, 0.75, 0.25, 1)";

interface Bubble {
  readonly name: string;
  /** The words the message opens with, which no other message shares. */
  readonly text: string;
  readonly own: boolean;
}

const BOT_ONE: Bubble = { name: "bot, one line", text: "Bot one:", own: false };
const BOT_TWELVE: Bubble = {
  name: "bot, twelve lines",
  text: "Bot twelve line 1",
  own: false,
};
const OWN_ONE: Bubble = { name: "own, one line", text: "Own one:", own: true };
const OWN_TWELVE: Bubble = {
  name: "own, twelve lines",
  text: "Own twelve line 1",
  own: true,
};
const BUBBLES: ReadonlyArray<Bubble> = [
  BOT_ONE,
  BOT_TWELVE,
  OWN_ONE,
  OWN_TWELVE,
];

async function openSide(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}?scene=side${query}`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
  readonly line: Locator;
  /** The strip itself, which carries the fade: its opacity says whether it shows. */
  readonly actions: Locator;
}

async function subjectOf(page: Page, text: string): Promise<Subject> {
  const { group, bubble } = await settledBubble(page, text);
  const line = capsuleOf(group);
  return {
    group,
    bubble,
    line,
    actions: line,
  };
}

/** Points the mouse where no message is, over the pane's header. */
async function pointAway(page: Page): Promise<void> {
  await page.mouse.move(1, 1);
}

async function hoverBubble(subject: Subject): Promise<void> {
  await subject.bubble.hover({ position: { x: 30, y: 10 } });
  await expectActionsShown(subject.actions);
  await nextFrames(page(subject), 4);
}

function page(subject: Subject): Page {
  return subject.group.page();
}

/** From the message, real Tab presses reach its first action: Reply. */
async function focusByKey(subject: Subject): Promise<void> {
  await pointAway(page(subject));
  await subject.bubble.focus();
  await tabUntilFocused(page(subject), "Reply");
  await expectActionsShown(subject.actions);
  await nextFrames(page(subject), 4);
}

interface StripReading {
  readonly placement: string | null;
  readonly line: Box;
  readonly bubble: Box;
  readonly column: Box;
  readonly scroller: Box;
  readonly textBoxes: number;
  readonly timeBoxes: number;
  /** What the capsule's box meets, for a failure to name. */
  readonly hits: string[];
}

/** The shown capsule against its bubble, its column, and every text and time box of its row. */
async function readStrip(subject: Subject): Promise<StripReading> {
  const { line, bubble, column, scroller, placement } =
    await subject.group.evaluate((group) => {
      const strip = group.querySelector<HTMLElement>(
        '[data-testid="courier-bubble-line"]',
      );
      const frame =
        group.querySelector<HTMLElement>("[data-courier-bubble]") ??
        group.querySelector<HTMLElement>(':scope > [tabindex="-1"]');
      if (strip === null || frame === null)
        throw new Error("no strip or bubble");
      let col: Element = group;
      if (frame.offsetParent instanceof HTMLElement) {
        col = frame.offsetParent;
      } else if (!group.matches("[data-user-message-display]")) {
        col = group.querySelector("[data-user-message-display]") ?? group;
      }
      const scrollEl =
        group.closest('[data-testid="chat-messages-scroll"]') ?? col;
      const box = (r: DOMRect): Box => ({
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
      });
      return {
        placement: strip.getAttribute("data-placement"),
        line: box(strip.getBoundingClientRect()),
        bubble: box(frame.getBoundingClientRect()),
        column: box(col.getBoundingClientRect()),
        scroller: box(scrollEl.getBoundingClientRect()),
      };
    });
  const content = await contentUnder(subject.group, line);
  return { placement, line, bubble, column, scroller, ...content };
}

function expectClearOfContent(reading: StripReading): void {
  // The boxes are there to be cleared: a reading with none proves nothing.
  expect(reading.textBoxes).toBeGreaterThan(0);
  expect(reading.timeBoxes).toBeGreaterThan(0);
  expect(reading.hits).toEqual([]);
}

/** The capsule stands beside the bubble, 8px off it and level with its top. */
function expectBeside(reading: StripReading, own: boolean): void {
  expect(reading.placement).toBe("beside");
  const gap = own
    ? reading.bubble.left - reading.line.right
    : reading.line.left - reading.bubble.right;
  expect(Math.abs(gap - GAP_PX)).toBeLessThanOrEqual(1);
  expect(Math.abs(reading.line.top - reading.bubble.top)).toBeLessThanOrEqual(
    1,
  );
  expect(reading.line.bottom - reading.line.top).toBeCloseTo(
    CAPSULE_ROW_HEIGHT_PX,
    0,
  );
}

/** The folded capsule stands beside the bubble, 8px off it and centred on it (clamped to the visible part when taller than view). */
function expectFold(reading: StripReading, own: boolean): void {
  expect(reading.placement).toBe("fold");
  const gap = own
    ? reading.bubble.left - reading.line.right
    : reading.line.left - reading.bubble.right;
  expect(Math.abs(gap - GAP_PX)).toBeLessThanOrEqual(1);
  const height = reading.line.bottom - reading.line.top;
  const shownTop = Math.max(reading.bubble.top, reading.scroller.top);
  const shownBottom = Math.min(reading.bubble.bottom, reading.scroller.bottom);
  const centredTop = (reading.bubble.top + reading.bubble.bottom - height) / 2;
  const wantTop =
    shownBottom - shownTop >= height
      ? Math.min(Math.max(centredTop, shownTop), shownBottom - height)
      : centredTop;
  expect(Math.abs(reading.line.top - wantTop)).toBeLessThanOrEqual(1.5);
  expect(reading.line.right - reading.line.left).toBeCloseTo(
    CAPSULE_FOLD_WIDTH_PX,
    0,
  );
  expect(height).toBeCloseTo(CAPSULE_FOLD_HEIGHT_PX, 0);
}

/** The capsule stays inside the bubble's column and clear of the minimap rail when drawn. */
async function expectInsideColumnAndClearOfMinimap(
  targetPage: Page,
  reading: StripReading,
): Promise<void> {
  expect(reading.line.left).toBeGreaterThanOrEqual(reading.column.left - 1);
  expect(reading.line.right).toBeLessThanOrEqual(reading.column.right + 1);
  const rail = targetPage.locator(MINIMAP);
  if ((await rail.count()) > 0 && (await rail.isVisible())) {
    const r = await boxOf(rail);
    const apart =
      reading.line.right <= r.left + 0.5 ||
      reading.line.left >= r.right - 0.5 ||
      reading.line.bottom <= r.top + 0.5 ||
      reading.line.top >= r.bottom - 0.5;
    expect(apart).toBe(true);
  }
}

test.describe("desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // The hidden state is read as it settles, not at a time after a fade starts.
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  for (const target of BUBBLES) {
    test(`hover: ${target.name}, the strip stands beside the bubble and nothing moves`, async ({
      page,
    }) => {
      await openSide(page, "");
      const subject = await subjectOf(page, target.text);
      await pointAway(page);
      const before = await layoutOf(page);

      await hoverBubble(subject);
      expectBeside(await readStrip(subject), target.own);
      expectClearOfContent(await readStrip(subject));
      expect(await layoutOf(page)).toEqual(before);

      await pointAway(page);
      await expect
        .poll(() =>
          subject.actions.evaluate((el) => getComputedStyle(el).opacity),
        )
        .toBe("0");
      expect(await layoutOf(page)).toEqual(before);
    });

    test(`keyboard focus: ${target.name}, the strip stands beside the bubble and nothing moves`, async ({
      page,
    }) => {
      await openSide(page, "");
      const subject = await subjectOf(page, target.text);
      await pointAway(page);
      const before = await layoutOf(page);

      await focusByKey(subject);
      expectBeside(await readStrip(subject), target.own);
      expectClearOfContent(await readStrip(subject));
      expect(await layoutOf(page)).toEqual(before);

      await subject.group.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await expect
        .poll(() =>
          subject.actions.evaluate((el) => getComputedStyle(el).opacity),
        )
        .toBe("0");
      expect(await layoutOf(page)).toEqual(before);
    });
  }

  test("tab order is Reply, thread, details, copy with no divider, and Escape returns focus to the bubble", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await focusByKey(subject);
    const order = ["Reply"];
    for (let press = 1; press < NAMES.length; press += 1) {
      await page.keyboard.press("Tab");
      order.push(
        await page.evaluate(
          () => document.activeElement?.getAttribute("aria-label") ?? "",
        ),
      );
    }
    expect(order).toEqual(NAMES);
    await expect(
      subject.line.locator("[data-courier-action-divider]"),
    ).toHaveCount(0);

    await page.keyboard.press("Escape");
    expect(
      await subject.bubble.evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await expectHidden(subject.actions);
  });

  test("a click on Reply sets the reply quote", async ({ page }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Reply" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      )
      .toContain("Bot one: done.");
  });

  test("a click on Create thread, Message details or Copy text lands on that button once", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await page.evaluate(() => {
      window.__clickedActions = [];
      document.addEventListener(
        "click",
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          window.__clickedActions?.push(
            target?.closest("button")?.getAttribute("aria-label") ??
              "elsewhere",
          );
        },
        true,
      );
    });
    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Create thread" }).click();
    expect(await page.evaluate(() => window.__clickedActions)).toEqual([
      "Create thread",
    ]);

    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Message details" }).click();
    await expect(page.getByTestId("courier-message-details")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);

    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Copy text" }).click();
    await expect(subject.group.getByRole("status")).toHaveText("Copied");
  });

  test("the bot's bubble keeps a 157px reservation, and the person's cap keeps the same room, whatever shows", async ({
    page,
  }) => {
    await openSide(page, "");
    const bot = await subjectOf(page, "Cap bot:");
    const own = await subjectOf(page, "Cap own:");
    const botColumn = async (): Promise<number> =>
      bot.line.evaluate((el) => {
        const holder = el instanceof HTMLElement ? el.offsetParent : null;
        return holder?.getBoundingClientRect().width ?? Number.NaN;
      });
    const ownColumn = async (): Promise<number> =>
      own.group.evaluate((group) => {
        const column = group.matches("[data-user-message-display]")
          ? group
          : group.querySelector("[data-user-message-display]");
        return column?.getBoundingClientRect().width ?? Number.NaN;
      });
    const widths = async (): Promise<{ bot: number; own: number }> => ({
      bot: (await boxOf(bot.bubble)).right - (await boxOf(bot.bubble)).left,
      own: (await boxOf(own.bubble)).right - (await boxOf(own.bubble)).left,
    });
    const check = async (): Promise<void> => {
      const c = await botColumn();
      const d = await ownColumn();
      const now = await widths();
      expect(
        Math.abs(now.bot - Math.min(c, Math.max(208, c - 157))),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(now.own - Math.min(0.86 * d, Math.max(208, d - 157))),
      ).toBeLessThanOrEqual(1);
    };
    await check();
    const resting = await widths();
    // The cap is long past the text's own width: the bubbles are at it.
    expect(resting.bot).toBeGreaterThan(208);

    await hoverBubble(bot);
    expect(await widths()).toEqual(resting);
    await check();
    await focusByKey(own);
    expect(await widths()).toEqual(resting);
    await check();
  });

  test("no state from a click: a bot's bubble, clicked and left, hides its actions and keeps an untouched bubble's border", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    const untouched = await subjectOf(page, BOT_TWELVE.text);
    await pointAway(page);
    const look = (target: Subject): Promise<string> =>
      target.bubble.evaluate((el) => {
        const style = getComputedStyle(el);
        return `${style.borderColor}|${style.boxShadow}`;
      });
    const rest = await look(untouched);

    await hoverBubble(subject);
    await subject.bubble.click({ position: { x: 30, y: 10 } });
    await pointAway(page);
    await expect
      .poll(() =>
        subject.actions.evaluate((el) => {
          const style = getComputedStyle(el);
          return `${style.opacity}|${style.pointerEvents}`;
        }),
      )
      .toBe("0|none");
    await expect.poll(() => look(subject)).toBe(rest);
  });

  test("no state from a click: your own bubble, clicked and left, hides its actions", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, OWN_ONE.text);
    const untouched = await subjectOf(page, OWN_TWELVE.text);
    await pointAway(page);
    const look = (target: Subject): Promise<string> =>
      target.bubble.evaluate((el) => {
        const style = getComputedStyle(el);
        return `${style.borderColor}|${style.boxShadow}|${style.outlineStyle}`;
      });
    const rest = await look(untouched);

    await hoverBubble(subject);
    await subject.bubble.click({ position: { x: 30, y: 10 } });
    await pointAway(page);
    await expect
      .poll(() =>
        subject.actions.evaluate((el) => {
          const style = getComputedStyle(el);
          return `${style.opacity}|${style.pointerEvents}`;
        }),
      )
      .toBe("0|none");
    await expect.poll(() => look(subject)).toBe(rest);
  });

  test("after a click a key still shows the actions, an open details card keeps them, and they hide once it closes", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await hoverBubble(subject);
    await subject.bubble.click({ position: { x: 30, y: 10 } });
    await pointAway(page);
    await expect
      .poll(() =>
        subject.actions.evaluate((el) => getComputedStyle(el).opacity),
      )
      .toBe("0");

    // The bubble holds focus from the click; a key's focus on an action shows them.
    await tabUntilFocused(page, "Reply");
    await expectActionsShown(subject.actions);
    await subject.group.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await expect
      .poll(() =>
        subject.actions.evaluate((el) => getComputedStyle(el).opacity),
      )
      .toBe("0");

    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Message details" }).click();
    await expect(page.getByTestId("courier-message-details")).toBeVisible();
    await pointAway(page);
    await nextFrames(page, 20);
    expect(
      await subject.actions.evaluate((el) => getComputedStyle(el).opacity),
    ).toBe("1");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
    // The card the mouse opened is closed and the pointer is elsewhere: the
    // focus Radix hands back to the button shows nothing.
    await expect
      .poll(() =>
        subject.actions.evaluate((el) => getComputedStyle(el).opacity),
      )
      .toBe("0");
  });

  test("with motion allowed, the capsule fades out over 100ms easing in and in over 140ms with the capsule curve", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    const motion = (): Promise<string> =>
      subject.line.evaluate((el) => {
        const style = getComputedStyle(el);
        return [
          style.transitionProperty,
          style.transitionDuration,
          style.transitionTimingFunction,
          style.pointerEvents,
        ].join("|");
      });

    await pointAway(page);
    expect(await motion()).toBe(`opacity|0.1s|${EASE_IN}|none`);

    await subject.bubble.hover({ position: { x: 30, y: 10 } });
    await expectActionsShown(subject.actions);
    expect(await motion()).toBe(`opacity|0.14s|${CAPSULE_SHOW_EASE}|auto`);

    // It stops taking the pointer the moment the pointer leaves, while the
    // fade is still running.
    await pointAway(page);
    expect(await motion()).toBe(`opacity|0.1s|${EASE_IN}|none`);
  });

  test("reduced motion: the strip does not fade", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await pointAway(page);
    const property = (): Promise<string> =>
      subject.line.evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(await property()).toBe("none");
    await hoverBubble(subject);
    expect(await property()).toBe("none");
  });
});

/** Every drawn row's height, by its key. */
/**
 * Text rects of the row immediately before `subject`'s row that intersect `box`.
 */
async function previousRowTextHits(
  subject: Subject,
  box: Box,
): Promise<string[]> {
  return subject.group.evaluate((el, l) => {
    const row = el.closest("[data-row-key]");
    if (row === null) return [];
    const rows = Array.from(document.querySelectorAll("[data-row-key]"));
    const index = rows.indexOf(row);
    if (index <= 0) return [];
    const prev = rows[index - 1];
    const strips = Array.from(
      document.querySelectorAll('[data-testid="courier-bubble-line"]'),
    );
    const hits: string[] = [];
    const walker = document.createTreeWalker(prev, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t !== null; t = walker.nextNode()) {
      if (
        (t.textContent ?? "").trim() === "" ||
        strips.some((strip) => strip.contains(t))
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of Array.from(range.getClientRects())) {
        if (
          r.width > 0 &&
          r.height > 0 &&
          r.right > l.left + 0.5 &&
          r.left < l.right - 0.5 &&
          r.bottom > l.top + 0.5 &&
          r.top < l.bottom - 0.5
        ) {
          hits.push((t.textContent ?? "").trim().slice(0, 30));
        }
      }
    }
    return hits;
  }, box);
}

/**
 * Sets the pane width live until `subject` takes the requested placement, or
 * throws if none in `[minWidth, maxWidth]` produces it.
 */
async function setPaneWidthForPlacement(
  subject: Subject,
  placement: "beside" | "fold" | "edge",
  startWidth: number,
  endWidth: number,
): Promise<number> {
  const step = startWidth >= endWidth ? -2 : 2;
  const width = await subject.group.evaluate(
    async (group, args) => {
      const pane = group.closest<HTMLElement>('[data-testid="chat-tile"]');
      if (pane === null) throw new Error("no pane");
      const findLine = (): HTMLElement | null =>
        group.querySelector<HTMLElement>('[data-testid="courier-bubble-line"]');
      const frames = (): Promise<void> =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        });
      for (
        let w = args.startWidth;
        args.step < 0 ? w >= args.endWidth : w <= args.endWidth;
        w += args.step
      ) {
        pane.style.width = `${String(w)}px`;
        await frames();
        if (findLine()?.getAttribute("data-placement") === args.placement) {
          return w;
        }
      }
      throw new Error(`never reached placement ${args.placement}`);
    },
    { placement, startWidth, endWidth, step },
  );
  await nextFrames(page(subject), 6);
  return width;
}

test.describe("capsule placement, overlap and selection, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  for (const width of [720, 420, 340] as const) {
    test(`at ${String(width)}px pane width with React, every form's box matches its rule, stays in the column and clear of the minimap, and moves no row`, async ({
      page,
    }) => {
      await openSide(page, `&react=1&width=${String(width)}`);
      for (const target of [
        { text: "Cap bot:", own: false },
        { text: "Cap own:", own: true },
        { text: BOT_ONE.text, own: false },
        { text: OWN_ONE.text, own: true },
      ]) {
        const subject = await subjectOf(page, target.text);
        await pointAway(page);
        const scrollerBox = await boxOf(page.locator(SCROLLER));
        const bubbleBox = await boxOf(subject.bubble);
        const visibleTop = Math.max(bubbleBox.top, scrollerBox.top);
        const visibleBottom = Math.min(bubbleBox.bottom, scrollerBox.bottom);
        const localY = Math.round(
          (visibleTop + visibleBottom) / 2 - bubbleBox.top,
        );
        const layoutBefore = await layoutOf(page);

        await subject.bubble.hover({ position: { x: 30, y: localY } });
        await expectActionsShown(subject.actions);
        await nextFrames(page, 4);
        const reading = await readStrip(subject);
        const expectedPlacement = await subject.group.evaluate((group, own) => {
          const line = group.querySelector<HTMLElement>(
            '[data-testid="courier-bubble-line"]',
          );
          const bubble =
            group.querySelector<HTMLElement>("[data-courier-bubble]") ??
            group.querySelector<HTMLElement>(':scope > [tabindex="-1"]');
          if (line === null || bubble === null)
            throw new Error("missing geometry");
          const column = bubble.offsetParent;
          if (!(column instanceof HTMLElement))
            throw new Error("missing column");
          const b = bubble.getBoundingClientRect();
          const c = column.getBoundingClientRect();
          const room = (own ? b.left - c.left : c.right - b.right) + 0.5;
          const buttons = line.querySelectorAll("button").length;
          const rowHeight =
            group
              .closest<HTMLElement>("[data-row-key]")
              ?.getBoundingClientRect().height ?? 0;
          if (room >= 16 + 28 * buttons) return "beside";
          if (room >= 100 && rowHeight + 0.5 >= 64) return "fold";
          return "edge";
        }, target.own);
        expect(reading.placement).toBe(expectedPlacement);
        const fillsView =
          reading.bubble.top - GAP_PX - CAPSULE_ROW_HEIGHT_PX <
            reading.scroller.top &&
          reading.bubble.bottom + GAP_PX + CAPSULE_ROW_HEIGHT_PX >
            reading.scroller.bottom;
        if (!fillsView) {
          expectClearOfContent(reading);
        }
        await expectInsideColumnAndClearOfMinimap(page, reading);
        if (reading.placement === "beside") {
          expectBeside(reading, target.own);
          expect(await previousRowTextHits(subject, reading.line)).toEqual([]);
        } else if (reading.placement === "fold") {
          expectFold(reading, target.own);
          expect(await previousRowTextHits(subject, reading.line)).toEqual([]);
        } else {
          expect(reading.placement).toBe("edge");
          expect(reading.line.bottom - reading.bubble.bottom).toBeCloseTo(8, 0);
          expect(reading.line.bottom - reading.line.top).toBeCloseTo(20, 0);
          if (target.own) {
            expect(reading.bubble.right - reading.line.right).toBeCloseTo(
              20,
              0,
            );
          } else {
            expect(reading.line.left - reading.bubble.left).toBeCloseTo(20, 0);
          }
          const buttons = subject.line.getByRole("button");
          await expect(buttons.first()).toHaveAttribute(
            "data-size",
            "icon-2xs",
          );
          await expect(
            subject.line.locator("[data-courier-action-divider]"),
          ).toHaveCount(1);
        }
        expect(await layoutOf(page)).toEqual(layoutBefore);

        await pointAway(page);
        await expectHidden(subject.actions);
        expect(await layoutOf(page)).toEqual(layoutBefore);
      }
    });
  }

  test("placement follows measured room and row height, and first hover and hide preserve scroll geometry", async ({
    page,
  }) => {
    await openSide(page, "&react=1&width=720");
    await pointAway(page);
    const firstPaint = await layoutOf(page);
    const subject = await subjectOf(page, "Cap own:");
    expect(await layoutOf(page)).toEqual(firstPaint);
    const expected = await subject.group.evaluate((group) => {
      const line = group.querySelector<HTMLElement>(
        '[data-testid="courier-bubble-line"]',
      );
      const bubble =
        group.querySelector<HTMLElement>("[data-courier-bubble]") ??
        group.querySelector<HTMLElement>(':scope > [tabindex="-1"]');
      if (line === null || bubble === null) throw new Error("missing geometry");
      const column = bubble.offsetParent;
      if (!(column instanceof HTMLElement)) throw new Error("missing column");
      const b = bubble.getBoundingClientRect();
      const c = column.getBoundingClientRect();
      const room = b.left - c.left;
      const rowHeight =
        group.closest<HTMLElement>("[data-row-key]")?.getBoundingClientRect()
          .height ?? 0;
      const buttons = line.querySelectorAll("button").length;
      const rowWidth = 16 + buttons * 28;
      const foldFits = room + 0.5 >= 100 && rowHeight + 0.5 >= 64;
      let placement: "beside" | "fold" | "edge" = "edge";
      if (foldFits) placement = "fold";
      if (room + 0.5 >= rowWidth) placement = "beside";
      return {
        placement,
        scrollTop:
          document.querySelector('[data-testid="chat-messages-scroll"]')
            ?.scrollTop ?? -1,
        scrollHeight:
          document.querySelector('[data-testid="chat-messages-scroll"]')
            ?.scrollHeight ?? -1,
      };
    });
    expect(expected.scrollTop).toBe(firstPaint.scrollTop);
    expect(expected.scrollHeight).toBe(firstPaint.scrollHeight);
    await hoverBubble(subject);
    expect((await readStrip(subject)).placement).toBe(expected.placement);
    await pointAway(page);
    await expectHidden(subject.actions);
    const after = await layoutOf(page);
    expect(after).toEqual(firstPaint);
  });

  test("Reply keeps focus when a bot message is appended and the list finishes reordering", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&width=720`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const subject = await subjectOf(page, "All green.");
    await focusByKey(subject);
    const reply = subject.line.getByRole("button", { name: "Reply" });
    await expect(reply).toBeFocused();
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.appendBotMessage(),
    );
    await expect(page.getByText("Appended after focus.")).toBeVisible();
    await page.waitForFunction(
      () =>
        new Promise<boolean>((resolve) => {
          const rows = document.querySelector(
            '[data-testid="chat-messages-scroll"]',
          );
          if (rows === null) {
            resolve(false);
            return;
          }
          let timer = 0;
          const observer = new MutationObserver(() => {
            window.clearTimeout(timer);
            timer = window.setTimeout(() => {
              observer.disconnect();
              resolve(true);
            }, 550);
          });
          observer.observe(rows, {
            childList: true,
            subtree: true,
            attributes: true,
          });
          timer = window.setTimeout(() => {
            observer.disconnect();
            resolve(true);
          }, 550);
        }),
    );
    await expect(reply).toBeFocused();
  });

  test("a reaction chip under a message stays in its row as the capsule shows and hides", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&width=720&react=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const subject = await subjectOf(page, "The export now includes reports");
    const reaction = page.getByTestId("courier-person-reaction");
    await expect(reaction).toHaveAccessibleName(
      "You reacted with thumbs up. Remove",
    );
    const before = await layoutOf(page);
    await hoverBubble(subject);
    expect(await layoutOf(page)).toEqual(before);
    await pointAway(page);
    await expectHidden(subject.actions);
    expect(await layoutOf(page)).toEqual(before);
  });

  for (const form of ["beside", "fold"] as const) {
    test(`selection crossing into the previous message reaches both messages in ${form} form`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("courier-bubble-line-room")}?scene=capsule&width=720`,
      );
      await page.waitForFunction(
        () => window.__courierBubbleLineRoom?.ready === true,
      );
      const current = await subjectOf(page, "The export now includes reports");
      if (form === "fold")
        await setPaneWidthForPlacement(current, "fold", 420, 320);
      const previousGroup = groupOf(page, "I traced the missing rows");
      const previousBubble = previousGroup
        .locator("[data-courier-bubble]")
        .first();
      await previousBubble.scrollIntoViewIfNeeded();
      await current.bubble.scrollIntoViewIfNeeded();
      await nextFrames(page, 8);
      await hoverBubble(current);
      expect((await readStrip(current)).placement).toBe(form);
      const pointInText = async (
        bubble: Locator,
      ): Promise<{ x: number; y: number }> =>
        bubble.evaluate((element) => {
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
          );
          for (
            let node = walker.nextNode();
            node !== null;
            node = walker.nextNode()
          ) {
            if (!(node.textContent ?? "").trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const rect = range.getClientRects().item(0);
            if (rect !== null && rect.width > 0 && rect.height > 0) {
              return { x: rect.left + 4, y: rect.top + rect.height / 2 };
            }
          }
          throw new Error("message has no text rect");
        });
      const from = await pointInText(current.bubble);
      const to = await pointInText(previousBubble);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 16 });
      await page.mouse.up();
      const endpoints = await page.evaluate(() => {
        const selection = window.getSelection();
        const groupFor = (node: Node | null): string =>
          node?.parentElement?.closest(".group\\/courier-bubble")
            ?.textContent ?? "";
        return [
          groupFor(selection?.anchorNode ?? null),
          groupFor(selection?.focusNode ?? null),
        ];
      });
      expect(endpoints[0]).toContain("The export now includes");
      expect(endpoints[1]).toContain("I traced the missing rows");
    });
  }

  test("fold form fits between wide and split panes: 92x64 centred beside the bubble, clear of own and previous row text, and Reply shows its label", async ({
    page,
  }) => {
    await openSide(page, "&react=1&width=420");
    for (const target of [
      { text: "Wide:", own: false },
      { text: "Cap own:", own: true },
    ]) {
      const subject = await subjectOf(page, target.text);
      await setPaneWidthForPlacement(subject, "fold", 420, 320);
      await pointAway(page);
      const rowsBefore = await rowBoxes(page);

      await hoverBubble(subject);
      const reading = await readStrip(subject);
      expectFold(reading, target.own);
      expectClearOfContent(reading);
      await expectInsideColumnAndClearOfMinimap(page, reading);
      expect(await previousRowTextHits(subject, reading.line)).toEqual([]);
      await expect(
        subject.line.getByRole("button", { name: "Reply" }),
      ).toContainText("Reply");
      expect(await rowBoxes(page)).toEqual(rowsBefore);

      await pointAway(page);
      await expectHidden(subject.actions);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
    }
  });

  for (const form of ["beside", "fold"] as const) {
    test(`text selection from each of the bubble's four corners selects text in the ${form} form with the capsule shown`, async ({
      page,
    }) => {
      await openSide(page, "&react=1&width=720");
      const subject = await subjectOf(page, "Wide:");
      if (form === "fold") {
        await setPaneWidthForPlacement(subject, "fold", 420, 320);
      }

      await subject.bubble.scrollIntoViewIfNeeded();
      await nextFrames(page, 6);
      await hoverBubble(subject);
      expect((await readStrip(subject)).placement).toBe(form);

      const box = await boxOf(subject.bubble);
      const inset = 14;
      const centreX = (box.left + box.right) / 2;
      const centreY = (box.top + box.bottom) / 2;
      const corners = [
        { name: "top-left", x: box.left + inset, y: box.top + inset },
        { name: "top-right", x: box.right - inset, y: box.top + inset },
        { name: "bottom-left", x: box.left + inset, y: box.bottom - inset },
        { name: "bottom-right", x: box.right - inset, y: box.bottom - inset },
      ] as const;

      for (const corner of corners) {
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
        await page.mouse.move(corner.x, corner.y);
        await expectActionsShown(subject.actions);
        await page.mouse.down();
        await page.mouse.move(centreX, centreY, { steps: 8 });
        await page.mouse.up();

        const selected = await page.evaluate(
          () => window.getSelection()?.toString().trim() ?? "",
        );
        expect(selected.length, `${form} ${corner.name}`).toBeGreaterThan(0);
      }
    });
  }
});

test.describe("group chat, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  /** The shown strip is inside the pane and over no control. */
  async function expectStripSafe(subject: Subject): Promise<void> {
    const pane = await boxOf(page(subject).locator(PANE));
    const line = await boxOf(subject.line);
    expect(line.left).toBeGreaterThanOrEqual(pane.left - 0.5);
    expect(line.right).toBeLessThanOrEqual(pane.right + 0.5);
    expect(line.top).toBeGreaterThanOrEqual(pane.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(pane.bottom + 0.5);
    const scroller = await boxOf(page(subject).locator(SCROLLER));
    expect(line.top).toBeGreaterThanOrEqual(scroller.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(scroller.bottom + 0.5);
    for (const control of [HEADER_CONTROL, COMPOSER]) {
      const box = await boxOf(page(subject).locator(control));
      const apart =
        line.right <= box.left ||
        line.left >= box.right ||
        line.bottom <= box.top ||
        line.top >= box.bottom;
      expect(apart).toBe(true);
    }
    // Each button is what a click at its centre reaches.
    const buttons = subject.line.getByRole("button");
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(NAMES.length);
    for (let i = 0; i < count; i += 1) {
      expect(
        await buttons.nth(i).evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(
              (r.left + r.right) / 2,
              (r.top + r.bottom) / 2,
            ),
          );
        }),
      ).toBe(true);
    }
  }

  test("a bot's bubble beside its mascot, after the last message above the message box: the strip stays in the pane over no control", async ({
    page,
  }) => {
    await openSide(page, "&group=1");
    const subject = await subjectOf(page, "Reply to teammate:");
    await page
      .locator(SCROLLER)
      .evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await nextFrames(page, 10);
    await expect(
      page.locator('[data-testid^="bot-mascot-"]').last(),
    ).toBeVisible();
    await hoverBubble(subject);
    await expectStripSafe(subject);
    expect((await readStrip(subject)).placement).toBe("beside");
  });

  test("the first message under the header: the strip stays in the pane over no control", async ({
    page,
  }) => {
    await openSide(page, "&group=1");
    const subject = await subjectOf(page, OWN_ONE.text);
    await page.locator(SCROLLER).evaluate((el) => el.scrollTo({ top: 0 }));
    await nextFrames(page, 10);
    await hoverBubble(subject);
    await expectStripSafe(subject);
    expect((await readStrip(subject)).placement).toBe("beside");
  });

  test("a bubble with a thread chip: the strip stays clear of the chip and the chip stays clickable", async ({
    page,
  }) => {
    await openSide(page, "&group=1");
    const subject = await subjectOf(page, "Threaded:");
    const chip = subject.group.locator(CHIP);
    await expect(chip).toBeVisible();
    await hoverBubble(subject);
    await expectStripSafe(subject);

    const line = await boxOf(subject.line);
    const box = await boxOf(chip);
    expect(
      line.right <= box.left ||
        line.left >= box.right ||
        line.bottom <= box.top ||
        line.top >= box.bottom,
    ).toBe(true);
    // A real click reaches the chip: the pointer moves onto it and stays on it.
    await page.evaluate(() => {
      window.__clickedActions = [];
      document.addEventListener(
        "click",
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          window.__clickedActions?.push(
            target?.closest('[data-testid="courier-thread-chip"]') === null
              ? "elsewhere"
              : "chip",
          );
        },
        true,
      );
    });
    await chip.click();
    expect(await page.evaluate(() => window.__clickedActions)).toEqual([
      "chip",
    ]);
  });
});

/** What a bubble's actions look like to the reader and the pointer. */
function hiddenNow(actions: Locator): Promise<string> {
  return actions.evaluate((el) => {
    const style = getComputedStyle(el);
    return `${style.opacity}|${style.pointerEvents}`;
  });
}

/**
 * The actions' final hidden state, read with no deadline of its own: these
 * tests run under reduced motion, where the fade is not a wait.
 */
async function expectHidden(actions: Locator): Promise<void> {
  await expect.poll(() => hiddenNow(actions)).toBe("0|none");
}

async function activeLabel(page: Page): Promise<string | null> {
  return page.evaluate(
    () => document.activeElement?.getAttribute("aria-label") ?? null,
  );
}

test.describe("message details opened with the mouse, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // The hidden state is read as it settles, not at a time after a fade starts.
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  const CASES: ReadonlyArray<{
    readonly name: string;
    readonly target: Bubble;
    readonly query: string;
    readonly placement: string;
  }> = [
    { name: "bot, beside", target: BOT_ONE, query: "", placement: "beside" },
    { name: "own, beside", target: OWN_ONE, query: "", placement: "beside" },
    {
      name: "bot, edge",
      target: BOT_TWELVE,
      query: "&width=239",
      placement: "edge",
    },
    {
      name: "own, edge",
      target: OWN_TWELVE,
      query: "&width=239",
      placement: "edge",
    },
  ];

  for (const item of CASES) {
    test(`Escape after a click on Message details, the pointer away: ${item.name}, the card closes, the actions hide and the button is not focused`, async ({
      page,
    }) => {
      await openSide(page, item.query);
      const subject = await subjectOf(page, item.target.text);
      await hoverBubble(subject);
      expect((await readStrip(subject)).placement).toBe(item.placement);
      await subject.line
        .getByRole("button", { name: "Message details" })
        .click();
      await expect(page.getByTestId("courier-message-details")).toBeVisible();
      await pointAway(page);
      await nextFrames(page, 10);
      expect(await hiddenNow(subject.actions)).toBe("1|auto");

      await page.keyboard.press("Escape");
      await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
      await expectHidden(subject.actions);
      expect(await activeLabel(page)).not.toBe("Message details");
    });
  }

  test("Escape after a click on Message details, the pointer away: no Message details tooltip shows afterwards", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Message details" }).click();
    await expect(page.getByTestId("courier-message-details")).toBeVisible();
    await pointAway(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
    // Past the tooltip's open delay, and then some.
    await nextFrames(page, 80);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(
      page.getByText("Message details", { exact: true }).filter({
        visible: true,
      }),
    ).toHaveCount(0);
    expect(await hiddenNow(subject.actions)).toBe("0|none");
    expect(await activeLabel(page)).not.toBe("Message details");
  });

  test("Details opened with the mouse and closed by a click on the message box: Shift+Tab back to Details shows the strip and the button's ring", async ({
    page,
  }) => {
    await openSide(page, "&group=1");
    const subject = await subjectOf(page, "Reply to teammate:");
    await page
      .locator(SCROLLER)
      .evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await nextFrames(page, 10);
    await hoverBubble(subject);
    await subject.line.getByRole("button", { name: "Message details" }).click();
    await expect(page.getByTestId("courier-message-details")).toBeVisible();
    await page.locator(COMPOSER).click();
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
    await pointAway(page);
    await expectHidden(subject.actions);

    const details = subject.line.getByRole("button", {
      name: "Message details",
    });
    let reached = false;
    for (let press = 0; press < 12 && !reached; press += 1) {
      await page.keyboard.press("Shift+Tab");
      reached = await details.evaluate((el) => el === document.activeElement);
    }
    expect(reached).toBe(true);
    await expectActionsShown(subject.actions);
    expect(await hiddenNow(subject.actions)).toBe("1|auto");
    expect(await details.evaluate((el) => el.matches(":focus-visible"))).toBe(
      true,
    );
    // The ring is drawn: a focused button with no ring is the bug.
    expect(
      await details.evaluate((el) => getComputedStyle(el).boxShadow),
    ).not.toBe("none");
  });

  test("opened and closed with the keyboard, focus is on Message details and the actions stay shown", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await focusByKey(subject);
    await tabUntilFocused(page, "Message details");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("courier-message-details")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
    await nextFrames(page, 20);
    expect(await activeLabel(page)).toBe("Message details");
    expect(await hiddenNow(subject.actions)).toBe("1|auto");
  });
});

test.describe("the hover area, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // The hidden state is read as it settles, not at a time after a fade starts.
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("the empty space beside a short bot bubble and outside the reading column shows its actions", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await pointAway(page);
    const pane = await boxOf(page.locator(PANE));
    const row = await boxOf(subject.group);
    const bubble = await boxOf(subject.bubble);
    const x = row.right - 20;
    const outside = pane.right - 12;
    const y = (bubble.top + bubble.bottom) / 2;
    // Both points are well past the bubble and the strip beside it; the second
    // is outside the centred reading column near the pane's right edge.
    expect(x).toBeGreaterThan(bubble.right + 200);
    expect(outside).toBeGreaterThan(row.right + 40);

    await page.mouse.move(x, y);
    await expect.poll(() => hiddenNow(subject.actions)).toBe("1|auto");

    await page.mouse.move(outside, y);
    await expect.poll(() => hiddenNow(subject.actions)).toBe("1|auto");

    await pointAway(page);
    await expectHidden(subject.actions);
  });

  test("pointing at the thread chip shows its bubble's actions, while focusing the chip by a key hides them", async ({
    page,
  }) => {
    await openSide(page, "&group=1");
    const subject = await subjectOf(page, "Threaded:");
    const chip = subject.group.locator(CHIP);
    await expect(chip).toBeVisible();
    await pointAway(page);

    await chip.hover();
    await expect.poll(() => hiddenNow(subject.actions)).toBe("1|auto");

    await pointAway(page);
    await subject.bubble.focus();
    await tabUntilFocused(page, "Reply");
    await expectActionsShown(subject.actions);
    let onChip = false;
    for (let press = 0; press < 8 && !onChip; press += 1) {
      await page.keyboard.press("Tab");
      onChip = await page.evaluate(
        (selector) =>
          (document.activeElement?.closest(selector) ?? null) !== null,
        CHIP,
      );
    }
    expect(onChip).toBe(true);
    await expectHidden(subject.actions);
  });

  test("the pointer crosses from the bubble over the 8px gap onto the strip with the actions shown at every step, and the strip's button clicks", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await hoverBubble(subject);
    const bubble = await boxOf(subject.bubble);
    const reply = subject.line.getByRole("button", { name: "Reply" });
    const target = await boxOf(reply);
    const y = (bubble.top + bubble.bottom) / 2;
    const from = bubble.right - 6;
    const to = (target.left + target.right) / 2;
    expect(to).toBeGreaterThan(bubble.right + GAP_PX);
    for (let x = from; x <= to; x += 2) {
      await page.mouse.move(x, y);
      await nextFrames(page, 2);
      expect(await hiddenNow(subject.actions)).toBe("1|auto");
    }
    await page.mouse.move(to, y);
    await page.mouse.down();
    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      )
      .toContain("Bot one: done.");
  });

  interface RowHoverReading {
    readonly shown: readonly string[];
    readonly rowAtY: string | null;
  }

  /**
   * The `data-row-key` of every strip currently shown by computed style, and
   * of the row whose virtual-list box contains `y`.
   */
  function readRowHover(page: Page, y: number): Promise<RowHoverReading> {
    return page.evaluate(
      ({ lineSelector, targetY }) => {
        const shown: string[] = [];
        for (const line of document.querySelectorAll(lineSelector)) {
          const style = getComputedStyle(line);
          if (style.opacity !== "1" || style.pointerEvents !== "auto") continue;
          shown.push(
            line.closest("[data-row-key]")?.getAttribute("data-row-key") ??
              "unknown",
          );
        }
        let rowAtY: string | null = null;
        for (const row of document.querySelectorAll("[data-row-key]")) {
          const box = row.parentElement?.getBoundingClientRect();
          if (box !== undefined && box.top <= targetY && targetY < box.bottom) {
            rowAtY = row.getAttribute("data-row-key");
            break;
          }
        }
        return { shown, rowAtY };
      },
      { lineSelector: LINE, targetY: y },
    );
  }

  /** Sweeps the mouse down the empty side outside the column from `first` to `second`. */
  async function sweepOutsideColumn(
    page: Page,
    first: Subject,
    second: Subject,
  ): Promise<void> {
    const scroller = await boxOf(page.locator(SCROLLER));
    const firstGroup = await boxOf(first.group);
    const secondGroup = await boxOf(second.group);
    const firstBubble = await boxOf(first.bubble);
    const secondBubble = await boxOf(second.bubble);
    const x = scroller.right - 12;
    expect(x).toBeGreaterThan(
      Math.max(firstGroup.right, secondGroup.right) + 40,
    );
    const startY = Math.round((firstBubble.top + firstBubble.bottom) / 2);
    const endY = Math.round((secondBubble.top + secondBubble.bottom) / 2);
    const startRow = (await readRowHover(page, startY)).rowAtY;
    const endRow = (await readRowHover(page, endY)).rowAtY;
    expect(startRow).toBeTruthy();
    expect(endRow).toBeTruthy();
    expect(startRow).not.toBe(endRow);

    await page.mouse.move(x, startY);
    await expect
      .poll(() => readRowHover(page, startY))
      .toEqual({
        shown: [startRow],
        rowAtY: startRow,
      });

    for (let y = startY; y <= endY; y += 4) {
      await page.mouse.move(x, y);
      const reading = await readRowHover(page, y);
      expect(reading.rowAtY, `at y=${String(y)}`).not.toBeNull();
      expect(reading.shown, `at y=${String(y)}`).toEqual([reading.rowAtY]);
    }
  }

  test("the empty space left of a person's bubble and at the pane's far left shows its actions", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, OWN_ONE.text);
    await pointAway(page);
    await expectHidden(subject.actions);

    const pane = await boxOf(page.locator(PANE));
    const group = await boxOf(subject.group);
    const bubble = await boxOf(subject.bubble);
    const y = (bubble.top + bubble.bottom) / 2;
    const inColumn = group.left + 20;
    const farLeft = pane.left + 12;
    expect(inColumn).toBeLessThan(bubble.left - 200);
    expect(farLeft).toBeLessThan(group.left - 40);

    await page.mouse.move(inColumn, y);
    await expect.poll(() => hiddenNow(subject.actions)).toBe("1|auto");

    await page.mouse.move(farLeft, y);
    await expect.poll(() => hiddenNow(subject.actions)).toBe("1|auto");

    await pointAway(page);
    await expectHidden(subject.actions);
  });

  test("moving down the empty side outside the column hands over between adjacent messages with no gap or overlap", async ({
    page,
  }) => {
    await openSide(page, "");
    const first = await subjectOf(page, OWN_ONE.text);
    const second = await subjectOf(page, BOT_ONE.text);
    await pointAway(page);

    await sweepOutsideColumn(page, first, second);
  });

  test("moving down the empty side across a two-bubble bot turn hands over from Yes to Hi with no gap or overlap", async ({
    page,
  }) => {
    await page.goto(fixture("courier-bubble-line-room"));
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
    await nextFrames(page, 10);

    const yes = await subjectOf(page, "block:running-two");
    const hi = await subjectOf(page, "block:running-three");
    await pointAway(page);

    const [yesMessageId, hiMessageId] = await Promise.all([
      yes.group.evaluate((el) =>
        el.closest("[data-message-id]")?.getAttribute("data-message-id"),
      ),
      hi.group.evaluate((el) =>
        el.closest("[data-message-id]")?.getAttribute("data-message-id"),
      ),
    ]);
    expect(yesMessageId).toBeTruthy();
    expect(yesMessageId).toBe(hiMessageId);

    await sweepOutsideColumn(page, yes, hi);
  });

  test("dragging from the empty space beside a bubble across the next message's text selects that text", async ({
    page,
  }) => {
    await openSide(page, "");
    const first = await subjectOf(page, OWN_ONE.text);
    const second = await subjectOf(page, BOT_ONE.text);
    await pointAway(page);

    const firstGroup = await boxOf(first.group);
    const firstBubble = await boxOf(first.bubble);
    const secondBubble = await boxOf(second.bubble);
    const startX = firstGroup.left + 20;
    const startY = (firstBubble.top + firstBubble.bottom) / 2;
    expect(startX).toBeLessThan(firstBubble.left - 200);

    const endX = secondBubble.right - 4;
    const endY = (secondBubble.top + secondBubble.bottom) / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 12 });
    await page.mouse.up();

    const selected = await page.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(selected).toContain("Bot one: done.");
  });

  test("clicking the empty side does not hit the actions strip or set a reply", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await pointAway(page);

    const group = await boxOf(subject.group);
    const bubble = await boxOf(subject.bubble);
    const x = group.right - 20;
    const y = (bubble.top + bubble.bottom) / 2;
    expect(x).toBeGreaterThan(bubble.right + 200);

    await page.mouse.move(x, y);
    const hitInLine = await page.evaluate(
      ({ px, py, lineSelector }) =>
        (document.elementFromPoint(px, py)?.closest(lineSelector) ?? null) !==
        null,
      { px: x, py: y, lineSelector: LINE },
    );
    expect(hitInLine).toBe(false);

    expect(
      await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
    ).toBeNull();
    await page.mouse.click(x, y);
    expect(
      await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
    ).toBeNull();
  });

  test("an open message details card keeps only its strip shown when the pointer moves to another row's empty side, and hands over on Escape", async ({
    page,
  }) => {
    await openSide(page, "");
    const first = await subjectOf(page, BOT_ONE.text);
    const other = await subjectOf(page, OWN_ONE.text);
    await pointAway(page);

    const pane = await boxOf(page.locator(PANE));
    const firstGroup = await boxOf(first.group);
    const firstBubble = await boxOf(first.bubble);
    const otherGroup = await boxOf(other.group);
    const otherBubble = await boxOf(other.bubble);
    const firstY = Math.round((firstBubble.top + firstBubble.bottom) / 2);
    const otherY = Math.round((otherBubble.top + otherBubble.bottom) / 2);
    const firstRow = (await readRowHover(page, firstY)).rowAtY;
    const otherRow = (await readRowHover(page, otherY)).rowAtY;
    expect(firstRow).toBeTruthy();
    expect(otherRow).toBeTruthy();
    expect(firstRow).not.toBe(otherRow);

    await page.mouse.move(firstGroup.right - 20, firstY);
    await expect.poll(() => hiddenNow(first.actions)).toBe("1|auto");
    await first.line.getByRole("button", { name: "Message details" }).click();
    await expect(page.getByTestId("courier-message-details")).toBeVisible();

    await page.mouse.move(otherGroup.left + 20, otherY);
    await expect(page.getByTestId("courier-message-details")).toBeVisible();
    await expect
      .poll(async () => (await readRowHover(page, otherY)).shown)
      .toEqual([firstRow]);

    await page.mouse.move(pane.left + 12, otherY);
    await expect
      .poll(async () => (await readRowHover(page, otherY)).shown)
      .toEqual([firstRow]);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
    await expect
      .poll(async () => (await readRowHover(page, otherY)).shown)
      .toEqual([otherRow]);
  });

  test("keyboard-opened message details hides other rows' pointer actions until Escape, when both the focused and pointed strips show", async ({
    page,
  }) => {
    await openSide(page, "");
    const first = await subjectOf(page, BOT_ONE.text);
    const other = await subjectOf(page, OWN_ONE.text);
    await pointAway(page);

    const firstBubble = await boxOf(first.bubble);
    const otherGroup = await boxOf(other.group);
    const otherBubble = await boxOf(other.bubble);
    const firstY = Math.round((firstBubble.top + firstBubble.bottom) / 2);
    const otherY = Math.round((otherBubble.top + otherBubble.bottom) / 2);
    const firstRow = (await readRowHover(page, firstY)).rowAtY;
    const otherRow = (await readRowHover(page, otherY)).rowAtY;
    expect(firstRow).toBeTruthy();
    expect(otherRow).toBeTruthy();
    expect(firstRow).not.toBe(otherRow);

    await focusByKey(first);
    await tabUntilFocused(page, "Message details");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("courier-message-details")).toBeVisible();

    await page.mouse.move(otherGroup.left + 20, otherY);
    await expect
      .poll(async () => (await readRowHover(page, otherY)).shown)
      .toEqual([firstRow]);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("courier-message-details")).toHaveCount(0);
    await expect
      .poll(async () => [...(await readRowHover(page, otherY)).shown].sort())
      .toEqual([firstRow, otherRow].sort());
  });

  test("a sandbox tools update above a message leaves the message's empty side active and shows no strip beside the update", async ({
    page,
  }) => {
    await openSide(page, "&toolswitch=1");
    const subject = await subjectOf(page, OWN_ONE.text);
    await page.locator(SCROLLER).evaluate((el) => el.scrollTo({ top: 0 }));
    await nextFrames(page, 6);

    const update = page.getByText("Tools updated", { exact: true });
    await expect(update).toBeVisible();
    const sameListItem = await subject.group.evaluate((group) => {
      const updateEl = Array.from(document.querySelectorAll("span")).find(
        (el) => el.textContent === "Tools updated",
      );
      const updateItem = updateEl?.closest('[style*="absolute"]') ?? null;
      const rowItem = group.closest('[style*="absolute"]') ?? null;
      return updateItem !== null && updateItem === rowItem;
    });
    expect(sameListItem).toBe(true);

    await pointAway(page);
    const pane = await boxOf(page.locator(PANE));
    const group = await boxOf(subject.group);
    const bubble = await boxOf(subject.bubble);
    const updateBox = await boxOf(update);
    const ownY = Math.round((bubble.top + bubble.bottom) / 2);
    const updateY = Math.round((updateBox.top + updateBox.bottom) / 2);
    const inColumn = group.left + 20;
    const farLeft = pane.left + 12;
    expect(inColumn).toBeLessThan(bubble.left - 200);
    expect(farLeft).toBeLessThan(group.left - 40);

    const ownRow = (await readRowHover(page, ownY)).rowAtY;
    expect(ownRow).toBeTruthy();

    await page.mouse.move(inColumn, ownY);
    await expect
      .poll(async () => (await readRowHover(page, ownY)).shown)
      .toEqual([ownRow]);

    await page.mouse.move(farLeft, ownY);
    await expect
      .poll(async () => (await readRowHover(page, ownY)).shown)
      .toEqual([ownRow]);

    await page.mouse.move(farLeft, updateY);
    await expect
      .poll(async () => (await readRowHover(page, updateY)).shown)
      .toEqual([]);
  });

  test("scrolling under a still pointer on the empty side hands over to the message now under the pointer", async ({
    page,
  }) => {
    await openSide(page, "");
    const initial = await subjectOf(page, BOT_ONE.text);
    await pointAway(page);

    const scroller = await boxOf(page.locator(SCROLLER));
    const initialGroup = await boxOf(initial.group);
    const initialBubble = await boxOf(initial.bubble);
    const x = scroller.right - 12;
    const y = Math.round((initialBubble.top + initialBubble.bottom) / 2);
    expect(x).toBeGreaterThan(initialGroup.right + 40);

    const initialRow = (await readRowHover(page, y)).rowAtY;
    expect(initialRow).toBeTruthy();
    await page.mouse.move(x, y);
    await expect
      .poll(() => readRowHover(page, y))
      .toEqual({
        shown: [initialRow],
        rowAtY: initialRow,
      });

    const scrollBefore = await page
      .locator(SCROLLER)
      .evaluate((el) => el.scrollTop);
    await page.mouse.wheel(0, 260);
    await expect
      .poll(() => page.locator(SCROLLER).evaluate((el) => el.scrollTop))
      .toBeGreaterThan(scrollBefore + 50);

    await expect
      .poll(async () => {
        const { shown, rowAtY } = await readRowHover(page, y);
        return (
          rowAtY !== null &&
          rowAtY !== initialRow &&
          shown.length === 1 &&
          shown[0] === rowAtY
        );
      })
      .toBe(true);
  });
});

interface Frame {
  readonly width: number;
  readonly placement: string | null;
  readonly line: Box;
  readonly bubble: Box;
  readonly button: number;
}

/**
 * Sets the pane's width to each of `widths` in turn, one per frame, and reads
 * the bubble's line as it is drawn: in a size observer of the pane, which runs
 * after the line's own and before the frame is painted, and in the next
 * animation frame.
 */
function paintedFrames(
  group: Locator,
  widths: ReadonlyArray<number>,
): Promise<Frame[]> {
  return group.evaluate(
    (element, sequence) =>
      new Promise<Frame[]>((resolve, reject) => {
        const pane = element.closest<HTMLElement>('[data-testid="chat-tile"]');
        if (pane === null) {
          reject(new Error("no pane"));
          return;
        }
        const frames: Frame[] = [];
        let current = pane.getBoundingClientRect().width;
        const observer = new ResizeObserver(() => read());
        observer.observe(pane);
        const box = (r: DOMRect): Box => ({
          top: r.top,
          bottom: r.bottom,
          left: r.left,
          right: r.right,
        });
        const read = (): void => {
          try {
            const findLine = (): HTMLElement | null =>
              element.querySelector<HTMLElement>(
                '[data-testid="courier-bubble-line"]',
              );
            const line = findLine();
            const bubble =
              element.querySelector("[data-courier-bubble]") ??
              element.querySelector(':scope > [tabindex="-1"]');
            const button = line?.querySelector("button");
            if (line === null || bubble === null || !button) {
              throw new Error("no line, bubble or button");
            }
            frames.push({
              width: current,
              placement: line.getAttribute("data-placement"),
              line: box(line.getBoundingClientRect()),
              bubble: box(bubble.getBoundingClientRect()),
              button: button.getBoundingClientRect().height,
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        let next = 0;
        const frame = (): void => {
          read();
          if (next >= sequence.length) {
            observer.disconnect();
            resolve(frames);
            return;
          }
          current = sequence[next] ?? current;
          next += 1;
          pane.style.width = `${String(current)}px`;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    widths,
  );
}

/** The widths a pane takes: down, up, then back and forth across each step. */
function widthSequence(): number[] {
  const widths: number[] = [];
  for (let w = 520; w >= 260; w -= 1) widths.push(w);
  for (let w = 260; w <= 520; w += 1) widths.push(w);
  for (let base = 360; base >= 320; base -= 1) {
    for (let i = 0; i < 3; i += 1) widths.push(base, base - 3);
  }
  return widths;
}

test.describe("a pane resized across the room a capsule needs, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const text of ["Cap bot:", "Cap own:"]) {
    test(`${text} no frame draws a form's classes at another form's offsets`, async ({
      page,
    }) => {
      await openSide(page, "&react=1");
      const subject = await subjectOf(page, text);
      await hoverBubble(subject);

      const frames = await paintedFrames(subject.group, widthSequence());
      const seen = new Set(frames.map((frame) => frame.placement));
      // All three forms were drawn, so every crossing happened.
      expect(seen).toEqual(new Set(["beside", "fold", "edge"]));

      const own = text === "Cap own:";
      // Each sample is held to the place it says it is in.
      const wrong = frames.filter((frame) => {
        if (frame.placement !== "edge" && Math.abs(frame.button - 28) > 1)
          return true;
        const height = frame.line.bottom - frame.line.top;
        if (frame.placement === "edge") {
          return Math.abs(height - 20) > 1.5;
        }
        const gap = own
          ? frame.bubble.left - frame.line.right
          : frame.line.left - frame.bubble.right;
        if (frame.placement === "fold") {
          return (
            Math.abs(gap - GAP_PX) > 1.5 ||
            Math.abs(height - CAPSULE_FOLD_HEIGHT_PX) > 1.5
          );
        }
        return (
          Math.abs(gap - GAP_PX) > 1.5 ||
          Math.abs(height - CAPSULE_ROW_HEIGHT_PX) > 1.5
        );
      });
      expect(wrong).toEqual([]);
    });
  }
});

test.describe("a tall bubble's strip, desktop 1280x380", () => {
  test.use({ viewport: { width: 1280, height: 380 } });

  async function view(page: Page): Promise<Box> {
    return boxOf(page.locator(SCROLLER));
  }

  /** The capsule is inside the list, level with the bubble's top as far as the view allows. */
  async function expectStripOnVisiblePart(
    page: Page,
    subject: Subject,
  ): Promise<void> {
    const scroller = await view(page);
    const bubble = await boxOf(subject.bubble);
    const line = await boxOf(subject.line);
    expect(line.top).toBeGreaterThanOrEqual(scroller.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(scroller.bottom + 0.5);
    const height = line.bottom - line.top;
    const top = Math.max(bubble.top, scroller.top);
    const bottom = Math.min(bubble.bottom, scroller.bottom);
    const wantTop = Math.min(Math.max(bubble.top, top), bottom - height);
    expect(Math.abs(line.top - wantTop)).toBeLessThanOrEqual(2);
  }

  /** Scrolls so the bubble's top is `top` px under the list's top. */
  async function scrollBubbleTo(
    page: Page,
    subject: Subject,
    top: number,
  ): Promise<void> {
    const scroller = await view(page);
    const bubble = await boxOf(subject.bubble);
    await page
      .locator(SCROLLER)
      .evaluate(
        (el, by) => el.scrollBy({ top: by }),
        bubble.top - scroller.top - top,
      );
    await nextFrames(page, 10);
  }

  test("the message box over the list's foot grows with no scroll: the strip stays in the visible row", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    await scrollBubbleTo(page, subject, 60);
    const scroller = await view(page);
    const bubble = await boxOf(subject.bubble);
    // Taller than the list shows, so the strip's place is the view's.
    expect(bubble.bottom).toBeGreaterThan(scroller.bottom + 40);

    await page.mouse.move(bubble.left + 30, scroller.top + 80);
    await expectActionsShown(subject.actions);
    const settled = await boxOf(subject.line);
    expect(settled.bottom).toBeLessThanOrEqual(scroller.bottom + 0.5);

    await page.locator(SCROLLER).evaluate((el) => {
      el.style.setProperty("--transcript-end-inset", "120px");
    });
    await nextFrames(page, 10);
    const moved = await boxOf(subject.line);
    expect(moved.bottom).toBeLessThanOrEqual(scroller.bottom - 120 + 0.5);
    expect(moved.top).toBeGreaterThanOrEqual(scroller.top - 0.5);
  });

  test("guard: actions that mount under a resting pointer keep the strip on the visible part and follow a scroll", async ({
    page,
  }) => {
    await openSide(page, "&scope=late");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    // Half the bubble above the list's top, and the pointer inside the part in view.
    await scrollBubbleTo(page, subject, -150);
    const drawn = await boxOf(subject.bubble);
    expect(drawn.top).toBeLessThan(scroller.top);
    await page.mouse.move(drawn.left + 30, scroller.top + 40);
    await nextFrames(page, 6);
    // No actions yet: the bubble is drawn and hovered, and the pointer stays.
    await expect(subject.line).toHaveCount(0);

    await page.evaluate(() => window.__courierBubbleLineRoom?.bindScope());
    await expect(subject.line).toHaveCount(1);
    await expectActionsShown(subject.actions);
    await nextFrames(page, 6);
    await expectStripOnVisiblePart(page, subject);
    const before = await boxOf(subject.line);
    const beforeBubble = await boxOf(subject.bubble);

    // The wheel moves the list, not the pointer.
    await page.mouse.wheel(0, 120);
    await nextFrames(page, 20);
    await expectActionsShown(subject.actions);
    await expectStripOnVisiblePart(page, subject);
    const after = await boxOf(subject.line);
    const afterBubble = await boxOf(subject.bubble);
    // The capsule stays pinned at the list's visible top as the bubble scrolls under it.
    expect(
      Math.abs(after.top - afterBubble.top - (before.top - beforeBubble.top)),
    ).toBeGreaterThan(20);
  });

  test("only the last 32px of the bubble in view: the capsule stays inside the list", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 32 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);
    expect(Math.abs(bubble.bottom - scroller.top - 32)).toBeLessThanOrEqual(1);

    await page.mouse.move(bubble.left + 30, scroller.top + 16);
    await expectActionsShown(subject.actions);
    await nextFrames(page, 4);
    const line = await boxOf(subject.line);
    expect(line.top).toBeGreaterThanOrEqual(scroller.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(scroller.bottom + 0.5);
  });

  test("5px of the bubble in view: no strip is drawn, and none of it can be clicked outside the bubble's row", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 5 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);
    expect(Math.abs(bubble.bottom - scroller.top - 5)).toBeLessThanOrEqual(1);

    await page.mouse.move(bubble.left + 30, scroller.top + 2);
    await nextFrames(page, 6);

    expect(await unreachableButtons(subject)).toEqual([]);
    // 13px of row cannot hold a 28px strip.
    expect(
      await subject.line.evaluate((el) => getComputedStyle(el).visibility),
    ).toBe("hidden");
  });

  test("a strip hidden for a sliver is back in the key order once the pointer leaves and the bubble is in view", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 5 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);

    await page.mouse.move(bubble.left + 30, scroller.top + 2);
    await nextFrames(page, 6);
    expect(
      await subject.line.evaluate((el) => getComputedStyle(el).visibility),
    ).toBe("hidden");

    await pointAway(page);
    await expect
      .poll(() =>
        subject.actions.evaluate((el) => getComputedStyle(el).opacity),
      )
      .toBe("0");

    await scrollBubbleTo(page, subject, 40);
    await nextFrames(page, 4);

    // The next bubble's Reply is where Shift+Tab starts.
    const nextReply = groupOf(page, "Threaded:").getByRole("button", {
      name: "Reply",
    });
    await nextReply.focus();
    await expect(nextReply).toBeFocused();
    await page.keyboard.press("Shift+Tab");

    expect(
      await subject.line.evaluate((line) =>
        line.contains(document.activeElement),
      ),
    ).toBe(true);
    expect(
      await subject.line.evaluate((el) => getComputedStyle(el).visibility),
    ).not.toBe("hidden");
  });

  test("30px of the bubble in view: the strip is shown, inside the bubble's row and the list", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 30 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);
    expect(Math.abs(bubble.bottom - scroller.top - 30)).toBeLessThanOrEqual(1);

    await page.mouse.move(bubble.left + 30, scroller.top + 15);
    await expectActionsShown(subject.actions);
    await nextFrames(page, 4);
    expect(
      await subject.line.evaluate((el) => getComputedStyle(el).visibility),
    ).not.toBe("hidden");
    const line = await boxOf(subject.line);
    const row = await subject.bubble.evaluate((el) => {
      const box = el.closest("[data-row-key]")?.getBoundingClientRect();
      if (box === undefined) throw new Error("the bubble is in no row");
      return { top: box.top, bottom: box.bottom };
    });
    expect(line.top).toBeGreaterThanOrEqual(row.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(row.bottom + 0.5);
    expect(await unreachableButtons(subject)).toEqual([]);
    expect(line.top).toBeGreaterThanOrEqual(scroller.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(scroller.bottom + 0.5);
  });
});

/**
 * The labels of the strip's drawn buttons whose centre another element covers:
 * a button that is shown must be clickable where it is drawn.
 */
async function unreachableButtons(subject: Subject): Promise<string[]> {
  return subject.line.evaluate((line) => {
    const found: string[] = [];
    if (getComputedStyle(line).visibility === "hidden") return found;
    for (const button of line.querySelectorAll("button")) {
      const box = button.getBoundingClientRect();
      if (box.height <= 0) continue;
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      if (hit === null || !button.contains(hit)) {
        found.push(button.getAttribute("aria-label") ?? "a button");
      }
    }
    return found;
  });
}

/** The column a bubble's width is a share of, and the bubble's own width. */
async function capWidths(
  page: Page,
): Promise<{ bot: number; botColumn: number; own: number; ownColumn: number }> {
  const bot = await subjectOf(page, "Cap bot:");
  const own = await subjectOf(page, "Cap own:");
  const width = async (box: Locator): Promise<number> => {
    const found = await boxOf(box);
    return found.right - found.left;
  };
  return {
    bot: await width(bot.bubble),
    botColumn: await bot.bubble.evaluate(
      (el) =>
        (el instanceof HTMLElement
          ? el.offsetParent
          : null
        )?.getBoundingClientRect().width ?? Number.NaN,
    ),
    own: await width(own.bubble),
    ownColumn: await own.group.evaluate((group) => {
      const column = group.matches("[data-user-message-display]")
        ? group
        : group.querySelector("[data-user-message-display]");
      return column?.getBoundingClientRect().width ?? Number.NaN;
    }),
  };
}

test.describe("room kept beside bubbles, a 400px pane, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("with a bot's conversation scope the bubbles leave room for the actions", async ({
    page,
  }) => {
    await openSide(page, "&width=400");
    const w = await capWidths(page);
    expect(
      Math.abs(w.bot - Math.min(w.botColumn, Math.max(208, w.botColumn - 157))),
    ).toBeLessThanOrEqual(1);
    expect(w.bot).toBeLessThan(w.botColumn - 100);
    expect(
      Math.abs(
        w.own - Math.min(0.86 * w.ownColumn, Math.max(208, w.ownColumn - 157)),
      ),
    ).toBeLessThanOrEqual(1);
    expect(w.own).toBeLessThan(0.86 * w.ownColumn - 50);
  });

  test("the 430px wrap boundary keeps the historical bubble cap and line count", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&width=430`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const subject = await subjectOf(page, "I traced the missing rows");
    const reading = await subject.bubble.evaluate((bubble) => {
      const column = bubble instanceof HTMLElement ? bubble.offsetParent : null;
      if (!(column instanceof HTMLElement)) throw new Error("no bubble column");
      const box = bubble.getBoundingClientRect();
      const columnWidth = column.getBoundingClientRect().width;
      const range = document.createRange();
      range.selectNodeContents(bubble);
      const lineTops = new Set(
        Array.from(range.getClientRects())
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => Math.round(rect.top * 2) / 2),
      );
      return {
        width: box.width,
        height: box.height,
        columnWidth,
        lines: lineTops.size,
      };
    });
    const expectedWidth = Math.min(
      reading.columnWidth,
      Math.max(208, reading.columnWidth - 157),
    );
    expect(Math.abs(reading.width - expectedWidth)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reading.width - 211)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reading.height - 410)).toBeLessThanOrEqual(0.5);
    expect(reading.lines).toBe(17);
  });

  test("with no conversation scope a long bot message reaches the column's width and a long own message 86% of it", async ({
    page,
  }) => {
    await openSide(page, "&width=400&scope=none");
    const w = await capWidths(page);
    expect(Math.abs(w.bot - w.botColumn)).toBeLessThanOrEqual(1);
    expect(Math.abs(w.own - 0.86 * w.ownColumn)).toBeLessThanOrEqual(1);
  });
});

declare global {
  interface Window {
    __windowErrors?: string[];
  }
}

test.describe("Edit coming and going near the room the strip needs, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("no ResizeObserver loop is reported, and the strip changes place as Edit comes and goes", async ({
    page,
  }) => {
    const reported: string[] = [];
    page.on("pageerror", (error) => reported.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") reported.push(message.text());
    });
    await openSide(page, "");
    await page.evaluate(() => {
      window.__windowErrors = [];
      window.addEventListener("error", (event) => {
        window.__windowErrors?.push(event.message);
      });
    });
    const subject = await subjectOf(page, "Cap own:");
    await hoverBubble(subject);

    // The narrowest pane that still leaves room for four buttons, where one
    // more button (Edit) does not fit beside the bubble.
    const width = await subject.group.evaluate(async (group) => {
      const pane = group.closest<HTMLElement>('[data-testid="chat-tile"]');
      const line = group.querySelector('[data-testid="courier-bubble-line"]');
      if (pane === null || line === null) throw new Error("no pane or line");
      const frames = (): Promise<void> =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        });
      for (let w = 460; w >= 300; w -= 1) {
        pane.style.width = `${String(w)}px`;
        await frames();
        if (line.getAttribute("data-placement") !== "beside") return w + 1;
      }
      throw new Error("the capsule never left one row beside");
    });
    await subject.group.evaluate((group, w) => {
      const pane = group.closest<HTMLElement>('[data-testid="chat-tile"]');
      if (pane !== null) pane.style.width = `${String(w)}px`;
    }, width);
    await expect(subject.line).toHaveAttribute("data-placement", "beside");
    const edit = subject.line.getByRole("button", { name: "Edit" });
    await expect(edit).toHaveCount(0);

    for (let round = 0; round < 3; round += 1) {
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(true),
      );
      await expect(edit).toHaveCount(1);
      await expect(subject.line).toHaveAttribute("data-placement", "fold");
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(false),
      );
      await expect(edit).toHaveCount(0);
      await expect(subject.line).toHaveAttribute("data-placement", "beside");
    }
    await nextFrames(page, 10);

    const windowErrors = await page.evaluate(() => window.__windowErrors ?? []);
    expect(
      [...reported, ...windowErrors].filter((text) =>
        text.includes("ResizeObserver loop"),
      ),
    ).toEqual([]);
  });
});

test.describe("capped bot bubble with React, desktop 1440x900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const width of [1440, 1024]) {
    test(`at ${String(width)}px pane width, a capped bot bubble keeps its five-button strip with React beside it`, async ({
      page,
    }) => {
      await openSide(page, `&react=1&width=${String(width)}`);
      const subject = await subjectOf(page, "Cap bot:");
      await hoverBubble(subject);

      const reading = await readStrip(subject);
      expectBeside(reading, false);
      expectClearOfContent(reading);
      await expect(subject.line.getByRole("button")).toHaveCount(5);
      await expect(
        subject.line.getByRole("button", { name: "React" }),
      ).toHaveCount(1);

      const columnRight = await subject.line.evaluate((el) => {
        const holder = el instanceof HTMLElement ? el.offsetParent : null;
        if (holder === null) throw new Error("no bubble column");
        return holder.getBoundingClientRect().right;
      });
      expect(reading.line.right).toBeLessThanOrEqual(columnRight + 1);
    });
  }

  for (const width of [1440, 1024]) {
    test(`at ${String(width)}px pane width, a capped own bubble with Edit keeps its five-button capsule beside it in one row with Edit second`, async ({
      page,
    }) => {
      await openSide(page, `&width=${String(width)}`);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(true),
      );
      const subject = await subjectOf(page, "Cap own:");
      await hoverBubble(subject);

      const reading = await readStrip(subject);
      expectBeside(reading, true);
      expectClearOfContent(reading);
      const buttons = subject.line.getByRole("button");
      await expect(buttons).toHaveCount(5);
      const labels = await buttons.evaluateAll((els) =>
        els.map((el) => el.getAttribute("aria-label")),
      );
      expect(labels).toEqual([
        "Reply",
        "Edit",
        "Create thread",
        "Message details",
        "Copy text",
      ]);
      // All five keys sit in one row.
      const tops = await buttons.evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().top)),
      );
      expect(new Set(tops).size).toBe(1);
      expect(reading.line.left).toBeGreaterThanOrEqual(reading.column.left - 1);
    });
  }
});
