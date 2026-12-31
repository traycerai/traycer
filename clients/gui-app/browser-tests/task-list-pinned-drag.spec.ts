import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  type Point,
} from "./support/fixtures.ts";
import { readNameToneColor } from "./support/read-name-tone.ts";

// Real pointer drags in Chrome for the task list's Pinned block and the
// factory-ordering lane below it.

test.use({ viewport: { width: 1100, height: 900 } });

const PAGE_URL = fixture("task-list-pinned-drag");

const reorderRequestSchema = z.object({
  taskIds: z.array(z.string()),
  expectedVersion: z.string(),
});

const probeStateSchema = z.object({
  pinnedOrder: z.array(z.string()),
  serverPinnedIds: z.array(z.string()),
  belowOrder: z.array(z.string()),
  sectionOrder: z.array(z.string()),
  stripItems: z.array(z.array(z.string())),
  reorderRequests: z.array(reorderRequestSchema),
  setPinnedCount: z.number(),
  detachRequests: z.array(z.string()),
  tearOffPreview: z.boolean(),
});

type ProbeState = z.infer<typeof probeStateSchema>;

async function readProbe(page: Page): Promise<ProbeState> {
  return probeStateSchema.parse(
    await page.evaluate(`(() => {
      const p = window.__pinnedDragProbe;
      return {
        pinnedOrder: p.pinnedOrder(),
        serverPinnedIds: p.serverPinnedIds(),
        belowOrder: p.belowOrder(),
        sectionOrder: p.sectionOrder(),
        stripItems: p.stripItems(),
        reorderRequests: p.reorderRequests(),
        setPinnedCount: p.setPinnedRequests().length,
        detachRequests: p.detachRequests(),
        tearOffPreview: p.tearOffPreview(),
      };
    })()`),
  );
}

async function openFixture(page: Page): Promise<void> {
  await page.goto(PAGE_URL);
  await page.waitForFunction("window.__pinnedDragProbe?.ready === true");
  await page.locator('[data-task-list-section="tasks"]').waitFor();
  await expect
    .poll(async () => (await readProbe(page)).pinnedOrder)
    .toEqual(["pin-open-a", "pin-open-b", "pin-open-c", "pin-local-d"]);
  await nextFrames(page, 4);
}

async function colorToken(
  page: Page,
  token: "foreground" | "muted-foreground",
): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.className = `text-${name}`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

function rowLocator(page: Page, id: string): Locator {
  return page.locator(`[data-task-list-row="${id}"]`);
}

async function dragByPointer(
  page: Page,
  from: Point,
  to: Point,
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await nextFrames(page, 2);
  await page.mouse.up();
  await nextFrames(page, 4);
}

test("dragging open cloud pinned rows reorders them while preserving closed History pins in their global slots", async ({
  page,
}) => {
  await openFixture(page);
  // Closed History pin is never drawn in the sidebar.
  await expect(rowLocator(page, "pin-closed-history")).toHaveCount(0);

  // 1. Drag open cloud pin B above open cloud pin A.
  const openB = await centreOf(rowLocator(page, "pin-open-b"));
  const openA = await centreOf(rowLocator(page, "pin-open-a"));
  await dragByPointer(page, openB, { x: openA.x, y: openA.y - 4 });

  await expect
    .poll(async () => (await readProbe(page)).reorderRequests)
    .toEqual([
      {
        taskIds: [
          "pin-open-b",
          "pin-open-a",
          "pin-closed-history",
          "pin-open-c",
        ],
        expectedVersion: "7",
      },
    ]);
  expect((await readProbe(page)).pinnedOrder).toEqual([
    "pin-open-b",
    "pin-open-a",
    "pin-open-c",
    "pin-local-d",
  ]);

  // 2. Drag open cloud pin C above open cloud pin B; sends the adopted version "8".
  const openC = await centreOf(rowLocator(page, "pin-open-c"));
  const topRow = await centreOf(rowLocator(page, "pin-open-b"));
  await dragByPointer(page, openC, { x: topRow.x, y: topRow.y - 4 });

  await expect
    .poll(async () => (await readProbe(page)).reorderRequests)
    .toEqual([
      {
        taskIds: [
          "pin-open-b",
          "pin-open-a",
          "pin-closed-history",
          "pin-open-c",
        ],
        expectedVersion: "7",
      },
      {
        taskIds: [
          "pin-open-c",
          "pin-open-b",
          "pin-closed-history",
          "pin-open-a",
        ],
        expectedVersion: "8",
      },
    ]);
  expect((await readProbe(page)).pinnedOrder).toEqual([
    "pin-open-c",
    "pin-open-b",
    "pin-open-a",
    "pin-local-d",
  ]);
});

