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

async function selectChat(chatId: string): Promise<void> {
  const page = getPage();
  await page.evaluate((id) => window.__atMenuProbe?.select(id), chatId);
  await page.evaluate(() => window.__atMenuProbe?.reset());
  await page.keyboard.press("Escape");
  const field = page.locator(
    `[data-bot-composer="${chatId}"] [data-composer-editor]`,
  );
  await expect(field).toBeVisible();
  await field.click();
  await page.keyboard.type("@");
}

async function openGroup(group: "Threads" | "Workers"): Promise<void> {
  const page = getPage();
  const row = page.getByRole("option", { name: new RegExp(`^${group}\\b`) });
  await expect(row).toBeVisible();
  await row.click();
}

test("a thread box lists only its sibling thread and workers", async () => {
  const page = getPage();
  await selectChat(THREAD);
  await openGroup("Threads");
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(
    page.getByRole("option", { name: /^Release thread two Release helper/ }),
  ).toBeVisible();

  await page.getByRole("option", { name: /^Back\b/ }).click();
  await openGroup("Workers");
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(
    page.getByRole("option", { name: /^Release thread one worker/ }),
  ).toBeVisible();
});

test("a bot box lists its threads and live workers", async () => {
  const page = getPage();
  await selectChat(RELEASE_BOT);
  await openGroup("Threads");
  await expect(page.getByRole("option")).toHaveCount(3);
  await expect(
    page.getByRole("option", { name: /^Release thread one Release helper/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: /^Release thread two Release helper/ }),
  ).toBeVisible();

  await page.getByRole("option", { name: /^Back\b/ }).click();
  await openGroup("Workers");
  await expect(page.getByRole("option")).toHaveCount(3);
  await expect(
    page.getByRole("option", { name: /^Release thread one worker/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: /^Release worker one/ }),
  ).toBeVisible();
});

test("thread box root search still finds another bot's workers", async () => {
  const page = getPage();
  await selectChat(THREAD);
  await page.keyboard.type("Build w");
  await expect(
    page.getByRole("option", { name: /^Build worker one/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: /^Build worker two/ }),
  ).toBeVisible();
  await expect(page.getByRole("option", { name: /^Build worker/ })).toHaveCount(
    2,
  );
});
