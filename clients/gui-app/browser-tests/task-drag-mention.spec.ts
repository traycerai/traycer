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
import type { ChipSummary, OtherBotPatch } from "./support/task-drag-probe.ts";

// What the task column and the canvas hand to a bot's message box. A bot's row
// in the Bots panel, a chat tab of the canvas, an artifact row: dragged with
// the mouse onto the message box of another bot's conversation, each lights the
// box with "Drop to attach" while over it and lands one @mention of what was
// dragged. The box's own bot, from its own row, is refused with no highlight
// and no chip. A tab released beside the box, on the pane, is the canvas's own
// drop as before: it splits, and no chip lands. The Bots panel draws no worker
// row, so a worker is mentioned by dragging its tab, as above.
//
// The fixture is the real `EpicSidebarColumn` over a task of two bots, a
// worker and artifacts, beside a pane of the real tab strip and pane drop zone
// over the real `ChatComposer` of the first bot drawn as a bot's chat, all
// under one `RootDndProvider`. Every press and move is real input by
// coordinates.
//
// Pictures: attached to the test; TASK_DRAG_SHOTS_DIR=<dir> also writes them
// into <dir>.

const OTHER_BOT_ID = "task-drag-other-bot";
const BOT_ID = "task-drag-bot";
const BOT_NAME = "Release helper";
const OTHER_BOT_NAME = "Build runner";
const TICKET_ID = "task-drag-ticket";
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

function overlay(page: Page): Locator {
  return page.getByTestId("drag-overlay-marker");
}

function dropRefusal(page: Page): Locator {
  return page.getByTestId("composer-drop-refusal");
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
  await expect(composerField(page)).toBeVisible();
  await expect(tab(page, "runner")).toBeVisible();
  expect(await page.evaluate(() => window.__taskDragProbe?.courierSkin())).toBe(
    true,
  );
  // Each chat's conversation has exactly one message box.
  for (const chatId of [BOT_ID, OTHER_BOT_ID]) {
    await expect(
      page.locator(
        `[data-testid="chat-layer"][data-chat-id="${chatId}"] [role="textbox"]`,
      ),
    ).toHaveCount(1);
  }
  await nextFrames(page, 2);
});

function tab(page: Page, which: "release" | "runner"): Locator {
  return page.getByTestId(`tab-item-task-drag-tile-${which}`);
}

function treeRow(page: Page, nodeId: string): Locator {
  return page.getByTestId(`epic-sidebar-item-${nodeId}`);
}

function chips(page: Page): Promise<ReadonlyArray<ChipSummary>> {
  return page.evaluate(() => window.__taskDragProbe?.chips() ?? []);
}

/** The chips in one chat's own draft, not pooled with the other chat's. */
function chipsOf(
  page: Page,
  chatId: string,
): Promise<ReadonlyArray<ChipSummary>> {
  return page.evaluate(
    (id) => window.__taskDragProbe?.chipsOf(id) ?? [],
    chatId,
  );
}

function panes(page: Page): Promise<ReadonlyArray<ReadonlyArray<string>>> {
  return page.evaluate(() => window.__taskDragProbe?.panes() ?? []);
}

/** The box's own rectangle, from its textbox's frame in the composer. */
async function boxTop(page: Page): Promise<number> {
  const box = await composerField(page).boundingBox();
  if (box === null) throw new Error("the message box has no layout");
  return box.y;
}

/**
 * Presses `from`, moves past the activation distance, runs `during`, then
 * moves to `to` in steps and runs `over` before releasing.
 */