test("pin icon sits on the right without shifting on hover, clicking it unpins, and closing a pinned tab keeps it pinned in History", async ({
  page,
}) => {
  await openFixture(page);

  const rowA = rowLocator(page, "pin-open-a");
  const titleBox = await boxOf(rowA.locator("[data-task-row-name-text]"));
  const pinButton = rowA.getByTestId("task-list-row-pin");
  const pinBoxAtRest = await boxOf(pinButton);
  // 1. Pin button sits on the right side of the row, never the left.
  expect(pinBoxAtRest.x).toBeGreaterThan(titleBox.x + titleBox.width);

  // Hovering reveals the close button beside the pin without shifting the pin button.
  await rowA.hover();
  await nextFrames(page, 3);
  const closeButton = rowA.getByTestId("tab-close-epic-pin-open-a");
  const closeBox = await boxOf(closeButton);
  const pinBoxOnHover = await boxOf(pinButton);
  expect(Math.abs(pinBoxOnHover.x - pinBoxAtRest.x)).toBeLessThanOrEqual(1);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(pinBoxOnHover.x + 1);

  // 2. Clicking close removes pin-open-a from the sidebar while leaving it pinned in History.
  await closeButton.click();
  await expect(rowLocator(page, "pin-open-a")).toHaveCount(0);
  const afterClose = await readProbe(page);
  expect(afterClose.setPinnedCount).toBe(0);
  expect(afterClose.serverPinnedIds).toContain("pin-open-a");
  expect(afterClose.pinnedOrder).toEqual([
    "pin-open-b",
    "pin-open-c",
    "pin-local-d",
  ]);

  // 3. Clicking the right-side pin icon on pin-open-b unpins it and moves it below the divider.
  const rowB = rowLocator(page, "pin-open-b");
  await rowB.getByTestId("task-list-row-pin").click();
  await expect
    .poll(async () => (await readProbe(page)).pinnedOrder)
    .toEqual(["pin-open-c", "pin-local-d"]);
  const afterUnpin = await readProbe(page);
  expect(afterUnpin.setPinnedCount).toBe(1);
  expect(afterUnpin.serverPinnedIds).not.toContain("pin-open-b");
  expect(afterUnpin.belowOrder).toContain("pin-open-b");
});

test("a Pinned drag never splits, tears off, or leaves Pinned", async ({
  page,
}) => {
  await openFixture(page);
  const initialStrip = (await readProbe(page)).stripItems;

  // 1. Pull an open pinned row sideways into the content pane: no tear-off preview or detach.
  const openA = await centreOf(rowLocator(page, "pin-open-a"));
  const content = await centreOf(page.locator("[data-fixture-content]"));
  await page.mouse.move(openA.x, openA.y);
  await page.mouse.down();
  await page.mouse.move(content.x, content.y, { steps: 14 });
  await nextFrames(page, 3);
  expect((await readProbe(page)).tearOffPreview).toBe(false);
  await page.mouse.up();
  await nextFrames(page, 4);

  let state = await readProbe(page);
  expect(state.detachRequests).toEqual([]);
  expect(state.stripItems).toEqual(initialStrip);
  expect(state.pinnedOrder).toContain("pin-open-a");

  // 2. Drop an open pinned row onto the middle of an unpinned task below: never splits or reorders.
  const openAAgain = await centreOf(rowLocator(page, "pin-open-a"));
  const task1 = await centreOf(rowLocator(page, "task-1"));
  await dragByPointer(page, openAAgain, task1);

  state = await readProbe(page);
  expect(state.stripItems).toEqual(initialStrip);
  expect(state.stripItems.every((item) => item.length === 1)).toBe(true);
  expect(state.detachRequests).toEqual([]);
  expect(state.reorderRequests).toEqual([]);
  expect(state.pinnedOrder).toEqual([
    "pin-open-a",
    "pin-open-b",
    "pin-open-c",
    "pin-local-d",
  ]);
});

