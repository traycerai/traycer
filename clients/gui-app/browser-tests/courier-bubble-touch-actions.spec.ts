import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
  contentUnder,
  layoutOf,
  settledBubble,
  textLinesUnder,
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
    __mostStrips?: { most: number };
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

/** Every button of the strip is what a touch at its centre reaches. */
async function expectTargetsHit(strip: Locator): Promise<void> {
  const buttons = strip.getByRole("button");
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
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
      `button ${String(i)} at its centre`,
    ).toBe(true);
  }
}

async function scrollTopOf(page: Page): Promise<number> {
  return page.locator(SCROLLER).evaluate((el) => el.scrollTop);
}

/** The element that has focus: its aria-label and whether it is inside the strip layer. */
async function focusedNow(page: Page): Promise<{
  readonly label: string | null;
  readonly inLayer: boolean;
}> {
  return page.evaluate((layer) => {
    const active = document.activeElement;
    return {
      label: active?.getAttribute("aria-label") ?? null,
      inLayer:
        active !== null &&
        (document.querySelector(layer)?.contains(active) ?? false),
    };
  }, LAYER);
}

for (const phone of PHONES) {
  test.describe(`${phone.name}: by key`, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("Enter on a focused message opens its actions with Reply focused, and Enter on the message again closes them", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();

      await page.keyboard.press("Enter");

      await expect(strips(page)).toHaveCount(1);
      await expect(
        strips(page).getByRole("button", { name: "Reply" }),
      ).toBeFocused();

      await subject.bubble.focus();
      await page.keyboard.press("Enter");

      await expectNoStrip(page);
    });

    test("Space opens the actions too, and closes them from the message", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();

      await page.keyboard.press("Space");

      await expect(
        strips(page).getByRole("button", { name: "Reply" }),
      ).toBeFocused();

      await subject.bubble.focus();
      await page.keyboard.press("Space");

      await expectNoStrip(page);
    });

    test("the strip is a toolbar named 'Message actions' that arrow keys, Home and End move along", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      const toolbar = page.getByRole("toolbar", { name: "Message actions" });
      await expect(toolbar).toHaveCount(1);
      const focused = async (name: string): Promise<void> => {
        await expect(toolbar.getByRole("button", { name })).toBeFocused();
      };
      await focused("Reply");

      await page.keyboard.press("ArrowRight");
      await focused("Create thread");
      await page.keyboard.press("ArrowRight");
      await focused("Message details");
      await page.keyboard.press("End");
      await focused("Copy text");
      await page.keyboard.press("ArrowRight");
      await focused("Reply");
      await page.keyboard.press("ArrowLeft");
      await focused("Copy text");
      await page.keyboard.press("Home");
      await focused("Reply");
    });

    test("Tab on a message does not open its actions", async ({ page }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();

      await page.keyboard.press("Tab");

      await expectNoStrip(page);
      expect((await focusedNow(page)).inLayer).toBe(false);
    });

    test("Tab from inside the strip lands on the message's own link, and the strip is closed", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Linked:");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(strips(page)).toHaveCount(1);

      await page.keyboard.press("Tab");

      await expect(
        subject.group.getByRole("link", { name: "the notes" }),
      ).toBeFocused();
      await expectNoStrip(page);
    });

    test("Tab from inside the strip lands on the message's own thread chip", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Threaded:");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(strips(page)).toHaveCount(1);

      await page.keyboard.press("Tab");

      await expect(
        subject.group.getByTestId("courier-thread-chip"),
      ).toBeFocused();
      await expectNoStrip(page);
    });

    test("Shift+Tab from inside the strip lands on what precedes the message, and the strip is closed", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(strips(page)).toHaveCount(1);

      await page.keyboard.press("Shift+Tab");

      await expectNoStrip(page);
      const before = await subject.group.evaluate((group) => {
        const active = document.activeElement;
        return (
          active !== null &&
          !group.contains(active) &&
          (group.compareDocumentPosition(active) &
            Node.DOCUMENT_POSITION_PRECEDING) !==
            0
        );
      });
      expect(before).toBe(true);
    });

    test("Tab from the last message's strip never lands on the hidden 'Jump to latest' pill", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Tail:");
      // The list rests at its end, where the pill is drawn but hidden.
      const pill = page.getByText("Jump to latest");
      expect(
        await pill.evaluate((el) =>
          Number(getComputedStyle(el.closest("button") ?? el).opacity),
        ),
      ).toBe(0);
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(strips(page)).toHaveCount(1);

      await page.keyboard.press("Tab");

      await expectNoStrip(page);
      const onPill = await page.evaluate(() => {
        const active = document.activeElement;
        return (
          active?.closest("button")?.textContent.includes("Jump to latest") ===
          true
        );
      });
      expect(onPill).toBe(false);
    });

    test("Escape in the strip takes it away, returns to the message and leaves the list where it is", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(strips(page)).toHaveCount(1);
      const before = await scrollTopOf(page);

      await page.keyboard.press("Escape");

      await expectNoStrip(page);
      await expect(subject.bubble).toBeFocused();
      expect(Math.abs((await scrollTopOf(page)) - before)).toBeLessThanOrEqual(
        1,
      );
    });

    test("a person's own message is reached the same way", async ({ page }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Own one:");
      await subject.bubble.focus();

      await page.keyboard.press("Enter");

      await expect(
        strips(page).getByRole("button", { name: "Reply" }),
      ).toBeFocused();
    });

    for (const [label, text] of [
      ["a bot's", "Bot one:"],
      ["a person's", "Own one:"],
    ] as const) {
      test(`${label} bubble a key focused shows a focus ring, and one a tap focused does not`, async ({
        page,
      }) => {
        await openTouch(page);
        const subject = await subjectOf(page, text);
        const ring = (): Promise<string> =>
          subject.group.evaluate((group) => {
            const frame =
              group.querySelector("[data-courier-bubble]") ??
              group.querySelector(":scope > [tabindex]");
            if (frame === null) throw new Error("no bubble");
            // The bot's bubble itself, or a person's bubble inside its frame.
            return [frame, ...frame.querySelectorAll(":scope > *")]
              .map((el) => getComputedStyle(el).boxShadow)
              .join("|");
          });
        const rest = await ring();

        // A key was the last input, so the focus is a key's.
        await page.keyboard.press("Shift");
        await subject.bubble.focus();
        const keyed = await ring();
        expect(
          await subject.bubble.evaluate((el) => el.matches(":focus-visible")),
        ).toBe(true);
        expect(keyed).not.toBe(rest);
        expect(keyed).toContain("rgb");

        await subject.bubble.evaluate((el) => {
          el.blur();
        });
        await tapBubble(subject);
        expect(
          await subject.bubble.evaluate((el) => el.matches(":focus-visible")),
        ).toBe(false);
        // What a tap shows is the selection's ring, not the focus ring.
        expect(await ring()).not.toBe(keyed);
      });
    }

    test("the first click after a drag that scrolled the list selects the message", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      const client = await page.context().newCDPSession(page);
      const view = await visibleTranscript(page);
      const x = 200;
      const y0 = view.bottom - 40;
      const before = await scrollTopOf(page);
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y: y0 }],
      });
      for (let step = 1; step <= 8; step += 1) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y0 - step * 12 }],
        });
      }
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect.poll(() => scrollTopOf(page)).not.toBe(before);
      await subjectOf(page, "Bot one:");
      // The press that began the drag was cancelled; once past the long-press
      // time (500ms) a click a key or assistive technology makes has no press
      // of its own to be measured from, and must still select.
      await page.waitForTimeout(650);

      await subject.bubble.evaluate((el) => {
        if (el instanceof HTMLElement) el.click();
      });

      await expect(strips(page)).toHaveCount(1);
    });
  });
}

