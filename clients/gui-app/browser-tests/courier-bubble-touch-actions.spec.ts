import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
  rowBoxes,
  settledBubble,
} from "./support/courier-bubble-line.ts";
import { fixture, nextFrames } from "./support/fixtures.ts";

// On a phone a tap on a message (or Enter/Space on it) opens the focus overlay
// over the dimmed chat: reactions pill above the message, named menu below it
// (or both above when near the list's foot), every target 44px tall, nothing in
// the list moving. Fixture `src/__tests__/browser/courier-bubble-line-room.tsx`
// with `?scene=side&extra=1`.

declare global {
  interface Window {
    __touchClicks?: string[];
    __focusAnimateKeyframes?: Array<ReadonlyArray<string>>;
  }
}

const TARGET_PX = 44;

const PHONES = [
  { name: "phone 390", width: 390, height: 844 },
  { name: "phone 360", width: 360, height: 780 },
] as const;

interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
}

/** Where a tap lands on a bubble: on its words, clear of its time and links. */
const WORDS = { x: 24, y: 12 } as const;

async function openTouchWith(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=side&extra=1${query}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

async function openTouch(page: Page, query: string): Promise<void> {
  await openTouchWith(page, query);
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
}

async function subjectOf(page: Page, text: string): Promise<Subject> {
  return settledBubble(page, text);
}

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Message actions" });
}

function menuOf(page: Page): Locator {
  return page.getByTestId("courier-focus-menu");
}

function reactionsOf(page: Page): Locator {
  return page.getByTestId("courier-focus-reactions");
}

async function tapBubble(subject: Subject): Promise<void> {
  await subject.bubble.tap({ position: WORDS });
}

/** Taps the message and waits for the overlay to open and settle its opening animation. */
async function openOverlay(page: Page, subject: Subject): Promise<Locator> {
  await tapBubble(subject);
  const dialog = dialogOf(page);
  await expect(dialog).toHaveCount(1);
  await expect(menuOf(page)).toBeVisible();
  await nextFrames(page, 14);
  return dialog;
}

async function expectNoOverlay(page: Page): Promise<void> {
  await expect(dialogOf(page)).toHaveCount(0);
}

async function scrollTopOf(page: Page): Promise<number> {
  return page.locator(SCROLLER).evaluate((el) => el.scrollTop);
}

