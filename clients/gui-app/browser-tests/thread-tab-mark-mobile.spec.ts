import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// On a phone, a thread's tab wears the thread mark, never its bot's mascot:
// in the open-tabs menu, whether the tab is listed with the task's own or
// beside them, and in the header's front-tab name. It holds for a live
// thread, an archived one, an orphan one, a legacy chat that states no kind
// but names the bot it is a thread of, and the viewer's own thread open as
// its published copy. The bot's own tab keeps its mascot.
//
// The fixture is the real front-tab header and open-tabs menu over a task
// whose canvas holds one tile of each.
//
// Pictures: the menu and each front tab are attached.
// THREAD_TAB_MARK_SHOTS_DIR=<dir> also writes them into <dir>.

const PHONE = { width: 390, height: 844 };
const SHOTS_DIR = process.env.THREAD_TAB_MARK_SHOTS_DIR;

const TASK_ROW_THREADS = [
  ["thread-live", "Live thread"],
  ["thread-legacy", "Legacy thread"],
  // The published copy's tile, which carries the thread's chat id.
  ["thread-published-copy", "Published thread"],
] as const;

const BESIDE_THREADS = [
  ["thread-archived", "Archived thread"],
  ["thread-orphan", "Orphan thread"],
] as const;

declare global {
  interface Window {
    __threadMarkProbe?: {
      readonly ready: true;
      readonly openTileIds: () => ReadonlyArray<string>;
      readonly createChatCount: () => number;
      readonly draftTabNames: () => ReadonlyArray<string>;
      readonly frontTileId: () => string | null;
      readonly editFrontDraft: (text: string) => Promise<void>;
      readonly showFront: (tileId: string) => void;
    };
  }
}

test.use({ viewport: PHONE, deviceScaleFactor: 1 });

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("thread-tab-mark-mobile")}${query}`);
  await page.waitForFunction(() => window.__threadMarkProbe?.ready === true);
  await expect(page.getByTestId("mobile-front-tab")).toBeVisible();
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

function menuRow(menu: Locator, title: string): Locator {
  return menu.locator('[role="menuitemradio"]', { hasText: title });
}

async function topOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no layout box");
  return box.y;
}

test("the open-tabs menu marks every thread tab, with the task's tabs and beside them", async ({
  page,
}, testInfo) => {
  await open(page, "");
  await page.getByTestId("mobile-front-tab").click();
  const menu = page.getByTestId("mobile-open-tabs");
  await expect(menu).toBeVisible();
  const besideTop = await topOf(menu.getByText("Open beside", { exact: true }));

  for (const [, title] of TASK_ROW_THREADS) {
    const row = menuRow(menu, title);
    await expect(row, title).toHaveCount(1);
    await expect(row.getByTestId("thread-mark"), title).toHaveCount(1);
    expect(await topOf(row), `${title} is with the task's tabs`).toBeLessThan(
      besideTop,
    );
  }
  for (const [, title] of BESIDE_THREADS) {
    const row = menuRow(menu, title);
    await expect(row, title).toHaveCount(1);
    await expect(row.getByTestId("thread-mark"), title).toHaveCount(1);
    expect(await topOf(row), `${title} is beside`).toBeGreaterThan(besideTop);
  }
  const bot = menuRow(menu, "Builder");
  await expect(bot.getByTestId("bot-mascot-bot")).toHaveCount(1);
  await expect(bot.getByTestId("thread-mark")).toHaveCount(0);
  // A bot that states no kind, listed beside the task's tabs, wears its mascot
  // there as it does in the header; no thread row draws one.
  const legacyBot = menuRow(menu, "Legacy bot");
  await expect(legacyBot.getByTestId("bot-mascot-bot-legacy")).toHaveCount(1);
  expect(await topOf(legacyBot), "Legacy bot is beside").toBeGreaterThan(
    besideTop,
  );
  await expect(menu.locator('[data-testid^="bot-mascot-"]')).toHaveCount(2);
  await nextFrames(page, 2);
  await picture(page, testInfo, "thread-mark-open-tabs-menu");
});

for (const [tileId, title] of [...TASK_ROW_THREADS, ...BESIDE_THREADS]) {
  test(`the front tab's name wears the thread mark for ${title}`, async ({
    page,
  }, testInfo) => {
    await open(page, "");
    await page.evaluate(
      (id) => window.__threadMarkProbe?.showFront(id),
      tileId,
    );
    const front = page.getByTestId("mobile-front-tab");
    await expect(front).toContainText(title);
    await expect(front.getByTestId("thread-mark")).toHaveCount(1);
    await expect(front.locator('[data-testid^="bot-mascot-"]')).toHaveCount(0);
    await nextFrames(page, 2);
    await picture(page, testInfo, `thread-mark-front-${tileId}`);
  });
}

test("the bot's own front tab keeps its mascot", async ({ page }, testInfo) => {
  await open(page, "");
  await page.evaluate(() => window.__threadMarkProbe?.showFront("bot"));
  const front = page.getByTestId("mobile-front-tab");
  await expect(front).toContainText("Builder");
  await expect(front.getByTestId("bot-mascot-bot")).toHaveCount(1);
  await expect(front.getByTestId("thread-mark")).toHaveCount(0);
  await picture(page, testInfo, "thread-mark-front-bot");
});

