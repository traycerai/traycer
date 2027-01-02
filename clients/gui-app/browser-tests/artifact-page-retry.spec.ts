import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    artifactPageRetry?: { refuse: () => void; allow: () => void };
  }
}

for (const surface of ["desktop", "phone"] as const) {
  test(`${surface} can collapse the first folder and retry after a size refusal`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({
      width: surface === "phone" ? 390 : 900,
      height: 500,
    });
    await page.goto(
      `${fixture("artifact-page-retry")}${surface === "phone" ? "?phone" : ""}`,
    );
    const pane = page.getByTestId("artifact-retry-pane");
    const folder = pane
      .getByRole("treeitem")
      .filter({ hasText: "Project notes" });
    const firstRow = folder.getByRole("button").first();
    const error = pane.getByTestId("epic-artifact-page-read-error");
    const retry = error.getByRole("button", { name: "Retry" });

    await firstRow.click();
    await expect(folder).toHaveAttribute("aria-expanded", "true");
    await expect(pane.getByText("Meeting agenda")).toBeVisible();
    const scroller = await firstRow.evaluateHandle((row) => {
      let parent = row.parentElement;
      while (parent && getComputedStyle(parent).overflowY !== "auto") {
        parent = parent.parentElement;
      }
      if (!parent) throw new Error("Artifact list scrollport is missing");
      return parent;
    });
    await scroller.evaluate((element) => (element.scrollTop = 50));
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(50);
    await page.evaluate(() => window.artifactPageRetry?.refuse());
    await expect(error).toBeVisible();
    expect(
      await scroller.evaluate((element) => element.scrollTop),
    ).toBeGreaterThanOrEqual(50);
    await scroller.evaluate((element) => (element.scrollTop = 0));
    await expect(retry).toBeInViewport();
    const errorBox = await error.boundingBox();
    const rowBox = await firstRow.boundingBox();
    if (errorBox === null || rowBox === null)
      throw new Error("Missing error or first row");
    expect(errorBox.y + errorBox.height).toBeLessThanOrEqual(rowBox.y + 1);

    if (surface === "desktop") {
      await pane.screenshot({
        path: testInfo.outputPath("artifact-list-retry.png"),
      });
    }
    await page.mouse.click(
      rowBox.x + rowBox.width / 2,
      rowBox.y + rowBox.height / 2,
    );
    await expect(folder).toHaveAttribute("aria-expanded", "false");
    await expect(error).toBeVisible();

    await page.evaluate(() => window.artifactPageRetry?.allow());
    await retry.click();
    await expect(error).toHaveCount(0);
    await expect(firstRow).toBeVisible();
  });
}
