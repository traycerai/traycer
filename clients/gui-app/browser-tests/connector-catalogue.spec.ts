import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 768, height: 900 },
  { width: 1280, height: 800 },
]) {
  test.describe(`connector catalogue at ${String(viewport.width)} px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("keeps connected order, expands bots, and drops stale environment usage", async ({
      page,
    }) => {
      await page.goto(fixture("connector-catalogue"));
      const rows = page.getByRole("list").getByRole("listitem");
      await expect(rows.nth(0)).toContainText("Slack");
      await expect(rows.nth(1)).toContainText("Linear");
      await expect(rows.nth(0)).toContainText("Relay workspace");
      await expect(
        rows.nth(1).getByRole("button", { name: "Connect Linear" }),
      ).toBeVisible();
      await expect(
        rows.nth(0).getByRole("button", { name: "Disconnect Slack" }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "2 bots" })).toBeVisible();

      await page.getByRole("button", { name: "2 bots" }).click();
      await expect(page.getByText("Release bot")).toBeVisible();
      await expect(page.getByRole("button", { name: "Edit bot" })).toHaveCount(
        2,
      );
      await nextFrames(page, 2);
      const before = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
      }));
      expect(before.document).toBeLessThanOrEqual(before.viewport);

      await page.getByRole("button", { name: "Change environment" }).click();
      await expect(rows.nth(0)).toContainText("Unknown");
      await page.getByRole("button", { name: "Finish usage read" }).click();
      await expect(rows.nth(0)).toContainText("0 bots");
      const linearRow = rows.filter({ hasText: "Linear" });
      const slackRow = rows.filter({ hasText: "Slack" });
      await linearRow.getByRole("button", { name: "Connect Linear" }).click();
      await expect(linearRow).toContainText("Connected");
      await slackRow.getByRole("button", { name: "Disconnect Slack" }).click();
      await expect(rows.nth(0)).toContainText("Linear");
      await expect(
        slackRow.getByRole("button", { name: "Connect Slack" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Available" }),
      ).toBeVisible();
      await nextFrames(page, 2);
      const after = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
      }));
      expect(after.document).toBeLessThanOrEqual(after.viewport);
    });
  });
}
