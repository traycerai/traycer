import { expect, test } from "@playwright/test";
import { chromeLaunchOptions, fixture } from "./support/fixtures.ts";

test.use({ colorScheme: "light", launchOptions: chromeLaunchOptions([]) });

for (const count of [0, 1, 6]) {
  test(
    count === 0
      ? "an older host keeps the original question"
      : `Undo all lists ${count} changed files before sending`,
    async ({ page }) => {
      await page.goto(
        fixture("chat-unlabelled-closed") +
          "?personal&known&undoFiles=" +
          String(count || 1) +
          (count === 0 ? "" : "&previewUndo"),
      );
      await expect(page.getByText("An earlier message")).toBeVisible();
      await page.evaluate(() => window.__unlabelledClosed?.stateKind("bot"));
      await page.getByTestId("chat-dock-chip-filesChanged").click();
      await page.getByTestId("accumulated-undo-all").click();
      const dialog = page.getByTestId("undo-all-dialog");
      await expect(dialog).toBeVisible();
      if (count !== 0) {
        await expect(
          dialog.getByText(
            "This reverts every changed file to the snapshot from the first time it was edited by this bot.",
          ),
        ).toBeVisible();
        await expect(
          dialog.getByText(/changed after the bot’s last edit/),
        ).toBeVisible();
        await expect(dialog.getByRole("listitem")).toHaveText(
          ["launch", "checklist", "schedule", "speakers", "tickets", "venue"]
            .slice(0, count)
            .map((name) => "notes/" + name + ".md"),
        );
        await expect(
          dialog.getByText("These later changes will be lost."),
        ).toBeVisible();
        await page.setViewportSize({ width: 390, height: 760 });
        await expect(dialog.getByRole("listitem").last()).toBeInViewport();
        await expect(dialog.getByTestId("undo-all-confirm")).toBeInViewport();
        await dialog.getByTestId("undo-all-cancel").click();
        await expect(dialog).toBeHidden();
        expect(
          await page.evaluate(() => window.__unlabelledClosed?.sent()),
        ).not.toContain("revertFileChanges");
      } else {
        await expect(dialog.getByRole("listitem")).toHaveCount(0);
        await dialog.getByTestId("undo-all-confirm").click();
        await expect
          .poll(() => page.evaluate(() => window.__unlabelledClosed?.sent()))
          .toContain("revertFileChanges");
      }
    },
  );
}
