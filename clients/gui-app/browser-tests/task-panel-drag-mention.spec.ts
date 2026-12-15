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

// A bot or thread row of the task panel, dragged with the mouse onto a
// message box in the panel's own view tab, becomes one @mention of that chat
// there. Dropped anywhere else - the canvas header, another row, another
// tab's message box - it does nothing, and it never opens, nests or moves
// anything. The row takes only the pointer: the keyboard reaches the row's
// own controls as before and never starts a drag.
//
// The fixture is the real `TaskPanelBotsTab`, two real message boxes and the
// real `RootDndProvider` with its drag overlay, over a task session seeded
// with the same chats. Every press and move is real input by coordinates.
//
// Pictures: the drops attach the page they ended on.
// TASK_PANEL_DRAG_SHOTS_DIR=<dir> also writes them into <dir>.

const BOT_ID = "panel-drag-bot";
const WORKING_BOT_ID = "panel-drag-working";
const THREAD_ID = "panel-drag-thread";
const BOT_NAME = "Release helper";
const THREAD_NAME = "Fix the login page";
const SHOTS_DIR = process.env.TASK_PANEL_DRAG_SHOTS_DIR;

type MessageBoxId = "here" | "other-tab";

interface PanelDragProbe {
  readonly mentions: (box: MessageBoxId) => ReadonlyArray<string>;
  readonly dragging: () => boolean;
  readonly openedChatIds: () => ReadonlyArray<string>;
  readonly settingsOpenFor: () => string | null;
  readonly clickedControls: () => ReadonlyArray<string>;
  readonly archiveThread: () => void;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __panelDragProbe?: PanelDragProbe;
  }
}

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: fixture("task-panel-drag-mention"),
  ready: "window.__panelDragProbe?.ready === true",
  errorsGlobal: null,
});

test.beforeEach(async () => {
  const page = getPage();
  await page.mouse.up();
  await page.evaluate(() => window.__panelDragProbe?.reset());
  await expect(botRow(page)).toBeVisible();
  await expect(threadRow(page)).toBeVisible();
  await nextFrames(page, 2);
});

