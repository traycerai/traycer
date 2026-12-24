import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

test("keyboard opens selected Usage, switches sandboxes and keeps the action menu separate", async ({
  page,
}) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      if (url.port === "9") await route.abort();
      else await route.continue();
    } else await route.abort();
  });
  await page.goto(`${fixture("sandbox-usage-flow")}?charged=1`);
  const card = page.getByTestId("card-alpha");
  const selection = card.getByRole("button", { name: "View usage for Alpha" });
  const menu = card.getByRole("button", { name: "Actions for Alpha" });
  await expect(selection).toBeVisible();
  await expect(menu).toBeVisible();
  expect(
    await selection.evaluate((node) => node.querySelector("button") === null),
  ).toBe(true);
  expect(
    await menu.evaluate(
      (node) => node.closest('button[aria-haspopup="dialog"]') === null,
    ),
  ).toBe(true);
  await menu.click();
  await expect(page.getByRole("menuitem", { name: "Resume" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await selection.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Alpha", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(selection).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Alpha", exact: true }),
  ).toBeVisible();
  const beta = dialog.getByRole("button", {
    name: "Beta Suspended",
    exact: true,
  });
  await expect(beta).toBeVisible({ timeout: 5_000 });
  await beta.click();
  await expect(
    dialog.getByRole("heading", { name: "Beta", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Total awake time")).toContainText("15h");
  await dialog.getByRole("button", { name: "All usage" }).click();
  await expect(dialog.locator('button[data-sandbox-id="beta"]')).toBeFocused();
  await expect(
    dialog.getByRole("heading", { name: "Beta", exact: true }),
  ).toHaveCount(0);
});

test("failure remedies receive pointer clicks above the card selection overlay", async ({
  page,
}) => {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
      url.port !== "9"
    )
      await route.continue();
    else await route.abort();
  });
  await page.goto(fixture("sandbox-usage-flow"));
  const card = page.getByTestId("card-alpha");
  await card.getByRole("button", { name: "Actions for Alpha" }).click();
  const resume = page.getByRole("menuitem", { name: "Resume" });
  const opened = Date.now();
  await resume.click();
  await expect(resume).toContainText("Nothing has started.");
  // The offer has been on screen long enough for the next press to answer it.
  await page.clock.setFixedTime(opened + 60_000);
  await resume.click();
  await expect(page.locator("body")).toHaveAttribute("data-verb-calls", "1");
  const failure = card.getByRole("alert");
  await expect(failure).toBeVisible();
  const retry = failure.getByRole("button", { name: "Retry" });
  const pressRetry = async (): Promise<void> => {
    const retryBox = await retry.boundingBox();
    if (retryBox === null) throw new Error("Retry has no layout box");
    await page.mouse.click(
      retryBox.x + retryBox.width / 2,
      retryBox.y + retryBox.height / 2,
    );
  };
  await pressRetry();
  await expect(failure).toContainText("Nothing has started.");
  await page.clock.setFixedTime(opened + 120_000);
  await pressRetry();
  await expect(page.locator("body")).toHaveAttribute("data-verb-calls", "2");
  const details = failure.getByRole("button", { name: "Details" });
  await expect(details).toBeVisible();
  const detailsBox = await details.boundingBox();
  if (detailsBox === null) throw new Error("Details has no layout box");
  await page.mouse.click(
    detailsBox.x + detailsBox.width / 2,
    detailsBox.y + detailsBox.height / 2,
  );
  await expect(page.locator("main")).toHaveAttribute(
    "data-details-sandbox",
    "alpha",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
