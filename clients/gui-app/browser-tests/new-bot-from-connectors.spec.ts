import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, recordTileCrashes } from "./support/fixtures.ts";

/**
 * Making a new bot from Settings > Connectors, over the real Settings, tab
 * navigation, canvas, draft tile and chat. Send closes Settings, shows the
 * task and opens the bot's draft, which sends the message.
 */

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

let tileCrashes: readonly string[] = [];
test.beforeEach(({ page }) => {
  tileCrashes = recordTileCrashes(page);
});
test.afterEach(() => {
  expect(tileCrashes, "a tile crashed").toEqual([]);
});

const MESSAGE = "Look into the failing build";
const TASK = "Fix the checkout bug";
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const NOT_STARTED = "Couldn't start this bot. Try again.";

interface FixtureProbe {
  readonly ready: true;
  readonly openSettings: () => void;
  readonly openWindow: () => void;
  readonly failTaskRead: (failed: boolean) => void;
  readonly state: () => FixtureState;
}

declare global {
  interface Window {
    __newBotFromConnectors?: FixtureProbe;
  }
}

interface FixtureState {
  readonly settingsOpen: boolean;
  readonly windowOpen: boolean;
  readonly taskRead: boolean;
  readonly pathname: string;
}

async function openWindow(page: Page): Promise<void> {
  await page.goto(fixture("new-bot-from-connectors"));
  await page.waitForFunction("window.__newBotFromConnectors?.ready === true");
  await page.evaluate("window.__newBotFromConnectors.openSettings()");
  await page.evaluate("window.__newBotFromConnectors.openWindow()");
  await expect(
    page.getByRole("dialog", { name: "New bot: choose a task" }),
  ).toBeVisible();
}

async function fixtureState(page: Page): Promise<FixtureState> {
  return page.evaluate(() => {
    const probe = window.__newBotFromConnectors;
    if (probe === undefined) throw new Error("the fixture is not ready");
    return probe.state();
  });
}

/** Notes, in the order they first hold, what the page shows after Send. */
async function recordWhatIsShown(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = [];
    Reflect.set(window, "__shownOrder", seen);
    const parts: ReadonlyArray<readonly [string, () => boolean]> = [
      [
        "settings-closed",
        () => document.querySelector("[role=dialog]") === null,
      ],
      ["task-shown", () => document.querySelector("[data-task-view]") !== null],
      [
        "draft-shown",
        () => document.querySelector("[data-chat-composer]") !== null,
      ],
    ];
    const note = (): void => {
      for (const [name, holds] of parts)
        if (!seen.includes(name) && holds()) seen.push(name);
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
    });
  });
}

async function shownOrder(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => {
    const seen: unknown = Reflect.get(window, "__shownOrder");
    return Array.isArray(seen) ? seen.map(String) : [];
  });
}

