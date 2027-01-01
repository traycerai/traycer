import { expect, type Locator, type Page } from "@playwright/test";

/** Has the fixture draw the phone's navigation drawer. Call before it loads. */
export async function addNavigationDrawer(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Reflect.set(window, "withNavigationDrawer", true);
  });
}

export function navigationDrawer(page: Page): Locator {
  return page.getByTestId("mobile-nav-drawer");
}

/** By key, as a tap beside a comment box would itself ask about its draft. */
export async function openNavigationDrawer(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open the menu" }).press("Enter");
  await expect(navigationDrawer(page)).toHaveAttribute("aria-modal", "true");
  await expect(navigationDrawer(page)).toBeFocused();
}