async function dragTo(
  page: Page,
  input: {
    readonly from: Locator;
    readonly to: { readonly x: number; readonly y: number };
    readonly over: (() => Promise<void>) | null;
  },
): Promise<void> {
  const start = await centreOf(input.from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  expect(await dragging(page)).toBe(true);
  await page.mouse.move(input.to.x, input.to.y, { steps: 12 });
  await nextFrames(page, 2);
  if (input.over !== null) await input.over();
  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
}

test("a bot row dragged onto another bot's message box mentions it", async () => {
  const testInfo = test.info();
  const page = getPage();
  const start = await centreOf(botRow(page, OTHER_BOT_ID));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  await expect(overlay(page)).toBeVisible();
  await expect(overlay(page)).toContainText(OTHER_BOT_NAME);
  expect(await dragging(page)).toBe(true);

  const end = await centreOf(composerField(page));
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(page.getByText("Drop to attach")).toBeVisible();
  await picture(page, testInfo, "bot-row-over-box");

  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
  await expect.poll(() => mentions(page)).toEqual([OTHER_BOT_ID]);
  await expect(composerField(page)).toContainText(OTHER_BOT_NAME);
  await picture(page, testInfo, "bot-row-dropped");
});

test("the bot's own row dropped on its own message box shows a refusal line and mentions nothing", async () => {
  const testInfo = test.info();
  const page = getPage();
  const end = await centreOf(composerField(page));
  await dragTo(page, {
    from: botRow(page, BOT_ID),
    to: end,
    over: async () => {
      await expect(overlay(page)).toBeVisible();
      await expect(dropRefusal(page)).toBeVisible();
      await expect(dropRefusal(page)).toHaveText(
        `Can't mention ${BOT_NAME} in its own conversation`,
      );
      await expect(page.getByText("Drop to attach")).toHaveCount(0);
      await picture(page, testInfo, "own-bot-row-over-own-box");
    },
  });
  await nextFrames(page, 2);
  await expect(dropRefusal(page)).toHaveCount(0);
  expect(await mentions(page)).toEqual([]);
  await picture(page, testInfo, "own-bot-row-dropped");
});

test("the own-bot refusal line disappears when the pointer moves off the box before release", async () => {
  const page = getPage();
  const start = await centreOf(botRow(page, BOT_ID));
  const box = await composerField(page).boundingBox();
  if (box === null) throw new Error("the message box has no layout");
  const end = await centreOf(composerField(page));

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + 6, { steps: 4 });
  expect(await dragging(page)).toBe(true);

  await page.mouse.move(end.x, end.y, { steps: 12 });
  await nextFrames(page, 2);
  await expect(dropRefusal(page)).toBeVisible();
  await expect(dropRefusal(page)).toHaveText(
    `Can't mention ${BOT_NAME} in its own conversation`,
  );

  await page.mouse.move(box.x + box.width / 2, (await boxTop(page)) - 24, {
    steps: 8,
  });
  await nextFrames(page, 2);
  expect(await dragging(page)).toBe(true);
  await expect(dropRefusal(page)).toHaveCount(0);

  await page.mouse.up();
  await expect.poll(() => dragging(page)).toBe(false);
  expect(await mentions(page)).toEqual([]);
});

const FORMER_GATE_CASES: ReadonlyArray<{
  readonly label: string;
  readonly patch: OtherBotPatch;
}> = [
  { label: "not owned by viewer", patch: { ownedByViewer: false } },
  {
    label: "on another computer",
    patch: { hostId: "another-computer" },
  },
  { label: "with hostId: null", patch: { hostId: null } },
  { label: "with chatKind: null", patch: { chatKind: null } },
];

for (const gate of FORMER_GATE_CASES) {
  test(`a bot row ${gate.label} still mentions it when dragged onto another bot's box`, async () => {
    const page = getPage();
    await page.evaluate(
      (patch) => window.__taskDragProbe?.patchOtherBot(patch),
      gate.patch,
    );
    await nextFrames(page, 2);
    await expect(botRow(page, OTHER_BOT_ID)).toBeVisible();

    const end = await centreOf(composerField(page));
    await dragTo(page, {
      from: botRow(page, OTHER_BOT_ID),
      to: end,
      over: async () => {
        await expect(page.getByText("Drop to attach")).toBeVisible();
      },
    });
    await expect.poll(() => mentions(page)).toEqual([OTHER_BOT_ID]);
    await expect(composerField(page)).toContainText(OTHER_BOT_NAME);
  });
}

test("a chat tab dragged onto a message box mentions its chat and stays where it was", async () => {
  const testInfo = test.info();
  const page = getPage();
  const end = await centreOf(composerField(page));
  await dragTo(page, {
    from: tab(page, "runner"),
    to: end,
    over: async () => {
      await expect(page.getByText("Drop to attach")).toBeVisible();
      await picture(page, testInfo, "tab-over-box");
    },
  });
  await expect.poll(() => mentions(page)).toEqual([OTHER_BOT_ID]);
  await expect(composerField(page)).toContainText(OTHER_BOT_NAME);
  expect(await panes(page)).toEqual([[BOT_NAME, OTHER_BOT_NAME]]);
  await expect(tab(page, "runner")).toBeVisible();
  await picture(page, testInfo, "tab-dropped-on-box");
});

test("a bot's own tab dropped on its own message box is taken and ignored: no highlight, no mention, no move", async () => {
  const testInfo = test.info();
  const page = getPage();
  const end = await centreOf(composerField(page));
  await dragTo(page, {
    from: tab(page, "release"),
    to: end,
    over: async () => {
      await expect(page.getByText("Drop to attach")).toHaveCount(0);
      await picture(page, testInfo, "own-tab-over-own-box");
    },
  });
  await nextFrames(page, 2);
  expect(await chips(page)).toEqual([]);
  expect(await panes(page)).toEqual([[BOT_NAME, OTHER_BOT_NAME]]);
  await expect(tab(page, "release")).toBeVisible();
  await picture(page, testInfo, "own-tab-dropped");
});

test("a chat tab released a few pixels above the box, on the pane, is the canvas's own drop: it splits, with no highlight and no mention", async () => {
  const testInfo = test.info();
  const page = getPage();
  const box = await composerField(page).boundingBox();
  if (box === null) throw new Error("the message box has no layout");
  await dragTo(page, {
    from: tab(page, "runner"),
    to: { x: box.x + box.width / 2, y: (await boxTop(page)) - 24 },
    over: async () => {
      await expect(page.getByText("Drop to attach")).toHaveCount(0);
      await picture(page, testInfo, "tab-over-pane-beside-box");
    },
  });
  await nextFrames(page, 2);
  expect(await chips(page)).toEqual([]);
  expect(await panes(page)).toEqual([[BOT_NAME], [OTHER_BOT_NAME]]);
});

