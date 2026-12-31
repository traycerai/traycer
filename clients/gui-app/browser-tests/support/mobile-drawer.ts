import type { Page } from "@playwright/test";

/** The phone viewports the drawer specs run at. */
export const PHONES = [
  { name: "390x844", width: 390, height: 844 },
  { name: "360x780", width: 360, height: 780 },
] as const;

export type Phone = (typeof PHONES)[number];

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

/** Deliver one native Back request through the shell's systemBack subscription. */
export async function pressBack(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("system-back")));
}