test("tabs below cannot be dropped into Pinned", async ({ page }) => {
  await openFixture(page);

  const task1 = await centreOf(rowLocator(page, "task-1"));
  const openA = await centreOf(rowLocator(page, "pin-open-a"));
  await dragByPointer(page, task1, openA);

  const state = await readProbe(page);
  expect(state.pinnedOrder).toEqual([
    "pin-open-a",
    "pin-open-b",
    "pin-open-c",
    "pin-local-d",
  ]);
  expect(state.belowOrder).toContain("task-1");
  expect(state.reorderRequests).toEqual([]);
  expect(state.setPinnedCount).toBe(0);
});

test("local pinned rows sit at the bottom of Pinned, cannot be dragged, and nothing drops below them", async ({
  page,
}) => {
  await openFixture(page);

  const cloudCBox = await boxOf(rowLocator(page, "pin-open-c"));
  const localDBox = await boxOf(rowLocator(page, "pin-local-d"));
  expect(localDBox.y).toBeGreaterThan(cloudCBox.y);

  // 1. Attempt to drag the local pin upward above pin-open-a: ignored.
  const localCentre = await centreOf(rowLocator(page, "pin-local-d"));
  const openACentre = await centreOf(rowLocator(page, "pin-open-a"));
  await dragByPointer(page, localCentre, {
    x: openACentre.x,
    y: openACentre.y - 4,
  });

  let state = await readProbe(page);
  expect(state.pinnedOrder).toEqual([
    "pin-open-a",
    "pin-open-b",
    "pin-open-c",
    "pin-local-d",
  ]);
  expect(state.reorderRequests).toEqual([]);

  // 2. Drag cloud pin A below the local pin: local pin remains at the bottom.
  const openABefore = await centreOf(rowLocator(page, "pin-open-a"));
  const localBox = await boxOf(rowLocator(page, "pin-local-d"));
  await dragByPointer(page, openABefore, {
    x: openABefore.x,
    y: Math.round(localBox.y + localBox.height + 8),
  });

  state = await readProbe(page);
  expect(state.pinnedOrder.length).toBeGreaterThanOrEqual(2);
  expect(state.pinnedOrder[state.pinnedOrder.length - 1]).toBe("pin-local-d");
  const lastCloudId = state.pinnedOrder[state.pinnedOrder.length - 2];
  const lastCloudBox = await boxOf(rowLocator(page, lastCloudId));
  const localAfterBox = await boxOf(rowLocator(page, "pin-local-d"));
  expect(localAfterBox.y).toBeGreaterThan(lastCloudBox.y);
});

test("a factory row can be dragged among regular tasks with no factories-first barrier", async ({
  page,
}) => {
  await page.goto(`${PAGE_URL}?groupBy=environment`);
  await page.waitForFunction("window.__pinnedDragProbe?.ready === true");
  await page.locator('[data-task-list-section="personal"]').waitFor();
  await expect
    .poll(async () => (await readProbe(page)).pinnedOrder)
    .toEqual(["pin-open-a", "pin-open-b", "pin-open-c", "pin-local-d"]);
  expect((await readProbe(page)).belowOrder).toEqual([
    "task-1",
    "factory-1",
    "factory-2",
    "task-2",
  ]);

  // Drag factory-1 into task-2's far (bottom) quarter so it moves after task-2.
  const factoryCentre = await centreOf(rowLocator(page, "factory-1"));
  const task2Box = await boxOf(rowLocator(page, "task-2"));
  await dragByPointer(page, factoryCentre, {
    x: factoryCentre.x,
    y: Math.round(task2Box.y + task2Box.height - 2),
  });

  await expect
    .poll(async () => (await readProbe(page)).belowOrder)
    .toEqual(["task-1", "factory-2", "task-2", "factory-1"]);
  const stripItems = (await readProbe(page)).stripItems;
  const flat = stripItems.flat();
  expect(flat.indexOf("epic:task-1")).toBeLessThan(flat.indexOf("epic:task-2"));
  expect(flat.indexOf("epic:task-2")).toBeLessThan(
    flat.indexOf("epic:factory-1"),
  );
});

