import { expect, type Locator, type Page } from "@playwright/test";
import { boxOf } from "./fixtures.ts";

/**
 * What a person can get to in a graph's tile: by Tab, in the More menu, in the
 * office's legend, and with the panel's handle. Each answers with what it
 * cannot.
 */

/** A control, by the selector of its button and its name in the More menu. */
export interface MenuControl {
  readonly item: string;
  readonly button: string;
}

const LEGEND: MenuControl = {
  item: "What the office signals mean",
  button: '[data-testid="comm-graph-office-legend-toggle"]',
};

/** The controls of a canvas that stand in its More menu where it has no room. */
export const MENU_CONTROLS: Readonly<
  Record<"office" | "graph", ReadonlyArray<MenuControl>>
> = {
  office: [
    { item: "Zoom in", button: '[aria-label="Zoom in"]' },
    { item: "Zoom out", button: '[aria-label="Zoom out"]' },
    {
      item: "Fit the office floor",
      button: '[aria-label="Fit the office floor"]',
    },
    LEGEND,
  ],
  graph: [
    { item: "Zoom in", button: '[aria-label="zoom in" i]' },
    { item: "Zoom out", button: '[aria-label="zoom out" i]' },
    {
      item: "Fit the graph",
      button: '[aria-label="Fit View"], [aria-label="Fit the graph"]',
    },
  ],
};

const isShown = async (page: Page, selector: string): Promise<boolean> =>
  page.getByTestId("tile").locator(selector).first().isVisible();

const more = (page: Page) =>
  page.getByTestId("tile").getByTestId("comm-graph-more");

/**
 * Waits until none of `gone` is there. It looks more often than `toHaveCount`,
 * whose first look back is after 100ms, longer than any of these takes to close.
 */
async function expectGone(gone: Locator): Promise<void> {
  await expect
    .poll(() => gone.count(), { intervals: [10], message: String(gone) })
    .toBe(0);
}

/** Leaves nothing with the focus, and nothing open over the tile. */
export async function leave(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await expectGone(
    page.locator('[data-slot="hover-card-content"], [role="tooltip"]'),
  );
}

/** The controls of `selector` that no press of Tab comes to. */
export async function notReachedByTab(
  page: Page,
  selector: string,
): Promise<string[]> {
  // The page keeps what each press comes to, read as its key goes up, until one
  // leaves the tile. To ask it after each press would take longer than the press.
  const walk = await page.getByTestId("tile").evaluateHandle((tile) => {
    const reached = new Set<Element>();
    // As many as the tile has stops. One that is not counted here, such as a
    // list that scrolls, takes a press more.
    const stops = [...tile.querySelectorAll("*")].filter(
      (element) =>
        (element instanceof HTMLElement || element instanceof SVGElement) &&
        element.tabIndex >= 0 &&
        !element.matches(":disabled") &&
        element.checkVisibility({ visibilityProperty: true }),
    ).length;
    const state = {
      reached,
      stops,
      hasLeft: false,
      end: (): void => undefined,
    };
    const read = ({ key }: KeyboardEvent): void => {
      if (key !== "Tab" || state.hasLeft) return;
      const focused = document.activeElement;
      if (focused !== null && tile.contains(focused)) reached.add(focused);
      else state.hasLeft = true;
    };
    window.addEventListener("keyup", read, true);
    state.end = () => window.removeEventListener("keyup", read, true);
    // Where the walk starts: just before the tile.
    const before = tile.previousElementSibling;
    const start =
      before instanceof HTMLElement && before.hasAttribute("data-tab-start")
        ? before
        : document.createElement("span");
    start.setAttribute("data-tab-start", "");
    start.tabIndex = 0;
    tile.before(start);
    start.focus();
    return state;
  });
  const stops = await walk.evaluate((state) => state.stops);
  // More presses than the fullest tile has stops.
  for (let press = 0; press < 80; press += 1) {
    if (press > stops && (await walk.evaluate(({ hasLeft }) => hasLeft))) break;
    await page.keyboard.press("Tab");
  }
  const left = await walk.evaluate(({ reached, end }, controls) => {
    end();
    return [
      ...document.querySelectorAll(`[data-testid="tile"] :is(${controls})`),
    ]
      .filter(
        (element) =>
          element.closest(
            '.sr-only, .react-flow__viewport, [data-testid^="comm-graph-office-hover-trigger-"]',
          ) === null &&
          element.checkVisibility({ visibilityProperty: true }) &&
          !element.matches(":disabled") &&
          !reached.has(element),
      )
      .map(
        (element) =>
          element.getAttribute("aria-label") ??
          element.getAttribute("data-testid") ??
          element.textContent.trim(),
      );
  }, selector);
  await leave(page);
  return left.map((name) => `${name.slice(0, 40)}: not reached by Tab`);
}

async function pressOn(page: Page, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press("Enter");
}

/** Whether `target` comes, in the time an opening takes. */
async function comes(target: Locator): Promise<boolean> {
  return target.waitFor({ timeout: 2_000 }).then(
    () => true,
    () => false,
  );
}

