import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures";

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
