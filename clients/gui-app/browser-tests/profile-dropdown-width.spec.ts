import { expect, test } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures";

test("a long status leaves room for the account name in a narrow menu", async ({
  page,
}) => {
  await page.goto(fixture("profile-dropdown-width"));
  await page.getByRole("button", { name: /Claude profile/ }).click();
  const row = page.getByRole("menuitem", { name: /Work account/ });
  await expect(row).toBeVisible();
  const name = row.getByText("Work account", { exact: true });
  const status = row.getByText(
    "Disconnecting: this host left the environment.",
    { exact: true },
  );
  const boxes = await Promise.all([name.boundingBox(), status.boundingBox()]);
  expect(boxes[0]).not.toBeNull();
  expect(boxes[1]).not.toBeNull();
  expect(boxes[0]?.width).toBeGreaterThan(40);
  expect(boxes[0]?.width).toBeGreaterThan(boxes[1]?.width ?? 0);
});

test("scrolling profiles keeps search and Add in place at the trigger width", async ({
  page,
}) => {
  await page.goto(fixture("profile-dropdown-width"));
  const trigger = page.getByRole("button", { name: /Codex profile/ });
  await trigger.click();
  const search = page.getByRole("searchbox", { name: "Search profiles" });
  await expect(search).toBeFocused();
  const add = page.getByRole("menuitem", { name: "Add a profile" });
  const last = page.getByRole("menuitem", { name: "Account 24" });
  await expect(last).not.toBeInViewport();
  await expect(add).toBeInViewport();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(search).toBeInViewport();
  await expect(add).toBeInViewport();
  expect((await boxOf(menu)).width).toBeCloseTo(
    (await boxOf(trigger)).width,
    0,
  );
});
