import { expect, test, type Page } from "@playwright/test";

import { boxOf, nextFrames } from "./support/fixtures.ts";
import {
  KEYBOARD_PX,
  PHONE,
  SIDEWAYS,
  SIDEWAYS_KEYBOARD_PX,
  boxOnScreen,
  openFittedCanvas,
  openPhoneArtifact,
  pressBack,
  raiseKeyboard,
  showSecondArtifactBeside,
} from "./support/phone-artifact.ts";

// The box a comment is written in on a phone, in the real phone tile, and the
// reply box in the list of comments. Where the boxes land over the keyboard is
// what jsdom cannot decide.
//
// An HTML page reads its own presses, so what is commented on there is clicked:
// Playwright's `tap` lands at the wrong height inside a cross-origin frame.

test.use({
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
  actionTimeout: 10_000,
});

const QUESTION = "Discard this comment draft? Unsaved text will be lost.";

function shownPage(page: Page) {
  return page.frameLocator('iframe[title="voice-plan"]');
}

function newComment(page: Page) {
  return page.getByRole("dialog", { name: "New comment" });
}

function written(page: Page) {
  return newComment(page).locator('[contenteditable="true"]');
}

function outline(page: Page) {
  // The ring is the picked element's; a mouse also leaves a hover outline.
  return page.locator("[data-canvas-selection-outline].ring-1");
}

/** Opens the artifact on the page linked as `link`, then turns Comments on. */
async function openCommenting(page: Page, link: string | null): Promise<void> {
  await openPhoneArtifact(page, "pages");
  const row = page.getByRole("toolbar", { name: "HTML artifact controls" });
  await expect(row).toContainText("Voice over the bot surface");
  if (link !== null) {
    await shownPage(page).getByRole("link", { name: link }).click();
    await expect(row).toContainText(link);
  }
  await page.getByRole("button", { name: "Comments" }).tap();
}

async function commentOnHeading(page: Page, section: number): Promise<void> {
  await shownPage(page)
    .locator(`#section-${String(section)} h2`)
    .click();
  await expect(newComment(page)).toBeVisible();
}

/** Every question the app asks, answered as `discard` says at the time. */
function answerQuestions(page: Page) {
  const questions = { asked: [] as string[], discard: false };
  page.on("dialog", (dialog) => {
    questions.asked.push(dialog.message());
    void (questions.discard ? dialog.accept() : dialog.dismiss());
  });
  return questions;
}

test("the box spans the tile on the keyboard, with what it is on in view above it, clear of the page's own top bar", async ({
  page,
}) => {
  // The page with a bar stuck to its top.
  await openCommenting(page, "Core flows");
  // A section low on the screen, where the keyboard and the box will be.
  await shownPage(page)
    .locator("#section-8")
    .evaluate((element) => {
      window.scrollTo(
        0,
        (element as HTMLElement).offsetTop - (window.innerHeight - 200),
      );
    });
  await shownPage(page)
    .locator("#section-8")
    .click({ position: { x: 3, y: 4 } });
  await expect(newComment(page)).toContainText('section "Section 8');
  await raiseKeyboard(page, KEYBOARD_PX);

  const keyboardTop = PHONE.height - KEYBOARD_PX;
  await expect
    .poll(async () => {
      const box = await boxOf(newComment(page));
      return keyboardTop - (box.y + box.height);
    })
    .toBeLessThanOrEqual(12);
  const box = await boxOf(newComment(page));
  expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop);
  expect(box.x).toBe(0);
  expect(box.width).toBe(PHONE.width);

  await expect
    .poll(async () => {
      const marked = await boxOf(outline(page));
      return marked.y + marked.height;
    })
    .toBeLessThanOrEqual(box.y);
  const bar = await boxOnScreen(page, "voice-plan", 'div[style*="sticky"]');
  expect((await boxOf(outline(page))).y).toBeGreaterThanOrEqual(
    bar.y + bar.height,
  );
});