for (const width of [PHONE_WIDTH, 630, 1280]) {
  test(`New bot spells out the permission beside its icon at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: PHONE_HEIGHT });
    await openWindow(page);
    await page.getByRole("button", { name: TASK }).click();

    const checkPermission = async (mode: string) => {
      const picker = page.getByRole("button", { name: mode });
      const label = picker.getByText(mode, { exact: true });
      await expect(label).toBeVisible();
      // The dialog widens as the task opens. Compare both boxes in one frame.
      const fits = await label.evaluate((text) => {
        const icon = text.closest("button")?.querySelector("svg");
        if (!icon) return false;
        const shield = icon.getBoundingClientRect();
        return (
          shield.width > 0 &&
          shield.right <= text.getBoundingClientRect().left &&
          text.scrollWidth <= text.clientWidth
        );
      });
      expect(fits).toBe(true);
      await expect(page.getByRole("button", { name: "Back" })).toBeInViewport();
      await expect(page.getByRole("button", { name: "Send" })).toBeInViewport();
      return picker;
    };
    const full = await checkPermission("Full access");
    await full.click();
    await page.getByRole("menuitemradio", { name: /^Auto/ }).click();
    await checkPermission("Auto");
  });
}

test("a narrow New bot footer names its shield on hover and restores the words when widened", async ({
  page,
}) => {
  await page.setViewportSize({ width: PHONE_WIDTH, height: PHONE_HEIGHT });
  await openWindow(page);
  await page.getByRole("button", { name: TASK }).click();
  const picker = page.getByRole("button", { name: "Full access" });
  const label = picker.getByText("Full access", { exact: true });
  await page.setViewportSize({ width: 210, height: PHONE_HEIGHT });
  await expect(picker).toBeInViewport();
  await expect(label).toBeHidden();
  await picker.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Full access");
  await page.setViewportSize({ width: PHONE_WIDTH, height: PHONE_HEIGHT });
  await expect(label).toBeVisible();
});

test("Send in an existing task closes Settings, shows the task, then opens the bot's chat with the message and the chosen permission", async ({
  page,
}) => {
  await openWindow(page);
  await page.getByRole("button", { name: TASK }).click();
  await expect(
    page.getByRole("textbox", { name: "First message" }),
  ).toHaveValue(MESSAGE);
  await page.getByRole("button", { name: /^Full access/ }).click();
  await page.getByRole("menuitemradio", { name: /^Auto/ }).click();
  await recordWhatIsShown(page);

  await page.getByRole("button", { name: "Send" }).click();

  await page.waitForFunction("window.__newBotProbe.createRequested()");
  expect(
    await page.evaluate("window.__newBotProbe.createdWithPermission()"),
  ).toBe("auto");
  expect(
    await page.evaluate("window.__newBotProbe.createdWithText()"),
  ).toContain(MESSAGE);
  await page.evaluate("window.__newBotProbe.answerCreate()");
  await page.waitForFunction("window.__newBotProbe.streamConnected()");
  await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
  await expect(page.locator("[data-user-message-display]")).toContainText(
    MESSAGE,
  );
  expect(await shownOrder(page)).toEqual([
    "settings-closed",
    "task-shown",
    "draft-shown",
  ]);
  const state = await fixtureState(page);
  expect(state.settingsOpen).toBe(false);
  expect(state.windowOpen).toBe(false);
  expect(state.pathname).toMatch(/^\/epics\//);
});

test("a Send for a task that cannot be read keeps the text and the window, and a second Send goes through", async ({
  page,
}) => {
  await openWindow(page);
  await page.getByRole("button", { name: TASK }).click();
  const box = page.getByRole("textbox", { name: "First message" });
  await box.fill(`${MESSAGE} today`);
  await expect.poll(async () => (await fixtureState(page)).taskRead).toBe(true);
  await page.evaluate("window.__newBotFromConnectors.failTaskRead(true)");

  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByRole("alert")).toHaveText(NOT_STARTED);
  await expect(box).toHaveValue(`${MESSAGE} today`);
  expect(await fixtureState(page)).toMatchObject({
    settingsOpen: true,
    windowOpen: true,
  });
  expect(await page.evaluate("window.__newBotProbe.createRequested()")).toBe(
    false,
  );

  await page.evaluate("window.__newBotFromConnectors.failTaskRead(false)");
  await page.getByRole("button", { name: "Send" }).click();

  await page.waitForFunction("window.__newBotProbe.createRequested()");
  expect(
    await page.evaluate("window.__newBotProbe.createdWithText()"),
  ).toContain(`${MESSAGE} today`);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT } });

  test("the sheet shows both steps inside the screen, with Send in view", async ({
    page,
  }) => {
    await openWindow(page);
    const inScreen = async (name: string): Promise<void> => {
      const sheet = page.getByRole("dialog", { name });
      // The sheet slides up; its box is final once its bottom edge is.
      await expect
        .poll(async () => {
          const box = await boxOf(sheet);
          return box.y + box.height;
        })
        .toBeLessThanOrEqual(PHONE_HEIGHT);
      const box = await boxOf(sheet);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE_WIDTH);
    };
    await inScreen("New bot: choose a task");
    const row = await boxOf(page.getByRole("button", { name: TASK }));
    expect(row.y + row.height).toBeLessThanOrEqual(PHONE_HEIGHT);

    await page.getByRole("button", { name: TASK }).click();
    await page
      .getByRole("textbox", { name: "First message" })
      .fill(
        Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n"),
      );

    await inScreen("New bot");
    const send = await boxOf(page.getByRole("button", { name: "Send" }));
    expect(send.y).toBeGreaterThanOrEqual(0);
    expect(send.y + send.height).toBeLessThanOrEqual(PHONE_HEIGHT);
    await expect(page.getByRole("button", { name: "Back" })).toBeInViewport();
  });

  test("Send leaves the Settings page for the task and opens the bot's chat with the message", async ({
    page,
  }) => {
    await openWindow(page);
    expect((await fixtureState(page)).pathname).toMatch(/^\/settings/);
    await page.getByRole("button", { name: TASK }).click();

    await page.getByRole("button", { name: "Send" }).click();

    await page.waitForFunction("window.__newBotProbe.createRequested()");
    expect(
      await page.evaluate("window.__newBotProbe.createdWithText()"),
    ).toContain(MESSAGE);
    await page.evaluate("window.__newBotProbe.answerCreate()");
    await page.waitForFunction("window.__newBotProbe.streamConnected()");
    await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
    await expect(page.locator("[data-user-message-display]")).toContainText(
      MESSAGE,
    );
    const state = await fixtureState(page);
    expect(state.pathname).toMatch(/^\/epics\//);
    expect(state.windowOpen).toBe(false);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
