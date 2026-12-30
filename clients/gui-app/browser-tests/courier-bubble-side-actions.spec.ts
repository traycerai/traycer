import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
  capsuleOf,
  expectActionsShown,
  layoutOf,
  settledBubble,
  tabUntilFocused,
  type Box,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// On a computer a message's actions are a pill on the bubble's top edge.
// Showing and hiding them moves nothing, and a click on a message leaves
// nothing showing. Fixture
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
  await subject.bubble.hover({ position: { x: 30, y: 20 } });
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
  readonly line: Box;
  readonly bubble: Box;
  readonly scrollerTop: number;
}

/** The shown capsule's and bubble's boxes. */
async function readStrip(subject: Subject): Promise<StripReading> {
  const reading = await subject.group.evaluate((group) => {
    const strip = group.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-line"]',
    );
    const bubbleGroup = strip?.closest("[data-courier-bubble-group]");
    const bubble =
      bubbleGroup === undefined || bubbleGroup === null
        ? null
        : (Array.from(
            bubbleGroup.querySelectorAll<HTMLElement>(
              "[data-courier-bubble-box]",
            ),
          ).find(
            (candidate) =>
              candidate.closest("[data-courier-bubble-group]") === bubbleGroup,
          ) ?? null);
    if (strip === null || bubble === null)
      throw new Error("no strip or bubble");
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("no message scroller");
    const box = (r: DOMRect): Box => ({
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
    });
    return {
      line: box(strip.getBoundingClientRect()),
      bubble: box(bubble.getBoundingClientRect()),
      scrollerTop: scroller.getBoundingClientRect().top,
    };
  });
  return reading;
}

/** The capsule stays in its rail and column, including when stuck at the list top. */
function expectTopEdge(reading: StripReading, own: boolean): void {
  expect(reading.line.top).toBeCloseTo(
    Math.max(reading.bubble.top - 19, reading.scrollerTop),
    0,
  );
  expect(reading.line.bottom).toBeLessThanOrEqual(reading.bubble.bottom + 1);
  expect(reading.line.bottom - reading.line.top).toBeCloseTo(32, 0);
  const farInset = own
    ? reading.line.left - reading.bubble.left
    : reading.bubble.right - reading.line.right;
  expect(farInset).toBeCloseTo(20, 0);
}

