import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// The real chat tile of a thread
// (`src/__tests__/browser/courier-old-chat-eye.tsx?thread=1`): the header row
// holds no eye, no bell and no menu, and the thread's view eye floats at the
// top right of the conversation, as a bot's own chat's does.

const HEADER = '[data-testid="courier-thread-header"]';
const FLOATING = '[data-testid="courier-floating-eye"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';
const EDITOR = '[contenteditable="true"]';

async function openTile(page: Page, thread: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=none&theme=dark${thread ? "&thread=1" : ""}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await expect(page.locator(EYE)).toBeVisible();
}

/** The eye is the only one, floating at the top right of the conversation, not in any header or composer. */
async function expectEyeFloatingTopRight(page: Page): Promise<void> {
  await expect(page.locator(EYE)).toHaveCount(1);
  await expect(page.locator(FLOATING).locator(EYE)).toHaveCount(1);
  await expect(page.locator(HEADER).locator(EYE)).toHaveCount(0);
  const eye = await page.locator(EYE).boundingBox();
  const editor = await page.locator(EDITOR).first().boundingBox();
  const transcript = await page
    .locator("[data-chat-transcript]")
    .first()
    .boundingBox();
  if (eye === null || editor === null || transcript === null) {
    throw new Error("no boxes");
  }
  expect(eye.y + eye.height).toBeLessThanOrEqual(editor.y + 1);
  expect(eye.y).toBeGreaterThanOrEqual(transcript.y - 1);
  expect(eye.y).toBeLessThanOrEqual(transcript.y + 40);
}

async function checkThreadTile(page: Page): Promise<void> {
  await openTile(page, true);
  await expect(page.locator(HEADER)).toHaveCount(1);
  await expect(page.getByTestId("courier-thread-follow")).toHaveCount(0);
  await expect(page.getByTestId("courier-thread-more")).toHaveCount(0);
  await expectEyeFloatingTopRight(page);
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

  test("a thread's header has no eye, bell or menu, and its eye floats at the top right of the conversation", async ({
    page,
  }) => {
    await checkThreadTile(page);
  });

  test("a bot's eye floats at the top right of the conversation, with no thread header", async ({
    page,
  }) => {
    await openTile(page, false);

    await expect(page.locator(HEADER)).toHaveCount(0);
    await expectEyeFloatingTopRight(page);
    await expect(page.locator(FLOATING)).toHaveClass(/\babsolute\b/);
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

  test("a thread's header has no eye, bell or menu, and its eye floats at the top right of the conversation", async ({
    page,
  }) => {
    await checkThreadTile(page);
  });

  test("a bot's eye floats at the top right of the conversation, with no thread header", async ({
    page,
  }) => {
    await openTile(page, false);

    await expect(page.locator(HEADER)).toHaveCount(0);
    await expectEyeFloatingTopRight(page);
  });

  test("the keyboard switches the view and keeps the focus on the eye", async ({
    page,
  }) => {
    await checkKeyboardSwitch(page);
  });
});