test("a pinned read task stays full strength while reordered, then dims at rest", async ({
  page,
}) => {
  await openFixture(page);
  const row = rowLocator(page, "pin-open-b");
  const title = row.locator("[data-task-row-name-text]");
  const full = await colorToken(page, "foreground");
  const readTone = await readNameToneColor(page);
  await page.mouse.move(1, 1);
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).fontWeight))
    .toBe("400");
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).color))
    .toBe(readTone);
  expect(await title.evaluate((node) => getComputedStyle(node).color)).not.toBe(
    full,
  );

  const start = await centreOf(row);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, start.y + 6);
  await page.mouse.move(start.x, start.y + 15);
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).color))
    .toBe(full);
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).fontWeight))
    .toBe("400");

  await page.mouse.up();
  await page.mouse.move(1, 1);
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).color))
    .toBe(readTone);
});

test("a factory in Pinned keeps its own title tone", async ({ page }) => {
  await page.goto(`${PAGE_URL}?pinFactory=1`);
  await page.waitForFunction("window.__pinnedDragProbe?.ready === true");
  const row = rowLocator(page, "factory-1");
  const title = row.locator("[data-task-row-name-text]");
  const full = await colorToken(page, "foreground");
  await expect(row).toBeVisible();
  await page.mouse.move(1, 1);
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).fontWeight))
    .toBe("400");
  await expect
    .poll(() => title.evaluate((node) => getComputedStyle(node).color))
    .toBe(full);
  expect(await title.evaluate((node) => getComputedStyle(node).color)).not.toBe(
    await readNameToneColor(page),
  );
});

test("disables dragging in Pinned while a reorder is in flight and re-enables it once saved", async ({
  page,
}) => {
  await openFixture(page);

  await page.evaluate("window.__pinnedDragProbe.holdNextReorder()");

  // Drag 1: move open cloud pin B above open cloud pin A (held in flight).
  const openB = await centreOf(rowLocator(page, "pin-open-b"));
  const openA = await centreOf(rowLocator(page, "pin-open-a"));
  await dragByPointer(page, openB, { x: openA.x, y: openA.y - 4 });

  await expect
    .poll(async () => (await readProbe(page)).reorderRequests)
    .toEqual([
      {
        taskIds: [
          "pin-open-b",
          "pin-open-a",
          "pin-closed-history",
          "pin-open-c",
        ],
        expectedVersion: "7",
      },
    ]);
  expect((await readProbe(page)).pinnedOrder).toEqual([
    "pin-open-b",
    "pin-open-a",
    "pin-open-c",
    "pin-local-d",
  ]);

  // Attempt Drag 2 while Drag 1 is still pending: ignored, no second request, no snap-back.
  const openCWhilePending = await centreOf(rowLocator(page, "pin-open-c"));
  const topWhilePending = await centreOf(rowLocator(page, "pin-open-b"));
  await dragByPointer(page, openCWhilePending, {
    x: topWhilePending.x,
    y: topWhilePending.y - 4,
  });

  const midState = await readProbe(page);
  expect(midState.reorderRequests).toHaveLength(1);
  expect(midState.pinnedOrder).toEqual([
    "pin-open-b",
    "pin-open-a",
    "pin-open-c",
    "pin-local-d",
  ]);

  // Release Drag 1 ({ saved: true, version: "8" }) and retry Drag 2: now succeeds with version "8".
  await page.evaluate("window.__pinnedDragProbe.releaseHeldReorder()");
  await nextFrames(page, 4);

  const openCAfterSave = await centreOf(rowLocator(page, "pin-open-c"));
  const topAfterSave = await centreOf(rowLocator(page, "pin-open-b"));
  await dragByPointer(page, openCAfterSave, {
    x: topAfterSave.x,
    y: topAfterSave.y - 4,
  });

  await expect
    .poll(async () => (await readProbe(page)).reorderRequests)
    .toEqual([
      {
        taskIds: [
          "pin-open-b",
          "pin-open-a",
          "pin-closed-history",
          "pin-open-c",
        ],
        expectedVersion: "7",
      },
      {
        taskIds: [
          "pin-open-c",
          "pin-open-b",
          "pin-closed-history",
          "pin-open-a",
        ],
        expectedVersion: "8",
      },
    ]);
  expect((await readProbe(page)).pinnedOrder).toEqual([
    "pin-open-c",
    "pin-open-b",
    "pin-open-a",
    "pin-local-d",
  ]);
});

