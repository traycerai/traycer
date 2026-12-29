import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";
import { readThemePair } from "./support/theme-pictures.ts";

declare global {
  interface Window {
    __settingsInstalledApp?: {
      readonly ready: boolean;
      readonly section: string | null;
    };
  }
}

// The installed app at a tablet width: phone layout, so the section select
// is the control and the section list is not drawn. A remembered Layout
// section opens Appearance on Layout presets.

test.use({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1 });

async function open(page: Page): Promise<void> {
  await page.goto(fixture("settings-installed-app"));
  await page.waitForFunction(
    () => window.__settingsInstalledApp?.ready === true,
  );
}

test("a saved Layout section opens on Layout presets", async ({ page }) => {
  await open(page);
  const select = page.getByRole("combobox", { name: "Layout section" });
  await expect(select).toBeVisible();
  await expect(select).toContainText("Layout presets");
  await expect(page.locator('nav[aria-label="Layout sections"]')).toBeHidden();
  await expect(
    page.getByText(
      "Replaces display and style choices. Keeps your panels and where they sit.",
    ),
  ).toBeVisible();

  await select.click();
  await page.getByRole("option", { name: "Usage and resources" }).click();
  await expect(
    page.getByText("Status bar on small screens", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Customize layout" }),
  ).toHaveCount(0);
  await expect(page.getByText("The editor needs a wider window")).toHaveCount(
    0,
  );

  await select.click();
  await page.getByRole("option", { name: "Task tabs" }).click();
  await expect(
    page.getByRole("radio", { name: "Tabs, bots and threads" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("radiogroup", { name: "Tab placement" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("radiogroup", { name: "Tab overflow" }),
  ).toHaveCount(0);

  await select.click();
  await page.getByRole("option", { name: "Conversation" }).click();
  await expect(page.getByText("Context usage", { exact: true })).toBeVisible();
  await expect(page.getByText("Reading width", { exact: true })).toHaveCount(0);
});

test("a theme's picture has that theme's colours in the phone's stylesheet", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(`(async () => {
    const { useThemeLibraryStore } = await import("/src/stores/settings/theme-library-store.ts");
    useThemeLibraryStore.setState({ selected: { light: "traycer-green", dark: "github" } });
  })()`);
  await page.getByRole("tab", { name: "Look", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Choose the light theme" }),
  ).toBeVisible();
  const { pictures, windows } = await readThemePair(page);
  expect(pictures).toEqual(windows);
});