test("the phone's Back asks before it drops typed text, and just closes an empty box", async ({
  page,
}) => {
  const questions = answerQuestions(page);
  await openCommenting(page, null);
  await commentOnHeading(page, 1);
  await written(page).fill("keep me");

  expect(await pressBack(page)).toBe(true);
  await expect.poll(() => questions.asked).toEqual([QUESTION]);
  await expect(written(page)).toHaveText("keep me");

  questions.discard = true;
  expect(await pressBack(page)).toBe(true);
  await expect(newComment(page)).toHaveCount(0);

  await commentOnHeading(page, 1);
  expect(await pressBack(page)).toBe(true);
  await expect(newComment(page)).toHaveCount(0);
  expect(questions.asked).toEqual([QUESTION, QUESTION]);
});

test("posting leaves the page where it was, and a tap on or just beside the pin opens the thread", async ({
  page,
}) => {
  await openCommenting(page, null);
  await shownPage(page)
    .locator("#section-8")
    .evaluate((element) => element.scrollIntoView({ block: "center" }));
  await commentOnHeading(page, 8);
  await written(page).fill("Say what this part costs");
  const scrolled = () =>
    shownPage(page)
      .locator("html")
      .evaluate((element) => element.scrollTop);
  const place = await scrolled();

  await newComment(page)
    .getByRole("button", { name: "Comment", exact: true })
    .tap();
  await expect(newComment(page)).toHaveCount(0);
  const pin = page.getByRole("button", { name: "Open comment 1" });
  await expect(pin).toBeVisible();
  await nextFrames(page, 10);
  expect(await scrolled()).toBe(place);
  const drawer = page.getByTestId("mobile-task-panel-drawer");
  await expect(drawer).toHaveCount(0);

  const { x, y, height } = await boxOf(pin);
  await page.touchscreen.tap(x - 5, y + height / 2);
  await expect(drawer).toContainText("Say what this part costs");
});

test("a tap on another element with the draft kept leaves the outline where it was", async ({
  page,
}) => {
  const questions = answerQuestions(page);
  await openCommenting(page, null);
  await commentOnHeading(page, 2);
  await written(page).fill("about the second part");
  const commented = await boxOnScreen(page, "voice-plan", "#section-2 h2");
  await expect
    .poll(async () => (await boxOf(outline(page))).y)
    .toBe(commented.y);

  await shownPage(page).locator("#section-3 h2").click();
  await expect.poll(() => questions.asked).toEqual([QUESTION]);
  await expect(written(page)).toHaveText("about the second part");
  await nextFrames(page, 20);
  expect((await boxOf(outline(page))).y).toBeCloseTo(
    (await boxOnScreen(page, "voice-plan", "#section-2 h2")).y,
    0,
  );
});

test("on a phone's side the app's header and the tile's rows make way for the box, and come back", async ({
  page,
}) => {
  await page.setViewportSize(SIDEWAYS);
  await openCommenting(page, null);
  await commentOnHeading(page, 1);
  const header = page.getByRole("banner");
  const tileName = page.getByText("voice-plan", { exact: true });
  const row = page.getByRole("toolbar", { name: "HTML artifact controls" });
  await expect(header).toBeVisible();

  await raiseKeyboard(page, SIDEWAYS_KEYBOARD_PX);
  await expect(header).toHaveCount(0);
  await expect(tileName).toBeHidden();
  await expect(row).toBeHidden();
  // One row: the button beside the text, both over the keyboard.
  const text = await boxOf(written(page));
  const post = await boxOf(
    newComment(page).getByRole("button", { name: "Comment", exact: true }),
  );
  expect(post.x).toBeGreaterThanOrEqual(text.x + text.width);
  expect(post.y).toBeLessThan(text.y + text.height);
  expect(post.y + post.height).toBeLessThanOrEqual(
    SIDEWAYS.height - SIDEWAYS_KEYBOARD_PX,
  );

  await raiseKeyboard(page, 0);
  await expect(header).toBeVisible();
  await expect(tileName).toBeVisible();
  await expect(row).toBeVisible();
});