test("selecting a pinned open tab keeps it in the section when the pin list overflows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 360 });
  await page.goto(`${PAGE_URL}?overflow=1`);
  await page.waitForFunction("window.__pinnedDragProbe?.ready === true");
  await page.locator('[data-task-list-section="tasks"]').waitFor();
  await expect
    .poll(async () => (await readProbe(page)).pinnedOrder.length)
    .toBe(24);
  await nextFrames(page, 4);

  // Selecting an off-screen pinned open tab scrolls that specific row into the
  // strip viewport (proving `selectedStripMember` resolves the individual pin
  // row rather than the whole sortable wrapper).
  const scrollStateSchema = z.object({
    scrollHeight: z.number(),
    clientHeight: z.number(),
    scrollTop: z.number(),
    scrollerTop: z.number(),
    scrollerBottom: z.number(),
    rowTop: z.number(),
    rowBottom: z.number(),
  });
  const readScrollState = async (epicId: string) =>
    scrollStateSchema.parse(
      await page.evaluate((id: string) => {
        const row = document.querySelector<HTMLElement>(
          `[data-task-list-row="${id}"]`,
        );
        const scroller =
          row?.closest<HTMLElement>("[data-strip-section-scroll]") ??
          document.querySelector<HTMLElement>(
            '[data-testid="header-tab-strip-scroll"]',
          );
        if (scroller === null || row === null) {
          throw new Error(`missing scroller or row ${id}`);
        }
        const sBox = scroller.getBoundingClientRect();
        const rBox = row.getBoundingClientRect();
        return {
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          scrollTop: scroller.scrollTop,
          scrollerTop: sBox.top,
          scrollerBottom: sBox.bottom,
          rowTop: rBox.top,
          rowBottom: rBox.bottom,
        };
      }, epicId),
    );

  // Confirm the pinned slice genuinely overflows the sidebar scrollport.
  const initial = await readScrollState("pin-02");
  expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight + 100);

  // 1. Activate pin-24 (bottom) so the scrollport scrolls down to reveal it.
  await page.evaluate('window.__pinnedDragProbe.activate("pin-24")');
  await expect(rowLocator(page, "pin-24")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await nextFrames(page, 4);
  const atBottom = await readScrollState("pin-24");
  expect(atBottom.scrollTop).toBeGreaterThan(100);
  expect(atBottom.rowTop).toBeGreaterThanOrEqual(atBottom.scrollerTop - 1);
  expect(atBottom.rowBottom).toBeLessThanOrEqual(atBottom.scrollerBottom + 1);

  // 2. Activate pin-02 (near top) so the scrollport scrolls back up to reveal it.
  await page.evaluate('window.__pinnedDragProbe.activate("pin-02")');
  await expect(rowLocator(page, "pin-02")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await nextFrames(page, 4);
  const afterTopSelect = await readScrollState("pin-02");
  expect(afterTopSelect.rowTop).toBeGreaterThanOrEqual(
    afterTopSelect.scrollerTop - 1,
  );
  expect(afterTopSelect.rowBottom).toBeLessThanOrEqual(
    afterTopSelect.scrollerBottom + 1,
  );
  expect(afterTopSelect.scrollTop).toBeLessThan(atBottom.scrollTop - 200);
  await expect(
    rowLocator(page, "pin-02").locator(
      "xpath=ancestor::*[@data-task-list-section='tasks']",
    ),
  ).toHaveCount(1);
});

