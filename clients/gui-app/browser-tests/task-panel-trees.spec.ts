import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { boxRect, hitAreaOf, type Rect } from "./support/hit-area.ts";
import {
  anyOverlap,
  measureRow,
  type MeasuredRow,
  type TreeRowTarget,
} from "./support/tree-measure.ts";

declare global {
  interface Window {
    __taskPanelProbe?: {
      readonly showView: (view: string) => void;
      readonly closeCount: () => number;
      readonly reopenDrawer: () => void;
      readonly openedTiles: () => ReadonlyArray<string>;
    };
  }
}

// The phone drawer's Agents and Artifacts tabs draw the desktop column's own
// trees. Nesting, folding, what a tap or a long press does, and the sizes of
// rows and controls under a finger are layout and real input, so a real
// browser with touch on (`pointer: coarse`); a 390 window with a mouse keeps
// the desktop's compact rows. The fixture's task holds three levels of
// artifacts (a spec, its ticket, the ticket's sub-item) and two bots that each
// hold a worker.

const INDENT = 16;

const PLAN = "task-panel-tabs-plan";
const TICKET = "task-panel-tabs-ticket";
const SUB = "task-panel-tabs-sub";
const LONG = "task-panel-tabs-long";
const BOT = "task-panel-tabs-bot";
const WORKER = "task-panel-tabs-worker";
const BOT_DOCS = "task-panel-tabs-bot-docs";
const WORKER_DOCS = "task-panel-tabs-worker-docs";

/** Waits until the tree's rows stop moving: the same boxes over 10 frames, twice. */
async function settled(page: Page): Promise<void> {
  const boxes = () =>
    page.locator('[data-testid^="epic-sidebar-item-"]').evaluateAll((rows) =>
      JSON.stringify(
        rows.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [node.getAttribute("data-testid"), x, y, width, height];
        }),
      ),
    );
  let last = "";
  let steady = 0;
  for (let attempt = 0; attempt < 60 && steady < 2; attempt += 1) {
    await nextFrames(page, 10);
    const now = await boxes();
    steady = now === last ? steady + 1 : 0;
    last = now;
  }
  expect(steady).toBeGreaterThanOrEqual(2);
}

/**
 * A finger's press, once the tree's rows have stopped moving: a row slides
 * into place as its branch folds or unfolds.
 */
async function press(target: Locator): Promise<void> {
  await settled(target.page());
  await target.tap();
}

async function openTree(
  page: Page,
  view: "artifacts" | "agents",
  unfolded: boolean = true,
): Promise<void> {
  await page.goto(`${fixture("task-panel-tabs")}?drawer=1&view=${view}&tree=1`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await expect(
    page.getByTestId(
      view === "artifacts"
        ? "epic-left-panel-section-artifacts"
        : "epic-left-panel-section-chats",
    ),
  ).toBeVisible();
  await nextFrames(page, 4);
  if (!unfolded) return;
  if (view === "artifacts") {
    await unfold(page, PLAN, TICKET);
    await unfold(page, TICKET, SUB);
  } else {
    await unfold(page, BOT, WORKER);
    await unfold(page, BOT_DOCS, WORKER_DOCS);
  }
}

/** Unfolds `id` when the tree draws it folded, so its children show. */
async function unfold(page: Page, id: string, child: string): Promise<void> {
  if ((await row(page, child).count()) > 0) return;
  await press(chevronOf(page, id));
  await expect(row(page, child)).toBeVisible();
}

function row(page: Page, id: string): Locator {
  return page.getByTestId(`epic-sidebar-item-${id}`);
}

function menuOf(page: Page, id: string): Locator {
  return page.getByTestId(`epic-sidebar-more-${id}`);
}

function chevronOf(page: Page, id: string): Locator {
  return row(page, id).getByTestId("tree-finger-chevron");
}

async function boxOf(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

function opacityOf(target: Locator): Promise<number> {
  return target.evaluate((node) => Number(getComputedStyle(node).opacity));
}

/** Where a row's title text starts: it moves one indent step per level. */
async function titleLeft(page: Page, id: string): Promise<number> {
  const title = row(page, id).locator("span.truncate").first();
  return (await boxOf(title)).x;
}

/**
 * The right edge of the furthest box that holds the row's text: a truncated
 * title's own box ends where it is cut, though its text runs on.
 */
function labelRight(target: Locator): Promise<number> {
  return target.evaluate((node) => {
    let right = 0;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (
      let text = walker.nextNode();
      text !== null;
      text = walker.nextNode()
    ) {
      if ((text.textContent ?? "").trim() === "") continue;
      const holder = text.parentElement;
      if (holder === null) continue;
      right = Math.max(right, holder.getBoundingClientRect().right);
    }
    return right;
  });
}

function closeCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__taskPanelProbe?.closeCount() ?? -1);
}

