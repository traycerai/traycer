import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

test.use({ colorScheme: "dark" });

interface SettingsOpenAsTabState {
  readonly settings: { readonly openedAsTab?: boolean } | null;
  readonly history: { readonly openedAsTab?: boolean } | null;
  readonly pathname: string;
  readonly search: Readonly<Record<string, unknown>>;
}

interface SettingsOpenAsTabProbe {
  readonly ready: true;
  readonly openSettings: () => void;
  readonly openHistory: () => void;
  readonly navigateToAlpha: () => void;
  readonly navigateToSettingsIndex: () => void;
  readonly state: () => SettingsOpenAsTabState;
}

declare global {
  interface Window {
    __settingsOpenAsTab?: SettingsOpenAsTabProbe;
  }
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

async function openSettings(
  page: Page,
  width: number,
  desktopMenu: boolean,
): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(
    `${fixture("settings-open-as-tab")}${desktopMenu ? "?desktopMenu=linux" : ""}`,
  );
  await page.waitForFunction("window.__settingsOpenAsTab?.ready === true");
  await page.evaluate(() => window.__settingsOpenAsTab?.openSettings());
}

test("narrow desktop Settings tabs can reach a section and return to the list", async ({
  page,
}) => {
  await openSettings(page, 1280, true);
  await page.getByTestId("system-tab-modal-promote-settings").click();
  await expect(page.getByRole("heading", { name: "General" })).toBeVisible();
  await expect(
    page.getByTestId("settings-sidebar-item-appearance"),
  ).toBeVisible();
  await page.getByTestId("settings-sidebar-item-appearance").click();
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await page.getByTestId("settings-sidebar-item-general").click();
  await expect(page.getByRole("heading", { name: "General" })).toBeVisible();

  for (const width of [640, 320]) {
    await page.setViewportSize({ width, height: 800 });

    const settingsLink = page.getByRole("link", {
      name: "Settings",
      exact: true,
    });
    await expect(settingsLink).toBeVisible();
    await settingsLink.click();
    const sectionList = page.locator("[data-settings-sidebar]");
    const sectionLinks = sectionList.locator(
      '[data-testid^="settings-sidebar-item-"]',
    );
    await expect(
      page.getByTestId("settings-sidebar-item-appearance"),
    ).toBeVisible();
    if (width === 320) {
      expect(await sectionLinks.count()).toBeGreaterThan(10);
      const lastSection = sectionLinks.last();
      await lastSection.scrollIntoViewIfNeeded();
      await expect(lastSection).toBeInViewport();
    }
    await page.getByTestId("settings-sidebar-item-appearance").click();
    await expect(
      page.getByRole("heading", { name: "Appearance" }),
    ).toBeVisible();

    await expect(settingsLink).toBeVisible();
    await settingsLink.click();
    await page.getByTestId("settings-sidebar-item-general").click();
    await expect(page.getByRole("heading", { name: "General" })).toBeVisible();
  }
});

async function settingsState(page: Page): Promise<SettingsOpenAsTabState> {
  return page.evaluate(() => {
    const probe = window.__settingsOpenAsTab;
    if (probe === undefined)
      throw new Error("Settings tab fixture is not ready");
    return probe.state();
  });
}

test("Settings can be promoted to a tab on desktop and closed from the strip", async ({
  page,
}) => {
  await openSettings(page, 1280, false);
  const promote = page.getByTestId("system-tab-modal-promote-settings");
  await expect(promote).toBeVisible();
  await promote.click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  const row = page.getByTestId("tab-settings-settings");
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "General" })).toBeVisible();

  const firstTask = page.locator("[data-task-list-row]").first();
  await firstTask.click();
  await expect(firstTask).toHaveAttribute("data-selected", "true");
  const gear = row.locator("[data-testid=side-tab-title] svg");
  const title = row.locator(
    "[data-testid=side-tab-title] .header-tab-title-text",
  );
  const gearBefore = await boxOf(gear);
  const titleBefore = await boxOf(title);
  const firstTaskTitle = await boxOf(
    firstTask.getByTestId("task-list-row-name"),
  );
  expect(Math.abs(gearBefore.x - firstTaskTitle.x)).toBeLessThanOrEqual(0.5);
  expect(gearBefore.x + gearBefore.width).toBeLessThan(titleBefore.x);
  const close = page.getByTestId("tab-close-settings-settings");
  const closeWrapper = row.locator('[data-revealed="on-hover-or-focus"]');
  await page.mouse.move(0, 0);
  await expect(closeWrapper).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(close).toBeVisible();
  await expect(closeWrapper).toHaveCSS("opacity", "1");
  const gearAfter = await boxOf(gear);
  const titleAfter = await boxOf(title);
  expect(gearAfter.x).toBe(gearBefore.x);
  expect(titleAfter.x).toBe(titleBefore.x);
  await expect
    .poll(async () => page.evaluate(() => window.__settingsOpenAsTab?.state()))
    .toMatchObject({
      settings: { openedAsTab: true, lastPath: "/settings/general" },
    });
  await page.getByTestId("tab-close-settings-settings").click();
  await expect(row).toHaveCount(0);
});

