import { expect, test, type Page } from "@playwright/test";

import { middayTimeZone, nextFrames } from "./support/fixtures.ts";
import {
  CHIP,
  CURRENT,
  LIST,
  PANE,
  jumpEnded,
  next,
  openWindow,
  selectRequestFromList,
  wheelConversation,
} from "./support/need-you-window.ts";

test.setTimeout(90_000);
test.use({ timezoneId: middayTimeZone(new Date()) });

interface QuestionGeometry {
  readonly paneTop: number;
  readonly overlayTop: number;
  readonly numberTop: number;
  readonly numberBottom: number;
  readonly questionTop: number;
  /** The current request, or `null` when none is. */
  readonly current: string | null;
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
        current:
          document
            .querySelector("[data-current-request]")
            ?.getAttribute("data-block-id")
            ?.replace("block-", "") ?? null,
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

/** What decides, beside focus, whether a number key answers a question. */
interface NumberState {
  /** The number stands whole between the pane's top and the dock's. */
  readonly inSight: boolean;
  /** The current request, or `null` when none is. */
  readonly current: string | null;
}

async function numberState(
  page: Page,
  question: number,
  number: number,
): Promise<NumberState> {
  const at = await questionGeometry(page, question, number);
  return {
    inSight: at.numberTop >= at.paneTop && at.numberBottom <= at.overlayTop,
    current: at.current,
  };
}

/**
 * Waits until question `question` stands as `state` says. The app reads the
 * same at the key press (`use-question-digits.ts`): a number answers while it
 * is in sight and, from the arrows and the chip, its question is the current
 * one. A mark alone is too early: it is set as the jump starts.
 */
async function readyToPress(
  page: Page,
  question: number,
  number: number,
  state: NumberState,
): Promise<void> {
  // Not `expect.poll`: a card far up is not drawn yet, which throws.
  await expect(async () => {
    expect(await numberState(page, question, number)).toEqual(state);
  }).toPass({ timeout: 10_000 });
}

async function pressToAnswer(
  page: Page,
  question: number,
  number: number,
  current: string | null,
): Promise<void> {
  await readyToPress(page, question, number, { inSight: true, current });
  await page.keyboard.press(String(number));
  await expect(
    page.locator(
      `[data-block-id="block-question-${String(question)}"] button[aria-keyshortcuts="${String(number)}"]`,
    ),
  ).toHaveAttribute("aria-busy", "true");
}

/** Presses `number` and expects no choice picked. `state` holds before and
 *  after, so nothing on its way in or out decided the press. */
async function pressForNothing(
  page: Page,
  question: number,
  number: number,
  state: NumberState,
): Promise<void> {
  await readyToPress(page, question, number, state);
  await page.keyboard.press(String(number));
  await nextFrames(page, 2);
  // Read once: a choice picked and dropped again counts as picked.
  expect(
    await page
      .locator(`${PANE} button[aria-keyshortcuts][aria-pressed="true"]`)
      .count(),
  ).toBe(0);
  expect(await numberState(page, question, number)).toEqual(state);
}

/** Leaves question 2 the current one, with its third number under the dock and
 *  its first in sight. */
async function coverThirdChoice(page: Page): Promise<void> {
  // A wheel measured before the jump's last move would carry the card away.
  await jumpEnded(page);
  await scrollEdgeToDock(page, 2, (at) => at.numberBottom, 30);
  await readyToPress(page, 2, 1, { inSight: true, current: "question-2" });
}

async function answerUncoveredThirdChoice(page: Page): Promise<void> {
  await scrollEdgeToDock(page, 2, (at) => at.numberBottom, -30);
  await pressToAnswer(page, 2, 3, "question-2");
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
    await pressToAnswer(page, 1, 1, "question-1");
  });

  test("a number answers a list-picked request while focus stays on the chip", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await selectRequestFromList(page, "question-2");
    await expect(page.locator(CHIP)).toBeFocused();
    await pressToAnswer(page, 2, 1, "question-2");
  });

  test("a number answers nothing when Next stands on a permission", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    for (let index = 0; index < 5; index += 1) await next(page);
    await expect(
      page.getByRole("button", { name: "Next request" }),
    ).toBeFocused();
    await pressForNothing(page, 4, 1, {
      inSight: true,
      current: "worker-restore",
    });
    await page.getByRole("button", { name: "Previous request" }).click();
    await pressToAnswer(page, 4, 1, "question-4");
  });

  test("a number waits until the request list is closed", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    for (let index = 0; index < 4; index += 1) await next(page);
    const chip = page.locator(CHIP);
    await chip.click();
    await expect(page.locator(LIST)).toBeVisible();
    await expect(chip).toBeFocused();
    await pressForNothing(page, 4, 1, { inSight: true, current: "question-4" });
    await chip.click();
    await expect(page.locator(LIST)).toHaveCount(0);
    await expect(chip).toBeFocused();
    await pressToAnswer(page, 4, 1, "question-4");
  });

  test("a number stays in the message box when it has focus", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const message = page
      .locator('[data-composer-shell] [contenteditable="true"]')
      .first();
    await message.click();
    await expect(message).toBeFocused();
    await pressForNothing(page, 1, 1, { inSight: true, current: "question-1" });
    await expect(message).toHaveText("1");
    await page.getByRole("button", { name: "Next request" }).focus();
    await pressToAnswer(page, 1, 1, "question-1");
  });

  test("a number ignores another chat's request controls", async ({ page }) => {
    await openWindow(page, 5, "held");
    await next(page);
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
    await pressForNothing(page, 1, 1, { inSight: true, current: "question-1" });
    await page.getByRole("button", { name: "Next request" }).focus();
    await pressToAnswer(page, 1, 1, "question-1");
  });

  test("a number waits for a dialog to close while the arrow stays focused", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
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
    await pressForNothing(page, 1, 1, { inSight: true, current: "question-1" });
    await page.evaluate(() =>
      document.querySelector('[role="dialog"]')?.remove(),
    );
    await pressToAnswer(page, 1, 1, "question-1");
  });

  test("a number does not answer a teammate-settled request until Next picks another", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await page.evaluate(() => window.__needYou.settleElsewhere("question-1"));
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    await pressForNothing(page, 2, 1, { inSight: true, current: null });
    await next(page);
    await pressToAnswer(page, 2, 1, "question-2");
  });

  test("a number does not answer after Escape clears the request", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    await next(page);
    await page.keyboard.press("Escape");
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    await pressForNothing(page, 2, 1, { inSight: true, current: null });
    await next(page);
    await pressToAnswer(page, 1, 1, "question-1");
  });

  test("a number does not pick a covered choice while Next has focus", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await next(page);
    await coverThirdChoice(page);
    await pressForNothing(page, 2, 3, {
      inSight: false,
      current: "question-2",
    });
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
    await pressForNothing(page, 2, 3, {
      inSight: false,
      current: "question-2",
    });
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
    await pressForNothing(page, 2, 3, {
      inSight: false,
      current: "question-2",
    });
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
    await pressToAnswer(page, 2, 1, null);
  });

  test("a number answers question 1 after a keyboard step", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    const arrow = page.getByRole("button", { name: "Next request" });
    await arrow.focus();
    await page.keyboard.press("Enter");
    await expect(arrow).toBeFocused();
    await pressToAnswer(page, 1, 1, "question-1");
  });

  test("a number answers question 2 after the automatic jump", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    await pressToAnswer(page, 1, 1, "question-1");
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-2",
      { timeout: 2_500 },
    );
    await expect(arrow).toBeFocused();
    await pressToAnswer(page, 2, 1, "question-2");
  });
});
