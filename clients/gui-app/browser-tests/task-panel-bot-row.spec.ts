import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";

// A bot's row in the task panel opens the bot wherever it is pressed, except
// on the "…" button, which opens its actions menu; its state line is
// plain text, so a press there opens the bot too. Hit testing and focus order are the claims, so every press is real
// input by coordinates. The fixture is the real `TaskPanelBotsTab` over an
// idle bot, a working bot and a bot whose last turn failed, which carries the
// Failed chip as a chat that failed does.
//
// Two more bots carry a reason while the task's chats are updated: one that
// could not be checked still opens and says why; one set aside opens nothing
// and offers Report alone, which the keyboard reaches.
//
// Pictures: the failed, unchecked and set-aside rows are attached;
// TASK_PANEL_BOT_ROW_SHOTS_DIR=<dir> also writes them into <dir>.

const IDLE_BOT_ID = "bot-row-idle";
const WORKING_BOT_ID = "bot-row-working";
const FAILED_BOT_ID = "bot-row-failed";
const UNCHECKED_BOT_ID = "bot-row-unchecked";
const SET_ASIDE_BOT_ID = "bot-row-set-aside";
const UNCHECKED_THREAD_ID = "bot-row-thread-unchecked";
const SET_ASIDE_THREAD_ID = "bot-row-thread-set-aside";
const SHOTS_DIR = process.env.TASK_PANEL_BOT_ROW_SHOTS_DIR;
const IDLE_BOT_NAME = "Release helper";

interface BotRowProbe {
  readonly openedBotIds: () => ReadonlyArray<string>;
  readonly openedChatIds: () => ReadonlyArray<string>;
  readonly settingsOpenFor: () => string | null;
  readonly clickedControls: () => ReadonlyArray<string>;
  readonly reset: () => void;
  readonly setTheme: (mode: "light" | "dark") => void;
  readonly retitleSurfaceBot: (title: string) => void;
}

declare global {
  interface Window {
    __botRowProbe?: BotRowProbe;
  }
}

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: fixture("task-panel-bot-row"),
  ready: "window.__botRowProbe?.ready === true",
  errorsGlobal: null,
});

test.beforeEach(async () => {
  const page = getPage();
  await page.evaluate(() => window.__botRowProbe?.reset());
  await expect(rowOf(page, IDLE_BOT_ID)).toBeVisible();
  await nextFrames(page, 2);
});

function rowOf(page: Page, chatId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${chatId}"]`,
  );
}

function openedBotIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__botRowProbe?.openedBotIds() ?? []);
}

function settingsOpenFor(page: Page): Promise<string | null> {
  return page.evaluate(() => window.__botRowProbe?.settingsOpenFor() ?? null);
}

function clickedControls(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__botRowProbe?.clickedControls() ?? []);
}

/** A real press at the centre of `target`, after the pointer rests on `row`. */
async function clickWhileHovering(
  page: Page,
  row: Locator,
  target: Locator,
): Promise<void> {
  const rowCentre = await centreOf(row);
  await page.mouse.move(rowCentre.x, rowCentre.y);
  const point = await centreOf(target);
  await page.mouse.click(point.x, point.y);
}

test("a click at the idle bot's mascot opens the bot", async () => {
  const page = getPage();
  const point = await centreOf(page.getByTestId(`bot-mascot-${IDLE_BOT_ID}`));
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => openedBotIds(page)).toEqual([IDLE_BOT_ID]);
});

test("a click at the idle bot's state line opens the bot", async () => {
  const page = getPage();
  const point = await centreOf(
    rowOf(page, IDLE_BOT_ID).getByTestId("bot-activity-word"),
  );
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => openedBotIds(page)).toEqual([IDLE_BOT_ID]);
});

test("a click on the idle row's empty space opens the bot", async () => {
  const page = getPage();
  const row = rowOf(page, IDLE_BOT_ID);
  const rowBox = await row.boundingBox();
  const nameBox = await row
    .getByRole("button", { name: IDLE_BOT_NAME, exact: true })
    .boundingBox();
  const moreBox = await row
    .getByTestId(`epic-sidebar-more-${IDLE_BOT_ID}`)
    .boundingBox();
  if (rowBox === null || nameBox === null || moreBox === null) {
    throw new Error('the idle row, its name or its "…" has no layout box');
  }
  const x = Math.round((nameBox.x + nameBox.width + moreBox.x) / 2);
  const y = Math.round(rowBox.y + rowBox.height / 2);
  expect(x, 'a gap between the name and the "…"').toBeGreaterThan(
    nameBox.x + nameBox.width + 8,
  );
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  await expect.poll(() => openedBotIds(page)).toEqual([IDLE_BOT_ID]);
});