test("in a narrow tile on a tablet, the box's buttons go below the text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 940, height: 820 });
  await openPhoneArtifact(page, "page");
  await showSecondArtifactBeside(page);
  await page
    .getByTestId("mobile-epic-tile-view")
    .getByRole("button", { name: "Comments" })
    .tap();
  await page
    .frameLocator('iframe[title="Release notes"]')
    .locator("#section-1 h2")
    .click();
  await expect(newComment(page)).toBeVisible();
  // Held sideways, a tablet's keyboard leaves little height too.
  await raiseKeyboard(page, 428);

  const post = newComment(page).getByRole("button", {
    name: "Comment",
    exact: true,
  });
  await expect
    .poll(async () => {
      const text = await boxOf(written(page));
      return (await boxOf(post)).y - (text.y + text.height);
    })
    .toBeGreaterThanOrEqual(0);
  expect((await boxOf(written(page))).width).toBeGreaterThan(400);
});

// Long enough that the box reaches under the keyboard unless the list moves.
const LONG_REPLY = Array.from(
  { length: 10 },
  (_unused, line) => `line ${String(line + 1)}`,
).join("\n");

for (const { held, viewport, keyboard } of [
  { held: "upright", viewport: PHONE, keyboard: KEYBOARD_PX },
  { held: "on its side", viewport: SIDEWAYS, keyboard: SIDEWAYS_KEYBOARD_PX },
]) {
  test(`a reply in the list of comments keeps its button above the keyboard, ${held}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openFittedCanvas(page);
    await page.getByRole("button", { name: "Open comment 2" }).tap();
    const drawer = page.getByTestId("mobile-task-panel-drawer");
    const reply = drawer.locator('[contenteditable="true"]');
    const send = drawer.getByRole("button", { name: "Reply", exact: true });
    await reply.tap();
    await raiseKeyboard(page, keyboard);
    await reply.fill(LONG_REPLY);

    await expect
      .poll(async () => {
        const { y, height } = await boxOf(send);
        return y + height;
      })
      .toBeLessThanOrEqual(viewport.height - keyboard);
    await expect(send).toBeInViewport({ ratio: 1 });
    // Some of the text shows above the button.
    expect((await boxOf(send)).y).toBeGreaterThan(0);
    await expect(reply).toBeInViewport();
  });
}

test.describe("with the phone's navigation drawer", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.set(window, "withNavigationDrawer", true);
    });
  });

  const drawer = (page: Page) => page.getByTestId("mobile-nav-drawer");

  /** By key, as a tap beside the box would itself ask about the comment. */
  async function openDrawer(page: Page): Promise<void> {
    await page.getByRole("button", { name: "Open the menu" }).press("Enter");
    await expect(drawer(page)).toHaveAttribute("aria-modal", "true");
    await expect(drawer(page)).toBeFocused();
  }

  // The box hears every Escape that nobody has cancelled, the drawer's too.
  test("an Escape that closes the drawer asks nothing about the comment being written, and the next one does", async ({
    page,
  }) => {
    const questions = answerQuestions(page);
    await openCommenting(page, null);
    await commentOnHeading(page, 1);
    await written(page).fill("unsent words");
    await openDrawer(page);

    await page.keyboard.press("Escape");

    await expect(drawer(page)).toHaveAttribute("aria-modal", "false");
    expect(questions.asked).toEqual([]);
    await expect(written(page)).toHaveText("unsent words");

    await page.keyboard.press("Escape");

    await expect.poll(() => questions.asked).toEqual([QUESTION]);
    await expect(written(page)).toHaveText("unsent words");
  });

  for (const focus of [
    { where: "on the drawer itself", control: null },
    { where: "on a button in it", control: "button" },
    { where: "in a text field in it", control: "textbox" },
  ] as const)
    test(`an Escape ${focus.where} closes the drawer`, async ({ page }) => {
      await openPhoneArtifact(page, "pages");
      await openDrawer(page);
      if (focus.control !== null) {
        const control = drawer(page).getByRole(focus.control);
        await control.focus();
        await expect(control).toBeFocused();
      }

      await page.keyboard.press("Escape");

      await expect(drawer(page)).toHaveAttribute("aria-modal", "false");
    });
});
