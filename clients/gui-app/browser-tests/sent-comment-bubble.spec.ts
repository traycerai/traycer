import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  canvasPane,
  chatInput,
  isInside,
  openAttachedCommentPage,
  panAway,
  writeInChat,
  type ProbeWindow,
} from "./support/attached-comment.ts";
import { expectEditorSelection } from "./support/editor-selection.ts";
import { boxOf, type Box } from "./support/fixtures.ts";
import { PHONE, SIDEWAYS, boxOnScreen } from "./support/phone-artifact.ts";
import { edgeApart } from "./support/selection-outline.ts";

// Browser regression: a comment shown in a sent message has a button for its
// picture and one for its words. Where a press lands, where the focus stays and
// where the chat and the element end up on screen are decided by layout and
// real input.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const TYPED = "Half a reply";
/** `TYPED` with a letter typed after its first word. */
const TYPED_ON = "HalfX a reply";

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

/** Writes `TYPED` and leaves the cursor after its first word. */
async function writeAndGoBack(page: Page): Promise<void> {
  await writeInChat(page, TYPED);
  await page.keyboard.press("Home");
  for (let letter = 0; letter < "Half".length; letter += 1)
    await page.keyboard.press("ArrowRight");
  await expectEditorSelection(chatInput(page), "Half", "");
}

/**
 * The route has moved to `artifact`'s tile, and has done what it does with the
 * keyboard focus there.
 */
async function routeMovedTo(
  page: Page,
  artifact: "canvas" | "page" | "release-helper",
): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as ProbeWindow).__attachedCommentProbe?.settledArtifact(),
      ),
    )
    .toBe(artifact);
}

async function openArtifact(page: Page, id: "canvas" | "page"): Promise<void> {
  await page.evaluate((artifact) => {
    (window as ProbeWindow).__attachedCommentProbe?.openArtifact(artifact);
  }, id);
}

async function expectTileFocused(
  page: Page,
  artifact: "canvas" | "page",
): Promise<void> {
  await routeMovedTo(page, artifact);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as ProbeWindow).__attachedCommentProbe?.focusedArtifact(),
      ),
    )
    .toBe(artifact);
  await expect(chatInput(page)).not.toBeFocused();
}

/** The message box kept the keyboard: a letter lands where the cursor was. */
async function expectTypingGoesOn(page: Page): Promise<void> {
  await expect(chatInput(page)).toBeFocused();
  await page.keyboard.type("X");
  await expect(chatInput(page)).toHaveText(TYPED_ON);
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
        return hit !== null && element.contains(hit);
      }),
    );
  });
}

test("the words open the element beside the chat, by click and by Enter, and leave what is being written", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=one");
  await writeAndGoBack(page);
  await scrollToMiddle(page, words(page));

  await words(page).click();

  await routeMovedTo(page, "canvas");
  await expectButtonOutlined(page);
  await expectTypingGoesOn(page);
  await expect(words(page)).toBeInViewport({ ratio: 1 });

  await panAway(page, paymentBoard(page));
  await picture(page).focus();
  await page.keyboard.press("Tab");
  await expect(words(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expectButtonOutlined(page);
  await expect(chatInput(page)).toHaveText(TYPED_ON);
  await expect(words(page)).toBeFocused();
  await expect(words(page)).toBeInViewport({ ratio: 1 });
});

/** Drags between two character offsets of the sent comment's words. */
async function dragOverWords(
  page: Page,
  fromOffset: number,
  toOffset: number,
): Promise<{ x: number; y: number }> {
  const [from, to] = await words(page)
    .getByText("Make this button bigger", { exact: true })
    .evaluate(
      (element, offsets) => {
        const node = element.firstChild;
        if (node === null) throw new Error("the words did not draw");
        return offsets.map((offset) => {
          const range = document.createRange();
          range.setStart(node, offset);
          const box = range.getBoundingClientRect();
          return { x: box.x + 0.5, y: box.y + box.height / 2 };
        });
      },
      [fromOffset, toOffset],
    );
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  return from;
}

const selectedText = (page: Page) =>
  page.evaluate(() => String(document.getSelection()));

test("a drag within the words selects them and opens nothing, and a press on them still opens", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=one");
  await writeAndGoBack(page);
  await scrollToMiddle(page, words(page));

  await dragOverWords(page, 0, "Make this".length);

  expect(await selectedText(page)).toBe("Make this");
  await routeMovedTo(page, "release-helper");
  await expect(canvasPane(page)).toHaveCount(0);

  await words(page).click();

  await routeMovedTo(page, "canvas");
  await expectButtonOutlined(page);
});

