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
import { boxOf, pageDrawn, type Box, type Point } from "./support/fixtures.ts";
import {
  PHONE,
  SIDEWAYS,
  atRest,
  boxOnScreen,
  centreOfBox,
} from "./support/phone-artifact.ts";
import { edgeApart } from "./support/selection-outline.ts";

// Browser regression: the chip that stands for a comment attached to a message
// opens the artifact and shows what was commented on. Where a board, a
// paragraph or a tile ends up on screen, and where the focus stays on a press,
// are decided by layout and real input.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const TYPED = "Please look at this";
const COMMENT = "Say this more simply";
const DRAFT = "Half a thought";
const FAR_PARAGRAPH = "section:nth-of-type(12) p";

/** An element of the frame titled `title`. */
interface Framed {
  readonly title: string;
  readonly selector: string;
}

type Press = (page: Page, at: Point) => Promise<void>;
type PressOn = (target: Locator) => Promise<void>;

const click: Press = (page, at) => page.mouse.click(at.x, at.y);
const tap: Press = (page, at) => page.touchscreen.tap(at.x, at.y);

const card = (page: Page) => page.getByTestId("browser-annotation-card");

const chip = (page: Page, artifactTitle: string) =>
  page.getByRole("button", { name: new RegExp(`^Open in ${artifactTitle}: `) });

const commentBox = (page: Page) =>
  page.getByRole("dialog", { name: "New comment" });

const commentsButton = (page: Page) =>
  page.getByRole("button", { name: "Comments" });

const startBoard = (page: Page) =>
  page.locator('.react-flow__node[data-id="board:boards/start.html"]');

const selection = (page: Page) =>
  startBoard(page).locator("[data-canvas-selection-outline].ring-1");

const approver = (page: Page, place: number) =>
  page.frameLocator("iframe").locator(`li:nth-of-type(${String(place)})`);

const pageSelection = (page: Page) =>
  page.locator("[data-canvas-selection-outline].ring-1");

/** A desktop window, which Send to photographs the element through. */
async function openDesktop(page: Page, query: string): Promise<void> {
  await page.exposeFunction("__photograph", async (clip: Box) =>
    (await page.screenshot({ clip })).toString("base64"),
  );
  await page.addInitScript(() => {
    Object.assign(window, {
      runnerHost: {
        platform: {
          window: {
            captureRegion: async (clip: Box) => {
              const png = await (window as ProbeWindow).__photograph?.(clip);
              if (png === undefined) throw new Error("nothing photographs");
              return Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0))
                .buffer;
            },
          },
        },
      },
    });
  });
  await openAttachedCommentPage(page, query);
}

async function openArtifact(page: Page, id: "canvas" | "page"): Promise<void> {
  await page.evaluate((artifact) => {
    (window as ProbeWindow).__attachedCommentProbe?.openArtifact(artifact);
  }, id);
}

/** Opens a comment box on the element, and types. */
async function commentOn(
  page: Page,
  { title, selector }: Framed,
  press: Press,
  text: string,
): Promise<void> {
  const framed = page.frameLocator(`iframe[title="${title}"]`);
  await framed
    .locator(selector)
    .evaluate((element) => element.scrollIntoView({ block: "center" }));
  await pageDrawn(framed);
  await atRest(page.locator(`iframe[title="${title}"]`));
  // A frame can be drawn a moment before it answers a press.
  await expect(async () => {
    await press(page, centreOfBox(await boxOnScreen(page, title, selector)));
    await expect(commentBox(page)).toBeVisible({ timeout: 2000 });
  }).toPass();
  const field = commentBox(page).getByRole("textbox");
  await field.click();
  await expect(field).toBeFocused();
  await page.keyboard.insertText(text);
  await expect(field).toHaveText(text);
}

async function sendToChat(page: Page): Promise<void> {
  await commentBox(page)
    .getByRole("button", { name: /^Send to/ })
    .click();
  await expect(commentBox(page)).toBeHidden();
  await expect(card(page)).toHaveCount(1);
}

