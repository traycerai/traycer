import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

test.use({ colorScheme: "dark" });

interface SettingsOpenAsTabState {
  readonly settings: { readonly openedAsTab?: boolean } | null;
  readonly pathname: string;
}

interface SettingsOpenAsTabProbe {
  readonly ready: true;
  readonly openSettings: () => void;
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

async function openSettings(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(fixture("settings-open-as-tab"));
  await page.waitForFunction("window.__settingsOpenAsTab?.ready === true");
  await page.evaluate(() => window.__settingsOpenAsTab?.openSettings());
}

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
  await openSettings(page, 1280);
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

test("the open Settings modal becomes a phone sheet without promotion", async ({
  page,
}) => {
  await openSettings(page, 1280);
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
  await openSettings(page, 1280);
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
  await page.getByRole("menuitem", { name: "Close Tabs Below" }).click();

  await expect(settingsRow).toBeVisible();
  await expect
    .poll(async () => (await settingsState(page)).settings)
    .toMatchObject({ openedAsTab: true });

  const lastTask = page.locator("[data-task-list-row]").last();
  await lastTask.click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Close Tabs Below" }),
  ).toHaveAttribute("data-disabled", "");
});