test.describe("desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // The hidden state is read as it settles, not at a time after a fade starts.
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  for (const target of BUBBLES) {
    test(`hover: ${target.name}, the top pill shows and nothing moves`, async ({
      page,
    }) => {
      await openSide(page, "");
      const subject = await subjectOf(page, target.text);
      await pointAway(page);
      const before = await layoutOf(page);

      await hoverBubble(subject);
      expectTopEdge(await readStrip(subject), target.own);
      expect(await layoutOf(page)).toEqual(before);

      await pointAway(page);
      await expect
        .poll(() =>
          subject.actions.evaluate((el) => getComputedStyle(el).opacity),
        )
        .toBe("0");
      expect(await layoutOf(page)).toEqual(before);
    });

    test(`keyboard focus: ${target.name}, the top pill scrolls into view without changing row sizes`, async ({
      page,
    }) => {
      await openSide(page, "");
      const subject = await subjectOf(page, target.text);
      await pointAway(page);
      const before = await layoutOf(page);

      await focusByKey(subject);
      expectTopEdge(await readStrip(subject), target.own);
      await expect(
        subject.actions.getByRole("button", { name: "Reply" }),
      ).toBeInViewport();
      const afterFocus = await layoutOf(page);
      for (const [key, geometry] of Object.entries(before.rows)) {
        expect(afterFocus.rows[key]?.split("+")[1]).toBe(
          geometry.split("+")[1],
        );
      }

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
      const afterHide = await layoutOf(page);
      for (const [key, geometry] of Object.entries(before.rows)) {
        expect(afterHide.rows[key]?.split("+")[1]).toBe(geometry.split("+")[1]);
      }
    });
  }

  test("tab order is Reply, thread, details, copy, and Escape returns focus to the bubble", async ({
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
    await page.keyboard.press("Escape");
    expect(
      await subject.bubble.evaluate((el) => el === document.activeElement),
    ).toBe(true);
    await expectHidden(subject.actions);
  });

  test("the five desktop keys put Edit second when it is offered", async ({
    page,
  }) => {
    await openSide(page, "");
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setEditable(true),
    );
    const subject = await subjectOf(page, OWN_ONE.text);
    await focusByKey(subject);
    const order = ["Reply"];
    for (let press = 1; press < 5; press += 1) {
      await page.keyboard.press("Tab");
      order.push(
        await page.evaluate(
          () => document.activeElement?.getAttribute("aria-label") ?? "",
        ),
      );
    }
    expect(order).toEqual([
      "Reply",
      "Edit",
      "Create thread",
      "Message details",
      "Copy text",
    ]);
  });

  test("the top pill keeps its measured position and first hover and hide preserve scroll geometry", async ({
    page,
  }) => {
    await openSide(page, "&react=1&width=720");
    await pointAway(page);
    const firstPaint = await layoutOf(page);
    const subject = await subjectOf(page, "Cap own:");
    expect(await layoutOf(page)).toEqual(firstPaint);
    await hoverBubble(subject);
    expectTopEdge(await readStrip(subject), true);
    expect(await layoutOf(page)).toEqual(firstPaint);
    await pointAway(page);
    await expectHidden(subject.actions);
    expect(await layoutOf(page)).toEqual(firstPaint);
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
    await expect(
      page.locator("[data-row-key]").last().getByText("Appended after focus."),
    ).toBeVisible();
    await expect(reply).toBeFocused();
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

  test("the pointer moves from inside the bubble up onto the pill with actions shown at every step, and a pill button clicks", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_ONE.text);
    await hoverBubble(subject);
    const bubble = await boxOf(subject.bubble);
    const reply = subject.line.getByRole("button", { name: "Reply" });
    const target = await boxOf(reply);
    const x = (target.left + target.right) / 2;
    const startY = bubble.top + 15;
    const endY = (target.top + target.bottom) / 2;
    expect(endY).toBeLessThan(bubble.top);
    const points: number[] = [startY];
    for (let y = startY - 4; y > endY; y -= 4) points.push(y);
    if (points.at(-1) !== endY) points.push(endY);
    for (const y of points) {
      await page.mouse.move(x, y);
      for (const reading of await readRowHoverFrames(page, y)) {
        expect(reading.rowAtY, `no row at ${y}`).toBeTruthy();
        expect(reading.shown, `pill ownership at ${y}`).toEqual([
          reading.rowAtY,
        ]);
      }
    }
    await reply.click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      )
      .toContain("Bot one: done.");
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
        const actions = el.querySelector<HTMLElement>(
          '[data-testid="courier-bubble-actions"]',
        );
        const key = actions?.querySelector<HTMLElement>("button") ?? null;
        if (key === null) throw new Error("no action key");
        return [
          style.transitionProperty,
          style.transitionDuration,
          style.transitionTimingFunction,
          getComputedStyle(key).pointerEvents,
        ].join("|");
      });

    await pointAway(page);
    expect(await motion()).toBe(`opacity|0.1s|${EASE_IN}|none`);

    await subject.bubble.hover({ position: { x: 30, y: 20 } });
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

/** Which row is under the pointer, and which rows have a hittable shown key. */
async function readRowHover(
  page: Page,
  y: number,
): Promise<{ readonly shown: string[]; readonly rowAtY: string | null }> {
  return page.evaluate((pointY) => {
    const row = Array.from(
      document.querySelectorAll<HTMLElement>("[data-row-key]"),
    ).find((element) => {
      const rect = element.getBoundingClientRect();
      return pointY >= rect.top && pointY < rect.bottom;
    });
    const key = (element: Element): string =>
      element.getAttribute("data-row-key") ?? "";
    const shown = Array.from(
      document.querySelectorAll<HTMLElement>("[data-row-key]"),
    ).filter((rowElement) =>
      Array.from(
        rowElement.querySelectorAll<HTMLElement>(
          '[data-testid="courier-bubble-line"]',
        ),
      ).some((line) => {
        const style = getComputedStyle(line);
        const button = line.querySelector<HTMLElement>("button");
        const actions = line.querySelector<HTMLElement>(
          '[data-testid="courier-bubble-actions"]',
        );
        const key = actions?.querySelector<HTMLElement>("button") ?? null;
        if (
          button === null ||
          key === null ||
          style.visibility !== "visible" ||
          getComputedStyle(key).pointerEvents !== "auto"
        ) {
          return false;
        }
        const buttonRect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          (buttonRect.left + buttonRect.right) / 2,
          buttonRect.top + buttonRect.height * 0.4,
        );
        return hit !== null && button.contains(hit);
      }),
    );
    return {
      shown: shown.map(key),
      rowAtY: row === undefined ? null : key(row),
    };
  }, y);
}

async function readRowHoverFrames(
  page: Page,
  y: number,
): Promise<
  ReadonlyArray<{ readonly shown: string[]; readonly rowAtY: string | null }>
