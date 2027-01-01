import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  canvasPane,
  chatInput,
  isInside,
  openAttachedCommentPage,
  panAway,
  writeInChat,
} from "./support/attached-comment.ts";
import { boxOf, type Box } from "./support/fixtures.ts";
import { PHONE, boxOnScreen } from "./support/phone-artifact.ts";
import { edgeApart } from "./support/selection-outline.ts";

// Browser regression: a comment shown in a sent message has a button for its
// picture and one for its words. Where a press lands, where the focus stays and
// where the chat and the element end up on screen are decided by layout and
// real input.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const TYPED = "Half a reply";

const words = (page: Page) =>
  page.getByRole("button", { name: /^Open in Sign-up flow: Make this button/ });

const picture = (page: Page) =>
  page.getByRole("button", { name: "Open picture: Make this button bigger" });

const severalCard = (page: Page) =>
  page.getByRole("button", { name: /4 comments in/ });

const viewOpen = (page: Page) =>
  page
    .getByRole("dialog")
    .getByRole("button", { name: /^Open in Sign-up flow: Make this button/ });

const paymentOutline = (page: Page) =>
  page.locator(
    '.react-flow__node[data-id="board:boards/payment.html"] [data-canvas-selection-outline].ring-1',
  );

const paymentBoard = (page: Page) =>
  page.locator('.react-flow__node[data-id="board:boards/payment.html"]');

/** The button on the payment board is selected there, inside the canvas. */
async function expectButtonOutlined(page: Page): Promise<void> {
  await expect(paymentOutline(page)).toHaveCount(1);
  await expect
    .poll(async () => {
      const button = await boxOnScreen(page, "Payment", "button");
      return {
        inView: isInside(button, await boxOf(canvasPane(page))),
        outlined: edgeApart(button, await boxOf(paymentOutline(page))) <= 2,
      };
    })
    .toEqual({ inView: true, outlined: true });
}

/** Wheels the chat until `target` is about halfway down the window. */
async function scrollToMiddle(page: Page, target: Locator): Promise<void> {
  const input = await boxOf(chatInput(page));
  const height = page.viewportSize()?.height ?? PHONE.height;
  await page.mouse.move(input.x + input.width / 2, height / 2);
  await expect
    .poll(async () => {
      // A message far from the chat's place is not drawn at all.
      const box: Box | null =
        (await target.count()) === 0 ? null : await boxOf(target);
      const middle = box === null ? 0 : box.y + box.height / 2;
      if (middle > height * 0.35 && middle < height * 0.65) return true;
      await page.mouse.wheel(0, middle < height / 2 ? -100 : 100);
      return false;
    })
    .toBe(true);
}

/**
 * Whether every point of the 44 by 44 area around the middle of `button` is
 * its own, as a finger needs it.
 */
function takesAFinger(button: Locator): Promise<boolean> {
  return button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const reach = [-21.5, -15, -8, 0, 8, 15, 21.5];
    return reach.every((dx) =>
      reach.every((dy) => {
        const hit = document.elementFromPoint(
          box.x + box.width / 2 + dx,
          box.y + box.height / 2 + dy,
        );
        return hit !== null && hit.closest("button") === element;
      }),
    );
  });
}

test("the words open the element beside the chat, by click and by Enter, and leave what is being written", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=one");
  await writeInChat(page, TYPED);
  await scrollToMiddle(page, words(page));

  await words(page).click();

  await expectButtonOutlined(page);
  await expect(chatInput(page)).toHaveText(TYPED);
  await expect(chatInput(page)).toBeFocused();
  await expect(words(page)).toBeInViewport({ ratio: 1 });

  await panAway(page, paymentBoard(page));
  await picture(page).focus();
  await page.keyboard.press("Tab");
  await expect(words(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expectButtonOutlined(page);
  await expect(chatInput(page)).toHaveText(TYPED);
  await expect(words(page)).toBeFocused();
  await expect(words(page)).toBeInViewport({ ratio: 1 });
});

test("the picture opens large, and no artifact", async ({ page }) => {
  await openAttachedCommentPage(page, "?sent=one");
  await scrollToMiddle(page, picture(page));

  await picture(page).click();

  const view = page.getByRole("dialog");
  await expect(view.getByRole("img").first()).toBeVisible();
  await expect(canvasPane(page)).toHaveCount(0);
});

test("Open in the view of several closes it and outlines that comment's element", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=several");
  await writeInChat(page, TYPED);
  await scrollToMiddle(page, severalCard(page));

  await severalCard(page).click();
  await viewOpen(page).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectButtonOutlined(page);
  await expect(chatInput(page)).toHaveText(TYPED);
  await expect(chatInput(page)).toBeFocused();
});

test("a comment on an element without an id says only that it can't be found", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=lost");
  const lost = page.getByRole("button", {
    name: /^Open in Release plan: Say this more simply/,
  });
  await scrollToMiddle(page, lost);

  await lost.click();

  await expect(page.getByText("Couldn't find this element")).toBeVisible();
  await expect(
    page.getByText("This element was changed or removed"),
  ).toHaveCount(0);
  await expect(
    page.locator("[data-canvas-selection-outline].ring-1"),
  ).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  /** Writes, leaves the message box, and brings `target` to mid-screen. */
  async function openWithDraft(page: Page, target: Locator): Promise<void> {
    await openAttachedCommentPage(page, "?sent=one&phone=1");
    await writeInChat(page, TYPED);
    await chatInput(page).blur();
    await expect(chatInput(page)).not.toBeFocused();
    await scrollToMiddle(page, target);
  }

  /** The element fills the screen, and the message box was left alone. */
  async function expectFullScreen(page: Page): Promise<void> {
    await expect
      .poll(async () => (await boxOf(canvasPane(page))).width)
      .toBe(PHONE.width);
    await expectButtonOutlined(page);
    // The chat's tile is off screen here, so it is asked for by its focus.
    await expect(page.locator("[data-composer-editor]:focus")).toHaveCount(0);
  }

  async function backToChat(page: Page): Promise<void> {
    await page.getByRole("button", { name: "Switch tab" }).tap();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Release helper", exact: true })
      .tap();
    await expect(chatInput(page)).toHaveText(TYPED);
  }

  test("a tap on the words fills the screen with the element, and the chat is a tab switch away", async ({
    page,
  }) => {
    await openWithDraft(page, words(page));
    expect(await takesAFinger(picture(page))).toBe(true);
    expect(await takesAFinger(words(page))).toBe(true);

    await words(page).tap();

    await expectFullScreen(page);
    await backToChat(page);
  });

  test("Open in the view does the same, and brings up no keyboard", async ({
    page,
  }) => {
    await openWithDraft(page, picture(page));
    await chatInput(page).focus();

    await picture(page).tap();
    await expect(viewOpen(page)).toBeVisible();
    // The view grows into place.
    await expect.poll(() => takesAFinger(viewOpen(page))).toBe(true);
    const focused = await page.evaluateHandle(() => {
      const names: string[] = [];
      document.addEventListener("focusin", ({ target }) => {
        if (
          target instanceof Element &&
          target.matches("[data-composer-editor]")
        )
          names.push(target.tagName);
      });
      return names;
    });
    await viewOpen(page).tap();

    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectFullScreen(page);
    expect(await focused.jsonValue()).toEqual([]);
    await backToChat(page);
  });
});
