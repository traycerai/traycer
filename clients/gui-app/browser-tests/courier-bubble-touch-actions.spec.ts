import { expect, test, type JSHandle, type Page } from "@playwright/test";

import { SCROLLER, boxOf } from "./support/courier-bubble-line.ts";
import {
  PHONES,
  dialogOf,
  expectNoOverlay,
  menuOf,
  openOverlay,
  openTouch,
  reactionsOf,
  scrollTopOf,
  subjectOf,
  tapBubble,
} from "./support/courier-bubble-touch-actions.ts";
import { nextFrames } from "./support/fixtures.ts";

// On a phone a tap on a message (or Enter/Space on it) opens the focus overlay
// over the dimmed chat: reactions pill above the message, named menu below it
// (or both above when near the list's foot), every target 44px tall, nothing in
// the list moving. Fixture `src/__tests__/browser/courier-bubble-line-room.tsx`
// with `?scene=side&extra=1`.

const TARGET_PX = 44;

type ReadVisibleRows = (
  excludedRowKey: string | undefined,
) => Record<string, string>;

/**
 * A reader, in the page, of every row in view by its key, so that settled reads
 * and frame-by-frame samples share one rule. A row counts from its first whole
 * pixel: rows not measured yet stand at estimates in parts of a pixel, so the
 * end of the list can rest up to half a pixel off the foot of its view.
 */
async function visibleRowReader(
  page: Page,
): Promise<JSHandle<ReadVisibleRows>> {
  return page.evaluateHandle(
    (scrollerSelector): ReadVisibleRows =>
      (excludedRowKey) => {
        const scroller = document.querySelector(scrollerSelector);
        if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
        const view = scroller.getBoundingClientRect();
        const boxes: Record<string, string> = {};
        for (const row of document.querySelectorAll("[data-row-key]")) {
          if (row.getAttribute("data-row-key") === excludedRowKey) continue;
          const rect = row.getBoundingClientRect();
          if (rect.bottom < view.top + 1 || rect.top > view.bottom - 1) {
            continue;
          }
          boxes[row.getAttribute("data-row-key") ?? ""] =
            `${String(rect.top)}+${String(rect.height)}`;
        }
        return boxes;
      },
    SCROLLER,
  );
}

async function visibleRowBoxes(
  page: Page,
  excludedRowKey: string | undefined,
): Promise<Record<string, string>> {
  const readRows = await visibleRowReader(page);
  return page.evaluate(({ read, excluded }) => read(excluded), {
    read: readRows,
    excluded: excludedRowKey,
  });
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

      const readRows = await visibleRowReader(page);
      await tapBubble(subject);
      const frames = await page.evaluate(
        async ({ scroller, read }) => {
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
            snapshots.push({
              rows: read(undefined),
              scrollTop:
                document.querySelector(scroller)?.scrollTop ?? Number.NaN,
            });
          }
          return snapshots;
        },
        { scroller: SCROLLER, read: readRows },
      );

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
      const closing = await page.evaluate(
        async ({ scroller, read }) => {
          const frames: Array<{
            dialog: boolean;
            rows: Record<string, string>;
            scrollTop: number;
          }> = [];
          for (let frame = 0; frame < 12; frame += 1) {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
            frames.push({
              dialog:
                document.querySelector('[data-testid="courier-focus"]') !==
                null,
              rows: read(undefined),
              scrollTop:
                document.querySelector(scroller)?.scrollTop ?? Number.NaN,
            });
          }
          return {
            frames,
            scrollTop:
              document.querySelector(scroller)?.scrollTop ?? Number.NaN,
          };
        },
        { scroller: SCROLLER, read: readRows },
      );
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
  });
}
