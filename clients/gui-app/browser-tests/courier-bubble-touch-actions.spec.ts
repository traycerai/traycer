import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  SCROLLER,
  boxOf,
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

async function openFullTouch(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}?extra=1${query}`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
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

async function bodyPoint(subject: Subject): Promise<{ x: number; y: number }> {
  return subject.bubble.evaluate((bubble) => {
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    let text: Text | null;
    while ((text = walker.nextNode() as Text | null) !== null) {
      if (!text.textContent.trim()) continue;
      if (
        text.parentElement?.closest("a, button, [data-courier-thread-chip]")
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(text);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
    }
    throw new Error("bubble has no tappable body text");
  });
}

async function bodyPointWithinVisibleList(
  subject: Subject,
): Promise<{ x: number; y: number }> {
  return subject.bubble.evaluate((bubble, scrollerSelector) => {
    const scroller = document.querySelector(scrollerSelector);
    if (!(scroller instanceof HTMLElement)) throw new Error("scroller missing");
    const scrollerBox = scroller.getBoundingClientRect();
    const endInset = Number.parseFloat(
      getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
    );
    const keyboardInset = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--keyboard-inset",
      ),
    );
    const visibleTop = Math.max(0, scrollerBox.top);
    const visibleBottom = Math.min(
      scrollerBox.bottom - (Number.isFinite(endInset) ? endInset : 0),
      window.innerHeight - (Number.isFinite(keyboardInset) ? keyboardInset : 0),
    );
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    let text: Text | null;
    while ((text = walker.nextNode() as Text | null) !== null) {
      if (!text.textContent.trim()) continue;
      if (
        text.parentElement?.closest("a, button, [data-courier-thread-chip]")
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) {
        const top = Math.max(rect.top, visibleTop);
        const bottom = Math.min(rect.bottom, visibleBottom);
        const left = Math.max(rect.left, scrollerBox.left);
        const right = Math.min(rect.right, scrollerBox.right);
        if (bottom <= top || right <= left) continue;
        const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        if (hit !== null && bubble.contains(hit)) return point;
      }
    }
    throw new Error("bubble has no tappable text in the visible list band");
  }, SCROLLER);
}

async function tapBubble(subject: Subject): Promise<void> {
  const point = await bodyPoint(subject);
  await subject.bubble.page().touchscreen.tap(point.x, point.y);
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

async function hitIsIn(
  locator: Locator,
  x: number,
  y: number,
): Promise<boolean> {
  return locator.evaluate(
    (element, point) =>
      element.contains(document.elementFromPoint(point.x, point.y)),
    { x, y },
  );
}

/**
 * Every row in view, by its key. A row counts from its first whole pixel: rows
 * not measured yet stand at estimates in parts of a pixel, so the end of the
 * list can rest up to half a pixel off the foot of its view.
 */
async function visibleRowBoxes(
  page: Page,
  excludedRowKey: string | undefined,
): Promise<Record<string, string>> {
  return page.evaluate(
    ({ scrollerSelector, excludedRowKey }) => {
      const scroller = document.querySelector(scrollerSelector);
      if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
      const view = scroller.getBoundingClientRect();
      const boxes: Record<string, string> = {};
      for (const row of document.querySelectorAll("[data-row-key]")) {
        if (row.getAttribute("data-row-key") === excludedRowKey) continue;
        const rect = row.getBoundingClientRect();
        if (rect.bottom < view.top + 1 || rect.top > view.bottom - 1) continue;
        boxes[row.getAttribute("data-row-key") ?? ""] =
          `${String(rect.top)}+${String(rect.height)}`;
      }
      return boxes;
    },
    { scrollerSelector: SCROLLER, excludedRowKey },
  );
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
      const beforeRows = await visibleRowBoxes(page, undefined);
      const beforeBubble = await boxOf(subject.bubble);
      const beforeScroll = await scrollTopOf(page);
      const beforeHeight = await page
        .locator(SCROLLER)
        .evaluate((el) => el.scrollHeight);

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
          const viewport = document
            .querySelector(scroller)
            ?.getBoundingClientRect();
          for (const row of document.querySelectorAll("[data-row-key]")) {
            const { top, bottom, height } = row.getBoundingClientRect();
            if (
              viewport === undefined ||
              bottom <= viewport.top ||
              top >= viewport.bottom
            )
              continue;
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
      expect(await visibleRowBoxes(page, undefined)).toEqual(beforeRows);
      expect(await boxOf(subject.bubble)).toEqual(beforeBubble);
      expect(await scrollTopOf(page)).toBe(beforeScroll);
      expect(
        await page.locator(SCROLLER).evaluate((el) => el.scrollHeight),
      ).toBe(beforeHeight);

      await page.keyboard.press("Escape");
      const closing = await page.evaluate(async (scroller) => {
        const frames: Array<{
          dialog: boolean;
          rows: Record<string, string>;
          scrollTop: number;
        }> = [];
        for (let frame = 0; frame < 12; frame += 1) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          const rows: Record<string, string> = {};
          const viewport = document
            .querySelector(scroller)
            ?.getBoundingClientRect();
          for (const row of document.querySelectorAll("[data-row-key]")) {
            const { top, bottom, height } = row.getBoundingClientRect();
            if (
              viewport === undefined ||
              bottom <= viewport.top ||
              top >= viewport.bottom
            )
              continue;
            rows[row.getAttribute("data-row-key") ?? ""] =
              `${String(top)}+${String(height)}`;
          }
          frames.push({
            dialog:
              document.querySelector('[data-testid="courier-focus"]') !== null,
            rows,
            scrollTop:
              document.querySelector(scroller)?.scrollTop ?? Number.NaN,
          });
        }
        return {
          frames,
          scrollTop: document.querySelector(scroller)?.scrollTop ?? Number.NaN,
        };
      }, SCROLLER);
      expect(closing.frames.some((frame) => !frame.dialog)).toBe(true);
      for (const frame of closing.frames) {
        expect(frame.rows).toEqual(beforeRows);
        expect(frame.scrollTop).toBe(beforeScroll);
      }
      expect(closing.scrollTop).toBe(beforeScroll);
    });

    test("a running turn holds the chat still while a send is appended, then follows after dismissal", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "block:running-three");
      await page.locator(SCROLLER).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await nextFrames(page, 8);
      await openOverlay(page, subject);
      const rowKey = await subject.bubble.evaluate((bubble) => {
        const row = bubble.closest("[data-row-key]");
        const key = row?.getAttribute("data-row-key");
        if (key === null || key === undefined) throw new Error("no row key");
        return key;
      });
      const beforeBubble = await boxOf(subject.bubble);
      const beforeRows = await visibleRowBoxes(page, rowKey);
      const beforeScroll = await scrollTopOf(page);
      const beforeHeight = await page
        .locator(SCROLLER)
        .evaluate((el) => el.scrollHeight);
      await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
      await expect
        .poll(() => page.locator(SCROLLER).evaluate((el) => el.scrollHeight))
        .toBeGreaterThan(beforeHeight);
      await nextFrames(page, 10);
      expect(await boxOf(subject.bubble)).toEqual(beforeBubble);
      expect(await visibleRowBoxes(page, rowKey)).toEqual(beforeRows);
      expect(await scrollTopOf(page)).toBe(beforeScroll);
      await expect(dialogOf(page)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect
        .poll(async () => {
          const node = page.locator(SCROLLER);
          return node.evaluate(
            (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
          );
        })
        .toBeLessThanOrEqual(1);
    });

    test("a running turn holds the chat still through repeated row growth", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "block:running-three");
      await page.locator(SCROLLER).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await nextFrames(page, 8);
      await openOverlay(page, subject);
      const rowKey = await subject.bubble.evaluate((bubble) => {
        const row = bubble.closest("[data-row-key]");
        const key = row?.getAttribute("data-row-key");
        if (key === null || key === undefined) throw new Error("no row key");
        return key;
      });
      const beforeBubble = await boxOf(subject.bubble);
      const beforeRows = await visibleRowBoxes(page, rowKey);
      const beforeScroll = await scrollTopOf(page);

      for (let index = 0; index < 10; index += 1) {
        const beforeHeight = await page
          .locator(SCROLLER)
          .evaluate((el) => el.scrollHeight);
        await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
        await expect
          .poll(() => page.locator(SCROLLER).evaluate((el) => el.scrollHeight))
          .toBeGreaterThan(beforeHeight);
        await nextFrames(page, 3);
        expect(await boxOf(subject.bubble)).toEqual(beforeBubble);
        expect(await visibleRowBoxes(page, rowKey)).toEqual(beforeRows);
        expect(await scrollTopOf(page)).toBe(beforeScroll);
      }
      await expect(dialogOf(page)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect
        .poll(async () => {
          const node = page.locator(SCROLLER);
          return node.evaluate(
            (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
          );
        })
        .toBeLessThanOrEqual(1);
    });

    test("same-message word edits close the overlay while action-only updates keep it open", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Own twelve");
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("five"),
      );
      await openOverlay(page, subject);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("four"),
      );
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Edit" }),
      ).toHaveCount(0);
      await expect(dialogOf(page)).toHaveCount(1);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnText("Own twelve edited"),
      );
      await expectNoOverlay(page);
    });

    test("a retained hidden chat closes its overlay", async ({ page }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);
      await page.evaluate(() => {
        const tile = document.querySelector('[data-testid="chat-tile"]');
        if (!(tile instanceof HTMLElement))
          throw new Error("chat tile missing");
        tile.classList.add("invisible", "opacity-0");
        tile.setAttribute("aria-hidden", "true");
        tile.setAttribute("inert", "");
      });
      await expectNoOverlay(page);
    });

    const closePaths = [
      "dim",
      "escape",
      "close",
      "reply",
      "emoji",
      "details",
      "hidden",
      "tap",
      "words",
      "unmount",
    ] as const;
    for (const path of closePaths) {
      test(`closing by ${path} releases the chat hold`, async ({ page }) => {
        await openTouch(page, "&react=1");
        const subject = await subjectOf(page, "block:running-three");
        await page.locator(SCROLLER).evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await nextFrames(page, 6);
        await openOverlay(page, subject);
        if (path === "dim") {
          const bounds = await page
            .getByTestId("courier-focus-dim")
            .boundingBox();
          if (bounds === null) throw new Error("dim has no bounds");
          await page.touchscreen.tap(14, Math.max(16, bounds.y + 16));
        } else if (path === "escape") {
          await page.keyboard.press("Escape");
        } else if (path === "close") {
          const close = page.getByRole("button", { name: "Close" });
          await close.focus();
          await page.keyboard.press("Enter");
        } else if (path === "reply") {
          await menuOf(page).getByRole("menuitem", { name: "Reply" }).tap();
        } else if (path === "emoji") {
          await reactionsOf(page)
            .getByRole("button", { name: "Thumbs up" })
            .tap();
        } else if (path === "details") {
          await menuOf(page)
            .getByRole("menuitem", { name: "Message details" })
            .tap();
          await page.keyboard.press("Escape");
        } else if (path === "hidden") {
          await page.evaluate(() => {
            const tile = document.querySelector('[data-testid="chat-tile"]');
            if (!(tile instanceof HTMLElement))
              throw new Error("chat tile missing");
            tile.classList.add("invisible", "opacity-0");
            tile.setAttribute("aria-hidden", "true");
            tile.setAttribute("inert", "");
          });
        } else if (path === "tap") {
          await tapBubble(subject);
        } else if (path === "words") {
          await page.evaluate(() =>
            window.__courierBubbleLineRoom?.setRunningText(
              "block:running-three edited",
            ),
          );
        } else {
          await page.evaluate(() =>
            window.__courierBubbleLineRoom?.unbindScope(),
          );
        }
        await expectNoOverlay(page);
        const beforeHeight = await page
          .locator(SCROLLER)
          .evaluate((el) => el.scrollHeight);
        await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
        await expect
          .poll(() => page.locator(SCROLLER).evaluate((el) => el.scrollHeight))
          .toBeGreaterThan(beforeHeight);
        await expect.poll(async () => scrollTopOf(page)).toBeGreaterThan(0);
        await expect
          .poll(async () =>
            page
              .locator(SCROLLER)
              .evaluate(
                (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
              ),
          )
          .toBeLessThanOrEqual(1);
      });
    }

    test("the background is hidden to assistive technology and Tab dismisses after using the bubble link", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Linked:");
      await openOverlay(page, subject);
      await expect(page.locator("#root")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      const link = subject.group.locator("a", { hasText: "the notes" });
      await page.evaluate(() => {
        document.addEventListener("click", (event) => event.preventDefault(), {
          capture: true,
          once: true,
        });
      });
      const linkBox = await boxOf(link);
      await page.touchscreen.tap(
        (linkBox.left + linkBox.right) / 2,
        (linkBox.top + linkBox.bottom) / 2,
      );
      await page.keyboard.press("Tab");
      await expectNoOverlay(page);
    });

    test("an intermediate landscape placement keeps every action reachable", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 844, height: 390 });
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Plain line 1");
      await openOverlay(page, subject);
      const viewport = page.viewportSize();
      if (viewport === null) throw new Error("viewport unavailable");
      for (const item of await menuOf(page).getByRole("menuitem").all()) {
        const box = await boxOf(item);
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.bottom).toBeLessThanOrEqual(viewport.height);
      }
      await menuOf(page)
        .getByRole("menuitem", { name: "Message details" })
        .tap();
      await expect(page.getByTestId("courier-message-details")).toBeVisible();
    });

    test("the non-interactive quote strip and bare image fallback open actions", async ({
      page,
    }) => {
      await openTouch(page, "");
      for (const label of ["Quote: yes", "Image: the chart"]) {
        const subject = await subjectOf(page, label);
        await tapBubble(subject);
        await expect(dialogOf(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expectNoOverlay(page);
      }
    });

    test("opening near the keyboard keeps the menu and pill above its inset and repositions when it retreats", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Plain line 1");
      await page.evaluate(() =>
        document.documentElement.style.setProperty("--keyboard-inset", "336px"),
      );
      await nextFrames(page, 4);
      const initialBubble = await boxOf(subject.bubble);
      await page.locator(SCROLLER).evaluate((el, delta) => {
        el.scrollBy({ top: delta });
      }, initialBubble.top - 299);
      await nextFrames(page, 4);
      await tapBubble(subject);
      await nextFrames(page, 2);
      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menuOf(page)).toBeVisible();
      const limit = await page.evaluate(() => {
        const inset = Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--keyboard-inset",
          ),
        );
        return window.innerHeight - inset;
      });
      for (const row of await menuOf(page).getByRole("menuitem").all()) {
        expect((await boxOf(row)).bottom).toBeLessThanOrEqual(limit + 1);
      }
      for (const emoji of await reactionsOf(page).getByRole("button").all()) {
        expect((await boxOf(emoji)).bottom).toBeLessThanOrEqual(limit + 1);
      }
      await page.evaluate(() =>
        document.documentElement.style.removeProperty("--keyboard-inset"),
      );
      await nextFrames(page, 6);
      await expect(dialogOf(page)).toHaveCount(1);
      const frame = await page.locator(SCROLLER).boundingBox();
      const menuBox = await boxOf(menuOf(page));
      if (frame === null) throw new Error("scroller has no bounds");
      expect(menuBox.bottom).toBeLessThanOrEqual(frame.y + frame.height + 1);
    });

    test("host action changes retain focus on the replacement row or its surviving neighbor", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Own twelve");
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("copy-only"),
      );
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Copy text" }),
      ).toBeFocused();
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("four"),
      );
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Copy text" }),
      ).toBeFocused();

      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("five"),
      );
      await page.keyboard.press("Escape");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
      const rows = menuOf(page).getByRole("menuitem");
      const rowNames = (await rows.allTextContents()).map((name) =>
        name.trim(),
      );
      const editIndex = rowNames.indexOf("Edit");
      expect(editIndex).toBeGreaterThanOrEqual(0);
      await rows.nth(editIndex).focus();
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Edit" }),
      ).toBeFocused();
      const replacementIndex = Math.min(editIndex, rowNames.length - 2);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setOwnActions("four"),
      );
      await expect(rows.nth(replacementIndex)).toBeFocused();
    });

    test("the dim shield catches a second tap during its closing fade", async ({
      page,
    }) => {
      await openTouch(page, "");
      const header = page.getByText("Header", { exact: true });
      await expect(header).toBeVisible();
      await page.evaluate(() => {
        window.__touchClicks = [];
        document
          .querySelector("header")
          ?.addEventListener("click", () =>
            window.__touchClicks?.push("header"),
          );
      });
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);
      const dim = page.getByTestId("courier-focus-dim");
      const bounds = await dim.boundingBox();
      if (bounds === null) throw new Error("dim has no bounds");
      await page.touchscreen.tap(bounds.x + bounds.width - 20, 20);
      await page.touchscreen.tap(bounds.x + bounds.width - 20, 20);
      await nextFrames(page, 10);
      expect(await page.evaluate(() => window.__touchClicks)).toEqual([]);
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

    test("an image attachment opens its own viewer instead of message actions", async ({
      page,
    }) => {
      await openFullTouch(page, "&interactive-image=1");
      await subjectOf(page, "Interactive image: chart");
      const trigger = page.getByRole("button", { name: /chart/ });
      await expect(trigger).toBeVisible();
      await trigger.locator("img").tap();
      await expect(page.getByRole("dialog", { name: "chart" })).toBeVisible();
      await expectNoOverlay(page);
    });

    test("the code block copy button keeps its own action", async ({
      page,
    }) => {
      await openFullTouch(page, "");
      const subject = await subjectOf(page, "Code: run this");
      const copy = subject.group.getByRole("button", { name: /copy code/i });
      await expect(copy).toBeVisible();
      await copy.tap();
      await expectNoOverlay(page);
    });

    test("a task mention opens its own destination", async ({ page }) => {
      await openTouchWith(page, "&mention=1");
      const subject = await subjectOf(page, "Mention short:");
      const mention = subject.group.getByRole("button", {
        name: "Release task",
      });
      await expect(mention).toBeVisible();
      const mentionBox = await boxOf(mention);
      await page.touchscreen.tap(
        (mentionBox.left + mentionBox.right) / 2,
        (mentionBox.top + mentionBox.bottom) / 2,
      );
      await expectNoOverlay(page);
    });

    test("a long press over 500ms on the words opens nothing", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      const point = await bodyPoint(subject);
      const client = await page.context().newCDPSession(page);

      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: point.x, y: point.y }],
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

    test("keyboard navigation follows the editable own-message menu order", async ({
      page,
    }) => {
      await openFullTouch(page, "&scene=capsule");
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(true),
      );
      const subject = await subjectOf(page, "Please check the export again");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");

      const menu = page.getByTestId("courier-focus-menu");
      const items = menu.getByRole("menuitem");
      const order = [
        "Reply",
        "Create thread",
        "Copy text",
        "Edit",
        "Message details",
      ];
      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menu).toBeVisible();
      await expect(items).toHaveCount(order.length);
      for (const [index, name] of order.entries()) {
        await expect(items.nth(index)).toHaveAccessibleName(name);
      }
      await expect(
        menu.getByRole("menuitem", { name: "Reply", exact: true }),
      ).toBeFocused();

      await page.keyboard.press("ArrowDown");
      await expect(
        menu.getByRole("menuitem", { name: "Create thread", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("End");
      await expect(
        menu.getByRole("menuitem", { name: "Message details", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("Home");
      await expect(
        menu.getByRole("menuitem", { name: "Reply", exact: true }),
      ).toBeFocused();
    });

    test("Space opens the overlay, and Enter explicitly reopens it after Escape", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      await page.keyboard.press("Space");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expectNoOverlay(page);
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
    });

    test("Home and End move through the menu and reverse arrow navigation wraps", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      await page.keyboard.press("Enter");
      const items = menuOf(page).getByRole("menuitem");
      await page.keyboard.press("End");
      await expect(items.last()).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(items.first()).toBeFocused();
      await page.keyboard.press("Home");
      await expect(items.first()).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(items.last()).toBeFocused();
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

    test("the person's screen-reader Message actions button opens the overlay", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Own one:");
      const trigger = subject.group.locator("[data-courier-touch-trigger]");
      await expect(trigger).toHaveAccessibleName("Message actions");
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menuOf(page).getByRole("menuitem").first()).toBeFocused();
    });

    test("rapid reselection keeps one overlay mounted", async ({ page }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await page.evaluate(() => {
        const root = document.documentElement;
        root.dataset.focusWasOpen = "false";
        root.dataset.focusClosed = "false";
        const observer = new MutationObserver(() => {
          const open =
            document.querySelector('[data-testid="courier-focus"]') !== null;
          if (open) root.dataset.focusWasOpen = "true";
          else if (root.dataset.focusWasOpen === "true")
            root.dataset.focusClosed = "true";
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      await tapBubble(subject);
      await expect(dialogOf(page)).toHaveCount(1);
      await tapBubble(subject);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.dataset.focusClosed === "true",
          ),
        )
        .toBe(true);
      await tapBubble(subject);
      await expect(dialogOf(page)).toHaveCount(1);
      await nextFrames(page, 12);
      await expect(dialogOf(page)).toHaveCount(1);
    });

    test("message taps and keys are delegated instead of installed on every bubble", async ({
      page,
    }) => {
      await openTouch(page, "");
      const client = await page.context().newCDPSession(page);
      const bubbles = await page.evaluate(
        () =>
          document.querySelectorAll(
            "[data-courier-bubble], [data-user-message-display] > [tabindex]",
          ).length,
      );
      expect(bubbles).toBeGreaterThan(3);
      const listeners: string[] = [];
      for (let index = 0; index < bubbles; index += 1) {
        const { result } = await client.send("Runtime.evaluate", {
          expression: `document.querySelectorAll('[data-courier-bubble], [data-user-message-display] > [tabindex]')[${String(index)}]`,
        });
        if (result.objectId === undefined) continue;
        const { listeners: attached } = await client.send(
          "DOMDebugger.getEventListeners",
          {
            objectId: result.objectId,
          },
        );
        for (const listener of attached) {
          if (["click", "pointerdown", "keydown"].includes(listener.type)) {
            listeners.push(`${String(index)}:${listener.type}`);
          }
        }
      }
      expect(listeners).toEqual([]);
    });

    test("a person message with no conversation or no text has no bubble tab stop", async ({
      page,
    }) => {
      await openTouchWith(page, "&scope=none&blank=1");
      const frames = page.locator(
        "[data-user-message-display] [data-courier-bubble-box]",
      );
      expect(await frames.count()).toBeGreaterThan(0);
      expect(
        await frames.evaluateAll(
          (elements) =>
            elements.filter((element) => element.hasAttribute("tabindex"))
              .length,
        ),
      ).toBe(0);
    });

    test("composer growth, a shorter viewport, and larger root text keep the overlay available", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setComposerInset(160),
      );
      await nextFrames(page, 6);
      await expect(menuOf(page)).toBeVisible();
      await page.setViewportSize({ width: 390, height: 600 });
      await nextFrames(page, 6);
      await expect(dialogOf(page)).toHaveCount(1);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "20px";
      });
      await nextFrames(page, 6);
      await expect(menuOf(page)).toBeVisible();
      await page.evaluate(() => {
        document.documentElement.style.removeProperty("font-size");
        window.__courierBubbleLineRoom?.setComposerInset(0);
      });
    });

    test("short and clipped messages keep every menu row hittable", async ({
      page,
    }) => {
      await openTouch(page, "");
      for (const text of ["Own one:", "Bot twelve line 1"]) {
        const subject = await subjectOf(page, text);
        if (text === "Bot twelve line 1") {
          const view = await visibleTranscript(page);
          const bubble = await boxOf(subject.bubble);
          await page.locator(SCROLLER).evaluate(
            (el, amount) => {
              el.scrollBy({ top: amount });
            },
            bubble.top - view.top + 8,
          );
          await nextFrames(page, 8);
          const clipped = await boxOf(subject.bubble);
          expect(clipped.top < view.top || clipped.bottom > view.bottom).toBe(
            true,
          );
        }
        if (text === "Bot twelve line 1") {
          const point = await bodyPointWithinVisibleList(subject);
          await page.touchscreen.tap(point.x, point.y);
          await expect(dialogOf(page)).toHaveCount(1);
          await expect(menuOf(page)).toBeVisible();
        } else {
          await openOverlay(page, subject);
        }
        for (const row of await menuOf(page).getByRole("menuitem").all()) {
          const box = await boxOf(row);
          expect(
            await hitIsIn(
              row,
              (box.left + box.right) / 2,
              (box.top + box.bottom) / 2,
            ),
          ).toBe(true);
        }
        await page.keyboard.press("Escape");
        await expectNoOverlay(page);
      }
    });

    test("Open thread on a threaded message opens the existing owned chat once", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Threaded:");
      const threadTabs = () =>
        page.evaluate(() =>
          window.__courierBubbleLineRoom?.threadTabInstanceIds(),
        );
      expect(await threadTabs()).toEqual([]);

      await openOverlay(page, subject);
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Create thread" }),
      ).toHaveCount(0);
      const openThread = menuOf(page).getByRole("menuitem", {
        name: "Open thread",
      });
      await openThread.tap();
      await expectNoOverlay(page);
      await expect.poll(threadTabs).toHaveLength(1);
      const opened = await threadTabs();

      await openOverlay(page, subject);
      await openThread.tap();
      await expectNoOverlay(page);
      expect(await threadTabs()).toEqual(opened);
      expect(
        await page.evaluate(() =>
          window.__courierBubbleLineRoom?.threadDraftAnchors(),
        ),
      ).toEqual([]);
    });

    test("Create thread on an unthreaded message opens a draft for that message", async ({
      page,
    }) => {
      await openTouch(page, "");
      await openOverlay(page, await subjectOf(page, "Bot one:"));
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Open thread" }),
      ).toHaveCount(0);
      await menuOf(page).getByRole("menuitem", { name: "Create thread" }).tap();
      await expectNoOverlay(page);
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.__courierBubbleLineRoom?.threadDraftAnchors(),
          ),
        )
        .toEqual(["bot-one"]);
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
      const scroller = page.locator(SCROLLER);
      const bounds = await scroller.boundingBox();
      if (bounds === null) throw new Error("scroller has no bounds");
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await nextFrames(page, 4);
      const startTop = await scrollTopOf(page);
      const maxTop = await scroller.evaluate(
        (el) => el.scrollHeight - el.clientHeight,
      );
      expect(startTop).toBe(maxTop);
      const client = await page.context().newCDPSession(page);
      const x = bounds.x + bounds.width / 2;
      const startY = bounds.y + 80;
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y: startY }],
      });
      for (let step = 1; step <= 8; step += 1) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: startY + step * 24 }],
        });
      }
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect.poll(() => scrollTopOf(page)).toBeLessThan(startTop);
      const pill = page.locator("[data-chat-scroll-pill]");
      await expect(pill).toBeVisible();
      await expect(pill).not.toHaveAttribute("aria-hidden", "true");
      await pill.evaluate((element) =>
        Promise.all(
          element.getAnimations().map((animation) => animation.finished),
        ),
      );
      expect(
        await pill.evaluate((element) => getComputedStyle(element).opacity),
      ).toBe("1");
      const before = await boxOf(pill);
      const subject = await subjectOf(page, "Bot one:");

      await openOverlay(page, subject);

      expect(await boxOf(pill)).toEqual(before);
    });
  });
}

for (const height of [204, 248]) {
  test.describe(`phone focus in a ${String(height)}px menu viewport`, () => {
    test.use({
      viewport: { width: 740, height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("keyboard navigation reveals the focused row without moving the transcript", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Plain line 1");
      await subject.bubble.focus();
      const transcript = page.locator(SCROLLER);
      const beforeScrollTop = await transcript.evaluate((el) => el.scrollTop);

      await page.keyboard.press("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
      await page.keyboard.press("End");

      const details = menuOf(page).getByRole("menuitem", {
        name: "Message details",
      });
      await expect(details).toBeFocused();
      expect(await menuOf(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(
        0,
      );
      expect(
        await details.evaluate((row) => {
          const menu = row.closest('[data-testid="courier-focus-menu"]');
          if (menu === null) throw new Error("menu missing");
          const rowBox = row.getBoundingClientRect();
          const menuBox = menu.getBoundingClientRect();
          return (
            rowBox.top >= menuBox.top &&
            rowBox.bottom <= menuBox.bottom &&
            rowBox.left >= menuBox.left &&
            rowBox.right <= menuBox.right
          );
        }),
      ).toBe(true);

      await page.keyboard.press("Home");
      const reply = menuOf(page).getByRole("menuitem", { name: "Reply" });
      await expect(reply).toBeFocused();
      expect(
        await reply.evaluate((row) => {
          const menu = row.closest('[data-testid="courier-focus-menu"]');
          if (menu === null) throw new Error("menu missing");
          const rowBox = row.getBoundingClientRect();
          const menuBox = menu.getBoundingClientRect();
          return (
            rowBox.top >= menuBox.top &&
            rowBox.bottom <= menuBox.bottom &&
            rowBox.left >= menuBox.left &&
            rowBox.right <= menuBox.right
          );
        }),
      ).toBe(true);
      expect(await transcript.evaluate((el) => el.scrollTop)).toBe(
        beforeScrollTop,
      );
    });
  });
}

test.describe("phone 390 keyboard dismissal", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });

  test("a message tap waits for the keyboard to retreat without moving the opened actions", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const subject = await subjectOf(page, "Tail");
    const composer = page.getByTestId("fixture-composer");
    await composer.focus();
    await page.evaluate(() => {
      const root = document.documentElement;
      const field = document.querySelector('[data-testid="fixture-composer"]');
      if (!(field instanceof HTMLTextAreaElement))
        throw new Error("composer missing");
      root.dataset.keyboardFocusout = "false";
      root.dataset.keyboardInsetCleared = "false";
      root.dataset.overlayOpenedBeforeInsetClear = "false";
      const observer = new MutationObserver(() => {
        if (
          document.querySelector('[data-testid="courier-focus"]') !== null &&
          root.dataset.keyboardInsetCleared !== "true"
        ) {
          root.dataset.overlayOpenedBeforeInsetClear = "true";
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      field.addEventListener(
        "focusout",
        () => {
          root.dataset.keyboardFocusout = "true";
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              root.style.removeProperty("--keyboard-inset");
              root.dataset.keyboardInsetCleared = "true";
            }),
          );
        },
        { once: true },
      );
      root.style.setProperty("--keyboard-inset", "336px");
    });

    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--keyboard-inset")
          .trim(),
      ),
    ).toBe("336px");
    const scroller = page.locator(SCROLLER);
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await nextFrames(page, 4);

    const point = await bodyPointWithinVisibleList(subject);
    const hit = await subject.bubble.evaluate((bubble, target) => {
      const rect = bubble.getBoundingClientRect();
      const element = document.elementFromPoint(target.x, target.y);
      return {
        pointInsideBubbleBox:
          target.x >= rect.left &&
          target.x <= rect.right &&
          target.y >= rect.top &&
          target.y <= rect.bottom,
        hitInsideBubble: element !== null && bubble.contains(element),
      };
    }, point);
    expect(hit.pointInsideBubbleBox).toBe(true);
    expect(hit.hitInsideBubble).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForFunction(
      () => document.documentElement.dataset.keyboardFocusout === "true",
    );
    const keyboardState = await page.evaluate(() => ({
      inset: getComputedStyle(document.documentElement)
        .getPropertyValue("--keyboard-inset")
        .trim(),
      dialogCount: document.querySelectorAll('[data-testid="courier-focus"]')
        .length,
    }));
    if (keyboardState.inset === "336px") {
      expect(keyboardState.dialogCount).toBe(0);
    }

    await page.waitForFunction(() => {
      const root = document.documentElement;
      return (
        root.dataset.keyboardInsetCleared === "true" &&
        document.querySelector('[data-testid="courier-focus"]') !== null
      );
    });
    await expect(dialogOf(page)).toHaveCount(1);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.dataset.overlayOpenedBeforeInsetClear ===
          "true",
      ),
    ).toBe(false);

    const samples = await subject.bubble.evaluate(async (bubble) => {
      const menu = document.querySelector('[data-testid="courier-focus-menu"]');
      const scroller = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      if (!(menu instanceof HTMLElement)) throw new Error("menu missing");
      if (!(scroller instanceof HTMLElement))
        throw new Error("scroller missing");
      const read = () => {
        const { top, bottom, left, right, width, height } =
          bubble.getBoundingClientRect();
        return {
          bubble: { top, bottom, left, right, width, height },
          menuTop: menu.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      };
      const initial = read();
      const frames = [];
      for (let frame = 0; frame < 20; frame += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        frames.push(read());
      }
      return { initial, frames };
    });
    for (const sample of samples.frames) {
      expect(sample.bubble).toEqual(samples.initial.bubble);
      expect(sample.menuTop).toBe(samples.initial.menuTop);
      expect(sample.scrollTop).toBe(samples.initial.scrollTop);
    }
  });

  test("a keyboard selection cancels the pending message tap", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const first = await subjectOf(page, "Tail");
    const second = await subjectOf(page, "Plain line 1");
    const composer = page.getByTestId("fixture-composer");
    await composer.focus();
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--keyboard-inset", "336px"),
    );

    const point = await bodyPointWithinVisibleList(first);
    await page.touchscreen.tap(point.x, point.y);
    await expect(composer).not.toBeFocused();
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--keyboard-inset")
          .trim(),
      ),
    ).toBe("336px");
    await expectNoOverlay(page);

    await second.bubble.focus();
    await page.keyboard.press("Enter");
    await expect(dialogOf(page)).toHaveCount(1);
    await expect(
      second.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      first.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "false");

    // With the keyboard gone, a tap still waiting opens once the chat has
    // held still three frames.
    await page.evaluate(() =>
      document.documentElement.style.removeProperty("--keyboard-inset"),
    );
    await nextFrames(page, 12);

    await expect(dialogOf(page)).toHaveCount(1);
    await expect(
      second.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      first.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "false");
  });

  test("a tap waiting for the keyboard is dropped when focus returns to the composer", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const subject = await subjectOf(page, "Tail");
    const trigger = subject.group.locator("[data-courier-touch-trigger]");
    const composer = page.getByTestId("fixture-composer");
    await composer.focus();
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--keyboard-inset", "336px");
    });

    const point = await bodyPointWithinVisibleList(subject);
    await page.clock.install();
    await page.touchscreen.tap(point.x, point.y);
    await expect(composer).not.toBeFocused();
    await composer.focus();
    // Past the 600 ms cap.
    await page.clock.runFor(700);
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  test("a tap waiting for the keyboard opens nothing when its message leaves the list", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const first = await subjectOf(page, "Tail");
    const other = await subjectOf(page, "Plain line 1");
    const firstTrigger = first.group.locator("[data-courier-touch-trigger]");
    await page.getByTestId("fixture-composer").focus();
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--keyboard-inset", "336px"),
    );
    const point = await bodyPointWithinVisibleList(first);
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.getByTestId("fixture-composer")).not.toBeFocused();
    await page.evaluate(() => window.__courierBubbleLineRoom?.unbindScope());
    await page.evaluate(() =>
      document.documentElement.style.removeProperty("--keyboard-inset"),
    );
    await nextFrames(page, 12);
    await expect(dialogOf(page)).toHaveCount(0);
    await page.evaluate(() => window.__courierBubbleLineRoom?.bindScope());
    await expect(firstTrigger).toHaveAttribute("aria-expanded", "false");
    await tapBubble(other);
    await expect(dialogOf(page)).toHaveCount(1);
    await expect(
      other.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "true");
  });
});

for (const textFingerLiftsFirst of [true, false]) {
  test.describe(`phone 390 two-finger hold release: ${textFingerLiftsFirst ? "text first" : "dim first"}`, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("follow reaches the end after the overlay closes", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const scroller = page.locator(SCROLLER);
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await nextFrames(page, 8);
      const subject = await subjectOf(page, "block:running-three");
      const text = await bodyPoint(subject);
      await openOverlay(page, subject);

      const cdp = await page.context().newCDPSession(page);
      const litPoint = { id: 1, x: text.x, y: text.y };
      const dimPoint = { id: 2, x: 10, y: 120 };
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [litPoint],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [litPoint, dimPoint],
      });
      if (textFingerLiftsFirst) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [litPoint],
        });
        await expect(dialogOf(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      } else {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [dimPoint],
        });
        await expect(dialogOf(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      }
      await cdp.detach();

      await expectNoOverlay(page);
      const beforeHeight = await scroller.evaluate((el) => el.scrollHeight);
      await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
      await expect
        .poll(() => scroller.evaluate((el) => el.scrollHeight))
        .toBeGreaterThan(beforeHeight);
      await nextFrames(page, 40);
      const gap = await scroller.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
      );
      expect(gap).toBeLessThanOrEqual(1);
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

    const point = await bodyPoint(subject);
    await page.mouse.click(point.x, point.y);

    await expect(dialogOf(page)).toHaveCount(1);
    await expect(menuOf(page)).toBeVisible();
  });
});

test.describe("a coarse-primary tablet with mouse input", () => {
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: false,
  });

  test("a mouse click on a bubble opens the overlay", async ({ page }) => {
    await openTouchWith(page, "");
    const subject = await subjectOf(page, "Bot one:");
    const point = await bodyPoint(subject);
    await page.mouse.click(point.x, point.y);
    await expect(dialogOf(page)).toHaveCount(1);
    await expect(menuOf(page)).toBeVisible();
  });
});
