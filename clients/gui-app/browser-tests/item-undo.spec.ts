import { expect, test, type Page } from "@playwright/test";
import { fixture, settledLayer } from "./support/fixtures.ts";

async function share(page: Page, query: string) {
  await page.goto(fixture("item-undo") + query);
  const row = page.getByText("WEATHER_TOKEN", { exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.getByRole("button", { name: /Who gets it/ }).click();
  await page.getByText("Environments I choose").click();
  await page.getByText("Staging", { exact: true }).click();
  await page.getByRole("button", { name: "Review" }).click();
  await expect(page.getByText("Studio Mac, Linux laptop")).toBeVisible();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-commits", "1");
}
for (const phone of [false, true]) {
  test(
    "review an inverse share on " + (phone ? "phone" : "desktop"),
    async ({ page }) => {
      await page.setViewportSize(
        phone ? { width: 390, height: 844 } : { width: 1090, height: 720 },
      );
      await share(page, phone ? "?phone" : "");
      const undo = page.getByRole("button", { name: "Undo" });
      await expect(undo).toBeVisible();
      await undo.click();
      const dialog = await settledLayer(page, page.getByRole("dialog"));
      await expect(dialog.getByText("Studio Mac")).toBeVisible();
      await expect(dialog.getByText("Linux laptop")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-commits", "1");
      await dialog.getByRole("button", { name: "Apply" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-commits", "2");
      await expect(dialog).toBeHidden();
    },
  );
}
test("an intervening change refuses Undo", async ({ page }) => {
  await share(page, "?stale");
  await page.getByRole("button", { name: "Undo" }).click();
  const dialog = await settledLayer(page, page.getByRole("dialog"));
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(
    dialog.getByText("The settings request was refused."),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-commits", "1");
});
