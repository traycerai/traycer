import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames, recordTileCrashes } from "./support/fixtures.ts";

/**
 * A person types in a chat while the task's connection to its computer is
 * made again. A browser takes the caret out of anything `inert` and does not
 * give it back, so a text field must stay live: no letter goes missing, and
 * the caret, the selection and a word being composed are where they were.
 * Everything else in the chat waits, and nothing is sent.
 */

test.use({ viewport: { width: 1280, height: 800 } });

let tileCrashes: readonly string[] = [];
test.beforeEach(({ page }) => {
  tileCrashes = recordTileCrashes(page);
});
test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

/** The real task shell around the panes, with its note and its card. */
const PAGE = `${fixture("new-bot-first-send")}?shell`;
const EDITOR = "[data-chat-composer] [contenteditable=true]";
const RECONNECTING = "Reconnecting to the host — sending is paused";
const BESIDE = '[data-hosted-tile-instance-id="inst-beside-chat"]';

/**
 * "still-connecting" is past the deadline with a server still being tried,
 * "ended" is the failure whose card has Retry.
 */
type Session = "ready" | "establishing" | "still-connecting" | "ended";

async function setTaskSession(page: Page, kind: Session): Promise<void> {
  await page.evaluate(
    `window.__newBotProbe.setTaskSession(${JSON.stringify(kind)})`,
  );
  await nextFrames(page, 2);
}

function actionsSent(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate("window.__newBotProbe.actionsSent()");
}

/** The new bot's first message is sent and its chat is opening. */
async function startBot(page: Page): Promise<void> {
  await page.goto(PAGE);
  await page.locator(EDITOR).click();
  await page.evaluate("window.__newBotProbe.linkFolder()");
  await page.keyboard.type("Fix the flaky login test");
  await page.keyboard.press("Enter");
  await page.waitForFunction("window.__newBotProbe.createRequested()");
  await page.evaluate("window.__newBotProbe.answerCreate()");
  await page.waitForFunction("window.__newBotProbe.streamConnected()");
}

/** The bot answered, and the box is empty and has the caret. */
async function openIdleChat(page: Page, reopened: boolean): Promise<void> {
  await startBot(page);
  await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
  await page.evaluate("window.__newBotProbe.finishTurn()");
  if (reopened) await page.evaluate("window.__newBotProbe.reopenChat()");
  await expect(page.locator("[data-user-message-display]")).toHaveCount(1);
  await expect(sendButton(page)).toBeVisible();
  await page.locator(EDITOR).click();
  await expect(page.locator(EDITOR)).toBeFocused();
}

function sendButton(page: Page): Locator {
  return page.getByRole("button", { name: "Send", exact: true });
}

/** Presses where the control is drawn, whether or not it takes the press. */
async function pressAt(page: Page, control: Locator): Promise<void> {
  const at = await control.boundingBox();
  if (at === null) throw new Error("the control is not drawn");
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
}

