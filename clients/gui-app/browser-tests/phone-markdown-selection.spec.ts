import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { KEYBOARD_PX, PHONE } from "./support/phone-artifact.ts";
import {
  addNavigationDrawer,
  navigationDrawer,
  openNavigationDrawer,
} from "./support/phone-navigation-drawer.ts";

// Words selected in a markdown artifact on a phone: the real editor, its bar
// and the comment box, under the app's rule that a tap outside the text closes
// the keyboard. Real taps, hit testing and layout are what jsdom lacks.

test.use({
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
  actionTimeout: 10_000,
});

interface MarkdownProbeWindow extends Window {
  __phoneMarkdownProbe?: { readonly keyboard: (heightPx: number) => void };
}

/** A paragraph far enough down that the page can scroll it to its foot. */
const LOW = 9;

function bar(page: Page) {
  return page.getByRole("toolbar", { name: "Editor formatting" });
}

function paragraph(page: Page, number: number) {
  return page.getByText(`Paragraph ${String(number)} says`);
}

async function open(page: Page): Promise<void> {
  await page.goto(fixture("phone-markdown-selection"));
  await expect(paragraph(page, 1)).toBeVisible();
}

/** One touch where the control is drawn, whatever lies over it. */
async function touch(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  const { x, y } = await centreOf(target);
  await page.touchscreen.tap(x, y);
}

/** Scrolls so that a paragraph is the last thing on screen. */
async function readDownTo(page: Page, number: number): Promise<void> {
  await paragraph(page, number).evaluate((element) => {
    element.scrollIntoView({ block: "end" });
  });
  // Where the keyboard and the row are about to be.
  expect((await boxOf(paragraph(page, number))).y).toBeGreaterThan(
    PHONE.height - KEYBOARD_PX,
  );
}

async function raiseKeyboard(page: Page): Promise<void> {
  await page.evaluate((height) => {
    (window as MarkdownProbeWindow).__phoneMarkdownProbe?.keyboard(height);
  }, KEYBOARD_PX);
}

/** Selects the first word of a paragraph, and lets the keyboard rise. */
async function selectWord(page: Page, number: number): Promise<void> {
  await paragraph(page, number).dblclick({ position: { x: 20, y: 10 } });
  await raiseKeyboard(page);
  await expect(
    bar(page).getByRole("button", { name: "Comment" }),
  ).toBeVisible();
}

/** Where the selected word is, against the page's room above the bar. */
function selectedWord(page: Page) {
  return page.evaluate(() => {
    const range = window.getSelection()?.getRangeAt(0);
    const scroller = document.querySelector("[data-artifact-body-scroll]");
    if (range === undefined || scroller === null)
      throw new Error("nothing is selected");
    const word = range.getBoundingClientRect();
    const room = scroller.getBoundingClientRect();
    return {
      text: range.toString(),
      inView: word.top >= room.top && word.bottom <= room.bottom,
    };
  });
}

test("a tap on Send to, Aa and Comment in the row under the page reaches them", async ({
  page,
}) => {
  await open(page);
  await selectWord(page, 3);

  const sendTo = bar(page).getByRole("button", { name: "Send to" });
  await sendTo.evaluate((button) => {
    button.addEventListener("click", () => {
      button.setAttribute("data-pressed", "");
    });
  });
  await touch(page, sendTo);
  await expect(sendTo).toHaveAttribute("data-pressed", "");

  await touch(page, bar(page).getByRole("button", { name: "Formatting" }));
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");

  await touch(page, bar(page).getByRole("button", { name: "Comment" }));
  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
});

test("words selected low on the page stay in view above the keyboard and the row", async ({
  page,
}) => {
  await open(page);
  await readDownTo(page, LOW);
  await selectWord(page, LOW);

  await expect.poll(async () => (await selectedWord(page)).inView).toBe(true);
  expect((await selectedWord(page)).text.trim()).toBe("Paragraph");
});

// An iPhone scrolls to the selection itself as its keyboard rises, by where
// the words were before the page moved them.
test("a scroll that comes with the keyboard and takes the words out is undone", async ({
  page,
}) => {
  await open(page);
  await readDownTo(page, LOW);
  await paragraph(page, LOW).dblclick({ position: { x: 20, y: 10 } });
  await expect(
    bar(page).getByRole("button", { name: "Comment" }),
  ).toBeVisible();

  // In one go in the page, so that the scroll is as close to the keyboard as
  // the phone's own is.
  const pastTheTop = await page.evaluate(async (height) => {
    (window as MarkdownProbeWindow).__phoneMarkdownProbe?.keyboard(height);
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await frame();
    const scroller = document.querySelector("[data-artifact-body-scroll]");
    const range = window.getSelection()?.getRangeAt(0);
    if (range === undefined || scroller === null)
      throw new Error("nothing is selected");
    scroller.scrollBy(0, 600);
    return (
      scroller.getBoundingClientRect().top -
      range.getBoundingClientRect().bottom
    );
  }, KEYBOARD_PX);
  expect(pastTheTop).toBeGreaterThan(0);
  await nextFrames(page, 10);

  expect((await selectedWord(page)).inView).toBe(true);
});

