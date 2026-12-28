import { expect, test, type Page } from "@playwright/test";

import { nextFrames } from "./support/fixtures.ts";
import {
  CHIP,
  CURRENT,
  LIST,
  PANE,
  firstChoice,
  next,
  openWindow,
  selectRequestFromList,
  waitForCurrentInPane,
  wheelConversation,
} from "./support/need-you-window.ts";

test.setTimeout(90_000);

async function expectNoPickedChoice(page: Page): Promise<void> {
  await nextFrames(page, 2);
  expect(
    await page
      .locator(`${PANE} button[aria-keyshortcuts][aria-pressed="true"]`)
      .count(),
  ).toBe(0);
}

async function questionGeometry(
  page: Page,
  question: number,
  number: number,
): Promise<{
  readonly overlayTop: number;
  readonly numberBottom: number;
  readonly questionTop: number;
}> {
  return page.evaluate(
    ({ questionNumber, choiceNumber }) => {
      const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
      const tile =
        pane?.closest<HTMLElement>("[data-hosted-tile-instance-id]") ?? pane;
      const overlay = tile?.querySelector<HTMLElement>(
        "[data-chat-lower-surfaces-overlay]",
      );
      const card = document.querySelector<HTMLElement>(
        `[data-block-id="block-question-${String(questionNumber)}"]`,
      );
      const question = card?.querySelector<HTMLElement>("[data-open-question]");
      const hint = card?.querySelector<HTMLElement>(
        `[data-question-number="${String(choiceNumber)}"]`,
      );
      if (pane === null) throw new Error("chat pane is missing");
      if (overlay === null || overlay === undefined)
        throw new Error("chat lower surfaces are missing");
      if (question === null || question === undefined)
        throw new Error("question page is missing");
      if (hint === null || hint === undefined)
        throw new Error("question number is missing");
      return {
        overlayTop: overlay.getBoundingClientRect().top,
        numberBottom: hint.getBoundingClientRect().bottom,
        questionTop: question.getBoundingClientRect().top,
      };
    },
    { questionNumber: question, choiceNumber: number },
  );
}

async function focusPage(page: Page): Promise<void> {
  const onPage = await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    return document.activeElement === document.body;
  });
  expect(onPage).toBe(true);
}

/** Polled: a wheel scrolls the page some frames after it is sent. */
async function expectNumberInSight(
  page: Page,
  number: number,
  inSight: boolean,
): Promise<void> {
  await expect
    .poll(async () => {
      const at = await questionGeometry(page, 2, number);
      return at.numberBottom <= at.overlayTop;
    })
    .toBe(inSight);
}

/** Scrolls question 2, the current one, until the message box covers its third
 *  choice and not its first. */
async function coverThirdChoice(page: Page): Promise<void> {
  await wheelConversation(page, -350);
  await expectNumberInSight(page, 3, false);
  await expectNumberInSight(page, 1, true);
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    "block-question-2",
  );
}

async function answerUncoveredThirdChoice(page: Page): Promise<void> {
  await wheelConversation(page, 350);
  await expectNumberInSight(page, 3, true);
  await page.keyboard.press("3");
  await expect(
    page.locator(
      '[data-block-id="block-question-2"] button[aria-keyshortcuts="3"]',
    ),
  ).toHaveAttribute("aria-pressed", "true");
}