test("a click at the idle bot's name opens the bot", async () => {
  const page = getPage();
  const point = await centreOf(
    rowOf(page, IDLE_BOT_ID).getByRole("button", {
      name: IDLE_BOT_NAME,
      exact: true,
    }),
  );
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => openedBotIds(page)).toEqual([IDLE_BOT_ID]);
});

test('a click at the "…" opens the actions menu, and Edit bot opens settings without opening the bot', async () => {
  const page = getPage();
  const row = rowOf(page, IDLE_BOT_ID);
  await clickWhileHovering(
    page,
    row,
    row.getByRole("button", {
      name: `Bot actions for ${IDLE_BOT_NAME}`,
      exact: true,
    }),
  );
  await page.getByTestId(`task-panel-bot-edit-${IDLE_BOT_ID}`).click();
  await expect.poll(() => settingsOpenFor(page)).toBe(IDLE_BOT_ID);
  await nextFrames(page, 2);
  expect(await openedBotIds(page)).toEqual([]);
});

test("the bot actions menu opens beyond the panel row in light and dark", async () => {
  const testInfo = test.info();
  const page = getPage();
  const row = rowOf(page, IDLE_BOT_ID);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((mode) => {
      window.__botRowProbe?.setTheme(mode);
    }, theme);
    const nameBox = await row
      .getByRole("button", { name: IDLE_BOT_NAME, exact: true })
      .boundingBox();
    await clickWhileHovering(
      page,
      row,
      row.getByTestId(`epic-sidebar-more-${IDLE_BOT_ID}`),
    );
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("data-side", "right");
    const menuBox = await menu.boundingBox();
    if (nameBox === null || menuBox === null)
      throw new Error("Menu or name is missing");
    expect(menuBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
    await page.screenshot({
      path: testInfo.outputPath(`bot-menu-${theme}.png`),
      animations: "disabled",
      timeout: 10_000,
    });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
  await page.evaluate(() => window.__botRowProbe?.setTheme("light"));
});

test('choosing New thread from the "…" menu does not open the bot', async () => {
  const page = getPage();
  const row = rowOf(page, IDLE_BOT_ID);
  await clickWhileHovering(
    page,
    row,
    row.getByRole("button", {
      name: `Bot actions for ${IDLE_BOT_NAME}`,
      exact: true,
    }),
  );
  await page.getByTestId(`task-panel-bot-new-thread-${IDLE_BOT_ID}`).click();
  await expect
    .poll(async () => (await clickedControls(page)).at(-1))
    .toBe("New thread");
  await nextFrames(page, 2);
  expect(await openedBotIds(page)).toEqual([]);
});

test("a working bot's state line is plain text with no count, and a click on it opens the bot", async () => {
  const page = getPage();
  const row = rowOf(page, WORKING_BOT_ID);
  const word = row.getByTestId("bot-activity-word");
  await expect(word).toHaveText("Working");
  await expect(row).not.toContainText(/workers?/i);
  await expect(
    row.getByRole("button", { name: /workers|open bot/i }),
  ).toHaveCount(0);
  await expect(
    row.getByTestId("bot-state-marks").locator("button"),
  ).toHaveCount(0);

  const point = await centreOf(word);
  await page.mouse.click(point.x, point.y);

  await expect.poll(() => openedBotIds(page)).toEqual([WORKING_BOT_ID]);
  expect(await clickedControls(page)).toEqual(["Build runner"]);
});

test('Tab reaches the idle bot\'s open control, then its "…"', async () => {
  const page = getPage();
  const row = rowOf(page, IDLE_BOT_ID);
  await page.getByRole("button", { name: "Add a bot", exact: true }).focus();

  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(IDLE_BOT_NAME);
  await expect(row.locator(":focus")).toHaveCount(1);
  const ring = await page.evaluate(() => {
    const focused = document.activeElement;
    const rowElement = focused?.closest('[data-testid="task-panel-bot-row"]');
    if (!(focused instanceof HTMLElement) || !(rowElement instanceof Element)) {
      return null;
    }
    const overlay = getComputedStyle(focused, "::before");
    return {
      shadow: overlay.boxShadow,
      width: Number.parseFloat(overlay.width),
      rowWidth: rowElement.getBoundingClientRect().width,
    };
  });
  expect(ring, "the focused control sits in the idle row").not.toBeNull();
  expect(ring?.shadow, "the focus ring is drawn").not.toBe("none");
  expect(ring?.width, "the ring spans the whole row").toBeCloseTo(
    ring?.rowWidth ?? 0,
    0,
  );

  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(
    `Bot actions for ${IDLE_BOT_NAME}`,
  );
});

test("a failed bot's row carries the Failed chip beside its resting words, with no time of its own, and opens the bot", async () => {
  const page = getPage();
  const testInfo = test.info();
  const row = rowOf(page, FAILED_BOT_ID);
  // The marks lay out hidden copies of themselves to measure; only the drawn one counts.
  const chip = row.locator('[data-testid="side-tab-failed-chip"]:visible');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText("Failed");
  await expect(row.getByTestId("bot-activity-word")).toHaveText("Idle");
  await expect(row.getByTestId("bot-activity-time")).toHaveText(/^\u00b7 \S/);
  await expect(row).not.toContainText("Stopped");
  await expect(row).not.toContainText("Failed \u00b7");
  const look = await chip.evaluate((node) => {
    const probe = document.createElement("span");
    probe.className = "text-destructive";
    document.body.append(probe);
    const destructive = getComputedStyle(probe).color;
    probe.remove();
    return { text: getComputedStyle(node).color, destructive };
  });
  expect(look.text, "the chip is in the failure colour").toBe(look.destructive);

  await pictureOf(row, testInfo, "task-panel-bot-row-failed");

  const point = await centreOf(chip);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => openedBotIds(page)).toEqual([FAILED_BOT_ID]);
});