test("dragging a section header reorders sections, including from the grip handle, and Escape cancels without reordering", async ({
  page,
}) => {
  await openFixture(page);
  expect((await readProbe(page)).sectionOrder).toEqual(["factories", "tasks"]);

  const tasksHeader = page.locator('[data-section-fold="tasks"]');
  const tasksGrip = page.getByTestId("section-drag-grip-tasks");
  const factoriesHeader = page.locator('[data-section-fold="factories"]');
  const tasksCenter = await centreOf(tasksHeader);
  const factoriesBox = await boxOf(factoriesHeader);

  // 1. Escape mid-drag cancels without reordering or toggling fold.
  await page.mouse.move(tasksCenter.x, tasksCenter.y);
  await page.mouse.down();
  await page.mouse.move(tasksCenter.x, factoriesBox.y + 4, { steps: 10 });
  await nextFrames(page, 2);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await nextFrames(page, 4);

  expect((await readProbe(page)).sectionOrder).toEqual(["factories", "tasks"]);
  await expect(tasksHeader).toHaveAttribute("aria-expanded", "true");

  // 2. Starting the drag directly on the grip handle reorders Tasks ahead of Factories.
  const gripStart = await centreOf(tasksGrip);
  const factoriesTarget = await boxOf(factoriesHeader);
  await dragByPointer(page, gripStart, {
    x: gripStart.x,
    y: factoriesTarget.y + 4,
  });

  await expect
    .poll(async () => (await readProbe(page)).sectionOrder)
    .toEqual(["tasks", "factories"]);
  await expect(tasksHeader).toHaveAttribute("aria-expanded", "true");
});

test("unpinned factory and task reorder, Escape cancel, and tear-off stay intact with two expanded sections", async ({
  page,
}) => {
  await openFixture(page);
  expect((await readProbe(page)).sectionOrder).toEqual(["factories", "tasks"]);
  expect((await readProbe(page)).belowOrder).toEqual([
    "factory-1",
    "factory-2",
    "task-1",
    "task-2",
  ]);

  // 1. Reorder factory-1 below factory-2 inside the Factories section.
  const factory1Center = await centreOf(rowLocator(page, "factory-1"));
  const factory2Box = await boxOf(rowLocator(page, "factory-2"));
  await dragByPointer(page, factory1Center, {
    x: factory1Center.x,
    y: Math.round(factory2Box.y + factory2Box.height - 2),
  });

  await expect
    .poll(async () => (await readProbe(page)).belowOrder)
    .toEqual(["factory-2", "factory-1", "task-1", "task-2"]);

  // 2. Reorder task-1 below task-2 inside the Tasks section.
  const task1Center = await centreOf(rowLocator(page, "task-1"));
  const task2Box = await boxOf(rowLocator(page, "task-2"));
  await dragByPointer(page, task1Center, {
    x: task1Center.x,
    y: Math.round(task2Box.y + task2Box.height - 2),
  });

  await expect
    .poll(async () => (await readProbe(page)).belowOrder)
    .toEqual(["factory-2", "factory-1", "task-2", "task-1"]);

  // 3. Pull task-1 into the content pane to tear it off into a window.
  const movedTask1Center = await centreOf(rowLocator(page, "task-1"));
  const contentCenter = await centreOf(page.locator("[data-fixture-content]"));
  await dragByPointer(page, movedTask1Center, contentCenter);

  await expect
    .poll(async () => (await readProbe(page)).detachRequests)
    .toEqual(["epic:task-1"]);
});