test("a click on selected words clears the selection and opens", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=one");
  await scrollToMiddle(page, words(page));
  const selected = await dragOverWords(page, 0, "Make this".length);
  expect(await selectedText(page)).toBe("Make this");

  await page.mouse.click(selected.x + 5, selected.y);

  await routeMovedTo(page, "canvas");
  expect(await selectedText(page)).toBe("");
});

test("a drag that starts on selected words opens nothing, and a press on them still opens", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=one");
  await writeAndGoBack(page);
  await scrollToMiddle(page, words(page));
  await dragOverWords(page, 0, "Make this".length);
  expect(await selectedText(page)).toBe("Make this");

  await page.evaluate(() => {
    // Chromium on Linux would pick the selected words up, and no click would
    // follow. Without that the drag ends in a click, as one that moves at once
    // does on a Mac.
    document.addEventListener("dragstart", (event) => event.preventDefault());
    let clicks = 0;
    document.addEventListener(
      "click",
      () => {
        clicks += 1;
        document.body.dataset.clicks = String(clicks);
      },
      true,
    );
  });
  await dragOverWords(page, 2, "Make this button".length);

  await expect(page.locator("body")).toHaveAttribute("data-clicks", "1");
  await routeMovedTo(page, "release-helper");
  await expect(canvasPane(page)).toHaveCount(0);

  await words(page).click();

  await routeMovedTo(page, "canvas");
});

test("the comment above the message box opens its element, and leaves the cursor where it was", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "");
  await writeAndGoBack(page);
  await page.evaluate(() =>
    (window as ProbeWindow).__attachedCommentProbe?.attachComment(),
  );

  await words(page).click();

  await routeMovedTo(page, "canvas");
  await expectButtonOutlined(page);
  await expectTypingGoesOn(page);
});

