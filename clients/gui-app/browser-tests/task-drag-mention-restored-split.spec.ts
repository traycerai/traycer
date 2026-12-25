import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  expect,
  test,
  type CDPSession,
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
import {
  LAYOUT_EDITOR_VIEWPORT,
  layoutEditorUse,
} from "./support/layout-editor/pages.ts";
import "./support/task-drag-probe.ts";

// The first thing put into a restored chat's message box, by a drop, is kept.
// Build runner is restored and its restore is still pending; it sits visible on
// the left, and Release helper, on the right, has the focus. A drop on Build
// runner's box lands while the focus is still in Release helper's: the box
// must take the focus before the edit, or the pending draft refuses the edit
// and the chip is gone once the restore settles. So: drop, let the restore
// settle as writable without typing, and the chip is in the live editor and in
// the saved draft exactly once, and still there when the page loads again.
//
// The fixture is the real `StableTileSurfaceHost`, `TileSurfaceSlot` and
// `RestoredChatComposerOwner` with the real `ChatComposer` in the dock, a
// restore the page settles on request, and the real tab strip and
// `RootDndProvider`. The tab drag is real mouse input; the file drag is a
// trusted drag event sent through the DevTools protocol.

const BOT_ID = "task-drag-bot";
const OTHER_BOT_ID = "task-drag-other-bot";
const BOT_NAME = "Release helper";
const RELEASE_TILE_ID = "task-drag-tile-release";
const RUNNER_TILE_ID = "task-drag-tile-runner";

test.use({ ...layoutEditorUse(), viewport: LAYOUT_EDITOR_VIEWPORT });

function record(page: Page, tileId: string): Locator {
  return page.getByTestId(`stable-tile-surface-record-${tileId}`);
}

function box(page: Page, tileId: string): Locator {
  return record(page, tileId).getByRole("textbox");
}

function tab(page: Page, which: "release" | "runner"): Locator {
  return page.getByTestId(`tab-item-task-drag-tile-${which}`);
}

async function open(page: Page): Promise<void> {
  await page.goto(fixture("task-drag-mention-restored-split"));
  await page.waitForFunction(() => window.__taskDragProbe?.ready === true);
  await expect(box(page, RUNNER_TILE_ID)).toBeVisible();
  await expect(box(page, RELEASE_TILE_ID)).toBeVisible();
  // Each hosted chat has exactly one message box, as the app draws it.
  await expectOneMessageBoxEach(page);
  await nextFrames(page, 2);
}

async function expectOneMessageBoxEach(page: Page): Promise<void> {
  for (const tileId of [RELEASE_TILE_ID, RUNNER_TILE_ID]) {
    await expect(record(page, tileId).locator('[role="textbox"]')).toHaveCount(
      1,
    );
  }
}

/** Puts the focus in Release helper's editor, as the person working there has. */
async function focusReleaseHelper(page: Page): Promise<void> {
  await box(page, RELEASE_TILE_ID).click();
  await expect
    .poll(() => page.evaluate(() => window.__taskDragProbe?.focusedTile()))
    .toBe(RELEASE_TILE_ID);
}

function editorText(page: Page, tileId: string): Promise<string> {
  return page.evaluate(
    (id) => window.__taskDragProbe?.editorText(id) ?? "",
    tileId,
  );
}

function draftOf(page: Page, chatId: string) {
  return page.evaluate(
    (id) => window.__taskDragProbe?.chipsOf(id) ?? [],
    chatId,
  );
}

async function screenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await testInfo.attach(name, {
    body: await page.screenshot(),
    contentType: "image/png",
  });
}

/** The restore settles as writable, with no typing in the box. */
async function confirmRestore(page: Page): Promise<void> {
  await page.evaluate(() => window.__taskDragProbe?.confirmRestore());
  await nextFrames(page, 3);
}