test("stacked sections match task sidebar panel open/close docking and split resize behavior", async ({
  page,
}) => {
  await openFixture(page);
  expect((await readProbe(page)).sectionOrder).toEqual(["factories", "tasks"]);
  await expect(page.getByTestId("split-resize-handle")).toHaveCount(1);

  const factoriesOpenBox = await boxOf(
    page.locator('[data-task-list-section="factories"]'),
  );
  const tasksOpenBox = await boxOf(
    page.locator('[data-task-list-section="tasks"]'),
  );
  expect(factoriesOpenBox.height).toBeGreaterThan(200);
  expect(tasksOpenBox.height).toBeGreaterThan(200);

  // 1. Collapsing the bottom section (Tasks) docks it at the bottom at header
  // height, expands Factories to fill the column, and keeps Factories collapsible.
  await page.locator('[data-section-fold="tasks"]').click();
  await expect(page.getByTestId("split-resize-handle")).toHaveCount(0);
  await expect(page.locator('[data-section-fold="factories"]')).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator('[data-section-fold="tasks"]')).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  const factoriesFullBox = await boxOf(
    page.locator('[data-task-list-section="factories"]'),
  );
  const tasksDockedBottom = await boxOf(
    page.locator('[data-task-list-section="tasks"]'),
  );
  expect(factoriesFullBox.height).toBeGreaterThan(
    factoriesOpenBox.height + 150,
  );
  expect(tasksDockedBottom.height).toBeLessThanOrEqual(40);
  expect(tasksDockedBottom.y).toBeGreaterThanOrEqual(
    factoriesFullBox.y + factoriesFullBox.height - 1,
  );

  // 2. Collapsing Factories too docks both headers compactly at the top.
  await page.locator('[data-section-fold="factories"]').click();
  await expect(page.locator('[data-section-fold="factories"]')).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator('[data-section-fold="tasks"]')).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  const factoriesBothCollapsed = await boxOf(
    page.locator('[data-task-list-section="factories"]'),
  );
  const tasksBothCollapsed = await boxOf(
    page.locator('[data-task-list-section="tasks"]'),
  );
  expect(factoriesBothCollapsed.height).toBeLessThanOrEqual(40);
  expect(tasksBothCollapsed.height).toBeLessThanOrEqual(40);
  expect(tasksBothCollapsed.y).toBeLessThan(factoriesOpenBox.y + 100);

  // 3. Expanding Tasks alone keeps Factories docked at the top and gives the
  // rest of the column to Tasks while keeping Tasks collapsible.
  await page.locator('[data-section-fold="tasks"]').click();
  await expect(page.getByTestId("split-resize-handle")).toHaveCount(0);
  await expect(page.locator('[data-section-fold="tasks"]')).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const factoriesDockedTop = await boxOf(
    page.locator('[data-task-list-section="factories"]'),
  );
  const tasksFullBox = await boxOf(
    page.locator('[data-task-list-section="tasks"]'),
  );
  expect(factoriesDockedTop.height).toBeLessThanOrEqual(40);
  expect(tasksFullBox.height).toBeGreaterThan(tasksOpenBox.height + 150);
  expect(tasksFullBox.y).toBeGreaterThanOrEqual(
    factoriesDockedTop.y + factoriesDockedTop.height - 1,
  );

  // 4. Re-expanding Factories restores both open panels and the resize handle.
  await page.locator('[data-section-fold="factories"]').click();
  await expect(page.getByTestId("split-resize-handle")).toHaveCount(1);
  await expect(page.locator('[data-section-fold="factories"]')).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("closing a section's menu returns focus to its header", async ({
  page,
}) => {
  await openFixture(page);
  const factories = page.locator('[data-section-fold="factories"]');
  await factories.focus();
  await factories.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(factories).toBeFocused();

  await factories.click({ button: "right" });
  await page.getByTestId("section-move-down-factories").click();
  await expect(factories).toBeFocused();
});

test("a folded section below an open one stays reachable in a short window", async ({
  page,
}) => {
  await openFixture(page);
  await page.locator('[data-section-fold="factories"]').click({
    button: "right",
  });
  await page.getByTestId("section-move-down-factories").click();
  const factories = page.locator('[data-section-fold="factories"]');
  await factories.click();
  await expect(factories).toHaveAttribute("aria-expanded", "false");

  const list = page.getByTestId("header-tab-strip-scroll");
  // Leave the list 90px: both headers and one row need more than that.
  const aroundList = 900 - (await boxOf(list)).height;
  await page.setViewportSize({
    width: 1100,
    height: Math.round(aroundList + 90),
  });
  await nextFrames(page, 4);
  await expect(factories).not.toBeInViewport({ ratio: 1 });

  await page.locator('[data-section-fold="tasks"]').hover();
  await page.mouse.wheel(0, 200);
  await expect(factories).toBeInViewport({ ratio: 1 });
  await factories.click();
  await expect(factories).toHaveAttribute("aria-expanded", "true");
});