test("a resized Settings modal gives the section the full width until the list is requested", async ({
  page,
}) => {
  await openSettings(page, 1280, true);
  const dialog = page.getByRole("dialog");
  const sidebar = dialog.locator("[data-settings-sidebar]");
  const pane = dialog.locator("[data-settings-panel-pane]");
  const back = dialog.getByRole("button", { name: "Settings", exact: true });
  await expect(sidebar).toBeVisible();
  for (const width of [640, 500, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(sidebar).toBeHidden();
    await expect(back).toBeVisible();
    await expect
      .poll(() => pane.evaluate((element) => element.clientWidth))
      .toBeGreaterThanOrEqual(width - 2);
  }

  await back.click();
  const last = sidebar.getByTestId(/^settings-sidebar-item-/).last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect
    .poll(() => sidebar.evaluate((list) => list.scrollTop))
    .toBeGreaterThan(0);
  await sidebar
    .getByRole("button", { name: "Appearance", exact: true })
    .click();
  await expect(
    pane.getByRole("heading", { name: "Appearance", exact: true }),
  ).toBeVisible();
  await back.click();
  const search = sidebar.getByRole("combobox", { name: "Search settings" });
  await search.fill("Appearance");
  await search.press("Enter");
  await expect(back).toBeVisible();
  await expect(sidebar).toBeHidden();
  await back.click();
  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(sidebar).toBeVisible();
    await expect(pane).toBeVisible();
    await expect(back).toHaveCount(0);
  }
});

test("a partial Settings search survives resizing but clears on close", async ({
  page,
}) => {
  await openSettings(page, 1280, true);
  const dialog = page.getByRole("dialog");
  const search = dialog.getByRole("combobox", { name: "Search settings" });
  await search.fill("Appea");
  await page.setViewportSize({ width: 767, height: 800 });
  await expect(search).toBeHidden();
  await page.setViewportSize({ width: 768, height: 800 });
  await expect(search).toHaveValue("Appea");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => window.__settingsOpenAsTab?.openSettings());
  await expect(search).toHaveValue("");
});

test("Escape clears visible search but closes Settings after a page result", async ({
  page,
}) => {
  await openSettings(page, 1280, true);
  const dialog = page.getByRole("dialog");
  const back = dialog.getByRole("button", { name: "Settings", exact: true });
  await page.setViewportSize({ width: 390, height: 800 });
  await back.click();
  const search = dialog.getByRole("combobox", { name: "Search settings" });
  await search.fill("Gen");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("General");
  await search.press("Enter");
  await expect(back).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("focus follows the narrow Settings page when its menu is hidden", async ({
  page,
}) => {
  await openSettings(page, 1280, true);
  const dialog = page.getByRole("dialog");
  const back = dialog.getByRole("button", { name: "Settings", exact: true });
  const search = dialog.getByRole("combobox", { name: "Search settings" });
  await search.focus();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await dialog.getByTestId("settings-sidebar-item-general").focus();
  await page.keyboard.press("Tab");
  await expect(
    dialog.getByTestId("settings-sidebar-item-appearance"),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(back).toBeFocused();
  await back.press("Enter");
  await search.fill("General");
  await search.press("Enter");
  await expect(back).toBeFocused();
});

test("narrow Settings leaves focus with a page control and a search landing", async ({
  page,
}) => {
  await openSettings(page, 1280, true);
  const dialog = page.getByRole("dialog");
  const back = dialog.getByRole("button", { name: "Settings", exact: true });
  const name = "Quote reply on text selection";
  const setting = dialog.getByRole("switch", { name });
  await setting.focus();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(back).toBeVisible();
  await expect(setting).toBeFocused();
  await back.click();
  const search = dialog.getByRole("combobox", { name: "Search settings" });
  await search.fill(name);
  await search.press("Enter");
  await expect(setting).toBeFocused();
});

test("the open Settings modal becomes a phone sheet without promotion", async ({
  page,
}) => {
  await openSettings(page, 1280, false);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    page.getByTestId("system-tab-modal-promote-settings"),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 800 });

  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveClass(/max-md:h-safe-dvh/);
  await expect(
    page.getByTestId("system-tab-modal-promote-settings"),
  ).toBeHidden();
});

test("closing Settings from its index route returns to a task without a dialog", async ({
  page,
}) => {
  await openSettings(page, 1280, false);
  await page.getByTestId("system-tab-modal-promote-settings").click();
  const row = page.getByTestId("tab-settings-settings");
  await expect(row).toBeVisible();
  await page.evaluate(() => {
    const probe = window.__settingsOpenAsTab;
    if (probe === undefined)
      throw new Error("Settings tab fixture is not ready");
    probe.navigateToSettingsIndex();
  });
  await expect
    .poll(async () => (await settingsState(page)).pathname)
    .toBe("/settings");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByTestId("tab-close-settings-settings").click();

  await expect(row).toHaveCount(0);
  await expect(page.getByText("A task", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await settingsState(page)).settings)
    .toBeNull();
});

test("Close Tabs Below in a grouped list leaves the held Settings tab open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("settings-open-as-tab")}?group=environment`);
  await page.waitForFunction(() => window.__settingsOpenAsTab?.ready === true);
  await page.evaluate(() => window.__settingsOpenAsTab?.openSettings());
  await page.getByTestId("system-tab-modal-promote-settings").click();
  const settingsRow = page.getByTestId("tab-settings-settings");
  await expect(settingsRow).toBeVisible();

  const firstTask = page.locator("[data-task-list-row]").first();
  await firstTask.click({ button: "right" });
  // Keep the exiting menu mounted so a slow worker exercises the same
  // quick reopen. A fresh menu would recalculate the answer on mount.
  const closeBelow = page.getByRole("menuitem", { name: "Close Tabs Below" });
  const initial = await closeBelow.evaluateHandle((node) => node);
  await page.addStyleTag({
    content:
      '[data-slot="context-menu-content"][data-state="closed"] { animation-play-state: paused !important; }',
  });
  await closeBelow.click();

  await expect(settingsRow).toBeVisible();
  await expect
    .poll(async () => (await settingsState(page)).settings)
    .toMatchObject({ openedAsTab: true });

  const lastTask = page.locator("[data-task-list-row]").last();
  await lastTask.click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveAttribute("data-state", "open");
  expect(
    await closeBelow.evaluate((node, previous) => node === previous, initial),
  ).toBe(true);
  await expect(closeBelow).toHaveAttribute("data-disabled", "");
});

