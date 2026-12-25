import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

/**
 * A bot opened from Settings > Connectors, in an app that was loaded there and
 * never showed the bot's task: its window is a second dialog over the real
 * Settings modal, and closing it must close that one alone and give focus back
 * to where the person was.
 */

test.use({ viewport: { width: 1280, height: 800 } });

const BOT = "Triage bot";

async function openBotList(
  page: Page,
  connector: "slack" | "sentry",
): Promise<Locator> {
  await page.goto(fixture("edit-bot-over-settings"));
  const row = page.locator(`[data-connector="${connector}"]`);
  await row.getByRole("button", { name: "1 bot" }).click();
  return row;
}

function botWindow(page: Page): Locator {
  return page.getByRole("dialog").filter({
    has: page.getByRole("tab", { name: "Profile" }),
  });
}

async function editBot(page: Page, row: Locator): Promise<Locator> {
  const edit = row.getByRole("button", { name: `Edit ${BOT}` });
  await edit.click();
  await expect(botWindow(page)).toBeVisible();
  return edit;
}

async function closeBotWindow(page: Page): Promise<void> {
  await botWindow(page)
    .getByRole("button", { name: "Close", exact: true })
    .click();
}

/** The phone's Settings page is all there is, still on Connectors. */
async function expectSettingsPage(page: Page): Promise<void> {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate("window.__editBotOverSettings.pathname()")).toBe(
    "/settings/mcp-servers",
  );
}

/** Notes every painted frame that leaves focus on the page's body. */
async function recordFocusOnBody(page: Page): Promise<void> {
  await page.evaluate(() => {
    Reflect.set(window, "__focusWasOnBody", false);
    const look = (): void => {
      if (document.activeElement === document.body)
        Reflect.set(window, "__focusWasOnBody", true);
      requestAnimationFrame(look);
    };
    look();
  });
}

function focusWasOnBody(page: Page): Promise<boolean> {
  return page.evaluate(() => Reflect.get(window, "__focusWasOnBody") !== false);
}