test("a working bot that could not be checked says so behind a lock in its state line, and still opens", async () => {
  const page = getPage();
  const row = rowOf(page, UNCHECKED_BOT_ID);
  const line = row.getByText("Couldn't be checked", { exact: true });
  await expect(line).toBeVisible();
  await expect(row.locator("svg.lucide-lock")).toHaveCount(1);
  await expect(
    row.getByRole("button", { name: /workers|open bot/i }),
  ).toHaveCount(0);
  await pictureOf(row, test.info(), "task-panel-bot-row-unchecked");

  const point = await centreOf(line);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => openedBotIds(page)).toEqual([UNCHECKED_BOT_ID]);
});

test("a set-aside bot's row opens nothing wherever it is pressed, and offers Report alone", async () => {
  const page = getPage();
  const row = rowOf(page, SET_ASIDE_BOT_ID);
  await expect(
    row.getByText("Couldn't be updated", { exact: true }),
  ).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(row.getByRole("button")).toHaveAccessibleName("Report issue");
  await pictureOf(row, test.info(), "task-panel-bot-row-set-aside");

  for (const target of [
    row.getByTestId(`bot-mascot-${SET_ASIDE_BOT_ID}`),
    row.getByText("Old helper", { exact: true }),
    row.getByText("Couldn't be updated", { exact: true }),
  ]) {
    const point = await centreOf(target);
    await page.mouse.click(point.x, point.y);
  }
  await nextFrames(page, 2);

  expect(await openedBotIds(page)).toEqual([]);
  expect(await settingsOpenFor(page)).toBeNull();
});