test("History can be promoted to a tab and closed from the strip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(fixture("settings-open-as-tab"));
  await page.waitForFunction(() => window.__settingsOpenAsTab?.ready === true);
  await page.evaluate(() => window.__settingsOpenAsTab?.openHistory());
  const historySearch = page.getByRole("searchbox", {
    name: "Search tasks and messages",
  });
  await historySearch.fill("compiler");
  const mine = page
    .getByRole("complementary", { name: "Filters" })
    .getByRole("button", { name: "Mine" });
  await mine.click();
  await expect(
    page.getByTestId("system-tab-modal-promote-history"),
  ).toBeVisible();
  await page.getByTestId("system-tab-modal-promote-history").click();

  const row = page.getByTestId("tab-history-history");
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await settingsState(page)).pathname)
    .toBe("/epics");
  const historyState = await settingsState(page);
  expect(historyState.search).toMatchObject({
    historyQuery: "compiler",
    historyOwnership: ["mine"],
  });
  await expect(
    page.getByRole("searchbox", {
      name: "Search tasks and messages",
    }),
  ).toHaveValue("compiler");
  await expect(mine).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await settingsState(page)).history)
    .toMatchObject({ openedAsTab: true });

  const carriedSearch = page.getByRole("searchbox", {
    name: "Search tasks and messages",
  });
  await carriedSearch.fill("unsaved");
  await page.evaluate(() => window.__settingsOpenAsTab?.navigateToAlpha());
  await expect
    .poll(async () => (await settingsState(page)).pathname)
    .toBe("/epics/fixture-alpha/fixture-alpha");
  await row.click();
  const resumedSearch = page.getByRole("searchbox", {
    name: "Search tasks and messages",
  });
  await expect(resumedSearch).toHaveValue("unsaved");
  await resumedSearch.fill("changed");
  await expect
    .poll(async () => (await settingsState(page)).search.historyQuery)
    .toBe("changed");

  await page.evaluate(() => window.__settingsOpenAsTab?.navigateToAlpha());
  await expect
    .poll(async () => (await settingsState(page)).pathname)
    .toBe("/epics/fixture-alpha/fixture-alpha");
  await page.getByTestId("tab-close-history-history").click();
  await expect(row).toHaveCount(0);
  await page.evaluate(() => window.__settingsOpenAsTab?.openHistory());
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("searchbox")).toHaveValue(
    "changed",
  );
  await expect.poll(async () => (await settingsState(page)).history).toBeNull();
});

test("Close Tabs Below in a grouped list leaves the held History tab open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("settings-open-as-tab")}?group=environment`);
  await page.waitForFunction(() => window.__settingsOpenAsTab?.ready === true);
  await page.evaluate(() => window.__settingsOpenAsTab?.openHistory());
  await page.getByTestId("system-tab-modal-promote-history").click();
  const historyRow = page.getByTestId("tab-history-history");
  await expect(historyRow).toBeVisible();

  const taskRows = page.locator("[data-task-list-row]");
  const targetTask = taskRows.nth(2);
  const lowerTask = taskRows.nth(3);
  await targetTask.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close Tabs Below" }).click();

  await expect(lowerTask).toHaveCount(0);
  await expect(targetTask).toBeVisible();
  await expect(historyRow).toBeVisible();
  await expect
    .poll(async () => (await settingsState(page)).history)
    .toMatchObject({ openedAsTab: true });
});