/** Writes in the chat, then sends it a comment on the first board's words. */
async function attachFromCanvas(page: Page, press: Press): Promise<void> {
  await writeInChat(page, TYPED);
  await openArtifact(page, "canvas");
  await expect(page.locator('iframe[title="Start"]')).toBeVisible();
  await commentsButton(page).click();
  await commentOn(page, { title: "Start", selector: "p" }, press, COMMENT);
  await sendToChat(page);
}

/** Opens the page and goes on to its second page, "Rollback". */
async function openRollback(page: Page): Promise<string> {
  await openArtifact(page, "page");
  const frame = page.locator("iframe");
  const framed = page.frameLocator("iframe");
  await framed.getByRole("link", { name: "Rollback" }).click();
  await expect(framed.getByRole("heading", { name: "Rollback" })).toBeVisible();
  const title = await frame.getAttribute("title");
  if (title === null) throw new Error("the page's frame has no title");
  return title;
}

/** Writes in the chat, then sends it a comment far down the second page. */
async function attachFromPage(page: Page): Promise<string> {
  await writeInChat(page, TYPED);
  const title = await openRollback(page);
  await commentsButton(page).click();
  await commentOn(page, { title, selector: FAR_PARAGRAPH }, click, COMMENT);
  await sendToChat(page);
  return title;
}

async function commentsOff(page: Page): Promise<void> {
  const button = commentsButton(page);
  if ((await button.getAttribute("aria-pressed")) === "true")
    await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "false");
}

/** The commented words are selected on their board, inside `within`. */
async function expectElementShown(
  page: Page,
  within: () => Promise<Box>,
): Promise<void> {
  await expect(selection(page)).toHaveCount(1);
  await expect
    .poll(async () => {
      const element = await boxOnScreen(page, "Start", "p");
      return {
        inView: isInside(element, await within()),
        outlined: edgeApart(element, await boxOf(selection(page))) <= 2,
      };
    })
    .toEqual({ inView: true, outlined: true });
}

async function expectFarParagraphShown(
  page: Page,
  title: string,
): Promise<void> {
  await expect
    .poll(async () => {
      const paragraph = await boxOnScreen(page, title, FAR_PARAGRAPH);
      const frame = await boxOf(page.locator(`iframe[title="${title}"]`));
      return isInside(paragraph, frame);
    })
    .toBe(true);
}

test("on a canvas the chip brings the commented element back into view, by click and by Enter, and leaves the chat as it was", async ({
  page,
}) => {
  await openDesktop(page, "");
  await attachFromCanvas(page, click);
  await commentsOff(page);
  await panAway(page, startBoard(page));
  await chatInput(page).click();
  await expect(chatInput(page)).toBeFocused();
  const pane = () => boxOf(canvasPane(page));

  await chip(page, "Sign-up flow").click();

  await expectElementShown(page, pane);
  await expect(chatInput(page)).toHaveText(TYPED);
  await expect(card(page)).toHaveCount(1);
  await expect(chatInput(page)).toBeFocused();
  await page.keyboard.insertText(" again");
  await expect(chatInput(page)).toHaveText(`${TYPED} again`);

  await panAway(page, startBoard(page));
  await chip(page, "Sign-up flow").focus();
  await page.keyboard.press("Enter");

  await expectElementShown(page, pane);
  await expect(page.getByRole("tab", { name: /Sign-up flow/ })).toHaveCount(1);

  await page.getByRole("button", { name: "Remove annotation" }).click();

  await expect(card(page)).toHaveCount(0);
  await expect(chatInput(page)).toHaveText(`${TYPED} again`);
});