for (const chat of [
  // Its box stands in the record's own dock.
  { name: "a bot just started", reopened: false },
  { name: "a chat opened again", reopened: true },
]) {
  test.describe(chat.name, () => {
    test.beforeEach(({ page }) => openIdleChat(page, chat.reopened));

    for (const away of ["establishing", "still-connecting"] as const) {
      test(`keeps every letter typed while the session is ${away}`, async ({
        page,
      }) => {
        await page.keyboard.type("before ");
        await expect(page.locator(EDITOR)).toHaveText("before");
        const box = await page.locator(EDITOR).elementHandle();
        await setTaskSession(page, away);
        await page.keyboard.type("meanwhile ", { delay: 100 });
        await setTaskSession(page, "ready");
        await page.keyboard.type("after");

        await expect(page.locator(EDITOR)).toHaveText("before meanwhile after");
        expect(
          await box.evaluate((editor) => editor === document.activeElement),
          "the box the person began in still has the caret",
        ).toBe(true);
      });
    }

    test("keeps what is selected", async ({ page }) => {
      await page.keyboard.type("one two");
      for (let letter = 0; letter < 3; letter += 1)
        await page.keyboard.press("Shift+ArrowLeft");
      await setTaskSession(page, "establishing");
      await setTaskSession(page, "ready");
      await page.keyboard.type("three");

      await expect(page.locator(EDITOR)).toHaveText("one three");
    });

    test("keeps a word being composed, and the letters after it", async ({
      page,
    }) => {
      const input = await page.context().newCDPSession(page);
      const compose = (text: string): Promise<unknown> =>
        input.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      await compose("に");
      await setTaskSession(page, "establishing");
      await compose("にほ");
      await input.send("Input.insertText", { text: "日本" });
      await nextFrames(page, 2);
      await page.keyboard.type(" go");
      await setTaskSession(page, "ready");

      await expect(page.locator(EDITOR)).toHaveText("日本 go");
    });

    test("sends nothing until the session is back, and keeps the caret through a press on Send", async ({
      page,
    }) => {
      await page.keyboard.type("Then open a PR");
      const sent = await actionsSent(page);
      await setTaskSession(page, "establishing");
      await page.keyboard.press("Enter");
      await expect(page.getByText(RECONNECTING)).toBeVisible();
      await pressAt(page, sendButton(page));

      expect(await actionsSent(page)).toEqual(sent);
      await expect(page.locator(EDITOR)).toBeFocused();
      await expect(page.locator(EDITOR)).toHaveText("Then open a PR");

      await setTaskSession(page, "ready");
      await page.keyboard.press("Enter");
      await expect(page.locator(EDITOR)).toHaveText("");
      expect(await actionsSent(page)).toEqual([...sent, "send"]);
    });

    test("takes no key on a button that had the focus", async ({ page }) => {
      await page.keyboard.type("Then open a PR");
      const sent = await actionsSent(page);
      await sendButton(page).focus();
      await setTaskSession(page, "establishing");
      await page.keyboard.press("Enter");
      await setTaskSession(page, "ready");
      await page.keyboard.press("Enter");

      expect(await actionsSent(page)).toEqual(sent);
      await expect(page.locator(EDITOR)).toHaveText("Then open a PR");
    });

    for (const over of ["goes away", "takes a press on Retry"] as const) {
      test(`keeps every letter typed under the card with Retry, which then ${over}`, async ({
        page,
      }) => {
        await page.keyboard.type("before ");
        const sent = await actionsSent(page);
        await setTaskSession(page, "ended");
        const retry = page
          .getByTestId("epic-repoint-failure")
          .getByRole("button", { name: "Retry", exact: true });
        await expect(retry).toBeVisible();
        await page.keyboard.type("meanwhile", { delay: 100 });
        await page.keyboard.press("Enter");
        await nextFrames(page, 10);
        // Counted once: a retried check would wait until a notice has faded.
        expect(await page.getByText(RECONNECTING).count()).toBe(0);
        await expect(page.locator(EDITOR)).toBeFocused();
        if (over === "takes a press on Retry") {
          await pressAt(page, retry);
          await expect(retry).toHaveCount(0);
        }
        await setTaskSession(page, "ready");

        await expect(page.locator(EDITOR)).toHaveText("before meanwhile");
        expect(await actionsSent(page)).toEqual(sent);
      });
    }

    test("keeps an edited message open until it can be saved", async ({
      page,
    }) => {
      await page.locator("[data-user-message-display]").hover();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      const edit = page.getByRole("textbox", { name: "Edit message" });
      await expect(edit).toBeFocused();
      await page.keyboard.press("End");
      const sent = await actionsSent(page);
      await setTaskSession(page, "establishing");
      await page.keyboard.type(" twice");
      await page.keyboard.press("Enter");

      await expect(edit).toBeFocused();
      await expect(edit).toHaveText("Fix the flaky login test twice");
      expect(await actionsSent(page)).toEqual(sent);

      await setTaskSession(page, "ready");
      await page.keyboard.press("Enter");
      await expect
        .poll(() => actionsSent(page))
        .toEqual([...sent, "editUserMessage"]);
    });
  });
}

test("Stop waits for the session, and stops the turn after it", async ({
  page,
}) => {
  await startBot(page);
  await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();
  await setTaskSession(page, "establishing");
  await pressAt(page, stop);
  await stop.focus();
  await page.keyboard.press("Enter");
  expect(await actionsSent(page)).toEqual([]);

  await setTaskSession(page, "ready");
  await pressAt(page, stop);
  expect(await actionsSent(page)).toEqual(["stop"]);
});

test("Tab goes from a chat to Retry, and no letter lands in the chat beside", async ({
  page,
}) => {
  await openIdleChat(page, false);
  await page.evaluate("window.__newBotProbe.openChatBeside()");
  const beside = page.locator(`${BESIDE} ${EDITOR}`);
  await beside.click();
  await page.keyboard.type("one");
  await setTaskSession(page, "still-connecting");
  await page.keyboard.press("Tab");
  await page.keyboard.type("two");

  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(retry).toBeFocused({ timeout: 50 });
  }).toPass({ intervals: [0] });
  await setTaskSession(page, "ready");
  await expect(beside).toHaveText("one");
  await expect(
    page.locator(EDITOR).and(page.locator(`:not(${BESIDE} *)`)),
  ).toHaveText("");
});

for (const away of ["establishing", "ended"] as const) {
  test(`a new bot's box keeps every letter while the session is ${away}, and sends once it is back`, async ({
    page,
  }) => {
    await page.goto(PAGE);
    await page.locator(EDITOR).click();
    await page.evaluate("window.__newBotProbe.linkFolder()");
    await page.keyboard.type("Fix the ");
    await setTaskSession(page, away);
    await page.keyboard.type("flaky login test");
    await page.keyboard.press("Enter");

    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(page.locator(EDITOR)).toHaveText("Fix the flaky login test");
    expect(await page.evaluate("window.__newBotProbe.createRequested()")).toBe(
      false,
    );

    await setTaskSession(page, "ready");
    await page.keyboard.press("Enter");
    await page.waitForFunction("window.__newBotProbe.createRequested()");
  });
}

test("a tab takes no press, and a tab's name being typed keeps its letters", async ({
  page,
}) => {
  await openIdleChat(page, false);
  const tab = page.getByRole("tab");
  await setTaskSession(page, "establishing");
  await pressAt(page, page.locator('[data-testid^="tab-close-"]'));
  await nextFrames(page, 10);
  await expect(tab).toHaveCount(1);

  await setTaskSession(page, "ready");
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit Title" }).click();
  const name = tab.getByRole("textbox");
  await expect(name).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Login ");
  await setTaskSession(page, "establishing");
  await page.keyboard.type("fix");
  await page.keyboard.press("Enter");

  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Login fix");

  await setTaskSession(page, "ready");
  await page.keyboard.press("Enter");
  await expect(name).toHaveCount(0);
});
