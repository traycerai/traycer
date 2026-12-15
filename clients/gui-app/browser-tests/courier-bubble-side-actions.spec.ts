import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
  contentUnder,
  expectActionsShown,
  groupOf,
  layoutOf,
  settledBubble,
  tabUntilFocused,
  type Box,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// On a computer a message's actions are a transparent strip beside its bubble,
// on the side away from its sender, and a float on the bubble's bottom edge
// where the column leaves no room beside it. Showing, hiding or moving them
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
const NAMES = ["Reply", "Create thread", "Message details", "Copy text"];
/** The gap between a bubble and the strip, and the strip's button size. */
const GAP_PX = 8;
const BUTTON_PX = 28;
/** What `ease-in` and `ease-out` compute to under Tailwind. */
const EASE_IN = "cubic-bezier(0.4, 0, 1, 1)";
const EASE_OUT = "cubic-bezier(0, 0, 0.2, 1)";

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
  return {
    group,
    bubble,
    line: group.locator(LINE),
    actions: group.locator(LINE),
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
  readonly textBoxes: number;
  readonly timeBoxes: number;
  /** What the strip's box meets, for a failure to name. */
  readonly hits: string[];
}

/** The shown strip against its bubble and every text and time box of its row. */
async function readStrip(subject: Subject): Promise<StripReading> {
  const { line, bubble, placement } = await subject.group.evaluate((group) => {
    const strip = group.querySelector('[data-testid="courier-bubble-line"]');
    const frame =
      group.querySelector("[data-courier-bubble]") ??
      group.querySelector(':scope > [tabindex="-1"]');
    if (strip === null || frame === null) throw new Error("no strip or bubble");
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
    };
  });
  const content = await contentUnder(subject.group, line);
  return { placement, line, bubble, ...content };
}

function expectClearOfContent(reading: StripReading): void {
  // The boxes are there to be cleared: a reading with none proves nothing.
  expect(reading.textBoxes).toBeGreaterThan(0);
  expect(reading.timeBoxes).toBeGreaterThan(0);
  expect(reading.hits).toEqual([]);
}