test("the phone header draws only the task panel button, no ⋯ menu", async ({
  page,
}) => {
  await open(page, "");
  await expect(page.getByRole("button", { name: "More" })).toHaveCount(0);
  const actions = page.getByTestId("phone-header-actions");
  await expect(actions.getByRole("button")).toHaveCount(1);
  await expect(
    actions.getByRole("button", { name: "Show what is in this task" }),
  ).toBeVisible();
});

async function openDrawerAndAddBot(page: Page): Promise<Locator> {
  await page.getByTestId("mobile-task-panel-button").click();
  const drawer = page.getByTestId("mobile-task-panel-drawer");
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Add a bot" }).click();
  return drawer;
}

function openTileIds(page: Page): Promise<ReadonlyArray<string> | undefined> {
  return page.evaluate(() => window.__threadMarkProbe?.openTileIds());
}

test("Add a bot in the drawer closes it and opens a New bot draft tab, creating nothing on the host", async ({
  page,
}) => {
  await open(page, "");
  const front = page.getByTestId("mobile-front-tab");
  await expect(front).toContainText("Live thread");
  const tilesBefore = await openTileIds(page);

  const drawer = await openDrawerAndAddBot(page);

  await expect(drawer).toBeHidden();
  await expect(front).toContainText("New bot");
  expect(
    await page.evaluate(() => window.__threadMarkProbe?.draftTabNames()),
  ).toEqual(["New bot"]);
  expect(
    await page.evaluate(() => window.__threadMarkProbe?.createChatCount()),
  ).toBe(0);
  expect((await openTileIds(page))?.length).toBe(
    (tilesBefore?.length ?? 0) + 1,
  );
});

test("Add a bot refocuses the empty draft and opens another after it has text", async ({
  page,
}) => {
  await open(page, "");
  const front = page.getByTestId("mobile-front-tab");
  const firstDrawer = await openDrawerAndAddBot(page);
  await expect(firstDrawer).toBeHidden();
  await expect(front).toContainText("New bot");
  const firstDraft = await page.evaluate(() =>
    window.__threadMarkProbe?.frontTileId(),
  );
  expect(firstDraft).toEqual(expect.any(String));
  const tilesWithFirstDraft = await openTileIds(page);

  await front.click();
  await menuRow(page.getByTestId("mobile-open-tabs"), "Live thread").click();
  await expect(front).toContainText("Live thread");

  const secondDrawer = await openDrawerAndAddBot(page);
  await expect(secondDrawer).toBeHidden();
  await expect(front).toContainText("New bot");
  expect(
    await page.evaluate(() => window.__threadMarkProbe?.frontTileId()),
  ).toBe(firstDraft);
  expect(await openTileIds(page)).toEqual(tilesWithFirstDraft);

  // This header fixture has no editor. Save the text through the draft tile's
  // persistence entry point before pressing the same drawer action again.
  await page.evaluate(() =>
    window.__threadMarkProbe?.editFrontDraft("Keep this bot's prompt."),
  );
  const thirdDrawer = await openDrawerAndAddBot(page);
  await expect(thirdDrawer).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => window.__threadMarkProbe?.draftTabNames().length),
    )
    .toBe(2);
  const secondDraft = await page.evaluate(() =>
    window.__threadMarkProbe?.frontTileId(),
  );
  expect(secondDraft).not.toBe(firstDraft);
  await expect(front).toContainText("New bot");
  expect(await openTileIds(page)).toEqual(
    expect.arrayContaining([firstDraft, secondDraft]),
  );
  expect(
    await page.evaluate(() => window.__threadMarkProbe?.createChatCount()),
  ).toBe(0);
});

test("the drawer's Detailed view switch acts on the thread in front, closes the drawer and hands focus back", async ({
  page,
}) => {
  await open(page, "");
  await page.evaluate(() => window.__threadMarkProbe?.showFront("thread-live"));
  const panelButton = page.getByRole("button", {
    name: "Show what is in this task",
  });
  const drawer = page.getByTestId("mobile-task-panel-drawer");
  const switchItem = page.getByRole("menuitem", { name: /detailed view/i });

  await panelButton.click();
  await drawer.getByTestId("task-panel-more").click();
  const readout = page.getByTestId("detailed-view-readout");
  const before = (await switchItem.textContent())?.trim();
  expect(["Detailed view", "Leave detailed view"]).toContain(before);
  const threadBefore = await readout.getAttribute("data-thread");
  const botBefore = await readout.getAttribute("data-bot");
  await switchItem.click();

  await expect(drawer).toBeHidden();
  await expect(panelButton).toBeFocused();
  // The switch is the thread's own: its bot's view is where it was.
  await expect(readout).toHaveAttribute(
    "data-thread",
    threadBefore === "true" ? "false" : "true",
  );
  await expect(readout).toHaveAttribute("data-bot", botBefore ?? "");

  await panelButton.click();
  await drawer.getByTestId("task-panel-more").click();
  await expect(switchItem).toHaveText(
    before === "Detailed view" ? "Leave detailed view" : "Detailed view",
  );
});