> {
  return page.evaluate(async (pointY) => {
    const read = (): { shown: string[]; rowAtY: string | null } => {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>("[data-row-key]"),
      );
      const row = rows.find((element) => {
        const rect = element.getBoundingClientRect();
        return pointY >= rect.top && pointY < rect.bottom;
      });
      const key = (element: Element): string =>
        element.getAttribute("data-row-key") ?? "";
      const shown = rows.filter((rowElement) =>
        Array.from(
          rowElement.querySelectorAll<HTMLElement>(
            '[data-testid="courier-bubble-line"]',
          ),
        ).some((line) => {
          const button = line.querySelector<HTMLElement>("button");
          const actions = line.querySelector<HTMLElement>(
            '[data-testid="courier-bubble-actions"]',
          );
          const keyButton =
            actions?.querySelector<HTMLElement>("button") ?? null;
          if (
            button === null ||
            keyButton === null ||
            getComputedStyle(line).visibility !== "visible" ||
            getComputedStyle(keyButton).pointerEvents === "none"
          )
            return false;
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(
            (rect.left + rect.right) / 2,
            rect.top + rect.height * 0.4,
          );
          return hit !== null && button.contains(hit);
        }),
      );
      return {
        shown: shown.map(key),
        rowAtY: row === undefined ? null : key(row),
      };
    };
    const frames: { shown: string[]; rowAtY: string | null }[] = [];
    for (let index = 0; index < 3; index += 1) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      frames.push(read());
    }
    return frames;
  }, y);
}

async function sweepOutsideColumn(
  page: Page,
  first: Subject,
  second: Subject,
): Promise<void> {
  const scroller = await boxOf(page.locator(SCROLLER));
  const firstBubble = await boxOf(first.bubble);
  const secondBubble = await boxOf(second.bubble);
  const x = scroller.right - 12;
  const startY = Math.round((firstBubble.top + firstBubble.bottom) / 2);
  const endY = Math.round((secondBubble.top + secondBubble.bottom) / 2);
  const startRow = (await readRowHover(page, startY)).rowAtY;
  const endRow = (await readRowHover(page, endY)).rowAtY;
  expect(startRow).toBeTruthy();
  expect(endRow).toBeTruthy();
  expect(startRow).not.toBe(endRow);
  const points: number[] = [startY];
  for (let y = startY + 8; y < endY; y += 8) points.push(y);
  if (points.at(-1) !== endY) points.push(endY);
  for (const y of points) {
    await page.mouse.move(x, y);
    for (const reading of await readRowHoverFrames(page, y)) {
      expect(reading.rowAtY, `no row at ${y}`).not.toBeNull();
      expect(reading.shown, `pill ownership at ${y}`).toEqual([reading.rowAtY]);
    }
  }
}