test("on a page the chip goes to the commented paragraph on its own page, in comment mode", async ({
  page,
}) => {
  await openDesktop(page, "");
  const title = await attachFromPage(page);
  const framed = page.frameLocator(`iframe[title="${title}"]`);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(
    framed.getByRole("heading", { name: "Release plan" }),
  ).toBeVisible();
  await commentsOff(page);

  await chip(page, "Release plan").click();

  await expect(
    framed.getByRole("heading", { name: "Rollback" }),
  ).toBeAttached();
  await expectFarParagraphShown(page, title);
  await expect(commentsButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(commentBox(page)).toHaveCount(0);
  await expect(chatInput(page)).toHaveText(TYPED);
  await expect(card(page)).toHaveCount(1);
});

test("an unsent comment box on the page stays open with its text when the chip is pressed", async ({
  page,
}) => {
  await openDesktop(page, "");
  const title = await attachFromPage(page);
  await commentOn(
    page,
    { title, selector: "section:nth-of-type(2) p" },
    click,
    DRAFT,
  );

  await chip(page, "Release plan").click();

  await expectFarParagraphShown(page, title);
  await expect(commentBox(page)).toHaveCount(1);
  await expect(commentBox(page).getByRole("textbox")).toHaveText(DRAFT);
});

/** Attaches a comment on `selector` of the first page and shows its place. */
async function showApprover(
  page: Page,
  query: string,
  selector: string,
): Promise<void> {
  await openDesktop(page, query);
  await writeInChat(page, TYPED);
  await openArtifact(page, "page");
  await expect(approver(page, 1)).toHaveText("Ada Open");
  await commentsButton(page).click();
  await commentOn(page, { title: "Release plan", selector }, click, COMMENT);
  await sendToChat(page);
  await chip(page, "Release plan").click();
  await expect(pageSelection(page)).toHaveCount(1);
}

async function swapApprovers(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as ProbeWindow).__attachedCommentProbe?.swapApprovers(),
  );
  await expect(approver(page, 1)).toHaveText("Bob Open");
}

test("a button without an id is not outlined once its row changes places with one alike", async ({
  page,
}) => {
  await showApprover(page, "", "li:nth-of-type(1) button");

  await swapApprovers(page);
  await expect(pageSelection(page)).toHaveCount(0);
  await chip(page, "Release plan").click();

  await expect(page.getByText("Couldn't find this element")).toBeVisible();
  await expect(pageSelection(page)).toHaveCount(0);
});

test("a row with a Traycer id is outlined where it went", async ({ page }) => {
  await showApprover(page, "", "li:nth-of-type(1)");
  const expectAdaOutlined = async (): Promise<void> => {
    await expect(pageSelection(page)).toHaveCount(1);
    await expect
      .poll(async () =>
        edgeApart(
          await boxOnScreen(page, "Release plan", "li:nth-of-type(2)"),
          await boxOf(pageSelection(page)),
        ),
      )
      .toBeLessThanOrEqual(2);
  };

  await swapApprovers(page);
  await expectAdaOutlined();
  await commentsOff(page);
  await expect(pageSelection(page)).toHaveCount(0);
  await chip(page, "Release plan").click();

  await expectAdaOutlined();
});

const commentsPanel = (page: Page) =>
  page.locator('[data-slot="comment-sidebar"]');

const editBox = (page: Page) =>
  commentsPanel(page).getByRole("textbox", { name: "Edit comment…" });

const changedNotice = (page: Page) =>
  commentsPanel(page).locator('[data-slot="changed-comment-notice"]');

async function commentSays(page: Page, text: string): Promise<void> {
  await page.evaluate((said) => {
    (window as ProbeWindow).__attachedCommentProbe?.commentSays(said);
  }, text);
}

const commentPin = (page: Page) =>
  page.getByRole("button", { name: "Open comment 1" });

/**
 * Opens the comment on the page's first row by its pin, and types an edit of it.
 */
async function editListedComment(page: Page, press: PressOn): Promise<void> {
  await commentSays(page, "Use 10 units");
  await press(commentPin(page));
  await press(page.getByRole("button", { name: "Comment actions" }));
  await press(page.getByRole("menuitem", { name: "Edit" }));
  await expect(editBox(page)).toHaveText("Use 10 units");
  await editBox(page).press("End");
  await page.keyboard.insertText(" of the new kind");
}

