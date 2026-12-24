import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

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
// section opens Appearance & layout on Layout presets.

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
  await expect(
    page.getByRole("button", { name: "Customize layout" }),
  ).toHaveCount(0);
  await expect(page.getByText("The editor needs a wider window")).toHaveCount(
    0,
  );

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

  // Rows for a tab strip and a reading width no phone layout has. Each section
  // is shown by a row it does draw there.
  for (const { section, drawn, withheld } of [
    { section: "Task tabs", drawn: "Home tab", withheld: "Tab overflow" },
    {
      section: "Conversation",
      drawn: "Context usage",
      withheld: "Reading width",
    },
  ]) {
    await select.click();
    await page.getByRole("option", { name: section }).click();
    await expect(page.getByText(drawn, { exact: true })).toBeVisible();
    await expect(page.getByText(withheld, { exact: true })).toHaveCount(0);
  }
});