test.describe("row hover handover, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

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
    await pointAway(page);
    await sweepOutsideColumn(page, yes, hi);
  });

  test("reduced motion hands the empty-side hover to the next row without a fade gap", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openSide(page, "");
    const first = await subjectOf(page, OWN_ONE.text);
    const second = await subjectOf(page, BOT_ONE.text);
    await expect(first.line).toHaveCSS("transition-property", "none");
    await sweepOutsideColumn(page, first, second);
    // Only the keys take the pointer: the capsule's shell never does.
    const key = (subject: Subject): Locator =>
      subject.line
        .getByTestId("courier-bubble-actions")
        .locator("button")
        .first();
    await expect(key(first)).toHaveCSS("pointer-events", "none");
    await expect(key(second)).toHaveCSS("pointer-events", "auto");
  });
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
    expectTopEdge(await readStrip(subject), false);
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
    expectTopEdge(await readStrip(subject), true);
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
    const keys = el.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-actions"]',
    );
    const key = keys?.querySelector<HTMLElement>("button") ?? null;
    return `${style.opacity}|${key === null ? "none" : getComputedStyle(key).pointerEvents}`;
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
  }> = [
    { name: "bot", target: BOT_ONE, query: "" },
    { name: "own", target: OWN_ONE, query: "" },
    {
      name: "long bot",
      target: BOT_TWELVE,
      query: "&width=239",
    },
    {
      name: "long own",
      target: OWN_TWELVE,
      query: "&width=239",
    },
  ];

  for (const item of CASES) {
    test(`Escape after a click on Message details, the pointer away: ${item.name}, the card closes, the actions hide and the button is not focused`, async ({
      page,
    }) => {
      await openSide(page, item.query);
      const subject = await subjectOf(page, item.target.text);
      await hoverBubble(subject);
      await expectActionsShown(subject.actions);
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
    // Both points are well past the bubble and its top pill; the second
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

  test("a link dragged out of a bubble keeps the actions until it is dropped, and they show again as the pointer comes straight back", async ({
    page,
  }) => {
    await openSide(page, "&extra=1");
    const subject = await subjectOf(page, "Linked: read");
    const link = subject.bubble.getByRole("link");
    await link.evaluate((element) => {
      for (const type of ["dragstart", "dragend"]) {
        element.addEventListener(type, () => {
          element.setAttribute("data-drag", type);
        });
      }
    });
    const linkBox = await boxOf(link);
    const onLink = {
      x: (linkBox.left + linkBox.right) / 2,
      y: (linkBox.top + linkBox.bottom) / 2,
    };
    await page.mouse.move(onLink.x, onLink.y);
    await expectActionsShown(subject.actions);

    await page.mouse.down();
    await page.mouse.move(onLink.x + 30, onLink.y + 6, { steps: 4 });
    await nextFrames(page, 20);
    await expect(link).toHaveAttribute("data-drag", "dragstart");
    expect(await hiddenNow(subject.actions)).toBe("1|auto");

    // Off the row, and still not dropped.
    await page.mouse.move(1, 1, { steps: 4 });
    await nextFrames(page, 20);
    await expect(link).toHaveAttribute("data-drag", "dragstart");
    expect(await hiddenNow(subject.actions)).toBe("1|auto");

    // Dropped with no move of the pointer after it.
    await page.mouse.up();
    await expect(link).toHaveAttribute("data-drag", "dragend");
    await expectHidden(subject.actions);

    await page.mouse.move(onLink.x, onLink.y);
    await expectActionsShown(subject.actions);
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

test.describe("a tall bubble's strip, desktop 1280x380", () => {
  test.use({ viewport: { width: 1280, height: 380 } });

  async function view(page: Page): Promise<Box> {
    return boxOf(page.locator(SCROLLER));
  }

  /** The pill sticks at the list top and stays within its bubble. */
  async function expectStripOnBubbleTop(subject: Subject): Promise<void> {
    const bubble = await boxOf(subject.bubble);
    const line = await boxOf(subject.line);
    const scroller = await view(page(subject));
    // On the top edge, held at the list's top while that edge is above it,
    // and never past the bubble's foot.
    expect(line.top).toBeCloseTo(
      Math.min(Math.max(bubble.top - 19, scroller.top), bubble.bottom - 32),
      0,
    );
    expect(line.bottom).toBeLessThanOrEqual(bubble.bottom + 1);
    expect(Math.abs(line.bottom - line.top - 32)).toBeLessThanOrEqual(1);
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
    // Taller than the list shows; the pill's place stays with its bubble.
    expect(bubble.bottom).toBeGreaterThan(scroller.bottom + 40);

    await page.mouse.move(bubble.left + 30, scroller.top + 80);
    await expectActionsShown(subject.actions);
    const settled = await boxOf(subject.line);
    expect(Math.abs(settled.bottom - bubble.top - 13)).toBeLessThanOrEqual(1);

    await page.locator(SCROLLER).evaluate((el) => {
      el.style.setProperty("--transcript-end-inset", "120px");
    });
    await nextFrames(page, 10);
    const moved = await boxOf(subject.line);
    expect(moved).toEqual(settled);
  });

  test("actions that mount under a resting pointer stay at the list's top as the bubble scrolls", async ({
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
    await expectStripOnBubbleTop(subject);
    const before = await boxOf(subject.line);
    const beforeBubble = await boxOf(subject.bubble);

    // The wheel moves the list, not the pointer.
    await page.mouse.wheel(0, 120);
    await nextFrames(page, 20);
    await expectActionsShown(subject.actions);
    await expectStripOnBubbleTop(subject);
    // The bubble moved with the list; the capsule held at the list's top.
    const after = await boxOf(subject.line);
    const afterBubble = await boxOf(subject.bubble);
    expect(afterBubble.top).toBeLessThan(beforeBubble.top - 100);
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
  });

  test("with 5px of the bubble in view, its pill stops at the bubble's foot", async ({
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

    await expectActionsShown(subject.actions);
    const line = await boxOf(subject.line);
    expect(Math.abs(line.bottom - bubble.bottom)).toBeLessThanOrEqual(1);
    expect(line.top).toBeLessThan(scroller.top);
  });

  test("Tab reaches the pill and scrolls it into view when its bubble starts out of view", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 5 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);

    expect(bubble.bottom).toBeGreaterThan(scroller.top);
    expect(bubble.top).toBeLessThan(scroller.top);
    await subject.bubble.focus();
    await tabUntilFocused(page, "Reply");
    const reply = subject.line.getByRole("button", { name: "Reply" });
    await expect(reply).toBeFocused();
    await expect(reply).toBeInViewport();
    const afterScroll = await boxOf(subject.line);
    const afterScroller = await view(page);
    expect(afterScroll.top).toBeGreaterThanOrEqual(afterScroller.top - 1);
    expect(afterScroll.bottom).toBeLessThanOrEqual(afterScroller.bottom + 1);
  });

  test("when only 32px of the bubble remains visible, the pill stays on its top edge outside the transcript", async ({
    page,
  }) => {
    await openSide(page, "");
    const subject = await subjectOf(page, BOT_TWELVE.text);
    const scroller = await view(page);
    const before = await boxOf(subject.bubble);
    await scrollBubbleTo(page, subject, 32 - (before.bottom - before.top));
    const bubble = await boxOf(subject.bubble);
    expect(Math.abs(bubble.bottom - scroller.top - 32)).toBeLessThanOrEqual(1);

    await page.mouse.move(bubble.left + 30, scroller.top + 15);
    await expectActionsShown(subject.actions);
    const line = await boxOf(subject.line);
    expect(line.top).toBeCloseTo(Math.max(bubble.top - 19, scroller.top), 0);
    expect(line.bottom).toBeLessThanOrEqual(bubble.bottom + 1);
    const bubbleAfter = await boxOf(subject.bubble);
    expect(line.bottom).toBeLessThanOrEqual(bubbleAfter.bottom + 1);
  });
});

test.describe("a mouse in a narrow window, 620x900", () => {
  test.use({ viewport: { width: 620, height: 900 } });

  test("the pointer beside a bot's bubble brightens its outline as the pointer on it does", async ({
    page,
  }) => {
    await openSide(page, "");
    const { group, bubble } = await settledBubble(page, BOT_ONE.text);
    // The outline's colour once it has stopped changing.
    const outline = async (): Promise<string> => {
      await nextFrames(page, 2);
      return bubble.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((fade) => fade.finished));
        return getComputedStyle(el).borderColor;
      });
    };
    const box = await boxOf(bubble);
    const row = await boxOf(group);
    const beside = row.right - 10;
    const y = (box.top + box.bottom) / 2;
    expect(beside).toBeGreaterThan(box.right + 40);

    await pointAway(page);
    const atRest = await outline();
    await page.mouse.move((box.left + box.right) / 2, y);
    const pointedAt = await outline();
    expect(pointedAt).not.toBe(atRest);

    await pointAway(page);
    expect(await outline()).toBe(atRest);
    await page.mouse.move(beside, y);
    expect(await outline()).toBe(pointedAt);
    await pointAway(page);
    expect(await outline()).toBe(atRest);
  });
});

test.describe("message widths without a conversation scope", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("a long bot reaches its column and a long own message stays at 86%", async ({
    page,
  }) => {
    await openSide(page, "&width=400&scope=none");
    const bot = await subjectOf(page, "Cap bot:");
    const own = await subjectOf(page, "Cap own:");
    const botBubble = await bot.bubble.boundingBox();
    const botColumn = await bot.group.boundingBox();
    const ownBubble = await own.bubble.boundingBox();
    const ownColumn = await own.group.boundingBox();
    if (
      botBubble === null ||
      botColumn === null ||
      ownBubble === null ||
      ownColumn === null
    ) {
      throw new Error("expected message columns");
    }
    expect(Math.abs(botBubble.width - botColumn.width)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(ownBubble.width - 0.86 * ownColumn.width),
    ).toBeLessThanOrEqual(1);
    await expect(bot.line).toHaveCount(0);
    await expect(own.line).toHaveCount(0);
  });
});

declare global {
  interface Window {
    __windowErrors?: string[];
  }
}

test.describe("Edit action changes, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("Edit comes and goes with the offered actions and reports no resize loop", async ({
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
      window.addEventListener("error", (event) =>
        window.__windowErrors?.push(event.message),
      );
    });
    const subject = await subjectOf(page, "Cap own:");
    await hoverBubble(subject);
    const edit = subject.line.getByRole("button", { name: "Edit" });
    await expect(edit).toHaveCount(0);
    for (let round = 0; round < 3; round += 1) {
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(true),
      );
      await expect(edit).toHaveCount(1);
      await expect(subject.line).toBeVisible();
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(false),
      );
      await expect(edit).toHaveCount(0);
    }
    const errors = await page.evaluate(() => window.__windowErrors ?? []);
    expect(
      [...reported, ...errors].filter((text) =>
        text.includes("ResizeObserver loop"),
      ),
    ).toEqual([]);
  });
});