test("clamps overflowing stacked pin drag containment to the section scrollport so drops over the next section commit no reorder", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 380 });
  await page.goto(`${PAGE_URL}?overflow=1&withFactories=1`);
  await page.waitForFunction("window.__pinnedDragProbe?.ready === true");
  await page.locator('[data-task-list-section="tasks"]').waitFor();
  await expect
    .poll(async () => (await readProbe(page)).pinnedOrder.length)
    .toBe(24);
  await nextFrames(page, 4);

  // Reorder Tasks above Factories so the overflowing 24-pin Tasks section sits
  // directly above Factories and its unclipped sortable wrapper extends below
  // its `[data-strip-section-scroll]` viewport over the Factories section.
  const tasksHeader = page.locator('[data-section-fold="tasks"]');
  const factoriesHeader = page.locator('[data-section-fold="factories"]');
  const tasksHeaderCenter = await centreOf(tasksHeader);
  const factoriesHeaderBox = await boxOf(factoriesHeader);
  await dragByPointer(page, tasksHeaderCenter, {
    x: tasksHeaderCenter.x,
    y: factoriesHeaderBox.y + 4,
  });
  await expect
    .poll(async () => (await readProbe(page)).sectionOrder)
    .toEqual(["tasks", "factories"]);
  // Scroll Tasks back to the top so pin-01 is visible and pin-02..pin-24
  // genuinely overflow past `[data-strip-section-scroll]` into Factories' band.
  await page.evaluate('window.__pinnedDragProbe.activate("pin-01")');
  await expect(rowLocator(page, "pin-01")).toHaveAttribute(
    "data-selected",
    "true",
  );
  await nextFrames(page, 4);

  // Confirm Tasks' sortable container genuinely overflows past its scrollport bottom
  // into Factories' vertical band.
  const geometry = await page.evaluate(() => {
    const tasksSection = document.querySelector<HTMLElement>(
      '[data-task-list-section="tasks"]',
    );
    const scrollport = tasksSection?.querySelector<HTMLElement>(
      "[data-strip-section-scroll]",
    );
    const factoriesSection = document.querySelector<HTMLElement>(
      '[data-task-list-section="factories"]',
    );
    const pinWrapper = tasksSection?.querySelector<HTMLElement>(
      '[data-task-list-pinned-slice="tasks"] > [data-strip-section]',
    );
    if (
      scrollport === null ||
      scrollport === undefined ||
      factoriesSection === null ||
      pinWrapper === null ||
      pinWrapper === undefined
    ) {
      throw new Error("missing stacked overflow geometry");
    }
    const scrollBox = scrollport.getBoundingClientRect();
    const wrapperBox = pinWrapper.getBoundingClientRect();
    const factoriesBox = factoriesSection.getBoundingClientRect();
    return {
      wrapperBottom: wrapperBox.bottom,
      scrollBottom: scrollBox.bottom,
      factoriesCenterX: factoriesBox.left + factoriesBox.width / 2,
      factoriesCenterY: factoriesBox.top + factoriesBox.height / 2,
    };
  });
  expect(geometry.wrapperBottom).toBeGreaterThan(geometry.factoriesCenterY);
  expect(geometry.factoriesCenterY).toBeGreaterThan(geometry.scrollBottom);

  const beforeOrder = (await readProbe(page)).pinnedOrder;
  const pin01Center = await centreOf(rowLocator(page, "pin-01"));
  await dragByPointer(page, pin01Center, {
    x: Math.round(geometry.factoriesCenterX),
    y: Math.round(geometry.factoriesCenterY),
  });
  await nextFrames(page, 4);

  const after = await readProbe(page);
  expect(after.reorderRequests).toEqual([]);
  expect(after.pinnedOrder).toEqual(beforeOrder);
});