test("Release helper's tab dropped on the unfocused, pending Build runner box is kept once the restore settles", async ({
  page,
}, testInfo) => {
  await open(page);
  await focusReleaseHelper(page);

  const start = await centreOf(tab(page, "release"));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  const end = await centreOf(box(page, RUNNER_TILE_ID));
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(page.getByText("Drop to attach")).toBeVisible();
  await screenshot(page, testInfo, "restored-split-tab-over-box");
  await page.mouse.up();

  await expect.poll(() => editorText(page, RUNNER_TILE_ID)).toBe(BOT_NAME);
  // The box took the focus with the edit: it was not left to a later frame.
  expect(await page.evaluate(() => window.__taskDragProbe?.focusedTile())).toBe(
    RUNNER_TILE_ID,
  );

  await confirmRestore(page);

  await expect
    .poll(() => draftOf(page, OTHER_BOT_ID))
    .toMatchObject([{ contextType: "chat", key: BOT_ID }]);
  expect(await draftOf(page, OTHER_BOT_ID)).toHaveLength(1);
  expect(await editorText(page, RUNNER_TILE_ID)).toBe(BOT_NAME);
  expect(await draftOf(page, BOT_ID)).toEqual([]);
  expect(await editorText(page, RELEASE_TILE_ID)).toBe("");
  await screenshot(page, testInfo, "restored-split-tab-dropped-confirmed");

  // Build runner's editor mounts afresh: the saved draft brings the one chip back.
  await page.evaluate(() => window.__taskDragProbe?.remountRunner());
  await expect(box(page, RUNNER_TILE_ID)).toBeVisible();
  await expect.poll(() => editorText(page, RUNNER_TILE_ID)).toBe(BOT_NAME);
  expect(await draftOf(page, OTHER_BOT_ID)).toHaveLength(1);
  expect(await draftOf(page, BOT_ID)).toEqual([]);
  await screenshot(page, testInfo, "restored-split-tab-after-remount");

  // The whole page loads again, Build runner restored and pending as before:
  // its saved draft shows the one chip, in the one message box.
  const saved = await page.evaluate(
    (id) => window.__taskDragProbe?.storedDraft(id),
    OTHER_BOT_ID,
  );
  expect(saved).toContain(BOT_ID);
  await page.reload();
  await page.waitForFunction(() => window.__taskDragProbe?.ready === true);
  await expect(box(page, RUNNER_TILE_ID)).toBeVisible();
  await expectOneMessageBoxEach(page);
  await expect.poll(() => editorText(page, RUNNER_TILE_ID)).toBe(BOT_NAME);
  expect(await draftOf(page, OTHER_BOT_ID)).toHaveLength(1);
  expect(await draftOf(page, BOT_ID)).toEqual([]);
  await screenshot(page, testInfo, "restored-split-tab-after-reload");
});

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function sendFileDrag(
  session: CDPSession,
  type: "dragEnter" | "dragOver" | "drop",
  point: Point,
  path: string,
): Promise<void> {
  await session.send("Input.dispatchDragEvent", {
    type,
    x: point.x,
    y: point.y,
    data: { items: [], files: [path], dragOperationsMask: 1 },
  });
}

test("an image file dropped on the unfocused, pending Build runner box is kept once the restore settles", async ({
  page,
}, testInfo) => {
  await open(page);
  await focusReleaseHelper(page);

  const path = testInfo.outputPath("dropped.png");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG_1X1);
  const session = await page.context().newCDPSession(page);
  const point = await centreOf(box(page, RUNNER_TILE_ID));
  await sendFileDrag(session, "dragEnter", point, path);
  await sendFileDrag(session, "dragOver", point, path);
  await sendFileDrag(session, "drop", point, path);

  const images = record(page, RUNNER_TILE_ID).locator(
    '[data-composer-chip="image-attachment"]',
  );
  await expect(images).toHaveCount(1);
  expect(await page.evaluate(() => window.__taskDragProbe?.focusedTile())).toBe(
    RUNNER_TILE_ID,
  );
  await screenshot(page, testInfo, "restored-split-file-dropped");

  await confirmRestore(page);

  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__taskDragProbe?.attachmentsOf(id),
        OTHER_BOT_ID,
      ),
    )
    .toBe(1);
  await expect(images).toHaveCount(1);
  expect(
    await page.evaluate(
      (id) => window.__taskDragProbe?.attachmentsOf(id),
      BOT_ID,
    ),
  ).toBe(0);
  await screenshot(page, testInfo, "restored-split-file-confirmed");
});
