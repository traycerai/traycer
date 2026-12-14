import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// The real chat tile of a thread
// (`src/__tests__/browser/courier-old-chat-eye.tsx?thread=1`): the header row
// holds no eye, no bell and no menu, and the thread's view eye is in the row
// under its composer, as a bot's own chat's is.

const HEADER = '[data-testid="courier-thread-header"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';
const EDITOR = '[contenteditable="true"]';

async function openTile(page: Page, thread: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=none&theme=dark${thread ? "&thread=1" : ""}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await expect(page.locator(EYE)).toBeVisible();
}

/** The eye is the only one, under the composer's editor, not in any header. */
async function expectEyeUnderComposer(page: Page): Promise<void> {
  await expect(page.locator(EYE)).toHaveCount(1);
  await expect(page.locator(HEADER).locator(EYE)).toHaveCount(0);
  const eye = await page.locator(EYE).boundingBox();
  const editor = await page.locator(EDITOR).first().boundingBox();
  if (eye === null || editor === null) throw new Error("no boxes");
  expect(eye.y).toBeGreaterThanOrEqual(editor.y + editor.height - 1);
}

async function checkThreadTile(page: Page): Promise<void> {
  await openTile(page, true);
  await expect(page.locator(HEADER)).toHaveCount(1);
  await expect(page.getByTestId("courier-thread-follow")).toHaveCount(0);
  await expect(page.getByTestId("courier-thread-more")).toHaveCount(0);
  await expectEyeUnderComposer(page);
  const eye = page.locator(EYE);
  await expect(eye).toHaveAttribute("aria-label", "Detailed view");

  await eye.click();
  await expect(eye).toHaveAttribute("aria-label", "Leave detailed view");
  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(EYE)).toHaveCount(1);

  await eye.click();
  await expect(eye).toHaveAttribute("aria-label", "Detailed view");
}

/** Enter on the eye switches the view and the focus stays on it; Space switches back. */
async function checkKeyboardSwitch(page: Page): Promise<void> {
  await openTile(page, true);
  const control = page.locator(EYE);
  await control.focus();

  await page.keyboard.press("Enter");
  await expect(control).toHaveAttribute("aria-pressed", "true");
  await expect(control).toBeFocused();

  await page.keyboard.press("Space");
  await expect(control).toHaveAttribute("aria-pressed", "false");
  await expect(control).toBeFocused();
}

test.describe("desktop", () => {
  test.use({
    colorScheme: "dark",
    deviceScaleFactor: 1,
    viewport: { width: 1280, height: 800 },
  });

  test("a thread's header has no eye, bell or menu, and its eye is under the composer", async ({
    page,
  }) => {
    await checkThreadTile(page);
  });

  test("a bot's eye is under the composer, with no thread header", async ({
    page,
  }) => {
    await openTile(page, false);

    await expect(page.locator(HEADER)).toHaveCount(0);
    await expectEyeUnderComposer(page);
    await expect(page.locator(EYE)).not.toHaveClass(/absolute/);
  });

  test("the keyboard switches the view and keeps the focus on the eye", async ({
    page,
  }) => {
    await checkKeyboardSwitch(page);
  });
});

test.describe("phone 390 wide", () => {
  test.use({
    colorScheme: "dark",
    deviceScaleFactor: 1,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("a thread's header has no eye, bell or menu, and its eye is under the composer", async ({
    page,
  }) => {
    await checkThreadTile(page);
  });

  test("a bot's eye is under the composer, with no thread header", async ({
    page,
  }) => {
    await openTile(page, false);

    await expect(page.locator(HEADER)).toHaveCount(0);
    await expectEyeUnderComposer(page);
  });

  test("the keyboard switches the view and keeps the focus on the eye", async ({
    page,
  }) => {
    await checkKeyboardSwitch(page);
  });
});