function openedTiles(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__taskPanelProbe?.openedTiles() ?? []);
}

/** The open menu's box lies fully inside the window's width. */
async function expectOnScreen(page: Page, width: number): Promise<void> {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await settled(page);
  const box = await boxOf(menu);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

/** A touch press held past the menu's long-press delay, then released. */
async function longPress(target: Locator): Promise<void> {
  const box = await boxOf(target);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const init = {
    pointerType: "touch",
    pointerId: 7,
    isPrimary: true,
    clientX: point.x,
    clientY: point.y,
  };
  await target.dispatchEvent("pointerdown", init);
  // The press is held until the menu it opens is up.
  await expect(target.page().getByRole("menu")).toBeVisible();
  await target.dispatchEvent("pointerup", init);
}

const ARTIFACT_ROWS = [PLAN, TICKET, SUB];
const AGENT_ROWS = [BOT_DOCS, WORKER_DOCS, BOT, WORKER];

function rowTarget(page: Page, id: string): TreeRowTarget {
  const rowButton = row(page, id);
  return {
    id,
    row: rowButton,
    holder: rowButton.locator("xpath=.."),
    title: rowButton.locator("span.truncate").first(),
  };
}

/** Each listed row is 28px tall and the next one starts 2px below it. */
async function expectRowsTight(
  page: Page,
  ids: ReadonlyArray<string>,
): Promise<void> {
  const measured: MeasuredRow[] = [];
  for (const id of ids) measured.push(await measureRow(rowTarget(page, id)));
  for (const [index, entry] of measured.entries()) {
    expect(Math.abs(entry.box.height - 28)).toBeLessThanOrEqual(1);
    const next = measured.at(index + 1);
    if (next === undefined) continue;
    expect(
      Math.abs(next.box.y - (entry.box.y + entry.box.height) - 2),
    ).toBeLessThanOrEqual(1);
  }
}

/**
 * Every control's hit area is at least 35.5 wide and as tall as its row, stays
 * inside the row's own height, and meets no other control's.
 */
async function expectControlsFillTheRow(
  page: Page,
  ids: ReadonlyArray<string>,
): Promise<void> {
  const hits: Rect[] = [];
  for (const id of ids) {
    const measured = await measureRow(rowTarget(page, id));
    expect(measured.controls.length).toBeGreaterThanOrEqual(2);
    const own: Rect[] = [];
    for (const control of measured.controls) {
      expect(control.hit.width).toBeGreaterThanOrEqual(35.5);
      expect(
        Math.abs(control.hit.height - measured.box.height),
      ).toBeLessThanOrEqual(1);
      expect(control.hit.y).toBeGreaterThanOrEqual(measured.box.y - 1);
      expect(control.hit.y + control.hit.height).toBeLessThanOrEqual(
        measured.box.y + measured.box.height + 1,
      );
      expect(control.edgesReach).toBe(true);
      own.push(control.hit);
    }
    expect(anyOverlap(own)).toBe(false);
    hits.push(...own);
  }
  expect(anyOverlap(hits)).toBe(false);
}

/**
 * A finger at the top-left corner of the control's hit area, which lies
 * outside the control's drawn 24px box.
 */
async function tapCorner(page: Page, control: Locator): Promise<void> {
  await settled(page);
  const hit = await hitAreaOf(control);
  const drawn = await boxRect(control);
  expect(hit.x).toBeLessThan(drawn.x);
  await page.touchscreen.tap(hit.x + 1, hit.y + 1);
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("Artifacts nests three levels, one indent step each", async ({
      page,
    }) => {
      await openTree(page, "artifacts");
      await expect(row(page, SUB)).toBeVisible();

      const plan = await titleLeft(page, PLAN);
      const ticket = await titleLeft(page, TICKET);
      const sub = await titleLeft(page, SUB);
      expect(Math.abs(ticket - plan - INDENT)).toBeLessThanOrEqual(1);
      expect(Math.abs(sub - ticket - INDENT)).toBeLessThanOrEqual(1);
      await settled(page);
    });

    test("Agents nests a worker one indent step under its bot", async ({
      page,
    }) => {
      await openTree(page, "agents");
      await expect(row(page, WORKER)).toBeVisible();
      await expect(row(page, WORKER_DOCS)).toBeVisible();

      for (const [bot, worker] of [
        [BOT, WORKER],
        [BOT_DOCS, WORKER_DOCS],
      ] as const) {
        const parent = await titleLeft(page, bot);
        const child = await titleLeft(page, worker);
        expect(Math.abs(child - parent - INDENT)).toBeLessThanOrEqual(1);
      }
      await settled(page);
    });

    test("an artifact's chevron folds and unfolds its children, leaving the drawer and the tiles alone", async ({
      page,
    }) => {
      await openTree(page, "artifacts");
      await expect(row(page, TICKET)).toBeVisible();

      await press(chevronOf(page, PLAN));
      await expect(row(page, TICKET)).toHaveCount(0);
      await expect(row(page, SUB)).toHaveCount(0);
      await press(chevronOf(page, PLAN));
      await expect(row(page, TICKET)).toBeVisible();

      expect(await closeCount(page)).toBe(0);
      expect(await openedTiles(page)).toEqual([]);
      await expect(page.getByTestId("task-panel-column")).toBeVisible();
    });

    test("an agent's chevron folds and unfolds its workers, leaving the drawer and the tiles alone", async ({
      page,
    }) => {
      await openTree(page, "agents");
      await expect(row(page, WORKER)).toBeVisible();

      await press(chevronOf(page, BOT));
      await expect(row(page, WORKER)).toHaveCount(0);
      await press(chevronOf(page, BOT));
      await expect(row(page, WORKER)).toBeVisible();

      expect(await closeCount(page)).toBe(0);
      expect(await openedTiles(page)).toEqual([]);
      await expect(page.getByTestId("task-panel-column")).toBeVisible();
    });

    test("a tap on an artifact opens it and closes the drawer, and again once it is in front", async ({
      page,
    }) => {
      await openTree(page, "artifacts");

      await press(row(page, TICKET));

      await expect(page.getByTestId("task-panel-drawer-closed")).toBeAttached();
      await expect(page.getByTestId("task-panel-column")).toHaveCount(0);
      expect(await closeCount(page)).toBe(1);
      const opened = await openedTiles(page);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toContain(TICKET);

      await page.evaluate(() => {
        window.__taskPanelProbe?.reopenDrawer();
      });
      await press(row(page, TICKET));

      await expect(page.getByTestId("task-panel-drawer-closed")).toBeAttached();
      expect(await closeCount(page)).toBe(2);
      expect(await openedTiles(page)).toEqual(opened);
    });

    test("a tap on an agent opens it and closes the drawer", async ({
      page,
    }) => {
      await openTree(page, "agents");

      await press(row(page, WORKER));

      await expect(page.getByTestId("task-panel-drawer-closed")).toBeAttached();
      expect(await closeCount(page)).toBe(1);
      const opened = await openedTiles(page);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toContain(WORKER);
    });

    test("a long press on an artifact opens its menu, leaving the drawer and the tiles alone", async ({
      page,
    }) => {
      await openTree(page, "artifacts");

      await longPress(row(page, TICKET));

      // The menu is the row's own "…" dropdown.
      await expect(menuOf(page, TICKET)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(
        page.getByRole("menuitem", { name: "Rename" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: "Delete" }),
      ).toBeVisible();
      expect(await closeCount(page)).toBe(0);
      expect(await openedTiles(page)).toEqual([]);
    });

    test("a long press on an agent opens its menu, leaving the drawer and the tiles alone", async ({
      page,
    }) => {
      await openTree(page, "agents");

      await longPress(row(page, WORKER));

      await expect(menuOf(page, WORKER)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(
        page.getByRole("menuitem", { name: "Rename" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: /^Archive/u }),
      ).toBeVisible();
      expect(await closeCount(page)).toBe(0);
      expect(await openedTiles(page)).toEqual([]);
    });

    test("an artifact's long-press menu lies inside the screen", async ({
      page,
    }) => {
      await openTree(page, "artifacts");

      await longPress(row(page, TICKET));

      await expectOnScreen(page, width);
    });

    test("an agent's long-press menu lies inside the screen", async ({
      page,
    }) => {
      await openTree(page, "agents");

      await longPress(row(page, WORKER));

      await expectOnScreen(page, width);
    });

    test("artifact rows are 28px tall, 2px apart", async ({ page }) => {
      await openTree(page, "artifacts");

      await expectRowsTight(page, ARTIFACT_ROWS);
    });

    test("agent rows are 28px tall, 2px apart", async ({ page }) => {
      await openTree(page, "agents");

      await expectRowsTight(page, AGENT_ROWS);
    });

    test("an artifact row's controls reach the row's height and no further, without meeting", async ({
      page,
    }) => {
      await openTree(page, "artifacts");

      await expectControlsFillTheRow(page, ARTIFACT_ROWS);
    });

    test("an agent row's controls reach the row's height and no further, without meeting", async ({
      page,
    }) => {
      await openTree(page, "agents");

      await expectControlsFillTheRow(page, AGENT_ROWS);
    });

    test("the chevron's hit area is 28px square", async ({ page }) => {
      await openTree(page, "artifacts");

      const hit = await hitAreaOf(chevronOf(page, PLAN));
      expect(Math.abs(hit.width - 28)).toBeLessThanOrEqual(1);
      expect(Math.abs(hit.height - 28)).toBeLessThanOrEqual(1);
    });

    test("a press at the corner of the ⋯'s hit area, outside its drawn box, opens its menu", async ({
      page,
    }) => {
      await openTree(page, "artifacts");

      await tapCorner(page, menuOf(page, TICKET));

      await expect(menuOf(page, TICKET)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    });

    test("a press at the corner of the add-child button's hit area, outside its drawn box, opens its menu", async ({
      page,
    }) => {
      await openTree(page, "artifacts");

      await tapCorner(page, page.getByTestId(`epic-sidebar-add-${TICKET}`));

      await expect(
        page.getByTestId(`epic-sidebar-add-${TICKET}`),
      ).toHaveAttribute("aria-expanded", "true");
    });

    test("a press at the corner of the archive button's hit area, outside its drawn box, archives", async ({
      page,
    }) => {
      await openTree(page, "agents");
      const archive = page.getByTestId(`epic-sidebar-archive-${WORKER}`);
      await archive.evaluate((node) => {
        node.addEventListener("click", () => {
          node.setAttribute("data-pressed", "true");
        });
      });

      await tapCorner(page, archive);

      await expect(archive).toHaveAttribute("data-pressed", "true");
      expect(await closeCount(page)).toBe(0);
    });

    test("an artifact's long title ends before the first control", async ({
      page,
    }) => {
      await openTree(page, "artifacts");
      await expect(row(page, LONG)).toBeVisible();

      const hit = await hitAreaOf(page.getByTestId(`epic-sidebar-add-${LONG}`));
      expect(await labelRight(row(page, LONG))).toBeLessThanOrEqual(
        hit.x + 0.5,
      );
    });

    test("a worker's title ends before the first control", async ({ page }) => {
      await openTree(page, "agents");
      await expect(row(page, WORKER)).toBeVisible();

      const hit = await hitAreaOf(
        page.getByTestId(`epic-sidebar-archive-${WORKER}`),
      );
      expect(await labelRight(row(page, WORKER))).toBeLessThanOrEqual(
        hit.x + 0.5,
      );
    });
  });
}

test.describe("a 390 window with a mouse", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("artifact rows stay 28px and their menu waits for hover", async ({
    page,
  }) => {
    await openTree(page, "artifacts", false);
    await expect(row(page, PLAN)).toBeVisible();

    expect(
      Math.abs((await boxOf(row(page, PLAN))).height - 28),
    ).toBeLessThanOrEqual(1);
    expect(await opacityOf(menuOf(page, PLAN))).toBe(0);
    await row(page, PLAN).hover();
    await expect.poll(() => opacityOf(menuOf(page, PLAN))).toBe(1);
    expect(
      Math.abs((await boxOf(menuOf(page, PLAN))).width - 24),
    ).toBeLessThanOrEqual(1);
  });

  test("agent rows stay 28px and their menu waits for hover", async ({
    page,
  }) => {
    await openTree(page, "agents", false);
    await expect(row(page, WORKER)).toBeVisible();

    expect(
      Math.abs((await boxOf(row(page, WORKER))).height - 28),
    ).toBeLessThanOrEqual(1);
    expect(await opacityOf(menuOf(page, WORKER))).toBe(0);
    await row(page, WORKER).hover();
    await expect.poll(() => opacityOf(menuOf(page, WORKER))).toBe(1);
  });
});
