import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";

const RELEASE_BOT = "release-helper";
const THREAD = "release-thread-one";
test.use(layoutEditorUse());

declare global {
  interface Window {
    __atMenuProbe?: {
      readonly ready: boolean;
      mentions(): string[];
      draft(): { mentions: string[]; text: string };
      select(chatId: string): void;
      reset(): void;
    };
  }
}

const getPage = sharedPage({
  path: `${fixture("at-menu-task-chats")}?chat=${THREAD}`,
  ready: "window.__atMenuProbe?.ready === true",
  errorsGlobal: null,
});

test("a thread finds its parent bot by name and inserts its chat mention", async () => {
  const page = getPage();
  const field = page.locator("[data-composer-editor]");
  await field.click();
  await page.keyboard.type("@Release h");
  await expect(
    page.getByRole("option", { name: /^Release helper/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__atMenuProbe?.mentions()))
    .toEqual([RELEASE_BOT]);
});

test("a bot's own box does not list itself by name", async () => {
  const page = getPage();
  await page.evaluate(
    (chatId) => window.__atMenuProbe?.select(chatId),
    RELEASE_BOT,
  );
  await page.evaluate(() => window.__atMenuProbe?.reset());
  const field = page.locator(
    '[data-bot-composer="release-helper"] [data-composer-editor]',
  );
  await expect(field).toBeVisible();
  await field.click();
  await page.keyboard.type("@Release h");
  await expect(
    page.getByRole("option", {
      name: /^Release thread one Release helper/,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: /^Release helper/ }),
  ).toHaveCount(0);
});

test("a thread's @ menu lists its parent bot in Bots", async () => {
  const page = getPage();
  await page.evaluate((chatId) => window.__atMenuProbe?.select(chatId), THREAD);
  await page.evaluate(() => window.__atMenuProbe?.reset());
  const field = page.locator(
    `[data-bot-composer="${THREAD}"] [data-composer-editor]`,
  );
  await expect(field).toBeVisible();
  await field.click();
  await page.keyboard.type("@");
  await expect(page.getByRole("option", { name: "Bots" })).toBeVisible();
  await page.getByRole("option", { name: "Bots" }).click();
  await expect(
    page.getByRole("option", { name: /^Release helper/ }),
  ).toBeVisible();
});

test("pasting a bot chip into its own box keeps the label as text", async () => {
  const page = getPage();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate((chatId) => window.__atMenuProbe?.select(chatId), THREAD);
  await page.evaluate(() => window.__atMenuProbe?.reset());
  await page.keyboard.press("Escape");

  const threadField = page.locator(
    `[data-bot-composer="${THREAD}"] [data-composer-editor]`,
  );
  await expect(threadField).toBeVisible();
  await page.evaluate(() => window.__atMenuProbe?.reset());
  await threadField.click();
  await page.keyboard.type("@Release h");
  await expect(
    page.getByRole("option", { name: /^Release helper/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__atMenuProbe?.mentions()))
    .toEqual([RELEASE_BOT]);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");

  await page.evaluate(
    (chatId) => window.__atMenuProbe?.select(chatId),
    RELEASE_BOT,
  );
  const botField = page.locator(
    `[data-bot-composer="${RELEASE_BOT}"] [data-composer-editor]`,
  );
  await expect(botField).toBeVisible();
  await page.evaluate(() => window.__atMenuProbe?.reset());
  await botField.click();
  await page.keyboard.press("ControlOrMeta+V");

  await expect(botField).toContainText("Release helper");
  const draft = await page.evaluate(() => window.__atMenuProbe?.draft());
  expect(draft?.text).toBe("Release helper");
  expect(draft?.mentions).toEqual([]);
});

test("pasting a thread chip into its own box and pressing Enter keeps its label as text", async () => {
  const page = getPage();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(
    (chatId) => window.__atMenuProbe?.select(chatId),
    RELEASE_BOT,
  );
  await page.evaluate(() => window.__atMenuProbe?.reset());
  await page.keyboard.press("Escape");

  const botField = page.locator(
    `[data-bot-composer="${RELEASE_BOT}"] [data-composer-editor]`,
  );
  await expect(botField).toBeVisible();
  await botField.click();
  await page.keyboard.type("@Release thread o");
  await expect(
    page.getByRole("option", { name: /^Release thread one Release/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__atMenuProbe?.mentions()))
    .toEqual([THREAD]);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");

  await page.evaluate((chatId) => window.__atMenuProbe?.select(chatId), THREAD);
  await page.keyboard.press("Escape");
  const threadField = page.locator(
    `[data-bot-composer="${THREAD}"] [data-composer-editor]`,
  );
  await expect(threadField).toBeVisible();
  await page.evaluate(() => window.__atMenuProbe?.reset());
  await threadField.click();
  await page.keyboard.press("ControlOrMeta+V");
  await page.keyboard.press("Enter");

  await expect(threadField).toContainText("Release thread one");
  const draft = await page.evaluate(() => window.__atMenuProbe?.draft());
  expect(draft?.text).toBe("Release thread one");
  expect(draft?.mentions).toEqual([]);
});