/** Settings is still up on Connectors. */
async function expectOnlyTheBotWindowClosed(page: Page): Promise<void> {
  await expect(botWindow(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Connectors", exact: true }),
  ).toBeVisible();
}

test("Escape closes only the bot's window, and focus is back on its Edit button", async ({
  page,
}) => {
  const row = await openBotList(page, "slack");
  const edit = await editBot(page, row);
  await expect(page.getByRole("dialog", { includeHidden: true })).toHaveCount(
    2,
  );

  await page.keyboard.press("Escape");

  await expectOnlyTheBotWindowClosed(page);
  await expect(edit).toBeFocused();
});

test("the window's Close button closes only it, and focus is back on its Edit button", async ({
  page,
}) => {
  const row = await openBotList(page, "slack");
  const edit = await editBot(page, row);

  await closeBotWindow(page);

  await expectOnlyTheBotWindowClosed(page);
  await expect(edit).toBeFocused();
});

test("Add to a bot keeps focus on its button while the bot opens, and gives it back when the bot closes", async ({
  page,
}) => {
  const row = await openBotList(page, "sentry");
  const add = row.getByRole("button", { name: "Add to a bot" });
  await add.click();
  await recordFocusOnBody(page);

  await page
    .getByRole("menu", { name: "Add Sentry to a bot" })
    .getByRole("menuitem", { name: BOT })
    .click();

  await expect(botWindow(page)).toBeVisible();
  expect(await focusWasOnBody(page)).toBe(false);

  await page.keyboard.press("Escape");

  await expectOnlyTheBotWindowClosed(page);
  await expect(add).toBeFocused();
});

test("Escape closes only the New bot window, and focus is back on Add to a bot", async ({
  page,
}) => {
  const row = await openBotList(page, "sentry");
  const add = row.getByRole("button", { name: "Add to a bot" });
  await add.click();
  await page
    .getByRole("menu", { name: "Add Sentry to a bot" })
    .getByRole("menuitem", { name: "New bot" })
    .click();
  const newBot = page.getByRole("dialog", { name: "New bot: choose a task" });
  await expect(newBot).toBeVisible();

  await page.keyboard.press("Escape");

  await expect(newBot).toHaveCount(0);
  await expectOnlyTheBotWindowClosed(page);
  await expect(add).toBeFocused();
});

test("a sign-in renewed under the bot's window keeps it and its text, and closing focuses the connector's row", async ({
  page,
}) => {
  const row = await openBotList(page, "slack");
  await editBot(page, row);
  await botWindow(page).getByRole("tab", { name: "Profile" }).click();
  const name = botWindow(page).getByRole("textbox", { name: "Name" });
  await name.fill("Triage bot two");

  await page.evaluate("window.__editBotOverSettings.renewSignIn()");
  await page.waitForFunction("window.__editBotOverSettings.listReadHeld()");
  await expect(row).toHaveCount(0);
  await expect(name).toHaveValue("Triage bot two");

  await page.evaluate("window.__editBotOverSettings.releaseListRead()");
  await expect(row).toHaveCount(1);
  await expect(name).toHaveValue("Triage bot two");

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discard" }).click();

  await expect(botWindow(page)).toHaveCount(0);
  await expect(row.locator(":focus")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

const SIZES = [
  { name: "at 1152 px", width: 1152, height: 800, hasTouch: false },
  { name: "on a phone", width: 390, height: 844, hasTouch: true },
] as const;

/** The app as it is on Home, or on the bot's task, with Settings then opened. */
async function openSettingsFromApp(
  page: Page,
  behind: "home" | "task",
  connector: "slack" | "sentry",
): Promise<Locator> {
  await page.goto(`${fixture("edit-bot-over-settings")}?start=home`);
  await page.waitForFunction("window.__editBotOverSettings !== undefined");
  if (behind === "task") {
    await page.evaluate("window.__editBotOverSettings.openTask()");
    await expect(page.locator("[data-task-view]")).toBeVisible();
  }
  await page.evaluate("window.__editBotOverSettings.openSettings()");
  const row = page.locator(`[data-connector="${connector}"]`);
  await row.getByRole("button", { name: "1 bot" }).click();
  return row;
}

/** The task's page is all there is, with `says` of the chat on screen. */
async function expectTaskChat(page: Page, says: string): Promise<void> {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("[data-task-view]")).toBeVisible();
  await expect(page.getByText(says)).toBeVisible();
  expect(
    await page.evaluate("window.__editBotOverSettings.pathname()"),
  ).toMatch(/^\/epics\/epic-new-bot\//);
}

async function askInChat(page: Page, row: Locator): Promise<void> {
  await editBot(page, row);
  await botWindow(page).getByRole("button", { name: "Ask in chat" }).click();
}

async function expectTriggerRequest(page: Page): Promise<void> {
  await expectTaskChat(page, "What the bot's own chat says");
  await expect(
    page.locator("[data-chat-composer] [contenteditable=true]"),
  ).toContainText("Add a trigger:");
}

for (const size of SIZES) {
  test.describe(`leaving for the task ${size.name}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      hasTouch: size.hasTouch,
    });

    test("Ask in chat from Home ends on the bot's chat, its request written", async ({
      page,
    }, testInfo) => {
      const row = await openSettingsFromApp(page, "home", "sentry");

      await askInChat(page, row);

      await expectTriggerRequest(page);
      await page.screenshot({
        path: testInfo.outputPath("ask-in-chat.png"),
        animations: "disabled",
      });
    });

    test("a Listening link from Home ends on that chat in the task", async ({
      page,
    }) => {
      const row = await openSettingsFromApp(page, "home", "slack");
      await editBot(page, row);
      await botWindow(page)
        .getByRole("button", { name: /Listening in|Slack/ })
        .first()
        .click();

      await page.getByRole("button", { name: "A Traycer thread" }).click();

      await expectTaskChat(page, "What the deploy thread says");
    });
  });
}

test("Ask in chat over the bot's own task ends on the bot's chat, in the same tab", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1152, height: 800 });
  const row = await openSettingsFromApp(page, "task", "sentry");
  const tabs = await page.evaluate("window.__editBotOverSettings.taskTabs()");
  expect(tabs).toHaveLength(1);

  await askInChat(page, row);

  await expectTriggerRequest(page);
  expect(
    await page.evaluate("window.__editBotOverSettings.taskTabs()"),
  ).toEqual(tabs);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("Edit opens the bot over the Settings page, and closing it leaves the page on Connectors", async ({
    page,
  }) => {
    const row = await openBotList(page, "slack");
    const edit = await editBot(page, row);

    await closeBotWindow(page);

    await expectSettingsPage(page);
    await expect(edit).toBeFocused();
  });

  test("Add to a bot opens the picked bot over the Settings page", async ({
    page,
  }) => {
    const row = await openBotList(page, "sentry");
    const add = row.getByRole("button", { name: "Add to a bot" });
    await add.click();
    await page
      .getByRole("dialog", { name: "Add Sentry to a bot" })
      .getByRole("button", { name: BOT })
      .click();
    await expect(botWindow(page)).toBeVisible();

    await closeBotWindow(page);

    await expectSettingsPage(page);
    await expect(add).toBeFocused();
  });
});
