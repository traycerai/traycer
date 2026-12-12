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
