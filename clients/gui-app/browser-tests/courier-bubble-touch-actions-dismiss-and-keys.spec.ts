import { expect, test, type Page } from "@playwright/test";

import { SCROLLER, boxOf } from "./support/courier-bubble-line.ts";
import {
  PHONES,
  bodyPoint,
  dialogOf,
  expectNoOverlay,
  menuOf,
  openOverlay,
  openTouch,
  openTouchWith,
  reactionsOf,
  subjectOf,
  tapBubble,
  visibleTranscript,
} from "./support/courier-bubble-touch-actions.ts";
import { fixture, nextFrames, pinFixtureDate } from "./support/fixtures.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

async function openFullTouch(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}?extra=1${query}`);
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 10);
}

for (const phone of PHONES) {
  test.describe(phone.name, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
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
  });
}
