import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, settledLayer } from "./support/fixtures.ts";

/**
 * Connecting Sentry from the bot's window: the window steps aside for the real
 * Settings > Connectors, and comes back once the attempt ends.
 */

const NAME = "Triage bot two";

function botWindow(page: Page): Locator {
  return page.getByRole("dialog").filter({
    has: page.getByRole("tab", { name: "Profile" }),
  });
}

const sentryRow = (page: Page): Locator =>
  page.locator('li[data-connector="sentry"]');

function pathname(page: Page): Promise<unknown> {
  return page.evaluate("window.__editBotOverSettings.pathname()");
}

/** Changes the bot's name, then double-clicks Connect for Sentry on Triggers. */
async function renameAndConnect(page: Page): Promise<void> {
  const window = await settledLayer(page, botWindow(page));
  await window.getByRole("tab", { name: "Profile" }).click();
  await window.getByRole("textbox", { name: "Name" }).fill(NAME);
  await window.getByRole("tab", { name: "Triggers" }).click();
  await window.getByRole("button", { name: "Add by hand" }).click();
  const connect = window.getByRole("button", { name: "Connect Sentry" });
  // A finger's height on the app's own scale, as its neighbours have.
  const least = await page.evaluate(() =>
    matchMedia("(pointer: coarse)").matches
      ? 2.75 * parseFloat(getComputedStyle(document.documentElement).fontSize)
      : 0,
  );
  expect((await connect.boundingBox())?.height).toBeGreaterThanOrEqual(least);
  await connect.dblclick();
}

async function connectFromTask(page: Page): Promise<void> {
  await page.goto(
    `${fixture("edit-bot-over-settings")}?start=landing&sentry=off`,
  );
  await page.waitForFunction("window.__editBotOverSettings !== undefined");
  await page.evaluate("window.__editBotOverSettings.openTask()");
  await expect(page.locator("[data-task-view]")).toBeVisible();
  await page.evaluate("window.__editBotOverSettings.editBot()");
  await renameAndConnect(page);
}

/** The row waits in Settings, and the bot's window is off the screen. */
async function expectWaiting(page: Page): Promise<void> {
  const row = sentryRow(page);
  await expect(
    row.getByText("Finish connecting in your browser").first(),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Open the page again" }),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Having trouble?" }),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();
  await expect(botWindow(page)).toBeHidden();
  await expect
    .poll(() => page.evaluate("window.__editBotOverSettings.opened().length"))
    .toBe(1);
}

/** The task's page with the bot's window over it, and no Settings. */
async function expectBackAtTask(page: Page): Promise<void> {
  await settledLayer(page, botWindow(page));
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Connectors", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator("[data-task-view]")).toBeVisible();
  expect(await pathname(page)).toMatch(/^\/epics\/epic-new-bot\//);
}

async function expectName(page: Page): Promise<void> {
  const window = botWindow(page);
  await window.getByRole("tab", { name: "Profile" }).click();
  await expect(window.getByRole("textbox", { name: "Name" })).toHaveValue(NAME);
}

const SIZES = [
  { name: "at 1152 px", width: 1152, height: 800, hasTouch: false },
  { name: "at 390 px", width: 390, height: 844, hasTouch: true },
] as const;

for (const size of SIZES) {
  test.describe(`from the task's window ${size.name}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      hasTouch: size.hasTouch,
    });

    test("Connect waits in Settings, and once connected the person is back at the window with the new name", async ({
      page,
    }, testInfo) => {
      await connectFromTask(page);
      await expectWaiting(page);
      await page.screenshot({
        path: testInfo.outputPath("waiting.png"),
        animations: "disabled",
      });

      await page.evaluate("window.__editBotOverSettings.connectSentry()");

      await expectBackAtTask(page);
      // Connected, the trigger's form is open where the press left it.
      await expect(
        botWindow(page).getByRole("group", { name: "New Sentry trigger" }),
      ).toBeVisible();
      await expect(
        botWindow(page).getByRole("button", { name: "Connect Sentry" }),
      ).toHaveCount(0);
      await expectName(page);
    });

    test("a typed return code brings the window back connected", async ({
      page,
    }) => {
      await connectFromTask(page);
      await expectWaiting(page);
      await page.evaluate("window.__editBotOverSettings.takeSentryCode()");
      const row = sentryRow(page);
      await row.getByRole("button", { name: "Having trouble?" }).click();
      await page.getByRole("menuitem", { name: "Enter return code" }).click();
      await row.getByLabel("Return code").pressSequentially("7K4MQ2XD");

      await row.getByRole("button", { name: "Connect", exact: true }).click();

      await expectBackAtTask(page);
      await expectName(page);
    });

    test("a refused role stays on the row, where its message can be copied", async ({
      page,
    }, testInfo) => {
      await connectFromTask(page);
      await expectWaiting(page);

      await page.evaluate("window.__editBotOverSettings.refuseSentryRole()");

      const row = sentryRow(page);
      await row.getByRole("button", { name: "Copy message" }).click();
      await expect(botWindow(page)).toBeHidden();
      await page.screenshot({
        path: testInfo.outputPath("role-refused.png"),
        animations: "disabled",
      });
    });

    test("Try again after a refused role brings the window back connected", async ({
      page,
    }) => {
      await connectFromTask(page);
      await expectWaiting(page);
      await page.evaluate("window.__editBotOverSettings.refuseSentryRole()");
      await sentryRow(page).getByRole("button", { name: "Try again" }).click();
      await expect(
        sentryRow(page).getByText("Finish connecting in your browser").first(),
      ).toBeVisible();

      await page.evaluate("window.__editBotOverSettings.connectSentry()");

      await expectBackAtTask(page);
      await expect(
        botWindow(page).getByRole("group", { name: "New Sentry trigger" }),
      ).toBeVisible();
      await expect(
        botWindow(page).getByText("Your Sentry role can't add apps"),
      ).toHaveCount(0);
      await expectName(page);
    });

    test("a refusal brings the window back with the new name and the reason on Triggers", async ({
      page,
    }, testInfo) => {
      await connectFromTask(page);
      await expectWaiting(page);

      await page.evaluate("window.__editBotOverSettings.refuseSentry()");

      await expectBackAtTask(page);
      await expect(
        botWindow(page).getByText("Sentry refused the connection"),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("refused.png"),
        animations: "disabled",
      });
      await expectName(page);
    });
  });
}

test.describe("at 1152 px", () => {
  test.use({ viewport: { width: 1152, height: 800 } });

  test("the row's Cancel brings the window back with the new name", async ({
    page,
  }) => {
    await connectFromTask(page);
    await expectWaiting(page);

    await sentryRow(page)
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    await expectBackAtTask(page);
    await expectName(page);
  });

  test("over Settings, once connected the window is back over Settings with the new name", async ({
    page,
  }) => {
    await page.goto(`${fixture("edit-bot-over-settings")}?sentry=off`);
    await page.waitForFunction("window.__editBotOverSettings !== undefined");
    await expect(page.locator('[data-connector="slack"]')).toBeVisible();
    await page.evaluate("window.__editBotOverSettings.editBotOverSettings()");
    await renameAndConnect(page);
    await expectWaiting(page);

    await page.evaluate("window.__editBotOverSettings.connectSentry()");

    await expect(botWindow(page)).toBeVisible();
    await expect(page.getByRole("dialog", { includeHidden: true })).toHaveCount(
      2,
    );
    await expectName(page);
  });
});
