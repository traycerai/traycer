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
      readonly showPanel: (panelId: string) => void;
      readonly reverseRail: () => void;
      readonly closeCount: () => number;
      readonly reopenDrawer: () => void;
      readonly openedTiles: () => ReadonlyArray<string>;
    };
  }
}

// The phone drawer's Workers and Artifacts tabs draw the desktop column's own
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
const NOTES = "task-panel-tabs-notes";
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
  unfolded: boolean,
  font: number,
): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?drawer=1&view=${view}&tree=1&font=${String(font)}`,
  );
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

/** The open menu's box lies fully inside the window. */
async function expectOnScreen(page: Page): Promise<void> {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await settled(page);
  const box = await boxOf(menu);
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  // Moved to fit, not squeezed to it: nothing in the menu is cut short.
  const clipped = await menu.evaluate((node) =>
    [node, ...node.querySelectorAll("*")]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName} ${el.textContent.trim().slice(0, 30)}`),
  );
  expect(clipped).toEqual([]);
}

/**
 * A touch press held until the menu it opens is up, then released. `whileHeld`
 * runs with the menu up and the finger still down.
 */
async function longPress(
  target: Locator,
  whileHeld: (() => Promise<void>) | null,
): Promise<void> {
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
  await expect(target.page().getByRole("menu")).toBeVisible();
  if (whileHeld !== null) await whileHeld();
  await target.dispatchEvent("pointerup", init);
}

const ARTIFACT_ROWS = [PLAN, TICKET, SUB, NOTES];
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

/** Puts a measured number in the run's report, beside the test that took it. */
function note(name: string, value: unknown): void {
  test.info().annotations.push({
    type: `measure ${name}`,
    description: JSON.stringify(value),
  });
}

/**
 * Each listed row is 28px tall (scaled with the root). The next sibling starts
 * 2px below it; a first child starts right under its parent, as the desktop
 * tree and the old sheet's agent tree draw it. `gaps[i]` is the gap after row
 * `i`.
 */
async function expectRowsTight(
  page: Page,
  ids: ReadonlyArray<string>,
  gaps: ReadonlyArray<number>,
  scale: number,
): Promise<void> {
  const measured: MeasuredRow[] = [];
  for (const id of ids) measured.push(await measureRow(rowTarget(page, id)));
  note(
    "rows",
    measured.map((entry, index) => ({
      id: entry.id,
      height: entry.box.height,
      gapAfter: measured[index + 1]
        ? measured[index + 1].box.y - (entry.box.y + entry.box.height)
        : null,
      titleLeft: entry.titleLeft,
    })),
  );
  for (const [index, entry] of measured.entries()) {
    expect(Math.abs(entry.box.height - 28 * scale)).toBeLessThanOrEqual(1);
    const next = measured.at(index + 1);
    if (next === undefined) continue;
    expect(
      Math.abs(
        next.box.y - (entry.box.y + entry.box.height) - gaps[index] * scale,
      ),
    ).toBeLessThanOrEqual(0.5);
  }
}

/**
 * Every control's hit area is 36 wide (scaled) and a pixel short of its row's
 * height at each end, and a press 1px inside its top and bottom edges reaches
 * it. The row's two controls touch without overlapping, and no hit area meets
 * another row's.
 */
async function expectControlsFillTheRow(
  page: Page,
  ids: ReadonlyArray<string>,
  scale: number,
): Promise<void> {
  const hits: Rect[] = [];
  const noted: unknown[] = [];
  for (const id of ids) {
    const measured = await measureRow(rowTarget(page, id));
    expect(measured.controls.length).toBeGreaterThanOrEqual(2);
    const own: Rect[] = [];
    for (const control of measured.controls) {
      noted.push({
        row: id,
        label: control.label,
        box: control.box,
        hit: control.hit,
      });
      expect(Math.abs(control.hit.width - 36 * scale)).toBeLessThanOrEqual(0.5);
      // The row's height less a pixel of margin above and below.
      expect(
        Math.abs(control.hit.height - (measured.box.height - 2)),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(control.hit.y - (measured.box.y + 1)),
      ).toBeLessThanOrEqual(0.5);
      expect(control.missed).toEqual([]);
      own.push(control.hit);
    }
    const [first, second] = [...own].sort((a, b) => a.x - b.x);
    expect(first.x + first.width).toBeLessThanOrEqual(second.x + 0.01);
    expect(second.x - (first.x + first.width)).toBeLessThanOrEqual(0.5);
    hits.push(...own);
  }
  note("controls", noted);
  expect(anyOverlap(hits)).toBe(false);
}

