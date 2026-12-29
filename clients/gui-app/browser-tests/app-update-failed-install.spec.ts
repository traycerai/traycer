import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

test("the update card opens the manual steps above itself and returns to the card", async ({
  page,
}) => {
  await page.goto(fixture("app-update-failed-install"));

  const card = page.getByRole("dialog", { name: "Update Traycer to continue" });
  await expect(card.getByRole("alert")).toContainText(
    "Traycer couldn't finish installing the update automatically.",
  );
  await card.getByRole("button", { name: "Finish update" }).click();

  const steps = page.getByTestId("install-guidance-dialog");
  await expect(steps.getByTestId("install-guidance-command")).toBeVisible();
  // A press lands only when nothing covers the button.
  await steps.getByRole("button", { name: "Got it" }).click();
  await expect(steps).toHaveCount(0);
  await expect(card).toBeVisible();
});

test("the window's update button opens the manual steps after a failed install", async ({
  page,
}) => {
  await page.goto(`${fixture("app-update-failed-install")}?face=header`);

  await page.getByRole("button", { name: "Finish update" }).click();
  await expect(page.getByTestId("install-guidance-dialog")).toBeVisible();
});
