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

const BOT_ID = "task-drag-bot";
const RUNNER_ID = "task-drag-other-bot";
const RELEASE_NAME = "Release helper";
const RUNNER_NAME = "Build runner";
const SHOTS_DIR = process.env.TASK_DRAG_SHOTS_DIR;

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: fixture("task-drag-mention"),
  ready: "window.__taskDragProbe?.ready === true",
  errorsGlobal: null,
});

function botRow(page: Page, chatId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${chatId}"]`,
  );
}

function composerField(page: Page): Locator {
  return page.getByRole("textbox", { name: /^Ask anything/ });
}

function overlay(page: Page, paneIndex: number): Locator {
  return page
    .getByTestId("pane-drop-zone")
    .nth(paneIndex)
    .getByTestId("tile-drop-overlay");
}

function panes(page: Page): Promise<ReadonlyArray<ReadonlyArray<string>>> {
  return page.evaluate(() => window.__taskDragProbe?.panes() ?? []);
}

function mentions(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__taskDragProbe?.mentions() ?? []);
}

function dragging(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__taskDragProbe?.dragging() ?? false);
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

async function beginDrag(page: Page, from: Locator): Promise<void> {
  const start = await centreOf(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  expect(await dragging(page)).toBe(true);
}

async function panePoint(
  page: Page,
  paneIndex: number,
  position: "center" | "right",
) {
  const pane = await page
    .getByTestId("canvas-pane")
    .nth(paneIndex)
    .boundingBox();
  if (pane === null) throw new Error("the canvas pane has no layout");
  return {
    x:
      position === "right" ? pane.x + pane.width - 48 : pane.x + pane.width / 2,
    y: pane.y + pane.height / 2,
  };
}

test.beforeEach(async () => {
  const page = getPage();
  await page.mouse.up();
  await page.evaluate(() => window.__taskDragProbe?.reset());
  if (!(await botRow(page, RUNNER_ID).isVisible())) {
    await page.getByTestId("epic-rail-bots").click();
  }
  await expect(botRow(page, RUNNER_ID)).toBeVisible();
  await expect(botRow(page, BOT_ID)).toBeVisible();
  await expect(composerField(page)).toBeVisible();
  await expect(
    page.getByTestId("tab-item-task-drag-tile-runner"),
  ).toBeVisible();
  await nextFrames(page, 2);
});

test("a Build runner row splits right, moves its open tab once, and still mentions in the message box", async () => {
  const page = getPage();
  const testInfo = test.info();
  await beginDrag(page, botRow(page, RUNNER_ID));
  const right = await panePoint(page, 0, "right");
  await page.mouse.move(right.x, right.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(overlay(page, 0)).toHaveAttribute("data-position", "right");
  await picture(page, testInfo, "bot-over-right-half");
  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
  await expect.poll(() => panes(page)).toEqual([[RELEASE_NAME], [RUNNER_NAME]]);
  expect(
    (await panes(page)).flat().filter((name) => name === RUNNER_NAME),
  ).toHaveLength(1);
  await picture(page, testInfo, "bot-dropped-right");

  await page.evaluate(() => window.__taskDragProbe?.reset());
  await nextFrames(page, 2);
  await beginDrag(page, botRow(page, RUNNER_ID));
  const box = await centreOf(composerField(page));
  await page.mouse.move(box.x, box.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(page.getByText("Drop to attach")).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
  await expect.poll(() => mentions(page)).toEqual([RUNNER_ID]);
});

test("a bot row dropped at a pane centre opens as that pane's tab", async () => {
  const page = getPage();
  await beginDrag(page, botRow(page, BOT_ID));
  const right = await panePoint(page, 0, "right");
  await page.mouse.move(right.x, right.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(overlay(page, 0)).toHaveAttribute("data-position", "right");
  await page.mouse.up();
  await expect.poll(() => panes(page)).toEqual([[RUNNER_NAME], [RELEASE_NAME]]);

  await beginDrag(page, botRow(page, RUNNER_ID));
  const center = await panePoint(page, 1, "center");
  await page.mouse.move(center.x, center.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(overlay(page, 1)).toHaveAttribute("data-position", "center");
  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
  await expect.poll(() => panes(page)).toEqual([[RELEASE_NAME, RUNNER_NAME]]);
});
