import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

test.describe("read-only agent conversation tab", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("shows both sides, four messages, authors, and their day lines", async ({
    page,
  }) => {
    await page.goto(fixture("agent-conversation-tab"));
    const tile = page.getByTestId("agent-conversation-tile");
    await expect(tile).toBeVisible();
    await expect(tile).toContainText("Launch lead");
    await expect(tile).toContainText("Changelog bot");
    const bubbles = page.locator("[data-courier-bubble]");
    await expect(bubbles).toHaveCount(4);
    await expect(bubbles.nth(0)).toContainText("Please collect every change");
    await expect(bubbles.nth(1)).toContainText("Done. Twelve changes");
    await expect(bubbles.nth(2)).toContainText(
      "Mark these entries as breaking",
    );
    await expect(bubbles.nth(3)).toContainText("Marked. The notes");
    const row = (index: number) =>
      bubbles.nth(index).locator("xpath=ancestor::*[@data-row-key][1]");
    await expect(row(0)).toContainText("Launch lead");
    await expect(row(1)).toContainText("Changelog bot");
    await expect(row(2)).toContainText("Launch lead");
    await expect(row(3)).toContainText("Changelog bot · Feed history");
    await expect(page.getByText("Yesterday", { exact: true })).toBeVisible();
    await expect(page.getByText("Today", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
  });

  test("shows an incomplete history loading state without an error", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?loading`);
    await expect(page.getByText("Loading earlier messages…")).toBeVisible();
    await expect(page.getByText(/error|failed/i)).toHaveCount(0);
  });
});
