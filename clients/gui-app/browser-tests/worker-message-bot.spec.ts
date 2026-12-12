import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A worker's chat takes no person's message; its bar offers "Message <bot>".
// The button brings the worker's bot to the front of the task's bots pane and
// puts the worker's chip at the end of that bot's message box, keeping what
// was typed there; the caret beside it does the same in another bot. Nothing
// is sent.
//
// The fixture is the worker's own lower surface beside the bots pane's real
// tab strip and message box, over the task's real canvas and draft stores.
// Pictures: each test attaches its page at desktop and phone width, in the
// dark theme. WORKER_MESSAGE_BOT_SHOTS_DIR=<dir> also writes them into <dir>.

const DESKTOP = { width: 1000, height: 700 };
const PHONE = { width: 390, height: 844 };
const SHOTS_DIR = process.env.WORKER_MESSAGE_BOT_SHOTS_DIR;
const RELEASE_ID = "worker-bot-release";
const BUILD_ID = "worker-bot-build";
const WORKER_ID = "worker-bot-worker";

declare global {
  interface Window {
    __workerBot?: {
      readonly ready: boolean;
      readonly chips: (botId: string) => ReadonlyArray<string>;
      readonly draftText: (botId: string) => string;
      readonly front: () => string | null;
      readonly reset: (botId: string) => void;
    };
  }
}

async function open(page: Page, front: string): Promise<void> {
  await page.goto(fixture("worker-message-bot"));
  await page.waitForFunction(() => window.__workerBot?.ready === true);
  await page.evaluate((botId) => {
    window.__workerBot?.reset(botId);
  }, front);
  await expect(page.getByTestId("message-bot-primary")).toBeVisible();
}

async function pictures(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  for (const [form, size] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await nextFrames(page, 2);
    const shot = await page.screenshot({ fullPage: true });
    await testInfo.attach(`${name}-${form}`, {
      body: shot,
      contentType: "image/png",
    });
    if (SHOTS_DIR !== undefined) {
      await mkdir(SHOTS_DIR, { recursive: true });
      await writeFile(path.join(SHOTS_DIR, `${name}-${form}.png`), shot);
    }
  }
  await page.setViewportSize(DESKTOP);
}

const front = (page: Page): Promise<string | null | undefined> =>
  page.evaluate(() => window.__workerBot?.front());
const chips = (
  page: Page,
  botId: string,
): Promise<ReadonlyArray<string> | undefined> =>
  page.evaluate((id) => window.__workerBot?.chips(id), botId);
const draftText = (page: Page, botId: string): Promise<string | undefined> =>
  page.evaluate((id) => window.__workerBot?.draftText(id), botId);

test.use({ viewport: DESKTOP, deviceScaleFactor: 1, colorScheme: "dark" });

test("Message <bot> brings the worker's bot forward with the worker's chip, once", async ({
  page,
}, testInfo) => {
  await open(page, BUILD_ID);
  await expect(page.getByTestId("message-bot-primary")).toHaveText(
    "Message Release helper",
  );
  await page.getByTestId("message-bot-primary").click();

  await expect.poll(() => front(page)).toBe(RELEASE_ID);
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await expect(
    page.getByTestId("bots-pane").getByRole("textbox"),
  ).toContainText("Fix the login redirect");
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await pictures(page, testInfo, "message-bot");
});

test("the caret's menu does the same in another bot and leaves the first bot's box alone", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID);
  await page.getByTestId("message-bot-more").click();
  const menu = page.getByTestId("message-bot-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("message-bot-menu-item")).toHaveCount(1);
  await pictures(page, testInfo, "message-bot-menu");
  await menu.getByRole("menuitem", { name: "Build runner" }).click();

  await expect.poll(() => front(page)).toBe(BUILD_ID);
  await expect.poll(() => chips(page, BUILD_ID)).toEqual([WORKER_ID]);
  expect(await chips(page, RELEASE_ID)).toEqual([]);
});

test("the keyboard reaches the caret, opens the menu and Escape gives focus back", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID);
  const more = page.getByTestId("message-bot-more");
  await page.getByTestId("message-bot-primary").focus();
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();

  await page.keyboard.press("Enter");
  const menu = page.getByTestId("message-bot-menu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await pictures(page, testInfo, "message-bot-keyboard");
});

test("what was typed in the bot stays, and the chip follows it after a space", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID);
  const box = page.getByTestId("bots-pane").getByRole("textbox");
  await box.click();
  await page.keyboard.type("Please look at");
  await expect.poll(() => draftText(page, RELEASE_ID)).toBe("Please look at");

  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await expect
    .poll(() => draftText(page, RELEASE_ID))
    .toMatch(/^Please look at @.+$/);
  expect(await draftText(page, RELEASE_ID)).toContain("Please look at @");
  await pictures(page, testInfo, "message-bot-draft");
});

test("the bot's message box has focus with the caret after the chip", async ({
  page,
}) => {
  await open(page, BUILD_ID);
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => front(page)).toBe(RELEASE_ID);
  await expect(
    page.getByTestId("bots-pane").getByRole("textbox"),
  ).toBeFocused();
  // The caret is after the chip: typing continues the line.
  await page.keyboard.type("now");
  await expect.poll(() => draftText(page, RELEASE_ID)).toMatch(/@.*\s+now$/);
});
