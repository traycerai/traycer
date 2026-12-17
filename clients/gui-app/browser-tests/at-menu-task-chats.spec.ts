import { expect, test as base, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

const RELEASE_BOT = "release-helper";
const THREAD = "release-thread-one";
const DESKTOP = { width: 1280, height: 900 };

declare global {
  interface Window {
    __atMenuProbe?: {
      readonly ready: boolean;
      mentions(): string[];
      select(chatId: string): void;
      reset(): void;
    };
  }
}

type Fixtures = { readonly taskChatPage: Page };

const test = base.extend<Fixtures, Fixtures>({
  taskChatPage: [
    async ({ browser }, use) => {
      const context = await browser.newContext({
        viewport: DESKTOP,
        deviceScaleFactor: 1,
        colorScheme: "dark",
      });
      const page = await context.newPage();
      await page.goto(`${fixture("at-menu-task-chats")}?chat=${THREAD}`);
      await page.waitForFunction(() => window.__atMenuProbe?.ready === true);
      await expect(page.locator("[data-composer-editor]")).toBeVisible();
      await use(page);
      await context.close();
    },
    { scope: "worker" },
  ],
});

test.describe.configure({ mode: "default" });

test("a thread finds its parent bot by name and inserts its chat mention", async ({
  taskChatPage: page,
}) => {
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

test("a bot's own box does not list itself by name", async ({
  taskChatPage: page,
}) => {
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

test("a thread's @ menu lists its parent bot in Bots", async ({
  taskChatPage: page,
}) => {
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
