import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import {
  centreOf,
  fixture,
  nextFrames,
  type Point,
} from "./support/fixtures.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";
import type { ChipSummary } from "./support/task-drag-probe.ts";

//
// Pictures: attached to the test; TASK_DRAG_SHOTS_DIR=<dir> also writes them
// into <dir>.

const BOT_ID = "task-drag-bot";
const OTHER_BOT_ID = "task-drag-other-bot";
const OTHER_BOT_NAME = "Build runner";
const RELEASE_TILE_ID = "task-drag-tile-release";
const RUNNER_TILE_ID = "task-drag-tile-runner";
const SHOTS_DIR = process.env.TASK_DRAG_SHOTS_DIR;

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: fixture("task-drag-mention-restored"),
  ready: "window.__taskDragProbe?.ready === true",
  errorsGlobal: null,
});

function record(page: Page, tileId: string): Locator {
  return page.getByTestId(`stable-tile-surface-record-${tileId}`);
}

/** The message box of Release helper, the live chat in front. */
function releaseBox(page: Page): Locator {
  return record(page, RELEASE_TILE_ID).getByRole("textbox");
}

function botRow(page: Page, chatId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${chatId}"]`,
  );
}

function tab(page: Page, which: "release" | "runner"): Locator {
  return page.getByTestId(`tab-item-task-drag-tile-${which}`);
}

function dragging(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__taskDragProbe?.dragging() ?? false);
}

function draftOf(
  page: Page,
  chatId: string,
): Promise<ReadonlyArray<ChipSummary>> {
  return page.evaluate(
    (id) => window.__taskDragProbe?.chipsOf(id) ?? [],
    chatId,
  );
}

function editorText(page: Page, tileId: string): Promise<string> {
  return page.evaluate(
    (id) => window.__taskDragProbe?.editorText(id) ?? "",
    tileId,
  );
}

async function select(page: Page, chatId: string): Promise<void> {
  await page.evaluate((id) => window.__taskDragProbe?.select(id), chatId);
  await nextFrames(page, 3);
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

test.beforeEach(async () => {
  const page = getPage();
  await page.mouse.up();
  await page.evaluate(() => window.__taskDragProbe?.reset());
  // Pressing the rail icon of the panel that is open collapses it, so press it
  // only when another panel was left open by the test before.
  if (!(await botRow(page, OTHER_BOT_ID).isVisible())) {
    await page.getByTestId("epic-rail-bots").click();
  }
  await expect(botRow(page, OTHER_BOT_ID)).toBeVisible();
  // Build runner, restored, is in front with its own editor.
  await expect(record(page, RUNNER_TILE_ID).getByRole("textbox")).toBeVisible();
  // The person switches to Release helper: Build runner's restored editor
  // stays mounted behind it, still pending.
  await select(page, BOT_ID);
  await expect(releaseBox(page)).toBeVisible();
  await expect(record(page, RUNNER_TILE_ID)).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  // Each hosted chat has exactly one message box, as the app draws it.
  for (const tileId of [RELEASE_TILE_ID, RUNNER_TILE_ID]) {
    await expect(record(page, tileId).locator('[role="textbox"]')).toHaveCount(
      1,
    );
  }
  await nextFrames(page, 2);
});

/**
 * A point inside the visible box and as near as it gets to the corner of the
 * hidden chat's box under it, where the two overlap: the drop collision would
 * give the hidden box if it took drops. The reviewer's repro dropped on the
 * left of the visible box for the same reason.
 */
async function pointNearHiddenBox(page: Page): Promise<Point> {
  const visible = await releaseBox(page).boundingBox();
  const hidden = await record(page, RUNNER_TILE_ID)
    .locator('[role="textbox"]')
    .first()
    .boundingBox();
  if (visible === null || hidden === null) throw new Error("no box layout");
  const left = Math.max(visible.x, hidden.x);
  const top = Math.max(visible.y, hidden.y);
  const right = Math.min(visible.x + visible.width, hidden.x + hidden.width);
  const bottom = Math.min(visible.y + visible.height, hidden.y + hidden.height);
  if (right <= left || bottom <= top) {
    throw new Error(
      `the hidden box does not overlap the visible one: ${JSON.stringify({ visible, hidden })}`,
    );
  }
  return { x: left + 6, y: top + 6 };
}

async function dragTo(
  page: Page,
  input: {
    readonly from: Locator;
    readonly over: (() => Promise<void>) | null;
  },
): Promise<void> {
  const start = await centreOf(input.from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  expect(await dragging(page)).toBe(true);
  const end = await pointNearHiddenBox(page);
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await nextFrames(page, 2);
  if (input.over !== null) await input.over();
  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
}

/** Nothing landed anywhere, in either editor or either saved draft. */
async function expectNothingAnywhere(page: Page): Promise<void> {
  await nextFrames(page, 2);
  expect(await editorText(page, RELEASE_TILE_ID)).toBe("");
  expect(await editorText(page, RUNNER_TILE_ID)).toBe("");
  expect(await draftOf(page, BOT_ID)).toEqual([]);
  expect(await draftOf(page, OTHER_BOT_ID)).toEqual([]);
}

/** Build runner comes back to the front: its restored editor is as it was. */
async function expectRunnerEditorUntouched(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await select(page, OTHER_BOT_ID);
  await expect(record(page, RUNNER_TILE_ID).getByRole("textbox")).toBeVisible();
  expect(await editorText(page, RUNNER_TILE_ID)).toBe("");
  expect(await draftOf(page, OTHER_BOT_ID)).toEqual([]);
  await picture(page, testInfo, name);
}

test("Build runner's tab onto the visible box lands in Release helper's editor only", async () => {
  const testInfo = test.info();
  const page = getPage();
  await dragTo(page, {
    from: tab(page, "runner"),
    over: async () => {
      await expect(page.getByText("Drop to attach")).toBeVisible();
      await picture(page, testInfo, "restored-tab-over-box");
    },
  });
  await nextFrames(page, 4);
  await expect
    .poll(() => editorText(page, RELEASE_TILE_ID))
    .toBe(OTHER_BOT_NAME);
  await expect
    .poll(() => draftOf(page, BOT_ID))
    .toMatchObject([{ contextType: "chat", key: OTHER_BOT_ID }]);
  expect(await editorText(page, RUNNER_TILE_ID)).toBe("");
  expect(await draftOf(page, OTHER_BOT_ID)).toEqual([]);
  await expectRunnerEditorUntouched(page, testInfo, "restored-tab-dropped");
});

test("Release helper's own tab on its box lands nowhere, not in the hidden editor", async () => {
  const testInfo = test.info();
  const page = getPage();
  await dragTo(page, {
    from: tab(page, "release"),
    over: async () => {
      await expect(page.getByText("Drop to attach")).toHaveCount(0);
      await picture(page, testInfo, "restored-own-tab-over-box");
    },
  });
  await expectNothingAnywhere(page);
  await expectRunnerEditorUntouched(page, testInfo, "restored-own-tab-dropped");
});

test("Release helper's own Bots row on its box lands nowhere, not in the hidden editor", async () => {
  const testInfo = test.info();
  const page = getPage();
  await dragTo(page, {
    from: botRow(page, BOT_ID),
    over: async () => {
      await expect(page.getByText("Drop to attach")).toHaveCount(0);
    },
  });
  await expectNothingAnywhere(page);
  await expectRunnerEditorUntouched(page, testInfo, "restored-own-row-dropped");
});
