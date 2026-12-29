import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

const updateCard = (page: Page): Locator =>
  page.getByTestId("window-host-startup-card");

async function followManualSteps(page: Page): Promise<void> {
  const steps = page.getByTestId("install-guidance-dialog");
  await expect(steps.getByTestId("install-guidance-command")).toBeVisible();
  await steps.getByRole("button", { name: "Got it" }).click();
  await expect(steps).toHaveCount(0);
  await expect(updateCard(page)).toBeVisible();
}

test("the update card explains a failed install and opens the manual steps", async ({
  page,
}) => {
  await page.goto(fixture("app-update-failed-install"));
  const card = updateCard(page);

  await expect(card.getByRole("alert")).toContainText(
    "Traycer couldn't finish installing the update automatically.",
  );
  await card.getByRole("button", { name: "Finish update" }).click();
  await followManualSteps(page);
});

test("the window's update button opens the manual steps after a failed install", async ({
  page,
}) => {
  await page.goto(fixture("app-update-failed-install"));

  await page
    .getByTestId("app-update-header-button")
    .and(page.getByRole("button", { name: "Finish update" }))
    .click();
  await followManualSteps(page);
});