/** A press 1px into the row icon's left edge is the icon's, not the chevron's. */
async function expectChevronLeavesTheIcon(
  page: Page,
  id: string,
): Promise<void> {
  const reachesChevron = await row(page, id).evaluate((node) => {
    const chevron = node.querySelector('[data-testid="tree-finger-chevron"]');
    const icon = Array.from(node.querySelectorAll("svg")).find(
      (svg) => chevron === null || !chevron.contains(svg),
    );
    if (icon === undefined) throw new Error("the row has no icon");
    const box = icon.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + 1,
      box.top + box.height / 2,
    );
    return hit !== null && chevron !== null && chevron.contains(hit);
  });
  expect(reachesChevron).toBe(false);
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
  const x = hit.x + 1;
  const y = hit.y + 1;
  const reached = await control.evaluate(
    (node, point) => {
      const found = document.elementFromPoint(point.x, point.y);
      if (found !== null && node.contains(found)) return "the control";
      const id = found?.closest("[data-testid]")?.getAttribute("data-testid");
      return `${found?.tagName ?? "nothing"} ${id ?? ""}`;
    },
    { x, y },
  );
  expect(reached).toBe("the control");
  await page.touchscreen.tap(x, y);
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
      await openTree(page, "artifacts", true, 16);
      await expect(row(page, SUB)).toBeVisible();

      const plan = await titleLeft(page, PLAN);
      const ticket = await titleLeft(page, TICKET);
      const sub = await titleLeft(page, SUB);
      expect(Math.abs(ticket - plan - INDENT)).toBeLessThanOrEqual(1);
      expect(Math.abs(sub - ticket - INDENT)).toBeLessThanOrEqual(1);
      await settled(page);
    });

    test("Workers with one bot picked draws no row for it, and its worker is a level-1 row", async ({
      page,
    }) => {
      await openTree(page, "agents", false, 16);
      await expect(row(page, BOT)).toBeVisible();
      await expect(row(page, BOT_DOCS)).toBeVisible();

      await press(page.getByTestId("chat-tree-bot-picker"));
      await press(page.getByRole("option", { name: /Docs helper/ }));

      await expect(row(page, BOT_DOCS)).toHaveCount(0);
      await expect(row(page, BOT)).toHaveCount(0);
      await expect(row(page, WORKER)).toHaveCount(0);
      await expect(row(page, WORKER_DOCS)).toBeVisible();
      await expect(
        row(page, WORKER_DOCS).locator(
          "xpath=ancestor::*[@role='treeitem'][1]",
        ),
      ).toHaveAttribute("aria-level", "1");
    });

    test("Workers nests a worker one indent step under its bot", async ({
      page,
    }) => {
      await openTree(page, "agents", true, 16);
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
      await openTree(page, "artifacts", true, 16);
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
      await openTree(page, "agents", true, 16);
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
      await openTree(page, "artifacts", true, 16);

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
      await openTree(page, "agents", true, 16);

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
      await openTree(page, "artifacts", true, 16);

      await longPress(row(page, TICKET), null);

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
      await openTree(page, "agents", true, 16);

      await longPress(row(page, WORKER), null);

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

    test("a touch contextmenu that arrives after the long press leaves its … menu open", async ({
      page,
    }) => {
      await openTree(page, "artifacts", true, 16);

      await longPress(row(page, TICKET), async () => {
        // Android raises its own contextmenu for a long press, after ours.
        await row(page, TICKET).evaluate((node) => {
          node.dispatchEvent(
            new PointerEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              pointerType: "touch",
              button: 2,
            }),
          );
        });
      });

      await expect(menuOf(page, TICKET)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(page.getByRole("menu")).toBeVisible();
      expect(await closeCount(page)).toBe(0);
      expect(await openedTiles(page)).toEqual([]);
    });

    test("an artifact's long-press menu lies inside the screen", async ({
      page,
    }) => {
      await openTree(page, "artifacts", true, 16);

      await longPress(row(page, TICKET), null);

      await expectOnScreen(page);
    });

    test("an agent's long-press menu lies inside the screen", async ({
      page,
    }) => {
      await openTree(page, "agents", true, 16);

      await longPress(row(page, WORKER), null);

      await expectOnScreen(page);
    });

    for (const font of [16, 15] as const) {
      const scale = font / 16;
      test.describe(`at a ${String(font)}px root`, () => {
        test("artifact rows are 28px tall, siblings 2px apart", async ({
          page,
        }) => {
          await openTree(page, "artifacts", true, font);

          await expectRowsTight(page, ARTIFACT_ROWS, [0, 0, 2, 0], scale);
        });

        test("agent rows are 28px tall, siblings 2px apart", async ({
          page,
        }) => {
          await openTree(page, "agents", true, font);

          await expectRowsTight(page, AGENT_ROWS, [0, 2, 0, 0], scale);
        });

        test("an artifact row's controls are 36 wide and a pixel short of their row's height, reach only their own row, and touch without overlapping", async ({
          page,
        }) => {
          await openTree(page, "artifacts", true, font);

          await expectControlsFillTheRow(page, ARTIFACT_ROWS, scale);
        });

        test("an agent row's controls are 36 wide and a pixel short of their row's height, reach only their own row, and touch without overlapping", async ({
          page,
        }) => {
          await openTree(page, "agents", true, font);

          await expectControlsFillTheRow(page, AGENT_ROWS, scale);
        });

        test("the chevron's hit area is 26 wide and a pixel short of the row's height at each end, and stops short of the row's icon", async ({
          page,
        }) => {
          await openTree(page, "artifacts", true, font);

          const hit = await hitAreaOf(chevronOf(page, PLAN));
          note("chevron", hit);
          expect(Math.abs(hit.width - 26 * scale)).toBeLessThanOrEqual(1);
          expect(Math.abs(hit.height - (28 * scale - 2))).toBeLessThanOrEqual(
            0.5,
          );
          await expectChevronLeavesTheIcon(page, PLAN);
        });
      });
    }

    test("a press at the corner of the ⋯'s hit area, outside its drawn box, opens its menu", async ({
      page,
    }) => {
      await openTree(page, "artifacts", true, 16);

      await tapCorner(page, menuOf(page, TICKET));

      await expect(menuOf(page, TICKET)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    });

    test("a press at the corner of the add-child button's hit area, outside its drawn box, opens its menu", async ({
      page,
    }) => {
      await openTree(page, "artifacts", true, 16);

      await tapCorner(page, page.getByTestId(`epic-sidebar-add-${TICKET}`));

      await expect(
        page.getByTestId(`epic-sidebar-add-${TICKET}`),
      ).toHaveAttribute("aria-expanded", "true");
    });

    test("one touch press at the corner of the archive button's hit area, outside its drawn box, archives", async ({
      page,
    }) => {
      await openTree(page, "agents", true, 16);
      const archive = page.getByTestId(`epic-sidebar-archive-${WORKER}`);
      // Recorded on the document: archiving may replace the button itself.
      await page.evaluate((testId) => {
        document.addEventListener(
          "click",
          (event) => {
            if (
              event.target instanceof Element &&
              event.target.closest(`[data-testid="${testId}"]`) !== null
            ) {
              document.documentElement.dataset.archiveClicks = "1";
            }
          },
          true,
        );
      }, `epic-sidebar-archive-${WORKER}`);

      await tapCorner(page, archive);

      await expect(page.locator("html")).toHaveAttribute(
        "data-archive-clicks",
        "1",
      );
      expect(await closeCount(page)).toBe(0);
    });

    for (const [view, name] of [
      ["agents", "More worker actions"],
      ["agents", "Filter workers"],
      ["artifacts", "More artifact actions"],
      ["artifacts", "Filter artifacts"],
      ["artifacts", "Add artifact"],
    ] as const) {
      test(`the ${name} menu lies inside the screen`, async ({ page }) => {
        await openTree(page, view, false, 16);

        await page.getByRole("button", { name, exact: true }).tap();

        await expectOnScreen(page);
      });
    }

    test("an artifact's long title ends before the first control", async ({
      page,
    }) => {
      await openTree(page, "artifacts", true, 16);
      await expect(row(page, LONG)).toBeVisible();

      const hit = await hitAreaOf(page.getByTestId(`epic-sidebar-add-${LONG}`));
      expect(await labelRight(row(page, LONG))).toBeLessThanOrEqual(
        hit.x + 0.5,
      );
    });

    test("a worker's title ends before the first control", async ({ page }) => {
      await openTree(page, "agents", true, 16);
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
    await openTree(page, "artifacts", false, 16);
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
    await openTree(page, "agents", false, 16);
    await expect(row(page, WORKER)).toBeVisible();

    expect(
      Math.abs((await boxOf(row(page, WORKER))).height - 28),
    ).toBeLessThanOrEqual(1);
    expect(await opacityOf(menuOf(page, WORKER))).toBe(0);
    await row(page, WORKER).hover();
    await expect.poll(() => opacityOf(menuOf(page, WORKER))).toBe(1);
  });
});
