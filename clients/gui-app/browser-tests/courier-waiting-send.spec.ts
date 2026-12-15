import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's conversation draws "Waiting" beside the time of a message the host
// holds for the next turn, and a tap on it opens the steer dialog. Real input
// in Chrome decides what jsdom cannot: where the dialog's send button lands
// under a finger, what Enter does on the focused button, and which control a
// press just above the time reaches.
//
// Drives `src/__tests__/browser/chat-send-follow.html?courier&waiting`: the
// real store, transcript and dialog, with `window.__waitingDialog` counting
// the sends the dialog answered.

test.use({ colorScheme: "dark" });

const LONG_MESSAGE = Array.from(
  { length: 16 },
  (_, index) => `Sentence ${String(index + 1)} of a long message that wraps.`,
).join(" ");

async function openRunning(
  page: Page,
  waitingParam: "end_turn" | "send_now",
): Promise<void> {
  const waitingQuery =
    waitingParam === "send_now" ? "waiting=send-now" : "waiting";
  await page.goto(
    `${fixture("chat-send-follow")}?courier&${waitingQuery}&bot=${encodeURIComponent("Deploy bot")}`,
  );
  await page.waitForFunction("window.__followDriver?.ready === true");
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
}

/** Sends `text` through the composer and returns its minted message id. */
async function sendThroughComposer(page: Page, text: string): Promise<string> {
  await page.getByRole("textbox").click();
  await page.keyboard.insertText(text);
  // On a phone, Return adds a line; the composer's button sends.
  const queue = page.getByRole("button", { name: "Queue", exact: true });
  if ((await queue.count()) > 0) await queue.click();
  else await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__followDriver?.lastMessageId() !== null,
  );
  return page.evaluate(() => {
    const id = window.__followDriver?.lastMessageId() ?? "";
    if (id === "") throw new Error("send produced no message id");
    return id;
  });
}

/** Sends `text` and has the host hold it for the next turn. */
async function sendHeldForNextTurn(page: Page, text: string): Promise<void> {
  const id = await sendThroughComposer(page, text);
  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueStatus(messageId, "pending", "next_turn");
  }, id);
  await expect(page.getByTestId("courier-waiting-send")).toBeVisible();
}

/**
 * Sends a message held as a same-turn steer, verifies plain "Waiting" text
 * appears, then stores it and verifies "Waiting" clears without changing the
 * bubble's height.
 */
async function expectSteerWaitingKeepsBubbleHeight(page: Page): Promise<void> {
  const id = await sendThroughComposer(
    page,
    "Check the deploy log and keep the branch clean until CI passes",
  );
  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueStatus(
      messageId,
      "steer_requested",
      "same_turn",
    );
  }, id);

  const waiting = page.getByTestId("courier-waiting");
  await expect(waiting).toBeVisible();
  await expect(waiting).toHaveText("Waiting");
  await expect(page.getByTestId("courier-waiting-send")).toHaveCount(0);

  const bubble = page.locator(
    `[data-message-id="${id}"] [data-user-message-display] .rounded-4xl`,
  );
  const before = await bubble.boundingBox();
  if (before === null) throw new Error("sent bubble is not drawn");

  await page.evaluate((messageId) => {
    window.__followDriver?.host.queueRemoved();
    window.__followDriver?.host.acceptNow(messageId);
  }, id);

  await expect(waiting).toHaveCount(0);
  await nextFrames(page, 2);
  const after = await bubble.boundingBox();
  if (after === null) throw new Error("stored bubble is not drawn");
  expect(after.height).toBe(before.height);
}

function sentFromDialog(page: Page): Promise<number> {
  return page.evaluate(() => window.__waitingDialog?.steered.length ?? -1);
}

test("Enter on the dialog's focused Wait closes it and sends nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page, "end_turn");
  await sendHeldForNextTurn(page, "Use Codex for the rest of this");

  await page.getByTestId("courier-waiting-send").click();
  await page.getByRole("button", { name: /^Wait/ }).focus();
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("steer-settings-conflict-dialog")).toHaveCount(
    0,
  );
  expect(await sentFromDialog(page)).toBe(0);
});

test("same-turn steer shows plain Waiting text and keeps the bubble height unchanged once stored", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page, "end_turn");
  await expectSteerWaitingKeepsBubbleHeight(page);
});