/** What was typed is still in its box, under the comment's newer text. */
async function expectNewerText(page: Page, text: string): Promise<void> {
  await expect(editBox(page)).toHaveText("Use 10 units of the new kind");
  await expect(changedNotice(page)).toContainText(
    "This comment was changed while you were editing",
  );
  await expect(changedNotice(page)).toContainText(text);
}

test("an edit that a chip closed is there again under the comment's newer text, and Save sends it", async ({
  page,
}) => {
  await showApprover(page, "?column=1", "li:nth-of-type(2)");
  await editListedComment(page, (target) => target.click());

  await chip(page, "Release plan").click();
  await expect(editBox(page)).toHaveCount(0);
  await commentSays(page, "Use 20 units");
  await commentPin(page).click();

  await expectNewerText(page, "Use 20 units");
  await commentsPanel(page).getByRole("button", { name: "Save" }).click();

  await expect(editBox(page)).toHaveCount(0);
  await expect(commentsPanel(page)).toContainText(
    "Use 10 units of the new kind",
  );
  await expect(commentsPanel(page)).not.toContainText("Use 20 units");
});

test("the chip of a comment on an artifact that left the task says so and stays", async ({
  page,
}) => {
  await openDesktop(page, "");
  await attachFromCanvas(page, click);
  await page.evaluate(() => {
    (window as ProbeWindow).__attachedCommentProbe?.removeArtifact("canvas");
  });

  await chip(page, "Sign-up flow").click();

  await expect(
    page.getByText("This artifact is no longer in the task"),
  ).toBeVisible();
  await expect(chatInput(page)).toHaveText(TYPED);
  await expect(card(page)).toHaveCount(1);
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("the chip fills the screen with the commented element, and the chat is a tab switch away", async ({
    page,
  }) => {
    await openAttachedCommentPage(page, "?phone=1");
    await attachFromCanvas(page, tap);

    await chip(page, "Sign-up flow").tap();

    await expect(card(page)).toBeHidden();
    await expect
      .poll(async () => (await boxOf(canvasPane(page))).width)
      .toBe(PHONE.width);
    await expectElementShown(page, () => boxOf(canvasPane(page)));

    await page.getByRole("button", { name: "Switch tab" }).tap();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Release helper", exact: true })
      .tap();

    await expect(chatInput(page)).toHaveText(TYPED);
    await expect(card(page)).toBeVisible();
  });

  test("a comment that changes while it is edited shows its newer text over what was typed", async ({
    page,
  }) => {
    await openAttachedCommentPage(page, "?phone=1");
    await openArtifact(page, "page");
    await commentsButton(page).tap();
    await editListedComment(page, (target) => target.tap());

    await commentSays(page, "Use 20 units");

    await expectNewerText(page, "Use 20 units");
    await expect(changedNotice(page)).toBeInViewport({ ratio: 1 });
    await expect(
      commentsPanel(page).getByRole("button", { name: "Save" }),
    ).toBeInViewport({ ratio: 1 });
  });

  test("sideways, the chip shows the element beside the chat", async ({
    page,
  }) => {
    await page.setViewportSize(SIDEWAYS);
    await openAttachedCommentPage(page, "?phone=1");
    await attachFromCanvas(page, tap);

    await chip(page, "Sign-up flow").tap();

    await expectElementShown(page, () => boxOf(canvasPane(page)));
    await expect(chatInput(page)).toBeInViewport({ ratio: 1 });
    await expect(chip(page, "Sign-up flow")).toBeInViewport({ ratio: 1 });
    await expect(chatInput(page)).toHaveText(TYPED);
    const pane = await boxOf(canvasPane(page));
    const chat = await boxOf(chatInput(page));
    expect(chat.x + chat.width <= pane.x || pane.x + pane.width <= chat.x).toBe(
      true,
    );
  });
});
