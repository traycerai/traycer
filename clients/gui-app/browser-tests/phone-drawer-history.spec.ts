import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { PHONES, tabsState } from "./support/mobile-drawer.ts";

// The phone's pre-bots drawer (`MobileNavDrawer`) for a long-used phone
// (175 open tabs in the window, 3 pinned + 9 recent + older in History, 20
// rows on History's first page). It lists History's first page rather than
// every open tab.

const PHONE = PHONES[0];

async function openNavDrawer(
  page: Page,
  theme: "dark" | "light",
): Promise<{ readonly drawer: Locator; readonly rows: Locator }> {
  await page.goto(
    `${fixture("mobile-task-list-drawer")}?history=1&drawer=nav&theme=${theme}`,
  );
  await page.waitForFunction(
    "window.__mobileTaskListDrawerProbe?.ready === true",
  );
  const drawer = page.getByTestId("mobile-nav-drawer");
  await expect(drawer).toBeVisible();
  const rows = drawer.getByTestId("mobile-nav-task-row");
  await expect(rows).toHaveCount(20);
  await nextFrames(page, 2);
  return { drawer, rows };
}

test.use({
  viewport: { width: PHONE.width, height: PHONE.height },
  deviceScaleFactor: 1,
});

test("lists History's first page only (3 pinned, Recent 1..9, Older 1..8) with no open-tab rows", async ({
  page,
}, testInfo) => {
  const { drawer, rows } = await openNavDrawer(page, "dark");

  await testInfo.attach("phone-drawer-history-dark", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  // Seed opens all 175 History tasks plus one draft as window tabs.
  expect((await tabsState(page)).count).toBe(176);
  await expect(drawer.locator('[role="tab"]')).toHaveCount(0);
  await expect(drawer.getByTestId("mobile-nav-task-pin")).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    const row = rows.nth(index);
    await expect(row).toContainText("Pinned · ");
    await expect(row.getByTestId("mobile-nav-task-pin")).toBeVisible();
  }
  // Third pin is two weeks old, older than every Recent N, yet stays above them.
  await expect(rows.nth(2)).toContainText("Pinned · Onboarding copy");
  for (let recent = 1; recent <= 9; recent += 1) {
    await expect(rows.nth(2 + recent)).toContainText(
      `Recent ${String(recent)} · `,
    );
  }
  for (let older = 1; older <= 8; older += 1) {
    await expect(rows.nth(11 + older)).toContainText(
      `Older ${String(older)} · `,
    );
  }
});

test.describe("by touch", () => {
  test.use({ hasTouch: true });

  test("tapping Recent 7 closes the drawer and makes that task the active tab", async ({
    page,
  }, testInfo) => {
    const { drawer, rows } = await openNavDrawer(page, "light");

    await testInfo.attach("phone-drawer-history-light", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });

    // Seed starts with Recent 3 (index 5) active; Recent 7 is index 9.
    expect((await tabsState(page)).active).toBe("tab:epic:fixture-history-5");

    const recent7 = rows.filter({ hasText: "Recent 7 · " });
    await expect(recent7).toHaveCount(1);
    await recent7.scrollIntoViewIfNeeded();
    await recent7.tap();

    await expect(drawer).toBeHidden();
    await expect
      .poll(async () => (await tabsState(page)).active)
      .toBe("tab:epic:fixture-history-9");
  });
});