test("hover shows the Waiting. Send now tooltip and a double click opens one dialog without sending", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openRunning(page, "send_now");
  await sendHeldForNextTurn(page, "Send this into the running turn");

  const waiting = page.getByTestId("courier-waiting-send");
  await waiting.hover();
  await expect(
    page.getByRole("tooltip", { name: "Waiting. Send now" }),
  ).toBeVisible();

  await waiting.dblclick();
  await expect(page.getByTestId("steer-settings-conflict-dialog")).toHaveCount(
    1,
  );
  expect(await sentFromDialog(page)).toBe(0);
});

for (const width of [390, 320]) {
  test.describe(`a phone ${String(width)} wide`, () => {
    test.use({ hasTouch: true, isMobile: true });

    test("a double tap on Waiting does not end the turn, a later tap on the button does", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      await sendHeldForNextTurn(page, LONG_MESSAGE);
      const waiting = page.getByTestId("courier-waiting-send");
      const box = await waiting.boundingBox();
      if (box === null) throw new Error("Waiting is not drawn");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;

      for (const gapMs of [100, 300]) {
        await page.touchscreen.tap(x, y);
        await page.waitForTimeout(gapMs);
        // The dialog's send button opens under the finger that opened it.
        const under = await page.evaluate(
          ([px, py]) =>
            document
              .elementFromPoint(px, py)
              ?.closest("button")
              ?.getAttribute("data-testid") ?? null,
          [x, y],
        );
        expect(under).toBe("steer-settings-conflict-confirm");
        await page.touchscreen.tap(x, y);
        await nextFrames(page, 5);
        expect(await sentFromDialog(page)).toBe(0);
        await page.keyboard.press("Escape");
        await expect(
          page.getByTestId("steer-settings-conflict-dialog"),
        ).toHaveCount(0);
      }

      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(700);
      const confirm = await page
        .getByTestId("steer-settings-conflict-confirm")
        .boundingBox();
      if (confirm === null) throw new Error("the dialog's button is not drawn");
      await page.touchscreen.tap(
        confirm.x + confirm.width / 2,
        confirm.y + confirm.height / 2,
      );
      await nextFrames(page, 5);
      expect(await sentFromDialog(page)).toBe(1);
    });

    test("a press at the bottom of Show more reaches Show more, not Waiting", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      await sendHeldForNextTurn(page, LONG_MESSAGE);
      const more = await page
        .getByRole("button", { name: /Show more/ })
        .boundingBox();
      if (more === null) throw new Error("Show more is not drawn");

      const hit = await page.evaluate(
        ([px, py]) =>
          document.elementFromPoint(px, py)?.closest("button")?.textContent ??
          null,
        [more.x + more.width / 2, more.y + more.height - 1],
      );

      expect(hit).toMatch(/Show more/);
    });

    test("same-turn steer shows plain Waiting text and keeps the bubble height unchanged once stored", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      await expectSteerWaitingKeepsBubbleHeight(page);
    });

    test("a tap 30px below Waiting still reaches the button, and the button adds no height to the bubble", async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 470 });
      await openRunning(page, "end_turn");
      const id = await sendThroughComposer(
        page,
        "Check the deploy log and keep the branch clean until CI passes",
      );
      await page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "steer_requested",
          "same_turn",
        );
      }, id);
      await expect(page.getByTestId("courier-waiting")).toBeVisible();

      const bubble = page.locator(
        `[data-message-id="${id}"] [data-user-message-display] .rounded-4xl`,
      );
      const plainBox = await bubble.boundingBox();
      if (plainBox === null) throw new Error("plain Waiting bubble not drawn");

      await page.evaluate((messageId) => {
        window.__followDriver?.host.queueStatus(
          messageId,
          "pending",
          "next_turn",
        );
      }, id);
      const waiting = page.getByTestId("courier-waiting-send");
      await expect(waiting).toBeVisible();
      await nextFrames(page, 2);

      const buttonBubbleBox = await bubble.boundingBox();
      if (buttonBubbleBox === null) {
        throw new Error("button Waiting bubble not drawn");
      }
      expect(buttonBubbleBox.height).toBe(plainBox.height);

      const wordBox = await waiting.boundingBox();
      if (wordBox === null) throw new Error("Waiting button is not drawn");
      const hit = await page.evaluate(
        ([px, py]) =>
          document
            .elementFromPoint(px, py)
            ?.closest("button")
            ?.getAttribute("data-testid") ?? null,
        [wordBox.x + wordBox.width / 2, wordBox.y + 30],
      );
      expect(hit).toBe("courier-waiting-send");
    });
  });
}