test.describe("a narrow window with a mouse", () => {
  // The width alone makes it the touch line: a keyboard and a mouse there
  // reach the actions as they do on a phone.
  test.use({ viewport: { width: 390, height: 844 } });

  test("a click shows the strip over the list, and a key from the message reaches Reply", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=side&extra=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await nextFrames(page, 10);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(false);
    const subject = await subjectOf(page, "Bot one:");

    await subject.bubble.click({ position: WORDS });
    await expect(strips(page)).toHaveCount(1);
    await page.getByTestId("fixture-header-control").click();
    await expectNoStrip(page);

    await subject.bubble.focus();
    await page.keyboard.press("Enter");

    await expect(
      strips(page).getByRole("button", { name: "Reply" }),
    ).toBeFocused();
  });
});

/** Scrolls the list so that the message's bubble has `slice` px showing at the list's top (`top`) or foot. */
async function scrollToSlice(
  page: Page,
  subject: Subject,
  where: "top" | "foot",
  slice: number,
): Promise<{ readonly x: number; readonly y: number }> {
  const view = await visibleTranscript(page);
  const bubble = await boxOf(subject.bubble);
  const delta =
    where === "top"
      ? bubble.bottom - (view.top + slice)
      : bubble.top - (view.bottom - slice);
  await page.locator(SCROLLER).evaluate((el, by) => {
    el.scrollBy({ top: by });
  }, delta);
  await nextFrames(page, 12);
  const now = await boxOf(subject.bubble);
  return {
    x: now.left + 24,
    y: where === "top" ? view.top + slice / 2 : view.bottom - slice / 2,
  };
}