test("with a comment box open, a tap on the text asks about the draft and changes nothing in the document", async ({
  page,
}) => {
  const asked: string[] = [];
  let discard = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (discard ? dialog.accept() : dialog.dismiss());
  });
  await open(page);
  const written = page.locator("[data-artifact-body-scroll]");
  const before = await written.innerText();
  await selectWord(page, 3);
  await touch(page, bar(page).getByRole("button", { name: "Comment" }));
  const box = page.getByRole("dialog", { name: "New comment" });
  const field = box.locator('[contenteditable="true"]');
  await expect(field).toBeFocused();
  await page.keyboard.type("Say more");
  const top = (await boxOf(box)).y;
  expect((await boxOf(paragraph(page, 2))).y).toBeLessThan(top);

  await touch(page, paragraph(page, 2));
  await expect.poll(() => asked.length).toBe(1);
  // Kept: what was written stays, and the next keys do not go to the text. No
  // space among them, which would scroll the page.
  await page.keyboard.type("here");
  await nextFrames(page, 4);
  await expect(field).toContainText("Say more");
  expect(await written.innerText()).toBe(before);

  discard = true;
  await touch(page, paragraph(page, 2));
  await expect(box).toHaveCount(0);
  expect(asked).toHaveLength(2);
  expect(await written.innerText()).toBe(before);
});

const QUESTION = "Discard this comment draft? Unsaved text will be lost.";

function newComment(page: Page) {
  return page.getByRole("dialog", { name: "New comment" });
}

/** A comment box on a paragraph of the document, `words` written in it. */
async function writeComment(page: Page, words: string): Promise<Locator> {
  await open(page);
  await selectWord(page, 3);
  await touch(page, bar(page).getByRole("button", { name: "Comment" }));
  const field = newComment(page).locator('[contenteditable="true"]');
  await expect(field).toBeFocused();
  await page.keyboard.type(words);
  await expect(field).toHaveText(words);
  return field;
}

/** Every question the app asks, each answered no. */
function questions(page: Page): readonly string[] {
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  return asked;
}

test.describe("with the phone's navigation drawer open over a comment box", () => {
  test.beforeEach(async ({ page }) => {
    await addNavigationDrawer(page);
  });

  // The box lies inert behind the drawer, and hears the key all the same.
  test("an Escape closes the drawer and asks nothing, and the next one asks about the comment's words", async ({
    page,
  }) => {
    const asked = questions(page);
    const field = await writeComment(page, "unsent words");
    await openNavigationDrawer(page);

    await page.keyboard.press("Escape");

    await expect(navigationDrawer(page)).toHaveAttribute("aria-modal", "false");
    expect(asked).toEqual([]);
    await expect(field).toHaveText("unsent words");

    await page.keyboard.press("Escape");

    await expect.poll(() => asked).toEqual([QUESTION]);
    await expect(field).toHaveText("unsent words");
  });

  test("an Escape closes the drawer and leaves an empty box, which the next one closes", async ({
    page,
  }) => {
    const asked = questions(page);
    await writeComment(page, "");
    await openNavigationDrawer(page);

    await page.keyboard.press("Escape");

    await expect(navigationDrawer(page)).toHaveAttribute("aria-modal", "false");
    await expect(newComment(page)).toHaveCount(1);

    await page.keyboard.press("Escape");

    await expect(newComment(page)).toHaveCount(0);
    expect(asked).toEqual([]);
  });
});

// Without the drawer, the box's own Escape.
for (const written of [
  {
    words: "unsent words",
    does: "asks about its words",
    asks: [QUESTION],
    boxes: 1,
  },
  { words: "", does: "closes it, empty, with no question", asks: [], boxes: 0 },
])
  test(`an Escape on a comment box ${written.does}`, async ({ page }) => {
    const asked = questions(page);
    await writeComment(page, written.words);

    await page.keyboard.press("Escape");

    await expect.poll(() => asked).toEqual(written.asks);
    await expect(newComment(page)).toHaveCount(written.boxes);
  });
