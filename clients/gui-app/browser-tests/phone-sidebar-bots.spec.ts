import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";
import { PHONES } from "./support/mobile-drawer.ts";

// The phone sidebar's task list with live bots and threads seeded under two of
// its tasks, and the sort menu's switch that nests them under the task rows.

const PHONE = PHONES[0];

test.use({
  viewport: { width: PHONE.width, height: PHONE.height },
  deviceScaleFactor: 1,
});

async function openDrawer(page: Page): Promise<Locator> {
  await page.goto(`${fixture("phone-drawer")}?history=1&bots=1&theme=dark`);
  await page.waitForFunction("window.__phoneDrawerProbe?.ready === true");
  const drawer = page.getByTestId("mobile-nav-drawer");
  await expect(drawer.getByTestId("mobile-nav-task-row")).toHaveCount(20);
  return drawer;
}

function botsItem(page: Page): Locator {
  return page.getByRole("menuitemcheckbox", { name: "Show bots and threads" });
}

async function openSortMenu(page: Page, drawer: Locator): Promise<void> {
  await drawer.getByRole("button", { name: "Sort: Most recent" }).click();
  await expect(botsItem(page)).toBeVisible();
}

/** The nested rows under the task row titled `title`. */
function nestedUnder(drawer: Locator, title: string): Locator {
  return drawer
    .getByTestId("mobile-nav-task-row")
    .filter({ hasText: title })
    .locator("../..")
    .getByTestId("strip-agent-group")
    .getByRole("button");
}

test("draws no nested bot rows by default", async ({ page }, testInfo) => {
  const drawer = await openDrawer(page);

  await testInfo.attach("phone-sidebar-bots-off", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
  await expect(drawer.getByTestId("strip-agent-group")).toHaveCount(0);
  await openSortMenu(page, drawer);
  await expect(botsItem(page)).toHaveAttribute("aria-checked", "false");
});

test("ticking Show bots and threads nests the live rows under their tasks, and unticking removes them", async ({
  page,
}, testInfo) => {
  const drawer = await openDrawer(page);
  await openSortMenu(page, drawer);
  await botsItem(page).click();

  const front = nestedUnder(drawer, "Recent 3 · ");
  await expect(front).toHaveCount(3);
  await expect(front.filter({ hasText: "Release planner" })).toHaveAttribute(
    "data-status",
    "turn",
  );
  await expect(front.filter({ hasText: "Rollback question" })).toHaveAttribute(
    "data-status",
    "turn",
  );
  await expect(front.filter({ hasText: "Build verifier" })).toHaveAttribute(
    "data-status",
    "failed",
  );
  const behind = nestedUnder(drawer, "Recent 1 · ");
  await expect(behind).toHaveCount(1);
  await expect(behind.filter({ hasText: "Copy editor" })).toHaveAttribute(
    "data-status",
    "waiting",
  );
  await testInfo.attach("phone-sidebar-bots-on", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  await openSortMenu(page, drawer);
  await expect(botsItem(page)).toHaveAttribute("aria-checked", "true");
  await testInfo.attach("phone-sidebar-bots-menu", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
  await botsItem(page).click();

  await expect(drawer.getByTestId("strip-agent-group")).toHaveCount(0);
});