/** The strip stands beside the bubble, 8px off it and centred on it. */
function expectBeside(reading: StripReading, own: boolean): void {
  expect(reading.placement).toBe("beside");
  const gap = own
    ? reading.bubble.left - reading.line.right
    : reading.line.left - reading.bubble.right;
  expect(Math.abs(gap - GAP_PX)).toBeLessThanOrEqual(1);
  const centreOffset =
    (reading.line.top + reading.line.bottom) / 2 -
    (reading.bubble.top + reading.bubble.bottom) / 2;
  expect(Math.abs(centreOffset)).toBeLessThanOrEqual(1);
  expect(reading.line.bottom - reading.line.top).toBeCloseTo(BUTTON_PX, 0);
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

  test("tab order is Reply, thread, details, copy, and a rule with 4px clear each side stands between the pairs", async ({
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

    const divider = subject.line.locator("[data-courier-action-divider]");
    await expect(divider).toHaveCount(1);
    const rule = await boxOf(divider);
    expect(rule.right - rule.left).toBeCloseTo(1, 0);
    expect(rule.bottom - rule.top).toBeCloseTo(16, 0);
    const thread = await boxOf(
      subject.line.getByRole("button", { name: "Create thread" }),
    );
    const details = await boxOf(
      subject.line.getByRole("button", { name: "Message details" }),
    );
    expect(Math.abs(rule.left - thread.right - 4)).toBeLessThanOrEqual(1);
    expect(Math.abs(details.left - rule.right - 4)).toBeLessThanOrEqual(1);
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

  test("the bot's bubble is exactly min(C, max(208, C - 157)) wide and the person's min(0.86C, max(208, C - 157)), whatever shows", async ({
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

  test("with motion allowed, the strip fades out over 100ms easing in and in over 150ms easing out", async ({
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
    expect(await motion()).toBe(`opacity|0.15s|${EASE_OUT}|auto`);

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

for (const width of [239, 340] as const) {
  test.describe(`a ${String(width)}px pane, desktop 1280x900`, () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    for (const target of [BOT_TWELVE, OWN_TWELVE]) {
      test(`${target.name}: the actions float on the bubble's bottom edge, take no room and cover nothing`, async ({
        page,
      }) => {
        await openSide(page, `&width=${String(width)}`);
        const subject = await subjectOf(page, target.text);
        await pointAway(page);
        const before = await layoutOf(page);

        await hoverBubble(subject);
        const reading = await readStrip(subject);
        expect(reading.placement).toBe("edge");
        expect(
          Math.abs(reading.line.bottom - reading.bubble.bottom - 8),
        ).toBeLessThanOrEqual(1);
        expect(reading.line.bottom - reading.line.top).toBeCloseTo(20, 0);
        expectClearOfContent(reading);
        expect(await layoutOf(page)).toEqual(before);

        await pointAway(page);
        await expect
          .poll(() =>
            subject.actions.evaluate((el) => getComputedStyle(el).opacity),
          )
          .toBe("0");
        expect(await layoutOf(page)).toEqual(before);
      });
    }
  });
}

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
      name: "bot, on the edge",
      target: BOT_TWELVE,
      query: "&width=239",
      placement: "edge",
    },
    {
      name: "own, on the edge",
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
      new Promise<Frame[]>((resolve) => {
        const pane = element.closest<HTMLElement>('[data-testid="chat-tile"]');
        if (pane === null) throw new Error("no pane");
        const frames: Frame[] = [];
        let current = pane.getBoundingClientRect().width;
        const box = (r: DOMRect): Box => ({
          top: r.top,
          bottom: r.bottom,
          left: r.left,
          right: r.right,
        });
        const read = (): void => {
          const line = element.querySelector<HTMLElement>(
            '[data-testid="courier-bubble-line"]',
          );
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
            button: button.getBoundingClientRect().width,
          });
        };
        // A probe as deep as the line, observed after the line's own observer.
        const probe = document.createElement("div");
        probe.style.cssText = "height:0;width:100%;pointer-events:none";
        element.append(probe);
        const observer = new ResizeObserver(read);
        observer.observe(probe);
        let next = 0;
        const frame = (): void => {
          read();
          if (next >= sequence.length) {
            observer.disconnect();
            probe.remove();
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

test.describe("a pane resized across the room a strip needs, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const text of ["Cap bot:", "Cap own:"]) {
    test(`${text} no frame draws the strip over the bubble or the float beside it`, async ({
      page,
    }) => {
      await openSide(page, "");
      const subject = await subjectOf(page, text);
      await hoverBubble(subject);

      const frames = await paintedFrames(subject.group, widthSequence());
      const seen = new Set(frames.map((frame) => frame.placement));
      // Both places were drawn, so the crossing happened.
      expect(seen).toEqual(new Set(["beside", "edge"]));

      const own = text === "Cap own:";
      // Each sample is held to the place it says it is in.
      const wrong = frames.filter((frame) => {
        if (frame.placement === "edge") {
          const hang = frame.line.bottom - frame.bubble.bottom;
          return Math.abs(frame.button - 20) > 1 || Math.abs(hang - 8) > 1;
        }
        const gap = own
          ? frame.bubble.left - frame.line.right
          : frame.line.left - frame.bubble.right;
        return (
          Math.abs(frame.button - BUTTON_PX) > 1 || Math.abs(gap - GAP_PX) > 1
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

  /** The strip is inside the list, centred on the bubble as far as the view allows. */
  async function expectStripOnVisiblePart(
    page: Page,
    subject: Subject,
  ): Promise<void> {
    const scroller = await view(page);
    const bubble = await boxOf(subject.bubble);
    const line = await boxOf(subject.line);
    expect(line.top).toBeGreaterThanOrEqual(scroller.top - 0.5);
    expect(line.bottom).toBeLessThanOrEqual(scroller.bottom + 0.5);
    const half = (line.bottom - line.top) / 2;
    const top = Math.max(bubble.top, scroller.top);
    const bottom = Math.min(bubble.bottom, scroller.bottom);
    const want = Math.min(
      Math.max((bubble.top + bubble.bottom) / 2, top + half),
      bottom - half,
    );
    expect(Math.abs((line.top + line.bottom) / 2 - want)).toBeLessThanOrEqual(
      2,
    );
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

  test("the message box over the list's foot grows with no scroll: the strip moves above it", async ({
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

    // The wheel moves the list, not the pointer.
    await page.mouse.wheel(0, 120);
    await nextFrames(page, 20);
    await expectActionsShown(subject.actions);
    await expectStripOnVisiblePart(page, subject);
    expect(
      Math.abs((await boxOf(subject.line)).top - before.top),
    ).toBeGreaterThan(20);
  });

  test("only the last 24px of the bubble in view: the strip stays inside the list", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 24 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);
    expect(Math.abs(bubble.bottom - scroller.top - 24)).toBeLessThanOrEqual(1);

    await page.mouse.move(bubble.left + 30, scroller.top + 12);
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
        if (line.getAttribute("data-placement") === "edge") return w + 1;
      }
      throw new Error("the strip never left the side");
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
      await expect(subject.line).toHaveAttribute("data-placement", "edge");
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
});
