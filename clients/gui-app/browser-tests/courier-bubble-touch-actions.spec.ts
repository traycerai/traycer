import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
  contentUnder,
  layoutOf,
  settledBubble,
  type Box,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// On a phone a tap on a message shows its actions as one strip of 44px
// targets over the conversation, in a layer outside the list's rows: beside
// the bubble where its column leaves room, otherwise on its bottom edge, or its
// top edge where the bottom would run into the message box or a control. The
// strip never takes room, a tap on the same message, elsewhere, a scroll or
// Escape takes it away and a tap on another message moves it there. Fixture
// `src/__tests__/browser/courier-bubble-line-room.tsx` with `?scene=side&extra=1`.
// Boxes, hit testing and real touch input, so a real browser.

declare global {
  interface Window {
    __touchClicks?: string[];
  }
}

const LAYER = '[data-testid="courier-touch-layer"]';
const LINE = '[data-testid="courier-bubble-line"]';
const SELECTED = "[data-courier-selected]";
const PANE = '[data-testid="chat-tile"]';
const COMPOSER = '[data-testid="fixture-composer"]';
const TARGET_PX = 44;
const NAMES = ["Reply", "Create thread", "Message details", "Copy text"];

const PHONES = [
  { name: "phone 390", width: 390, height: 844 },
  { name: "phone 360", width: 360, height: 780 },
] as const;

const CONTROLS =
  'a[href], button, input, textarea, select, summary, [role="button"], [role="link"]';