/** What a canvas in view has neither as a button nor in its More menu. */
export async function menuFaults(
  page: Page,
  controls: ReadonlyArray<MenuControl>,
): Promise<string[]> {
  const without: string[] = [];
  for (const { item, button } of controls) {
    if (!(await isShown(page, button))) without.push(item);
  }
  if (without.length === 0) return [];
  if (!(await more(page).isVisible())) {
    return without.map((item) => `${item}: no button and no More`);
  }
  await pressOn(page, more(page));
  const menu = page.getByRole("menu");
  if (!(await comes(menu))) return ["More does not open"];
  const items = await menu.getByRole("menuitem").allInnerTexts();
  const names = new Set(items.map((item) => item.trim()));
  await page.keyboard.press("Escape");
  await expectGone(menu);
  await leave(page);
  return without
    .filter((item) => !names.has(item))
    .map((item) => `${item}: no button and not in More`);
}

/** What the legend's last entry reads. */
const LAST_ENTRY = "Envelope: created";

/** Whether the office's legend opens, and its last entry can be read. */
export async function legendFaults(page: Page): Promise<string[]> {
  const hasButton = await isShown(page, LEGEND.button);
  const button = page.getByTestId("tile").locator(LEGEND.button);
  if (hasButton) {
    await pressOn(page, button);
  } else {
    if (!(await more(page).isVisible())) return ["legend: nothing opens it"];
    await pressOn(page, more(page));
    const item = page.getByRole("menuitem", { name: LEGEND.item });
    if (!(await comes(item))) return ["legend: not in More"];
    await pressOn(page, item);
  }
  const card = page.getByTestId("comm-graph-office-legend-card");
  if (!(await comes(card))) return ["legend: does not open"];
  const isRead = await card.evaluate((element, wanted) => {
    const last = [...element.querySelectorAll("li")].at(-1);
    if (last?.textContent.trim() !== wanted) return false;
    // A script scrolls what a person cannot.
    const isTooTall = element.scrollHeight > element.clientHeight + 1;
    const { overflowY } = getComputedStyle(element);
    if (isTooTall && overflowY !== "auto" && overflowY !== "scroll") {
      return false;
    }
    last.scrollIntoView({ block: "nearest" });
    const entry = last.getBoundingClientRect();
    const around = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      entry.left + entry.width / 2,
      entry.top + entry.height / 2,
    );
    return (
      entry.width > 0 &&
      entry.left >= around.left - 0.5 &&
      entry.right <= around.right + 0.5 &&
      entry.top >= around.top - 0.5 &&
      entry.bottom <= around.bottom + 0.5 &&
      last.contains(hit)
    );
  }, LAST_ENTRY);
  // A card on the canvas closes by its button, and a popover by Escape.
  const isOnCanvas =
    (await page
      .getByTestId("tile")
      .getByTestId("comm-graph-office-legend-card")
      .count()) > 0;
  if (isOnCanvas) await pressOn(page, button);
  else await page.keyboard.press("Escape");
  await expectGone(card);
  await leave(page);
  return isRead ? [] : ["legend: last entry cannot be read"];
}

/** The width of a panel nobody has resized. */
const SAVED_WIDTH_PX = 384;

/**
 * What is wrong with the handle of a panel beside the canvas: from the saved
 * width, a drag and the arrow keys each take it to both limits. `settle` waits
 * for the tile to stand still.
 */
export async function handleFaults(
  page: Page,
  limits: { readonly least: number; readonly most: number },
  settle: () => Promise<void>,
): Promise<string[]> {
  const handle = page.getByTestId("comm-graph-detail-resize-handle");
  if (!(await handle.isVisible())) return ["handle: not there"];
  const panel = page.locator("[data-comm-graph-detail-panel]");
  const tile = await boxOf(page.getByTestId("tile"));
  const drag = async (to: number): Promise<void> => {
    const box = await boxOf(handle);
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(to, y, { steps: 4 });
    await page.mouse.up();
  };
  const press = async (key: string): Promise<void> => {
    await handle.focus();
    // More than the steps from the saved width to either limit.
    for (let count = 0; count < 8; count += 1) await page.keyboard.press(key);
  };
  const faults: string[] = [];
  for (const { way, width, move } of [
    { way: "a drag left", width: limits.most, move: () => drag(tile.x) },
    {
      way: "a drag right",
      width: limits.least,
      move: () => drag(tile.x + tile.width - 1),
    },
    { way: "ArrowLeft", width: limits.most, move: () => press("ArrowLeft") },
    { way: "ArrowRight", width: limits.least, move: () => press("ArrowRight") },
  ]) {
    // A double click goes back to the width nobody has chosen.
    await handle.dblclick();
    await settle();
    const saved = Math.round((await boxOf(panel)).width);
    await move();
    await settle();
    const drawn = Math.round((await boxOf(panel)).width);
    if (saved !== Math.min(SAVED_WIDTH_PX, limits.most) || drawn !== width) {
      faults.push(
        `handle: ${way} took it from ${String(saved)}px to ${String(drawn)}px, not ${String(width)}px`,
      );
    }
  }
  await handle.dblclick();
  await leave(page);
  return faults;
}