function botRow(page: Page): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`,
  );
}

function threadRow(page: Page): Locator {
  return page.getByTestId("task-panel-thread-row");
}

function messageBox(page: Page, box: MessageBoxId): Locator {
  return page.getByTestId(`message-box-${box}-field`);
}

function overlay(page: Page): Locator {
  return page.getByTestId("task-panel-chat-drag-overlay");
}

function mentions(
  page: Page,
  box: MessageBoxId,
): Promise<ReadonlyArray<string>> {
  return page.evaluate(
    (id) => window.__panelDragProbe?.mentions(id) ?? [],
    box,
  );
}

function dragging(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__panelDragProbe?.dragging() ?? false);
}

function openedChatIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__panelDragProbe?.openedChatIds() ?? []);
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = await page.screenshot();
  await testInfo.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

/**
 * Presses `from`, moves past the activation distance, checks the overlay
 * names the row, runs `during`, then moves onto `to` and releases.
 */
async function drag(
  page: Page,
  input: {
    readonly from: Locator;
    readonly label: string;
    readonly to: Locator;
    readonly during: (() => Promise<void>) | null;
  },
): Promise<void> {
  const start = await centreOf(input.from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  await expect(overlay(page)).toBeVisible();
  await expect(overlay(page)).toContainText(input.label);
  expect(await dragging(page)).toBe(true);
  if (input.during !== null) await input.during();
  const end = await centreOf(input.to);
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await nextFrames(page, 2);
  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
  await expect(overlay(page)).toHaveCount(0);
}

test("a bot row dropped on this tab's message box mentions the bot once", async () => {
  const testInfo = test.info();
  const page = getPage();
  await drag(page, {
    from: botRow(page),
    label: BOT_NAME,
    to: messageBox(page, "here"),
    during: null,
  });
  await expect.poll(() => mentions(page, "here")).toEqual([BOT_ID]);
  expect(await mentions(page, "other-tab")).toEqual([]);
  expect(await openedChatIds(page)).toEqual([]);
  await expect(page.getByTestId("message-box-here")).toContainText(BOT_NAME);
  await picture(page, testInfo, "drag-mention-bot");
});

test("a thread row dropped on this tab's message box mentions the thread once", async () => {
  const testInfo = test.info();
  const page = getPage();
  await drag(page, {
    from: threadRow(page),
    label: THREAD_NAME,
    to: messageBox(page, "here"),
    during: null,
  });
  await expect.poll(() => mentions(page, "here")).toEqual([THREAD_ID]);
  expect(await mentions(page, "other-tab")).toEqual([]);
  expect(await openedChatIds(page)).toEqual([]);
  await expect(page.getByTestId("message-box-here")).toContainText(THREAD_NAME);
  await picture(page, testInfo, "drag-mention-thread");
});

test("a drop on the canvas header, on another row or on another tab's message box does nothing", async () => {
  const testInfo = test.info();
  const page = getPage();
  await drag(page, {
    from: botRow(page),
    label: BOT_NAME,
    to: page.getByTestId("canvas-header"),
    during: null,
  });
  await drag(page, {
    from: botRow(page),
    label: BOT_NAME,
    to: threadRow(page),
    during: null,
  });
  await drag(page, {
    from: threadRow(page),
    label: THREAD_NAME,
    to: messageBox(page, "other-tab"),
    during: null,
  });
  await nextFrames(page, 2);
  expect(await mentions(page, "here")).toEqual([]);
  expect(await mentions(page, "other-tab")).toEqual([]);
  expect(await openedChatIds(page)).toEqual([]);
  // Nothing nested or moved: both rows are where they were.
  await expect(botRow(page)).toBeVisible();
  await expect(threadRow(page)).toBeVisible();
  await picture(page, testInfo, "drag-mention-nowhere");
});

test("a thread row archived during its drag still mentions the thread", async () => {
  const testInfo = test.info();
  const page = getPage();
  await drag(page, {
    from: threadRow(page),
    label: THREAD_NAME,
    to: messageBox(page, "here"),
    during: async () => {
      await page.evaluate(() => window.__panelDragProbe?.archiveThread());
      await expect(threadRow(page)).toHaveCount(0);
    },
  });
  await expect.poll(() => mentions(page, "here")).toEqual([THREAD_ID]);
  await picture(page, testInfo, "drag-mention-archived-thread");
});

/** Presses `key` on the focused control and checks no drag started. */
async function pressWithoutDrag(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await nextFrames(page, 2);
  expect(await dragging(page)).toBe(false);
  await expect(overlay(page)).toHaveCount(0);
}

test('Tab, Enter and Space reach the bot row\'s name and "…", and never drag', async () => {
  const page = getPage();
  const reset = (): Promise<void> =>
    page.evaluate(() => window.__panelDragProbe?.reset());
  const focusName = async (): Promise<void> => {
    await page.getByRole("button", { name: "Add a bot", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(page.locator(":focus")).toHaveAccessibleName(BOT_NAME);
  };

  await focusName();
  await pressWithoutDrag(page, "Enter");
  await expect.poll(() => openedChatIds(page)).toEqual([BOT_ID]);

  await reset();
  await focusName();
  await pressWithoutDrag(page, "Space");
  await expect.poll(() => openedChatIds(page)).toEqual([BOT_ID]);

  await reset();
  await focusName();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(
    `Bot actions for ${BOT_NAME}`,
  );
  await pressWithoutDrag(page, "Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  await expect
    .poll(() => page.evaluate(() => window.__panelDragProbe?.settingsOpenFor()))
    .toBe(BOT_ID);

  await reset();
  await focusName();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(
    `Bot actions for ${BOT_NAME}`,
  );
  await pressWithoutDrag(page, "Space");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByTestId(`task-panel-bot-new-thread-${BOT_ID}`).click();
  await expect
    .poll(async () =>
      (
        await page.evaluate(
          () => window.__panelDragProbe?.clickedControls() ?? [],
        )
      ).at(-1),
    )
    .toBe("New thread");
  expect(await openedChatIds(page)).not.toContain(BOT_ID);
});

test('a working bot\'s row has no state button: Tab goes from its name to its "…"', async () => {
  const page = getPage();
  const row = page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${WORKING_BOT_ID}"]`,
  );
  await expect(row.getByTestId("bot-activity-word")).toHaveText("Working");
  await expect(
    row.getByRole("button", { name: /workers|open bot/i }),
  ).toHaveCount(0);

  await row.getByRole("button", { name: "Build runner", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(
    "Bot actions for Build runner",
  );
});
