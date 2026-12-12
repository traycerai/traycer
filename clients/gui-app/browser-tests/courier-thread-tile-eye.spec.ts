import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// The real chat tile of a thread
// (`src/__tests__/browser/courier-old-chat-eye.tsx?thread=1`): its Detailed
// view eye sits in the thread's header row, with no bell and no menu, while a
// bot's own chat keeps the eye floating over it. Each test ends on the thread
// in its normal view, so the run's last frame shows the header.

const HEADER = '[data-testid="courier-thread-header"]';
const EYE = '[data-testid="courier-detailed-view-toggle"]';

async function openTile(page: Page, thread: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=none&theme=dark${thread ? "&thread=1" : ""}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await expect(page.locator(EYE)).toBeVisible();
}

async function checkThreadTile(page: Page): Promise<void> {
  await openTile(page, true);
  const header = page.locator(HEADER);
  await expect(page.locator(EYE)).toHaveCount(1);
  await expect(header.locator(EYE)).toHaveCount(1);
  await expect(page.getByTestId("courier-thread-follow")).toHaveCount(0);
  await expect(page.getByTestId("courier-thread-more")).toHaveCount(0);
  await expect(header.locator(EYE)).toHaveAttribute(
    "aria-label",
    "Detailed view",
  );

  await header.locator(EYE).click();
  await expect(page.locator(EYE)).toHaveCount(1);
  await expect(header.locator(EYE)).toHaveAttribute(
    "aria-label",
    "Leave detailed view",
  );
  await expect(header.locator(EYE)).toContainText("Detailed view");

  await header.locator(EYE).click();
  await expect(header.locator(EYE)).toHaveAttribute(
    "aria-label",
    "Detailed view",
  );
}

/** Enter on the eye puts the pill in its place with the focus, Space gives the eye back. */
async function checkKeyboardSwitch(page: Page): Promise<void> {
  await openTile(page, true);
  const control = page.locator(HEADER).locator(EYE);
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

  test("a thread's eye is in its header, with no bell or menu", async ({
    page,
  }) => {
    await checkThreadTile(page);
  });

  test("a bot's eye floats over its chat, outside any thread header", async ({
    page,
  }) => {
    await openTile(page, false);

    await expect(page.locator(EYE)).toHaveCount(1);
    await expect(page.locator(HEADER)).toHaveCount(0);
    await expect(page.locator(EYE)).toHaveClass(/absolute/);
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

  test("a thread's eye is in its header, with no bell or menu", async ({
    page,
  }) => {
    await checkThreadTile(page);
  });

  test("a bot's eye floats over its chat, outside any thread header", async ({
    page,
  }) => {
    await openTile(page, false);

    await expect(page.locator(EYE)).toHaveCount(1);
    await expect(page.locator(HEADER)).toHaveCount(0);
  });

  test("the keyboard switches the view and keeps the focus on the eye", async ({
    page,
  }) => {
    await checkKeyboardSwitch(page);
  });
});
