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

const EPIC_ID = "bot-reorder-task";
const BOT_A = "bot-reorder-a";
const BOT_B = "bot-reorder-b";
const BOT_C = "bot-reorder-c";
const TEAM_BOT = "bot-reorder-team";
const BOT_B_NAME = "Bravo builder";
const BOT_C_NAME = "Charlie builder";
const TEAM_NAME = "Teammate builder";
const SHOTS_DIR = process.env.TASK_PANEL_BOT_REORDER_SHOTS_DIR;

interface SaveRecord {
  readonly taskId: string;
  readonly version: string;
  readonly entries: ReadonlyArray<string>;
}

interface PanelProbe {
  readonly ready: true;
  readonly saves: () => ReadonlyArray<SaveRecord>;
  readonly pushServedOrder: (
    entries: ReadonlyArray<string>,
    version: string,
  ) => void;
  readonly setPending: (
    status:
      | "queued"
      | "delivering"
      | "retrying"
      | "authentication-required"
      | null,
  ) => void;
  readonly setOutcome: (outcome: "saved" | "hold") => void;
  readonly finish: () => void;
  readonly mentions: () => ReadonlyArray<string>;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __taskPanelBotReorderProbe?: PanelProbe;
  }
}

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: `${fixture("task-panel-bot-reorder")}?served=0`,
  ready: "window.__taskPanelBotReorderProbe?.ready === true",
  errorsGlobal: null,
});

test.beforeEach(async () => {
  const page = getPage();
  await page.mouse.up();
  await page.evaluate(() => window.__taskPanelBotReorderProbe?.reset());
  await expect(botRow(page, BOT_A)).toBeVisible();
  await expect(botRow(page, BOT_B)).toBeVisible();
  await expect(botRow(page, BOT_C)).toBeVisible();
  await expect(threadRow(page)).toBeVisible();
  await expect(teammateRow(page)).toBeVisible();
  await nextFrames(page, 2);
});

function botRow(page: Page, id: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${id}"]`,
  );
}

function threadRow(page: Page): Locator {
  return page
    .getByTestId("task-panel-thread-row")
    .filter({ hasText: "Alpha thread" });
}

function teammateRow(page: Page): Locator {
  return page.getByTestId("task-panel-teammate-bot-row");
}

function list(page: Page): Locator {
  return page.getByTestId("task-panel-bots");
}

function line(page: Page, id: string): Locator {
  return page.locator(
    `[data-row-key="bot:${id}"] [data-testid="task-panel-bot-order-drop-line"]`,
  );
}

async function expectLineEdge(
  page: Page,
  id: string,
  edge: "top" | "bottom",
): Promise<void> {
  await expect(line(page, id).locator("..")).toHaveAttribute(
    "data-bot-order-drop-edge",
    edge,
  );
}

function overlay(page: Page): Locator {
  return page.getByTestId("drag-overlay-marker");
}

function saves(page: Page): Promise<ReadonlyArray<SaveRecord>> {
  return page.evaluate(() => window.__taskPanelBotReorderProbe?.saves() ?? []);
}

async function picture(
  page: Page,
  info: TestInfo,
  name: string,
): Promise<void> {
  const area = await page
    .getByRole("region", { name: "Bots area" })
    .boundingBox();
  if (area === null) throw new Error("Bots area has no layout box");
  const shot = await page.screenshot({ clip: area });
  await info.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

async function serveDefaultOrder(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.pushServedOrder([], "1"),
  );
  await nextFrames(page, 2);
}

async function startDrag(
  page: Page,
  source: Locator,
  title: string,
): Promise<{ readonly x: number; readonly y: number }> {
  const start = await centreOf(source);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  await expect(overlay(page)).toBeVisible();
  await expect(overlay(page)).toContainText(title);
  return start;
}

async function pointAtTop(
  row: Locator,
): Promise<{ readonly x: number; readonly y: number }> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("target bot row has no layout box");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + 2) };
}

async function orderRowIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => {
    const rows = document.querySelectorAll<HTMLElement>(
      '[data-testid="task-panel-bot-row"], [data-testid="task-panel-teammate-bot-row"]',
    );
    return [...rows].map(
      (row) =>
        row.getAttribute("data-chat-id") ??
        row
          .querySelector<HTMLElement>('[data-testid^="bot-mascot-"]')
          ?.dataset.testid?.replace("bot-mascot-", "") ??
        "",
    );
  });
}