test.describe("number keys and the open requests", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("a number answers the request Next went to while focus stays on the arrow", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    const choice = firstChoice(page, 1);
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number answers a list-picked request while focus stays on the chip", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await selectRequestFromList(page, "question-2");
    await expect(page.locator(CHIP)).toBeFocused();
    const choice = firstChoice(page, 2);
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number answers nothing when Next stands on a permission", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    for (let index = 0; index < 5; index += 1) await next(page);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-worker-restore",
    );
    await expect(
      page.getByRole("button", { name: "Next request" }),
    ).toBeFocused();
    const choice = firstChoice(page, 4);
    await expect(choice).toBeInViewport();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await page.getByRole("button", { name: "Previous request" }).click();
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-4",
    );
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number waits until the request list is closed", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    for (let index = 0; index < 4; index += 1) await next(page);
    const choice = firstChoice(page, 4);
    await expect(choice).toBeInViewport();
    const chip = page.locator(CHIP);
    await chip.click();
    await expect(page.locator(LIST)).toBeVisible();
    await expect(chip).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await chip.click();
    await expect(page.locator(LIST)).toHaveCount(0);
    await expect(chip).toBeFocused();
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number stays in the message box when it has focus", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const message = page
      .locator('[data-composer-shell] [contenteditable="true"]')
      .first();
    const choice = firstChoice(page, 1);
    await expect(choice).toBeInViewport();
    await message.click();
    await expect(message).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await expect(message).toHaveText("1");
    await page.getByRole("button", { name: "Next request" }).focus();
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number ignores another chat's request controls", async ({ page }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const choice = firstChoice(page, 1);
    await expect(choice).toBeInViewport();
    await page.evaluate(() => {
      const request = document.querySelector(
        '[data-block-id="block-question-1"]',
      );
      const currentChat =
        request?.closest("[data-chat-keyboard-scroll-scope]") ?? null;
      const host = currentChat?.parentElement;
      if (host === null || host === undefined)
        throw new Error("chat keyboard scope has no parent");
      const otherChat = document.createElement("div");
      otherChat.dataset.chatKeyboardScrollScope = "";
      otherChat.dataset.active = "false";
      otherChat.innerHTML =
        '<span data-dock-focus-key="requests"><button>Other chat requests</button></span>';
      host.append(otherChat);
      otherChat.querySelector("button")?.focus();
    });
    await expect(
      page.getByRole("button", { name: "Other chat requests" }),
    ).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await page.getByRole("button", { name: "Next request" }).focus();
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number waits for a dialog to close while the arrow stays focused", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
    const choice = firstChoice(page, 1);
    await expect(choice).toBeInViewport();
    await page.evaluate(() => {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.textContent = "Blocking dialog";
      Object.assign(dialog.style, {
        position: "fixed",
        top: "20px",
        left: "20px",
        width: "300px",
        height: "200px",
        zIndex: "9999",
        background: "white",
      });
      document.body.append(dialog);
    });
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(arrow).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await page.evaluate(() =>
      document.querySelector('[role="dialog"]')?.remove(),
    );
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number does not answer a teammate-settled request until Next picks another", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await page.evaluate(() => window.__needYou.settleElsewhere("question-1"));
    await expect(page.locator(CURRENT)).toHaveCount(0);
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await next(page);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-2",
    );
    await page.keyboard.press("1");
    await expect(firstChoice(page, 2)).toHaveAttribute("aria-busy", "true");
  });

  test("a number does not answer after Escape clears the request", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    await next(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(CURRENT)).toHaveCount(0);
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    await expect(firstChoice(page, 2)).toBeInViewport();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await next(page);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-1",
    );
    await page.keyboard.press("1");
    await expect(firstChoice(page, 1)).toHaveAttribute("aria-busy", "true");
  });

  test("a number does not pick a covered choice while Next has focus", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await next(page);
    await coverThirdChoice(page);
    await page.keyboard.press("3");
    await expectNoPickedChoice(page);

    await answerUncoveredThirdChoice(page);
  });

  test("a number does not pick a covered choice with page focus", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await next(page);
    await coverThirdChoice(page);
    await focusPage(page);
    await page.keyboard.press("3");
    await expectNoPickedChoice(page);

    await answerUncoveredThirdChoice(page);
  });

  test("a number does not pick a covered choice when the dock is beside the pane", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await next(page);
    await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>("[data-chat-pane]");
      const overlay = pane?.querySelector<HTMLElement>(
        "[data-chat-lower-surfaces-overlay]",
      );
      const tile = pane?.closest<HTMLElement>("[data-hosted-tile-instance-id]");
      if (pane === null) throw new Error("chat pane is missing");
      if (overlay === null || overlay === undefined)
        throw new Error("chat lower surfaces are missing");
      if (tile === null || tile === undefined)
        throw new Error("hosted tile is missing");
      const besidePane = document.createElement("div");
      Object.assign(besidePane.style, {
        position: "absolute",
        inset: "0",
        pointerEvents: "none",
      });
      tile.append(besidePane);
      besidePane.append(overlay);
    });
    await coverThirdChoice(page);
    await focusPage(page);
    await page.keyboard.press("3");
    await expectNoPickedChoice(page);
  });

  test("a number chooses a visible page when the next page is under the message box", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    await next(page);
    await page.evaluate(() => window.__needYou.settleElsewhere("question-1"));
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await focusPage(page);
    await expect(firstChoice(page, 2)).toBeInViewport();
    const hiddenPage = await questionGeometry(page, 3, 1);
    expect(hiddenPage.questionTop).toBeGreaterThanOrEqual(
      hiddenPage.overlayTop,
    );
    expect(hiddenPage.questionTop).toBeLessThan(1400);
    await page.keyboard.press("1");
    await expect(firstChoice(page, 2)).toHaveAttribute("aria-busy", "true");
  });

  test("a number answers question 1 after a keyboard step", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    const arrow = page.getByRole("button", { name: "Next request" });
    await arrow.focus();
    await page.keyboard.press("Enter");
    await waitForCurrentInPane(page);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-1",
    );
    await expect(arrow).toBeFocused();
    await page.keyboard.press("1");
    await expect(firstChoice(page, 1)).toHaveAttribute("aria-busy", "true");
  });

  test("a number answers question 2 after the automatic jump", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    await page.keyboard.press("1");
    await expect(firstChoice(page, 1)).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-2",
      { timeout: 2_500 },
    );
    await expect(arrow).toBeFocused();
    await page.keyboard.press("1");
    await expect(firstChoice(page, 2)).toHaveAttribute("aria-busy", "true");
  });
});
