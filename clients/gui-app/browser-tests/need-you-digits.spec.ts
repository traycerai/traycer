import { expect, test, type Page } from "@playwright/test";

import { middayTimeZone, nextFrames } from "./support/fixtures.ts";
import {
  CHIP,
  CURRENT,
  LIST,
  PANE,
  firstChoice,
  jumpEnded,
  next,
  openWindow,
  selectRequestFromList,
  waitForCurrentInPane,
  wheelConversation,
} from "./support/need-you-window.ts";

test.setTimeout(90_000);
test.use({ timezoneId: middayTimeZone(new Date()) });

async function expectNoPickedChoice(page: Page): Promise<void> {
  await nextFrames(page, 2);
  expect(
    await page
      .locator(`${PANE} button[aria-keyshortcuts][aria-pressed="true"]`)
      .count(),
  ).toBe(0);
}

interface QuestionGeometry {
  readonly paneTop: number;
  readonly overlayTop: number;
  readonly numberTop: number;
  readonly numberBottom: number;
  readonly questionTop: number;
}

async function questionGeometry(
  page: Page,
  question: number,
  number: number,
): Promise<QuestionGeometry> {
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
      const number = hint.getBoundingClientRect();
      return {
        paneTop: pane.getBoundingClientRect().top,
        overlayTop: overlay.getBoundingClientRect().top,
        numberTop: number.top,
        numberBottom: number.bottom,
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

/**
 * Scrolls the conversation until `edge` of the question stands `below` px under
 * the top of the dock, above it when negative. It measures again after each
 * wheel, whose scroll comes a moment later.
 */
async function scrollEdgeToDock(
  page: Page,
  question: number,
  edge: (at: QuestionGeometry) => number,
  below: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const at = await questionGeometry(page, question, 3);
      const distance = edge(at) - at.overlayTop - below;
      if (Math.abs(distance) > 1) await wheelConversation(page, distance);
      return Math.abs(distance);
    })
    .toBeLessThanOrEqual(1);
}

/** Waits until the number stands, or does not stand, between the pane's top and
 *  the dock's: being inside the window is not enough. */
async function expectNumberInSight(
  page: Page,
  question: number,
  number: number,
  inSight: boolean,
): Promise<void> {
  await expect
    .poll(async () => {
      const at = await questionGeometry(page, question, number);
      return at.numberTop >= at.paneTop && at.numberBottom <= at.overlayTop;
    })
    .toBe(inSight);
}

/** Leaves question 2 the current one, with its third number under the dock and
 *  its first in sight. */
async function coverThirdChoice(page: Page): Promise<void> {
  // A wheel measured before the jump's last move would carry the card away.
  await jumpEnded(page);
  await scrollEdgeToDock(page, 2, (at) => at.numberBottom, 30);
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    "block-question-2",
  );
  await expectNumberInSight(page, 2, 3, false);
  await expectNumberInSight(page, 2, 1, true);
}

async function answerUncoveredThirdChoice(page: Page): Promise<void> {
  await scrollEdgeToDock(page, 2, (at) => at.numberBottom, -30);
  await expectNumberInSight(page, 2, 3, true);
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
    await expectNumberInSight(page, 4, 1, true);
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
    const chip = page.locator(CHIP);
    await chip.click();
    await expect(page.locator(LIST)).toBeVisible();
    await expect(chip).toBeFocused();
    await expectNumberInSight(page, 4, 1, true);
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
    await expectNumberInSight(page, 1, 1, true);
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
    await expectNumberInSight(page, 1, 1, true);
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
    await expectNumberInSight(page, 1, 1, true);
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
    await expectNumberInSight(page, 2, 1, true);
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
    await expectNumberInSight(page, 2, 1, true);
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

    await answerUncoveredThirdChoice(page);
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
    await scrollEdgeToDock(page, 3, (at) => at.questionTop, 10);
    const hidden = await questionGeometry(page, 3, 1);
    expect(hidden.questionTop).toBeGreaterThan(hidden.overlayTop);
    expect(hidden.numberBottom).toBeLessThan(1400);
    await expectNumberInSight(page, 2, 1, true);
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