/** The part of the list in view: above the message box over the list's foot. */
async function visibleTranscript(page: Page): Promise<{
  readonly top: number;
  readonly bottom: number;
}> {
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

for (const phone of PHONES) {
  test.describe(phone.name, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("a tap on a bot's message opens the dialog with 44px menu rows and emoji aligned below the bubble", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Bot one:");
      const bubbleBox = await boxOf(subject.bubble);

      await openOverlay(page, subject);

      const menu = menuOf(page);
      await expect(menu).toHaveAttribute("data-side", "below");
      const menuBox = await boxOf(menu);
      expect(
        Math.abs(menuBox.top - (bubbleBox.bottom + 8)),
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(menuBox.left - bubbleBox.left)).toBeLessThanOrEqual(1);

      const rows = menu.getByRole("menuitem");
      const rowCount = await rows.count();
      expect(rowCount).toBeGreaterThanOrEqual(4);
      for (let i = 0; i < rowCount; i += 1) {
        const box = await boxOf(rows.nth(i));
        expect(Math.abs(box.bottom - box.top - TARGET_PX)).toBeLessThanOrEqual(
          1,
        );
      }

      const emoji = reactionsOf(page).getByRole("button");
      await expect(emoji).toHaveCount(6);
      for (let i = 0; i < 6; i += 1) {
        const box = await boxOf(emoji.nth(i));
        expect(Math.abs(box.bottom - box.top - TARGET_PX)).toBeLessThanOrEqual(
          1,
        );
      }
    });

    test("nothing in the list moves while the overlay opens, after it settles, or after it closes", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Bot one:");
      await nextFrames(page, 10);
      const beforeRows = await rowBoxes(page);
      const beforeScroll = await scrollTopOf(page);

      await tapBubble(subject);
      const frames = await page.evaluate(async (scroller) => {
        const snapshots: Array<{
          readonly rows: Record<string, string>;
          readonly scrollTop: number;
        }> = [];
        for (let frame = 0; frame < 10; frame += 1) {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
          const rows: Record<string, string> = {};
          for (const row of document.querySelectorAll("[data-row-key]")) {
            const { top, height } = row.getBoundingClientRect();
            rows[row.getAttribute("data-row-key") ?? ""] =
              `${String(top)}+${String(height)}`;
          }
          snapshots.push({
            rows,
            scrollTop:
              document.querySelector(scroller)?.scrollTop ?? Number.NaN,
          });
        }
        return snapshots;
      }, SCROLLER);

      for (const frame of frames) {
        expect(frame.rows).toEqual(beforeRows);
        expect(frame.scrollTop).toBe(beforeScroll);
      }

      await expect(dialogOf(page)).toHaveCount(1);
      await nextFrames(page, 10);
      expect(await rowBoxes(page)).toEqual(beforeRows);
      expect(await scrollTopOf(page)).toBe(beforeScroll);

      await page.keyboard.press("Escape");
      await expectNoOverlay(page);
      expect(await rowBoxes(page)).toEqual(beforeRows);
      expect(await scrollTopOf(page)).toBe(beforeScroll);
    });

    test("a person's own message shows no reaction buttons and aligns the menu's right edge with the bubble", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Own one:");
      const bubbleBox = await boxOf(subject.bubble);

      await openOverlay(page, subject);

      await expect(reactionsOf(page).getByRole("button")).toHaveCount(0);
      const menuBox = await boxOf(menuOf(page));
      expect(Math.abs(menuBox.right - bubbleBox.right)).toBeLessThanOrEqual(1);
    });

    test("a message near the list's foot places the menu above it", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Plain line 1");
      const view = await visibleTranscript(page);
      const current = await boxOf(subject.bubble);
      await page.locator(SCROLLER).evaluate(
        (el, delta) => {
          el.scrollBy({ top: delta });
        },
        current.bottom - (view.bottom - 12),
      );
      await nextFrames(page, 10);
      const bubbleBox = await boxOf(subject.bubble);

      await openOverlay(page, subject);

      const menu = menuOf(page);
      await expect(menu).toHaveAttribute("data-side", "above");
      const menuBox = await boxOf(menu);
      expect(
        Math.abs(menuBox.bottom - (bubbleBox.top - 8)),
      ).toBeLessThanOrEqual(1);
    });

    test("a tap on the dim closes the overlay", async ({ page }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      const bubbleBox = await boxOf(subject.bubble);
      await openOverlay(page, subject);

      // To the right of the narrow bot bubble: lands on the dim path outside its hole.
      await page.touchscreen.tap(
        phone.width - 16,
        (bubbleBox.top + bubbleBox.bottom) / 2,
      );

      await expectNoOverlay(page);
    });

    test("a tap on the same message's words closes the overlay", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);

      await tapBubble(subject);

      await expectNoOverlay(page);
    });

    test("Escape closes the overlay and returns focus to the bubble", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);

      await page.keyboard.press("Escape");

      await expectNoOverlay(page);
      await expect(subject.bubble).toBeFocused();
    });

    test("Reply closes the overlay and sets the reply quote", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);

      await menuOf(page).getByRole("menuitem", { name: "Reply" }).tap();

      await expectNoOverlay(page);
      await expect
        .poll(() =>
          page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
        )
        .toContain("Bot one: done.");
    });

    test("Copy text closes the overlay and shows the Copied toast", async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);

      await menuOf(page).getByRole("menuitem", { name: "Copy text" }).tap();

      await expectNoOverlay(page);
      await expect(
        page.locator("[data-sonner-toast]").filter({ hasText: "Copied" }),
      ).toBeVisible();
    });

    test("Message details opens its card while the overlay stays, and Escape closes both", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);

      await menuOf(page)
        .getByRole("menuitem", { name: "Message details" })
        .tap();
      const card = page.getByTestId("courier-message-details");
      await expect(card).toBeVisible();
      await expect(dialogOf(page)).toHaveCount(1);

      await page.keyboard.press("Escape");

      await expect(card).toHaveCount(0);
      await expectNoOverlay(page);
    });

    test("a tap on a link in a bubble opens nothing", async ({ page }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Linked:");
      const link = subject.group.getByRole("link", { name: "the notes" });
      await page.evaluate(() => {
        window.__touchClicks = [];
        document.addEventListener(
          "click",
          (event) => {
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
      await expectNoOverlay(page);
    });

    test("a tap on the thread chip opens nothing", async ({ page }) => {
      await openTouch(page, "");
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
      await expectNoOverlay(page);
    });

    test("a tap on Show more opens nothing", async ({ page }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Cap own:");
      const more = subject.group.getByRole("button", { name: /Show more/ });
      await expect(more).toHaveCount(1);

      await more.tap();
      await nextFrames(page, 6);

      await expectNoOverlay(page);
    });

    test("a long press over 500ms on the words opens nothing", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      const box = await boxOf(subject.bubble);
      const x = box.left + WORDS.x;
      const y = box.top + WORDS.y;
      const client = await page.context().newCDPSession(page);

      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      await page.waitForTimeout(600);
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await nextFrames(page, 6);

      await expectNoOverlay(page);
    });

    test("Enter on a focused bubble opens with Reply focused, ArrowDown moves down, Tab reaches the pill, and Escape returns focus", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();

      await page.keyboard.press("Enter");

      const menu = menuOf(page);
      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menu.getByRole("menuitem", { name: "Reply" })).toBeFocused();

      await page.keyboard.press("ArrowDown");
      await expect(
        menu.getByRole("menuitem", { name: "Create thread" }),
      ).toBeFocused();

      await page.keyboard.press("Tab");
      await expect(
        reactionsOf(page).getByRole("button", { name: "Thumbs up" }),
      ).toBeFocused();

      await page.keyboard.press("Tab");
      await expect(menu.getByRole("menuitem", { name: "Reply" })).toBeFocused();

      await page.keyboard.press("Escape");
      await expectNoOverlay(page);
      await expect(subject.bubble).toBeFocused();
    });

    test("holding Enter opens the overlay once and repeats do not trigger Reply", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      expect(
        await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      ).toBeNull();

      await page.keyboard.down("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await nextFrames(page, 10);
      await page.keyboard.up("Enter");

      await expect(dialogOf(page)).toHaveCount(1);
      expect(
        await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      ).toBeNull();
    });

    test("Tab on a focused bubble does not open the overlay", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();

      await page.keyboard.press("Tab");
      await nextFrames(page, 6);

      await expectNoOverlay(page);
    });

    test("the sr-only Message actions button opens the overlay and focuses the first menu row", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      const trigger = subject.group.locator("[data-courier-touch-trigger]");
      await expect(trigger).toHaveAccessibleName("Message actions");

      await trigger.focus();
      await page.keyboard.press("Enter");

      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menuOf(page).getByRole("menuitem").first()).toBeFocused();
    });

    test("the menu follows a 40px scroll on the next frame and closes when the bubble scrolls out of view", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);
      const before = await boxOf(menuOf(page));

      await page.locator(SCROLLER).evaluate((el) => {
        el.scrollTop += 40;
      });
      await nextFrames(page, 2);

      const after = await boxOf(menuOf(page));
      expect(Math.abs(after.top - (before.top - 40))).toBeLessThanOrEqual(1.5);

      await page.locator(SCROLLER).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });

      await expectNoOverlay(page);
    });

    test("reduced motion runs no animation whose keyframes set transform", async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Bot one:");
      await page.evaluate(() => {
        const recorded: Array<ReadonlyArray<string>> = [];
        window.__focusAnimateKeyframes = recorded;
        // Every frame, the overlay's running animations and the properties
        // their keyframes set.
        const watch = (): void => {
          for (const animation of document.getAnimations()) {
            const effect = animation.effect;
            if (!(effect instanceof KeyframeEffect)) continue;
            const target = effect.target;
            if (target === null) continue;
            if (target.closest('[data-testid="courier-focus"]') === null) {
              continue;
            }
            recorded.push(
              effect.getKeyframes().flatMap((frame) => Object.keys(frame)),
            );
          }
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      });

      await openOverlay(page, subject);

      const recorded = await page.evaluate(
        () => window.__focusAnimateKeyframes ?? [],
      );
      expect(recorded.length).toBeGreaterThan(0);
      for (const keys of recorded) {
        expect(keys).not.toContain("transform");
      }
    });

    test("Jump to latest keeps its place when the overlay opens", async ({
      page,
    }) => {
      await openTouch(page, "");
      await page.locator(SCROLLER).evaluate((el) => el.scrollTo({ top: 0 }));
      await nextFrames(page, 12);
      const pill = page.getByRole("button", { name: "Scroll to end" });
      await expect(pill).toBeVisible();
      const before = await boxOf(pill);
      const subject = await subjectOf(page, "Bot one:");

      await openOverlay(page, subject);

      expect(await boxOf(pill)).toEqual(before);
    });
  });
}

test.describe("a narrow window with a mouse", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a click on a bubble opens the overlay", async ({ page }) => {
    await openTouchWith(page, "");
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(false);
    const subject = await subjectOf(page, "Bot one:");

    await subject.bubble.click({ position: WORDS });

    await expect(dialogOf(page)).toHaveCount(1);
    await expect(menuOf(page)).toBeVisible();
  });
});