test("a chat tab released at the pane's edge splits the pane, as before, and mentions nothing", async () => {
  const testInfo = test.info();
  const page = getPage();
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error("no viewport");
  await dragTo(page, {
    from: tab(page, "runner"),
    to: { x: viewport.width - 12, y: viewport.height / 2 },
    over: async () => {
      await expect(page.getByText("Drop to attach")).toHaveCount(0);
    },
  });
  await expect.poll(() => panes(page)).toEqual([[BOT_NAME], [OTHER_BOT_NAME]]);
  expect(await chips(page)).toEqual([]);
  await picture(page, testInfo, "tab-split-at-edge");
});

test("an artifact row of the Artifacts tree dragged onto the box mentions the artifact", async () => {
  const testInfo = test.info();
  const page = getPage();
  await expect(treeRow(page, TICKET_ID)).toBeVisible();
  const end = await centreOf(composerField(page));
  await dragTo(page, {
    from: treeRow(page, TICKET_ID),
    to: end,
    over: async () => {
      await expect(page.getByText("Drop to attach")).toBeVisible();
      await picture(page, testInfo, "artifact-row-over-box");
    },
  });
  await expect
    .poll(() => chips(page))
    .toMatchObject([
      { contextType: "ticket", key: TICKET_ID, label: "Fix checkout" },
    ]);
  await expect(composerField(page)).toContainText("Fix checkout");
  await picture(page, testInfo, "artifact-row-dropped");
});

// Both bots' conversations sit in the one pane: "Release helper" is the front
// tab, "Build runner" stays mounted behind it at the same size (mounted first,
// so it would win a tie). Only the box on screen takes a drop, and each draft
// is read on its own.
test.describe("a chat kept open behind the front tab", () => {
  test("takes no drop: the Build runner tab lands in the visible box only", async () => {
    const testInfo = test.info();
    const page = getPage();
    const end = await centreOf(composerField(page));
    await dragTo(page, {
      from: tab(page, "runner"),
      to: end,
      over: async () => {
        await expect(page.getByText("Drop to attach")).toBeVisible();
        await picture(page, testInfo, "hidden-box-tab-over-visible-box");
      },
    });
    await expect
      .poll(() => chipsOf(page, BOT_ID))
      .toMatchObject([{ contextType: "chat", key: OTHER_BOT_ID }]);
    expect(await chipsOf(page, OTHER_BOT_ID)).toEqual([]);
    await picture(page, testInfo, "hidden-box-tab-dropped");
  });

  test("the front chat's own tab is taken and ignored: neither draft changes", async () => {
    const testInfo = test.info();
    const page = getPage();
    const end = await centreOf(composerField(page));
    await dragTo(page, {
      from: tab(page, "release"),
      to: end,
      over: async () => {
        await expect(page.getByText("Drop to attach")).toHaveCount(0);
        await picture(page, testInfo, "hidden-box-own-tab-over-box");
      },
    });
    await nextFrames(page, 2);
    expect(await chipsOf(page, BOT_ID)).toEqual([]);
    expect(await chipsOf(page, OTHER_BOT_ID)).toEqual([]);
    expect(await panes(page)).toEqual([[BOT_NAME, OTHER_BOT_NAME]]);
  });

  test("the front chat's own row in the Bots panel changes neither draft", async () => {
    const page = getPage();
    const end = await centreOf(composerField(page));
    await dragTo(page, {
      from: botRow(page, BOT_ID),
      to: end,
      over: async () => {
        await expect(page.getByText("Drop to attach")).toHaveCount(0);
      },
    });
    await nextFrames(page, 2);
    expect(await chipsOf(page, BOT_ID)).toEqual([]);
    expect(await chipsOf(page, OTHER_BOT_ID)).toEqual([]);
  });

  test("once it is the front tab, it takes the drop and the other chat's draft stays as it was", async () => {
    const testInfo = test.info();
    const page = getPage();
    await page.evaluate(
      (id) => window.__taskDragProbe?.select(id),
      OTHER_BOT_ID,
    );
    await expect(
      page.locator(
        `[data-testid="chat-layer"][data-chat-id="${OTHER_BOT_ID}"]`,
      ),
    ).toHaveAttribute("data-selected", "true");
    await expect(composerField(page)).toBeVisible();
    const end = await centreOf(composerField(page));
    await dragTo(page, {
      from: botRow(page, BOT_ID),
      to: end,
      over: async () => {
        await expect(page.getByText("Drop to attach")).toBeVisible();
        await picture(page, testInfo, "hidden-box-row-over-second-front-box");
      },
    });
    await expect
      .poll(() => chipsOf(page, OTHER_BOT_ID))
      .toMatchObject([{ contextType: "chat", key: BOT_ID }]);
    expect(await chipsOf(page, BOT_ID)).toEqual([]);
    await picture(page, testInfo, "hidden-box-row-dropped-second-front-box");
  });
});
