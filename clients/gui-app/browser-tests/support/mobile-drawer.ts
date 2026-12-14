import { expect, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./fixtures.ts";

/** The two phones the drawer specs run at. */
export const PHONES = [
  { name: "390x844", width: 390, height: 844 },
  { name: "360x780", width: 360, height: 780 },
] as const;

// `app` is the installed mobile app: its drawer is its own surface, not the
// Sheet, and `isMobileApp()` is true.
export const MODES = [
  { name: "browser", query: "", app: false },
  { name: "app", query: "?app=1", app: true },
] as const;

export type Mode = (typeof MODES)[number];
export type Phone = (typeof PHONES)[number];

/** The account the fixture is signed in as. */
export const PERSON_NAME = "Sample Person-Longname";

/** `extra` is more fixture params, such as `group=1`. */
export async function openDrawer(
  page: Page,
  mode: Mode,
  extra: string | null,
): Promise<void> {
  const query = [mode.query.replace("?", ""), extra ?? ""]
    .filter((part) => part !== "")
    .join("&");
  await page.goto(
    `${fixture("mobile-task-list-drawer")}${query === "" ? "" : `?${query}`}`,
  );
  await page.waitForFunction(
    "window.__mobileTaskListDrawerProbe?.ready === true",
  );
  await expect(page.getByTestId("mobile-task-list")).toBeVisible();
  // The app's panel is parked off screen until its open settles.
  await expect
    .poll(async () => {
      const box = await page.getByTestId("mobile-task-list").boundingBox();
      return box !== null && Math.abs(box.x) < 1;
    })
    .toBe(true);
  await nextFrames(page, 4);
}

/** Asserts a box lies wholly inside the viewport. */
export function expectOnScreen(
  box: { x: number; y: number; width: number; height: number } | null,
  phone: Phone,
): void {
  expect(box).not.toBeNull();
  if (box === null) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(phone.height);
}

/** The row of the task whose title holds `title`. */
export function rowOf(page: Page, title: string): Locator {
  return page.locator("[data-task-list-row]").filter({ hasText: title });
}

/** A hold of a finger on a point, as the browser delivers it, then its lift. */
export async function holdFinger(
  page: Page,
  point: { readonly x: number; readonly y: number },
  holdMs: number,
): Promise<{ readonly lift: () => Promise<void> }> {
  const cdp = await page.context().newCDPSession(page);
  const touch = [{ x: point.x, y: point.y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: touch,
  });
  // Past the long press that opens a menu: the wait is the claim.
  await page.waitForTimeout(holdMs);
  return {
    lift: async () => {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await cdp.detach();
    },
  };
}

/** The tabs store's open tab count and active item, read in the page. */
export async function tabsState(
  page: Page,
): Promise<{ readonly count: number; readonly active: string | null }> {
  const state: unknown = await page.evaluate(
    'import("/src/stores/tabs/store.ts").then((m) => { const s = m.useTabsStore.getState(); return { count: s.items.length, active: s.activeItemId }; })',
  );
  if (
    typeof state !== "object" ||
    state === null ||
    !("count" in state) ||
    typeof state.count !== "number" ||
    !("active" in state) ||
    (typeof state.active !== "string" && state.active !== null)
  )
    throw new Error("the tabs store answered an unexpected shape");
  return { count: state.count, active: state.active };
}

/** One row of a menu: how tall it is, and how far anything in it runs past its right edge. */
export interface MenuRowReading {
  readonly name: string;
  readonly height: number;
  readonly overflow: number;
  /** The most lines any of its text takes: a row that wraps is taller than the others. */
  readonly lines: number;
}

export interface NarrowMenusReading {
  readonly parent: readonly MenuRowReading[];
  readonly submenu: readonly MenuRowReading[];
}

/** The ordinary rows of a task row's menu that are read for comparison. */
const PARENT_ROWS = [
  { role: "menuitem", name: "Labels" },
  { role: "menuitem", name: "Task appearance" },
  { role: "menuitem", name: "Add to group" },
  { role: "menuitem", name: "Duplicate Tab" },
  { role: "menuitemradio", name: "Top" },
  { role: "menuitem", name: "Close Tab" },
] as const;

/** Resolves once a menu has finished opening: its rows are scaled while it does. */
function menuSettled(menu: Locator): Promise<unknown> {
  return menu.evaluate((element) =>
    Promise.all(
      element.getAnimations({ subtree: true }).map((a) => a.finished),
    ),
  );
}

/** A row's height, and the farthest any of its content or its scroll width runs past its right edge. */
function readRow(row: Locator, name: string): Promise<MenuRowReading> {
  return row.evaluate((element, label) => {
    const box = element.getBoundingClientRect();
    let overflow = element.scrollWidth - element.clientWidth;
    for (const child of element.querySelectorAll("*")) {
      overflow = Math.max(
        overflow,
        child.getBoundingClientRect().right - box.right,
      );
    }
    let lines = 1;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      const range = document.createRange();
      range.selectNodeContents(node);
      overflow = Math.max(
        overflow,
        range.getBoundingClientRect().right - box.right,
      );
      lines = Math.max(
        lines,
        new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)))
          .size,
      );
    }
    return {
      name: label,
      height: box.height,
      overflow: Math.max(0, overflow),
      lines,
    };
  }, name);
}

/**
 * The menu of the "Onboarding copy" row opened by a right-click at `x`, and
 * its Add to group submenu: the height of the ordinary rows and of every
 * submenu row, and each one's horizontal overflow.
 */
export async function readNarrowMenus(
  page: Page,
  x: number,
): Promise<NarrowMenusReading> {
  const box = await rowOf(page, "Onboarding copy").boundingBox();
  expect(box).not.toBeNull();
  if (box === null) throw new Error("no row");
  await page.mouse.click(x, box.y + box.height / 2, { button: "right" });
  const menu = page.getByRole("menu").first();
  await expect(menu).toBeVisible();
  await menuSettled(menu);
  const parent: MenuRowReading[] = [];
  for (const { role, name } of PARENT_ROWS) {
    const row = menu.getByRole(role, { name, exact: true });
    // The browser's menu has no Duplicate Tab or Top: the desktop's does.
    if ((await row.count()) > 0) parent.push(await readRow(row, name));
  }
  await menu
    .getByRole("menuitem", { name: "Add to group", exact: true })
    .hover();
  await expect(page.getByRole("menu")).toHaveCount(2);
  await menuSettled(page.getByRole("menu").last());
  const rows = page.getByRole("menu").last().getByRole("menuitem");
  const submenu: MenuRowReading[] = [];
  for (let index = 0; index < (await rows.count()); index += 1) {
    const row = rows.nth(index);
    submenu.push(await readRow(row, (await row.innerText()).trim()));
  }
  return { parent, submenu };
}