test("Tab passes the bot that could not be checked, whose menu omits New thread, and reaches a set-aside bot's Report", async () => {
  const page = getPage();
  await rowOf(page, FAILED_BOT_ID)
    .getByTestId(`epic-sidebar-more-${FAILED_BOT_ID}`)
    .focus();

  await page.keyboard.press("Tab");

  const unchecked = rowOf(page, UNCHECKED_BOT_ID);
  await expect(unchecked.locator(":focus")).toHaveCount(1);
  const setAside = rowOf(page, SET_ASIDE_BOT_ID);
  for (let presses = 0; presses < 6; presses += 1) {
    if ((await setAside.locator(":focus").count()) === 1) break;
    await page.keyboard.press("Tab");
  }
  await expect(page.locator(":focus")).toHaveAccessibleName("Report issue");
  await expect(setAside.locator(":focus")).toHaveCount(1);

  // The unchecked bot's message box is closed, so its menu omits New thread.
  await clickWhileHovering(
    page,
    unchecked,
    unchecked.getByTestId(`epic-sidebar-more-${UNCHECKED_BOT_ID}`),
  );
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(
    page.getByTestId(`task-panel-bot-new-thread-${UNCHECKED_BOT_ID}`),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
});

test("a thread under a bot that could not be checked stays open, with no reason on its row", async () => {
  const page = getPage();
  // The thread states which bot it is of, so it states its role and is open
  // whatever the task's result says of the bot: only the bot's row is locked.
  await expect(
    rowOf(page, UNCHECKED_BOT_ID).getByText("Couldn't be checked", {
      exact: true,
    }),
  ).toBeVisible();
  const row = threadRowOf(page, "full");
  await expect(row).toHaveAccessibleName("Old question");
  await expect(row.locator("svg.lucide-lock")).toHaveCount(0);
  await expect(row.getByText("Couldn't be checked")).toHaveCount(0);

  const point = await centreOf(row);
  await page.mouse.click(point.x, point.y);

  await expect
    .poll(() => page.evaluate(() => window.__botRowProbe?.openedChatIds()))
    .toEqual([UNCHECKED_THREAD_ID]);
});

test("a set-aside thread opens nothing when pressed, and offers Report alone", async () => {
  const page = getPage();
  const row = threadRowOf(page, "set-aside");
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(row.getByRole("button")).toHaveAccessibleName("Report issue");

  const point = await centreOf(
    row.getByText("Older question", { exact: true }),
  );
  await page.mouse.click(point.x, point.y);
  await nextFrames(page, 2);

  expect(
    await page.evaluate(() => window.__botRowProbe?.openedChatIds()),
  ).not.toContain(SET_ASIDE_THREAD_ID);
});

function threadRowOf(page: Page, powers: "full" | "set-aside"): Locator {
  return page.locator(
    `[data-testid="task-panel-thread-row"][data-chat-powers="${powers}"]`,
  );
}

/** The row's picture, attached and, with a shots directory, written into it. */
async function pictureOf(
  row: Locator,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = await row.screenshot();
  await testInfo.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
}

test.describe("a bot's name whose title changes while the row is mounted", () => {
  test("drops its floor to the new text's own width and gives the marks the room", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?surface=card&theme=dark&drawer=1&col=320&activity=working`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const item = page.getByTestId("task-hover-card-bot");
    const name = item.getByTestId("bot-name-beside-marks");
    const marks = item.getByTestId("bot-state-marks");
    await expect(marks).toBeVisible();
    await nextFrames(page, 4);
    const floorOf = (): Promise<number> =>
      name.evaluate((element) => Number.parseFloat(element.style.minWidth));
    const textOf = (): Promise<number> =>
      name.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().width;
      });
    const marksWidth = async (): Promise<number> =>
      (await marks.boundingBox())?.width ?? 0;

    await expect.poll(floorOf).toBe(96);
    const longMarks = await marksWidth();

    await page.evaluate(() => window.__botRowProbe?.retitleSurfaceBot("A"));
    await expect(name).toHaveText("A");
    await expect.poll(async () => (await floorOf()) < 40).toBe(true);
    const shortText = await textOf();
    expect(await floorOf(), "its floor is the text's width").toBeCloseTo(
      shortText,
      0,
    );
    const nameBox = await name.boundingBox();
    expect(nameBox?.width ?? 0, "the name takes its own width").toBeLessThan(
      40,
    );
    expect(
      await marksWidth(),
      "the marks hold the freed room",
    ).toBeGreaterThanOrEqual(longMarks);
  });
});

test.describe('a bot row\'s "…" and right-click menus in dark', () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });

  test('lists the same entries from the "…" button and a right-click on the idle bot', async ({
    page,
  }, testInfo) => {
    const expectedEntries = ["New thread", "Edit bot", "Archive", "Delete"];
    const expectMenuEntries = async (menu: Locator): Promise<void> => {
      const items = menu.getByRole("menuitem");
      await expect(items).toHaveCount(expectedEntries.length);
      for (let i = 0; i < expectedEntries.length; i += 1) {
        await expect(items.nth(i)).toHaveAccessibleName(expectedEntries[i]);
      }
    };

    await page.goto(`${fixture("task-panel-bot-row")}?theme=dark`);
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const row = rowOf(page, IDLE_BOT_ID);
    await expect(row).toBeVisible();
    await nextFrames(page, 2);

    await clickWhileHovering(
      page,
      row,
      row.getByTestId(`epic-sidebar-more-${IDLE_BOT_ID}`),
    );
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expectMenuEntries(menu);
    await nextFrames(page, 2);
    await page.screenshot({ path: testInfo.outputPath("bot-menu-dots.png") });

    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    const rowCentre = await centreOf(row);
    await page.mouse.click(rowCentre.x, rowCentre.y, { button: "right" });
    await expect(menu).toBeVisible();
    await expectMenuEntries(menu);
    await nextFrames(page, 2);
    await page.screenshot({
      path: testInfo.outputPath("bot-menu-right-click.png"),
    });
  });
});