async function openTouch(page: Page): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}?scene=side&extra=1`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  await nextFrames(page, 10);
}

interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
}

/** Where a tap lands on a bubble: on its words, clear of its time and links. */
const WORDS = { x: 24, y: 12 } as const;

async function subjectOf(page: Page, text: string): Promise<Subject> {
  return settledBubble(page, text);
}

/** The strips in the conversation's layer: there is never more than one. */
function strips(page: Page): Locator {
  return page.locator(LAYER).locator(LINE);
}

async function tapBubble(subject: Subject): Promise<void> {
  await subject.bubble.tap({ position: WORDS });
}

/** Taps the message and waits until its strip has faded in. */
async function showStrip(page: Page, subject: Subject): Promise<Locator> {
  await tapBubble(subject);
  const strip = strips(page);
  await expect(strip).toHaveCount(1);
  await expect
    .poll(() => strip.evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
  await nextFrames(page, 4);
  return strip;
}

async function expectNoStrip(page: Page): Promise<void> {
  await expect(strips(page)).toHaveCount(0);
  await expect(page.locator(SELECTED)).toHaveCount(0);
}

interface Visible {
  readonly top: number;
  readonly bottom: number;
}

/** The part of the list in view: above the message box over the list's foot. */
async function visibleTranscript(page: Page): Promise<Visible> {
  return page.evaluate((scroller) => {
    const el = document.querySelector(scroller);
    if (el === null) throw new Error("no list");
    const rect = el.getBoundingClientRect();
    const inset = Number.parseFloat(
      getComputedStyle(el).getPropertyValue("--transcript-end-inset"),
    );
    return {
      top: rect.top,
      bottom: rect.bottom - (Number.isFinite(inset) ? inset : 0),
    };
  }, SCROLLER);
}

/** The controls the strip's box meets: any control of the page outside the strip. */
async function controlsUnder(page: Page, box: Box): Promise<string[]> {
  return page.evaluate(
    ({ selector, l }) => {
      const found: string[] = [];
      for (const el of document.querySelectorAll(selector)) {
        if (el.closest('[data-testid="courier-bubble-line"]') !== null) {
          continue;
        }
        const r = el.getBoundingClientRect();
        if (
          r.width > 0 &&
          r.height > 0 &&
          r.right > l.left + 0.5 &&
          r.left < l.right - 0.5 &&
          r.bottom > l.top + 0.5 &&
          r.top < l.bottom - 0.5
        ) {
          found.push(
            el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 24),
          );
        }
      }
      return found;
    },
    { selector: CONTROLS, l: box },
  );
}

/** The strip's hit box is inside the list's visible part and over no control. */
async function expectStripSafe(page: Page, strip: Locator): Promise<Box> {
  const box = await boxOf(strip);
  const view = await visibleTranscript(page);
  expect(box.top).toBeGreaterThanOrEqual(view.top - 0.5);
  expect(box.bottom).toBeLessThanOrEqual(view.bottom + 0.5);
  const pane = await boxOf(page.locator(PANE));
  expect(box.left).toBeGreaterThanOrEqual(pane.left - 0.5);
  expect(box.right).toBeLessThanOrEqual(pane.right + 0.5);
  const composer = await boxOf(page.locator(COMPOSER));
  expect(box.bottom).toBeLessThanOrEqual(composer.top + 0.5);
  expect(await controlsUnder(page, box)).toEqual([]);
  return box;
}

for (const phone of PHONES) {
  test.describe(phone.name, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("a tap shows the four 44px targets and nothing in the list moves", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const before = await layoutOf(page);

      const strip = await showStrip(page, subject);
      const buttons = strip.getByRole("button");
      await expect(buttons).toHaveCount(NAMES.length);
      for (const [index, name] of NAMES.entries()) {
        const button = buttons.nth(index);
        await expect(button).toHaveAccessibleName(name);
        const box = await boxOf(button);
        expect(box.right - box.left).toBeCloseTo(TARGET_PX, 0);
        expect(box.bottom - box.top).toBeCloseTo(TARGET_PX, 0);
      }
      expect(await layoutOf(page)).toEqual(before);

      await tapBubble(subject);
      await expectNoStrip(page);
      expect(await layoutOf(page)).toEqual(before);
    });

    test("the strip's box is the same in every frame while it fades in", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await tapBubble(subject);

      const boxes = await page.evaluate(async (selector) => {
        const seen: string[] = [];
        for (let frame = 0; frame < 30; frame += 1) {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
          const strip = document.querySelector(selector);
          if (strip === null) continue;
          const r = strip.getBoundingClientRect();
          seen.push(
            `${String(r.x)},${String(r.y)}+${String(r.width)}x${String(r.height)}`,
          );
        }
        return seen;
      }, `${LAYER} ${LINE}`);

      // It was drawn through the fade, and never moved from where it stands.
      expect(boxes.length).toBeGreaterThan(10);
      expect(new Set(boxes).size).toBe(1);
    });

    test("beside a short bubble, centred on it and 8px off it", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "block:bot-hi");
      const strip = await showStrip(page, subject);
      await expect(strip).toHaveAttribute("data-placement", "beside");

      const line = await boxOf(strip);
      const bubble = await boxOf(subject.bubble);
      expect(Math.abs(line.left - bubble.right - 8)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          (line.top + line.bottom) / 2 - (bubble.top + bubble.bottom) / 2,
        ),
      ).toBeLessThanOrEqual(1);
      await expectStripSafe(page, strip);
      expect((await contentUnder(subject.group, line)).hits).toEqual([]);
    });

    test("on the bottom edge of a bubble that fills its column, 16px in from its sender's edge", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Wide:");
      const strip = await showStrip(page, subject);
      await expect(strip).toHaveAttribute("data-placement", "below");

      const line = await boxOf(strip);
      const bubble = await boxOf(subject.bubble);
      expect(Math.abs(line.left - bubble.left - 16)).toBeLessThanOrEqual(1);
      expect(Math.abs(line.bottom - bubble.bottom - 21)).toBeLessThanOrEqual(1);
      await expectStripSafe(page, strip);
      // The painted middle of the targets, 22px of the 44, stands clear of the text.
      const painted = { ...line, top: line.top + 11, bottom: line.bottom - 11 };
      const content = await contentUnder(subject.group, painted);
      expect(content.textBoxes).toBeGreaterThan(0);
      expect(content.hits).toEqual([]);
    });

    test("on the top edge where the bottom would cross the message box", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Tail:");
      await page
        .locator(SCROLLER)
        .evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      await nextFrames(page, 10);
      const strip = await showStrip(page, subject);
      await expect(strip).toHaveAttribute("data-placement", "above");

      const line = await boxOf(strip);
      const bubble = await boxOf(subject.bubble);
      expect(Math.abs(line.top - (bubble.top - 21))).toBeLessThanOrEqual(1);
      await expectStripSafe(page, strip);
    });

    test("on the top edge where the bottom would cross the thread's chip", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Threaded:");
      const strip = await showStrip(page, subject);
      await expect(strip).toHaveAttribute("data-placement", "above");
      await expectStripSafe(page, strip);
    });

    test("a tap on the same message, elsewhere or Escape takes the strip away", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");

      await showStrip(page, subject);
      await tapBubble(subject);
      await expectNoStrip(page);

      await showStrip(page, subject);
      await page.getByTestId("fixture-header-control").tap();
      await expectNoStrip(page);

      await showStrip(page, subject);
      await page.keyboard.press("Escape");
      await expectNoStrip(page);
    });

    test("a scroll of the list takes the strip away at once", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await showStrip(page, subject);

      await page.locator(SCROLLER).evaluate((el) => el.scrollBy({ top: 40 }));
      await expect(strips(page)).toHaveCount(0);
      await expect(page.locator(SELECTED)).toHaveCount(0);
    });

    test("a tap on another message moves the strip there: one strip, on the new message", async ({
      page,
    }) => {
      await openTouch(page);
      const first = await subjectOf(page, "Bot one:");
      const second = await subjectOf(page, "block:bot-hi");
      await showStrip(page, first);
      await expect(first.group).toHaveAttribute("data-courier-selected", "");

      await tapBubble(second);
      await expect(second.group).toHaveAttribute("data-courier-selected", "");
      await expect(first.group).not.toHaveAttribute(
        "data-courier-selected",
        "",
      );
      const strip = strips(page);
      await expect(strip).toHaveCount(1);
      await expect
        .poll(() => strip.evaluate((el) => getComputedStyle(el).opacity))
        .toBe("1");
      // It stands by the new message and not the old one.
      const line = await boxOf(strip);
      const bubble = await boxOf(second.bubble);
      const old = await boxOf(first.bubble);
      expect(line.top).toBeLessThan(bubble.bottom);
      expect(line.bottom).toBeGreaterThan(bubble.top);
      expect(line.top).toBeGreaterThanOrEqual(old.bottom - 0.5);
    });

    test("a link in a bubble opens as before and shows no strip", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Linked:");
      const link = subject.group.getByRole("link", { name: "the notes" });
      await page.evaluate(() => {
        window.__touchClicks = [];
        document.addEventListener(
          "click",
          (event) => {
            // Staying on the page: the click is only recorded.
            event.preventDefault();
            const target =
              event.target instanceof Element ? event.target : null;
            window.__touchClicks?.push(
              target?.closest("a")?.textContent ?? "elsewhere",
            );
          },
          true,
        );
      });

      await link.tap();
      await nextFrames(page, 6);

      expect(await page.evaluate(() => window.__touchClicks)).toEqual([
        "the notes",
      ]);
      await expectNoStrip(page);
    });

    test("the thread's chip stays clickable and shows no strip", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Threaded:");
      const chip = subject.group.getByTestId("courier-thread-chip");
      await page.evaluate(() => {
        window.__touchClicks = [];
        document.addEventListener(
          "click",
          (event) => {
            const target =
              event.target instanceof Element ? event.target : null;
            window.__touchClicks?.push(
              target?.closest('[data-testid="courier-thread-chip"]') === null
                ? "elsewhere"
                : "chip",
            );
          },
          true,
        );
      });

      await chip.tap();
      await nextFrames(page, 6);

      expect(await page.evaluate(() => window.__touchClicks)).toEqual(["chip"]);
      await expectNoStrip(page);
    });

    test("Reply takes one tap and sets the reply quote", async ({ page }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const strip = await showStrip(page, subject);

      await strip.getByRole("button", { name: "Reply" }).tap();

      await expect
        .poll(() =>
          page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
        )
        .toContain("Bot one: done.");
    });

    test("Message details takes one tap, and the strip stays while its card is open", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const strip = await showStrip(page, subject);

      await strip.getByRole("button", { name: "Message details" }).tap();
      const card = page.getByTestId("courier-message-details");
      await expect(card).toBeVisible();
      await expect(strips(page)).toHaveCount(1);

      // A tap inside the card is no tap elsewhere.
      await card.tap({ position: { x: 8, y: 8 } });
      await nextFrames(page, 6);
      await expect(card).toBeVisible();
      await expect(strips(page)).toHaveCount(1);
      await expect(subject.group).toHaveAttribute("data-courier-selected", "");
    });

    test("Escape in the open details card closes the card alone, and the next Escape takes the strip away", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const strip = await showStrip(page, subject);
      await strip.getByRole("button", { name: "Message details" }).tap();
      const card = page.getByTestId("courier-message-details");
      await expect(card).toBeVisible();

      await page.keyboard.press("Escape");

      await expect(card).toHaveCount(0);
      await expect(strips(page)).toHaveCount(1);
      await expect(
        strip.getByRole("button", { name: "Message details" }),
      ).toBeFocused();

      await page.keyboard.press("Escape");

      await expectNoStrip(page);
    });

    test("Copy text takes one tap and says Copied", async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const strip = await showStrip(page, subject);

      await strip.getByRole("button", { name: "Copy text" }).tap();

      await expect(
        page.getByRole("status").filter({ hasText: "Copied" }),
      ).toHaveCount(1);
    });

    test("the selected message shows a ring that goes when it is let go", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const other = await subjectOf(page, "block:bot-hi");
      const shadow = (target: Subject): Promise<string> =>
        target.bubble.evaluate((el) => getComputedStyle(el).boxShadow);
      const rest = await shadow(subject);
      expect(await shadow(other)).toBe(rest);

      await showStrip(page, subject);
      expect(await shadow(subject)).not.toBe(rest);
      expect(await shadow(other)).toBe(rest);

      await tapBubble(subject);
      await expectNoStrip(page);
      await expect.poll(() => shadow(subject)).toBe(rest);
    });

    test("reduced motion: the strip does not animate", async ({ page }) => {
      const animation = (strip: Locator): Promise<string> =>
        strip.evaluate((el) => getComputedStyle(el).animationName);

      await page.emulateMedia({ reducedMotion: "reduce" });
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const reduced = await animation(await showStrip(page, subject));
      expect(reduced).toBe("none");

      await tapBubble(subject);
      await expectNoStrip(page);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      // With motion the same strip does fade in, so the case is not vacuous.
      await tapBubble(subject);
      const strip = strips(page);
      await expect(strip).toHaveCount(1);
      expect(await animation(strip)).not.toBe("none");
    });
  });
}