test("an artifact opened another way takes the keyboard, also after a press that opened nothing new", async ({
  page,
}) => {
  await openAttachedCommentPage(page, "?sent=one");
  await writeInChat(page, TYPED);
  await scrollToMiddle(page, words(page));
  await words(page).click();
  await routeMovedTo(page, "canvas");

  await chatInput(page).click();
  await openArtifact(page, "page");
  await expectTileFocused(page, "page");

  await chatInput(page).click();
  await openArtifact(page, "canvas");
  await expectTileFocused(page, "canvas");

  // Back in the chat, so that the next press is a move again.
  await chatInput(page).click();
  await routeMovedTo(page, "release-helper");
  await words(page).click();
  await routeMovedTo(page, "canvas");
  await expect(chatInput(page)).toBeFocused();
  // The route is on the canvas already, so this press opens nothing new.
  await words(page).click();
  await expect(chatInput(page)).toBeFocused();
  await openArtifact(page, "page");
  await expectTileFocused(page, "page");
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

  /** Writes, goes back into the text, leaves the box, and brings `target` to mid-screen. */
  async function openWithDraft(page: Page, target: Locator): Promise<void> {
    await openAttachedCommentPage(page, "?sent=one&phone=1");
    await writeAndGoBack(page);
    await chatInput(page).blur();
    await expect(chatInput(page)).not.toBeFocused();
    await scrollToMiddle(page, target);
  }

  /** The element fills the screen, and the message box has no keyboard. */
  async function expectFullScreen(page: Page): Promise<void> {
    await expect
      .poll(async () => (await boxOf(canvasPane(page))).width)
      .toBe(PHONE.width);
    await routeMovedTo(page, "canvas");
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

  test("a tap on the words fills the screen and drops the keyboard, and a tab switch finds the chat as it was", async ({
    page,
  }) => {
    await openWithDraft(page, words(page));
    expect(await takesAFinger(picture(page))).toBe(true);
    expect(await takesAFinger(words(page))).toBe(true);

    await chatInput(page).focus();
    await expect(chatInput(page)).toBeFocused();
    const before = (await boxOf(words(page))).y;

    await words(page).tap();

    await expectFullScreen(page);
    await backToChat(page);
    await expect
      .poll(async () => Math.abs((await boxOf(words(page))).y - before))
      .toBeLessThanOrEqual(2);
    await chatInput(page).focus();
    await expectTypingGoesOn(page);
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

test.describe("on a phone with two tiles, while a press waits for its look-up", () => {
  test.use({
    viewport: SIDEWAYS,
    hasTouch: true,
    isMobile: true,
    permissions: ["clipboard-read", "clipboard-write"],
  });

  const secondSide = (page: Page) =>
    page.getByTestId("mobile-epic-second-tile");

  /** Opens "Release plan" beside the chat, then taps the comment's words. */
  async function pressBesideReleasePlan(page: Page): Promise<void> {
    await openAttachedCommentPage(page, "?sent=one&phone=1&notes=1");
    await page.getByTestId("mobile-tile-split").tap();
    await page
      .getByTestId("mobile-tile-chooser")
      .getByRole("button", { name: "Release plan", exact: true })
      .tap();
    await expect(page.locator('iframe[title="Release plan"]')).toBeVisible();
    await scrollToMiddle(page, words(page));
    await page.evaluate(() =>
      (window as ProbeWindow).__attachedCommentProbe?.holdLookUps(),
    );
    await words(page).tap();
    await expect(words(page)).toHaveAttribute("aria-busy", "true");
  }

  async function answer(page: Page): Promise<void> {
    expect(
      await page.evaluate(() =>
        (window as ProbeWindow).__attachedCommentProbe?.answerLookUp(),
      ),
    ).toBe(true);
  }

  test("closing the other side ends it, and that side stays closed", async ({
    page,
  }) => {
    await pressBesideReleasePlan(page);

    await page.getByTestId("mobile-secondary-tile-close").tap();

    await answer(page);
    await expect(words(page)).not.toHaveAttribute("aria-busy");
    await expect(secondSide(page)).toHaveCount(0);
    await expect(canvasPane(page)).toHaveCount(0);
  });

  test("choosing another document on the other side ends it, and that document stays", async ({
    page,
  }) => {
    await pressBesideReleasePlan(page);

    await secondSide(page).getByRole("button", { name: "Switch tab" }).tap();
    const list = page.getByRole("dialog");
    await list.getByRole("tab", { name: "Artifacts" }).tap();
    await list
      .getByRole("button", { name: "Sign-up notes", exact: true })
      .tap();

    await answer(page);
    await expect(words(page)).not.toHaveAttribute("aria-busy");
    await expect(secondSide(page)).toContainText("Sign-up notes");
    await expect(canvasPane(page)).toHaveCount(0);
  });

  test("only turning the phone leaves it, and the canvas still opens", async ({
    page,
  }) => {
    await pressBesideReleasePlan(page);

    await page.setViewportSize(PHONE);
    await expect(secondSide(page)).toBeHidden();
    await expect(words(page)).toHaveAttribute("aria-busy", "true");
    // The wait's dots are no part of the words.
    await words(page).evaluate((element) =>
      document.getSelection()?.selectAllChildren(element),
    );
    await page.keyboard.press("ControlOrMeta+c");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Make this button bigger\nPay now\nSign-up flow",
    );

    await answer(page);
    await expectButtonOutlined(page);
  });
});