test("reorders an own bot through the gap and announces its place", async () => {
  const page = getPage();
  const info = test.info();
  await picture(page, info, "before");
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("hold"),
  );
  const beforeIds = await orderRowIds(page);
  expect(beforeIds).toEqual([BOT_A, BOT_B, BOT_C, TEAM_BOT]);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  await picture(page, info, "drag-1-start");
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(line(page, BOT_A)).toBeVisible();
  await expectLineEdge(page, BOT_A, "top");
  await picture(page, info, "drag-2-line");
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  const held = (await saves(page))[0];
  expect(held).toEqual({
    taskId: EPIC_ID,
    version: "1",
    entries: expect.any(Array),
  });
  expect(held.entries.indexOf(`me:${BOT_B}`)).toBeLessThan(
    held.entries.indexOf(`me:${BOT_A}`),
  );
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
  await picture(page, info, "drag-3-dropped");
  await page.evaluate(() => window.__taskPanelBotReorderProbe?.finish());
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
  await expect(list(page).locator("..").getByRole("status")).toContainText(
    `Moved ${BOT_B_NAME} to 1 of 4`,
  );
  await picture(page, info, "drag-4-saved");
});

test("moves a teammate bot to the top using its t key", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("saved"),
  );
  await startDrag(page, teammateRow(page), TEAM_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(line(page, BOT_A)).toBeVisible();
  await expectLineEdge(page, BOT_A, "top");
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);
  expect((await saves(page))[0].entries[0]).toBe(`t:${TEAM_BOT}`);
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([TEAM_BOT, BOT_A, BOT_B, BOT_C]);
  await picture(page, test.info(), "after");
});

test("cancels a visible reorder line on Escape without saving", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const before = await orderRowIds(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(line(page, BOT_A)).toBeVisible();
  await expectLineEdge(page, BOT_A, "top");
  await page.keyboard.press("Escape");
  await expect(line(page, BOT_A)).toHaveCount(0);
  expect(await saves(page)).toEqual([]);
  expect(await orderRowIds(page)).toEqual(before);
  await expect(list(page).locator("..").getByRole("status")).toContainText(
    "Reorder cancelled",
  );
});

test("does not show a reorder line for a thread row", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, threadRow(page), "Alpha thread");
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await nextFrames(page, 2);
  await expect(
    list(page).getByTestId("task-panel-bot-order-drop-line"),
  ).toHaveCount(0);
  await page.mouse.up();
  expect(await saves(page)).toEqual([]);
});

test("an own bot dropped on the message box mentions it without saving", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await centreOf(page.getByTestId("message-box-here-field"));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => window.__taskPanelBotReorderProbe?.mentions() ?? []),
    )
    .toEqual([BOT_B]);
  expect(await saves(page)).toEqual([]);
});

test("holds the reorder lock until the save finishes", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setOutcome("hold"),
  );
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  const target = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await expect(line(page, BOT_A)).toBeVisible();
  await expectLineEdge(page, BOT_A, "top");
  await page.mouse.up();
  await expect.poll(() => saves(page)).toHaveLength(1);

  await startDrag(page, botRow(page, BOT_C), BOT_C_NAME);
  const noLineTarget = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(noLineTarget.x, noLineTarget.y, { steps: 10 });
  await nextFrames(page, 2);
  await expect(
    list(page).getByTestId("task-panel-bot-order-drop-line"),
  ).toHaveCount(0);
  await page.mouse.up();
  await expect(teammateRow(page)).not.toHaveClass(/cursor-grab/);

  await page.evaluate(() => window.__taskPanelBotReorderProbe?.finish());
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_B, BOT_A, BOT_C, TEAM_BOT]);
  await startDrag(page, botRow(page, BOT_C), BOT_C_NAME);
  const afterTarget = await pointAtTop(botRow(page, BOT_A));
  await page.mouse.move(afterTarget.x, afterTarget.y, { steps: 10 });
  await expect(line(page, BOT_A)).toBeVisible();
  await expectLineEdge(page, BOT_A, "top");
  await page.keyboard.press("Escape");
  await expect(line(page, BOT_A)).toHaveCount(0);
  expect(await saves(page)).toHaveLength(1);
});

test("holds a served order steady through a drag, then shows it after Escape", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  const before = await orderRowIds(page);
  await startDrag(page, botRow(page, BOT_B), BOT_B_NAME);
  await page.evaluate(
    (entries) =>
      window.__taskPanelBotReorderProbe?.pushServedOrder(entries, "2"),
    [`me:${BOT_C}`, `me:${BOT_A}`, `me:${BOT_B}`, `t:${TEAM_BOT}`],
  );
  await nextFrames(page, 2);
  expect(await orderRowIds(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => orderRowIds(page))
    .toEqual([BOT_C, BOT_A, BOT_B, TEAM_BOT]);
  expect(await saves(page)).toEqual([]);
});

test("shows the retry note below the Bots heading", async () => {
  const page = getPage();
  await serveDefaultOrder(page);
  await page.evaluate(() =>
    window.__taskPanelBotReorderProbe?.setPending("retrying"),
  );
  await expect(page.getByText("Waiting to sync")).toBeVisible();
});