for (const phone of PHONES) {
  test.describe(`${phone.name}: in view`, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    for (const where of ["top", "foot"] as const) {
      // The coordinator is choosing the fallback where no spot is clear of the
      // text below a top sliver: that case waits on it.
      test(`a message with under 44px of it showing at the list's ${where}: the whole strip is in view and every target is reachable`, async ({
        page,
      }) => {
        test.fixme(
          where === "top",
          "waits on the coordinator's choice of fallback for a top sliver",
        );
        await openTouch(page);
        const subject = await subjectOf(page, "Bot twelve line 1");
        const point = await scrollToSlice(page, subject, where, 20);

        await page.touchscreen.tap(point.x, point.y);

        const strip = strips(page);
        await expect(strip).toHaveCount(1);
        await expect
          .poll(() => strip.evaluate((el) => getComputedStyle(el).opacity))
          .toBe("1");
        await expectStripSafe(page, strip);
        await expectTargetsHit(strip);
        // Where there is room it is shown, and it covers no line of text: the
        // painted middle 22px of the targets, or the whole of one beside.
        const line = await boxOf(strip);
        const beside =
          (await strip.getAttribute("data-placement")) === "beside";
        const painted = beside
          ? line
          : { ...line, top: line.top + 11, bottom: line.bottom - 11 };
        expect(await textLinesUnder(page, painted)).toEqual([]);
      });
    }

    test("a real tap at a control under a clipped stack reaches the control, not the strip", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Threaded:");
      const chip = subject.group.getByTestId("courier-thread-chip");
      await tapBubble(subject);
      await expect(strips(page)).toHaveCount(1);
      const box = await boxOf(chip);
      // Recorded from here on: the tap that showed the strip is not the one read.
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
                : "courier-thread-chip",
            );
          },
          true,
        );
      });

      await page.touchscreen.tap(box.left + 30, box.top + 2);

      expect(await page.evaluate(() => window.__touchClicks)).toEqual([
        "courier-thread-chip",
      ]);
    });

    test("the strip stays clear of the 'Jump to latest' pill", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Cap bot:");
      const pill = page.getByText("Jump to latest");
      // The list opens at its end; the pill stands once the reader is above it.
      await page.locator(SCROLLER).evaluate((el) => el.scrollBy({ top: -300 }));
      await expect(pill).toBeVisible();
      // The message's foot where the pill stands, so the strip's usual place
      // below it is the pill's.
      const pillBox = await boxOf(pill);
      const bubble = await boxOf(subject.bubble);
      await page.locator(SCROLLER).evaluate(
        (el, by) => {
          el.scrollBy({ top: by });
        },
        bubble.bottom - (pillBox.top + 6),
      );
      await nextFrames(page, 12);

      const strip = await showStrip(page, subject);

      await expectStripSafe(page, strip);
      const line = await boxOf(strip);
      const pillNow = await boxOf(pill);
      expect(
        line.left >= pillNow.right ||
          line.right <= pillNow.left ||
          line.top >= pillNow.bottom ||
          line.bottom <= pillNow.top,
      ).toBe(true);
    });

    test("a tap on 'Show more' inside a message selects nothing", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Cap own:");
      const more = subject.group.getByRole("button", { name: /Show more/ });
      await expect(more).toHaveCount(1);

      await more.tap();

      await expectNoStrip(page);
    });

    test("one strip shows through a rapid deselect and reselect", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Bot one:");
      await page.evaluate((layer) => {
        const target = document.querySelector(layer);
        if (target === null) throw new Error("no layer");
        const seen = { most: 0 };
        window.__mostStrips = seen;
        new MutationObserver(() => {
          seen.most = Math.max(
            seen.most,
            target.querySelectorAll('[data-testid="courier-bubble-line"]')
              .length,
          );
        }).observe(target, { childList: true, subtree: true });
      }, LAYER);
      const box = await boxOf(subject.bubble);
      const x = box.left + WORDS.x;
      const y = box.top + WORDS.y;

      await page.touchscreen.tap(x, y);
      await expect(strips(page)).toHaveCount(1);
      await page.touchscreen.tap(x, y);
      await page.touchscreen.tap(x, y);

      await expect(strips(page)).toHaveCount(1);
      await nextFrames(page, 30);
      expect(await page.evaluate(() => window.__mostStrips?.most)).toBe(1);
    });

    test("no message draws listeners of its own for the tap and the key", async ({
      page,
    }) => {
      await openTouch(page);
      const client = await page.context().newCDPSession(page);
      const bubbles = await page.evaluate(
        () =>
          document.querySelectorAll(
            "[data-courier-bubble], [data-user-message-display] > [tabindex]",
          ).length,
      );
      expect(bubbles).toBeGreaterThan(3);
      const types = new Set(["click", "pointerdown", "keydown"]);
      const own: string[] = [];
      for (let i = 0; i < bubbles; i += 1) {
        const { result } = await client.send("Runtime.evaluate", {
          expression: `document.querySelectorAll('[data-courier-bubble], [data-user-message-display] > [tabindex]')[${String(i)}]`,
        });
        if (result.objectId === undefined) continue;
        const { listeners } = await client.send(
          "DOMDebugger.getEventListeners",
          { objectId: result.objectId },
        );
        for (const listener of listeners) {
          if (types.has(listener.type))
            own.push(`${String(i)}:${listener.type}`);
        }
      }
      expect(own).toEqual([]);
    });

    test("an own message's strip stays in the pane as its actions change, with the same message selected", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Own twelve line 1");
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("copy-only"),
      );
      await nextFrames(page, 10);
      const bubbleBefore = await boxOf(subject.bubble);
      await showStrip(page, subject);
      const strip = strips(page);
      await expect(strip.getByRole("button")).toHaveCount(1);
      await expectStripSafe(page, strip);
      await expectTargetsHit(strip);

      for (const [mode, count] of [
        ["four", 4],
        ["five", 5],
      ] as const) {
        await page.evaluate(
          (next) => window.__courierBubbleLineRoom?.setOwnActions(next),
          mode,
        );
        await expect(strip.getByRole("button")).toHaveCount(count);
        await nextFrames(page, 10);
        await expect(subject.group).toHaveAttribute(
          "data-courier-selected",
          "",
        );
        await expect(strip).toHaveCount(1);
        expect(await boxOf(subject.bubble)).toEqual(bubbleBefore);
        await expectStripSafe(page, strip);
        await expectTargetsHit(strip);
      }
    });

    test("a message box that grows over the list's foot moves an open strip clear of it", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Cap bot:");
      const view = await visibleTranscript(page);
      const bubble = await boxOf(subject.bubble);
      await page.locator(SCROLLER).evaluate(
        (el, by) => {
          el.scrollBy({ top: by });
        },
        bubble.bottom - (view.bottom - 60),
      );
      await nextFrames(page, 12);
      const strip = await showStrip(page, subject);
      await expectStripSafe(page, strip);

      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setComposerInset(150),
      );
      await nextFrames(page, 12);

      await expect(strip).toHaveCount(1);
      const grown = await visibleTranscript(page);
      expect(grown.bottom).toBeLessThan(view.bottom - 100);
      await expectStripSafe(page, strip);
      await expectTargetsHit(strip);
    });

    test("a shorter window moves an open strip into the part still in view", async ({
      page,
    }) => {
      await openTouch(page);
      const subject = await subjectOf(page, "Cap bot:");
      const view = await visibleTranscript(page);
      const bubble = await boxOf(subject.bubble);
      await page.locator(SCROLLER).evaluate(
        (el, by) => {
          el.scrollBy({ top: by });
        },
        bubble.bottom - (view.bottom - 60),
      );
      await nextFrames(page, 12);
      const strip = await showStrip(page, subject);

      await page.setViewportSize({
        width: phone.width,
        height: phone.height - 100,
      });
      await nextFrames(page, 12);

      await expect(strip).toHaveCount(1);
      await expectStripSafe(page, strip);
      await expectTargetsHit(strip);
    });

    test("a 20px root font keeps every target in view", async ({ page }) => {
      await openTouch(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "20px";
      });
      await nextFrames(page, 10);
      const subject = await subjectOf(page, "Tail:");
      await page
        .locator(SCROLLER)
        .evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      await nextFrames(page, 10);

      const strip = await showStrip(page, subject);

      await expectStripSafe(page, strip);
      const view = await visibleTranscript(page);
      const buttons = strip.getByRole("button");
      for (let i = 0; i < (await buttons.count()); i += 1) {
        const box = await boxOf(buttons.nth(i));
        expect(box.bottom).toBeLessThanOrEqual(view.bottom + 0.5);
        expect(box.top).toBeGreaterThanOrEqual(view.top - 0.5);
      }
    });
  });
}
